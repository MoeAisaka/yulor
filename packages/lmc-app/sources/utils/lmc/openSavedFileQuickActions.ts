import { Platform } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { showToast } from '@/components/lmc/Toast';
import { downloadFileAsset, fileAssetBlob, getFileAsset } from '@/sync/apiFileAssets';
import { saveFileToBoundSshDevice, type LanSshDeviceEntry } from '@/sync/apiAccounts';
import { storage } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { isChineseLanguage } from '@/text';

export const MAX_LOCAL_OPEN_BYTES = 48 * 1024 * 1024;
export type LocalSaveMode = 'save' | 'reveal' | 'open';

export function normalizeBoundSshAliasKey(alias: string): string {
    return alias.trim().toLowerCase();
}

export function resolveFallbackBoundDeviceDownloadDir(device: Pick<LanSshDeviceEntry, 'os' | 'username'>): string {
    if (device.os === 'windows') {
        const user = device.username?.trim();
        return user ? `C:\\Users\\${user}\\Downloads\\Yulor` : '~\\Downloads\\Yulor';
    }
    return '~/Downloads/Yulor';
}

export function resolveBoundDeviceDownloadDir(
    device: Pick<LanSshDeviceEntry, 'alias' | 'os' | 'username'>,
    storedDirs?: Record<string, string> | null,
): string {
    const key = normalizeBoundSshAliasKey(device.alias);
    const saved = storedDirs?.[key]?.trim() || storedDirs?.[device.alias]?.trim();
    if (saved) return saved;
    return resolveFallbackBoundDeviceDownloadDir(device);
}

export function pickPreferredBoundSshDevice(
    devices: readonly LanSshDeviceEntry[],
    preferredAlias?: string | null,
): LanSshDeviceEntry | null {
    if (devices.length === 0) return null;
    const pref = preferredAlias?.trim().toLowerCase();
    if (pref) {
        const matched = devices.find((d) => d.alias.toLowerCase() === pref);
        if (matched) return matched;
    }
    const withCompanion = devices.find((d) => d.companion?.installed);
    if (withCompanion) return withCompanion;
    return devices[0];
}

function blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        if (typeof FileReader !== 'undefined') {
            const reader = new FileReader();
            reader.onload = () => {
                const raw = typeof reader.result === 'string' ? reader.result : '';
                const comma = raw.indexOf(',');
                resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
            };
            reader.onerror = () => reject(reader.error ?? new Error('Failed to encode file'));
            reader.readAsDataURL(blob);
            return;
        }
        blob.arrayBuffer().then((buf) => {
            const bytes = new Uint8Array(buf);
            let binary = '';
            const chunk = 0x8000;
            for (let i = 0; i < bytes.length; i += chunk) {
                binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
            }
            resolve(btoa(binary));
        }, reject);
    });
}

function resolveBrowserPreviewMime(name: string, mimeType: string): string {
    const ext = name.match(/\.([a-z0-9]{1,10})$/i)?.[1].toLowerCase() ?? '';
    if (ext === 'html' || ext === 'htm') return 'text/html; charset=utf-8';
    if (ext === 'pdf') return 'application/pdf';
    if (ext === 'svg') return 'image/svg+xml';
    if (ext === 'png') return 'image/png';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'gif') return 'image/gif';
    if (ext === 'txt' || ext === 'md' || ext === 'csv' || ext === 'json') return 'text/plain; charset=utf-8';
    return mimeType || 'application/octet-stream';
}

export async function openSavedFileInBrowserTab(fileId: string): Promise<void> {
    const zh = isChineseLanguage();
    if (Platform.OS !== 'web' || typeof window === 'undefined') {
        showToast(zh ? '请点击卡片在应用内预览' : 'Tap the card to preview in-app', 'info');
        return;
    }
    const popup = window.open('about:blank', '_blank');
    if (popup) {
        try {
            popup.opener = null;
        } catch {
            // Ignore cross-browser opener assignment errors.
        }
    }
    try {
        const file = await getFileAsset(fileId);
        if (file.manifest.size > MAX_LOCAL_OPEN_BYTES) {
            if (popup && !popup.closed) popup.close();
            showToast(zh ? '文件超过 48 MB，正在改用浏览器直接下载…' : 'File exceeds 48 MB; starting browser download…', 'info');
            await downloadFileAsset(file);
            return;
        }
        const rawBlob = await fileAssetBlob(file, MAX_LOCAL_OPEN_BYTES);
        const mime = resolveBrowserPreviewMime(file.manifest.name, file.manifest.mimeType);
        const typedBlob = new Blob([rawBlob], { type: mime });
        const objectUrl = URL.createObjectURL(typedBlob);
        if (popup && !popup.closed) {
            popup.location.replace(objectUrl);
        } else {
            const a = document.createElement('a');
            a.href = objectUrl;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.click();
        }
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10 * 60 * 1000);
    } catch (error) {
        if (popup && !popup.closed) popup.close();
        showToast(error instanceof Error ? error.message : (zh ? '新标签页打开失败' : 'Failed to open in browser tab'), 'error');
    }
}

