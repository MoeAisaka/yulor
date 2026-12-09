import { describe, it, expect } from 'vitest';
import nacl from 'tweetnacl';
import { randomBytes } from 'node:crypto';
import { decryptSettingsBlob, detectCatastrophicSettingsWipe } from './accountSettingsGuard';

describe('accountSettingsGuard', () => {
    describe('decryptSettingsBlob', () => {
        it('round-trips encrypted JSON settings with a 32-byte key', () => {
            const secret = randomBytes(32);
            const nonce = randomBytes(nacl.secretbox.nonceLength);
            const payload = { preferredLanguage: 'zh-Hans', sessionNameOverrides: { s1: 'Alpha' } };
            const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
            const box = nacl.secretbox(new Uint8Array(plaintext), new Uint8Array(nonce), new Uint8Array(secret));
            const encoded = Buffer.concat([nonce, Buffer.from(box)]).toString('base64');

            expect(decryptSettingsBlob(encoded, secret)).toEqual(payload);
            expect(decryptSettingsBlob(encoded, randomBytes(32))).toBeNull();
            expect(decryptSettingsBlob('not-valid-base64!!!', secret)).toBeNull();
        });
    });

    describe('detectCatastrophicSettingsWipe', () => {
        const richPrev = {
            preferredLanguage: 'zh-Hans',
            experiments: true,
            chatWideMode: true,
            fileDiffsSidebar: true,
            sessionListGrouping: 'project',
            usageLimitShowRemaining: true,
            alwaysShowContextSize: true,
            viewInline: true,
            analyticsOptOut: true,
            sessionNameOverrides: {
                s1: 'Session 1',
                s2: 'Session 2',
                s3: 'Session 3',
                s4: 'Session 4',
                s5: 'Session 5',
            },
            projectAvatarOverrides: {
                p1: { uri: 'data:image/png;base64,AAA', thumbhash: 'abc' },
            },
            sessionProjectOrder: {
                g1: ['s1', 's2'],
            },
        };

        it('blocks a stale-client schema-fallback overwrite that resets all known settings to defaults', () => {
            const wipedNext = {
                preferredLanguage: null,
                experiments: false,
                chatWideMode: false,
                fileDiffsSidebar: false,
                sessionListGrouping: 'flat',
                usageLimitShowRemaining: false,
                alwaysShowContextSize: false,
                viewInline: false,
                analyticsOptOut: false,
                sessionNameOverrides: {},
                projectAvatarOverrides: {},
                sessionProjectOrder: {},
                scheduledRoutines: [{ id: 'r1' }],
            };

            const verdict = detectCatastrophicSettingsWipe(richPrev, wipedNext);
            expect(verdict.blocked).toBe(true);
            expect(verdict.summary.prevRenames).toBe(5);
            expect(verdict.summary.nextRenames).toBe(0);
            expect(verdict.summary.prevLang).toBe('zh-Hans');
            expect(verdict.summary.nextLang).toBeNull();
        });

        it('allows legitimate single-setting edits such as changing language to auto', () => {
            const verdict = detectCatastrophicSettingsWipe(richPrev, {
                ...richPrev,
                preferredLanguage: null,
            });
            expect(verdict.blocked).toBe(false);
        });

        it('allows legitimately clearing one session rename or removing one project avatar', () => {
            const verdict1 = detectCatastrophicSettingsWipe(richPrev, {
                ...richPrev,
                sessionNameOverrides: { ...richPrev.sessionNameOverrides, s1: null },
            });
            expect(verdict1.blocked).toBe(false);

            const verdict2 = detectCatastrophicSettingsWipe(richPrev, {
                ...richPrev,
                projectAvatarOverrides: {},
            });
            expect(verdict2.blocked).toBe(false);
        });

        it('blocks clearing 2+ renames together with resetting preferredLanguage', () => {
            const prev = {
                preferredLanguage: 'zh-Hans',
                sessionNameOverrides: { s1: 'A', s2: 'B' },
            };
            const next = {
                preferredLanguage: null,
                sessionNameOverrides: {},
            };
            expect(detectCatastrophicSettingsWipe(prev, next).blocked).toBe(true);
        });
    });
});
