import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const require = createRequire(import.meta.url);
const scaling = require('../../ledfx_control/energy-scaling.js');

function resolvePythonBin() {
  const venvPy = path.join(rootDir, '.venv/bin/python');
  return fs.existsSync(venvPy) ? venvPy : 'python3';
}

function runPythonJson(code, inputObj) {
  const out = execFileSync(resolvePythonBin(), ['-c', code], {
    cwd: rootDir,
    encoding: 'utf8',
    input: inputObj !== undefined ? JSON.stringify(inputObj) : undefined,
  });
  return JSON.parse(out);
}

function loadColorAndPalettesSandbox() {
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
  for (const rel of ['ledfx_control/color-utils.js', 'ledfx_control/palettes.js']) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    vm.runInContext(src, ctx, { filename: rel });
  }
  return ctx;
}

describe('color-utils.js — consolidated color helpers', () => {
  const cu = loadColorAndPalettesSandbox();

  it('normalizes hex and sanitizes CSS color values', () => {
    assert.equal(cu.normHex('  #AbCdEf ', '#000000'), '#abcdef');
    assert.equal(cu.normHex('#fff', '#112233'), '#112233');
    assert.equal(cu._safeCssColorVal('#ff8800'), '#ff8800');
    assert.equal(cu._safeCssColorVal('rgb(10, 20, 30)'), 'rgb(10, 20, 30)');
    assert.equal(cu._safeCssColorVal('red; background:url(x)'), '');
    assert.equal(cu._resolveCssColorToHex('#f80'), '#ff8800');
    assert.equal(cu._resolveCssColorToHex('rgb(16, 32, 48)'), '#102030');
  });

  it('round-trips hex <-> HSL and hex <-> HSV cleanly', () => {
    for (const hex of ['#ff0000', '#00ff88', '#3366ff', '#f0a336', '#ffffff', '#000000']) {
      const [h, s, l] = cu.hexToHsl(hex);
      assert.equal(cu.hslToHex(h, s, l), hex);
      const [hv, sv, vv] = cu.hexToHsv(hex);
      assert.equal(cu.hsvToHex(hv, sv, vv), hex);
    }
  });
});

