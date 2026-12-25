import * as React from 'react';
import { Platform } from 'react-native';

type ClipboardSource = {
    items?: ArrayLike<{ kind: string; type: string; getAsFile: () => File | null }> | null;
    files?: ArrayLike<File> | null;
} | null | undefined;

/** Image files on the clipboard. Browsers list a screenshot under `items`; some only fill `files`. */
export function clipboardImageFiles(data: ClipboardSource): File[] {
    const fromItems = Array.from(data?.items ?? [])
        .filter((entry) => entry.kind === 'file' && entry.type.startsWith('image/'))
        .map((entry) => entry.getAsFile())
        .filter((file): file is File => Boolean(file));
    if (fromItems.length > 0) return fromItems;
    return Array.from(data?.files ?? []).filter((file) => file.type.startsWith('image/'));
}

/**
 * Web: pictures pasted anywhere inside `rootRef` go to `onFiles`. A paste without a picture is
 * left alone, so text still lands in the field.
 */
export function useImagePaste(rootRef: React.RefObject<unknown>, onFiles: (files: File[]) => void): void {
    const latest = React.useRef(onFiles);
    latest.current = onFiles;
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        const node = rootRef.current as HTMLElement | null;
        if (!node || typeof node.addEventListener !== 'function') return;
        const onPaste = (event: Event) => {
            const files = clipboardImageFiles((event as ClipboardEvent).clipboardData);
            if (files.length === 0) return;
            event.preventDefault();
            latest.current(files);
        };
        node.addEventListener('paste', onPaste);
        return () => node.removeEventListener('paste', onPaste);
    }, [rootRef]);
}
