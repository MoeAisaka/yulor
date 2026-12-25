import { CommandSuggestion, FileMentionSuggestion, SkillMentionSuggestion, SkillSetupAction } from '@/components/AgentInputSuggestionView';
import * as React from 'react';
import { searchFiles, FileItem } from '@/sync/suggestionFile';
import { isReservedCommand, searchCommands, CommandItem } from '@/sync/suggestionCommands';
import { getMarketplaceStoreSnapshot, refreshMarketplaceStore, updateMarketplaceSubscription } from '@/sync/apiMarketplace';
import { getCachedWorkspaceSkills, getConfiguredWorkspaceDirs, getWorkspaceSkillsEntry, refreshConfiguredWorkspaceSkills } from '@/sync/workspaceSkillsStore';
import { buildGroupedSkillSuggestions, getRecentSkillKeys, recordRecentSkillUse, STRONG_SKILL_MATCH, type SkillMentionItem, type SkillMentionSection } from '@/sync/skillMentionStore';
import { showToast } from '@/components/lmc/Toast';
import { openMarketplace } from '@/components/lmc/MarketplaceDialog';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { parseSkillTrigger } from './findActiveWord';
import type { ActiveSuggestion } from './useActiveSuggestions';

/** How long the first Skill menu waits for a Marketplace that has not loaded yet. */
const FIRST_LOAD_WAIT_MS = 1500;

const usesChinese = () => {
    try {
        return isChineseLanguage(getCurrentLanguage());
    } catch {
        return true;
    }
};

function groupedSkills(query: string): SkillMentionSection[] {
    if (getConfiguredWorkspaceDirs().some(({ alias, path }) => !getWorkspaceSkillsEntry(alias, path))) {
        void refreshConfiguredWorkspaceSkills(false);
    }
    return buildGroupedSkillSuggestions({
        items: getMarketplaceStoreSnapshot().data?.items ?? [],
        workspaceSkills: getCachedWorkspaceSkills(),
        recentKeys: getRecentSkillKeys(),
        query,
        isZh: usesChinese(),
    });
}

async function marketplaceReady(): Promise<void> {
    if (getMarketplaceStoreSnapshot().data) return;
    await Promise.race([refreshMarketplaceStore(false), new Promise((resolve) => setTimeout(resolve, FIRST_LOAD_WAIT_MS))]);
}

/** The reference is already in the message, so a failure only has to say that the Skill is still off. */
async function enableSkill(item: SkillMentionItem): Promise<void> {
    const isZh = usesChinese();
    try {
        await updateMarketplaceSubscription(item.id, { enabled: true });
        showToast(isZh ? `已启用「${item.title}」` : `${item.title} is on`, 'success');
    } catch (error) {
        const reason = error instanceof Error ? error.message : '';
        showToast(`${isZh ? `「${item.title}」没能启用` : `Could not turn on ${item.title}`}${reason ? (isZh ? `：${reason}` : `: ${reason}`) : ''}`, 'error');
        return;
    }
    await refreshMarketplaceStore(true);
}

function skillStatus(item: SkillMentionItem, isZh: boolean): { label: string; tone: 'neutral' | 'accent' } {
    if (item.origin === 'workspace') return { label: `${isZh ? '工作区' : 'Workspace'} · ${item.alias}`, tone: 'neutral' };
    if (item.enabled) return { label: isZh ? '已启用' : 'On', tone: 'neutral' };
    return { label: isZh ? '热门 · 点击启用' : 'Popular · Turn on', tone: 'accent' };
}

function skillRows(sections: SkillMentionSection[], insert: (slug: string) => string): ActiveSuggestion[] {
    const isZh = usesChinese();
    return sections.flatMap((section) => section.items.map((item): ActiveSuggestion => {
        const blocked = item.requiresAdminGrant || item.needsConfig;
        const setupLabel = item.requiresAdminGrant ? (isZh ? '需授权' : 'Needs access') : (isZh ? '需配置' : 'Needs setup');
        return {
            key: `skill-${item.id}`,
            text: insert(item.slug),
            section: section.title,
            component: () => React.createElement(SkillMentionSuggestion, {
                title: item.title,
                slug: item.slug,
                description: item.description,
                status: blocked ? undefined : skillStatus(item, isZh),
            }),
            action: blocked ? () => React.createElement(SkillSetupAction, {
                slug: item.slug,
                label: setupLabel,
                accessibilityLabel: `${isZh ? '去配置' : 'Set up'} ${item.title}`,
                onPress: () => openMarketplace({ initialTab: 'skill', initialItemId: item.id }),
            }) : undefined,
            onSelect: () => {
                recordRecentSkillUse(item.slug);
                if (!item.enabled && !blocked) void enableSkill(item);
            },
        };
    }));
}

