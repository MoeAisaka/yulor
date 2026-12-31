import type { Message } from './typesMessage';

/** Newest first for the inverted chat list. Device clocks are not an ordering authority. */
export function compareDisplayMessages(a: Pick<Message, 'createdAt' | 'serverSeq'>, b: Pick<Message, 'createdAt' | 'serverSeq'>): number {
    if (a.serverSeq !== undefined && b.serverSeq !== undefined && a.serverSeq !== b.serverSeq) {
        return b.serverSeq - a.serverSeq;
    }
    return b.createdAt - a.createdAt;
}
