/**
 * Localized micro-feedback copy for composer send and turn-queue actions
 * across all 11 supported languages.
 */
import type { SupportedLanguage } from '@/text/_all';

export interface QueueFeedbackCopy {
    sending: string;
    sendingAttachments: string;
    queueing: string;
    sent: string;
    queued: string;
    steering: string;
    steered: string;
    promoting: string;
    promoted: string;
    withdrawing: string;
    withdrawn: string;
    holding: string;
    saving: string;
    switchingMode: string;
    kindRoutine: string;
    attachmentOnlyPreview: (count: number) => string;
}

const zhHans: QueueFeedbackCopy = {
    sending: '正在发送…',
    sendingAttachments: '正在上传附件并发送…',
    queueing: '正在加入排队…',
    sent: '已发送',
    queued: '已加入排队',
    steering: '引导中…',
    steered: '已送入引导',
    promoting: '插入中…',
    promoted: '已请求插入',
    withdrawing: '撤回中…',
    withdrawn: '已撤回',
    holding: '锁定中…',
    saving: '保存中…',
    switchingMode: '切换中…',
    kindRoutine: '定时巡检',
    attachmentOnlyPreview: (count) => (count > 1 ? `附件 × ${count}` : '附件'),
};

const zhHant: QueueFeedbackCopy = {
    sending: '正在傳送…',
    sendingAttachments: '正在上傳附件並傳送…',
    queueing: '正在加入排隊…',
    sent: '已傳送',
    queued: '已加入排隊',
    steering: '引導中…',
    steered: '已送入引導',
    promoting: '插入中…',
    promoted: '已請求插入',
    withdrawing: '撤回中…',
    withdrawn: '已撤回',
    holding: '鎖定中…',
    saving: '儲存中…',
    switchingMode: '切換中…',
    kindRoutine: '定時巡檢',
    attachmentOnlyPreview: (count) => (count > 1 ? `附件 × ${count}` : '附件'),
};

const en: QueueFeedbackCopy = {
    sending: 'Sending…',
    sendingAttachments: 'Uploading & sending…',
    queueing: 'Queueing…',
    sent: 'Sent',
    queued: 'Queued',
    steering: 'Steering…',
    steered: 'Steered',
    promoting: 'Interrupting…',
    promoted: 'Inserted',
    withdrawing: 'Withdrawing…',
    withdrawn: 'Withdrawn',
    holding: 'Pausing…',
    saving: 'Saving…',
    switchingMode: 'Updating…',
    kindRoutine: 'Scheduled routine',
    attachmentOnlyPreview: (count) => (count > 1 ? `Attachments (${count})` : 'Attachment'),
};

const ja: QueueFeedbackCopy = {
    sending: '送信中…',
    sendingAttachments: '添付をアップロードして送信中…',
    queueing: 'キューに追加中…',
    sent: '送信済み',
    queued: 'キューに追加済み',
    steering: 'ガイド送信中…',
    steered: 'ガイド反映済み',
    promoting: '割り込み中…',
    promoted: '割り込み要求済み',
    withdrawing: '取り消し中…',
    withdrawn: '取り消し済み',
    holding: '一時停止中…',
    saving: '保存中…',
    switchingMode: '切り替え中…',
    kindRoutine: '定期巡回',
    attachmentOnlyPreview: (count) => (count > 1 ? `添付 × ${count}` : '添付'),
};

const es: QueueFeedbackCopy = {
    sending: 'Enviando…',
    sendingAttachments: 'Subiendo y enviando…',
    queueing: 'Encolando…',
    sent: 'Enviado',
    queued: 'En cola',
    steering: 'Guiando…',
    steered: 'Guiado',
    promoting: 'Interrumpiendo…',
    promoted: 'Insertado',
    withdrawing: 'Retirando…',
    withdrawn: 'Retirado',
    holding: 'Pausando…',
    saving: 'Guardando…',
    switchingMode: 'Cambiando…',
    kindRoutine: 'Rutina programada',
    attachmentOnlyPreview: (count) => (count > 1 ? `Adjuntos (${count})` : 'Adjunto'),
};

const de: QueueFeedbackCopy = {
    sending: 'Wird gesendet…',
    sendingAttachments: 'Wird hochgeladen…',
    queueing: 'Wird eingereiht…',
    sent: 'Gesendet',
    queued: 'Eingereiht',
    steering: 'Wird geleitet…',
    steered: 'Geleitet',
    promoting: 'Unterbricht…',
    promoted: 'Eingeschoben',
    withdrawing: 'Wird entfernt…',
    withdrawn: 'Entfernt',
    holding: 'Wird pausiert…',
    saving: 'Wird gespeichert…',
    switchingMode: 'Wird geändert…',
    kindRoutine: 'Geplante Routine',
    attachmentOnlyPreview: (count) => (count > 1 ? `Anhänge (${count})` : 'Anhang'),
};

const fr: QueueFeedbackCopy = {
    sending: 'Envoi…',
    sendingAttachments: 'Téléversement et envoi…',
    queueing: 'Mise en file…',
    sent: 'Envoyé',
    queued: 'En file',
    steering: 'Guidage…',
    steered: 'Guidé',
    promoting: 'Interruption…',
    promoted: 'Inséré',
    withdrawing: 'Retrait…',
    withdrawn: 'Retiré',
    holding: 'Mise en pause…',
    saving: 'Enregistrement…',
    switchingMode: 'Mise à jour…',
    kindRoutine: 'Routine planifiée',
    attachmentOnlyPreview: (count) => (count > 1 ? `Pièces jointes (${count})` : 'Pièce jointe'),
};

const ru: QueueFeedbackCopy = {
    sending: 'Отправка…',
    sendingAttachments: 'Загрузка и отправка…',
    queueing: 'В очередь…',
    sent: 'Отправлено',
    queued: 'В очереди',
    steering: 'Направление…',
    steered: 'Направлено',
    promoting: 'Прерывание…',
    promoted: 'Вставлено',
    withdrawing: 'Отзыв…',
    withdrawn: 'Отозвано',
    holding: 'Пауза…',
    saving: 'Сохранение…',
    switchingMode: 'Обновление…',
    kindRoutine: 'Плановая задача',
    attachmentOnlyPreview: (count) => (count > 1 ? `Вложения (${count})` : 'Вложение'),
};

export const QUEUE_FEEDBACK_COPY: Record<SupportedLanguage, QueueFeedbackCopy> = {
    en,
    'zh-Hans': zhHans,
    'zh-SG': zhHans,
    'zh-TW': zhHant,
    'zh-HK': zhHant,
    'zh-MO': zhHant,
    ja,
    es,
    de,
    fr,
    ru,
};

export function getQueueFeedbackCopy(language: SupportedLanguage): QueueFeedbackCopy {
    return QUEUE_FEEDBACK_COPY[language] ?? en;
}
