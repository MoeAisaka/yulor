import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { modalShow, modalAlert, sessionRPC, readResource, openSaved, published, session, platform, inside } = vi.hoisted(() => ({
    modalShow: vi.fn(),
    modalAlert: vi.fn(),
    sessionRPC: vi.fn(),
    readResource: vi.fn(),
    openSaved: vi.fn(),
    published: { id: null as string | null },
    session: { current: { metadata: { path: '/repo', os: 'darwin' } } as any },
    platform: { OS: 'web' as string },
    inside: { current: true },
}));

vi.mock('react-native', () => ({ Platform: platform }));
vi.mock('@/modal', () => ({ Modal: { show: modalShow, alert: modalAlert } }));
vi.mock('@/sync/apiSocket', () => ({ apiSocket: { sessionRPC } }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({ sessions: { s1: session.current } }) } }));
vi.mock('@/sync/sessionCapabilities', () => ({ sessionCapabilities: () => ({ resourceFiles: true, persistentFiles: true }) }));
vi.mock('@/utils/deliverResourceFile', () => ({ deliverResourceFile: vi.fn() }));
vi.mock('@/utils/resourceFileScope', () => ({ isInsideSessionProject: () => inside.current }));
vi.mock('@/components/FileActionSheet', () => ({ FileActionSheet: 'FileActionSheet' }));
vi.mock('./openFileReference', () => ({ openFileReference: vi.fn() }));
vi.mock('./fileKinds', () => ({ fileName: (p: string) => p.split(/[\\/]/).pop() }));
vi.mock('@/text', () => ({ t: (k: string, args?: { name?: string }) => (args?.name ? `${k}:${args.name}` : k), getCurrentLanguage: () => 'zh-Hans' }));
vi.mock('@/utils/readSessionResource', () => ({ readSessionResource: readResource }));
vi.mock('@/components/SavedFileDialog', () => ({ openSavedFile: openSaved }));
vi.mock('lmc-wire', () => ({ filePublicationSchema: { parse: (x: unknown) => x } }));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'uuid' }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: vi.fn() }));
vi.mock('./openSharedPublishedFile', () => ({ findPublishedAssetId: () => published.id, openSharedPublishedFile: () => false }));

import { chooseSessionFile } from './sessionFileActions';

const keys = () => modalShow.mock.calls.at(-1)![0].props.actions.map((a: any) => a.key as string);
const action = (key: string) => modalShow.mock.calls.at(-1)![0].props.actions.find((a: any) => a.key === key);

describe('chooseSessionFile local editor actions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        platform.OS = 'web';
        session.current = { metadata: { path: '/repo', os: 'darwin' } };
    });

    it('adds VS Code and Cursor after Preview on web, with the line in the subtitle', () => {
        chooseSessionFile({ sessionId: 's1', path: '/Users/a/foo bar.ts', line: 44 });
        expect(keys()).toEqual(['save', 'preview', 'vscode', 'cursor', 'host', 'download', 'share']);
        expect(action('vscode').title).toBe('在 VS Code 中打开');
        expect(action('vscode').subtitle).toBe('跳转到第 44 行');
        expect(action('cursor').title).toBe('在 Cursor 中打开');
        expect(action('host').title).toBe('在会话所在的 Mac 上打开');
    });

    it('launches the protocol link through a hidden anchor without navigating away', () => {
        const clicks: string[] = [];
        const body = { appendChild: vi.fn(), removeChild: vi.fn() };
        vi.stubGlobal('document', {
            body,
            createElement: () => ({ style: {}, click() { clicks.push((this as any).href); } }),
        });
        chooseSessionFile({ sessionId: 's1', path: '/Users/a/foo bar.ts', line: 44 });
        action('vscode').onPress();
        expect(clicks).toEqual(['vscode://file/Users/a/foo%20bar.ts:44']);
        expect(body.appendChild).toHaveBeenCalledTimes(1);
        expect(body.removeChild).toHaveBeenCalledTimes(1);
        vi.unstubAllGlobals();
    });

    it('puts the editors first for a Windows personal-PC path inside a non-Windows session, and words the host by platform', () => {
        chooseSessionFile({ sessionId: 's1', path: 'C:\\workspace\\foo bar\\File.php', line: 444 });
        expect(keys().slice(0, 2)).toEqual(['vscode', 'cursor']);
        expect(keys().indexOf('preview')).toBeGreaterThan(keys().indexOf('cursor'));
        session.current = { metadata: { path: 'C:\\repo', os: 'win32' } };
        chooseSessionFile({ sessionId: 's1', path: 'C:\\repo\\a.ts' });
        expect(keys()[0]).toBe('save');
        expect(action('host').title).toBe('在会话所在的 Windows 电脑 上打开');
    });

    it('offers no editor links on native or for relative paths', () => {
        platform.OS = 'ios';
        chooseSessionFile({ sessionId: 's1', path: '/Users/a/foo.ts' });
        expect(keys()).toEqual(['save', 'preview', 'host', 'download', 'share']);
        platform.OS = 'web';
        chooseSessionFile({ sessionId: 's1', path: 'src/foo.ts' });
        expect(keys()).toEqual(['save', 'preview', 'host', 'download', 'share']);
    });
});

