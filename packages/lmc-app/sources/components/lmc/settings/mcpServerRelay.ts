import type { MarketplaceMcpSpec } from '@/sync/apiMarketplace';

export const cleanTlsPin = (raw: string): string => raw.replace(/[\s:-]/g, '').toLowerCase();
/** Blank means no pin. */
export const isTlsPinValid = (raw: string): boolean => /^(?:[0-9a-f]{64})?$/.test(cleanTlsPin(raw));
/** What a new item carries; nothing at all when neither is used. */
export const relaySpec = (serverRelay: boolean, tlsPin: string, transport: MarketplaceMcpSpec['transport'] = 'http'): Pick<MarketplaceMcpSpec, 'serverRelay' | 'tlsPinSha256'> => ({
    ...(serverRelay && transport === 'http' ? { serverRelay: true } : {}),
    ...(cleanTlsPin(tlsPin) ? { tlsPinSha256: cleanTlsPin(tlsPin) } : {}),
});
export const tlsPinProblem = (raw: string, zh: boolean): string | null =>
    (isTlsPinValid(raw) ? null : zh ? 'TLS 证书指纹应为 64 位十六进制' : 'The TLS fingerprint must be 64 hexadecimal digits');

export function relayConfigProblem(input: {
    serverRelay: boolean;
    tlsPin: string;
    transport: MarketplaceMcpSpec['transport'];
    url: string;
    hasUrlField: boolean;
}, zh: boolean): string | null {
    const pinErr = tlsPinProblem(input.tlsPin, zh);
    if (pinErr) return pinErr;
    const trimmedUrl = input.url.trim();
    if (input.serverRelay) {
        if (input.transport !== 'http') {
            return zh ? '服务端转发仅支持 Remote HTTP (Streamable HTTP) MCP' : 'Server relay is only available for Remote HTTP (Streamable HTTP) MCPs';
        }
        if (input.hasUrlField) {
            return zh ? '开启服务端转发时不能添加订阅者 URL 配置项' : 'Subscriber URL fields cannot be used when server relay is enabled';
        }
        if (!trimmedUrl) {
            return zh ? '开启服务端转发时必须填写固定的服务端地址' : 'A fixed server URL is required when server relay is enabled';
        }
        const schemeHost = /^https?:\/\/([^/?#]+)/i.exec(trimmedUrl);
        if (!schemeHost || schemeHost[1].includes('${') || schemeHost[1].includes('}') || schemeHost[1].includes('@')) {
            return zh ? '开启服务端转发时必须使用固定的协议与主机名，仅允许在路径或查询参数中使用密钥占位符' : 'Server relay requires a fixed scheme and hostname; secret placeholders are allowed only in the path or query';
        }
    }
    if (cleanTlsPin(input.tlsPin) && trimmedUrl && !trimmedUrl.startsWith('${') && !/^https:\/\//i.test(trimmedUrl)) {
        return zh ? '配置 TLS 证书指纹时必须使用 https:// 地址' : 'TLS certificate pinning requires an https:// URL';
    }
    return null;
}
