/**
 * Copy for the capability tiers, kept beside the tier logic in all 11 app
 * languages. `Record<SupportedLanguage, …>` makes a missing locale a type error.
 */
import type { SupportedLanguage } from '@/text/_all';
import type { YulorTierId, YulorTierSummary, YulorTierUpgradeAction } from './yulorTier';

export interface YulorTierText {
    title: string;
    badge: string;
    summary: string;
    bullets: [string, string, string];
}

export interface YulorTierCopy {
    dialogTitle: string;
    tiers: Record<YulorTierId, YulorTierText>;
    /** State chips inside the progression. */
    state: { current: string; unlocked: string; next: string; locked: string };
    /** Primary button in the tier dialog. */
    cta: Record<YulorTierUpgradeAction, string>;
    /** Short action pill on the summary card. */
    pill: Record<YulorTierUpgradeAction, string>;
    /** Shown until the bindings have been read (or when they cannot be). */
    unknownTitle: string;
    unknownStatus: string;
    unknownPill: string;
    statusBasic: string;
    statusPlus: (devices: number) => string;
    statusPro: (companions: number, devices: number) => string;
    statusOutdated: (outdated: number) => string;
}

const zhHans: YulorTierCopy = {
    dialogTitle: 'Yulor 能力版本',
    tiers: {
        basic: {
            title: 'Yulor 基础版',
            badge: '基础版',
            summary: '开箱即用云端对话与共享宿主机协作',
            bullets: ['开箱即用的云端对话', '在共享宿主机上协作', '无需安装任何组件'],
        },
        plus: {
            title: 'Yulor 进阶版',
            badge: '进阶版',
            summary: '绑定个人电脑免密 SSH，Agent 可直接操作你的电脑',
            bullets: ['个人电脑免密 SSH 绑定', 'Agent 直接在你的电脑执行命令', '读写你电脑上的项目文件'],
        },
        pro: {
            title: 'Yulor 专业版',
            badge: '专业版',
            summary: '为全部已绑个人电脑安装 Yulor 增强组件，解锁原生能力',
            bullets: ['原生极速文件与 Git 操作', '本地服务预览', '桌面与浏览器协作'],
        },
    },
    state: { current: '当前', unlocked: '已解锁', next: '下一步', locked: '未解锁' },
    cta: {
        ssh: '一键绑定电脑，升级进阶版',
        companion: '一键安装增强组件，升级专业版',
        upgrade_companion: '一键升级增强组件到最新',
        manage: '管理已绑电脑与安全策略',
    },
    pill: { ssh: '一键升档', companion: '一键升档', upgrade_companion: '可升级', manage: '管理' },
    unknownTitle: 'Yulor 能力版本',
    unknownStatus: '查看个人电脑能力',
    unknownPill: '查看',
    statusBasic: '尚未绑定个人电脑',
    statusPlus: (devices) => `已绑定 ${devices} 台电脑`,
    statusPro: (companions, devices) => `增强组件 ${companions}/${devices} 台`,
    statusOutdated: (outdated) => `${outdated} 台增强组件可升级`,
};

const zhHant: YulorTierCopy = {
    dialogTitle: 'Yulor 能力版本',
    tiers: {
        basic: {
            title: 'Yulor 基礎版',
            badge: '基礎版',
            summary: '開箱即用的雲端對話與共用主機協作',
            bullets: ['開箱即用的雲端對話', '在共用主機上協作', '無需安裝任何元件'],
        },
        plus: {
            title: 'Yulor 進階版',
            badge: '進階版',
            summary: '綁定個人電腦免密 SSH，Agent 可直接操作你的電腦',
            bullets: ['個人電腦免密 SSH 綁定', 'Agent 直接在你的電腦執行命令', '讀寫你電腦上的專案檔案'],
        },
        pro: {
            title: 'Yulor 專業版',
            badge: '專業版',
            summary: '為全部已綁定個人電腦安裝 Yulor 增強元件，解鎖原生能力',
            bullets: ['原生極速檔案與 Git 操作', '本機服務預覽', '桌面與瀏覽器協作'],
        },
    },
    state: { current: '目前', unlocked: '已解鎖', next: '下一步', locked: '未解鎖' },
    cta: {
        ssh: '一鍵綁定電腦，升級進階版',
        companion: '一鍵安裝增強元件，升級專業版',
        upgrade_companion: '一鍵升級增強元件到最新版',
        manage: '管理已綁定電腦與安全策略',
    },
    pill: { ssh: '一鍵升級', companion: '一鍵升級', upgrade_companion: '可更新', manage: '管理' },
    unknownTitle: 'Yulor 能力版本',
    unknownStatus: '查看個人電腦能力',
    unknownPill: '查看',
    statusBasic: '尚未綁定個人電腦',
    statusPlus: (devices) => `已綁定 ${devices} 部電腦`,
    statusPro: (companions, devices) => `增強元件 ${companions}/${devices} 部`,
    statusOutdated: (outdated) => `${outdated} 部增強元件可更新`,
};

