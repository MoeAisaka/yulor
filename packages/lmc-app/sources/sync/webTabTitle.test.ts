import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
}));

import {
    claimWebTabTitleOwner,
    formatWebTabTitle,
    notifyUnreadMessage,
    releaseWebTabSessionTitle,
    resetWebTabTitleForTest,
    setWebTabSessionTitle,
} from './webTabTitle';

describe('webTabTitle', () => {
    const prevDocument = (globalThis as any).document;
    const prevWindow = (globalThis as any).window;
    const prevRaf = (globalThis as any).requestAnimationFrame;
    const prevCancelRaf = (globalThis as any).cancelAnimationFrame;

    let docListeners: Record<string, Array<() => void>>;
    let winListeners: Record<string, Array<() => void>>;
    let fakeDoc: { title: string; visibilityState: string; hasFocus: () => boolean; addEventListener: any };
    let fakeWin: { addEventListener: any };
    let rafQueue: Map<number, () => void>;
    let rafSeq: number;

    beforeEach(() => {
        resetWebTabTitleForTest();
        docListeners = {};
        winListeners = {};
        rafQueue = new Map();
        rafSeq = 1;
        fakeDoc = {
            title: 'Yulor',
            visibilityState: 'visible',
            hasFocus: () => true,
            addEventListener: (type: string, fn: () => void) => { (docListeners[type] ??= []).push(fn); },
        };
        fakeWin = {
            addEventListener: (type: string, fn: () => void) => { (winListeners[type] ??= []).push(fn); },
        };
        (globalThis as any).document = fakeDoc;
        (globalThis as any).window = fakeWin;
        (globalThis as any).requestAnimationFrame = (cb: () => void) => {
            const id = rafSeq++;
            rafQueue.set(id, cb);
            return id;
        };
        (globalThis as any).cancelAnimationFrame = (id: number) => {
            rafQueue.delete(id);
        };
    });

    afterEach(() => {
        resetWebTabTitleForTest();
        (globalThis as any).document = prevDocument;
        (globalThis as any).window = prevWindow;
        (globalThis as any).requestAnimationFrame = prevRaf;
        (globalThis as any).cancelAnimationFrame = prevCancelRaf;
    });

    it('formats session titles cleanly, truncates long titles safely, and preserves unread prefix', () => {
        expect(formatWebTabTitle(null, 0)).toBe('Yulor');
        expect(formatWebTabTitle('  ', 2)).toBe('(2) Yulor');
        expect(formatWebTabTitle('Yulor', 0)).toBe('Yulor');
        expect(formatWebTabTitle('接管本地Claude对话', 0)).toBe('接管本地Claude对话 · Yulor');
        expect(formatWebTabTitle('第一行\n\t第二行', 3)).toBe('(3) 第一行 第二行 · Yulor');

        const longTitle = '🔥'.repeat(70);
        const formatted = formatWebTabTitle(longTitle, 0);
        expect(formatted.endsWith('… · Yulor')).toBe(true);
        // Never splits a surrogate pair (emoji stays intact).
        expect(formatted.includes('\uFFFD')).toBe(false);
    });

    it('sets active session title, keeps unread counter in sync, and resets on release', () => {
        const owner = claimWebTabTitleOwner();
        setWebTabSessionTitle(owner, '3d前端适配-查看本地项目目录可见性');
        expect(fakeDoc.title).toBe('3d前端适配-查看本地项目目录可见性 · Yulor');

        // Unread message while backgrounded prefixes the session title.
        fakeDoc.visibilityState = 'hidden';
        fakeDoc.hasFocus = () => false;
        notifyUnreadMessage();
        expect(fakeDoc.title).toBe('(1) 3d前端适配-查看本地项目目录可见性 · Yulor');

        // Session rename while backgrounded keeps the unread prefix.
        setWebTabSessionTitle(owner, '图生3d工作台优化');
        expect(fakeDoc.title).toBe('(1) 图生3d工作台优化 · Yulor');

        // Focusing clears unread count but keeps the session title.
        fakeDoc.visibilityState = 'visible';
        fakeDoc.hasFocus = () => true;
        for (const fn of winListeners.focus ?? []) fn();
        expect(fakeDoc.title).toBe('图生3d工作台优化 · Yulor');

        // Leaving session restores default Yulor tab title.
        releaseWebTabSessionTitle(owner);
        expect(fakeDoc.title).toBe('Yulor');
    });

    it('prevents an outgoing session unmount from wiping a newly mounted session title', () => {
        const sessionA = claimWebTabTitleOwner();
        setWebTabSessionTitle(sessionA, '会话 A');
        expect(fakeDoc.title).toBe('会话 A · Yulor');

        const sessionB = claimWebTabTitleOwner();
        setWebTabSessionTitle(sessionB, '会话 B');
        expect(fakeDoc.title).toBe('会话 B · Yulor');

        // Outgoing session A unmounts after session B already mounted.
        releaseWebTabSessionTitle(sessionA);
        expect(fakeDoc.title).toBe('会话 B · Yulor');

        // Stale owner A trying to write after B claimed cannot overwrite B.
        setWebTabSessionTitle(sessionA, '旧会话覆盖');
        expect(fakeDoc.title).toBe('会话 B · Yulor');

        // Even if router briefly overwrote document.title, the queued rAF restores session B.
        fakeDoc.title = 'Yulor';
        for (const cb of Array.from(rafQueue.values())) cb();
        expect(fakeDoc.title).toBe('会话 B · Yulor');

        releaseWebTabSessionTitle(sessionB);
        expect(fakeDoc.title).toBe('Yulor');
    });
});
