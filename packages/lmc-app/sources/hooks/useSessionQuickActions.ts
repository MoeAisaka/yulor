import { openSessionInfo } from '@/components/lmc/SessionInfoDialog';
import { openMigrateMachineDialog } from '@/components/lmc/MigrateMachineDialog';
import { openConcurrencyLimitDialog } from '@/components/lmc/ConcurrencyLimitDialog';
import { evaluateMachineConcurrency, parseConcurrencyLimitError } from '@/utils/lmc/sessionConcurrency';
import { openClaudeNative } from '@/components/ClaudeNativeDialog';
import { canMigrateSession } from '@/sync/machineMigration';
import { sessionCapabilities } from '@/sync/sessionCapabilities';
import { checkSessionAuthentication } from '@/sync/engineAuthentication';
import { formatSessionRefreshNotice, refreshSessionCli, sessionRefreshNoticeTone } from '@/sync/sessionConfiguration';
import { showToast } from '@/components/lmc/Toast';
import { refreshProgress } from '@/sync/sessionRefreshProgress';
import { promptSessionRename, resetSessionCustomName } from '@/sync/sessionRename';
import { UnsupportedCodexEffortError } from '@/components/modelModeOptions';
import * as React from 'react';
import * as ReactNative from 'react-native';
import { Platform } from 'react-native';
import { useLmcAction } from '@/hooks/useLmcAction';
import { canOpenInNewTab, openInNewTab, sessionTabPath } from '@/utils/lmc/openInNewTab';
import { closeSplitView, openSessionInSplitView, SPLIT_PANE_MIN_WIDTH } from '@/utils/lmc/splitPane';
import { isSessionLocked, toggleLockedSessionId, useLockedChatsStore } from '@/utils/lmc/lockedChats';
import { getStarredSessionCopy, isSessionStarred, removeStarredSessionId, toggleStarredSessionId } from '@/utils/lmc/starredSessions';
import { openLockedChatsPinModal } from '@/components/lmc/LockedChatsPinModal';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { Modal } from '@/modal';
import { machineResumeSession, sessionArchive, sessionDelete, sessionKill, sessionSetAgentModes, forkAndSpawn, type ForkSource } from '@/sync/ops';
import { maybeCleanupWorktree } from '@/hooks/useWorktreeCleanup';
import { storage, useLocalSetting, useMachine, useSetting, useSharedMachines } from '@/sync/storage';
import { Machine, Session } from '@/sync/storageTypes';
import { sync } from '@/sync/sync';
import { resolveMessageModeMeta, UnsupportedPermissionModeError } from '@/sync/messageMeta';
import { getSessionPolicyContext } from '@/sync/accountPolicyContext';
import { getV21036Copy } from '@/utils/lmc/v21036Copy';
import { getCurrentLanguage, t } from '@/text';
import { LmcError } from '@/utils/errors';
import { copySessionMetadataToClipboard, copySessionMetadataAndLogsToClipboard } from '@/utils/copySessionMetadataToClipboard';
import { useSessionStatus } from '@/utils/sessionUtils';
import { isMachineOnline } from '@/utils/machineUtils';
import { getSessionForkSource, supportsRewindDuplicate } from '@/utils/sessionFork';
import { useRouter } from 'expo-router';
import { useSession } from '@/sync/storage';
import { canToggleSessionPeerIsolation, setSessionPeerCollaborationIsolated, setSessionPeerCollaborationLocked } from '@/sync/peerCollaboration';
import { DuplicateSheet } from '@/components/DuplicateSheet';
import type { SessionActionShortcutId } from '@/keyboard/shortcuts';
import { buildResumeCommand } from '@/utils/resumeCommand';
import { isRigMetadata } from '@/sync/rig';

export interface SessionActionItem {
    id: SessionActionShortcutId;
    label: string;
    icon: string;
    onPress: () => void;
    destructive?: boolean;
    disabled?: boolean;
}

interface UseSessionQuickActionsOptions {
    onAfterArchive?: () => void;
    onAfterDelete?: () => void;
    onAfterCopySessionMetadata?: () => void;
}

type ResumeAvailability = {
    canResume: boolean;
    canShowResume: boolean;
    subtitle: string;
    message: string;
};

