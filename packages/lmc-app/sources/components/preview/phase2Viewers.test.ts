// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111', textSecondary: '#555', textLink: '#06f', surface: '#fff', surfaceHigh: '#eee', divider: '#ddd', diff: { syntax: {} } } } }) }));
vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (options: any) => options.web ?? options.default } }));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', null, children) }));
vi.mock('@/constants/Typography', () => ({ Typography: { mono: () => ({}), default: () => ({}) } }));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => ({ border: '#ddd', brand: '#06f', onBrand: '#fff', brandBorder: '#06f', brandSoft: '#eef', brandInk: '#06f' }) }));
vi.mock('@/components/ui/tokens', () => ({ uiTones: () => ({ neutral: { fg: '#111', bg: '#eee' } }) }));
vi.mock('@/text', () => ({ t: (key: string, args?: Record<string, number>) => `${key.split('.').pop()}${args ? ` ${Object.values(args).join(' ')}` : ''}`, getCurrentLanguage: () => 'en' }));

import { createWorkerClient } from '@/utils/lmc/workerClient';
import { loadViewer3d } from '@/utils/lmc/viewer3dLoader';
import { isAllowedModelUrl } from './Model3dPreviewView';
import { SqlitePreviewView } from './SqlitePreviewView';
import { RichFilePreview } from '@/components/RichFilePreview';

class MockWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    terminated = false;
    postMessage = vi.fn();
    terminate = vi.fn(() => { this.terminated = true; });
}

describe('phase 2 preview plumbing', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('Worker', MockWorker); });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.head.innerHTML = ''; delete (window as any).__yulorViewer3d; });

    it('hard-terminates a preview worker on timeout', async () => {
        const worker = new MockWorker() as unknown as Worker & MockWorker;
        const client = createWorkerClient(worker);
        const pending = client.call({ type: 'query' }, [], 5);
        const failure = pending.catch(error => error);
        await vi.advanceTimersByTimeAsync(5);
        await expect(failure).resolves.toMatchObject({ message: 'Preview worker timed out' });
        expect(worker.terminate).toHaveBeenCalledOnce();
    });

    it('only permits self-contained 3D subresources including embedded glTF base64 geometry', () => {
        for (const value of ['https://example.com/a.png', 'http://192.0.2.1/a.png', '//host/a.png', 'textures/a.png', '../a.png', 'model.bin', 'data:text/html;base64,AA==']) expect(isAllowedModelUrl(value)).toBe(false);
        for (const value of [
            'blob:local-model',
            'data:image/png;base64,AA==',
            'data:image/jpeg;base64,AA==',
            'data:image/webp;base64,AA==',
            'data:application/octet-stream;base64,AA==',
            'data:application/gltf-buffer;base64,AA==',
        ]) expect(isAllowedModelUrl(value)).toBe(true);
    });

    it('waits for the self-hosted viewer module event', async () => {
        const promise = loadViewer3d(100);
        const script = document.head.querySelector('script')!;
        expect(script.type).toBe('module');
        expect(script.src).toContain('/vendor/viewer3d-');
        (window as any).__yulorViewer3d = { GLTFLoader: {} };
        window.dispatchEvent(new CustomEvent('yulor:viewer3d-ready'));
        await expect(promise).resolves.toEqual({ GLTFLoader: {} });
    });

    it('keeps SQLite browsing read-only and recreates its worker after a query timeout', async () => {
        const workers: MockWorker[] = [];
        class SqliteWorker extends MockWorker {
            constructor() { super(); workers.push(this); this.postMessage = ((message: any) => {
                if (message.type === 'open') queueMicrotask(() => this.onmessage?.({ data: { id: message.id, ok: true, result: { tables: [{ name: 'safe', ddl: 'CREATE TABLE safe(x)', rowCount: 1 }], views: [], indexes: [] } } } as MessageEvent));
            }) as any; }
        }
        vi.stubGlobal('Worker', SqliteWorker);
        const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
        await act(async () => { root.render(React.createElement(SqlitePreviewView, { data: new ArrayBuffer(16), name: 'safe.sqlite', fill: true })); await Promise.resolve(); });
        const input = host.querySelector('input')!;
        await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'SELECT 1'); input.dispatchEvent(new Event('input', { bubbles: true })); });
        await act(async () => { (host.querySelector('button[aria-label="runQuery"]') as HTMLButtonElement).click(); await vi.advanceTimersByTimeAsync(5_000); });
        expect(workers[0].terminate).toHaveBeenCalled();
        expect(workers.length).toBeGreaterThan(1);
        expect(host.textContent).toContain('timed out');
        // Unmounting mid-query must NOT spawn a leaked replacement worker.
        const countBeforeUnmount = workers.length;
        await act(async () => { (host.querySelector('button[aria-label="runQuery"]') as HTMLButtonElement).click(); });
        await act(async () => root.unmount());
        await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
        expect(workers.length).toBe(countBeforeUnmount);
        expect(workers.every(w => w.terminated)).toBe(true);
        host.remove();
    });

    it('dispatches the legacy Illustrator fallback through RichFilePreview', async () => {
        vi.useRealTimers();
        const host = document.createElement('div'); document.body.appendChild(host); const root: Root = createRoot(host);
        await act(async () => { root.render(React.createElement(RichFilePreview, { file: { kind: 'ai-fallback', name: 'legacy.ai', fileSizeBytes: 10 }, name: 'legacy.ai', fill: true })); });
        await act(async () => { await vi.dynamicImportSettled(); });
        expect(host.textContent).toContain('legacy.ai');
        await act(async () => root.unmount()); host.remove();
    });
});
