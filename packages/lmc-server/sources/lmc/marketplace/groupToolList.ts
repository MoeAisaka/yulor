import { StringDecoder } from 'node:string_decoder';
import type { PinnedHttpStreamResponse } from '../resourceHub/tlsPin';
import type { McpRelayPolicy } from './types';
import { isGroupReadTool } from './groupReadTools';

// A list response can arrive as JSON or one SSE event on a long-lived
// connection. Never pipe the unfiltered body, even on malformed input.
export async function readGroupToolList(
    response: PinnedHttpStreamResponse, serverName: string, policy: McpRelayPolicy | null,
    requestId: unknown, maxBytes: number, timeoutMs: number,
) {
    const timer = setTimeout(response.abort, timeoutMs);
    const decoder = new StringDecoder('utf8');
    const sse = String(response.headers['content-type']).toLowerCase().includes('text/event-stream');
    let bytes = 0;
    let pending = '';
    const parse = (data: string) => {
        const rpc = JSON.parse(data);
        if (rpc?.jsonrpc !== '2.0' || rpc.id !== requestId || !Array.isArray(rpc.result?.tools)) {
            throw new Error('Invalid tool list');
        }
        const tools = rpc.result.tools.filter((tool: { name?: unknown } | null) =>
            typeof tool?.name === 'string' && isGroupReadTool(serverName, tool.name, policy));
        const { nextCursor } = rpc.result;
        return { jsonrpc: '2.0', id: rpc.id, result: { tools, ...(typeof nextCursor === 'string' ? { nextCursor } : {}) } };
    };
    try {
        for await (const chunk of response.stream) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            bytes += buffer.length;
            if (bytes > maxBytes) throw new Error('Tool list too large');
            const part = decoder.write(buffer);
            pending += part;
            if (!sse || !part.includes('\n')) continue;
            const frames = pending.split(/\r?\n\r?\n/);
            pending = frames.pop()!;
            for (const frame of frames) {
                const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
                    .map(line => line.slice(5).trimStart()).join('\n');
                if (data) return parse(data);
            }
        }
        if (sse) throw new Error('Missing tool list event');
        return parse(pending + decoder.end());
    } finally {
        clearTimeout(timer);
        response.abort();
    }
}
