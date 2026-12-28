import { sync } from './sync';
import { getServerUrl } from './serverConfig';
import { t } from '@/text';
import { translateLmcServerMessage } from '@/utils/lmc/serverErrorText';
import type { OnboardingMachineAction, SharedMachineEngine } from '@/utils/lmc/machineEngineGrants';

export type PromptReviewLevel = 'strict' | 'none';
export type EffortLevelName = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
export type PolicyEngine = 'claude' | 'codex' | 'agy';
export type ModelEffortPolicyMap = Partial<Record<PolicyEngine, Record<string, EffortLevelName[]>>>;
export type MemberModelPolicy = {
    allowedModels?: Partial<Record<PolicyEngine, string[]>>;
    allowedEffortLevels?: EffortLevelName[];
    /** Optional ceiling for delegated workers; interactive sessions retain their own policy. */
    workerMaxEffort?: Extract<EffortLevelName, 'low' | 'medium' | 'high'> | null;
    modelEffortLevels?: ModelEffortPolicyMap;
    allowFastMode?: boolean;
    /** Move to a newer version of the same model family by itself (default true). Only `false` is sent. */
    autoUpgradeModels?: boolean;
    /** Engines only delegated Worker sessions may run; interactive sessions cannot pick them. */
    workerOnlyEngines?: PolicyEngine[];
    /** Models only delegated Worker sessions may run, per engine. */
    workerOnlyModels?: Partial<Record<PolicyEngine, string[]>>;
};
/** How sessions spread over a member's primary and extra compute pools. */
export type ClusterMultiPoolMode = 'primary_first' | 'best_fit';
/** Access to the dynamic compute cluster; omitted by the server means disabled. */
export type MemberClusterAccess = {
    enabled: boolean;
    engines: PolicyEngine[];
    /** Explicit primary-pool override; null or omitted inherits the pool bound to the member's department. */
    poolId?: string | null;
    /** Pools an administrator granted on top of the primary one. Servers before multi-pool reject the field. */
    extraPoolIds?: string[] | null;
    /** Member-level routing mode; null or omitted follows the cluster default. */
    multiPoolMode?: ClusterMultiPoolMode | null;
};
/** Which DingTalk robots a member may use; both default to off for non-administrators. */
export type MemberDingtalkBotAccess = {
    companyBot: boolean;
    personalBot: boolean;
};
/** A member's effective DingTalk department, synced or set by an administrator. */
export type AccountDepartmentInfo = {
    primaryDeptId: string;
    topDeptId: string;
    topDeptName: string;
    leafDeptId: string;
    leafDeptName: string;
    deptPath: string;
    /** Leaf to top, without the organization root. */
    ancestorIds: string[];
    overridden?: boolean;
};
export type EffectiveMemberPolicy = {
    promptReviewLevel: PromptReviewLevel;
    modelPolicy: {
        allowedModels: Partial<Record<PolicyEngine, string[]>>;
        allowedEffortLevels: EffortLevelName[];
        workerMaxEffort?: Extract<EffortLevelName, 'low' | 'medium' | 'high'> | null;
        modelEffortLevels?: ModelEffortPolicyMap;
        allowFastMode: boolean;
        /** Older servers omit it; a missing value means on. */
        autoUpgradeModels?: boolean;
        /** Older servers omit both worker-only fields; `normalizeEffectiveMemberPolicy` fills them in. */
        workerOnlyEngines: PolicyEngine[];
        workerOnlyModels: Partial<Record<PolicyEngine, string[]>>;
    };
    clusterAccess?: MemberClusterAccess;
    /** Older servers omit it; treat a missing value as both robots off. */
    dingtalkBotAccess?: MemberDingtalkBotAccess;
    /** Admin-granted Executive Briefing Room landing & shelf (default false). */
    executiveBriefing?: boolean;
    /** Runs one module without being an administrator. Off by default; older servers omit both. */
    briefingsAdmin?: boolean;
    resourceHubAdmin?: boolean;
    /** Older servers omit it; a missing value means on. */
    teamLiaisonEnabled?: boolean;
    departmentOverrideId?: string | null;
    /** Role Profile the member is bound to. Absent on older servers. */
    roleProfileId?: string | null;
    updatedAt: number | null;
    updatedBy: string | null;
};
export type MemberGovernancePolicyPatch = {
    promptReviewLevel?: PromptReviewLevel;
    modelPolicy?: MemberModelPolicy;
    clusterAccess?: MemberClusterAccess;
    dingtalkBotAccess?: Partial<MemberDingtalkBotAccess>;
    executiveBriefing?: boolean;
    briefingsAdmin?: boolean;
    resourceHubAdmin?: boolean;
    teamLiaison?: { enabled?: boolean };
    /** Omit to keep the binding; null removes it. */
    roleProfileId?: string | null;
};
export type AccountRole = 'admin' | 'executive' | 'co_admin' | 'member';
export type MachineRevocationDrainSummary = {
    drained: number;
    deferredBusy: number;
    stranded: number;
    stoppedRunners: number;
    targetMachineIds: string[];
};
export type MemberPolicyResponse = {
    accountId: string;
    role: AccountRole;
    policy: EffectiveMemberPolicy;
    drainSummary?: MachineRevocationDrainSummary;
};
export type MemberMachineGrantsResponse = {
    accountId: string;
    grants: OnboardingMachineGrantPreset[];
    drainSummary?: MachineRevocationDrainSummary;
};
export type AccountYulorTier = {
    tier: 'basic' | 'plus' | 'pro';
    boundDeviceCount: number;
    companionDeviceCount: number;
    outdatedCompanionCount: number;
};
export type LmcAccount = {
    id: string;
    username: string | null;
    adminNote?: string | null;
    role: AccountRole;
    enabled: boolean;
    accessVersion: number;
    effectivePolicy?: EffectiveMemberPolicy;
    yulorTier?: AccountYulorTier;
    /** Self-onboarded (DingTalk scan) and still waiting for an administrator. Never true for admins. */
    approvalPending?: boolean;
    approvalRequestedAt?: number | null;
    /** Display name from the identity provider (SSO sign-in); `null` / absent for password accounts. */
    displayName?: string | null;
    /** Effective DingTalk department; null when unassigned, absent on older servers. */
    department?: AccountDepartmentInfo | null;
    /** Primary compute pool. Absent for administrators (unrestricted) and on older servers. */
    effectiveClusterPoolId?: string;
    /** Every pool the member may run in, primary first. */
    effectiveClusterPoolIds?: string[];
    /** Granted pools besides the primary one; absent when there are none. */
    extraClusterPoolIds?: string[];
    effectiveMultiPoolMode?: ClusterMultiPoolMode;
};
export type AccountCapabilities = { account: LmcAccount; capabilities: { version: number; fileSharing: boolean; sessionSharing: boolean; sharedExecution: boolean; deviceSharing?: boolean; modelIdentity?: 'device'; dingtalkLogin?: true; dingtalkForward?: true; oidcLogin?: true; teamLiaison?: true; resourceHub?: true; nativeResourceHub?: true; composerPredictionLlm?: true } };
export type OnboardingMachineGrantPreset = { machineId: string; actions: OnboardingMachineAction[] };
export type OnboardingPreset = {
    machines: OnboardingMachineGrantPreset[];
    extensions: string[];
    policy?: MemberGovernancePolicyPatch;
};
export type OnboardingExtensionOption = { id: string; title: string };
export type OnboardingDefaultsResponse = { preset: OnboardingPreset; availableExtensions: OnboardingExtensionOption[] };
export type AccountInvitation = { id: string; createdById: string; expiresAt: string; consumedAt: string | null; revokedAt: string | null; token?: string; preset?: OnboardingPreset };
export type SharingPolicy = { kind: string; resourceId: string; ownerAccountId: string; version: number; adminManaged: boolean; grants: Array<{ accountId: string; actions: string[] }>; canManage: boolean; sharingSupported: boolean; unavailableReason: string | null };
export type ShareableResourceSummary = {
    id: string;
    kind: string;
    createdAt: string;
    updatedAt?: string;
    active?: boolean;
    size: number | null;
    adminManaged?: boolean;
    grants?: Array<{ accountId: string; actions: string[] }>;
};
function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
    if (!headers) return {};
    if (headers instanceof Headers) return Object.fromEntries(headers.entries());
    if (Array.isArray(headers)) return Object.fromEntries(headers);
    return { ...headers };
}

