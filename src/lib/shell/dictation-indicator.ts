import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import type {Destination} from './focus.js';

const ROLE = 'murmur-dictation';

export type DictationAction = 'cancel' | 'copy' | 'stop';

// Wearing the shell's screen-recording indicator's style class puts Murmur in
// the same pill, whatever the theme.
//
// An open menu holds the keyboard, and the focused field loses its text input
// while it does, so the destination it reports is the one from before it opened.
export class DictationIndicator {
    onAction: ((action: DictationAction) => void) | null = null;

    readonly #button: PanelMenu.Button;
    readonly #copy: PopupMenu.PopupMenuItem;
    readonly #menu: PopupMenu.PopupMenu;
    readonly #stop: PopupMenu.PopupMenuItem;

    #actionId = 0;
    #destination: Destination = {kind: 'clipboard'};
    #transcribing = false;

    constructor() {
        this.#button = new PanelMenu.Button(0, 'Murmur', false);
        this.#button.add_style_class_name('screen-recording-indicator');
        this.#button.add_child(new St.Icon({icon_name: 'media-record-symbolic'}));

        this.#menu = this.#button.menu as PopupMenu.PopupMenu;
        this.#stop = menuItem(this.#menu, 'Stop', () => this.#act('stop'));
        this.#copy = menuItem(this.#menu, 'Stop and copy', () => this.#act('copy'));
        menuItem(this.#menu, 'Cancel', () => this.#act('cancel'));
        this.#sync();

        Main.panel.addToStatusArea(ROLE, this.#button, 0, 'right');
    }

    destroy(): void {
        this.#clearAction();
        this.#button.destroy();
    }

    get destination(): Destination {
        return this.#destination;
    }

    set destination(destination: Destination) {
        if (this.menuOpen)
            return;
        this.#destination = destination;
        this.#sync();
    }

    get menuOpen(): boolean {
        return this.#menu.isOpen;
    }

    transcribing(): void {
        this.#transcribing = true;
        this.#menu.close();
        this.#sync();
    }

    // An item's click carries on after its handlers, so whatever ends the
    // dictation, and the menu with it, waits for the click to finish.
    #act(action: DictationAction): void {
        this.#clearAction();
        this.#actionId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.#actionId = 0;
            this.onAction?.(action);
            return GLib.SOURCE_REMOVE;
        });
    }

    #clearAction(): void {
        if (!this.#actionId)
            return;
        GLib.source_remove(this.#actionId);
        this.#actionId = 0;
    }

    #sync(): void {
        this.#stop.visible = !this.#transcribing;
        this.#copy.visible = !this.#transcribing && this.#destination.kind === 'field';
    }
}

function menuItem(
    menu: PopupMenu.PopupMenu, label: string, run: () => void): PopupMenu.PopupMenuItem {
    const item = new PopupMenu.PopupMenuItem(label);
    menu.addMenuItem(item);
    item.connect('activate', run);
    return item;
}
