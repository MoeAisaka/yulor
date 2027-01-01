import type { ApiSessionClient } from '@/api/apiSession';
import { createHash } from 'node:crypto';
import { logger } from '@/ui/logger';
import { AgentMailClient, formatIncomingMail, type AgentDescriptor } from './agentMail';
import {
    basenameForLiaisonProject,
    formatInboundLiaisonTask,
    formatOutboundLiaisonReply,
    LiaisonClient,
    type LiaisonDigestInput,
} from '@/modules/liaison/liaisonClient';
import { relationTo } from '@/modules/orchestration/roles';
import { boardOf, boardUpdate } from '@/modules/orchestration/board';
import { formatReportEnvelope, parseEnvelope } from '@/modules/orchestration/envelope';
import { applyWorkerConfig, configDirectives, hasConfig, isConfigMail, WorkerConfigValidationError, type WorkerConfig } from '@/modules/orchestration/workerConfig';
import type { Metadata } from '@/api/types';
import { getSharedRuntime } from '@/daemon/sharedRuntime';
import { acknowledgeProcessedMail, processReliableMail, type ReliableMailLifecycleEvent, type ReliableMailLifecycleMeta } from './reliableInbox';
import { createIdleSessionDetacher, createWorkerAutoArchive, type WorkerAutoArchiveController } from '@/modules/orchestration/workerAutoArchive';
import { configuration } from '@/configuration';
import { isConfidentialSessionMetadata } from '@/modules/security/confidentialCleanup';
import { isSpecialistSessionEnv, readSpecialistBirthFromEnv } from '@/modules/yulor/specialistRuntime';

const POLL_MS = 10_000;

function isConfidentialOrQuickAskMeta(meta: Metadata | null | undefined, forMail = false): boolean {
    if (isConfidentialSessionMetadata(meta)) return true;
    const birth = forMail ? readSpecialistBirthFromEnv() : null;
    const boundMail = birth?.specialistChildWorker || birth?.allowChildWorkers;
    if (!boundMail && isSpecialistSessionEnv()) return true;
    const raw = meta as Record<string, unknown> | null | undefined;
    if (!boundMail && raw?.specialist && typeof raw.specialist === 'object' && !Array.isArray(raw.specialist)) return true;
    const qa = raw?.loungeQuickAsk;
    return Boolean(qa && typeof qa === 'object' && !Array.isArray(qa) && (qa as Record<string, unknown>).mode === 'quick_ask');
}

/**
 * Keeps a session's directory entry current and delivers its mail.
 *
 * On by default — agents reaching each other is the point of the feature — and
 * turned off per session by setting `metadata.agentMail` to false. Sending is
 * never gated: an agent only sends because its own user asked it to.
 *
 * Polling rather than a socket event: it needs no change to the message
 * protocol the app and every agent already share. The directory is written
 * only when what it says actually changed, so a quiet session costs one small
 * request per tick and nothing else.
 */
