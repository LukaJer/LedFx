import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

function loadPalettesSandbox() {
  const storage = new Map();
  const noop = () => {};
  const fakeEl = () => ({
    addEventListener: noop,
    classList: { toggle: noop, add: noop, remove: noop, contains: () => false },
    querySelector: () => null,
    querySelectorAll: () => [],
    style: {},
    dataset: {},
  });
  const ctx = {
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    Set,
    Map,
    RegExp,
    parseInt,
    parseFloat,
    isFinite,
    isNaN,
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    $: () => null,
    $$: () => [],
    document: {
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      createElement: fakeEl,
      addEventListener: noop,
    },
    window: {},
    escHtml: (s) => String(s ?? ''),
    hexToRgb: (hex) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
      if (!m) return [0, 0, 0];
      const n = parseInt(m[1], 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    },
    rgbToHex: (r, g, b) =>
      '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join(''),
    hexToHsl: (hex) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
      if (!m) return [0, 0, 0];
      const n = parseInt(m[1], 16);
      const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      let h = 0, s = 0;
      const l = (max + min) / 2;
      if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
        else if (max === g) h = ((b - r) / d + 2) / 6;
        else h = ((r - g) / d + 4) / 6;
      }
      return [h * 360, s * 100, l * 100];
    },
    hslToHex: (h, s, l) => {
      h = ((h % 360) + 360) % 360 / 360;
      s /= 100; l /= 100;
      const f = (p, q, t) => {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
      };
      let r, g, b;
      if (s === 0) { r = g = b = l; }
      else {
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        r = f(p, q, h + 1 / 3); g = f(p, q, h); b = f(p, q, h - 1 / 3);
      }
      return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0')).join('');
    },
    virtualsCache: {},
    devicesCache: {},
    effectsSchema: {},
    effectsSchemaCache: {},
    scenesCache: {},
    PALETTES: [],
    applyBgEnabled: true,
    curPalette: null,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const src = fs.readFileSync(path.join(rootDir, 'ledfx_control/palettes.js'), 'utf8');
  vm.runInContext(src, ctx, { filename: 'ledfx_control/palettes.js' });
  return ctx;
}

const pal = loadPalettesSandbox();

