import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { main } from '../cli.mjs';
import { loadConfig } from '../lib/config.mjs';
import { estimateTextHeight } from '../lib/text-height.mjs';
import { callTool, listTools, toolDefinition } from '../lib/tools.mjs';
import { applyOperation, getBoardGeometry, getBoardSnapshot } from '../lib/workspace.mjs';
import { closeAppServer, listen } from '../server.mjs';

async function fixture(t, { withServer = false } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tinka-tools-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'local', 'config.json');
  const boardsDir = path.join(dir, 'boards');
  await main(['init', '--config', configPath, '--boards', boardsDir, '--label', 'Tools fixture']);
  const config = await loadConfig(configPath);
  await applyOperation(config, { type: 'createBoard', id: 'ideas', title: 'Ideas' });
  const server = withServer ? await listen(config, { port: 0, persist: true }) : null;
  if (server) t.after(() => closeAppServer(server));
  const base = server ? `http://127.0.0.1:${server.address().port}` : null;
  return { dir, configPath, config, server, base };
}

const byId = (snapshot, id) => snapshot.decorations.find(entry => entry.id === id);

test('estimateTextHeight scales cleanly with markdown, wrapping, headings, font size, and padding', () => {
  const single = estimateTextHeight({ text: 'Short label', width: 360 });
  assert.ok(single >= 48 && single <= 80, `unexpected single-line height ${single}`);

  const multi = estimateTextHeight({
    text: '# Heading\n## Subheading\n- [ ] First task item\n- [x] Second task item\n\nClosing note',
    width: 360,
  });
  assert.ok(multi > single * 2.5, `expected multi-line height > 2.5x single (${multi} vs ${single})`);

  const narrow = estimateTextHeight({
    text: 'This is a long sentence with plenty of words so that narrower widths require more wrapped lines.',
    width: 180,
  });
  const wide = estimateTextHeight({
    text: 'This is a long sentence with plenty of words so that narrower widths require more wrapped lines.',
    width: 600,
  });
  assert.ok(narrow > wide, `narrow (${narrow}) should exceed wide (${wide})`);

  const small = estimateTextHeight({ text: 'Sample\nSecond line', width: 300, textSize: 'small', textPadding: 4 });
  const large = estimateTextHeight({ text: 'Sample\nSecond line', width: 300, textSize: 'large', textPadding: 24 });
  assert.ok(large > small * 1.5, `large (${large}) should exceed small (${small})`);

  const mono = estimateTextHeight({ text: 'mmmmmmmmmmmmmmmmmmmmmmmm', width: 220, textFace: 'mono' });
  const sans = estimateTextHeight({ text: 'mmmmmmmmmmmmmmmmmmmmmmmm', width: 220, textFace: 'sans' });
  assert.ok(mono >= sans, `mono (${mono}) should be >= sans (${sans})`);

  const clamped = estimateTextHeight({ text: 'Line\n'.repeat(2000), width: 100, textSize: 144 });
  assert.equal(clamped, 100000);
});