function getResumeAvailability(session: Session, machine: Machine | null | undefined, isConnected: boolean): ResumeAvailability {
    if (isRigMetadata(session.metadata) || session.metadata?.capabilities?.resume === false) {
        return {
            canResume: false,
            canShowResume: false,
            subtitle: '',
            message: '',
        };
    }
    if (isConnected) {
        return {
            canResume: false,
            canShowResume: false,
            subtitle: '',
            message: '',
        };
    }

    if (session.metadata?.sharedDevice || session.shared) {
        const allowed = !session.shared || !!session.accessActions?.includes('send');
        return { canResume: allowed, canShowResume: allowed, subtitle: t('lmc.sharing.resumeOnSharedDeviceSubtitle'), message: t('lmc.sharing.noResumePermission') };
    }

    const machineId = session.metadata?.machineId;
    if (!machineId) {
        const message = t('sessionInfo.resumeSessionMissingMachine');
        return {
            canResume: false,
            canShowResume: true,
            subtitle: message,
            message,
        };
    }

    const hasBackendResumeId = buildResumeCommand(session.metadata ?? {}) !== null;
    if (!hasBackendResumeId) {
        const message = t('sessionInfo.resumeSessionMissingBackendId');
        return {
            canResume: false,
            canShowResume: true,
            subtitle: message,
            message,
        };
    }

    if (!machine) {
        const message = t('sessionInfo.resumeSessionSameMachineOnly');
        return {
            canResume: false,
            canShowResume: true,
            subtitle: message,
            message,
        };
    }

    if (!isMachineOnline(machine)) {
        return {
            canResume: false,
            canShowResume: true,
            subtitle: t('sessionInfo.resumeSessionMachineOffline'),
            message: t('sessionInfo.resumeSessionMachineOffline'),
        };
    }

    // Older daemons do not publish resumeSupport and do not implement the
    // resume RPC. Capability presence is the compatibility check; the UI is
    // hidden instead of offering an action that the machine cannot execute.
    if (machine.metadata?.resumeSupport?.rpcAvailable !== true) {
        return {
            canResume: false,
            canShowResume: false,
            subtitle: '',
            message: '',
        };
    }

    return {
        canResume: true,
        canShowResume: true,
        subtitle: t('sessionInfo.resumeSessionSubtitle'),
        message: t('sessionInfo.resumeSessionSubtitle'),
    };
}

/**
 * Window width for responsive menu gating. Falls back to a desktop-sized width
 * when `useWindowDimensions` is unavailable (e.g. a partial react-native mock),
 * so callers never lose entries just because the width could not be read.
 */
const FALLBACK_WINDOW_WIDTH = 1200;
function useSafeWindowWidth(): number {
    try {
        const hook = ReactNative.useWindowDimensions;
        if (typeof hook !== 'function') return FALLBACK_WINDOW_WIDTH;
        const width = hook().width;
        return Number.isFinite(width) && width > 0 ? width : FALLBACK_WINDOW_WIDTH;
    } catch {
        return FALLBACK_WINDOW_WIDTH;
    }
}

