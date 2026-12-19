import { fork, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wrapCommandForSharedLinuxSandbox } from '@/daemon/linuxSandbox';
import { buildSharedChildSshPathEnv, resolveExecutableFromCleanPath } from '@/daemon/sharedUserEnv';
import { killProcessTreeSync } from '@/utils/killProcessTree';

export interface ActiveTerminalMeta {
    id: string;
    title: string;
    status: 'running' | 'awaiting_handoff' | 'exited';
    cwd: string;
    command?: string;
    reason?: string;
    pid?: number;
    exitCode?: number | null;
    cols: number;
    rows: number;
    updatedAt: number;
}

export interface TerminalHandoffReceipt {
    terminalId: string;
    note?: string;
    status: 'running' | 'exited';
    exitCode?: number | null;
    tailOutput: string;
    completedAt: number;
}

interface OutputChunk {
    seq: number;
    data: string;
}

interface ManagedTerminal {
    id: string;
    title: string;
    cwd: string;
    command?: string;
    reason?: string;
    status: 'running' | 'awaiting_handoff' | 'exited';
    pid?: number;
    exitCode: number | null;
    cols: number;
    rows: number;
    updatedAt: number;
    mode: 'pty' | 'pipe';
    child: ChildProcess;
    chunks: OutputChunk[];
    totalBufferedBytes: number;
    nextSeq: number;
}

const MAX_CONCURRENT_TERMINALS = 3;
const MAX_BUFFER_BYTES = 128 * 1024;
const ANSI_ESCAPE_RE = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

