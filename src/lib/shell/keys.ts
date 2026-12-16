import Clutter from 'gi://Clutter';
import type Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {whenCancelled} from '../async.js';
import {cancellation} from '../errors.js';
import type {LoneModifier} from '../settings.js';

const ALONE_MS = 250;
const INPUT_SLACK_US = 4000;
const LONE_POLL_MS = 16;
const POINTER_REST_MS = 1000;
const POLL_MS = 50;

const MODIFIERS =
    Clutter.ModifierType.CONTROL_MASK |
    Clutter.ModifierType.HYPER_MASK |
    Clutter.ModifierType.META_MASK |
    Clutter.ModifierType.MOD1_MASK |
    Clutter.ModifierType.MOD4_MASK |
    Clutter.ModifierType.MOD5_MASK |
    Clutter.ModifierType.SHIFT_MASK |
    Clutter.ModifierType.SUPER_MASK;

const LONE_MODIFIER_MASKS: Record<LoneModifier, number> = {
    Alt_L: Clutter.ModifierType.MOD1_MASK,
    Alt_R: Clutter.ModifierType.MOD1_MASK,
    Control_L: Clutter.ModifierType.CONTROL_MASK,
    Control_R: Clutter.ModifierType.CONTROL_MASK,
    ISO_Level3_Shift: Clutter.ModifierType.MOD5_MASK,
    Shift_L: Clutter.ModifierType.SHIFT_MASK,
    Shift_R: Clutter.ModifierType.SHIFT_MASK,
};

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

export type LonePressHandlers = {
    onAlone: () => void;
    onInterrupted: () => void;
    onReleased: (alone: boolean) => void;
};

// A modifier pressed on its own: alone once it has been held a moment with
// nothing else pressed, interrupted by another key. Mutter hands the keys
// pressed with it to the focused window, where no extension sees them, while
// the idle time still counts every input; so input while the pointer has
// rested a second is taken for another key.
export class LonePress {
    readonly startUs = GLib.get_monotonic_time();

    readonly #handlers: LonePressHandlers;
    readonly #mask: number;
    readonly #monitor = global.backend.get_core_idle_monitor();

    #alone = false;
    #id = 0;
    #lastInputUs: number;
    #pointerMovedUs = -Infinity;
    #x: number;
    #y: number;

    constructor(modifier: LoneModifier, handlers: LonePressHandlers) {
        this.#handlers = handlers;
        this.#mask = LONE_MODIFIER_MASKS[modifier];
        this.#lastInputUs = this.#lastInput();
        [this.#x, this.#y] = global.get_pointer();
        this.#id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LONE_POLL_MS, () => this.#poll());
    }

    destroy(): void {
        if (!this.#id)
            return;
        GLib.source_remove(this.#id);
        this.#id = 0;
    }

    #poll(): boolean {
        const nowUs = GLib.get_monotonic_time();
        const [x, y, state] = global.get_pointer();
        if (x !== this.#x || y !== this.#y) {
            this.#x = x;
            this.#y = y;
            this.#pointerMovedUs = nowUs;
        }
        const lastInputUs = this.#lastInput();
        const input = lastInputUs - this.#lastInputUs > INPUT_SLACK_US;
        this.#lastInputUs = lastInputUs;

        if ((state & this.#mask) === 0)
            return this.#end(() => this.#handlers.onReleased(this.#alone));
        if (input && nowUs - this.#pointerMovedUs >= POINTER_REST_MS * 1000)
            return this.#end(() => this.#handlers.onInterrupted());
        if (!this.#alone && nowUs - this.startUs >= ALONE_MS * 1000) {
            this.#alone = true;
            this.#handlers.onAlone();
        }
        return GLib.SOURCE_CONTINUE;
    }

    #end(report: () => void): boolean {
        this.#id = 0;
        report();
        return GLib.SOURCE_REMOVE;
    }

    #lastInput(): number {
        return GLib.get_monotonic_time() - this.#monitor.get_idletime() * 1000;
    }
}