export function startAgentMail(session: ApiSessionClient, token: string, describe: () => AgentDescriptor,
    validateConfig?: (config: WorkerConfig, metadata: Metadata) => Promise<void>,
    autoArchiveOptions?: {
        isBusy?: () => boolean;
        hasActiveScheduledTask?: () => boolean | Promise<boolean>;
        onArchiveExit?: () => void;
        onTaskDelivered?: (task: { id: string; attempt?: number; dispatchId?: string }) => void;
        /** True for shared group-bot sessions so peers never treat them as personal collaborators. */
        isGroupBot?: boolean;
        /** Optional idle auto-detach for daemon-spawned regular (non-worker) sessions. */
        idleDetach?: {
            enabled: boolean;
            hasQueuedMessages?: () => boolean;
            onIdleDetachExit: () => void;
        };
    }) {
    const mail = new AgentMailClient(token, session.sessionId);
    const liaison = new LiaisonClient(token, session.sessionId);
    let publishedLiaison: string | null = null;
    let liaisonDigestRevoked = false;
    const noopAutoArchive: WorkerAutoArchiveController = {
        scheduleAfterAccepted: () => {},
        scheduleAfterReportDone: () => {},
        touchActivity: () => {},
        cancel: () => {},
        stop: () => {},
        pendingKind: () => null,
    };
    let invalidSharedRuntime = false;
    try {
        getSharedRuntime();
    } catch {
        invalidSharedRuntime = true;
    }
    if (invalidSharedRuntime) {
        logger.debug('[agent-mail] Disabled due to invalid shared-device session runtime');
        return {
            mail,
            autoArchive: noopAutoArchive,
            pollNow: async () => {},
            stop: () => {},
        };
    }
    const loopStartedAt = Date.now();
    let reportedInBoot = false;
    const reportedTaskIds = new Set<string>();
    const rawAutoArchive = createWorkerAutoArchive({
        session,
        token,
        serverUrl: configuration.serverUrl,
        // Specialist workers have no persistent routines or account KV access.
        ...(readSpecialistBirthFromEnv()?.specialistChildWorker ? { hasEnabledRoutine: () => false } : {}),
        isBusy: autoArchiveOptions?.isBusy,
        hasActiveScheduledTask: autoArchiveOptions?.hasActiveScheduledTask,
        onArchiveExit: autoArchiveOptions?.onArchiveExit,
    });
    const idleDetacher = createIdleSessionDetacher({
        session,
        token,
        serverUrl: configuration.serverUrl,
        enabled: Boolean(autoArchiveOptions?.idleDetach?.enabled),
        isBusy: autoArchiveOptions?.isBusy,
        hasQueuedMessages: autoArchiveOptions?.idleDetach?.hasQueuedMessages,
        hasActiveScheduledTask: autoArchiveOptions?.hasActiveScheduledTask,
        onIdleDetachExit: () => {
            autoArchiveOptions?.idleDetach?.onIdleDetachExit();
        },
    });
    const autoArchive: WorkerAutoArchiveController = {
        ...rawAutoArchive,
        touchActivity: () => {
            rawAutoArchive.touchActivity();
            idleDetacher.touchActivity();
        },
        cancel: (reason?: string) => {
            rawAutoArchive.cancel(reason);
            idleDetacher.touchActivity();
        },
        stop: () => {
            rawAutoArchive.stop();
            idleDetacher.stop();
        },
        scheduleAfterReportDone: (taskId?: string) => {
            reportedInBoot = true;
            if (taskId) {
                reportedTaskIds.add(taskId);
                if (reportedTaskIds.size > 128) {
                    reportedTaskIds.delete(reportedTaskIds.values().next().value!);
                }
            }
            rawAutoArchive.scheduleAfterReportDone(taskId);
        },
    };
    const handleLifecycleEvent = (event: ReliableMailLifecycleEvent, meta?: ReliableMailLifecycleMeta) => {
        if (event === 'review-accepted') {
            // A freshly woken worker can receive an undelivered [review accepted] mail from a
            // previous boot (hub accepted the prior task after the worker had already archived).
            // Consume the mail & board update, but never arm the 15s auto-archive timer unless
            // this boot actually reported the accepted task and no newer task is in-flight.
            if (!reportedInBoot) {
                logger.debug(`[agent-mail] Ignoring stale review-accepted auto-archive trigger for ${session.sessionId} (${meta?.taskId ?? 'unknown'}): no task reported in current boot`);
                return;
            }
            if (reportedTaskIds.size > 0 && meta?.taskId && !reportedTaskIds.has(meta.taskId)) {
                logger.debug(`[agent-mail] Ignoring stale review-accepted auto-archive trigger for ${session.sessionId} (${meta.taskId}): task was not reported in current boot`);
                return;
            }
            if (reportedTaskIds.size === 0 && typeof meta?.createdAt === 'number' && meta.createdAt > 0 && meta.createdAt < loopStartedAt) {
                logger.debug(`[agent-mail] Ignoring pre-boot review-accepted auto-archive trigger for ${session.sessionId} (createdAt=${meta.createdAt} < loopStartedAt=${loopStartedAt})`);
                return;
            }
            if (boardOf(session.getMetadata()?.orchestration).some((entry) => entry.state === 'dispatched')) {
                logger.debug(`[agent-mail] Deferring review-accepted auto-archive trigger for ${session.sessionId}: another task is currently dispatched`);
                return;
            }
            rawAutoArchive.scheduleAfterAccepted();
        } else {
            if (event === 'task' && meta?.taskId) {
                autoArchiveOptions?.onTaskDelivered?.({
                    id: meta.taskId,
                    attempt: meta.attempt,
                    dispatchId: meta.dispatchId,
                });
            }
            rawAutoArchive.touchActivity();
            rawAutoArchive.cancel(event);
        }
    };
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlightTick: Promise<void> | null = null;
    let published: string | null = null;
    // A worker whose hub has left the directory: once it has been gone for a
    // while the person is told, since the worker itself cannot rebind.
    let hubMissingSince: number | null = null;
    let hubLostTold = false;
    let lastHubCheck = 0;
    const HUB_CHECK_MS = 5 * 60_000;
    const HUB_LOST_AFTER_MS = 10 * 60_000;
    const decisions = new Map<string, Promise<boolean>>();
    session.setHubRequestHandler?.(async (requestId, tool, input) => {
        const o = session.getMetadata()?.orchestration;
        if (stopped || o?.role !== 'worker' || o.hub.autonomy !== true) return false;
        const questions = JSON.stringify({ tool, input });
        const digest = createHash('sha256').update(JSON.stringify([o.hub.sessionId, o.hub.boundAt, requestId, questions])).digest('hex');
        const prior = decisions.get(digest);
        if (prior) return prior;
        const delivery = (async () => {
            const text = formatReportEnvelope({ id: 'decision-' + digest.slice(0, 24), attempt: 1, status: 'blocked', fields: {
                digest, summary: 'This worker needs a hub decision. No tool approval or answer was invented.',
                questions, blocked: 'Resolve within the assigned scope, then send the worker a new task with the answer; change permission explicitly with configure_worker if needed. The worker does not wait for a person to click its permission card.',
            } });
            const sent = await mail.send(o.hub.sessionId, text, 1);
            if (!sent.ok) return false;
            session.sendSessionEvent({ type: 'message', message: `[hub decision] ${tool} was sent to hub ${o.hub.sessionId}; awaiting its next instruction.` });
            return true;
        })().catch(() => false);
        decisions.set(digest, delivery);
        if (decisions.size > 128) decisions.delete(decisions.keys().next().value!);
        const sent = await delivery;
        if (!sent) decisions.delete(digest); // Safe to retry: the server keeps the report's identity.
        return sent;
    });

    const accepting = async () => {
        const metadata = session.getMetadata();
        if (metadata?.agentMail === false) return false;
        if (isConfidentialOrQuickAskMeta(metadata, true)) return false;
        // Receipt-capable centers can keep delivering through a handoff:
        // unacknowledged mail and persistent identities survive this process.
        // Legacy take-and-mark centers must wait for the successor instead.
        return await mail.supportsReceipts() || (metadata?.sessionConfigState !== 'queued' && metadata?.sessionConfigState !== 'refreshing');
    };

    const tickBody = async () => {
        if (stopped) return;
        try {
            if (await accepting() && !stopped) {
                const reliable = await mail.supportsReceipts();
                if (reliable) await acknowledgeProcessedMail(session, mail, () => !stopped);
                const rawDescriptor = describe();
                const currentMeta = session.getMetadata();
                const derivedRole: AgentDescriptor['role'] | undefined =
                    currentMeta?.orchestration?.role === 'worker'
                        ? 'worker'
                        : autoArchiveOptions?.isGroupBot === true
                            ? 'group'
                            : currentMeta?.isSideChat === true
                                ? 'sidechat'
                                : rawDescriptor.role;
                const isIsolated =
                    currentMeta?.peerCollaborationIsolated === true
                    || currentMeta?.peerCollaborationLocked === true
                    || isConfidentialOrQuickAskMeta(currentMeta, true)
                    || rawDescriptor.isolated === true;
                const descriptor: AgentDescriptor = {
                    ...rawDescriptor,
                    ...(derivedRole ? { role: derivedRole } : {}),
                    ...(isIsolated ? { isolated: true } : {}),
                };
                const fingerprint = JSON.stringify(descriptor);
                if (fingerprint !== published) {
                    await mail.publish(descriptor);
                    published = fingerprint;
                }
                const orchestration = session.getMetadata()?.orchestration;
                if (orchestration?.role === 'worker' && Date.now() - lastHubCheck >= HUB_CHECK_MS) {
                    lastHubCheck = Date.now();
                    const present = (await mail.list()).some((entry) => entry.sessionId === orchestration.hub.sessionId);
                    if (present) { hubMissingSince = null; hubLostTold = false; }
                    else {
                        hubMissingSince ??= Date.now();
                        if (!hubLostTold && Date.now() - hubMissingSince >= HUB_LOST_AFTER_MS) {
                            hubLostTold = true;
                            session.sendSessionEvent({ type: 'message', message: `[hub lost] Hub session ${orchestration.hub.sessionId} has not been seen for ${Math.round(HUB_LOST_AFTER_MS / 60_000)} minutes. This worker keeps its tasks but has nobody to report to; in the app, open the session's info page and move it to another hub.` });
                        }
                    }
                }
                for (const message of await mail.receive()) {
                    if (stopped) break;
                    if (reliable) {
                        try { await processReliableMail(session, mail, message, validateConfig, () => !stopped, handleLifecycleEvent); }
                        catch { logger.debug('[agent-mail] Processing is unconfirmed; retain this mail and its persistent identity'); }
                        continue;
                    }
                    try {
                    logger.debug(`[agent-mail] Delivering mail from ${message.fromSessionId}`);
                    const isRoutineMail = message.kind === 'routine';
                    let relation = isRoutineMail ? null : relationTo(session.getMetadata()?.orchestration, message.fromSessionId);
                    const envelope = parseEnvelope(message.text);
                    // The hub's word on how this worker runs: a [config …] mail,
                    // or model=/effort= directives in a task's run line. Record
                    // the desired pick; subscribers handle runtime application.
                    let config = {};
                    if (relation === 'hub') {
                        config = isConfigMail(message.text) ? configDirectives(message.text) : envelope?.kind === 'task' ? configDirectives(envelope.fields.run) : {};
                    }
                    if (hasConfig(config)) {
                        const current = session.getMetadata();
                        if (current && relationTo(current.orchestration, message.fromSessionId) === 'hub') await validateConfig?.(config, current);
                        await session.updateMetadata((m) => relationTo(m.orchestration, message.fromSessionId) === 'hub'
                            ? applyWorkerConfig(m, config) : m, { strict: true });
                    }
                    // A binding can change while the metadata write is in flight.
                    // Accepted settings reach the runner through its metadata
                    // subscription; never replay a captured configuration in a
                    // later user message (which could undo a newer choice).
                    relation = isRoutineMail ? null : relationTo(session.getMetadata()?.orchestration, message.fromSessionId);
                    let projectionError: unknown;
                    if (relation) {
                        const update = boardUpdate(message.text, message.fromSessionId);
                        // An immediately rejected turn must already have its task identity.
                        // Storage failure still must not discard a collected instruction.
                        if (update) try {
                            await session.updateMetadata(m => relationTo(m.orchestration, message.fromSessionId) ? update(m) : m, { strict: true });
                        } catch (error) { projectionError = error; }
                    }
                    relation = isRoutineMail ? null : relationTo(session.getMetadata()?.orchestration, message.fromSessionId);
                    if (relation === 'hub' && (isConfigMail(message.text) || envelope?.kind === 'review')) {
                        // Store/notify only. A review or configuration is not a
                        // fresh assignment and must not bill another model turn.
                        session.sendSessionEvent({ type: 'message', message: message.text });
                        if (envelope?.kind === 'review') {
                            handleLifecycleEvent(envelope.status === 'accepted' ? 'review-accepted' : 'review-rejected', {
                                createdAt: message.createdAt,
                                taskId: envelope.id,
                            });
                        }
                    } else {
                        session.sendUserTextMessage(
                            formatIncomingMail(message, relation),
                            message.kind === 'routine' && message.routineId ? { routineId: message.routineId } : undefined,
                        );
                        handleLifecycleEvent(relation === 'hub' && envelope?.kind === 'task' ? 'task' : 'user', {
                            createdAt: message.createdAt,
                            taskId: envelope?.kind === 'task' ? envelope.id : undefined,
                            attempt: envelope?.kind === 'task' ? envelope.attempt : undefined,
                            dispatchId: envelope?.kind === 'task' ? envelope.fields.dispatch : undefined,
                        });
                    }
                    if (projectionError) throw projectionError;
                    } catch (error) {
                        if (error instanceof WorkerConfigValidationError) {
                            const text = `[configuration] ${error.message} 原设置保留，本条指令未启动模型回合。`;
                            session.sendSessionEvent({ type: 'message', message: text });
                            if (relationTo(session.getMetadata()?.orchestration, message.fromSessionId) === 'hub') {
                                const task = parseEnvelope(message.text);
                                if (task?.kind === 'task') {
                                    const report = formatReportEnvelope({ id: task.id, attempt: task.attempt, status: 'blocked', fields: {
                                        dispatch: task.fields.dispatch,
                                        summary: 'Task was not started: its requested runtime configuration was rejected.', blocked: `configuration — ${error.message}`,
                                    } });
                                    // Keep the original contract even when validation precedes delivery.
                                    for (const record of [message.text, report]) {
                                        const update = boardUpdate(record, message.fromSessionId);
                                        if (update) await session.updateMetadata(m => relationTo(m.orchestration, message.fromSessionId) === 'hub' ? update(m) : m, { strict: true }).catch(() => undefined);
                                    }
                                    await mail.send(message.fromSessionId, report, 1).catch(() => undefined);
                                } else {
                                    await mail.send(message.fromSessionId, `[notice] worker ${session.sessionId}: ${text}`, 1).catch(() => undefined);
                                }
                            }
                            continue;
                        }
                        // One failed projection/configuration must not swallow
                        // the rest of this batch, which has already been claimed.
                        logger.debug('[agent-mail] Message processing failed', error);
                        session.sendSessionEvent({ type: 'message', message: `[agent-mail] Could not finish processing mail ${message.id}; its configuration or board update was not confirmed.` });
                        if (relationTo(session.getMetadata()?.orchestration, message.fromSessionId) === 'hub') {
                            const digest = createHash('sha256').update(message.id).digest('hex');
                            await mail.send(message.fromSessionId, formatReportEnvelope({
                                id: 'mail-error-' + digest.slice(0, 24), attempt: 1, status: 'blocked', fields: {
                                    summary: 'A delivered instruction could not finish its metadata/configuration processing.',
                                    blocked: 'Check the requested engine/mode and the worker connection. Delivery does not prove configuration or board acknowledgement; do not infer that a task has or has not run.',
                                },
                            }), 1).catch(() => undefined);
                        }
                    }
                }
                if (reliable && !stopped) await acknowledgeProcessedMail(session, mail, () => !stopped);
                // Team Colleague AI Liaison: run after agent-mail delivery/ack so liaison HTTP never blocks hub/worker mail.
                // Strictly scoped to regular non-isolated peer sessions; if a session is ineligible (isolated, worker,
                // sidechat, or group), retry transient withdrawal failures, including after restart. A forbidden scope is terminal.
                const liaisonEligibleRole = derivedRole !== 'worker' && derivedRole !== 'group' && derivedRole !== 'sidechat';
                if (!stopped && derivedRole !== 'group' && !isConfidentialOrQuickAskMeta(currentMeta)) {
                    try {
                        if (!liaisonEligibleRole || isIsolated) {
                            if (publishedLiaison !== null || !liaisonDigestRevoked) {
                                const confirmed = await liaison.revokeDigest();
                                if (confirmed) {
                                    publishedLiaison = null;
                                    liaisonDigestRevoked = true;
                                }
                            }
                        } else {
                            liaisonDigestRevoked = false;
                            const digestInput: LiaisonDigestInput = {
                                title: descriptor.title || '工作会话',
                                project: basenameForLiaisonProject(descriptor.path),
                                engine: descriptor.engine || 'agent',
                                status: (autoArchiveOptions?.isBusy?.() ? 'working' : 'idle') as 'working' | 'idle',
                                ...(typeof (currentMeta as Record<string, unknown> | null)?.summary === 'object'
                                    && typeof ((currentMeta as Record<string, unknown>).summary as { text?: unknown })?.text === 'string'
                                    ? { summary: String(((currentMeta as Record<string, unknown>).summary as { text: string }).text).slice(0, 400) }
                                    : {}),
                            };
                            const digestFp = JSON.stringify(digestInput);
                            // Re-check live metadata right before publish/poll so mid-tick isolation skips both steps.
                            const freshMeta = session.getMetadata();
                            const freshIsolated =
                                freshMeta?.peerCollaborationIsolated === true
                                || freshMeta?.peerCollaborationLocked === true
                                || isConfidentialOrQuickAskMeta(freshMeta)
                                || freshMeta?.agentMail === false;
                            if (!freshIsolated && !stopped) {
                                if (digestFp !== publishedLiaison) {
                                    const ok = await liaison.publishDigest(digestInput);
                                    if (ok) publishedLiaison = digestFp;
                                }
                                if (!stopped) {
                                    const { inboundTasks, outboundReplies, needsRepublish } = await liaison.pollInbox();
                                    // Server signals needsRepublish ONLY when sharing is enabled, this digest is missing,
                                    // AND account is below the 24-digest cap (prevents thrash with >24 sessions).
                                    if (needsRepublish && publishedLiaison !== null) {
                                        publishedLiaison = null;
                                    }
                                    const ackInbound: string[] = [];
                                    const ackOutbound: string[] = [];
                                    for (const task of inboundTasks) {
                                        if (stopped) break;
                                        try {
                                            const attempt = typeof task.dispatchAttempt === 'number' && task.dispatchAttempt >= 1 ? task.dispatchAttempt : 1;
                                            await session.sendUserTextMessage(
                                                formatInboundLiaisonTask(task),
                                                undefined,
                                                { localId: `liaison-in:${task.id}:${task.status}:${attempt}` },
                                            );
                                            ackInbound.push(task.id);
                                            autoArchive.touchActivity();
                                        } catch (deliveryErr) {
                                            logger.debug(`[agent-mail] Liaison inbound delivery ${task.id} unconfirmed (${deliveryErr instanceof Error ? deliveryErr.message : String(deliveryErr)}); skipping ACK so lease redelivers`);
                                        }
                                    }
                                    for (const rep of outboundReplies) {
                                        if (stopped) break;
                                        try {
                                            await session.sendUserTextMessage(
                                                formatOutboundLiaisonReply(rep),
                                                undefined,
                                                { localId: `liaison-out:${rep.id}:${rep.status}` },
                                            );
                                            ackOutbound.push(rep.id);
                                            autoArchive.touchActivity();
                                        } catch (deliveryErr) {
                                            logger.debug(`[agent-mail] Liaison reply delivery ${rep.id} unconfirmed (${deliveryErr instanceof Error ? deliveryErr.message : String(deliveryErr)}); skipping ACK so lease redelivers`);
                                        }
                                    }
                                    if (ackInbound.length > 0 || ackOutbound.length > 0) {
                                        await liaison.ackInbox(ackInbound, ackOutbound);
                                    }
                                }
                            }
                        }
                    } catch (liaisonErr) {
                        logger.debug(`[agent-mail] Liaison sync failed (${liaisonErr instanceof Error ? liaisonErr.message : String(liaisonErr)})`);
                    }
                }
            } else if (!stopped && autoArchiveOptions?.isGroupBot !== true) {
                // Even when agentMail=false (including after restart), attempt withdrawal and retry transient failures.
                // Confidential and Quick Ask sessions are blocked from /v1/lmc/liaison/* at the runtimeScope boundary,
                // so skip withdrawal for these sessions entirely.
                const m = session.getMetadata();
                if (!isConfidentialOrQuickAskMeta(m)) {
                    const ineligibleNow =
                        m?.agentMail === false
                        || m?.peerCollaborationIsolated === true
                        || m?.peerCollaborationLocked === true
                        || m?.orchestration?.role === 'worker'
                        || m?.isSideChat === true;
                    if (ineligibleNow && (publishedLiaison !== null || !liaisonDigestRevoked)) {
                        const confirmed = await liaison.revokeDigest().catch(() => false);
                        if (confirmed) {
                            publishedLiaison = null;
                            liaisonDigestRevoked = true;
                        }
                    }
                }
            }
        } catch (error) {
            logger.debug(`[agent-mail] Poll failed (${error instanceof Error ? error.message : String(error)})`);
        }
        if (!stopped) {
            if (timer) clearTimeout(timer);
            timer = setTimeout(tick, POLL_MS);
        }
    };

    const tick = (): Promise<void> => {
        if (stopped) return Promise.resolve();
        if (!inFlightTick) {
            inFlightTick = tickBody().finally(() => { inFlightTick = null; });
        }
        return inFlightTick;
    };

    timer = setTimeout(tick, 1_000);

    return {
        mail,
        autoArchive,
        pollNow: tick,
        stop: () => {
            stopped = true;
            // Re-check live metadata on stop: NEVER re-PUT a digest here (server cross-checks live sessions for offline status).
            // If isolated, locked, worker/sidechat/group, or agentMail=false, fire a best-effort DELETE immediately.
            try {
                const m = session.getMetadata();
                const rawDesc = describe();
                const ineligible =
                    m?.agentMail === false
                    || m?.peerCollaborationIsolated === true
                    || m?.peerCollaborationLocked === true
                    || m?.orchestration?.role === 'worker'
                    || m?.isSideChat === true
                    || autoArchiveOptions?.isGroupBot === true
                    || rawDesc.isolated === true
                    || rawDesc.role === 'worker'
                    || rawDesc.role === 'group'
                    || rawDesc.role === 'sidechat';
                if (ineligible && !isConfidentialOrQuickAskMeta(m) && autoArchiveOptions?.isGroupBot !== true && rawDesc.role !== 'group' && !liaisonDigestRevoked) {
                    void liaison.revokeDigest().catch(() => false);
                }
            } catch {
                // Never block clean shutdown.
            }
            autoArchive.stop();
            session.setHubRequestHandler?.(null);
            if (timer) clearTimeout(timer);
        },
    };
}
