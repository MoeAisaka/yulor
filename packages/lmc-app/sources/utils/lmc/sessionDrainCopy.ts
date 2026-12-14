/**
 * 11-locale feedback helpers for graceful session drain summaries returned
 * when revoking machine grants, narrowing cluster access, or pinning a cluster node.
 */
import type { SupportedLanguage } from '@/text/_all';
import { getCurrentLanguage } from '@/text';
import type { MachineRevocationDrainSummary } from '@/sync/apiAccounts';

interface SessionDrainCopy {
    drained: (count: number) => string;
    deferredBusy: (count: number) => string;
    stranded: (count: number) => string;
    separator: string;
    prefix: string;
}

const zhHans: SessionDrainCopy = {
    prefix: '权限已保存：',
    separator: '，',
    drained: (n) => `已排空迁移 ${n} 个会话至其他已授权设备`,
    deferredBusy: (n) => `${n} 个运行中会话将在当前回合结束后自动迁移`,
    stranded: (n) => `${n} 个会话暂无其他已授权设备可承接`,
};

const zhTrad: SessionDrainCopy = {
    prefix: '權限已儲存：',
    separator: '，',
    drained: (n) => `已排空遷移 ${n} 個工作階段至其他已授權裝置`,
    deferredBusy: (n) => `${n} 個執行中工作階段將在目前回合結束後自動遷移`,
    stranded: (n) => `${n} 個工作階段暫無其他已授權裝置可承接`,
};

const zhHk: SessionDrainCopy = {
    prefix: '權限已儲存：',
    separator: '，',
    drained: (n) => `已排空遷移 ${n} 個會話至其他已授權裝置`,
    deferredBusy: (n) => `${n} 個執行中會話將在目前回合結束後自動遷移`,
    stranded: (n) => `${n} 個會話暫無其他已授權裝置可承接`,
};

const en: SessionDrainCopy = {
    prefix: 'Saved: ',
    separator: '; ',
    drained: (n) => `drained ${n} ${n === 1 ? 'session' : 'sessions'} to another authorized device`,
    deferredBusy: (n) => `${n} active ${n === 1 ? 'session' : 'sessions'} will migrate after the current turn`,
    stranded: (n) => `${n} ${n === 1 ? 'session has' : 'sessions have'} no remaining authorized device`,
};

const ja: SessionDrainCopy = {
    prefix: '保存しました: ',
    separator: '、',
    drained: (n) => `${n} 件のセッションを他の許可済みデバイスへ移行しました`,
    deferredBusy: (n) => `実行中の ${n} 件は現在のターン終了後に自動移行します`,
    stranded: (n) => `${n} 件は移行先の許可済みデバイスがありません`,
};

const de: SessionDrainCopy = {
    prefix: 'Gespeichert: ',
    separator: '; ',
    drained: (n) => `${n} ${n === 1 ? 'Sitzung' : 'Sitzungen'} auf ein anderes autorisiertes Gerät verlagert`,
    deferredBusy: (n) => `${n} aktive ${n === 1 ? 'Sitzung wechselt' : 'Sitzungen wechseln'} nach dem laufenden Schritt`,
    stranded: (n) => `${n} ${n === 1 ? 'Sitzung hat' : 'Sitzungen haben'} kein weiteres autorisiertes Gerät`,
};

const es: SessionDrainCopy = {
    prefix: 'Guardado: ',
    separator: '; ',
    drained: (n) => `${n} ${n === 1 ? 'sesión migrada' : 'sesiones migradas'} a otro dispositivo autorizado`,
    deferredBusy: (n) => `${n} ${n === 1 ? 'sesión activa migrará' : 'sesiones activas migrarán'} al terminar el turno`,
    stranded: (n) => `${n} ${n === 1 ? 'sesión quedó' : 'sesiones quedaron'} sin otro dispositivo autorizado`,
};

const fr: SessionDrainCopy = {
    prefix: 'Enregistré : ',
    separator: ' ; ',
    drained: (n) => `${n} ${n === 1 ? 'session transférée' : 'sessions transférées'} vers un autre appareil autorisé`,
    deferredBusy: (n) => `${n} ${n === 1 ? 'session active migrera' : 'sessions actives migreront'} après le tour en cours`,
    stranded: (n) => `${n} ${n === 1 ? 'session n’a' : 'sessions n’ont'} aucun autre appareil autorisé`,
};

const ru: SessionDrainCopy = {
    prefix: 'Сохранено: ',
    separator: '; ',
    drained: (n) => `перенесено сессий на другие доступные устройства: ${n}`,
    deferredBusy: (n) => `активных сессий перенесутся после текущего шага: ${n}`,
    stranded: (n) => `сессий без других доступных устройств: ${n}`,
};

export const SESSION_DRAIN_COPY: Record<SupportedLanguage, SessionDrainCopy> = {
    en,
    'zh-Hans': zhHans,
    'zh-SG': zhHans,
    'zh-TW': zhTrad,
    'zh-HK': zhHk,
    'zh-MO': zhHk,
    ja,
    de,
    es,
    fr,
    ru,
};

export function mergeClientDrainSummaries(
    ...summaries: Array<MachineRevocationDrainSummary | null | undefined>
): MachineRevocationDrainSummary | null {
    let drained = 0;
    let deferredBusy = 0;
    let stranded = 0;
    let stoppedRunners = 0;
    const targets = new Set<string>();
    for (const s of summaries) {
        if (!s) continue;
        drained += s.drained ?? 0;
        deferredBusy += s.deferredBusy ?? 0;
        stranded += s.stranded ?? 0;
        stoppedRunners += s.stoppedRunners ?? 0;
        for (const id of s.targetMachineIds ?? []) {
            if (id) targets.add(id);
        }
    }
    if (drained === 0 && deferredBusy === 0 && stranded === 0) return null;
    return {
        drained,
        deferredBusy,
        stranded,
        stoppedRunners,
        targetMachineIds: Array.from(targets),
    };
}

export function formatMachineRevocationDrainNotice(
    summary: MachineRevocationDrainSummary | null | undefined,
    language: SupportedLanguage = getCurrentLanguage(),
): string | null {
    if (!summary) return null;
    const copy = SESSION_DRAIN_COPY[language] ?? SESSION_DRAIN_COPY.en;
    const parts: string[] = [];
    if (summary.drained > 0) parts.push(copy.drained(summary.drained));
    if (summary.deferredBusy > 0) parts.push(copy.deferredBusy(summary.deferredBusy));
    if (summary.stranded > 0) parts.push(copy.stranded(summary.stranded));
    if (parts.length === 0) return null;
    return `${copy.prefix}${parts.join(copy.separator)}`;
}
