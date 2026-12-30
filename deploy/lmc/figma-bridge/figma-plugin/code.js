figma.showUI(__html__, { width: 340, height: 460, themeColors: true });

function sendDocMeta() {
  figma.ui.postMessage({
    type: 'doc-meta',
    documentName: figma.root.name || 'Untitled Figma File',
    pages: figma.root.children.slice(0, 64).map((p) => ({ id: p.id, name: p.name })),
  });
}

sendDocMeta();

function parseColor(input) {
  if (!input) return null;
  if (typeof input === 'object' && input.hex) input = input.hex;
  if (typeof input === 'string') {
    const hex = input.replace(/^#/, '').trim();
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return { color: { r, g, b }, opacity: a };
    }
    return null;
  }
  const r = typeof input.r === 'number' ? input.r : 0;
  const g = typeof input.g === 'number' ? input.g : 0;
  const b = typeof input.b === 'number' ? input.b : 0;
  const a = typeof input.a === 'number' ? input.a : 1;
  return { color: { r, g, b }, opacity: a };
}

function serializeFills(fills) {
  if (!Array.isArray(fills)) return [];
  return fills
    .filter((f) => f && f.visible !== false)
    .map((f) => {
      if (f.type === 'SOLID' && f.color) {
        const toHex = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
        return {
          type: 'SOLID',
          hex: `#${toHex(f.color.r)}${toHex(f.color.g)}${toHex(f.color.b)}`,
          opacity: f.opacity ?? 1,
        };
      }
      return { type: f.type };
    });
}

function serializeNode(node, depth = 3) {
  if (!node) return null;
  const out = { id: node.id, name: node.name, type: node.type };
  if ('x' in node) out.x = Math.round(node.x * 100) / 100;
  if ('y' in node) out.y = Math.round(node.y * 100) / 100;
  if ('width' in node) out.width = Math.round(node.width * 100) / 100;
  if ('height' in node) out.height = Math.round(node.height * 100) / 100;
  if ('visible' in node) out.visible = node.visible;
  if ('opacity' in node && node.opacity !== 1) out.opacity = node.opacity;
  if ('cornerRadius' in node && typeof node.cornerRadius === 'number') out.cornerRadius = node.cornerRadius;
  if ('fills' in node && Array.isArray(node.fills)) {
    const fills = serializeFills(node.fills);
    if (fills.length) out.fills = fills;
  }
  if ('layoutMode' in node && node.layoutMode && node.layoutMode !== 'NONE') {
    out.layout = {
      mode: node.layoutMode,
      itemSpacing: node.itemSpacing,
      paddingTop: node.paddingTop,
      paddingRight: node.paddingRight,
      paddingBottom: node.paddingBottom,
      paddingLeft: node.paddingLeft,
    };
  }
  if (node.type === 'TEXT') {
    out.characters = node.characters;
    if (typeof node.fontSize === 'number') out.fontSize = node.fontSize;
    if (node.fontName && typeof node.fontName === 'object') out.fontName = node.fontName;
  }
  if ('children' in node && Array.isArray(node.children)) {
    out.childCount = node.children.length;
    if (depth > 0) out.children = node.children.slice(0, 60).map((c) => serializeNode(c, depth - 1));
  }
  return out;
}

async function resolvePage(pageId) {
  if (!pageId) return figma.currentPage;
  const page = await figma.getNodeByIdAsync(String(pageId));
  if (!page || page.type !== 'PAGE') {
    throw new Error(`Page not found: ${pageId}`);
  }
  if (typeof page.loadAsync === 'function') await page.loadAsync();
  return page;
}

async function findNode(nodeId) {
  const node = await figma.getNodeByIdAsync(String(nodeId));
  if (!node) throw new Error(`Node not found: ${nodeId}`);
  return node;
}

async function resolveParent(parentId, pageId) {
  if (parentId) {
    const node = await findNode(parentId);
    if (!('appendChild' in node)) throw new Error(`Node ${parentId} cannot contain children`);
    return node;
  }
  return resolvePage(pageId);
}

async function loadFontSafe(fontName) {
  const target = fontName && fontName.family ? fontName : { family: 'Inter', style: 'Regular' };
  try {
    await figma.loadFontAsync(target);
    return target;
  } catch {
    const fallback = { family: 'Inter', style: 'Regular' };
    await figma.loadFontAsync(fallback);
    return fallback;
  }
}

