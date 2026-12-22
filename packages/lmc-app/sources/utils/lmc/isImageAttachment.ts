import { resolveFileImageMime } from '@/utils/lmc/fileKinds';

/**
 * Whether a `file` attachment renders as a picture. Kept free of React Native so
 * the queue projection can share it with `FileView` without an import cycle.
 */
export function isImageAttachmentInput(input: { name: string; image?: { width: number; height: number } }): boolean {
    if (input.image && input.image.width > 0 && input.image.height > 0) return true;
    return Boolean(resolveFileImageMime(input.name, '', true));
}
