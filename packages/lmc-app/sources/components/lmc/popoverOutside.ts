/**
 * Whether a press landed outside a popover.
 *
 * Only the popover itself and the control that toggles it are inside. The
 * toggle has to be, or pressing it would close the popover on pointer-down and
 * open it again on click. Nothing wider may be: the new-session picker used to
 * count the whole composer row, which spans the column, so the blank space on
 * either side of the composer could not dismiss it.
 */
type Container = { contains(node: unknown): boolean } | null | undefined;

export function isPressOutsidePopover(target: unknown, popover: Container, trigger: Container): boolean {
    if (!target) return false;
    return !popover?.contains(target) && !trigger?.contains(target);
}
