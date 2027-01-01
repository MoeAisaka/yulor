/**
 * Proactive DingTalk interactive approval cards (v2.10.191).
 *
 * Reuses the existing DingTalk Stream control-card template (`botControlCardTemplateId`, flat
 * `cardParamMap`: `title`, `body`, `b0..b11`, `c0..c11` ['blue'|'gray'], `f0..f3`) so approvals
 * can be completed in one tap inside a member's 1:1 chat with the Yulor robot — with zero extra
 * template setup and automatic fallback to plain Markdown DM whenever the template is absent or
 * delivery fails.
 *
 * Security invariants:
 * - Single-chat (`IM_ROBOT`) ONLY; group callbacks are dropped unconditionally.
 * - Strict bot-scope isolation (`company` vs `personal:<ownerAccountId>`): a card created by one
 *   bot cannot be triggered from another bot's Stream connection.
 * - Server-side slot lookup ONLY (`b0..b11`): client-supplied params other than `outTrackId`,
 *   `userId`, `corpId`, `spaceType`, and `slot` are ignored.
 * - Every click re-verifies live account status, role, and active DingTalk binding before mutating
 *   any domain state.
 * - Per-`targetKey` in-flight mutex prevents concurrent double-execution across double-taps or
 *   multi-admin sibling cards; once resolved, ALL sibling cards for the same `targetKey` are
 *   updated in place with cleared buttons and the final verdict.
 */

import { randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SpecialistRun } from '../../specialists/types';
import type { AccountRole } from '../policy';
import { parseDingtalkCardCallback, type DingtalkGroupAllowlistRequest } from './botBridge';
import { createAndDeliverInteractiveCard, updateInteractiveCard } from './botReply';
import type { FetchLike } from './client';
import { DINGTALK_USER_ID_RE } from './service';

export const APPROVAL_CARD_BUTTON_SLOTS = 12;
export const APPROVAL_CARD_FOOTER_SLOTS = 4;
export const APPROVAL_CARD_MAX_RECORDS = 500;
export const APPROVAL_CARD_DEFAULT_TTL_MS = 72 * 60 * 60 * 1000;

export type DingtalkApprovalCardKind =
    | 'dingtalk_group'
    | 'liaison'
    | 'mission'
    | 'member'
    | 'marketplace'
    | 'resource_hub'
    | 'session_permission'
    | 'session_question'
    | 'specialist_publish'
    | 'specialist';

export interface ApprovalCardButtonSpec {
    action: string;
    label: string;
    primary?: boolean;
    payload?: Record<string, string>;
}

export interface ApprovalCardSlotRecord {
    action: string;
    label: string;
    primary?: boolean;
    payload?: Record<string, string>;
}

export interface ApprovalCardRecord {
    outTrackId: string;
    targetKey: string;
    kind: DingtalkApprovalCardKind;
    staffId: string;
    accountId: string;
    corpId: string;
    botScope: 'company' | 'personal';
    robotCode?: string;
    personalOwnerAccountId?: string;
    title: string;
    body: string;
    slots: Record<string, ApprovalCardSlotRecord>;
    meta: Record<string, unknown>;
    createdAt: number;
    expiresAt: number;
    resolved?: {
        statusLine: string;
        decidedByAccountId: string | null;
        decidedAt: number;
    };
}

export interface ApprovalCardDescriptor {
    kind: DingtalkApprovalCardKind;
    targetKey: string;
    title: string;
    body: string;
    buttons: ApprovalCardButtonSpec[];
    meta: Record<string, unknown>;
    ttlMs?: number;
    /** A decision may arrive while the recipient's delivery channel is being looked up. */
    isPending?: () => boolean;
}

export interface ApprovalCardDeliveryChannel {
    botScope: 'company' | 'personal';
    personalOwnerAccountId?: string;
    corpId: string;
    robotCode: string;
    cardTemplateId: string;
    getAppToken: () => Promise<string>;
}

export interface VerifiedApprovalActor {
    accountId: string;
    role: AccountRole;
    displayName: string;
}

export interface ApprovalCardActionOutcome {
    /**
     * - `resolved`: mutation succeeded; clear buttons on all sibling cards for `targetKey`.
     * - `already_resolved`: target was already settled (e.g., via Web or another admin); clear sibling buttons.
     * - `unavailable`: target no longer exists or permanently cannot be acted on; clear sibling buttons.
     * - `retryable_error`: transient/recoverable error (e.g. no live open session right now); keep buttons
     *   and surface a concise hint inside the card body.
     * - `forbidden`: caller lacks current live permission for this target; clear buttons on THIS card only.
     */
    outcome: 'resolved' | 'already_resolved' | 'unavailable' | 'retryable_error' | 'forbidden';
    statusLine: string;
}

export interface ApprovalCardManagerDeps {
    storePath?: string;
    fetch: FetchLike;
    signApproval?: (data: string) => string;
    resolveDeliveryChannel: (accountId: string, staffId: string) => Promise<ApprovalCardDeliveryChannel | null>;
    resolveCardToken: (record: Pick<ApprovalCardRecord, 'botScope' | 'personalOwnerAccountId'>) => Promise<(() => Promise<string>) | null>;
    verifyActor: (input: {
        accountId: string;
        staffId: string;
        corpId: string;
        botScope: 'company' | 'personal';
        robotCode?: string;
    }) => Promise<VerifiedApprovalActor | null>;
    executeAction: (input: {
        record: ApprovalCardRecord;
        slot: ApprovalCardSlotRecord;
        actor: VerifiedApprovalActor;
    }) => Promise<ApprovalCardActionOutcome>;
    now?: () => number;
    log?: (message: string) => void;
    timeoutMs?: number;
}

/**
 * Formats the flat `cardParamMap` accepted by the DingTalk control-card template.
 * Always writes every slot (`b0..b11`, `c0..c11`, `f0..f3`) so stale buttons disappear on updates.
 */
