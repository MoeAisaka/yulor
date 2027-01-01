import { expect, it, vi } from 'vitest';
import { getProjectFiles } from './projectFiles';
import { sessionBash } from './ops';
import { completeDiffOutput } from '../components/completeDiffOutput';

vi.mock('./ops', () => ({ sessionBash: vi.fn() }));
vi.mock('./storage', () => ({ storage: { getState: () => ({ sessions: { s: { metadata: { path: '/work' } } } }) } }));

it('never parses a partial filename or displays truncated base64 and patches', async () => {
    const result = { success: true, stdout: 'ok.ts\npartial', stderr: '', exitCode: 0, truncated: true };
    vi.mocked(sessionBash).mockResolvedValueOnce(result);
    expect(await getProjectFiles('s')).toBeNull();
    expect(() => completeDiffOutput({ ...result, stdout: 'YWJj' })).toThrow('too large');
    expect(completeDiffOutput({ ...result, truncated: false, stdout: 'YWJj' })).toBe('YWJj');
    vi.mocked(sessionBash).mockResolvedValueOnce({ ...result, truncated: false, stdout: 'file.ts\n'.repeat(5050) });
    expect((await getProjectFiles('s'))?.files).toHaveLength(5050);
});
