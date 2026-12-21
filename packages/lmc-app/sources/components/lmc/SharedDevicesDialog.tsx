import { textActionFrame } from '@/components/interactionGeometry';
import React from 'react';
import { Platform, View, ScrollView, ActivityIndicator } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { useUnistyles } from 'react-native-unistyles';
import { randomUUID } from 'expo-crypto';
import { Text } from '@/components/StyledText';
import { UtilityDialog } from './UtilityDialog';
import { dialogButtonTokens } from '@/modal/components/dialogAppearance';
import { Modal } from '@/modal';
import { accountMe, accountRequest } from '@/sync/apiAccounts';
import { sync } from '@/sync/sync';
import { parseConcurrencyLimitError } from '@/utils/lmc/sessionConcurrency';
import { openConcurrencyLimitDialog } from './ConcurrencyLimitDialog';
import { t } from '@/text';

type SharedMachine = { id: string; name: string; platform: string; active: boolean; canExecute: boolean };
function SharedDevicesDialog({ onCreated, onClose }: { onCreated: (id: string) => void; onClose?: () => void }) {
    const { theme } = useUnistyles();
    const [machines, setMachines] = React.useState<SharedMachine[] | null>(null), [selected, setSelected] = React.useState('');
    const [engine, setEngine] = React.useState<'claude' | 'codex' | 'agy'>('codex');
    const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
    const [pendingSession, setPendingSession] = React.useState('');
    const request = React.useRef<{ signature: string; id: string } | null>(null);
    React.useEffect(() => { let active = true; void accountRequest<{ machines: SharedMachine[] }>('/v1/lmc/shared-machines').then(r => { if (active) setMachines(r.machines); }).catch(e => { if (active) setError(e.message); }); return () => { active = false; }; }, []);
    async function create() {
        if (!selected || busy) return;
        setBusy(true); setError('');
        const signature = selected + ':' + engine;
        if (request.current?.signature !== signature) request.current = { signature, id: randomUUID() };
        try {
            const result = await accountRequest<{ sessionId: string; state: string }>(`/v1/lmc/machines/${encodeURIComponent(selected)}/runs`, { method: 'POST', signal: AbortSignal.timeout(120000), body: JSON.stringify({ requestId: request.current.id, engine }) });
            await sync.refreshSessions();
            if (result.state !== 'active') { setPendingSession(result.sessionId); setError(t('lmc.sharing.sessionCreatedStarting')); return; }
            onClose?.(); onCreated(result.sessionId);
        } catch (e) {
            const message = e instanceof Error ? e.message : t('lmc.sharing.createFailed');
            const code = (e && typeof e === 'object' && 'code' in e) ? String((e as { code?: unknown }).code ?? '') : undefined;
            const rawError = (e && typeof e === 'object' && 'rawError' in e && typeof (e as { rawError?: unknown }).rawError === 'string')
                ? (e as { rawError: string }).rawError
                : undefined;
            const structuredConcurrency = (e && typeof e === 'object' && 'concurrency' in e && (e as { concurrency?: unknown }).concurrency && typeof (e as { concurrency?: unknown }).concurrency === 'object')
                ? (e as { concurrency: { scope?: 'account' | 'owner' | 'machine'; current?: number; limit?: number } }).concurrency
                : undefined;
            const limitHit = parseConcurrencyLimitError(message, code, rawError, structuredConcurrency);
            if (limitHit) {
                const picked = machines?.find((m) => m.id === selected);
                onClose?.();
                openConcurrencyLimitDialog({
                    machineId: selected,
                    machineName: picked?.name,
                    isSharedMachine: true,
                    limitError: limitHit,
                    actionKind: 'create',
                });
                return;
            }
            setError(message);
        }
        finally { setBusy(false); }
    }
    return <UtilityDialog title={t('lmc.sharing.useSharedDevice')} onClose={onClose} maxWidth={600}>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
            <Text style={{ color: theme.colors.textSecondary }}>{t('lmc.sharing.sharedDeviceIntro')}</Text>
            {!machines && !error && <ActivityIndicator />}
            {machines?.length === 0 && <Text style={{ color: theme.colors.textSecondary }}>{t('lmc.sharing.noSharedDevices')}</Text>}
            {machines?.map(machine => <Pressable key={machine.id} accessibilityRole="button" disabled={busy || !machine.active || !machine.canExecute} onPress={() => setSelected(machine.id)} style={{ borderWidth: 1, borderColor: selected === machine.id ? theme.colors.textLink : theme.colors.divider, borderRadius: 14, padding: 16, gap: 6, opacity: machine.active && machine.canExecute ? 1 : 0.5 }}>
                <Text style={{ color: theme.colors.text }}>{machine.name}</Text><Text style={{ color: theme.colors.textSecondary }}>{machine.platform} · {machine.active ? machine.canExecute ? t('lmc.sharing.canUse') : t('lmc.sharing.viewOnly') : t('lmc.list.offline')}</Text>
            </Pressable>)}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>{(['codex', 'claude', 'agy'] as const).map(value => <Pressable key={value} accessibilityRole="button" disabled={busy} onPress={() => setEngine(value)} style={{ padding: 12, backgroundColor: engine === value ? theme.colors.surfaceHigh : undefined, borderRadius: 12 }}><Text style={{ color: theme.colors.text }}>{({ codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity' })[value]}</Text></Pressable>)}</View>
            {!!error && <Text accessibilityRole="alert" style={{ color: theme.colors.textDestructive }}>{error}</Text>}
            {!!pendingSession && <Pressable style={textActionFrame} accessibilityRole="button" onPress={() => { onClose?.(); onCreated(pendingSession); }}><Text style={{ color: theme.colors.textLink }}>{t('lmc.sharing.openCreatedSession')}</Text></Pressable>}
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 10 }}>
                <Pressable accessibilityRole="button" disabled={busy} onPress={onClose} style={({ pressed }) => ({ ...dialogButtonTokens(theme).baseButton, ...dialogButtonTokens(theme).cancelButton, opacity: busy ? 0.45 : pressed ? 0.84 : 1 })}>
                    <Text numberOfLines={1} style={{ ...dialogButtonTokens(theme).text, fontWeight: '600' }}>{t('common.cancel')}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" disabled={!selected || busy} onPress={() => void create()} style={({ pressed }) => ({ ...dialogButtonTokens(theme).baseButton, ...dialogButtonTokens(theme).primaryButton, opacity: !selected || busy ? 0.45 : pressed ? 0.84 : 1 })}>
                    <BusySlot busy={busy} color="#FFFFFF"><Text numberOfLines={1} style={{ ...dialogButtonTokens(theme).text, fontWeight: '600' }}>{t('lmc.sharing.createPrivateSession')}</Text></BusySlot>
                </Pressable>
            </View>
        </ScrollView>
    </UtilityDialog>;
}
export function SharedDeviceEntry({ onCreated }: { onCreated: (id: string) => void }) {
    const { theme } = useUnistyles();
    const [enabled, setEnabled] = React.useState(false);
    React.useEffect(() => { let active = true; void accountMe().then(result => { if (active) setEnabled(result.capabilities.deviceSharing === true); }).catch(() => {}); return () => { active = false; }; }, []);
    if (!enabled) return null;
    return <Pressable accessibilityRole="button" onPress={() => Modal.show({ component: SharedDevicesDialog, props: { onCreated }, blurBackdrop: true })} style={{ borderRadius: 8, paddingHorizontal: 10, paddingVertical: 10, alignSelf: 'flex-start' }}><Text style={{ color: theme.colors.textLink }}>{t('lmc.sharing.useSharedDevice')}</Text></Pressable>;
}