/** Opaque per-(server, signed-in token) key for isolating client-side in-memory SWR caches. */
export function getAccountRequestScopeKey(): string | null {
    const credentials = sync.getCredentials();
    if (!credentials?.token) return null;
    return `${getServerUrl()}|${credentials.token}`;
}

export async function accountRequest<T>(path: string, options?: RequestInit): Promise<T> {
    const credentials = sync.getCredentials();
    if (!credentials) throw new Error(t('lmc.sharing.signInRequired'));
    const callerHeaders = normalizeHeaders(options?.headers);
    const hasContentType = Object.keys(callerHeaders).some((k) => k.toLowerCase() === 'content-type');
    const headers: Record<string, string> = {
        ...(options?.body !== undefined && !hasContentType ? { 'Content-Type': 'application/json' } : {}),
        ...callerHeaders,
        Authorization: 'Bearer ' + credentials.token,
    };
    const response = await fetch(getServerUrl() + path, {
        ...options,
        cache: 'no-store',
        headers,
        signal: options?.signal ?? AbortSignal.timeout(15_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(
        new Error(translateLmcServerMessage(body.error, body.code) || t('lmc.sharing.actionFailed')),
        {
            status: response.status,
            code: body.code,
            rawError: typeof body.error === 'string' ? body.error : undefined,
            concurrency: body.concurrency && typeof body.concurrency === 'object' ? body.concurrency : undefined,
        },
    );
    return body as T;
}
export type AccountDirectoryItem = {
    id: string;
    username: string | null;
    displayName?: string | null;
    avatarUrl?: string | null;
    adminNote?: string | null;
    /** Present (true) only for admin callers while the member awaits approval. */
    approvalPending?: boolean;
    approvalRequestedAt?: number | null;
};
export const accountMe = () => accountRequest<AccountCapabilities>('/v1/lmc/accounts/me');
export const accountList = () => accountRequest<{ accounts: LmcAccount[] }>('/v1/lmc/accounts');
export const accountDirectory = () => accountRequest<{ accounts: AccountDirectoryItem[] }>('/v1/lmc/accounts/directory');
export const accountUpdate = (account: LmcAccount, patch: Pick<LmcAccount, 'role' | 'enabled'>) => accountRequest('/v1/lmc/accounts/' + encodeURIComponent(account.id), { method: 'PATCH', body: JSON.stringify({ ...patch, version: account.accessVersion }) });
export const putMemberNote = async (accountId: string, note: string | null) => {
    const result = await accountRequest<{ accountId: string; adminNote: string | null }>(
        '/v1/lmc/accounts/' + encodeURIComponent(accountId) + '/note',
        { method: 'PUT', body: JSON.stringify({ note }) },
    );
    void import('./adminSharingOverview').then((m) => m.invalidateAdminSharingOverview()).catch(() => {});
    return result;
};
const refreshAccountViews = () => {
    void import('./adminSharingOverview')
        .then((m) => { m.invalidateAdminSharingOverview(); })
        .catch(() => {});
};
/** Any signed-in member may rename themselves (2..64 Unicode characters); the server answers 409 when it is taken. */
export const updateMyUsername = async (username: string) => {
    const result = await accountRequest<{ account: LmcAccount }>('/v1/lmc/accounts/me/username', {
        method: 'PATCH',
        body: JSON.stringify({ username }),
    });
    refreshAccountViews();
    return result;
};
/** Admin rename: keeps the account id and DingTalk binding, only the sign-in name changes. */
export const updateMemberUsername = async (accountId: string, username: string) => {
    const result = await accountRequest<{ account: LmcAccount }>('/v1/lmc/accounts/' + encodeURIComponent(accountId) + '/username', {
        method: 'PATCH',
        body: JSON.stringify({ username }),
    });
    refreshAccountViews();
    return result;
};
export type ApproveMemberRequest = {
    useDefaultPreset?: boolean;
    /** Start from a Role Profile and bind the member to it. */
    roleProfileId?: string;
    grants?: OnboardingMachineGrantPreset[];
    policy?: MemberGovernancePolicyPatch;
    extensions?: string[];
    adminNote?: string | null;
};
export type ApproveMemberResponse = {
    accountId: string;
    approvalPending: false;
    machines: number;
    extensions: number;
    policyApplied: boolean;
};
export const approveMemberAccount = async (accountId: string, request: ApproveMemberRequest) => {
    const result = await accountRequest<ApproveMemberResponse>(
        '/v1/lmc/accounts/' + encodeURIComponent(accountId) + '/approve',
        { method: 'POST', body: JSON.stringify(request) },
    );
    void import('./adminSharingOverview').then((m) => m.invalidateAdminSharingOverview()).catch(() => {});
    return result;
};
export const getMemberPolicy = (accountId: string) =>
    accountRequest<MemberPolicyResponse>('/v1/lmc/accounts/' + encodeURIComponent(accountId) + '/policy');
export const putMemberPolicy = async (accountId: string, patch: MemberGovernancePolicyPatch) => {
    const result = await accountRequest<MemberPolicyResponse>(
        '/v1/lmc/accounts/' + encodeURIComponent(accountId) + '/policy',
        { method: 'PUT', signal: AbortSignal.timeout(30_000), body: JSON.stringify(patch) },
    );
    void import('./adminSharingOverview').then((m) => m.invalidateAdminSharingOverview()).catch(() => {});
    return result;
};
/** Admin only: sets (or, with null, clears) a manual department for one member. */
export const putMemberDepartment = async (accountId: string, deptId: string | null) => {
    const result = await accountRequest<{ department: AccountDepartmentInfo | null }>(
        '/v1/lmc/access/members/' + encodeURIComponent(accountId) + '/department',
        { method: 'PUT', body: JSON.stringify({ deptId }) },
    );
    void import('./adminSharingOverview').then((m) => m.invalidateAdminSharingOverview()).catch(() => {});
    return result;
};
export const getMemberMachineGrants = (accountId: string) =>
    accountRequest<MemberMachineGrantsResponse>('/v1/lmc/accounts/' + encodeURIComponent(accountId) + '/machine-grants');
export const putMemberMachineGrants = async (accountId: string, grants: OnboardingMachineGrantPreset[]) => {
    const result = await accountRequest<MemberMachineGrantsResponse>(
        '/v1/lmc/accounts/' + encodeURIComponent(accountId) + '/machine-grants',
        { method: 'PUT', signal: AbortSignal.timeout(30_000), body: JSON.stringify({ grants }) },
    );
    void import('./adminSharingOverview').then((m) => m.invalidateAdminSharingOverview()).catch(() => {});
    return result;
};
export type MemberMachineMigrationRequest = {
    sourceMachineId: string;
    targetMachineId: string;
    includeSsh?: boolean;
    includeWorkspace?: boolean;
    includeSessions?: boolean;
    revokeSourceMachine?: boolean;
};
export type MemberMachineMigrationResult = {
    ok: true;
    accountId: string;
    sourceMachineId: string;
    targetMachineId: string;
    grantedActions: string[];
    revokedSource: boolean;
    reboundSessions: number;
    imported: {
        sshKeyImported?: boolean;
        sshDevicesCount?: number;
        agyFiles?: number;
        claudeFiles?: number;
        codexFiles?: number;
        workspaceFiles?: number;
        skippedExisting?: number;
    };
    warnings: string[];
};
export const migrateMemberMachine = async (
    accountId: string,
    payload: MemberMachineMigrationRequest,
) => {
    const result = await accountRequest<MemberMachineMigrationResult>(
        '/v1/lmc/accounts/' + encodeURIComponent(accountId) + '/migrate-machine',
        {
            method: 'POST',
            signal: AbortSignal.timeout(180_000),
            body: JSON.stringify(payload),
        },
    );
    void import('./adminSharingOverview').then((m) => m.invalidateAdminSharingOverview()).catch(() => {});
    return result;
};
export const getSharing = (kind: string, id: string) => accountRequest<SharingPolicy>('/v1/lmc/sharing/' + kind + '/' + encodeURIComponent(id));
export const putSharing = async (policy: SharingPolicy) => {
    const result = await accountRequest<{ version: number; drainSummary?: MachineRevocationDrainSummary }>(
        '/v1/lmc/sharing/' + policy.kind + '/' + encodeURIComponent(policy.resourceId),
        {
            method: 'PUT',
            signal: AbortSignal.timeout(policy.kind === 'machine' ? 30_000 : 15_000),
            body: JSON.stringify({ version: policy.version, adminManaged: policy.adminManaged, grants: policy.grants }),
        },
    );
    void import('./adminSharingOverview').then((m) => m.invalidateAdminSharingOverview()).catch(() => {});
    return result;
};
export const listManagedResources = (ownerId?: string) =>
    accountRequest<{ resources: ShareableResourceSummary[] }>(
        '/v1/lmc/sharing/resources' + (ownerId ? '?ownerId=' + encodeURIComponent(ownerId) : ''),
    );
export const getOnboardingDefaults = () => accountRequest<OnboardingDefaultsResponse>('/v1/lmc/onboarding/defaults');
export const putOnboardingDefaults = (preset: OnboardingPreset) =>
    accountRequest<OnboardingDefaultsResponse>('/v1/lmc/onboarding/defaults', {
        method: 'PUT',
        body: JSON.stringify({ preset }),
    });
export type RoleProfileTone = 'accent' | 'success' | 'warning' | 'danger' | 'neutral';
export type RoleProfilePolicy = Pick<MemberGovernancePolicyPatch, 'promptReviewLevel' | 'modelPolicy' | 'clusterAccess' | 'dingtalkBotAccess'>;
/** A reusable permission template that members can be bound to. */
export type RoleProfile = {
    id: string;
    name: string;
    description?: string;
    tone?: RoleProfileTone;
    policy: RoleProfilePolicy;
    machines: OnboardingMachineGrantPreset[];
    /** Applying the profile replaces the member's machine grants with `machines`. */
    syncMachines: boolean;
    extensions: string[];
    /** DingTalk departments this role applies to; omitted by servers without department binding. */
    departmentIds?: string[];
    createdAt: number;
    updatedAt: number;
    memberCount: number;
    memberIds: string[];
};
export type RoleProfilesResponse = { profiles: RoleProfile[]; availableExtensions: OnboardingExtensionOption[] };
export type RoleProfileInput = {
    name: string;
    description?: string | null;
    tone?: RoleProfileTone;
    policy?: RoleProfilePolicy;
    machines?: OnboardingMachineGrantPreset[];
    syncMachines?: boolean;
    extensions?: string[];
    /** Sent only when changed: older servers reject unknown fields. */
    departmentIds?: string[];
    /** Update only: push the saved profile to every member bound to it. */
    syncAssignedMembers?: boolean;
};
export type RoleProfileApplyResult = {
    profileId: string;
    appliedAccountIds: string[];
    skippedAdminIds: string[];
    missingAccountIds: string[];
    drainSummary?: MachineRevocationDrainSummary;
};
const ROLE_PROFILES_PATH = '/v1/lmc/access/role-profiles';
const roleProfilePath = (profileId: string) => ROLE_PROFILES_PATH + '/' + encodeURIComponent(profileId);
/** Applying walks member by member and may drain sessions, so it gets much longer than a read. */
const ROLE_PROFILE_WRITE_TIMEOUT_MS = 120_000;
const afterRoleProfileWrite = <T>(result: T): T => {
    void import('./adminSharingOverview').then((m) => m.invalidateAdminSharingOverview()).catch(() => {});
    return result;
};
/** Null when the server has no Role Profiles. */
export const listRoleProfiles = async (): Promise<RoleProfilesResponse | null> => {
    try {
        const result = await accountRequest<Partial<RoleProfilesResponse>>(ROLE_PROFILES_PATH);
        if (!Array.isArray(result.profiles)) return null;
        return { profiles: result.profiles, availableExtensions: result.availableExtensions ?? [] };
    } catch (error) {
        if ((error as { status?: number }).status === 404) return null;
        throw error;
    }
};
export const createRoleProfile = (input: RoleProfileInput) =>
    accountRequest<{ profile: RoleProfile }>(ROLE_PROFILES_PATH, { method: 'POST', body: JSON.stringify(input) });
export const createRoleProfileFromMember = async (
    accountId: string,
    input: { name: string; description?: string | null; tone?: RoleProfileTone; syncMachines?: boolean; bindSourceMember?: boolean },
) => afterRoleProfileWrite(await accountRequest<{ profile: RoleProfile; boundSourceMember: boolean }>(
    ROLE_PROFILES_PATH + '/from-member/' + encodeURIComponent(accountId),
    { method: 'POST', body: JSON.stringify(input) },
));
export const updateRoleProfile = async (profileId: string, input: RoleProfileInput) =>
    afterRoleProfileWrite(await accountRequest<{ profile: RoleProfile; syncResult?: RoleProfileApplyResult }>(
        roleProfilePath(profileId),
        { method: 'PUT', signal: AbortSignal.timeout(ROLE_PROFILE_WRITE_TIMEOUT_MS), body: JSON.stringify(input) },
    ));
export const deleteRoleProfile = async (profileId: string) =>
    afterRoleProfileWrite(await accountRequest<{ deleted: true; unboundMembers: number }>(roleProfilePath(profileId), { method: 'DELETE' }));
export const applyRoleProfile = async (profileId: string, accountIds: string[]) =>
    afterRoleProfileWrite(await accountRequest<RoleProfileApplyResult>(
        roleProfilePath(profileId) + '/apply',
        { method: 'POST', signal: AbortSignal.timeout(ROLE_PROFILE_WRITE_TIMEOUT_MS), body: JSON.stringify({ accountIds }) },
    ));
export const syncRoleProfileMembers = async (profileId: string) =>
    afterRoleProfileWrite(await accountRequest<RoleProfileApplyResult>(
        roleProfilePath(profileId) + '/sync',
        { method: 'POST', signal: AbortSignal.timeout(ROLE_PROFILE_WRITE_TIMEOUT_MS) },
    ));
export type MachineDeviceRole = 'personal' | 'work' | 'shared';
export type SharedMachineSummary = {
    id: string;
    name: string;
    host?: string;
    displayName?: string;
    platform: string;
    deviceRole?: MachineDeviceRole;
    active: boolean;
    lastActiveAt?: number;
    canExecute: boolean;
    allowedEngines?: SharedMachineEngine[];
    /** Per-account cap; the whole-machine cap is sent to administrators only. */
    concurrencyLimits?: { accountLimit: number; machineTotalLimit?: number };
    agentVersion?: string;
    cliAvailability?: {
        agy?: boolean;
        codex?: boolean;
        claude?: boolean;
        detectedAt?: number;
    };
    modelCatalogs?: unknown;
    resources?: {
        sampledAt: number;
        memory: { totalBytes: number; availableBytes: number };
        sessions: Record<string, { rssBytes: number; processes: number }>;
    };
    clusterMode?: 'pinned' | 'cluster';
    /** Why the caller can see this machine: a pinned grant, the cluster, or both. */
    accessSource?: 'grant' | 'cluster' | 'both';
    /** Per-engine outbound network health, reported for the engines the caller may use on an active machine. */
    egressStatus?: Partial<Record<SharedMachineEngine, SharedMachineEgressStatus>>;
};
export type SharedMachineEgressStatus = 'ok' | 'degraded' | 'unreachable' | 'region_restricted' | 'unknown';
export type SharedMachinesClusterSummary = {
    enabled: boolean;
    allowedEngines: SharedMachineEngine[];
    onlineNodeCount: number;
    totalNodeCount: number;
    availableEngines: SharedMachineEngine[];
    modelCatalogs?: Partial<Record<SharedMachineEngine, unknown>>;
};
export type SharedProjectEntry = { name: string; path: string; isDefault?: boolean };
export type LanSshDeviceOs = 'windows' | 'macos' | 'linux';
export type LanCompanionSecurityPreset = 'strict' | 'unrestricted' | 'readonly' | 'custom';
export type LanCompanionExecMode = 'shell' | 'argv-allowlist';
export type LanCompanionSecurityPolicy = {
    preset: LanCompanionSecurityPreset;
    allowExec: boolean;
    /** Execution engine: 'shell' (default, full pipes/scripts with anti-obfuscation guard) or 'argv-allowlist' (shell-free direct binary allowlist). */
    execMode?: LanCompanionExecMode;
    /** Extra executable names allowed in 'argv-allowlist' mode (up to 32). */
    allowedExecBinaries?: string[];
    blockDangerousCommands: boolean;
    allowFsWrite: boolean;
    allowDesktop: boolean;
    allowClipboard: boolean;
    allowBrowser: boolean;
    /** Show a click-through non-activating highlight border around the target window during background desktop actions. */
    showVisualOverlay?: boolean;
    auditLog: boolean;
    allowedRoots: string[];
    customDenyPatterns: string[];
    customAllowPatterns: string[];
    /** Localhost (127.0.0.1) ports reachable over the SSH tunnel; up to 16 integers in 1024..65535. Empty = blocked. */
    allowedLocalPorts: number[];
    /** Frequently used project directories remembered for new sessions; up to 8 unique paths. */
    defaultWorkspaces: string[];
};
export const DEFAULT_LAN_COMPANION_SECURITY_POLICY: LanCompanionSecurityPolicy = {
    preset: 'strict',
    allowExec: true,
    execMode: 'shell',
    allowedExecBinaries: [],
    blockDangerousCommands: true,
    allowFsWrite: true,
    allowDesktop: true,
    allowClipboard: true,
    allowBrowser: true,
    showVisualOverlay: true,
    auditLog: true,
    allowedRoots: [],
    customDenyPatterns: [],
    customAllowPatterns: [],
    allowedLocalPorts: [],
    defaultWorkspaces: [],
};
export type LanCompanionAuditEntry = {
    ts: string;
    endpoint: string;
    decision: 'allow' | 'blocked' | 'error';
    ruleId?: string;
    reason?: string;
    summary?: string;
    cwd?: string;
    exitCode?: number;
    durationMs?: number;
};
export type LanSshDeviceCompanionMeta = {
    installed: boolean;
    version: string;
    port: number;
    transport?: 'ssh_tunnel' | 'direct';
    installedAt: string;
    capabilities?: string[];
    desktopAvailable?: boolean;
    browserAvailable?: boolean;
    lastHealthAt?: string;
    lastHealthStatus?: 'online' | 'offline' | 'paused';
    policy?: LanCompanionSecurityPolicy;
    policyLocked?: boolean;
    auditLogPath?: string;
};
export type LanSshDeviceEntry = {
    alias: string;
    host: string;
    port: number;
    username: string;
    os: LanSshDeviceOs;
    verifiedAt: string;
    lastTestStatus: 'ok';
    companion?: LanSshDeviceCompanionMeta;
};
export type MachineLanSshStatus = {
    publicKey: string;
    fingerprint: string;
    keyGenerated: boolean;
    hostPlatform: string;
    hostName: string;
    sshConfigPath: string;
    devices: LanSshDeviceEntry[];
    portableVersion?: number;
    syncedHostIds?: string[];
};
export type PortableSshHostSummary = {
    id: string;
    label: string;
    platform: string;
    active: boolean;
    shared: boolean;
    deviceRole: MachineDeviceRole;
    portable: boolean;
    synced: boolean;
};
export type PortableSshProfile = {
    accountId: string;
    version: number;
    updatedAt: string;
    publicKey: string;
    fingerprint: string;
    devices: LanSshDeviceEntry[];
    syncedHostIds: string[];
};
/** Yulor Connect for one system, served by this server. */
export type LocalConnectAppAsset = {
    available: true;
    filename: string;
    path: string;
    url: string;
    size: number;
    sha256: string;
};
/** Null for a system whose package the administrator has not put on the server. */
export type LocalConnectAppsMap = Record<LanSshDeviceOs, LocalConnectAppAsset | null>;
export type PortableSshProfileResponse = {
    profile: PortableSshProfile | null;
    hosts: PortableSshHostSummary[];
    localWinOpenSshMsi?: {
        available: boolean;
        path: string;
        sha256: string;
        size?: number;
    };
    /** Portable Node.js runtime for Windows served from the LAN host (no external download or admin prompt). */
    localWinNodeZip?: {
        available: boolean;
        path: string;
        sha256: string;
        size: number;
    };
    /** Missing on servers without Yulor Connect. */
    connectApps?: LocalConnectAppsMap;
};
export type LanSshSetupTicketResponse = {
    token: string;
    expiresAt: number;
    scriptUrl: string;
    oneLiner: string;
    cmdOneLiner: string;
    localMsiAvailable: boolean;
    localMsiSha256: string | null;
    localMsiUrl: string | null;
    localNodeZipAvailable?: boolean;
    localNodeZipSha256?: string | null;
    localNodeZipUrl?: string | null;
    /** `XXXX-XXXX`, typed or pasted into Yulor Connect. Missing on servers without it. */
    pairingCode?: string;
    /** The code together with this server's address, as one link to copy. */
    pairingUri?: string;
    connectApps?: LocalConnectAppsMap;
};
export type LanSshSetupReport = {
    username: string;
    hostname?: string;
    ips: string[];
    os: LanSshDeviceOs;
    reportedAt: number;
};
export type LanSshSetupTicketStatusResponse = {
    status: 'pending' | 'reported' | 'expired';
    report?: LanSshSetupReport;
};
export type MachineLanSshTestResponse = {
    ok: boolean;
    device?: LanSshDeviceEntry;
    devices: LanSshDeviceEntry[];
    error?: string;
    detail?: string;
    latencyMs: number;
    portableVersion?: number;
    syncedHostIds?: string[];
};
export const fetchSharedMachines = () =>
    accountRequest<{ machines: SharedMachineSummary[]; cluster?: SharedMachinesClusterSummary }>('/v1/lmc/shared-machines');
export const fetchMachineRoles = () =>
    accountRequest<{ roles: Record<string, MachineDeviceRole> }>('/v1/lmc/machines/roles');
export const updateMachineRole = (machineId: string, role: MachineDeviceRole) =>
    accountRequest<{ machineId: string; role: MachineDeviceRole }>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/role',
        {
            method: 'PUT',
            body: JSON.stringify({ role }),
        },
    );
export const fetchPortableSshProfile = () =>
    accountRequest<PortableSshProfileResponse>('/v1/lmc/ssh/profile', {
        signal: AbortSignal.timeout(20_000),
    });
export const createLanSshSetupTicket = (payload: {
    targetOs: LanSshDeviceOs;
    publicKey?: string;
}) =>
    accountRequest<LanSshSetupTicketResponse>('/v1/lmc/ssh/setup-ticket', {
        method: 'POST',
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify(payload),
    });
export const fetchLanSshSetupTicketStatus = (token: string) =>
    accountRequest<LanSshSetupTicketStatusResponse>(
        '/v1/lmc/ssh/setup/' + encodeURIComponent(token) + '/status',
        { signal: AbortSignal.timeout(8_000) },
    );
export const fetchSharedMachineProjects = (machineId: string) =>
    accountRequest<{ workspaceRoot: string; projects: SharedProjectEntry[] }>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/projects',
    );
export const fetchMachineLanSshStatus = (machineId: string) =>
    accountRequest<MachineLanSshStatus>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh',
    );
