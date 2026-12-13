/**
 * Pure logic for the empty-session Welcome Stage: which four starters fit the
 * session, and the engine/host/workspace badges shown above them.
 */
import type { SupportedLanguage } from '@/text/_all';
import { getV280CopyA, type WelcomeStarterId } from './v280CopyA';

export interface WelcomeContext {
    flavor?: string | null;
    host?: string | null;
    path?: string | null;
    homeDir?: string | null;
}

export interface WelcomeStarter { id: WelcomeStarterId; title: string; prompt: string }

const ENGINE_LABELS: Record<string, string> = {
    claude: 'Claude Code',
    codex: 'Codex',
    agy: 'Antigravity',
    gemini: 'Antigravity',
    openclaw: 'OpenClaw',
};

export function welcomeEngineLabel(flavor?: string | null): string | null {
    if (!flavor) return null;
    return ENGINE_LABELS[flavor.toLowerCase()] ?? flavor;
}

function trimSlash(value: string) {
    return value.replace(/[\\/]+$/, '');
}

/** True when the session runs in a real project folder (not empty, not the home folder, not a root). */
export function hasProjectWorkspace(context: WelcomeContext): boolean {
    const path = trimSlash((context.path ?? '').trim());
    if (!path || path === '~' || /^[A-Za-z]:$/.test(path)) return false;
    const home = trimSlash((context.homeDir ?? '').trim());
    return !(home && path === home);
}

export function selectWelcomeStarterIds(context: WelcomeContext): WelcomeStarterId[] {
    return hasProjectWorkspace(context)
        ? ['explore', 'plan', 'review', 'debug']
        : ['draft', 'research', 'plan', 'debug'];
}

export function buildWelcomeStarters(context: WelcomeContext, language: SupportedLanguage): WelcomeStarter[] {
    const copy = getV280CopyA(language).welcome.starters;
    return selectWelcomeStarterIds(context).map(id => ({ id, ...copy[id] }));
}

/** Last one or two path segments, keeping the badge short on narrow screens. */
export function shortWorkspaceLabel(path?: string | null, homeDir?: string | null): string | null {
    const raw = (path ?? '').trim();
    if (!raw) return null;
    const home = trimSlash((homeDir ?? '').trim());
    const display = home && (raw === home || raw.startsWith(`${home}/`) || raw.startsWith(`${home}\\`)) ? `~${raw.slice(home.length)}` : raw;
    const parts = trimSlash(display).split(/[\\/]/).filter(Boolean);
    if (parts.length <= 2) return trimSlash(display) || display;
    return parts.slice(-2).join('/');
}
