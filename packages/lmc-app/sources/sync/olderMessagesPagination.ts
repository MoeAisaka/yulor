import type { NormalizedMessage } from './typesRaw';

export function findMinServerSeq(messages: readonly Pick<NormalizedMessage, 'serverSeq'>[] | undefined): number | undefined {
    if (!messages || messages.length === 0) {
        return undefined;
    }
    let minSeq = Number.POSITIVE_INFINITY;
    for (const msg of messages) {
        if (typeof msg.serverSeq === 'number' && Number.isFinite(msg.serverSeq) && msg.serverSeq > 0 && msg.serverSeq < minSeq) {
            minSeq = msg.serverSeq;
        }
    }
    return Number.isFinite(minSeq) ? minSeq : undefined;
}

export function computeOlderPaginationResult(input: {
    beforeSeq: number;
    fetchedSeqs: readonly number[];
    serverHasMore: boolean;
}): {
    minSeq: number;
    advanced: boolean;
    hasMore: boolean;
} {
    let minSeq = input.beforeSeq;
    for (const seq of input.fetchedSeqs) {
        if (seq < minSeq) {
            minSeq = seq;
        }
    }
    const advanced = input.fetchedSeqs.length > 0 && minSeq < input.beforeSeq;
    return {
        minSeq,
        advanced,
        hasMore: Boolean(input.serverHasMore) && advanced && minSeq > 1,
    };
}

export async function runOlderMessagesScan(options: {
    hasMore: () => boolean;
    isLoading: () => boolean;
    waitForInFlight: () => Promise<void>;
    loadPage: () => Promise<boolean>;
    hasReachedTarget: () => boolean;
    maxPages?: number;
}): Promise<void> {
    const maxPages = Math.max(1, Math.min(options.maxPages ?? 15, 30));

    if (options.isLoading()) {
        await options.waitForInFlight();
        if (options.hasReachedTarget()) {
            return;
        }
    }

    for (let page = 0; page < maxPages; page++) {
        if (!options.hasMore()) {
            return;
        }
        const progressed = await options.loadPage();
        if (options.hasReachedTarget()) {
            return;
        }
        if (!progressed) {
            return;
        }
    }
}
