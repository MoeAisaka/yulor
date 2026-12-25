import * as React from 'react';

export interface SortablePinnedProjectsProps {
    ids: string[];
    disabled?: boolean;
    renderItem: (id: string) => React.ReactNode;
    /** `id` was dropped directly before or after `targetId`. */
    onReorder: (id: string, targetId: string, after: boolean) => void;
}

/** Native keeps the plain order; projects move there from the actions menu. */
export function SortablePinnedProjects({ ids, renderItem }: SortablePinnedProjectsProps) {
    return <>{ids.map((id) => <React.Fragment key={id}>{renderItem(id)}</React.Fragment>)}</>;
}
