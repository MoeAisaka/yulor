import { resolveBriefingAssetBlobUrl, type BriefingIssue } from '@/sync/apiBriefings';
import { briefingDownloadName } from '@/utils/lmc/briefingsViewModel';
import { showToast } from '../Toast';
import { isWeb, isZh } from './loungeTheme';

export function canDownloadBriefing(issue: BriefingIssue): boolean {
    return isWeb && Boolean(issue.fullImageUrl ?? issue.coverImageUrl);
}

/** Saves the original picture under the issue's own name. */
export async function downloadBriefing(issue: BriefingIssue): Promise<void> {
    const url = issue.fullImageUrl ?? issue.coverImageUrl;
    const src = url ? await resolveBriefingAssetBlobUrl(url) : null;
    if (!url || !src) {
        showToast(isZh() ? '下载失败，请重试' : 'Download failed. Try again.', 'error');
        return;
    }
    const type = /\.jpe?g$/.test(url) ? 'image/jpeg' : url.endsWith('.webp') ? 'image/webp' : 'image/png';
    const link = document.createElement('a');
    link.href = src;
    link.download = briefingDownloadName(issue, type);
    document.body.appendChild(link);
    link.click();
    link.remove();
}