export function buildApprovalCardParamMap(input: {
    title: string;
    body: string;
    buttons: ReadonlyArray<{ label: string; primary?: boolean }>;
}): Record<string, string> {
    const cleanTitle = input.title.trim().slice(0, 120) || 'Yulor 审批';
    const cleanBody = input.body.trim() || cleanTitle;
    const params: Record<string, string> = {
        title: cleanTitle,
        body: cleanBody,
    };
    for (let i = 0; i < APPROVAL_CARD_BUTTON_SLOTS; i += 1) {
        const btn = input.buttons[i];
        params[`b${i}`] = btn ? btn.label.trim().slice(0, 28) : '';
        params[`c${i}`] = btn?.primary ? 'blue' : 'gray';
    }
    for (let i = 0; i < APPROVAL_CARD_FOOTER_SLOTS; i += 1) {
        params[`f${i}`] = '';
    }
    return params;
}

function appendStatusToBody(baseBody: string, statusLine: string): string {
    const trimmedBase = baseBody.trim();
    const trimmedStatus = statusLine.trim();
    if (!trimmedStatus) return trimmedBase;
    return `${trimmedBase}\n\n---\n**处理结果**：${trimmedStatus}`;
}

function isValidRecord(raw: unknown): raw is ApprovalCardRecord {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const r = raw as Record<string, unknown>;
    return (
        typeof r.outTrackId === 'string' && r.outTrackId.length > 0 && r.outTrackId.length <= 256
        && typeof r.targetKey === 'string' && r.targetKey.length > 0 && r.targetKey.length <= (r.kind === 'dingtalk_group' ? 360 : 256)
        && typeof r.kind === 'string'
        && typeof r.staffId === 'string' && DINGTALK_USER_ID_RE.test(r.staffId)
        && typeof r.accountId === 'string' && r.accountId.length > 0 && r.accountId.length <= 191
        && typeof r.corpId === 'string' && r.corpId.length <= 64
        && (r.botScope === 'company' || r.botScope === 'personal')
        && typeof r.title === 'string'
        && typeof r.body === 'string'
        && Boolean(r.slots && typeof r.slots === 'object' && !Array.isArray(r.slots))
        && Boolean(r.meta && typeof r.meta === 'object' && !Array.isArray(r.meta))
        && typeof r.createdAt === 'number' && Number.isFinite(r.createdAt)
        && typeof r.expiresAt === 'number' && Number.isFinite(r.expiresAt)
    );
}

export type DingtalkApprovalCardManager = ReturnType<typeof createDingtalkApprovalCardManager>;

// The template echoes outTrackId. Bind its nonce to the exact server-side grant, including
// recipient, tenant, source robot, decision slots and revision. Never accept decisions in a group.
function requiresSignature(record: ApprovalCardRecord) {
    return ['dingtalk_group', 'specialist', 'specialist_publish'].includes(record.kind);
}

function approvalData(r: ApprovalCardRecord, nonce: string) {
    return JSON.stringify([nonce, r.kind, r.targetKey, r.accountId, r.staffId, r.corpId, r.botScope,
        r.personalOwnerAccountId, r.robotCode, r.createdAt, r.expiresAt, r.slots, r.meta]);
}

export function selectApprovalChannel(corpId: string, company: ApprovalCardDeliveryChannel | null,
    personal: ApprovalCardDeliveryChannel | null) {
    const eligible = [company, personal].filter((c): c is ApprovalCardDeliveryChannel => !!c && !!corpId && c.corpId === corpId);
    return eligible.find(c => c.cardTemplateId) ?? eligible[0] ?? null;
}

