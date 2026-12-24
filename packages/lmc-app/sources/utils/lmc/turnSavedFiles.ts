import type { Message, ToolCallMessage } from '@/sync/typesMessage';
import { parseMarkdown, type MarkdownBlock, type MarkdownSpan } from '@/components/markdown/parseMarkdown';
import { currentSavedFileId } from './savedFileLink';

export interface SavedFileMeta {
    id: string;
    name: string;
    size: number;
    messageId: string;
}

export interface TurnSavedFilesIndex {
    /** Standalone `publish_file` tool-call message IDs promoted into prose in the same turn. */
    absorbedMessageIds: ReadonlySet<string>;
    /** For each agent-text message ID, the map of referenced saved-file assetId -> metadata. */
    byMessageId: ReadonlyMap<string, ReadonlyMap<string, SavedFileMeta>>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NESTED_BLOCK_DEPTH = 4;
const MAX_PARSE_CACHE_ENTRIES = 256;

// Bounded memo cache keyed by `origin\0text` so streaming updates do not re-parse older messages.
const referencedIdsCache = new Map<string, ReadonlySet<string>>();

export function parseSavedFileToolMessage(msg: Message): SavedFileMeta | null {
    if (msg.kind !== 'tool-call' || msg.tool.name !== 'file') return null;
    const input = msg.tool.input as { assetId?: unknown; name?: unknown; size?: unknown } | null | undefined;
    if (!input || typeof input.assetId !== 'string' || !UUID_RE.test(input.assetId)) return null;
    if (typeof input.name !== 'string' || input.name.length === 0) return null;
    if (typeof input.size !== 'number' || !Number.isFinite(input.size) || input.size < 0) return null;
    return {
        id: input.assetId,
        name: input.name,
        size: input.size,
        messageId: msg.id,
    };
}

function collectReferencedSavedIdsFromBlocks(
    blocks: MarkdownBlock[],
    out: Set<string>,
    origin: string | undefined,
    depth: number,
): void {
    const checkUrl = (url: string | null | undefined) => {
        if (!url) return;
        const id = currentSavedFileId(url, origin);
        if (id) out.add(id);
    };
    const checkSpans = (spans: MarkdownSpan[]) => {
        for (const span of spans) {
            if (span.url) checkUrl(span.url);
        }
    };
    for (const block of blocks) {
        switch (block.type) {
            case 'text':
                checkSpans(block.content);
                break;
            case 'image':
                checkUrl(block.url);
                break;
            case 'list':
                for (const item of block.items) {
                    checkSpans(item.spans);
                    if (item.images) {
                        for (const img of item.images) checkUrl(img.url);
                    }
                }
                break;
            case 'numbered-list':
                for (const item of block.items) {
                    checkSpans(item.spans);
                    if (item.images) {
                        for (const img of item.images) checkUrl(img.url);
                    }
                }
                break;
            case 'quote':
            case 'callout':
                // Visible quote/callout cards inherit TurnSavedFilesContext (capped depth prevents pathological nesting).
                if (depth < MAX_NESTED_BLOCK_DEPTH) {
                    collectReferencedSavedIdsFromBlocks(parseMarkdown(block.content), out, origin, depth + 1);
                }
                break;
            // Deliberately skip headers, collapsed <details>, tables, code blocks, mermaid, math, options & interactive blocks:
            // never hide a top-level file card if its only mention lives in a collapsed/narrow/non-card surface.
            default:
                break;
        }
    }
}

function scanVisibleSavedFileIds(text: string, origin?: string): ReadonlySet<string> {
    if (!text.includes('saved-files/')) return EMPTY_ID_SET;
    const cacheKey = `${origin ?? ''}\0${text}`;
    const cached = referencedIdsCache.get(cacheKey);
    if (cached) return cached;
    const out = new Set<string>();
    collectReferencedSavedIdsFromBlocks(parseMarkdown(text), out, origin, 0);
    if (referencedIdsCache.size >= MAX_PARSE_CACHE_ENTRIES) {
        const oldestKey = referencedIdsCache.keys().next().value;
        if (oldestKey !== undefined) referencedIdsCache.delete(oldestKey);
    }
    referencedIdsCache.set(cacheKey, out);
    return out;
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set();

/**
 * Matches standalone `publish_file` SavedFileCard tool calls against `saved-files/<assetId>`
 * references in the same assistant turn's FINAL visible `agent-text` message.
 *
 * Invariant: a standalone SavedFileCard is marked absorbed IF AND ONLY IF the turn's final
 * non-collapsed prose reply references that `assetId` inside a surface that renders the
 * unified preview-capable SavedFileCard directly in place (paragraph, list item, image line,
 * quote, or callout — never intermediate folded work-group text, headings, collapsed details,
 * tables, or code blocks).
 */
export function buildTurnSavedFilesIndex(
    messages: Message[],
    options?: { ignoredIds?: ReadonlySet<string>; origin?: string },
): TurnSavedFilesIndex {
    const ignoredIds = options?.ignoredIds;
    const origin = options?.origin;
    const absorbedMessageIds = new Set<string>();
    const byMessageId = new Map<string, ReadonlyMap<string, SavedFileMeta>>();

    // Messages are newest-first. Group contiguous assistant turns split on non-ignored user-text.
    let turnStart = 0;
    const processTurn = (start: number, end: number) => {
        const filesByAssetId = new Map<string, SavedFileMeta>();
        const toolMessageIdsByAssetId = new Map<string, string[]>();
        // Newest-first scan: the FIRST non-thinking non-empty agent-text in this turn is the
        // final visible reply that will NEVER be folded into an AgentWorkGroupItem.
        let finalAgentMsg: { id: string; text: string } | null = null;

        for (let i = start; i < end; i++) {
            const msg = messages[i];
            if (ignoredIds?.has(msg.id)) continue;
            if (msg.kind === 'tool-call') {
                const parsed = parseSavedFileToolMessage(msg as ToolCallMessage);
                if (parsed) {
                    if (!filesByAssetId.has(parsed.id)) {
                        filesByAssetId.set(parsed.id, parsed);
                    }
                    const list = toolMessageIdsByAssetId.get(parsed.id);
                    if (list) list.push(msg.id);
                    else toolMessageIdsByAssetId.set(parsed.id, [msg.id]);
                }
            } else if (!finalAgentMsg && msg.kind === 'agent-text' && !msg.isThinking && msg.text.trim().length > 0) {
                finalAgentMsg = { id: msg.id, text: msg.text };
            }
        }

        if (filesByAssetId.size === 0 || !finalAgentMsg) return;
        const referenced = scanVisibleSavedFileIds(finalAgentMsg.text, origin);
        if (referenced.size === 0) return;

        const msgMap = new Map<string, SavedFileMeta>();
        for (const assetId of referenced) {
            const meta = filesByAssetId.get(assetId);
            if (!meta) continue;
            msgMap.set(assetId, meta);
            for (const toolMsgId of toolMessageIdsByAssetId.get(assetId) ?? []) {
                absorbedMessageIds.add(toolMsgId);
            }
        }
        if (msgMap.size > 0) {
            byMessageId.set(finalAgentMsg.id, msgMap);
        }
    };

    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        if (msg.kind === 'user-text' && !ignoredIds?.has(msg.id)) {
            processTurn(turnStart, i);
            turnStart = i + 1;
        }
    }
    processTurn(turnStart, messages.length);

    return { absorbedMessageIds, byMessageId };
}

/** Unique published saved files referenced inside a span list, in link order. */
export function extractSavedFilesFromSpans(
    spans: MarkdownSpan[],
    savedFiles: ReadonlyMap<string, SavedFileMeta> | null | undefined,
    origin?: string,
): SavedFileMeta[] {
    if (!savedFiles || savedFiles.size === 0) return [];
    const seen = new Set<string>();
    const out: SavedFileMeta[] = [];
    for (const span of spans) {
        if (!span.url) continue;
        const id = currentSavedFileId(span.url, origin);
        if (!id || seen.has(id)) continue;
        const meta = savedFiles.get(id);
        if (meta) {
            seen.add(id);
            out.push(meta);
        }
    }
    return out;
}

/**
 * Returns the single SavedFileMeta when a paragraph consists SOLELY of one saved-file link
 * (and optional surrounding whitespace), so the renderer can replace the bare link line
 * directly with the unified preview-capable SavedFileCard (strictly 1x display).
 */
export function singleLinkOnlySavedFile(
    spans: MarkdownSpan[],
    savedFiles: ReadonlyMap<string, SavedFileMeta> | null | undefined,
    origin?: string,
): SavedFileMeta | null {
    if (!savedFiles || savedFiles.size === 0) return null;
    let found: SavedFileMeta | null = null;
    for (const span of spans) {
        if (span.url) {
            const id = currentSavedFileId(span.url, origin);
            const meta = id ? savedFiles.get(id) ?? null : null;
            if (!meta || found) return null;
            found = meta;
        } else if (span.text.trim().length > 0) {
            return null;
        }
    }
    return found;
}
