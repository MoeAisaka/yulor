import { highlightLines } from '@/components/diff/engine/highlight';
import { detectLanguage } from '@/components/diff/engine/language';

export function tokenizeCode(code: string, language: string | null) {
    const key = language?.trim().toLowerCase().split(/\s+/)[0];
    const plain = [{ text: code, type: 'plain' }];
    if (!key || !/^[a-z0-9+#-]+$/.test(key) || code.length > 50000) return plain;
    const lang = key === 'c++' ? 'cpp' : key === 'c#' ? 'csharp' : key === 'shell' ? 'bash' : detectLanguage('file.' + key) || key;
    const tokens: typeof plain = [];
    let offset = 0;
    for (const [i, runs] of highlightLines(code, lang).entries()) {
        if (i) tokens.push({ type: 'plain', text: code[offset++] });
        for (const run of runs) {
            tokens.push({ type: run.k, text: code.slice(offset, offset + run.n) });
            offset += run.n;
        }
    }
    return offset === code.length && tokens.length < 6000 ? tokens : plain;
}