export const testAndSaveMachineLanSsh = (
    machineId: string,
    payload: {
        alias: string;
        host: string;
        port?: number;
        username: string;
        os: LanSshDeviceOs;
    },
) =>
    accountRequest<MachineLanSshTestResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh/test',
        {
            method: 'POST',
            signal: AbortSignal.timeout(30_000),
            body: JSON.stringify(payload),
        },
    );
export type MachineLanCompanionInstallResponse = {
    ok: boolean;
    alias: string;
    device?: LanSshDeviceEntry;
    devices: LanSshDeviceEntry[];
    health?: Record<string, unknown>;
    error?: string;
    detail?: string;
    latencyMs: number;
};
export type MachineLanCompanionStatusResponse = {
    ok: boolean;
    alias: string;
    installed: boolean;
    online: boolean;
    paused?: boolean;
    latestVersion?: string;
    updateAvailable?: boolean;
    device?: LanSshDeviceEntry;
    devices: LanSshDeviceEntry[];
    health?: Record<string, unknown>;
    error?: string;
    latencyMs: number;
};
export type MachineLanCompanionUninstallResponse = {
    ok: boolean;
    alias: string;
    removed: boolean;
    devices: LanSshDeviceEntry[];
    error?: string;
    detail?: string;
};
export type MachineLanCompanionPolicyResponse = {
    ok: boolean;
    alias: string;
    policy?: LanCompanionSecurityPolicy;
    policyLocked?: boolean;
    device?: LanSshDeviceEntry;
    devices: LanSshDeviceEntry[];
    error?: string;
    statusCode?: number;
};
export type MachineLanCompanionAuditResponse = {
    ok: boolean;
    alias: string;
    entries: LanCompanionAuditEntry[];
    auditLogPath?: string;
    auditEnabled?: boolean;
    error?: string;
};
export const removeMachineLanSsh = (machineId: string, alias: string) =>
    accountRequest<{ removed: boolean; devices: LanSshDeviceEntry[] }>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh/' + encodeURIComponent(alias),
        { method: 'DELETE' },
    );
