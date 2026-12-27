import { describe, it, expect } from 'vitest';
import { SettingsSchema, settingsParse, applySettings, settingsDefaults, settingsToSyncPayload, type Settings } from './settings';
import { matchingPersonalizationPreset, personalizationDefaults } from './personalization';

describe('settings', () => {
    describe('settingsParse', () => {
        it('should return defaults when given invalid input', () => {
            expect(settingsParse(null)).toEqual(settingsDefaults);
            expect(settingsParse(undefined)).toEqual(settingsDefaults);
            expect(settingsParse('invalid')).toEqual(settingsDefaults);
            expect(settingsParse(123)).toEqual(settingsDefaults);
            expect(settingsParse([])).toEqual(settingsDefaults);
        });

        it('should return defaults when given empty object', () => {
            expect(settingsParse({})).toEqual(settingsDefaults);
        });

        it('should parse valid settings object', () => {
            const validSettings = {
                viewInline: true
            };
            expect(settingsParse(validSettings)).toEqual({
                ...settingsDefaults,
                viewInline: true
            });
        });

        it('should ignore invalid field types and use defaults', () => {
            const invalidSettings = {
                viewInline: 'not a boolean'
            };
            expect(settingsParse(invalidSettings)).toEqual(settingsDefaults);
        });

        it('should preserve unknown fields (loose schema)', () => {
            const settingsWithExtra = {
                viewInline: true,
                unknownField: 'some value',
                anotherField: 123
            };
            const result = settingsParse(settingsWithExtra);
            expect(result).toEqual({
                ...settingsDefaults,
                viewInline: true,
                unknownField: 'some value',
                anotherField: 123
            });
        });

        it('should handle partial settings and merge with defaults', () => {
            const partialSettings = {
                viewInline: true
            };
            expect(settingsParse(partialSettings)).toEqual({
                ...settingsDefaults,
                viewInline: true
            });
        });

        it('should handle settings with null/undefined values', () => {
            const settingsWithNull = {
                viewInline: null,
                someOtherField: undefined
            };
            expect(settingsParse(settingsWithNull)).toEqual({
                ...settingsDefaults,
                someOtherField: undefined
            });
        });

        it('should handle nested objects as extra fields', () => {
            const settingsWithNested = {
                viewInline: false,
                image: {
                    url: 'http://example.com',
                    width: 100,
                    height: 200
                }
            };
            const result = settingsParse(settingsWithNested);
            expect(result).toEqual({
                ...settingsDefaults,
                viewInline: false,
                image: {
                    url: 'http://example.com',
                    width: 100,
                    height: 200
                }
            });
        });
    });

    describe('applySettings', () => {
        const makeSettings = (overrides: Partial<Settings> = {}): Settings => ({
            ...settingsDefaults,
            ...overrides,
        });

        it('should apply delta to existing settings', () => {
            const currentSettings = makeSettings({ schemaVersion: 1 });
            const delta: Partial<Settings> = { viewInline: true };
            expect(applySettings(currentSettings, delta)).toEqual({
                ...currentSettings,
                viewInline: true,
            });
        });

        it('should merge with defaults', () => {
            const currentSettings = makeSettings({ schemaVersion: 1 });
            const delta: Partial<Settings> = {};
            expect(applySettings(currentSettings, delta)).toEqual(currentSettings);
        });

        it('should override existing values with delta', () => {
            const currentSettings = makeSettings({ viewInline: true });
            const delta: Partial<Settings> = { viewInline: false };
            expect(applySettings(currentSettings, delta)).toEqual({
                ...currentSettings,
                viewInline: false
            });
        });

        it('should handle empty delta', () => {
            const currentSettings = makeSettings({ viewInline: true });
            expect(applySettings(currentSettings, {})).toEqual(currentSettings);
        });

        it('should handle extra fields in current settings', () => {
            const currentSettings: any = {
                viewInline: true,
                extraField: 'value'
            };
            const delta: Partial<Settings> = {
                viewInline: false
            };
            expect(applySettings(currentSettings, delta)).toEqual({
                ...settingsDefaults,
                viewInline: false,
                extraField: 'value'
            });
        });

        it('should handle extra fields in delta', () => {
            const currentSettings = makeSettings({ viewInline: true });
            const delta: any = {
                viewInline: false,
                newField: 'new value'
            };
            expect(applySettings(currentSettings, delta)).toEqual({
                ...currentSettings,
                viewInline: false,
                newField: 'new value'
            });
        });

        it('should preserve unknown fields from both current and delta', () => {
            const currentSettings: any = {
                viewInline: true,
                existingExtra: 'keep me'
            };
            const delta: any = {
                viewInline: false,
                newExtra: 'add me'
            };
            expect(applySettings(currentSettings, delta)).toEqual({
                ...settingsDefaults,
                viewInline: false,
                existingExtra: 'keep me',
                newExtra: 'add me'
            });
        });
    });

    describe('settingsDefaults', () => {
        it('documents the features controlled by experimental enrollment', () => {
            expect(SettingsSchema.shape.experiments.description).toContain('Rig session file browser');
            expect(SettingsSchema.shape.experiments.description).toContain('Usage settings page');
        });

        it('should have correct default values', () => {
            expect(settingsDefaults).toEqual({
                schemaVersion: 2,
                viewInline: false,
                expandTodos: true,
                showLineNumbers: true,
                showLineNumbersInToolViews: false,
                wrapLinesInDiffs: true,
                diffStyle: 'unified',
                analyticsOptOut: false,
                inferenceOpenAIKey: null,
                experiments: false,
                alwaysShowContextSize: false,
                agentInputEnterToSend: true,
                composerInputPrediction: true,
                sessionListGrouping: 'flat',
                userMessageBubbleColor: 'blue',
                showUserMessageAvatar: true,
                seasonalSkinPreference: 'auto',
                usageLimitShowRemaining: false,
                hiddenQuotaProviders: [],
                lockedSessionIds: [],
                starredSessionIds: [],
                lockedChatsPinHash: null,
                scheduledRoutines: [],
                workspaceViewMode: 'engineering',
                completionSoundEnabled: false,
                pinnedMiniApps: [],
                dismissedInteractivePanelKeys: [],
                machineDownloadDirs: {},
                lastDownloadMachineId: null,
                sshDeviceDownloadDirs: {},
                sshDeviceWorkspaceDirs: {},
                lastDownloadSshAlias: null,
                hideInactiveSessions: true,
                sortSessionsByActivity: true,
                expResumeSession: true,
                fileDiffsSidebar: true,
                groupToolCalls: true,
                sessionListGroupByEngine: true,
                sessionListGroupByAccount: true,
                sessionListSortMode: 'manual',
                pinnedProjects: [],
                sessionListViewMode: 'auto',
                sessionProjectOverrides: {},
                compactToolCalls: true,
                reviewPromptAnswered: false,
                reviewPromptLikedApp: null,
                voiceAssistantLanguage: null,
                voiceCustomAgentId: null,
                voiceBypassToken: false,
                preferredLanguage: null,
                interactiveAnswers: 'auto',
                peerSessionAwareness: true,
                recentMachinePaths: [],
                lastUsedAgent: null,
                lastUsedPermissionMode: null,
                lastUsedModelMode: null,
                agentDefaultOverrides: {},
                personalization: personalizationDefaults,
                themePreference: 'adaptive',
                chatWideMode: false,
                zenMode: false,
                commandPaletteEnabled: false,
                sessionCompletionNotifications: true,
                markdownCopyV2: false,
                onboardingTourStage: 'none',
                projectAvatarOverrides: {},
                sessionProjectOrder: {},
                sessionNameOverrides: {},
                dismissedCLIWarnings: { perMachine: {}, global: {} },
            });
        });

        it('carries a retired setting through as an unknown field instead of dropping it', () => {
            // The harness-icon switches are gone; a profile saved by an older
            // build must still parse, and must not resurrect them as defaults.
            const parsed = settingsParse({ showFlavorIcons: true }) as Record<string, unknown>;
            expect(parsed.showHarnessIconInSessionHeader).toBeUndefined();
            expect(parsed.experiments).toBe(settingsDefaults.experiments);
        });

        it('should be a valid Settings object', () => {
            const parsed = settingsParse(settingsDefaults);
            expect(parsed).toEqual(settingsDefaults);
        });

        it('migrates legacy uncollapsed defaults to collapsed tool-call timelines while respecting explicit user opt-outs', () => {
            const legacy = settingsParse({ groupToolCalls: false, compactToolCalls: false });
            expect(legacy.groupToolCalls).toBe(true);
            expect(legacy.compactToolCalls).toBe(true);

            const optedOut = applySettings(legacy, { groupToolCalls: false, compactToolCalls: false });
            expect(optedOut.toolCallDisplayDefaultMigrated).toBe(true);
            const reparsed = settingsParse(optedOut);
            expect(reparsed.groupToolCalls).toBe(false);
            expect(reparsed.compactToolCalls).toBe(false);
        });

        it('migrates legacy fileDiffsSidebar=false default to enabled while respecting explicit user opt-outs', () => {
            const legacy = settingsParse({ fileDiffsSidebar: false });
            expect(legacy.fileDiffsSidebar).toBe(true);

            const optedOut = applySettings(legacy, { fileDiffsSidebar: false });
            expect(optedOut.fileDiffsSidebarDefaultMigrated).toBe(true);
            const reparsed = settingsParse(optedOut);
            expect(reparsed.fileDiffsSidebar).toBe(false);
        });

        it('migrates legacy MiSans personalization font defaults to system while preserving custom fonts and explicit opt-ins', () => {
            const legacy = settingsParse({
                personalization: { ...personalizationDefaults, uiFont: 'misans', codeFont: 'misans' },
            });
            expect(legacy.personalization.uiFont).toBe('system');
            expect(legacy.personalization.codeFont).toBe('system');
            expect(matchingPersonalizationPreset(legacy.personalization)).toBe('classic');

            const partialUi = settingsParse({
                personalization: { ...personalizationDefaults, uiFont: 'wenkai', codeFont: 'misans' },
            });
            expect(partialUi.personalization.uiFont).toBe('wenkai');
            expect(partialUi.personalization.codeFont).toBe('system');

            const partialCode = settingsParse({
                personalization: { ...personalizationDefaults, uiFont: 'misans', codeFont: 'jetbrains' },
            });
            expect(partialCode.personalization.uiFont).toBe('system');
            expect(partialCode.personalization.codeFont).toBe('jetbrains');

            const salvaged = settingsParse({
                viewInline: 'not-a-boolean',
                personalization: { ...personalizationDefaults, accent: 'purple', uiFont: 'misans', codeFont: 'misans' },
            });
            expect(salvaged.personalization).toMatchObject({
                accent: 'purple',
                uiFont: 'system',
                codeFont: 'system',
            });

            const optedIn = applySettings(legacy, {
                personalization: { ...legacy.personalization, uiFont: 'misans', codeFont: 'misans' },
            });
            expect(optedIn.systemFontDefaultMigrated).toBe(true);
            const reparsed = settingsParse(optedIn);
            expect(reparsed.personalization.uiFont).toBe('misans');
            expect(reparsed.personalization.codeFont).toBe('misans');
        });
    });

    describe('settingsToSyncPayload', () => {
        it('omits empty agent default overrides', () => {
            expect(settingsToSyncPayload(settingsDefaults)).not.toHaveProperty('agentDefaultOverrides');
        });

        it('omits empty per-agent override objects', () => {
            expect(settingsToSyncPayload({
                ...settingsDefaults,
                agentDefaultOverrides: {
                    codex: {},
                },
            })).not.toHaveProperty('agentDefaultOverrides');
        });

        it('keeps user-selected agent default overrides', () => {
            const settings = {
                ...settingsDefaults,
                agentDefaultOverrides: {
                    codex: { modelMode: 'gpt-5.4' },
                },
            };

            expect(settingsToSyncPayload(settings)).toMatchObject({
                agentDefaultOverrides: {
                    codex: { modelMode: 'gpt-5.4' },
                },
            });
        });
    });

    describe('forward/backward compatibility', () => {
        it('should handle settings from older version (missing new fields)', () => {
            const oldVersionSettings = {};
            const parsed = settingsParse(oldVersionSettings);
            expect(parsed).toEqual(settingsDefaults);
        });

        it('should handle settings from newer version (extra fields)', () => {
            const newVersionSettings = {
                viewInline: true,
                futureFeature: 'some value',
                anotherNewField: { complex: 'object' }
            };
            const parsed = settingsParse(newVersionSettings);
            expect(parsed.viewInline).toBe(true);
            expect((parsed as any).futureFeature).toBe('some value');
            expect((parsed as any).anotherNewField).toEqual({ complex: 'object' });
        });

        it('should preserve unknown fields when applying changes', () => {
            const settingsWithFutureFields: any = {
                viewInline: false,
                futureField1: 'value1',
                futureField2: 42
            };
            const delta: Partial<Settings> = {
                viewInline: true
            };
            const result = applySettings(settingsWithFutureFields, delta);
            expect(result).toEqual({
                ...settingsDefaults,
                viewInline: true,
                futureField1: 'value1',
                futureField2: 42
            });
        });
    });

    describe('edge cases', () => {
        it('should handle circular references gracefully', () => {
            const circular: any = { viewInline: true };
            circular.self = circular;

            // Should not throw and should return defaults due to parse error
            expect(() => settingsParse(circular)).not.toThrow();
        });

        it('should handle very large objects', () => {
            const largeSettings: any = { viewInline: true };
            for (let i = 0; i < 1000; i++) {
                largeSettings[`field${i}`] = `value${i}`;
            }
            const parsed = settingsParse(largeSettings);
            expect(parsed.viewInline).toBe(true);
            expect(Object.keys(parsed).length).toBeGreaterThan(1000);
        });

        it('should handle settings with prototype pollution attempts', () => {
            const maliciousSettings = {
                viewInline: true,
                '__proto__': { evil: true },
                'constructor': { prototype: { evil: true } }
            };
            const parsed = settingsParse(maliciousSettings);
            expect(parsed.viewInline).toBe(true);
            // Zod's loose() mode doesn't preserve __proto__ as a regular property
            // which is actually good for security
            expect((parsed as any).__proto__).not.toEqual({ evil: true });
            // Constructor property is preserved as a regular property
            expect((parsed as any).constructor).toEqual({ prototype: { evil: true } });
            // Verify no prototype pollution occurred
            expect(({} as any).evil).toBeUndefined();
        });
    });

    describe('version-mismatch scenario', () => {
        it('should preserve pending changes when merging server settings', () => {
            const serverSettings: Partial<Settings> = {
                viewInline: true,
            };

            const pendingChanges: Partial<Settings> = {
                experiments: true,
            };

            const parsedServerSettings = settingsParse(serverSettings);
            expect(parsedServerSettings.experiments).toBe(false);

            const mergedSettings = applySettings(parsedServerSettings, pendingChanges);
            expect(mergedSettings.experiments).toBe(true);
            expect(mergedSettings.viewInline).toBe(true);
        });

        it('should handle multiple pending changes during version-mismatch', () => {
            const serverSettings = settingsParse({
                viewInline: false,
                experiments: false
            });

            const pendingChanges: Partial<Settings> = {
                experiments: true,
                analyticsOptOut: true,
            };

            const merged = applySettings(serverSettings, pendingChanges);

            expect(merged.experiments).toBe(true);
            expect(merged.analyticsOptOut).toBe(true);
            expect(merged.viewInline).toBe(false);
        });

        it('should handle empty server settings (server reset scenario)', () => {
            const serverSettings = settingsParse({});

            const pendingChanges: Partial<Settings> = {
                experiments: true
            };

            const merged = applySettings(serverSettings, pendingChanges);
            expect(merged.experiments).toBe(true);
            expect(merged.viewInline).toBe(false);
        });

        it('should preserve user flag when server lacks field', () => {
            const serverSettings = settingsParse({
                schemaVersion: 1,
                viewInline: false,
            });

            const pendingChanges: Partial<Settings> = {
                experiments: true
            };

            const merged = applySettings(serverSettings, pendingChanges);
            expect(merged.experiments).toBe(true);
        });

        it('should handle server settings with extra fields + pending changes', () => {
            const serverSettings = settingsParse({
                viewInline: true,
                futureFeature: 'some value',
                anotherNewField: 123
            });

            const pendingChanges: Partial<Settings> = {
                experiments: true
            };

            const merged = applySettings(serverSettings, pendingChanges);

            expect(merged.experiments).toBe(true);
            expect(merged.viewInline).toBe(true);
            expect((merged as any).futureFeature).toBe('some value');
            expect((merged as any).anotherNewField).toBe(123);
        });

        it('should handle empty pending (no local changes)', () => {
            const serverSettings = settingsParse({
                experiments: true,
                viewInline: true
            });

            const pendingChanges: Partial<Settings> = {};

            const merged = applySettings(serverSettings, pendingChanges);
            expect(merged).toEqual(serverSettings);
        });

        it('should handle delta overriding multiple server fields', () => {
            const serverSettings = settingsParse({
                viewInline: false,
                experiments: false,
                analyticsOptOut: false
            });

            const pendingChanges: Partial<Settings> = {
                viewInline: true,
                analyticsOptOut: true
            };

            const merged = applySettings(serverSettings, pendingChanges);

            expect(merged.viewInline).toBe(true);
            expect(merged.analyticsOptOut).toBe(true);
            expect(merged.experiments).toBe(false);
        });

        it('should preserve complex nested structures during merge', () => {
            const serverSettings = settingsParse({
                dismissedCLIWarnings: {
                    perMachine: { 'machine-1': { claude: true } },
                    global: { codex: true }
                }
            });

            const pendingChanges: Partial<Settings> = {
                experiments: true,
                dismissedCLIWarnings: {
                    perMachine: { 'machine-2': { claude: true } },
                    global: {}
                }
            };

            const merged = applySettings(serverSettings, pendingChanges);

            expect(merged.experiments).toBe(true);
            expect(merged.dismissedCLIWarnings).toEqual(pendingChanges.dismissedCLIWarnings);
        });

        it('parses and applies hiddenQuotaProviders across devices', () => {
            const parsed = settingsParse({ hiddenQuotaProviders: ['codex'] });
            expect(parsed.hiddenQuotaProviders).toEqual(['codex']);
            const cleared = applySettings(parsed, { hiddenQuotaProviders: [] });
            expect(cleared.hiddenQuotaProviders).toEqual([]);
        });

        it('parses and salvages dismissedInteractivePanelKeys with bounded deduplication', () => {
            const parsed = settingsParse({
                dismissedInteractivePanelKeys: ['sess-1:panel-a:1', 'sess-2:panel-b:2'],
            });
            expect(parsed.dismissedInteractivePanelKeys).toEqual(['sess-1:panel-a:1', 'sess-2:panel-b:2']);

            // Oversized / dirty array salvages valid unique tail keys without wiping other settings
            const oversized = [
                123,
                '',
                'x'.repeat(201),
                ...Array.from({ length: 90 }, (_, i) => `sess-1:p-${i}:1`),
                'sess-1:p-10:1',
            ];
            const salvaged = settingsParse({
                preferredLanguage: 'zh-Hans',
                dismissedInteractivePanelKeys: oversized,
            });
            expect(salvaged.preferredLanguage).toBe('zh-Hans');
            expect(salvaged.dismissedInteractivePanelKeys.length).toBe(80);
            expect(salvaged.dismissedInteractivePanelKeys[salvaged.dismissedInteractivePanelKeys.length - 1]).toBe('sess-1:p-10:1');
            expect(salvaged.dismissedInteractivePanelKeys.filter((k) => k === 'sess-1:p-10:1')).toHaveLength(1);

            // Concurrent cross-device dismissals union-merge instead of overwriting each other
            const deviceAServer = settingsParse({
                dismissedInteractivePanelKeys: ['sess-1:panel-a:1', 'sess-2:panel-x:1'],
            });
            const merged = applySettings(deviceAServer, {
                dismissedInteractivePanelKeys: ['sess-1:panel-a:1', 'sess-3:panel-y:1'],
            });
            expect(merged.dismissedInteractivePanelKeys).toEqual([
                'sess-2:panel-x:1',
                'sess-1:panel-a:1',
                'sess-3:panel-y:1',
            ]);
        });

        it('isolates single-field schema failures without wiping language, session renames, avatars, or valid routines', () => {
            const validRoutine = {
                id: 'rt_valid',
                title: 'Hourly check',
                sessionId: 'sess_1',
                prompt: 'check',
                scheduleKind: 'cron',
                cronExpression: '0 * * * *',
                enabled: true,
            };
            const futureRoutine = {
                id: 'rt_future',
                title: 'Future schedule kind',
                sessionId: 'sess_1',
                prompt: 'future',
                scheduleKind: 'future_rrule_v2',
                enabled: true,
            };
            const parsed = settingsParse({
                preferredLanguage: 'zh-Hans',
                chatWideMode: true,
                experiments: true,
                sessionListGrouping: 'project',
                sessionNameOverrides: { s1: 'Custom A', s2: 'Custom B' },
                sessionProjectOrder: { g1: ['s1', 's2'] },
                scheduledRoutines: [validRoutine, futureRoutine],
                personalization: { ...personalizationDefaults, uiFont: 'wenkai' },
                viewInline: 'corrupted-not-boolean',
                futureUnknownFlag: 'keep-me',
            });

            expect(parsed.preferredLanguage).toBe('zh-Hans');
            expect(parsed.chatWideMode).toBe(true);
            expect(parsed.experiments).toBe(true);
            expect(parsed.sessionListGrouping).toBe('project');
            expect(parsed.sessionNameOverrides).toEqual({ s1: 'Custom A', s2: 'Custom B' });
            expect(parsed.sessionProjectOrder).toEqual({ g1: ['s1', 's2'] });
            expect(parsed.personalization.uiFont).toBe('wenkai');
            expect(parsed.scheduledRoutines).toEqual([validRoutine]);
            expect(parsed.viewInline).toBe(settingsDefaults.viewInline);
            expect((parsed as any).futureUnknownFlag).toBe('keep-me');
        });
    });
});

describe('pinned project settings', () => {
    const project = { id: 'p1', name: 'App', kind: 'host', machineId: 'm1', path: '/srv/app', createdAt: 1, updatedAt: 1 };

    it('salvages valid projects and overrides when another field is invalid', () => {
        const parsed = settingsParse({
            preferredLanguage: 'en',
            pinnedProjects: [project, { id: 'bad', kind: 'lan', path: '/x' }],
            sessionProjectOverrides: { s1: 'p1', s2: 42 },
            sessionListViewMode: 'not-a-mode',
        });
        expect(parsed.preferredLanguage).toBe('en');
        expect(parsed.pinnedProjects.map((item) => item.id)).toEqual(['p1']);
        expect(parsed.sessionProjectOverrides).toEqual({ s1: 'p1' });
        expect(parsed.sessionListViewMode).toBe('auto');
    });

    it('merges override deltas and drops cleared entries', () => {
        const base = applySettings(settingsDefaults, { sessionProjectOverrides: { s1: 'p1', s2: '__none__' } });
        const next = applySettings(base, { sessionProjectOverrides: { s1: null, s3: 'p1' } });
        expect(next.sessionProjectOverrides).toEqual({ s2: '__none__', s3: 'p1' });
    });
});
