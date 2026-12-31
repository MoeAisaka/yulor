import type { ToolCall } from '@/sync/typesMessage';
import { shortToolBaseName, unwrapMcpToolCall } from './orchestrationTools';

type ImageCall = Pick<ToolCall, 'name' | 'input' | 'state' | 'result' | 'permission'>;
/** A result in its own order, so the words stay beside the picture they belong to. */
export type GeneratedPart = { type: 'image'; uri: string } | { type: 'text'; text: string };

/** Longest result, or single picture, that is looked at. Base64 is plain ASCII, so characters are bytes here. */
export const MAX_IMAGE_RESULT_CHARS = 32_000_000;
const NOTHING: GeneratedPart[] = [];

/** Whether a call draws pictures, from its name and state alone. Grouping asks this about every row, so the result is never read. */
export function isGeneratedImageTool(tool: Omit<ImageCall, 'result'>): boolean {
    if ((tool.permission && tool.permission.status !== 'approved') || tool.state === 'error') return false;
    const { name } = unwrapMcpToolCall(tool.name, tool.input);
    return /^(imagegen|image_gen|image_generation|generate_image|image_generation_call)$/.test(shortToolBaseName(name));
}

/** Only an inline raster picture; an address the model names is never visited. */
function inlinePicture(value: any): string | null {
    const source = typeof value === 'string' ? value : value?.image_url?.url ?? value?.image_url;
    const uri = typeof source === 'string' ? source
        : typeof value?.data === 'string' && value.data.length <= MAX_IMAGE_RESULT_CHARS ? 'data:' + (value.mimeType || 'image/png') + ';base64,' + value.data : null;
    return uri && uri.length <= MAX_IMAGE_RESULT_CHARS + 100 && /^data:image\/(png|jpe?g|webp|gif);base64,[a-zA-Z0-9+/]+=*$/.test(uri) ? uri : null;
}

const isPicture = (type: unknown) => type === 'image' || type === 'image_url';

function parse(raw: unknown): GeneratedPart[] {
    let result: any = raw;
    if (typeof result === 'string') {
        if (result.length > MAX_IMAGE_RESULT_CHARS) return NOTHING;
        if (/^\s*[{[]/.test(result)) {
            try { result = JSON.parse(result); } catch { return NOTHING; }
        }
    }
    if (!result) return NOTHING;
    const nested = Array.isArray(result) ? result : result.content;
    const blocks: any[] = Array.isArray(nested) ? nested : [];
    // A block of any other kind, even one with words in it, belongs to the ordinary tool card, which shows all of a result.
    if (blocks.some((block) => !isPicture(block?.type) && !(block?.type === 'text' && typeof block.text === 'string'))) return NOTHING;
    const parts: GeneratedPart[] = [];
    const say = (text: unknown) => { if (typeof text === 'string' && text.trim()) parts.push({ type: 'text', text: text.trim() }); };
    const show = (value: unknown) => {
        const uri = inlinePicture(value);
        if (uri) parts.push({ type: 'image', uri });
    };
    for (const block of blocks) {
        if (isPicture(block.type)) show(block);
        say(block.text);
    }
    if (!Array.isArray(result)) {
        if (typeof nested === 'string') say(nested);
        // Some engines repeat a block's picture on the result itself; that is the same picture, not another copy.
        const own = inlinePicture(result);
        if (own && !parts.some((part) => part.type === 'image' && part.uri === own)) parts.push({ type: 'image', uri: own });
        say(result.text);
    }
    return parts.some((part) => part.type === 'image') ? parts : NOTHING;
}

const parsedObjects = new WeakMap<object, GeneratedPart[]>();
const parsedStrings = new WeakMap<object, { raw: string; parsed: GeneratedPart[] }>();

/** Pictures can be many megabytes, so each result is read once and remembered for as long as its message lives. */
function parsedResult(tool: ImageCall): GeneratedPart[] {
    const raw: unknown = tool.result;
    if (typeof raw === 'object' && raw !== null) {
        const known = parsedObjects.get(raw) ?? parse(raw);
        parsedObjects.set(raw, known);
        return known;
    }
    if (typeof raw !== 'string') return NOTHING;
    const known = parsedStrings.get(tool);
    if (known?.raw === raw) return known.parsed;
    const parsed = parse(raw);
    parsedStrings.set(tool, { raw, parsed });
    return parsed;
}

/** The pictures a finished call produced and the words around them, in order. Nothing yet while it is still running. */
export function generatedImages(tool: ImageCall): { ratio: number; parts: GeneratedPart[] } | null {
    if (!isGeneratedImageTool(tool)) return null;
    const { input } = unwrapMcpToolCall(tool.name, tool.input);
    const size = /^(\d{2,5})x(\d{2,5})$/.exec(String(input?.size || ''));
    const ratio = size && Number(size[2]) > 0 ? Math.max(0.4, Math.min(2.5, Number(size[1]) / Number(size[2]))) : 1;
    if (tool.state === 'running') return { ratio, parts: NOTHING };
    const parts = parsedResult(tool);
    return parts.length > 0 ? { ratio, parts } : null;
}