describe('JS <-> Python mirror parity (energy_scaling.py & palettes_engine.py)', () => {
  it('matches KEY_ROLE_DEFAULTS and EFFECT_SCALING_OVERRIDES between JS and Python', () => {
    const pyTables = runPythonJson(`
import dataclasses, json
from ledfx.energy_scaling import KEY_ROLE_DEFAULTS, EFFECT_SCALING_OVERRIDES
def ser(v):
    return dataclasses.asdict(v) if dataclasses.is_dataclass(v) else v
print(json.dumps({
  "key_role_defaults": {k: ser(v) for k, v in KEY_ROLE_DEFAULTS.items()},
  "effect_scaling_overrides": {
    eff: {k: ser(v) for k, v in rules.items()}
    for eff, rules in EFFECT_SCALING_OVERRIDES.items()
  },
}))
`);
    assert.deepEqual(
      Object.keys(scaling.KEY_ROLE_DEFAULTS).sort(),
      Object.keys(pyTables.key_role_defaults).sort(),
    );
    for (const [k, pyRule] of Object.entries(pyTables.key_role_defaults)) {
      const jsRule = scaling.KEY_ROLE_DEFAULTS[k];
      assert.equal(jsRule.role, pyRule.role, `role mismatch for ${k}`);
      assert.equal(!!jsRule.inv, !!pyRule.inv, `inv mismatch for ${k}`);
      assert.equal(jsRule.minClamp ?? null, pyRule.min_clamp ?? null, `minClamp mismatch for ${k}`);
      assert.equal(jsRule.maxMult ?? null, pyRule.max_mult ?? null, `maxMult mismatch for ${k}`);
    }

    assert.deepEqual(
      Object.keys(scaling.EFFECT_SCALING_OVERRIDES).sort(),
      Object.keys(pyTables.effect_scaling_overrides).sort(),
    );
    for (const [effType, pyOverrides] of Object.entries(pyTables.effect_scaling_overrides)) {
      const jsOverrides = scaling.EFFECT_SCALING_OVERRIDES[effType];
      assert.deepEqual(
        Object.keys(jsOverrides).sort(),
        Object.keys(pyOverrides).sort(),
        `override keys mismatch for ${effType}`,
      );
      for (const [key, pyRule] of Object.entries(pyOverrides)) {
        const jsRule = jsOverrides[key];
        if (pyRule === null) {
          assert.equal(jsRule, null, `expected null override for ${effType}.${key}`);
          continue;
        }
        assert.equal(jsRule.role ?? null, pyRule.role ?? null, `override role mismatch for ${effType}.${key}`);
        assert.equal(!!jsRule.inv, !!pyRule.inv, `override inv mismatch for ${effType}.${key}`);
        assert.equal(jsRule.minClamp ?? null, pyRule.min_clamp ?? null, `override minClamp mismatch for ${effType}.${key}`);
        assert.equal(jsRule.maxMult ?? null, pyRule.max_mult ?? null, `override maxMult mismatch for ${effType}.${key}`);
      }
    }
  });

  it('matches buildColorPatch output between palettes.js and ledfx/palettes_engine.py', () => {
    const pal = {
      name: 'Parity Sunset',
      bg: '#0b0914',
      low: '#c2410c',
      low_mid: '#ea580c',
      high_mid: '#f0a336',
      high: '#ffe08a',
      alt: { low: '#22d3ee', high: '#f472b6' },
      colors: ['#c2410c', '#ea580c', '#f0a336', '#ffe08a'],
      role_map: 'normal',
    };

    const cases = [
      {
        name: 'tube_beat_flash default triggers',
        effType: 'tube_beat_flash',
        cfg: {
          background_color: '#000000',
          flash_color: '#ffffff',
          flash_2_color: '#ffffff',
          trigger_source: 'beat',
          flash_2_trigger: 'high_mids',
          flash_2_enabled: true,
        },
        applyBg: true,
      },
      {
        name: 'tube_beat_flash with custom slot override + fixed lock',
        effType: 'tube_beat_flash',
        cfg: {
          background_color: '#000000',
          flash_color: '#112233',
          flash_2_color: '#445566',
          trigger_source: 'beat',
          flash_2_trigger: 'highs',
          flash_2_enabled: true,
          palette_slots: {
            flash_color: 'fixed',
            flash_2_color: 'low_mid',
          },
        },
        applyBg: true,
      },
      {
        name: 'tube_monolith_shadow with applyBg=false',
        effType: 'tube_monolith_shadow',
        cfg: {
          base_color: '#121212',
          shadow_color: '#000000',
          accent_color: '#ff0000',
          spark_2_color: '#00ff00',
          spark_trigger: 'highs',
          spark_2_trigger: 'high_mids',
          spark_2_enabled: true,
        },
        applyBg: false,
      },
      {
        name: 'tube_fluorescent multi-layer',
        effType: 'tube_fluorescent',
        cfg: {
          background_color: '#000000',
          tube_color: '#ffffff',
          tube_alt_color: '#eeeeee',
          element_2_color: '#dddddd',
          wave_color: '#cccccc',
          trigger_source: 'beat',
          element_2_trigger: 'highs',
          wave_band: 'low_mids',
          color_mode: 'Dual',
          element_2_enabled: true,
          wave_enabled: true,
        },
        applyBg: true,
      },
      {
        name: 'tube_interference dual waves',
        effType: 'tube_interference',
        cfg: {
          background_color: '#000000',
          wave_a_color: '#111111',
          wave_b_color: '#222222',
          pulse_color: '#333333',
          grain_color: '#444444',
        },
        applyBg: true,
      },
    ];

    const pyResults = runPythonJson(`
import json, sys
from ledfx.palettes_engine import build_color_patch

payload = json.load(sys.stdin)
pal = payload["pal"]
out = {}
for c in payload["cases"]:
    out[c["name"]] = build_color_patch(
        c["effType"],
        c["cfg"],
        {},
        pal,
        apply_bg=c["applyBg"],
    )
print(json.dumps(out))
`, { pal, cases });

    const sandbox = loadColorAndPalettesSandbox();
    for (const c of cases) {
      const jsPatch = JSON.parse(
        JSON.stringify(sandbox.buildColorPatch(c.effType, c.cfg, pal.colors, { ...pal, applyBg: c.applyBg })),
      );
      assert.deepEqual(jsPatch, pyResults[c.name], `buildColorPatch parity mismatch for ${c.name}`);
    }
  });
});
