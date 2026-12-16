import * as React from 'react';
import { Platform } from 'react-native';

/**
 * The pane side of a tab strip: which pane is mounted, and which side it enters
 * from. `SettingsSegmentedControl role="tab"` calls `select` inside a React
 * transition and moves its own thumb first, so a heavy pane never delays a press.
 */
export function useTabPanel<T extends string>(initial: T, order: readonly T[]) {
    const [{ tab, dir }, setCommitted] = React.useState<{ tab: T; dir: 'left' | 'right' | null }>({ tab: initial, dir: null });
    const select = React.useCallback((next: T) => {
        setCommitted((prev) => prev.tab === next ? prev : { tab: next, dir: order.indexOf(next) > order.indexOf(prev.tab) ? 'right' : 'left' });
    }, [order]);
    /** Spread on the pane's wrapper, keyed by `tab`; the first pane shown simply appears. */
    const panelProps = (Platform.OS === 'web' && dir ? { dataSet: { yulorTabPanel: 'true', dir } } : {}) as object;
    return { tab, select, panelProps };
}
