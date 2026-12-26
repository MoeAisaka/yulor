/** What of a reply can go to the resource hub, and a first guess at how to describe it. No UI and no requests. */
import type { Message } from '@/sync/typesMessage';
import type { ResourceHubAccess } from '@/sync/apiResourceHub';
import { resourceUrlKey } from '@/sync/apiResourceHub';
import { currentSavedFileId } from '@/utils/lmc/savedFileLink';
import { parseSavedFileToolMessage, type SavedFileMeta } from '@/utils/lmc/turnSavedFiles';

export const HUB_HTML_MAX_BYTES = 10 * 1024 * 1024;
export const HUB_NAME_MAX = 60;
export const HUB_DESCRIPTION_MAX = 250;

export type HubTarget =
    | { kind: 'hosted_html'; key: string; fileId: string; filename: string; /** 0 when the reply does not say. */ size: number; label: string; /** Newer than the reply it is offered in. */ newer?: boolean }
    | { kind: 'link'; key: string; url: string; label: string };

export interface HubPrefill {
    name: string;
    description: string;
    project: string;
    type: string;
    lanOnly: ResourceHubAccess;
    accountRequired: ResourceHubAccess;
}

export const isHubHtmlFile = (name: string, size = 0): boolean => /\.html?$/i.test(name.trim()) && size <= HUB_HTML_MAX_BYTES;

export function htmlTarget(file: { id: string; name: string; size: number }, label = ''): HubTarget & { kind: 'hosted_html' } {
    return { kind: 'hosted_html', key: `file:${file.id.toLowerCase()}`, fileId: file.id, filename: file.name, size: file.size, label };
}

/** Clipped by the unit the server counts in, without cutting a character in half. */
function clip(text: string, max: number): string {
    const cut = text.length > max ? text.slice(0, max) : text;
    return cut.replace(/[\uD800-\uDBFF]$/, '').trim();
}

const SECRET_PARAM = /^(?:.*[-_])?(?:token|sig|signature|sign|secret|password|passwd|pwd|credential|credentials|jwt|ticket|auth|authorization|session|sessionid|sid|apikey|key|code|access[-_]?key(?:[-_]?id)?|accesstoken|authkey|hmac)$/i;
const SIGNED_PARAM = /^(?:x-(?:amz|goog|oss|cos|tos|obs)-|q-sign|q-ak)/i;

