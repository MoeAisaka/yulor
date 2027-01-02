import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { NativeAskQuestionView } from './NativeAskQuestionView';

const { send, submit } = vi.hoisted(() => ({ send: vi.fn(), submit: vi.fn() }));
vi.mock('@/sync/storage', () => {
    const transcript = { isLoaded: true, messages: [] };
    const session = { id: 's' };
    return {
        storage: { getState: () => ({ sessions: { s: session }, sessionMessages: { s: transcript } }) },
        useSession: () => session, useSessionMessages: () => transcript,
    };
});
vi.mock('@/sync/sync', () => ({ sync: { sendMessage: send } }));
vi.mock('@/sync/nativeQuestions', () => ({
    canAnswerNativeQuestion: () => true, getNativeQuestionState: () => ({ status: 'pending' }),
    normalizeNativeQuestions: () => [{}], formatNativeQuestionAnswer: () => 'answer',
}));
vi.mock('./InlineQuestionForm', () => ({ InlineQuestionForm: ({ onSubmit }: any) => { submit(onSubmit); return null; } }));

it('releases the native answer form for retry after an unconfirmed send', async () => {
    // @ts-expect-error react-test-renderer ships without declarations
    const renderer = (await import('react-test-renderer')).default;
    let root: any;
    await renderer.act(async () => {
        root = renderer.create(createElement(NativeAskQuestionView, { sessionId: 's', tool: { callId: 'question' } } as any));
    });
    const answer = submit.mock.calls[0][0];
    send.mockResolvedValueOnce('rejected').mockResolvedValueOnce('sent');
    await expect(answer({})).rejects.toThrow('not delivered');
    await expect(answer({})).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(2);
    await renderer.act(async () => root.unmount());
});
