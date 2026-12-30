export const BRIDGE_CHANNEL_TOOLS = new Set([
  'list_channels',
  'join_channel',
]);

export const BRIDGE_READ_TOOLS = new Set([
  'get_document_info',
  'get_selection',
  'get_node_info',
  'get_nodes_info',
  'get_local_components',
  'get_styles',
  'scan_text_nodes',
  'export_node_as_image',
]);

export const BRIDGE_WRITE_TOOLS = new Set([
  'create_page',
  'create_component_instance',
  'clone_node',
  'create_frame',
  'create_rectangle',
  'create_text',
  'set_text_content',
  'set_multiple_text_contents',
  'set_fill_color',
  'set_stroke_color',
  'set_corner_radius',
  'move_node',
  'resize_node',
  'set_auto_layout',
  'delete_node',
]);

const CHANNEL_PROP = {
  type: 'string',
  description: 'Target Figma Bridge channel ID (from list_channels). Required for all write operations and strongly recommended for concurrent reads.',
};

const FRESH_PROP = {
  type: 'boolean',
  description: 'Set true to bypass the short-lived server read cache and query the Figma plugin directly.',
};

const PAGE_ID_PROP = {
  type: 'string',
  description: 'Optional Figma page node ID (from get_document_info.pages). Strongly recommended on shared read-only channels so reads do not depend on the host active tab.',
};