/** Links that carry their own access must not be handed to everybody. */
export function hasSecretParams(url: URL): boolean {
    const names = [...url.searchParams.keys()];
    if (url.hash.includes('=')) names.push(...new URLSearchParams(url.hash.replace(/^#[^?]*\?/, '').replace(/^#/, '')).keys());
    return names.some((name) => SECRET_PARAM.test(name) || SIGNED_PARAM.test(name));
}

const bareHost = (hostname: string) => hostname.toLowerCase().replace(/^\[|\]$/g, '');
const isLoopback = (host: string) => host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) || host === '0.0.0.0' || host === '::1' || host === '::';

/** Addresses that only answer inside an office or home network. */
export function isPrivateHost(hostname: string): boolean {
    const host = bareHost(hostname);
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
        const [a, b] = host.split('.').map(Number);
        return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
    }
    if (host.includes(':')) return /^(?:f[cd]|fe[89ab])/.test(host);
    return !host.includes('.') || /\.(?:local|lan|internal|intranet|corp|home)$/.test(host);
}

function appOrigins(): string[] {
    const origins = [
        typeof window !== 'undefined' ? window.location?.origin : undefined,
        (globalThis as { __HAPPY_CONFIG__?: { serverUrl?: string } }).__HAPPY_CONFIG__?.serverUrl,
        process.env.EXPO_PUBLIC_LMC_SERVER_URL,
    ];
    return origins.flatMap((value) => { try { return value ? [new URL(value).origin] : []; } catch { return []; } });
}

/** An outside page worth listing, or null for our own pages, files, local addresses and signed links. */
export function publishableUrl(raw: string): string | null {
    let url: URL;
    try { url = new URL(raw); } catch { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password || url.href.length > 2048) return null;
    if (/\/saved-files\//i.test(url.pathname) || currentSavedFileId(raw) || appOrigins().includes(url.origin)) return null;
    if (isLoopback(bareHost(url.hostname)) || hasSecretParams(url)) return null;
    return url.href;
}

const MARKDOWN_LINK = /(!?)\[((?:[^\[\]]|\[[^\]]*\])*)\]\(\s*<?((?:[^\s()<>]|\([^\s()]*\))+)>?(?:\s+["'][^)]*)?\)/g;
const BARE_URL = /https?:\/\/[^\s<>"'`|\\^{}（）【】「」『』《》，。；：！？、“”‘’]+/gi;

/** Code is an example, not a deliverable; an address alone in backticks is still an address. */
function withoutCode(markdown: string): string {
    return markdown
        .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[`~]*[ \t]*$|$(?![\s\S]))/gm, '\n')
        .replace(/`(https?:\/\/[^`\s]+)`/g, ' $1 ')
        .replace(/`[^`\n]*`/g, ' ');
}

const plain = (text: string) => text
    .replace(/<[^>]+>/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)[*_](\S(?:.*?\S)?)[*_](?=\s|$|[，。,.])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();

/** Every page and outside link of a reply, files first, each once. */
export function extractHubTargets(markdown: string, savedFiles: Iterable<SavedFileMeta> = []): HubTarget[] {
    const files = new Map<string, HubTarget & { kind: 'hosted_html' }>();
    const known = new Set<string>();
    for (const file of savedFiles) {
        known.add(file.id.toLowerCase());
        if (isHubHtmlFile(file.name, file.size)) files.set(file.id.toLowerCase(), htmlTarget(file));
    }
    const links = new Map<string, HubTarget & { kind: 'link' }>();
    const addLink = (raw: string, label: string) => {
        const url = publishableUrl(raw);
        if (!url) return;
        const key = `url:${resourceUrlKey(url)}`;
        const seen = links.get(key);
        if (!seen) links.set(key, { kind: 'link', key, url, label });
        else if (!seen.label && label) seen.label = label;
    };
    const rest = withoutCode(markdown).replace(MARKDOWN_LINK, (_all, image: string, text: string, href: string) => {
        if (image) return ' ';
        const label = plain(text);
        const fileId = currentSavedFileId(href)?.toLowerCase();
        if (fileId) {
            const file = files.get(fileId);
            if (file && !file.label) file.label = label;
            // A file from an earlier turn: only its link text says that it is a page.
            else if (!known.has(fileId) && isHubHtmlFile(label)) files.set(fileId, htmlTarget({ id: fileId, name: label, size: 0 }));
        } else addLink(href, /^https?:\/\//i.test(label) ? '' : label);
        return ' ';
    });
    for (const [match] of rest.matchAll(BARE_URL)) {
        let url = match.replace(/[.,;:!?*_~\]]+$/, '');
        while (url.endsWith(')') && url.split(')').length > url.split('(').length) url = url.slice(0, -1);
        addLink(url, '');
    }
    return [...files.values(), ...links.values()];
}

/** Files published in the same turn as a message, plus earlier ones its text links to. Messages come newest first. */
export function savedFilesForReply(messages: readonly Message[], messageId: string, text: string): SavedFileMeta[] {
    const at = messages.findIndex((message) => message.id === messageId);
    if (at < 0) return [];
    let start = at;
    while (start > 0 && messages[start - 1].kind !== 'user-text') start -= 1;
    let end = at;
    while (end < messages.length && messages[end].kind !== 'user-text') end += 1;
    const out = new Map<string, SavedFileMeta>();
    // Oldest first, so files keep the order in which they were delivered.
    for (let index = end - 1; index >= start; index -= 1) {
        const file = parseSavedFileToolMessage(messages[index]);
        if (file && !out.has(file.id)) out.set(file.id, file);
    }
    const lower = text.toLowerCase();
    if (lower.includes('/saved-files/')) {
        for (const message of messages) {
            const file = parseSavedFileToolMessage(message);
            if (file && !out.has(file.id) && lower.includes(file.id.toLowerCase())) out.set(file.id, file);
        }
    }
    return [...out.values()];
}

/** The reply that closes the turn of a standalone file card; what is published there shows up under it. */
export function replyIdFor(messages: readonly Message[], messageId: string): string {
    const at = messages.findIndex((message) => message.id === messageId);
    if (at < 0 || messages[at].kind === 'agent-text') return messageId;
    let start = at;
    while (start > 0 && messages[start - 1].kind !== 'user-text') start -= 1;
    for (let index = start; index < messages.length && messages[index].kind !== 'user-text'; index += 1) {
        const message = messages[index];
        if (message.kind === 'agent-text' && !message.isThinking && message.text.trim()) return message.id;
    }
    return messageId;
}

/** The latest upload of a page under the same name, for updating an entry with what the chat has made since. */
export function newestSameNameFile(messages: readonly Message[], filename: string): SavedFileMeta | null {
    const wanted = filename.trim().toLowerCase();
    for (const message of messages) {
        const file = parseSavedFileToolMessage(message);
        if (file && file.name.trim().toLowerCase() === wanted && isHubHtmlFile(file.name, file.size)) return file;
    }
    return null;
}

const GENERIC_LABEL = /^(?:点击|点此|点这里|这里|此处|查看|打开|预览|下载|链接|网页|详情|原文|在线查看|查看报告|打开报告|报告|link|here|open|view|preview|download|click here|details|source|report)$/i;

function headingOf(markdown: string): string {
    const heading = /^[ \t]{0,3}#{1,4}[ \t]+(.+?)[ \t#]*$/m.exec(withoutCode(markdown))?.[1] ?? '';
    return plain(heading);
}

export function prefillName(target: HubTarget, markdown: string, alone: boolean): string {
    const label = target.label.replace(/\.html?$/i, '').trim();
    const stem = target.kind === 'hosted_html' ? target.filename.replace(/\.html?$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
    const labelled = label && !GENERIC_LABEL.test(label) && (target.kind === 'link' || target.label.trim() !== target.filename) ? label : '';
    // A heading names the reply, so it only names the entry when the reply has nothing else to publish.
    const heading = alone ? headingOf(markdown) : '';
    let address = '';
    if (target.kind === 'link') {
        const url = new URL(target.url);
        address = `${url.host}${url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')}`;
        try { address = decodeURI(address); } catch { /* Keeps the encoded address. */ }
    }
    return clip(labelled || stem || heading || address, HUB_NAME_MAX);
}

export function prefillDescription(markdown: string): string {
    const body = withoutCode(markdown).replace(/<options>[\s\S]*?<\/options>/gi, '');
    let fallback = '';
    for (const block of body.split(/\n\s*\n/)) {
        const lines = block.split('\n').filter((line) => line.trim() && !/^\s{0,3}#{1,6}\s/.test(line) && !/^\s*(?:-{3,}|\*{3,})\s*$/.test(line));
        if (lines.length === 0 || lines.some((line) => /^\s*\|/.test(line))) continue;
        const listed = lines.every((line) => /^\s*(?:[-*+]|\d+[.)])\s/.test(line));
        const text = plain(lines.map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)]|>)\s+/, '')).join(' '));
        // A line that is only a link or an address says nothing about the page.
        const wordy = plain(block.replace(/\[[^\]]*\]\([^)]*\)/g, '')).replace(/https?:\/\/\S+/g, '').replace(/[\s\p{P}\p{S}]/gu, '');
        if (wordy.length < 8) continue;
        if (!listed) return clip(text, HUB_DESCRIPTION_MAX);
        fallback = fallback || text;
    }
    return clip(fallback, HUB_DESCRIPTION_MAX);
}

