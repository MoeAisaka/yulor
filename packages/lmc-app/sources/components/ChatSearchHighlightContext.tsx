import * as React from 'react';

/**
 * What the in-chat search is looking for, for the text that has to mark it. Empty when search is
 * closed, and everywhere outside a transcript.
 *
 * The active row is a second context, set per row, so stepping between matches re-renders the text
 * of two rows and not of the whole list.
 */
export const ChatSearchQueryContext = React.createContext<string>('');
export const ChatSearchActiveRowContext = React.createContext<boolean>(false);

export function useChatSearchHighlight(): { query: string; activeRow: boolean } {
    const query = React.useContext(ChatSearchQueryContext);
    const activeRow = React.useContext(ChatSearchActiveRowContext);
    return { query, activeRow };
}

/** For pictures of a message: they are drawn inside the transcript but must not show search marks. */
export function ChatSearchHighlightResetProvider({ children }: { children: React.ReactNode }) {
    return (
        <ChatSearchQueryContext.Provider value="">
            <ChatSearchActiveRowContext.Provider value={false}>{children}</ChatSearchActiveRowContext.Provider>
        </ChatSearchQueryContext.Provider>
    );
}
