import { describe, expect, it } from 'vitest';
import {
    composerPredictionDisabledNotice,
    composerPredictionPrompt,
    composerPredictionTurnReminder,
} from 'lmc-wire';

import { CHANGE_TITLE_INSTRUCTION } from '@/gemini/constants';
import { FILE_DELIVERY_INSTRUCTIONS } from '@/modules/common/fileDelivery';
import {
    buildCodexTurnPrompt,
    hashCodexEnhancedMode,
    planCodexComposerPredictionBlock,
    stripLmcSystemBlocks,
    type CodexEnhancedMode,
} from './codexPrompt';

const APPEND = '<options><option>Yes</option></options>';
const wrapped = (text: string) => `<happy-system>\n${text}\n</happy-system>`;

describe('buildCodexTurnPrompt', () => {
    it('prepends Happy append system prompt (wrapped) before the first Codex user message', () => {
        const prompt = buildCodexTurnPrompt({
            message: 'pick an option',
            mode: { appendSystemPrompt: APPEND },
            includeAppendSystemPrompt: true,
            includeTitleInstruction: true,
        });

        expect(prompt).toBe(
            `${wrapped(APPEND)}\n\n` +
            `${wrapped(FILE_DELIVERY_INSTRUCTIONS)}\n\n` +
            'pick an option\n\n' +
            wrapped(CHANGE_TITLE_INSTRUCTION),
        );
    });

    it('preserves the existing first-turn title instruction (wrapped) when no append prompt is set', () => {
        const prompt = buildCodexTurnPrompt({
            message: 'hello',
            mode: {},
            includeAppendSystemPrompt: true,
            includeTitleInstruction: true,
        });

        expect(prompt).toBe(`${wrapped(FILE_DELIVERY_INSTRUCTIONS)}\n\nhello\n\n${wrapped(CHANGE_TITLE_INSTRUCTION)}`);
    });

    it('does not inject Happy preamble on normal follow-up turns', () => {
        const prompt = buildCodexTurnPrompt({
            message: 'continue',
            mode: { appendSystemPrompt: APPEND },
            includeAppendSystemPrompt: false,
            includeTitleInstruction: false,
        });

        expect(prompt).toBe('continue');
    });

    it('adds delivery instructions to a resumed thread without depending on browser options or a title change', () => {
        const prompt = buildCodexTurnPrompt({ message: 'deliver the report', mode: {}, includeAppendSystemPrompt: false, includeTitleInstruction: false, includeFileDeliveryInstructions: true });
        expect(prompt).toBe(`${wrapped(FILE_DELIVERY_INSTRUCTIONS)}\n\ndeliver the report`);
        expect(stripLmcSystemBlocks(prompt)).toBe('deliver the report');
    });

    it('can re-inject Happy append prompt without title instruction after a thread reset', () => {
        const prompt = buildCodexTurnPrompt({
            message: 'start fresh',
            mode: { appendSystemPrompt: APPEND },
            includeAppendSystemPrompt: true,
            includeTitleInstruction: false,
        });

        expect(prompt).toBe(`${wrapped(APPEND)}\n\n${wrapped(FILE_DELIVERY_INSTRUCTIONS)}\n\nstart fresh`);
    });

    it('appends wrapped per-turn composer prediction reminder and strips it cleanly on backfill', () => {
        const reminder = composerPredictionTurnReminder();
        const prompt = buildCodexTurnPrompt({
            message: 'check status',
            mode: { appendSystemPrompt: `${APPEND}\n\n${composerPredictionPrompt(true)}` },
            includeAppendSystemPrompt: false,
            includeTitleInstruction: false,
            composerPredictionBlock: reminder,
        });

        expect(prompt).toBe(`check status\n\n${wrapped(reminder)}`);
        expect(stripLmcSystemBlocks(prompt)).toBe('check status');
    });
});