const TYPE_WORDS: ReadonlyArray<{ id: string; words: RegExp }> = [
    { id: 'dashboard', words: /看板|仪表|大屏|dashboard/i },
    { id: 'report', words: /报告|报表|周报|月报|日报|复盘|分析|report|analysis|review/i },
    { id: 'doc', words: /文档|手册|指南|规范|教程|\bdocs?\b|document|guide|manual|wiki/i },
    { id: 'tool', words: /工具|平台|系统|控制台|\btools?\b|platform|console/i },
    { id: 'link', words: /链接|网页|网站|站点|\blinks?\b|website|\bsite\b/i },
];

export function prefillType(target: HubTarget, name: string, types: readonly string[]): string {
    const wanted = [...TYPE_WORDS.filter(({ words }) => words.test(name)), ...TYPE_WORDS.filter(({ id }) => id === (target.kind === 'link' ? 'link' : 'report'))];
    for (const { words } of wanted) {
        const hit = types.find((type) => words.test(type));
        if (hit) return hit;
    }
    return types[0] ?? '';
}

export function prefillProject(text: string, projects: readonly string[], lastUsed?: string): string {
    const haystack = text.toLowerCase();
    const named = [...projects].filter((project) => project.length >= 2 && haystack.includes(project.toLowerCase())).sort((a, b) => b.length - a.length)[0];
    return named ?? (lastUsed && projects.includes(lastUsed) ? lastUsed : projects[0]) ?? '';
}

export function buildHubPrefill(input: {
    target: HubTarget;
    markdown: string;
    alone: boolean;
    projects: readonly string[];
    types: readonly string[];
    chatTitle?: string;
    lastProject?: string;
}): HubPrefill {
    const { target } = input;
    const name = prefillName(target, input.markdown, input.alone);
    const url = target.kind === 'link' ? new URL(target.url) : null;
    return {
        name,
        description: prefillDescription(input.markdown),
        project: prefillProject(`${name}\n${input.chatTitle ?? ''}\n${input.markdown}`, input.projects, input.lastProject),
        type: prefillType(target, name, input.types),
        lanOnly: !url || isPrivateHost(url.hostname) ? '是' : '',
        accountRequired: url && /(?:^|[./_-])(?:login|signin|sso|admin|console|portal)(?:[./_-]|$)/i.test(`${url.hostname}${url.pathname}`) ? '是' : '',
    };
}
