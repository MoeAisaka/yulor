import { describe, expect, it } from 'vitest';
import {
    composerPredictionDisabledNotice,
    composerPredictionPrompt,
    composerPredictionTurnReminder,
} from 'lmc-wire';
import {
    threadHasAppendedSystemPrompt,
    threadHasComposerPredictionRule,
    threadHasLmcSystemBlock,
} from './threadHasLmcSystem';
import { buildCodexTurnPrompt, HAPPY_SYSTEM_BLOCK_OPEN, HAPPY_SYSTEM_BLOCK_CLOSE } from '@/codex/codexPrompt';
import { FILE_DELIVERY_INSTRUCTIONS } from '@/modules/common/fileDelivery';
import { CHANGE_TITLE_INSTRUCTION } from '@/gemini/constants';
import { renderMarketplaceSessionPromptBlocks } from '@/modules/marketplace/marketplaceRuntime';

const userTurn = (text: string) => ({
    id: 't1',
    items: [{ type: 'userMessage' as const, id: 'i1', content: [{ type: 'text' as const, text }] }],
});

describe('threadHasLmcSystemBlock', () => {
    it('finds the wrapper in a user turn', () => {
        const text = `${HAPPY_SYSTEM_BLOCK_OPEN}\nuse options\n${HAPPY_SYSTEM_BLOCK_CLOSE}\n\nhello`;
        expect(threadHasLmcSystemBlock({ turns: [userTurn(text)] })).toBe(true);
    });

    it('reports a thread that never received the instructions', () => {
        expect(threadHasLmcSystemBlock({ turns: [userTurn('just a question')] })).toBe(false);
    });

    it('treats an empty or absent history as not-injected', () => {
        expect(threadHasLmcSystemBlock({ turns: [] })).toBe(false);
        expect(threadHasLmcSystemBlock({})).toBe(false);
        expect(threadHasLmcSystemBlock({ turns: [{ id: 't', items: [] }] })).toBe(false);
    });

    it('does not accept agent text as evidence', () => {
        // A model that echoes the marker has not been given the instructions.
        const thread = { turns: [{ id: 't1', items: [
            { type: 'agentMessage' as const, id: 'a1', text: `I would write ${HAPPY_SYSTEM_BLOCK_OPEN} here` },
        ] }] };
        expect(threadHasLmcSystemBlock(thread)).toBe(false);
    });

    it('scans every turn and every content part', () => {
        const thread = { turns: [
            userTurn('first'),
            { id: 't2', items: [{ type: 'userMessage' as const, id: 'i2', content: [
                { type: 'image' as const, url: 'http://x/y.png' },
                { type: 'text' as const, text: `${HAPPY_SYSTEM_BLOCK_OPEN}\nrules\n${HAPPY_SYSTEM_BLOCK_CLOSE}` },
            ] }] },
        ] };
        expect(threadHasLmcSystemBlock(thread)).toBe(true);
    });
});

describe('threadHasAppendedSystemPrompt and threadHasComposerPredictionRule', () => {
    const wrap = (body: string) => `${HAPPY_SYSTEM_BLOCK_OPEN}\n${body}\n${HAPPY_SYSTEM_BLOCK_CLOSE}`;

    it('ignores real runtime-only blocks (file delivery, title, rendered marketplace catalog/contexts/personalization, LAN notice, reminder) when checking for appended system prompt', () => {
        const renderedCatalog = renderMarketplaceSessionPromptBlocks({
            aiPersonalization: {
                baseStyle: 'default',
                warmth: 'default',
                enthusiasm: 'default',
                headersAndLists: 'default',
                emoji: 'default',
                nickname: 'Tester',
                occupation: 'Engineer',
                customInstructions: 'Always verify.',
            },
            contexts: [
                {
                    itemId: 'ctx1',
                    name: 'Team Policy',
                    slug: 'team-policy',
                    description: 'Team rules',
                    content: 'Paragraph 1.\n\nParagraph 2.',
                    locked: false,
                },
            ],
            catalogDigest: [
                {
                    id: 'skill-1',
                    kind: 'skill',
                    name: 'Demo Skill',
                    category: 'general',
                    enabled: true,
                    requiresConfig: false,
                    description: 'Helps with demos',
                },
            ],
        });
        const lanNotice = '[Session Bound Personal PC Folder]\n- Path: /tmp/demo';
        const routineFirstTurn = userTurn(buildCodexTurnPrompt({
            message: 'run sync',
            mode: {},
            includeAppendSystemPrompt: false,
            includeTitleInstruction: true,
            includeFileDeliveryInstructions: true,
            marketplaceCatalogPrompt: `${renderedCatalog}\n\n${lanNotice}`,
        }));
        expect(threadHasLmcSystemBlock({ turns: [routineFirstTurn] })).toBe(true);
        expect(threadHasAppendedSystemPrompt({ turns: [routineFirstTurn] })).toBe(false);
        expect(threadHasComposerPredictionRule({ turns: [routineFirstTurn] })).toBeNull();
    });

    it('recognizes a real appended system prompt and tracks the latest prediction rule state across restarts', () => {
        const humanFirstTurn = userTurn(
            `${wrap(`# Options\n\n${composerPredictionPrompt(true)}`)}\n\n${wrap(FILE_DELIVERY_INSTRUCTIONS)}\n\nhello`,
        );
        expect(threadHasAppendedSystemPrompt({ turns: [humanFirstTurn] })).toBe(true);
        expect(threadHasComposerPredictionRule({ turns: [humanFirstTurn] })).toBe(true);

        const followUpReminder = userTurn(`next\n\n${wrap(composerPredictionTurnReminder())}`);
        expect(threadHasComposerPredictionRule({ turns: [humanFirstTurn, followUpReminder] })).toBe(true);

        const disabledTurn = userTurn(`stop\n\n${wrap(composerPredictionDisabledNotice())}`);
        expect(threadHasComposerPredictionRule({ turns: [humanFirstTurn, followUpReminder, disabledTurn] })).toBe(false);
    });
});
