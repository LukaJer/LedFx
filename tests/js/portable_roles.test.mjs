import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const plain = (v) => JSON.parse(JSON.stringify(v));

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

function loadCoreSandbox({ layouts = {}, virtuals = {}, devices = {}, scenes = {} } = {}) {
  const storage = new Map();
  const noop = () => {};
  const fakeEl = () => ({
    addEventListener: noop,
    removeEventListener: noop,
    classList: { toggle: noop, add: noop, remove: noop, contains: () => false },
    querySelector: () => null,
    querySelectorAll: () => [],
    setAttribute: noop,
    getAttribute: () => null,
    appendChild: noop,
    focus: noop,
    scrollIntoView: noop,
    style: {},
    dataset: {},
    value: '',
    checked: false,
    hidden: false,
    textContent: '',
    innerHTML: '',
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
    Date,
    Promise,
    parseInt,
    parseFloat,
    isFinite,
    isNaN,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
    location: { protocol: 'http:', hostname: 'localhost', port: '8888', host: 'localhost:8888', search: '', hash: '' },
    navigator: { clipboard: { writeText: async () => {} } },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    $: () => fakeEl(),
    $$: () => [],
    document: {
      hidden: false,
      body: fakeEl(),
      documentElement: fakeEl(),
      querySelector: () => fakeEl(),
      querySelectorAll: () => [],
      getElementById: () => fakeEl(),
      createElement: fakeEl,
      addEventListener: noop,
    },
    window: {},
    addEventListener: noop,
    WebSocket: function FakeWS() {},
    fetch: async () => ({ ok: true, json: async () => ({}), text: async () => '' }),
    CSS: { escape: (s) => String(s) },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const colorSrc = fs.readFileSync(path.join(rootDir, 'ledfx_control/color-utils.js'), 'utf8');
  const coreSrc = fs.readFileSync(path.join(rootDir, 'ledfx_control/core.js'), 'utf8');
  vm.runInContext(colorSrc, ctx, { filename: 'ledfx_control/color-utils.js' });
  vm.runInContext(coreSrc, ctx, { filename: 'ledfx_control/core.js' });
  // Populate caches inside the VM context (since let bindings live in script scope)
  ctx.__initData = { layouts, virtuals, devices, scenes };
  vm.runInContext(
    'layoutsCache = __initData.layouts; virtualsCache = __initData.virtuals; devicesCache = __initData.devices; scenesCache = __initData.scenes;',
    ctx
  );
  return ctx;
}

const realLayoutsRaw = JSON.parse(fs.readFileSync(path.join(rootDir, 'config/layouts.json'), 'utf8'));
const realLayouts = realLayoutsRaw.layout_profiles || realLayoutsRaw;
const realVirtualsArr = JSON.parse(fs.readFileSync(path.join(rootDir, 'config/virtuals.json'), 'utf8'));
const realVirtuals = Object.fromEntries(
  (Array.isArray(realVirtualsArr) ? realVirtualsArr : (realVirtualsArr.virtuals || [])).map((v) => [v.id, v])
);
const realDevicesArr = JSON.parse(fs.readFileSync(path.join(rootDir, 'config/devices.json'), 'utf8'));
const realDevices = Object.fromEntries(
  (Array.isArray(realDevicesArr) ? realDevicesArr : (realDevicesArr.devices || [])).map((d) => [d.id, d])
);

describe('Portable Roles JS <-> Python parity (Plan A4.2)', () => {
  it('matches CANONICAL_ROLES, ROLE_FALLBACKS, and collision priority 1:1 with ledfx/roles.py', () => {
    const ctx = loadCoreSandbox();
    const py = runPythonJson(`
import json
from ledfx.roles import CANONICAL_ROLES, ROLE_FALLBACKS, _ROLE_COLLISION_PRIORITY
print(json.dumps({
    "canonical": list(CANONICAL_ROLES),
    "fallbacks": {k: list(v) for k, v in ROLE_FALLBACKS.items()},
    "priority": dict(_ROLE_COLLISION_PRIORITY),
}))
`);
    const js = plain(vm.runInContext(
      '({ canonical: CANONICAL_ROLES, fallbacks: ROLE_FALLBACKS, priority: ROLE_COLLISION_PRIORITY })',
      ctx
    ));
    assert.deepEqual(js.canonical, py.canonical);
    assert.deepEqual(js.fallbacks, py.fallbacks);
    assert.deepEqual(js.priority, py.priority);
  });

  it('matches effective_semantic_roles() across all real config/layouts.json profiles', () => {
    const ctx = loadCoreSandbox({ layouts: realLayouts, virtuals: realVirtuals, devices: realDevices });
    const py = runPythonJson(`
import json
from pathlib import Path
from ledfx.configuration.models import LayoutProfile
from ledfx.roles import effective_semantic_roles

raw = json.loads(Path("config/layouts.json").read_text())
raw = raw.get("layout_profiles", raw)
profiles = {k: LayoutProfile.model_validate(v) for k, v in raw.items()}
print(json.dumps({lid: effective_semantic_roles(lid, profiles) for lid in profiles}))
`);
    for (const lid of Object.keys(realLayouts)) {
      const jsRoles = plain(ctx.effectiveSemanticRoles(lid));
      assert.deepEqual(jsRoles, py[lid], `effectiveSemanticRoles mismatch for layout ${lid}`);
    }
  });

  it('matches resolve_scene_for_layout() for portable scenes, rings fallback, collision dedup, cross-layout inference, and DMX isolation', () => {
    const ctx = loadCoreSandbox({ layouts: realLayouts, virtuals: realVirtuals, devices: realDevices });
    const testCases = [
      {
        name: '3-tier portable scene',
        scene: {
          name: '3-Tier Portable',
          virtuals: {},
          roles: {
            top: { action: 'activate', type: 'bars', config: {} },
            mid: { action: 'activate', type: 'power', config: {} },
            bottom: { action: 'activate', type: 'scroll', config: {} },
          },
        },
      },
      {
        name: 'rings fallback portable scene',
        scene: {
          name: 'Rings Pulse',
          virtuals: {},
          roles: {
            rings: { action: 'activate', type: 'energy', config: {} },
          },
        },
      },
      {
        name: 'concrete libelle rotator3000 scene',
        scene: {
          name: 'Libelle Native',
          virtuals: {
            rotator3000: { action: 'activate', type: 'power', config: {} },
          },
        },
      },
      {
        name: 'concrete libelle rotator6000 unmapped alias',
        scene: {
          name: 'Libelle Alias',
          virtuals: {
            rotator6000: { action: 'activate', type: 'scroll', config: {} },
          },
        },
      },
      {
        name: 'concrete DMX scene',
        scene: {
          name: 'DMX Only',
          virtuals: {
            'dmx-pars': { action: 'activate', type: 'dmx_solid', config: {} },
          },
        },
      },
    ];
    const targetLayouts = ['libelle', 'pair-i', 'pair-ii', 'single', 'dmx-rig'];

    const py = runPythonJson(`
import json, sys
from pathlib import Path
from types import SimpleNamespace
from ledfx.configuration.models import LayoutProfile, Scene
from ledfx.roles import resolve_scene_for_layout

payload = json.loads(sys.stdin.read())
raw_l = json.loads(Path("config/layouts.json").read_text())
raw_l = raw_l.get("layout_profiles", raw_l)
profiles = {k: LayoutProfile.model_validate(v) for k, v in raw_l.items()}
raw_v = json.loads(Path("config/virtuals.json").read_text())
v_list = raw_v if isinstance(raw_v, list) else raw_v.get("virtuals", [])
cfg_v = [SimpleNamespace(id=v["id"], config=SimpleNamespace(**(v.get("config") or {})), segments=v.get("segments") or []) for v in v_list]
raw_d = json.loads(Path("config/devices.json").read_text())
d_list = raw_d if isinstance(raw_d, list) else raw_d.get("devices", [])
devs = {d["id"]: SimpleNamespace(id=d["id"], type=d.get("type", "")) for d in d_list}

out = {}
for tc in payload["cases"]:
    sc = Scene.model_validate(tc["scene"])
    out[tc["name"]] = {}
    for lid in payload["layouts"]:
        res = resolve_scene_for_layout(sc, lid, layout_profiles=profiles, config_virtuals=cfg_v, devices=devs, allow_inferred=True)
        out[tc["name"]][lid] = [
            {
                "targetVid": r.target_vid,
                "sourceKey": r.source_key,
                "via": r.via,
                "fallbackFrom": r.fallback_from,
                "extraVirtualConfig": r.extra_virtual_config,
            }
            for r in res
        ]
print(json.dumps(out))
`, { cases: testCases, layouts: targetLayouts });

    for (const tc of testCases) {
      for (const lid of targetLayouts) {
        const jsRes = plain(ctx.resolveSceneForLayout(tc.scene, lid, { allowInferred: true }).map((r) => ({
          targetVid: r.targetVid,
          sourceKey: r.sourceKey,
          via: r.via,
          fallbackFrom: r.fallbackFrom,
          extraVirtualConfig: r.extraVirtualConfig,
        })));
        assert.deepEqual(jsRes, py[tc.name][lid], `Mismatch for "${tc.name}" on layout "${lid}"`);
      }
    }
  });

  it('matches portable scenes on tube decks and keeps cross-layout concrete scenes opt-in', () => {
    const ctx = loadCoreSandbox({ layouts: realLayouts, virtuals: realVirtuals, devices: realDevices });
    const portableScene = {
      name: 'Portable Vibe',
      virtuals: {},
      roles: { all: { action: 'activate', type: 'power', config: {} } },
    };
    const libelleScene = {
      name: 'Libelle Concrete',
      virtuals: { rotator3000: { action: 'activate', type: 'power', config: {} } },
    };
    const dmxScene = {
      name: 'DMX Concrete',
      virtuals: { 'dmx-pars': { action: 'activate', type: 'dmx_solid', config: {} } },
    };

    // Portable scene matches all tube layouts automatically, but never DMX
    assert.equal(ctx.sceneMatchesLayoutFor(portableScene, 'libelle'), true);
    assert.equal(ctx.sceneMatchesLayoutFor(portableScene, 'pair-i'), true);
    assert.equal(ctx.sceneMatchesLayoutFor(portableScene, 'single'), true);
    assert.equal(ctx.sceneMatchesLayoutFor(portableScene, 'dmx-rig'), false);

    // Concrete Libelle scene does NOT match Single by default, DOES match when includeCrossLayout=true
    assert.equal(ctx.sceneMatchesLayoutFor(libelleScene, 'single', 0, { includeCrossLayout: false }), false);
    assert.equal(ctx.sceneMatchesLayoutFor(libelleScene, 'single', 0, { includeCrossLayout: true }), true);
    assert.equal(ctx.sceneMatchesLayoutFor(libelleScene, 'dmx-rig', 0, { includeCrossLayout: true }), false);

    // DMX concrete scene never crosses over to tube layouts even with includeCrossLayout=true
    assert.equal(ctx.sceneMatchesLayoutFor(dmxScene, 'dmx-rig', 0, { includeCrossLayout: false }), true);
    assert.equal(ctx.sceneMatchesLayoutFor(dmxScene, 'single', 0, { includeCrossLayout: true }), false);

    // Origin lookup returns Libelle for concrete Libelle scene
    assert.deepEqual(plain(ctx.getSceneOriginLayout(libelleScene, 'single')), { id: 'libelle', name: 'Libelle' });
  });

  it('auto-detects semantic roles from virtual names and geometry', () => {
    const ctx = loadCoreSandbox({ layouts: realLayouts, virtuals: realVirtuals, devices: realDevices });
    const detected = ctx.autoDetectSemanticRolesForVirtuals([
      'rotator3000', 'dragonfly', 'remap', 'leri', 're', 'libelle-top', 'libelle-mid', 'libelle-bottom',
    ]);
    assert.equal(detected.all, 'rotator3000');
    assert.equal(detected.copy, 'dragonfly');
    assert.equal(detected.matrix, 'remap');
    assert.equal(detected.left, 'leri');
    assert.equal(detected.right, 're');
    assert.equal(detected.top, 'libelle-top');
    assert.equal(detected.mid, 'libelle-mid');
    assert.equal(detected.bottom, 'libelle-bottom');
  });
});
