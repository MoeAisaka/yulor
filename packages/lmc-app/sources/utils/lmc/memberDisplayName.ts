const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Formats a member's label, leading with the admin-only remark when there is
 * one and keeping the username/display name in parentheses: `林默（username）`
 * (CJK) or `Alex (username)` (ASCII). The remark goes first so narrow rows
 * truncate the long account name rather than the name people recognise.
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
    return useFullWidth ? `${note}（${name}）` : `${note} (${name})`;
}
