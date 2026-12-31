import { codexServiceTierArgs } from '@/codex/serviceTier';
import type { SpawnSessionOptions } from '@/modules/common/registerCommonHandlers';
import { codexContextLimitArgs } from '@/codex/contextLimits';
import { assertCodexModelEffort } from '@/codex/modelEffort';

export function shouldForwardDaemonPermissionMode(
  agent: string,
  permissionMode: string | undefined,
  forceExplicitDefault = false,
): permissionMode is string {
  if (!permissionMode) return false;
  if (forceExplicitDefault) return true;

  // Claude's "default" means no harness override. Codex's "default" is a
  // concrete ask-first execution policy and differs from its ambient "auto".
  return permissionMode !== 'default' || agent === 'codex';
}

export function appendDaemonSpawnModeArgs(
  args: string[],
  options: SpawnSessionOptions,
  agent: string,
): void {
  if (agent !== 'claude' && agent !== 'codex' && agent !== 'agy') return;
  if (agent === 'codex') assertCodexModelEffort(options.modelMode, options.effortLevel);

  const effectiveCodexTier = options.codexServiceTier ?? (typeof options.fastMode === 'boolean' ? (options.fastMode ? 'fast' : 'default') : undefined);
  const tierArgs = agent === 'codex' ? codexServiceTierArgs(effectiveCodexTier) : [];
  const contextArgs = agent === 'codex' ? codexContextLimitArgs(options.codexContextLimits) : [];
  const forceExplicitDefault = Boolean(options.specialistContext || options.forceExplicitPermissionMode);
  const effectivePerm = options.specialistContext
    ? (options.specialistContext.permissionMode === 'read-only' || options.permissionMode === 'read-only'
      ? (agent === 'claude' ? 'plan' : 'read-only')
      : options.specialistContext.permissionMode === 'yolo' && !options.specialistContext.specialistChildWorker
        ? (agent === 'claude' ? 'bypassPermissions' : 'yolo')
        : 'default')
    : options.permissionMode;

  if (shouldForwardDaemonPermissionMode(agent, effectivePerm, forceExplicitDefault)) {
    args.push('--permission-mode', effectivePerm);
  }
  if (options.modelMode && options.modelMode !== 'default') {
    args.push('--model', options.modelMode);
  }
  if (options.effortLevel && !(agent === 'agy' && (!options.modelMode || options.modelMode === 'default'))) {
    args.push('--effort', options.effortLevel);
  }
  if (agent === 'claude' && typeof options.fastMode === 'boolean') {
    args.push('--fast-mode', options.fastMode ? 'true' : 'false');
  }
  args.push(...contextArgs, ...tierArgs);
}
