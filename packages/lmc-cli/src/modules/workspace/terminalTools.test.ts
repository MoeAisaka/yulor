import { afterEach, describe, expect, it } from 'vitest';
import { stripAnsi, WorkspaceTerminalManager } from './terminalTools';

const activeManagers: WorkspaceTerminalManager[] = [];

afterEach(() => {
    while (activeManagers.length > 0) {
        activeManagers.pop()!.dispose();
    }
});

describe('terminalTools', () => {
    it('strips ANSI escape sequences cleanly', () => {
        expect(stripAnsi('\u001b[32mPASS\u001b[0m all tests\r\n')).toBe('PASS all tests\n');
    });

    it('opens a shared terminal, polls incrementally by cursor, reads tail, and completes human handoff', async () => {
        const mgr = new WorkspaceTerminalManager(process.cwd(), { forcePipeFallback: true });
        activeManagers.push(mgr);

        const opened = mgr.open({
            id: 'term-handoff-1',
            title: 'Interactive Check',
            command: 'echo "HELLO_SHARED_TERMINAL" && sleep 1',
            reason: 'Verify output and hand back',
            awaitingHandoff: true,
        });
        expect(opened.ok).toBe(true);
        if (!opened.ok) return;
        expect(opened.terminal.status).toBe('awaiting_handoff');

        // Wait for stdout chunk (bounded poll so slower CI runners never flake)
        let firstPoll = mgr.poll('term-handoff-1', 0);
        let joined = firstPoll.ok ? firstPoll.chunks.map((c) => c.data).join('') : '';
        const deadline = Date.now() + 2000;
        while ((!firstPoll.ok || !joined.includes('HELLO_SHARED_TERMINAL')) && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 50));
            firstPoll = mgr.poll('term-handoff-1', 0);
            joined = firstPoll.ok ? firstPoll.chunks.map((c) => c.data).join('') : '';
        }

        expect(firstPoll.ok).toBe(true);
        expect(joined).toContain('HELLO_SHARED_TERMINAL');
        expect(firstPoll.cursor).toBeGreaterThan(0);

        // Incremental cursor returns no duplicate chunks
        const secondPoll = mgr.poll('term-handoff-1', firstPoll.cursor);
        expect(secondPoll.chunks.length).toBe(0);

        const tail = mgr.readTail('term-handoff-1', 20);
        expect(tail.ok).toBe(true);
        expect(tail.output).toContain('HELLO_SHARED_TERMINAL');

        // Await human handoff and resolve it
        const waitPromise = mgr.awaitHandoff('term-handoff-1', 10);
        const completed = mgr.completeHandoff('term-handoff-1', 'Logged in successfully');
        expect(completed.ok).toBe(true);
        expect(completed.awaited).toBe(true);

        const receipt = await waitPromise;
        expect(receipt?.terminalId).toBe('term-handoff-1');
        expect(receipt?.note).toBe('Logged in successfully');
        expect(receipt?.tailOutput).toContain('HELLO_SHARED_TERMINAL');

        const closed = mgr.close('term-handoff-1');
        expect(closed.closedIds).toEqual(['term-handoff-1']);
    });
});
