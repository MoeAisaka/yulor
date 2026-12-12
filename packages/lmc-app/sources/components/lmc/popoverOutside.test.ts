import { describe, expect, it } from 'vitest';
import { isPressOutsidePopover } from './popoverOutside';

const node = (name: string, children: unknown[] = []) => {
    const self: { name: string; contains(n: unknown): boolean } = {
        name,
        contains: (n: unknown) => n === self || children.some(child => child === n || (child as any).contains?.(n)),
    };
    return self;
};

describe('pressing outside the new-session picker', () => {
    const option = node('model option');
    const popover = node('popover', [option]);
    const chip = node('model chip');
    const input = node('composer input');
    const margin = node('blank space beside the composer');

    it('dismisses on blank space and on the rest of the composer', () => {
        expect(isPressOutsidePopover(margin, popover, chip)).toBe(true);
        expect(isPressOutsidePopover(input, popover, chip)).toBe(true);
    });

    it('stays open for a press inside the popover or on the chip that toggles it', () => {
        expect(isPressOutsidePopover(option, popover, chip)).toBe(false);
        expect(isPressOutsidePopover(popover, popover, chip)).toBe(false);
        expect(isPressOutsidePopover(chip, popover, chip)).toBe(false);
    });

    it('does not dismiss on an event without a target, and copes with an unmounted popover', () => {
        expect(isPressOutsidePopover(null, popover, chip)).toBe(false);
        expect(isPressOutsidePopover(margin, null, chip)).toBe(true);
        expect(isPressOutsidePopover(chip, null, chip)).toBe(false);
    });
});