export const MCP_TOOLS = [
  {
    name: 'list_channels',
    description: 'List Figma Bridge channels visible to the current member (protected team channels plus your own personal channels).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'join_channel',
    description: 'Bind the current MCP session to a visible Figma Bridge channel for subsequent read calls (write calls still require explicit `channel`).',
    inputSchema: {
      type: 'object',
      properties: { channel: CHANNEL_PROP },
      required: ['channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_document_info',
    description: 'Get Figma document metadata: document name, all pages, and top-level frames on `pageId` (or current page). Cached briefly for high-concurrency team reads.',
    inputSchema: {
      type: 'object',
      properties: { channel: CHANNEL_PROP, pageId: PAGE_ID_PROP, fresh: FRESH_PROP },
      required: ['channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_selection',
    description: 'Get currently selected nodes in the connected Figma desktop client.',
    inputSchema: {
      type: 'object',
      properties: { channel: CHANNEL_PROP },
      required: ['channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_node_info',
    description: 'Get detailed design structure of a specific Figma node (Auto Layout, fills, strokes, typography, children).',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        depth: { type: 'number', description: 'Child traversal depth (1..6, default 3).' },
        channel: CHANNEL_PROP,
        fresh: FRESH_PROP,
      },
      required: ['nodeId', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_nodes_info',
    description: 'Batch get detailed design structure for multiple Figma node IDs.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeIds: { type: 'array', items: { type: 'string' }, maxItems: 50 },
        depth: { type: 'number' },
        channel: CHANNEL_PROP,
        fresh: FRESH_PROP,
      },
      required: ['nodeIds', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_local_components',
    description: 'List local components and component sets in the Figma file so AI can reuse existing design system components.',
    inputSchema: {
      type: 'object',
      properties: { channel: CHANNEL_PROP, fresh: FRESH_PROP },
      required: ['channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_styles',
    description: 'Extract local Design Tokens: paint/color styles, text styles, effect styles, and local Figma variables.',
    inputSchema: {
      type: 'object',
      properties: { channel: CHANNEL_PROP, fresh: FRESH_PROP },
      required: ['channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'scan_text_nodes',
    description: 'Scan and list text nodes inside a given container nodeId, pageId, or current page.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        pageId: PAGE_ID_PROP,
        channel: CHANNEL_PROP,
        fresh: FRESH_PROP,
      },
      required: ['channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'export_node_as_image',
    description: 'Export a Figma node as PNG, JPG, or SVG (base64) for visual verification or asset inspection.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        format: { type: 'string', enum: ['PNG', 'JPG', 'SVG'] },
        scale: { type: 'number', description: 'Export scale (default 1, max 3).' },
        channel: CHANNEL_PROP,
        fresh: FRESH_PROP,
      },
      required: ['nodeId', 'channel'],
      additionalProperties: false,
    },
  },
  // ── Write tools (all require explicit `channel`, routed serially to the channel primary plugin) ──
  {
    name: 'create_page',
    description: 'Create a new top-level Page in the connected Figma document. Leave `switchToPage` false on shared files to avoid changing the host active tab.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Optional name for the new Figma page.' },
        switchToPage: { type: 'boolean', description: 'Set true to switch the connected Figma client to the newly created page (default false).' },
        channel: CHANNEL_PROP,
      },
      required: ['channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_component_instance',
    description: 'Create an instance of an existing local or library component by componentId or componentKey.',
    inputSchema: {
      type: 'object',
      properties: {
        componentId: { type: 'string' },
        componentKey: { type: 'string' },
        parentId: { type: 'string' },
        pageId: PAGE_ID_PROP,
        x: { type: 'number' },
        y: { type: 'number' },
        name: { type: 'string' },
        channel: CHANNEL_PROP,
      },
      required: ['channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'clone_node',
    description: 'Clone an existing node (frame, card, section, or instance) to reuse layouts accurately.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        parentId: { type: 'string' },
        pageId: PAGE_ID_PROP,
        x: { type: 'number' },
        y: { type: 'number' },
        name: { type: 'string' },
        channel: CHANNEL_PROP,
      },
      required: ['nodeId', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_frame',
    description: 'Create a new Frame in Figma with optional Auto Layout, fills, corner radius, and padding.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        parentId: { type: 'string' },
        pageId: PAGE_ID_PROP,
        fillColor: { type: 'object', properties: { r: { type: 'number' }, g: { type: 'number' }, b: { type: 'number' }, a: { type: 'number' }, hex: { type: 'string' } }, additionalProperties: false },
        cornerRadius: { type: 'number' },
        layoutMode: { type: 'string', enum: ['NONE', 'HORIZONTAL', 'VERTICAL'] },
        itemSpacing: { type: 'number' },
        paddingTop: { type: 'number' },
        paddingRight: { type: 'number' },
        paddingBottom: { type: 'number' },
        paddingLeft: { type: 'number' },
        channel: CHANNEL_PROP,
      },
      required: ['channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_rectangle',
    description: 'Create a rectangle node in Figma.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        parentId: { type: 'string' },
        pageId: PAGE_ID_PROP,
        fillColor: { type: 'object', properties: { r: { type: 'number' }, g: { type: 'number' }, b: { type: 'number' }, a: { type: 'number' }, hex: { type: 'string' } }, additionalProperties: false },
        cornerRadius: { type: 'number' },
        channel: CHANNEL_PROP,
      },
      required: ['channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_text',
    description: 'Create a text node in Figma with automatic font loading.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        fontSize: { type: 'number' },
        fontWeight: { type: 'number' },
        fontFamily: { type: 'string' },
        fontColor: { type: 'object', properties: { r: { type: 'number' }, g: { type: 'number' }, b: { type: 'number' }, a: { type: 'number' }, hex: { type: 'string' } }, additionalProperties: false },
        name: { type: 'string' },
        parentId: { type: 'string' },
        pageId: PAGE_ID_PROP,
        channel: CHANNEL_PROP,
      },
      required: ['text', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_text_content',
    description: 'Update the text content of an existing Figma text node.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        text: { type: 'string' },
        channel: CHANNEL_PROP,
      },
      required: ['nodeId', 'text', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_multiple_text_contents',
    description: 'Batch update multiple Figma text nodes in one serialized call.',
    inputSchema: {
      type: 'object',
      properties: {
        updates: {
          type: 'array',
          maxItems: 100,
          items: {
            type: 'object',
            properties: { nodeId: { type: 'string' }, text: { type: 'string' } },
            required: ['nodeId', 'text'],
            additionalProperties: false,
          },
        },
        channel: CHANNEL_PROP,
      },
      required: ['updates', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_fill_color',
    description: 'Set solid fill color (RGBA 0..1 or hex) on a Figma node.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        r: { type: 'number' },
        g: { type: 'number' },
        b: { type: 'number' },
        a: { type: 'number' },
        hex: { type: 'string' },
        channel: CHANNEL_PROP,
      },
      required: ['nodeId', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_stroke_color',
    description: 'Set stroke color and stroke weight on a Figma node.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        r: { type: 'number' },
        g: { type: 'number' },
        b: { type: 'number' },
        a: { type: 'number' },
        hex: { type: 'string' },
        strokeWeight: { type: 'number' },
        channel: CHANNEL_PROP,
      },
      required: ['nodeId', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_corner_radius',
    description: 'Set corner radius on a Figma node.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        radius: { type: 'number' },
        channel: CHANNEL_PROP,
      },
      required: ['nodeId', 'radius', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'move_node',
    description: 'Move a Figma node to (x, y) and optionally reparent it into parentId.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        parentId: { type: 'string' },
        channel: CHANNEL_PROP,
      },
      required: ['nodeId', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'resize_node',
    description: 'Resize a Figma node to (width, height).',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        width: { type: 'number' },
        height: { type: 'number' },
        channel: CHANNEL_PROP,
      },
      required: ['nodeId', 'width', 'height', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_auto_layout',
    description: 'Configure Auto Layout properties on a Figma frame.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        layoutMode: { type: 'string', enum: ['NONE', 'HORIZONTAL', 'VERTICAL'] },
        itemSpacing: { type: 'number' },
        paddingTop: { type: 'number' },
        paddingRight: { type: 'number' },
        paddingBottom: { type: 'number' },
        paddingLeft: { type: 'number' },
        primaryAxisAlignItems: { type: 'string', enum: ['MIN', 'CENTER', 'MAX', 'SPACE_BETWEEN'] },
        counterAxisAlignItems: { type: 'string', enum: ['MIN', 'CENTER', 'MAX', 'BASELINE'] },
        channel: CHANNEL_PROP,
      },
      required: ['nodeId', 'layoutMode', 'channel'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_node',
    description: 'Delete a node from the Figma document.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        channel: CHANNEL_PROP,
      },
      required: ['nodeId', 'channel'],
      additionalProperties: false,
    },
  },
];