test('first-class Tinka tools create valid defaults, attachments, containers, and undo receipts', async t => {
  const { config } = await fixture(t);

  // text.create defaults width 360, color palette:neutral, textSizing auto, estimated height
  const textRes = await callTool(config, 'text.create', {
    boardId: 'ideas',
    id: 'outline',
    text: '## Outline\n- [ ] Sketch flow\n- [x] Check sizing\n\nReady to review.',
    x: 40,
    y: 60,
  });
  assert.ok(textRes.history);
  assert.equal(textRes.linkPath, '/boards/ideas/');

  // text.create keeps textSizing "auto" even when height is passed unless "fixed" is given
  await callTool(config, 'text.create', {
    boardId: 'ideas',
    id: 'explicit-auto',
    text: 'Keep auto',
    x: 40,
    y: 300,
    height: 75,
  });
  await callTool(config, 'text.create', {
    boardId: 'ideas',
    id: 'explicit-fixed',
    text: 'Fixed block',
    x: 40,
    y: 400,
    width: 280,
    height: 90,
    textSizing: 'fixed',
    textSize: 18,
    textAlign: 'center',
    textFace: 'mono',
    textFill: 'paper',
    textBorder: { style: 'dashed', color: 'palette:blue' },
    textPadding: 16,
    color: 'palette:blue',
  });

  // sticky.create defaults gold 220x200 rectangle
  await callTool(config, 'sticky.create', {
    boardId: 'ideas',
    id: 'sticky-1',
    text: 'Watch narrow viewports',
    x: 440,
    y: 60,
  });

  // shape.create defaults rounded 240x130 sage, and matches UI sizes for all 4 shapes
  await callTool(config, 'shape.create', { boardId: 'ideas', id: 'shape-default', x: 700, y: 60 });
  await callTool(config, 'shape.create', { boardId: 'ideas', id: 'shape-diamond', shape: 'diamond', text: 'Ship?', x: 700, y: 240 });
  await callTool(config, 'shape.create', { boardId: 'ideas', id: 'shape-ellipse', shape: 'ellipse', text: 'Start', x: 700, y: 460 });
  await callTool(config, 'shape.create', { boardId: 'ideas', id: 'shape-rect', shape: 'rectangle', text: 'Box', x: 700, y: 620 });

  // region.create defaults 420x280 sage with no shape/container
  await callTool(config, 'region.create', { boardId: 'ideas', id: 'section-1', text: 'Phase 1', x: 20, y: 20 });

  // sticker.create supports emoji (preferred) and trimmed text alias
  await callTool(config, 'sticker.create', { boardId: 'ideas', id: 'rocket', emoji: '🚀', x: 980, y: 60 });
  await callTool(config, 'sticker.create', { boardId: 'ideas', id: 'target', text: ' 🎯 ', emoji: '⭐', x: 980, y: 200, size: 140, rotation: -15, color: 'palette:amber' });
  await callTool(config, 'sticker.create', { boardId: 'ideas', id: 'alias', text: ' 🔥 ', x: 980, y: 380 });

  // Item placement for attached arrow test
  const itemRes = await callTool(config, 'item.create', {
    boardId: 'ideas',
    item: { title: 'Target card' },
    placement: { x: 1120, y: 120, width: 200, height: 100 },
  });
  const placementId = itemRes.result.placementIds[0];

  // arrow.create with attached endpoints (no x/y/width/height required) and with plain coords
  await callTool(config, 'arrow.create', {
    boardId: 'ideas',
    id: 'arrow-attached',
    from: { decorationId: 'shape-diamond', side: 'right' },
    to: { placementId, side: 'left', fallback: { x: 1120, y: 170 } },
    text: 'Yes',
  });
  await callTool(config, 'arrow.create', {
    boardId: 'ideas',
    id: 'arrow-flat',
    from: { x: 100, y: 500 },
    to: { x: 400, y: 500 },
    route: 'straight',
    startArrow: true,
    endArrow: false,
    dashed: true,
    thickness: 4,
    bend: 20,
    color: '#2b4e82',
  });

  // container.create with initialText: true, empty false, and existing children + containerId child
  const emptyContainerRes = await callTool(config, 'container.create', {
    boardId: 'ideas',
    id: 'box-init',
    text: 'Checklist',
    x: 40,
    y: 720,
    initialText: true,
  });
  assert.ok(emptyContainerRes.result.initialTextId);

  await callTool(config, 'container.create', {
    boardId: 'ideas',
    id: 'box-no-init',
    x: 40,
    y: 900,
    initialText: false,
  });

  await callTool(config, 'container.create', {
    boardId: 'ideas',
    id: 'box-grid',
    text: 'Grouped',
    x: 360,
    y: 720,
    layout: 'grid',
    columns: 2,
    padding: 20,
    gap: 10,
    children: ['sticky-1', { placementId }],
  });
  await callTool(config, 'sticky.create', {
    boardId: 'ideas',
    id: 'in-container',
    text: 'Appended',
    x: 0,
    y: 0,
    containerId: 'box-grid',
  });

  const snap = await getBoardSnapshot(config, 'ideas');

  const outline = byId(snap, 'outline');
  assert.equal(outline.type, 'text');
  assert.equal(outline.width, 360);
  assert.equal(outline.color, 'palette:neutral');
  assert.equal(outline.textSizing, 'auto');
  assert.ok(outline.height > 100);

  assert.equal(byId(snap, 'explicit-auto').textSizing, 'auto');
  assert.equal(byId(snap, 'explicit-auto').height, 75);

  const fixed = byId(snap, 'explicit-fixed');
  assert.equal(fixed.textSizing, 'fixed');
  assert.equal(fixed.textFace, 'mono');
  assert.equal(fixed.textFill, 'paper');
  assert.deepEqual(fixed.textBorder, { style: 'dashed', color: 'palette:blue' });
  assert.equal(fixed.textPadding, 16);

  const sticky = byId(snap, 'sticky-1');
  assert.equal(sticky.type, 'region');
  assert.equal(sticky.shape, 'rectangle');
  assert.equal(sticky.color, 'palette:gold');
  assert.equal(sticky.width, 220);
  assert.equal(sticky.height, 200);

  assert.deepEqual([byId(snap, 'shape-default').shape, byId(snap, 'shape-default').width, byId(snap, 'shape-default').height, byId(snap, 'shape-default').color], ['rounded', 240, 130, 'palette:sage']);
  assert.deepEqual([byId(snap, 'shape-diamond').width, byId(snap, 'shape-diamond').height], [240, 180]);
  assert.deepEqual([byId(snap, 'shape-ellipse').width, byId(snap, 'shape-ellipse').height], [240, 130]);
  assert.deepEqual([byId(snap, 'shape-rect').width, byId(snap, 'shape-rect').height, byId(snap, 'shape-rect').color], [220, 200, 'palette:sage']);

  const region = byId(snap, 'section-1');
  assert.equal(region.type, 'region');
  assert.equal(region.shape, undefined);
  assert.equal(region.container, undefined);
  assert.deepEqual([region.width, region.height, region.color], [420, 280, 'palette:sage']);

  const rocket = byId(snap, 'rocket');
  assert.equal(rocket.type, 'text');
  assert.equal(rocket.sticker, true);
  assert.equal(rocket.text, '🚀');
  assert.equal(rocket.textSizing, undefined);
  assert.deepEqual([rocket.width, rocket.height, rocket.color], [112, 112, 'palette:neutral']);

  assert.equal(byId(snap, 'target').text, '⭐');
  assert.equal(byId(snap, 'target').width, 140);
  assert.equal(byId(snap, 'target').height, 140);
  assert.equal(byId(snap, 'target').rotation, -15);
  assert.equal(byId(snap, 'alias').text, '🔥');

  const arrowAttached = byId(snap, 'arrow-attached');
  assert.equal(arrowAttached.type, 'line');
  assert.equal(arrowAttached.route, 'curved');
  assert.equal(arrowAttached.endArrow, true);
  assert.equal(arrowAttached.startArrow, false);
  assert.equal(arrowAttached.color, 'palette:sage');
  assert.equal(arrowAttached.text, 'Yes');
  assert.equal(arrowAttached.x, 940);
  assert.equal(arrowAttached.y, 170);
  assert.equal(arrowAttached.width, 180);
  assert.equal(arrowAttached.height, 160);

  const arrowFlat = byId(snap, 'arrow-flat');
  assert.equal(arrowFlat.x, 100);
  assert.equal(arrowFlat.y, 500);
  assert.equal(arrowFlat.width, 300);
  assert.equal(arrowFlat.height, 1);
  assert.equal(arrowFlat.route, 'straight');
  assert.equal(arrowFlat.startArrow, true);
  assert.equal(arrowFlat.endArrow, false);
  assert.equal(arrowFlat.dashed, true);
  assert.equal(arrowFlat.thickness, 4);
  assert.equal(arrowFlat.bend, 20);

  const geometry = await getBoardGeometry(config, 'ideas');
  const resolvedArrow = geometry.decorations.find(entry => entry.id === 'arrow-attached');
  assert.equal(resolvedArrow.detached, false);
  assert.deepEqual([resolvedArrow.from.x, resolvedArrow.from.y], [940, 330]);
  // Placement moved inside box-grid after arrow-attached was created; attached endpoint follows live placement
  const gridPlacement = snap.placements.find(p => p.id === placementId);
  assert.deepEqual([resolvedArrow.to.x, resolvedArrow.to.y], [gridPlacement.x, gridPlacement.y + gridPlacement.height / 2]);

  const boxInit = byId(snap, 'box-init');
  assert.equal(boxInit.color, '#dbe5d3');
  assert.deepEqual(boxInit.container.children, [emptyContainerRes.result.initialTextId]);

  const boxNoInit = byId(snap, 'box-no-init');
  assert.deepEqual(boxNoInit.container, { layout: 'vertical', children: [] });
  assert.equal(boxNoInit.width, 144);
  assert.equal(boxNoInit.height, 64);

  const boxGrid = byId(snap, 'box-grid');
  assert.equal(boxGrid.container.children.length, 3);
  assert.ok(boxGrid.width > 400 && boxGrid.height > 400);

  // Validation errors reject atomically without mutating board
  const beforeRev = snap.revision;
  await assert.rejects(callTool(config, 'sticker.create', { boardId: 'ideas', x: 0, y: 0 }), { status: 400 });
  await assert.rejects(callTool(config, 'sticker.create', { boardId: 'ideas', emoji: 'not-emoji', x: 0, y: 0 }), { status: 400 });
  await assert.rejects(callTool(config, 'arrow.create', { boardId: 'ideas', from: { decorationId: 'missing', side: 'left' }, to: { x: 0, y: 0 } }), { status: 400 });
  await assert.rejects(callTool(config, 'container.create', { boardId: 'ideas', x: 0, y: 0, children: ['rocket'], initialText: true }), { status: 400 });
  assert.equal((await getBoardSnapshot(config, 'ideas')).revision, beforeRev);

  // Undo works on created tool decoration
  const undone = await applyOperation(config, { type: 'restoreMovement', history: textRes.history });
  assert.equal(byId(await getBoardSnapshot(config, 'ideas'), 'outline'), undefined);
  await applyOperation(config, { type: 'restoreMovement', history: undone.history });
  assert.ok(byId(await getBoardSnapshot(config, 'ideas'), 'outline'));
});

