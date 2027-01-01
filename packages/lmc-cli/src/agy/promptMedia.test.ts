import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AGY_INLINE_MEDIA_PER_FILE_MAX_BYTES,
  buildAgyInlineMediaBlocks,
  detectAgyImageMime,
  extractAgyInboxPaths,
  parseAgyPromptCapabilities,
} from './promptMedia';
import { AGY_EAGER_MCP_META, resolveAgyEagerMcpMeta, extractAgyAutoReviewReason } from './AgyAcpSession';

const NOTE = '[用户随消息发来的文件已保存到本机，可直接读取]';
const ALL = { image: true, audio: true, embeddedContext: true };
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF_BYTES = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');
const WEBP_BYTES = Buffer.from('RIFF\x10\x00\x00\x00WEBPxxxx', 'binary');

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

  it('sniffs actual image magic bytes instead of trusting file extensions', () => {
    expect(detectAgyImageMime(PNG_BYTES)).toBe('image/png');
    expect(detectAgyImageMime(JPEG_BYTES)).toBe('image/jpeg');
    expect(detectAgyImageMime(GIF_BYTES)).toBe('image/gif');
    expect(detectAgyImageMime(WEBP_BYTES)).toBe('image/webp');
    expect(detectAgyImageMime(Buffer.from('RIFF\x10\x00\x00\x00WAVEfmt ', 'binary'))).toBeNull();
    expect(detectAgyImageMime(Buffer.from('<html>not an image</html>'))).toBeNull();

    withInbox((inbox) => {
      const jpegNamedPng = join(inbox, 'receipt.png'); writeFileSync(jpegNamedPng, JPEG_BYTES);
      const pngNamedJpg = join(inbox, 'shot.jpg'); writeFileSync(pngNamedJpg, PNG_BYTES);
      const webpNamedPng = join(inbox, 'banner.png'); writeFileSync(webpNamedPng, WEBP_BYTES);
      const gifNamedJpeg = join(inbox, 'anim.jpeg'); writeFileSync(gifNamedJpeg, GIF_BYTES);
      const jpegNamedHeic = join(inbox, 'ios.heic'); writeFileSync(jpegNamedHeic, JPEG_BYTES);
      const realHeic = join(inbox, 'raw.heic'); writeFileSync(realHeic, Buffer.from('\x00\x00\x00\x18ftypheic', 'binary'));
      const corruptPng = join(inbox, 'broken.png'); writeFileSync(corruptPng, Buffer.from('not-png'));
      const fakePdf = join(inbox, 'error.pdf'); writeFileSync(fakePdf, Buffer.from('<html>502</html>'));
      const prompt = `${NOTE}\n` + [
        jpegNamedPng, pngNamedJpg, webpNamedPng, gifNamedJpeg, jpegNamedHeic, realHeic, corruptPng, fakePdf,
      ].map((p) => `- ${p} (16 B)`).join('\n');

      const blocks = buildAgyInlineMediaBlocks(prompt, ALL, { allowedRoots: [inbox] });
      expect(blocks).toEqual([
        { type: 'image', mimeType: 'image/jpeg', data: JPEG_BYTES.toString('base64') },
        { type: 'image', mimeType: 'image/png', data: PNG_BYTES.toString('base64') },
        { type: 'image', mimeType: 'image/webp', data: WEBP_BYTES.toString('base64') },
        { type: 'image', mimeType: 'image/gif', data: GIF_BYTES.toString('base64') },
        { type: 'image', mimeType: 'image/jpeg', data: JPEG_BYTES.toString('base64') },
      ]);
    });
  });

  it('builds image/audio/resource blocks with capability gating and inbox confinement', () => {
    withInbox((inbox, root) => {
      const png = join(inbox, 'a.png'); writeFileSync(png, PNG_BYTES);
      const wav = join(inbox, 'b.wav'); writeFileSync(wav, Buffer.from([4, 5]));
      const pdf = join(inbox, 'c.pdf'); writeFileSync(pdf, Buffer.from('%PDF'));
      const mp4 = join(inbox, 'd.mp4'); writeFileSync(mp4, Buffer.from([0, 0]));
      const txt = join(inbox, 'e.txt'); writeFileSync(txt, 'x');
      const outside = join(root, 'f.png'); writeFileSync(outside, PNG_BYTES);
      const prompt = `hi\n\n${NOTE}\n- ${png} (9 B)\n- ${wav} (2 B)\n- ${pdf} (4 B)\n- ${mp4} (2 B)\n- ${txt} (1 B)\n- ${outside} (9 B)`;
      expect(extractAgyInboxPaths(prompt)).toHaveLength(6);
      const blocks = buildAgyInlineMediaBlocks(prompt, ALL, { allowedRoots: [inbox] });
      expect(blocks).toEqual([
        { type: 'image', mimeType: 'image/png', data: PNG_BYTES.toString('base64') },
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
      const a = join(realInbox, 'a.png'); writeFileSync(a, PNG_BYTES);
      const b = join(realInbox, 'b.png'); writeFileSync(b, PNG_BYTES);
      const c = join(realInbox, 'c.png'); writeFileSync(c, PNG_BYTES);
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
        readFile: (p) => {
          const buf = Buffer.alloc(sizes[p]);
          PNG_BYTES.copy(buf);
          return buf;
        },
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

  it('eagerly loads only mounted memory in the current profile, including shared CLI homes', () => {
    withInbox((_, root) => {
      const config = join(root, '.gemini', 'config');
      const file = join(config, 'mcp_config.json');
      mkdirSync(config, { recursive: true });
      expect(resolveAgyEagerMcpMeta(root)).toBe(AGY_EAGER_MCP_META);
      for (const contents of ['{', 'null', '{"mcpServers":{"other":{}}}', ...[null, [], 'bad', { disabled: true }, { enabled: false }]
        .map(memory => JSON.stringify({ mcpServers: { 'nowledge-mem': memory } }))]) {
        writeFileSync(file, contents);
        expect(resolveAgyEagerMcpMeta(root)).toBe(AGY_EAGER_MCP_META);
      }
      writeFileSync(file, JSON.stringify({ mcpServers: { other: {}, 'nowledge-mem': { command: 'fixture' } } }));
      for (const home of [root, join(root, '.gemini', 'antigravity-cli')]) {
        expect(resolveAgyEagerMcpMeta(home)).toEqual({ antigravity: { eagerMcpServers: ['lmc', 'nowledge-mem'] } });
      }
      expect(resolveAgyEagerMcpMeta(join(root, 'other'))).toBe(AGY_EAGER_MCP_META);
    });
  });

  it('extracts autoReview reasons defensively', () => {
    expect(extractAgyAutoReviewReason({ toolCall: { _meta: { antigravity: { autoReview: { reason: '  writes outside   workspace ' } } } } }))
      .toBe('writes outside workspace');
    expect(extractAgyAutoReviewReason({ _meta: { autoReview: 'network access' } })).toBe('network access');
    expect(extractAgyAutoReviewReason({ status: 'failed' })).toBeNull();
    expect(extractAgyAutoReviewReason(null)).toBeNull();
  });
});
