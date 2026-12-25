export interface SidebarStageManagerProps {
    /** False while the open sidebar covers the rail: the deck closes at once and stays closed. */
    visible: boolean;
    /** The room between the rail's two groups of buttons; as many thumbnails show as fit in it. */
    maxHeight: number;
    /** Opens the full session list. */
    onExpand: () => void;
}

/** Desktop web only: phones and tablets keep the floating session drawer. */
export function SidebarStageManager(_props: SidebarStageManagerProps): null {
    return null;
}
