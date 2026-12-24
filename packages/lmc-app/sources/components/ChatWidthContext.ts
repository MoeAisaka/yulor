import { createContext, useContext } from 'react';
import { layout } from './layout';

/**
 * Wide mode keeps a tenth of the pane as margin rather than running edge to
 * edge; the value doubles as the flag for "this column is not centred by a
 * fixed width", which the composer's gutter logic keys off.
 */
export const CHAT_WIDE_WIDTH = '90%';

// Scoped to the main conversation; settings and side chats retain their own layout.
export const ChatWidthContext = createContext<number | typeof CHAT_WIDE_WIDTH>(layout.maxWidth);
export const useChatMaxWidth = () => useContext(ChatWidthContext);

/**
 * Unobstructed outer right gutter (px) between the centred transcript column's
 * right edge and the nearest right boundary (viewport edge, scrollbar, or
 * prompt navigation rail). `null` means no outer pane measurement is mounted
 * (e.g. standalone previews or unit tests), so consumers may fall back to
 * estimating from window width.
 */
export const ChatOuterGutterContext = createContext<number | null>(null);
export const useChatOuterGutter = () => useContext(ChatOuterGutterContext);

/** Computes usable outer right gutter inside ChatList for hanging margin chrome (e.g. sender avatars). */
export function computeChatOuterRightGutter(params: {
    paneWidth: number;
    chatWidth: number | typeof CHAT_WIDE_WIDTH;
    listMargin: number;
    promptNavVisible: boolean;
    promptNavGutter: number;
    scrollbarAllowance: number;
}): number {
    if (!(params.paneWidth > 0)) return 0;
    const listWidth = Math.max(0, params.paneWidth - params.listMargin * 2);
    const colWidth = params.chatWidth === CHAT_WIDE_WIDTH
        ? listWidth * 0.9
        : Math.min(listWidth, params.chatWidth);
    const flatListRightGutter = Math.max(0, (listWidth - colWidth) / 2);
    const navOverlap = params.promptNavVisible && params.listMargin === 0
        ? params.promptNavGutter
        : 0;
    return Math.max(0, Math.floor(flatListRightGutter - Math.max(navOverlap, params.scrollbarAllowance)));
}