const en: YulorTierCopy = {
    dialogTitle: 'Yulor editions',
    tiers: {
        basic: {
            title: 'Yulor Basic',
            badge: 'Basic',
            summary: 'Cloud chat and shared-host collaboration, ready to use',
            bullets: ['Cloud chat out of the box', 'Collaborate on shared hosts', 'Nothing to install'],
        },
        plus: {
            title: 'Yulor Plus',
            badge: 'Plus',
            summary: 'Bind your PC over passwordless SSH so agents can work on it',
            bullets: ['Passwordless SSH to your own PC', 'Agents run commands on your PC', 'Read and write your local projects'],
        },
        pro: {
            title: 'Yulor Pro',
            badge: 'Pro',
            summary: 'Install Yulor Companion on every bound PC to unlock native capabilities',
            bullets: ['Fast native file and Git operations', 'Preview local services', 'Desktop and browser collaboration'],
        },
    },
    state: { current: 'Current', unlocked: 'Unlocked', next: 'Next', locked: 'Locked' },
    cta: {
        ssh: 'Bind a PC and upgrade to Plus',
        companion: 'Install Companion and upgrade to Pro',
        upgrade_companion: 'Update Companion to the latest',
        manage: 'Manage bound PCs and security',
    },
    pill: { ssh: 'Upgrade', companion: 'Upgrade', upgrade_companion: 'Update', manage: 'Manage' },
    unknownTitle: 'Yulor editions',
    unknownStatus: 'PC capabilities',
    unknownPill: 'View',
    statusBasic: 'No PC bound yet',
    statusPlus: (devices) => `PCs bound: ${devices}`,
    statusPro: (companions, devices) => `Companion on ${companions}/${devices} PCs`,
    statusOutdated: (outdated) => `Companion updates: ${outdated}`,
};

const ja: YulorTierCopy = {
    dialogTitle: 'Yulor のエディション',
    tiers: {
        basic: {
            title: 'Yulor ベーシック版',
            badge: 'ベーシック版',
            summary: 'すぐに使えるクラウド対話と共有ホストでの共同作業',
            bullets: ['すぐに使えるクラウド対話', '共有ホストで共同作業', 'インストール不要'],
        },
        plus: {
            title: 'Yulor プラス版',
            badge: 'プラス版',
            summary: 'パスワードなし SSH で PC を連携し、Agent が直接操作',
            bullets: ['自分の PC へのパスワードなし SSH', 'Agent が PC 上でコマンドを実行', 'PC 内のプロジェクトを読み書き'],
        },
        pro: {
            title: 'Yulor プロ版',
            badge: 'プロ版',
            summary: '連携済みのすべての PC に Yulor Companion を導入してネイティブ機能を解放',
            bullets: ['高速なネイティブのファイル・Git 操作', 'ローカルサービスのプレビュー', 'デスクトップとブラウザの連携'],
        },
    },
    state: { current: '現在', unlocked: '解放済み', next: '次の段階', locked: '未解放' },
    cta: {
        ssh: 'PC を連携してプラス版へ',
        companion: 'Companion を導入してプロ版へ',
        upgrade_companion: 'Companion を最新版に更新',
        manage: '連携済み PC とセキュリティを管理',
    },
    pill: { ssh: 'アップ', companion: 'アップ', upgrade_companion: '更新あり', manage: '管理' },
    unknownTitle: 'Yulor のエディション',
    unknownStatus: 'PC 連携の機能を確認',
    unknownPill: '確認',
    statusBasic: '個人 PC は未連携です',
    statusPlus: (devices) => `連携済み PC：${devices} 台`,
    statusPro: (companions, devices) => `Companion 導入 ${companions}/${devices} 台`,
    statusOutdated: (outdated) => `Companion の更新：${outdated} 台`,
};

