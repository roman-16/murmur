import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {fromAsync, mapAtMost, whenCancelled} from '../async.js';
import type {ContextLog} from '../context-log.js';
import {errorMessage, isCancelled} from '../errors.js';
import {deleteFile, exists} from '../files.js';
import {type RecordingFile, RecordingFiles, recordingOf} from '../recording-files.js';
import {Key, readPieceSeconds, readProvider, readProviderConfig} from '../settings.js';
import {
    linesOf,
    type Piece,
    type Surroundings,
    type Track,
    type Transcribed,
    written,
} from '../transcript.js';
import type {Engine} from '../transcription/engine.js';
import {
    isProviderId,
    type PieceFormat,
    type ProviderId,
    PROVIDERS,
    type RecordingTranscriber,
} from '../transcription/provider.js';
import {setupError, setupNeeded} from '../transcription/setup.js';
import {recordingTranscriberFor, serviceOf} from '../transcription/transcription.js';
import {
    type Channel,
    cutPiece,
    joinParts,
    type Layout,
    layoutOf,
    piecesOf,
    Recorder,
} from './audio.js';
import {copyText} from './clipboard.js';
import {duration} from './clock.js';
import {ContextWatch} from './context.js';
import {notify} from './notify.js';
import {RecordingIndicator} from './recording-indicator.js';
import type {SetupNotices} from './setup-notices.js';

const AWAY_SECONDS = 300;
const CARRY_ON_SECONDS = 10;
const OVERLAP_SECONDS = 15;
const QUIET_MS = 1000;
const SETTLE_SECONDS = 5;
const STAMP = '%Y-%m-%dT%H:%M:%S';
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

type Listening = {channel: Channel | null; diarize: boolean; unlabelled: string | null};

type Transcriber = {format: PieceFormat; piecesAtOnce: number; transcribe: RecordingTranscriber};

type Active = {
    context: ContextWatch;
    file: RecordingFile;
    indicator: RecordingIndicator;
    recorder: Recorder;
    startedUs: number;
    tickId: number;
};

type Carried = {interruptedSeconds: number | null; recordedUs: number};

type Interrupted = {audio: string; cutUs: number; recordedUs: number};

export class Recordings {
    readonly #cancellable = new Gio.Cancellable();
    readonly #engine: Engine;
    readonly #files: RecordingFiles;
    readonly #indicators = new Set<RecordingIndicator>();
    readonly #notices: SetupNotices;
    readonly #recorders = new Set<Recorder>();
    readonly #settings: Gio.Settings;
    readonly #transcribing = new Set<string>();

    #active: Active | null = null;
    #carryOnId = 0;
    #interrupted: Interrupted | null = null;
    #locked = false;
    #starting = false;

    constructor(settings: Gio.Settings, uuid: string, engine: Engine, notices: SetupNotices) {
        this.#engine = engine;
        this.#files = new RecordingFiles(settings, uuid);
        this.#notices = notices;
        this.#settings = settings;
    }

