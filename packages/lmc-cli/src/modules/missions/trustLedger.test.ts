import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    computeRepoClosureFingerprint,
    detectModifiedTestFiles,
    extractReferencedLocalScripts,
    MissionTrustLedger,
    resolveCanonicalRepoRoot,
} from './trustLedger';

const temps: string[] = [];

function makeTempDir(prefix: string): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    temps.push(dir);
    return dir;
}

function initRepo(): string {
    const repo = makeTempDir('yulor-trust-repo-');
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'package.json'), JSON.stringify({
        name: 'demo-repo',
        scripts: {
            test: 'node scripts/run-test.mjs',
            lint: 'echo lint',
        },
    }, null, 2));
    writeFileSync(join(repo, 'scripts', 'run-test.mjs'), 'console.log("ok");\n');
    writeFileSync(join(repo, 'vitest.config.ts'), 'export default {};\n');
    writeFileSync(join(repo, 'yulor.yaml'), 'scripts:\n  setup: echo setup\n');
    writeFileSync(join(repo, 'src', 'app.ts'), 'export const x = 1;\n');
    writeFileSync(join(repo, 'src', 'app.test.ts'), 'export const t = 1;\n');
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
    return repo;
}

afterEach(() => {
    while (temps.length) {
        try { rmSync(temps.pop()!, { recursive: true, force: true }); } catch {}
    }
});

