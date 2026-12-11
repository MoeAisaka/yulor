export const SAVED_FILE_MENU_WIDTH = 224;
export const SAVED_FILE_MENU_ITEM_HEIGHT = 36;
export const SAVED_FILE_MENU_VERTICAL_CHROME = 14;
export const SAVED_FILE_MENU_GAP = 6;
export const SAVED_FILE_MENU_VIEWPORT_MARGIN = 12;

export type SavedFileMenuAnchorRect = {
    x: number;
    y: number;
    width: number;
    height: number;
};

export function computeSavedFileMenuPosition(
    anchor: SavedFileMenuAnchorRect,
    itemCount: number,
    viewport: { width: number; height: number },
): { top: number; left: number; width: number } {
    const width = Math.min(
        SAVED_FILE_MENU_WIDTH,
        Math.max(180, viewport.width - SAVED_FILE_MENU_VIEWPORT_MARGIN * 2),
    );
    const estimatedHeight = itemCount * SAVED_FILE_MENU_ITEM_HEIGHT
        + Math.max(0, itemCount - 1) * 2
        + SAVED_FILE_MENU_VERTICAL_CHROME;
    const rawLeft = anchor.x + anchor.width - width;
    const maxLeft = Math.max(SAVED_FILE_MENU_VIEWPORT_MARGIN, viewport.width - width - SAVED_FILE_MENU_VIEWPORT_MARGIN);
    const left = Math.min(Math.max(SAVED_FILE_MENU_VIEWPORT_MARGIN, rawLeft), maxLeft);

    const belowTop = anchor.y + anchor.height + SAVED_FILE_MENU_GAP;
    const spaceBelow = viewport.height - belowTop - SAVED_FILE_MENU_VIEWPORT_MARGIN;
    const spaceAbove = anchor.y - SAVED_FILE_MENU_GAP - SAVED_FILE_MENU_VIEWPORT_MARGIN;
    let top = belowTop;
    if (spaceBelow < estimatedHeight && spaceAbove > spaceBelow) {
        top = Math.max(SAVED_FILE_MENU_VIEWPORT_MARGIN, anchor.y - SAVED_FILE_MENU_GAP - estimatedHeight);
    } else if (belowTop + estimatedHeight > viewport.height - SAVED_FILE_MENU_VIEWPORT_MARGIN) {
        top = Math.max(SAVED_FILE_MENU_VIEWPORT_MARGIN, viewport.height - SAVED_FILE_MENU_VIEWPORT_MARGIN - estimatedHeight);
    }
    return { top, left, width };
}
