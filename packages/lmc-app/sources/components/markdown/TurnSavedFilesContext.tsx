import * as React from 'react';
import type { SavedFileMeta } from '@/utils/lmc/turnSavedFiles';

export interface TurnSavedFiles {
    /** Published files this message refers to, by saved-file id. Null when there are none. */
    files: ReadonlyMap<string, SavedFileMeta> | null;
    /** The reply the files are drawn in, for actions that belong to it. */
    source?: { sessionId?: string; messageId?: string };
    /**
     * Asks to draw the card for a file. The first block to ask owns it; everyone after gets
     * false, so a file named three times in one message still shows one card. The owner may
     * ask again on a later render and keeps its answer.
     */
    claim: (id: string, owner: string) => boolean;
}

/** The transcript's index, message id to the files that message links to, for replies drawn away from the main list. */
export const TurnSavedFilesIndexContext = React.createContext<ReadonlyMap<string, ReadonlyMap<string, SavedFileMeta>> | null>(null);

const NONE: TurnSavedFiles = { files: null, claim: () => false };

export const TurnSavedFilesContext = React.createContext<TurnSavedFiles>(NONE);

/** One claim ledger per message; nested quotes, callouts and details share their message's. */
export function createTurnSavedFiles(files: ReadonlyMap<string, SavedFileMeta> | null | undefined, source?: TurnSavedFiles['source']): TurnSavedFiles {
    if (!files || files.size === 0) return NONE;
    const owners = new Map<string, string>();
    return {
        files,
        source,
        claim: (id, owner) => {
            if (!files.has(id)) return false;
            const current = owners.get(id);
            if (current === undefined) {
                owners.set(id, owner);
                return true;
            }
            return current === owner;
        },
    };
}

/** The message's files and a claim bound to the calling block. `slot` tells apart rows of one block. */
export function useTurnSavedFiles(): Pick<TurnSavedFiles, 'files' | 'source'> & { claim: (id: string, slot?: string | number) => boolean } {
    const context = React.useContext(TurnSavedFilesContext);
    const owner = React.useId();
    return React.useMemo(() => ({
        files: context.files,
        source: context.source,
        claim: (id: string, slot?: string | number) => context.claim(id, slot === undefined ? owner : `${owner}/${slot}`),
    }), [context, owner]);
}
