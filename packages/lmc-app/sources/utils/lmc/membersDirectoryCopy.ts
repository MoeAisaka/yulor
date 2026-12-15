/**
 * Copy for the members directory and the member detail page, in all 11 app
 * languages. `Record<SupportedLanguage, …>` makes a missing locale a type error.
 * Strings that already exist under `lmc.sharing.*` / `dingtalk.*` are reused by
 * the components, not repeated here.
 */
import type { SupportedLanguage } from '@/text/_all';

export interface MembersDirectoryCopy {
    tabMembers: string;
    tabDefaults: string;
    tabInvites: string;
    searchPlaceholder: string;
    clearSearch: string;
    filterAll: string;
    filterAttention: string;
    columnMember: string;
    columnRole: string;
    columnTier: string;
    noMatches: string;
    backToList: string;
    sectionIdentity: string;
    sectionAccess: string;
    sectionDanger: string;
    noteLabel: string;
    noteEdit: string;
    noteSave: string;
    noteClear: string;
    notePlaceholder: string;
    roleLabel: string;
    sharedResourcesHint: string;
    disableCaption: string;
    enableCaption: string;
    upgradable: string;
    dingtalkIdLabel: string;
    usernameLabel: string;
    usernameHint: string;
    usernameInvalid: string;
    usernameEdit: string;
}

const en: MembersDirectoryCopy = {
    tabMembers: 'Members',
    tabDefaults: 'Defaults',
    tabInvites: 'Invitations',
    searchPlaceholder: 'Search name, username or ID',
    clearSearch: 'Clear search',
    filterAll: 'All',
    filterAttention: 'Needs attention',
    columnMember: 'Member',
    columnRole: 'Role',
    columnTier: 'Edition',
    noMatches: 'No members match the current search and filters.',
    backToList: 'Members',
    sectionIdentity: 'Identity and account',
    sectionAccess: 'Permissions and resources',
    sectionDanger: 'Danger zone',
    noteLabel: 'Note',
    noteEdit: 'Edit',
    noteSave: 'Save',
    noteClear: 'Clear',
    notePlaceholder: 'Member note (shown in parentheses after the username)',
    roleLabel: 'Role',
    sharedResourcesHint: 'Review and change what this member shares.',
    disableCaption: 'Disabling signs this member out and blocks new sessions. Their data is kept and the account can be restored.',
    enableCaption: 'This account is disabled. Restore it to let the member sign in again.',
    upgradable: 'Upgrade available',
    dingtalkIdLabel: 'DingTalk',
    usernameLabel: 'Username',
    usernameHint: '2 to 64 characters in any language: letters, digits, . _ - and single spaces.',
    usernameInvalid: 'Use 2 to 64 letters, digits, . _ - or single spaces.',
    usernameEdit: 'Rename',
};

const zhHans: MembersDirectoryCopy = {
    tabMembers: '成员',
    tabDefaults: '默认配置',
    tabInvites: '邀请记录',
    searchPlaceholder: '搜索备注、用户名或 ID',
    clearSearch: '清除搜索',
    filterAll: '全部',
    filterAttention: '待关注 / 停用',
    columnMember: '成员',
    columnRole: '角色',
    columnTier: '能力版本',
    noMatches: '没有符合当前搜索和筛选的成员。',
    backToList: '成员列表',
    sectionIdentity: '身份与账户',
    sectionAccess: '权限与资源',
    sectionDanger: '危险操作',
    noteLabel: '备注',
    noteEdit: '编辑',
    noteSave: '保存',
    noteClear: '清除',
    notePlaceholder: '成员备注（显示在用户名后括号内）',
    roleLabel: '角色',
    sharedResourcesHint: '查看并调整该成员共享出去的资源。',
    disableCaption: '停用后该成员将被登出且无法新建会话，数据会保留，之后可随时恢复。',
    enableCaption: '该账号已停用，恢复后成员即可重新登录。',
    upgradable: '可升级',
    dingtalkIdLabel: '钉钉',
    usernameLabel: '用户名',
    usernameHint: '2–64 个字符，支持任意语言的文字、数字、. _ - 与单个空格。',
    usernameInvalid: '请输入 2–64 个字符：文字、数字、. _ - 或单个空格。',
    usernameEdit: '修改',
};

const zhHant: MembersDirectoryCopy = {
    tabMembers: '成員',
    tabDefaults: '預設配置',
    tabInvites: '邀請記錄',
    searchPlaceholder: '搜尋備註、使用者名稱或 ID',
    clearSearch: '清除搜尋',
    filterAll: '全部',
    filterAttention: '待關注 / 停用',
    columnMember: '成員',
    columnRole: '角色',
    columnTier: '能力版本',
    noMatches: '沒有符合目前搜尋和篩選的成員。',
    backToList: '成員列表',
    sectionIdentity: '身分與帳戶',
    sectionAccess: '權限與資源',
    sectionDanger: '危險操作',
    noteLabel: '備註',
    noteEdit: '編輯',
    noteSave: '儲存',
    noteClear: '清除',
    notePlaceholder: '成員備註（顯示在使用者名稱後括號內）',
    roleLabel: '角色',
    sharedResourcesHint: '檢視並調整該成員分享出去的資源。',
    disableCaption: '停用後該成員將被登出且無法新建會話，資料會保留，之後可隨時恢復。',
    enableCaption: '該帳號已停用，恢復後成員即可重新登入。',
    upgradable: '可升級',
    dingtalkIdLabel: '釘釘',
    usernameLabel: '使用者名稱',
    usernameHint: '2–64 個字元，支援任何語言的文字、數字、. _ - 與單個空格。',
    usernameInvalid: '請輸入 2–64 個字元：文字、數字、. _ - 或單個空格。',
    usernameEdit: '修改',
};

