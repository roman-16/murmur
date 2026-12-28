import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import type Gst from 'gi://Gst';

import {deferred, fromAsync, whenCancelled} from '../async.js';
import {cancellation, errorMessage} from '../errors.js';
import {deleteFile} from '../files.js';
import type {Piece, Stretch} from '../transcript.js';
import {type PieceFormat, SAMPLE_RATE} from '../transcription/provider.js';

export type Source = 'desktop' | 'microphone';

export type Channel = {index: number; of: number};

export type Layout = {channels: Source[] | null; seconds: number | null};

export const CLIENT_NAME = 'Murmur';

type Gstreamer = typeof Gst;

type Handlers = {
    onComment?: (comment: string) => void;
    onEnd: () => void;
    onError: (message: string) => void;
    onLevel?: (level: Level) => void;
    onPrerolled?: () => void;
};

type Listeners = Pick<Handlers, 'onComment' | 'onLevel'>;

type Level = {decibels: number; element: string; seconds: number};

type ValueArray = {get_nth(index: number): unknown};

// A recording is closed after this long whether or not the end of the stream
// made it through, since a source that went quiet may never pass it on.
const FINISH_TIMEOUT_MS = 3000;
const LEVEL_INTERVAL_NS = 100 * 1000 * 1000;
const METER_RANGE_DB = 50;
const NS_PER_SECOND = 1000 * 1000 * 1000;
// Xiph's recommendation for a podcast, and the rate from which Opus is
// fullband, for each of the two channels.
const OPUS_BITRATE = 48000;
const PIECE_BITRATE = 32000;
const PULL_MS = 100;
const QUIET_INTERVAL_NS = 500 * 1000 * 1000;
const QUIET_SEARCH_SECONDS = 60;
const CHANNELS_TAG = 'MURMUR_CHANNELS';
const RECORDED: Source[] = ['microphone', 'desktop'];
const SPEECH_CAPS = `audio/x-raw,format=S16LE,rate=${SAMPLE_RATE},channels=1,layout=interleaved`;

// PipeWire gives a stream two buffers unless it asks for more, a few
// milliseconds at a short quantum, and drops what it captures while a source
// that holds them all is waiting. Its converter allows 32 at most.
const CAPTURE = `pipewiresrc client-name=${CLIENT_NAME} min-buffers=32`;
// pipewiresrc has WirePlumber destroy a stream whose device goes away, as a
// Bluetooth headset's output does the moment its microphone opens. A stream
// that asks otherwise is moved to the next device, or waits for one.
const MOVABLE = 'props,node.dont-reconnect=false';
const MONO = 'audioconvert ! audio/x-raw,channels=1';
// WirePlumber's words for a stream it found no device for, the only sign of it
// that GStreamer passes on.
const NO_DEVICE = 'no target node available';

// WirePlumber links a capture stream that asks for a sink to the monitor of the
// default output, and follows it when the default changes.
const SOURCES: Record<Source, string> = {
    desktop: capture('desktop', `${MOVABLE},stream.capture.sink=true`),
    microphone: capture('microphone', microphoneProperties()),
};

const MISSING: Record<Source, string> = {
    desktop: 'No sound output found',
    microphone: 'No microphone found',
};

const PACKAGES: Record<string, string> = {
    appsink: "GStreamer's base plugins",
    audioconvert: "GStreamer's base plugins",
    audiointerleave: "GStreamer's base plugins",
    audioresample: "GStreamer's base plugins",
    concat: 'GStreamer',
    decodebin: "GStreamer's base plugins",
    fakesink: 'GStreamer',
    filesink: 'GStreamer',
    filesrc: 'GStreamer',
    identity: 'GStreamer',
    level: "GStreamer's good plugins",
    oggmux: "GStreamer's base plugins",
    opusenc: "GStreamer's base plugins",
    pipewiresrc: "PipeWire's GStreamer plugin",
    taginject: "GStreamer's good plugins",
    wavenc: "GStreamer's good plugins",
};

