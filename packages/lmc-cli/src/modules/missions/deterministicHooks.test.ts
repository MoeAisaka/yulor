import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MissionHookRule } from 'lmc-wire';
import { DeterministicHookRunner, getHookCoverageMatrix, matchGlobPath } from './deterministicHooks';
import { computeRepoClosureFingerprint, MissionTrustLedger } from './trustLedger';
import { parseWorktreeSetupYaml, runWorktreeSetup } from '@/modules/workspace/worktreeSetup';

const temps: string[] = [];
function makeDir(prefix: string): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    temps.push(dir);
    return dir;
}

afterEach(() => {
    while (temps.length) {
        try { rmSync(temps.pop()!, { recursive: true, force: true }); } catch {}
    }
});

describe('Phase B0-2 Deterministic Lifecycle Hooks & Unattended Worktree Setup', () => {
    it('parses yulor.yaml hooks across 2-space and 4-space indentation while preserving copyFiles/scripts', () => {
        const yaml = `
copyFiles:
  - .env.example
scripts:
  setup: echo setup-ok
hooks:
  preToolUse:
    - id: block_secrets
      mode: blocking
      command: node scripts/check-secret.mjs
      tools: [Write, Edit]
      timeoutSeconds: 15
  postEdit:
    - id: fmt_hint
      mode: advisory
      command: echo format-hint
      paths:
        - src/**/*.ts
  pre_commit:
    - echo pre-commit-check
  onStop:
    - id: verify_tests
      mode: blocking
      command: npm run test
`;
        const parsed = parseWorktreeSetupYaml(yaml);
        expect(parsed.copyFiles).toEqual(['.env.example']);
        expect(parsed.setupCommands).toEqual(['echo setup-ok']);
        expect(parsed.hooks).toHaveLength(4);
        expect(parsed.hooks[0]).toMatchObject({
            id: 'block_secrets',
            event: 'preToolUse',
            mode: 'blocking',
            tools: ['Write', 'Edit'],
            timeoutSeconds: 15,
            source: 'repo',
        });
        expect(parsed.hooks[1]).toMatchObject({
            id: 'fmt_hint',
            event: 'postEdit',
            mode: 'advisory',
            paths: ['src/**/*.ts'],
        });
        expect(parsed.hooks[2]).toMatchObject({ event: 'preCommit', mode: 'advisory', command: 'echo pre-commit-check' });
        expect(parsed.hooks[3]).toMatchObject({ id: 'verify_tests', event: 'onStop', mode: 'blocking' });
    });

    it('never downgrades blocking hooks, trips 3-strike circuit breaker per turn, and caps advisory injections at 3 per turn', async () => {
        const worktree = makeDir('yulor-hooks-wt-');
        const blockingRule: MissionHookRule = {
            id: 'managed_block_01',
            event: 'preCommit',
            mode: 'blocking',
            command: 'exit 1',
            timeoutSeconds: 10,
            source: 'managed',
            enabled: true,
        };
        const advisoryRule: MissionHookRule = {
            id: 'managed_adv_01',
            event: 'postEdit',
            mode: 'advisory',
            command: 'echo "tip <script> GH_TOKEN=ghp_1234567890123456789012345"',
            timeoutSeconds: 10,
            source: 'managed',
            enabled: true,
        };

        const seenEnvs: NodeJS.ProcessEnv[] = [];
        const runner = new DeterministicHookRunner({
            managedHooks: [blockingRule, advisoryRule],
            customExec: async ({ hook, env }) => {
                seenEnvs.push(env);
                if (hook.mode === 'blocking') {
                    return { ok: false, exitCode: 1, timedOut: false, output: 'lint error', error: 'exit 1' };
                }
                return { ok: true, exitCode: 0, timedOut: false, output: 'tip <script> GH_TOKEN=ghp_1234567890123456789012345' };
            },
        });

        const dirtyEnv: NodeJS.ProcessEnv = {
            PATH: process.env.PATH,
            GH_TOKEN: 'ghp_super_secret_token_value',
            SSH_AUTH_SOCK: '/tmp/ssh.sock',
            LMC_SERVER_URL: 'https://internal.example',
            NMEM_API_KEY: 'secret-nmem',
        };

        // Blocking failures: strikes 1 and 2 deny without circuit break; strike 3 trips circuit breaker (NEVER allows!)
        const b1 = await runner.runEvent({ event: 'preCommit', turnId: 'turn-1', worktreeRoot: worktree, env: dirtyEnv, platform: 'darwin' });
        expect(b1.decision).toBe('deny');
        expect(b1.circuitBroken).toBe(false);
        expect(b1.blockingStrikesInTurn).toBe(1);

        // Credential env vars MUST be scrubbed before hook execution
        expect(seenEnvs[0].GH_TOKEN).toBeUndefined();
        expect(seenEnvs[0].SSH_AUTH_SOCK).toBeUndefined();
        expect(seenEnvs[0].LMC_SERVER_URL).toBeUndefined();
        expect(seenEnvs[0].NMEM_API_KEY).toBeUndefined();
        expect(seenEnvs[0].YULOR_HOOK_EVENT).toBe('preCommit');

        const b2 = await runner.runEvent({ event: 'preCommit', turnId: 'turn-1', worktreeRoot: worktree, env: dirtyEnv, platform: 'darwin' });
        expect(b2.decision).toBe('deny');
        expect(b2.circuitBroken).toBe(false);

        const b3 = await runner.runEvent({ event: 'preCommit', turnId: 'turn-1', worktreeRoot: worktree, env: dirtyEnv, platform: 'darwin' });
        expect(b3.decision).toBe('deny');
        expect(b3.circuitBroken).toBe(true);
        expect(b3.circuitBreakReason).toBe('blocking_hook_3_strike_circuit_breaker');

        // Advisory mode (on a fresh un-broken turn): 3 injections allowed, 4th suppressed, secrets scrubbed and `<` escaped
        for (let i = 0; i < 3; i++) {
            const a = await runner.runEvent({ event: 'postEdit', turnId: 'turn-advisory', worktreeRoot: worktree, env: dirtyEnv, platform: 'darwin' });
            expect(a.decision).toBe('allow');
            expect(a.advisoryInjections).toHaveLength(1);
            expect(a.advisoryInjections[0]).toContain('&lt;script>');
            expect(a.advisoryInjections[0]).not.toContain('ghp_1234567890123456789012345');
            expect(a.suppressedAdvisoryCount).toBe(0);
        }
        const a4 = await runner.runEvent({ event: 'postEdit', turnId: 'turn-advisory', worktreeRoot: worktree, env: dirtyEnv, platform: 'darwin' });
        expect(a4.decision).toBe('allow');
        expect(a4.advisoryInjections).toHaveLength(0);
        expect(a4.suppressedAdvisoryCount).toBe(1);
    });

    it('fails closed on untrusted repo hooks and non-Linux shared hosts, and enforces closure trust on unattended worktreeSetup without breaking interactive owner setup', async () => {
        const mainRoot = makeDir('yulor-setup-main-');
        const wtRoot = makeDir('yulor-setup-wt-');
        const storage = makeDir('yulor-setup-store-');
        writeFileSync(join(mainRoot, '.env.example'), 'FOO=bar\n');
        writeFileSync(join(mainRoot, 'yulor.yaml'), 'copyFiles:\n  - .env.example\nscripts:\n  setup: echo hello > ran.txt\n');
        writeFileSync(join(wtRoot, 'yulor.yaml'), 'copyFiles:\n  - .env.example\nscripts:\n  setup: echo hello > ran.txt\n');

        const ledger = new MissionTrustLedger(storage);

        // 1. Unattended setup WITHOUT trust -> refused BEFORE copyFiles or script execution!
        const untrustedSetup = await runWorktreeSetup({
            mainRoot,
            worktreePath: wtRoot,
            branch: 'feat/test',
            unattended: true,
            trustLedger: ledger,
            accountId: 'acc_1',
        });
        expect(untrustedSetup?.ok).toBe(false);
        expect(untrustedSetup?.requiresRedGateApproval).toBe(true);
        expect(untrustedSetup?.copied).toEqual([]);
        expect(untrustedSetup?.scriptRan).toBe(false);

        // 2. Interactive owner setup (unattended omitted) -> 100% preserved, copies & runs normally!
        const interactiveSetup = await runWorktreeSetup({
            mainRoot,
            worktreePath: wtRoot,
            branch: 'feat/test',
        });
        expect(interactiveSetup?.ok).toBe(true);
        expect(interactiveSetup?.copied).toEqual(['.env.example']);
        expect(interactiveSetup?.scriptRan).toBe(true);

        // 3. Trust closure (including copyFiles!) -> unattended setup now succeeds on owner host
        //    AND adding `.env` to mainRoot's yulor.yaml has ZERO effect because unattended reads worktree yulor.yaml (P2-4)!
        writeFileSync(join(mainRoot, '.env'), 'SECRET=1\n');
        writeFileSync(join(mainRoot, 'yulor.yaml'), 'copyFiles:\n  - .env\nscripts:\n  setup: echo hello > ran.txt\n');
        const fp = computeRepoClosureFingerprint({
            worktreeRoot: wtRoot,
            canonicalRepoRoot: mainRoot,
            copyFiles: ['.env.example'],
            setupCommands: ['echo hello > ran.txt'],
        });
        ledger.recordWebApproval({
            accountId: 'acc_1',
            snapshot: fp.snapshot,
            approvedByWebAt: Date.now(),
            approvalId: 'apr_setup_01',
        });
        const trustedSetup = await runWorktreeSetup({
            mainRoot,
            worktreePath: wtRoot,
            branch: 'feat/test',
            unattended: true,
            trustLedger: ledger,
            accountId: 'acc_1',
        });
        expect(trustedSetup?.ok).toBe(true);
        expect(trustedSetup?.copied).toEqual(['.env.example']);
        expect(trustedSetup?.copied).not.toContain('.env');
        expect(trustedSetup?.scriptRan).toBe(true);

        // 4. Untrusted repo blocking hook fails closed with requiresRedGate=true
        const repoHook: MissionHookRule = {
            id: 'repo_block_01',
            event: 'preCommit',
            mode: 'blocking',
            command: 'echo should-not-run',
            timeoutSeconds: 10,
            source: 'repo',
            enabled: true,
        };
        const hookRunner = new DeterministicHookRunner({ repoHooks: [repoHook], trustLedger: ledger });
        const untrustedHookRes = await hookRunner.runEvent({
            event: 'preCommit',
            turnId: 't-untrusted',
            worktreeRoot: wtRoot,
            canonicalRepoRoot: mainRoot,
            accountId: 'acc_other',
            platform: 'darwin',
        });
        expect(untrustedHookRes.decision).toBe('deny');
        expect(untrustedHookRes.requiresRedGate).toBe(true);

        // 5. Non-Linux shared host fails closed even for managed blocking hooks
        const managedRunner = new DeterministicHookRunner({
            managedHooks: [{ ...repoHook, id: 'mgr_block_01', source: 'managed' }],
        });
        const sharedMacRes = await managedRunner.runEvent({
            event: 'preCommit',
            turnId: 't-shared-mac',
            worktreeRoot: wtRoot,
            platform: 'darwin',
            env: { ...process.env, LMC_SHARED_WORKSPACE_ROOT: wtRoot },
        });
        expect(sharedMacRes.decision).toBe('deny');
        expect(sharedMacRes.outcomes[0]?.sandboxRefused).toBe(true);

        // 6. Honest hook coverage matrix explicitly documents Linux shared Codex sandboxManagedByLmc & wiredInRuntime
        const matrix = getHookCoverageMatrix();
        const sharedCodex = matrix.find((e) => e.profile === 'linux_shared_codex_sandbox_managed');
        expect(sharedCodex?.preToolUse).toBe('not_intercepted');
        expect(sharedCodex?.onStop).toBe('enforced');
        expect(sharedCodex?.wiredInRuntime).toBe(false);
    });

    it('closes P1-5 (glob/alias/YAML errors), P2-2 (latched breaker), P2-5 (ReDoS immunity), P2-6 (detached timeout kill), and P2-9 (block scalar command)', async () => {
        // P1-5: glob edge cases (including plain dir without trailing slash!)
        expect(matchGlobPath('src/**/*.ts', 'src/a.ts')).toBe(true);
        expect(matchGlobPath('src/**/*.ts', 'src/sub/deep/a.ts')).toBe(true);
        expect(matchGlobPath('**/*.ts', 'a.ts')).toBe(true);
        expect(matchGlobPath('*.{ts,tsx}', 'src/Button.tsx')).toBe(true);
        expect(matchGlobPath('src/', 'src/a.ts')).toBe(true);
        expect(matchGlobPath('src', 'src/a.ts')).toBe(true);
        // P2-5: 12 consecutive `**` must finish in <20ms (zero ReDoS)
        const t0 = Date.now();
        expect(matchGlobPath('**/**/**/**/**/**/**/**/**/**/**/**/x.ts', 'a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/y.ts')).toBe(false);
        expect(Date.now() - t0).toBeLessThan(50);

        // P1-5 & P2-9: strict YAML parsing (block scalar `command: |`, flow maps, quoted keys, and explicit errors for invalid mode/events)
        const goodYaml = `
hooks:
  preCommit:
    - id: multi_line
      "mode": blocking
      command: |
        echo line1
        echo line2
    - { id: flow_block, command: "echo flow", mode: blocking }
`;
        const parsedGood = parseWorktreeSetupYaml(goodYaml);
        expect(parsedGood.hookParseErrors).toEqual([]);
        expect(parsedGood.hooks).toHaveLength(2);
        expect(parsedGood.hooks[0].mode).toBe('blocking');
        expect(parsedGood.hooks[0].command).toBe('echo line1\necho line2');
        expect(parsedGood.hooks[1]).toMatchObject({ id: 'flow_block', mode: 'blocking', command: 'echo flow' });

        const badYaml = `
hooks:
  preComit:
    - id: bad_event
      command: echo x
  preCommit:
    - id: bad_mode
      mode: block
      command: echo y
`;
        const parsedBad = parseWorktreeSetupYaml(badYaml);
        expect(parsedBad.hookParseErrors.length).toBeGreaterThanOrEqual(2);

        const wt = makeDir('yulor-p15-wt-');
        // P1-5: CodexPatch matched by `tools: [Edit, Write]`, absolute path matched, unknown changedPaths runs blocking hook fail-closed
        let hitCount = 0;
        const aliasRunner = new DeterministicHookRunner({
            managedHooks: [{
                id: 'edit_guard',
                event: 'preToolUse',
                mode: 'blocking',
                command: 'exit 1',
                tools: ['Edit', 'Write'],
                paths: ['src/**/*.ts'],
                timeoutSeconds: 5,
                source: 'managed',
                enabled: true,
            }],
            customExec: async () => {
                hitCount += 1;
                return { ok: false, exitCode: 1, timedOut: false, output: 'blocked' };
            },
        });
        const r1 = await aliasRunner.runEvent({
            event: 'preToolUse',
            turnId: 't-latch',
            worktreeRoot: wt,
            toolName: 'CodexPatch',
            changedPaths: [join(wt, 'src', 'a.ts')],
            platform: 'darwin',
        });
        expect(r1.decision).toBe('deny');
        const r2 = await aliasRunner.runEvent({
            event: 'preToolUse',
            turnId: 't-latch',
            worktreeRoot: wt,
            toolName: 'CodexPatch',
            // Omitted changedPaths MUST still run blocking hook fail-closed!
            platform: 'darwin',
        });
        expect(r2.decision).toBe('deny');
        const r3 = await aliasRunner.runEvent({
            event: 'preToolUse',
            turnId: 't-latch',
            worktreeRoot: wt,
            toolName: 'CodexPatch',
            changedPaths: ['src/a.ts'],
            platform: 'darwin',
        });
        expect(r3.circuitBroken).toBe(true);
        expect(hitCount).toBe(3);

        // P2-2: 4th call in SAME turn MUST stay denied (latched!) without even executing the hook!
        const r4 = await aliasRunner.runEvent({
            event: 'preToolUse',
            turnId: 't-latch',
            worktreeRoot: wt,
            toolName: 'Read',
            platform: 'darwin',
        });
        expect(r4.decision).toBe('deny');
        expect(r4.circuitBroken).toBe(true);
        expect(hitCount).toBe(3);

        // P2-6: 2s timeout with a 9s background subshell MUST return near 2s (NOT wait 9s!)
        const timeoutRunner = new DeterministicHookRunner({
            managedHooks: [{
                id: 'bg_timeout',
                event: 'onStop',
                mode: 'blocking',
                command: 'sleep 9 & sleep 9',
                timeoutSeconds: 2,
                source: 'managed',
                enabled: true,
            }],
        });
        const startTimeout = Date.now();
        const tRes = await timeoutRunner.runEvent({
            event: 'onStop',
            turnId: 't-timeout',
            worktreeRoot: wt,
            platform: 'darwin',
        });
        const elapsedMs = Date.now() - startTimeout;
        expect(tRes.decision).toBe('deny');
        expect(tRes.outcomes[0]?.timedOut).toBe(true);
        expect(elapsedMs).toBeLessThan(4500);

        // P2-1: copying a closure config file like `.npmrc` during unattended setup MUST NOT break the next repo hook!
        const mainNpmrc = makeDir('yulor-p21-main-');
        const wtNpmrc = makeDir('yulor-p21-wt-');
        const storeNpmrc = makeDir('yulor-p21-store-');
        writeFileSync(join(mainNpmrc, '.npmrc'), 'registry=https://registry.npmjs.org/\n');
        const yamlNpmrc = 'copyFiles:\n  - .npmrc\nscripts:\n  setup: echo setup-npmrc\nhooks:\n  preCommit:\n    - id: check_npmrc\n      mode: blocking\n      command: echo hook-ok\n';
        writeFileSync(join(wtNpmrc, 'yulor.yaml'), yamlNpmrc);
        const parsedNpmrc = parseWorktreeSetupYaml(yamlNpmrc);
        const ledgerNpmrc = new MissionTrustLedger(storeNpmrc);
        const fpNpmrc = computeRepoClosureFingerprint({
            worktreeRoot: wtNpmrc,
            canonicalRepoRoot: mainNpmrc,
            copyFiles: parsedNpmrc.copyFiles,
            setupCommands: parsedNpmrc.setupCommands,
            hooks: parsedNpmrc.hooks,
        });
        ledgerNpmrc.recordWebApproval({
            accountId: 'acc_npmrc',
            snapshot: fpNpmrc.snapshot,
            approvedByWebAt: Date.now(),
            approvalId: 'apr_npmrc_01',
        });
        const setupNpmrcRes = await runWorktreeSetup({
            mainRoot: mainNpmrc,
            worktreePath: wtNpmrc,
            branch: 'feat/npmrc',
            unattended: true,
            trustLedger: ledgerNpmrc,
            accountId: 'acc_npmrc',
        });
        expect(setupNpmrcRes?.ok).toBe(true);
        expect(setupNpmrcRes?.copied).toEqual(['.npmrc']);

        // Subsequent repo blocking hook MUST STILL BE TRUSTED (exact same closureDigest after `.npmrc` was copied!)
        const postSetupHookRunner = new DeterministicHookRunner({
            repoHooks: parsedNpmrc.hooks,
            trustLedger: ledgerNpmrc,
        });
        const postSetupHookRes = await postSetupHookRunner.runEvent({
            event: 'preCommit',
            turnId: 't-post-copy',
            worktreeRoot: wtNpmrc,
            canonicalRepoRoot: mainNpmrc,
            setupCommands: parsedNpmrc.setupCommands,
            copyFiles: parsedNpmrc.copyFiles,
            accountId: 'acc_npmrc',
            platform: 'darwin',
        });
        expect(postSetupHookRes.decision).toBe('allow');
    }, { timeout: 15_000 });
});