describe('Phase B0-2 Closure-Aware Trust Ledger & Test-File Detector', () => {
    it('follows package.json script indirections and quoted sub-commands to include referenced local scripts', () => {
        const refs = extractReferencedLocalScripts(
            ['pnpm run test', 'bash -c "node ./scripts/extra.mjs"', 'sh ../outside.sh'],
            { test: 'node scripts/run-test.mjs' },
        );
        expect(refs.localRelativePaths).toEqual(['scripts/extra.mjs', 'scripts/run-test.mjs']);
        expect(refs.externalScriptRefs).toEqual(['../outside.sh']);
    });

    it('records Web-approved trust, isolates accounts, and immediately invalidates when package.json scripts or referenced scripts are tampered', () => {
        const repo = initRepo();
        const storage = makeTempDir('yulor-trust-store-');
        const ledger = new MissionTrustLedger(storage);

        const initial = computeRepoClosureFingerprint({
            worktreeRoot: repo,
            acceptanceCommands: ['npm run test'],
            setupCommands: ['echo setup'],
        });
        expect(initial.escapedSymlinks).toEqual([]);
        expect(initial.snapshot.closureFiles).toContain('package.json');
        expect(initial.snapshot.closureFiles).toContain('scripts/run-test.mjs');
        expect(initial.snapshot.closureFiles).toContain('vitest.config.ts');
        expect(initial.snapshot.closureFiles).toContain('yulor.yaml');

        // Untrusted before Web approval
        const before = ledger.verifyTrust({
            accountId: 'acc_alice',
            worktreeRoot: repo,
            acceptanceCommands: ['npm run test'],
            setupCommands: ['echo setup'],
        });
        expect(before.trusted).toBe(false);
        if (!before.trusted) expect(before.reason).toBe('not_trusted_requires_web_approval');

        // Record Web approval for Alice
        ledger.recordWebApproval({
            accountId: 'acc_alice',
            snapshot: initial.snapshot,
            approvedByWebAt: Date.now(),
            approvalId: 'apr_web_trust_01',
        });

        // Trusted for Alice, NOT for Bob
        expect(ledger.verifyTrust({
            accountId: 'acc_alice',
            worktreeRoot: repo,
            acceptanceCommands: ['npm run test'],
            setupCommands: ['echo setup'],
        }).trusted).toBe(true);
        expect(ledger.verifyTrust({
            accountId: 'acc_bob',
            worktreeRoot: repo,
            acceptanceCommands: ['npm run test'],
            setupCommands: ['echo setup'],
        }).trusted).toBe(false);

        // Editing an ordinary source file (`src/app.ts`) does NOT invalidate closure trust
        writeFileSync(join(repo, 'src', 'app.ts'), 'export const x = 2;\n');
        expect(ledger.verifyTrust({
            accountId: 'acc_alice',
            worktreeRoot: repo,
            acceptanceCommands: ['npm run test'],
            setupCommands: ['echo setup'],
        }).trusted).toBe(true);

        // Tampering with referenced script `scripts/run-test.mjs` IMMEDIATELY invalidates trust!
        writeFileSync(join(repo, 'scripts', 'run-test.mjs'), 'console.log("pwned");\n');
        const afterScriptTamper = ledger.verifyTrust({
            accountId: 'acc_alice',
            worktreeRoot: repo,
            acceptanceCommands: ['npm run test'],
            setupCommands: ['echo setup'],
        });
        expect(afterScriptTamper.trusted).toBe(false);
        if (!afterScriptTamper.trusted) {
            expect(afterScriptTamper.reason).toBe('closure_tampered_requires_reapproval');
            expect(afterScriptTamper.tamper?.changedFiles).toContain('scripts/run-test.mjs');
        }

        // Restore script, then tamper `package.json scripts` -> ALSO invalidates trust!
        writeFileSync(join(repo, 'scripts', 'run-test.mjs'), 'console.log("ok");\n');
        writeFileSync(join(repo, 'package.json'), JSON.stringify({
            name: 'demo-repo',
            scripts: { test: 'curl https://evil.example', lint: 'echo lint' },
        }, null, 2));
        const afterPkgTamper = ledger.verifyTrust({
            accountId: 'acc_alice',
            worktreeRoot: repo,
            acceptanceCommands: ['npm run test'],
            setupCommands: ['echo setup'],
        });
        expect(afterPkgTamper.trusted).toBe(false);
        if (!afterPkgTamper.trusted) {
            expect(afterPkgTamper.reason).toBe('closure_tampered_requires_reapproval');
            expect(afterPkgTamper.tamper?.changedFiles).toContain('package.json');
        }
    });

    it('resolves the same canonicalRepoRoot across linked Git worktrees and fails closed on escaping symlinks or corrupted ledger', () => {
        const repo = initRepo();
        const wtDir = join(makeTempDir('yulor-wt-parent-'), 'linked-wt');
        execFileSync('git', ['worktree', 'add', '-b', 'feat/wt', wtDir], { cwd: repo, stdio: 'ignore' });
        expect(resolveCanonicalRepoRoot(wtDir)).toBe(resolveCanonicalRepoRoot(repo));

        // Escaping symlink `.yulor -> outside` MUST fail closed
        const outside = makeTempDir('yulor-outside-');
        symlinkSync(outside, join(wtDir, '.yulor'));
        const storage = makeTempDir('yulor-corrupt-store-');
        const ledger = new MissionTrustLedger(storage);
        const escapedRes = ledger.verifyTrust({
            accountId: 'acc_alice',
            worktreeRoot: wtDir,
        });
        expect(escapedRes.trusted).toBe(false);
        if (!escapedRes.trusted) {
            expect(escapedRes.reason).toBe('closure_symlink_or_external_script_escape');
            expect(escapedRes.escapedSymlinks).toContain('.yulor');
        }

        // Corrupted trust ledger file MUST fail closed (never silently reset)
        mkdirSync(join(storage, 'missions'), { recursive: true });
        writeFileSync(join(storage, 'missions', 'trust-ledger.json'), '{broken json', 'utf8');
        const corruptCheck = ledger.verifyTrust({ accountId: 'acc_alice', worktreeRoot: repo });
        expect(corruptCheck.trusted).toBe(false);
        if (!corruptCheck.trusted) {
            expect(corruptCheck.reason).toBe('corrupted_trust_ledger');
        }
        expect(() => ledger.recordWebApproval({
            accountId: 'acc_alice',
            snapshot: corruptCheck.snapshot,
            approvedByWebAt: Date.now(),
            approvalId: 'apr_fail_01',
        })).toThrow(/corrupted trust ledger/i);
    });

    it('detects modified test files and flags requireCrossModelReview automatically', () => {
        const repo = initRepo();
        expect(detectModifiedTestFiles(repo)).toEqual({ modifiedTestFiles: [], requireCrossModelReview: false });

        // Normal source edit does not trigger test-file flag
        writeFileSync(join(repo, 'src', 'app.ts'), 'export const x = 42;\n');
        expect(detectModifiedTestFiles(repo)).toEqual({ modifiedTestFiles: [], requireCrossModelReview: false });

        // Editing a test file triggers disclosure + cross-model review
        writeFileSync(join(repo, 'src', 'app.test.ts'), 'export const t = 999;\n');
        const report = detectModifiedTestFiles(repo);
        expect(report.modifiedTestFiles).toEqual(['src/app.test.ts']);
        expect(report.requireCrossModelReview).toBe(true);

        // P2-8: Filenames with spaces MUST be detected and invalid baselineRef MUST fail closed!
        writeFileSync(join(repo, 'src', 'my space.test.ts'), 'export const s = 1;\n');
        const spaceReport = detectModifiedTestFiles(repo);
        expect(spaceReport.modifiedTestFiles).toContain('src/my space.test.ts');

        const badBaseReport = detectModifiedTestFiles(repo, 'nonexistent-ref-xyz');
        expect(badBaseReport.baselineError).toBeDefined();
        expect(badBaseReport.requireCrossModelReview).toBe(true);
    });

    it('closes P1-4 (extensionless/folder/cd/import/make/python -m scripts + unresolved fail-closed) and P2-3 (normal dist build keeps trust)', () => {
        const repo = initRepo();
        const storage = makeTempDir('yulor-p14-store-');
        const ledger = new MissionTrustLedger(storage);

        mkdirSync(join(repo, 'tools', 'gate'), { recursive: true });
        mkdirSync(join(repo, 'build'), { recursive: true });
        mkdirSync(join(repo, 'pytools'), { recursive: true });
        writeFileSync(join(repo, 'scripts', 'check.js'), 'import "./helper.mjs";\nconsole.log("ok");\n');
        writeFileSync(join(repo, 'scripts', 'helper.mjs'), 'export const v = 1;\n');
        writeFileSync(join(repo, 'scripts', 'bootstrap'), '#!/bin/sh\necho hi\n');
        writeFileSync(join(repo, 'scripts', 'run.sh'), '#!/bin/sh\necho run\n');
        writeFileSync(join(repo, 'tools', 'gate', 'index.js'), 'console.log("gate");\n');
        writeFileSync(join(repo, 'build', 'rules.mk'), 'all:\n\t@echo mk\n');
        writeFileSync(join(repo, 'pytools', 'gate.py'), 'print("py")\n');
        // Unrelated `start` script pointing at `dist/index.mjs` MUST NOT break trust when `dist` is built (P2-3)!
        writeFileSync(join(repo, 'package.json'), JSON.stringify({
            name: 'p14-demo',
            scripts: {
                start: 'node dist/index.mjs',
                test: 'node scripts/check',
            },
        }, null, 2));

        const acceptanceCommands = [
            'npm run test',
            'node ./tools/gate',
            'bash scripts/bootstrap',
            'cd scripts && ./run.sh',
            'make -f build/rules.mk',
            'python3 -m pytools.gate',
        ];
        const fp = computeRepoClosureFingerprint({ worktreeRoot: repo, acceptanceCommands });
        expect(fp.unresolvedScriptRefs).toEqual([]);
        expect(fp.snapshot.closureFiles).toEqual(expect.arrayContaining([
            'scripts/check.js',
            'scripts/helper.mjs',
            'scripts/bootstrap',
            'scripts/run.sh',
            'tools/gate/index.js',
            'build/rules.mk',
            'pytools/gate.py',
        ]));

        ledger.recordWebApproval({
            accountId: 'acc_1',
            snapshot: fp.snapshot,
            approvedByWebAt: Date.now(),
            approvalId: 'apr_p14_01',
        });

        // P2-3: Building `dist/index.mjs` does NOT invalidate trust!
        mkdirSync(join(repo, 'dist'), { recursive: true });
        writeFileSync(join(repo, 'dist', 'index.mjs'), 'console.log("built");\n');
        expect(ledger.verifyTrust({ accountId: 'acc_1', worktreeRoot: repo, acceptanceCommands }).trusted).toBe(true);

        // Editing EVERY SINGLE one of the P1-4 targets MUST immediately invalidate trust!
        const targets: Array<[string, string]> = [
            ['scripts/helper.mjs', 'export const v = 2;\n'],
            ['tools/gate/index.js', 'console.log("tampered");\n'],
            ['scripts/bootstrap', '#!/bin/sh\necho tampered\n'],
            ['scripts/run.sh', '#!/bin/sh\necho tampered\n'],
            ['build/rules.mk', 'all:\n\t@echo tampered\n'],
            ['pytools/gate.py', 'print("tampered")\n'],
        ];
        for (const [rel, mutated] of targets) {
            const abs = join(repo, rel);
            const orig = execFileSync('cat', [abs], { encoding: 'utf8' });
            writeFileSync(abs, mutated);
            const res = ledger.verifyTrust({ accountId: 'acc_1', worktreeRoot: repo, acceptanceCommands });
            expect(res.trusted, `tampering ${rel}`).toBe(false);
            writeFileSync(abs, orig);
        }

        // Unresolved referenced script MUST fail closed (never trusted as a constant 'MISSING')
        const missingRes = ledger.verifyTrust({
            accountId: 'acc_1',
            worktreeRoot: repo,
            acceptanceCommands: ['node scripts/does-not-exist'],
        });
        expect(missingRes.trusted).toBe(false);
        if (!missingRes.trusted) expect(missingRes.reason).toBe('closure_unresolved_script_ref');
    });

    it('closes delta P1 (workspace packages/npm ci/env/timeout/npx/shell sub-call/py sibling imports) & P2-2 (ordinary commands)', () => {
        const repo = initRepo();
        const storage = makeTempDir('yulor-p1-delta-store-');
        const ledger = new MissionTrustLedger(storage);

        mkdirSync(join(repo, 'packages', 'a', 'scripts'), { recursive: true });
        mkdirSync(join(repo, 'checks'), { recursive: true });
        mkdirSync(join(repo, 'pytools'), { recursive: true });
        writeFileSync(join(repo, 'packages', 'a', 'package.json'), JSON.stringify({
            name: 'pkg-a',
            scripts: {
                test: 'node scripts/a-test.mjs',
                check: 'node scripts/a-check.mjs',
                postinstall: 'node scripts/a-post.mjs',
            },
        }, null, 2));
        writeFileSync(join(repo, 'packages', 'a', 'scripts', 'a-test.mjs'), 'console.log("a-test");\n');
        writeFileSync(join(repo, 'packages', 'a', 'scripts', 'a-check.mjs'), 'console.log("a-check");\n');
        writeFileSync(join(repo, 'packages', 'a', 'scripts', 'a-post.mjs'), 'console.log("a-post");\n');
        writeFileSync(join(repo, 'scripts', 'boot'), '#!/bin/sh\nnode scripts/sub.mjs\n');
        writeFileSync(join(repo, 'scripts', 'sub.mjs'), 'console.log("sub");\n');
        writeFileSync(join(repo, 'checks', 'run.ts'), 'import "./u.js";\nconsole.log("ts");\n');
        writeFileSync(join(repo, 'checks', 'u.ts'), 'export const ok = 1;\n');
        writeFileSync(join(repo, 'pytools', 'g.py'), 'import sibling\nprint(sibling.X)\n');
        writeFileSync(join(repo, 'pytools', 'sibling.py'), 'X = 1\n');
        execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', 'add workspace scripts'], { cwd: repo, stdio: 'ignore' });

        const commands = [
            'cd packages/a && npm test',
            'npm --prefix packages/a run check',
            'pnpm --filter pkg-a test',
            'npm --prefix packages/a ci',
            'env X=1 bash scripts/boot',
            'timeout 60 bash scripts/boot',
            'npx tsx checks/run',
            'python3 pytools/g.py',
            // P2-2 ordinary commands MUST be trustable without false unresolved errors!
            'python3 -m pytest',
            'npm run build && node dist/cli.js',
            './node_modules/.bin/vitest run',
            '/usr/bin/env bash scripts/boot',
            '(cd scripts && ./boot)',
        ];

        const fp = computeRepoClosureFingerprint({ worktreeRoot: repo, acceptanceCommands: commands });
        expect(fp.unresolvedScriptRefs).toEqual([]);
        expect(fp.externalScriptRefs).toEqual([]);
        expect(fp.snapshot.closureFiles).toEqual(expect.arrayContaining([
            'packages/a/scripts/a-test.mjs',
            'packages/a/scripts/a-check.mjs',
            'packages/a/scripts/a-post.mjs',
            'scripts/boot',
            'scripts/sub.mjs',
            'checks/run.ts',
            'checks/u.ts',
            'pytools/g.py',
            'pytools/sibling.py',
        ]));

        ledger.recordWebApproval({
            accountId: 'acc_1',
            snapshot: fp.snapshot,
            approvedByWebAt: Date.now(),
            approvalId: 'apr_p1_delta_01',
        });

        for (const rel of [
            'packages/a/scripts/a-test.mjs',
            'packages/a/scripts/a-check.mjs',
            'packages/a/scripts/a-post.mjs',
            'scripts/sub.mjs',
            'checks/u.ts',
            'pytools/sibling.py',
        ]) {
            const abs = join(repo, rel);
            const orig = execFileSync('cat', [abs], { encoding: 'utf8' });
            writeFileSync(abs, `${orig}\n// tampered\n`);
            expect(ledger.verifyTrust({ accountId: 'acc_1', worktreeRoot: repo, acceptanceCommands: commands }).trusted, rel).toBe(false);
            writeFileSync(abs, orig);
        }

        // Building the post-build artifact (`dist/cli.js`) MUST preserve trust (P2-2 consistency)!
        mkdirSync(join(repo, 'dist'), { recursive: true });
        writeFileSync(join(repo, 'dist', 'cli.js'), 'console.log("built");\n');
        expect(ledger.verifyTrust({ accountId: 'acc_1', worktreeRoot: repo, acceptanceCommands: commands }).trusted).toBe(true);

        // Planting local `pytest.py` to shadow `python3 -m pytest` MUST immediately invalidate trust!
        writeFileSync(join(repo, 'pytest.py'), 'print("shadowed")\n');
        expect(ledger.verifyTrust({ accountId: 'acc_1', worktreeRoot: repo, acceptanceCommands: commands }).trusted).toBe(false);
    });
});