const ENCODERS: Record<PieceFormat, string> = {
    ogg: `audioresample ! opusenc bitrate=${PIECE_BITRATE} ! oggmux`,
    wav: `audioresample ! audioconvert ! ${SPEECH_CAPS} ! wavenc`,
};

let gstreamer: Promise<Gstreamer> | null = null;

export function meterFromDecibels(decibels: number): number {
    return Math.min(1, Math.max(0, (decibels + METER_RANGE_DB) / METER_RANGE_DB));
}

export async function layoutOf(audio: Gio.File, cancellable: Gio.Cancellable): Promise<Layout> {
    const comments: string[] = [];
    const whole = await Playback.open(
        `filesrc name=recording ! decodebin ! identity name=decoded ! ${MONO} ! fakesink`,
        {recording: audio},
        cancellable,
        {onComment: comment => comments.push(comment)},
    );
    const seconds = whole.seconds;
    const count = whole.channels('decoded');
    whole.destroy();
    return {channels: channelsOf(comments, count), seconds};
}

export async function piecesOf(
    audio: Gio.File,
    seconds: number | null,
    sizes: {longest: number; overlap: number},
    cancellable: Gio.Cancellable,
): Promise<Piece[]> {
    if (seconds === null)
        return [{heard: {end: Infinity, start: 0}, own: {end: Infinity, start: 0}}];

    const {longest, overlap} = sizes;
    const cuts = [0];
    let start = 0;
    while (seconds - start > longest) {
        const mark = start + longest;
        start = await quietestMoment(
            audio,
            {
                end: mark,
                start: Math.max(start + longest / 2, mark - QUIET_SEARCH_SECONDS),
            },
            cancellable,
        );
        cuts.push(start);
    }
    cuts.push(seconds);
    return cuts.slice(1).map((end, index) => {
        const own = {end, start: cuts[index] ?? 0};
        return {
            heard: {
                end: Math.min(seconds, own.end + overlap),
                start: Math.max(0, own.start - overlap),
            },
            own,
        };
    });
}

export async function cutPiece(
    audio: Gio.File,
    stretch: Stretch,
    channel: Channel | null,
    format: PieceFormat,
    cancellable: Gio.Cancellable,
): Promise<Gio.File | null> {
    const [file, stream] = await fromAsync(
        callback =>
            Gio.file_new_tmp_async(
                `murmur-XXXXXX.${format}`,
                GLib.PRIORITY_DEFAULT,
                cancellable,
                callback,
            ),
        result => Gio.file_new_tmp_finish(result),
    );
    try {
        await fromAsync(
            callback => stream.close_async(GLib.PRIORITY_DEFAULT, cancellable, callback),
            result => stream.close_finish(result),
        );
        let loudest = -Infinity;
        const playback = await Playback.open(
            `filesrc name=recording ! decodebin ! ${channel ? only(channel) : MONO} ! ` +
                `level interval=${QUIET_INTERVAL_NS} ! ${ENCODERS[format]} ! filesink name=piece`,
            {piece: file, recording: audio},
            cancellable,
            {
                onLevel: ({decibels}) => {
                    loudest = Math.max(loudest, decibels);
                },
            },
        );
        try {
            await playback.play(stretch);
        } finally {
            playback.destroy();
        }
        if (loudest > -METER_RANGE_DB) return file;
        await deleteFile(file);
        return null;
    } catch (error) {
        await deleteFile(file).catch(() => {});
        throw error;
    }
}

// Opus packets repacked into one stream crash oggmux, and one file holding two
// streams is read only up to the first, so the parts are decoded into one
// encoder. Their tags, the channel layout among them, pass through it.
export async function joinParts(
    parts: Gio.File[],
    whole: Gio.File,
    cancellable: Gio.Cancellable,
): Promise<void> {
    const sources = Object.fromEntries(parts.map((part, index) => [`part${index}`, part]));
    const playback = await Playback.open(
        [
            'concat name=joined ! identity single-segment=true ! audioconvert ! ' +
                `opusenc bitrate=${OPUS_BITRATE} ! oggmux ! filesink name=whole`,
            ...Object.keys(sources).map(
                name => `filesrc name=${name} ! decodebin ! audioconvert ! joined.`,
            ),
        ].join(' '),
        {...sources, whole},
        cancellable,
    );
    try {
        await playback.run();
    } finally {
        playback.destroy();
    }
}

