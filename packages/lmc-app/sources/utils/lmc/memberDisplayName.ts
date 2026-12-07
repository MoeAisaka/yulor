const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Formats a member's username/display name with an optional admin-only remark
 * appended in parentheses: `username（小铁）` (CJK) or `username (Alex)` (ASCII).
 * Zero runtime/framework imports so it is safe in both UI and pure-Node test modules.
 */
export function formatMemberUsernameWithNote(
    baseName: string | null | undefined,
    adminNote: string | null | undefined,
    fallback = '',
    preferFullWidth?: boolean,
): string {
    const name = (baseName ?? '').trim() || fallback.trim();
    const note = (adminNote ?? '').trim();
    if (!name) return note;
    if (!note || note === name) return name;
    const useFullWidth = preferFullWidth ?? CJK_RE.test(note);
    return useFullWidth ? `${name}（${note}）` : `${name} (${note})`;
}
