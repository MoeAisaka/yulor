import * as React from 'react';

/** Provided by SessionTopBannerSlot around each self-hiding banner. */
export const TopNoticeReportContext = React.createContext<((visible: boolean) => void) | null>(null);

/**
 * A self-hiding banner tells the slot whether it currently has content. Call it
 * before any early return. Outside a slot it does nothing.
 */
export function useReportTopNotice(visible: boolean) {
    const report = React.useContext(TopNoticeReportContext);
    React.useLayoutEffect(() => { report?.(visible); }, [report, visible]);
    React.useLayoutEffect(() => () => { report?.(false); }, [report]);
}