async function executeCommand(command, params = {}) {
  switch (command) {
    case 'get_document_info': {
      const page = await resolvePage(params.pageId);
      return {
        documentName: figma.root.name,
        targetPage: { id: page.id, name: page.name },
        pages: figma.root.children.map((p) => ({ id: p.id, name: p.name })),
        topLevelFrames: page.children.slice(0, 80).map((n) => serializeNode(n, 1)),
      };
    }
    case 'get_selection': {
      return {
        pageId: figma.currentPage.id,
        count: figma.currentPage.selection.length,
        selection: figma.currentPage.selection.map((n) => serializeNode(n, 3)),
      };
    }
    case 'get_node_info': {
      const node = await findNode(params.nodeId);
      const depth = Math.max(0, Math.min(6, Number(params.depth ?? 3)));
      return serializeNode(node, depth);
    }
    case 'get_nodes_info': {
      const ids = Array.isArray(params.nodeIds) ? params.nodeIds.slice(0, 50) : [];
      const depth = Math.max(0, Math.min(5, Number(params.depth ?? 2)));
      const out = [];
      for (const id of ids) {
        const n = await figma.getNodeByIdAsync(String(id));
        if (n) out.push(serializeNode(n, depth));
      }
      return { count: out.length, nodes: out };
    }
    case 'get_local_components': {
      await figma.loadAllPagesAsync();
      const comps = figma.root.findAllWithCriteria({ types: ['COMPONENT', 'COMPONENT_SET'] });
      return {
        count: comps.length,
        components: comps.slice(0, 200).map((c) => ({
          id: c.id,
          key: 'key' in c ? c.key : undefined,
          name: c.name,
          type: c.type,
          description: 'description' in c ? c.description : '',
        })),
      };
    }
    case 'get_styles': {
      const [paints, texts, effects] = await Promise.all([
        figma.getLocalPaintStylesAsync(),
        figma.getLocalTextStylesAsync(),
        figma.getLocalEffectStylesAsync(),
      ]);
      return {
        paintStyles: paints.map((s) => ({ id: s.id, name: s.name, paints: serializeFills(s.paints) })),
        textStyles: texts.map((s) => ({ id: s.id, name: s.name, fontName: s.fontName, fontSize: s.fontSize })),
        effectStyles: effects.map((s) => ({ id: s.id, name: s.name, effectCount: s.effects.length })),
      };
    }
    case 'scan_text_nodes': {
      const root = params.nodeId ? await findNode(params.nodeId) : await resolvePage(params.pageId);
      const textNodes = 'findAllWithCriteria' in root ? root.findAllWithCriteria({ types: ['TEXT'] }) : [];
      return {
        count: textNodes.length,
        nodes: textNodes.slice(0, 300).map((t) => ({
          id: t.id,
          name: t.name,
          characters: t.characters,
          fontSize: typeof t.fontSize === 'number' ? t.fontSize : null,
        })),
      };
    }
    case 'export_node_as_image': {
      const node = await findNode(params.nodeId);
      if (!('exportAsync' in node)) throw new Error('Node cannot be exported');
      const format = params.format === 'JPG' || params.format === 'SVG' ? params.format : 'PNG';
      const scale = Math.max(0.5, Math.min(3, Number(params.scale ?? 1)));
      const settings = format === 'SVG'
        ? { format: 'SVG' }
        : { format, constraint: { type: 'SCALE', value: scale } };
      const bytes = await node.exportAsync(settings);
      const imageData = figma.base64Encode(bytes);
      const mimeType = format === 'SVG' ? 'image/svg+xml' : format === 'JPG' ? 'image/jpeg' : 'image/png';
      return { nodeId: node.id, format, mimeType, byteLength: bytes.length, imageData };
    }
    case 'create_component_instance': {
      let comp = null;
      if (params.componentId) {
        const n = await findNode(params.componentId);
        if (n.type === 'COMPONENT') comp = n;
      } else if (params.componentKey) {
        comp = await figma.importComponentByKeyAsync(String(params.componentKey));
      }
      if (!comp) throw new Error('Component not found');
      const inst = comp.createInstance();
      const parent = await resolveParent(params.parentId, params.pageId);
      parent.appendChild(inst);
      if (typeof params.x === 'number') inst.x = params.x;
      if (typeof params.y === 'number') inst.y = params.y;
      if (params.name) inst.name = String(params.name);
      return serializeNode(inst, 1);
    }
    case 'clone_node': {
      const src = await findNode(params.nodeId);
      if (!('clone' in src)) throw new Error('Node cannot be cloned');
      const cloned = src.clone();
      const parent = params.parentId || params.pageId ? await resolveParent(params.parentId, params.pageId) : src.parent;
      if (parent && 'appendChild' in parent) parent.appendChild(cloned);
      if (typeof params.x === 'number') cloned.x = params.x;
      if (typeof params.y === 'number') cloned.y = params.y;
      if (params.name) cloned.name = String(params.name);
      return serializeNode(cloned, 1);
    }
    case 'create_page': {
      const page = figma.createPage();
      page.name = params.name ? String(params.name) : `Page ${figma.root.children.length}`;
      if (params.switchToPage === true) {
        await figma.setCurrentPageAsync(page);
      }
      sendDocMeta();
      return {
        id: page.id,
        name: page.name,
        type: page.type,
        isCurrent: figma.currentPage.id === page.id,
      };
    }
    case 'create_frame': {
      const frame = figma.createFrame();
      frame.name = params.name ? String(params.name) : 'Frame';
      frame.resize(Number(params.width ?? 360), Number(params.height ?? 240));
      if (typeof params.x === 'number') frame.x = params.x;
      if (typeof params.y === 'number') frame.y = params.y;
      const fill = parseColor(params.fillColor);
      if (fill) frame.fills = [{ type: 'SOLID', color: fill.color, opacity: fill.opacity }];
      if (typeof params.cornerRadius === 'number') frame.cornerRadius = params.cornerRadius;
      if (params.layoutMode && params.layoutMode !== 'NONE') {
        frame.layoutMode = params.layoutMode;
        if (typeof params.itemSpacing === 'number') frame.itemSpacing = params.itemSpacing;
        if (typeof params.paddingTop === 'number') frame.paddingTop = params.paddingTop;
        if (typeof params.paddingRight === 'number') frame.paddingRight = params.paddingRight;
        if (typeof params.paddingBottom === 'number') frame.paddingBottom = params.paddingBottom;
        if (typeof params.paddingLeft === 'number') frame.paddingLeft = params.paddingLeft;
      }
      const parent = await resolveParent(params.parentId, params.pageId);
      parent.appendChild(frame);
      return serializeNode(frame, 1);
    }
    case 'create_rectangle': {
      const rect = figma.createRectangle();
      rect.name = params.name ? String(params.name) : 'Rectangle';
      rect.resize(Number(params.width ?? 160), Number(params.height ?? 100));
      if (typeof params.x === 'number') rect.x = params.x;
      if (typeof params.y === 'number') rect.y = params.y;
      const fill = parseColor(params.fillColor);
      if (fill) rect.fills = [{ type: 'SOLID', color: fill.color, opacity: fill.opacity }];
      if (typeof params.cornerRadius === 'number') rect.cornerRadius = params.cornerRadius;
      const parent = await resolveParent(params.parentId, params.pageId);
      parent.appendChild(rect);
      return serializeNode(rect, 1);
    }
    case 'create_text': {
      const text = figma.createText();
      const style = Number(params.fontWeight ?? 400) >= 600 ? 'Semi Bold' : 'Regular';
      const font = await loadFontSafe({ family: params.fontFamily || 'Inter', style });
      text.fontName = font;
      text.characters = String(params.text ?? '');
      if (typeof params.fontSize === 'number') text.fontSize = params.fontSize;
      const fill = parseColor(params.fontColor);
      if (fill) text.fills = [{ type: 'SOLID', color: fill.color, opacity: fill.opacity }];
      if (typeof params.x === 'number') text.x = params.x;
      if (typeof params.y === 'number') text.y = params.y;
      if (params.name) text.name = String(params.name);
      const parent = await resolveParent(params.parentId, params.pageId);
      parent.appendChild(text);
      return serializeNode(text, 1);
    }
    case 'set_text_content': {
      const node = await findNode(params.nodeId);
      if (node.type !== 'TEXT') throw new Error('Target node is not TEXT');
      const fontName = node.fontName === figma.mixed ? node.getRangeFontName(0, 1) : node.fontName;
      await loadFontSafe(fontName);
      node.characters = String(params.text ?? '');
      return serializeNode(node, 0);
    }
    case 'set_multiple_text_contents': {
      const updates = Array.isArray(params.updates) ? params.updates.slice(0, 100) : [];
      const updated = [];
      for (const u of updates) {
        const node = await findNode(u.nodeId);
        if (node.type !== 'TEXT') continue;
        const fontName = node.fontName === figma.mixed ? node.getRangeFontName(0, 1) : node.fontName;
        await loadFontSafe(fontName);
        node.characters = String(u.text ?? '');
        updated.push(node.id);
      }
      return { updatedCount: updated.length, nodeIds: updated };
    }
    case 'set_fill_color': {
      const node = await findNode(params.nodeId);
      if (!('fills' in node)) throw new Error('Node does not support fills');
      const fill = parseColor(params);
      if (!fill) throw new Error('Invalid fill color');
      node.fills = [{ type: 'SOLID', color: fill.color, opacity: fill.opacity }];
      return serializeNode(node, 0);
    }
    case 'set_stroke_color': {
      const node = await findNode(params.nodeId);
      if (!('strokes' in node)) throw new Error('Node does not support strokes');
      const stroke = parseColor(params);
      if (!stroke) throw new Error('Invalid stroke color');
      node.strokes = [{ type: 'SOLID', color: stroke.color, opacity: stroke.opacity }];
      if (typeof params.strokeWeight === 'number' && 'strokeWeight' in node) node.strokeWeight = params.strokeWeight;
      return serializeNode(node, 0);
    }
    case 'set_corner_radius': {
      const node = await findNode(params.nodeId);
      if (!('cornerRadius' in node)) throw new Error('Node does not support cornerRadius');
      node.cornerRadius = Number(params.radius);
      return serializeNode(node, 0);
    }
    case 'move_node': {
      const node = await findNode(params.nodeId);
      if (params.parentId) {
        const parent = await resolveParent(params.parentId, null);
        parent.appendChild(node);
      }
      if (typeof params.x === 'number' && 'x' in node) node.x = params.x;
      if (typeof params.y === 'number' && 'y' in node) node.y = params.y;
      return serializeNode(node, 0);
    }
    case 'resize_node': {
      const node = await findNode(params.nodeId);
      if (!('resize' in node)) throw new Error('Node cannot be resized');
      node.resize(Number(params.width), Number(params.height));
      return serializeNode(node, 0);
    }
    case 'set_auto_layout': {
      const node = await findNode(params.nodeId);
      if (!('layoutMode' in node)) throw new Error('Node does not support Auto Layout');
      node.layoutMode = params.layoutMode;
      if (typeof params.itemSpacing === 'number') node.itemSpacing = params.itemSpacing;
      if (typeof params.paddingTop === 'number') node.paddingTop = params.paddingTop;
      if (typeof params.paddingRight === 'number') node.paddingRight = params.paddingRight;
      if (typeof params.paddingBottom === 'number') node.paddingBottom = params.paddingBottom;
      if (typeof params.paddingLeft === 'number') node.paddingLeft = params.paddingLeft;
      if (params.primaryAxisAlignItems) node.primaryAxisAlignItems = params.primaryAxisAlignItems;
      if (params.counterAxisAlignItems) node.counterAxisAlignItems = params.counterAxisAlignItems;
      return serializeNode(node, 0);
    }
    case 'delete_node': {
      const node = await findNode(params.nodeId);
      const id = node.id;
      node.remove();
      return { deleted: true, nodeId: id };
    }
    default:
      throw new Error(`Unsupported command: ${command}`);
  }
}

const WRITE_COMMANDS = new Set([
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

let writeQueue = Promise.resolve();

figma.ui.onmessage = async (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'request-meta') {
    sendDocMeta();
    return;
  }
  if (msg.type === 'command') {
    const { id, command, params } = msg;
    const run = () => executeCommand(command, params || {});
    let task;
    if (WRITE_COMMANDS.has(command)) {
      const next = writeQueue.then(run, run);
      writeQueue = next.catch(() => {});
      task = next;
    } else {
      task = run();
    }
    try {
      const result = await task;
      figma.ui.postMessage({ type: 'command-result', id, result });
    } catch (err) {
      figma.ui.postMessage({ type: 'command-result', id, error: err && err.message ? err.message : String(err) });
    }
  }
};
