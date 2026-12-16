/**
 * Copy for generic OpenID Connect / OAuth2 single sign-on, kept in one place so
 * the translation files stay untouched. Simplified Chinese, Traditional Chinese
 * (zh-TW / zh-HK / zh-MO) and English are written out; the remaining app
 * languages fall back to English. `Record<SupportedLanguage, …>` makes a
 * missing locale a type error.
 */
import type { SupportedLanguage } from '@/text/_all';

/** Result / error codes the callback and the API can hand back. */
export const OIDC_RESULT_CODES = [
    'bound', 'signed_in', 'pending_approval', 'cancelled', 'state_invalid', 'upstream_error', 'token_invalid',
    'not_bound', 'account_unavailable', 'identity_taken', 'already_bound', 'session_expired', 'not_enabled',
    'rate_limited', 'provision_failed',
] as const;
export type OidcResultCode = typeof OIDC_RESULT_CODES[number];

/** Codes that arrive as API error bodies rather than callback markers. */
export const OIDC_ERROR_CODES = [
    'incomplete_config', 'invalid_config', 'unbind_requires_admin', 'oidc_password_login_disabled', 'invalid_input',
] as const;
export type OidcErrorCode = typeof OIDC_ERROR_CODES[number];

export interface OidcCopy {
    result: Record<OidcResultCode, string>;
    errors: Record<OidcErrorCode, string> & { generic: string };
    resultTitleOk: string;
    resultTitleFailed: string;
    login: {
        signIn: (providerName: string) => string;
        or: string;
        usePassword: string;
        hidePassword: string;
        passwordLimitedHint: string;
        startFailed: string;
    };
    account: {
        section: string;
        statusBound: string;
        statusUnbound: string;
        /** `identity` is the provider-side username or display name; may be empty. */
        boundSubtitle: (providerName: string, identity: string, date: string) => string;
        unboundSubtitle: (providerName: string) => string;
        link: (providerName: string) => string;
        unlink: string;
        unlinkConfirmTitle: string;
        unlinkConfirmBody: (providerName: string) => string;
        unlinkAdminOnly: string;
        passwordBlockedNote: string;
    };
    admin: {
        entry: string;
        entryOn: string;
        entryOff: string;
        title: string;
        enable: string;
        enableHint: string;
        allowPassword: string;
        allowPasswordHint: string;
        autoProvisionPending: string;
        autoProvisionPendingHint: string;
        multiAccountRequired: string;
        connection: string;
        displayName: string;
        displayNameHint: string;
        issuer: string;
        issuerHint: string;
        clientId: string;
        clientSecret: string;
        secretKeep: string;
        secretMissing: string;
        secretFromEnv: string;
        secretSaved: string;
        scopes: string;
        scopesHint: string;
        tokenAuthMethod: string;
        methodPost: string;
        methodBasic: string;
        advancedShow: string;
        advancedHide: string;
        endpoints: string;
        endpointsHint: string;
        authorizationEndpoint: string;
        tokenEndpoint: string;
        jwksUri: string;
        userinfoEndpoint: string;
        endSessionEndpoint: string;
        postLogoutRedirectUri: string;
        claims: string;
        claimsHint: string;
        usernameClaim: string;
        displayNameClaim: string;
        dingtalkUserIdClaim: string;
        dingtalkUnionIdClaim: string;
        fromEnv: string;
        save: string;
        saved: string;
        invalidField: (field: string) => string;
        callbackUrl: string;
        callbackHint: string;
        testDiscovery: string;
        testing: string;
        testOk: (keys: number) => string;
        testIssuer: string;
        testEndpoints: string;
    };
    members: {
        label: string;
        linked: string;
        unlinked: string;
        unlink: string;
        unlinkConfirm: string;
        lastLogin: string;
        noLastLogin: string;
        /** Badge on the waiting-for-approval screen. */
        verified: string;
    };
}

