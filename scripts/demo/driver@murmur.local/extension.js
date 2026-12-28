import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const MURMUR_UUID = 'murmur@roman-16.github.io';
const POLL_MS = 250;
const LEAD_MS = 2000;
const RECORD_MS = 4500;
const INSERT_MS = 2500;

export default class DemoDriver extends Extension {
    #overviewId = 0;
    #timeouts = [];
    #voice = null;

    enable() {
        // The session opens in the overview and returns to it whenever a window
        // closes, which is not what the take should show.
        this.#overviewId = Main.overview.connect('showing', () => Main.overview.hide());

        this.#whenStaged(() => {
            this.#mark('DEMO_READY_FILE');
            this.#whenRecording(() =>
                this.#at(LEAD_MS, () => {
                    this.#speak();
                    this.#dictate();
                    this.#at(RECORD_MS, () => this.#dictate());
                    this.#at(RECORD_MS + INSERT_MS, () => this.#mark('DEMO_DONE_FILE'));
                }),
            );
        });
    }

    disable() {
        if (this.#overviewId) {
            Main.overview.disconnect(this.#overviewId);
            this.#overviewId = 0;
        }
        for (const id of this.#timeouts) GLib.source_remove(id);
        this.#timeouts = [];
        this.#voice?.force_exit();
        this.#voice = null;
    }

    #whenRecording(action) {
        const marker = GLib.getenv('DEMO_RECORDING_FILE');
        if (!marker || GLib.file_test(marker, GLib.FileTest.EXISTS)) {
            action();
            return;
        }
        this.#at(POLL_MS, () => this.#whenRecording(action));
    }

    // The session opens in the overview, where the application window is only
    // a thumbnail, and the recorder films from its first frame, so it is told
    // to start only once that window has the focus on a desktop of its own.
    #whenStaged(action) {
        if (Main.overview.visible) Main.overview.hide();

        const window = global
            .get_window_actors()
            .map(actor => actor.meta_window)
            .find(candidate => candidate.window_type === Meta.WindowType.NORMAL);

        if (window && !Main.overview.visible && global.display.focus_window === window) {
            action();
            return;
        }

        window?.activate(global.get_current_time());
        this.#at(POLL_MS, () => this.#whenStaged(action));
    }

    #at(milliseconds, action) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => {
            this.#timeouts = this.#timeouts.filter(other => other !== id);
            action();
            return GLib.SOURCE_REMOVE;
        });
        this.#timeouts.push(id);
    }

    #speak() {
        const voice = GLib.getenv('DEMO_VOICE');
        const target = GLib.getenv('DEMO_VOICE_TARGET');
        if (!voice || !target) {
            console.error('demo driver: no voice to play');
            return;
        }
        this.#voice = Gio.Subprocess.new(
            ['pw-cat', '--playback', '--target', target, voice],
            Gio.SubprocessFlags.NONE,
        );
    }

    // A virtual keyboard cannot reach a compositor keybinding while a client
    // window holds the focus, so the take starts and stops at the entry point
    // the shortcut would have called.
    #dictate() {
        const murmur = Main.extensionManager.lookup(MURMUR_UUID)?.stateObj;
        if (!murmur) {
            console.error('demo driver: murmur is not loaded');
            return;
        }
        murmur.dictate().catch(error => console.error(`demo driver: ${error}`));
    }

    #mark(variable) {
        const marker = GLib.getenv(variable);
        if (marker) GLib.file_set_contents(marker, '');
    }
}
