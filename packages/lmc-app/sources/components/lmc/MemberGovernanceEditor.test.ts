import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    View: 'View',
    Pressable: 'Pressable',
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#ffffff',
                surfaceHigh: '#f8f8f8',
                divider: '#eaeaea',
                text: '#111827',
                textSecondary: '#49454F',
                textLink: '#0060F0',
                textDestructive: '#F44336',
            },
        },
    }),
}));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ style, ...rest }: any) =>
        React.createElement('Pressable', { ...rest, style: typeof style === 'function' ? style({ pressed: false }) : style }),
}));
vi.mock('./MemberManagedSecretsSection', () => ({
    MemberManagedSecretsSection: () => React.createElement('View', { testID: 'managed-secrets-stub' }),
}));
vi.mock('./ClusterAccessSection', () => ({
    ClusterAccessSection: () => React.createElement('View', { testID: 'cluster-access-stub' }),
}));
vi.mock('./SmoothCollapsible', () => ({
    SmoothCollapsible: ({ children, expanded }: any) => (expanded ? React.createElement('SmoothCollapsible', null, children) : null),
    SmoothChevron: 'SmoothChevron',
}));
vi.mock('@/modal', () => ({
    Modal: { show: vi.fn(), confirm: vi.fn().mockResolvedValue(true) },
}));
vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));
vi.mock('@/sync/sync', () => ({
    sync: { getCredentials: () => ({ token: 'web-token-123', secret: 's' }) },
}));
vi.mock('@/sync/serverConfig', () => ({
    getServerUrl: () => 'https://yulor.example.com/',
}));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
    t: (key: string) => key,
}));

import { MemberGovernanceEditor } from './MemberGovernanceEditor';

