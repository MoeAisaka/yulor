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

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { ORCHESTRATION_TOOL_DEFS, ORCHESTRATION_TOOL_NAMES } from '@/modules/orchestration/toolSchemas';
import {
  getYulorToolNamesForActor,
  YULOR_PLATFORM_TOOL_DEFS,
  type YulorActorRole,
} from '@/modules/yulor/toolSchemas';
import { WORKSPACE_TOOL_DEFS, WORKSPACE_TOOL_NAMES } from '@/modules/workspace/workspaceToolSchemas';
import { FILE_PUBLISH_TOOL, FILE_SHARE_TOOL } from '@/modules/common/fileDelivery';
import { SQL_READONLY_TOOL_DEFS, SQL_READONLY_TOOL_NAMES } from '@/modules/sqlReadonly/sqlToolSchemas';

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
  const role: YulorActorRole = parsed.role
    ?? (envRole === 'member' || envRole === 'admin' ? envRole : (inferredShared ? 'member' : 'admin'));
  const includeAdmin = role === 'admin'
    && !parsed.noAdmin
    && process.env.LMC_MCP_INCLUDE_ADMIN !== '0';
  const excludeAccountTools = parsed.noAccountTools
    || process.env.LMC_MCP_EXCLUDE_ACCOUNT_TOOLS === '1';
  return { role, includeAdmin, excludeAccountTools };
}

async function main() {
  // Resolve target HTTP MCP URL and role-scoped tool surface
  const parsed = parseArgs(process.argv.slice(2));
  const baseUrl = parsed.url || process.env.HAPPY_HTTP_MCP_URL || '';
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

  async function ensureHttpClient(): Promise<Client> {
    if (httpClient) return httpClient;
    const client = new Client(
      { name: 'happy-stdio-bridge', version: '1.0.0' },
      { capabilities: {} }
    );

    const transport = new StreamableHTTPClientTransport(
      new URL(baseUrl),
      authToken ? { requestInit: { headers: { Authorization: `Bearer ${authToken}` } } } : undefined,
    );
    await client.connect(transport);
    httpClient = client;
    return client;
  }

  // Create STDIO MCP server
  const server = new McpServer({
    name: 'Happy MCP Bridge',
    version: '1.0.0',
  });
  server.registerTool('publish_file', FILE_PUBLISH_TOOL, async (args) => {
    try { return await (await ensureHttpClient()).callTool({ name: 'publish_file', arguments: args }) as any; }
    catch { return { isError: true, content: [{ type: 'text' as const, text: 'Persistent file publishing is unavailable. Upgrade the LMC center and Agent, then retry.' }] }; }
  });
  server.registerTool('share_file', FILE_SHARE_TOOL, async (args) => {
    try { return await (await ensureHttpClient()).callTool({ name: 'share_file', arguments: args }) as any; }
    catch { return { isError: true, content: [{ type: 'text' as const, text: 'File sharing is unavailable. Use the signed-in LMC file page or upgrade the Agent.' }] }; }
  });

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
        const client = await ensureHttpClient();
        const response = await client.callTool({ name: 'change_title', arguments: args });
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
      const client = await ensureHttpClient();
      return await client.callTool({ name, arguments: args }) as any;
    } catch (error) {
      return {
        content: [{ type: 'text', text: `${name} failed: ${error instanceof Error ? error.message : String(error)}` }],
        isError: true,
      };
    }
  };

  server.registerTool(
    'list_sessions',
    {
      description: 'List the other live agent sessions on this account, so one can be written to with send_to_session.',
      title: 'List Agent Sessions',
      inputSchema: {},
    },
    forward('list_sessions'),
  );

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

  server.registerTool(
    'read_session_transcript',
    {
      description: 'Read this session\'s transcript — or another session\'s transcript held on this machine by passing session_id — covering every engine that has worked on it. Returns the most recent messages first; pass before_seq to page further back.',
      title: 'Read Session Transcript',
      inputSchema: {
        count: z.number().int().min(1).max(200).optional().describe('How many messages to read (default 60).'),
        before_seq: z.number().int().min(1).optional().describe('Read the messages before this sequence number; the previous page tells you which value to pass.'),
        session_id: z.string().min(1).max(128).optional().describe('Optional other session id held on this machine; omit to read the current session.'),
      },
    },
    forward('read_session_transcript'),
  );

  server.registerTool(
    'recall_interactive_block',
    {
      description: 'Fetch the HTML source of an interactive answer (an ```lmc-ui``` block) written earlier, by its id, so you can show it again with a ref or write a changed version. Defaults to this session; pass session_id for a block from another session on this machine (nmem notes carry both ids).',
      title: 'Recall Interactive Block',
      inputSchema: {
        id: z.string().min(1).max(40).describe('The block id from its fence (id=...).'),
        session_id: z.string().optional().describe('Another session on this machine; omit for this one.'),
      },
    },
    forward('recall_interactive_block'),
  );

  // Hub-and-workers tools, one definition shared with the HTTP server.
  for (const name of ORCHESTRATION_TOOL_NAMES) {
    server.registerTool(name, ORCHESTRATION_TOOL_DEFS[name], forward(name));
  }

  // Yulor platform, routine, and role-authorized tools, matching the HTTP server's actor scope.
  for (const name of getYulorToolNamesForActor(actor)) {
    server.registerTool(name, YULOR_PLATFORM_TOOL_DEFS[name], forward(name));
  }

  // Workspace tools (bidirectional interactive panels, worktrees, structured plan review).
  for (const name of WORKSPACE_TOOL_NAMES) {
    server.registerTool(name, WORKSPACE_TOOL_DEFS[name], forward(name));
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
}

// Start and surface fatal errors to stderr only
main().catch((err) => {
  try {
    process.stderr.write(`[happy-mcp] Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  } finally {
    process.exit(1);
  }
});

