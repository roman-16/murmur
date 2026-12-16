import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Spinner} from 'resource:///org/gnome/shell/ui/animation.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type {BubblePosition} from '../settings.js';

const BARS = 16;
const FADE_MS = 150;
const ICON_PX = 16;
const NEAR_PX = 32;
const RESULT_HOLD_MS = 1800;

class Waveform extends St.DrawingArea {
    static {
        GObject.registerClass({GTypeName: 'MurmurWaveform'}, this);
    }

    readonly #levels: number[] = Array.from({length: BARS}, () => 0);

    push(level: number): void {
        this.#levels.shift();
        this.#levels.push(level);
        this.queue_repaint();
    }

    override vfunc_repaint(): void {
        const cr = this.get_context() as Cairo.Context;
        const [width, height] = this.get_surface_size();
        const pitch = width / (BARS * 2 - 1);

        cr.setSourceColor(this.get_theme_node().get_foreground_color());
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineWidth(pitch);
        this.#levels.forEach((level, index) => {
            const x = pitch * (index * 2 + 0.5);
            const reach = level * (height - pitch) / 2;
            cr.moveTo(x, height / 2 - reach);
            cr.lineTo(x, height / 2 + reach);
        });
        cr.stroke();
        cr.$dispose();
    }
}

export class Bubble {
    readonly #body: St.BoxLayout;
    readonly #constraint: Layout.MonitorConstraint;
    readonly #cursor: Meta.CursorTracker;
    readonly #icon: St.Icon;
    readonly #message: St.Label;
    readonly #spinner: Spinner;
    readonly #waveform: Waveform;
    readonly #words: St.Label;

    #container: St.Widget | null;
    #cursorId = 0;
    #focusWindowId = 0;
    #near = false;
    #resultId = 0;

    constructor(position: BubblePosition) {
        this.#waveform = new Waveform({
            style_class: 'murmur-waveform',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.#spinner = new Spinner(ICON_PX, {hideOnStop: true});
        this.#icon = new St.Icon({
            icon_name: 'object-select-symbolic',
            icon_size: ICON_PX,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.#message = new St.Label({visible: false, y_align: Clutter.ActorAlign.CENTER});

        const lead = new St.BoxLayout({x_align: Clutter.ActorAlign.CENTER});
        lead.add_child(this.#waveform);
        lead.add_child(this.#spinner);
        lead.add_child(this.#icon);
        lead.add_child(this.#message);

        this.#words = new St.Label({
            style_class: 'murmur-words',
            visible: false,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this.#words.clutter_text.ellipsize = Pango.EllipsizeMode.START;

        this.#body = new St.BoxLayout({
            style_class: `osd-window murmur-bubble murmur-bubble-${position}`,
        });
        // GNOME 47's box takes `vertical` and later ones `orientation`, while
        // the layout manager inside it takes `orientation` in all of them.
        (this.#body.layout_manager as Clutter.BoxLayout).orientation =
            Clutter.Orientation.VERTICAL;
        this.#body.add_child(lead);
        this.#body.add_child(this.#words);

        const top = position === 'top';
        this.#constraint = new Layout.MonitorConstraint({
            index: workingMonitorIndex(),
            workArea: true,
        });
        const container = new St.Widget({
            opacity: 0,
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_align: top ? Clutter.ActorAlign.START : Clutter.ActorAlign.END,
            y_expand: true,
        });
        container.add_constraint(this.#constraint);
        container.add_child(this.#body);
        this.#container = container;

        Main.layoutManager.addTopChrome(container);
        // A fullscreen window is handed straight to the display unless something
        // says otherwise, and an unredirected window paints over chrome.
        global.compositor.disable_unredirect();
        container.ease({
            opacity: 255,
            duration: FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        this.#focusWindowId = global.display.connect('notify::focus-window', () => this.#follow());
        this.#cursor = cursorTracker();
        this.#cursorId = this.#cursor.connect('position-invalidated', () => this.#onPointerMoved());
    }

    destroy(): void {
        this.#clearResult();
        if (this.#cursorId) {
            this.#cursor.disconnect(this.#cursorId);
            this.#cursorId = 0;
        }
        if (this.#focusWindowId) {
            global.display.disconnect(this.#focusWindowId);
            this.#focusWindowId = 0;
        }
        if (this.#container) {
            Main.layoutManager.removeChrome(this.#container);
            global.compositor.enable_unredirect();
            this.#container.destroy();
            this.#container = null;
        }
    }

    set level(level: number) {
        this.#waveform.push(level);
    }

    set words(text: string) {
        this.#words.text = text;
        this.#words.visible = text.length > 0;
    }

    transcribing(): void {
        this.#waveform.hide();
        this.#spinner.play();
    }

    showResult(message: string): void {
        this.#spinner.stop();
        this.#waveform.hide();
        this.#words.hide();
        this.#icon.show();
        this.#message.text = message;
        this.#message.show();

        this.#clearResult();
        this.#resultId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESULT_HOLD_MS, () => {
            this.#resultId = 0;
            this.#container?.ease({
                opacity: 0,
                duration: FADE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => this.destroy(),
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    #clearResult(): void {
        if (!this.#resultId)
            return;
        GLib.source_remove(this.#resultId);
        this.#resultId = 0;
    }

    #follow(): void {
        const index = workingMonitorIndex();
        if (this.#constraint.index !== index)
            this.#constraint.index = index;
    }

    #onPointerMoved(): void {
        const [x, y] = global.get_pointer();
        const [left, top] = this.#body.get_transformed_position();
        const [width, height] = this.#body.get_transformed_size();
        const near = x >= left - NEAR_PX && x <= left + width + NEAR_PX &&
            y >= top - NEAR_PX && y <= top + height + NEAR_PX;
        if (near === this.#near)
            return;

        this.#near = near;
        this.#body.ease({
            opacity: near ? 0 : 255,
            duration: FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }
}

type DisplayCursorTracker = {get_for_display(display: Meta.Display): Meta.CursorTracker};

// GNOME 47 hands the cursor tracker out through the display, 48 and later
// through the backend.
function cursorTracker(): Meta.CursorTracker {
    if ('get_cursor_tracker' in global.backend)
        return global.backend.get_cursor_tracker();
    return (Meta.CursorTracker as unknown as DisplayCursorTracker).get_for_display(global.display);
}

function workingMonitorIndex(): number {
    const focused = global.display.focus_window?.get_monitor() ?? -1;
    return focused >= 0 ? focused : global.display.get_current_monitor();
}
