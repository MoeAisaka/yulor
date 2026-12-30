// Tool schemas for Yulor Read-Only Figma REST MCP.
// All tool names align with Yulor Server's built-in `figma` relayPolicy read-only preset (`figma_get_*`, `figma_list_*`, `figma_search_*`, `figma_export_*`).

export const MCP_TOOLS = [
  {
    name: 'figma_get_me',
    description:
      'Read-only health check: return the Figma account identity (handle/email/id) bound to the configured Figma Personal Access Token. Never exposes the token.',
    inputSchema: {
      type: 'object',
      properties: {
        bypass_cache: { type: 'boolean', description: 'Skip shared read cache and fetch fresh metadata from Figma.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_get_file',
    description:
      'Read a Figma design file overview or specific node subtree via Figma REST API (read-only, zero desktop plugin required). Accepts either a file_key or a full figma.com URL (auto-extracts fileKey and node-id query param).',
    inputSchema: {
      type: 'object',
      properties: {
        figma_url: { type: 'string', description: 'Full Figma design/file/board/slides URL (e.g. https://www.figma.com/design/<fileKey>/...?node-id=12-34).' },
        file_key: { type: 'string', description: 'Figma fileKey (optional when figma_url is provided).' },
        node_id: { type: 'string', description: 'Optional node ID (e.g. 12:34 or 12-34) to inspect only that subtree instead of the whole file.' },
        depth: { type: 'integer', minimum: 1, maximum: 6, description: 'Tree traversal depth (default 2 for whole file, 4 when node_id is set).' },
        compact: { type: 'boolean', description: 'Return compact layout/typography/style JSON without verbose vector paths (default true).' },
        bypass_cache: { type: 'boolean', description: 'Skip shared read cache (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_get_nodes',
    description:
      'Fetch detailed layout, text, auto-layout, fills, strokes, and typography specs for one or more Figma node IDs (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        figma_url: { type: 'string', description: 'Optional full Figma URL to extract file_key (and fallback node-id).' },
        file_key: { type: 'string', description: 'Figma fileKey (optional when figma_url is provided).' },
        node_ids: {
          oneOf: [
            { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 30 },
            { type: 'string' },
          ],
          description: 'Node IDs as an array (["12:34", "12-56"]) or comma-separated string. Defaults to node-id from figma_url if present.',
        },
        depth: { type: 'integer', minimum: 1, maximum: 6, description: 'Subtree depth per node (default 4).' },
        compact: { type: 'boolean', description: 'Prune noisy vector geometry for clean LLM inspection (default true).' },
        bypass_cache: { type: 'boolean', description: 'Skip shared read cache (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_search_nodes',
    description:
      'Search pages, frames, components, or text layers inside a Figma file by name or text content (case-insensitive substring match) and return matching node IDs and bounding boxes.',
    inputSchema: {
      type: 'object',
      properties: {
        figma_url: { type: 'string', description: 'Full Figma URL.' },
        file_key: { type: 'string', description: 'Figma fileKey (optional when figma_url is provided).' },
        query: { type: 'string', description: 'Case-insensitive keyword matching node name or text characters.' },
        types: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional Figma node type filter, e.g. ["FRAME", "SECTION", "COMPONENT", "TEXT"].',
        },
        depth: { type: 'integer', minimum: 1, maximum: 6, description: 'Optional depth limit when scanning huge files (default 4).' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum matches to return (default 40).' },
        bypass_cache: { type: 'boolean', description: 'Skip shared read cache (default false).' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'figma_export_images',
    description:
      'Render one or more Figma nodes to PNG/JPG/SVG/PDF via Figma REST API (read-only). When exporting a single PNG/JPG with inline_image=true (default), returns the image inline so vision-capable models can inspect it directly.',
    inputSchema: {
      type: 'object',
      properties: {
        figma_url: { type: 'string', description: 'Optional full Figma URL to extract file_key and default node-id.' },
        file_key: { type: 'string', description: 'Figma fileKey (optional when figma_url is provided).' },
        node_ids: {
          oneOf: [
            { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10 },
            { type: 'string' },
          ],
          description: 'Node IDs to render. Defaults to node-id parsed from figma_url when omitted.',
        },
        format: { type: 'string', enum: ['png', 'jpg', 'svg', 'pdf'], description: 'Export format (default png).' },
        scale: { type: 'number', minimum: 0.5, maximum: 4, description: 'Render scale factor (default 2).' },
        inline_image: { type: 'boolean', description: 'Embed rendered image inline as base64 for single PNG/JPG exports (default true).' },
        bypass_cache: { type: 'boolean', description: 'Skip shared read cache (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_get_styles',
    description: 'List published color, text, effect, and grid styles defined in a Figma file (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        figma_url: { type: 'string', description: 'Full Figma URL.' },
        file_key: { type: 'string', description: 'Figma fileKey (optional when figma_url is provided).' },
        bypass_cache: { type: 'boolean', description: 'Skip shared read cache (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_get_components',
    description: 'List published components and component sets (variants) inside a Figma file (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        figma_url: { type: 'string', description: 'Full Figma URL.' },
        file_key: { type: 'string', description: 'Figma fileKey (optional when figma_url is provided).' },
        bypass_cache: { type: 'boolean', description: 'Skip shared read cache (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_get_comments',
    description: 'Read design review comments on a Figma file (read-only; never posts or edits comments).',
    inputSchema: {
      type: 'object',
      properties: {
        figma_url: { type: 'string', description: 'Full Figma URL.' },
        file_key: { type: 'string', description: 'Figma fileKey (optional when figma_url is provided).' },
        include_resolved: { type: 'boolean', description: 'Include resolved comments (default false).' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum comments returned (default 50).' },
        bypass_cache: { type: 'boolean', description: 'Skip shared read cache (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_get_versions',
    description: 'Inspect recent saved version history of a Figma file (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        figma_url: { type: 'string', description: 'Full Figma URL.' },
        file_key: { type: 'string', description: 'Figma fileKey (optional when figma_url is provided).' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum versions returned (default 20).' },
        bypass_cache: { type: 'boolean', description: 'Skip shared read cache (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_list_project_files',
    description:
      'List Figma projects in a team (when team_id is provided) or list files inside a project (when project_id is provided). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        team_id: { type: 'string', description: 'Figma numeric team ID to list projects.' },
        project_id: { type: 'string', description: 'Figma numeric project ID to list files.' },
        bypass_cache: { type: 'boolean', description: 'Skip shared read cache (default false).' },
      },
      additionalProperties: false,
    },
  },
];
