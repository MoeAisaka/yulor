/**
 * Copy for migrating a shared-device session to another authorized peer node.
 * English is the default; any Chinese UI language (Simplified or Traditional
 * share the wording here) gets the Chinese variant.
 */
import { isChineseLanguage } from '@/text';

export type SharedMigrationErrorCode =
    | 'session_busy'
    | 'no_migration_target'
    | 'target_unavailable'
    | 'target_egress_unavailable'
    | 'already_on_target'
    | 'session_owner_required'
    | 'session_draining';

export interface SharedMigrationCopy {
    intro: (machine: string) => string;
    engineFixed: (engine: string) => string;
    autoTitle: string;
    autoSubtitle: (eligible: number) => string;
    autoUnavailable: string;
    statusOnline: string;
    statusOffline: string;
    statusCluster: string;
    egressDegraded: string;
    egressBlocked: string;
    egressUnknown: string;
    disabled: {
        offline: string;
        'engine-forbidden': string;
        'cli-unavailable': string;
        'egress-unavailable': string;
    };
    stageMigrating: string;
    success: (machine: string) => string;
    successNative: (machine: string) => string;
    errors: Record<SharedMigrationErrorCode, string> & {
        generic: string;
        unsupported: string;
    };
}

const EN: SharedMigrationCopy = {
    intro: (machine) => `This session runs on the shared device "${machine}". Move it to another device you are authorized to use; the conversation history stays intact.`,
    engineFixed: (engine) => `Engine stays ${engine} on shared devices`,
    autoTitle: 'Auto-select best healthy node',
    autoSubtitle: (eligible) => eligible === 1 ? '1 eligible device' : `${eligible} eligible devices`,
    autoUnavailable: 'No eligible device is available right now',
    statusOnline: 'Online',
    statusOffline: 'Offline',
    statusCluster: 'Cluster',
    egressDegraded: 'Network degraded',
    egressBlocked: 'Network blocked',
    egressUnknown: 'Network unchecked',
    disabled: {
        offline: 'Offline',
        'engine-forbidden': 'Not authorized for this engine',
        'cli-unavailable': 'Engine CLI is not installed',
        'egress-unavailable': 'Engine network unreachable',
    },
    stageMigrating: 'Moving the session to the new device…',
    success: (machine) => `Session moved to ${machine}`,
    successNative: (machine) => `Session moved to ${machine} with full context`,
    errors: {
        session_busy: 'The session is still working. Try again once the current turn finishes.',
        no_migration_target: 'No healthy device is available to take this session.',
        target_unavailable: 'The chosen device is not available. Pick another one.',
        target_egress_unavailable: 'The chosen device cannot reach the engine network right now. Pick another one.',
        already_on_target: 'The session is already on that device.',
        session_owner_required: 'Only the session owner or an administrator can move this session.',
        session_draining: 'The session is already being moved. Wait a moment and refresh.',
        generic: 'Failed to move the session. Try again.',
        unsupported: 'This session cannot be moved to another device.',
    },
};

const ZH: SharedMigrationCopy = {
    intro: (machine) => `此会话正运行在共享设备「${machine}」上。可迁移到你有权使用的其他设备，对话历史完整保留。`,
    engineFixed: (engine) => `共享设备上引擎保持为 ${engine}`,
    autoTitle: '自动选择最优健康节点',
    autoSubtitle: (eligible) => `${eligible} 台设备可用`,
    autoUnavailable: '当前没有可用的设备',
    statusOnline: '在线',
    statusOffline: '离线',
    statusCluster: '集群',
    egressDegraded: '网络不稳定',
    egressBlocked: '网络受限',
    egressUnknown: '网络未检测',
    disabled: {
        offline: '离线',
        'engine-forbidden': '无此引擎使用权限',
        'cli-unavailable': '未安装该引擎 CLI',
        'egress-unavailable': '引擎网络不可达',
    },
    stageMigrating: '正在把会话迁移到新设备…',
    success: (machine) => `会话已迁移到 ${machine}`,
    successNative: (machine) => `会话已迁移到 ${machine}，上下文完整保留`,
    errors: {
        session_busy: '会话仍在处理中，请等当前回合结束后再试。',
        no_migration_target: '暂无健康的设备可接管此会话。',
        target_unavailable: '所选设备当前不可用，请换一台。',
        target_egress_unavailable: '所选设备当前无法连通引擎网络，请换一台。',
        already_on_target: '会话已经在该设备上。',
        session_owner_required: '只有会话所有者或管理员可以迁移此会话。',
        session_draining: '会话正在迁移中，请稍候刷新。',
        generic: '迁移会话失败，请重试。',
        unsupported: '此会话不支持迁移到其他设备。',
    },
};

export function getSharedMigrationCopy(chinese: boolean = isChineseLanguage()): SharedMigrationCopy {
    return chinese ? ZH : EN;
}

const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set<SharedMigrationErrorCode>([
    'session_busy',
    'no_migration_target',
    'target_unavailable',
    'target_egress_unavailable',
    'already_on_target',
    'session_owner_required',
    'session_draining',
]);

export function isSharedMigrationErrorCode(code: unknown): code is SharedMigrationErrorCode {
    return typeof code === 'string' && KNOWN_ERROR_CODES.has(code);
}

export function sharedMigrationErrorMessage(code: unknown, chinese?: boolean): string {
    const copy = getSharedMigrationCopy(chinese);
    return isSharedMigrationErrorCode(code) ? copy.errors[code] : copy.errors.generic;
}