export function stripAnsi(text: string): string {
    return text.replace(ANSI_ESCAPE_RE, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function resolveNativePtyHostPath(): string | null {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [
        join(here, '../../../bin/native-pty-host.cjs'),
        join(here, '../../bin/native-pty-host.cjs'),
        join(here, '../bin/native-pty-host.cjs'),
        join(process.cwd(), 'bin/native-pty-host.cjs'),
    ];
    for (const c of candidates) {
        if (existsSync(c)) return c;
    }
    return null;
}

function resolveDefaultShell(): { executable: string; args: string[] } {
    if (process.platform === 'win32') {
        const comspec = process.env.COMSPEC || 'powershell.exe';
        return { executable: comspec, args: [] };
    }
    const shell = process.env.SHELL || '/bin/zsh';
    return { executable: existsSync(shell) ? shell : '/bin/sh', args: ['-i'] };
}

function resolveCommandInvocation(command: string): { executable: string; args: string[] } {
    if (process.platform === 'win32') {
        return { executable: 'powershell.exe', args: ['-NoLogo', '-Command', command] };
    }
    const shell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/sh';
    return { executable: shell, args: ['-lc', command] };
}

export class WorkspaceTerminalManager {
    private terminals = new Map<string, ManagedTerminal>();
    private handoffWaiters: Array<{
        terminalId?: string;
        resolve: (receipt: TerminalHandoffReceipt) => void;
    }> = [];

    constructor(
        private readonly defaultCwd: string,
        private readonly options: {
            forcePipeFallback?: boolean;
            confinedRoot?: string;
            extraEnv?: Record<string, string>;
            onUpdate?: (meta: ActiveTerminalMeta | null) => void;
        } = {},
    ) {}

    open(args: {
        id?: string;
        title?: string;
        command?: string;
        cwd?: string;
        reason?: string;
        cols?: number;
        rows?: number;
        awaitingHandoff?: boolean;
    } = {}): { ok: true; terminal: ActiveTerminalMeta } | { ok: false; error: string } {
        const id = (args.id?.trim().replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48)) || `term-${randomUUID().slice(0, 6)}`;
        const existing = this.terminals.get(id);
        if (existing && existing.status !== 'exited') {
            if (args.awaitingHandoff) {
                existing.status = 'awaiting_handoff';
                existing.reason = args.reason?.trim() || existing.reason;
                existing.updatedAt = Date.now();
                this.notifyUpdate();
            }
            return { ok: true, terminal: this.toMeta(existing) };
        }

        if (this.terminals.size >= MAX_CONCURRENT_TERMINALS) {
            // Reap oldest exited terminal first
            for (const [k, t] of this.terminals) {
                if (t.status === 'exited') {
                    this.terminals.delete(k);
                    break;
                }
            }
        }
        if (this.terminals.size >= MAX_CONCURRENT_TERMINALS) {
            return { ok: false, error: `Maximum ${MAX_CONCURRENT_TERMINALS} active terminals reached. Close one first.` };
        }

        const rawCwd = args.cwd?.trim();
        const cwd = rawCwd ? (isAbsolute(rawCwd) ? resolve(rawCwd) : resolve(this.defaultCwd, rawCwd)) : resolve(this.defaultCwd);
        if (!existsSync(cwd)) {
            return { ok: false, error: `Working directory does not exist: ${cwd}` };
        }
        if (this.options.confinedRoot) {
            let rootReal = resolve(this.options.confinedRoot);
            let cwdReal = cwd;
            try { rootReal = realpathSync(rootReal); } catch {}
            try { cwdReal = realpathSync(cwdReal); } catch {}
            const rel = relative(rootReal, cwdReal);
            if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
                return { ok: false, error: 'Refused: Terminal working directory must stay inside your isolated workspace.' };
            }
        }
        const isolatedHomeEnv: Record<string, string> = this.options.confinedRoot
            ? (() => {
                const isolatedRoot = process.env.LMC_SHARED_USER_ROOT?.trim() || resolve(this.options.confinedRoot);
                return {
                    HOME: isolatedRoot,
                    ...(process.platform === 'win32' ? { USERPROFILE: isolatedRoot } : {}),
                };
            })()
            : {};
        const cols = Math.max(40, Math.min(240, Math.floor(args.cols ?? 100)));
        const rows = Math.max(10, Math.min(80, Math.floor(args.rows ?? 28)));
        const title = (args.title?.trim() || (args.command?.trim() ? args.command.trim().slice(0, 48) : 'Shared Terminal')).slice(0, 120);
        const invocation = args.command?.trim()
            ? resolveCommandInvocation(args.command.trim())
            : resolveDefaultShell();

        const ptyHost = this.options.forcePipeFallback ? null : resolveNativePtyHostPath();
        let entry: ManagedTerminal;

        if (ptyHost) {
            try {
                const ptyEnv: NodeJS.ProcessEnv = { ...process.env, ...isolatedHomeEnv, ...(this.options.extraEnv ?? {}), TERM: 'xterm-256color', COLORTERM: 'truecolor' };
                const wrappedPty = wrapCommandForSharedLinuxSandbox(invocation.executable, invocation.args, {
                    engine: 'terminal',
                    cwd,
                    env: ptyEnv,
                    attachTty: true,
                });
                const ptySpawnCmd = !wrappedPty.sandboxed && ptyEnv.LMC_USER_SSH_BIN_DIR
                    ? resolveExecutableFromCleanPath(wrappedPty.command, ptyEnv)
                    : wrappedPty.command;
                const ptyChildEnv = !wrappedPty.sandboxed && ptyEnv.LMC_USER_SSH_BIN_DIR
                    ? buildSharedChildSshPathEnv(ptyEnv)
                    : ptyEnv;
                const helper = fork(ptyHost, [], {
                    cwd,
                    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
                    env: ptyChildEnv,
                });
                entry = {
                    id,
                    title,
                    cwd,
                    command: args.command?.trim() || undefined,
                    reason: args.reason?.trim() || undefined,
                    status: args.awaitingHandoff ? 'awaiting_handoff' : 'running',
                    exitCode: null,
                    cols,
                    rows,
                    updatedAt: Date.now(),
                    mode: 'pty',
                    child: helper,
                    chunks: [],
                    totalBufferedBytes: 0,
                    nextSeq: 1,
                };

                helper.on('message', (msg: any) => {
                    if (!msg || typeof msg !== 'object') return;
                    if (msg.type === 'ready' && typeof msg.pid === 'number') {
                        entry.pid = msg.pid;
                        entry.updatedAt = Date.now();
                        try { helper.send({ type: 'resume' }); } catch {}
                        this.notifyUpdate();
                    } else if (msg.type === 'data' && typeof msg.data === 'string') {
                        this.appendOutput(entry, msg.data);
                    } else if (msg.type === 'exit') {
                        entry.status = 'exited';
                        entry.exitCode = typeof msg.result?.exitCode === 'number' ? msg.result.exitCode : 0;
                        entry.updatedAt = Date.now();
                        this.notifyUpdate();
                    } else if (msg.type === 'error') {
                        this.appendOutput(entry, `\r\n[PTY error: ${msg.message || 'failed'}]\r\n`);
                        entry.status = 'exited';
                        entry.exitCode = 1;
                        entry.updatedAt = Date.now();
                        this.notifyUpdate();
                    }
                });
                helper.on('exit', () => {
                    if (entry.status !== 'exited') {
                        entry.status = 'exited';
                        entry.updatedAt = Date.now();
                        this.notifyUpdate();
                    }
                });
                helper.send({
                    type: 'start',
                    executable: ptySpawnCmd,
                    args: wrappedPty.args,
                    options: { name: 'xterm-256color', cols, rows, cwd, env: ptyChildEnv },
                });
            } catch {
                entry = this.spawnPipeTerminal(id, title, cwd, cols, rows, invocation, args);
            }
        } else {
            entry = this.spawnPipeTerminal(id, title, cwd, cols, rows, invocation, args);
        }

        this.terminals.set(id, entry);
        this.notifyUpdate();
        return { ok: true, terminal: this.toMeta(entry) };
    }

    private spawnPipeTerminal(
        id: string,
        title: string,
        cwd: string,
        cols: number,
        rows: number,
        invocation: { executable: string; args: string[] },
        args: { command?: string; reason?: string; awaitingHandoff?: boolean },
    ): ManagedTerminal {
        const pipeEnv: NodeJS.ProcessEnv = {
            ...process.env,
            ...(this.options.confinedRoot
                ? {
                    HOME: process.env.LMC_SHARED_USER_ROOT?.trim() || resolve(this.options.confinedRoot),
                    ...(process.platform === 'win32'
                        ? { USERPROFILE: process.env.LMC_SHARED_USER_ROOT?.trim() || resolve(this.options.confinedRoot) }
                        : {}),
                }
                : {}),
            ...(this.options.extraEnv ?? {}),
            TERM: 'xterm-256color',
        };
        const wrappedPipe = wrapCommandForSharedLinuxSandbox(invocation.executable, invocation.args, {
            engine: 'terminal',
            cwd,
            env: pipeEnv,
        });
        const pipeSpawnCmd = !wrappedPipe.sandboxed && pipeEnv.LMC_USER_SSH_BIN_DIR
            ? resolveExecutableFromCleanPath(wrappedPipe.command, pipeEnv)
            : wrappedPipe.command;
        const pipeSpawnEnv = !wrappedPipe.sandboxed && pipeEnv.LMC_USER_SSH_BIN_DIR
            ? buildSharedChildSshPathEnv(pipeEnv)
            : pipeEnv;
        const child = spawn(pipeSpawnCmd, wrappedPipe.args, {
            cwd,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: pipeSpawnEnv,
        });
        const entry: ManagedTerminal = {
            id,
            title,
            cwd,
            command: args.command?.trim() || undefined,
            reason: args.reason?.trim() || undefined,
            status: args.awaitingHandoff ? 'awaiting_handoff' : 'running',
            pid: child.pid,
            exitCode: null,
            cols,
            rows,
            updatedAt: Date.now(),
            mode: 'pipe',
            child,
            chunks: [],
            totalBufferedBytes: 0,
            nextSeq: 1,
        };
        const onData = (buf: Buffer) => this.appendOutput(entry, buf.toString('utf8'));
        child.stdout?.on('data', onData);
        child.stderr?.on('data', onData);
        child.on('exit', (code) => {
            entry.status = 'exited';
            entry.exitCode = typeof code === 'number' ? code : 0;
            entry.updatedAt = Date.now();
            this.notifyUpdate();
        });
        return entry;
    }

    private appendOutput(entry: ManagedTerminal, data: string): void {
        if (!data) return;
        const seq = entry.nextSeq++;
        const bytes = Buffer.byteLength(data, 'utf8');
        entry.chunks.push({ seq, data });
        entry.totalBufferedBytes += bytes;
        entry.updatedAt = Date.now();
        while (entry.totalBufferedBytes > MAX_BUFFER_BYTES && entry.chunks.length > 1) {
            const removed = entry.chunks.shift()!;
            entry.totalBufferedBytes -= Buffer.byteLength(removed.data, 'utf8');
        }
    }

    getTerminal(id?: string): ManagedTerminal | null {
        if (id && this.terminals.has(id)) return this.terminals.get(id)!;
        const all = Array.from(this.terminals.values());
        return all.length > 0 ? all[all.length - 1] : null;
    }

    poll(id?: string, afterSeq = 0): {
        ok: boolean;
        terminal?: ActiveTerminalMeta;
        chunks: OutputChunk[];
        cursor: number;
        error?: string;
    } {
        const entry = this.getTerminal(id);
        if (!entry) {
            return { ok: false, chunks: [], cursor: afterSeq, error: 'No active terminal in this session.' };
        }
        const chunks = entry.chunks.filter((c) => c.seq > afterSeq);
        const cursor = entry.chunks.length > 0 ? entry.chunks[entry.chunks.length - 1].seq : afterSeq;
        return { ok: true, terminal: this.toMeta(entry), chunks, cursor };
    }

    readTail(id?: string, tailLines = 80): {
        ok: boolean;
        terminal?: ActiveTerminalMeta;
        output: string;
        error?: string;
    } {
        const entry = this.getTerminal(id);
        if (!entry) return { ok: false, output: '', error: 'No active terminal in this session.' };
        const raw = entry.chunks.map((c) => c.data).join('');
        const clean = stripAnsi(raw);
        const lines = clean.split('\n');
        const cap = Math.max(10, Math.min(400, tailLines));
        return {
            ok: true,
            terminal: this.toMeta(entry),
            output: lines.slice(-cap).join('\n'),
        };
    }

    write(id: string | undefined, input: string): { ok: boolean; terminalId?: string; error?: string } {
        const entry = this.getTerminal(id);
        if (!entry) return { ok: false, error: 'No active terminal in this session.' };
        if (entry.status === 'exited') return { ok: false, error: 'Terminal has already exited.' };
        try {
            if (entry.mode === 'pty') {
                entry.child.send({ type: 'write', data: input });
            } else {
                entry.child.stdin?.write(input);
            }
            entry.updatedAt = Date.now();
            return { ok: true, terminalId: entry.id };
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    }

    resize(id: string | undefined, cols: number, rows: number): { ok: boolean; error?: string } {
        const entry = this.getTerminal(id);
        if (!entry) return { ok: false, error: 'No active terminal in this session.' };
        const c = Math.max(40, Math.min(240, Math.floor(cols)));
        const r = Math.max(10, Math.min(80, Math.floor(rows)));
        entry.cols = c;
        entry.rows = r;
        if (entry.mode === 'pty' && entry.status !== 'exited') {
            try { entry.child.send({ type: 'resize', cols: c, rows: r }); } catch {}
        }
        return { ok: true };
    }

    async awaitHandoff(terminalId: string, timeoutSeconds: number): Promise<TerminalHandoffReceipt | null> {
        const sec = Math.max(5, Math.min(600, timeoutSeconds));
        return new Promise<TerminalHandoffReceipt | null>((resolve) => {
            const entry = {
                terminalId,
                resolve: (receipt: TerminalHandoffReceipt) => {
                    clearTimeout(timer);
                    resolve(receipt);
                },
            };
            const timer = setTimeout(() => {
                const idx = this.handoffWaiters.indexOf(entry);
                if (idx >= 0) this.handoffWaiters.splice(idx, 1);
                resolve(null);
            }, sec * 1000);
            timer.unref?.();
            this.handoffWaiters.push(entry);
        });
    }

    completeHandoff(terminalId?: string, note?: string): { ok: boolean; awaited: boolean; receipt?: TerminalHandoffReceipt; error?: string } {
        const entry = this.getTerminal(terminalId);
        if (!entry) return { ok: false, awaited: false, error: 'No active terminal in this session.' };
        if (entry.status === 'awaiting_handoff') {
            entry.status = 'running';
            entry.updatedAt = Date.now();
            this.notifyUpdate();
        }
        const tail = this.readTail(entry.id, 60);
        const receipt: TerminalHandoffReceipt = {
            terminalId: entry.id,
            ...(note?.trim() ? { note: note.trim().slice(0, 1000) } : {}),
            status: entry.status === 'exited' ? 'exited' : 'running',
            exitCode: entry.exitCode,
            tailOutput: tail.output.slice(-6000),
            completedAt: Date.now(),
        };
        let awaited = false;
        const idx = this.handoffWaiters.findIndex((w) => !w.terminalId || w.terminalId === entry.id);
        if (idx >= 0) {
            const [waiter] = this.handoffWaiters.splice(idx, 1);
            awaited = true;
            waiter.resolve(receipt);
        }
        return { ok: true, awaited, receipt };
    }

    close(id?: string): { ok: boolean; closedIds: string[] } {
        const targets = id ? [id] : Array.from(this.terminals.keys());
        const closedIds: string[] = [];
        for (const key of targets) {
            const entry = this.terminals.get(key);
            if (!entry) continue;
            const pid = entry.child.pid;
            try { entry.child.kill('SIGTERM'); } catch {}
            setTimeout(() => {
                killProcessTreeSync(pid);
                try { if (!entry.child.killed) entry.child.kill('SIGKILL'); } catch {}
            }, 1000).unref?.();
            this.terminals.delete(key);
            closedIds.push(key);
        }
        if (closedIds.length > 0) this.notifyUpdate();
        return { ok: true, closedIds };
    }

    dispose(): void {
        this.handoffWaiters.length = 0;
        this.close();
    }

    getActiveMeta(): ActiveTerminalMeta | null {
        const active = this.getTerminal();
        return active ? this.toMeta(active) : null;
    }

    private notifyUpdate(): void {
        this.options.onUpdate?.(this.getActiveMeta());
    }

    private toMeta(t: ManagedTerminal): ActiveTerminalMeta {
        return {
            id: t.id,
            title: t.title,
            status: t.status,
            cwd: t.cwd,
            ...(t.command ? { command: t.command } : {}),
            ...(t.reason ? { reason: t.reason } : {}),
            ...(t.pid ? { pid: t.pid } : {}),
            ...(t.exitCode !== null ? { exitCode: t.exitCode } : {}),
            cols: t.cols,
            rows: t.rows,
            updatedAt: t.updatedAt,
        };
    }
}
