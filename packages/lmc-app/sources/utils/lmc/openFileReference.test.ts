import { beforeEach, expect, it, vi } from 'vitest';
const { read, deliver, load, preview, viewer, toast, saved, state } = vi.hoisted(() => ({ read: vi.fn(), deliver: vi.fn(), load: vi.fn(), preview: vi.fn(), viewer: vi.fn(), toast: vi.fn(), saved: vi.fn(), state: { sessions: {}, sessionMessages: {} } as any }));
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('@/sync/ops', () => ({ sessionReadFile: read }));
vi.mock('@/sync/apiSocket', () => ({ apiSocket: {} }));
vi.mock('@/components/lmc/toolOverlayStore', () => ({ openSessionFile: viewer }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: toast }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => state } }));
vi.mock('@/components/SavedFileDialog', () => ({ openSavedFile: saved }));
vi.mock('@/utils/deliverResourceFile', () => ({ deliverResourceFile: deliver }));
vi.mock('@/components/ImagePreviewModal', () => ({ openImagePreview: preview }));
vi.mock('@/utils/markdownImage', async importOriginal => ({ ...await importOriginal<object>(), loadMarkdownImage: load }));
vi.mock('@/text', () => ({ t: (key: string, args?: { name?: string }) => (key === 'lmc.files.notFoundInWorkspace' ? `missing:${args?.name}` : key) }));
import { openFileReference } from './openFileReference';
const asset = '11111111-1111-4111-8111-111111111111';
const card = (id = asset, name = 'guide.html') => ({ kind: 'tool-call', tool: { name: 'file', input: { assetId: id, name, size: 100 } }, children: [] });
beforeEach(() => { vi.clearAllMocks(); state.sessions = {}; state.sessionMessages = {}; });
it.each(['claude', 'codex', 'agy'])('opens a published document from a shared %s session without host-file RPC', async engine => {
    state.sessions[engine] = { shared: true };
    state.sessionMessages[engine] = { messages: [card()] };
    read.mockResolvedValue({ success: false, error: 'sharedActionUnauthorized' });
    await openFileReference(engine, 'D:\\project\\guide.html');
    expect(saved).toHaveBeenCalledWith(asset);
    expect(read).not.toHaveBeenCalled();
    expect(viewer).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
});
it('opens owner links on the current source file in the viewer, not the published snapshot', async () => {
    state.sessions.owner = { shared: false };
    state.sessionMessages.owner = { messages: [card()] };
    viewer.mockReturnValue(true);
    await openFileReference('owner', '/project/guide.html');
    expect(saved).not.toHaveBeenCalled();
    expect(viewer).toHaveBeenCalledWith('/project/guide.html', 'owner');
});
it('never chooses an attachment from another session or guesses among different same-name files', async () => {
    state.sessions.shared = { shared: true };
    state.sessionMessages.other = { messages: [card()] };
    read.mockResolvedValue({ success: false, error: 'sharedActionUnauthorized' });
    await openFileReference('shared', '/project/guide.html');
    expect(saved).not.toHaveBeenCalled();
    state.sessionMessages.shared = { messages: [card(), card('22222222-2222-4222-8222-222222222222')] };
    await openFileReference('shared', '/project/guide.html');
    expect(saved).not.toHaveBeenCalled();
});
it('recognizes a nested file card and duplicate references to the same saved snapshot', async () => {
    state.sessions.shared = { shared: true };
    state.sessionMessages.shared = { messages: [card(), { kind: 'tool-call', tool: { name: 'Task' }, children: [card()] }] };
    await openFileReference('shared', '/project/guide.html');
    expect(saved).toHaveBeenCalledOnce();
    expect(saved).toHaveBeenCalledWith(asset);
    expect(read).not.toHaveBeenCalled();
});
it('does not mistake arbitrary tool arguments or malformed IDs for a published attachment', async () => {
    state.sessions.shared = { shared: true };
    const fake = card(); fake.tool.name = 'bash';
    state.sessionMessages.shared = { messages: [fake, card('not-an-asset')] };
    read.mockResolvedValue({ success: false, error: 'sharedActionUnauthorized' });
    await openFileReference('shared', '/project/guide.html');
    expect(saved).not.toHaveBeenCalled();
});
it('opens an image link in the shared preview without reading it as a text file', async () => {
    load.mockResolvedValue('data:image/png;base64,AQ==');
    await openFileReference('codex', '/tmp/exec-example.png');
    expect(load).toHaveBeenCalledWith('codex', '/tmp/exec-example.png', 'image/png');
    expect(preview).toHaveBeenCalledWith('data:image/png;base64,AQ==', 'exec-example.png');
    expect(read).not.toHaveBeenCalled();
    expect(viewer).not.toHaveBeenCalled();
});

it.each(['claude', 'codex', 'agy'])('routes a %s PDF link to the file preview', async engine => {
    read.mockResolvedValue({ success: true, content: 'JVBERi0xLjcK' });
    viewer.mockReturnValue(true);
    await openFileReference(engine, '/project/report.pdf');
    expect(viewer).toHaveBeenCalledWith('/project/report.pdf', engine);
});
it.each(['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'odp', 'rtf', 'psd', 'tiff', 'heic', 'ai', 'sqlite', 'db', 'parquet', 'glb', 'stl', 'obj', 'svg', 'mp3', 'mp4', 'csv', 'ts'])('opens .%s in the viewer without downloading or pre-reading it', async ext => {
    viewer.mockReturnValue(true);
    await openFileReference('s1', `/project/a.${ext}`);
    expect(viewer).toHaveBeenCalledWith(`/project/a.${ext}`, 's1');
    expect(read).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
});
it('passes the line through to the viewer', async () => {
    viewer.mockReturnValue(true);
    await openFileReference('s1', '/project/a.ts', 42);
    expect(viewer).toHaveBeenCalledWith('/project/a.ts', 's1', 42);
});
it.each(['tool.exe', 'setup.dmg', 'capture.pcap', 'data.bin', 'archive.rar'])('still downloads %s', async name => {
    read.mockResolvedValue({ success: true, content: btoa('\0\x01\x02') });
    await openFileReference('s1', `/project/${name}`);
    expect(deliver).toHaveBeenCalledWith({ name, content: btoa('\0\x01\x02') }, 'download');
    expect(viewer).not.toHaveBeenCalled();
});
it('says a missing file is missing without leaking the host path', async () => {
    read.mockResolvedValue({ success: false, error: "ENOENT: no such file or directory, realpath '/Users/someone/project/capture.pcap'" });
    await openFileReference('s1', 'capture.pcap');
    expect(toast).toHaveBeenCalledWith('missing:capture.pcap', 'error');
    read.mockResolvedValue({ success: false, error: 'Access denied' });
    await openFileReference('s1', 'capture.pcap');
    expect(toast).toHaveBeenLastCalledWith('lmc.files.cannotOpen', 'error');
});
