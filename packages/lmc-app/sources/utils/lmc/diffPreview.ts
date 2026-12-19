import { parsePatch, type RawFile } from '@/components/diff/engine/parsePatch';

export interface PatchFile extends RawFile { additions: number; deletions: number; binary: boolean }
export interface PatchDocument { files: PatchFile[]; additions: number; deletions: number; lines: number }

/** Multi-file patch with per-file totals. Returns null when there is nothing diff-like in the text. */
export function parsePatchDocument(source: string): PatchDocument | null {
    const text = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    if (!/^(?:diff |--- |\+\+\+ |@@ )/m.test(text)) return null;
    const binary = new Set([...text.matchAll(/^Binary files (?:a\/)?(.+?) and (?:b\/)?(.+?) differ$/gm)].flatMap(match => [match[1], match[2]]));
    let lines = 0;
    const files = parsePatch(text).map<PatchFile>(file => {
        let additions = 0;
        let deletions = 0;
        for (const hunk of file.hunks) {
            lines += hunk.lines.length;
            for (const line of hunk.lines) {
                if (line.type === 'add') additions += 1;
                else if (line.type === 'del') deletions += 1;
            }
        }
        return { ...file, additions, deletions, binary: binary.has(file.path) };
    });
    if (!files.length) return null;
    return { files, lines, additions: files.reduce((sum, file) => sum + file.additions, 0), deletions: files.reduce((sum, file) => sum + file.deletions, 0) };
}
