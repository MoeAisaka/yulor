import { Platform } from 'react-native';
import { apiSocket } from '@/sync/apiSocket';
import { downloadFileAsset, fileAssetBlob, getFileAsset } from '@/sync/apiFileAssets';
import { machineSetDefaultDownloadDir } from '@/sync/ops';
import { storage } from '@/sync/storage';
import type { Machine } from '@/sync/storageTypes';
import { sync } from '@/sync/sync';
import { showToast } from '@/components/lmc/Toast';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { isChineseLanguage } from '@/text';

export const MAX_LOCAL_OPEN_BYTES = 48 * 1024 * 1024;
export type LocalSaveMode = 'save' | 'reveal' | 'open';

function guessBrowserMime(name: string, fallback?: string): string {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    switch (ext) {
        case 'html':
        case 'htm':
            return 'text/html; charset=utf-8';
        case 'pdf':
            return 'application/pdf';
        case 'svg':
            return 'image/svg+xml';
        case 'png':
            return 'image/png';
        case 'jpg':
        case 'jpeg':
            return 'image/jpeg';
        case 'webp':
            return 'image/webp';
        case 'gif':
            return 'image/gif';
        case 'txt':
        case 'md':
        case 'csv':
        case 'log':
            return 'text/plain; charset=utf-8';
        case 'json':
            return 'application/json; charset=utf-8';
        default:
            return fallback || 'application/octet-stream';
    }
}

async function blobToBase64(blob: Blob): Promise<string> {
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

export function resolveFallbackMachineDownloadDir(machine?: Pick<Machine, 'metadata'> | null): string {
    const home = machine?.metadata?.homeDir?.trim();
    const isWin = machine?.metadata?.platform === 'win32' || Boolean(home && /^[a-zA-Z]:\\/.test(home));
    if (home) {
        const cleanHome = home.replace(/[\\/]+$/, '');
        return isWin ? `${cleanHome}\\Downloads\\Yulor` : `${cleanHome}/Downloads/Yulor`;
    }
    return isWin ? '~\\Downloads\\Yulor' : '~/Downloads/Yulor';
}

export function resolveEffectiveMachineDownloadDir(
    machine: Pick<Machine, 'id' | 'metadata'> | null | undefined,
    storedDownloadDirs?: Record<string, string> | null,
): string {
    if (!machine) return '~/Downloads/Yulor';
    const metaDir = machine.metadata?.defaultDownloadDir?.trim();
    if (metaDir) return metaDir;
    const prefDir = storedDownloadDirs?.[machine.id]?.trim();
    if (prefDir) return prefDir;
    return resolveFallbackMachineDownloadDir(machine);
}

export function pickPreferredDownloadMachine(
    machines: readonly Machine[],
    preferredMachineId?: string | null,
): Machine | null {
    const online = machines.filter((m) => m.active);
    if (!online.length) return machines[0] ?? null;
    if (preferredMachineId) {
        const hit = online.find((m) => m.id === preferredMachineId);
        if (hit) return hit;
    }
    if (typeof navigator !== 'undefined') {
        const ua = navigator.userAgent.toLowerCase();
        const wantPlatform = ua.includes('mac') ? 'darwin' : ua.includes('win') ? 'win32' : ua.includes('linux') ? 'linux' : null;
        if (wantPlatform) {
            const match = online.find((m) => m.metadata?.platform === wantPlatform);
            if (match) return match;
        }
    }
    return online[0];
}

export async function openSavedFileInBrowserTab(id: string): Promise<void> {
    const zh = isChineseLanguage();
    const file = await getFileAsset(id);
    if (file.manifest.size > MAX_LOCAL_OPEN_BYTES) {
        showToast(zh ? '文件较大，已转为直接下载' : 'File is large; starting download instead', 'info');
        await downloadFileAsset(file);
        return;
    }
    const rawBlob = await fileAssetBlob(file, MAX_LOCAL_OPEN_BYTES);
    const typedBlob = new Blob([rawBlob], { type: guessBrowserMime(file.manifest.name, file.manifest.mimeType) });
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
        const url = URL.createObjectURL(typedBlob);
        const win = window.open(url, '_blank', 'noopener,noreferrer');
        if (!win) {
            URL.revokeObjectURL(url);
            await downloadFileAsset(file);
            showToast(zh ? '浏览器拦截了新标签页，已自动转为下载' : 'Popup blocked; downloaded file instead', 'info');
            return;
        }
        setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
        return;
    }
    await downloadFileAsset(file);
}

export type SaveFileToMachineResult =
    | { ok: true; path: string; machineName: string; mode: LocalSaveMode }
    | { ok: false; blocked?: boolean; error: string };

