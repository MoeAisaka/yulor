/**
 * Copy for tools that bring themselves up to date (v2.10.42), in all 11 app
 * languages. `Record<SupportedLanguage, …>` makes a missing locale a type error.
 * Latin and Cyrillic locales carry no CJK.
 */
import { getCurrentLanguage } from '@/text';
import type { SupportedLanguage } from '@/text/_all';

export interface McpSyncCopy {
    /** Beside the composer while a message waits for its tools. */
    syncing: string;
    cancel: string;
    /** The message goes out anyway; `names` are the tools that did not start. */
    toolsFailed: (names: string) => string;
    failed: string;
    timeout: string;
    localMode: string;
    /** Notes after a change. */
    savedNextTurn: string;
    toolsBeforeNextMessage: string;
    /** The running agent is too old to follow along by itself. */
    needsSync: string;
    syncNow: string;
    syncingNow: string;
    pendingShort: string;
    updateShort: string;
}

const en: McpSyncCopy = {
    syncing: 'Syncing latest tools…',
    cancel: 'Cancel',
    toolsFailed: (names) => `Could not start ${names}. Sending with the current tools; refresh from ··· to retry`,
    failed: 'Tools not updated. Sending with the current ones; refresh from ··· to retry',
    timeout: 'Tools are taking too long. Sending with the current ones; refresh from ··· to retry',
    localMode: 'This session is being used on its device. Sending with the current tools',
    savedNextTurn: 'Saved — applies automatically on next turn',
    toolsBeforeNextMessage: 'Tools updated — syncs automatically before next message',
    needsSync: 'Saved — the agent in this session needs one sync',
    syncNow: 'Sync now',
    syncingNow: 'Syncing…',
    pendingShort: 'syncs before next message',
    updateShort: 'update available',
};

const zhHans: McpSyncCopy = {
    syncing: '正在同步最新工具配置…',
    cancel: '取消',
    toolsFailed: (names) => `${names} 启动失败，消息已按当前配置发送；可在 ··· 中刷新重试`,
    failed: '工具配置未更新，消息已按当前配置发送；可在 ··· 中刷新重试',
    timeout: '工具同步超时，消息已按当前配置发送；可在 ··· 中刷新重试',
    localMode: '会话正在设备本地使用，消息已按当前配置发送',
    savedNextTurn: '已保存，下一轮对话自动生效',
    toolsBeforeNextMessage: '工具配置已更新，下一条消息前自动同步',
    needsSync: '已保存，当前会话的 Agent 需同步一次',
    syncNow: '立即同步',
    syncingNow: '同步中…',
    pendingShort: '下一条消息前自动同步',
    updateShort: '有更新可同步',
};

const zhTW: McpSyncCopy = {
    syncing: '正在同步最新工具設定…',
    cancel: '取消',
    toolsFailed: (names) => `${names} 啟動失敗，訊息已按目前設定傳送；可在 ··· 中重新整理後重試`,
    failed: '工具設定未更新，訊息已按目前設定傳送；可在 ··· 中重新整理後重試',
    timeout: '工具同步逾時，訊息已按目前設定傳送；可在 ··· 中重新整理後重試',
    localMode: '工作階段正在裝置本機使用，訊息已按目前設定傳送',
    savedNextTurn: '已儲存，下一輪對話自動生效',
    toolsBeforeNextMessage: '工具設定已更新，下一則訊息前自動同步',
    needsSync: '已儲存，目前工作階段的 Agent 需同步一次',
    syncNow: '立即同步',
    syncingNow: '同步中…',
    pendingShort: '下一則訊息前自動同步',
    updateShort: '有更新可同步',
};

const ja: McpSyncCopy = {
    syncing: '最新のツール設定を同期中…',
    cancel: 'キャンセル',
    toolsFailed: (names) => `${names} を起動できません。現在のツールで送信します。··· から更新して再試行できます`,
    failed: 'ツールを更新できません。現在の設定で送信します。··· から更新して再試行できます',
    timeout: 'ツールの同期に時間がかかっています。現在の設定で送信します。··· から再試行できます',
    localMode: 'このセッションはデバイス上で使用中です。現在のツールで送信します',
    savedNextTurn: '保存しました。次のターンから自動で反映されます',
    toolsBeforeNextMessage: 'ツールを更新しました。次のメッセージの前に自動で同期します',
    needsSync: '保存しました。このセッションのエージェントは一度同期が必要です',
    syncNow: '今すぐ同期',
    syncingNow: '同期中…',
    pendingShort: '次のメッセージの前に同期',
    updateShort: '更新があります',
};