test('decoration.create accepts optional width/height/color/text and preserves explicit-height fixed text behavior', async t => {
  const { config } = await fixture(t);

  // Text omitting height & textSizing -> defaults textSizing: "auto" + estimated height + width 360 + palette:neutral
  await callTool(config, 'decoration.create', {
    boardId: 'ideas',
    decoration: { id: 'auto-text', type: 'text', x: 10, y: 20, text: 'Line 1\nLine 2\nLine 3' },
  });
  // Text with explicit height and omitted textSizing -> keeps textSizing undefined (legacy compatibility)
  await callTool(config, 'decoration.create', {
    boardId: 'ideas',
    decoration: { id: 'legacy-text', type: 'text', x: 10, y: 200, height: 60, text: 'Explicit height' },
  });
  // Sticky via decoration.create omitting width, height, color
  await callTool(config, 'decoration.create', {
    boardId: 'ideas',
    decoration: { id: 'forgiving-sticky', type: 'region', shape: 'rectangle', x: 400, y: 20, text: 'Sticky' },
  });
  // Line with from/to omitting x, y, width, height, color, text
  await callTool(config, 'decoration.create', {
    boardId: 'ideas',
    decoration: { id: 'forgiving-line', type: 'line', from: { decorationId: 'forgiving-sticky', side: 'right' }, to: { x: 800, y: 200 }, endArrow: true },
  });
  // Region omitting width, height, color, text
  await callTool(config, 'decoration.create', {
    boardId: 'ideas',
    decoration: { id: 'forgiving-region', type: 'region', x: 0, y: 400 },
  });

  const snap = await getBoardSnapshot(config, 'ideas');
  const autoText = byId(snap, 'auto-text');
  assert.equal(autoText.width, 360);
  assert.equal(autoText.color, 'palette:neutral');
  assert.equal(autoText.textSizing, 'auto');
  assert.ok(autoText.height > 80);

  const legacyText = byId(snap, 'legacy-text');
  assert.equal(legacyText.width, 360);
  assert.equal(legacyText.height, 60);
  assert.equal('textSizing' in legacyText, false);

  const sticky = byId(snap, 'forgiving-sticky');
  assert.deepEqual([sticky.width, sticky.height, sticky.color], [220, 200, 'palette:gold']);

  const line = byId(snap, 'forgiving-line');
  assert.deepEqual([line.x, line.y, line.width, line.height, line.color, line.text], [620, 120, 180, 80, 'palette:sage', '']);

  const region = byId(snap, 'forgiving-region');
  assert.deepEqual([region.width, region.height, region.color, region.text], [420, 280, 'palette:sage', '']);
});