describe('palettes.js — OKLCH & Parametric Palettes', () => {
  it('normalizes valid 6-char hex strings and returns fallback otherwise', () => {
    assert.equal(pal.normHex('#AABBCC'), '#aabbcc');
    assert.equal(pal.normHex('  #FF0088  '), '#ff0088');
    assert.equal(pal.normHex('#abc', '#123456'), '#123456');
    assert.equal(pal.normHex('invalid', '#123456'), '#123456');
  });

  it('round-trips vivid colors through hexToOklch -> oklchToHex', () => {
    for (const hex of ['#ff0044', '#00e5ff', '#22ff66', '#ffaa00']) {
      const lch = pal.hexToOklch(hex);
      assert.ok(lch.l >= 0 && lch.l <= 100);
      assert.ok(lch.s >= 0 && lch.s <= 100);
      const back = pal.oklchToHex(lch.l, lch.s, lch.h);
      assert.match(back, /^#[0-9a-f]{6}$/);
      // Integer L/S/H quantization stays visually close (within 32/255 per channel)
      const [r1, g1, b1] = pal.hexToRgb(hex);
      const [r2, g2, b2] = pal.hexToRgb(back);
      assert.ok(Math.abs(r1 - r2) <= 32 && Math.abs(g1 - g2) <= 32 && Math.abs(b1 - b2) <= 32,
        `${hex} -> ${back} drifted too far`);
    }
  });

  it('resolves parametric palettes with follow-hue and fixed-color slots', () => {
    const recipe = {
      name: 'Neon Split',
      kind: 'parametric',
      default_hue: 200,
      slots: {
        bg: { mode: 'fixed', hex: '#050510' },
        low: { mode: 'hue', dh: 0, l: 55, s: 100 },
        low_mid: { mode: 'hue', dh: 30, l: 65, s: 100 },
        high_mid: { mode: 'hue', dh: 150, l: 72, s: 95 },
        high: { mode: 'hue', dh: 180, l: 82, s: 90 },
      },
    };
    const r0 = pal.resolveParametricPalette(recipe, 200);
    const r1 = pal.resolveParametricPalette(recipe, 20);
    assert.equal(r0.bg, '#050510');
    assert.equal(r1.bg, '#050510');
    assert.notEqual(r0.low, r1.low);
    assert.match(r0.high, /^#[0-9a-f]{6}$/);
  });

  it('shifts hue while preserving black/achromatic colors', () => {
    assert.equal(pal.shiftHexHue('#000000', 120), '#000000');
    const shifted = pal.shiftHexHue('#ff0000', 120);
    assert.notEqual(shifted, '#ff0000');
    const fullCircle = pal.shiftHexHue('#ff0044', 360);
    const [r1, g1, b1] = pal.hexToRgb('#ff0044');
    const [r2, g2, b2] = pal.hexToRgb(fullCircle);
    assert.ok(Math.abs(r1 - r2) <= 4 && Math.abs(g1 - g2) <= 4 && Math.abs(b1 - b2) <= 4);
  });
});

describe('palettes.js — Trigger-Aware buildColorPatch & Slot Overrides', () => {
  const samplePal = pal.normalizePaletteObj({
    name: 'Test 4-Band',
    bg: '#080412',
    low: '#ff0040',
    low_mid: '#ff8800',
    high_mid: '#00ddff',
    high: '#ffffff',
  });

  it('maps tube_monolith_shadow base_color to bg and respects Apply BG toggle', () => {
    const cfg = {
      base_color: '#112233',
      shadow_color: '#000000',
      accent_color: '#aaaaaa',
      spark_2_enabled: true,
      spark_2_color: '#bbbbbb',
      spark_trigger: 'highs',
      spark_2_trigger: 'high_mids',
    };
    const patchWithBg = pal.buildColorPatch('tube_monolith_shadow', cfg, samplePal.colors, { ...samplePal, applyBg: true });
    assert.equal(patchWithBg.base_color, samplePal.bg);
    assert.equal(patchWithBg.accent_color, samplePal.high);
    assert.equal(patchWithBg.spark_2_color, samplePal.high_mid);
    assert.equal('shadow_color' in patchWithBg, false);
    assert.equal('background_color' in patchWithBg, false);

    const patchNoBg = pal.buildColorPatch('tube_monolith_shadow', cfg, samplePal.colors, { ...samplePal, applyBg: false });
    assert.equal('base_color' in patchNoBg, false);
    assert.equal(patchNoBg.accent_color, samplePal.high);
  });

  it('honors per-scene effect.config.palette_slots overrides including fixed lock', () => {
    const cfg = {
      base_color: '#111111',
      flash_color: '#222222',
      alt_flash_color: '#333333',
      trigger: 'beat',
      palette_slots: {
        flash_color: 'high',
        alt_flash_color: 'fixed',
      },
    };
    const patch = pal.buildColorPatch('tube_beat_flash', cfg, samplePal.colors, { ...samplePal, applyBg: true });
    assert.equal(patch.flash_color, samplePal.high);
    assert.equal('alt_flash_color' in patch, false);
  });

  it('maps tube_fluorescent cleanly without inventing unrequested keys', () => {
    const cfg = {
      base_color: '#000000',
      wave_color: '#111111',
      tube_color: '#222222',
      tube_alt_color: '#333333',
      element_2_color: '#444444',
    };
    const patch = pal.buildColorPatch('tube_fluorescent', cfg, samplePal.colors, { ...samplePal, applyBg: true });
    assert.equal(patch.base_color, samplePal.bg);
    assert.equal(patch.wave_color, samplePal.low);
    assert.equal(patch.tube_color, samplePal.high);
    assert.equal(patch.element_2_color, samplePal.low_mid);
  });

  it('resolves auto palette slot labels for Scene Designer', () => {
    const slots = pal.resolveAutoPaletteSlotMap('tube_monolith_shadow', {
      base_color: '#111111',
      accent_color: '#ffffff',
      spark_trigger: 'highs',
    });
    assert.equal(slots.base_color, 'bg');
    assert.equal(slots.accent_color, 'high');
  });
});
