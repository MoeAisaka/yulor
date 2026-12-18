import { describe, expect, it } from 'vitest';
import {
    buildAutoTitleInstruction,
    normalizeAutoSessionTitle,
    resolveClaudeBaseSystemPrompt,
    shouldAutoTitleSession,
} from './sessionAutoTitle';

describe('shouldAutoTitleSession', () => {
    it('allows brand-new untitled normal sessions', () => {
        expect(shouldAutoTitleSession(null)).toBe(true);
        expect(shouldAutoTitleSession(undefined)).toBe(true);
        expect(shouldAutoTitleSession({})).toBe(true);
        expect(shouldAutoTitleSession({ summary: { text: '   ', updatedAt: 1 } })).toBe(true);
        expect(shouldAutoTitleSession({ name: '   ' })).toBe(true);
        expect(shouldAutoTitleSession({ name: '新对话' })).toBe(true);
        expect(shouldAutoTitleSession({ name: 'New chat' })).toBe(true);
    });

    it('skips sessions that already have a title or preset name', () => {
        expect(shouldAutoTitleSession({ summary: { text: '已有标题', updatedAt: 1 } })).toBe(false);
        expect(shouldAutoTitleSession({ name: '预设会话名' })).toBe(false);
    });

    it('skips workers and side chats', () => {
        expect(shouldAutoTitleSession({
            orchestration: { role: 'worker', hub: { sessionId: 'hub-1', boundAt: 1, by: 'auto' } },
        })).toBe(false);
        expect(shouldAutoTitleSession({ isSideChat: true })).toBe(false);
    });

    it('allows untitled hub sessions before they have a fixed title, and skips titled hub sessions', () => {
        expect(shouldAutoTitleSession({
            orchestration: { role: 'hub', workers: [] },
        })).toBe(true);
        expect(shouldAutoTitleSession({
            orchestration: { role: 'hub', workers: [] },
            summary: { text: '【总控】Yulor', updatedAt: 1 },
        })).toBe(false);
    });

    it('skips resumed sessions and inherited engine handoffs', () => {
        expect(shouldAutoTitleSession({}, { resumed: true })).toBe(false);
        expect(shouldAutoTitleSession({}, { inheritedHandoff: true })).toBe(false);
    });
});

describe('buildAutoTitleInstruction', () => {
    it('targets the right tool for each engine and enforces one-time naming', () => {
        const agy = buildAutoTitleInstruction('agy');
        expect(agy).toContain('ServerName: "lmc"');
        expect(agy).toContain('ToolName: "change_title"');
        expect(agy).toContain('ONCE');
        expect(agy).toContain('4–10 Chinese characters');
        expect(agy).toContain('do not rename the session again automatically');

        const codex = buildAutoTitleInstruction('codex');
        expect(codex).toContain('functions.happy__change_title');
        expect(codex).toContain('ONCE');
        expect(codex).toContain('4–10 Chinese characters');
        expect(codex).toContain('Do not call `change_title` again automatically');

        const claude = buildAutoTitleInstruction('claude');
        expect(claude).toContain('mcp__happy__change_title');
        expect(claude).toContain('ONCE');
        expect(claude).toContain('4–10 Chinese characters');
        expect(claude).toContain('do NOT call "mcp__happy__change_title" again automatically');
    });
});

describe('normalizeAutoSessionTitle', () => {
    it('collapses whitespace, strips wrapping quotes and trailing punctuation, and trims cleanly', () => {
        expect(normalizeAutoSessionTitle('  "修复\n登录  超时"  ')).toBe('修复 登录 超时');
        expect(normalizeAutoSessionTitle('「新会话自动重命名」')).toBe('新会话自动重命名');
        expect(normalizeAutoSessionTitle('排障汇总。')).toBe('排障汇总');
        expect(normalizeAutoSessionTitle('Fix login timeout...')).toBe('Fix login timeout');
        expect(normalizeAutoSessionTitle('排查结果：')).toBe('排查结果');
        expect(normalizeAutoSessionTitle('   \n\t  ')).toBe('');
    });

    it('caps overly long titles at 120 characters', () => {
        const longTitle = 'A'.repeat(160);
        expect(normalizeAutoSessionTitle(longTitle)).toHaveLength(120);
    });
});

describe('resolveClaudeBaseSystemPrompt', () => {
    it('keeps auto-title block when enabled and strips only that block when disabled', () => {
        const autoTitle = buildAutoTitleInstruction('claude');
        const combined = `${autoTitle}\n\nFILE_DELIVERY_BODY`;
        expect(resolveClaudeBaseSystemPrompt(combined, true)).toBe(combined);
        expect(resolveClaudeBaseSystemPrompt(combined, false)).toBe('FILE_DELIVERY_BODY');
        expect(resolveClaudeBaseSystemPrompt('custom-fixture', false)).toBe('custom-fixture');
    });
});