const en: OidcCopy = {
    result: {
        bound: 'Your account is now linked to single sign-on.',
        signed_in: 'Signed in with single sign-on.',
        pending_approval: 'Signed in. An administrator still needs to approve your account.',
        cancelled: 'Sign-in was cancelled at the identity provider.',
        state_invalid: 'This sign-in link expired or was already used. Please start again.',
        upstream_error: 'The identity provider returned an error. Please try again in a moment.',
        token_invalid: 'The identity provider response could not be verified. Please try again or contact an administrator.',
        not_bound: 'No account is linked to this identity. Sign in with a password first, then link it in Settings > Account.',
        account_unavailable: 'This account is disabled or unavailable. Contact an administrator.',
        identity_taken: 'This identity is already linked to another account.',
        already_bound: 'Your account is already linked to an identity.',
        session_expired: 'Your session expired before linking finished. Please sign in and try again.',
        not_enabled: 'Single sign-on is not enabled on this server.',
        rate_limited: 'Too many attempts. Please wait a few minutes and try again.',
        provision_failed: 'Could not create your account automatically. Contact an administrator.',
    },
    errors: {
        generic: 'Single sign-on request failed. Please try again.',
        incomplete_config: 'Single sign-on is not fully configured yet. Fill in the issuer, client ID and client secret first.',
        invalid_config: 'Some single sign-on settings are invalid. Check the highlighted values and try again.',
        unbind_requires_admin: 'Only an administrator can unlink this account.',
        oidc_password_login_disabled: 'Password sign-in is turned off for this account. Use single sign-on instead.',
        invalid_input: 'Some values are invalid. Check them and try again.',
    },
    resultTitleOk: 'Single sign-on',
    resultTitleFailed: 'Single sign-on failed',
    login: {
        signIn: (name) => `Sign in with ${name}`,
        or: 'or',
        usePassword: 'Use password instead',
        hidePassword: 'Hide password sign-in',
        passwordLimitedHint: 'Password sign-in is limited to administrators and accounts that are not linked to single sign-on.',
        startFailed: 'Could not start single sign-on. Please try again.',
    },
    account: {
        section: 'Single sign-on',
        statusBound: 'Linked',
        statusUnbound: 'Not linked',
        boundSubtitle: (name, identity, date) => `${name}${identity ? ` · ${identity}` : ''}${date ? ` · linked ${date}` : ''}`,
        unboundSubtitle: (name) => `Link your ${name} identity to sign in with one click.`,
        link: (name) => `Link ${name}`,
        unlink: 'Unlink',
        unlinkConfirmTitle: 'Unlink single sign-on?',
        unlinkConfirmBody: (name) => `You will no longer be able to sign in with ${name}. You can link it again at any time.`,
        unlinkAdminOnly: 'Only an administrator can unlink this identity.',
        passwordBlockedNote: 'Password sign-in is turned off for your account. Keep this identity linked to stay able to sign in.',
    },
    admin: {
        entry: 'Single sign-on (OIDC)',
        entryOn: 'On',
        entryOff: 'Off',
        title: 'Single sign-on (OIDC)',
        enable: 'Enable single sign-on',
        enableHint: 'Adds a sign-in button for any OpenID Connect provider such as Keycloak, Authentik, Okta or Ory Hydra.',
        allowPassword: 'Allow password sign-in',
        allowPasswordHint: 'Turn off to require single sign-on for linked members. Administrators can always use a password.',
        autoProvisionPending: 'Auto-create pending accounts',
        autoProvisionPendingHint: 'Unlinked identities get a zero-permission account that waits for administrator approval.',
        multiAccountRequired: 'Single sign-on needs multi-account mode to be enabled on this server.',
        connection: 'Provider connection',
        displayName: 'Button name',
        displayNameHint: 'Shown on the sign-in button, for example "Company SSO". Up to 40 characters.',
        issuer: 'Issuer URL',
        issuerHint: 'The provider base address that serves /.well-known/openid-configuration. Use HTTPS.',
        clientId: 'Client ID',
        clientSecret: 'Client secret',
        secretKeep: 'Leave empty to keep the saved secret',
        secretMissing: 'Not set',
        secretFromEnv: 'Provided by the server environment',
        secretSaved: 'Saved',
        scopes: 'Scopes',
        scopesHint: 'Space separated. Must include openid.',
        tokenAuthMethod: 'Token endpoint authentication',
        methodPost: 'Secret in request body',
        methodBasic: 'HTTP Basic header',
        advancedShow: 'Show advanced settings',
        advancedHide: 'Hide advanced settings',
        endpoints: 'Endpoint overrides',
        endpointsHint: 'Leave empty to use automatic discovery from the issuer.',
        authorizationEndpoint: 'Authorization endpoint',
        tokenEndpoint: 'Token endpoint',
        jwksUri: 'JWKS URI',
        userinfoEndpoint: 'UserInfo endpoint',
        endSessionEndpoint: 'End-session endpoint',
        postLogoutRedirectUri: 'Post-logout redirect URI',
        claims: 'Claim mapping',
        claimsHint: 'Names of the token claims to read. Leave empty for the defaults.',
        usernameClaim: 'Username claim',
        displayNameClaim: 'Display name claim',
        dingtalkUserIdClaim: 'DingTalk user ID claim (optional)',
        dingtalkUnionIdClaim: 'DingTalk union ID claim (optional)',
        fromEnv: 'From server environment',
        save: 'Save',
        saved: 'Saved.',
        invalidField: (field) => `${field} is not valid.`,
        callbackUrl: 'Callback URL',
        callbackHint: 'Register this exact address as an allowed redirect URI at your identity provider.',
        testDiscovery: 'Test discovery',
        testing: 'Testing...',
        testOk: (keys) => `Discovery succeeded. ${keys} signing key${keys === 1 ? '' : 's'} found.`,
        testIssuer: 'Issuer',
        testEndpoints: 'Endpoints',
    },
    members: {
        label: 'Single sign-on',
        linked: 'Linked',
        unlinked: 'Not linked',
        unlink: 'Unlink',
        unlinkConfirm: 'Unlink this member from single sign-on? They can link again after signing in.',
        lastLogin: 'Last sign-in',
        noLastLogin: 'Never',
        verified: 'Single sign-on verified',
    },
};

