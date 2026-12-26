import { logger } from "@/ui/logger";
import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { getProjectPath } from "./path";

const CHUNK_SIZE = 64 * 1024;
const MAX_LINE_CHARS = 16 * 1024 * 1024;

function isValidSessionLine(line: string, lineNumber: number): boolean {
    if (!line.trim()) return false; // Skip empty lines silently (not errors)
    try {
        const parsed = JSON.parse(line);
        // Accept sessions with any of these ID fields (different Claude Code versions)
        // Check for non-empty strings to handle edge cases robustly
        return (typeof parsed.uuid === 'string' && parsed.uuid.length > 0) ||         // Claude Code 2.1.x
               (typeof parsed.messageId === 'string' && parsed.messageId.length > 0) || // Older Claude Code
               (typeof parsed.leafUuid === 'string' && parsed.leafUuid.length > 0);     // Summary lines
    } catch (e) {
        // Log parse errors for debugging (following project convention)
        logger.debug(`[claudeCheckSession] Malformed JSON at line ${lineNumber}:`, e);
        return false;
    }
}

export function claudeCheckSession(sessionId: string, path: string) {
    const projectDir = getProjectPath(path);

    // Check if session id is in the project dir
    const sessionFile = join(projectDir, `${sessionId}.jsonl`);
    const sessionExists = existsSync(sessionFile);
    if (!sessionExists) {
        logger.debug(`[claudeCheckSession] Path ${sessionFile} does not exist`);
        return false;
    }

    // Stream in 64 KB chunks so large transcripts (>512 MB V8 string limit)
    // never throw ERR_STRING_TOO_LONG or allocate the whole file in memory,
    // and return immediately on the first valid line.
    let fd: number | null = null;
    let hasGoodMessage = false;
    try {
        fd = openSync(sessionFile, 'r');
        const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
        const decoder = new StringDecoder('utf8');
        let remainder = '';
        let skipUntilNewline = false;
        let lineNumber = 0;

        while (true) {
            const bytesRead = readSync(fd, buffer, 0, CHUNK_SIZE, null);
            if (bytesRead <= 0) break;

            const chunk = decoder.write(buffer.subarray(0, bytesRead));
            let start = 0;
            while (start < chunk.length) {
                const nl = chunk.indexOf('\n', start);
                if (nl === -1) {
                    if (!skipUntilNewline) {
                        const tail = chunk.slice(start);
                        if (remainder.length + tail.length > MAX_LINE_CHARS) {
                            skipUntilNewline = true;
                            remainder = '';
                        } else {
                            remainder += tail;
                        }
                    }
                    break;
                }

                lineNumber += 1;
                if (skipUntilNewline) {
                    skipUntilNewline = false;
                    remainder = '';
                } else {
                    const piece = chunk.slice(start, nl);
                    if (remainder.length + piece.length <= MAX_LINE_CHARS) {
                        const line = remainder + piece;
                        remainder = '';
                        if (isValidSessionLine(line, lineNumber)) {
                            hasGoodMessage = true;
                            break;
                        }
                    } else {
                        remainder = '';
                    }
                }
                start = nl + 1;
            }
            if (hasGoodMessage) break;
        }

        if (!hasGoodMessage && !skipUntilNewline) {
            const finalText = remainder + decoder.end();
            if (finalText.length > 0 && finalText.length <= MAX_LINE_CHARS) {
                lineNumber += 1;
                if (isValidSessionLine(finalText, lineNumber)) {
                    hasGoodMessage = true;
                }
            }
        }
    } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
            logger.debug(`[claudeCheckSession] Path ${sessionFile} disappeared during read`);
            return false;
        }
        logger.debug(`[claudeCheckSession] Failed to read ${sessionFile}:`, e);
        throw e;
    } finally {
        if (fd !== null) {
            try { closeSync(fd); } catch { /* ignore */ }
        }
    }

    // Log final validation result for observability
    logger.debug(`[claudeCheckSession] Session ${sessionId}: ${hasGoodMessage ? 'valid' : 'invalid'}`);

    return hasGoodMessage;
}