import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

function loadTubesSandbox({ devices = {}, hostEl = null } = {}) {
  const noop = () => {};
  const ctx = {
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    JSON,
    CSS: { escape: (s) => String(s) },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    $: (sel) => (sel === '#hdrHealthStrip' ? hostEl : null),
    document: {
      hidden: false,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: noop,
    },
    window: {},
    addEventListener: noop,
    HOST: '',
    devicesCache: devices,
    virtualsCache: {},
    getTubeDevices: () => Object.entries(ctx.devicesCache),
    escHtml: (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    toast: noop,
    api: async () => ({}),
    refreshArranger: noop,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const src = fs.readFileSync(path.join(rootDir, 'ledfx_control/tubes-virtuals.js'), 'utf8');
  vm.runInContext(src, ctx, { filename: 'ledfx_control/tubes-virtuals.js' });
  return ctx;
}

describe('Live Hardware Health Strip helpers', () => {
  it('formats packet and offline ages cleanly', () => {
    const ctx = loadTubesSandbox();
    assert.equal(ctx.formatHealthAge(null), '');
    assert.equal(ctx.formatHealthAge(0.042), '42ms');
    assert.equal(ctx.formatHealthAge(14.4), '14s');
    assert.equal(ctx.formatHealthAge(125), '2m 5s');
    assert.equal(ctx.formatHealthAge(3720), '1h 2m');
  });

  it('extracts compact tube labels', () => {
    const ctx = loadTubesSandbox();
    assert.equal(ctx.shortTubeLabel('wledbb00', { config: { name: 'WLEDBB00' } }), '00');
    assert.equal(ctx.shortTubeLabel('wledbb09', { config: { name: 'WLEDBB09' } }), '09');
    assert.equal(ctx.shortTubeLabel('tube_alpha', { config: { name: 'Alpha' } }), 'ALP');
  });

  it('classifies live, idle, warn, and offline tube health', () => {
    const ctx = loadTubesSandbox();
    assert.equal(ctx.classifyTubeHealth({ online: false }, null), 'off');
    assert.equal(
      ctx.classifyTubeHealth({ online: true, health: { fps: 45, target_fps: 45, dropped_frames: 0 } }, null),
      'live'
    );
    assert.equal(
      ctx.classifyTubeHealth({ online: true, health: { fps: 0, target_fps: 45, dropped_frames: 0 } }, null),
      'idle'
    );
    assert.equal(
      ctx.classifyTubeHealth({ online: true, health: { fps: 45, target_fps: 45, dropped_frames: 2 } }, null),
      'warn'
    );
    assert.equal(
      ctx.classifyTubeHealth(
        { online: true, health: { fps: 45, target_fps: 45, dropped_frames: 0 } },
        { online: true, wifi_rssi: -82 }
      ),
      'warn'
    );
    assert.equal(
      ctx.classifyTubeHealth(
        { online: true, health: { fps: 45, target_fps: 45, dropped_frames: 0 } },
        { online: true, double_gamma_warning: true }
      ),
      'warn'
    );
    assert.equal(
      ctx.classifyTubeHealth({ online: true, health: { fps: 20, target_fps: 45, dropped_frames: 0 } }, null),
      'warn'
    );
  });

  it('builds informative tooltips for online and offline tubes', () => {
    const ctx = loadTubesSandbox();
    const onlineTip = ctx.buildTubeHealthTooltip(
      'wledbb00',
      {
        type: 'wled',
        online: true,
        config: { name: 'WLEDBB00', ip_address: '10.135.51.59', refresh_rate: 45 },
        health: { fps: 44.8, target_fps: 45, dropped_frames: 0, last_packet_age_s: 0.02 },
      },
      { online: true, version: '0.14.4', wifi_rssi: -58, wifi_signal: 84, wled_fps: 45 }
    );
    assert.match(onlineTip, /WLEDBB00 \(10\.135\.51\.59\) · Online/);
    assert.match(onlineTip, /45\/45 fps/);
    assert.match(onlineTip, /Wi-Fi -58 dBm \(84%\)/);
    assert.match(onlineTip, /WLED 45 fps/);
    assert.match(onlineTip, /Click to open WLED FW drawer/);

    const offlineTip = ctx.buildTubeHealthTooltip(
      'wledbb03',
      {
        type: 'wled',
        online: false,
        config: { name: 'WLEDBB03', ip_address: '10.135.51.157', refresh_rate: 45 },
        health: { offline_reason: 'Timed out', offline_age_s: 18, last_packet_age_s: 21 },
      },
      null
    );
    assert.match(offlineTip, /Offline/);
    assert.match(offlineTip, /Reason: Timed out \(18s ago\)/);
    assert.match(offlineTip, /Last packet: 21s ago/);
  });

  it('renders header health strip summary and chips filtered to active layouts', () => {
    const hostEl = {
      hidden: true,
      innerHTML: '',
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const ctx = loadTubesSandbox({
      hostEl,
      devices: {
        wledbb00: {
          type: 'wled',
          online: true,
          config: { name: 'WLEDBB00', ip_address: '10.0.0.1', refresh_rate: 45 },
          health: { fps: 45, target_fps: 45, dropped_frames: 0 },
        },
        wledbb01: {
          type: 'wled',
          online: false,
          config: { name: 'WLEDBB01', ip_address: '10.0.0.2', refresh_rate: 45 },
          health: { offline_reason: 'Host unreachable', offline_age_s: 12 },
        },
        wledbb08: {
          type: 'wled',
          online: false,
          config: { name: 'WLEDBB08', ip_address: '10.0.0.9', refresh_rate: 45 },
          health: { offline_reason: 'Unassigned', offline_age_s: 60 },
        },
      },
    });
    ctx.layoutsCache = {
      rotator: { name: 'Rotator3000', enabled: true, devices: ['wledbb00', 'wledbb01'] },
      spare: { name: 'Spare', enabled: false, devices: ['wledbb08'] },
    };
    ctx.getUsedActiveDevices = () => new Map([
      ['wledbb00', 'Rotator3000'],
      ['wledbb01', 'Rotator3000'],
    ]);
    ctx.renderHeaderHealthStrip();
    assert.equal(hostEl.hidden, false);
    assert.match(hostEl.innerHTML, />1\/2</);
    assert.match(hostEl.innerHTML, /data-hh-id="wledbb00"/);
    assert.match(hostEl.innerHTML, /data-hh-id="wledbb01"/);
    assert.doesNotMatch(hostEl.innerHTML, /wledbb08/);
    assert.match(hostEl.innerHTML, /Rotator3000/);
    assert.match(hostEl.innerHTML, /hh-chip is-live/);
    assert.match(hostEl.innerHTML, /hh-chip is-off/);
    assert.match(hostEl.innerHTML, /01: Host unreachable \(12s\)/);
  });
});
