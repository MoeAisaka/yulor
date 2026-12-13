import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { extname, isAbsolute as isAbsolutePath, relative as relativePath, resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// Native multimodal ACP prompt blocks (agy 1.5.27+). Live-verified on agy 1.5.30:
// `image` / `audio` blocks carry base64 `data`; PDF and video go as embedded `resource`
// blocks `{ uri, mimeType, blob }`. Invalid media yields JSON-RPC -32602 (caller falls back).
// ---------------------------------------------------------------------------

export const AGY_INLINE_MEDIA_PER_FILE_MAX_BYTES = 6 * 1024 * 1024;
export const AGY_INLINE_MEDIA_TOTAL_MAX_BYTES = 7 * 1024 * 1024;
const MAX_INLINE_MEDIA_FILES = 8;
// Must match `formatInboxNote` in modules/common/attachmentInbox.ts.
const INBOX_NOTE_MARKER = '[用户随消息发来的文件已保存到本机，可直接读取]';

export interface AgyPromptCapabilities {
  image: boolean;
  audio: boolean;
  embeddedContext: boolean;
}

export type AgyPromptBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string }
  | { type: 'audio'; mimeType: string; data: string }
  | { type: 'resource'; resource: { uri: string; mimeType: string; blob: string } };

const MEDIA_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
};

export function parseAgyPromptCapabilities(initResult: unknown): AgyPromptCapabilities {
  const caps = initResult && typeof initResult === 'object' ? (initResult as any).agentCapabilities : null;
  const prompt = caps && typeof caps === 'object' ? (caps.promptCapabilities ?? caps.prompt_capabilities) : null;
  const flag = (key: string, alt: string) => Boolean(prompt && typeof prompt === 'object' && (prompt[key] === true || prompt[alt] === true));
  return { image: flag('image', 'image'), audio: flag('audio', 'audio'), embeddedContext: flag('embeddedContext', 'embedded_context') };
}

/** Inbox file paths listed in the attachment note appended by `prepareAgyAttachmentPrompt`. */
export function extractAgyInboxPaths(promptText: string): string[] {
  const paths: string[] = [];
  let idx = promptText.indexOf(INBOX_NOTE_MARKER);
  while (idx !== -1) {
    const lines = promptText.slice(idx + INBOX_NOTE_MARKER.length).split('\n').slice(1);
    for (const line of lines) {
      const m = /^- (.+) \(\d+(?:\.\d+)? (?:B|KB|MB|GB)\)$/.exec(line.trimEnd());
      if (!m) break;
      paths.push(m[1]);
    }
    idx = promptText.indexOf(INBOX_NOTE_MARKER, idx + INBOX_NOTE_MARKER.length);
  }
  return [...new Set(paths)];
}

function isInsideRoot(path: string, roots: readonly string[]): boolean {
  const resolved = resolvePath(path);
  return roots.some((root) => {
    const r = resolvePath(root);
    const rel = relativePath(r, resolved);
    return rel !== '' && !rel.startsWith('..') && !isAbsolutePath(rel);
  });
}

function canonicalExistingRoots(roots: readonly string[]): string[] {
  const out: string[] = [];
  for (const root of roots) {
    try {
      const resolvedRoot = resolvePath(root);
      const rootStat = lstatSync(resolvedRoot);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) continue;
      out.push(realpathSync(resolvedRoot));
    } catch {
      // Missing or inaccessible inbox root.
    }
  }
  return out;
}

/**
 * Resolve and validate an inbox file path against real filesystem symlinks:
 * rejects lexical escapes, symlinked inbox roots, symlinked target files,
 * and any intermediate symlink whose realpath escapes the canonical allowed roots.
 */
function resolveSafeInboxFile(candidatePath: string, lexicalRoots: readonly string[], realRoots: readonly string[]): string | null {
  if (!isAbsolutePath(candidatePath)) return null;
  if (realRoots.length === 0) return null;
  if (!isInsideRoot(candidatePath, lexicalRoots) && !isInsideRoot(candidatePath, realRoots)) return null;
  const resolved = resolvePath(candidatePath);
  try {
    const lst = lstatSync(resolved);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    const realFile = realpathSync(resolved);
    if (!isInsideRoot(realFile, realRoots)) return null;
    return realFile;
  } catch {
    return null;
  }
}

/**
 * Build native media blocks for eligible inbox attachments, gated on the agent's advertised
 * promptCapabilities and strict per-file / total byte caps. Anything ineligible stays reachable
 * through the inbox path note in the text block.
 */
export function buildAgyInlineMediaBlocks(
  promptText: string,
  caps: AgyPromptCapabilities | null,
  opts: { allowedRoots: readonly string[]; readFile?: (p: string) => Buffer; statSize?: (p: string) => number | null },
): AgyPromptBlock[] {
  if (!caps || (!caps.image && !caps.audio && !caps.embeddedContext)) return [];
  const realRoots = canonicalExistingRoots(opts.allowedRoots);
  const read = opts.readFile ?? ((p: string) => readFileSync(p));
  const sizeOf = opts.statSize ?? ((p: string) => {
    try {
      const st = lstatSync(p);
      return !st.isSymbolicLink() && st.isFile() ? st.size : null;
    } catch {
      return null;
    }
  });
  const blocks: AgyPromptBlock[] = [];
  let total = 0;
  for (const rawPath of extractAgyInboxPaths(promptText)) {
    if (blocks.length >= MAX_INLINE_MEDIA_FILES) break;
    const safePath = resolveSafeInboxFile(rawPath, opts.allowedRoots, realRoots);
    if (!safePath) continue;
    const mimeType = MEDIA_MIME_BY_EXT[extname(safePath).toLowerCase()];
    if (!mimeType) continue;
    const kind = mimeType.startsWith('image/') ? 'image' : mimeType.startsWith('audio/') ? 'audio' : 'resource';
    if (kind === 'image' && !caps.image) continue;
    if (kind === 'audio' && !caps.audio) continue;
    if (kind === 'resource' && !caps.embeddedContext) continue;
    const size = sizeOf(safePath);
    if (size === null || size <= 0 || size > AGY_INLINE_MEDIA_PER_FILE_MAX_BYTES) continue;
    if (total + size > AGY_INLINE_MEDIA_TOTAL_MAX_BYTES) continue;
    let data: string;
    try {
      const bytes = read(safePath);
      if (bytes.length !== size) continue;
      data = bytes.toString('base64');
    } catch {
      continue;
    }
    total += size;
    if (kind === 'resource') {
      blocks.push({ type: 'resource', resource: { uri: pathToFileURL(safePath).href, mimeType, blob: data } });
    } else {
      blocks.push({ type: kind, mimeType, data });
    }
  }
  return blocks;
}