export async function saveSavedFileToBoundDevice(
    fileId: string,
    opts: {
        device: LanSshDeviceEntry;
        targetDir?: string;
        mode?: LocalSaveMode;
        saveAsDefault?: boolean;
        hostMachineId?: string;
    },
): Promise<{ ok: true; path: string; name: string; notice?: string } | { ok: false; error: string }> {
    const zh = isChineseLanguage();
    const mode: LocalSaveMode = opts.mode ?? 'save';
    try {
        const file = await getFileAsset(fileId);
        if (file.manifest.size > MAX_LOCAL_OPEN_BYTES) {
            const msg = zh
                ? '文件超过 48 MB 传输上限，请改用「下载到此设备」'
                : 'File exceeds 48 MB transfer limit; use Download here instead.';
            showToast(msg, 'error');
            return { ok: false, error: msg };
        }
        const blob = await fileAssetBlob(file, MAX_LOCAL_OPEN_BYTES);
        const contentBase64 = await blobToBase64(blob);
        const storedDirs = storage.getState().settings.sshDeviceDownloadDirs ?? {};
        const trimmedTarget = opts.targetDir?.trim() || undefined;
        const effectiveDefault = storedDirs[normalizeBoundSshAliasKey(opts.device.alias)]?.trim() || undefined;

        const res = await saveFileToBoundSshDevice(opts.device.alias, {
            name: file.manifest.name,
            contentBase64,
            ...(trimmedTarget ? { targetDir: trimmedTarget } : {}),
            ...(effectiveDefault ? { defaultDownloadDir: effectiveDefault } : {}),
            mode,
            ...(opts.hostMachineId ? { hostMachineId: opts.hostMachineId } : {}),
        });

        if (!res.ok) {
            const msg = res.error || (zh ? '保存到绑定电脑失败' : 'Failed to save to bound computer');
            showToast(msg, 'error');
            return { ok: false, error: msg };
        }

        const nextPatch: Record<string, unknown> = {
            lastDownloadSshAlias: opts.device.alias,
        };
        if (opts.saveAsDefault && (trimmedTarget || res.dir)) {
            const nextDir = trimmedTarget || res.dir;
            nextPatch.sshDeviceDownloadDirs = {
                ...storedDirs,
                [normalizeBoundSshAliasKey(opts.device.alias)]: nextDir,
            };
        }
        sync.applySettings(nextPatch);

        if (res.notice) {
            showToast(res.notice, 'info');
        } else {
            const verb = mode === 'open'
                ? (zh ? '已保存并打开' : 'Saved & opened')
                : mode === 'reveal'
                    ? (zh ? '已保存并定位文件夹' : 'Saved & revealed')
                    : (zh ? '已保存到绑定电脑' : 'Saved to bound PC');
            showToast(`${verb}：${opts.device.alias} · ${res.path}`, 'info');
        }
        return { ok: true, path: res.path, name: res.name, notice: res.notice };
    } catch (error) {
        const msg = error instanceof Error ? error.message : (zh ? '保存到绑定电脑失败' : 'Failed to save to bound computer');
        showToast(msg, 'error');
        return { ok: false, error: msg };
    }
}

export async function downloadSavedFileDirect(fileId: string): Promise<void> {
    const zh = isChineseLanguage();
    try {
        const file = await getFileAsset(fileId);
        await downloadFileAsset(file);
        showToast(
            zh ? `已开始下载：${file.manifest.name}` : `Download started: ${file.manifest.name}`,
            'info',
        );
    } catch (error) {
        showToast(error instanceof Error ? error.message : (zh ? '下载失败' : 'Download failed'), 'error');
    }
}

export async function copySavedFileLink(fileId: string): Promise<void> {
    const zh = isChineseLanguage();
    const origin = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : '';
    const href = origin ? new URL(`/saved-files/${encodeURIComponent(fileId)}`, origin).href : `/saved-files/${encodeURIComponent(fileId)}`;
    try {
        if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(href);
        } else {
            await Clipboard.setStringAsync(href);
        }
        showToast(zh ? '已复制文件链接' : 'File link copied', 'info');
    } catch {
        showToast(zh ? '复制失败，请点击卡片进入详情页复制' : 'Copy failed; open file details to copy', 'error');
    }
}