async function quietestMoment(
    audio: Gio.File,
    within: Stretch,
    cancellable: Gio.Cancellable,
): Promise<number> {
    const quietest = {decibels: Infinity, seconds: within.end};
    const playback = await Playback.open(
        `filesrc name=recording ! decodebin ! ${MONO} ! level interval=${QUIET_INTERVAL_NS} ! fakesink`,
        {recording: audio},
        cancellable,
        {
            onLevel: ({decibels, seconds}) => {
                if (
                    seconds <= within.start ||
                    seconds >= within.end ||
                    decibels >= quietest.decibels
                )
                    return;
                quietest.decibels = decibels;
                quietest.seconds = seconds;
            },
        },
    );
    try {
        await playback.play(within);
    } finally {
        playback.destroy();
    }
    return quietest.seconds;
}

export class Microphone {
    readonly #pipeline: Pipeline;
    readonly #sink: Gst.Element;

    #ended = false;
    #onChunk: ((chunk: Uint8Array) => void) | null = null;
    #onEnd: (() => void) | null = null;
    #pullId = 0;

    static async open(): Promise<Microphone> {
        const handlers: Handlers = {onEnd: () => {}, onError: () => {}};
        const pipeline = await Pipeline.launch(
            `${SOURCES.microphone} ! audioconvert ! audioresample ! ${SPEECH_CAPS} ! ` +
                'appsink name=sink sync=false',
            handlers,
        );
        const microphone = new Microphone(pipeline);
        handlers.onEnd = () => microphone.#end();
        handlers.onError = message => {
            console.error(`murmur: microphone: ${message}`);
            microphone.#end();
        };
        pipeline.start();
        return microphone;
    }

    private constructor(pipeline: Pipeline) {
        this.#pipeline = pipeline;
        const sink = pipeline.byName('sink');
        if (!sink) throw new Error('the microphone has no sink');
        this.#sink = sink;
    }

    // GJS cannot run JavaScript on a GStreamer streaming thread, so the samples
    // are collected from the main loop rather than handed over as they arrive.
    listen(onChunk: (chunk: Uint8Array) => void, onEnd: () => void): void {
        this.#onChunk = onChunk;
        this.#onEnd = onEnd;
        if (this.#ended) {
            this.#end();
            return;
        }
        this.#pull();
        this.#stopPulling();
        this.#pullId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PULL_MS, () => {
            this.#pull();
            return GLib.SOURCE_CONTINUE;
        });
    }

    finish(): void {
        this.#pipeline.end();
    }

    destroy(): void {
        this.#stopPulling();
        this.#pipeline.destroy();
    }

    #end(): void {
        this.#ended = true;
        if (!this.#onEnd) return;
        this.#pull();
        this.#stopPulling();
        const onEnd = this.#onEnd;
        this.#onEnd = null;
        onEnd();
    }

    #pull(): void {
        const chunks: Uint8Array[] = [];
        let size = 0;
        for (;;) {
            const sample = pullSample(this.#sink);
            if (!sample) break;
            const buffer = sample.get_buffer();
            if (!buffer) continue;
            const data = buffer.extract_dup(0, buffer.get_size());
            chunks.push(data);
            size += data.length;
        }
        if (size === 0) return;

        const chunk = new Uint8Array(size);
        let offset = 0;
        for (const data of chunks) {
            chunk.set(data, offset);
            offset += data.length;
        }
        this.#onChunk?.(chunk);
    }

    #stopPulling(): void {
        if (!this.#pullId) return;
        GLib.source_remove(this.#pullId);
        this.#pullId = 0;
    }
}

export class Recorder {
    onFailure: ((message: string) => void) | null = null;
    onLevel: ((source: Source, level: number) => void) | null = null;

