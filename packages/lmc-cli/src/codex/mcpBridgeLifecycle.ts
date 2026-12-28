import { readFileSync } from 'node:fs';

export interface StdioReadableLike {
  on(event: string, listener: (...args: any[]) => void): this;
  off?(event: string, listener: (...args: any[]) => void): this;
  removeListener?(event: string, listener: (...args: any[]) => void): this;
  readableEnded?: boolean;
  destroyed?: boolean;
}

export interface StdioWritableLike {
  on(event: string, listener: (...args: any[]) => void): this;
  off?(event: string, listener: (...args: any[]) => void): this;
  removeListener?(event: string, listener: (...args: any[]) => void): this;
  writableEnded?: boolean;
  destroyed?: boolean;
}

export interface SignalTargetLike {
  on(event: string, listener: (...args: any[]) => void): this;
  off?(event: string, listener: (...args: any[]) => void): this;
  removeListener?(event: string, listener: (...args: any[]) => void): this;
}

export interface CloseableTransportLike {
  onclose?: (() => void) | undefined;
}

export interface StdioBridgeLifecycleOptions {
  stdin?: StdioReadableLike;
  stdout?: StdioWritableLike;
  transport?: CloseableTransportLike;
  onShutdown: (reason: string) => void | Promise<void>;
  exit?: (code: number) => void;
  env?: NodeJS.ProcessEnv;
  parentPid?: number | null;
  currentPpid?: () => number;
  platform?: NodeJS.Platform;
  isPidAliveFn?: (pid: number) => boolean;
  readPid1CommFn?: () => string | null;
  watchIntervalMs?: number;
  shutdownTimeoutMs?: number;
  signalTarget?: SignalTargetLike;
}

export interface StdioBridgeLifecycleHandle {
  dispose(): void;
  triggerShutdown(reason: string, exitCode?: number): void;
}

export const DEFAULT_PARENT_WATCH_INTERVAL_MS = 5_000;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 1_500;

const POSIX_INIT_REAPER_NAMES = new Set([
  'systemd',
  'init',
  'upstart',
  'openrc-init',
  'runit',
  's6-svscan',
  'tini',
  'dumb-init',
  'docker-init',
  'catatonit',
  'launchd',
]);

function defaultReadPid1Comm(platform: NodeJS.Platform): string | null {
  if (platform === 'darwin') return 'launchd';
  if (platform !== 'linux') return null;
  try {
    return readFileSync('/proc/1/comm', 'utf8').trim().toLowerCase() || null;
  } catch {
    return null;
  }
}

function removeEventListener(
  emitter: { off?: (e: string, fn: (...args: any[]) => void) => unknown; removeListener?: (e: string, fn: (...args: any[]) => void) => unknown },
  event: string,
  listener: (...args: any[]) => void,
): void {
  if (typeof emitter.off === 'function') {
    emitter.off(event, listener);
  } else if (typeof emitter.removeListener === 'function') {
    emitter.removeListener(event, listener);
  }
}

/**
 * Checks whether a process ID is still alive.
 * Uses signal 0 on both POSIX and Windows (libuv OpenProcess).
 * Fails safe (returns true) on EPERM or unexpected errors so a live bridge is never killed falsely.
 */
export function isPidAlive(
  pid: number,
  killFn: (pid: number, signal?: string | number) => boolean = process.kill,
): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    killFn(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ESRCH') return false;
    if (code === 'EPERM') return true;
    return true;
  }
}

export function parsePositivePid(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 1) return null;
  return parsed;
}

/**
 * Resolves the parent PID this STDIO MCP bridge should watch.
 * - Prefers `LMC_MCP_PARENT_PID` when an outer wrapper forwards the real host PID.
 * - Next prefers `LMC_MCP_BOOT_PPID` captured synchronously by the launcher before async module import,
 *   catching hosts that exit mid-startup before lifecycle guards finish installing.
 * - Detects pre-boot reparenting to an OS init/reaper PID 1 (macOS launchd or Linux systemd/init)
 *   while staying fail-safe when PID 1 is a real container/bwrap host process (e.g., node/codex/bwrap).
 */
