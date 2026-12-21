import type { WikiText } from './wikiCatalog';

type ImageModule = number | string | { uri: string };

export interface WikiShot { light: ImageModule; dark: ImageModule; caption: WikiText }

/**
 * Pictures for the few articles where seeing the screen helps most, taken from the real app with
 * made-up data by `scripts/captureWikiShots.mjs`. Only the lazily loaded guide imports this.
 */
export const WIKI_SHOTS: Readonly<Record<string, WikiShot>> = {
    'capability-tier': {
        light: require('@/assets/images/wiki/capability-tier-light.webp'),
        dark: require('@/assets/images/wiki/capability-tier-dark.webp'),
        caption: { zh: '能力版本与下一步', en: 'Your edition and the next step' },
    },
    'new-session': {
        light: require('@/assets/images/wiki/new-session-light.webp'),
        dark: require('@/assets/images/wiki/new-session-dark.webp'),
        caption: { zh: '新建会话与引擎选择', en: 'Starting a session and picking an engine' },
    },
    projects: {
        light: require('@/assets/images/wiki/projects-light.webp'),
        dark: require('@/assets/images/wiki/projects-dark.webp'),
        caption: { zh: '侧栏里的项目', en: 'Projects in the sidebar' },
    },
    autopilot: {
        light: require('@/assets/images/wiki/autopilot-light.webp'),
        dark: require('@/assets/images/wiki/autopilot-dark.webp'),
        caption: { zh: '会话内的进度与审批', en: 'Progress and approval in the session' },
    },
    'marketplace-policy': {
        light: require('@/assets/images/wiki/marketplace-policy-light.webp'),
        dark: require('@/assets/images/wiki/marketplace-policy-dark.webp'),
        caption: { zh: '按部门和成员定向', en: 'Aiming a capability at departments and members' },
    },
    'team-usage': {
        light: require('@/assets/images/wiki/team-usage-light.webp'),
        dark: require('@/assets/images/wiki/team-usage-dark.webp'),
        caption: { zh: '团队用量仪表盘', en: 'Team usage dashboard' },
    },
};
