/**
 * Copy specific to the pending-approval screen (onboarding steps and quiet status lines).
 * Wording shared with other screens (title, body, buttons) stays in the translation files.
 */
import type { SupportedLanguage } from '@/text/_all';

export interface PendingApprovalCopy {
    stepVerified: string;
    stepWaiting: string;
    stepEnter: string;
    stepsLabel: string;
    accountLabel: string;
    autoRefresh: string;
}

const en: PendingApprovalCopy = {
    stepVerified: 'Identity verified',
    stepWaiting: 'Waiting for admin permissions',
    stepEnter: 'Enter workspace automatically',
    stepsLabel: 'Onboarding progress',
    accountLabel: 'Signed-in account',
    autoRefresh: 'Checks again automatically every 20 seconds',
};

const zhHans: PendingApprovalCopy = {
    stepVerified: '身份已验证',
    stepWaiting: '等待管理员分配权限',
    stepEnter: '自动进入工作区',
    stepsLabel: '开通进度',
    accountLabel: '当前登录账号',
    autoRefresh: '每 20 秒自动重新检查',
};

const zhHant: PendingApprovalCopy = {
    stepVerified: '身分已驗證',
    stepWaiting: '等待管理員分配權限',
    stepEnter: '自動進入工作區',
    stepsLabel: '開通進度',
    accountLabel: '目前登入帳號',
    autoRefresh: '每 20 秒自動重新檢查',
};

export const PENDING_APPROVAL_COPY: Record<SupportedLanguage, PendingApprovalCopy> = {
    en,
    'zh-Hans': zhHans,
    'zh-SG': zhHans,
    'zh-TW': zhHant,
    'zh-HK': zhHant,
    'zh-MO': zhHant,
    ja: {
        stepVerified: '本人確認が完了',
        stepWaiting: '管理者の権限付与を待機中',
        stepEnter: 'ワークスペースへ自動で移動',
        stepsLabel: '利用開始までの進行状況',
        accountLabel: 'サインイン中のアカウント',
        autoRefresh: '20秒ごとに自動で再確認します',
    },
    fr: {
        stepVerified: 'Identité vérifiée',
        stepWaiting: "En attente des autorisations de l'administrateur",
        stepEnter: "Accès automatique à l'espace de travail",
        stepsLabel: "Progression de l'activation",
        accountLabel: 'Compte connecté',
        autoRefresh: 'Nouvelle vérification automatique toutes les 20 secondes',
    },
    de: {
        stepVerified: 'Identität bestätigt',
        stepWaiting: 'Warten auf Berechtigungen durch den Admin',
        stepEnter: 'Automatischer Zugang zum Arbeitsbereich',
        stepsLabel: 'Fortschritt der Freischaltung',
        accountLabel: 'Angemeldetes Konto',
        autoRefresh: 'Automatische Prüfung alle 20 Sekunden',
    },
    es: {
        stepVerified: 'Identidad verificada',
        stepWaiting: 'Esperando permisos del administrador',
        stepEnter: 'Acceso automático al espacio de trabajo',
        stepsLabel: 'Progreso de activación',
        accountLabel: 'Cuenta conectada',
        autoRefresh: 'Se vuelve a comprobar automáticamente cada 20 segundos',
    },
    ru: {
        stepVerified: 'Личность подтверждена',
        stepWaiting: 'Ожидание прав от администратора',
        stepEnter: 'Автоматический вход в рабочее пространство',
        stepsLabel: 'Ход подключения',
        accountLabel: 'Текущая учётная запись',
        autoRefresh: 'Автоматическая проверка каждые 20 секунд',
    },
};

export function getPendingApprovalCopy(language: SupportedLanguage | string): PendingApprovalCopy {
    return (PENDING_APPROVAL_COPY as Record<string, PendingApprovalCopy>)[language] ?? en;
}
