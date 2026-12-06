import { shouldIncludeCoAuthoredBy } from "./claudeSettings";
import { FILE_DELIVERY_INSTRUCTIONS } from '@/modules/common/fileDelivery';
import { buildAutoTitleInstruction } from '@/modules/common/sessionAutoTitle';

/**
 * Co-authored-by credits to append when enabled
 */
const CO_AUTHORED_CREDITS = '';

/**
 * Build Claude's base system prompt with optional one-time auto-title guidance
 * (omitted for resumed, already-titled, worker, or side-chat sessions).
 */
export function buildClaudeSystemPrompt(opts?: { includeAutoTitle?: boolean }): string {
  const includeAutoTitle = opts?.includeAutoTitle ?? true;
  const base = includeAutoTitle
    ? `${buildAutoTitleInstruction('claude')}\n\n${FILE_DELIVERY_INSTRUCTIONS}`
    : FILE_DELIVERY_INSTRUCTIONS;

  if (shouldIncludeCoAuthoredBy()) {
    return base + '\n\n' + CO_AUTHORED_CREDITS;
  }
  return base;
}

/**
 * Default system prompt with conditional Co-Authored-By lines based on Claude's settings.json configuration.
 * Settings are read once on startup for performance.
 */
export const systemPrompt = buildClaudeSystemPrompt({ includeAutoTitle: true });
