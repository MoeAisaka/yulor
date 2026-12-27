// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@/sync/typesMessage';

const predictApiMock = vi.fn();
let scopeKeyValue: string | null = 'https://yulor.test::tok-a';

vi.mock('@/sync/apiAccounts', () => ({
    getAccountRequestScopeKey: () => scopeKeyValue,
}));

vi.mock('@/sync/apiMarketplace', () => ({
    predictComposerInputApi: (...args: unknown[]) => predictApiMock(...args),
}));

import {
    clearComposerPredictionCacheForTests,
    useComposerPrediction,
    type UseComposerPredictionParams,
} from './useComposerPrediction';
import type { ComposerPrediction } from '@/utils/lmc/composerInputPrediction';

let seq = 0;
const mkBase = () => ({ id: `m${++seq}`, localId: null, createdAt: seq });
const user = (text: string): Message => ({ kind: 'user-text', ...mkBase(), text });
const agent = (text: string): Message => ({ kind: 'agent-text', ...mkBase(), text });

const turnNewestFirst = (asked: string, reply: string): Message[] => {
    const u = user(asked);
    const a = agent(reply);
    return [a, u];
};

describe('useComposerPrediction (dual-layer local + optional LLM)', () => {
    let container: HTMLDivElement;
    let root: Root;
    let latest: ComposerPrediction | null = null;

    function Harness(props: UseComposerPredictionParams) {
        latest = useComposerPrediction(props);
        return null;
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        clearComposerPredictionCacheForTests();
        predictApiMock.mockReset();
        scopeKeyValue = 'https://yulor.test::tok-a';
        latest = null;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('makes zero network calls when llmEnabled is false or when a direct local offer hits', async () => {
        const msgs = turnNewestFirst('改一下周报', '如需要我现在直接发一条预览确认，说一声即可。');
        act(() => {
            root.render(createElement(Harness, {
                enabled: true,
                state: 'waiting',
                canSend: true,
                busy: false,
                sessionId: 's1',
                messages: msgs,
                llmEnabled: true,
            }));
        });
        expect(latest).toMatchObject({ rule: 'offer', text: '好，发一条预览确认' });
        await act(async () => { vi.advanceTimersByTime(500); });
        expect(predictApiMock).not.toHaveBeenCalled();

        // Also skip LLM when a non-offer local rule already produced a visible suggestion (never swap visible text later)
        // and when the closing reply proposes a risky/destructive action.
        const riskyMsgs = turnNewestFirst('清理旧数据', '要不要我删除生产库里的旧订单表？');
        act(() => {
            root.render(createElement(Harness, {
                enabled: true,
                state: 'waiting',
                canSend: true,
                busy: false,
                sessionId: 's1',
                messages: riskyMsgs,
                llmEnabled: true,
            }));
        });
        expect(latest).toBeNull();
        await act(async () => { vi.advanceTimersByTime(500); });
        expect(predictApiMock).not.toHaveBeenCalled();

        const generalMsgs = turnNewestFirst('把质检名字改了', '周报里已经全部改好了，海报也更新完毕。');
        act(() => {
            root.render(createElement(Harness, {
                enabled: true,
                state: 'waiting',
                canSend: true,
                busy: false,
                sessionId: 's1',
                messages: generalMsgs,
                llmEnabled: false,
            }));
        });
        await act(async () => { vi.advanceTimersByTime(500); });
        expect(predictApiMock).not.toHaveBeenCalled();
    });

    it('fetches contextual LLM prediction on unmatched turns, caches per turn, and isolates accounts', async () => {
        predictApiMock.mockResolvedValue({ prediction: '发一条钉钉预览给我确认一下', source: 'llm' });
        const generalMsgs = turnNewestFirst('把质检名字改了', '周报里已经全部改好了，海报也更新完毕。');

        act(() => {
            root.render(createElement(Harness, {
                enabled: true,
                state: 'waiting',
                canSend: true,
                busy: false,
                sessionId: 's1',
                messages: generalMsgs,
                llmEnabled: true,
            }));
        });
        expect(latest).toBeNull();
        expect(predictApiMock).not.toHaveBeenCalled();

        await act(async () => {
            vi.advanceTimersByTime(200);
            await Promise.resolve();
        });
        expect(predictApiMock).toHaveBeenCalledTimes(1);
        expect(latest).toEqual({
            turnId: generalMsgs[0].id,
            text: '发一条钉钉预览给我确认一下',
            rule: 'llm',
        });

        // Re-mounting the same turn uses the per-turn cache without a second HTTP request.
        act(() => {
            root.render(createElement(Harness, {
                enabled: true,
                state: 'waiting',
                canSend: true,
                busy: false,
                sessionId: 's1',
                messages: [...generalMsgs],
                llmEnabled: true,
            }));
        });
        await act(async () => { vi.advanceTimersByTime(300); });
        expect(predictApiMock).toHaveBeenCalledTimes(1);

        // Switching signed-in account invalidates cache and fetches cleanly under the new scope.
        scopeKeyValue = 'https://yulor.test::tok-b';
        predictApiMock.mockResolvedValue({ prediction: '顺便核对一下上周数据', source: 'llm' });
        act(() => {
            root.render(createElement(Harness, {
                enabled: true,
                state: 'waiting',
                canSend: true,
                busy: false,
                sessionId: 's1',
                messages: generalMsgs,
                llmEnabled: true,
            }));
        });
        await act(async () => {
            vi.advanceTimersByTime(200);
            await Promise.resolve();
        });
        expect(predictApiMock).toHaveBeenCalledTimes(2);
        expect(latest?.text).toBe('顺便核对一下上周数据');
    });

    it('aborts in-flight LLM requests when the session turns busy', async () => {
        let capturedSignal: AbortSignal | undefined;
        predictApiMock.mockImplementation((_body: unknown, opts?: { signal?: AbortSignal }) => {
            capturedSignal = opts?.signal;
            return new Promise(() => {});
        });

        const msgs = turnNewestFirst('帮我看日志', '线上日志已经收集整理完毕。');
        act(() => {
            root.render(createElement(Harness, {
                enabled: true,
                state: 'waiting',
                canSend: true,
                busy: false,
                sessionId: 's2',
                messages: msgs,
                llmEnabled: true,
            }));
        });
        await act(async () => { vi.advanceTimersByTime(200); });
        expect(predictApiMock).toHaveBeenCalledTimes(1);
        expect(capturedSignal?.aborted).toBe(false);

        act(() => {
            root.render(createElement(Harness, {
                enabled: true,
                state: 'thinking',
                canSend: true,
                busy: true,
                sessionId: 's2',
                messages: msgs,
                llmEnabled: true,
            }));
        });
        expect(capturedSignal?.aborted).toBe(true);
        expect(latest).toBeNull();
    });
});
