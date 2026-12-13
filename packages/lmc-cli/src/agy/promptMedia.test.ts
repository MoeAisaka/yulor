import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AGY_INLINE_MEDIA_PER_FILE_MAX_BYTES,
  buildAgyInlineMediaBlocks,
  extractAgyInboxPaths,
  parseAgyPromptCapabilities,
} from './promptMedia';
import { AGY_EAGER_MCP_META, extractAgyAutoReviewReason } from './AgyAcpSession';

const NOTE = '[用户随消息发来的文件已保存到本机，可直接读取]';
const ALL = { image: true, audio: true, embeddedContext: true };

function withInbox(fn: (inbox: string, root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'agy-media-'));
  const inbox = join(root, '.lmc-inbox');
  mkdirSync(inbox);
  try { fn(inbox, root); } finally { rmSync(root, { recursive: true, force: true }); }
}

describe('agy native multimodal prompt blocks', () => {
  it('parses promptCapabilities from initialize (agy 1.5.30 shape)', () => {
    expect(parseAgyPromptCapabilities({ agentCapabilities: { promptCapabilities: { image: true, audio: true, embeddedContext: true } } })).toEqual(ALL);
    expect(parseAgyPromptCapabilities({})).toEqual({ image: false, audio: false, embeddedContext: false });
  });

  it('builds image/audio/resource blocks with capability gating and inbox confinement', () => {
    withInbox((inbox, root) => {
      const png = join(inbox, 'a.png'); writeFileSync(png, Buffer.from([1, 2, 3]));
      const wav = join(inbox, 'b.wav'); writeFileSync(wav, Buffer.from([4, 5]));
      const pdf = join(inbox, 'c.pdf'); writeFileSync(pdf, Buffer.from('%PDF'));
      const mp4 = join(inbox, 'd.mp4'); writeFileSync(mp4, Buffer.from([0, 0]));
      const txt = join(inbox, 'e.txt'); writeFileSync(txt, 'x');
      const outside = join(root, 'f.png'); writeFileSync(outside, Buffer.from([9]));
      const prompt = `hi\n\n${NOTE}\n- ${png} (3 B)\n- ${wav} (2 B)\n- ${pdf} (4 B)\n- ${mp4} (2 B)\n- ${txt} (1 B)\n- ${outside} (1 B)`;
      expect(extractAgyInboxPaths(prompt)).toHaveLength(6);
      const blocks = buildAgyInlineMediaBlocks(prompt, ALL, { allowedRoots: [inbox] });
      expect(blocks).toEqual([
        { type: 'image', mimeType: 'image/png', data: Buffer.from([1, 2, 3]).toString('base64') },
        { type: 'audio', mimeType: 'audio/wav', data: Buffer.from([4, 5]).toString('base64') },
        { type: 'resource', resource: { uri: expect.stringMatching(/^file:\/\/.*c\.pdf$/), mimeType: 'application/pdf', blob: Buffer.from('%PDF').toString('base64') } },
        { type: 'resource', resource: { uri: expect.stringMatching(/d\.mp4$/), mimeType: 'video/mp4', blob: Buffer.from([0, 0]).toString('base64') } },
      ]);
      expect(buildAgyInlineMediaBlocks(prompt, { image: true, audio: false, embeddedContext: false }, { allowedRoots: [inbox] }).map((b) => b.type)).toEqual(['image']);
      expect(buildAgyInlineMediaBlocks(prompt, null, { allowedRoots: [inbox] })).toEqual([]);
    });
  });

  it('enforces per-file and total byte caps', () => {
    withInbox((inbox) => {
      const realInbox = realpathSync(inbox);
      const a = join(realInbox, 'a.png'); writeFileSync(a, Buffer.from([1]));
      const b = join(realInbox, 'b.png'); writeFileSync(b, Buffer.from([2]));
      const c = join(realInbox, 'c.png'); writeFileSync(c, Buffer.from([3]));
      const paths = [a, b, c];
      const prompt = `${NOTE}\n${paths.map((p) => `- ${p} (1 MB)`).join('\n')}`;
      const sizes: Record<string, number> = {
        [a]: AGY_INLINE_MEDIA_PER_FILE_MAX_BYTES + 1,
        [b]: 5 * 1024 * 1024,
        [c]: 3 * 1024 * 1024,
      };
      const blocks = buildAgyInlineMediaBlocks(prompt, ALL, {
        allowedRoots: [inbox],
        statSize: (p) => sizes[p] ?? null,
        readFile: (p) => Buffer.alloc(sizes[p]),
      });
      // a: over per-file cap; b: fits; c: would exceed 7 MiB total.
      expect(blocks).toHaveLength(1);
    });
  });

  it('rejects symlinked files and symlinked inbox roots that escape confinement', () => {
    withInbox((inbox, root) => {
      const secret = join(root, 'secret.txt');
      writeFileSync(secret, 'sensitive-host-secret');
      const linkFile = join(inbox, 'escape.png');
      symlinkSync(secret, linkFile);

      // Symlinked intermediate subdir inside inbox pointing outside.
      const outsideDir = join(root, 'outside-dir');
      mkdirSync(outsideDir);
      const outsideImg = join(outsideDir, 'leak.png');
      writeFileSync(outsideImg, Buffer.from([7, 8]));
      const linkedSub = join(inbox, 'sub');
      symlinkSync(outsideDir, linkedSub);

      // Symlinked inbox root itself.
      const linkedInbox = join(root, 'linked-inbox');
      symlinkSync(outsideDir, linkedInbox);

      const prompt = `${NOTE}\n- ${linkFile} (21 B)\n- ${join(linkedSub, 'leak.png')} (2 B)\n- ${join(linkedInbox, 'leak.png')} (2 B)`;
      expect(buildAgyInlineMediaBlocks(prompt, ALL, { allowedRoots: [inbox, linkedInbox] })).toEqual([]);
    });
  });
});

describe('agy ACP metadata helpers', () => {
  it('keeps lmc eager on session/new and session/resume', () => {
    expect(AGY_EAGER_MCP_META).toEqual({ antigravity: { eagerMcpServers: ['lmc'] } });
  });

  it('extracts autoReview reasons defensively', () => {
    expect(extractAgyAutoReviewReason({ toolCall: { _meta: { antigravity: { autoReview: { reason: '  writes outside   workspace ' } } } } }))
      .toBe('writes outside workspace');
    expect(extractAgyAutoReviewReason({ _meta: { autoReview: 'network access' } })).toBe('network access');
    expect(extractAgyAutoReviewReason({ status: 'failed' })).toBeNull();
    expect(extractAgyAutoReviewReason(null)).toBeNull();
  });
});
