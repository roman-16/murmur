import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {errorMessage} from '../errors.js';
import type {History} from '../history.js';
import {Key, readDictationConfig} from '../settings.js';
import type {Engine} from '../transcription/engine.js';
import {setupNeeded} from '../transcription/setup.js';
import {copyText} from './clipboard.js';
import {clock} from './clock.js';
import {DictationIndicator} from './dictation-indicator.js';
import {type Destination, FocusTracker} from './focus.js';
import {insertText, typingPace, type Pace} from './insertion.js';
import {heldModifiers, untilModifiers} from './keys.js';
import {notify} from './notify.js';
import {MediaQuieter} from './media-quieter.js';
import {MurmurPanel, type PanelAction} from './panel.js';
import {Session} from './session.js';
import type {SetupNotices} from './setup-notices.js';

const HOLD_MS = 500;

type Hold = {cancellable: Gio.Cancellable; startUs: number};

export class Dictation {
    readonly #engine: Engine;
    readonly #focusTracker: FocusTracker;
    readonly #history: History;
    readonly #lifetime = new Gio.Cancellable();
    readonly #media = new MediaQuieter();
    readonly #notices: SetupNotices;
    readonly #settings: Gio.Settings;

    #cancellable: Gio.Cancellable | null = null;
    #copyRequested = false;
    #countdownId = 0;
    #deadlineUs = 0;
    #hold: Hold | null = null;
    #indicator: DictationIndicator | null = null;
    #panel: MurmurPanel | null = null;
    #session: Session | null = null;
    #starting = false;

    constructor(
        settings: Gio.Settings, history: History, engine: Engine, notices: SetupNotices) {
        this.#engine = engine;
        this.#focusTracker = new FocusTracker();
        this.#history = history;
        this.#notices = notices;
        this.#settings = settings;
    }

    destroy(): void {
        this.#lifetime.cancel();
        this.cancel();
        this.#media.destroy();
        this.#focusTracker.destroy();
    }

    async press(): Promise<void> {
        if (this.#session) {
            this.#stop();
            return;
        }
        if (this.#starting)
            return;

        this.#startHold();
        const config = readDictationConfig(this.#settings);
        this.#starting = true;
        try {
            const setup = await setupNeeded(config.provider, this.#engine);
            if (this.#lifetime.is_cancelled())
                return;
            if (setup) {
                this.#endHold();
                this.#notices.show(setup);
                return;
            }
        } finally {
            this.#starting = false;
        }

        const focusTracker = this.#focusTracker;
        this.#copyRequested = false;
        if (config.media !== 'keep-playing')
            this.#media.quiet(config.media);

        const panel = new MurmurPanel({collapsed: !config.showPanel});
        panel.destination = focusTracker.current();
        panel.onAction = action => this.#onPanelAction(action);
        this.#panel = panel;

        const indicator = new DictationIndicator();
        indicator.onToggle = () => panel.toggle();
        this.#indicator = indicator;

        focusTracker.onChanged = () => {
            panel.destination = focusTracker.current();
        };

        const cancellable = new Gio.Cancellable();
        this.#cancellable = cancellable;
        let heard = '';
        const session = new Session(config, this.#engine, {
            onLevel: level => {
                panel.level = level;
            },
            onPartial: text => {
                heard = text;
                panel.transcript = text;
            },
            onSilence: () => this.#stop(),
        }, cancellable);
        this.#session = session;
        this.#startCountdown(config.maxSeconds);

        try {
            const transcript = await session.run();
            const destination: Destination =
                this.#copyRequested ? {kind: 'clipboard'} : focusTracker.current();
            await this.#deliver(transcript, destination, typingPace(config.typingSpeed),
                cancellable);
        } catch (error) {
            this.#closeUi();
            if (!cancellable.is_cancelled()) {
                const reason = errorMessage(error);
                notify({
                    body: this.#keepHeard(heard)
                        ? `${reason}\nWhat was transcribed so far is on the clipboard.`
                        : reason,
                    title: 'The dictation failed',
                });
            }
        } finally {
            if (this.#session === session) {
                this.#session = null;
                this.#cancellable = null;
            }
        }
    }

    release(): void {
        const hold = this.#hold;
        if (!hold)
            return;
        this.#endHold();
        if (this.#session && GLib.get_monotonic_time() - hold.startUs >= HOLD_MS * 1000)
            this.#stop();
    }

    cancel(): void {
        this.#cancellable?.cancel();
        this.#closeUi();
    }

    async #deliver(
        transcript: string, destination: Destination, pace: Pace,
        cancellable: Gio.Cancellable): Promise<void> {
        this.#endListening();
        this.#panel?.releaseKeyboard();

        if (!transcript.trim()) {
            this.#closeUi();
            return;
        }
        this.#remember(transcript, destination);

        if (destination.kind === 'clipboard') {
            copyText(transcript);
            this.#panel?.showResult('Copied to the clipboard');
            return;
        }

        await untilModifiers(held => held === 0, cancellable);
        this.#closeUi();
        await insertText(transcript, pace, cancellable);
    }

    #remember(transcript: string, destination: Destination): void {
        if (!this.#settings.get_boolean(Key.rememberDictations))
            return;
        if (destination.kind === 'field' && destination.password)
            return;
        this.#history.append(transcript, this.#settings.get_int(Key.keptDictations))
            .catch(error => console.error(`murmur: history: ${errorMessage(error)}`));
    }

    #keepHeard(heard: string): boolean {
        const destination = this.#focusTracker.current();
        if (!heard || (destination.kind === 'field' && destination.password))
            return false;
        copyText(heard);
        this.#remember(heard, destination);
        return true;
    }

    #onPanelAction(action: PanelAction): void {
        if (action === 'cancel') {
            this.cancel();
            return;
        }
        this.#copyRequested = action === 'copy';
        this.#stop();
    }

