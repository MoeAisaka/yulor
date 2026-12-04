/** True when running in a browser tab/window that is currently hidden or occluded. */
export function isWebDocumentHidden(): boolean {
    return typeof document !== 'undefined' && document.hidden === true;
}