export function resolveWatchParentPid(
  env: NodeJS.ProcessEnv = process.env,
  currentPpid: number = process.ppid,
  platform: NodeJS.Platform = process.platform,
  readPid1CommFn?: () => string | null,
): { pid: number | null; fromEnv: boolean; alreadyOrphaned: boolean } {
  const fromEnv = parsePositivePid(env.LMC_MCP_PARENT_PID);
  if (fromEnv !== null) return { pid: fromEnv, fromEnv: true, alreadyOrphaned: false };
  const fromBoot = parsePositivePid(env.LMC_MCP_BOOT_PPID);
  if (fromBoot !== null) return { pid: fromBoot, fromEnv: false, alreadyOrphaned: false };
  if (Number.isInteger(currentPpid) && currentPpid > 1) {
    return { pid: currentPpid, fromEnv: false, alreadyOrphaned: false };
  }
  if (platform !== 'win32' && currentPpid === 1) {
    const pid1Comm = (readPid1CommFn ? readPid1CommFn() : defaultReadPid1Comm(platform))?.trim().toLowerCase() ?? null;
    if (pid1Comm && POSIX_INIT_REAPER_NAMES.has(pid1Comm)) {
      return { pid: null, fromEnv: false, alreadyOrphaned: true };
    }
  }
  return { pid: null, fromEnv: false, alreadyOrphaned: false };
}

/**
 * Installs deterministic shutdown guards for STDIO MCP bridges so they never leak as orphans
 * when the host CLI (agy / codex / claude / gemini) exits, hibernates, or closes its STDIO pipes,
 * even when an upstream HTTP/SSE client transport still holds active handles in Node's event loop.
 */