    destroy(): void {
        this.#cancellable.cancel();
        this.#clearCarryOn();
        const active = this.#active;
        this.#active = null;
        if (active) {
            clearTick(active);
            this.#settings.set_value(Key.interruptedRecording, interruptionOf(active));
            void active.context.stop();
        }
        for (const recorder of this.#recorders) recorder.destroy();
        this.#recorders.clear();
        for (const indicator of this.#indicators) indicator.destroy();
        this.#indicators.clear();
    }

    set locked(locked: boolean) {
        this.#locked = locked;
        for (const indicator of this.#indicators) indicator.locked = locked;
        if (this.#active) this.#active.context.locked = locked;
    }

    async toggle(): Promise<void> {
        if (this.#active) {
            await this.#stop(this.#active);
            return;
        }
        if (this.#starting) return;
        if (this.#interrupted) {
            const file = recordingOf(Gio.File.new_for_path(this.#interrupted.audio));
            this.#clearCarryOn();
            this.#forgetInterruption();
            await this.#transcribe(file, readProvider(this.#settings));
            return;
        }

        this.#starting = true;
        try {
            const setup = await setupNeeded(readProviderConfig(this.#settings), this.#engine);
            if (this.#cancellable.is_cancelled()) return;
            if (setup) {
                this.#notices.show(setup);
                return;
            }
            await this.#start();
        } catch (error) {
            notify({body: errorMessage(error), title: 'The recording could not start'});
        } finally {
            this.#starting = false;
        }
    }

    carryOn(): void {
        const interrupted = interruptedOf(this.#settings);
        if (!interrupted) return;
        const awayUs = GLib.get_real_time() - interrupted.cutUs;
        if (awayUs < 0 || awayUs > CARRY_ON_SECONDS * 1000000) {
            this.#settings.reset(Key.interruptedRecording);
            return;
        }
        this.#interrupted = interrupted;
        this.#clearCarryOn();
        this.#carryOnId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, QUIET_MS, () => {
            this.#carryOnId = 0;
            void this.#resume(interrupted);
            return GLib.SOURCE_REMOVE;
        });
    }

    async forgetVanished(): Promise<void> {
        await this.#files.forgetVanished();
    }

    async offerUntranscribed(): Promise<void> {
        for (const file of await this.#files.untranscribed()) {
            if (
                file.audio.get_path() === this.#interrupted?.audio ||
                this.#active?.file.audio.equal(file.audio)
            )
                continue;
            const when = file.startedAt?.format('%d.%m.%Y %H:%M');
            notify({
                actions: [
                    {
                        label: 'Transcribe',
                        run: () => void this.#transcribe(file, readProvider(this.#settings)),
                    },
                    {label: 'Leave it', run: () => void this.#forget(file)},
                ],
                body: `The audio is in ${file.place}.`,
                title: when
                    ? `A recording from ${when} was never transcribed`
                    : `${file.name} was never transcribed`,
            });
        }
    }

    async transcribeFile(path: string, service: string): Promise<void> {
        if (!isProviderId(service)) throw new Error(`No transcription service is named ${service}`);
        if (!GLib.path_is_absolute(path)) throw new Error(`${path} is not a full path`);
        const file = recordingOf(Gio.File.new_for_path(path));
        const name = file.audio.get_basename() ?? path;
        if (file.transcript.equal(file.audio))
            throw new Error(`${name} would be written over by its own transcript`);
        const setup = await setupNeeded(readProviderConfig(this.#settings, service), this.#engine);
        if (setup) throw setupError(setup);
        if (this.#active?.file.audio.equal(file.audio))
            throw new Error('That recording is still going - stop it first');
        if (!(await exists(file.audio))) throw new Error(`${path} does not exist`);
        try {
            await layoutOf(file.audio, this.#cancellable);
        } catch (error) {
            throw new Error(`Murmur can't read this file: ${errorMessage(error)}`);
        }
        if (this.#transcribing.has(keyOf(file)))
            throw new Error(`${name} is already being transcribed`);
        void this.#transcribe(file, service);
    }

    async #start(): Promise<void> {
        const file = await this.#files.create();
        let recording = false;
        try {
            recording = await this.#record(file, file.audio, {
                interruptedSeconds: null,
                recordedUs: 0,
            });
        } finally {
            if (!recording) await this.#files.discard(file).catch(() => {});
        }
    }

    async #resume(interrupted: Interrupted): Promise<void> {
        const file = recordingOf(Gio.File.new_for_path(interrupted.audio));
        this.#starting = true;
        try {
            const part = await this.#files.nextPart(file);
            const interruptedSeconds = (GLib.get_real_time() - interrupted.cutUs) / 1000000;
            const recording = await this.#record(file, part, {
                interruptedSeconds,
                recordedUs: interrupted.recordedUs,
            });
            if (recording) this.#forgetInterruption();
        } catch (error) {
            if (this.#cancellable.is_cancelled()) return;
            this.#forgetInterruption();
            notify({body: errorMessage(error), title: 'The recording could not carry on'});
            void this.#transcribe(file, readProvider(this.#settings));
        } finally {
            this.#starting = false;
        }
    }

    async #record(file: RecordingFile, into: Gio.File, carried: Carried): Promise<boolean> {
        const recorder = await Recorder.open(into);
        if (this.#cancellable.is_cancelled()) {
            recorder.destroy();
            return false;
        }
        this.#recorders.add(recorder);

        const indicator = this.#indicator({transcribing: false});
        const startedUs = GLib.get_monotonic_time() - carried.recordedUs;
        const context = new ContextWatch({
            audio: file.audio,
            awaySeconds: AWAY_SECONDS,
            follow: this.#settings.get_boolean(Key.recordContext),
            interruptedSeconds: carried.interruptedSeconds,
            log: this.#files.contextLog(file),
            settleSeconds: SETTLE_SECONDS,
            startedUs,
        });
        context.locked = this.#locked;
        const active: Active = {context, file, indicator, recorder, startedUs, tickId: 0};
        this.#active = active;

        indicator.onStop = () => void this.#stop(active);
        indicator.onDiscard = () => void this.#discard(active);
        recorder.onLevel = (source, level) => indicator.level(source, level);
        recorder.onFailure = message => {
            notify({body: message, title: 'The recording stopped'});
            void this.#stop(active);
        };
        this.#tick(active);
        return true;
    }

    async #stop(active: Active): Promise<void> {
        if (this.#active !== active) return;
        this.#active = null;
        clearTick(active);
        active.indicator.transcribing();
        await Promise.all([active.recorder.finish(), active.context.stop()]);
        this.#recorders.delete(active.recorder);
        await this.#transcribe(active.file, readProvider(this.#settings), active.indicator);
    }

    async #discard(active: Active): Promise<void> {
        if (this.#active !== active) return;
        this.#active = null;
        clearTick(active);
        active.recorder.destroy();
        this.#recorders.delete(active.recorder);
        this.#drop(active.indicator);
        await active.context.stop();
        await this.#files
            .discard(active.file)
            .catch(error => console.error(`murmur: recording: ${errorMessage(error)}`));
    }

    async #transcribe(
        file: RecordingFile,
        service: ProviderId,
        shown: RecordingIndicator | null = null,
    ): Promise<void> {
        const key = keyOf(file);
        if (this.#transcribing.has(key)) {
            if (shown) this.#drop(shown);
            return;
        }
        this.#transcribing.add(key);
        const indicator = shown ?? this.#indicator({transcribing: true});
        try {
            const provider = readProviderConfig(this.#settings, service);
            const pieceSeconds = readPieceSeconds(this.#settings);
            const setup = await setupNeeded(provider, this.#engine);
            if (setup?.kind === 'engine') {
                this.#notices.show(setup, () => void this.#transcribe(file, service));
                return;
            }
            if (setup) throw setupError(setup);
            const transcriber: Transcriber = {
                format: PROVIDERS[service].pieceFormat,
                piecesAtOnce: PROVIDERS[service].piecesAtOnce,
                transcribe: recordingTranscriberFor(provider, this.#engine),
            };
            await this.#files.makeWhole(file, (parts, whole) =>
                joinParts(parts, whole, this.#cancellable),
            );
            const layout = await layoutOf(file.audio, this.#cancellable);
            const pieces = await piecesOf(
                file.audio,
                layout.seconds,
                {longest: pieceSeconds, overlap: OVERLAP_SECONDS},
                this.#cancellable,
            );
            const listening = listeningTo(layout);
            const heard = await this.#transcribePieces(
                transcriber,
                file.audio,
                pieces,
                listening,
                indicator,
            );
            const tracks = listening.map((track, index): Track => ({
                diarized: track.diarize,
                pieces: pieces.map((piece, at) => ({
                    piece,
                    transcribed: heard[at]?.[index] ?? null,
                })),
                unlabelled: track.unlabelled,
            }));
            const context = await this.#files.context(file);
            const surroundings =
                context && file.startedAt
                    ? surroundingsOf(context, file.startedAt, layout.seconds, serviceOf(provider))
                    : null;
            const transcript = written(linesOf(tracks), secondOfDay(file.startedAt), surroundings);
            if (transcript === null) await this.#files.forget(file);
            else await this.#files.save(file, transcript);
            this.#announce(file, secondsOf(pieces), transcript !== null);
        } catch (error) {
            if (isCancelled(error) || this.#cancellable.is_cancelled()) return;
            notify({
                actions: [{label: 'Retry', run: () => void this.#transcribe(file, service)}],
                body: `${errorMessage(error)}\nThe audio is in ${file.place}.`,
                title: 'The recording could not be transcribed',
            });
        } finally {
            this.#transcribing.delete(key);
            this.#drop(indicator);
        }
    }

    async #transcribePieces(
        transcriber: Transcriber,
        audio: Gio.File,
        pieces: Piece[],
        listening: Listening[],
        indicator: RecordingIndicator,
    ): Promise<(Transcribed | null)[][]> {
        const cancellable = new Gio.Cancellable();
        const release = whenCancelled(this.#cancellable, () => cancellable.cancel());
        let done = 0;
        const counted = () => {
            if (pieces.length > 1 && !cancellable.is_cancelled())
                indicator.transcribing({done, of: pieces.length});
        };
        counted();
        try {
            return await mapAtMost(pieces, transcriber.piecesAtOnce, async piece => {
                const heard = await Promise.all(
                    listening.map(track =>
                        this.#transcribePiece(transcriber, audio, piece, track, cancellable),
                    ),
                );
                done++;
                counted();
                return heard;
            });
        } catch (error) {
            cancellable.cancel();
            throw error;
        } finally {
            release();
        }
    }

    async #transcribePiece(
        transcriber: Transcriber,
        audio: Gio.File,
        piece: Piece,
        track: Listening,
        cancellable: Gio.Cancellable,
    ): Promise<Transcribed | null> {
        const cut = await cutPiece(
            audio,
            piece.heard,
            track.channel,
            transcriber.format,
            cancellable,
        );
        if (!cut) return null;
        try {
            return await transcriber.transcribe(
                cut,
                {diarize: track.diarize, seconds: piece.heard.end - piece.heard.start},
                cancellable,
            );
        } finally {
            await deleteFile(cut).catch(() => {});
        }
    }

    #announce(file: RecordingFile, seconds: number | null, heard: boolean): void {
        const saved = heard ? file.transcript : file.audio;
        const lines = [
            seconds === null ? null : duration(seconds),
            heard ? `Saved as ${saved.get_basename()}` : `The audio is in ${file.place}.`,
        ].filter(line => line !== null);
        const path = saved.get_path();
        notify({
            actions: [
                {label: 'Open', run: () => void open(saved)},
                ...(path ? [{label: 'Copy path', run: () => copyText(path)}] : []),
            ],
            body: lines.join('\n'),
            title: heard ? 'Recording transcribed' : 'No words were heard',
        });
    }

    async #forget(file: RecordingFile): Promise<void> {
        await this.#files
            .forget(file)
            .catch(error => console.error(`murmur: recording: ${errorMessage(error)}`));
    }

    #indicator(options: {transcribing: boolean}): RecordingIndicator {
        const indicator = new RecordingIndicator(options);
        indicator.locked = this.#locked;
        this.#indicators.add(indicator);
        return indicator;
    }

    #drop(indicator: RecordingIndicator): void {
        if (!this.#indicators.delete(indicator)) return;
        indicator.destroy();
    }

    #clearCarryOn(): void {
        if (!this.#carryOnId) return;
        GLib.source_remove(this.#carryOnId);
        this.#carryOnId = 0;
    }

    #forgetInterruption(): void {
        this.#interrupted = null;
        this.#settings.reset(Key.interruptedRecording);
    }

    #tick(active: Active): void {
        active.indicator.elapsed = elapsedSeconds(active);
        clearTick(active);
        active.tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            active.tickId = 0;
            this.#tick(active);
            return GLib.SOURCE_REMOVE;
        });
    }
}

function interruptedOf(settings: Gio.Settings): Interrupted | null {
    const [audio, recordedUs, cutUs] = settings
        .get_value(Key.interruptedRecording)
        .deepUnpack<[string, number, number]>();
    return audio ? {audio, cutUs, recordedUs} : null;
}

function interruptionOf(active: Active): GLib.Variant {
    return new GLib.Variant('(sxx)', [
        active.file.audio.get_path() ?? '',
        GLib.get_monotonic_time() - active.startedUs,
        GLib.get_real_time(),
    ]);
}

function elapsedSeconds(active: Active): number {
    return Math.floor((GLib.get_monotonic_time() - active.startedUs) / 1000000);
}

function keyOf(file: RecordingFile): string {
    return file.audio.get_path() ?? file.audio.get_uri();
}

function secondsOf(pieces: Piece[]): number | null {
    const end = pieces.at(-1)?.own.end ?? Infinity;
    return Number.isFinite(end) ? Math.round(end) : null;
}

function listeningTo(layout: Layout): Listening[] {
    const {channels} = layout;
    if (!channels) return [{channel: null, diarize: true, unlabelled: null}];
    return channels.map((source, index) => ({
        channel: {index, of: channels.length},
        diarize: source === 'desktop',
        unlabelled: source === 'desktop' ? 'Others' : ownName(),
    }));
}

// GLib answers Unknown for an account with no name of its own.
function ownName(): string {
    const name = GLib.get_real_name();
    return name && name !== 'Unknown' ? name : GLib.get_user_name();
}

function surroundingsOf(
    context: ContextLog,
    startedAt: GLib.DateTime,
    seconds: number | null,
    service: string,
): Surroundings {
    const {head, moments} = context;
    const ended = seconds === null ? null : startedAt.add_seconds(Math.round(seconds));
    return {
        header: {
            computer: head.computer,
            day: WEEKDAYS[startedAt.get_day_of_week() - 1] ?? '',
            ended: ended?.format(STAMP) ?? null,
            microphone: head.microphone,
            network: head.network,
            output: head.output,
            started: startedAt.format(STAMP) ?? '',
            transcribedBy: service,
        },
        moments,
    };
}

function secondOfDay(time: GLib.DateTime | null): number | null {
    return time ? time.get_hour() * 3600 + time.get_minute() * 60 + time.get_second() : null;
}

function clearTick(active: Active): void {
    if (!active.tickId) return;
    GLib.source_remove(active.tickId);
    active.tickId = 0;
}

async function open(file: Gio.File): Promise<void> {
    try {
        await fromAsync(
            callback =>
                Gio.AppInfo.launch_default_for_uri_async(
                    file.get_uri(),
                    global.create_app_launch_context(0, -1),
                    null,
                    callback,
                ),
            result => Gio.AppInfo.launch_default_for_uri_finish(result),
        );
    } catch (error) {
        notify({body: errorMessage(error), title: `${file.get_basename()} could not be opened`});
    }
}