const ja: MembersDirectoryCopy = {
    tabMembers: 'メンバー',
    tabDefaults: '既定の設定',
    tabInvites: '招待履歴',
    searchPlaceholder: 'メモ・ユーザー名・ID で検索',
    clearSearch: '検索をクリア',
    filterAll: 'すべて',
    filterAttention: '要確認 / 停止中',
    columnMember: 'メンバー',
    columnRole: 'ロール',
    columnTier: 'エディション',
    noMatches: '検索条件に一致するメンバーはいません。',
    backToList: 'メンバー一覧',
    sectionIdentity: 'ID とアカウント',
    sectionAccess: '権限とリソース',
    sectionDanger: '危険な操作',
    noteLabel: 'メモ',
    noteEdit: '編集',
    noteSave: '保存',
    noteClear: 'クリア',
    notePlaceholder: 'メンバーのメモ（ユーザー名の後ろに括弧付きで表示）',
    roleLabel: 'ロール',
    sharedResourcesHint: 'このメンバーが共有しているリソースを確認・変更します。',
    disableCaption: '停止するとサインアウトされ、新しいセッションを作成できません。データは保持され、いつでも復元できます。',
    enableCaption: 'このアカウントは停止中です。復元するとメンバーは再びサインインできます。',
    upgradable: 'アップグレード可',
    dingtalkIdLabel: 'DingTalk',
    usernameLabel: 'ユーザー名',
    usernameHint: '2〜64 文字。どの言語の文字・数字・. _ - ・単一のスペースが使えます。',
    usernameInvalid: '2〜64 文字の文字・数字・. _ - ・単一のスペースで入力してください。',
    usernameEdit: '変更',
};

const de: MembersDirectoryCopy = {
    tabMembers: 'Mitglieder',
    tabDefaults: 'Standards',
    tabInvites: 'Einladungen',
    searchPlaceholder: 'Name, Benutzername oder ID suchen',
    clearSearch: 'Suche leeren',
    filterAll: 'Alle',
    filterAttention: 'Prüfen / deaktiviert',
    columnMember: 'Mitglied',
    columnRole: 'Rolle',
    columnTier: 'Edition',
    noMatches: 'Kein Mitglied passt zu Suche und Filtern.',
    backToList: 'Mitglieder',
    sectionIdentity: 'Identität und Konto',
    sectionAccess: 'Berechtigungen und Ressourcen',
    sectionDanger: 'Gefahrenzone',
    noteLabel: 'Notiz',
    noteEdit: 'Bearbeiten',
    noteSave: 'Speichern',
    noteClear: 'Löschen',
    notePlaceholder: 'Notiz zum Mitglied (in Klammern hinter dem Benutzernamen)',
    roleLabel: 'Rolle',
    sharedResourcesHint: 'Freigaben dieses Mitglieds ansehen und ändern.',
    disableCaption: 'Beim Deaktivieren wird das Mitglied abgemeldet und kann keine neuen Sitzungen starten. Die Daten bleiben erhalten, das Konto lässt sich wiederherstellen.',
    enableCaption: 'Dieses Konto ist deaktiviert. Stelle es wieder her, damit sich das Mitglied erneut anmelden kann.',
    upgradable: 'Upgrade verfügbar',
    dingtalkIdLabel: 'DingTalk',
    usernameLabel: 'Benutzername',
    usernameHint: '2 bis 64 Zeichen in beliebiger Sprache: Buchstaben, Ziffern, . _ - und einzelne Leerzeichen.',
    usernameInvalid: 'Bitte 2 bis 64 Buchstaben, Ziffern, . _ - oder einzelne Leerzeichen verwenden.',
    usernameEdit: 'Ändern',
};