const zhHans: OidcCopy = {
    result: {
        bound: '账号已关联统一登录。',
        signed_in: '已通过统一登录登录。',
        pending_approval: '已登录，账号仍需管理员审批后才能使用。',
        cancelled: '已在身份提供方取消登录。',
        state_invalid: '登录链接已过期或已被使用，请重新发起登录。',
        upstream_error: '身份提供方返回了错误，请稍后重试。',
        token_invalid: '无法验证身份提供方的响应，请重试或联系管理员。',
        not_bound: '该身份尚未关联任何账号。请先用密码登录，再到「设置 > 账号」中关联。',
        account_unavailable: '该账号已停用或不可用，请联系管理员。',
        identity_taken: '该身份已关联到其他账号。',
        already_bound: '你的账号已经关联了一个身份。',
        session_expired: '关联尚未完成登录会话已过期，请重新登录后再试。',
        not_enabled: '此服务未启用统一登录。',
        rate_limited: '尝试次数过多，请几分钟后再试。',
        provision_failed: '无法自动创建账号，请联系管理员。',
    },
    errors: {
        generic: '统一登录请求失败，请重试。',
        incomplete_config: '统一登录尚未配置完整，请先填写 Issuer、Client ID 和 Client Secret。',
        invalid_config: '部分统一登录配置无效，请检查后重试。',
        unbind_requires_admin: '只有管理员可以解除该账号的关联。',
        oidc_password_login_disabled: '此账号已关闭密码登录，请使用统一登录。',
        invalid_input: '部分内容无效，请检查后重试。',
    },
    resultTitleOk: '统一登录',
    resultTitleFailed: '统一登录失败',
    login: {
        signIn: (name) => `使用 ${name} 登录`,
        or: '或',
        usePassword: '改用密码登录',
        hidePassword: '收起密码登录',
        passwordLimitedHint: '密码登录仅限管理员和未关联统一登录的账号。',
        startFailed: '无法发起统一登录，请重试。',
    },
    account: {
        section: '统一登录',
        statusBound: '已关联',
        statusUnbound: '未关联',
        boundSubtitle: (name, identity, date) => `${name}${identity ? ` · ${identity}` : ''}${date ? ` · ${date} 关联` : ''}`,
        unboundSubtitle: (name) => `关联你的 ${name} 身份，即可一键登录。`,
        link: (name) => `关联 ${name}`,
        unlink: '解除关联',
        unlinkConfirmTitle: '解除统一登录关联？',
        unlinkConfirmBody: (name) => `解除后将无法再使用 ${name} 登录，之后可随时重新关联。`,
        unlinkAdminOnly: '只有管理员可以解除该身份的关联。',
        passwordBlockedNote: '你的账号已关闭密码登录，请保持该身份关联，否则将无法登录。',
    },
    admin: {
        entry: '统一登录（OIDC）',
        entryOn: '已开启',
        entryOff: '未开启',
        title: '统一登录（OIDC）',
        enable: '启用统一登录',
        enableHint: '为任意 OpenID Connect 身份提供方（如 Keycloak、Authentik、Okta、Ory Hydra）增加登录按钮。',
        allowPassword: '允许密码登录',
        allowPasswordHint: '关闭后，已关联统一登录的成员必须通过统一登录进入；管理员始终可以使用密码。',
        autoProvisionPending: '自动创建待审批账号',
        autoProvisionPendingHint: '未关联的身份会得到一个零权限账号，等待管理员审批。',
        multiAccountRequired: '统一登录需要服务端开启多账号模式。',
        connection: '身份提供方连接',
        displayName: '按钮名称',
        displayNameHint: '显示在登录按钮上，例如「公司 SSO」，最多 40 个字符。',
        issuer: 'Issuer 地址',
        issuerHint: '提供 /.well-known/openid-configuration 的基础地址，请使用 HTTPS。',
        clientId: 'Client ID',
        clientSecret: 'Client Secret',
        secretKeep: '留空则保留已保存的密钥',
        secretMissing: '未设置',
        secretFromEnv: '由服务端环境变量提供',
        secretSaved: '已保存',
        scopes: 'Scopes',
        scopesHint: '以空格分隔，必须包含 openid。',
        tokenAuthMethod: 'Token 端点认证方式',
        methodPost: '密钥放在请求体',
        methodBasic: 'HTTP Basic 请求头',
        advancedShow: '展开高级设置',
        advancedHide: '收起高级设置',
        endpoints: '端点覆盖',
        endpointsHint: '留空则通过 Issuer 自动发现。',
        authorizationEndpoint: '授权端点',
        tokenEndpoint: 'Token 端点',
        jwksUri: 'JWKS 地址',
        userinfoEndpoint: 'UserInfo 端点',
        endSessionEndpoint: '登出端点（end-session）',
        postLogoutRedirectUri: '登出后跳转地址',
        claims: '声明（Claim）映射',
        claimsHint: '要读取的令牌声明名称，留空使用默认值。',
        usernameClaim: '用户名声明',
        displayNameClaim: '显示名声明',
        dingtalkUserIdClaim: '钉钉 UserId 声明（可选）',
        dingtalkUnionIdClaim: '钉钉 UnionId 声明（可选）',
        fromEnv: '来自服务端环境变量',
        save: '保存',
        saved: '已保存。',
        invalidField: (field) => `${field} 格式不正确。`,
        callbackUrl: '回调地址',
        callbackHint: '请把这个完整地址登记为身份提供方的允许重定向 URI。',
        testDiscovery: '测试发现配置',
        testing: '正在测试…',
        testOk: (keys) => `发现成功，找到 ${keys} 个签名密钥。`,
        testIssuer: 'Issuer',
        testEndpoints: '端点',
    },
    members: {
        label: '统一登录',
        linked: '已关联',
        unlinked: '未关联',
        unlink: '解除关联',
        unlinkConfirm: '确定解除该成员的统一登录关联？登录后可重新关联。',
        lastLogin: '最近登录',
        noLastLogin: '从未',
        verified: '统一登录已验证',
    },
};

