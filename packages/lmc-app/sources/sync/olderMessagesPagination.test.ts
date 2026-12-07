import { describe, expect, it, vi } from 'vitest';
import {
    computeOlderPaginationResult,
    findMinServerSeq,
    runOlderMessagesScan,
} from './olderMessagesPagination';

describe('olderMessagesPagination', () => {
    it('recovers the minimum positive serverSeq from loaded source messages', () => {
        expect(findMinServerSeq(undefined)).toBeUndefined();
        expect(findMinServerSeq([])).toBeUndefined();
        expect(findMinServerSeq([{ serverSeq: undefined }, { serverSeq: 0 }])).toBeUndefined();
        expect(findMinServerSeq([
            { serverSeq: 850 },
            { serverSeq: undefined },
            { serverSeq: 601 },
            { serverSeq: 720 },
        ])).toBe(601);
    });

    it('clears hasMore when pagination reaches seq 1 or fails to advance backward', () => {
        expect(computeOlderPaginationResult({
            beforeSeq: 201,
            fetchedSeqs: [200, 150, 101],
            serverHasMore: true,
        })).toEqual({
            minSeq: 101,
            advanced: true,
            hasMore: true,
        });

        // Reached seq = 1: even if serverHasMore were true, never keep a dead Load Older button.
        expect(computeOlderPaginationResult({
            beforeSeq: 50,
            fetchedSeqs: [49, 10, 1],
            serverHasMore: true,
        })).toEqual({
            minSeq: 1,
            advanced: true,
            hasMore: false,
        });

        // Stalled page (no seq < beforeSeq) must not loop infinitely.
        expect(computeOlderPaginationResult({
            beforeSeq: 50,
            fetchedSeqs: [50, 51],
            serverHasMore: true,
        })).toEqual({
            minSeq: 50,
            advanced: false,
            hasMore: false,
        });

        // Empty page ends pagination.
        expect(computeOlderPaginationResult({
            beforeSeq: 50,
            fetchedSeqs: [],
            serverHasMore: true,
        })).toEqual({
            minSeq: 50,
            advanced: false,
            hasMore: false,
        });
    });

    it('scans across multiple tool-only pages until an earlier user prompt arrives', async () => {
        // Simulate 3 pages: pages 1 and 2 contain only tool calls, page 3 contains a user prompt.
        let pageCalls = 0;
        let hasMore = true;
        let foundUserPrompt = false;

        await runOlderMessagesScan({
            maxPages: 15,
            hasMore: () => hasMore,
            isLoading: () => false,
            waitForInFlight: async () => {},
            loadPage: async () => {
                pageCalls += 1;
                if (pageCalls === 3) {
                    foundUserPrompt = true;
                }
                return true;
            },
            hasReachedTarget: () => foundUserPrompt,
        });

        expect(pageCalls).toBe(3);
    });

    it('waits for an in-flight background prefetch instead of silently dropping the user click', async () => {
        let inFlight = true;
        let foundUserPrompt = false;
        const loadPage = vi.fn(async () => {
            foundUserPrompt = true;
            return true;
        });

        await runOlderMessagesScan({
            maxPages: 10,
            hasMore: () => true,
            isLoading: () => inFlight,
            waitForInFlight: async () => {
                // Background prefetch finishes without finding a prompt
                inFlight = false;
            },
            loadPage,
            hasReachedTarget: () => foundUserPrompt,
        });

        expect(loadPage).toHaveBeenCalledTimes(1);
    });

    it('stops immediately if the in-flight prefetch already surfaced a new user prompt', async () => {
        let inFlight = true;
        let foundUserPrompt = false;
        const loadPage = vi.fn(async () => true);

        await runOlderMessagesScan({
            maxPages: 10,
            hasMore: () => true,
            isLoading: () => inFlight,
            waitForInFlight: async () => {
                inFlight = false;
                foundUserPrompt = true;
            },
            loadPage,
            hasReachedTarget: () => foundUserPrompt,
        });

        expect(loadPage).not.toHaveBeenCalled();
    });

    it('stops cleanly when history is exhausted or maxPages cap is hit', async () => {
        let calls = 0;
        let hasMore = true;

        await runOlderMessagesScan({
            maxPages: 10,
            hasMore: () => hasMore,
            isLoading: () => false,
            waitForInFlight: async () => {},
            loadPage: async () => {
                calls += 1;
                if (calls === 4) hasMore = false;
                return true;
            },
            hasReachedTarget: () => false,
        });
        expect(calls).toBe(4);

        let cappedCalls = 0;
        await runOlderMessagesScan({
            maxPages: 5,
            hasMore: () => true,
            isLoading: () => false,
            waitForInFlight: async () => {},
            loadPage: async () => {
                cappedCalls += 1;
                return true;
            },
            hasReachedTarget: () => false,
        });
        expect(cappedCalls).toBe(5);
    });
});
