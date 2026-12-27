import {
    COMPOSER_PREDICTION_PROMPT_HEADER,
    composerPredictionDisabledNotice,
    composerPredictionTurnReminder,
} from 'lmc-wire';
import { HAPPY_SYSTEM_BLOCK_CLOSE, HAPPY_SYSTEM_BLOCK_OPEN } from '@/codex/codexPrompt';
import type { Thread } from '@/codex/codexAppServerTypes';
import { CHANGE_TITLE_INSTRUCTION } from '@/gemini/constants';
import { FILE_DELIVERY_INSTRUCTIONS } from '@/modules/common/fileDelivery';

function extractHappySystemBlocks(thread: Pick<Thread, 'turns'>): string[] {
    const blocks: string[] = [];
    for (const turn of thread.turns ?? []) {
        for (const item of turn.items ?? []) {
            if (item.type !== 'userMessage' || !Array.isArray(item.content)) continue;
            for (const part of item.content) {
                if (part.type !== 'text' || !part.text.includes(HAPPY_SYSTEM_BLOCK_OPEN)) continue;
                let cursor = 0;
                while (cursor < part.text.length) {
                    const openIdx = part.text.indexOf(HAPPY_SYSTEM_BLOCK_OPEN, cursor);
                    if (openIdx < 0) break;
                    const bodyStart = openIdx + HAPPY_SYSTEM_BLOCK_OPEN.length;
                    const closeIdx = part.text.indexOf(HAPPY_SYSTEM_BLOCK_CLOSE, bodyStart);
                    if (closeIdx < 0) {
                        blocks.push(part.text.slice(bodyStart).trim());
                        break;
                    }
                    blocks.push(part.text.slice(bodyStart, closeIdx).trim());
                    cursor = closeIdx + HAPPY_SYSTEM_BLOCK_CLOSE.length;
                }
            }
        }
    }
    return blocks;
}

const RUNTIME_SCAFFOLD_PREFIXES = [
    '[Yulor Capability Marketplace',
    '[Session Bound Personal PC Folder',
    '[Account Peer Sessions',
];

const RUNTIME_MARKED_BLOCK_RE = /<!-- (YULOR-[A-Z-]+) BEGIN -->[\s\S]*?<!-- \1 END -->/g;

function isRuntimeOnlyHappyBlock(body: string): boolean {
    if (!body) return true;
    const stripped = body.replace(RUNTIME_MARKED_BLOCK_RE, '').trim();
    if (!stripped) return true;
    if (
        stripped === FILE_DELIVERY_INSTRUCTIONS.trim()
        || stripped === CHANGE_TITLE_INSTRUCTION.trim()
        || stripped === composerPredictionTurnReminder().trim()
        || stripped === composerPredictionDisabledNotice().trim()
    ) {
        return true;
    }
    const paragraphs = stripped.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    return paragraphs.length > 0 && paragraphs.every((p) =>
        p === FILE_DELIVERY_INSTRUCTIONS.trim()
        || p === CHANGE_TITLE_INSTRUCTION.trim()
        || p === composerPredictionTurnReminder().trim()
        || p === composerPredictionDisabledNotice().trim()
        || RUNTIME_SCAFFOLD_PREFIXES.some((prefix) => p.startsWith(prefix)),
    );
}

/**
 * Whether a resumed thread already carries the instructions we inject once per
 * conversation — the option-chips prompt and the title instruction, both wrapped
 * in `<happy-system>` markers.
 *
 * Only user messages are searched: that is where the wrapper is written. Reading
 * agent text as evidence would be wrong — a model quoting the marker back does
 * not mean the instructions were ever given.
 */
export function threadHasLmcSystemBlock(thread: Pick<Thread, 'turns'>): boolean {
    for (const turn of thread.turns ?? []) {
        for (const item of turn.items ?? []) {
            if (item.type !== 'userMessage' || !Array.isArray(item.content)) continue;
            for (const part of item.content) {
                if (part.type === 'text' && part.text.includes(HAPPY_SYSTEM_BLOCK_OPEN)) return true;
            }
        }
    }
    return false;
}

/**
 * Stricter resume check for client `appendSystemPrompt`: returns true only when the thread
 * carries a wrapped `<happy-system>` block beyond runtime-only scaffolding (file delivery,
 * title, marketplace/peer notices, or prediction reminders). Prevents a first-turn slash or
 * routine turn from suppressing the full `appendSystemPrompt` after an agent restart.
 */
export function threadHasAppendedSystemPrompt(thread: Pick<Thread, 'turns'>): boolean {
    return extractHappySystemBlocks(thread).some((body) => !isRuntimeOnlyHappyBlock(body));
}

/**
 * Recovers the last composer-prediction enable/disable state recorded in a resumed thread's
 * `<happy-system>` blocks so toggling predictions off after a restart still emits a disable notice.
 */
export function threadHasComposerPredictionRule(thread: Pick<Thread, 'turns'>): boolean | null {
    let last: boolean | null = null;
    for (const body of extractHappySystemBlocks(thread)) {
        if (!body.includes(COMPOSER_PREDICTION_PROMPT_HEADER)) continue;
        last = !body.includes('Disabled by the user');
    }
    return last;
}
