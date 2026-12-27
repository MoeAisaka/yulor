import { describe, expect, it } from 'vitest';
import {
    COMPOSER_PREDICTION_PROMPT_HEADER,
    composerPredictionDisabledNotice,
    composerPredictionPrompt,
    composerPredictionTurnReminder,
    extractInlineComposerPrediction,
    stripInlineComposerPrediction,
} from './composerPrediction';

describe('composerPrediction wire protocol', () => {
    it('builds default-on prompt, single-line turn reminder, and concise disable override', () => {
        expect(composerPredictionPrompt(false)).toBe('');
        const prompt = composerPredictionPrompt(true);
        expect(prompt).toContain(COMPOSER_PREDICTION_PROMPT_HEADER);
        expect(prompt).toContain('<!-- yulor-next:');
        expect(prompt).toContain('Default to emitting it');

        const reminder = composerPredictionTurnReminder();
        expect(reminder).toContain(COMPOSER_PREDICTION_PROMPT_HEADER);
        expect(reminder).toContain('<!-- yulor-next:');
        expect(reminder).not.toContain('\n');
        expect(reminder).not.toContain('`');
        expect(reminder.length).toBeLessThan(260);

        expect(composerPredictionDisabledNotice()).toContain('Disabled');
    });

    it('extracts and strips trailing hidden predictions cleanly', () => {
        const raw = '按照灭霸他爸叫灭建国的逻辑，Chat建国就是我爸。\n\n<!-- yulor-next: 那奥特曼是你什么人 -->';
        expect(extractInlineComposerPrediction(raw)).toBe('那奥特曼是你什么人');
        expect(stripInlineComposerPrediction(raw)).toBe('按照灭霸他爸叫灭建国的逻辑，Chat建国就是我爸。');

        const inlineTail = '改好了，单测都过了。 <!-- yulor-next: 帮我核验一下线上效果 -->';
        expect(extractInlineComposerPrediction(inlineTail)).toBe('帮我核验一下线上效果');
        expect(stripInlineComposerPrediction(inlineTail)).toBe('改好了，单测都过了。');
    });

    it('hides partial streaming prefixes without disturbing normal prose', () => {
        for (const partial of [
            '回答正文。\n<',
            '回答正文。\n<!',
            '回答正文。\n<!-',
            '回答正文。\n<!--',
            '回答正文。\n<!-- ',
            '回答正文。\n<!-- yul',
            '回答正文。\n<!-- yulor-next:',
            '回答正文。\n<!-- yulor-next: 那奥特曼是',
        ]) {
            expect(stripInlineComposerPrediction(partial, { streaming: true }), partial).toBe('回答正文。');
        }
        // Inline partial `<!` / `<!-` at the end of the final streaming line is also hidden,
        // while inline code `` `<!` `` and normal prose ending with `<` stay untouched.
        expect(stripInlineComposerPrediction('回答正文。 <!-', { streaming: true })).toBe('回答正文。');
        expect(stripInlineComposerPrediction('示例 `<!`', { streaming: true })).toBe('示例 `<!`');
        expect(stripInlineComposerPrediction('a <', { streaming: true })).toBe('a <');
        // Ordinary HTML comments are preserved.
        expect(stripInlineComposerPrediction('正文\n<!-- normal comment -->')).toBe('正文\n<!-- normal comment -->');
    });

    it('never strips or extracts examples inside code fences, inline backticks, or mid-reply prose', () => {
        const fenced = '示例：\n```html\n<!-- yulor-next: 示例预测 -->\n```';
        expect(extractInlineComposerPrediction(fenced)).toBeNull();
        expect(stripInlineComposerPrediction(fenced)).toBe(fenced);

        const inlineCode = '格式为 `<!-- yulor-next: 示例预测 -->` 即可。';
        expect(extractInlineComposerPrediction(inlineCode)).toBeNull();
        expect(stripInlineComposerPrediction(inlineCode)).toBe(inlineCode);

        const midReply = '说明：<!-- yulor-next: 不是尾行 -->\n后续正文继续。';
        expect(extractInlineComposerPrediction(midReply)).toBeNull();
        expect(stripInlineComposerPrediction(midReply)).toBe('说明：\n后续正文继续。');
    });

    it('strips and extracts short wrapped multi-line tags without leaking stray closers or swallowing runaway text', () => {
        const wrapped = '已完成验证。\n<!-- yulor-next:\n帮我同步到团队\n-->';
        expect(extractInlineComposerPrediction(wrapped)).toBe('帮我同步到团队');
        expect(stripInlineComposerPrediction(wrapped)).toBe('已完成验证。');

        const wrappedTail = '已完成验证。\n<!-- yulor-next: 帮我同步到团队\n-->';
        expect(extractInlineComposerPrediction(wrappedTail)).toBe('帮我同步到团队');
        expect(stripInlineComposerPrediction(wrappedTail)).toBe('已完成验证。');

        // Streaming wrapped tag hides continuation lines before `-->` arrives.
        expect(stripInlineComposerPrediction('已完成验证。\n<!-- yulor-next:\n帮我同步', { streaming: true })).toBe('已完成验证。');

        // Unclosed runaway opener outside streaming drops only the opener line and preserves the document.
        const runaway = '开头。\n<!-- yulor-next: unclosed\n1\n2\n3\n4\n5\n6\n保留正文';
        expect(stripInlineComposerPrediction(runaway)).toContain('保留正文');
    });

    it('runs linearly on pathological inputs with tens of thousands of comment tokens or leading spaces', () => {
        const start = performance.now();
        const huge = '<!-- '.repeat(25_000) + 'end';
        expect(extractInlineComposerPrediction(huge)).toBeNull();
        expect(stripInlineComposerPrediction(huge, { streaming: true })).toBe(huge);

        const hugeSpaces = ' '.repeat(50_000) + 'a <!-- yulor-next: x -->';
        expect(stripInlineComposerPrediction(hugeSpaces)).toBe(' '.repeat(50_000) + 'a');
        expect(performance.now() - start).toBeLessThan(150);
    });
});