const es: YulorTierCopy = {
    dialogTitle: 'Ediciones de Yulor',
    tiers: {
        basic: {
            title: 'Yulor Basic',
            badge: 'Basic',
            summary: 'Chat en la nube y colaboración en hosts compartidos, listos para usar',
            bullets: ['Chat en la nube desde el primer momento', 'Colabora en hosts compartidos', 'Sin instalar nada'],
        },
        plus: {
            title: 'Yulor Plus',
            badge: 'Plus',
            summary: 'Vincula tu PC por SSH sin contraseña para que los agentes trabajen en él',
            bullets: ['SSH sin contraseña a tu propio PC', 'Los agentes ejecutan comandos en tu PC', 'Lectura y escritura de tus proyectos'],
        },
        pro: {
            title: 'Yulor Pro',
            badge: 'Pro',
            summary: 'Instala Yulor Companion en todos los PC vinculados para desbloquear funciones nativas',
            bullets: ['Archivos y Git nativos y rápidos', 'Vista previa de servicios locales', 'Colaboración en escritorio y navegador'],
        },
    },
    state: { current: 'Actual', unlocked: 'Activado', next: 'Siguiente', locked: 'Bloqueado' },
    cta: {
        ssh: 'Vincular un PC y pasar a Plus',
        companion: 'Instalar Companion y pasar a Pro',
        upgrade_companion: 'Actualizar Companion a la última versión',
        manage: 'Gestionar PC vinculados y seguridad',
    },
    pill: { ssh: 'Mejorar', companion: 'Mejorar', upgrade_companion: 'Actualizar', manage: 'Gestionar' },
    unknownTitle: 'Ediciones de Yulor',
    unknownStatus: 'Funciones del PC',
    unknownPill: 'Ver',
    statusBasic: 'Sin PC vinculados',
    statusPlus: (devices) => `PC vinculados: ${devices}`,
    statusPro: (companions, devices) => `Companion en ${companions}/${devices} PC`,
    statusOutdated: (outdated) => `Actualizaciones: ${outdated}`,
};

const de: YulorTierCopy = {
    dialogTitle: 'Yulor-Editionen',
    tiers: {
        basic: {
            title: 'Yulor Basic',
            badge: 'Basic',
            summary: 'Cloud-Chat und Zusammenarbeit auf geteilten Hosts, sofort nutzbar',
            bullets: ['Cloud-Chat ohne Einrichtung', 'Zusammenarbeit auf geteilten Hosts', 'Keine Installation nötig'],
        },
        plus: {
            title: 'Yulor Plus',
            badge: 'Plus',
            summary: 'PC per SSH ohne Passwort verbinden, damit Agents darauf arbeiten',
            bullets: ['SSH ohne Passwort zum eigenen PC', 'Agents führen Befehle auf dem PC aus', 'Lokale Projekte lesen und schreiben'],
        },
        pro: {
            title: 'Yulor Pro',
            badge: 'Pro',
            summary: 'Yulor Companion auf allen verbundenen PCs schaltet native Funktionen frei',
            bullets: ['Schnelle native Datei- und Git-Aktionen', 'Vorschau lokaler Dienste', 'Zusammenarbeit in Desktop und Browser'],
        },
    },
    state: { current: 'Aktuell', unlocked: 'Aktiv', next: 'Als Nächstes', locked: 'Gesperrt' },
    cta: {
        ssh: 'PC verbinden und auf Plus wechseln',
        companion: 'Companion installieren und auf Pro wechseln',
        upgrade_companion: 'Companion auf die neueste Version bringen',
        manage: 'Verbundene PCs und Sicherheit verwalten',
    },
    pill: { ssh: 'Upgrade', companion: 'Upgrade', upgrade_companion: 'Update', manage: 'Verwalten' },
    unknownTitle: 'Yulor-Editionen',
    unknownStatus: 'PC-Funktionen',
    unknownPill: 'Ansehen',
    statusBasic: 'Kein PC verbunden',
    statusPlus: (devices) => `Verbundene PCs: ${devices}`,
    statusPro: (companions, devices) => `Companion auf ${companions}/${devices} PCs`,
    statusOutdated: (outdated) => `Updates: ${outdated}`,
};