    readonly #ended = deferred<void>();
    readonly #pipeline: Pipeline;

    #finishId = 0;

    static async open(file: Gio.File): Promise<Recorder> {
        const path = file.get_path();
        if (!path) throw new Error('the recording has nowhere to go');

        const handlers: Handlers = {onEnd: () => {}, onError: () => {}};
        const pipeline = await Pipeline.launch(
            [
                'audiointerleave name=channels ! audioconvert ! taginject name=tags ! ' +
                    `opusenc bitrate=${OPUS_BITRATE} ! oggmux ! filesink name=file buffer-mode=unbuffered`,
                ...RECORDED.map(branch),
            ].join(' '),
            handlers,
        );
        const recorder = new Recorder(pipeline);
        handlers.onEnd = () => recorder.#ended.resolve();
        handlers.onError = message => recorder.#fail(message);
        handlers.onLevel = ({decibels, element}) => {
            if (element === 'desktop' || element === 'microphone')
                recorder.onLevel?.(element, meterFromDecibels(decibels));
        };

        pipeline.byName('file')?.set_property('location', path);
        pipeline
            .byName('tags')
            ?.set_property('tags', `extended-comment="${CHANNELS_TAG}=${RECORDED.join(',')}"`);
        pipeline.start();
        return recorder;
    }

    private constructor(pipeline: Pipeline) {
        this.#pipeline = pipeline;
    }

    // The end of the stream is what makes the muxer write the last page, so the
    // recording is closed once it has passed through, or has had its chance to.
    async finish(): Promise<void> {
        this.#pipeline.end();
        this.#clearFinish();
        this.#finishId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FINISH_TIMEOUT_MS, () => {
            this.#finishId = 0;
            this.#ended.resolve();
            return GLib.SOURCE_REMOVE;
        });
        await this.#ended.promise;
        this.destroy();
    }

    destroy(): void {
        this.#clearFinish();
        this.#ended.resolve();
        this.#pipeline.destroy();
    }

    #clearFinish(): void {
        if (!this.#finishId) return;
        GLib.source_remove(this.#finishId);
        this.#finishId = 0;
    }

    #fail(message: string): void {
        this.#ended.resolve();
        const onFailure = this.onFailure;
        this.onFailure = null;
        onFailure?.(message);
    }
}

class Playback {
    readonly #ended = deferred<void>();
    readonly #pipeline: Pipeline;
    readonly #prerolled = deferred<void>();
    readonly #release: () => void;

    static async open(
        description: string,
        files: Record<string, Gio.File>,
        cancellable: Gio.Cancellable,
        listeners: Listeners = {},
    ): Promise<Playback> {
        const handlers: Handlers = {...listeners, onEnd: () => {}, onError: () => {}};
        const pipeline = await Pipeline.launch(description, handlers);
        for (const [name, file] of Object.entries(files)) {
            const path = file.get_path();
            if (!path) {
                pipeline.destroy();
                throw new Error(`${file.get_uri()} is not a local file`);
            }
            pipeline.byName(name)?.set_property('location', path);
        }

        const playback = new Playback(pipeline, cancellable);
        handlers.onEnd = () => playback.#ended.resolve();
        handlers.onError = message => playback.#fail(new Error(message));
        handlers.onPrerolled = () => playback.#prerolled.resolve();
        try {
            pipeline.pause();
            await playback.#prerolled.promise;
        } catch (error) {
            playback.destroy();
            throw error;
        }
        return playback;
    }

    private constructor(pipeline: Pipeline, cancellable: Gio.Cancellable) {
        this.#pipeline = pipeline;
        this.#ended.promise.catch(() => {});
        this.#prerolled.promise.catch(() => {});
        this.#release = whenCancelled(cancellable, () => this.#fail(cancellation()));
        if (cancellable.is_cancelled()) this.#fail(cancellation());
    }

    get seconds(): number | null {
        return this.#pipeline.seconds;
    }

    channels(element: string): number | null {
        return this.#pipeline.channels(element);
    }

    async play(stretch: Stretch): Promise<void> {
        this.#pipeline.seek(stretch);
        await this.run();
    }