describe('planCodexComposerPredictionBlock', () => {
    const withPred = `${APPEND}\n\n${composerPredictionPrompt(true)}`;

    it('avoids duplicate reminder on first turn, emits compact reminder on follow-ups, and respects disable/ineligible turns', () => {
        // First turn already injects full appendSystemPrompt -> no extra reminder block.
        const first = planCodexComposerPredictionBlock({
            appendSystemPrompt: withPred,
            includeAppendSystemPrompt: true,
            eligible: true,
            lastEnabled: null,
        });
        expect(first).toEqual({ block: undefined, nextLastEnabled: true });

        // Follow-up human turn (or resumed legacy thread) receives the 1-line tail reminder.
        const followUp = planCodexComposerPredictionBlock({
            appendSystemPrompt: withPred,
            includeAppendSystemPrompt: false,
            eligible: true,
            lastEnabled: first.nextLastEnabled,
        });
        expect(followUp).toEqual({ block: composerPredictionTurnReminder(), nextLastEnabled: true });

        // Routine / slash / worker / group / quick-ask turns stay quiet and preserve state.
        const routine = planCodexComposerPredictionBlock({
            appendSystemPrompt: withPred,
            includeAppendSystemPrompt: false,
            eligible: false,
            lastEnabled: followUp.nextLastEnabled,
        });
        expect(routine).toEqual({ nextLastEnabled: true });

        // Disabling mid-session emits one disable override, then stays quiet.
        const disabled = planCodexComposerPredictionBlock({
            appendSystemPrompt: APPEND,
            includeAppendSystemPrompt: false,
            eligible: true,
            lastEnabled: routine.nextLastEnabled,
        });
        expect(disabled).toEqual({ block: composerPredictionDisabledNotice(), nextLastEnabled: false });

        const afterDisabled = planCodexComposerPredictionBlock({
            appendSystemPrompt: APPEND,
            includeAppendSystemPrompt: false,
            eligible: true,
            lastEnabled: disabled.nextLastEnabled,
        });
        expect(afterDisabled).toEqual({ nextLastEnabled: false });
    });
});

describe('stripLmcSystemBlocks', () => {
    it('recovers the user message from a fully-scaffolded first turn (fork backfill)', () => {
        const prompt = buildCodexTurnPrompt({
            message: 'приветик',
            mode: { appendSystemPrompt: APPEND },
            includeAppendSystemPrompt: true,
            includeTitleInstruction: true,
        });

        expect(stripLmcSystemBlocks(prompt)).toBe('приветик');
    });

    it('recovers a multi-line user message wrapped only by the title instruction', () => {
        const prompt = buildCodexTurnPrompt({
            message: 'line one\n\nline two',
            mode: {},
            includeAppendSystemPrompt: false,
            includeTitleInstruction: true,
        });

        expect(stripLmcSystemBlocks(prompt)).toBe('line one\n\nline two');
    });

    it('leaves plain text without markers untouched', () => {
        expect(stripLmcSystemBlocks('just a normal message')).toBe('just a normal message');
    });
});

describe('hashCodexEnhancedMode', () => {
    const runningMode: CodexEnhancedMode = {
        permissionMode: 'yolo', model: 'gpt-6-astra', effort: 'max',
        appendSystemPrompt: 'Offer reply options at the end of the final answer.',
    };

    it('allows steering from a newer page whose reply-option instructions changed', () => {
        expect(hashCodexEnhancedMode({
            ...runningMode,
            appendSystemPrompt: 'Offer reply options with questions, including progress updates.',
        }, 'steer')).toBe(hashCodexEnhancedMode(runningMode, 'steer'));
    });

    it.each([{ model: 'gpt-6.1-sol' }, { effort: 'high' as const }])('steers on the running model while preserving next-turn settings: %j', change => {
        const queuedMode = { ...runningMode, ...change };
        expect(hashCodexEnhancedMode(queuedMode, 'steer')).toBe(hashCodexEnhancedMode(runningMode, 'steer'));
        expect(hashCodexEnhancedMode(queuedMode)).not.toBe(hashCodexEnhancedMode(runningMode));
        expect(queuedMode).toMatchObject(change);
    });

    it('still rejects a changed permission policy while steering', () => {
        const change = { permissionMode: 'read-only' as const };
        expect(hashCodexEnhancedMode({ ...runningMode, ...change }, 'steer'))
            .not.toBe(hashCodexEnhancedMode(runningMode, 'steer'));
    });

    it('separates queued Codex messages with different append system prompts', () => {
        const baseMode: CodexEnhancedMode = {
            permissionMode: 'default',
            model: 'gpt-5.6-sol',
            effort: 'medium',
        };

        expect(hashCodexEnhancedMode({
            ...baseMode,
            appendSystemPrompt: 'options A',
        })).not.toBe(hashCodexEnhancedMode({
            ...baseMode,
            appendSystemPrompt: 'options B',
        }));
    });
});