const de: McpSyncCopy = {
    syncing: 'Neueste Tools werden synchronisiert…',
    cancel: 'Abbrechen',
    toolsFailed: (names) => `${names} konnte nicht starten. Senden mit den aktuellen Tools; erneut versuchen über ···`,
    failed: 'Tools nicht aktualisiert. Senden mit den aktuellen; erneut versuchen über ···',
    timeout: 'Tools brauchen zu lange. Senden mit den aktuellen; erneut versuchen über ···',
    localMode: 'Diese Sitzung wird auf dem Gerät genutzt. Senden mit den aktuellen Tools',
    savedNextTurn: 'Gespeichert — gilt automatisch ab der nächsten Runde',
    toolsBeforeNextMessage: 'Tools aktualisiert — Synchronisierung vor der nächsten Nachricht',
    needsSync: 'Gespeichert — der Agent dieser Sitzung braucht eine Synchronisierung',
    syncNow: 'Jetzt synchronisieren',
    syncingNow: 'Synchronisiert…',
    pendingShort: 'Synchronisierung vor der nächsten Nachricht',
    updateShort: 'Aktualisierung verfügbar',
};

const es: McpSyncCopy = {
    syncing: 'Sincronizando las herramientas…',
    cancel: 'Cancelar',
    toolsFailed: (names) => `No se pudo iniciar ${names}. Se envía con las herramientas actuales; reintenta desde ···`,
    failed: 'Herramientas sin actualizar. Se envía con las actuales; reintenta desde ···',
    timeout: 'Las herramientas tardan demasiado. Se envía con las actuales; reintenta desde ···',
    localMode: 'Esta sesión se está usando en su dispositivo. Se envía con las herramientas actuales',
    savedNextTurn: 'Guardado: se aplica en el próximo turno',
    toolsBeforeNextMessage: 'Herramientas actualizadas: se sincronizan antes del próximo mensaje',
    needsSync: 'Guardado: el agente de esta sesión necesita sincronizarse una vez',
    syncNow: 'Sincronizar ahora',
    syncingNow: 'Sincronizando…',
    pendingShort: 'se sincroniza antes del próximo mensaje',
    updateShort: 'actualización disponible',
};

const fr: McpSyncCopy = {
    syncing: 'Synchronisation des outils…',
    cancel: 'Annuler',
    toolsFailed: (names) => `Impossible de démarrer ${names}. Envoi avec les outils actuels ; réessayez depuis ···`,
    failed: 'Outils non mis à jour. Envoi avec les outils actuels ; réessayez depuis ···',
    timeout: 'Les outils tardent trop. Envoi avec les outils actuels ; réessayez depuis ···',
    localMode: 'Cette session est utilisée sur son appareil. Envoi avec les outils actuels',
    savedNextTurn: 'Enregistré — appliqué au prochain tour',
    toolsBeforeNextMessage: 'Outils mis à jour — synchronisés avant le prochain message',
    needsSync: "Enregistré — l'agent de cette session doit être synchronisé une fois",
    syncNow: 'Synchroniser',
    syncingNow: 'Synchronisation…',
    pendingShort: 'synchronisé avant le prochain message',
    updateShort: 'mise à jour disponible',
};

const ru: McpSyncCopy = {
    syncing: 'Синхронизация инструментов…',
    cancel: 'Отмена',
    toolsFailed: (names) => `Не удалось запустить ${names}. Отправляем с текущими инструментами; повторить можно в ···`,
    failed: 'Инструменты не обновлены. Отправляем с текущими; повторить можно в ···',
    timeout: 'Инструменты не успели обновиться. Отправляем с текущими; повторить можно в ···',
    localMode: 'Сессия используется на устройстве. Отправляем с текущими инструментами',
    savedNextTurn: 'Сохранено — применится со следующего хода',
    toolsBeforeNextMessage: 'Инструменты обновлены — синхронизация перед следующим сообщением',
    needsSync: 'Сохранено — агенту этой сессии нужна одна синхронизация',
    syncNow: 'Синхронизировать',
    syncingNow: 'Синхронизация…',
    pendingShort: 'синхронизация перед следующим сообщением',
    updateShort: 'доступно обновление',
};

export const MCP_SYNC_COPY: Record<SupportedLanguage, McpSyncCopy> = {
    en, 'zh-Hans': zhHans, 'zh-SG': zhHans, 'zh-TW': zhTW, 'zh-HK': zhTW, 'zh-MO': zhTW, ja, de, es, fr, ru,
};

export function getMcpSyncCopy(language: string | null | undefined = getCurrentLanguage()): McpSyncCopy {
    if (language === 'zh-Hant') return zhTW;
    return (language && MCP_SYNC_COPY[language as SupportedLanguage]) || en;
}