export function installStdioBridgeLifecycleGuards(
  opts: StdioBridgeLifecycleOptions,
): StdioBridgeLifecycleHandle {
  const stdin = opts.stdin ?? process.stdin;
  const stdout = opts.stdout ?? process.stdout;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const env = opts.env ?? process.env;
  const currentPpid = opts.currentPpid ?? (() => process.ppid);
  const platform = opts.platform ?? process.platform;
  const isPidAliveFn = opts.isPidAliveFn ?? isPidAlive;
  const watchIntervalMs = opts.watchIntervalMs ?? DEFAULT_PARENT_WATCH_INTERVAL_MS;
  const shutdownTimeoutMs = opts.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const signalTarget = opts.signalTarget ?? process;

  const resolvedParent = opts.parentPid !== undefined
    ? { pid: opts.parentPid, fromEnv: false, alreadyOrphaned: false }
    : resolveWatchParentPid(env, currentPpid(), platform, opts.readPid1CommFn);
  const watchParentPid = resolvedParent.pid;
  const checkReparent = !resolvedParent.fromEnv && platform !== 'win32';

  let shuttingDown = false;
  let disposed = false;
  let watchTimer: ReturnType<typeof setInterval> | null = null;
  let hardExitTimer: ReturnType<typeof setTimeout> | null = null;

  const onStdinEnd = () => triggerShutdown('stdin_end', 0);
  const onStdinClose = () => triggerShutdown('stdin_close', 0);
  const onStdinError = () => triggerShutdown('stdin_error', 0);
  const onStdoutError = () => triggerShutdown('stdout_error', 0);
  const onStdoutClose = () => triggerShutdown('stdout_close', 0);

  const signalHandlers: Array<{ signal: string; handler: () => void }> = [];
  // Node.js supports SIGHUP on Windows too (console window close), alongside SIGINT & SIGTERM.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];

  let prevTransportOnClose: (() => void) | undefined;
  let wrappedTransportOnClose: (() => void) | undefined;

  const cleanupListeners = (keepErrorListeners = false) => {
    if (watchTimer !== null) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
    removeEventListener(stdin, 'end', onStdinEnd);
    removeEventListener(stdin, 'close', onStdinClose);
    removeEventListener(stdout, 'close', onStdoutClose);
    if (!keepErrorListeners) {
      removeEventListener(stdin, 'error', onStdinError);
      removeEventListener(stdout, 'error', onStdoutError);
    }
    for (const { signal, handler } of signalHandlers) {
      removeEventListener(signalTarget, signal, handler);
    }
    signalHandlers.length = 0;
    if (opts.transport && wrappedTransportOnClose && opts.transport.onclose === wrappedTransportOnClose) {
      opts.transport.onclose = prevTransportOnClose;
    }
  };

  const triggerShutdown = (reason: string, exitCode = 0): void => {
    if (shuttingDown || disposed) return;
    shuttingDown = true;
    // Keep stdin/stdout 'error' listeners attached while async shutdown runs so a trailing
    // EPIPE from an in-flight MCP write cannot crash the process as an unhandled error event.
    cleanupListeners(true);

    let exited = false;
    const finishExit = () => {
      if (exited) return;
      exited = true;
      if (hardExitTimer !== null) {
        clearTimeout(hardExitTimer);
        hardExitTimer = null;
      }
      exit(exitCode);
    };

    if (shutdownTimeoutMs > 0) {
      hardExitTimer = setTimeout(finishExit, shutdownTimeoutMs);
      hardExitTimer.unref?.();
    }

    Promise.resolve()
      .then(() => opts.onShutdown(reason))
      .catch(() => {
        // Best-effort cleanup only; never prevent bridge process termination.
      })
      .finally(finishExit);
  };

  stdin.on('end', onStdinEnd);
  stdin.on('close', onStdinClose);
  stdin.on('error', onStdinError);
  stdout.on('error', onStdoutError);
  stdout.on('close', onStdoutClose);

  for (const signal of signals) {
    const handler = () => triggerShutdown(`signal_${signal}`, 0);
    try {
      signalTarget.on(signal, handler);
      signalHandlers.push({ signal, handler });
    } catch {
      // Ignore unsupported signal on exotic platforms/mocks.
    }
  }

  if (opts.transport) {
    prevTransportOnClose = opts.transport.onclose;
    wrappedTransportOnClose = () => {
      try {
        prevTransportOnClose?.();
      } finally {
        triggerShutdown('transport_close', 0);
      }
    };
    opts.transport.onclose = wrappedTransportOnClose;
  }

  const checkParentLiveness = () => {
    if (shuttingDown || disposed) return;
    if (resolvedParent.alreadyOrphaned) {
      triggerShutdown('parent_already_orphaned', 0);
      return;
    }
    if (watchParentPid === null) return;
    if (checkReparent && currentPpid() !== watchParentPid) {
      triggerShutdown('parent_reparented', 0);
      return;
    }
    if (!isPidAliveFn(watchParentPid)) {
      triggerShutdown('parent_exited', 0);
    }
  };

  if (watchParentPid !== null && watchIntervalMs > 0) {
    watchTimer = setInterval(checkParentLiveness, watchIntervalMs);
    watchTimer.unref?.();
  }

  // Catch races where EOF, pipe close, or parent exit already happened before guards were installed.
  const earlyStdioClosed = Boolean((globalThis as { __lmcMcpEarlyStdioClosed?: boolean }).__lmcMcpEarlyStdioClosed);
  if (earlyStdioClosed || stdin.readableEnded || stdin.destroyed || stdout.destroyed) {
    triggerShutdown('stdio_already_closed', 0);
  } else {
    checkParentLiveness();
  }

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      cleanupListeners(false);
      if (hardExitTimer !== null) {
        clearTimeout(hardExitTimer);
        hardExitTimer = null;
      }
    },
    triggerShutdown,
  };
}
