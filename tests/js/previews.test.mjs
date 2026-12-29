import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

function loadPreviewsSandbox() {
  const noop = () => {};
  const ctx = {
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    WeakMap,
    Set,
    Uint8Array,
    Float32Array,
    Int32Array,
    JSON,
    requestAnimationFrame: noop,
    cancelAnimationFrame: noop,
    setTimeout,
    clearTimeout,
    performance: { now: () => 0 },
    $: () => null,
    $$: () => [],
    document: {
      hidden: false,
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener: noop,
    },
    window: {},
    addEventListener: noop,
    renderMacros: noop,
    renderPalettes: noop,
    connect: noop,
    HOST: '',
    previewRaf: 0,
    virtualsCache: {},
    devicesCache: {},
    layoutsCache: {},
    scenesCache: {},
    visFrames: {},
    visShapes: {},
    escHtml: (s) => String(s ?? ''),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const src = fs.readFileSync(path.join(rootDir, 'ledfx_control/previews.js'), 'utf8');
  vm.runInContext(src, ctx, { filename: 'ledfx_control/previews.js' });
  return ctx;
}

const prev = loadPreviewsSandbox();

describe('previews.js — mapVirtualFrameToDevicePixels', () => {
  it('maps a 1:1 span segment and respects inverted flag', () => {
    const vFrame = new Uint8Array([
      255, 0, 0,
      0, 255, 0,
      0, 0, 255,
      255, 255, 0,
    ]);
    const virt = {
      config: { mapping: 'span', rows: 1 },
      segments: [['tube-1', 0, 3, false]],
    };
    const out = prev.mapVirtualFrameToDevicePixels(virt, vFrame, [1, 4], 'tube-1', 4);
    assert.deepEqual(Array.from(out), Array.from(vFrame));

    const virtInv = {
      config: { mapping: 'span', rows: 1 },
      segments: [['tube-1', 0, 3, true]],
    };
    const outInv = prev.mapVirtualFrameToDevicePixels(virtInv, vFrame, [1, 4], 'tube-1', 4);
    assert.deepEqual(Array.from(outInv.slice(0, 3)), [255, 255, 0]);
    assert.deepEqual(Array.from(outInv.slice(9, 12)), [255, 0, 0]);
  });

  it('handles split-device copy mapping across reordered 4x9px tube bars', () => {
    // Two devices: tube-a has one 36px segment, tube-b has four 9px segments (36px total)
    const vFrame = new Uint8Array(36 * 3);
    for (let i = 0; i < 36; i++) {
      vFrame[i * 3] = i * 7;
      vFrame[i * 3 + 1] = 10;
      vFrame[i * 3 + 2] = 20;
    }
    const virt = {
      config: { mapping: 'copy', rows: 1 },
      segments: [
        ['tube-a', 0, 35, false],
        ['tube-b', 27, 35, false],
        ['tube-b', 18, 26, false],
        ['tube-b', 9, 17, false],
        ['tube-b', 0, 8, false],
      ],
    };
    const outB = prev.mapVirtualFrameToDevicePixels(virt, vFrame, [1, 36], 'tube-b', 36);
    // First segment of tube-b maps virtual pixels 0..8 onto physical indices 27..35
    assert.equal(outB[27 * 3], 0);
    assert.equal(outB[35 * 3], 8 * 7);
    // Last segment of tube-b maps virtual pixels 27..35 onto physical indices 0..8
    assert.equal(outB[0], 27 * 7);
    assert.equal(outB[8 * 3], 35 * 7);
  });

  it('returns null when device is not present in virtual segments', () => {
    const virt = { config: { mapping: 'span', rows: 1 }, segments: [['tube-a', 0, 3, false]] };
    assert.equal(prev.mapVirtualFrameToDevicePixels(virt, new Uint8Array(12), [1, 4], 'tube-z', 4), null);
  });
});

describe('previews.js — Tube Optics Diffuser & Gamma LUT', () => {
  it('computes linear LUT at gamma=1.0 and perceptual lift at gamma=2.2', () => {
    const lin = prev.getTubeOpticsGammaLut(1.0);
    assert.equal(lin[0], 0);
    assert.equal(lin[512], 128);
    assert.equal(lin[1024], 255);

    const g22 = prev.getTubeOpticsGammaLut(2.2);
    assert.equal(g22[0], 0);
    assert.ok(g22[512] > 180 && g22[512] < 195, `Expected perceptual mid ~186, got ${g22[512]}`);
    assert.equal(g22[1024], 255);
  });

  it('is an exact identity when wrap=0, blur=0, gamma=1.0', () => {
    const px = new Uint8Array(36 * 3);
    px[0] = 200; px[1] = 100; px[2] = 50;
    px[12 * 3] = 255;
    const out = prev.applyTubeOptics(px, 36, 4, 9, new Uint8Array(36 * 3), {
      wrap: 0, blur: 0, gamma: 1.0,
    });
    assert.equal(out[0], 200);
    assert.equal(out[1], 100);
    assert.equal(out[2], 50);
    assert.equal(out[12 * 3], 255);
    assert.equal(out[3], 0);
  });

  it('bleeds light across adjacent sides with wrap>0 and along rings with blur>0 while keeping black=0', () => {
    const allBlack = new Uint8Array(36 * 3);
    const outBlack = prev.applyTubeOptics(allBlack, 36, 4, 9, new Uint8Array(36 * 3), {
      wrap: 60, blur: 60, gamma: 2.2,
    });
    assert.ok(outBlack.every((v) => v === 0), 'All-black tube must stay completely black');

    // Light single LED on side 0, ring 4 (middle of tube)
    const px = new Uint8Array(36 * 3);
    px[(0 * 9 + 4) * 3] = 255;
    const out = prev.applyTubeOptics(px, 36, 4, 9, new Uint8Array(36 * 3), {
      wrap: 50, blur: 55, gamma: 2.2,
    });
    const selfR = out[(0 * 9 + 4) * 3];
    const adjSideR = out[(1 * 9 + 4) * 3];
    const oppSideR = out[(2 * 9 + 4) * 3];
    const adjRingR = out[(0 * 9 + 5) * 3];
    assert.ok(selfR > adjSideR && adjSideR > oppSideR && oppSideR > 0,
      `Expected self(${selfR}) > adjSide(${adjSideR}) > oppSide(${oppSideR}) > 0`);
    assert.ok(adjRingR > 0 && adjRingR < selfR,
      `Expected longitudinal blur neighbor(${adjRingR}) between 0 and self(${selfR})`);
  });
});

describe('previews.js — Wave 3 modular layout, DMX spotlight, pixel resolution & deck HTML helpers', () => {
  it('computes normalized grid cells and appends unplaced tubes below placed rows', () => {
    const devs = [
      ['tube-1', { config: { name: 'Tube 1', pixel_count: 36 }, online: true }],
      ['tube-2', { config: { name: 'Tube 2', pixel_count: 36 }, online: true }],
      ['tube-3', { config: { name: 'Tube 3', pixel_count: 36 }, online: true }],
    ];
    const deckLayout = {
      grid_cells: {
        '2,3': { deviceId: 'tube-1', dir: 'H+', flipX: '1' },
        '2,4': { deviceId: 'tube-2', dir: 'V+' },
      },
    };
    const cells = prev.computeTubeLayoutCells(devs, deckLayout, 640, 200);
    assert.equal(cells.length, 3);
    const byId = Object.fromEntries(cells.map((c) => [c.id, c]));
    assert.equal(byId['tube-1'].r, 0);
    assert.equal(byId['tube-1'].c, 0);
    assert.equal(byId['tube-1'].flipX, true);
    assert.equal(byId['tube-1'].dir.horiz, true);
    assert.equal(byId['tube-2'].r, 0);
    assert.equal(byId['tube-2'].c, 1);
    assert.equal(byId['tube-3'].r, 1);
    assert.equal(byId['tube-3'].c, 0);
    assert.ok(byId['tube-2'].sx > byId['tube-1'].sx);
    assert.ok(byId['tube-3'].sy > byId['tube-1'].sy);
  });

  it('renders DMX spotlight fallback and returns false for non-DMX or >32px virtuals', () => {
    const calls = [];
    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      font: '',
      textAlign: '',
      textBaseline: '',
      beginPath: () => calls.push('beginPath'),
      arc: (...args) => calls.push(['arc', ...args]),
      fill: () => calls.push('fill'),
      stroke: () => calls.push('stroke'),
      fillText: (...args) => calls.push(['fillText', ...args]),
    };
    const meta = { textContent: '' };
    prev.virtualsCache['dmx-pars'] = {
      active: true,
      config: { name: 'Front PARs' },
      segments: [['dmx-1', 0, 3, false]],
    };
    prev.virtualsCache['tube-big'] = {
      active: true,
      config: { name: 'Big Tubes' },
      segments: [['tube-1', 0, 71, false]],
    };
    prev.virtualFrames = {};
    prev.virtualFrameAt = {};

    const renderedBig = prev.renderDmxSpotlightCanvas(
      mockCtx, 400, 140, { virtuals: { 'tube-big': {} } }, null, null, meta
    );
    assert.equal(renderedBig, false);

    const synth = { 'dmx-pars': new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]) };
    const renderedDmx = prev.renderDmxSpotlightCanvas(
      mockCtx, 400, 140, { virtuals: { 'dmx-pars': {} } }, null, synth, meta
    );
    assert.equal(renderedDmx, true);
    assert.equal(meta.textContent, '1 DMX group · live');
    assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'fillText' && c[1] === 'Front PARs'));
  });

  it('paints a tube cell in Grid mode without errors and draws label + start marker', () => {
    const texts = [];
    let rects = 0;
    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      font: '',
      textAlign: '',
      textBaseline: '',
      beginPath: () => {},
      roundRect: () => {},
      fill: () => {},
      stroke: () => {},
      fillRect: () => { rects++; },
      fillText: (txt) => { texts.push(txt); },
      save: () => {},
      restore: () => {},
      clip: () => {},
    };
    const cell = {
      id: 'tube-1',
      dev: { config: { name: 'Tube 01', pixel_count: 36 }, online: true },
      sx: 12, sy: 10, slotW: 120, slotH: 150,
      dir: { id: 'V+', horiz: false, inv: false },
      flipX: false, flipY: false,
    };
    const px = new Uint8Array(36 * 3).fill(180);
    prev.paintTubeDeviceCell(mockCtx, cell, px, { useOptics: false, opticsCfg: null, glowScale: 0 });
    assert.equal(rects, 37, '36 LEDs + 1 start-of-tube marker');
    assert.deepEqual(texts, ['Tube 01']);
  });

  it('unifies getTubeDevices() filtering and caching in core.js', () => {
    const noop = () => {};
    const coreCtx = {
      console,
      Object,
      Array,
      Set,
      Map,
      JSON,
      Date,
      Number,
      String,
      performance: { now: () => 100 },
      location: { protocol: 'file:', host: '', pathname: '' },
      localStorage: { getItem: () => null, setItem: noop },
      document: {
        hidden: false,
        getElementById: () => ({ value: '', addEventListener: noop }),
        querySelector: () => ({ addEventListener: noop, classList: { toggle: noop }, textContent: '' }),
        querySelectorAll: () => [],
        addEventListener: noop,
      },
      window: {},
      addEventListener: noop,
      setTimeout,
      clearTimeout,
    };
    coreCtx.window = coreCtx;
    vm.createContext(coreCtx);
    const coreSrc = fs.readFileSync(path.join(rootDir, 'ledfx_control/core.js'), 'utf8');
    // Evaluate only the top utility section that declares devicesCache & getTubeDevices
    const sliceEnd = coreSrc.indexOf("document.getElementById('host').value = HOST;");
    assert.ok(sliceEnd > 0);
    vm.runInContext(coreSrc.slice(0, sliceEnd), coreCtx, { filename: 'ledfx_control/core.js' });

    vm.runInContext(`devicesCache = {
      'dmx-par-1': { type: 'dmx_usb', config: { name: 'PAR 1' } },
      'dummy-1': { type: 'dummy', config: { name: 'Dummy' } },
      'tube-10': { type: 'wled', config: { name: 'Tube 10' } },
      'tube-2': { type: 'wled', config: { name: 'Tube 2' } },
    };`, coreCtx);
    const first = coreCtx.getTubeDevices();
    assert.deepEqual(first.map(([id]) => id), ['tube-2', 'tube-10']);
    // Cache hit returns identical array reference
    assert.equal(coreCtx.getTubeDevices(), first);
    // Invalidation forces fresh sort on updated devicesCache
    vm.runInContext(`devicesCache = {
      'tube-1': { type: 'wled', config: { name: 'Tube 1' } },
      'tube-2': { type: 'wled', config: { name: 'Tube 2' } },
    };`, coreCtx);
    coreCtx.invalidateTubeDevicesCache();
    const second = coreCtx.getTubeDevices();
    assert.notEqual(second, first);
    assert.deepEqual(second.map(([id]) => id), ['tube-1', 'tube-2']);
  });

  it('resolves simulated pixels via active virtuals with preferredVids priority', () => {
    const devs = [['tube-1', { config: { pixel_count: 4 }, online: false }]];
    prev.virtualsCache['v-a'] = { active: true, config: { mapping: 'span', rows: 1 }, segments: [['tube-1', 0, 3, false]] };
    prev.virtualsCache['v-b'] = { active: true, config: { mapping: 'span', rows: 1 }, segments: [['tube-1', 0, 3, false]] };
    prev.virtualFrames = {
      'v-a': new Uint8Array([10, 20, 30, 10, 20, 30, 10, 20, 30, 10, 20, 30]),
      'v-b': new Uint8Array([200, 100, 50, 200, 100, 50, 200, 100, 50, 200, 100, 50]),
    };
    prev.virtualFrameAt = { 'v-a': 0, 'v-b': 0 };
    prev.virtualShapes = { 'v-a': [1, 4], 'v-b': [1, 4] };
    prev.visFrameAt = {};
    const res = prev.resolveTubePreviewPixels(devs, null, '', ['v-b', 'v-a'], null, null);
    assert.equal(res.viaVirt, 1);
    assert.equal(res.simVid, 'v-b');
    assert.deepEqual(Array.from(res.resolvedPixels['tube-1'].slice(0, 3)), [200, 100, 50]);
  });

  it('builds deck scene cards HTML and multi-deck card HTML cleanly', () => {
    prev.scenesCache = {
      'pulse-i': { name: 'Pulse I', scene_tags: 'peak', virtuals: { 'v-1': { type: 'tube_beat_pulse', config: {} } } },
    };
    prev.lastDeckScene = { duo: 'pulse-i' };
    prev.deckTagFilter = {};
    prev.deckOrientFilter = {};
    prev.deckFullColor = {};
    prev.isSceneHidden = () => false;
    prev.sceneMatchesLayoutFor = () => true;
    prev.isSceneLiveActive = () => true;
    prev.getSceneTags = (s) => (s?.scene_tags ? [s.scene_tags] : []);
    prev.sceneSegmentStyle = () => 'background:#ff00aa';
    prev.renderTagBadges = (tags) => tags.map((t) => `<span class="tag">${t}</span>`).join('');
    prev.getDeckSceneCycle = () => ({ on: false, div: '16b', rand: false, pool: null });
    prev.getDeckCycle = () => ({ on: false, mode: 'bpm_pal', div: 4, rand: false, pool: new Set(), pal: null });

    const { tagBarHtml, zHtml } = prev.buildDeckSceneCardsHtml('duo', { name: 'Duo', orientation: 'vertical' }, prev.getDeckSceneCycle('duo'));
    assert.ok(tagBarHtml.includes('Vert Fit'));
    assert.ok(tagBarHtml.includes('data-tag="peak"'));
    assert.ok(zHtml.includes('data-id="pulse-i"'));
    assert.ok(zHtml.includes('class="scene cur"'));

    const cardHtml = prev.buildMultiDeckCardHtml('duo', { name: 'Duo', orientation: 'vertical' }, 2, { 'duo:pal': true });
    assert.ok(cardHtml.includes('class="lprev-card" data-deck="duo"'));
    assert.ok(cardHtml.includes('class="lprev-hits-top"'));
    assert.ok(cardHtml.includes('data-fold-body="pal" class="lprev-box-collapsed"'));
  });

  it('caches tube layout geometry per canvas and invalidates on resize', () => {
    const fakeCanvas = {};
    const devs = [['tube-1', { online: true, config: { name: 'T1', pixel_count: 36 } }]];
    const layout = { grid_cells: { '0,0': { deviceId: 'tube-1', dir: 'V+' } } };
    const first = prev.getTubeLayoutCellsCached(fakeCanvas, devs, layout, 'duo', 600, 200);
    const second = prev.getTubeLayoutCellsCached(fakeCanvas, devs, layout, 'duo', 600, 200);
    assert.equal(first, second);
    const resized = prev.getTubeLayoutCellsCached(fakeCanvas, devs, layout, 'duo', 800, 200);
    assert.notEqual(first, resized);
  });
});

