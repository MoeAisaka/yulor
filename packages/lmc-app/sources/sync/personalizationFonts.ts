import type { Personalization } from './personalization';

export const UI_FONT_CHOICES = ['system', 'misans', 'plex', 'serif', 'songti', 'magazine', 'claude', 'wenkai', 'newsreader', 'sourceSerif', 'sarasa'] as const;
export const CODE_FONT_CHOICES = ['system', 'inherit', 'misans', 'plex', 'sarasa', 'jetbrains', ...UI_FONT_CHOICES.filter(font => font !== 'misans' && font !== 'plex' && font !== 'system' && font !== 'sarasa')] as const;
export type AssetFont = Exclude<Personalization['codeFont'], 'inherit'>;
export type FontWeight = 'regular' | 'italic' | 'semiBold';
export const FONT_HINT_KEYS = {
    songti: 'songtiHint', magazine: 'magazineHint', claude: 'claudeHint',
    misans: 'misansHint', wenkai: 'wenkaiHint', newsreader: 'newsreaderHint',
    sourceSerif: 'sourceSerifHint', sarasa: 'sarasaHint', jetbrains: 'jetbrainsHint',
} as const;
// Windows reads Segoe UI for Latin and YaHei UI for Chinese; plain YaHei sits
// low in its line box and SimSun is what an unfinished stack ends up with.
const systemUI = '-apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif';
const cjkMono = '"PingFang SC", "Microsoft YaHei UI", monospace';
const codeTail = `"Cascadia Mono", Consolas, ${cjkMono}`;
const songti = '"LMC Songti", "Songti SC", "Noto Serif CJK SC", SimSun, serif';
export function resolveUIFont(font: Personalization['uiFont'], weight: FontWeight): string {
    switch (font) {
        case 'sarasa': return `"LMC Sarasa Mono", ui-monospace, "SFMono-Regular", Menlo, ${codeTail}`;
        case 'system': return systemUI;
        case 'serif': return 'Georgia, "Songti SC", "Noto Serif CJK SC", serif';
        case 'songti': return songti;
        case 'magazine': return '"LMC Magazine", "FangSong", "STFangsong", ' + songti;
        // Match the named Desktop font when locally installed, without copying
        // proprietary application resources. The fallback is explicitly labelled.
        case 'claude': return '"LMC Claude Serif", Georgia, ' + songti;
        case 'misans': return `"LMC MiSans", ${systemUI}`;
        case 'wenkai': return '"LMC WenKai", "Kaiti SC", "STKaiti", ' + songti;
        case 'newsreader': return '"LMC Newsreader", ' + songti;
        case 'sourceSerif': return '"LMC Source Serif", ' + songti;
        default: return `"IBMPlexSans-${{ regular: 'Regular', italic: 'Italic', semiBold: 'SemiBold' }[weight]}", -apple-system, "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    }
}

export function codeAssetFont(codeFont: Personalization['codeFont'], uiFont: Personalization['uiFont']): AssetFont {
    return codeFont === 'inherit' ? uiFont : codeFont;
}
export function resolveCodeFont(codeFont: Personalization['codeFont'], uiFont: Personalization['uiFont'], weight: FontWeight): string {
    if (codeFont === 'plex') return `"IBMPlexMono-${{ regular: 'Regular', italic: 'Italic', semiBold: 'SemiBold' }[weight]}", ${codeTail}`;
    if (codeFont === 'system') return `"Cascadia Mono", "JetBrains Mono", ui-monospace, "SFMono-Regular", Menlo, Consolas, ${cjkMono}`;
    if (codeFont === 'sarasa') return `"LMC Sarasa Mono", ui-monospace, Menlo, ${codeTail}`;
    if (codeFont === 'jetbrains') return `"LMC JetBrains Mono", "LMC Sarasa Mono", ui-monospace, Menlo, ${codeTail}`;
    return resolveUIFont(codeFont === 'inherit' ? uiFont : codeFont, weight);
}