export const installMachineLanCompanion = (
    machineId: string,
    alias: string,
    payload: { port?: number; allowDesktop?: boolean; allowBrowser?: boolean; policy?: Partial<LanCompanionSecurityPolicy> } = {},
) =>
    accountRequest<MachineLanCompanionInstallResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh/' + encodeURIComponent(alias) + '/companion/install',
        {
            method: 'POST',
            signal: AbortSignal.timeout(125_000),
            body: JSON.stringify(payload),
        },
    );
export const checkMachineLanCompanionStatus = (machineId: string, alias: string) =>
    accountRequest<MachineLanCompanionStatusResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh/' + encodeURIComponent(alias) + '/companion/status',
        {
            method: 'GET',
            signal: AbortSignal.timeout(20_000),
        },
    );
export const updateMachineLanCompanionPolicy = (
    machineId: string,
    alias: string,
    policy: Partial<LanCompanionSecurityPolicy>,
) =>
    accountRequest<MachineLanCompanionPolicyResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh/' + encodeURIComponent(alias) + '/companion/policy',
        {
            method: 'PUT',
            signal: AbortSignal.timeout(25_000),
            body: JSON.stringify({ policy }),
        },
    );
export const fetchMachineLanCompanionAudit = (
    machineId: string,
    alias: string,
    limit = 40,
) =>
    accountRequest<MachineLanCompanionAuditResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh/' + encodeURIComponent(alias) + '/companion/audit?limit=' + encodeURIComponent(String(limit)),
        {
            method: 'GET',
            signal: AbortSignal.timeout(20_000),
        },
    );
