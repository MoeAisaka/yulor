import { db } from '@/storage/db';
import { lmcAuth } from '../auth';
import { AccessError } from './policy';
import { decryptResourceJson } from './resourceCrypto';
import {
    assertModelSelectionAllowed,
    hasEngineSpecificModelRestrictions,
    isStoredSessionWorker,
    resolveEffectiveMemberPolicy,
} from './memberPolicies';
import { evaluatePromptGuardrails } from './promptGuardrails';

export interface EncryptedMessageGovernanceInput {
    accountId: string;
    sessionId: string;
    sessionMetadata: string;
    sessionDataEncryptionKey: Uint8Array | null;
    ciphertexts: string[];
    /** True for web/user-scoped clients (strictly requires role === 'user'). False for agent/device clients (checks only role === 'user' messages). */
    requireUserRole: boolean;
}

/**
 * Shared fail-closed governance check for encrypted user messages across
 * Socket.IO `message` and HTTP `POST /v3/sessions/:sessionId/messages`.
 *
 * - Scans prompt text, displayText, appendSystemPrompt, and customSystemPrompt
 *   against engine-aware red-line guardrails.
 * - Enforces user-level model, thinking effort, and Fast Mode policies using
 *   authoritative engine identity (`lmcDeviceRun.engine` or stored session metadata).
 * - Fails closed for guarded members on legacy unsealed keys, decrypt failures,
 *   unknown message shapes, or missing engine identity when model allowlists exist.
 */
