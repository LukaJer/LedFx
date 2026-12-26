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