test('CLI usage, tools list/describe/call, HTTP /api/tools, and catalog examples work end-to-end', async t => {
  const { configPath, config, base } = await fixture(t, { withServer: true });

  // CLI usage highlights basic Tinka tools alongside board.create and item.create
  await assert.rejects(main([]), error => {
    for (const toolName of ['board.create', 'item.create', 'text.create', 'sticky.create', 'arrow.create', 'sticker.create', 'shape.create', 'region.create', 'container.create']) {
      assert.match(error.message, new RegExp(toolName.replace('.', '\\.')));
    }
    return true;
  });

  // tools list, tools list --summary, tools list --json, tools list --summary --json
  const full = JSON.parse(await main(['tools', 'list']));
  const fullJson = JSON.parse(await main(['tools', 'list', '--json']));
  assert.deepEqual(fullJson, full);
  const summary = JSON.parse(await main(['tools', 'list', '--summary']));
  const summaryJson = JSON.parse(await main(['tools', 'list', '--summary', '--json']));
  assert.deepEqual(summaryJson, summary);

  const names = summary.tools.map(tool => tool.name);
  for (const name of ['text.create', 'sticky.create', 'arrow.create', 'sticker.create', 'shape.create', 'region.create', 'container.create']) {
    assert.ok(names.includes(name), `missing ${name} in tools list`);
    const described = JSON.parse(await main(['tools', 'describe', name]));
    assert.equal(described.name, name);
    assert.ok(Array.isArray(described.examples) && described.examples.length >= 1, `${name} should provide examples`);
  }
  const decoCreate = toolDefinition('decoration.create');
  assert.ok(decoCreate.examples.some(ex => ex.decoration.type === 'text'));
  assert.ok(decoCreate.examples.some(ex => ex.decoration.type === 'region' && ex.decoration.shape === 'rectangle'));

  // CLI tools call
  const cliCreated = JSON.parse(await main([
    'tools', 'call', 'text.create', '--config', configPath,
    '--json', JSON.stringify({ boardId: 'ideas', id: 'cli-note', text: '# From CLI\n- [ ] Works', x: 20, y: 30 }),
  ]));
  assert.equal(cliCreated.result.decorationId, 'cli-note');

  // HTTP GET /api/tools and POST /api/tools/call
  const catalogRes = await fetch(`${base}/api/tools`);
  assert.equal(catalogRes.status, 200);
  const catalog = await catalogRes.json();
  assert.deepEqual(catalog, listTools());

  const httpRes = await fetch(`${base}/api/tools/call`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tinka-workspace': config.workspaceId },
    body: JSON.stringify({
      name: 'sticky.create',
      arguments: { boardId: 'ideas', id: 'http-sticky', text: 'From HTTP', x: 420, y: 30 },
    }),
  });
  assert.equal(httpRes.status, 200);
  const httpBody = await httpRes.json();
  assert.equal(httpBody.result.decorationId, 'http-sticky');
  assert.equal(httpBody.link, `${base}/boards/ideas/`);

  const arrowHttpRes = await fetch(`${base}/api/tools/call`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tinka-workspace': config.workspaceId },
    body: JSON.stringify({
      name: 'arrow.create',
      arguments: {
        boardId: 'ideas',
        id: 'http-arrow',
        from: { decorationId: 'cli-note', side: 'right' },
        to: { decorationId: 'http-sticky', side: 'left' },
      },
    }),
  });
  assert.equal(arrowHttpRes.status, 200);
  const snap = await getBoardSnapshot(config, 'ideas');
  assert.equal(byId(snap, 'http-arrow').x, 380);
  assert.equal(byId(snap, 'http-arrow').width, 40);

  // Every example in tools.json for the new tools and decoration.create executes cleanly
  await callTool(config, 'board.create', { id: 'release-review', title: 'Release review' });
  await callTool(config, 'shape.create', { boardId: 'release-review', id: 'review-step', text: 'Review step', x: 0, y: 0 });
  const item = await callTool(config, 'item.create', { boardId: 'release-review', item: { title: 'Screenshot' }, placement: { x: 400, y: 0, width: 200, height: 150 } });
  const screenshotPlacement = item.result.placementIds[0];
  for (const toolName of ['text.create', 'sticky.create', 'arrow.create', 'sticker.create', 'shape.create', 'region.create', 'container.create', 'decoration.create']) {
    const def = toolDefinition(toolName);
    for (const [index, example] of def.examples.entries()) {
      const payload = structuredClone(example);
      const target = payload.decoration ?? payload;
      if (target.id) target.id = `${target.id}-${toolName.replace('.', '-')}-${index}`;
      if (target.to?.placementId === 'screenshot-placement') target.to.placementId = screenshotPlacement;
      const result = await callTool(config, toolName, payload);
      assert.ok(result.result.decorationId, `${toolName} example ${index} did not return decorationId`);
    }
  }
});