export const uninstallMachineLanCompanion = (machineId: string, alias: string) =>
    accountRequest<MachineLanCompanionUninstallResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh/' + encodeURIComponent(alias) + '/companion',
        {
            method: 'DELETE',
            signal: AbortSignal.timeout(45_000),
        },
    );
export type CompanionListDirResponse =
    | {
        ok: true;
        path: string;
        parentPath: string | null;
        os?: LanSshDeviceOs;
        entries: Array<{ name: string; path: string; isDir: boolean }>;
        quickPaths: string[];
        transport?: 'companion' | 'ssh';
    }
    | { ok: false; os?: LanSshDeviceOs; quickPaths?: string[]; error: string };

/** Lists the folders under `path` on a bound personal PC (its home folder when `path` is omitted). */
export const listCompanionDirectory = (machineId: string, alias: string, path?: string) =>
    accountRequest<CompanionListDirResponse>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/ssh/' + encodeURIComponent(alias) + '/companion/list-dir',
        {
            method: 'POST',
            signal: AbortSignal.timeout(20_000),
            body: JSON.stringify(path?.trim() ? { path: path.trim() } : {}),
        },
    );
export const createSharedDeviceSession = (
    machineId: string,
    payload: {
        requestId: string;
        engine: 'claude' | 'codex' | 'agy';
        title?: string;
        project?: string;
        modelMode?: string;
        effortLevel?: string;
        permissionMode?: string;
        fastMode?: boolean;
    },
) =>
    accountRequest<{ sessionId: string; state: string }>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/runs',
        {
            method: 'POST',
            signal: AbortSignal.timeout(120_000),
            body: JSON.stringify(payload),
        },
    );