describe('MemberGovernanceEditor worker-only hydration and decoupled CLI toggle', () => {
    it('hydrates workerOnlyEngines and workerOnlyModels from GET /policy and preserves per-model state across whole-CLI toggle', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const machines: any[] = [{
            id: 'm-1',
            active: true,
            metadata: {
                displayName: 'Host A',
                modelCatalogs: {
                    agy: {
                        models: [
                            { id: 'model-alpha', name: 'Model Alpha', efforts: ['low', 'high'] },
                            { id: 'model-beta', name: 'Model Beta', efforts: ['low', 'high'] },
                        ],
                    },
                    codex: {
                        models: [
                            { id: 'codex-a', name: 'Codex A', efforts: ['medium', 'high'] },
                        ],
                    },
                },
            },
        }];

        let savedPolicyBody: any = null;
        const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname.replace(/^\/+/, '/');
            const method = init?.method ?? 'GET';
            if (path === '/v1/lmc/accounts/u-member/policy' && method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({
                        policy: {
                            promptReviewLevel: 'strict',
                            modelPolicy: {
                                allowFastMode: true,
                                allowedEffortLevels: [],
                                allowedModels: { claude: [], codex: [], agy: [] },
                                modelEffortLevels: { claude: {}, codex: {}, agy: {} },
                                workerOnlyEngines: ['codex'],
                                workerOnlyModels: { claude: [], codex: [], agy: ['model-beta'] },
                            },
                            clusterAccess: { enabled: false, engines: [] },
                        },
                    }),
                };
            }
            if (path === '/v1/lmc/accounts/u-member/policy' && method === 'PUT') {
                savedPolicyBody = JSON.parse(String(init?.body ?? '{}'));
                return { ok: true, json: async () => ({ policy: savedPolicyBody }) };
            }
            if (path === '/v1/lmc/accounts/u-member/machine-grants' && method === 'GET') {
                return { ok: true, json: async () => ({ grants: [] }) };
            }
            if (path === '/v1/lmc/accounts/u-member/machine-grants' && method === 'PUT') {
                return { ok: true, json: async () => ({ grants: [] }) };
            }
            throw new Error(`Unexpected request: ${method} ${path}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        let tree: any;
        try {
            await act(async () => {
                tree = create(React.createElement(MemberGovernanceEditor, {
                    member: {
                        id: 'u-member',
                        username: 'MemberA',
                        role: 'member',
                        enabled: true,
                        accessVersion: 1,
                        // Deliberately stale/empty effectivePolicy to verify GET /policy hydration wins.
                        effectivePolicy: {
                            promptReviewLevel: 'strict',
                            modelPolicy: {
                                allowFastMode: true,
                                allowedEffortLevels: [],
                                allowedModels: { claude: [], codex: [], agy: [] },
                                modelEffortLevels: { claude: {}, codex: {}, agy: {} },
                                workerOnlyEngines: [],
                                workerOnlyModels: { claude: [], codex: [], agy: [] },
                            },
                            clusterAccess: { enabled: false, engines: [] },
                        },
                    } as any,
                    isSelf: false,
                    machines,
                    machineRoles: {},
                    onSaved: vi.fn(),
                }));
            });
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 0));
            });

            const byId = (testID: string) => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === testID);
            const agyKeys = tree.root
                .findAllByType('View')
                .filter((v: any) => typeof v.props.testID === 'string' && v.props.testID.startsWith('member-policy-model-label-agy-'))
                .map((v: any) => String(v.props.testID).replace('member-policy-model-label-agy-', ''));
            const alphaKey = agyKeys.find((k: string) => k !== 'model-beta')!;
            expect(alphaKey).toBeTruthy();

            // Fresh GET /policy hydrated agy model-beta=worker while alphaKey stays full.
            expect(byId('member-policy-engine-worker-only-agy')[0].props.accessibilityState.checked).toBe(false);
            expect(byId(`member-policy-model-access-agy-${alphaKey}-full`)[0].props.accessibilityState.selected).toBe(true);
            expect(byId('member-policy-model-access-agy-model-beta-worker')[0].props.accessibilityState.selected).toBe(true);

            // Toggling whole-CLI lock ON shows calm Allow/Disabled without overwriting per-model worker-only state.
            await act(async () => {
                byId('member-policy-engine-worker-only-agy')[0].props.onPress();
            });
            expect(byId('member-policy-engine-worker-only-agy')[0].props.accessibilityState.checked).toBe(true);
            expect(byId(`member-policy-model-access-agy-${alphaKey}-worker`)[0].props.accessibilityLabel).toBe('允许');
            expect(byId(`member-policy-model-access-agy-${alphaKey}-full`)).toHaveLength(0);

            // Toggling whole-CLI lock back OFF restores alphaKey=full and model-beta=worker untouched.
            await act(async () => {
                byId('member-policy-engine-worker-only-agy')[0].props.onPress();
            });
            expect(byId('member-policy-engine-worker-only-agy')[0].props.accessibilityState.checked).toBe(false);
            expect(byId(`member-policy-model-access-agy-${alphaKey}-full`)[0].props.accessibilityState.selected).toBe(true);
            expect(byId('member-policy-model-access-agy-model-beta-worker')[0].props.accessibilityState.selected).toBe(true);

            // Clicking "Allow all" while the whole CLI lock is ON also clears per-model workerOnlyModels so none reappear on unlock.
            await act(async () => {
                byId('member-policy-engine-worker-only-agy')[0].props.onPress();
            });
            await act(async () => {
                byId('member-policy-model-all-agy')[0].props.onPress();
            });
            await act(async () => {
                byId('member-policy-engine-worker-only-agy')[0].props.onPress();
            });
            expect(byId('member-policy-model-access-agy-model-beta-full')[0].props.accessibilityState.selected).toBe(true);

            // Codex whole-CLI lock hydrated cleanly from GET /policy.
            await act(async () => {
                byId('member-policy-model-tab-codex')[0].props.onPress();
            });
            expect(byId('member-policy-engine-worker-only-codex')[0].props.accessibilityState.checked).toBe(true);
            // With neither cluster access nor machine grants enabling Codex, the unauthorized banner is shown.
            expect(tree.root.findAllByProps({ testID: 'member-policy-engine-unauthorized-codex' })).toHaveLength(1);
        } finally {
            await act(async () => tree?.unmount());
            vi.unstubAllGlobals();
        }
    });

    it('flags unauthorized CLIs in the model tabs and panel while hiding the notice for authorized engines and admins', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const machines: any[] = [{
            id: 'm-1',
            active: true,
            metadata: {
                displayName: 'Host A',
                modelCatalogs: {
                    agy: { models: [{ id: 'model-alpha', name: 'Model Alpha', efforts: ['low', 'high'] }] },
                    codex: { models: [{ id: 'codex-a', name: 'Codex A', efforts: ['medium', 'high'] }] },
                    claude: { models: [{ id: 'claude-a', name: 'Claude A', efforts: ['medium', 'high'] }] },
                },
            },
        }];

        const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname.replace(/^\/+/, '/');
            const method = init?.method ?? 'GET';
            if (path.endsWith('/policy') && method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({
                        policy: {
                            promptReviewLevel: 'strict',
                            modelPolicy: {
                                allowFastMode: true,
                                allowedEffortLevels: [],
                                allowedModels: { claude: [], codex: [], agy: [] },
                                modelEffortLevels: { claude: {}, codex: {}, agy: {} },
                                workerOnlyEngines: ['claude'],
                                workerOnlyModels: { claude: [], codex: [], agy: [] },
                            },
                            clusterAccess: { enabled: true, engines: ['agy', 'claude'] },
                        },
                    }),
                };
            }
            if (path.endsWith('/machine-grants') && method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({
                        grants: [{ machineId: 'm-1', actions: ['read', 'execute', 'execute:agy', 'execute:claude'] }],
                    }),
                };
            }
            throw new Error(`Unexpected request: ${method} ${path}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        let memberTree: any;
        let adminTree: any;
        try {
            await act(async () => {
                memberTree = create(React.createElement(MemberGovernanceEditor, {
                    member: { id: 'u-member', username: 'MemberB', role: 'member', enabled: true, accessVersion: 1 } as any,
                    isSelf: false,
                    machines,
                    machineRoles: {},
                    onSaved: vi.fn(),
                }));
            });
            await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

            const textOf = (node: any) => node.findAllByType('Text').map((n: any) => n.children.join('')).join('');
            const codexTab = memberTree.root.findByProps({ testID: 'member-policy-model-tab-codex' });
            const agyTab = memberTree.root.findByProps({ testID: 'member-policy-model-tab-agy' });
            expect(textOf(codexTab)).toContain('未授权');
            expect(textOf(agyTab)).not.toContain('未授权');
            expect(memberTree.root.findAllByProps({ testID: 'member-policy-engine-unauthorized-agy' })).toHaveLength(0);

            await act(async () => {
                codexTab.props.onPress();
            });
            const banner = memberTree.root.findByProps({ testID: 'member-policy-engine-unauthorized-codex' });
            expect(textOf(banner)).toContain('未授权');

            // Admin accounts bypass engine restrictions and never show the unauthorized notice.
            await act(async () => {
                adminTree = create(React.createElement(MemberGovernanceEditor, {
                    member: { id: 'u-admin', username: 'AdminA', role: 'admin', enabled: true, accessVersion: 1 } as any,
                    isSelf: false,
                    machines,
                    machineRoles: {},
                    onSaved: vi.fn(),
                }));
            });
            await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
            const adminCodexTab = adminTree.root.findByProps({ testID: 'member-policy-model-tab-codex' });
            expect(textOf(adminCodexTab)).not.toContain('未授权');
            await act(async () => {
                adminCodexTab.props.onPress();
            });
            expect(adminTree.root.findAllByProps({ testID: 'member-policy-engine-unauthorized-codex' })).toHaveLength(0);
        } finally {
            await act(async () => memberTree?.unmount());
            await act(async () => adminTree?.unmount());
            vi.unstubAllGlobals();
        }
    });

    it('shows the company DingTalk robot as on by default and saves an explicit false when it is switched off', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const policy = {
            promptReviewLevel: 'strict',
            modelPolicy: {
                allowFastMode: true,
                allowedEffortLevels: [],
                allowedModels: { claude: [], codex: [], agy: [] },
                modelEffortLevels: { claude: {}, codex: {}, agy: {} },
                workerOnlyEngines: [],
                workerOnlyModels: { claude: [], codex: [], agy: [] },
            },
            clusterAccess: { enabled: false, engines: [] },
        };
        const savedBodies: any[] = [];
        const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname.replace(/^\/+/, '/');
            const method = init?.method ?? 'GET';
            // Neither the listing nor GET /policy mentions robots: an existing member nobody configured.
            if (path === '/v1/lmc/accounts/u-member/policy' && method === 'GET') return { ok: true, json: async () => ({ policy }) };
            if (path === '/v1/lmc/accounts/u-member/policy' && method === 'PUT') {
                savedBodies.push(JSON.parse(String(init?.body ?? '{}')));
                return { ok: true, json: async () => ({ policy }) };
            }
            if (path === '/v1/lmc/accounts/u-member/machine-grants') return { ok: true, json: async () => ({ grants: [] }) };
            throw new Error(`Unexpected request: ${method} ${path}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        let tree: any;
        try {
            await act(async () => {
                tree = create(React.createElement(MemberGovernanceEditor, {
                    member: { id: 'u-member', username: 'MemberC', role: 'member', enabled: true, accessVersion: 1 } as any,
                    isSelf: false,
                    machines: [],
                    machineRoles: {},
                    dingtalkEnabled: true,
                    onSaved: vi.fn(),
                }));
            });
            await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

            const toggle = (key: string) => tree.root.findByProps({ testID: `member-bot-access-u-member-${key}` });
            const save = async () => {
                const button = tree.root.findAll((n: any) => n.props.label === 'lmc.sharing.saveMemberPolicy' && typeof n.props.onPress === 'function')[0];
                await act(async () => { button.props.onPress(); });
                await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
            };
            expect(toggle('companyBot').props.value).toBe(true);
            expect(toggle('personalBot').props.value).toBe(false);

            // Saving without touching the switches leaves the stored robot permissions alone.
            await save();
            expect(savedBodies).toHaveLength(1);
            expect('dingtalkBotAccess' in savedBodies[0]).toBe(false);

            // Switching the company robot off is sent as a real `false`, never as an omission.
            await act(async () => { toggle('companyBot').props.onValueChange(false); });
            expect(toggle('companyBot').props.value).toBe(false);
            await save();
            expect(savedBodies).toHaveLength(2);
            expect(savedBodies[1].dingtalkBotAccess).toEqual({ companyBot: false, personalBot: false });

            // And back on again.
            await act(async () => { toggle('companyBot').props.onValueChange(true); });
            await save();
            expect(savedBodies[2].dingtalkBotAccess).toEqual({ companyBot: true, personalBot: false });
        } finally {
            await act(async () => tree?.unmount());
            vi.unstubAllGlobals();
        }
    });
});