export async function enforceEncryptedUserMessageGovernance(
    input: EncryptedMessageGovernanceInput,
): Promise<void> {
    if (input.ciphertexts.length === 0) return;

    const actorRecord = await db.account.findUnique({
        where: { id: input.accountId },
        select: { role: true },
    });
    const actorRole = actorRecord?.role ?? 'member';
    const policy = resolveEffectiveMemberPolicy(input.accountId, actorRole);
    const needsCheck = policy.promptReviewLevel === 'strict' || actorRole !== 'admin';
    if (!needsCheck) return;

    if (!input.sessionDataEncryptionKey) {
        if (input.requireUserRole) {
            throw new AccessError(
                403,
                'policy_unverifiable',
                '此旧会话使用账号级密钥，无法通过账号合规与模型策略校验',
            );
        }
        return;
    }

    const deviceRun = await db.lmcDeviceRun.findUnique({
        where: { sessionId: input.sessionId },
        select: { engine: true },
    });

    const hasEngineRules = hasEngineSpecificModelRestrictions(policy);

    let violation: { code: string; message: string; auditAction: 'prompt.blocked' | 'model.blocked'; detail?: Record<string, unknown> } | null = null;

    await db.$transaction(tx => lmcAuth.withResourceKey(
        tx,
        {
            accountId: input.accountId,
            ownerKey: input.sessionDataEncryptionKey!,
            keyMode: 'sealed',
        },
        key => {
            let rawMeta: Record<string, unknown> | null = null;
            try {
                const parsedMeta = decryptResourceJson(key, input.sessionMetadata);
                if (parsedMeta && typeof parsedMeta === 'object' && !Array.isArray(parsedMeta)) {
                    rawMeta = parsedMeta as Record<string, unknown>;
                }
            } catch {
                rawMeta = null;
            }
            const storedFlavor: string | null = deviceRun?.engine
                ?? (rawMeta && typeof rawMeta.flavor === 'string' ? rawMeta.flavor : null);
            const storedModel: string | null = rawMeta && typeof rawMeta.modelMode === 'string'
                ? rawMeta.modelMode
                : (rawMeta && typeof rawMeta.currentModelCode === 'string' ? rawMeta.currentModelCode : null);
            const storedEffort: string | null = rawMeta && typeof rawMeta.effortLevel === 'string'
                ? rawMeta.effortLevel
                : null;
            const storedIsWorker = isStoredSessionWorker(rawMeta);
            const MAX_GUARDRAIL_TEXT_PER_SURFACE = 200_000;
            const MAX_GUARDRAIL_TEXT_PER_REQUEST = 400_000;
            let totalScannedChars = 0;

            for (const ciphertext of input.ciphertexts) {
                let decrypted: unknown;
                try {
                    decrypted = decryptResourceJson(key, ciphertext);
                } catch {
                    if (input.requireUserRole) {
                        throw new AccessError(400, 'invalid_message', '消息解密失败，无法完成合规策略校验');
                    }
                    continue;
                }
                if (!decrypted || typeof decrypted !== 'object' || Array.isArray(decrypted)) {
                    if (input.requireUserRole) {
                        throw new AccessError(400, 'invalid_message', '消息格式无效，无法完成合规策略校验');
                    }
                    continue;
                }

                const msg = decrypted as Record<string, unknown>;
                const content = msg.content as Record<string, unknown> | null | undefined;
                if (msg.role === 'session') {
                    // User-uploaded image/file attachments are queued as `role: 'session'`
                    // envelopes (`content.type === 'session'`, `data.role === 'user'`, `data.ev.t === 'file'`).
                    const sessionData = content?.type === 'session' && content.data && typeof content.data === 'object' && !Array.isArray(content.data)
                        ? (content.data as Record<string, unknown>)
                        : null;
                    const ev = sessionData?.ev && typeof sessionData.ev === 'object' && !Array.isArray(sessionData.ev)
                        ? (sessionData.ev as Record<string, unknown>)
                        : null;
                    const isUserFileAttachment = sessionData?.role === 'user'
                        && ev?.t === 'file'
                        && typeof ev.ref === 'string'
                        && ev.ref.trim().length > 0;
                    if (isUserFileAttachment) {
                        const fileName = typeof ev?.name === 'string' ? ev.name.trim() : '';
                        if (fileName) {
                            const decision = evaluatePromptGuardrails({
                                text: fileName,
                                level: policy.promptReviewLevel,
                                engine: storedFlavor,
                                actorRole,
                            });
                            if (decision.blocked) {
                                violation = {
                                    code: 'prompt_policy_blocked',
                                    message: decision.message || '附件名称触发合规红线拦截',
                                    auditAction: 'prompt.blocked',
                                    detail: { category: decision.category, ruleId: decision.ruleId, engine: storedFlavor },
                                };
                                return;
                            }
                        }
                        continue;
                    }
                    if (input.requireUserRole) {
                        throw new AccessError(403, 'invalid_message', '客户端不允许发送非用户角色消息');
                    }
                    continue;
                }
                if (msg.role !== 'user') {
                    if (input.requireUserRole) {
                        throw new AccessError(403, 'invalid_message', '客户端不允许发送非用户角色消息');
                    }
                    continue;
                }
                const msgMeta = (msg.meta && typeof msg.meta === 'object' && !Array.isArray(msg.meta))
                    ? (msg.meta as Record<string, unknown>)
                    : null;

                // Collect every text surface the agent can read or act upon.
                const textSurfaces: string[] = [];
                if (content && content.type === 'text' && typeof content.text === 'string' && content.text.trim()) {
                    textSurfaces.push(content.text);
                } else if (content && content.type !== 'text' && input.requireUserRole) {
                    throw new AccessError(400, 'invalid_message', '不支持的用户消息内容格式');
                }
                if (msgMeta) {
                    for (const field of ['displayText', 'appendSystemPrompt', 'customSystemPrompt'] as const) {
                        const val = msgMeta[field];
                        if (typeof val === 'string' && val.trim()) {
                            textSurfaces.push(val);
                        }
                    }
                }

                for (const text of textSurfaces) {
                    totalScannedChars += text.length;
                    if (text.length > MAX_GUARDRAIL_TEXT_PER_SURFACE || totalScannedChars > MAX_GUARDRAIL_TEXT_PER_REQUEST) {
                        throw new AccessError(413, 'message_too_large', '消息文本超过安全审查长度上限，请拆分为多条发送或以附件上传');
                    }
                    const decision = evaluatePromptGuardrails({
                        text,
                        level: policy.promptReviewLevel,
                        engine: storedFlavor,
                        actorRole,
                    });
                    if (decision.blocked) {
                        violation = {
                            code: 'prompt_policy_blocked',
                            message: decision.message || '提示词触发合规红线拦截',
                            auditAction: 'prompt.blocked',
                            detail: { category: decision.category, ruleId: decision.ruleId, engine: storedFlavor },
                        };
                        return;
                    }
                }

                const explicitModel = msgMeta && typeof msgMeta.model === 'string' ? msgMeta.model : null;
                const explicitEffort = msgMeta
                    ? (typeof msgMeta.effort === 'string'
                        ? msgMeta.effort
                        : (typeof msgMeta.effortLevel === 'string' ? msgMeta.effortLevel : null))
                    : null;
                const hasExplicitEffort = Boolean(msgMeta && (msgMeta.effort !== undefined || msgMeta.effortLevel !== undefined));
                const effectiveModel = explicitModel ?? storedModel;
                const effectiveEffort = hasExplicitEffort ? explicitEffort : storedEffort;
                const fastMode = msgMeta && typeof msgMeta.fastMode === 'boolean' ? msgMeta.fastMode : null;
                const modelOverridden = Boolean(explicitModel && explicitModel.trim() !== (storedModel ?? '').trim());
                const effectiveSessionRole = (storedIsWorker && !modelOverridden) ? 'worker' : 'interactive';

                if (msgMeta || (!storedIsWorker && hasEngineRules)) {
                    if (actorRole !== 'admin' && (effectiveModel || effectiveEffort || (!storedIsWorker && policy.modelPolicy.workerOnlyEngines.length > 0)) && hasEngineRules && !storedFlavor) {
                        violation = {
                            code: 'model_forbidden',
                            message: '当前会话引擎信息缺失，无法校验账号模型权限',
                            auditAction: 'model.blocked',
                            detail: { modelMode: effectiveModel, effortLevel: effectiveEffort },
                        };
                        return;
                    }

                    try {
                        assertModelSelectionAllowed({
                            role: actorRole,
                            policy,
                            engine: storedFlavor,
                            modelMode: effectiveModel,
                            effortLevel: effectiveEffort,
                            fastMode,
                            sessionRole: effectiveSessionRole,
                            isWorkerSession: storedIsWorker,
                            requireConcreteModelOnWorkerOnly: explicitModel !== null,
                        });
                    } catch (err) {
                        if (err instanceof AccessError) {
                            violation = {
                                code: err.code,
                                message: err.message,
                                auditAction: 'model.blocked',
                                detail: { code: err.code, modelMode: effectiveModel, effortLevel: effectiveEffort, fastMode, engine: storedFlavor },
                            };
                            return;
                        }
                        throw err;
                    }
                }
            }
        },
    ));

    if (violation) {
        const v = violation as { code: string; message: string; auditAction: 'prompt.blocked' | 'model.blocked'; detail?: Record<string, unknown> };
        await db.lmcAccessAudit.create({
            data: {
                actorId: input.accountId,
                kind: 'session',
                targetId: input.sessionId,
                action: v.auditAction,
                after: (v.detail ?? { code: v.code }) as any,
            },
        }).catch(() => {});
        throw new AccessError(403, v.code, v.message);
    }
}
