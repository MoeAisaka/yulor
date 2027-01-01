import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import type { z } from 'zod';
import { encodeClaudeProjectSlugs, findCodexRollout, isSafeNativeSessionId } from './nativeSessionTransfer';
import { canUseNativeClaudeKeychain, type specialistRuntimeSchema } from './sharedRuntime';

type Runtime = z.infer<typeof specialistRuntimeSchema>;

/** Cross-order reuse must see the original transcript in the exact profile the
 * engine will open. Never create a directory or search another account here. */
export function resumableSpecialistHistory(runtime: Runtime, home: string): string | null {
    const { metadata, accountId, sessionId, engine } = runtime;
    if (!runtime.resume || !runtime.specialistService || !runtime.specialistMemberRun || runtime.specialistChildWorker
        || runtime.project !== undefined || runtime.managedDirectory !== undefined || runtime.transferProvenance
        || !runtime.specialistId || runtime.accountUsername !== '__specialist__' + runtime.specialistId
        || !/^[\w-]{1,191}$/.test(sessionId) || !/^[\w-]{1,191}$/.test(accountId)
        || metadata.flavor !== engine || typeof metadata.path !== 'string' || !isAbsolute(metadata.path)) return null;
    const id = engine === 'codex' ? metadata.codexThreadId : engine === 'claude' ? metadata.claudeSessionId : metadata.agyConversationId;
    if (!isSafeNativeSessionId(id)) return null;
    const profile = resolve(home, 'shared-profiles', accountId);
    const present = (path: string) => {
        const stat = lstatSync(path, { throwIfNoEntry: false });
        return stat?.isFile() && stat.size > 0 && realpathSync(path) === path;
    };
    try {
        if (!lstatSync(metadata.path).isDirectory()) return null;
        if (engine === 'codex') {
            const root = join(profile, 'codex-home');
            if (realpathSync(join(root, 'sessions')) !== join(root, 'sessions')) return null;
            const rollout = findCodexRollout(root, id);
            return rollout && present(rollout.absPath) ? id : null;
        }
        if (engine === 'claude') {
            const root = canUseNativeClaudeKeychain(runtime)
                ? resolve(process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude')) : join(profile, 'claude-home');
            return encodeClaudeProjectSlugs(metadata.path).some(slug => present(join(root, 'projects', slug, id + '.jsonl'))) ? id : null;
        }
        const conversations = join(profile, 'sessions', sessionId, 'agy-home', '.gemini', 'antigravity-cli', 'conversations');
        return ['.db', '.pb'].some(ext => present(join(conversations, id + ext))) ? id : null;
    } catch { return null; }
}

/** The absence of an ACK (including daemon restart) is never evidence of exit. */
export function specialistReuseReceipts() {
    const receipts = new Map<string, { sessionId: string; delivered: boolean; pid?: number }>();
    return {
        record(runId: string, sessionId: string, delivered: boolean, pid?: number) {
            receipts.set(runId, { sessionId, delivered, pid });
            if (receipts.size > 512) receipts.delete(receipts.keys().next().value!);
        },
        async check(runId: string, sessionId: string, exited: (pid?: number) => Promise<boolean>) {
            const receipt = receipts.get(runId);
            if (!receipt || receipt.sessionId !== sessionId) return { ok: false };
            if (receipt.delivered) return { ok: true, delivered: true };
            return { ok: true, exited: await exited(receipt.pid) };
        },
    };
}