export const transferSessionOwnership = async (sessionId: string, targetAccountId: string) => {
    const result = await accountRequest<{ sessionId: string; ownerAccountId: string; sharedDevice: boolean; autoResumed?: boolean }>(
        '/v1/lmc/sessions/' + encodeURIComponent(sessionId) + '/transfer',
        {
            method: 'POST',
            signal: AbortSignal.timeout(120_000),
            body: JSON.stringify({ targetAccountId }),
        },
    );
    void import('./adminSharingOverview').then((m) => m.invalidateAdminSharingOverview()).catch(() => {});
    return result;
};
export const createInvitation = (preset?: OnboardingPreset) =>
    accountRequest<AccountInvitation>(
        '/v1/lmc/invitations',
        preset
            ? { method: 'POST', body: JSON.stringify({ preset }) }
            : { method: 'POST' },
    );

export type BoundSshBrowseDirectoryEntry = {
    name: string;
    path: string;
};

export type BoundSshBrowseQuickDir = {
    id: string;
    label: string;
    path: string;
};

export type BoundSshBrowseDirectoriesResponse =
    | {
        ok: true;
        currentPath: string;
        parentPath: string | null;
        quickDirs: BoundSshBrowseQuickDir[];
        dirs: BoundSshBrowseDirectoryEntry[];
        truncated: boolean;
        transport?: 'companion' | 'ssh';
        defaultDownloadDir?: string;
        hostMachineId?: string;
        hostLabel?: string;
    }
    | {
        ok: false;
        error: string;
        blocked?: boolean;
    };

