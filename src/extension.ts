import Clutter from 'gi://Clutter';
import type Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {errorMessage} from './lib/errors.js';
import {History} from './lib/history.js';
import {Key, loneModifier, readAccelerator, type ShortcutKey} from './lib/settings.js';
import {MurmurBus} from './lib/shell/bus.js';
import {Dictation} from './lib/shell/dictation.js';
import {withdrawAll} from './lib/shell/notify.js';
import {Recordings} from './lib/shell/recording.js';
import {SetupNotices} from './lib/shell/setup-notices.js';
import {Engine} from './lib/transcription/engine.js';

const SHORTCUTS: ShortcutKey[] = [Key.toggleDictation, Key.toggleRecording];

type Shortcut = {flags: Meta.KeyBindingFlags; run: () => Promise<void> | undefined};

// The type definitions declare the session mode without the fields of the mode
// it is in, which the shell merges into it.
function screenLocked(): boolean {
    return (Main.sessionMode as typeof Main.sessionMode & {isLocked: boolean}).isLocked;
}

export default class MurmurExtension extends Extension {
    readonly #bound = new Set<ShortcutKey>();

    #bus: MurmurBus | null = null;
    #dictation: Dictation | null = null;
    #engine: Engine | null = null;
    #history: History | null = null;
    #notices: SetupNotices | null = null;
    #recordings: Recordings | null = null;
    #sessionModeId = 0;
    #settings: Gio.Settings | null = null;
    #settingsChangedIds: number[] = [];

    enable(): void {
        const settings = this.getSettings();
        this.#settings = settings;
        this.#history = new History(this.uuid);
        this.#engine = new Engine(this);
        this.#notices = new SetupNotices(this.#engine);
        this.#recordings = new Recordings(settings, this.uuid, this.#engine, this.#notices);
        this.#bus = new MurmurBus(this.#recordings);

        this.#settingsChangedIds = SHORTCUTS.map(key =>
            settings.connect(`changed::${key}`, () => this.#syncShortcuts()),
        );
        this.#sessionModeId = Main.sessionMode.connect('updated', () => this.#syncLock());
        this.#syncLock();

        const report = (error: unknown) =>
            console.error(`murmur: recording: ${errorMessage(error)}`);
        this.#recordings.carryOn();
        this.#recordings.offerUntranscribed().catch(report);
        this.#recordings.forgetVanished().catch(report);
    }

    disable(): void {
        // session-modes lists unlock-dialog because a recording has to carry on
        // while the screen is locked: a meeting is recorded with the screen
        // locked. Everything that listens to the keyboard - the shortcuts, and
        // the dictation with its eye on the focused field - is let go of on the
        // lock screen, which #syncLock sees to.
        if (this.#sessionModeId) {
            Main.sessionMode.disconnect(this.#sessionModeId);
            this.#sessionModeId = 0;
        }
        for (const id of this.#settingsChangedIds) this.#settings?.disconnect(id);
        this.#settingsChangedIds = [];
        this.#unbindShortcuts();

        this.#bus?.destroy();
        this.#bus = null;
        this.#dictation?.destroy();
        this.#dictation = null;
        this.#recordings?.destroy();
        this.#recordings = null;
        this.#notices?.destroy();
        this.#notices = null;
        this.#engine = null;
        withdrawAll();
        this.#history = null;
        this.#settings = null;
    }

    // Public so anything inside the shell process can start a dictation, the
    // demo recording included: a virtual keyboard cannot reach a compositor
    // keybinding while a client window holds the focus.
    async dictate(): Promise<void> {
        await this.#dictation?.press();
    }

    // A dictation types into whatever has the focus, which on the lock screen is
    // the password field, so locking the screen ends one.
    #syncLock(): void {
        const locked = screenLocked();
        if (locked) {
            this.#dictation?.destroy();
            this.#dictation = null;
        } else if (
            !this.#dictation &&
            this.#settings &&
            this.#history &&
            this.#engine &&
            this.#notices
        ) {
            this.#dictation = new Dictation(
                this.#settings,
                this.#history,
                this.#engine,
                this.#notices,
            );
        }
        if (this.#recordings) this.#recordings.locked = locked;
        this.#syncShortcuts();
    }

    #syncShortcuts(): void {
        this.#unbindShortcuts();
        const settings = this.#settings;
        if (!settings || screenLocked()) return;

        const shortcuts: Record<ShortcutKey, Shortcut> = {
            [Key.toggleDictation]: {
                flags:
                    Meta.KeyBindingFlags.IGNORE_AUTOREPEAT | Meta.KeyBindingFlags.TRIGGER_RELEASE,
                run: () => this.#onDictationKey(),
            },
            [Key.toggleRecording]: {
                flags: Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                run: () => this.#recordings?.toggle(),
            },
        };
        const modes = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
        for (const key of SHORTCUTS) {
            if (settings.get_strv(key).length === 0) continue;
            const {flags, run} = shortcuts[key];
            const id = Main.wm.addKeybinding(key, settings, flags, modes, () => {
                run()?.catch(error => console.error(`murmur: ${errorMessage(error)}`));
            });
            if (id) this.#bound.add(key);
        }
    }

    // GNOME 47 hands a keybinding's handler no event, so whether the key went
    // down or came up is read from the event being processed.
    #onDictationKey(): Promise<void> | undefined {
        const dictation = this.#dictation;
        const settings = this.#settings;
        if (!dictation || !settings) return undefined;
        if (Clutter.get_current_event().type() === Clutter.EventType.KEY_RELEASE) {
            dictation.release();
            return undefined;
        }
        const modifier = loneModifier(readAccelerator(settings, Key.toggleDictation));
        if (!modifier) return dictation.press();
        dictation.pressAlone(modifier);
        return undefined;
    }

    #unbindShortcuts(): void {
        for (const key of this.#bound) Main.wm.removeKeybinding(key);
        this.#bound.clear();
    }
}
