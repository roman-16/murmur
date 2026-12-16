import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {errorMessage} from '../errors.js';
import type {History} from '../history.js';
import {Key, type LoneModifier, readDictationConfig} from '../settings.js';
import type {Engine} from '../transcription/engine.js';
import {setupNeeded} from '../transcription/setup.js';
import {Bubble} from './bubble.js';
import {copyText} from './clipboard.js';
import {type DictationAction, DictationIndicator} from './dictation-indicator.js';
import {type Destination, FocusTracker} from './focus.js';
import {insertText, typingPace, type Pace} from './insertion.js';
import {heldModifiers, LonePress, untilModifiers} from './keys.js';
import {notify} from './notify.js';
import {MediaQuieter} from './media-quieter.js';
import {Session} from './session.js';
import type {SetupNotices} from './setup-notices.js';

const HOLD_MS = 500;

type Hold = {cancellable: Gio.Cancellable; startUs: number};

type HeldSince = {modifiers: number; startUs: number};

function report(error: unknown): void {
    console.error(`murmur: ${errorMessage(error)}`);
}

export class Dictation {
    readonly #engine: Engine;
    readonly #focusTracker: FocusTracker;
    readonly #history: History;
    readonly #lifetime = new Gio.Cancellable();
    readonly #media = new MediaQuieter();
    readonly #notices: SetupNotices;
    readonly #settings: Gio.Settings;

    #bubble: Bubble | null = null;
    #cancellable: Gio.Cancellable | null = null;
    #deadlineId = 0;
    #fixedDestination: Destination | null = null;
    #hold: Hold | null = null;
    #indicator: DictationIndicator | null = null;
    #lonePress: LonePress | null = null;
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
        this.#lonePress?.destroy();
        this.#lonePress = null;
        this.cancel();
        this.#media.destroy();
        this.#focusTracker.destroy();
    }

    async press(): Promise<void> {
        if (this.#session) {
            this.#stop();
            return;
        }
        await this.#start({modifiers: heldModifiers(), startUs: GLib.get_monotonic_time()});
    }

    // Applications get the modifier as a modifier too, so it counts once it is
    // clearly alone: up again with nothing else pressed, a tap, or held a moment
    // with nothing else pressed. A key pressed while it is held makes it a
    // shortcut after all, and what was said meanwhile goes nowhere.
    pressAlone(modifier: LoneModifier): void {
        this.#lonePress?.destroy();
        const press = new LonePress(modifier, {
            onAlone: () => {
                if (this.#session)
                    this.#stop();
                else
                    this.#start({modifiers: 0, startUs: press.startUs}).catch(report);
            },
            onInterrupted: () => {
                this.#lonePress = null;
                if (this.#hold)
                    this.cancel();
            },
            onReleased: alone => {
                this.#lonePress = null;
                if (alone)
                    this.release();
                else if (this.#session)
                    this.#stop();
                else
                    this.#start(null).catch(report);
            },
        });
        this.#lonePress = press;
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

    async #start(held: HeldSince | null): Promise<void> {
        if (this.#starting)
            return;

        if (held)
            this.#startHold(held);
        else
            this.#endHold();
        const cancellable = new Gio.Cancellable();
        this.#cancellable = cancellable;
        const config = readDictationConfig(this.#settings);
        this.#starting = true;
        try {
            const setup = await setupNeeded(config.provider, this.#engine);
            const abandoned = this.#lifetime.is_cancelled() || cancellable.is_cancelled();
            if (abandoned || setup) {
                this.#endHold();
                this.#cancellable = null;
                if (!abandoned && setup)
                    this.#notices.show(setup);
                return;
            }
        } finally {
            this.#starting = false;
        }

        const focusTracker = this.#focusTracker;
        this.#fixedDestination = null;
        if (config.media !== 'keep-playing')
            this.#media.quiet(config.media);

        this.#bubble?.destroy();
        const bubble = new Bubble(config.bubblePosition);
        this.#bubble = bubble;

        const indicator = new DictationIndicator();
        indicator.destination = focusTracker.current();
        indicator.onAction = action => this.#onAction(action);
        this.#indicator = indicator;

        focusTracker.onChanged = () => {
            indicator.destination = focusTracker.current();
        };

        let heard = '';
        const session = new Session(config, this.#engine, {
            onLevel: level => {
                bubble.level = level;
            },
            onPartial: text => {
                heard = text;
                bubble.words = text;
            },
            onSilence: () => this.#stop(),
        }, cancellable);
        this.#session = session;
        this.#startDeadline(config.maxSeconds);

        try {
            const transcript = await session.run();
            await this.#deliver(transcript, this.#destination(indicator),
                typingPace(config.typingSpeed), cancellable);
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

    #destination(indicator: DictationIndicator): Destination {
        if (this.#fixedDestination)
            return this.#fixedDestination;
        return indicator.menuOpen ? indicator.destination : this.#focusTracker.current();
    }

    async #deliver(
        transcript: string, destination: Destination, pace: Pace,
        cancellable: Gio.Cancellable): Promise<void> {
        this.#endListening();

        if (!transcript.trim()) {
            this.#closeUi();
            return;
        }
        this.#remember(transcript, destination);

        if (destination.kind === 'clipboard') {
            copyText(transcript);
            this.#bubble?.showResult('Copied to the clipboard');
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

    #onAction(action: DictationAction): void {
        if (action === 'cancel') {
            this.cancel();
            return;
        }
        // The field has its text input back only a while after the menu closes.
        this.#fixedDestination =
            action === 'copy' ? {kind: 'clipboard'} : this.#indicator?.destination ?? null;
        this.#stop();
    }

    // Mutter matches a key's release by the modifiers still held, so a shortcut
    // whose modifier comes up first never hears its key come up: the modifiers
    // the press was made with are watched for that.
    #startHold({modifiers, startUs}: HeldSince): void {
        this.#endHold();
        const hold = {cancellable: new Gio.Cancellable(), startUs};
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
        this.#clearDeadline();
        this.#media.restore();
        if (this.#indicator?.menuOpen)
            this.#fixedDestination ??= this.#indicator.destination;
        this.#bubble?.transcribing();
        this.#indicator?.transcribing();
        this.#session?.stop();
    }

    #closeUi(): void {
        this.#endListening();
        this.#bubble?.destroy();
        this.#bubble = null;
    }

    #endListening(): void {
        this.#endHold();
        this.#clearDeadline();
        this.#media.restore();
        this.#indicator?.destroy();
        this.#indicator = null;
        this.#focusTracker.onChanged = null;
    }

    #startDeadline(maxSeconds: number): void {
        this.#clearDeadline();
        this.#deadlineId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, maxSeconds, () => {
            this.#deadlineId = 0;
            this.#stop();
            return GLib.SOURCE_REMOVE;
        });
    }

    #clearDeadline(): void {
        if (!this.#deadlineId)
            return;
        GLib.source_remove(this.#deadlineId);
        this.#deadlineId = 0;
    }
}
