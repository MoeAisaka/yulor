import { bridgeMemoryTools, MEMORY_DEFS, MEMORY_READS } from '@/modules/yulor/memoryTools';
/**
 * Happy MCP STDIO Bridge
 *
 * Minimal STDIO MCP server exposing a single tool `change_title`.
 * On invocation it forwards the tool call to an existing Happy HTTP MCP server
 * using the StreamableHTTPClientTransport.
 *
 * Configure the target HTTP MCP URL via env var `HAPPY_HTTP_MCP_URL` or
 * via CLI flag `--url <http://127.0.0.1:PORT>`.
 *
 * Note: This process must not print to stdout as it would break MCP STDIO.
 */

import { memberWorkspaceTool } from '@/modules/yulor/memberWorkspace';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { installStdioBridgeLifecycleGuards } from '@/codex/mcpBridgeLifecycle';
import { ORCHESTRATION_TOOL_DEFS, ORCHESTRATION_TOOL_NAMES, orchestrationBridgeTimeout } from '@/modules/orchestration/toolSchemas';
import {
  getYulorToolNamesForActor,
  LIST_SESSIONS_TOOL_DEF,
  YULOR_PLATFORM_TOOL_DEFS,
  specialistProgressTool,
  GROUP_TOOL_DEFS,
  type YulorActorRole,
} from '@/modules/yulor/toolSchemas';
import { WORKSPACE_TOOL_DEFS, WORKSPACE_TOOL_NAMES } from '@/modules/workspace/workspaceToolSchemas';
import { groupPublishTool, FILE_PUBLISH_TOOL, FILE_SHARE_TOOL } from '@/modules/common/fileDelivery';
import { SQL_READONLY_TOOL_DEFS, SQL_READONLY_TOOL_NAMES } from '@/modules/sqlReadonly/sqlToolSchemas';
import { isSpecialistSessionEnv, readSpecialistBirthFromEnv, specialistToolAllowed } from '@/modules/yulor/specialistRuntime';

function parseArgs(argv: string[]): {
  url: string | null;
  role: YulorActorRole | null;
  noAdmin: boolean;
  noAccountTools: boolean;
} {
  let url: string | null = null;
  let role: YulorActorRole | null = null;
  let noAdmin = false;
  let noAccountTools = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' && i + 1 < argv.length) {
      url = argv[i + 1];
      i++;
    } else if (a === '--role' && i + 1 < argv.length) {
      const candidate = argv[i + 1];
      if (candidate === 'admin' || candidate === 'member') role = candidate;
      i++;
    } else if (a === '--no-admin') {
      noAdmin = true;
    } else if (a === '--no-account-tools') {
      noAccountTools = true;
    }
  }
  return { url, role, noAdmin, noAccountTools };
}

function resolveBridgeActor(parsed: {
  role: YulorActorRole | null;
  noAdmin: boolean;
  noAccountTools: boolean;
}): {
  role: YulorActorRole;
  includeAdmin: boolean;
  excludeAccountTools: boolean;
} {
  const envRole = process.env.LMC_MCP_ACTOR_ROLE;
  const inferredShared = Boolean(
    process.env.LMC_SHARED_WORKSPACE_ROOT
    || process.env.LMC_USER_SSH_CONFIG
    || process.env.LMC_SESSION_RUNTIME_FILE,
  );
  const role: YulorActorRole = isSpecialistSessionEnv() ? 'member' : parsed.role
    ?? (envRole === 'member' || envRole === 'admin' ? envRole : (inferredShared ? 'member' : 'admin'));
  const includeAdmin = role === 'admin'
    && !parsed.noAdmin
    && process.env.LMC_MCP_INCLUDE_ADMIN !== '0';
  const excludeAccountTools = parsed.noAccountTools
    || process.env.LMC_MCP_EXCLUDE_ACCOUNT_TOOLS === '1';
  return { role, includeAdmin, excludeAccountTools };
}