const fr: YulorTierCopy = {
    dialogTitle: 'Éditions de Yulor',
    tiers: {
        basic: {
            title: 'Yulor Basic',
            badge: 'Basic',
            summary: 'Discussion cloud et collaboration sur hôtes partagés, prêtes à l’emploi',
            bullets: ['Discussion cloud sans configuration', 'Collaboration sur des hôtes partagés', 'Rien à installer'],
        },
        plus: {
            title: 'Yulor Plus',
            badge: 'Plus',
            summary: 'Associez votre PC en SSH sans mot de passe pour que les agents y travaillent',
            bullets: ['SSH sans mot de passe vers votre PC', 'Les agents exécutent des commandes sur votre PC', 'Lecture et écriture de vos projets'],
        },
        pro: {
            title: 'Yulor Pro',
            badge: 'Pro',
            summary: 'Installez Yulor Companion sur chaque PC associé pour débloquer les fonctions natives',
            bullets: ['Fichiers et Git natifs et rapides', 'Aperçu des services locaux', 'Collaboration bureau et navigateur'],
        },
    },
    state: { current: 'Actuelle', unlocked: 'Activée', next: 'Suivante', locked: 'Verrouillée' },
    cta: {
        ssh: 'Associer un PC et passer à Plus',
        companion: 'Installer Companion et passer à Pro',
        upgrade_companion: 'Mettre Companion à jour',
        manage: 'Gérer les PC associés et la sécurité',
    },
    pill: { ssh: 'Évoluer', companion: 'Évoluer', upgrade_companion: 'Mettre à jour', manage: 'Gérer' },
    unknownTitle: 'Éditions de Yulor',
    unknownStatus: 'Fonctions du PC',
    unknownPill: 'Voir',
    statusBasic: 'Aucun PC associé',
    statusPlus: (devices) => `PC associés : ${devices}`,
    statusPro: (companions, devices) => `Companion sur ${companions}/${devices} PC`,
    statusOutdated: (outdated) => `Mises à jour : ${outdated}`,
};

const ru: YulorTierCopy = {
    dialogTitle: 'Редакции Yulor',
    tiers: {
        basic: {
            title: 'Yulor Basic',
            badge: 'Basic',
            summary: 'Облачный чат и совместная работа на общих хостах сразу после входа',
            bullets: ['Облачный чат без настройки', 'Совместная работа на общих хостах', 'Ничего не нужно устанавливать'],
        },
        plus: {
            title: 'Yulor Plus',
            badge: 'Plus',
            summary: 'Привяжите ПК по SSH без пароля, чтобы агенты работали на нём',
            bullets: ['SSH без пароля к своему ПК', 'Агенты выполняют команды на вашем ПК', 'Чтение и запись ваших проектов'],
        },
        pro: {
            title: 'Yulor Pro',
            badge: 'Pro',
            summary: 'Установите Yulor Companion на все привязанные ПК, чтобы открыть нативные возможности',
            bullets: ['Быстрые нативные операции с файлами и Git', 'Предпросмотр локальных сервисов', 'Работа с рабочим столом и браузером'],
        },
    },
    state: { current: 'Текущая', unlocked: 'Открыта', next: 'Следующая', locked: 'Закрыта' },
    cta: {
        ssh: 'Привязать ПК и перейти на Plus',
        companion: 'Установить Companion и перейти на Pro',
        upgrade_companion: 'Обновить Companion до последней версии',
        manage: 'Управлять ПК и безопасностью',
    },
    pill: { ssh: 'Повысить', companion: 'Повысить', upgrade_companion: 'Обновить', manage: 'Настроить' },
    unknownTitle: 'Редакции Yulor',
    unknownStatus: 'Что откроет ваш ПК',
    unknownPill: 'Открыть',
    statusBasic: 'ПК не привязан',
    statusPlus: (devices) => `Привязано ПК: ${devices}`,
    statusPro: (companions, devices) => `Companion на ПК: ${companions}/${devices}`,
    statusOutdated: (outdated) => `Обновлений: ${outdated}`,
};

export const YULOR_TIER_COPY: Record<SupportedLanguage, YulorTierCopy> = {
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

export function getYulorTierCopy(language: SupportedLanguage): YulorTierCopy {
    return YULOR_TIER_COPY[language] ?? en;
}

/** The one-line capability/device status shown under a tier badge. */
export function formatYulorTierStatus(copy: YulorTierCopy, summary: YulorTierSummary): string {
    if (summary.tier === 'basic') return copy.statusBasic;
    if (summary.tier === 'plus') {
        return summary.companionDeviceCount > 0
            ? copy.statusPro(summary.companionDeviceCount, summary.boundDeviceCount)
            : copy.statusPlus(summary.boundDeviceCount);
    }
    return summary.outdatedCompanionCount > 0
        ? copy.statusOutdated(summary.outdatedCompanionCount)
        : copy.statusPro(summary.companionDeviceCount, summary.boundDeviceCount);
}

/** Compact badge label for admin member lists: Basic, or Plus/Pro with Companion coverage ratio. */
export function formatYulorMemberTierBadgeLabel(
    copy: YulorTierCopy,
    tier: Pick<YulorTierSummary, 'tier' | 'boundDeviceCount' | 'companionDeviceCount'>,
): string {
    const base = copy.tiers[tier.tier].badge;
    if (tier.tier === 'basic' || tier.boundDeviceCount <= 0) return base;
    return `${base} · ${tier.companionDeviceCount}/${tier.boundDeviceCount}`;
}
