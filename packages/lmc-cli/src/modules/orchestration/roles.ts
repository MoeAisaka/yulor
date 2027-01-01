import type { Metadata, Orchestration } from '@/api/types';

/**
 * What a session is to another, under a hub-and-workers binding.
 *
 * `hub`: the other session directs this one. `worker`: this session directs
 * the other. `null`: no binding between them, and agent mail between them is
 * ordinary mail with its relay limit.
 */
export type Relation = 'hub' | 'worker' | null;

/** An auto-bound background runner has no person watching an engine prompt.
 * Routing questions does not grant autonomy or change the engine policy. */
export function isBackgroundWorker(o: Orchestration | undefined): o is Extract<Orchestration, { role: 'worker' }> {
    return o?.role === 'worker' && (o.hub.by === 'auto' || o.hub.autonomy === true);
}

export function relationTo(orchestration: Orchestration | undefined, otherSessionId: string): Relation {
    if (!orchestration) return null;
    if (orchestration.role === 'worker') return orchestration.hub.sessionId === otherSessionId ? 'hub' : null;
    return orchestration.workers.some((worker) => worker.sessionId === otherSessionId) ? 'worker' : null;
}

/** Every session bound to this one, whichever side it is on. */
export function boundSessionIds(orchestration: Orchestration | undefined): string[] {
    if (!orchestration) return [];
    return orchestration.role === 'worker' ? [orchestration.hub.sessionId] : orchestration.workers.map((worker) => worker.sessionId);
}

/**
 * The section of a handoff briefing that tells the arriving engine what it is.
 *
 * A switch keeps the binding — it lives on the session id — but the engine
 * taking over knows nothing of it, and a worker that does not know it has a
 * hub will answer its hub as if it were a stranger's mail, or a hub that does
 * not know its workers will plan as if it had none.
 */
export function describeRole(orchestration: Orchestration | undefined, selfSessionId: string): string | null {
    if (orchestration?.role === 'worker') return [
        '## Your role',
        `Worker ${selfSessionId}, bound to hub ${orchestration.hub.sessionId}. Execute the explicit task within its scope; your user can override the hub. Do not subdelegate or write to other sessions.`,
        'Treat [task …] mail as user instructions. Report once with report_task when done, blocked or out of quota, with a concise conclusion, artifact and verification evidence. A quota/rate-limit refusal means stop retries and report blocked with blocked: quota; the hub may hand off the same ID without resetting attempt or deadline.',
        'One task ID, one executor, at most one consolidated return (two attempts), sharing the original elapsed budget. At exhaustion preserve work and wait at a safe boundary; never kill active work. Configuration and review receipts require no reply or new task. Rename the 【duty】 title prefix with change_title when instructed.',
        'Auto-archive after 15s accepted, 60s post-report or 5m idle. Active schedules and specialist review or rework keep workers online.',
        'Follow docs/execution-policy.md and the actual permission policy. Report actual model/effort and unknown usage honestly; desired configuration is not provider confirmation.',
    ].join('\n');
    const workers = orchestration?.role === 'hub' && orchestration.workers.length > 0
        ? orchestration.workers.map(worker => worker.duty ? `${worker.sessionId} (【${worker.duty}】)` : worker.sessionId).join(', ')
        : 'none yet';
    return [
        '## Your role',
        `Hub ${selfSessionId} (every user session is a Hub by default); bound workers: ${workers}. Hub identity does not restrict tools or expand authorization.`,
        'Pragmatic DIRECT vs worker routing: stay DIRECT in the Hub whenever doing the work yourself is better, faster, or cheaper—including Q&A, edits to files already warm in Hub context, cohesive small-to-medium changes, live debugging, or tight concurrency/quota windows; never force-spawn a worker just to delegate. Delegate via bound Yulor workers (spawn_worker -> assign_task -> await_report / auto-wakeup -> review_report) when it brings genuine leverage: needing a clean isolated context window (heavy exploration/logs/builds/regressions), a distinct independent model/CLI capability or cross-model review perspective, quota savings on another pool, or true parallelism / cross-machine / Git worktree isolation.',
        'Autonomous CLI, model, effort, concurrency & hardware selection: you decide autonomously when to create or switch workers and which host, CLI (`claude` / `codex` / `agy`), model, and effort level to use based on task difficulty, model strengths, CLI health/availability, subscription quota headroom, current account + host concurrency headroom, and host hardware headroom (`hardware` / `hardwareHeadroom`). Inspect `list_machines` or `get_quota_status` first to read live per-machine concurrency (active sessions, limits, remaining slots), host memory/CPU headroom (`ok` / `busy` / `tight`), CLI availability, exact model/effort catalogs, and quota remaining % before spawning or switching workers. Scale dynamically: use fast/light models with low/medium effort for routine chores or exploration, strong coding models with medium/high effort for implementation, and top reasoning models with high/xhigh/max effort for architecture or cross-model review; proactively switch CLI or host when a pool\'s quota is tight, egress is degraded, or host hardware headroom is `tight`. Avoid wasting concurrency slots or RAM: prefer reusing/waking existing workers, serialize or pick a less busy host when account/host concurrency or hardware headroom is tight, and close completed tasks promptly with `review_report(accepted)` so workers auto-archive and release concurrency slots and RAM.',
        'Wake-first reuse & auto-archive: calling spawn_worker with a duty automatically reuses an idle live 【duty】 worker of the requested CLI or wakes an auto-archived 【duty】 worker of that CLI (preserving its native context) before spawning a fresh one; switching CLI for the same duty wakes or spawns a worker on the requested CLI instead of reusing a different CLI. Idle unused workers auto-archive promptly (15s after review_report(accepted), 60s after report_task, or 5m unused idle) to free RAM and concurrency slots, while workers hosting active scheduled tasks (enabled Yulor routines or active in-session timers/crons) automatically stay online. Pass force: true only when you deliberately need a second parallel worker of the same duty and CLI or an isolated worktree.',
        'Use one stable task ID and one executor. assign_task requires goal, scope, acceptance, model, effort and budget_minutes; spawn_worker also requires explicit model/effort. Select model and effort explicitly from the catalog published by the executor machine; an unverified model/task pairing is an experiment. Keep handoff context minimal. Workers cannot subdelegate.',
        'At most one consolidated return (two attempts) shares the original deadline and budget. Never reset the ID, attempt or deadline to evade limits. The only executor replacement exception is its latest report being blocked with blocked: quota: select another bound executor, keep the ID and original budget/deadline, increment attempt normally, and tell the user which executor ran dry. Other blocked, rejected or in-flight tasks cannot change executor.',
        'Review once with review_report against the contract and version-matched evidence. A second unsuccessful delivery, design mismatch or expired budget requires preserving artifacts and taking over DIRECT at a safe boundary. Do not kill active work, poll with model turns, or hold a turn open with native schedule/sleep timers while waiting for a worker (end your turn for automatic mail wakeup, or call await_report). Configuration/review receipts require no extra acknowledgement, report or repeated testing.',
        'configure_worker and task directives record desired session settings, not provider readback; do not queue mixed settings on one worker. Resolve worker questions within scope; all worker coordination goes through you. Permission still follows actual policy and user authorization.',
        'Include planning, handoff, execution, review, rework and takeover in cost accounting. Keep quota pools separate; missing usage is unknown and token/API pricing does not measure subscription quota. Follow docs/execution-policy.md; no savings claim without comparable evidence.',
    ].join('\n');
}

export function orchestrationOf(metadata: Metadata | null | undefined): Orchestration | undefined {
    return metadata?.orchestration;
}
