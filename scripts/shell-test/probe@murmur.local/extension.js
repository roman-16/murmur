import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {Spinner} from 'resource:///org/gnome/shell/ui/animation.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// In preference order, and every one of them a client that reports a focused
// text field: an editor with the caret in its document, a terminal whenever it
// is focused.
const CLIENT_APPS = [
    'org.gnome.TextEditor.desktop',
    'org.gnome.gedit.desktop',
    'org.gnome.Console.desktop',
    'org.gnome.Ptyxis.desktop',
    'org.gnome.Terminal.desktop',
];
const FIELD = {app: 'Text Editor', kind: 'field', password: false};
const HOLD_MS = 1500;
const KEY_STEP_US = 20000;
const MODIFIER_KEYS = {
    Alt: Clutter.KEY_Alt_L,
    Control: Clutter.KEY_Control_L,
    Shift: Clutter.KEY_Shift_L,
    Super: Clutter.KEY_Super_L,
};
const MURMUR_UUID = 'murmur@roman-16.github.io';
const QUICK_MS = 80;
const SETTLE_MS = 400;
const WINDOW_TRIES = 30;

export default class Probe extends Extension {
    #app = null;
    #bubble = null;
    #failures = [];
    #keyboard = null;
    #passes = 0;
    #pointer = null;
    #client = null;
    #startupId = 0;
    #timeouts = [];

