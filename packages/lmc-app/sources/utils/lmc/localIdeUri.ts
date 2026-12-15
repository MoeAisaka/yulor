/**
 * Direct-open links for local editors (`vscode://file/...`, `cursor://file/...`)
 * and the platform wording of the session's host.
 */
import type { SupportedLanguage } from '@/text/_all';

export type LocalIdeEditor = 'vscode' | 'cursor';
export type HostPlatform = 'mac' | 'windows' | 'linux' | 'unknown';

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function isWindowsStylePath(path: string): boolean {
    return WINDOWS_DRIVE_PATH.test(path.trim());
}

/**
 * `C:\work\foo bar\a.php` -> `vscode://file/C:/work/foo%20bar/a.php:444`;
 * `/Users/a/foo.ts` -> `vscode://file/Users/a/foo.ts:444`.
 * Anything that is not an absolute path, contains control characters or `..`, is rejected.
 */
export function buildLocalIdeUri(editor: LocalIdeEditor, rawPath: string, line?: number | null): string | null {
    const path = typeof rawPath === 'string' ? rawPath.trim() : '';
    if (!path || CONTROL_CHARS.test(path)) return null;
    let head = '';
    let rest: string;
    if (isWindowsStylePath(path)) {
        const slashed = path.replace(/\\/g, '/');
        head = slashed.slice(0, 2); // keep the drive colon literal: `C:`
        rest = slashed.slice(3);
    } else if (path.startsWith('/') && !path.startsWith('//')) {
        rest = path.slice(1);
    } else {
        return null; // relative, `~`, UNC and everything else without a root
    }
    const segments = rest.split('/').filter((segment) => segment.length > 0 && segment !== '.');
    if (segments.length === 0 || segments.some((segment) => segment === '..')) return null;
    const encoded = segments.map((segment) => encodeURIComponent(segment)).join('/');
    const target = head ? `${head}/${encoded}` : encoded;
    const suffix = typeof line === 'number' && Number.isInteger(line) && line > 0 ? `:${line}` : '';
    return `${editor}://file/${target}${suffix}`;
}

/** Which OS the session's host runs, from `metadata.os` / `metadata.platform` (`darwin`, `win32`, `linux`). */
export function detectHostPlatform(metadata: { os?: string | null; platform?: string | null } | null | undefined): HostPlatform {
    const raw = `${metadata?.platform ?? ''} ${metadata?.os ?? ''}`.toLowerCase();
    if (/darwin|mac/.test(raw)) return 'mac';
    if (/win/.test(raw)) return 'windows';
    if (/linux|ubuntu|debian|fedora/.test(raw)) return 'linux';
    return 'unknown';
}

export function detectHostPlatformLabel(metadata: { os?: string | null; platform?: string | null } | null | undefined): string {
    const platform = detectHostPlatform(metadata);
    return platform === 'mac' ? 'Mac' : platform === 'windows' ? 'Windows' : platform === 'linux' ? 'Linux' : '';
}

export interface LocalIdeCopy {
    openVscode: string;
    openCursor: string;
    jumpsToLine: (line: number) => string;
    ideHint: string;
    host: Record<HostPlatform, string>;
    hostTitle: (hostLabel: string) => string;
}

const en: LocalIdeCopy = {
    openVscode: 'Open in VS Code', openCursor: 'Open in Cursor',
    jumpsToLine: (line) => `Jumps to line ${line}`, ideHint: 'Opens in the editor installed on this device',
    host: { mac: 'Mac', windows: 'Windows PC', linux: 'Linux machine', unknown: 'host machine' },
    hostTitle: (label) => `Open on the session’s ${label}`,
};
const zhHans: LocalIdeCopy = {
    openVscode: '在 VS Code 中打开', openCursor: '在 Cursor 中打开',
    jumpsToLine: (line) => `跳转到第 ${line} 行`, ideHint: '用本机已安装的编辑器打开',
    host: { mac: 'Mac', windows: 'Windows 电脑', linux: 'Linux 主机', unknown: '宿主机' },
    hostTitle: (label) => `在会话所在的 ${label} 上打开`,
};
const zhHant: LocalIdeCopy = {
    openVscode: '在 VS Code 中開啟', openCursor: '在 Cursor 中開啟',
    jumpsToLine: (line) => `跳轉到第 ${line} 行`, ideHint: '用本機已安裝的編輯器開啟',
    host: { mac: 'Mac', windows: 'Windows 電腦', linux: 'Linux 主機', unknown: '主機' },
    hostTitle: (label) => `在工作階段所在的 ${label} 上開啟`,
};
const ja: LocalIdeCopy = {
    openVscode: 'VS Code で開く', openCursor: 'Cursor で開く',
    jumpsToLine: (line) => `${line} 行目へ移動`, ideHint: 'この端末にインストール済みのエディターで開きます',
    host: { mac: 'Mac', windows: 'Windows PC', linux: 'Linux マシン', unknown: 'ホストマシン' },
    hostTitle: (label) => `セッションの ${label} で開く`,
};
const de: LocalIdeCopy = {
    openVscode: 'In VS Code öffnen', openCursor: 'In Cursor öffnen',
    jumpsToLine: (line) => `Springt zu Zeile ${line}`, ideHint: 'Öffnet im Editor, der auf diesem Gerät installiert ist',
    host: { mac: 'Mac', windows: 'Windows-PC', linux: 'Linux-Rechner', unknown: 'Hostrechner' },
    hostTitle: (label) => `Auf dem ${label} der Sitzung öffnen`,
};
const es: LocalIdeCopy = {
    openVscode: 'Abrir en VS Code', openCursor: 'Abrir en Cursor',
    jumpsToLine: (line) => `Salta a la línea ${line}`, ideHint: 'Se abre en el editor instalado en este dispositivo',
    host: { mac: 'Mac', windows: 'PC con Windows', linux: 'equipo Linux', unknown: 'equipo anfitrión' },
    hostTitle: (label) => `Abrir en el ${label} de la sesión`,
};
const fr: LocalIdeCopy = {
    openVscode: 'Ouvrir dans VS Code', openCursor: 'Ouvrir dans Cursor',
    jumpsToLine: (line) => `Va à la ligne ${line}`, ideHint: 'S’ouvre dans l’éditeur installé sur cet appareil',
    host: { mac: 'Mac', windows: 'PC Windows', linux: 'machine Linux', unknown: 'machine hôte' },
    hostTitle: (label) => `Ouvrir sur le ${label} de la session`,
};
const ru: LocalIdeCopy = {
    openVscode: 'Открыть в VS Code', openCursor: 'Открыть в Cursor',
    jumpsToLine: (line) => `Переход к строке ${line}`, ideHint: 'Откроется в редакторе, установленном на этом устройстве',
    host: { mac: 'Mac', windows: 'ПК с Windows', linux: 'машина с Linux', unknown: 'хост-машина' },
    hostTitle: (label) => `Открыть на ${label} сессии`,
};

export const LOCAL_IDE_COPY: Record<SupportedLanguage, LocalIdeCopy> = {
    en, 'zh-Hans': zhHans, 'zh-SG': zhHans, 'zh-TW': zhHant, 'zh-HK': zhHant, 'zh-MO': zhHant, ja, de, es, fr, ru,
};

export function getLocalIdeCopy(language: SupportedLanguage): LocalIdeCopy {
    return LOCAL_IDE_COPY[language] ?? en;
}