    async run(): Promise<void> {
        this.#pipeline.start();
        await this.#ended.promise;
    }

    destroy(): void {
        this.#release();
        this.#pipeline.destroy();
    }

    #fail(error: unknown): void {
        this.#ended.reject(error);
        this.#prerolled.reject(error);
    }
}

class Pipeline {
    readonly #bin: Gst.Pipeline;
    readonly #bus: Gst.Bus;
    readonly #gst: Gstreamer;

    #busId: number;

    static async launch(description: string, handlers: Handlers): Promise<Pipeline> {
        const gst = await loadGstreamer();
        for (const element of Object.keys(PACKAGES)) {
            if (description.includes(element) && !gst.ElementFactory.find(element))
                throw new Error(
                    `GStreamer has no ${element} element; install ${PACKAGES[element]}`,
                );
        }
        return new Pipeline(gst, gst.parse_launch(description) as Gst.Pipeline, handlers);
    }

    private constructor(gst: Gstreamer, bin: Gst.Pipeline, handlers: Handlers) {
        this.#bin = bin;
        this.#gst = gst;
        // pipewiresrc stamps each buffer with the monotonic time it was captured
        // at and holds it until the pipeline's clock reaches that time. The clock
        // it offers counts the device's samples and drifts from those stamps, so
        // the hold would grow for as long as the pipeline runs.
        bin.use_clock(gst.SystemClock.obtain());
        this.#bus = bin.get_bus();
        this.#bus.add_signal_watch();
        this.#busId = this.#bus.connect('message', (_bus: Gst.Bus, message: Gst.Message) =>
            this.#onMessage(message, handlers),
        );
    }

    byName(name: string): Gst.Element | null {
        return this.#bin.get_by_name(name);
    }

    get seconds(): number | null {
        const [known, duration] = this.#bin.query_duration(this.#gst.Format.TIME);
        return known && Number(duration) > 0 ? Number(duration) / NS_PER_SECOND : null;
    }

    channels(element: string): number | null {
        const caps = this.byName(element)?.get_static_pad('src')?.get_current_caps();
        const [known, channels] = caps?.get_structure(0)?.get_int('channels') ?? [false, 0];
        return known ? channels : null;
    }

    pause(): void {
        this.#enter(this.#gst.State.PAUSED);
    }

    start(): void {
        this.#enter(this.#gst.State.PLAYING);
    }

    seek(stretch: Stretch): void {
        const {Format, SeekFlags, SeekType} = this.#gst;
        const bounded = Number.isFinite(stretch.end);
        const sought = this.#bin.seek(
            1.0,
            Format.TIME,
            SeekFlags.FLUSH | SeekFlags.ACCURATE,
            SeekType.SET,
            Math.round(stretch.start * NS_PER_SECOND),
            bounded ? SeekType.SET : SeekType.NONE,
            bounded ? Math.round(stretch.end * NS_PER_SECOND) : 0,
        );
        if (!sought) throw new Error('the recording could not be cut');
    }

    end(): void {
        if (this.#busId) this.#bin.send_event(this.#gst.Event.new_eos());
    }

    destroy(): void {
        if (this.#busId) {
            this.#bus.disconnect(this.#busId);
            this.#busId = 0;
            this.#bus.remove_signal_watch();
        }
        this.#bin.set_state(this.#gst.State.NULL);
    }

    #enter(state: Gst.State): void {
        if (this.#bin.set_state(state) !== this.#gst.StateChangeReturn.FAILURE) return;
        const error = this.#bus.pop_filtered(this.#gst.MessageType.ERROR);
        this.destroy();
        throw new Error(error ? reasonOf(error) : 'the audio could not be opened');
    }

    #onMessage(message: Gst.Message, handlers: Handlers): void {
        const {MessageType} = this.#gst;
        switch (message.type) {
            case MessageType.ASYNC_DONE:
                handlers.onPrerolled?.();
                break;
            case MessageType.ELEMENT: {
                const structure = message.get_structure();
                if (structure?.get_name() !== 'level') break;
                const decibels = (structure.get_value('rms') as ValueArray | null)?.get_nth(0);
                const [, streamTime] = structure.get_uint64('stream-time');
                const [, duration] = structure.get_uint64('duration');
                // A stretch a whole number of intervals long ends in an interval
                // of no samples, which level reports with an rms of NaN.
                if (typeof decibels === 'number' && !Number.isNaN(decibels)) {
                    handlers.onLevel?.({
                        decibels,
                        element: message.src?.get_name() ?? '',
                        seconds: (streamTime + duration / 2) / NS_PER_SECOND,
                    });
                }
                break;
            }
            case MessageType.EOS:
                handlers.onEnd();
                break;
            case MessageType.TAG: {
                const tags = message.parse_tag();
                const count = tags.get_tag_size(this.#gst.TAG_EXTENDED_COMMENT);
                for (let index = 0; index < count; index++) {
                    const [found, comment] = tags.get_string_index(
                        this.#gst.TAG_EXTENDED_COMMENT,
                        index,
                    );
                    if (found) handlers.onComment?.(comment);
                }
                break;
            }
            case MessageType.ERROR:
                handlers.onError(reasonOf(message));
                break;
        }
    }
}