export function createDingtalkApprovalCardManager(deps: ApprovalCardManagerDeps) {
    const now = deps.now ?? Date.now;
    const log = deps.log ?? (() => {});
    const filePath = () => deps.storePath ?? join(process.env.DATA_DIR || './data', 'lmc-dingtalk-approval-cards.json');

    const records = new Map<string, ApprovalCardRecord>();
    // Also covers requests delivered only via Markdown / Web, even across restarts.
    const groupCooldowns = new Map<string, number>();
    const inFlightTargets = new Set<string>();
    let loadedPath: string | null = null;

    function prune(nowMs: number): boolean {
        let changed = false;
        for (const [key, until] of groupCooldowns) {
            if (until <= nowMs) groupCooldowns.delete(key);
        }
        // Drop records older than expiresAt + 24h grace (keep recently expired/resolved records briefly so late clicks get a clean card update).
        const hardCutoff = nowMs - 24 * 60 * 60 * 1000;
        for (const [id, rec] of records.entries()) {
            const staleResolved = rec.resolved && rec.resolved.decidedAt < hardCutoff;
            const staleExpired = rec.expiresAt < hardCutoff;
            if (staleResolved || staleExpired) {
                records.delete(id);
                changed = true;
            }
        }
        if (records.size > APPROVAL_CARD_MAX_RECORDS) {
            const ordered = [...records.values()].sort((a, b) => a.createdAt - b.createdAt);
            const dropCount = records.size - APPROVAL_CARD_MAX_RECORDS;
            for (let i = 0; i < dropCount; i += 1) {
                records.delete(ordered[i].outTrackId);
                changed = true;
            }
        }
        return changed;
    }

    function ensureLoaded(): void {
        const path = filePath();
        if (loadedPath === path) return;
        records.clear();
        groupCooldowns.clear();
        loadedPath = path;
        if (!existsSync(path)) return;
        try {
            const parsed = JSON.parse(readFileSync(path, 'utf8')) as { records?: unknown; groupCooldowns?: Record<string, unknown> } | null;
            for (const [key, until] of Object.entries(parsed?.groupCooldowns ?? {})) {
                if (key.startsWith('dingtalk_group:') && typeof until === 'number' && Number.isFinite(until)) {
                    groupCooldowns.set(key, until);
                }
            }
            const list = Array.isArray(parsed?.records) ? parsed.records : [];
            for (const item of list) {
                if (isValidRecord(item)) {
                    records.set(item.outTrackId, item);
                }
            }
            prune(now());
        } catch {
            // Corrupt store fails closed: existing old cards fall back cleanly.
        }
    }

    function persist(): void {
        const path = filePath();
        prune(now());
        try {
            mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
            const tmp = `${path}.${randomUUID()}.tmp`;
            try {
                writeFileSync(
                    tmp,
                    JSON.stringify({ schemaVersion: 1, records: [...records.values()], groupCooldowns: Object.fromEntries(groupCooldowns) }, null, 2),
                    { mode: 0o600, flag: 'wx' },
                );
                renameSync(tmp, path);
            } finally {
                if (existsSync(tmp)) {
                    try { unlinkSync(tmp); } catch { /* best effort */ }
                }
            }
        } catch (err) {
            log(`[dingtalk-approval-cards] persist failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /** Reserve before any async admin lookup. A stale send must not recreate buttons after a decision. */
    function reserveGroupRequest(targetKey: string): (() => boolean) | null {
        ensureLoaded();
        const at = now();
        if ((groupCooldowns.get(targetKey) ?? 0) > at) return null;
        if (groupCooldowns.size >= 5000) {
            prune(at);
            if (groupCooldowns.size >= 5000) return null;
        }
        const until = at + 12 * 60 * 60_000;
        groupCooldowns.set(targetKey, until);
        persist();
        return () => groupCooldowns.get(targetKey) === until;
    }

    async function pushCardUpdate(
        record: ApprovalCardRecord,
        params: Record<string, string>,
    ): Promise<boolean> {
        const getAppToken = await deps.resolveCardToken(record).catch(() => null);
        if (!getAppToken) return false;
        return updateInteractiveCard(
            { fetch: deps.fetch, getAppToken, timeoutMs: deps.timeoutMs },
            { outTrackId: record.outTrackId, cardParamMap: params },
        ).catch(() => false);
    }

    async function syncResolvedSiblings(
        targetKey: string,
        statusLine: string,
        decidedByAccountId: string | null,
    ): Promise<void> {
        ensureLoaded();
        const decidedAt = now();
        const siblings: ApprovalCardRecord[] = [];
        for (const rec of records.values()) {
            if (rec.targetKey !== targetKey) continue;
            if (rec.kind === 'dingtalk_group' && rec.resolved) continue;
            rec.resolved = { statusLine, decidedByAccountId, decidedAt };
            siblings.push(rec);
        }
        if (siblings.length === 0) return;
        persist();
        await Promise.allSettled(
            siblings.map((rec) =>
                pushCardUpdate(
                    rec,
                    buildApprovalCardParamMap({
                        title: rec.title,
                        body: appendStatusToBody(rec.body, statusLine),
                        buttons: [],
                    }),
                ),
            ),
        );
    }

    /**
     * Delivers one interactive approval card into `staffId`'s 1:1 robot chat.
     * Returns `true` when delivered as an interactive card, or `false` so callers
     * seamlessly fall back to plain Markdown DM.
     */
    async function deliverCard(input: {
        accountId: string;
        staffId: string;
        descriptor: ApprovalCardDescriptor;
    }): Promise<boolean> {
        ensureLoaded();
        if (!input.accountId || !DINGTALK_USER_ID_RE.test(input.staffId)) return false;
        if (input.descriptor.buttons.length === 0 || input.descriptor.buttons.length > APPROVAL_CARD_BUTTON_SLOTS) {
            return false;
        }
        const channel = await deps.resolveDeliveryChannel(input.accountId, input.staffId).catch(() => null);
        if (input.descriptor.isPending && !input.descriptor.isPending()) return false;
        if (!channel || !channel.cardTemplateId || !channel.robotCode) return false;

        let outTrackId = `yulor-appr-${randomUUID()}`;
        const slots: Record<string, ApprovalCardSlotRecord> = {};
        input.descriptor.buttons.slice(0, APPROVAL_CARD_BUTTON_SLOTS).forEach((btn, idx) => {
            slots[`b${idx}`] = {
                action: btn.action,
                label: btn.label.trim().slice(0, 28),
                ...(btn.primary ? { primary: true } : {}),
                ...(btn.payload ? { payload: btn.payload } : {}),
            };
        });
        const createdAt = now();
        const ttlMs = input.descriptor.ttlMs ?? APPROVAL_CARD_DEFAULT_TTL_MS;
        const pendingRecord: ApprovalCardRecord = {
            outTrackId,
            targetKey: input.descriptor.targetKey,
            kind: input.descriptor.kind,
            staffId: input.staffId,
            accountId: input.accountId,
            corpId: channel.corpId,
            botScope: channel.botScope,
            robotCode: channel.robotCode,
            ...(channel.personalOwnerAccountId ? { personalOwnerAccountId: channel.personalOwnerAccountId } : {}),
            title: input.descriptor.title.trim().slice(0, 120),
            body: input.descriptor.body.trim(),
            slots,
            meta: structuredClone(input.descriptor.meta),
            createdAt,
            expiresAt: createdAt + ttlMs,
        };
        if (deps.signApproval && requiresSignature(pendingRecord)) {
            outTrackId += '.' + deps.signApproval(approvalData(pendingRecord, outTrackId));
            pendingRecord.outTrackId = outTrackId;
        }
        // Register before delivery so concurrent Web resolution during HTTP flight is captured.
        records.set(outTrackId, pendingRecord);

        const cardParamMap = buildApprovalCardParamMap({
            title: input.descriptor.title,
            body: input.descriptor.body,
            buttons: input.descriptor.buttons.map((b) => ({ label: b.label, primary: b.primary })),
        });
        const deliveredId = await createAndDeliverInteractiveCard(
            {
                fetch: deps.fetch,
                getAppToken: channel.getAppToken,
                timeoutMs: deps.timeoutMs,
            },
            {
                cardTemplateId: channel.cardTemplateId,
                cardParamMap,
                target: { senderStaffId: input.staffId, robotCode: channel.robotCode },
                outTrackId,
            },
        ).catch(() => null);
        if (!deliveredId) {
            records.delete(outTrackId);
            return false;
        }
        if (deliveredId !== outTrackId) {
            records.delete(outTrackId);
            if (deps.signApproval && requiresSignature(pendingRecord)) return false;
            pendingRecord.outTrackId = deliveredId;
            records.set(deliveredId, pendingRecord);
        }
        persist();
        // If target settled on Web while delivery was in flight, immediately clear buttons on the newly delivered card.
        if (pendingRecord.resolved) {
            await pushCardUpdate(
                pendingRecord,
                buildApprovalCardParamMap({
                    title: pendingRecord.title,
                    body: appendStatusToBody(pendingRecord.body, pendingRecord.resolved.statusLine),
                    buttons: [],
                }),
            );
        }
        return true;
    }

    /**
     * Intercepts a Stream card callback if `outTrackId` belongs to a known approval card.
     * Returns `true` when the callback belonged to an approval card (handled or rejected safely)
     * so `botBridge` does NOT fall through to `/menu`; returns `false` for non-approval cards.
     */
    async function handleCallback(
        payload: Record<string, unknown>,
        context: { botScope: 'company' | 'personal'; personalOwnerAccountId?: string },
    ): Promise<boolean> {
        ensureLoaded();
        const click = parseDingtalkCardCallback(payload);
        if (!click.outTrackId) return false;
        const record = records.get(click.outTrackId);
        if (!record) return click.outTrackId.startsWith('yulor-appr-');

        // Cross-bot replay guard.
        if (record.botScope !== context.botScope) return true;
        if (context.botScope === 'personal' && record.personalOwnerAccountId !== context.personalOwnerAccountId) {
            return true;
        }
        // Single-chat only + recipient & corp binding guard.
        if (click.spaceType === 'im_group' || click.spaceType === 'group') return true;
        if (!click.userId || !DINGTALK_USER_ID_RE.test(click.userId)) return true;
        if (click.userId !== record.staffId) return true;
        if (click.corpId && record.corpId && click.corpId !== record.corpId) return true;

        if (deps.signApproval && (requiresSignature(record) || click.outTrackId.includes('.'))) {
            if (!click.corpId || click.corpId !== record.corpId || click.spaceType !== 'im_robot') return true;
            if (!click.outTrackId.includes('.')) {
                // A pre-upgrade card cannot grant anything. Only update the bound recipient's card.
                if (!record.resolved) {
                    record.resolved = { statusLine: '旧版审批卡已失效，请重发审批申请或前往 Yulor 网页端处理。',
                        decidedByAccountId: null, decidedAt: now() };
                    // Release only the reservation that predates this card, never a newer request.
                    if (record.kind === 'dingtalk_group'
                        && (groupCooldowns.get(record.targetKey) ?? Infinity) <= record.createdAt + 12 * 60 * 60_000) {
                        groupCooldowns.delete(record.targetKey);
                    }
                    persist();
                }
                await pushCardUpdate(record, buildApprovalCardParamMap({
                    title: record.title, body: appendStatusToBody(record.body, record.resolved.statusLine),
                    buttons: [],
                }));
                return true;
            }
            const [nonce, signature, extra] = click.outTrackId.split('.');
            if (!nonce || !signature || extra !== undefined) return true;
            const expected = Buffer.from(deps.signApproval(approvalData(record, nonce)));
            const supplied = Buffer.from(signature);
            if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return true;
        }
        const slotKey = typeof click.params.slot === 'string' ? click.params.slot : null;
        if (!slotKey || !/^b(?:[0-9]|1[01])$/.test(slotKey)) return true;
        const slot = record.slots[slotKey];
        if (!slot) return true;

        // Already resolved: refresh this card in place with cleared buttons.
        if (record.resolved) {
            await pushCardUpdate(
                record,
                buildApprovalCardParamMap({
                    title: record.title,
                    body: appendStatusToBody(record.body, record.resolved.statusLine),
                    buttons: [],
                }),
            );
            return true;
        }

        // Expired card: refuse execution and clear ONLY expired cards for this target (never clobber a newer valid card).
        const nowMs = now();
        if (nowMs > record.expiresAt) {
            const expiredStatus = '审批卡片已过期，请前往 Yulor 网页端核对处理';
            const expiredSiblings: ApprovalCardRecord[] = [];
            for (const rec of records.values()) {
                if (rec.targetKey === record.targetKey && !rec.resolved && nowMs > rec.expiresAt) {
                    rec.resolved = { statusLine: expiredStatus, decidedByAccountId: null, decidedAt: nowMs };
                    expiredSiblings.push(rec);
                }
            }
            if (expiredSiblings.length > 0) {
                persist();
                await Promise.allSettled(
                    expiredSiblings.map((rec) =>
                        pushCardUpdate(
                            rec,
                            buildApprovalCardParamMap({
                                title: rec.title,
                                body: appendStatusToBody(rec.body, expiredStatus),
                                buttons: [],
                            }),
                        ),
                    ),
                );
            }
            return true;
        }

        // Prevent concurrent double-execution on double-taps or multi-admin sibling clicks.
        if (inFlightTargets.has(record.targetKey)) return true;
        inFlightTargets.add(record.targetKey);
        try {
            const actor = await deps.verifyActor({
                accountId: record.accountId,
                staffId: click.userId,
                corpId: record.corpId,
                botScope: record.botScope,
                robotCode: record.robotCode,
            }).catch(() => null);
            if (record.resolved) return true; // Web approved while live actor verification ran.
            if (!actor || actor.accountId !== record.accountId || now() > record.expiresAt) {
                record.resolved = {
                    statusLine: '当前账号状态或钉钉绑定已变更，操作未执行',
                    decidedByAccountId: null,
                    decidedAt: now(),
                };
                persist();
                await pushCardUpdate(
                    record,
                    buildApprovalCardParamMap({
                        title: record.title,
                        body: appendStatusToBody(record.body, record.resolved.statusLine),
                        buttons: [],
                    }),
                );
                return true;
            }

            const result = await deps.executeAction({ record, slot, actor }).catch((err): ApprovalCardActionOutcome => {
                log(`[dingtalk-approval-cards] executeAction failed kind=${record.kind}: ${err instanceof Error ? err.message : String(err)}`);
                return {
                    outcome: 'retryable_error',
                    statusLine: '处理失败，请稍后重试或前往 Yulor 网页端处理',
                };
            });

            if (record.resolved) return true;
            if (result.outcome === 'resolved' || result.outcome === 'already_resolved' || result.outcome === 'unavailable') {
                if (record.kind === 'dingtalk_group') {
                    if (result.outcome === 'resolved' && slot.action === 'reject') {
                        groupCooldowns.set(record.targetKey, now() + 24 * 60 * 60_000);
                    } else {
                        groupCooldowns.delete(record.targetKey);
                    }
                }
                await syncResolvedSiblings(record.targetKey, result.statusLine, actor.accountId);
            } else if (result.outcome === 'forbidden') {
                record.resolved = {
                    statusLine: result.statusLine,
                    decidedByAccountId: actor.accountId,
                    decidedAt: now(),
                };
                persist();
                await pushCardUpdate(
                    record,
                    buildApprovalCardParamMap({
                        title: record.title,
                        body: appendStatusToBody(record.body, result.statusLine),
                        buttons: [],
                    }),
                );
            } else {
                // retryable_error: keep buttons active so user can retry or switch to Web.
                const buttonList = Object.keys(record.slots)
                    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
                    .map((key) => ({ label: record.slots[key].label, primary: record.slots[key].primary === true }));
                await pushCardUpdate(
                    record,
                    buildApprovalCardParamMap({
                        title: record.title,
                        body: `${record.body}\n\n> 提示：${result.statusLine}`,
                        buttons: buttonList,
                    }),
                );
            }
            return true;
        } finally {
            inFlightTargets.delete(record.targetKey);
        }
    }

    /**
     * Best-effort sync called when a pending approval is resolved outside DingTalk (e.g., on Web),
     * clearing buttons on all delivered cards for that target.
     */
    async function markTargetResolved(
        targetKey: string,
        statusLine: string,
        decidedByAccountId: string | null = null,
    ): Promise<void> {
        ensureLoaded();
        // Never overwrite/race with an active DingTalk card click handling the same target.
        if (inFlightTargets.has(targetKey)) return;
        let hasUnresolved = false;
        for (const rec of records.values()) {
            if (rec.targetKey === targetKey && !rec.resolved) {
                hasUnresolved = true;
                break;
            }
        }
        if (!hasUnresolved) return;
        await syncResolvedSiblings(targetKey, statusLine, decidedByAccountId);
    }

    /** Web allowlisting takes effect synchronously, including while a click is being verified. */
    async function resolveByTargetKey(targetKey: string, statusLine: string, actorId: string): Promise<void> {
        if (!targetKey.startsWith('dingtalk_group:')) return markTargetResolved(targetKey, statusLine, actorId);
        ensureLoaded();
        if (groupCooldowns.delete(targetKey)) persist();
        await syncResolvedSiblings(targetKey, statusLine, actorId);
    }

    async function markTargetPrefixResolved(
        targetPrefix: string,
        statusLine: string,
        decidedByAccountId: string | null = null,
        excludeTargetKey?: string,
    ): Promise<void> {
        ensureLoaded();
        const matchingKeys = new Set<string>();
        const revPrefix = `${targetPrefix}:rev:`;
        for (const rec of records.values()) {
            if (rec.resolved) continue;
            if (excludeTargetKey && rec.targetKey === excludeTargetKey) continue;
            if (rec.targetKey === targetPrefix || rec.targetKey.startsWith(revPrefix)) {
                matchingKeys.add(rec.targetKey);
            }
        }
        for (const key of matchingKeys) {
            if (inFlightTargets.has(key)) continue;
            await syncResolvedSiblings(key, statusLine, decidedByAccountId);
        }
    }

    function hasUnresolvedForSession(sessionId: string): boolean {
        ensureLoaded();
        for (const rec of records.values()) {
            if (
                !rec.resolved
                && (rec.kind === 'session_permission' || rec.kind === 'session_question')
                && rec.meta.sessionId === sessionId
            ) {
                return true;
            }
        }
        return false;
    }

    /**
     * Reconciles unresolved session approval/question cards against the latest decrypted `agentState`,
     * clearing buttons for any request that has already been handled elsewhere (e.g., on Web).
     */
    async function reconcileSessionAgentState(
        sessionId: string,
        agentState: Record<string, unknown> | null,
    ): Promise<void> {
        ensureLoaded();
        const reqs = agentState?.requests && typeof agentState.requests === 'object' && !Array.isArray(agentState.requests)
            ? (agentState.requests as Record<string, unknown>)
            : {};
        const doneReqs = agentState?.completedRequests && typeof agentState.completedRequests === 'object' && !Array.isArray(agentState.completedRequests)
            ? (agentState.completedRequests as Record<string, unknown>)
            : {};
        const comms = agentState?.communications && typeof agentState.communications === 'object' && !Array.isArray(agentState.communications)
            ? (agentState.communications as Record<string, unknown>)
            : {};
        const doneComms = agentState?.completedCommunications && typeof agentState.completedCommunications === 'object' && !Array.isArray(agentState.completedCommunications)
            ? (agentState.completedCommunications as Record<string, unknown>)
            : {};

        const settledKeys = new Set<string>();
        for (const rec of records.values()) {
            if (rec.resolved || inFlightTargets.has(rec.targetKey)) continue;
            if (rec.kind !== 'session_permission' && rec.kind !== 'session_question') continue;
            if (rec.meta.sessionId !== sessionId) continue;
            const requestId = typeof rec.meta.requestId === 'string' ? rec.meta.requestId : '';
            if (!requestId) continue;
            const isComm = rec.kind === 'session_question' && rec.meta.questionMode === 'communication';
            const stillPending = isComm
                ? Object.prototype.hasOwnProperty.call(comms, requestId) && !Object.prototype.hasOwnProperty.call(doneComms, requestId)
                : Object.prototype.hasOwnProperty.call(reqs, requestId) && !Object.prototype.hasOwnProperty.call(doneReqs, requestId);
            if (!stillPending) {
                settledKeys.add(rec.targetKey);
            }
        }
        for (const targetKey of settledKeys) {
            await markTargetResolved(targetKey, '已在其他端处理完成');
        }
    }

    function getRecordForTest(outTrackId: string): ApprovalCardRecord | undefined {
        ensureLoaded();
        return records.get(outTrackId);
    }

    function resetForTest(): void {
        records.clear();
        groupCooldowns.clear();
        inFlightTargets.clear();
        loadedPath = null;
    }

    return {
        deliverCard,
        handleCallback,
        reserveGroupRequest,
        resolveByTargetKey,
        markTargetResolved,
        markTargetPrefixResolved,
        hasUnresolvedForSession,
        reconcileSessionAgentState,
        getRecordForTest,
        resetForTest,
    };
}

type SessionAgentStateObserver = (input: { userId: string; sessionId: string; agentState: string | null }) => void;
let sessionAgentStateObserver: SessionAgentStateObserver | null = null;

export function setSessionAgentStateObserver(
    observer: SessionAgentStateObserver | null,
    expectedCurrent?: SessionAgentStateObserver,
): void {
    if (expectedCurrent && sessionAgentStateObserver !== expectedCurrent) return;
    sessionAgentStateObserver = observer;
}

export function notifySessionAgentStateUpdated(input: { userId: string; sessionId: string; agentState: string | null }): void {
    try {
        sessionAgentStateObserver?.(input);
    } catch {
        // Best-effort card sync; never affect Socket.IO state updates.
    }
}

function cleanCardLine(raw: unknown, maxChars: number): string {
    if (typeof raw !== 'string') return '';
    const cleaned = raw
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[\x00-\x1f\x7f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    const chars = Array.from(cleaned);
    return chars.length <= maxChars ? cleaned : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function escapeCardMd(value: string): string {
    return value.replace(/[\\`*_{}[\]()#+\-!|>~]/g, '\\$&');
}

export function dingtalkGroupTargetKey(ownerAccountId: string | null, conversationId: string): string {
    const scope = ownerAccountId === null ? 'company' : `personal:${ownerAccountId}`;
    return `dingtalk_group:${scope}:${conversationId}`;
}

/** Only a live, named dispatch can produce a one-click group authorization. Never trust a nickname. */
export function groupAuthorization(run: Pick<SpecialistRun, 'dingtalkGroupReplyTarget' | 'triggeredByAccountId' | 'pendingApproval' | 'id'>) {
    const target = run.dingtalkGroupReplyTarget;
    if (!target?.turnId || !target.senderStaffId || !run.triggeredByAccountId || !run.pendingApproval?.id
        || (target.personalOwnerAccountId && target.personalOwnerAccountId !== run.triggeredByAccountId)) return null;
    return JSON.stringify([run.id, run.pendingApproval.id, target.conversationId, target.turnId, target.personalOwnerAccountId,
        run.triggeredByAccountId, target.senderStaffId]);
}

export function namedGroupApproval(descriptor: ApprovalCardDescriptor, run: SpecialistRun): ApprovalCardDescriptor | null {
    const grant = groupAuthorization(run);
    if (!grant || descriptor.kind !== 'specialist' || descriptor.meta.runId !== run.id
        || descriptor.meta.approvalId !== run.pendingApproval?.id) return null;
    const name = escapeCardMd(cleanCardLine(run.triggeredByName, 64)).replace(/@/g, '＠');
    return {
        ...descriptor,
        title: '群任务实名授权 · ' + cleanCardLine(run.specialistName, 40),
        body: '群任务申请人：' + name + '\n\n' + descriptor.body,
        meta: { ...descriptor.meta, groupAuthorization: grant },
    };
}

export function buildSpecialistPublishCard(input: {
    id: string; updatedAt: number; name: string; role: string; duty: string; requesterName: string;
}): ApprovalCardDescriptor {
    const safe = (value: string, n: number) => escapeCardMd(cleanCardLine(value, n)).replace(/@/g, '＠');
    return {
        kind: 'specialist_publish',
        targetKey: 'specialist_publish:' + input.id + ':rev:' + input.updatedAt,
        title: '待审批公开 · ' + safe(input.name, 60),
        body: [
            safe(input.requesterName, 40) + ' 申请将「' + safe(input.name, 60) + '」设为全员公开。',
            '岗位：' + safe(input.role, 64),
            '职责：' + safe(input.duty, 240),
            '批准后全员可见。完整配置请在自动化中心核对。',
        ].join('\n\n'),
        buttons: [{ action: 'approve', label: '批准公开', primary: true }, { action: 'reject', label: '退回申请' }],
        meta: { specialistId: input.id, updatedAt: input.updatedAt },
    };
}

export function buildDingtalkGroupApprovalCardDescriptor(input: DingtalkGroupAllowlistRequest & {
    ownerName?: string | null;
    adminUrl: string;
}): ApprovalCardDescriptor {
    const { conversationId, ownerAccountId } = input;
    const conversationTitle = cleanCardLine(input.conversationTitle, 64);
    const nick = Array.from(cleanCardLine(input.senderNick, 40));
    const sender = nick.length > 1 ? `${nick[0]}＊＊` : '匿名成员';
    const channel = ownerAccountId === null ? '公司机器人'
        : `个人机器人（负责人：${cleanCardLine(input.ownerName, 64) || ownerAccountId}）`;
    return {
        kind: 'dingtalk_group',
        targetKey: dingtalkGroupTargetKey(ownerAccountId, conversationId),
        title: '钉钉群加白申请',
        body: [
            `- **群名**：${escapeCardMd(conversationTitle || '未提供群名')}`,
            `- **群 ID**：\`${conversationId}\``,
            `- **触发人**：${escapeCardMd(sender)}`,
            `- **渠道**：${escapeCardMd(channel)}`,
            '',
            '批准后开启群聊，本群和该机器人白名单内的其他群均可使用。选择「暂不开启」后，24 小时内不再提醒管理员。',
            ...(input.adminUrl ? [`[前往 Yulor 管理后台](${input.adminUrl})`] : []),
        ].join('\n'),
        buttons: [
            { action: 'approve', label: '批准加白', primary: true },
            { action: 'reject', label: '暂不开启' },
        ],
        meta: { ownerAccountId, conversationId, conversationTitle },
    };
}

function extractOptionChoices(rawOptions: unknown): Array<{ raw: string; display: string }> | null {
    if (!Array.isArray(rawOptions) || rawOptions.length < 2 || rawOptions.length > 4) return null;
    const choices: Array<{ raw: string; display: string }> = [];
    for (const item of rawOptions) {
        let raw = '';
        if (typeof item === 'string') {
            raw = item;
        } else if (item && typeof item === 'object') {
            const obj = item as { label?: unknown; value?: unknown; title?: unknown };
            const picked = obj.label ?? obj.title ?? obj.value;
            raw = typeof picked === 'string' ? picked : '';
        }
        const display = cleanCardLine(raw, 80);
        if (!raw || raw.length > 4000 || !display) return null;
        choices.push({ raw, display });
    }
    return choices;
}

/**
 * Pure descriptor builder for in-session `permission` and `question` events.
 * Reads ONLY sanitized metadata (tool name, single-question <=4 options) from decrypted
 * `agentState`, never leaking raw shell/file arguments into DingTalk. Returns `null` when
 * no matching pending item exists or when a question has >4 options / multi-select / multiple
 * sub-questions (caller then seamlessly falls back to plain Markdown DM with a Web link).
 */
export function buildSessionApprovalCardDescriptor(input: {
    sessionId: string;
    kind: 'permission' | 'question';
    sessionTitle: string;
    summaryBody: string;
    sessionUrl: string;
    data?: Record<string, unknown>;
    agentState: Record<string, unknown> | null;
}): ApprovalCardDescriptor | null {
    const state = input.agentState;
    if (!state) return null;
    const requests = state.requests && typeof state.requests === 'object' && !Array.isArray(state.requests)
        ? (state.requests as Record<string, { tool?: unknown; arguments?: unknown; createdAt?: unknown; toolUseId?: unknown }>)
        : {};
    const completedRequests = state.completedRequests && typeof state.completedRequests === 'object' && !Array.isArray(state.completedRequests)
        ? (state.completedRequests as Record<string, unknown>)
        : {};
    const preferredId = typeof input.data?.requestId === 'string' && input.data.requestId.trim()
        ? input.data.requestId.trim()
        : (typeof input.data?.toolCallId === 'string' && input.data.toolCallId.trim() ? input.data.toolCallId.trim() : null);

    const safeTitle = cleanCardLine(input.sessionTitle, 64) || 'Yulor 会话';
    const safeSummary = cleanCardLine(input.summaryBody, 140);
    const webHint = input.sessionUrl
        ? `也可前往 [打开该会话](${input.sessionUrl}) 查看完整上下文。`
        : '也可前往 Yulor 网页端查看完整上下文。';

    if (input.kind === 'permission') {
        const pendingEntries = Object.entries(requests)
            .filter(([id, req]) => {
                if (!id || Object.prototype.hasOwnProperty.call(completedRequests, id)) return false;
                const tool = typeof req?.tool === 'string' ? req.tool.trim() : '';
                return Boolean(tool && tool !== 'AskUserQuestion');
            })
            .sort((a, b) => (Number(b[1]?.createdAt) || 0) - (Number(a[1]?.createdAt) || 0));

        // Never risk binding a card to the wrong concurrent tool request:
        // - If requestId/toolCallId is given, require an exact pending match.
        // - If omitted, only build a card when unambiguously 1 pending request exists.
        const chosen = preferredId
            ? pendingEntries.find(([id, req]) => id === preferredId || req?.toolUseId === preferredId)
            : (pendingEntries.length === 1 ? pendingEntries[0] : undefined);
        if (!chosen) return null;

        const [requestId, req] = chosen;
        const toolName = cleanCardLine(req.tool, 64) || '工具调用';
        const allowSessionRule = toolName !== 'ExitPlanMode' && /^[A-Za-z0-9_.:/-]{1,64}$/.test(toolName);
        const sessionAllowLabel = toolName === 'Bash' ? '本会话允许此命令' : '本会话允许同类';
        const buttons: ApprovalCardButtonSpec[] = [
            { action: 'approve_once', label: '批准本次', primary: true },
            ...(allowSessionRule ? [{ action: 'approve_session', label: sessionAllowLabel }] : []),
            { action: 'deny', label: '拒绝' },
        ];
        return {
            kind: 'session_permission',
            targetKey: `session_permission:${input.sessionId}:${requestId}`,
            title: `会话权限审批 · ${safeTitle}`,
            body: [
                `- **会话**：${escapeCardMd(safeTitle)}`,
                `- **工具**：${escapeCardMd(toolName)}`,
                ...(safeSummary ? [`- **说明**：${escapeCardMd(safeSummary)}`] : []),
                '',
                `可直接点击按钮审批（详细参数请在网页端核对）。${webHint}`,
            ].join('\n'),
            buttons,
            meta: {
                sessionId: input.sessionId,
                requestId,
                toolName,
            },
            ttlMs: 12 * 60 * 60 * 1000,
        };
    }

    // 1. Claude-style AskUserQuestion pending in agentState.requests
    const pendingAskEntries = Object.entries(requests)
        .filter(([id, req]) => !Object.prototype.hasOwnProperty.call(completedRequests, id) && req?.tool === 'AskUserQuestion')
        .sort((a, b) => (Number(b[1]?.createdAt) || 0) - (Number(a[1]?.createdAt) || 0));
    const chosenAsk = preferredId
        ? pendingAskEntries.find(([id, req]) => id === preferredId || req?.toolUseId === preferredId)
        : (pendingAskEntries.length === 1 ? pendingAskEntries[0] : undefined);
    if (chosenAsk) {
        const [requestId, req] = chosenAsk;
        const args = req.arguments && typeof req.arguments === 'object' ? (req.arguments as { questions?: unknown }) : null;
        const questions = Array.isArray(args?.questions) ? args!.questions : [];
        if (questions.length !== 1) return null;
        const q = questions[0] as { question?: unknown; options?: unknown; multiSelect?: unknown; is_multi_select?: unknown } | null;
        if (!q || q.multiSelect === true || q.is_multi_select === true) return null;
        // Preserve raw question string verbatim for provider answer map; clean only for display.
        const rawQuestionKey = typeof q.question === 'string' ? q.question : '';
        const questionDisplay = cleanCardLine(rawQuestionKey, 180);
        if (!rawQuestionKey || !questionDisplay || rawQuestionKey.length > 2000) return null;
        const optionChoices = extractOptionChoices(q.options);
        if (!optionChoices) return null;
        const buttons: ApprovalCardButtonSpec[] = optionChoices.map((opt, idx) => ({
            action: `answer_${idx}`,
            label: cleanCardLine(opt.display, 22),
            primary: idx === 0,
            payload: { answer: opt.raw },
        }));
        buttons.push({ action: 'decline', label: '拒绝回答' });
        return {
            kind: 'session_question',
            targetKey: `session_question:${input.sessionId}:${requestId}`,
            title: `会话待回答 · ${safeTitle}`,
            body: [
                `- **会话**：${escapeCardMd(safeTitle)}`,
                `- **问题**：${escapeCardMd(questionDisplay)}`,
                ...optionChoices.map((opt, idx) => `${idx + 1}. ${escapeCardMd(opt.display)}`),
                '',
                `可直接点选下方选项回复，或前往 ${input.sessionUrl ? `[打开该会话](${input.sessionUrl})` : 'Yulor 网页端'} 输入自定义内容。`,
            ].join('\n'),
            buttons,
            meta: {
                sessionId: input.sessionId,
                requestId,
                questionMode: 'permission',
                questionKey: rawQuestionKey,
            },
            ttlMs: 12 * 60 * 60 * 1000,
        };
    }

    // 2. Codex / Happy form communication pending in agentState.communications
    const comms = state.communications && typeof state.communications === 'object' && !Array.isArray(state.communications)
        ? (state.communications as Record<string, { kind?: unknown; createdAt?: unknown; toolUseId?: unknown; questions?: unknown }>)
        : {};
    const completedComms = state.completedCommunications && typeof state.completedCommunications === 'object' && !Array.isArray(state.completedCommunications)
        ? (state.completedCommunications as Record<string, unknown>)
        : {};
    const pendingComms = Object.entries(comms)
        .filter(([id, c]) => !Object.prototype.hasOwnProperty.call(completedComms, id) && c?.kind === 'form')
        .sort((a, b) => (Number(b[1]?.createdAt) || 0) - (Number(a[1]?.createdAt) || 0));
    const chosenComm = preferredId
        ? pendingComms.find(([id, c]) => id === preferredId || c?.toolUseId === preferredId)
        : (pendingComms.length === 1 ? pendingComms[0] : undefined);
    if (!chosenComm) return null;

    const [commId, comm] = chosenComm;
    const questions = Array.isArray(comm.questions) ? comm.questions : [];
    if (questions.length !== 1) return null;
    const q = questions[0] as { id?: unknown; question?: unknown; options?: unknown; multiSelect?: unknown } | null;
    if (!q || q.multiSelect === true) return null;
    const questionId = typeof q.id === 'string' && q.id.trim() ? q.id.trim() : 'question-0';
    const questionText = cleanCardLine(q.question, 180);
    if (!questionText) return null;
    const optionChoices = extractOptionChoices(q.options);
    if (!optionChoices) return null;
    const buttons: ApprovalCardButtonSpec[] = optionChoices.map((opt, idx) => ({
        action: `answer_${idx}`,
        label: cleanCardLine(opt.display, 22),
        primary: idx === 0,
        payload: { answer: opt.raw },
    }));
    buttons.push({ action: 'decline', label: '取消提问' });
    return {
        kind: 'session_question',
        targetKey: `session_question:${input.sessionId}:${commId}`,
        title: `会话待回答 · ${safeTitle}`,
        body: [
            `- **会话**：${escapeCardMd(safeTitle)}`,
            `- **问题**：${escapeCardMd(questionText)}`,
            ...optionChoices.map((opt, idx) => `${idx + 1}. ${escapeCardMd(opt.display)}`),
            '',
            `可直接点选下方选项回复，或前往 ${input.sessionUrl ? `[打开该会话](${input.sessionUrl})` : 'Yulor 网页端'} 输入自定义内容。`,
        ].join('\n'),
        buttons,
        meta: {
            sessionId: input.sessionId,
            requestId: commId,
            questionMode: 'communication',
            communicationKind: 'form',
            questionId,
        },
        ttlMs: 12 * 60 * 60 * 1000,
    };
}

/**
 * Pure descriptor builder for Resource Center owner self-approval confirmation cards sent to
 * the resource owner when AI submits or updates a non-private resource.
 */
export function buildResourceHubReviewCardDescriptor(input: {
    resourceId: string;
    resourceName: string;
    project: string;
    type: string;
    authorName: string;
    summary?: string | null;
    versionLabel?: string | null;
    resourceUrl: string;
    editRevision?: string;
}): ApprovalCardDescriptor {
    const safeName = cleanCardLine(input.resourceName, 72) || '未命名资源';
    const safeProject = cleanCardLine(input.project, 40) || '默认项目';
    const safeType = cleanCardLine(input.type, 32) || '资源';
    const safeAuthor = cleanCardLine(input.authorName, 40) || '团队成员';
    const safeVersion = cleanCardLine(input.versionLabel ?? '', 24);
    const safeSummary = cleanCardLine(input.summary ?? '', 140);
    const webHint = input.resourceUrl
        ? `当前暂仅本人可见。可在卡片内一键确认公开，或前往 [资源中心预览全文](${input.resourceUrl}) 后决定。`
        : '当前暂仅本人可见。可在卡片内一键确认公开，或前往 Yulor 资源中心预览全文后决定。';
    const cleanRev = typeof input.editRevision === 'string' ? input.editRevision.trim() : '';
    return {
        kind: 'resource_hub',
        targetKey: cleanRev ? `resource_hub:${input.resourceId}:rev:${cleanRev}` : `resource_hub:${input.resourceId}`,
        title: `待你确认公开 · ${safeName}${safeVersion ? ` (${safeVersion})` : ''}`,
        body: [
            `- **分类**：${escapeCardMd(safeProject)} / ${escapeCardMd(safeType)}`,
            ...(safeVersion ? [`- **版本**：${escapeCardMd(safeVersion)}`] : []),
            `- **发布者**：${escapeCardMd(safeAuthor)}`,
            ...(safeSummary ? [`- **摘要**：${escapeCardMd(safeSummary)}`] : []),
            '',
            webHint,
        ].join('\n'),
        buttons: [
            { action: 'approve', label: '确认公开', primary: true },
            { action: 'reject', label: '保持仅本人' },
        ],
        meta: {
            resourceId: input.resourceId,
            resourceName: safeName,
            ...(safeVersion ? { versionLabel: safeVersion } : {}),
            ...(cleanRev ? { editRevision: cleanRev } : {}),
        },
        ttlMs: 7 * 24 * 60 * 60 * 1000,
    };
}