const es: MembersDirectoryCopy = {
    tabMembers: 'Miembros',
    tabDefaults: 'Predeterminados',
    tabInvites: 'Invitaciones',
    searchPlaceholder: 'Buscar por nombre, usuario o ID',
    clearSearch: 'Borrar búsqueda',
    filterAll: 'Todos',
    filterAttention: 'Requieren atención',
    columnMember: 'Miembro',
    columnRole: 'Rol',
    columnTier: 'Edición',
    noMatches: 'Ningún miembro coincide con la búsqueda y los filtros.',
    backToList: 'Miembros',
    sectionIdentity: 'Identidad y cuenta',
    sectionAccess: 'Permisos y recursos',
    sectionDanger: 'Zona de peligro',
    noteLabel: 'Nota',
    noteEdit: 'Editar',
    noteSave: 'Guardar',
    noteClear: 'Borrar',
    notePlaceholder: 'Nota del miembro (se muestra entre paréntesis tras el usuario)',
    roleLabel: 'Rol',
    sharedResourcesHint: 'Revisa y cambia lo que comparte este miembro.',
    disableCaption: 'Al desactivarlo se cierra su sesión y no puede crear sesiones nuevas. Sus datos se conservan y la cuenta se puede restaurar.',
    enableCaption: 'Esta cuenta está desactivada. Restáurala para que el miembro vuelva a iniciar sesión.',
    upgradable: 'Mejora disponible',
    dingtalkIdLabel: 'DingTalk',
    usernameLabel: 'Usuario',
    usernameHint: 'De 2 a 64 caracteres en cualquier idioma: letras, dígitos, . _ - y espacios sueltos.',
    usernameInvalid: 'Usa de 2 a 64 letras, dígitos, . _ - o espacios sueltos.',
    usernameEdit: 'Cambiar',
};

const fr: MembersDirectoryCopy = {
    tabMembers: 'Membres',
    tabDefaults: 'Par défaut',
    tabInvites: 'Invitations',
    searchPlaceholder: 'Rechercher un nom, un identifiant ou un ID',
    clearSearch: 'Effacer la recherche',
    filterAll: 'Tous',
    filterAttention: 'À surveiller',
    columnMember: 'Membre',
    columnRole: 'Rôle',
    columnTier: 'Édition',
    noMatches: 'Aucun membre ne correspond à la recherche et aux filtres.',
    backToList: 'Membres',
    sectionIdentity: 'Identité et compte',
    sectionAccess: 'Autorisations et ressources',
    sectionDanger: 'Zone dangereuse',
    noteLabel: 'Note',
    noteEdit: 'Modifier',
    noteSave: 'Enregistrer',
    noteClear: 'Effacer',
    notePlaceholder: 'Note du membre (affichée entre parenthèses après l’identifiant)',
    roleLabel: 'Rôle',
    sharedResourcesHint: 'Consulter et modifier ce que ce membre partage.',
    disableCaption: 'La désactivation déconnecte le membre et bloque les nouvelles sessions. Ses données sont conservées et le compte peut être rétabli.',
    enableCaption: 'Ce compte est désactivé. Rétablissez-le pour que le membre puisse se reconnecter.',
    upgradable: 'Mise à niveau disponible',
    dingtalkIdLabel: 'DingTalk',
    usernameLabel: 'Identifiant',
    usernameHint: '2 à 64 caractères dans n’importe quelle langue : lettres, chiffres, . _ - et espaces isolés.',
    usernameInvalid: 'Utilisez 2 à 64 lettres, chiffres, . _ - ou espaces isolés.',
    usernameEdit: 'Modifier',
};

const ru: MembersDirectoryCopy = {
    tabMembers: 'Участники',
    tabDefaults: 'По умолчанию',
    tabInvites: 'Приглашения',
    searchPlaceholder: 'Поиск по имени, логину или ID',
    clearSearch: 'Очистить поиск',
    filterAll: 'Все',
    filterAttention: 'Требуют внимания',
    columnMember: 'Участник',
    columnRole: 'Роль',
    columnTier: 'Редакция',
    noMatches: 'Нет участников, подходящих под поиск и фильтры.',
    backToList: 'Участники',
    sectionIdentity: 'Личность и аккаунт',
    sectionAccess: 'Права и ресурсы',
    sectionDanger: 'Опасная зона',
    noteLabel: 'Заметка',
    noteEdit: 'Изменить',
    noteSave: 'Сохранить',
    noteClear: 'Очистить',
    notePlaceholder: 'Заметка об участнике (в скобках после логина)',
    roleLabel: 'Роль',
    sharedResourcesHint: 'Просмотр и изменение ресурсов, которыми делится участник.',
    disableCaption: 'После отключения участник выходит из системы и не может создавать новые сессии. Данные сохраняются, аккаунт можно восстановить.',
    enableCaption: 'Аккаунт отключён. Восстановите его, чтобы участник снова мог войти.',
    upgradable: 'Доступно обновление',
    dingtalkIdLabel: 'DingTalk',
    usernameLabel: 'Логин',
    usernameHint: 'От 2 до 64 символов на любом языке: буквы, цифры, . _ - и одиночные пробелы.',
    usernameInvalid: 'Используйте от 2 до 64 букв, цифр, . _ - или одиночных пробелов.',
    usernameEdit: 'Изменить',
};

export const MEMBERS_DIRECTORY_COPY: Record<SupportedLanguage, MembersDirectoryCopy> = {
    en,
    'zh-Hans': zhHans,
    'zh-SG': zhHans,
    'zh-TW': zhHant,
    'zh-HK': zhHant,
    'zh-MO': zhHant,
    ja,
    de,
    es,
    fr,
    ru,
};

export function getMembersDirectoryCopy(language: SupportedLanguage): MembersDirectoryCopy {
    return MEMBERS_DIRECTORY_COPY[language] ?? en;
}