export function useSessionQuickActions(
    session: Session,
    options: UseSessionQuickActionsOptions = {},
) {
    const windowWidth = useSafeWindowWidth();
    const {
        onAfterArchive,
        onAfterDelete,
        onAfterCopySessionMetadata,
    } = options;
    const router = useRouter();
    const navigateToSession = useNavigateToSession();
    const sessionStatus = useSessionStatus(session);
    const machineId = session.metadata?.machineId ?? '';
    const machine = useMachine(machineId);
    const sharedMachines = useSharedMachines({ includeOffline: true });
    const sharedMachine = React.useMemo(
        () => (machineId ? sharedMachines.find((m) => m.id === machineId) : undefined),
        [machineId, sharedMachines],
    );
    const isSharedDeviceSession = Boolean(session.metadata?.sharedDevice);
    const isHostOnline = machine
        ? isMachineOnline(machine)
        : Boolean(isSharedDeviceSession && (session.active || (sharedMachine?.active && sharedMachine?.canExecute)));
    const devModeEnabled = useLocalSetting('devModeEnabled');
    const splitSessionId = useLocalSetting('splitSessionId');
    const lockedSessionIds = useSetting('lockedSessionIds');
    const starredSessionIds = useSetting('starredSessionIds');
    const lockedChatsPinHash = useSetting('lockedChatsPinHash');
    const isLocked = isSessionLocked(session.id, lockedSessionIds);
    const isStarred = isSessionStarred(session.id, starredSessionIds);
    const starCopy = getStarredSessionCopy(getCurrentLanguage());
    const continuationExperimentsEnabled = useSetting('expResumeSession');
    const resumeAvailability = React.useMemo(
        () => getResumeAvailability(session, machine, sessionStatus.isConnected),
        [machine, session, sessionStatus.isConnected],
    );

    // Fork eligibility — separate from resume because fork works on both
    // active AND inactive provider sessions. Fork/duplicate still use the
    // legacy rollout flag because resumeSupport does not prove that the daemon
    // implements the newer fork RPC.
    const forkSource = React.useMemo(() => getSessionForkSource(session), [
        session.id,
        session.metadata?.flavor,
        session.metadata?.machineId,
        session.metadata?.path,
        session.metadata?.claudeSessionId,
        session.metadata?.codexThreadId,
        session.metadata?.agyConversationId,
    ]);
    const canFork = Boolean(
        continuationExperimentsEnabled
        && !session.shared
        && !isRigMetadata(session.metadata)
        && forkSource
        && isHostOnline
    );
    const canDuplicate = Boolean(canFork && supportsRewindDuplicate(forkSource));

    const openDetails = React.useCallback(() => {
        openSessionInfo(session.id);
    }, [session.id]);

    const canMigrateMachine = React.useMemo(() => canMigrateSession(session), [session]);
    const migrateMachine = React.useCallback(() => {
        openMigrateMachineDialog(session.id);
    }, [session.id]);

    const renameSession = React.useCallback(() => {
        void promptSessionRename(session);
    }, [session]);
    const resetSessionName = React.useCallback(() => {
        void resetSessionCustomName(session);
    }, [session]);

    const copySessionMetadata = React.useCallback(() => {
        void (async () => {
            const copied = await copySessionMetadataToClipboard(session);
            if (copied) {
                onAfterCopySessionMetadata?.();
            }
        })();
    }, [onAfterCopySessionMetadata, session]);

    const copySessionMetadataAndLogs = React.useCallback(() => {
        void (async () => {
            const copied = await copySessionMetadataAndLogsToClipboard(session);
            if (copied) {
                onAfterCopySessionMetadata?.();
            }
        })();
    }, [onAfterCopySessionMetadata, session]);

    const [resumingSession, performResume] = useLmcAction(async () => {
        if (!resumeAvailability.canResume) {
            throw new LmcError(resumeAvailability.message, false);
        }

        if (!machineId) {
            throw new LmcError(t('sessionInfo.resumeSessionMissingMachine'), false);
        }

        const resumeState = storage.getState();
        const isSharedDevice = Boolean(session.metadata?.sharedDevice);
        const ownMachineRecord = resumeState.machines[machineId];
        const sharedMachineRecord = resumeState.sharedMachines.find((m) => m.id === machineId);
        const targetMachineName = ownMachineRecord?.metadata?.displayName
            || ownMachineRecord?.metadata?.host
            || sharedMachineRecord?.name
            || undefined;

        if (!session.shared && !isRigMetadata(session.metadata)) {
            const preflightConcurrency = evaluateMachineConcurrency({
                machineId,
                sessions: Object.values(resumeState.sessions),
                isSharedMachine: isSharedDevice,
                machineMetadata: isSharedDevice ? null : (ownMachineRecord?.metadata ?? null),
                sharedMachine: isSharedDevice ? (sharedMachineRecord ?? null) : null,
            });
            if (preflightConcurrency.atLimit) {
                openConcurrencyLimitDialog({
                    machineId,
                    machineName: targetMachineName,
                    isSharedMachine: isSharedDevice,
                    actionKind: 'resume',
                    onContinue: () => { performResume(); },
                });
                return;
            }
        }

        let modeMeta: ReturnType<typeof resolveMessageModeMeta>;
        try {
            const state = storage.getState();
            const ownMachineMeta = state.machines[session.metadata?.machineId ?? '']?.metadata;
            const sharedMachineFallback = !ownMachineMeta && session.metadata?.machineId
                ? state.sharedMachines.find((m) => m.id === session.metadata?.machineId)
                : undefined;
            const effectiveMachineMeta = ownMachineMeta ?? (sharedMachineFallback?.modelCatalogs
                ? ({ host: sharedMachineFallback.name, platform: sharedMachineFallback.platform, happyCliVersion: sharedMachineFallback.agentVersion ?? '', homeDir: '', happyHomeDir: '', modelDiscovery: true, modelCatalogs: sharedMachineFallback.modelCatalogs } as any)
                : undefined);
            modeMeta = session.shared
                ? {}
                : resolveMessageModeMeta(session, state.settings, effectiveMachineMeta, getSessionPolicyContext(session.metadata));
        } catch (error) {
            if (error instanceof UnsupportedPermissionModeError || error instanceof UnsupportedCodexEffortError) {
                // Refuse loudly instead of substituting a mode: swapping in a
                // default would silently change what the agent may do.
                throw new LmcError(error instanceof UnsupportedCodexEffortError ? error.localizedMessage(t) : getV21036Copy().errors.permissionModeUnsupported(error.mode), false);
            }
            throw error;
        }
        const result = await machineResumeSession({
            machineId,
            sessionId: session.id,
            model: modeMeta.model ?? undefined,
            effort: modeMeta.effort ?? undefined,
            permissionMode: modeMeta.permissionMode,
            ...(typeof modeMeta.fastMode === 'boolean' ? { fastMode: modeMeta.fastMode } : {}),
        });

        switch (result.type) {
            case 'success': {
                // Session reconnects to the same ID, so messages are preserved.
                // Refresh to pick up the updated session state.
                await sync.refreshSessions();

                if (session.permissionMode && !session.shared) {
                    sessionSetAgentModes(result.sessionId, { permissionMode: session.permissionMode });
                }
                // Model / effort picks survive resume on their own — they live
                // in the session's synced metadata (#1492).

                navigateToSession(result.sessionId);
                return;
            }
            case 'requestToApproveDirectoryCreation':
                throw new LmcError(t('sessionInfo.resumeSessionUnexpectedDirectoryPrompt'), false);
            case 'error': {
                const limitHit = parseConcurrencyLimitError(result.errorMessage, result.errorCode, result.rawErrorMessage, result.concurrency);
                if (limitHit) {
                    openConcurrencyLimitDialog({
                        machineId,
                        machineName: targetMachineName,
                        isSharedMachine: isSharedDevice,
                        limitError: limitHit,
                        actionKind: 'resume',
                        onContinue: !session.shared ? () => { performResume(); } : undefined,
                    });
                    return;
                }
                throw new LmcError(result.errorMessage, false);
            }
        }
    });

    const [archivingSession, performArchive] = useLmcAction(async () => {
        await maybeCleanupWorktree(session.id, session.metadata?.path, session.metadata?.machineId);

        const archived = await sessionArchive(session.id);
        if (!archived.success) throw new LmcError(archived.message || t('sessionInfo.failedToArchiveSession'), false);
        onAfterArchive?.();
    });

    const archiveSession = React.useCallback(() => {
        performArchive();
    }, [performArchive]);

    const [deletingSession, performDelete] = useLmcAction(async () => {
        // The worktree prompt needs the machine connection, so it runs before the session is stopped.
        await maybeCleanupWorktree(session.id, session.metadata?.path, session.metadata?.machineId);
        // Read before deleting: the server's removal event can arrive first and clear it.
        const wasViewing = storage.getState().currentViewingSessionId === session.id;
        if (sessionStatus.isConnected || session.active) {
            await sessionKill(session.id).catch(() => {});
        }
        const deleted = await sessionDelete(session.id);
        if (!deleted.success) throw new LmcError(deleted.message || t('sessionInfo.failedToDeleteSession'), false);
        const prunedStarred = removeStarredSessionId(storage.getState().settings?.starredSessionIds, session.id);
        if (prunedStarred) {
            sync.applySettings({ starredSessionIds: prunedStarred });
        }
        if (splitSessionId === session.id) closeSplitView();
        onAfterDelete?.();
        if (wasViewing) router.replace('/');
    });

    const deleteSession = React.useCallback(() => {
        Modal.alert(t('sessionInfo.deleteSession'), t('sessionInfo.deleteSessionWarning'), [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('common.delete'), style: 'destructive', onPress: () => performDelete() },
        ]);
    }, [performDelete]);

    const resumeSession = React.useCallback(() => {
        performResume();
    }, [performResume]);

    // Fork the session (no truncation) — copies the on-disk Claude JSONL
    // and spawns a fresh LMC session on the same machine. Works for
    // both active and inactive sessions; the source row stays untouched.
    const [forking, performFork] = useLmcAction(async () => {
        if (!canFork) {
            throw new LmcError(t('session.forkErrorMissingMetadata'), false);
        }
        if (!forkSource) {
            throw new LmcError(t('session.forkErrorMissingMetadata'), false);
        }
        const result = await forkAndSpawn(forkSource as ForkSource);
        if (result.type !== 'success') {
            if (result.type === 'error') {
                const limitHit = parseConcurrencyLimitError(result.errorMessage, result.errorCode, result.rawErrorMessage);
                if (limitHit) {
                    openConcurrencyLimitDialog({
                        machineId: forkSource.machineId,
                        machineName: machine?.metadata?.displayName || machine?.metadata?.host || sharedMachine?.displayName || sharedMachine?.host || undefined,
                        isSharedMachine: !machine && isSharedDeviceSession,
                        limitError: limitHit,
                        actionKind: 'create',
                        onContinue: () => { performFork(); },
                    });
                    return;
                }
            }
            throw new LmcError(result.type === 'error' ? result.errorMessage : t('session.forkErrorGeneric'), false);
        }
        navigateToSession(result.sessionId);
    });

    const forkSession = React.useCallback(() => {
        performFork();
    }, [performFork]);

    const openDuplicateSheet = React.useCallback(() => {
        if (!canDuplicate) return;
        Modal.show({
            component: DuplicateSheet,
            props: { sessionId: session.id },
        } as any);
    }, [canDuplicate, session.id]);

    const refreshConfiguration = React.useCallback(async () => {
        const current = storage.getState().sessions[session.id];
        if (current?.metadata && refreshProgress(current.metadata, Date.now(), current).pending) return;
        try {
            const res = await refreshSessionCli(session.id);
            // A non-blocking toast: nothing to dismiss, and the wording follows whether the session is mid-turn.
            showToast(formatSessionRefreshNotice(res?.status, { isBusy: Boolean(current?.thinking) }), sessionRefreshNoticeTone(res?.status));
        }
        catch (error) { Modal.alert(t('common.error'), error instanceof Error ? error.message : t('localFeatures.configFailed')); }
    }, [session.id]);

    const checkAuthentication = React.useCallback(async () => {
        try {
            const result = await checkSessionAuthentication(session.id);
            Modal.alert(t('localFeatures.engineAuthCheck'), t(result.status === 'ready' ? 'localFeatures.engineAuthReady' : result.status === 'required' ? 'localFeatures.engineAuthRequired' : 'localFeatures.engineAuthUnknown'));
        } catch { Modal.alert(t('common.error'), t('localFeatures.engineAuthCheckFailed')); }
    }, [session.id]);

    const canCopySessionMetadata = __DEV__ || devModeEnabled;

    const toggleSplitView = React.useCallback(() => {
        if (splitSessionId === session.id) {
            closeSplitView();
        } else {
            openSessionInSplitView(session.id);
        }
    }, [splitSessionId, session.id]);

    const toggleStarSession = React.useCallback(() => {
        const current = storage.getState().settings?.starredSessionIds ?? [];
        const { next, starred } = toggleStarredSessionId(current, session.id);
        sync.applySettings({ starredSessionIds: next });
        showToast(starred ? starCopy.starredToast : starCopy.unstarredToast, 'success');
    }, [session.id, starCopy.starredToast, starCopy.unstarredToast]);

    const toggleLockSession = React.useCallback(() => {
        const applyToggle = () => {
            const current = storage.getState().settings.lockedSessionIds;
            const willLock = !current.includes(session.id);
            const next = toggleLockedSessionId(current, session.id);
            sync.applySettings({ lockedSessionIds: next });
            void setSessionPeerCollaborationLocked(session.id, willLock).catch(() => {});
            if (willLock && storage.getState().localSettings.splitSessionId === session.id) {
                closeSplitView();
            }
        };
        if (!isLocked && !lockedChatsPinHash) {
            openLockedChatsPinModal({ mode: 'setup', onSuccess: applyToggle });
            return;
        }
        if (isLocked && !useLockedChatsStore.getState().unlocked && lockedChatsPinHash) {
            openLockedChatsPinModal({ mode: 'verify', onSuccess: applyToggle });
            return;
        }
        applyToggle();
    }, [isLocked, lockedChatsPinHash, session.id]);

    const isPeerIsolated = session.metadata?.peerCollaborationIsolated === true;
    const togglePeerIsolation = React.useCallback(async () => {
        const next = !isPeerIsolated;
        try {
            await setSessionPeerCollaborationIsolated(session.id, next);
            // A locked chat stays hidden from peers either way; say so rather than suggest it is now visible.
            showToast(t(next ? 'lmc.workspace.peerIsolatedToast' : isLocked ? 'lmc.workspace.peerStillLockedToast' : 'lmc.workspace.peerRejoinedToast'), 'success');
        } catch (error) {
            Modal.alert(t('common.error'), error instanceof Error ? error.message : t('localFeatures.configFailed'));
        }
    }, [isLocked, isPeerIsolated, session.id]);

    const actionItems = React.useMemo<SessionActionItem[]>(() => {
        const items: SessionActionItem[] = [
            {
                id: 'star-session',
                icon: isStarred ? 'star' : 'star-outline',
                label: isStarred ? starCopy.unstarAction : starCopy.starAction,
                onPress: toggleStarSession,
            },
            { id: 'rename', icon: 'pencil-outline', label: t('localFeatures.renameSession'), onPress: renameSession },
            { id: 'details', icon: 'information-circle-outline', label: t('profile.details'), onPress: openDetails },
        ];
        // A side-by-side pane is unusable on narrow windows; the entry would be dead.
        if (Platform.OS === 'web' && windowWidth >= SPLIT_PANE_MIN_WIDTH) {
            items.push({
                id: 'open-split',
                icon: 'browsers-outline',
                label: splitSessionId === session.id ? t('lmc.workspace.closeSplit') : t('lmc.workspace.openInSplit'),
                onPress: toggleSplitView,
            });
        }
        if (canOpenInNewTab()) {
            items.push({
                id: 'open-new-tab',
                icon: 'open-outline',
                label: t('lmc.workspace.openInNewTab'),
                onPress: () => openInNewTab(sessionTabPath(session.id)),
            });
        }
        if (!session.shared) {
            items.push({
                id: 'lock-session',
                icon: isLocked ? 'lock-open-outline' : 'lock-closed-outline',
                label: isLocked ? t('lmc.workspace.unlockSession') : t('lmc.workspace.lockSession'),
                onPress: toggleLockSession,
            });
        }
        if (canToggleSessionPeerIsolation(session)) {
            items.push({
                id: 'toggle-peer-isolation',
                icon: isPeerIsolated ? 'eye-outline' : 'eye-off-outline',
                label: t(isPeerIsolated ? 'lmc.workspace.peerRejoin' : 'lmc.workspace.peerIsolate'),
                onPress: togglePeerIsolation,
            });
        }

        if (session.shared) {
            if (resumeAvailability.canShowResume) {
                items.push({ id: 'resume', icon: 'play-circle-outline', label: t('sessionInfo.resumeSession'), onPress: resumeSession });
            }
            return items;
        }
        const capabilities = sessionCapabilities(session.metadata);
        if (session.metadata?.flavor === 'claude' && session.metadata.sessionCapabilities?.nativeComputer) items.push({ id: 'native-computer', icon: 'desktop-outline', label: t('localFeatures.nativeTitle'), onPress: () => openClaudeNative(session.id), disabled: !session.active });
        if (capabilities.authentication) items.push({ id: 'check-auth', icon: 'key-outline', label: t('localFeatures.engineAuthCheck'), onPress: checkAuthentication, disabled: !session.active });
        if (capabilities.refresh) {
            const refreshPending = refreshProgress(session.metadata!, Date.now(), session).pending;
            const refreshLabel = !refreshPending
                ? t('localFeatures.refreshConfiguration')
                : session.metadata?.sessionConfigState === 'queued'
                    ? t('localFeatures.refreshWaiting')
                    : session.metadata?.sessionConfigState === 'refreshing'
                        ? t('localFeatures.refreshRestarting')
                        : session.metadata?.sessionConfigState === 'verifying'
                            ? t('localFeatures.refreshVerifying')
                            : t('localFeatures.refreshConfiguration');
            items.push({ id: 'refresh-config', icon: 'refresh-outline', label: refreshLabel, onPress: refreshConfiguration, disabled: !session.active || refreshPending });
        }

        if (session.customName) items.push({ id: 'reset-name', icon: 'refresh-outline', label: t('localFeatures.resetName'), onPress: resetSessionName });

        if (resumeAvailability.canShowResume) {
            items.push({ id: 'resume', icon: 'play-circle-outline', label: t('sessionInfo.resumeSession'), onPress: resumeSession });
        }

        if (canMigrateMachine) {
            items.push({ id: 'migrate-machine', icon: 'swap-horizontal-outline', label: t('sessionInfo.migrateMachine'), onPress: migrateMachine });
        }

        if (canFork) {
            items.push({ id: 'fork', icon: 'git-branch-outline', label: t('session.forkAction'), onPress: forkSession });
            if (canDuplicate) {
                items.push({ id: 'duplicate', icon: 'time-outline', label: t('session.duplicateAction'), onPress: openDuplicateSheet });
            }
        }

        if (canCopySessionMetadata) {
            items.push({ id: 'copy-metadata', icon: 'bug-outline', label: t('sessionInfo.copyMetadata'), onPress: copySessionMetadata });
            items.push({ id: 'copy-metadata-and-logs', icon: 'document-text-outline', label: t('sessionInfo.copyMetadata') + ' · ' + t('localFeatures.clientLogs'), onPress: copySessionMetadataAndLogs });
        }

        items.push({ id: 'archive', icon: 'archive-outline', label: t('localFeatures.archive') + (archivingSession ? '…' : ''), onPress: archiveSession, destructive: true, disabled: archivingSession });
        if (!session.shared) {
            items.push({ id: 'delete', icon: 'trash-outline', label: t('sessionInfo.deleteSession') + (deletingSession ? '…' : ''), onPress: deleteSession, destructive: true, disabled: deletingSession });
        }

        return items;
    }, [
        refreshConfiguration, checkAuthentication, session.metadata, session.active, session.shared,
        renameSession, resetSessionName, session.customName,
        archiveSession, archivingSession,
        deleteSession, deletingSession,
        canCopySessionMetadata,
        canDuplicate,
        canFork,
        copySessionMetadata,
        copySessionMetadataAndLogs,
        forkSource,
        forkSession,
        openDetails,
        openDuplicateSheet,
        canMigrateMachine,
        migrateMachine,
        resumeAvailability.canShowResume,
        resumeSession,
        session.id,
        splitSessionId,
        toggleSplitView,
        windowWidth,
        isLocked,
        toggleLockSession,
        isStarred,
        toggleStarSession,
        starCopy.starAction,
        starCopy.unstarAction,
        isPeerIsolated,
        togglePeerIsolation,
    ]);

    const showActionAlert = React.useCallback(() => {
        const buttons: Array<{ text: string; onPress?: () => void; style?: 'cancel' | 'destructive' | 'default' }> = actionItems.map(item => ({
            text: item.label,
            onPress: item.disabled ? undefined : item.onPress,
            style: item.destructive ? 'destructive' as const : undefined,
        }));
        buttons.push({ text: t('common.cancel'), style: 'cancel' });
        Modal.alert(t('localFeatures.session'), undefined, buttons);
    }, [actionItems]);

    return {
        actionItems,
        showActionAlert,
        isStarred,
        toggleStarSession,
        starLabel: isStarred ? starCopy.unstarAction : starCopy.starAction,
        archiveSession,
        archivingSession,
        deleteSession,
        deletingSession,
        canArchive: !session.shared,
        canDelete: !session.shared,
        canCopySessionMetadata,
        canMigrateMachine,
        canResume: resumeAvailability.canResume,
        canShowResume: resumeAvailability.canShowResume,
        canDuplicate,
        canFork,
        copySessionMetadata,
        copySessionMetadataAndLogs,
        forkSession,
        forking,
        migrateMachine,
        openDetails,
        openDuplicateSheet,
        resumeSession,
        resumeSessionSubtitle: resumeAvailability.subtitle,
        resumingSession,
    };
}

/**
 * Lightweight hook for list items that only have a sessionId.
 * Returns a long-press handler that shows the action alert on mobile.
 */
export function useSessionActionAlert(sessionId: string) {
    const session = useSession(sessionId);
    const { showActionAlert } = useSessionQuickActions(session!, {});
    return session ? showActionAlert : undefined;
}