    enable() {
        Main.overview.hide();
        Main.overview.connect('showing', () => Main.overview.hide());
        const seat = global.stage.context.get_backend().get_default_seat();
        this.#keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this.#pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const start = () =>
            this.#after(SETTLE_MS, () => {
                this.#run().catch(error => {
                    this.#fail('the probe itself', `${error}\n${error.stack}`);
                    this.#report();
                });
            });
        // A shortcut pressed before the shell's startup animation has finished
        // starts nothing.
        if (Main.layoutManager._startingUp)
            this.#startupId = Main.layoutManager.connect('startup-complete', start);
        else start();
    }

    disable() {
        if (this.#startupId) {
            Main.layoutManager.disconnect(this.#startupId);
            this.#startupId = 0;
        }
        for (const id of this.#timeouts) GLib.source_remove(id);
        this.#timeouts = [];
        this.#bubble?.destroy();
        this.#bubble = null;
        this.#app?.request_quit();
        this.#app = null;
    }

    #ok(what, condition, detail = '') {
        if (condition) {
            this.#passes++;
            console.error(`PROBE-PASS ${what}`);
        } else {
            this.#fail(what, detail);
        }
    }

    #fail(what, detail) {
        this.#failures.push(what);
        console.error(`PROBE-FAIL ${what}${detail ? `: ${detail}` : ''}`);
    }

    #report() {
        const marker = GLib.getenv('PROBE_RESULT');
        const summary = `${this.#passes} passed, ${this.#failures.length} failed`;
        console.error(`PROBE-DONE ${summary}`);
        if (marker) GLib.file_set_contents(marker, `${this.#failures.length}\n${summary}\n`);
        this.#after(SETTLE_MS, () => global.context.terminate());
    }

    #after(milliseconds, action) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => {
            this.#timeouts = this.#timeouts.filter(other => other !== id);
            action();
            return GLib.SOURCE_REMOVE;
        });
        this.#timeouts.push(id);
    }

    #settle(milliseconds = SETTLE_MS) {
        return new Promise(resolve => this.#after(milliseconds, resolve));
    }

    // A press that never lands is a test that cannot fail, so the pointer is
    // warped first: a virtual device alone leaves the pointer where it was and
    // the click is delivered to whatever is under it, which is nothing.
    // Warping alone delivers no crossing, so an actor the pointer is warped onto
    // never receives enter and reads as unhovered however healthy it is. The
    // pointer is therefore put down beside the target and moved onto it.
    async #point(x, y) {
        const seat = global.stage.context.get_backend().get_default_seat();
        seat.warp_pointer(x + 2, y + 2);
        this.#pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + 2, y + 2);
        await this.#settle(100);
        this.#pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    }

    async #click(x, y, watch = null) {
        await this.#point(x, y);
        const hovered = watch ? await this.#until(() => watch.hover) : null;

        this.#pointer.notify_button(
            GLib.get_monotonic_time(),
            Clutter.BUTTON_PRIMARY,
            Clutter.ButtonState.PRESSED,
        );
        // Briefly: a press held for a second is a long press, which is a
        // different gesture and opens things this is not testing.
        const pressed = watch ? await this.#until(() => watch.pressed, 6, 50) : null;

        this.#pointer.notify_button(
            GLib.get_monotonic_time(),
            Clutter.BUTTON_PRIMARY,
            Clutter.ButtonState.RELEASED,
        );
        await this.#settle();
        return {hovered, pressed};
    }

    #keysOf(accelerator) {
        const modifiers = [...accelerator.matchAll(/<(\w+)>/g)].map(
            ([, name]) => MODIFIER_KEYS[name],
        );
        const key = Clutter[`KEY_${accelerator.slice(accelerator.lastIndexOf('>') + 1)}`];
        return [...modifiers, key];
    }

    // Each event needs its own, later timestamp: sent all at once, a modifier
    // and its key read as separate presses and never reach the shortcut.
    #keys(keys, state) {
        let time = GLib.get_monotonic_time();
        for (const key of keys) {
            time += KEY_STEP_US;
            this.#keyboard.notify_keyval(time, key, state);
        }
    }

    async #hold(keys, milliseconds) {
        this.#keys(keys, Clutter.KeyState.PRESSED);
        await this.#settle(milliseconds);
        this.#keys(keys.toReversed(), Clutter.KeyState.RELEASED);
        await this.#settle();
    }

    // Waited for rather than slept on: how long the first pointer event of a
    // session takes to be delivered is not a number worth hard-coding, and a
    // check that samples too early reports a healthy button as broken.
    async #until(predicate, tries = 12, interval = 100) {
        for (let attempt = 0; attempt < tries; attempt++) {
            if (predicate()) return true;
            await this.#settle(interval);
        }
        return false;
    }

    #centre(actor) {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        return [x + width / 2, y + height / 2];
    }

    #descendants(root, predicate) {
        const found = [];
        const walk = actor => {
            if (predicate(actor)) found.push(actor);
            for (const child of actor.get_children()) walk(child);
        };
        walk(root);
        return found;
    }

    #texts(root) {
        return this.#descendants(root, actor => actor instanceof St.Label).map(label => label.text);
    }

    #body() {
        const [body] = this.#descendants(
            Main.layoutManager.uiGroup,
            actor => actor.style_class?.includes('murmur-bubble') ?? false,
        );
        return body ?? null;
    }

    #part(body, styleClass) {
        const [part] = this.#descendants(body, actor => actor.style_class === styleClass);
        return part ?? null;
    }

    #opacity() {
        return this.#body()?.opacity ?? -1;
    }

    #onMonitor(actor, index) {
        const monitor = Main.layoutManager.monitors[index];
        const [x] = actor?.get_transformed_position() ?? [-1];
        return monitor !== undefined && x >= monitor.x && x < monitor.x + monitor.width;
    }

    async #move(x, y) {
        this.#pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await this.#settle();
    }

    async #newBubble(Bubble, position) {
        this.#bubble?.destroy();
        this.#bubble = new Bubble(position);
        await this.#settle(600);
        return this.#body();
    }

    #dropBubble() {
        this.#bubble?.destroy();
        this.#bubble = null;
    }

    // A real client, so that focus behaves the way it does in a session. Nothing
    // in the extension can produce one: it runs inside the compositor.
    //
    // An application the session already has, rather than a window this harness
    // builds. Announcing a text field takes a whole toolkit, and a toolkit is
    // loadable only by an interpreter from the closure it was built against, so
    // a client of our own is a client that aborts on any machine whose GJS and
    // whose GTK come from different places. The compositor launching an
    // installed application is also what a real dictation is aimed at.
    //
    // Waited on until it actually holds the focus, not merely until it exists:
    // a window actor appears before the compositor focuses it, and asserting in
    // between tests the gap rather than the rule.
    async #openWindow() {
        const installed = Shell.AppSystem.get_default();
        this.#app = CLIENT_APPS.map(id => installed.lookup_app(id)).find(app => app) ?? null;
        if (!this.#app) return null;
        this.#app.activate();

        for (let tries = 0; tries < WINDOW_TRIES; tries++) {
            const window = global.display.focus_window;
            if (window?.window_type === Meta.WindowType.NORMAL) {
                this.#client = window;
                return window;
            }
            await this.#settle(500);
        }
        return null;
    }

    async #run() {
        const murmur = Main.extensionManager.lookup(MURMUR_UUID);
        if (!murmur?.stateObj || !murmur.path) throw new Error(`${MURMUR_UUID} is not loaded`);

        const {Bubble} = await import(`file://${murmur.path}/lib/shell/bubble.js`);
        const {DictationIndicator} = await import(
            `file://${murmur.path}/lib/shell/dictation-indicator.js`
        );
        const {RecordingIndicator} = await import(
            `file://${murmur.path}/lib/shell/recording-indicator.js`
        );
        const {FocusTracker} = await import(`file://${murmur.path}/lib/shell/focus.js`);
        const {History} = await import(`file://${murmur.path}/lib/history.js`);
        const {oneLine} = await import(`file://${murmur.path}/lib/transcript.js`);

        // A line break reaching the keyboard is typed as Enter, which sends the
        // message, runs the command and submits the search.
        const formatted = oneLine('three things:\n- The report\n- The laptop');
        this.#ok(
            'a formatted transcript becomes one line',
            formatted === 'three things: - The report - The laptop',
            `got "${formatted}"`,
        );
        this.#ok(
            'a transcript keeps no break of any kind',
            oneLine('Restart the worker.\n') === 'Restart the worker.' &&
                oneLine('one\ttwo') === 'one two',
        );

        // The first pointer interaction of a session produces no crossing, so
        // whatever it lands on reads as unhovered however healthy it is. Spend
        // it on empty desktop.
        await this.#click(640, 300);

        await this.#checkHistory(History);
        await this.#checkEmptyWrite(murmur.path);
        await this.#checkHeldShortcuts(murmur);

        const window = await this.#openWindow();
        this.#ok(
            'a window can be opened to test against',
            window !== null,
            this.#app
                ? `${this.#app.get_id()} opened no focused window`
                : `none of ${CLIENT_APPS.join(', ')} is installed system-wide`,
        );

        await this.#checkBubble(Bubble);
        await this.#checkNear(Bubble);
        await this.#checkWords(Bubble);
        await this.#checkClickThrough(Bubble);
        await this.#checkPlacement(Bubble);
        await this.#checkIndicator(DictationIndicator);
        await this.#checkMenuDestination(DictationIndicator, FocusTracker);
        await this.#checkRecordingPill(RecordingIndicator);
        const recorded = await this.#checkAudio(murmur.path);
        await this.#checkContext(murmur.path);
        await this.#checkMediaWhileDictating(murmur.path);
        await this.#checkBus(murmur, recorded);
        recorded?.delete(null);
        this.#report();
    }

    async #checkHistory(History) {
        const history = new History('probe@murmur.local');
        await history.clear();
        this.#ok(
            'a history nothing was said into is empty',
            (await history.newestFirst()).length === 0,
        );

        await history.append('the first thing said', 128);
        await history.append('the second thing said', 128);
        const kept = await history.newestFirst();
        this.#ok(
            'a dictation is kept, newest first',
            kept[0]?.text === 'the second thing said' && kept[1]?.text === 'the first thing said',
            JSON.stringify(kept),
        );
        this.#ok(
            'a kept dictation carries when it was said',
            typeof kept[0]?.at === 'string' && kept[0].at.length > 0,
            `at=${kept[0]?.at}`,
        );
        this.#ok(
            'the history is a file on disk',
            GLib.file_test(history.path, GLib.FileTest.EXISTS),
            history.path,
        );

        const modeOf = path =>
            Gio.File.new_for_path(path)
                .query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
                .get_attribute_uint32('unix::mode') & 0o7777;
        const directory = GLib.path_get_dirname(history.path);
        this.#ok(
            'the history is readable by nobody else',
            modeOf(history.path) === 0o600 && modeOf(directory) === 0o700,
            `file ${modeOf(history.path).toString(8)}, ` +
                `directory ${modeOf(directory).toString(8)}`,
        );

        let queued;
        for (let index = 0; index < 9; index++) queued = history.append(`dictation ${index}`, 8);
        await queued;

        const capped = await history.newestFirst();
        this.#ok(
            'the history stops at the number kept',
            capped.length === 8,
            `${capped.length} kept`,
        );
        this.#ok(
            'the oldest dictation is the one dropped',
            capped.at(-1)?.text === 'dictation 1',
            `oldest is ${capped.at(-1)?.text}`,
        );

        await history.append('dictation 9', 4);
        const lowered = await history.newestFirst();
        this.#ok(
            'a lower number kept cuts the history at the next dictation',
            lowered.length === 4 &&
                lowered[0]?.text === 'dictation 9' &&
                lowered.at(-1)?.text === 'dictation 6',
            JSON.stringify(lowered.map(entry => entry.text)),
        );

        const forgotten = lowered[2];
        await history.forget(forgotten);
        const left = await history.newestFirst();
        this.#ok(
            'a deleted dictation is gone and the rest stay',
            left.length === 3 && !left.some(entry => entry.text === forgotten.text),
            JSON.stringify(left.map(entry => entry.text)),
        );

        await history.restore(forgotten);
        const restored = await history.newestFirst();
        this.#ok(
            'undoing a deletion puts the dictation back in its place',
            restored.map(entry => entry.text).join() === lowered.map(entry => entry.text).join(),
            JSON.stringify(restored.map(entry => entry.text)),
        );

        GLib.file_set_contents(
            history.path,
            '{"at":"2026-01-01T00:00:00Z","text":"kept"}\n{"at":"2026-01\n',
        );
        const survivors = await history.newestFirst();
        this.#ok(
            'a damaged line is skipped rather than losing the file',
            survivors.length === 1 && survivors[0]?.text === 'kept',
            JSON.stringify(survivors),
        );

        await history.clear();
        this.#ok(
            'clearing leaves nothing behind',
            (await history.newestFirst()).length === 0 &&
                !GLib.file_test(history.path, GLib.FileTest.EXISTS),
        );
    }

    // A list of no recordings is an empty file, and GIO handed no bytes to
    // write asserts and never answers, which would leave a recording
    // transcribing for ever.
    async #checkEmptyWrite(path) {
        const {writePrivately} = await import(`file://${path}/lib/files.js`);
        const file = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_cache_dir(), 'probe', 'empty']),
        );
        const written = await Promise.race([
            writePrivately(file, '').then(() => true),
            this.#settle(2000).then(() => false),
        ]);
        this.#ok(
            'nothing to write is written',
            written &&
                GLib.file_test(file.get_path(), GLib.FileTest.EXISTS) &&
                file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size() ===
                    0,
        );
    }

    // A held key repeats, and the compositor hands a shortcut every repeat
    // unless its binding asks otherwise. A virtual keyboard reaches a
    // compositor shortcut only while no client window holds the focus, which
    // is why this comes before one is opened.
    async #checkHeldShortcuts(murmur) {
        const settings = murmur.stateObj.getSettings();
        const key = settings.get_string('mistral-api-key');
        const before = new Set(Object.keys(Main.panel.statusArea));
        settings.set_string('mistral-api-key', 'probe-silent');

        await this.#checkHeldDictation(settings);
        await this.#checkLoneModifier(settings);
        await this.#checkHeldRecording(settings, before);
        settings.set_string('mistral-api-key', 'probe');
        await this.#checkCarriedOn(murmur, settings, before);

        settings.set_string('mistral-api-key', key);
        if (this.#body() !== null || this.#pills(before).length > 0) {
            murmur.stateObj.disable();
            settings.reset('interrupted-recording');
            murmur.stateObj.enable();
            await this.#settle();
        }
    }

    async #checkHeldDictation(settings) {
        const keys = this.#keysOf(settings.get_strv('toggle-dictation')[0]);
        const ended = () => this.#until(() => this.#body() === null, 100);
        const listening = body =>
            body !== null &&
            this.#body() === body &&
            this.#part(body, 'murmur-waveform')?.visible === true;
        const shown = body => {
            if (body === null || this.#body() !== body) return 'its bubble is gone';
            return this.#part(body, 'murmur-waveform')?.visible ? 'listening' : 'transcribing';
        };

        await this.#hold(keys, 100);
        const tapped = this.#body();
        this.#ok('the dictation shortcut starts a dictation', tapped !== null);
        this.#ok(
            'a tap on the dictation shortcut leaves its dictation listening',
            listening(tapped),
            shown(tapped),
        );
        await this.#hold(keys, 100);
        this.#ok('a second tap on the dictation shortcut ends the dictation', await ended());

        const hold = async (first, then) => {
            this.#keys(keys, Clutter.KeyState.PRESSED);
            await this.#until(() => this.#body() !== null, 4, 50);
            const body = this.#body();
            await this.#settle(HOLD_MS);
            const wasListening = listening(body);
            const before = shown(body);
            this.#keys(first, Clutter.KeyState.RELEASED);
            const hasEnded = await ended();
            this.#keys(then, Clutter.KeyState.RELEASED);
            await this.#settle();
            return {before, ended: hasEnded, wasListening};
        };
        const key = keys.slice(-1);
        const modifiers = keys.slice(0, -1).toReversed();

        const keyFirst = await hold(key, modifiers);
        this.#ok(
            'a dictation shortcut held down keeps one dictation listening',
            keyFirst.wasListening,
            keyFirst.before,
        );
        this.#ok(
            'letting go of the key of a held dictation shortcut ends the dictation',
            keyFirst.ended,
        );

        const modifierFirst = await hold(modifiers, key);
        this.#ok(
            'letting go of its modifier first ends a held dictation too',
            modifierFirst.wasListening && modifierFirst.ended,
            modifierFirst.before,
        );
    }

    // A modifier on its own reaches applications as a modifier too, so it starts
    // a dictation only once it is clearly alone, and a key pressed with it ends
    // what it started. The keys of a shortcut are spaced as a person types them,
    // since keys sent at once are all down and up again before Murmur looks.
    // Whether the pointer moved is read off the pointer itself, which a virtual
    // device only moves when it is warped there.
    async #checkLoneModifier(settings) {
        const shortcut = settings.get_strv('toggle-dictation');
        settings.set_strv('toggle-dictation', ['Control_R']);
        await this.#settle();
        const ctrl = [Clutter.KEY_Control_R];
        const c = [Clutter.KEY_c];
        const typeC = () => {
            this.#keys(c, Clutter.KeyState.PRESSED);
            this.#keys(c, Clutter.KeyState.RELEASED);
        };
        const ended = () => this.#until(() => this.#body() === null, 100);
        const listening = () =>
            this.#body() !== null && this.#part(this.#body(), 'murmur-waveform')?.visible === true;

        await this.#hold(ctrl, 100);
        this.#ok('a tap on a lone modifier leaves a dictation listening', listening());
        await this.#hold(ctrl, 100);
        this.#ok('a second tap on a lone modifier ends the dictation', await ended());

        this.#keys(ctrl, Clutter.KeyState.PRESSED);
        await this.#settle(100);
        const early = this.#body();
        await this.#settle(HOLD_MS);
        this.#ok(
            'a lone modifier held down listens once it has been held a moment',
            early === null && listening(),
            `bubble after 100 ms: ${early !== null}`,
        );
        this.#keys(ctrl, Clutter.KeyState.RELEASED);
        this.#ok('letting go of a held lone modifier ends the dictation', await ended());

        this.#keys(ctrl, Clutter.KeyState.PRESSED);
        await this.#settle(QUICK_MS);
        typeC();
        await this.#settle(QUICK_MS);
        this.#keys(ctrl, Clutter.KeyState.RELEASED);
        await this.#settle(HOLD_MS);
        this.#ok(
            'a lone modifier pressed with another key starts no dictation',
            this.#body() === null,
        );

        this.#keys(ctrl, Clutter.KeyState.PRESSED);
        await this.#settle(HOLD_MS);
        const slow = listening();
        typeC();
        const cancelled = await ended();
        this.#keys(ctrl, Clutter.KeyState.RELEASED);
        await this.#settle();
        this.#ok(
            'another key pressed while a lone modifier is held cancels its dictation',
            slow && cancelled && this.#body() === null,
        );

        const seat = global.stage.context.get_backend().get_default_seat();
        this.#keys(ctrl, Clutter.KeyState.PRESSED);
        await this.#settle(HOLD_MS);
        for (const x of [300, 340, 380]) {
            seat.warp_pointer(x, 300);
            this.#pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, 300);
            await this.#settle(100);
        }
        await this.#settle();
        const moved = listening();
        this.#keys(ctrl, Clutter.KeyState.RELEASED);
        this.#ok(
            'moving the pointer while a lone modifier is held keeps its dictation listening',
            moved && (await ended()),
        );

        settings.set_strv('toggle-dictation', shortcut);
        await this.#settle();
    }

    async #checkHeldRecording(settings, before) {
        const folder = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_cache_dir(), 'probe-recordings']),
        );
        settings.set_string('recording-folder', folder.get_path());
        const keys = this.#keysOf(settings.get_strv('toggle-recording')[0]);
        const named = extension => namesIn(folder).filter(name => name.endsWith(extension));
        const running = () =>
            this.#pills(before).filter(pill =>
                this.#texts(pill).some(text => /^\d+:\d\d$/.test(text)),
            );

        await this.#hold(keys, HOLD_MS);
        await this.#until(() => this.#pills(before).length > 0, 50);
        this.#ok(
            'a recording shortcut held down leaves its recording running',
            this.#pills(before).length === 1 &&
                running().length === 1 &&
                named('.opus').length === 1,
            `${this.#pills(before).length} pills, ${running().length} running, ` +
                `${JSON.stringify(namesIn(folder))}`,
        );

        const seen = new Set(this.#notifications());
        await this.#hold(keys, 100);
        const notification = await this.#notified(seen);
        this.#ok(
            'a recording stopped with no words heard keeps its audio and writes no transcript',
            notification?.title === 'No words were heard' &&
                named('.opus').length === 1 &&
                named('.md').length === 0,
            `"${notification?.title}" with ${JSON.stringify(namesIn(folder))}`,
        );
        const waiting = GLib.build_filenamev([
            GLib.get_user_state_dir(),
            MURMUR_UUID,
            'untranscribed',
        ]);
        this.#ok(
            'a recording with no words heard is not waiting to be transcribed',
            notification !== null &&
                GLib.file_test(waiting, GLib.FileTest.EXISTS) &&
                GLib.file_get_contents(waiting)[1].length === 0,
        );

        notification?.destroy();
        for (const name of namesIn(folder)) removeFile(folder.get_child(name));
        removeFile(folder);
        settings.reset('recording-folder');
    }

    // The shell disables and re-enables an extension in one pass when one
    // enabled before it is switched off, which a lock does to every extension
    // that does not run on the lock screen.
    async #checkCarriedOn(murmur, settings, before) {
        const folder = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_cache_dir(), 'probe-carried-on']),
        );
        settings.set_string('recording-folder', folder.get_path());
        const keys = this.#keysOf(settings.get_strv('toggle-recording')[0]);
        const named = extension => namesIn(folder).filter(name => name.endsWith(extension));
        const running = () =>
            this.#pills(before).filter(pill =>
                this.#texts(pill).some(text => /^\d+:\d\d$/.test(text)),
            );
        const sizeOf = name =>
            folder
                .get_child(name)
                .query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null)
                .get_size();

        await this.#hold(keys, 100);
        await this.#until(() => running().length === 1, 50);
        await this.#settle(2000);
        const [audio] = named('.opus');
        this.#ok(
            'a recording is on disk while it runs',
            audio !== undefined && sizeOf(audio) > 0,
            audio === undefined ? 'no audio file' : `${sizeOf(audio)} bytes`,
        );

        murmur.stateObj.disable();
        murmur.stateObj.enable();
        const gone = running().length === 0;
        await this.#until(() => running().length === 1, 50);
        this.#ok(
            'a recording carries on once the shell has switched Murmur off and on',
            gone && running().length === 1 && named('.opus').length === 2,
            `${running().length} running, ${JSON.stringify(namesIn(folder))}`,
        );
        await this.#settle(2000);

        const seen = new Set(this.#notifications());
        await this.#hold(keys, 100);
        const notification = await this.#notified(seen);
        this.#ok(
            'a recording that carried on is one audio file and one transcript',
            notification?.title === 'Recording transcribed' &&
                named('.opus').length === 1 &&
                named('.md').length === 1,
            `"${notification?.title}" with ${JSON.stringify(namesIn(folder))}`,
        );

        if (audio !== undefined && named('.md').length === 1) {
            const {layoutOf} = await import(`file://${murmur.path}/lib/shell/audio.js`);
            const {channels, seconds} = await layoutOf(
                folder.get_child(audio),
                new Gio.Cancellable(),
            );
            this.#ok(
                'its audio holds what was recorded before and after, on the same channels',
                seconds > 3 && JSON.stringify(channels) === '["microphone","desktop"]',
                `${seconds} seconds, ${JSON.stringify(channels)}`,
            );
            const [, transcript] = folder.get_child(named('.md')[0]).load_contents(null);
            const text = new TextDecoder().decode(transcript);
            this.#ok(
                'its transcript notes where nothing was recorded',
                /\[interrupted\] nothing recorded for \d+ seconds?/.test(text),
                text,
            );
        }

        notification?.destroy();
        for (const name of namesIn(folder)) removeFile(folder.get_child(name));
        removeFile(folder);
        settings.reset('recording-folder');
    }

    #pills(before) {
        return Object.keys(Main.panel.statusArea)
            .filter(key => !before.has(key) && key.startsWith('murmur-recording-'))
            .map(key => Main.panel.statusArea[key]);
    }

    #notifications() {
        return (
            Main.messageTray.getSources().find(candidate => candidate.title === 'Murmur')
                ?.notifications ?? []
        );
    }

    async #notified(seen) {
        const fresh = () => this.#notifications().find(notification => !seen.has(notification));
        await this.#until(() => fresh() !== undefined, 100, 200);
        return fresh() ?? null;
    }

    async #checkBubble(Bubble) {
        const body = await this.#newBubble(Bubble, 'bottom');
        this.#ok('a bubble reaches the screen', body?.mapped === true);
        if (!body) return;

        // Read from the theme rather than from a screenshot, because whether a
        // surface shows depends on the wallpaper.
        const background = body.get_theme_node().get_background_color();
        this.#ok(
            'the theme draws the bubble a surface of its own',
            background.alpha > 0,
            `background alpha ${background.alpha}`,
        );

        const reactive = [body.get_parent(), ...this.#descendants(body, () => true)].filter(
            actor => actor.reactive,
        );
        this.#ok(
            'nothing in the bubble takes a click',
            reactive.length === 0,
            reactive.map(actor => actor.constructor.name).join(', '),
        );
        this.#ok('the bubble takes no keyboard', global.stage.get_key_focus() === null);

        const waveform = this.#part(body, 'murmur-waveform');
        const [width, height] = waveform?.get_transformed_size() ?? [0, 0];
        this.#ok(
            'the bubble listens with a waveform',
            waveform?.visible === true && width > 0 && height > 0,
            `${width}x${height}`,
        );
        this.#ok(
            'the bubble shows no countdown',
            this.#texts(body).every(text => !/\d:\d\d/.test(text)),
            JSON.stringify(this.#texts(body)),
        );

        const [spinner] = this.#descendants(body, actor => actor instanceof Spinner);
        this.#bubble.transcribing();
        await this.#settle();
        this.#ok(
            'a bubble transcribing shows a spinner in place of the waveform',
            waveform?.visible === false && spinner?.visible === true,
        );

        this.#bubble.showResult('Copied to the clipboard');
        await this.#settle();
        this.#ok(
            'the bubble says where the words went',
            this.#texts(body).includes('Copied to the clipboard') && spinner?.visible === false,
            JSON.stringify(this.#texts(body)),
        );
        this.#ok(
            'the bubble goes by itself once it has said so',
            await this.#until(() => this.#body() === null, 30),
        );

        this.#bubble.destroy();
        this.#bubble.destroy();
        this.#bubble = null;
        this.#ok('destroying a bubble twice leaves nothing', this.#body() === null);
    }

    // A virtual pointer warped somewhere delivers no motion, which is a pointer
    // resting where it was.
    async #checkNear(Bubble) {
        const measured = await this.#newBubble(Bubble, 'bottom');
        if (!measured) {
            this.#fail('a bubble to measure', 'none appeared');
            return;
        }
        const [x, y] = this.#centre(measured);
        this.#dropBubble();
        await this.#point(x, y);
        await this.#settle();

        const body = await this.#newBubble(Bubble, 'bottom');
        this.#ok(
            'a pointer resting where the bubble appears leaves it shown',
            this.#opacity() === 255,
            `opacity ${this.#opacity()}`,
        );

        await this.#move(x + 4, y);
        this.#ok(
            'a pointer moving over the bubble hides it',
            await this.#until(() => this.#opacity() === 0),
            `opacity ${this.#opacity()}`,
        );

        await this.#move(x, y - 300);
        this.#ok(
            'a pointer moving away brings it back',
            await this.#until(() => this.#opacity() === 255),
            `opacity ${this.#opacity()}`,
        );

        const [, top] = body.get_transformed_position();
        await this.#move(x, top - 16);
        this.#ok(
            'a pointer moving near the bubble hides it too',
            await this.#until(() => this.#opacity() === 0),
            `opacity ${this.#opacity()}`,
        );

        await this.#move(x, y - 300);
        await this.#until(() => this.#opacity() === 255);
        this.#dropBubble();
    }

    async #checkWords(Bubble) {
        const body = await this.#newBubble(Bubble, 'bottom');
        const waveform = this.#part(body, 'murmur-waveform');
        const words = this.#part(body, 'murmur-words');
        if (!body || !waveform || !words) {
            this.#fail('a bubble with a waveform and words', 'not found');
            return;
        }
        const size = () => body.get_transformed_size();
        const bottom = () => body.get_transformed_position()[1] + size()[1];

        const [, quiet] = size();
        const quietBottom = bottom();
        this.#ok('a bubble with no words shows none', !words.visible);

        this.#bubble.words = 'the quick brown fox';
        await this.#settle();
        const [short, spoken] = size();
        this.#ok(
            'words grow the bubble by a line below the waveform',
            words.visible &&
                spoken > quiet &&
                words.get_transformed_position()[1] > waveform.get_transformed_position()[1],
            `${quiet}px to ${spoken}px`,
        );
        this.#ok(
            'a bubble at the bottom grows upwards',
            Math.abs(bottom() - quietBottom) < 1,
            `bottom ${quietBottom} to ${bottom()}`,
        );

        this.#bubble.words = `${'the quick brown fox jumps over the lazy dog. '.repeat(40)}the end`;
        await this.#settle();
        const [long, tall] = size();
        const monitor = Main.layoutManager.monitors[0];
        this.#ok(
            'a long line stops at its width and stays one line',
            long > short && long < monitor.width / 2 && Math.abs(tall - spoken) < 1,
            `${short}px to ${long}px wide, ${spoken}px to ${tall}px tall`,
        );
        this.#ok(
            'a long line is cut at its start, so the newest words show',
            words.clutter_text.ellipsize === Pango.EllipsizeMode.START &&
                words.clutter_text.get_layout().is_ellipsized(),
        );

        this.#bubble.words = '';
        await this.#settle();
        this.#ok('no words take no room', !words.visible && Math.abs(size()[1] - quiet) < 1);
        this.#dropBubble();
    }

    async #checkClickThrough(Bubble) {
        if (!this.#client) {
            this.#fail('a client is available to click through to', 'none opened');
            return;
        }
        const body = await this.#newBubble(Bubble, 'bottom');
        const [x, y] = this.#centre(body);
        const frame = this.#client.get_frame_rect();
        this.#client.move_frame(
            true,
            Math.round(x - frame.width / 2),
            Math.round(y - frame.height / 2),
        );
        await this.#settle(600);
        const moved = this.#client.get_frame_rect();
        this.#ok(
            'the window lies under the bubble',
            x > moved.x && x < moved.x + moved.width && y > moved.y && y < moved.y + moved.height,
            `window ${moved.x},${moved.y} ${moved.width}x${moved.height}, bubble at ${x},${y}`,
        );

        const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        this.#ok(
            'the pointer over the bubble would hit what is under it',
            hit !== null && !body.get_parent().contains(hit),
            `hit ${hit?.constructor?.name}`,
        );

        global.display.unset_input_focus(global.get_current_time());
        await this.#settle();
        const unfocused = global.display.focus_window !== this.#client;
        await this.#click(x, y);
        this.#ok(
            'a click on the bubble reaches the window under it',
            unfocused && global.display.focus_window === this.#client,
            `unfocused first: ${unfocused}, focused after: ${global.display.focus_window?.title}`,
        );

        this.#client.move_frame(true, frame.x, frame.y);
        await this.#settle();
        this.#dropBubble();
    }

    async #checkPlacement(Bubble) {
        const STRUT_HEIGHT = 40;
        const MARGIN_FLOOR = 40;
        const TOP_REACH = 64;
        const monitor = Main.layoutManager.monitors[1];
        if (!monitor || !this.#client) {
            this.#fail(
                'a second monitor and a client are available',
                `monitors=${Main.layoutManager.monitors.length} client=${!!this.#client}`,
            );
            return;
        }

        this.#client.move_to_monitor(1);
        this.#client.activate(global.get_current_time());
        await this.#settle(800);
        this.#ok(
            'the window moved to the second monitor',
            this.#client.get_monitor() === 1,
            `on ${this.#client.get_monitor()}`,
        );

        const dock = new St.Widget({
            height: STRUT_HEIGHT,
            width: monitor.width,
            x: monitor.x,
            y: monitor.y + monitor.height - STRUT_HEIGHT,
        });
        Main.layoutManager.addChrome(dock, {affectsStruts: true});
        await this.#settle(800);

        try {
            const workArea = Main.layoutManager.getWorkAreaForMonitor(1);
            this.#ok(
                'the dock reserves space on the second monitor',
                workArea.height === monitor.height - STRUT_HEIGHT,
                `work area ${workArea.height} of ${monitor.height}`,
            );

            const bottom = await this.#newBubble(Bubble, 'bottom');
            const [, y] = bottom?.get_transformed_position() ?? [-1, -1];
            const [, height] = bottom?.get_transformed_size() ?? [0, 0];
            this.#ok(
                "the bubble opens on the focused window's monitor",
                this.#onMonitor(bottom, 1),
                `bubble at ${bottom?.get_transformed_position()}`,
            );
            const gap = workArea.y + workArea.height - (y + height);
            this.#ok(
                'the bubble clears what the second monitor reserves',
                gap >= MARGIN_FLOOR,
                `${gap}px above the work area's bottom`,
            );

            const top = await this.#newBubble(Bubble, 'top');
            const [, topY] = top?.get_transformed_position() ?? [-1, -1];
            this.#ok(
                'a bubble at the top sits just below the top of the work area',
                this.#onMonitor(top, 1) && topY >= workArea.y && topY < workArea.y + TOP_REACH,
                `top at ${topY}, work area from ${workArea.y}`,
            );

            this.#client.move_to_monitor(0);
            global.display.unset_input_focus(global.get_current_time());
            this.#client.activate(global.get_current_time());
            await this.#settle(800);
            this.#ok(
                'the bubble moves to the screen of the window that takes the focus',
                this.#onMonitor(this.#body(), 0),
                `bubble at ${this.#body()?.get_transformed_position()}`,
            );
        } finally {
            this.#dropBubble();
            Main.layoutManager.removeChrome(dock);
            dock.destroy();
            await this.#settle(400);
        }
    }

    #menuLabels(pill) {
        return this.#descendants(pill.menu.box, actor => actor instanceof St.Label)
            .filter(label => label.get_parent()?.visible)
            .map(label => label.text);
    }

    async #openMenu(pill) {
        if (!pill.menu.isOpen) {
            const [x, y] = this.#centre(pill);
            await this.#click(x, y);
        }
        return pill.menu.isOpen;
    }

    async #clickItem(pill, text) {
        const [label] = this.#descendants(
            pill.menu.box,
            actor => actor instanceof St.Label && actor.text === text,
        );
        if (!label) return;
        const [x, y] = this.#centre(label.get_parent());
        await this.#click(x, y);
    }

    async #checkIndicator(DictationIndicator) {
        const indicator = new DictationIndicator();
        const fired = [];
        indicator.onAction = action => fired.push(action);
        indicator.destination = FIELD;
        await this.#settle();
        const pill = Main.panel.statusArea['murmur-dictation'];
        this.#ok('the indicator reaches the top bar', pill !== undefined);
        if (!pill) {
            indicator.destroy();
            return;
        }
        this.#ok(
            'the indicator shows no countdown',
            this.#texts(pill).length === 0,
            JSON.stringify(this.#texts(pill)),
        );

        this.#ok('clicking the indicator opens its menu', await this.#openMenu(pill));
        this.#ok(
            'the menu stops, copies and cancels while a field is focused',
            this.#menuLabels(pill).join() === 'Stop,Stop and copy,Cancel',
            JSON.stringify(this.#menuLabels(pill)),
        );

        for (const [text, action] of [
            ['Stop', 'stop'],
            ['Stop and copy', 'copy'],
            ['Cancel', 'cancel'],
        ]) {
            await this.#openMenu(pill);
            await this.#clickItem(pill, text);
            this.#ok(
                `${text} does what it says`,
                fired.at(-1) === action && !pill.menu.isOpen,
                JSON.stringify(fired),
            );
        }

        // Cancelling ends the dictation, and the indicator with it, from
        // inside the menu's own click.
        indicator.onAction = action => {
            fired.push(action);
            if (action === 'cancel') indicator.destroy();
        };
        await this.#openMenu(pill);
        await this.#clickItem(pill, 'Cancel');
        this.#ok(
            'cancelling from the menu takes the indicator and its grab away',
            Main.panel.statusArea['murmur-dictation'] === undefined &&
                global.stage.get_grab_actor() === null,
        );

        const second = new DictationIndicator();
        second.destination = FIELD;
        await this.#settle();
        await this.#checkIndicatorStates(second, Main.panel.statusArea['murmur-dictation']);
    }

    async #checkIndicatorStates(indicator, pill) {
        indicator.destination = {kind: 'clipboard'};
        await this.#openMenu(pill);
        this.#ok(
            'copying is offered for a field and not for the clipboard',
            this.#menuLabels(pill).join() === 'Stop,Cancel',
            JSON.stringify(this.#menuLabels(pill)),
        );

        indicator.transcribing();
        await this.#settle();
        this.#ok('a dictation that stops closes its menu', !pill.menu.isOpen);
        await this.#openMenu(pill);
        this.#ok(
            'a dictation being transcribed can only be cancelled',
            this.#menuLabels(pill).join() === 'Cancel',
            JSON.stringify(this.#menuLabels(pill)),
        );
        pill.menu.close();

        indicator.destroy();
        await this.#settle();
        this.#ok(
            'nothing of the indicator is left',
            Main.panel.statusArea['murmur-dictation'] === undefined,
        );
    }

    // A menu holds the keyboard while it is open, and the window loses its
    // text input with it.
    async #checkMenuDestination(DictationIndicator, FocusTracker) {
        if (!this.#client) {
            this.#fail('a client is available to read a destination from', 'none opened');
            return;
        }
        this.#client.activate(global.get_current_time());
        await this.#settle(800);

        const tracker = new FocusTracker();
        const indicator = new DictationIndicator();
        indicator.destination = tracker.current();
        tracker.onChanged = () => {
            indicator.destination = tracker.current();
        };
        await this.#settle();
        const pill = Main.panel.statusArea['murmur-dictation'];
        const state = () => {
            const focus = Main.inputMethod.currentFocus;
            return (
                `currentFocus=${focus !== null} isFocused=${focus?.is_focused()} ` +
                `reads ${tracker.current().kind}`
            );
        };

        try {
            this.#ok(
                'a focused text field reads as a field',
                tracker.current().kind === 'field',
                state(),
            );

            await this.#openMenu(pill);
            await this.#settle(500);
            this.#ok(
                'an open menu keeps the field it saw before it opened',
                pill.menu.isOpen && indicator.destination.kind === 'field',
                state(),
            );

            await this.#clickItem(pill, 'Stop');
            this.#ok(
                'the field is the destination again once the menu closes',
                await this.#until(() => tracker.current().kind === 'field'),
                state(),
            );
        } finally {
            tracker.destroy();
            indicator.destroy();
        }
    }

    async #checkRecordingPill(RecordingIndicator) {
        const before = new Set(Object.keys(Main.panel.statusArea));
        const indicator = new RecordingIndicator({transcribing: false});
        indicator.elapsed = 4332;
        const fired = [];
        indicator.onStop = () => fired.push('stop');
        indicator.onDiscard = () => fired.push('discard');
        await this.#settle();

        const role = Object.keys(Main.panel.statusArea).find(
            key => !before.has(key) && key.startsWith('murmur-recording-'),
        );
        const pill = role ? Main.panel.statusArea[role] : undefined;
        this.#ok('the recording reaches the top bar', pill !== undefined);
        if (!pill) {
            indicator.destroy();
            return;
        }

        this.#ok(
            'the pill shows how long the recording has run',
            this.#texts(pill).includes('1:12:12'),
            JSON.stringify(this.#texts(pill)),
        );

        const open = async () => {
            if (!pill.menu.isOpen) {
                const [x, y] = this.#centre(pill);
                await this.#click(x, y);
            }
            return pill.menu.isOpen;
        };
        const item = text =>
            this.#descendants(
                pill.menu.actor,
                actor => actor instanceof St.Label && actor.text === text,
            )[0]?.get_parent() ?? null;

        this.#ok('clicking the pill opens its menu', await open());
        this.#ok(
            'the menu shows the microphone and the desktop',
            ['Microphone', 'Desktop audio'].every(text =>
                this.#texts(pill.menu.actor).includes(text),
            ),
            JSON.stringify(this.#texts(pill.menu.actor)),
        );

        const stop = item('Stop and transcribe');
        if (stop) {
            const [x, y] = this.#centre(stop);
            await this.#click(x, y);
        }
        this.#ok(
            'Stop and transcribe stops the recording',
            fired.includes('stop'),
            JSON.stringify(fired),
        );

        await open();
        const discard = item('Discard…');
        if (discard) {
            const [x, y] = this.#centre(discard);
            await this.#click(x, y);
        }
        const question = 'Discard 1 h 12 min of recording?';
        const dialogs = Main.layoutManager.modalDialogGroup;
        this.#ok(
            'discarding asks first',
            this.#texts(dialogs).includes(question) && !fired.includes('discard'),
            JSON.stringify(this.#texts(dialogs)),
        );
        const confirm = this.#descendants(
            dialogs,
            actor => actor instanceof St.Button && actor.label === 'Discard',
        )[0];
        if (confirm) {
            const [x, y] = this.#centre(confirm);
            await this.#click(x, y);
        }
        this.#ok(
            'confirming discards the recording',
            fired.includes('discard'),
            JSON.stringify(fired),
        );
        this.#ok('the question goes once answered', !this.#texts(dialogs).includes(question));

        pill.menu.close();
        indicator.locked = true;
        await this.#settle();
        this.#ok('a locked screen leaves the menu shut', !(await open()));
        indicator.locked = false;
        await this.#settle();
        this.#ok('unlocking gives the menu back', await open());
        pill.menu.close();

        indicator.transcribing();
        await this.#settle();
        this.#ok(
            'the pill says it is transcribing',
            this.#texts(pill).includes('Transcribing…'),
            JSON.stringify(this.#texts(pill)),
        );
        this.#ok('a recording being transcribed has nothing left to stop', !(await open()));
        indicator.transcribing({done: 2, of: 6});
        await this.#settle();
        this.#ok(
            'the pill counts the pieces it has transcribed',
            this.#texts(pill).includes('Transcribing\u2026 2 of 6 done'),
            JSON.stringify(this.#texts(pill)),
        );

        indicator.destroy();
        await this.#settle();
        this.#ok('nothing of the pill is left', Main.panel.statusArea[role] === undefined);
    }

    // Nothing short of running GStreamer inside the compositor proves it is
    // there with every plugin it needs.
    async #checkAudio(path) {
        const audio = await import(`file://${path}/lib/shell/audio.js`);
        const {layoutOf, Microphone, Recorder} = audio;
        const file = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_cache_dir(), 'probe.opus']),
        );
        GLib.mkdir_with_parents(GLib.get_user_cache_dir(), 0o700);
        await this.#checkPieces(audio);

        const heard = new Set();
        let streams;
        try {
            const recorder = await Recorder.open(file);
            recorder.onLevel = source => heard.add(source);
            await this.#settle(1500);
            streams = await this.#murmurStreams().catch(error => error);
            await recorder.finish();
        } catch (error) {
            this.#fail('a recording opens', `${error}`);
            return null;
        }
        this.#ok('a recording hears the microphone', heard.has('microphone'));
        this.#ok('a recording hears the desktop', heard.has('desktop'));
        this.#ok(
            'a recording asks PipeWire to move its streams to the next device rather than end them',
            Array.isArray(streams) &&
                streams.length === 2 &&
                streams.every(props => `${props['node.dont-reconnect']}`.toLowerCase() === 'false'),
            Array.isArray(streams)
                ? JSON.stringify(streams.map(props => props['node.dont-reconnect']))
                : `${streams}`,
        );

        const [, contents] = file.load_contents(null);
        const head = String.fromCharCode(...contents.slice(0, 40));
        this.#ok(
            'a recording is an Ogg Opus file',
            head.startsWith('OggS') && head.includes('OpusHead'),
            JSON.stringify(head),
        );
        try {
            const {channels} = await layoutOf(file, new Gio.Cancellable());
            this.#ok(
                'a recording keeps the microphone and the desktop on channels of their own',
                JSON.stringify(channels) === '["microphone","desktop"]',
                JSON.stringify(channels),
            );
        } catch (error) {
            this.#fail(
                'a recording keeps the microphone and the desktop on channels of their own',
                `${error}`,
            );
        }

        const microphone = await Microphone.open();
        let bytes = 0;
        let ended = false;
        let whole = true;
        microphone.listen(
            chunk => {
                bytes += chunk.length;
                whole &&= chunk.length % 2 === 0;
            },
            () => {
                ended = true;
            },
        );
        await this.#settle(1000);
        microphone.finish();
        await this.#until(() => ended);
        microphone.destroy();
        this.#ok(
            'a dictation hears the microphone in whole samples',
            bytes > 0 && whole,
            `${bytes} bytes`,
        );
        this.#ok('a dictation hears the end of what it heard', ended);
        return file;
    }

    async #checkContext(path) {
        const {ContextWatch} = await import(`file://${path}/lib/shell/context.js`);
        const {contextOf} = await import(`file://${path}/lib/context-log.js`);
        const {CLIENT_NAME, Recorder} = await import(`file://${path}/lib/shell/audio.js`);
        const {getMixerControl} = await import('resource:///org/gnome/shell/ui/status/volume.js');
        if (!this.#client) {
            this.#fail('a recording notes what is around it', 'no client window was opened');
            return;
        }

        const cache = GLib.get_user_cache_dir();
        const audio = Gio.File.new_for_path(GLib.build_filenamev([cache, 'probe-context.opus']));
        const log = Gio.File.new_for_path(GLib.build_filenamev([cache, 'probe-context.jsonl']));
        const own = Gio.File.new_for_path(GLib.build_filenamev([cache, 'probe-own.opus']));
        removeFile(log);

        this.#client.activate(global.get_current_time());
        await this.#settle(800);
        const title = this.#client.get_title();
        const app = Shell.WindowTracker.get_default().get_window_app(this.#client)?.get_name();

        const media = this.#mediaPlayer();
        await this.#settle();
        const watch = new ContextWatch({
            audio,
            awaySeconds: 2,
            follow: true,
            interruptedSeconds: null,
            log,
            settleSeconds: 1,
            startedUs: GLib.get_monotonic_time(),
        });
        const others = [];
        let recorder = null;
        let recorderApp = null;
        try {
            recorder = await Recorder.open(own);
            const raw = ['--raw', '--format', 's16', '--rate', '48000', '--channels', '1'];
            others.push(
                this.#spawn(['pw-cat', '--playback', ...raw, '--volume', '0', '/dev/zero']),
            );
            others.push(this.#spawn(['pw-cat', '--record', ...raw, '/dev/null']));
            await this.#settle(4000);
            recorderApp = getMixerControl()
                .get_source_outputs()
                .find(stream => stream.get_description() === CLIENT_NAME)
                ?.get_name();
            watch.locked = true;
            watch.locked = false;
            await this.#point(400, 300);
            others.forEach(other => other.force_exit());
            others.length = 0;
            media.release();
            await this.#settle(3500);
        } catch (error) {
            this.#fail('a recording notes what is around it', `${error}`);
        } finally {
            others.forEach(other => other.force_exit());
            media.release();
            await watch.stop();
            await recorder?.finish();
            removeFile(own);
        }

        const contents = GLib.file_test(log.get_path(), GLib.FileTest.EXISTS)
            ? new TextDecoder().decode(log.load_contents(null)[1])
            : '';
        removeFile(log);
        const context = contextOf(contents, audio.get_path());
        const moments = context?.moments ?? [];
        const of = kind => moments.filter(moment => moment.kind === kind);
        const detail = JSON.stringify(context);
        const playing = of('playing').find(moment => moment.app === 'pw-cat');
        const calls = of('call');

        this.#ok(
            'a recording notes the computer it was made on',
            context?.head.computer === GLib.get_host_name(),
            detail,
        );
        this.#ok(
            'a recording notes the windows open as it starts',
            of('open').some(moment => moment.app === app && moment.title === title),
            detail,
        );
        this.#ok(
            'a recording notes the window in front and its application',
            of('focused').some(moment => moment.app === app && moment.title === title),
            detail,
        );
        this.#ok(
            'a recording notes an application playing, and stopping',
            playing !== undefined && of('stopped').some(moment => moment.app === playing.app),
            detail,
        );
        this.#ok(
            'a recording names what a media player plays, and by whom',
            of('playing').some(
                moment =>
                    moment.app === 'Murmur Probe' &&
                    moment.title === 'Probe tune' &&
                    moment.artist === 'The Probes',
            ),
            detail,
        );
        this.#ok(
            'a recording notes an application taking the microphone, and letting go',
            calls.some(moment => moment.on) && calls.some(moment => !moment.on),
            detail,
        );
        this.#ok(
            'a recording never takes its own microphone for a call',
            recorderApp && calls.length > 0 && calls.every(moment => moment.app !== recorderApp),
            detail,
        );
        this.#ok(
            'a recording notes time away from the keyboard, and the return',
            of('away').length > 0 && of('back').some(moment => moment.at > of('away')[0].at),
            detail,
        );
        this.#ok(
            'a recording notes the screen locking and unlocking',
            JSON.stringify(of('lock').map(moment => moment.on)) === '[true,false]',
            detail,
        );
    }

    async #checkMediaWhileDictating(path) {
        const {MediaQuieter} = await import(`file://${path}/lib/shell/media-quieter.js`);
        const {getMixerControl} = await import('resource:///org/gnome/shell/ui/status/volume.js');
        const {default: Gst} = await import('gi://Gst');
        Gst.init(null);
        const app = 'Murmur Probe';
        const media = this.#mediaPlayer(app);
        const mixer = getMixerControl();
        const quieter = new MediaQuieter();
        const playing = [];
        const play = async () => {
            const known = new Set(mixer.get_sink_inputs().map(each => each.get_id()));
            const pipeline = Gst.parse_launch(
                'audiotestsrc wave=silence is-live=true ! ' +
                    'audio/x-raw,format=S16LE,rate=48000,channels=1 ! pulsesink name=sink',
            );
            pipeline.get_by_name('sink').set_property('client-name', app);
            pipeline.set_state(Gst.State.PLAYING);
            playing.push(pipeline);
            const added = () =>
                mixer
                    .get_sink_inputs()
                    .find(each => each.get_name() === app && !known.has(each.get_id())) ?? null;
            await this.#until(added, 30);
            return {pipeline, stream: added()};
        };
        const stop = pipeline => pipeline.set_state(Gst.State.NULL);
        let full = 0;
        let stream = null;
        try {
            await this.#settle();
            quieter.quiet('pause');
            this.#ok(
                'a dictation pauses a player that is playing',
                await this.#until(() => media.status() === 'Paused'),
                media.calls(),
            );
            quieter.restore();
            this.#ok(
                'a paused player plays again once the dictation ends',
                await this.#until(() => media.status() === 'Playing'),
                media.calls(),
            );

            quieter.quiet('pause');
            await this.#until(() => media.status() === 'Paused');
            media.become('Stopped');
            await this.#settle();
            quieter.restore();
            await this.#settle();
            this.#ok(
                'a player stopped during the dictation stays stopped',
                media.status() === 'Stopped',
                media.calls(),
            );

            media.become('Paused');
            const called = media.called();
            quieter.quiet('pause');
            await this.#settle();
            quieter.restore();
            await this.#settle();
            this.#ok(
                'a player paused before the dictation stays paused',
                media.status() === 'Paused' && media.called() === called,
                media.calls(),
            );
            media.become('Playing');

            let first = await play();
            stream = first.stream;
            if (!stream) {
                this.#fail(
                    'a dictation plays a player quieter',
                    'its stream never reached the mixer',
                );
                return;
            }
            full = stream.volume;
            const near = (volume, target) => Math.abs(volume - target) <= 64;
            const heard = (each = stream) => `${each?.volume} of ${full}`;

            quieter.quiet('quieter');
            this.#ok(
                'a dictation fades a playing player half way down its volume',
                full > 0 && (await this.#until(() => near(stream.volume, full / 2))),
                heard(),
            );
            quieter.restore();
            this.#ok(
                'the player fades back to its own volume once the dictation ends',
                await this.#until(() => near(stream.volume, full)),
                heard(),
            );

            quieter.quiet('quieter');
            await this.#until(() => near(stream.volume, full / 2));
            const own = Math.round(full / 3);
            stream.volume = own;
            stream.push_volume();
            await this.#settle();
            quieter.restore();
            await this.#settle(800);
            this.#ok(
                'a volume changed during the dictation stays as it was set',
                near(stream.volume, own),
                `${stream.volume}, set to ${own}`,
            );
            stream.volume = full;
            stream.push_volume();
            await this.#until(() => near(stream.volume, full));

            quieter.quiet('quieter');
            await this.#until(() => near(stream.volume, full / 2));
            const second = await play();
            this.#ok(
                'a stream the player opens during the dictation is quiet too',
                second.stream !== null &&
                    (await this.#until(() => near(second.stream.volume, full / 2))),
                heard(second.stream),
            );
            quieter.restore();
            this.#ok(
                'a stream opened during the dictation comes back up with the rest',
                second.stream !== null &&
                    (await this.#until(() => near(second.stream.volume, full))),
                heard(second.stream),
            );
            stop(second.pipeline);

            quieter.quiet('quieter');
            await this.#until(() => near(stream.volume, full / 2));
            quieter.destroy();
            this.#ok(
                'ending the quiet at once puts the volume straight back',
                near(stream.volume, full),
                heard(),
            );

            quieter.quiet('quieter');
            await this.#until(() => near(stream.volume, full / 2));
            const closedId = stream.get_id();
            stop(first.pipeline);
            await this.#until(
                () => !mixer.get_sink_inputs().some(each => each.get_id() === closedId),
                30,
            );
            quieter.restore();
            await this.#settle();
            first = await play();
            stream = first.stream;
            this.#ok(
                'an application whose stream closed while quiet plays its next one at its own volume',
                stream !== null && (await this.#until(() => near(stream.volume, full))),
                heard(),
            );
        } catch (error) {
            this.#fail('a dictation quiets what plays', `${error}`);
        } finally {
            quieter.destroy();
            if (stream && full > 0) {
                stream.volume = full;
                stream.push_volume();
                await this.#settle();
            }
            playing.forEach(stop);
            media.release();
        }
    }

    async #murmurStreams() {
        const process = Gio.Subprocess.new(
            ['pw-dump'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
        );
        const stdout = await new Promise((resolve, reject) => {
            process.communicate_utf8_async(null, null, (_process, result) => {
                try {
                    resolve(process.communicate_utf8_finish(result)[1]);
                } catch (error) {
                    reject(error);
                }
            });
        });
        return JSON.parse(stdout)
            .map(object => object.info?.props ?? {})
            .filter(
                props =>
                    props['media.class'] === 'Stream/Input/Audio' &&
                    props['node.name'] === 'Murmur',
            );
    }

    #spawn(argv) {
        return Gio.Subprocess.new(
            argv,
            Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
        );
    }

    #mediaPlayer(identity = 'Murmur Probe') {
        const calls = [];
        let status = 'Playing';
        let player = null;
        const become = value => {
            status = value;
            player?.emit_property_changed('PlaybackStatus', new GLib.Variant('s', value));
        };
        const root = Gio.DBusExportedObject.wrapJSObject(
            '<node><interface name="org.mpris.MediaPlayer2">' +
                '<property name="Identity" type="s" access="read"/>' +
                '</interface></node>',
            {Identity: identity},
        );
        player = Gio.DBusExportedObject.wrapJSObject(
            '<node><interface name="org.mpris.MediaPlayer2.Player">' +
                '<method name="Pause"/>' +
                '<method name="Play"/>' +
                '<property name="CanPause" type="b" access="read"/>' +
                '<property name="Metadata" type="a{sv}" access="read"/>' +
                '<property name="PlaybackStatus" type="s" access="read"/>' +
                '</interface></node>',
            {
                CanPause: true,
                Metadata: {
                    'xesam:artist': new GLib.Variant('as', ['The Probes']),
                    'xesam:title': new GLib.Variant('s', 'Probe tune'),
                },
                Pause: () => {
                    calls.push('Pause');
                    become('Paused');
                },
                Play: () => {
                    calls.push('Play');
                    become('Playing');
                },
                get PlaybackStatus() {
                    return status;
                },
            },
        );
        root.export(Gio.DBus.session, '/org/mpris/MediaPlayer2');
        player.export(Gio.DBus.session, '/org/mpris/MediaPlayer2');
        let ownerId = Gio.bus_own_name_on_connection(
            Gio.DBus.session,
            'org.mpris.MediaPlayer2.MurmurProbe',
            Gio.BusNameOwnerFlags.NONE,
            null,
            null,
        );
        return {
            become,
            calls: () => calls.join(', ') || 'no calls',
            called: () => calls.length,
            status: () => status,
            release: () => {
                if (!ownerId) return;
                Gio.bus_unown_name(ownerId);
                ownerId = 0;
                root.unexport();
                player.unexport();
            },
        };
    }

    async #checkBus(murmur, recorded) {
        const call = (path, service) =>
            new Promise(resolve => {
                Gio.DBus.session.call(
                    'org.gnome.Shell',
                    '/org/gnome/Shell/Extensions/Murmur',
                    'org.gnome.Shell.Extensions.Murmur',
                    'Transcribe',
                    new GLib.Variant('(ss)', [path, service]),
                    null,
                    Gio.DBusCallFlags.NONE,
                    -1,
                    null,
                    (connection, result) => {
                        try {
                            connection.call_finish(result);
                            resolve(null);
                        } catch (error) {
                            Gio.DBusError.strip_remote_error(error);
                            resolve(error.message);
                        }
                    },
                );
            });
        const settings = murmur.stateObj.getSettings();
        const keys = ['mistral-api-key', 'xai-api-key'];
        const saved = keys.map(key => settings.get_string(key));
        settings.set_string('mistral-api-key', 'probe');
        settings.set_string('xai-api-key', '');

        const cache = GLib.get_user_cache_dir();
        const notes = GLib.build_filenamev([cache, 'probe-notes.txt']);
        GLib.file_set_contents(notes, 'not a sound in here\n');
        const missing = GLib.build_filenamev([cache, 'nowhere', 'probe.opus']);
        const audio = recorded?.get_path() ?? missing;

        const refused = [
            ['an unknown service', audio, 'whisper', 'No transcription service is named whisper'],
            [
                'a path that is not a full path',
                'probe.opus',
                'mistral',
                'probe.opus is not a full path',
            ],
            [
                'a service with no key',
                audio,
                'xai',
                'Set your xAI API key in the extension preferences',
            ],
            ['a file that is not there', missing, 'mistral', `${missing} does not exist`],
            ['a file that is not audio', notes, 'mistral', "Murmur can't read this file: "],
        ];
        for (const [what, path, service, message] of refused) {
            const answer = await call(path, service);
            this.#ok(
                `transcribing refuses ${what}`,
                answer?.startsWith(message) ?? false,
                JSON.stringify(answer),
            );
        }
        GLib.unlink(notes);

        const before = new Set(Object.keys(Main.panel.statusArea));
        const answer = recorded ? await call(audio, 'mistral') : 'nothing was recorded';
        const role = Object.keys(Main.panel.statusArea).find(
            key => !before.has(key) && key.startsWith('murmur-recording-'),
        );
        const labels = role ? this.#texts(Main.panel.statusArea[role]) : [];
        this.#checkExtensionCycle(murmur);
        this.#ok('transcribing a file is accepted', answer === null, JSON.stringify(answer));
        this.#ok(
            'a file being transcribed shows its pill',
            labels.includes('Transcribing…'),
            JSON.stringify(labels),
        );

        await this.#settle();
        this.#ok(
            'the pill goes with the extension',
            role !== undefined && Main.panel.statusArea[role] === undefined,
        );
        this.#ok(
            'the extension answers on the bus again',
            (await call(missing, 'mistral')) === `${missing} does not exist`,
        );
        await this.#checkTranscribedContext(call, murmur);
        await this.#checkTranscribed(call, settings);
        keys.forEach((key, index) => settings.set_string(key, saved[index]));
    }

    async #checkTranscribedContext(call, murmur) {
        const cache = GLib.get_user_cache_dir();
        const name = '2026-10-27T09-15-59';
        const audio = Gio.File.new_for_path(GLib.build_filenamev([cache, `${name}.opus`]));
        const transcript = GLib.build_filenamev([cache, `${name}.md`]);
        const log = GLib.build_filenamev([
            GLib.get_user_state_dir(),
            MURMUR_UUID,
            'context',
            `${name}.jsonl`,
        ]);
        try {
            await this.#writeStereo(audio);
        } catch (error) {
            this.#fail('a transcript opens with where and when it was recorded', `${error}`);
            return;
        }
        GLib.mkdir_with_parents(GLib.path_get_dirname(log), 0o700);
        GLib.file_set_contents(
            log,
            [
                {
                    audio: audio.get_path(),
                    computer: 'probe-computer',
                    microphone: 'Probe microphone',
                    network: null,
                    output: 'Probe output',
                },
                {app: 'Probe', at: 0, kind: 'focused', title: 'Probe window'},
            ]
                .map(entry => `${JSON.stringify(entry)}\n`)
                .join(''),
        );

        const heard = await this.#transcribed(call, audio);
        heard.notification?.destroy();
        const written = GLib.file_test(transcript, GLib.FileTest.EXISTS)
            ? new TextDecoder().decode(GLib.file_get_contents(transcript)[1])
            : '';
        this.#ok(
            'a transcript opens with where and when it was recorded',
            written.startsWith(
                [
                    '---',
                    'computer: probe-computer',
                    'day: Tuesday',
                    'ended: 2026-10-27T09:16:01',
                    'microphone: Probe microphone',
                    'output: Probe output',
                    'started: 2026-10-27T09:15:59',
                    'transcribed-by: Mistral Voxtral (voxtral-small-transcribe-3-1)',
                    '---',
                    '09:15:59 [focused] Probe: "Probe window"',
                ].join('\n'),
            ),
            `${JSON.stringify(written)} after ${heard.said}`,
        );
        this.#ok(
            'a transcript with a header still holds what was said',
            written.includes(GLib.getenv('PROBE_SENTENCE') ?? '-'),
            JSON.stringify(written),
        );

        audio.delete(null);
        removeFile(Gio.File.new_for_path(transcript));
        murmur.stateObj.disable();
        murmur.stateObj.enable();
        const gone = await this.#until(() => !GLib.file_test(log, GLib.FileTest.EXISTS));
        this.#ok('what was around a recording goes once its audio is gone', gone, log);
        removeFile(Gio.File.new_for_path(log));
    }

    async #checkTranscribed(call, settings) {
        const cache = GLib.get_user_cache_dir();
        const audio = Gio.File.new_for_path(GLib.build_filenamev([cache, 'probe-call.opus']));
        const transcript = GLib.build_filenamev([cache, 'probe-call.md']);
        try {
            await this.#writeStereo(audio);
        } catch (error) {
            this.#fail('a transcribed recording ends in a notification', `${error}`);
            return;
        }

        settings.set_string('mistral-api-key', 'probe-silent');
        const silent = await this.#transcribed(call, audio);
        this.#ok(
            'a recording with no words heard says so and leaves no transcript',
            silent.notification?.title === 'No words were heard' &&
                !GLib.file_test(transcript, GLib.FileTest.EXISTS),
            silent.said,
        );
        this.#ok(
            'a recording with no words heard offers Open and Copy path',
            this.#offers(silent.notification) === 'Open, Copy path',
            this.#offers(silent.notification),
        );
        const pointed = silent.notification
            ? await this.#copyPath(silent.notification)
            : silent.said;
        this.#ok(
            "Copy path puts the audio's path on the clipboard",
            pointed === audio.get_path(),
            JSON.stringify(pointed),
        );
        silent.notification?.destroy();

        settings.set_string('mistral-api-key', 'probe');
        const heard = await this.#transcribed(call, audio);
        this.#ok(
            'a transcribed recording ends in a notification',
            heard.notification?.title === 'Recording transcribed',
            heard.said,
        );
        this.#ok(
            'its notification offers Open and Copy path',
            this.#offers(heard.notification) === 'Open, Copy path',
            this.#offers(heard.notification),
        );
        const copied = heard.notification ? await this.#copyPath(heard.notification) : heard.said;
        this.#ok(
            "Copy path puts the transcript's path on the clipboard",
            copied === transcript,
            JSON.stringify(copied),
        );
        const sentence = GLib.getenv('PROBE_SENTENCE') ?? '';
        const written = GLib.file_test(transcript, GLib.FileTest.EXISTS)
            ? new TextDecoder().decode(GLib.file_get_contents(transcript)[1])
            : '';
        this.#ok(
            'the transcript holds what the service heard',
            sentence.length > 0 && written.includes(sentence),
            `${JSON.stringify(written)} after ${heard.said}`,
        );
        heard.notification?.destroy();

        settings.set_string('mistral-api-key', 'probe-silent');
        const again = await this.#transcribed(call, audio);
        const kept = GLib.file_test(transcript, GLib.FileTest.EXISTS)
            ? new TextDecoder().decode(GLib.file_get_contents(transcript)[1])
            : '';
        this.#ok(
            'a transcript already there outlives a transcription that hears no words',
            again.notification?.title === 'No words were heard' &&
                written.length > 0 &&
                kept === written,
            `${JSON.stringify(kept)} after ${again.said}`,
        );
        again.notification?.destroy();
        audio.delete(null);
        if (GLib.file_test(transcript, GLib.FileTest.EXISTS)) GLib.unlink(transcript);
    }

    async #transcribed(call, audio) {
        const seen = new Set(this.#notifications());
        const refusal = await call(audio.get_path(), 'mistral');
        if (refusal !== null) return {notification: null, said: `refused: ${refusal}`};
        const notification = await this.#notified(seen);
        return {
            notification,
            said: notification
                ? `"${notification.title}": ${JSON.stringify(notification.body)}`
                : 'no notification within 20 seconds',
        };
    }

    #offers(notification) {
        return notification?.actions.map(action => action.label).join(', ') ?? 'no notification';
    }

    async #copyPath(notification) {
        const clipboard = St.Clipboard.get_default();
        clipboard.set_text(St.ClipboardType.CLIPBOARD, 'nothing was copied');
        const banner = () =>
            this.#descendants(
                Main.layoutManager.uiGroup,
                actor =>
                    actor.notification === notification &&
                    (actor.style_class?.includes('notification-banner') ?? false),
            )[0] ?? null;
        const button = () => {
            const shown = banner();
            return shown
                ? (this.#descendants(
                      shown,
                      actor => actor instanceof St.Button && actor.label === 'Copy path',
                  )[0] ?? null)
                : null;
        };
        if (!(await this.#until(() => banner()?.mapped === true, 30)))
            return 'the notification never showed as a banner';
        await this.#settle();
        const shown = banner();
        if (!shown) return 'the banner went before the pointer reached it';

        const {primaryMonitor} = Main.layoutManager;
        await this.#point(
            primaryMonitor.x + primaryMonitor.width / 2,
            primaryMonitor.y + primaryMonitor.height / 2,
        );
        await this.#point(...this.#centre(shown));
        if (!(await this.#until(() => shown.expanded && button()?.mapped === true, 20)))
            return 'hovering the banner never showed its buttons';
        await this.#settle();

        const target = button();
        if (!target) return 'the banner went before its button was pressed';
        const {hovered, pressed} = await this.#click(...this.#centre(target), target);
        if (!hovered || !pressed)
            return `Copy path never took the press: hover=${hovered} pressed=${pressed}`;
        return new Promise(resolve =>
            clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text)),
        );
    }

    async #checkPieces({cutPiece, layoutOf, piecesOf}) {
        const cancellable = new Gio.Cancellable();
        const file = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_cache_dir(), 'probe-stereo.opus']),
        );
        let layout;
        let pieces;
        try {
            await this.#writeStereo(file);
            layout = await layoutOf(file, cancellable);
            pieces = await piecesOf(
                file,
                layout.seconds,
                {longest: 0.5, overlap: 0.1},
                cancellable,
            );
        } catch (error) {
            this.#fail('a recording is planned as pieces', `${error}`);
            return;
        }
        this.#ok(
            'a recording is read as the channels it names',
            JSON.stringify(layout.channels) === '["microphone","desktop"]',
            JSON.stringify(layout),
        );
        const near = (first, second) => Math.abs(first - second) < 0.001;
        this.#ok(
            'a recording is planned as pieces end to end',
            pieces.length >= 3 &&
                pieces[0].own.start === 0 &&
                near(pieces.at(-1).own.end, layout.seconds) &&
                pieces.every(
                    (piece, index) =>
                        piece.own.end > piece.own.start &&
                        (index === 0 || piece.own.start === pieces[index - 1].own.end),
                ),
            JSON.stringify(pieces),
        );
        this.#ok(
            'each piece also hears a tenth of a second of its neighbours',
            pieces.every(
                ({heard, own}) =>
                    near(heard.start, Math.max(0, own.start - 0.1)) &&
                    near(heard.end, Math.min(layout.seconds, own.end + 0.1)),
            ),
            JSON.stringify(pieces),
        );

        const {heard} = pieces[1];
        try {
            const tone = await cutPiece(file, heard, {index: 0, of: 2}, 'ogg', cancellable);
            const silence = await cutPiece(file, heard, {index: 1, of: 2}, 'ogg', cancellable);
            const both = await cutPiece(file, heard, null, 'ogg', cancellable);
            const halves = await cutPiece(
                file,
                {end: 1, start: 0},
                {index: 0, of: 2},
                'ogg',
                cancellable,
            );
            const wave = await cutPiece(file, heard, {index: 0, of: 2}, 'wav', cancellable);
            const cut = tone && (await layoutOf(tone, cancellable));
            const waveCut = wave && (await layoutOf(wave, cancellable));
            const header =
                wave && new TextDecoder().decode(wave.load_contents(null)[1].subarray(0, 4));
            [tone, both, halves, wave].forEach(piece => piece?.delete(null));
            this.#ok(
                'a channel is cut out of the recording at the length its piece hears',
                cut !== null &&
                    Math.abs(cut.seconds - (heard.end - heard.start)) < 0.05 &&
                    cut.channels === null,
                `${JSON.stringify(cut)} for ${JSON.stringify(heard)}`,
            );
            this.#ok('a channel with nothing on it is not cut at all', silence === null);
            this.#ok('a recording can be cut as one track', both !== null);
            this.#ok('a piece a whole number of half seconds long is heard', halves !== null);
            this.#ok(
                'a piece for this computer is cut as a WAV the length its piece hears',
                header === 'RIFF' &&
                    waveCut !== null &&
                    Math.abs(waveCut.seconds - (heard.end - heard.start)) < 0.05,
                `${header} ${JSON.stringify(waveCut)} for ${JSON.stringify(heard)}`,
            );
        } catch (error) {
            this.#fail(
                'a channel is cut out of the recording at the length its piece hears',
                `${error}`,
            );
        }
        file.delete(null);
    }

    async #writeStereo(file) {
        const {default: Gst} = await import('gi://Gst');
        Gst.init(null);
        const source = (wave, mask, pad) =>
            `audiotestsrc num-buffers=150 samplesperbuffer=480 wave=${wave} ! ` +
            `audio/x-raw,format=F32LE,rate=48000,channels=1,channel-mask=(bitmask)${mask} ! ` +
            `channels.sink_${pad}`;
        const pipeline = Gst.parse_launch(
            [
                'audiointerleave name=channels ! audioconvert ! taginject name=tags ! opusenc ! ' +
                    'oggmux ! filesink name=file',
                source('sine', 1, 0),
                source('silence', 2, 1),
            ].join(' '),
        );
        pipeline.get_by_name('file').set_property('location', file.get_path());
        pipeline
            .get_by_name('tags')
            .set_property('tags', 'extended-comment="MURMUR_CHANNELS=microphone,desktop"');
        pipeline.set_state(Gst.State.PLAYING);
        const message = pipeline
            .get_bus()
            .timed_pop_filtered(5 * Gst.SECOND, Gst.MessageType.EOS | Gst.MessageType.ERROR);
        pipeline.set_state(Gst.State.NULL);
        if (message?.type !== Gst.MessageType.EOS)
            throw new Error(
                message?.parse_error()[0]?.message ?? 'the stereo file was not written',
            );
    }

    #checkExtensionCycle(murmur) {
        try {
            murmur.stateObj.disable();
            murmur.stateObj.enable();
            this.#ok('the extension survives disable and enable', true);
        } catch (error) {
            this.#fail('the extension survives disable and enable', `${error}`);
        }
    }
}

function namesIn(folder) {
    try {
        const children = folder.enumerate_children(
            'standard::name',
            Gio.FileQueryInfoFlags.NONE,
            null,
        );
        const names = [];
        for (let info = children.next_file(null); info; info = children.next_file(null))
            names.push(info.get_name());
        children.close(null);
        return names;
    } catch {
        return [];
    }
}

function removeFile(file) {
    try {
        file.delete(null);
    } catch {}
}
