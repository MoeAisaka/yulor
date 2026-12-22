import { describe, expect, it, vi } from 'vitest';
import type { MarketplaceFieldSpec, MarketplaceItemView } from '@/sync/apiMarketplace';

vi.mock('@/sync/apiAccounts', () => ({ accountRequest: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));

import {
    cleanMcpFields, createPresetField, deriveFieldKey, patchField, presetsFor, validateMcpFields, MCP_FIELDS_MAX,
} from './mcpFields';
import { buildEditPatch, createEditDraft, describeMcp } from './marketplaceVersions';
import { canPromoteCommunityToTeam } from '@/sync/marketplaceCommunity';

const stored: MarketplaceFieldSpec = {
    key: 'token', label: '令牌', labelEn: 'Token', helpText: '说明', helpTextEn: 'Help', defaultValue: 'x',
    target: 'header', targetName: 'Authorization', valuePrefix: 'Bearer ', secret: true, required: true,
};
const item = (mcp: object) => ({ id: 'a', kind: 'mcp', scope: 'personal', name: 'A', nameEn: 'A', description: '', descriptionEn: '', mcp: { serverName: 'a', transport: 'http', ...mcp } }) as unknown as MarketplaceItemView;

describe('subscriber field presets', () => {
    it('match the transport and never repeat a key', () => {
        expect(presetsFor('http')).toEqual(['url', 'bearer', 'apiKey', 'custom']);
        expect(presetsFor('stdio')).toEqual(['env', 'custom']);
        const bearer = createPresetField('bearer', 'http', ['apiToken'], false);
        expect(bearer).toMatchObject({ key: 'apiToken_2', target: 'header', targetName: 'Authorization', valuePrefix: 'Bearer ', secret: true, required: true });
        expect(createPresetField('apiKey', 'sse', [], true)).toMatchObject({ target: 'header', targetName: 'X-API-Key', secret: true, required: true });
        expect(createPresetField('custom', 'stdio', [], true)).toMatchObject({ target: 'env', label: '' });
        expect(createPresetField('url', 'http', [], true)).toMatchObject({ label: '服务地址', labelEn: 'Server URL', target: 'url' });
    });

    it('derive a safe key from the label', () => {
        expect(deriveFieldKey('Team ID', [])).toBe('teamId');
        expect(deriveFieldKey('访问令牌', [])).toBe('field');
        expect(deriveFieldKey('访问令牌', ['field'])).toBe('field_2');
        expect(deriveFieldKey('2fa code', [])).toBe('faCode');
    });
});

describe('editing a field', () => {
    it('drops English copies only when they would go stale', () => {
        expect(patchField(stored, { label: '新' }, false).labelEn).toBe('Token');
        expect(patchField(stored, { label: '新' }, true).labelEn).toBeUndefined();
        expect(patchField({ ...stored, labelEn: '令牌' }, { label: '新' }, false).labelEn).toBeUndefined();
        const url = patchField(stored, { target: 'url' }, false);
        expect(url.targetName).toBeUndefined();
        expect(url.valuePrefix).toBeUndefined();
    });

    it('cleans blanks but keeps the space after a prefix', () => {
        expect(cleanMcpFields([{ ...stored, placeholder: '  ', helpText: '', targetName: ' X-Token ' }])[0]).toEqual({
            key: 'token', label: '令牌', labelEn: 'Token', helpTextEn: 'Help', defaultValue: 'x', target: 'header', targetName: 'X-Token', valuePrefix: 'Bearer ', secret: true, required: true,
        });
    });

    it('reports the first problem', () => {
        const url = createPresetField('url', 'http', [], false);
        expect(validateMcpFields([url, stored], 'http', false)).toBeNull();
        expect(validateMcpFields([{ ...stored, label: ' ' }], 'http', false)).toContain('label');
        expect(validateMcpFields([{ ...stored, key: '1x' }], 'http', false)).toContain('key');
        expect(validateMcpFields([stored, stored], 'http', false)).toContain('Two fields');
        expect(validateMcpFields([url, { ...url, key: 'other' }], 'http', false)).toContain('Only one');
        expect(validateMcpFields([{ ...stored, targetName: '令牌' }], 'http', false)).toContain('header name');
        expect(validateMcpFields([{ ...stored, valuePrefix: '前缀' }], 'http', false)).toContain('ASCII');
        expect(validateMcpFields([url], 'stdio', false)).toContain('transport');
        expect(validateMcpFields([url], 'stdio', false, false)).toBeNull();
        expect(validateMcpFields(Array.from({ length: MCP_FIELDS_MAX + 1 }, (_, i) => ({ ...stored, key: `k${i}` })), 'http', false)).toContain('At most');
    });
});

describe('publishing field edits', () => {
    const source = item({ url: 'https://example.com/mcp', fields: [stored] });

    it('sends nothing when the fields were not touched', () => {
        expect(buildEditPatch(source, createEditDraft(source))).toEqual({});
    });

    it('keeps placeholder header templates untouched on metadata-only renames', () => {
        const templated = item({
            url: 'https://example.com/mcp',
            headers: { Authorization: 'Bearer ${token}' },
            fields: [stored],
        });
        const draft = createEditDraft(templated);
        const patch = buildEditPatch(templated, { ...draft, name: 'Renamed' });
        expect(patch).toEqual({ name: 'Renamed', nameEn: 'Renamed' });
        expect(patch.mcp).toBeUndefined();
    });

    it('sends changed fields and keeps the properties the form does not show', () => {
        const draft = createEditDraft(source);
        const next = buildEditPatch(source, { ...draft, fields: [{ ...draft.fields[0], placeholder: 'sk-…' }] });
        expect(next.mcp?.fields).toEqual([{ ...stored, placeholder: 'sk-…' }]);
        expect(next.mcp?.url).toBe('https://example.com/mcp');
    });

    it('lets a URL field replace the fixed address', () => {
        const draft = createEditDraft(source);
        const patch = buildEditPatch(source, { ...draft, url: '', fields: [createPresetField('url', 'http', [], false)] });
        expect(patch.mcp).not.toHaveProperty('url');
        expect(patch.mcp?.fields[0].target).toBe('url');
    });

    it('says who fills in a missing address', () => {
        const mcp = item({ fields: [createPresetField('url', 'http', [], false)] }).mcp!;
        expect(describeMcp(mcp, false)).toContainEqual({ label: 'Address', value: 'Filled in by each subscriber' });
    });
});

describe('promoting a shared item', () => {
    const shared = (scope: string, community?: object) => ({ scope, community }) as unknown as MarketplaceItemView;
    it('is offered only when the server says so', () => {
        expect(canPromoteCommunityToTeam(shared('community', { canPromoteToTeam: true }))).toBe(true);
        expect(canPromoteCommunityToTeam(shared('community', {}))).toBe(false);
        expect(canPromoteCommunityToTeam(shared('community', { canPromoteToTeam: false }))).toBe(false);
        expect(canPromoteCommunityToTeam(shared('personal'))).toBe(false);
    });
});
