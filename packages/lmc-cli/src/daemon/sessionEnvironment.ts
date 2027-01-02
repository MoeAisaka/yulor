import { resolveHostNetworkCliEnv } from './hostNetworkEnv';

/**
 * Environment variables that identify one particular LMC or provider
 * session. A daemon can live much longer than the session that created it, so
 * these must never flow from an ambient daemon environment into a new child.
 */
export const SESSION_SCOPED_ENV_KEYS = [
    'LMC_SESSION_RUNTIME_FILE',
    'HAPPY_RECONNECT_SESSION_ID',
    'HAPPY_RECONNECT_ENCRYPTION_KEY',
    'HAPPY_RECONNECT_ENCRYPTION_VARIANT',
    'HAPPY_RECONNECT_SEQ',
    'HAPPY_RECONNECT_METADATA_VERSION',
    'HAPPY_RECONNECT_AGENT_STATE_VERSION',
    // One refresh's receive cursor and switch flag. A refreshed runner that
    // restarts the daemon would otherwise hand its own cursor to every session
    // that daemon later starts without one, and each would re-read its own
    // history from another session's position (2026-10-08, Agent 1.2.97: the
    // startup recovery replayed 418 old user messages into a live session).
    'HAPPY_REFRESH_RECEIVE_SEQ',
    'HAPPY_REFRESH_ENGINE_SWITCH',
    'HAPPY_AUTO_RELOAD_MCP',
    'HAPPY_AUTO_RELOAD_EXPECTED_MCP_REV',
    'HAPPY_MCP_USE_LKG_SNAPSHOT',
    'HAPPY_EXPLICIT_LAUNCH_OVERRIDES',
    'HAPPY_MIGRATION_TARGET',
    'HAPPY_MIGRATION_NATIVE_RESUMED',
    'HAPPY_ADOPT_HANDOFF_FILE',
    'HAPPY_FORKED_FROM_SESSION_ID',
    'HAPPY_FORKED_FROM_MESSAGE_ID',
    'HAPPY_FORK_CLAUDE_SESSION_ID',
    'HAPPY_FORK_CODEX_THREAD_ID',
    'HAPPY_FORK_AGY_CONVERSATION_ID',
    'HAPPY_SIDE_CHAT',
    // A daemon started by a Worker must not bind the next Owner Hub to the old duty.
    'HAPPY_HUB_SESSION_ID',
    'HAPPY_SESSION_TITLE',
    'HAPPY_HTTP_MCP_URL',
    'HAPPY_HTTP_MCP_TOKEN',
    'LMC_MCP_INCLUDE_ADMIN',
    'LMC_MCP_MEMORY_TOOLS',
    'LMC_MCP_GROUP_TOOLS',
    'LMC_MCP_GROUP_SESSION',
    'LMC_MCP_ACTOR_ROLE',
    'LMC_MCP_EXCLUDE_ACCOUNT_TOOLS',
    'LMC_MISSION_ID',
    'LMC_MISSION_GATED',
    'LMC_MISSION_DAEMON_INSTANCE_ID',
    'LMC_MISSION_CANONICAL_REPO_ROOT',
    'LMC_SPECIALIST_ID',
    'LMC_SPECIALIST_HR',
    'LMC_SPECIALIST_ALLOW_CHILD_WORKERS',
    'LMC_SPECIALIST_CHILD_WORKER',
    'LMC_SPECIALIST_RUN_ID',
    'LMC_SPECIALIST_PERMISSION_MODE',
    'LMC_SPECIALIST_ISOLATED',
    'LMC_SPECIALIST_ALLOWED_ITEMS',
    'LMC_SPECIALIST_MEMBER_RUN',
    'CODEX_THREAD_ID',
    // launchd exports this to the job it starts and every descendant inherits
    // it, so a daemon spawned by a session would otherwise look launchd-started.
    'XPC_SERVICE_NAME',
] as const;

/**
 * Remove session-scoped state inherited from a parent process without
 * modifying the source environment.
 */
export function sanitizeSessionEnvironment<T extends Record<string, string>>(env: T): T;
export function sanitizeSessionEnvironment(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function sanitizeSessionEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const sanitized = { ...env };
    for (const key of SESSION_SCOPED_ENV_KEYS) {
        delete sanitized[key];
    }
    return sanitized;
}

/**
 * Build a child environment from clean ambient values plus explicit values for
 * the session being launched. Explicit values deliberately win so fork and
 * resume requests continue to work.
 */
export function buildSessionChildEnvironment(
    ambientEnv: NodeJS.ProcessEnv = process.env,
    explicitEnv: NodeJS.ProcessEnv = {},
    lmcHomeDir?: string,
): NodeJS.ProcessEnv {
    return {
        ...sanitizeSessionEnvironment(ambientEnv),
        ...resolveHostNetworkCliEnv(lmcHomeDir),
        ...explicitEnv,
    };
}

/**
 * tmux windows inherit their server environment, including keys omitted from
 * `new-window -e`. These are the keys the shell must explicitly unset before
 * starting a child, unless this launch intentionally supplies a replacement.
 */
export function sessionEnvironmentKeysToUnset(explicitEnv: NodeJS.ProcessEnv = {}): string[] {
    return SESSION_SCOPED_ENV_KEYS.filter((key) => explicitEnv[key] === undefined);
}

export function wrapTmuxCommandWithSessionEnvironmentSanitizer(
    command: string,
    explicitEnv: NodeJS.ProcessEnv = {},
): string {
    const keysToUnset = sessionEnvironmentKeysToUnset(explicitEnv);
    if (keysToUnset.length === 0) {
        return command;
    }
    return `unset ${keysToUnset.join(' ')}; ${command}`;
}