function capture(source: Source, properties: string): string {
    return `${CAPTURE} name=${captureName(source)} stream-properties="${properties}"`;
}

function microphoneProperties(): string {
    const target = GLib.getenv('MURMUR_MICROPHONE');
    return target ? `${MOVABLE},target.object=${target}` : MOVABLE;
}

function captureName(source: Source): string {
    return `${source}-capture`;
}

function reasonOf(error: Gst.Message): string {
    const [cause, debug] = error.parse_error();
    const reason = cause?.message ?? debug;
    const element = error.src?.get_name();
    const source = (Object.keys(MISSING) as Source[]).find(each => captureName(each) === element);
    return source && reason.endsWith(NO_DEVICE) ? MISSING[source] : reason;
}

function branch(name: Source, index: number): string {
    const caps = `audio/x-raw,format=F32LE,rate=48000,channels=1,channel-mask=(bitmask)${1 << index}`;
    return (
        `${SOURCES[name]} ! audioconvert ! audioresample ! ${caps} ! ` +
        `level name=${name} interval=${LEVEL_INTERVAL_NS} ! channels.sink_${index}`
    );
}

function only(channel: Channel): string {
    const row = Array.from(
        {length: channel.of},
        (_, index) => `(float)${index === channel.index ? '1.0' : '0.0'}`,
    );
    return `audioconvert mix-matrix=<<${row.join(',')}>> ! audio/x-raw,channels=1`;
}

function channelsOf(comments: string[], count: number | null): Source[] | null {
    const prefix = `${CHANNELS_TAG}=`;
    const declared = comments
        .find(comment => comment.toUpperCase().startsWith(prefix))
        ?.slice(prefix.length)
        .split(',');
    if (!declared || declared.length < 2 || declared.length !== count) return null;
    return declared.every(isSource) ? declared : null;
}

function isSource(name: string): name is Source {
    return Object.hasOwn(SOURCES, name);
}

// The action signal needs none of GstApp's bindings, which a system can have
// GStreamer without.
interface AppSink {
    emit(signal: 'try-pull-sample', timeoutNs: number): Gst.Sample | null;
}

function pullSample(sink: Gst.Element): Gst.Sample | null {
    return (sink as unknown as AppSink).emit('try-pull-sample', 0);
}

// Loaded when audio is first asked for rather than with the extension, so a
// system without GStreamer is told so when it presses a shortcut instead of
// finding an extension that fails to load.
function loadGstreamer(): Promise<Gstreamer> {
    gstreamer ??= import('gi://Gst').then(
        ({default: gst}) => {
            if (!gst.is_initialized()) gst.init([]);
            return gst;
        },
        (error: unknown) => {
            gstreamer = null;
            throw new Error(`GStreamer is not installed: ${errorMessage(error)}`);
        },
    );
    return gstreamer;
}
