export interface SavedFileHubAction {
    published: boolean;
    label: string;
    open: () => void;
    resourceUrl?: string;
    openInHub?: () => void;
    copyHubLink?: () => void;
}

// Publishing exists on Web only.
export function useSavedFileHubAction(_file: { id: string; name: string; size: number; sessionId?: string; messageId?: string }): SavedFileHubAction | null {
    return null;
}