export async function saveSavedFileToMachine(
    id: string,
    options: {
        machineId: string;
        targetDir?: string | null;
        mode?: LocalSaveMode;
        saveAsDefault?: boolean;
    },
): Promise<SaveFileToMachineResult> {
    const zh = isChineseLanguage();
    const mode: LocalSaveMode = options.mode ?? 'save';
    const state = storage.getState();
    const machine = state.machines?.[options.machineId];
    if (!machine || !machine.active) {
        const err = zh ? '目标设备当前离线，请切换在线设备或改用「下载到此设备」' : 'Target device is offline. Pick an online device or use Download here.';
        showToast(err, 'error');
        return { ok: false, error: err };
    }

    const file = await getFileAsset(id);
    if (file.manifest.size > MAX_LOCAL_OPEN_BYTES) {
        const err = zh ? '文件超过 48 MB 远程保存上限，请改用「下载到此设备」' : 'File exceeds the 48 MB remote save limit. Please use Download here.';
        showToast(err, 'error');
        return { ok: false, error: err };
    }

    const trimmedTargetDir = options.targetDir?.trim() || undefined;
    const blob = await fileAssetBlob(file, MAX_LOCAL_OPEN_BYTES);
    const contentBase64 = await blobToBase64(blob);

    const reply = await apiSocket.machineRPC<
        { ok?: boolean; blocked?: boolean; path?: string; dir?: string; error?: string },
        { name: string; contentBase64: string; reveal: boolean; mode: LocalSaveMode; targetDir?: string }
    >(machine.id, 'open-local-file', {
        name: file.manifest.name,
        contentBase64,
        reveal: mode === 'reveal',
        mode,
        ...(trimmedTargetDir ? { targetDir: trimmedTargetDir } : {}),
    });

    if (reply?.ok) {
        const devName = machineDisplayName(machine, machine.id.slice(-6));
        const savedPath = reply.path || (trimmedTargetDir ? `${trimmedTargetDir}/${file.manifest.name}` : file.manifest.name);

        // Remember last target machine and optionally persist default download directory.
        const nextDownloadDirs = { ...(state.settings.machineDownloadDirs || {}) };
        let shouldPersistSettings = state.settings.lastDownloadMachineId !== machine.id;
        if (options.saveAsDefault && trimmedTargetDir) {
            const setRes = await machineSetDefaultDownloadDir(machine.id, trimmedTargetDir).catch(() => ({ ok: false as const, error: '' }));
            const finalDefault = setRes.ok ? setRes.path : trimmedTargetDir;
            nextDownloadDirs[machine.id] = finalDefault;
            shouldPersistSettings = true;
            if (setRes.ok) {
                void sync.refreshMachines().catch(() => {});
            }
        }
        if (shouldPersistSettings) {
            sync.applySettings({
                lastDownloadMachineId: machine.id,
                ...(options.saveAsDefault && trimmedTargetDir ? { machineDownloadDirs: nextDownloadDirs } : {}),
            });
        }

        const msg = mode === 'open'
            ? (zh ? `已保存到 ${devName} 并用默认软件打开` : `Saved & opened on ${devName}`)
            : mode === 'reveal'
                ? (zh ? `已保存到 ${devName} 并打开文件夹` : `Saved & revealed on ${devName}`)
                : (zh ? `已保存到 ${devName}：${savedPath}` : `Saved to ${devName}: ${savedPath}`);
        showToast(msg, 'info');
        return { ok: true, path: savedPath, machineName: devName, mode };
    }

    if (reply?.blocked) {
        const err = reply.error || (zh ? '安全限制：可执行文件禁止直接启动，请改选「仅保存」或「打开文件夹」' : 'Executable launch blocked. Choose Save only or Open folder.');
        showToast(err, 'error');
        return { ok: false, blocked: true, error: err };
    }

    const err = reply?.error || (zh ? '保存到设备失败，请确认设备 Agent 已升级至最新版本' : 'Failed to save to device. Ensure the device Agent is up to date.');
    showToast(err, 'error');
    return { ok: false, error: err };
}

export async function openSavedFileLocally(
    id: string,
    options?: { reveal?: boolean; machineId?: string | null; targetDir?: string | null },
): Promise<void> {
    const zh = isChineseLanguage();
    const reveal = options?.reveal === true;
    const state = storage.getState();
    const machines = Object.values(state.machines || {});
    const machine = pickPreferredDownloadMachine(machines, options?.machineId ?? state.settings.lastDownloadMachineId);
    if (!machine || !machine.active) {
        await downloadSavedFileDirect(id);
        return;
    }

    try {
        const res = await saveSavedFileToMachine(id, {
            machineId: machine.id,
            targetDir: options?.targetDir ?? resolveEffectiveMachineDownloadDir(machine, state.settings.machineDownloadDirs),
            mode: reveal ? 'reveal' : 'open',
        });
        if (!res.ok && !res.blocked) {
            await downloadSavedFileDirect(id);
        }
    } catch {
        const file = await getFileAsset(id);
        await downloadFileAsset(file);
        showToast(zh ? '已下载到当前浏览设备' : 'Downloaded to this device', 'info');
    }
}

export async function downloadSavedFileDirect(id: string): Promise<void> {
    const zh = isChineseLanguage();
    const file = await getFileAsset(id);
    await downloadFileAsset(file);
    showToast(zh ? `已开始下载：${file.manifest.name}` : `Downloading ${file.manifest.name}`, 'info');
}

export async function copySavedFileLink(id: string): Promise<void> {
    const zh = isChineseLanguage();
    const url = typeof window !== 'undefined'
        ? new URL('/saved-files/' + encodeURIComponent(id), window.location.origin).href
        : id;
    try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(url);
            showToast(zh ? '已复制文件链接' : 'File link copied', 'info');
            return;
        }
    } catch {
        // ignore clipboard error
    }
    showToast(zh ? '复制失败，请打开文件详情后分享' : 'Unable to copy link', 'error');
}
