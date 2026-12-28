import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import type Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {type LoneModifier, loneModifier, readAccelerator, type ShortcutKey} from '../settings.js';

const MODIFIER_KEYVALS = [
    Gdk.KEY_Alt_L,
    Gdk.KEY_Alt_R,
    Gdk.KEY_Control_L,
    Gdk.KEY_Control_R,
    Gdk.KEY_Hyper_L,
    Gdk.KEY_Hyper_R,
    Gdk.KEY_ISO_Level3_Shift,
    Gdk.KEY_Meta_L,
    Gdk.KEY_Meta_R,
    Gdk.KEY_Shift_L,
    Gdk.KEY_Shift_R,
    Gdk.KEY_Super_L,
    Gdk.KEY_Super_R,
];

function loneModifierLabel(modifier: LoneModifier): string {
    const labels: Record<LoneModifier, string> = {
        Alt_L: _('Left Alt'),
        Alt_R: _('Right Alt'),
        Control_L: _('Left Ctrl'),
        Control_R: _('Right Ctrl'),
        ISO_Level3_Shift: _('AltGr'),
        Shift_L: _('Left Shift'),
        Shift_R: _('Right Shift'),
    };
    return labels[modifier];
}

// A shortcut label names AltGr by its keysym, ISO_Level3_Shift, so a key on its
// own is drawn here the way a shortcut label draws each of its keys.
class KeyLabel extends Gtk.Box {
    static {
        GObject.registerClass({CssName: 'shortcut', GTypeName: 'MurmurKeyLabel'}, this);
    }

    readonly #label = new Gtk.Label({css_classes: ['keycap']});

    constructor() {
        super({valign: Gtk.Align.CENTER});
        this.append(this.#label);
    }

    set text(text: string) {
        this.#label.label = text;
    }
}

export function makeShortcutRow(
    window: Adw.PreferencesWindow,
    settings: Gio.Settings,
    key: ShortcutKey,
    options: {loneModifiers?: boolean; subtitle: string; title: string},
): Adw.ActionRow {
    const row = new Adw.ActionRow({
        title: options.title,
        subtitle: options.subtitle,
    });

    const label = new Gtk.ShortcutLabel({
        valign: Gtk.Align.CENTER,
        disabled_text: _('Disabled'),
    });
    const keyLabel = new KeyLabel();
    const sync = () => {
        const accelerator = readAccelerator(settings, key);
        const modifier = loneModifier(accelerator);
        label.visible = modifier === null;
        keyLabel.visible = modifier !== null;
        if (modifier) keyLabel.text = loneModifierLabel(modifier);
        else label.set_accelerator(accelerator);
    };
    sync();

    const labels = new Gtk.Box({valign: Gtk.Align.CENTER});
    labels.append(label);
    labels.append(keyLabel);
    const button = new Gtk.Button({valign: Gtk.Align.CENTER, has_frame: false, child: labels});
    button.connect('clicked', () =>
        captureShortcut(window, settings, key, options.loneModifiers ?? false, sync),
    );

    row.add_suffix(button);
    row.activatable_widget = button;
    return row;
}

function captureShortcut(
    window: Adw.PreferencesWindow,
    settings: Gio.Settings,
    key: ShortcutKey,
    loneModifiers: boolean,
    onDone: () => void,
): void {
    const dialog = new Adw.Window({
        modal: true,
        transient_for: window,
        hide_on_close: true,
        default_width: 400,
        default_height: 180,
    });

    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        valign: Gtk.Align.CENTER,
        halign: Gtk.Align.CENTER,
        spacing: 12,
    });
    box.append(
        new Gtk.Label({
            justify: Gtk.Justification.CENTER,
            label: loneModifiers
                ? _(
                      'Press the new shortcut, or a key like Right Ctrl alone. Backspace clears it, Esc cancels',
                  )
                : _('Press the new shortcut. Backspace clears it, Esc cancels'),
            margin_end: 24,
            margin_start: 24,
            wrap: true,
        }),
    );
    dialog.set_content(box);

    const save = (accelerator: string[]) => {
        settings.set_strv(key, accelerator);
        onDone();
        dialog.close();
        return Gdk.EVENT_STOP;
    };
    const held = new Set<number>();
    let alone: number | null = null;

    const controller = new Gtk.EventControllerKey();
    controller.connect('key-pressed', (_controller, keyval, _keycode, state) => {
        const mask = state & Gtk.accelerator_get_default_mod_mask() & ~Gdk.ModifierType.LOCK_MASK;

        if (keyval === Gdk.KEY_Escape && mask === 0) {
            dialog.close();
            return Gdk.EVENT_STOP;
        }
        if (MODIFIER_KEYVALS.includes(keyval)) {
            held.add(keyval);
            alone = held.size === 1 ? keyval : null;
            return Gdk.EVENT_STOP;
        }
        alone = null;

        if (mask === 0 && (keyval === Gdk.KEY_BackSpace || keyval === Gdk.KEY_Delete))
            return save([]);
        if (!Gtk.accelerator_valid(keyval, mask)) return Gdk.EVENT_STOP;
        return save([Gtk.accelerator_name(keyval, mask)]);
    });
    controller.connect('key-released', (_controller, keyval) => {
        const modifier =
            loneModifiers && alone === keyval ? loneModifier(Gdk.keyval_name(keyval) ?? '') : null;
        held.delete(keyval);
        alone = null;
        if (modifier) save([modifier]);
    });
    dialog.add_controller(controller);
    dialog.present();
}