describe('performance.js — decodeBinaryVisFrame', () => {
  function loadBinaryDecoder() {
    const src = fs.readFileSync(path.join(rootDir, 'ledfx_control/performance.js'), 'utf8');
    const start = src.indexOf('const VIS_BINARY_MAGIC');
    const end = src.indexOf('let _visSubsByKey');
    assert.ok(start >= 0 && end > start, 'VIS_BINARY constants and decodeBinaryVisFrame found');
    const ctx = { ArrayBuffer, DataView, Uint8Array, Map };
    vm.createContext(ctx);
    vm.runInContext(src.slice(start, end), ctx, { filename: 'performance.js#binaryVis' });
    return ctx.decodeBinaryVisFrame;
  }

  it('decodes a valid 12-byte header + raw RGB payload with zero copy', () => {
    const decodeBinaryVisFrame = loadBinaryDecoder();
    const buf = new ArrayBuffer(12 + 2 * 3);
    const dv = new DataView(buf);
    dv.setUint8(0, 0x4C); // magic
    dv.setUint8(1, 1);    // version
    dv.setUint8(2, 1);    // flags: is_device = true
    dv.setUint8(3, 3);    // bpp = 3
    dv.setUint32(4, 105, true); // subscription id
    dv.setUint16(8, 1, true);   // rows
    dv.setUint16(10, 2, true);  // cols
    const payload = new Uint8Array(buf, 12);
    payload.set([255, 10, 20, 30, 40, 250]);

    const subById = new Map([[105, { visId: 'wled-bb00', isDev: true }]]);
    const out = decodeBinaryVisFrame(buf, subById);
    assert.ok(out);
    assert.equal(out.visId, 'wled-bb00');
    assert.equal(out.isDev, true);
    assert.deepEqual(Array.from(out.shape), [1, 2]);
    assert.deepEqual(Array.from(out.pixels), [255, 10, 20, 30, 40, 250]);
    assert.equal(out.pixels.buffer, buf); // zero-copy view
  });

  it('rejects bad magic, truncated buffers, or unknown subscription ids', () => {
    const decodeBinaryVisFrame = loadBinaryDecoder();
    const subById = new Map([[105, { visId: 'wled-bb00', isDev: true }]]);
    assert.equal(decodeBinaryVisFrame(new ArrayBuffer(8), subById), null);

    const badMagic = new ArrayBuffer(18);
    new DataView(badMagic).setUint8(0, 0x00);
    assert.equal(decodeBinaryVisFrame(badMagic, subById), null);

    const unknownSub = new ArrayBuffer(18);
    const dv = new DataView(unknownSub);
    dv.setUint8(0, 0x4C); dv.setUint8(1, 1); dv.setUint8(3, 3);
    dv.setUint32(4, 999, true); dv.setUint16(8, 1, true); dv.setUint16(10, 2, true);
    assert.equal(decodeBinaryVisFrame(unknownSub, subById), null);
  });
});
