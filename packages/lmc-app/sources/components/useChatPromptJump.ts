import * as React from 'react';
import type { FlatList } from 'react-native';
import type { DisplayItem } from '@/hooks/useGroupedMessages';
import type { ChatPromptEntry } from './ChatPromptNavigation';

export function useChatPromptJump(
    listRef: React.RefObject<FlatList<DisplayItem> | null>,
    entries: ChatPromptEntry[],
    topInset: number,
) {
    const [selectedId, setSelectedId] = React.useState<string | null>(null);
    const [jumpFailed, setJumpFailed] = React.useState(false);
    const retry = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingId = React.useRef<string | null>(null);
    const indices = React.useMemo(() => new Map(entries.map((entry) => [entry.id, entry.index])), [entries]);
    const currentIndices = React.useRef(indices);
    React.useLayoutEffect(() => { currentIndices.current = indices; }, [indices]);

    const cancelJump = React.useCallback(() => {
        if (retry.current != null) clearTimeout(retry.current);
        retry.current = null;
        pendingId.current = null;
    }, []);
    React.useEffect(() => cancelJump, [cancelJump]);

    const onScrollToIndexFailed = React.useCallback(({ averageItemLength, index }: {
        averageItemLength: number;
        index: number;
    }) => {
        const list = listRef.current;
        const node = list?.getScrollableNode() as HTMLElement | null;
        if (!node || !pendingId.current) return;
        // Far rows have no measured frame yet. Move toward the end of the
        // measured region so VirtualizedList lays out the next window.
        const furthestOffset = node.scrollHeight - node.clientHeight;
        const approximateOffset = Math.max(node.scrollTop + node.clientHeight, averageItemLength * index);
        list?.scrollToOffset({ offset: Math.min(approximateOffset, furthestOffset), animated: false });
    }, [listRef]);

    const jumpToPrompt = React.useCallback((id: string) => {
        cancelJump();
        setJumpFailed(false);
        pendingId.current = id;
        const deadline = performance.now() + 5000;
        const tryJump = () => {
            const list = listRef.current;
            const node = list?.getScrollableNode() as HTMLElement | null;
            const index = currentIndices.current.get(id);
            if (!node || !list || index == null || performance.now() >= deadline) {
                cancelJump();
                setJumpFailed(true);
                return;
            }

            const row = node.querySelector<HTMLElement>(`[data-lmc-prompt-id="${CSS.escape(id)}"]`);
            if (row?.offsetHeight) {
                const viewport = node.getBoundingClientRect();
                // The list is inverted, so increasing the offset moves the
                // target down visually. Rects include web zoom; scrollTop does not.
                const scale = viewport.height / node.clientHeight;
                const inset = Math.min(node.clientHeight / 2, Math.max(topInset + 12, node.clientHeight * 0.2));
                const offset = node.scrollTop + (viewport.top - row.getBoundingClientRect().top) / scale + inset;
                cancelJump();
                list.scrollToOffset({ offset: Math.max(0, offset), animated: false });
                setSelectedId(id);
                if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                    row.querySelector('[data-lmc-prompt-bubble]')?.animate?.([
                        { outline: '2px solid rgba(69, 137, 236, 0.8)', outlineOffset: '2px' },
                        { outline: '2px solid transparent', outlineOffset: '2px' },
                    ], { duration: 1100, easing: 'ease-out' });
                }
                return;
            }

            list.scrollToIndex({ index, animated: false, viewPosition: 0.75 });
            retry.current = setTimeout(tryJump, 75);
        };
        tryJump();
    }, [cancelJump, listRef, topInset]);

    return { selectedId, jumpFailed, pendingId, jumpToPrompt, cancelJump, onScrollToIndexFailed };
}
