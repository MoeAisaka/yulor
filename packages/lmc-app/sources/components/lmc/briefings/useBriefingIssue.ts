import * as React from 'react';
import { fetchBriefingIssue, type BriefingIssueResponse } from '@/sync/apiBriefings';

const RETRY_MS = 10_000;

/**
 * One issue by its address, for anyone it was published to. Unlike the overview it also carries the
 * documents the issue is based on. Quietly tries again while the server cannot be reached.
 */
export function useBriefingIssue(id: string | undefined): { answer: BriefingIssueResponse | null; failed: 'gone' | 'network' | null; retry: () => void } {
    const [state, setState] = React.useState<{ id: string; answer: BriefingIssueResponse | null; failed: 'gone' | 'network' | null } | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const retry = React.useCallback(() => setAttempt((count) => count + 1), []);
    React.useEffect(() => {
        if (!id) return;
        const request = new AbortController();
        // `accountRequest` sets its own time limit only when no signal is passed.
        const limit = setTimeout(() => request.abort(), 15_000);
        let live = true;
        fetchBriefingIssue(id, request.signal).then(
            (answer) => { if (live) setState({ id, answer, failed: null }); },
            (error: { status?: number }) => {
                if (!live) return;
                const gone = error?.status !== undefined && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
                setState((known) => ({ id, answer: gone || known?.id !== id ? null : known.answer, failed: gone ? 'gone' : 'network' }));
            },
        ).finally(() => clearTimeout(limit));
        return () => { live = false; clearTimeout(limit); request.abort(); };
    }, [id, attempt]);
    const mine = state?.id === id ? state : null;
    const waiting = mine?.failed === 'network' && !mine.answer;
    React.useEffect(() => {
        if (!waiting) return;
        const timer = setInterval(retry, RETRY_MS);
        return () => clearInterval(timer);
    }, [waiting, retry]);
    return { answer: mine?.answer ?? null, failed: mine?.failed ?? null, retry };
}
