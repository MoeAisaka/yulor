import { Platform } from 'react-native';
import { apiSocket } from '@/sync/apiSocket';
import { downloadFileAsset, fileAssetBlob, getFileAsset } from '@/sync/apiFileAssets';
import { storage } from '@/sync/storage';
import { showToast } from '@/components/lmc/Toast';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { isChineseLanguage } from '@/text';

const MAX_LOCAL_OPEN_BYTES = 48 * 1024 * 1024;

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

function pickLocalOpenMachine(preferredMachineId?: string | null) {
    const machines = Object.values(storage.getState().machines || {}).filter((m) => m.active);
    if (!machines.length) return null;
    if (preferredMachineId) {
        const hit = machines.find((m) => m.id === preferredMachineId);
        if (hit) return hit;
    }
    // Prefer a desktop host matching the browser's OS when available
    if (typeof navigator !== 'undefined') {
        const ua = navigator.userAgent.toLowerCase();
        const wantPlatform = ua.includes('mac') ? 'darwin' : ua.includes('win') ? 'win32' : ua.includes('linux') ? 'linux' : null;
        if (wantPlatform) {
            const match = machines.find((m) => m.metadata?.platform === wantPlatform);
            if (match) return match;
        }
    }
    return machines[0];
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
            // Popup blocked: fall back cleanly to download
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

export async function openSavedFileLocally(
    id: string,
    options?: { reveal?: boolean; machineId?: string | null },
): Promise<void> {
    const zh = isChineseLanguage();
    const reveal = options?.reveal === true;
    const file = await getFileAsset(id);
    if (file.manifest.size > MAX_LOCAL_OPEN_BYTES) {
        showToast(zh ? '文件超过 48 MB 快捷打开上限，已转为下载' : 'File exceeds 48 MB quick-open limit; downloading instead', 'info');
        await downloadFileAsset(file);
        return;
    }

    const machine = pickLocalOpenMachine(options?.machineId);
    if (!machine) {
        await downloadFileAsset(file);
        showToast(zh ? '已下载到本地，点击浏览器下载栏即可用默认软件打开' : 'Downloaded locally; click it in your browser bar to open', 'info');
        return;
    }

    try {
        const blob = await fileAssetBlob(file, MAX_LOCAL_OPEN_BYTES);
        const contentBase64 = await blobToBase64(blob);
        const reply = await apiSocket.machineRPC<
            { ok?: boolean; blocked?: boolean; path?: string; error?: string },
            { name: string; contentBase64: string; reveal: boolean }
        >(machine.id, 'open-local-file', {
            name: file.manifest.name,
            contentBase64,
            reveal,
        });
        if (reply?.ok) {
            const devName = machineDisplayName(machine, machine.id.slice(-6));
            showToast(
                reveal
                    ? (zh ? `已拉回 ${devName} 并在文件夹中定位` : `Saved & revealed on ${devName}`)
                    : (zh ? `已拉回 ${devName} 并用默认软件打开` : `Opened on ${devName} with default app`),
                'info',
            );
            return;
        }
        if (reply?.blocked) {
            showToast(reply.error || (zh ? '安全限制：可执行文件禁止直接启动' : 'Blocked executable file type'), 'error');
            return;
        }
        throw new Error(reply?.error || 'open_failed');
    } catch {
        // Graceful fallback when machine is on older Agent (< 1.2.247) or unreachable
        await downloadFileAsset(file);
        showToast(zh ? '已下载到本地（点击浏览器下载栏即可用默认软件打开）' : 'Downloaded locally (open from browser downloads)', 'info');
    }
}

export async function downloadSavedFileDirect(id: string): Promise<void> {
    const file = await getFileAsset(id);
    await downloadFileAsset(file);
}

export async function copySavedFileLink(id: string): Promise<void> {
    const zh = isChineseLanguage();
    const url = typeof window !== 'undefined' ? `${window.location.origin}/files/${encodeURIComponent(id)}` : id;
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