async function main() {
  // Resolve target HTTP MCP URL and role-scoped tool surface.
  // When launched via antigravity-mcp.cjs, strictly bind to the validated target URL & env role
  // so inherited CLI arguments can never override the validated loopback endpoint.
  const lockedUrl = process.env.LMC_MCP_LOCKED_URL || '';
  const ignoreArgv = process.env.LMC_MCP_IGNORE_ARGV === '1' || Boolean(lockedUrl);
  const parsed = ignoreArgv
    ? { url: null, role: null, noAdmin: false, noAccountTools: false }
    : parseArgs(process.argv.slice(2));
  const baseUrl = lockedUrl || parsed.url || process.env.HAPPY_HTTP_MCP_URL || '';
  const authToken = process.env.HAPPY_HTTP_MCP_TOKEN || '';
  const actor = resolveBridgeActor(parsed);

  if (!baseUrl) {
    // Write to stderr; never stdout.
    process.stderr.write(
      '[happy-mcp] Missing target URL. Set HAPPY_HTTP_MCP_URL or pass --url <http://127.0.0.1:PORT>\n'
    );
    process.exit(2);
  }

  let httpClient: Client | null = null;
  let connectingPromise: Promise<Client> | null = null;
  let connectingTransport: StreamableHTTPClientTransport | null = null;
  let shuttingDown = false;

  const READONLY_BRIDGE_TOOLS = new Set([
    ...MEMORY_READS,
    'list_sessions',
    'read_session_transcript',
    'recall_interactive_block',
    'get_quota_status',
    'list_machines',
    'get_workspace_recap',
    'get_reflect_recap',
    'search_sessions',
    'list_published_files',
    'list_marketplace',
    'list_checkpoints',
    'diff_checkpoint',
    'list_review_items',
    'preview_status',
    'preview_inspect',
    'browser_inspect_diagnostics',
  ]);

  function isBridgeTransportDrop(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const e = err as { name?: string; code?: string; message?: string; cause?: { code?: string; message?: string } };
    const code = String(e.code ?? e.cause?.code ?? '');
    const msg = `${e.message ?? ''} ${e.cause?.message ?? ''}`;
    // Never classify request timeouts as pre-execution drops; the server may still be running the tool.
    if (e.name === 'TimeoutError' || e.name === 'AbortError' || code === 'ABORT_ERR' || /timed?\s*out|-32001/i.test(msg)) {
      return false;
    }
    return code === 'ECONNREFUSED'
      || code === 'ECONNRESET'
      || code === 'EPIPE'
      || code === 'UND_ERR_SOCKET'
      || /ECONNREFUSED|ECONNRESET|EPIPE|fetch failed|other side closed|session not found|404/i.test(msg);
  }

  async function resetHttpClient(staleClient: Client | null): Promise<void> {
    // Only reset the exact client instance that failed; never tear down a healthy client
    // established concurrently by another call.
    if (!staleClient || httpClient !== staleClient) return;
    httpClient = null;
    try {
      await staleClient.close();
    } catch {
      // Best-effort cleanup of broken HTTP transport
    }
  }

  async function ensureHttpClient(): Promise<Client> {
    if (shuttingDown) {
      throw new Error('MCP bridge is shutting down');
    }
    if (httpClient) return httpClient;
    if (connectingPromise) return connectingPromise;
    connectingPromise = (async () => {
      const client = new Client(
        { name: 'happy-stdio-bridge', version: '1.0.0' },
        { capabilities: {} }
      );
      const transport = new StreamableHTTPClientTransport(
        new URL(baseUrl),
        authToken ? { requestInit: { headers: { Authorization: `Bearer ${authToken}` } } } : undefined,
      );
      connectingTransport = transport;
      try {
        await client.connect(transport);
      } finally {
        if (connectingTransport === transport) connectingTransport = null;
      }
      if (shuttingDown) {
        try { await client.close(); } catch {}
        try { await transport.close(); } catch {}
        throw new Error('MCP bridge is shutting down');
      }
      httpClient = client;
      return client;
    })().finally(() => {
      connectingPromise = null;
    });
    return connectingPromise;
  }

  async function callForwardedTool(name: string, args: Record<string, unknown>): Promise<any> {
    // Phase 1: connect (safe to retry once before any tool request is sent).
    let client: Client;
    try {
      client = await ensureHttpClient();
    } catch {
      client = await ensureHttpClient();
    }
    const timeout = orchestrationBridgeTimeout(name, args);
    // Phase 2: dispatch tool call. Never blindly replay mutating tools after dispatch;
    // only reset the broken transport for subsequent calls, and retry strictly read-only tools on transport drop.
    try {
      return await client.callTool({ name, arguments: args }, undefined, timeout);
    } catch (firstErr) {
      if (isBridgeTransportDrop(firstErr)) {
        await resetHttpClient(client);
        if (READONLY_BRIDGE_TOOLS.has(name)) {
          try {
            const freshClient = await ensureHttpClient();
            return await freshClient.callTool({ name, arguments: args }, undefined, timeout);
          } catch {
            throw firstErr;
          }
        }
      }
      throw firstErr;
    }
  }

  // Create STDIO MCP server
  const isSpecialist = isSpecialistSessionEnv();
  const specialistBirth = isSpecialist ? readSpecialistBirthFromEnv() : null;
  const names = process.env.LMC_MCP_GROUP_TOOLS;
  const groupTools = names === undefined ? null : new Set(names.split(','));
  const offered = (name: string): boolean => (!groupTools || groupTools.has(name))
    && (!isSpecialist || specialistToolAllowed(name, specialistBirth));
  const server = new McpServer({
    name: 'Happy MCP Bridge',
    version: '1.0.0',
  });
  if (offered('publish_file')) {
    server.registerTool('publish_file', groupTools ? groupPublishTool(process.env.LMC_MCP_GROUP_SESSION) : FILE_PUBLISH_TOOL, async (args) => {
      try { return await callForwardedTool('publish_file', args as Record<string, unknown>); }
      catch { return { isError: true, content: [{ type: 'text' as const, text: 'Persistent file publishing is unavailable. Upgrade the LMC center and Agent, then retry.' }] }; }
    });
  }
  if (offered('share_file')) {
    server.registerTool('share_file', FILE_SHARE_TOOL, async (args) => {
      try { return await callForwardedTool('share_file', args as Record<string, unknown>); }
      catch { return { isError: true, content: [{ type: 'text' as const, text: 'File sharing is unavailable. Use the signed-in LMC file page or upgrade the Agent.' }] }; }
    });
  }

  // Register the single tool and forward to HTTP MCP
  server.registerTool(
    'change_title',
    {
      description: 'Change the title of the current chat session',
      title: 'Change Chat Title',
      inputSchema: {
        title: z.string().describe('The new title for the chat session'),
      },
    },
    async (args) => {
      try {
        const response = await callForwardedTool('change_title', args as Record<string, unknown>);
        // Pass-through response from HTTP server
        return response as any;
      } catch (error) {
        return {
          content: [
            { type: 'text', text: `Failed to change chat title: ${error instanceof Error ? error.message : String(error)}` },
          ],
          isError: true,
        };
      }
    }
  );

  // Agent mail, forwarded the same way. Declared here rather than discovered
  // from the HTTP server because this bridge is spawned by Codex before the
  // session's server is necessarily reachable; a tool the center does not
  // support answers with its own error rather than going missing.
  const forward = (name: string) => async (args: Record<string, unknown>) => {
    try {
      return await callForwardedTool(name, args);
    } catch (error) {
      return {
        content: [{ type: 'text', text: `${name} failed: ${error instanceof Error ? error.message : String(error)}` }],
        isError: true,
      };
    }
  };

  if (offered('list_sessions')) {
    server.registerTool(
      'list_sessions',
      LIST_SESSIONS_TOOL_DEF,
      forward('list_sessions'),
    );
  }

  if (offered('send_to_session')) {
    server.registerTool(
      'send_to_session',
      {
        description: 'Write to another agent session on this account. The recipient sees it as agent mail, not as its user speaking.',
        title: 'Write To Another Session',
        inputSchema: {
          sessionId: z.string().describe('Recipient session id, from list_sessions'),
          text: z.string().describe('What to say'),
          hop: z.number().int().min(1).max(4).optional()
            .describe('Relay count. Omit when writing on your own initiative; when answering agent mail, pass the number the incoming message told you.'),
        },
      },
      forward('send_to_session'),
    );
  }

  if (offered('submit_handoff')) {
    server.registerTool(
      'submit_handoff',
      {
        description: 'Hand this session over to the engine taking it next. Call this only when the user has asked to change engine and you have been asked for a handoff. Write for a colleague who has none of your memory and cannot see this conversation — not for your user. State what they need to continue, not what you did.',
        title: 'Submit Handoff',
        inputSchema: {
          goal: z.string().describe('What the user is trying to get. Not what you just did.'),
          done: z.string().describe('What is finished and verified.'),
          pending: z.string().optional().describe('What is started or intended but not finished.'),
          files: z.array(z.string()).optional().describe('Files touched and why — a path alone says nothing.'),
          pitfalls: z.array(z.string()).optional().describe('Dead ends, environment quirks, things not worth trying again.'),
          nextStep: z.string().describe('The specific first action for whoever picks this up.'),
          openQuestions: z.array(z.string()).optional().describe('Anything needing the user to decide.'),
        },
      },
      forward('submit_handoff'),
    );
  }

  if (isSpecialist && !groupTools && !actor.excludeAccountTools && offered('report_specialist_progress')) {
    server.registerTool('report_specialist_progress', specialistProgressTool, forward('report_specialist_progress'));
  }
  if (isSpecialist && offered('read_member_workspace')) {
    server.registerTool('read_member_workspace', memberWorkspaceTool, forward('read_member_workspace'));
  }
  if (offered('read_session_transcript')) {
    server.registerTool(
      'read_session_transcript',
      {
        description: 'Read this session\'s transcript — or another same-account session\'s transcript (local or cross-host) by passing session_id — covering every engine that has worked on it. Returns the most recent messages first; pass before_seq to page further back.',
        title: 'Read Session Transcript',
        inputSchema: {
          count: z.number().int().min(1).max(200).optional().describe('How many messages to read (default 60).'),
          before_seq: z.number().int().min(1).optional().describe('Read the messages before this sequence number; the previous page tells you which value to pass.'),
          session_id: z.string().min(1).max(128).optional().describe('Optional other same-account session id (local or cross-host); omit to read the current session.'),
        },
      },
      forward('read_session_transcript'),
    );
  }

  if (offered('recall_interactive_block')) {
    server.registerTool(
      'recall_interactive_block',
      {
        description: 'Fetch the HTML source of an interactive answer (an ```lmc-ui``` block) written earlier, by its id, so you can show it again with a ref or write a changed version. Defaults to this session; pass session_id for a block from another same-account session (local or cross-host; nmem notes carry both ids).',
        title: 'Recall Interactive Block',
        inputSchema: {
          id: z.string().min(1).max(40).describe('The block id from its fence (id=...).'),
          session_id: z.string().optional().describe('Another same-account session (local or cross-host); omit for this one.'),
        },
      },
      forward('recall_interactive_block'),
    );
  }

  if (!actor.excludeAccountTools) {
    for (const name of bridgeMemoryTools(process.env.LMC_MCP_MEMORY_TOOLS, !!groupTools, actor.includeAdmin && !isSpecialist)) {
      if (offered(name)) server.registerTool(name, MEMORY_DEFS[name], forward(name));
    }
  }

  // Hub-and-workers tools, one definition shared with the HTTP server.
  for (const name of ORCHESTRATION_TOOL_NAMES) {
    if (offered(name)) server.registerTool(name, ORCHESTRATION_TOOL_DEFS[name], forward(name));
  }

  // Yulor platform, routine, and role-authorized tools, matching the HTTP server's actor scope.
  for (const name of getYulorToolNamesForActor({
    ...actor,
    includeAdmin: isSpecialist ? false : actor.includeAdmin,
  })) {
    if (!offered(name)) continue;
    if (groupTools && name === 'collab_room') {
      server.registerTool(name, GROUP_TOOL_DEFS.collab_room, forward(name));
    } else if (groupTools && name === 'team_specialist') {
      server.registerTool(name, GROUP_TOOL_DEFS.team_specialist, forward(name));
    } else if (groupTools && name === 'resource_hub_sync') {
      server.registerTool(name, GROUP_TOOL_DEFS.resource_hub_sync, forward(name));
    } else {
      server.registerTool(name, YULOR_PLATFORM_TOOL_DEFS[name], forward(name));
    }
  }

  // Workspace tools (bidirectional interactive panels, worktrees, structured plan review).
  for (const name of WORKSPACE_TOOL_NAMES) {
    if (offered(name)) server.registerTool(name, WORKSPACE_TOOL_DEFS[name], forward(name));
  }

  // Built-in direct read-only SQL tools (enabled dynamically for owner Agy sessions with direct SQL MCPs).
  if (process.env.LMC_SQL_READONLY_ENABLED === '1') {
    for (const name of SQL_READONLY_TOOL_NAMES) {
      server.registerTool(name, SQL_READONLY_TOOL_DEFS[name] as any, forward(name));
    }
  }

  // Start STDIO transport
  const stdio = new StdioServerTransport();
  await server.connect(stdio);

  // Guard lifecycle AFTER server.connect(stdio) so we chain onto Protocol's transport.onclose
  // instead of being overwritten by it, and immediately exit on stdin EOF / pipe break / parent death.
  installStdioBridgeLifecycleGuards({
    transport: stdio,
    onShutdown: async () => {
      shuttingDown = true;
      const activeClient = httpClient;
      httpClient = null;
      const pendingTransport = connectingTransport;
      connectingTransport = null;
      const pendingConnect = connectingPromise;
      connectingPromise = null;
      if (pendingConnect) {
        void pendingConnect.then((c) => c.close().catch(() => {}), () => {});
      }
      await Promise.allSettled([
        pendingTransport ? pendingTransport.close().catch(() => {}) : Promise.resolve(),
        activeClient ? activeClient.close().catch(() => {}) : Promise.resolve(),
        server.close().catch(() => {}),
      ]);
    },
  });
}

// Start and surface fatal errors to stderr only
main().catch((err) => {
  try {
    process.stderr.write(`[happy-mcp] Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  } finally {
    process.exit(1);
  }
});

