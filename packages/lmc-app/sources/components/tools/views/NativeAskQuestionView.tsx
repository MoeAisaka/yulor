import * as React from 'react';
import { storage, useSession, useSessionMessages } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { canAnswerNativeQuestion, formatNativeQuestionAnswer, getNativeQuestionState, normalizeNativeQuestions } from '@/sync/nativeQuestions';
import { InlineQuestionForm, type InlineQuestionAnswers } from './InlineQuestionForm';
import type { ToolViewProps } from './_all';

/** Native AGY questions have no waiting communication RPC; answer in the next user turn. */
export const NativeAskQuestionView = React.memo<ToolViewProps>(({ tool, sessionId }) => {
    const session = useSession(sessionId ?? '');
    const transcript = useSessionMessages(sessionId ?? '');
    const callId = tool.callId ?? '';
    const questions = React.useMemo(() => normalizeNativeQuestions(callId, tool.input), [callId, tool.input]);
    const state = React.useMemo(() => getNativeQuestionState(transcript.messages, callId), [transcript.messages, callId]);
    const submitting = React.useRef(false);

    const handleSubmit = React.useCallback(async (answers: InlineQuestionAnswers) => {
        if (!sessionId || submitting.current) throw new Error('Question is not available');
        const current = storage.getState();
        const messages = current.sessionMessages[sessionId];
        if (!canAnswerNativeQuestion(current.sessions[sessionId]) || !messages?.isLoaded
            || getNativeQuestionState(messages.messages, callId).status !== 'pending') {
            throw new Error('Question is no longer available');
        }
        const text = formatNativeQuestionAnswer(questions, answers);
        submitting.current = true;
        try {
            const delivery = await sync.sendMessage(sessionId, text, {
                source: 'option', awaitDelivery: true,
                nativeQuestionAnswer: { toolCallId: callId, answers },
            });
            if (delivery !== 'sent') throw new Error('Question answer was not delivered');
        } finally {
            submitting.current = false;
        }
    }, [sessionId, callId, questions]);

    if (questions.length === 0) return null;
    return (
        <InlineQuestionForm
            questions={questions}
            canInteract={transcript.isLoaded && canAnswerNativeQuestion(session) && state.status === 'pending'}
            submittedAnswers={state.status === 'answered' ? state.answers : null}
            onSubmit={handleSubmit}
        />
    );
});
