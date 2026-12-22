import { isChineseLanguage } from '@/text';
import type { RoleProfileDraft } from './roleProfileDraft';

export type RoleProfilePresetId = 'standard' | 'noClaudeRnd' | 'executive' | 'basic';
export const ROLE_PROFILE_PRESET_IDS: readonly RoleProfilePresetId[] = ['standard', 'noClaudeRnd', 'executive', 'basic'];

type PresetCopy = { name: string; description: string };

const COPY: Record<'zh' | 'en', { title: string; presets: Record<RoleProfilePresetId, PresetCopy> }> = {
    zh: {
        title: '从推荐模板快速创建',
        presets: {
            standard: { name: '标准成员', description: '日常使用：三类引擎，强度最高到 High，保留提示词审核' },
            noClaudeRnd: { name: '研发（不含 Claude）', description: '集群算力只开放 Codex 与 Antigravity；分配设备时请勿勾选 Claude' },
            executive: { name: '管理层', description: '全部引擎与强度，含个人钉钉机器人，不做提示词审核' },
            basic: { name: '基础员工', description: '仅 Antigravity 集群算力，强度最高到 Medium，关闭快速模式' },
        },
    },
    en: {
        title: 'Start from a template',
        presets: {
            standard: { name: 'Standard Member', description: 'Everyday use: all three engines, effort up to High, prompt review on' },
            noClaudeRnd: { name: 'No-Claude R&D', description: 'Cluster engines are Codex and Antigravity only; leave Claude unchecked on device grants' },
            executive: { name: 'Executive', description: 'Every engine and effort, personal DingTalk robot, no prompt review' },
            basic: { name: 'Basic Staff', description: 'Antigravity cluster only, effort up to Medium, fast mode off' },
        },
    },
};

export function rolePresetCopy(language: string) {
    return COPY[isChineseLanguage(language) ? 'zh' : 'en'];
}

type PresetValues = Pick<RoleProfileDraft, 'tone' | 'promptReviewLevel' | 'allowFastMode' | 'allowedEffortLevels' | 'workerMaxEffort' | 'botAccess'>
    & { engines: RoleProfileDraft['clusterAccess']['engines'] };

const VALUES: Record<RoleProfilePresetId, PresetValues> = {
    standard: {
        tone: 'accent', engines: ['claude', 'codex', 'agy'], promptReviewLevel: 'strict', allowFastMode: true,
        allowedEffortLevels: ['low', 'medium', 'high'], workerMaxEffort: 'high', botAccess: { companyBot: true, personalBot: false },
    },
    noClaudeRnd: {
        tone: 'success', engines: ['codex', 'agy'], promptReviewLevel: 'strict', allowFastMode: true,
        allowedEffortLevels: [], workerMaxEffort: null, botAccess: { companyBot: true, personalBot: false },
    },
    executive: {
        tone: 'warning', engines: ['claude', 'codex', 'agy'], promptReviewLevel: 'none', allowFastMode: true,
        allowedEffortLevels: [], workerMaxEffort: null, botAccess: { companyBot: true, personalBot: true },
    },
    basic: {
        tone: 'neutral', engines: ['agy'], promptReviewLevel: 'strict', allowFastMode: false,
        allowedEffortLevels: ['low', 'medium'], workerMaxEffort: 'medium', botAccess: { companyBot: true, personalBot: false },
    },
};

/** Fills a new role's form; everything stays editable and nothing is saved until the administrator saves. */
export function applyRolePreset(draft: RoleProfileDraft, id: RoleProfilePresetId, language: string): RoleProfileDraft {
    const { engines, ...values } = VALUES[id];
    const text = rolePresetCopy(language).presets[id];
    return {
        ...draft,
        ...values,
        name: text.name,
        description: text.description,
        allowedEffortLevels: [...values.allowedEffortLevels],
        botAccess: { ...values.botAccess },
        clusterAccess: { ...draft.clusterAccess, enabled: true, engines: [...engines] },
    };
}