    // Mutter matches a key's release by the modifiers still held, so a shortcut
    // whose modifier comes up first never hears its key come up: the modifiers
    // the press was made with are watched for that.
    #startHold(): void {
        this.#endHold();
        const modifiers = heldModifiers();
        const hold = {cancellable: new Gio.Cancellable(), startUs: GLib.get_monotonic_time()};
        this.#hold = hold;
        if (!modifiers)
            return;
        untilModifiers(held => (held & modifiers) !== modifiers, hold.cancellable).then(() => {
            if (this.#hold === hold)
                this.release();
        }, () => {});
    }

    #endHold(): void {
        this.#hold?.cancellable.cancel();
        this.#hold = null;
    }

    #stop(): void {
        this.#endHold();
        this.#clearCountdown();
        this.#media.restore();
        if (this.#panel) {
            this.#panel.status = 'Finishing…';
            this.#panel.countdown = '';
        }
        this.#session?.stop();
    }

    #closeUi(): void {
        this.#endListening();
        this.#panel?.destroy();
        this.#panel = null;
    }

    #endListening(): void {
        this.#endHold();
        this.#clearCountdown();
        this.#media.restore();
        this.#indicator?.destroy();
        this.#indicator = null;
        this.#focusTracker.onChanged = null;
    }

    #startCountdown(maxSeconds: number): void {
        this.#deadlineUs = GLib.get_monotonic_time() + maxSeconds * 1000000;
        this.#tick();
    }

    #tick(): void {
        const remainingUs = this.#deadlineUs - GLib.get_monotonic_time();
        const remaining = Math.max(0, Math.ceil(remainingUs / 1000000));
        const text = clock(remaining);
        if (this.#panel)
            this.#panel.countdown = text;
        if (this.#indicator)
            this.#indicator.countdown = text;

        if (remaining <= 0) {
            this.#stop();
            return;
        }
        this.#clearCountdown();
        this.#countdownId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            this.#countdownId = 0;
            this.#tick();
            return GLib.SOURCE_REMOVE;
        });
    }

    #clearCountdown(): void {
        if (!this.#countdownId)
            return;
        GLib.source_remove(this.#countdownId);
        this.#countdownId = 0;
    }
}