const zhHant: OidcCopy = {
    result: {
        bound: '帳號已關聯統一登入。',
        signed_in: '已透過統一登入登入。',
        pending_approval: '已登入，帳號仍需管理員審核後才能使用。',
        cancelled: '已在身分提供者取消登入。',
        state_invalid: '登入連結已過期或已被使用，請重新發起登入。',
        upstream_error: '身分提供者回傳了錯誤，請稍後重試。',
        token_invalid: '無法驗證身分提供者的回應，請重試或聯絡管理員。',
        not_bound: '此身分尚未關聯任何帳號。請先以密碼登入，再到「設定 > 帳號」中關聯。',
        account_unavailable: '此帳號已停用或無法使用，請聯絡管理員。',
        identity_taken: '此身分已關聯到其他帳號。',
        already_bound: '你的帳號已經關聯了一個身分。',
        session_expired: '關聯尚未完成登入工作階段已過期，請重新登入後再試。',
        not_enabled: '此服務未啟用統一登入。',
        rate_limited: '嘗試次數過多，請幾分鐘後再試。',
        provision_failed: '無法自動建立帳號，請聯絡管理員。',
    },
    errors: {
        generic: '統一登入請求失敗，請重試。',
        incomplete_config: '統一登入尚未設定完整，請先填寫 Issuer、Client ID 與 Client Secret。',
        invalid_config: '部分統一登入設定無效，請檢查後重試。',
        unbind_requires_admin: '只有管理員可以解除此帳號的關聯。',
        oidc_password_login_disabled: '此帳號已關閉密碼登入，請使用統一登入。',
        invalid_input: '部分內容無效，請檢查後重試。',
    },
    resultTitleOk: '統一登入',
    resultTitleFailed: '統一登入失敗',
    login: {
        signIn: (name) => `使用 ${name} 登入`,
        or: '或',
        usePassword: '改用密碼登入',
        hidePassword: '收起密碼登入',
        passwordLimitedHint: '密碼登入僅限管理員與未關聯統一登入的帳號。',
        startFailed: '無法發起統一登入，請重試。',
    },
    account: {
        section: '統一登入',
        statusBound: '已關聯',
        statusUnbound: '未關聯',
        boundSubtitle: (name, identity, date) => `${name}${identity ? ` · ${identity}` : ''}${date ? ` · ${date} 關聯` : ''}`,
        unboundSubtitle: (name) => `關聯你的 ${name} 身分，即可一鍵登入。`,
        link: (name) => `關聯 ${name}`,
        unlink: '解除關聯',
        unlinkConfirmTitle: '解除統一登入關聯？',
        unlinkConfirmBody: (name) => `解除後將無法再使用 ${name} 登入，之後可隨時重新關聯。`,
        unlinkAdminOnly: '只有管理員可以解除此身分的關聯。',
        passwordBlockedNote: '你的帳號已關閉密碼登入，請保持此身分關聯，否則將無法登入。',
    },
    admin: {
        entry: '統一登入（OIDC）',
        entryOn: '已開啟',
        entryOff: '未開啟',
        title: '統一登入（OIDC）',
        enable: '啟用統一登入',
        enableHint: '為任何 OpenID Connect 身分提供者（如 Keycloak、Authentik、Okta、Ory Hydra）新增登入按鈕。',
        allowPassword: '允許密碼登入',
        allowPasswordHint: '關閉後，已關聯統一登入的成員必須透過統一登入進入；管理員始終可以使用密碼。',
        autoProvisionPending: '自動建立待審核帳號',
        autoProvisionPendingHint: '未關聯的身分會得到一個零權限帳號，等待管理員審核。',
        multiAccountRequired: '統一登入需要伺服器開啟多帳號模式。',
        connection: '身分提供者連線',
        displayName: '按鈕名稱',
        displayNameHint: '顯示在登入按鈕上，例如「公司 SSO」，最多 40 個字元。',
        issuer: 'Issuer 位址',
        issuerHint: '提供 /.well-known/openid-configuration 的基礎位址，請使用 HTTPS。',
        clientId: 'Client ID',
        clientSecret: 'Client Secret',
        secretKeep: '留空則保留已儲存的密鑰',
        secretMissing: '未設定',
        secretFromEnv: '由伺服器環境變數提供',
        secretSaved: '已儲存',
        scopes: 'Scopes',
        scopesHint: '以空白分隔，必須包含 openid。',
        tokenAuthMethod: 'Token 端點驗證方式',
        methodPost: '密鑰放在請求本文',
        methodBasic: 'HTTP Basic 標頭',
        advancedShow: '展開進階設定',
        advancedHide: '收起進階設定',
        endpoints: '端點覆寫',
        endpointsHint: '留空則透過 Issuer 自動探索。',
        authorizationEndpoint: '授權端點',
        tokenEndpoint: 'Token 端點',
        jwksUri: 'JWKS 位址',
        userinfoEndpoint: 'UserInfo 端點',
        endSessionEndpoint: '登出端點（end-session）',
        postLogoutRedirectUri: '登出後跳轉位址',
        claims: '宣告（Claim）對應',
        claimsHint: '要讀取的權杖宣告名稱，留空使用預設值。',
        usernameClaim: '使用者名稱宣告',
        displayNameClaim: '顯示名稱宣告',
        dingtalkUserIdClaim: '釘釘 UserId 宣告（選填）',
        dingtalkUnionIdClaim: '釘釘 UnionId 宣告（選填）',
        fromEnv: '來自伺服器環境變數',
        save: '儲存',
        saved: '已儲存。',
        invalidField: (field) => `${field} 格式不正確。`,
        callbackUrl: '回呼位址',
        callbackHint: '請把這個完整位址登記為身分提供者允許的重新導向 URI。',
        testDiscovery: '測試探索設定',
        testing: '測試中…',
        testOk: (keys) => `探索成功，找到 ${keys} 個簽章金鑰。`,
        testIssuer: 'Issuer',
        testEndpoints: '端點',
    },
    members: {
        label: '統一登入',
        linked: '已關聯',
        unlinked: '未關聯',
        unlink: '解除關聯',
        unlinkConfirm: '確定解除此成員的統一登入關聯？登入後可重新關聯。',
        lastLogin: '最近登入',
        noLastLogin: '從未',
        verified: '統一登入已驗證',
    },
};

export const OIDC_COPY: Record<SupportedLanguage, OidcCopy> = {
    en,
    'zh-Hans': zhHans,
    'zh-SG': zhHans,
    'zh-TW': zhHant,
    'zh-HK': zhHant,
    'zh-MO': zhHant,
    ja: en,
    de: en,
    es: en,
    fr: en,
    ru: en,
};

export function getOidcCopy(language: SupportedLanguage): OidcCopy {
    return OIDC_COPY[language] ?? en;
}

const KNOWN_RESULT = new Set<string>(OIDC_RESULT_CODES);
const KNOWN_ERROR = new Set<string>(OIDC_ERROR_CODES);

export function isKnownOidcCode(code: string | null | undefined): boolean {
    return !!code && (KNOWN_RESULT.has(code) || KNOWN_ERROR.has(code));
}

/** Localized message for a server error code or callback result code. */
export function oidcMessageFor(language: SupportedLanguage, code: string | null | undefined): string {
    const copy = getOidcCopy(language);
    if (code && KNOWN_RESULT.has(code)) return copy.result[code as OidcResultCode];
    if (code && KNOWN_ERROR.has(code)) return copy.errors[code as OidcErrorCode];
    return copy.errors.generic;
}