const asMention = (slug: string) => `\`${slug}\``;
const asCommand = (slug: string) => `/${slug}`;

/** `skill`, `skill:data`, `技能 取数`: Skills only. */
export async function getSkillSuggestions(query: string): Promise<ActiveSuggestion[]> {
    const trigger = parseSkillTrigger(query);
    if (!trigger) return [];
    await marketplaceReady();
    return skillRows(groupedSkills(trigger.query), asMention);
}

export async function getCommandSuggestions(sessionId: string, query: string): Promise<ActiveSuggestion[]> {
    // Remove the "/" prefix for searching
    const searchTerm = query.slice(1);
    const focus = parseSkillTrigger(searchTerm);
    // `/name more words` is a command with its argument. Offering a Skill there would replace the argument.
    const hasArgument = !focus && /\s/.test(searchTerm);

    try {
        if (focus) await marketplaceReady();
        const sections = hasArgument ? [] : groupedSkills(focus ? focus.query : searchTerm)
            .map((section) => ({ ...section, items: section.items.filter((item) => !isReservedCommand(item.slug)) }))
            .filter((section) => section.items.length > 0);
        const skills = skillRows(sections, asCommand);
        const listed = new Set(skills.map((row) => row.text));

        // Use the command search cache with fuzzy matching
        const commands = (await searchCommands(sessionId, searchTerm, { limit: 50 }))
            .filter((cmd: CommandItem) => !listed.has(`/${cmd.command}`));
        const isZh = usesChinese();
        const commandRows = commands.map((cmd: CommandItem): ActiveSuggestion => ({
            key: `cmd-${cmd.command}`,
            text: `/${cmd.command}`,
            section: skills.length > 0 ? (isZh ? '命令' : 'Commands') : undefined,
            component: () => React.createElement(CommandSuggestion, {
                command: cmd.command,
                description: cmd.description,
                badge: cmd.badge,
            })
        }));

        // Commands lead, unless Skills were asked for or only a Skill goes by what was typed.
        const typed = searchTerm.toLowerCase();
        const commandFits = !typed || commands.some((cmd) => cmd.command.toLowerCase().startsWith(typed));
        const skillFits = sections.some((section) => section.items.some((item) => item.score >= STRONG_SKILL_MATCH));
        return focus || (!commandFits && skillFits) ? [...skills, ...commandRows] : [...commandRows, ...skills];
    } catch (error) {
        console.error('Error fetching command suggestions:', error);
        return [];
    }
}

export async function getFileMentionSuggestions(sessionId: string, query: string): Promise<ActiveSuggestion[]> {
    // Remove the "@" prefix for searching
    const searchTerm = query.slice(1);
    const focus = parseSkillTrigger(searchTerm);

    let skills: ActiveSuggestion[] = [];
    // A space ends the mention: what follows is the message.
    if (focus || !/\s/.test(searchTerm)) {
        if (focus) await marketplaceReady();
        // Next to files, a Skill has to match by name or tag, not by a word in its description.
        const sections = groupedSkills(focus ? focus.query : searchTerm).map((section) => ({
            ...section,
            items: focus || !searchTerm ? section.items : section.items.filter((item) => item.score >= STRONG_SKILL_MATCH),
        }));
        skills = skillRows(sections, asMention);
    }

    let files: ActiveSuggestion[] = [];
    try {
        // Use the file search cache with fuzzy matching
        const found = await searchFiles(sessionId, searchTerm, { limit: 50 });

        // Convert FileItem to suggestion format
        files = found.map((file: FileItem) => ({
            key: `file-${file.fullPath}`,
            text: `@${file.fullPath}`,
            section: skills.length > 0 ? (usesChinese() ? '文件' : 'Files') : undefined,
            component: () => React.createElement(FileMentionSuggestion, {
                fileName: file.fileName,
                filePath: file.filePath,
                fileType: file.fileType
            })
        }));
    } catch (error) {
        console.error('Error fetching file suggestions:', error);
    }
    return focus ? [...skills, ...files] : [...files, ...skills];
}

export async function getSuggestions(sessionId: string, query: string): Promise<ActiveSuggestion[]> {
    if (!query || query.length === 0) {
        return [];
    }

    if (query.startsWith('/')) {
        return getCommandSuggestions(sessionId, query);
    }

    if (query.startsWith('@')) {
        return getFileMentionSuggestions(sessionId, query);
    }

    return getSkillSuggestions(query);
}
