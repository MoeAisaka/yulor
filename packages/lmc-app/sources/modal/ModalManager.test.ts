import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    Alert: { alert: vi.fn() },
}));

vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

import { Modal } from './ModalManager';

describe('ModalManager pre-init alert queue (web)', () => {
    beforeEach(() => {
        Modal.resetForTest();
    });

    afterEach(() => {
        Modal.resetForTest();
    });

    it('buffers alerts fired before ModalProvider registers and flushes them in order', () => {
        Modal.alert('绑定失败', '该钉钉账号已绑定其他工作区账号。');
        Modal.alert('第二条提示', '内容');

        const shown: unknown[] = [];
        const showModal = vi.fn((cfg) => {
            shown.push(cfg);
            return `id-${shown.length}`;
        });
        Modal.setFunctions(showModal, vi.fn(), vi.fn());

        expect(showModal).toHaveBeenCalledTimes(2);
        expect(shown[0]).toMatchObject({
            type: 'alert',
            title: '绑定失败',
            message: '该钉钉账号已绑定其他工作区账号。',
        });
        expect(shown[1]).toMatchObject({
            type: 'alert',
            title: '第二条提示',
            message: '内容',
        });

        // Subsequent setFunctions re-registration must not replay already flushed alerts.
        const showModal2 = vi.fn(() => 'id-later');
        Modal.setFunctions(showModal2, vi.fn(), vi.fn());
        expect(showModal2).not.toHaveBeenCalled();
    });

    it('bounds queued pre-init alerts to 10 entries FIFO', () => {
        for (let i = 1; i <= 12; i += 1) {
            Modal.alert(`t-${i}`, `m-${i}`);
        }
        const titles: string[] = [];
        Modal.setFunctions(
            (cfg) => {
                if ('title' in cfg && typeof cfg.title === 'string') titles.push(cfg.title);
                return 'id';
            },
            vi.fn(),
            vi.fn(),
        );
        expect(titles).toHaveLength(10);
        expect(titles[0]).toBe('t-3');
        expect(titles[9]).toBe('t-12');
    });
});

it('settles pending prompts and confirms on hideAll exactly once', async () => {
    let n = 0;
    Modal.setFunctions(() => String(++n), vi.fn(), vi.fn());
    const pending = [Modal.confirm('test'), Modal.prompt('test'), Modal.confirm('already answered')];
    Modal.resolveConfirm('3', true);
    Modal.hideAll();
    Modal.hideAll();
    Modal.resolveConfirm('1', true);
    Modal.resolvePrompt('2', 'late');
    expect(await Promise.all(pending)).toEqual([false, null, true]);
    expect(Modal).toMatchObject({ confirmResolvers: new Map(), promptResolvers: new Map() });
    Modal.resetForTest();
});
