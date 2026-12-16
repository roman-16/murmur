import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gvc from 'gi://Gvc';

import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

import {errorMessage, isCancelled} from '../errors.js';
import type {MediaChoice} from '../settings.js';
import {appOf, MediaPlayers, sameApp} from './media.js';

const FADE_MS = 250;
const FADE_STEPS = 8;
const SETTLE_US = GLib.USEC_PER_SEC;

type Closed = {last: number; original: number};

type Quieted = {app: string; closed: Closed | null; original: number | null; remembered: boolean};

type Lowered = {joinedUs: number | null; original: number; ours: number[]; quieted: Quieted};

type Owed = Closed & {app: string};

type Quieting = Exclude<MediaChoice, 'keep-playing'>;

export class MediaQuieter {
    readonly #arrivals = new Map<number, number>();
    readonly #lowered = new Map<number, Lowered>();
    readonly #paused = new Map<string, {seenPaused: boolean}>();

    #cancellable: Gio.Cancellable | null = null;
    #fadeId = 0;
    #goal = 1;
    #level = 0;
    #media: MediaPlayers | null = null;
    #mixer: Gvc.MixerControl | null = null;
    #mixerIds: number[] = [];
    #owed: Owed[] = [];
    #quieted: Quieted[] = [];

    quiet(choice: Quieting): void {
        this.#putBack();
        const cancellable = new Gio.Cancellable();
        this.#cancellable = cancellable;
        this.#start(choice, cancellable).catch(error => {
            if (!isCancelled(error))
                console.error(`murmur: media while dictating: ${errorMessage(error)}`);
        });
    }

    restore(): void {
        this.#cancellable?.cancel();
        this.#resume();
        if (this.#lowered.size === 0) {
            this.#clearFade();
            this.#end();
            return;
        }
        this.#goal = 0;
        this.#fade();
    }

    destroy(): void {
        this.#putBack();
        this.#owed = [];
        this.#unwatch();
    }

    async #start(choice: Quieting, cancellable: Gio.Cancellable): Promise<void> {
        const media = await MediaPlayers.open(cancellable);
        if (cancellable.is_cancelled()) {
            media.destroy();
            return;
        }
        const playing = media.players.filter(player => player.status === 'Playing');
        if (choice === 'pause') {
            this.#media = media;
            for (const player of playing.filter(each => each.canPause)) {
                media.pause(player.name);
                this.#paused.set(player.name, {seenPaused: false});
            }
            media.onChanged = () => this.#followPaused();
            return;
        }

        media.destroy();
        const mixer = getMixerControl();
        if (mixer.get_state() !== Gvc.MixerControlState.READY || playing.length === 0)
            return;
        this.#watch(mixer);
        for (const stream of mixer.get_sink_inputs())
            this.#repay(stream);
        this.#goal = 1;
        this.#level = 0;
        this.#quieted = playing.map(player => ({
            app: player.app,
            closed: null,
            original: this.#takeOwed(player.app)?.original ?? null,
            remembered: false,
        }));
        for (const stream of mixer.get_sink_inputs())
            this.#lower(stream, null);
        this.#fade();
    }

    #followPaused(): void {
        const statuses =
            new Map(this.#media?.players.map(player => [player.name, player.status] as const));
        for (const [name, paused] of this.#paused) {
            const status = statuses.get(name);
            if (status === 'Paused')
                paused.seenPaused = true;
            else if (status !== 'Playing' || paused.seenPaused)
                this.#paused.delete(name);
        }
    }

    #resume(): void {
        this.#followPaused();
        for (const name of this.#paused.keys())
            this.#media?.play(name);
        this.#paused.clear();
    }

    #lower(stream: Gvc.MixerStream, joinedUs: number | null): boolean {
        const app = playbackApp(stream);
        const quieted = app ? this.#quieted.find(each => sameApp(each.app, app)) : undefined;
        if (!quieted)
            return false;
        const original = joinedUs !== null && quieted.original !== null
            ? quieted.original
            : stream.volume;
        quieted.original ??= original;
        this.#lowered.set(stream.get_id(), {joinedUs, original, ours: [stream.volume], quieted});
        return true;
    }

    #setLevel(level: number): void {
        this.#level = level;
        for (const id of this.#lowered.keys())
            this.#apply(id);
    }

    #apply(id: number): void {
        const lowered = this.#lowered.get(id);
        if (!lowered)
            return;
        const {quieted} = lowered;
        const stream = this.#mixer?.lookup_stream_id(id) as Gvc.MixerStream | null | undefined;
        if (!stream) {
            quieted.closed = {last: lowered.ours.at(-1) ?? lowered.original, original: lowered.original};
            this.#lowered.delete(id);
            return;
        }
        if (!this.#near(stream.volume, lowered.ours) && !settling(lowered.joinedUs)) {
            quieted.original = stream.volume;
            quieted.remembered = true;
            this.#lowered.delete(id);
            return;
        }
        const volume = Math.round(lowered.original * (1 - this.#level / 2));
        lowered.ours = [lowered.ours.at(-1) ?? volume, volume];
        stream.volume = volume;
        stream.push_volume();
        if (this.#level === 0)
            quieted.remembered = true;
    }

    // PipeWire remembers the last volume set on an application's stream and gives
    // it to the next one the application opens, so a stream that closes while
    // lowered leaves the lowered volume behind until it is set on a new stream.
    #repay(stream: Gvc.MixerStream): void {
        const app = playbackApp(stream);
        const index = app ? this.#owed.findIndex(each => sameApp(each.app, app)) : -1;
        const owed = this.#owed[index];
        if (!owed)
            return;
        if (this.#near(stream.volume, [owed.last])) {
            stream.volume = owed.original;
            stream.push_volume();
        } else if (settling(this.#arrivals.get(stream.get_id()) ?? null)) {
            return;
        }
        this.#owed.splice(index, 1);
    }

    #takeOwed(app: string): Owed | undefined {
        const index = this.#owed.findIndex(each => sameApp(each.app, app));
        return index < 0 ? undefined : this.#owed.splice(index, 1)[0];
    }

    #near(volume: number, ours: number[]): boolean {
        const near = (this.#mixer?.get_vol_max_norm() ?? 0) / 1024;
        return ours.some(each => Math.abs(volume - each) <= near);
    }

    #fade(): void {
        this.#clearFade();
        this.#fadeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.round(FADE_MS / FADE_STEPS), () => {
            const step = Math.sign(this.#goal - this.#level) / FADE_STEPS;
            const level = step > 0
                ? Math.min(this.#goal, this.#level + step)
                : Math.max(this.#goal, this.#level + step);
            this.#setLevel(level);
            if (level !== this.#goal)
                return GLib.SOURCE_CONTINUE;
            this.#fadeId = 0;
            if (level === 0)
                this.#end();
            return GLib.SOURCE_REMOVE;
        });
    }

    #clearFade(): void {
        if (!this.#fadeId)
            return;
        GLib.source_remove(this.#fadeId);
        this.#fadeId = 0;
    }

    #putBack(): void {
        this.#cancellable?.cancel();
        this.#clearFade();
        this.#resume();
        this.#setLevel(0);
        this.#end();
    }

    #end(): void {
        for (const {app, closed, remembered} of this.#quieted) {
            if (closed && !remembered)
                this.#owed.push({app, ...closed});
        }
        this.#quieted = [];
        this.#lowered.clear();
        this.#paused.clear();
        this.#media?.destroy();
        this.#media = null;
        this.#unwatchIfIdle();
    }

    #watch(mixer: Gvc.MixerControl): void {
        if (this.#mixer)
            return;
        this.#mixer = mixer;
        this.#mixerIds = [
            mixer.connect('stream-added', (_mixer, id) => {
                const stream = mixer.lookup_stream_id(id) as Gvc.MixerStream | null;
                if (!stream)
                    return;
                const now = GLib.get_monotonic_time();
                this.#arrivals.set(id, now);
                if (this.#lower(stream, now)) {
                    this.#apply(id);
                    return;
                }
                this.#repay(stream);
                this.#unwatchIfIdle();
            }),
            mixer.connect('stream-changed', (_mixer, id) => {
                const stream = mixer.lookup_stream_id(id) as Gvc.MixerStream | null;
                const lowered = this.#lowered.get(id);
                if (!stream)
                    return;
                if (lowered) {
                    if (settling(lowered.joinedUs) && !this.#near(stream.volume, lowered.ours))
                        this.#apply(id);
                    return;
                }
                this.#repay(stream);
                this.#unwatchIfIdle();
            }),
            mixer.connect('stream-removed', (_mixer, id) => {
                this.#arrivals.delete(id);
            }),
        ];
    }

    #unwatchIfIdle(): void {
        if (this.#owed.length === 0 && this.#quieted.length === 0)
            this.#unwatch();
    }

    #unwatch(): void {
        for (const id of this.#mixerIds.splice(0))
            this.#mixer?.disconnect(id);
        this.#mixer = null;
        this.#arrivals.clear();
    }
}

function playbackApp(stream: Gvc.MixerStream): string | null {
    if (!(stream instanceof Gvc.MixerSinkInput) || stream.is_event_stream)
        return null;
    return appOf(stream);
}

function settling(sinceUs: number | null): boolean {
    return sinceUs !== null && GLib.get_monotonic_time() - sinceUs < SETTLE_US;
}
