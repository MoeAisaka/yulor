import { describe, expect, it } from 'vitest';
import {
    chooseLowerMcpProtocolVersion,
    hasLockedMcpProtocolVersionHeader,
    parseUnsupportedMcpProtocolVersion,
    rewriteMcpInitializeProtocolVersion,
    shouldClampMcpProtocolVersion,
} from './mcpProtocolCompat';

describe('mcpProtocolCompat', () => {
    it('extracts highest compatible version from mixed-node 400 error payloads', () => {
        const gatewayErr = JSON.stringify({
            jsonrpc: '2.0',
            id: 'server-error',
            error: {
                code: -32600,
                message: 'Bad Request: Unsupported protocol version: 2026-07-28. Supported versions: 2024-11-05, 2025-03-26, 2025-06-18, 2025-11-25',
            },
        });
        expect(parseUnsupportedMcpProtocolVersion(gatewayErr, '2026-07-28')).toBe('2025-11-25');
        expect(parseUnsupportedMcpProtocolVersion(gatewayErr, '2025-11-25')).toBeNull();
    });

    it('extracts highest compatible version from @modelcontextprotocol/sdk parenthesized 400 error payloads', () => {
        const sdkErr = JSON.stringify({
            jsonrpc: '2.0',
            error: {
                code: -32000,
                message: 'Bad Request: Unsupported protocol version: 2026-07-28 (supported versions: 2025-06-18, 2025-03-26, 2024-11-05)',
            },
            id: null,
        });
        expect(parseUnsupportedMcpProtocolVersion(sdkErr, '2026-07-28')).toBe('2025-06-18');
    });

    it('falls back progressively when upstream cites attemptedVersion without listing supported versions', () => {
        expect(parseUnsupportedMcpProtocolVersion('Bad Request: Unsupported protocol version: 2026-07-28', '2026-07-28')).toBe('2025-11-25');
        expect(parseUnsupportedMcpProtocolVersion('Bad Request: Unsupported protocol version: 2025-11-25', '2025-11-25')).toBe('2025-06-18');
        expect(parseUnsupportedMcpProtocolVersion('Bad Request: Unsupported protocol version: 2024-11-05', '2024-11-05')).toBeNull();
    });

    it('rejects unrelated 400 errors including TLS error strings and mismatched cited versions', () => {
        expect(parseUnsupportedMcpProtocolVersion('{"error":"tool failed: tls: unsupported protocol version"}', '2025-11-25')).toBeNull();
        expect(parseUnsupportedMcpProtocolVersion('Bad Request: Unsupported protocol version: 2099-01-01', '2026-07-28')).toBeNull();
        expect(parseUnsupportedMcpProtocolVersion('Bad Request: Unsupported protocol version: 2024-11-05. Supported versions: 2025-06-18, 2025-11-25', '2024-11-05')).toBeNull();
        expect(parseUnsupportedMcpProtocolVersion('{"error":"Invalid tool arguments"}', '2026-07-28')).toBeNull();
        expect(parseUnsupportedMcpProtocolVersion('', '2026-07-28')).toBeNull();
    });

    it('clamps only newer versions and keeps learned versions monotonically lower', () => {
        expect(shouldClampMcpProtocolVersion('2026-07-28', '2025-11-25')).toBe(true);
        expect(shouldClampMcpProtocolVersion('2025-11-25', '2025-11-25')).toBe(false);
        expect(shouldClampMcpProtocolVersion('2025-03-26', '2025-11-25')).toBe(false);
        expect(shouldClampMcpProtocolVersion(undefined, '2025-11-25')).toBe(false);
        expect(chooseLowerMcpProtocolVersion('2025-06-18', '2025-11-25')).toBe('2025-06-18');
        expect(chooseLowerMcpProtocolVersion('2025-11-25', '2025-06-18')).toBe('2025-06-18');
        expect(hasLockedMcpProtocolVersionHeader({ 'MCP-Protocol-Version': '2025-06-18' })).toBe(true);
        expect(hasLockedMcpProtocolVersionHeader({ Authorization: 'Bearer x' })).toBe(false);
    });

    it('rewrites params.protocolVersion only on initialize payloads', () => {
        const initBuf = Buffer.from(JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2026-07-28', capabilities: {} },
        }), 'utf8');
        const rewritten = rewriteMcpInitializeProtocolVersion(initBuf, '2025-11-25');
        expect(JSON.parse(rewritten.toString('utf8')).params.protocolVersion).toBe('2025-11-25');

        const callBuf = Buffer.from(JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'create_document', arguments: { name: 'initialize', protocolVersion: '2026-07-28' } },
        }), 'utf8');
        expect(rewriteMcpInitializeProtocolVersion(callBuf, '2025-11-25')).toBe(callBuf);
    });
});
