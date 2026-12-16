import Clutter from 'gi://Clutter';
import type Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {whenCancelled} from '../async.js';
import {cancellation} from '../errors.js';

const POLL_MS = 50;

const MODIFIERS =
    Clutter.ModifierType.CONTROL_MASK |
    Clutter.ModifierType.HYPER_MASK |
    Clutter.ModifierType.META_MASK |
    Clutter.ModifierType.MOD1_MASK |
    Clutter.ModifierType.MOD4_MASK |
    Clutter.ModifierType.SHIFT_MASK |
    Clutter.ModifierType.SUPER_MASK;

export function heldModifiers(): number {
    const [, , state] = global.get_pointer();
    return state & MODIFIERS;
}

export function untilModifiers(
    settled: (held: number) => boolean, cancellable: Gio.Cancellable): Promise<void> {
    return new Promise((resolve, reject) => {
        if (cancellable.is_cancelled()) {
            reject(cancellation());
            return;
        }
        if (settled(heldModifiers())) {
            resolve();
            return;
        }
        let release = () => {};
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_MS, () => {
            if (!settled(heldModifiers()))
                return GLib.SOURCE_CONTINUE;
            release();
            resolve();
            return GLib.SOURCE_REMOVE;
        });
        release = whenCancelled(cancellable, () => {
            GLib.source_remove(id);
            reject(cancellation());
        });
    });
}
