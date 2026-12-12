import { describe, expect, it } from 'vitest';
import { parseQueuePreview } from './queuePreview';

describe('queue strip entries that are mail, not typed prompts', () => {
    it('names a worker report by the worker, not by its routing header', () => {
        expect(parseQueuePreview('[from your worker · MacMini · Claude · 【部署】company-base] This is your worker session (abc) reporting.'))
            .toEqual({ kind: 'workerReport', from: '【部署】company-base' });
    });
    it('recognises hub tasks, other agent mail and takeover briefings', () => {
        expect(parseQueuePreview('[from your hub · MacMini · Claude · 【产品】 Yulor] This is your hub session')).toEqual({ kind: 'hubTask', from: '【产品】 Yulor' });
        expect(parseQueuePreview('[agent mail from MacBook · Codex · 【总控】MacBook] This is another agent')).toEqual({ kind: 'agentMail', from: '【总控】MacBook' });
        expect(parseQueuePreview('[handoff from Antigravity] You are taking over')).toEqual({ kind: 'handoff', from: 'Antigravity' });
    });
    it('still recognises a header the strip cut off before its closing bracket', () => {
        expect(parseQueuePreview('[from your worker · yukinamnideMini · Claude · 【部署】company-134-base-egr…')).toEqual({ kind: 'workerReport', from: '【部署】company-134-base-egr' });
        expect(parseQueuePreview('[from your worker · yu…')).toEqual({ kind: 'workerReport', from: '' });
    });
    it('leaves a person\'s own prompt alone, even one that quotes a header', () => {
        expect(parseQueuePreview('额度卡片的样式和风格、能力最好能统一')).toBeNull();
        expect(parseQueuePreview('看一下 [from your worker · x] 这条')).toBeNull();
        expect(parseQueuePreview('')).toBeNull();
        expect(parseQueuePreview(undefined)).toBeNull();
    });
});