export type BoundSshSaveFileResponse =
    | {
        ok: true;
        path: string;
        dir: string;
        name: string;
        bytes: number;
        mode: 'save' | 'reveal' | 'open';
        transport?: 'companion' | 'ssh';
        actionApplied?: boolean;
        notice?: string;
    }
    | {
        ok: false;
        error: string;
        blocked?: boolean;
    };

export const browseBoundSshDeviceDirectories = (
    alias: string,
    payload: { path?: string; defaultDownloadDir?: string; hostMachineId?: string } = {},
) =>
    accountRequest<BoundSshBrowseDirectoriesResponse>(
        '/v1/lmc/ssh/devices/' + encodeURIComponent(alias) + '/browse-directories',
        {
            method: 'POST',
            signal: AbortSignal.timeout(25_000),
            body: JSON.stringify(payload),
        },
    );

export type WorkspaceSkillSource = 'claude-skill' | 'claude-command' | 'agents-skill' | 'codex-skill' | 'cursor-skill';

export interface WorkspaceSkillItem {
    name: string;
    description: string;
    source: WorkspaceSkillSource;
    path: string;
    relativePath: string;
}

export type BoundSshScanWorkspaceSkillsResponse =
    | {
        ok: true;
        alias: string;
        workspacePath: string;
        skills: WorkspaceSkillItem[];
        truncated: boolean;
        transport: 'companion' | 'ssh';
        scannedAt: string;
        hostMachineId?: string;
        hostLabel?: string;
    }
    | { ok: false; error: string; blocked?: boolean };

/** Lists the skills and commands found under a project folder on a bound personal PC. */
export const scanBoundSshDeviceWorkspaceSkills = (
    alias: string,
    payload: { path: string; maxSkills?: number; hostMachineId?: string },
) =>
    accountRequest<BoundSshScanWorkspaceSkillsResponse>(
        '/v1/lmc/ssh/devices/' + encodeURIComponent(alias) + '/scan-workspace-skills',
        {
            method: 'POST',
            signal: AbortSignal.timeout(30_000),
            body: JSON.stringify(payload),
        },
    );

export const saveFileToBoundSshDevice = (
    alias: string,
    payload: {
        name: string;
        contentBase64: string;
        targetDir?: string;
        defaultDownloadDir?: string;
        mode?: 'save' | 'reveal' | 'open';
        hostMachineId?: string;
    },
) =>
    accountRequest<BoundSshSaveFileResponse>(
        '/v1/lmc/ssh/devices/' + encodeURIComponent(alias) + '/save-file',
        {
            method: 'POST',
            signal: AbortSignal.timeout(300_000),
            body: JSON.stringify(payload),
        },
    );