describe('chooseSessionFile outside the project', () => {
    const props = () => modalShow.mock.calls.at(-1)![0].props;
    afterEach(() => { inside.current = true; });

    it('names the session project, and only for a file outside it', () => {
        session.current = { metadata: { path: '/repo', os: 'darwin' } };
        chooseSessionFile({ sessionId: 's1', path: '/repo/a.ts' });
        expect(props().outsideProject).toBeUndefined();
        inside.current = false;
        chooseSessionFile({ sessionId: 's1', path: '/elsewhere/a.ts' });
        expect(props()).toMatchObject({ path: '/elsewhere/a.ts', outsideProject: { root: '/repo' } });
        session.current = { metadata: { os: 'darwin' } };
        chooseSessionFile({ sessionId: 's1', path: '/elsewhere/a.ts' });
        expect(props().outsideProject).toBeUndefined();
        session.current = { metadata: { path: '/repo', os: 'darwin' } };
    });
});

describe('chooseSessionFile with a file that is gone', () => {
    const ENOENT = "ENOENT: no such file or directory, realpath '/Users/someone/repo/report.pdf'";
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    beforeEach(() => {
        vi.clearAllMocks();
        published.id = null;
        readResource.mockResolvedValue({ success: false, error: ENOENT });
        sessionRPC.mockResolvedValue({ success: false, error: ENOENT });
        chooseSessionFile({ sessionId: 's1', path: 'out/report.pdf' });
    });

    it.each([['download', 'lmc.resources.operationFailed'], ['save', 'lmc.savedFiles.saveModalTitle']])('explains it in plain words on %s', async (key, title) => {
        action(key).onPress();
        await settle();
        expect(modalAlert).toHaveBeenCalledWith(title, 'lmc.files.notFoundInWorkspace:report.pdf');
    });

    it.each(['download', 'save'])('opens the published snapshot first on %s', async key => {
        published.id = 'asset-1';
        action(key).onPress();
        await settle();
        expect(openSaved).toHaveBeenCalledWith('asset-1');
        expect(modalAlert).not.toHaveBeenCalled();
    });

    it('leaves other errors as they are', async () => {
        readResource.mockResolvedValue({ success: false, error: 'Access denied' });
        action('download').onPress();
        await settle();
        expect(modalAlert).toHaveBeenCalledWith('lmc.resources.operationFailed', 'Access denied');
    });
});

describe('chooseSessionFile HTML quick actions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        platform.OS = 'web';
        session.current = { metadata: { path: '/repo', os: 'darwin' } };
    });

    it('surfaces new-tab and copy-preview-link actions at the top for html files on web', () => {
        vi.stubGlobal('window', { location: { origin: 'https://example.test' }, open: vi.fn() });
        chooseSessionFile({ sessionId: 's1', path: '/repo/demo/index.html' });
        expect(keys().slice(0, 2)).toEqual(['new-tab', 'copy-preview-link']);
        vi.unstubAllGlobals();
    });
});
