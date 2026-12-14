/**
 * Localized copy for 1-click default member approval, follow-default syncing,
 * and default-preset application across all 11 supported app languages.
 */
import type { SupportedLanguage } from '@/text/_all';
import { getCurrentLanguage } from '@/text';

export interface MemberApprovalCopy {
    quickApprove: string;
    customizeApprove: string;
    quickReject: string;
    defaultPresetPrefix: string;
    syncDefaultsChip: string;
    syncedWithDefaults: string;
    customizedFromDefaults: string;
    applyDefaultsToMember: string;
    appliedDefaultsToast: string;
    hostsCount: (count: number) => string;
    extensionsCount: (count: number) => string;
}

const zhHans: MemberApprovalCopy = {
    quickApprove: '按默认配置一键启用',
    customizeApprove: '自定义权限',
    quickReject: '拒绝',
    defaultPresetPrefix: '默认配置',
    syncDefaultsChip: '一键跟随默认勾选',
    syncedWithDefaults: '已与新成员默认配置同步',
    customizedFromDefaults: '已在默认配置基础上自定义调整',
    applyDefaultsToMember: '一键套用默认配置',
    appliedDefaultsToast: '已按新成员默认配置勾选，点保存即可生效',
    hostsCount: (count) => `${count} 台宿主机`,
    extensionsCount: (count) => `${count} 项扩展`,
};

const zhTrad: MemberApprovalCopy = {
    quickApprove: '按預設配置一鍵啟用',
    customizeApprove: '自訂權限',
    quickReject: '拒絕',
    defaultPresetPrefix: '預設配置',
    syncDefaultsChip: '一鍵跟隨預設勾選',
    syncedWithDefaults: '已與新成員預設配置同步',
    customizedFromDefaults: '已在預設配置基礎上自訂調整',
    applyDefaultsToMember: '一鍵套用預設配置',
    appliedDefaultsToast: '已按新成員預設配置勾選，點擊儲存即可生效',
    hostsCount: (count) => `${count} 台宿主機`,
    extensionsCount: (count) => `${count} 項擴充`,
};

const zhHk: MemberApprovalCopy = {
    quickApprove: '按預設配置一鍵啟用',
    customizeApprove: '自訂權限',
    quickReject: '拒絕',
    defaultPresetPrefix: '預設配置',
    syncDefaultsChip: '一鍵跟隨預設勾選',
    syncedWithDefaults: '已與新成員預設配置同步',
    customizedFromDefaults: '已在預設配置基礎上自訂調整',
    applyDefaultsToMember: '一鍵套用預設配置',
    appliedDefaultsToast: '已按新成員預設配置勾選，點儲存即可生效',
    hostsCount: (count) => `${count} 部宿主機`,
    extensionsCount: (count) => `${count} 項擴充`,
};

const en: MemberApprovalCopy = {
    quickApprove: 'Approve with defaults',
    customizeApprove: 'Customize',
    quickReject: 'Reject',
    defaultPresetPrefix: 'Default preset',
    syncDefaultsChip: 'Sync to defaults',
    syncedWithDefaults: 'Matches saved team defaults',
    customizedFromDefaults: 'Customized on top of team defaults',
    applyDefaultsToMember: 'Apply defaults',
    appliedDefaultsToast: 'Filled from team defaults — click Save to apply',
    hostsCount: (count) => `${count} ${count === 1 ? 'host' : 'hosts'}`,
    extensionsCount: (count) => `${count} ${count === 1 ? 'extension' : 'extensions'}`,
};

const ja: MemberApprovalCopy = {
    quickApprove: 'デフォルト設定で承認',
    customizeApprove: '権限をカスタム',
    quickReject: '拒否',
    defaultPresetPrefix: 'デフォルト設定',
    syncDefaultsChip: 'デフォルトに合わせる',
    syncedWithDefaults: 'チームのデフォルト設定と一致しています',
    customizedFromDefaults: 'デフォルト設定から一部変更されています',
    applyDefaultsToMember: 'デフォルトを適用',
    appliedDefaultsToast: 'デフォルト設定を反映しました。保存すると確定します',
    hostsCount: (count) => `ホスト ${count} 台`,
    extensionsCount: (count) => `拡張 ${count} 件`,
};

const de: MemberApprovalCopy = {
    quickApprove: 'Mit Standard freigeben',
    customizeApprove: 'Anpassen',
    quickReject: 'Ablehnen',
    defaultPresetPrefix: 'Standardprofil',
    syncDefaultsChip: 'Standard übernehmen',
    syncedWithDefaults: 'Entspricht dem gespeicherten Standardprofil',
    customizedFromDefaults: 'Gegenüber dem Standardprofil angepasst',
    applyDefaultsToMember: 'Standard anwenden',
    appliedDefaultsToast: 'Standardprofil übernommen — zum Speichern bestätigen',
    hostsCount: (count) => `${count} Hosts`,
    extensionsCount: (count) => `${count} Erweiterungen`,
};

const es: MemberApprovalCopy = {
    quickApprove: 'Aprobar con perfil predeterminado',
    customizeApprove: 'Personalizar',
    quickReject: 'Rechazar',
    defaultPresetPrefix: 'Perfil predeterminado',
    syncDefaultsChip: 'Sincronizar con predeterminado',
    syncedWithDefaults: 'Coincide con el perfil predeterminado',
    customizedFromDefaults: 'Personalizado sobre el perfil predeterminado',
    applyDefaultsToMember: 'Aplicar predeterminado',
    appliedDefaultsToast: 'Cargado desde el perfil predeterminado — pulsa Guardar',
    hostsCount: (count) => `${count} hosts`,
    extensionsCount: (count) => `${count} extensiones`,
};

const fr: MemberApprovalCopy = {
    quickApprove: 'Approuver par défaut',
    customizeApprove: 'Personnaliser',
    quickReject: 'Refuser',
    defaultPresetPrefix: 'Profil par défaut',
    syncDefaultsChip: 'Suivre le profil par défaut',
    syncedWithDefaults: 'Identique au profil par défaut',
    customizedFromDefaults: 'Personnalisé à partir du profil par défaut',
    applyDefaultsToMember: 'Appliquer le défaut',
    appliedDefaultsToast: 'Profil par défaut chargé — cliquez sur Enregistrer',
    hostsCount: (count) => `${count} hôtes`,
    extensionsCount: (count) => `${count} extensions`,
};

const ru: MemberApprovalCopy = {
    quickApprove: 'Одобрить по умолчанию',
    customizeApprove: 'Настроить',
    quickReject: 'Отклонить',
    defaultPresetPrefix: 'Профиль по умолчанию',
    syncDefaultsChip: 'Синхронизировать с профилем',
    syncedWithDefaults: 'Совпадает с профилем по умолчанию',
    customizedFromDefaults: 'Изменено относительно профиля по умолчанию',
    applyDefaultsToMember: 'Применить профиль',
    appliedDefaultsToast: 'Заполнено по умолчанию — нажмите «Сохранить»',
    hostsCount: (count) => `Хостов: ${count}`,
    extensionsCount: (count) => `Расширений: ${count}`,
};

export const MEMBER_APPROVAL_COPY: Record<SupportedLanguage, MemberApprovalCopy> = {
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

export function getMemberApprovalCopy(language: SupportedLanguage = getCurrentLanguage()): MemberApprovalCopy {
    return MEMBER_APPROVAL_COPY[language] ?? MEMBER_APPROVAL_COPY.en;
}
