// Tubes & Virtuals tab UI (Tube Virtuals / Physical Tubes subtabs + DMX filter + RGBW/Gamma & WLED Firmware UI).
// Extracted from scenes-virtuals.js for maintainability.

let virtViewMode = 'virtuals';
let layoutVirtFilterMode = 'all'; // 'all' | 'matching' | 'dmx'
let layoutVirtSearch = '';
const wledDiagCache = {};
let bulkCalInitialized = false;
let activeTubeAdv = { id: null, tab: null };

const WHITE_MODE_LABELS = {
  None: 'WLED Auto (RGB)',
  Zero: 'Pure RGB (W=0)',
  Accurate: 'Accurate (RGBW)',
  Brighter: 'Brighter (RGB+W)',
  Dual: 'Dual (Balanced)',
};
const WHITE_TINT_LABELS = {
  neutral: 'Neutral (4000K)',
  warm_3000k: 'Warm (3000K)',
  cool_6000k: 'Cool (6000K)',
};
const WLED_RGBWM_OPTIONS = [
  [0, '0 — None (RGB only)'],
  [1, '1 — Brighter'],
  [2, '2 — Accurate'],
  [3, '3 — Dual'],
  [4, '4 — Max'],
];

function isDmxVirtualId(vid){
  if(!vid) return false;
  if(String(vid).toLowerCase().startsWith('dmx-')) return true;
  const v = (virtualsCache || {})[vid];
  if(!v) return false;
  if(v.is_device && (devicesCache || {})[vid]?.type === 'dmx_usb') return true;
  if(Array.isArray(v.segments) && v.segments.length){
    return v.segments.every(seg => (devicesCache || {})[seg[0]]?.type === 'dmx_usb');
  }
  return false;
}
function setLayoutVirtFilterMode(mode, clearSearch){
  layoutVirtFilterMode = (mode === 'matching' || mode === 'dmx') ? mode : 'all';
  if(clearSearch){
    layoutVirtSearch = '';
    const inp = $('#layoutVirtSearchIn');
    if(inp) inp.value = '';
  }
  document.querySelectorAll('#layoutVirtFilterSeg [data-lvf]').forEach(btn => {
    btn.classList.toggle('on', btn.dataset.lvf === layoutVirtFilterMode);
  });
  applyLayoutVirtFilter();
}

function applyLayoutVirtFilter(){
  const q = layoutVirtSearch.trim().toLowerCase();
  const selDevs = typeof layoutEditDevices !== 'undefined' ? layoutEditDevices : new Set();
  document.querySelectorAll('#layoutVirtualsBox [data-lvirt]').forEach(btn => {
    const vid = btn.dataset.lvirt || '';
    if(!vid) return;
    const isDmx = isDmxVirtualId(vid);
    let visible = true;
    if(layoutVirtFilterMode === 'dmx'){
      visible = isDmx;
    }else if(layoutVirtFilterMode === 'matching'){
      if(isDmx){
        visible = false;
      }else if(selDevs.size > 0){
        const meta = typeof getVirtualMeta === 'function' ? getVirtualMeta(vid) : { tubeIds: [] };
        visible = meta.tubeIds.length > 0 && meta.tubeIds.every(did => selDevs.has(did));
      }
    }
    if(visible && q){
      const vName = String((virtualsCache || {})[vid]?.config?.name || vid).toLowerCase();
      const meta = typeof getVirtualMeta === 'function' ? getVirtualMeta(vid) : { layouts: [] };
      const lNames = meta.layouts.map(l => l.name.toLowerCase()).join(' ');
      visible = vName.includes(q) || vid.toLowerCase().includes(q) || lNames.includes(q);
    }
    btn.hidden = !visible;
  });
}

$('#layoutVirtFilterSeg')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-lvf]');
  if(!btn) return;
  setLayoutVirtFilterMode(btn.dataset.lvf, false);
});
$('#layoutVirtSearchIn')?.addEventListener('input', e => {
  layoutVirtSearch = e.target.value || '';
  applyLayoutVirtFilter();
});
function syncVirtSubtabs(){
  const subV = $('#virtSubVirtuals'), subT = $('#virtSubTubes');
  if(subV) subV.hidden = virtViewMode !== 'virtuals';
  if(subT) subT.hidden = virtViewMode !== 'tubes';
  const logicalCount = Object.entries(virtualsCache || {}).filter(([id, v]) => v && !v.is_device && !isDmxVirtualId(id)).length;
  const tubeList = typeof getTubeDevices === 'function' ? getTubeDevices() : Object.entries(devicesCache || {});
  document.querySelectorAll('#virtViewSeg button').forEach(b => {
    const mode = b.dataset.vv;
    b.classList.toggle('on', mode === virtViewMode);
    b.textContent = mode === 'virtuals' ? `Tube Virtuals (${logicalCount})` : `Physical Tubes (${tubeList.length})`;
  });
  if(virtViewMode === 'virtuals' && typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
}

function getWledTubes(){
  const tubes = typeof getTubeDevices === 'function'
    ? getTubeDevices()
    : Object.entries(devicesCache || {}).filter(([, d]) => d && d.type !== 'dummy');
  return tubes.filter(([, d]) => d && (d.type === 'wled' || d.type === 'ddp'));
}

function syncBulkCalUi(){
  const mode = $('#bulkWhiteMode')?.value || 'None';
  const gainEl = $('#bulkWhiteGain');
  const tintEl = $('#bulkWhiteTint');
  const gammaEl = $('#bulkGamma');
  const crushEl = $('#bulkBlackCrush');
  const ditherOn = !!$('#bulkDitherBtn')?.classList.contains('on');

  const usesW = mode === 'Accurate' || mode === 'Brighter' || mode === 'Dual';
  const usesTint = mode === 'Accurate' || mode === 'Dual';
  if(gainEl) gainEl.disabled = !usesW;
  if(tintEl) tintEl.disabled = !usesTint;

  const gainPct = Math.round(Number(gainEl?.value ?? 100));
  const gamma = Number(gammaEl?.value ?? 1.0);
  const crushPct = Number(crushEl?.value ?? 0);
  if($('#bulkWhiteGainVal')) $('#bulkWhiteGainVal').textContent = `${gainPct}%`;
  if($('#bulkGammaVal')) $('#bulkGammaVal').textContent = gamma.toFixed(1);
  if($('#bulkBlackCrushVal')) $('#bulkBlackCrushVal').textContent = `${crushPct.toFixed(1)}%`;

  const sum = $('#tubeBulkCalSummary');
  if(sum){
    const parts = [
      WHITE_MODE_LABELS[mode] || mode,
      `γ ${gamma.toFixed(1)}`,
      `Crush ${crushPct.toFixed(1)}%`,
    ];
    if(ditherOn) parts.push('Dither ON');
    sum.textContent = parts.join(' · ');
  }
}

function initBulkCalFromTubes(tubes){
  if(bulkCalInitialized) return;
  const firstWled = tubes.find(([, d]) => d && d.type === 'wled');
  if(!firstWled) return;
  const cfg = firstWled[1].config || {};
  if($('#bulkWhiteMode')) $('#bulkWhiteMode').value = cfg.white_mode || 'None';
  if($('#bulkWhiteGain')) $('#bulkWhiteGain').value = String(Math.round((Number(cfg.white_gain ?? 1.0)) * 100));
  if($('#bulkWhiteTint')) $('#bulkWhiteTint').value = cfg.white_tint || 'neutral';
  if($('#bulkGamma')) $('#bulkGamma').value = String(Number(cfg.output_gamma ?? 1.0).toFixed(1));
  if($('#bulkBlackCrush')) $('#bulkBlackCrush').value = String((Number(cfg.black_crush ?? 0.0) * 100).toFixed(1));
  const dBtn = $('#bulkDitherBtn');
  if(dBtn){
    const dOn = !!cfg.temporal_dither;
    dBtn.classList.toggle('on', dOn);
    dBtn.textContent = dOn ? 'Dither ON' : 'Dither OFF';
  }
  bulkCalInitialized = true;
  syncBulkCalUi();
}

let bulkFwLoaded = false;

function readNumInput(el, fallback, min, max){
  if(!el) return fallback;
  const raw = String(el.value ?? '').trim();
  if(raw === '') return fallback;
  const n = Number(raw);
  if(!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function syncBulkFwUi(markTouched){
  if(markTouched) bulkFwLoaded = true;
  const rtGammaOn = !!$('#bulkFwNoGcBtn')?.classList.contains('on');
  const maxBriOn = !!$('#bulkFwMaxBriBtn')?.classList.contains('on');
  const wifiSleepOn = !!$('#bulkFwNoSleepBtn')?.classList.contains('on');
  const gamma = readNumInput($('#bulkFwGamma'), 2.8, 1.0, 3.0);
  const maxPwr = Math.round(readNumInput($('#bulkFwMaxPwr'), 0, 0, 65000));
  if($('#bulkFwNoGcBtn')) $('#bulkFwNoGcBtn').textContent = rtGammaOn ? 'ON' : 'OFF';
  if($('#bulkFwMaxBriBtn')) $('#bulkFwMaxBriBtn').textContent = maxBriOn ? 'ON' : 'OFF';
  if($('#bulkFwNoSleepBtn')) $('#bulkFwNoSleepBtn').textContent = wifiSleepOn ? 'ON' : 'OFF';
  if($('#bulkFwGammaVal')) $('#bulkFwGammaVal').textContent = gamma.toFixed(1);
  const sum = $('#wledFwBulkSummary');
  if(sum){
    if(!bulkFwLoaded){
      sum.textContent = "Not loaded — click 'Read WLED Info' to inspect live /json/cfg";
    }else{
      const parts = [
        `RT γ ${rtGammaOn ? 'ON' : 'OFF'}`,
        `MaxBri ${maxBriOn ? 'ON' : 'OFF'}`,
        `Wi-Fi Sleep ${wifiSleepOn ? 'ON' : 'OFF'}`,
        maxPwr > 0 ? `ABL ${maxPwr}mA` : 'ABL OFF',
      ];
      sum.textContent = parts.join(' · ');
    }
  }
}

function populateBulkFwFromDiag(info){
  if(!info || !info.online) return;
  $('#bulkFwNoGcBtn')?.classList.toggle('on', !info.realtime_gamma_disabled);
  $('#bulkFwMaxBriBtn')?.classList.toggle('on', !!info.force_max_brightness);
  $('#bulkFwNoSleepBtn')?.classList.toggle('on', !info.wifi_sleep_disabled);
  $('#bulkFwGcColBtn')?.classList.toggle('on', info.gamma_color !== false);
  $('#bulkFwGcBriBtn')?.classList.toggle('on', !!info.gamma_brightness);
  if($('#bulkFwRgbwm') && info.auto_white_mode_id !== undefined) $('#bulkFwRgbwm').value = String(info.auto_white_mode_id);
  if($('#bulkFwGamma') && info.gamma_val !== undefined) $('#bulkFwGamma').value = Number(info.gamma_val).toFixed(1);
  if($('#bulkFwMaxPwr') && info.max_current_ma !== undefined) $('#bulkFwMaxPwr').value = String(Math.round(Number(info.max_current_ma) || 0));
  if($('#bulkFwTimeout') && info.realtime_timeout_s !== undefined) $('#bulkFwTimeout').value = String(Number(info.realtime_timeout_s) || 2.5);
  syncBulkFwUi(true);
}

function readBulkFwPayload(){
  return {
    realtime_gamma_disabled: !$('#bulkFwNoGcBtn')?.classList.contains('on'),
    force_max_brightness: !!$('#bulkFwMaxBriBtn')?.classList.contains('on'),
    wifi_sleep_disabled: !$('#bulkFwNoSleepBtn')?.classList.contains('on'),
    auto_white_mode_id: Math.round(readNumInput($('#bulkFwRgbwm'), 2, 0, 4)),
    gamma_val: readNumInput($('#bulkFwGamma'), 2.8, 1.0, 3.0),
    gamma_color: !!$('#bulkFwGcColBtn')?.classList.contains('on'),
    gamma_brightness: !!$('#bulkFwGcBriBtn')?.classList.contains('on'),
    max_current_ma: Math.round(readNumInput($('#bulkFwMaxPwr'), 0, 0, 65000)),
    realtime_timeout_s: readNumInput($('#bulkFwTimeout'), 2.5, 0.1, 65.0),
  };
}

function renderTubeCalBadges(cfg, diag){
  const badges = [];
  if(cfg.rgbw_led) badges.push('<span class="tube-badge rgbw" title="SK6812 / RGBW strip detected">RGBW</span>');
  const wm = cfg.white_mode || 'None';
  if(wm !== 'None'){
    const wLabel = wm === 'Zero' ? 'Pure RGB' : `W:${wm}`;
    badges.push(`<span class="tube-badge active" title="DDP 0x1B 4-byte RGBW mode (${escHtml(wm)})">${escHtml(wLabel)}</span>`);
  }
  const gamma = Number(cfg.output_gamma ?? 1.0);
  if(Math.abs(gamma - 1.0) > 0.01){
    badges.push(`<span class="tube-badge active" title="LedFx float-domain output gamma">γ ${gamma.toFixed(1)}</span>`);
  }
  const crush = Number(cfg.black_crush ?? 0.0);
  if(crush > 0.001){
    badges.push(`<span class="tube-badge active" title="Black-crush floor">Crush ${(crush * 100).toFixed(1)}%</span>`);
  }
  if(cfg.temporal_dither){
    badges.push('<span class="tube-badge active" title="4-phase ordered temporal dithering active">Dither</span>');
  }
  if(diag){
    if(diag.online === false){
      badges.push(`<span class="tube-badge err" title="${escHtml(diag.error || 'Unreachable')}">WLED: unreachable</span>`);
    }else{
      const rtGamma = diag.realtime_gamma_disabled
        ? 'RT γ: OFF'
        : `RT γ: ON (${Number(diag.gamma_val || 2.8).toFixed(1)})`;
      const autoWhiteBypassed = (cfg.sync_mode || 'DDP') === 'DDP' && wm !== 'None';
      const autoW = autoWhiteBypassed
        ? 'Auto-W: Bypassed'
        : `Auto-W: ${diag.auto_white_mode || 'None'}`;
      const extra = [];
      if(diag.force_max_brightness) extra.push('MaxBri');
      if(diag.wifi_sleep_disabled) extra.push('Wi-Fi Sleep: OFF');
      if(Number(diag.max_current_ma) > 0) extra.push(`ABL ${Math.round(Number(diag.max_current_ma))}mA`);
      const extraStr = extra.length ? ` · ${extra.join(' · ')}` : '';
      badges.push(`<span class="tube-badge" title="WLED firmware ${escHtml(diag.version || '')} (${escHtml(diag.ip || '')})">${escHtml(rtGamma)} · ${escHtml(autoW)}${escHtml(extraStr)}</span>`);
      const doubleGammaWarn = gamma > 1.05 && diag.gamma_color !== false && !diag.realtime_gamma_disabled;
      if(doubleGammaWarn){
        badges.push('<span class="tube-badge warn" title="Both WLED realtime gamma and LedFx output_gamma are active. Disable WLED no-gc or set LedFx γ=1.0.">⚠ Double γ</span>');
      }
    }
  }
  return badges.length ? `<div class="tube-cal-badges">${badges.join('')}</div>` : '';
}

function syncCardCalControls(card){
  const wm = card.querySelector('[data-tube-field="white_mode"]')?.value || 'None';
  const gainIn = card.querySelector('[data-tube-field="white_gain"]');
  const tintSel = card.querySelector('[data-tube-field="white_tint"]');
  const usesW = wm === 'Accurate' || wm === 'Brighter' || wm === 'Dual';
  const usesTint = wm === 'Accurate' || wm === 'Dual';
  if(gainIn) gainIn.disabled = !usesW;
  if(tintSel) tintSel.disabled = !usesTint;
  const gVal = card.querySelector('[data-tube-val="white_gain"]');
  if(gVal && gainIn) gVal.textContent = `${Math.round(Number(gainIn.value || 100))}%`;
  const gamIn = card.querySelector('[data-tube-field="output_gamma"]');
  const gamVal = card.querySelector('[data-tube-val="output_gamma"]');
  if(gamVal && gamIn) gamVal.textContent = Number(gamIn.value || 1.0).toFixed(1);
  const crIn = card.querySelector('[data-tube-field="black_crush"]');
  const crVal = card.querySelector('[data-tube-val="black_crush"]');
  if(crVal && crIn) crVal.textContent = `${Number(crIn.value || 0).toFixed(1)}%`;
  const fwGamIn = card.querySelector('[data-fw-field="gamma_val"]');
  const fwGamVal = card.querySelector('[data-fw-val="gamma_val"]');
  if(fwGamVal && fwGamIn) fwGamVal.textContent = Number(fwGamIn.value || 2.8).toFixed(1);
}

async function fetchWledDiag(id){
  try{
    const res = await api(`/devices/${id}/wled_info`);
    const info = res?.data || res;
    if(info && typeof info === 'object'){
      wledDiagCache[id] = info;
      if(typeof renderHeaderHealthStrip === 'function') renderHeaderHealthStrip();
      return info;
    }
  }catch(err){
    wledDiagCache[id] = { online: false, error: err.message };
  }
  if(typeof renderHeaderHealthStrip === 'function') renderHeaderHealthStrip();
  return wledDiagCache[id];
}

function readCardFwPayload(card){
  return {
    realtime_gamma_disabled: !card.querySelector('[data-fw-act="no_gc"]')?.classList.contains('on'),
    force_max_brightness: !!card.querySelector('[data-fw-act="max_bri"]')?.classList.contains('on'),
    wifi_sleep_disabled: !card.querySelector('[data-fw-act="no_sleep"]')?.classList.contains('on'),
    auto_white_mode_id: Math.round(readNumInput(card.querySelector('[data-fw-field="auto_white_mode_id"]'), 2, 0, 4)),
    gamma_val: readNumInput(card.querySelector('[data-fw-field="gamma_val"]'), 2.8, 1.0, 3.0),
    gamma_color: !!card.querySelector('[data-fw-act="gc_col"]')?.classList.contains('on'),
    gamma_brightness: !!card.querySelector('[data-fw-act="gc_bri"]')?.classList.contains('on'),
    max_current_ma: Math.round(readNumInput(card.querySelector('[data-fw-field="max_current_ma"]'), 0, 0, 65000)),
    realtime_timeout_s: readNumInput(card.querySelector('[data-fw-field="realtime_timeout_s"]'), 2.5, 0.1, 65.0),
  };
}

function renderWledFirmwareDrawerHtml(diag){
  const fwLoaded = !!(diag && diag.online);
  const rtGammaOn = fwLoaded ? !diag.realtime_gamma_disabled : false;
  const maxBriOn = fwLoaded ? !!diag.force_max_brightness : true;
  const wifiSleepOn = fwLoaded ? !diag.wifi_sleep_disabled : false;
  const fwRgbwm = fwLoaded && diag.auto_white_mode_id !== undefined ? Number(diag.auto_white_mode_id) : 2;
  const fwGamma = fwLoaded && diag.gamma_val !== undefined ? Number(diag.gamma_val) : 2.8;
  const fwGcCol = fwLoaded ? diag.gamma_color !== false : true;
  const fwGcBri = fwLoaded ? !!diag.gamma_brightness : false;
  const fwMaxPwr = fwLoaded && diag.max_current_ma !== undefined ? Math.round(Number(diag.max_current_ma)) : 0;
  const fwTimeout = fwLoaded && diag.realtime_timeout_s !== undefined ? Number(diag.realtime_timeout_s) : 2.5;
  return `
      <div class="tube-drawer-grid fw-grid">
        <label>Realtime γ (no-gc)
          <button type="button" class="tgl ${rtGammaOn?'on':''}" data-fw-act="no_gc" title="WLED realtime gamma correction (recommended OFF when LedFx γ > 1.0)">${rtGammaOn?'ON':'OFF'}</button>
        </label>
        <label>Force Max Bri (maxbri)
          <button type="button" class="tgl ${maxBriOn?'on':''}" data-fw-act="max_bri" title="Ignore WLED brightness slider during realtime DDP streaming">${maxBriOn?'ON':'OFF'}</button>
        </label>
        <label>Wi-Fi Sleep
          <button type="button" class="tgl ${wifiSleepOn?'on':''}" data-fw-act="no_sleep" title="ESP Wi-Fi power-save sleep (recommended OFF for low-jitter DDP; reboot required)">${wifiSleepOn?'ON':'OFF'}</button>
        </label>
        <label>Auto-White (rgbwm)
          <select data-fw-field="auto_white_mode_id">
            ${WLED_RGBWM_OPTIONS.map(([v, lbl]) => `<option value="${v}" ${fwRgbwm===v?'selected':''}>${escHtml(lbl)}</option>`).join('')}
          </select>
        </label>
        <label><span class="tube-lbl-row"><span>WLED γ</span><span class="val" data-fw-val="gamma_val">${fwGamma.toFixed(1)}</span></span>
          <input type="range" min="1.0" max="3.0" step="0.1" data-fw-field="gamma_val" value="${fwGamma.toFixed(1)}">
        </label>
        <label>Gamma Targets
          <div class="tube-fw-toggles">
            <button type="button" class="tgl ${fwGcCol?'on':''}" data-fw-act="gc_col">Color γ</button>
            <button type="button" class="tgl ${fwGcBri?'on':''}" data-fw-act="gc_bri">Bri γ</button>
          </div>
        </label>
        <label>Max Current ABL (mA)
          <input type="number" min="0" max="65000" step="100" data-fw-field="max_current_ma" value="${fwMaxPwr}">
        </label>
        <label>RT Timeout (s)
          <input type="number" min="0.5" max="65" step="0.5" data-fw-field="realtime_timeout_s" value="${fwTimeout}">
        </label>
      </div>`;
}

function renderTubeCalDrawerHtml(d){
  const cfg = d?.config || {};
  const isRgbwCapable = d?.type === 'ddp' || (d?.type === 'wled' && (cfg.sync_mode || 'DDP') === 'DDP');
  const whiteMode = cfg.white_mode || 'None';
  const whiteGainPct = Math.round(Number(cfg.white_gain ?? 1.0) * 100);
  const whiteTint = cfg.white_tint || 'neutral';
  const outputGamma = Number(cfg.output_gamma ?? 1.0);
  const blackCrushPct = Number(cfg.black_crush ?? 0.0) * 100;
  const ditherOn = !!cfg.temporal_dither;
  return `
      <div class="tube-drawer-grid cal-grid">
        ${isRgbwCapable ? `
        <label>White Mode
          <select data-tube-field="white_mode">
            ${Object.entries(WHITE_MODE_LABELS).map(([k, lbl]) => `<option value="${k}" ${whiteMode===k?'selected':''}>${escHtml(lbl)}</option>`).join('')}
          </select>
        </label>
        <label>White Tint
          <select data-tube-field="white_tint">
            ${Object.entries(WHITE_TINT_LABELS).map(([k, lbl]) => `<option value="${k}" ${whiteTint===k?'selected':''}>${escHtml(lbl)}</option>`).join('')}
          </select>
        </label>
        <label><span class="tube-lbl-row"><span>White Gain</span><span class="val" data-tube-val="white_gain">${whiteGainPct}%</span></span>
          <input type="range" min="0" max="100" step="5" data-tube-field="white_gain" value="${whiteGainPct}">
        </label>` : ''}
        <label><span class="tube-lbl-row"><span>Output Gamma</span><span class="val" data-tube-val="output_gamma">${outputGamma.toFixed(1)}</span></span>
          <input type="range" min="0.5" max="3.5" step="0.1" data-tube-field="output_gamma" value="${outputGamma.toFixed(1)}">
        </label>
        <label><span class="tube-lbl-row"><span>Black Crush</span><span class="val" data-tube-val="black_crush">${blackCrushPct.toFixed(1)}%</span></span>
          <input type="range" min="0" max="25" step="0.5" data-tube-field="black_crush" value="${blackCrushPct.toFixed(1)}">
        </label>
        <label>Temporal Dither
          <button type="button" class="tgl ${ditherOn?'on':''}" data-tube-act="dither" title="4-phase ordered temporal dithering on non-zero channels">${ditherOn?'ON':'OFF'}</button>
        </label>
      </div>`;
}

function renderTubeCardHtml(id, d){
  const cfg = d?.config || {};
  const online = d?.online !== false;
  const devVirt = virtualsCache[id];
  const active = devVirt ? !!devVirt.active : online;
  const rawActiveVids = Array.isArray(d?.active_virtuals) ? d.active_virtuals : [];
  const virtCounts = new Map();
  for(const vid of rawActiveVids){
    const lbl = virtualsCache[vid]?.config?.name || vid;
    virtCounts.set(lbl, (virtCounts.get(lbl) || 0) + 1);
  }
  const activeIn = virtCounts.size
    ? Array.from(virtCounts.entries())
        .map(([lbl, n]) => `<span class="layout-pill">${escHtml(lbl)}${n > 1 ? `<span class="pill-count">×${n}</span>` : ''}</span>`)
        .join('')
    : '<span class="status">no active virtual</span>';
  const invRot = typeof getTubeInvRot === 'function' ? getTubeInvRot(id) : false;
  const syncMode = cfg.sync_mode || 'DDP';
  const isWled = d?.type === 'wled';
  const diag = wledDiagCache[id];
  const isCalOpen = activeTubeAdv.id === id && activeTubeAdv.tab === 'cal';
  const isFwOpen = activeTubeAdv.id === id && activeTubeAdv.tab === 'fw';
  const advCls = isCalOpen ? 'is-adv-cal' : (isFwOpen ? 'is-adv-fw' : '');

  return `
    <div class="vcard tube-card ${online ? 'is-online' : 'is-offline'} ${advCls}" data-tube-id="${escHtml(id)}" data-tube-type="${escHtml(d?.type || '')}">
      <div class="tube-card-head">
        <div class="tube-card-title">
          <div class="vname"><span class="tube-status-dot" title="${online ? 'Online' : 'Offline'}"></span>${escHtml(cfg.name || id)}</div>
          <div class="veffect">${escHtml(id)} · <span style="color:${online?'var(--ok)':'var(--bad)'}">${online?'online':'offline'}</span> · ${Number(cfg.pixel_count)||36}px</div>
        </div>
        <div class="switch ${active?'on':''}" data-tube-act="switch" title="Enable/disable device virtual"><i></i></div>
      </div>
      <div class="tube-meta-row">
        ${renderTubeCalBadges(cfg, diag)}
        ${activeIn}
      </div>
      <div class="tube-card-fields">
        <label>Name<input type="text" data-tube-field="name" value="${escHtml(cfg.name || id)}"></label>
        <label>IP / Host<input type="text" data-tube-field="ip_address" value="${escHtml(cfg.ip_address || '')}"></label>
        <label>Refresh (Hz)<input type="number" min="10" max="120" data-tube-field="refresh_rate" value="${Number(cfg.refresh_rate) || 62}"></label>
        <label>Center Offset<input type="number" min="0" max="${Math.max(0, (Number(cfg.pixel_count) || 36) - 1)}" data-tube-field="center_offset" value="${Number(cfg.center_offset) || 0}"></label>
        <label>Sync Mode
          <select data-tube-field="sync_mode">
            ${['DDP','UDP','E131'].map(m => `<option value="${m}" ${syncMode===m?'selected':''}>${m}</option>`).join('')}
          </select>
        </label>
        <label>Inv Rotation
          <button type="button" class="tgl ${invRot?'on':''}" data-tube-act="invrot" title="Mark this tube as having inverted 4-bar rotation (bars 3→0)">${invRot?'ON':'OFF'}</button>
        </label>
      </div>
      <div class="tube-drawer-row">
        <button type="button" class="tube-drawer-btn cal ${isCalOpen?'on':''}" data-drawer-btn="cal" title="Open Output &amp; RGBW Calibration panel below">Calibration <span class="chev">▾</span></button>
        ${isWled ? `<button type="button" class="tube-drawer-btn fw ${isFwOpen?'on':''}" data-drawer-btn="fw" title="Open WLED Firmware panel below">WLED FW <span class="chev">▾</span></button>` : '<span></span>'}
      </div>
      <div class="tube-card-actions">
        <button type="button" class="btn primary" data-tube-act="save">Save</button>
        <button type="button" class="btn" data-tube-act="reconnect">Reconnect</button>
        <button type="button" class="btn" data-tube-act="identify" title="Briefly flash this tube white">Identify</button>
        <button type="button" class="btn danger" data-tube-act="delete" title="Delete this physical device">Del</button>
      </div>
      ${advCls ? `
      <span class="tube-adv-join" aria-hidden="true">
        <svg class="join-l" viewBox="0 0 10 14" width="10" height="14">
          <path d="M 9.5 0 L 9.5 4 A 9.5 9.5 0 0 1 0 13.5 L 10 14 L 10 0 Z" fill="var(--panel)"/>
          <path d="M 9.5 0 L 9.5 4 A 9.5 9.5 0 0 1 0 13.5" fill="none" stroke="var(--adv-accent)" stroke-width="1"/>
        </svg>
        <svg class="join-r" viewBox="0 0 10 14" width="10" height="14">
          <path d="M 0.5 0 L 0.5 4 A 9.5 9.5 0 0 0 10 13.5 L 0 14 L 0 0 Z" fill="var(--panel)"/>
          <path d="M 0.5 0 L 0.5 4 A 9.5 9.5 0 0 0 10 13.5" fill="none" stroke="var(--adv-accent)" stroke-width="1"/>
        </svg>
      </span>` : ''}
    </div>`;
}

function positionTubeAdvancedPanel(){
  const grid = $('#physicalTubesGrid');
  const panel = $('#tubeAdvancedPanel');
  if(!grid || !panel || !activeTubeAdv.id) return;
  const cards = Array.from(grid.querySelectorAll('.tube-card[data-tube-id]'));
  const selCard = cards.find(c => c.dataset.tubeId === activeTubeAdv.id);
  if(!selCard) return;
  const rowTop = selCard.offsetTop;
  let rowEndCard = selCard;
  for(const c of cards){
    if(Math.abs(c.offsetTop - rowTop) <= 4) rowEndCard = c;
  }
  if(rowEndCard.nextElementSibling !== panel){
    rowEndCard.after(panel);
  }
  const flushLeft = Math.abs(selCard.offsetLeft - panel.offsetLeft) <= 4;
  const flushRight = Math.abs((selCard.offsetLeft + selCard.offsetWidth) - (panel.offsetLeft + panel.offsetWidth)) <= 4;
  panel.classList.toggle('flush-left', flushLeft);
  panel.classList.toggle('flush-right', flushRight);
  selCard.classList.toggle('flush-left', flushLeft);
  selCard.classList.toggle('flush-right', flushRight);
}

function renderTubeAdvancedPanel(tubes){
  const grid = $('#physicalTubesGrid');
  if(!grid) return;
  grid.querySelector('#tubeAdvancedPanel')?.remove();
  const pair = activeTubeAdv.id ? tubes.find(([tid]) => tid === activeTubeAdv.id) : null;
  if(!pair || !activeTubeAdv.tab){
    activeTubeAdv = { id: null, tab: null };
    return;
  }
  const [id, d] = pair;
  const cfg = d?.config || {};
  const isWled = d?.type === 'wled';
  const isRgbwCapable = isWled || d?.type === 'ddp';
  const tab = (activeTubeAdv.tab === 'fw' && !isWled) ? 'cal' : activeTubeAdv.tab;
  activeTubeAdv.tab = tab;
  const diag = wledDiagCache[id];
  const fwLoaded = !!(diag && diag.online);

  const panel = document.createElement('div');
  panel.id = 'tubeAdvancedPanel';
  panel.className = `tube-adv-panel mode-${tab}`;
  panel.dataset.tubeId = id;
  const fwSubParts = [escHtml(cfg.ip_address || id)];
  if(tab === 'fw' && fwLoaded){
    if(diag.version) fwSubParts.push(`WLED v${escHtml(diag.version)}`);
    if(diag.wifi_rssi !== null && diag.wifi_rssi !== undefined) fwSubParts.push(`${Number(diag.wifi_rssi)} dBm`);
    if(diag.wled_fps !== null && diag.wled_fps !== undefined) fwSubParts.push(`${Number(diag.wled_fps)} fps`);
  }
  panel.innerHTML = `
    <div class="tube-adv-head">
      <div class="tube-adv-title-wrap">
        <span class="tube-adv-title">${escHtml(cfg.name || id)}</span>
        <span class="tube-adv-sub">${fwSubParts.join(' · ')}</span>
        <div class="tube-adv-tabs">
          <button type="button" class="tube-adv-tab cal ${tab==='cal'?'on':''}" data-adv-tab="cal">Output &amp; RGBW Calibration</button>
          ${isWled ? `<button type="button" class="tube-adv-tab fw ${tab==='fw'?'on':''}" data-adv-tab="fw">WLED Firmware (Device Flash)</button>` : ''}
        </div>
      </div>
      <div class="tube-adv-actions">
        ${tab === 'cal' ? `
          <button type="button" class="btn primary" data-adv-act="save_cal">Save Calibration</button>
        ` : `
          <button type="button" class="btn" data-fw-act="load">Read WLED Info</button>
          <button type="button" class="btn" data-fw-act="provision" title="Push fresh 36px SK6812 RGBW tube defaults (name, mDNS, DDP receive, no-gc, maxbri, Wi-Fi sleep OFF, ABL)">Provision Tube</button>
          <button type="button" class="btn primary" data-fw-act="write">Write to WLED</button>
          <button type="button" class="btn danger" data-fw-act="reboot">Reboot</button>
        `}
        <button type="button" class="btn" data-adv-act="close" title="Close panel">✕</button>
      </div>
    </div>
    <div class="tube-adv-body">
      ${tab === 'cal' ? renderTubeCalDrawerHtml(d) : renderWledFirmwareDrawerHtml(diag)}
    </div>`;

  grid.appendChild(panel);
  positionTubeAdvancedPanel();
  syncCardCalControls(panel);

  panel.querySelectorAll('[data-adv-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeTubeAdv = { id, tab: btn.dataset.advTab };
      renderPhysicalTubes();
    });
  });
  panel.querySelector('[data-adv-act="close"]')?.addEventListener('click', () => {
    activeTubeAdv = { id: null, tab: null };
    renderPhysicalTubes();
  });

  panel.querySelectorAll('[data-tube-field="white_mode"],[data-tube-field="white_gain"],[data-tube-field="output_gamma"],[data-tube-field="black_crush"],[data-fw-field="gamma_val"]').forEach(el => {
    el.addEventListener('input', () => syncCardCalControls(panel));
    el.addEventListener('change', () => syncCardCalControls(panel));
  });

  panel.querySelector('[data-tube-act="dither"]')?.addEventListener('click', e => {
    const btn = e.currentTarget;
    const next = !btn.classList.contains('on');
    btn.classList.toggle('on', next);
    btn.textContent = next ? 'ON' : 'OFF';
  });

  panel.querySelector('[data-adv-act="save_cal"]')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    const patch = {
      output_gamma: readNumInput(panel.querySelector('[data-tube-field="output_gamma"]'), 1.0, 0.5, 3.5),
      black_crush: readNumInput(panel.querySelector('[data-tube-field="black_crush"]'), 0, 0, 25) / 100,
      temporal_dither: !!panel.querySelector('[data-tube-act="dither"]')?.classList.contains('on'),
    };
    if(isRgbwCapable){
      patch.white_mode = panel.querySelector('[data-tube-field="white_mode"]')?.value || 'None';
      patch.white_gain = readNumInput(panel.querySelector('[data-tube-field="white_gain"]'), 100, 0, 100) / 100;
      patch.white_tint = panel.querySelector('[data-tube-field="white_tint"]')?.value || 'neutral';
    }
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try{
      await api(`/devices/${id}`, {method:'PUT', body: JSON.stringify({config: patch})});
      if(devicesCache[id]?.config) Object.assign(devicesCache[id].config, patch);
      renderPhysicalTubes();
      toast(`Saved calibration for "${cfg.name || id}"`);
    }catch(err){
      toast('Save failed: ' + err.message, true);
    }finally{
      btn.disabled = false;
      btn.textContent = prevText;
    }
  });

  const fwToggleLabels = {
    no_gc: ['ON', 'OFF'],
    max_bri: ['ON', 'OFF'],
    no_sleep: ['ON', 'OFF'],
    gc_col: ['Color γ', 'Color γ'],
    gc_bri: ['Bri γ', 'Bri γ'],
  };
  Object.entries(fwToggleLabels).forEach(([act, [onTxt, offTxt]]) => {
    panel.querySelector(`[data-fw-act="${act}"]`)?.addEventListener('click', e => {
      const btn = e.currentTarget;
      const next = !btn.classList.contains('on');
      btn.classList.toggle('on', next);
      btn.textContent = next ? onTxt : offTxt;
    });
  });

  panel.querySelector('[data-fw-act="load"]')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    const name = devicesCache[id]?.config?.name || id;
    btn.disabled = true;
    btn.textContent = 'Loading...';
    const info = await fetchWledDiag(id);
    if(info?.online) populateBulkFwFromDiag(info);
    renderPhysicalTubes();
    if(info?.online){
      toast(`Loaded WLED settings from ${name}`);
    }else{
      toast(`${name}: ${info?.error || 'WLED unreachable'}`, true);
    }
  });

  panel.querySelector('[data-fw-act="write"]')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    const name = devicesCache[id]?.config?.name || id;
    if(!wledDiagCache[id]?.online){
      const msg = `WLED firmware settings for "${name}" have not been loaded yet.\nWriting now would overwrite WLED settings with form defaults (including ABL = 0 mA).\n\nContinue anyway?`;
      const ok = typeof uiConfirm === 'function'
        ? await uiConfirm(msg, { title: 'Write Unloaded WLED Settings?', okText: 'Write Anyway', danger: true })
        : confirm(msg);
      if(!ok) return;
    }
    const settings = readCardFwPayload(panel);
    btn.disabled = true;
    const prev = btn.textContent;
    btn.textContent = 'Writing...';
    try{
      const res = await api(`/devices/${id}/wled_info`, {method:'PUT', body: JSON.stringify({settings})});
      const info = res?.data || res;
      if(info && typeof info === 'object') wledDiagCache[id] = info;
      renderPhysicalTubes();
      toast(`Wrote WLED firmware settings to ${name}${info?.reboot_recommended ? ' (reboot recommended for Wi-Fi sleep)' : ''}`);
    }catch(err){
      toast(`Write to ${name} failed: ` + err.message, true);
    }finally{
      btn.disabled = false;
      btn.textContent = prev;
    }
  });

  panel.querySelector('[data-fw-act="provision"]')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    const name = devicesCache[id]?.config?.name || id;
    const mdns = String(name).trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'wled-tube';
    const maxMa = Math.round(readNumInput(panel.querySelector('[data-fw-field="max_current_ma"]'), 0, 0, 65000));
    const summary = [
      `Push fresh-tube WLED defaults to "${name}"?`,
      `• Name: ${name} · mDNS: ${mdns}.local`,
      `• 36px SK6812 RGBW (rgbwm=0) · ABL: ${maxMa > 0 ? maxMa + ' mA' : 'OFF (0 mA)'}`,
      `• DDP Live ON · RT γ OFF (no-gc) · MaxBri ON · Wi-Fi Sleep OFF`,
      `(Wi-Fi credentials and LED GPIO pinout are untouched.)`,
    ].join('\n');
    const ok = typeof uiConfirm === 'function'
      ? await uiConfirm(summary, { title: 'Provision Fresh WLED Tube', okText: 'Push Defaults' })
      : confirm(summary);
    if(!ok) return;
    btn.disabled = true;
    const prev = btn.textContent;
    btn.textContent = 'Provisioning...';
    try{
      const res = await api(`/devices/${id}/wled_info`, {
        method: 'POST',
        body: JSON.stringify({ action: 'provision_tube', device_name: name, mdns_name: mdns, max_current_ma: maxMa }),
      });
      const info = res?.data || res;
      if(info && typeof info === 'object') wledDiagCache[id] = info;
      renderPhysicalTubes();
      toast(`Provisioned ${name} (${mdns}.local) — reboot recommended for mDNS & Wi-Fi sleep`);
    }catch(err){
      toast(`Provision ${name} failed: ` + err.message, true);
    }finally{
      btn.disabled = false;
      btn.textContent = prev;
    }
  });

  panel.querySelector('[data-fw-act="reboot"]')?.addEventListener('click', async e => {
    const name = devicesCache[id]?.config?.name || id;
    const ok = typeof uiConfirm === 'function'
      ? await uiConfirm(`Reboot WLED controller "${name}" now?`, { title: 'Reboot WLED Tube', okText: 'Reboot', danger: true })
      : confirm(`Reboot WLED controller "${name}" now?`);
    if(!ok) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try{
      await api(`/devices/${id}/wled_info`, {method:'POST', body: JSON.stringify({action:'reboot'})});
      toast(`Sent reboot to ${name}`);
    }catch(err){
      toast(`Reboot ${name} failed: ` + err.message, true);
    }finally{
      btn.disabled = false;
    }
  });
}

function wireTubeCardEvents(card){
  const id = card.dataset.tubeId;
  const isRgbwCapable = card.dataset.tubeType === 'wled' || card.dataset.tubeType === 'ddp';

  card.querySelectorAll('[data-drawer-btn]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const tab = btn.dataset.drawerBtn;
      if(activeTubeAdv.id === id && activeTubeAdv.tab === tab){
        activeTubeAdv = { id: null, tab: null };
      }else{
        activeTubeAdv = { id, tab };
      }
      renderPhysicalTubes();
      if(activeTubeAdv.id === id){
        $('#tubeAdvancedPanel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        if(tab === 'fw' && !wledDiagCache[id]?.online && devicesCache[id]?.online !== false){
          const info = await fetchWledDiag(id);
          if(info?.online) populateBulkFwFromDiag(info);
          if(activeTubeAdv.id === id && activeTubeAdv.tab === 'fw') renderPhysicalTubes();
        }
      }
    });
  });

  card.querySelector('[data-tube-act="switch"]')?.addEventListener('click', async e => {
    const sw = e.currentTarget;
    const on = !sw.classList.contains('on');
    try{
      await api(`/virtuals/${id}`, {method:'PUT', body: JSON.stringify({active: on})});
      sw.classList.toggle('on', on);
      if(virtualsCache[id]) virtualsCache[id].active = on;
    }catch(err){ toast('Toggle failed: ' + err.message, true); }
  });
  card.querySelector('[data-tube-act="invrot"]')?.addEventListener('click', e => {
    const btn = e.currentTarget;
    const next = !btn.classList.contains('on');
    if(typeof setTubeInvRot === 'function') setTubeInvRot(id, next);
    btn.classList.toggle('on', next);
    btn.textContent = next ? 'ON' : 'OFF';
    if(typeof loadArrangerFromVirtual === 'function' && $('#arrVirtSel')?.value){
      loadArrangerFromVirtual($('#arrVirtSel').value);
    }
    toast(`${devicesCache[id]?.config?.name || id}: Inverted Rotation ${next ? 'ON' : 'OFF'}`);
  });
  card.querySelector('[data-tube-act="save"]')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    const patch = {
      name: (card.querySelector('[data-tube-field="name"]')?.value || '').trim(),
      ip_address: (card.querySelector('[data-tube-field="ip_address"]')?.value || '').trim(),
      refresh_rate: Math.round(readNumInput(card.querySelector('[data-tube-field="refresh_rate"]'), 62, 10, 120)),
      center_offset: Math.round(readNumInput(card.querySelector('[data-tube-field="center_offset"]'), 0, 0, 10000)),
      sync_mode: card.querySelector('[data-tube-field="sync_mode"]')?.value || 'DDP',
    };
    const advPanel = $('#tubeAdvancedPanel');
    if(advPanel && !advPanel.hidden && activeTubeAdv.id === id && activeTubeAdv.tab === 'cal'){
      patch.output_gamma = readNumInput(advPanel.querySelector('[data-tube-field="output_gamma"]'), 1.0, 0.5, 3.5);
      patch.black_crush = readNumInput(advPanel.querySelector('[data-tube-field="black_crush"]'), 0, 0, 25) / 100;
      patch.temporal_dither = !!advPanel.querySelector('[data-tube-act="dither"]')?.classList.contains('on');
      if(isRgbwCapable){
        patch.white_mode = advPanel.querySelector('[data-tube-field="white_mode"]')?.value || 'None';
        patch.white_gain = readNumInput(advPanel.querySelector('[data-tube-field="white_gain"]'), 100, 0, 100) / 100;
        patch.white_tint = advPanel.querySelector('[data-tube-field="white_tint"]')?.value || 'neutral';
      }
    }
    if(!patch.name || !patch.ip_address){ toast('Name and IP/Host are required', true); return; }
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try{
      await api(`/devices/${id}`, {method:'PUT', body: JSON.stringify({config: patch})});
      if(devicesCache[id]?.config) Object.assign(devicesCache[id].config, patch);
      if(typeof refreshArranger === 'function') refreshArranger();
      renderPhysicalTubes();
      toast(`Saved "${patch.name}"`);
    }catch(err){
      toast('Save failed: ' + err.message, true);
    }finally{
      btn.disabled = false;
      btn.textContent = prevText;
    }
  });
  card.querySelector('[data-tube-act="delete"]')?.addEventListener('click', async () => {
    const name = devicesCache[id]?.config?.name || id;
    const ok = typeof uiConfirm === 'function'
      ? await uiConfirm(`Delete physical tube "${name}" (${id})?`, { title: 'Delete Device', okText: 'Delete', danger: true })
      : confirm(`Delete physical tube "${name}" (${id})?`);
    if(!ok) return;
    try{
      await api(`/devices/${id}`, { method: 'DELETE' });
      if(activeTubeAdv.id === id) activeTubeAdv = { id: null, tab: null };
      delete wledDiagCache[id];
      if(typeof loadDevices === 'function') await loadDevices();
      if(typeof loadVirtuals === 'function') await loadVirtuals();
      if(typeof loadLayouts === 'function') await loadLayouts();
      toast(`Deleted "${name}"`);
    }catch(err){
      toast(`Delete failed: ${err.message}`, true);
    }
  });
  card.querySelector('[data-tube-act="reconnect"]')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    const name = devicesCache[id]?.config?.name || id;
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Connecting...';
    try{
      const res = await api(`/devices/${id}`, {method:'POST', body:'{}'});
      if(typeof loadDevices === 'function') await loadDevices();
      if(res?.online === false || devicesCache[id]?.online === false){
        toast(`${name} is offline / unreachable`, true);
      }else{
        toast(`Connected ${name}`);
      }
    }catch(err){
      toast(`Reconnect ${name} failed: ` + err.message, true);
    }finally{
      btn.disabled = false;
      btn.textContent = prevText;
    }
  });
  card.querySelector('[data-tube-act="identify"]')?.addEventListener('click', async () => {
    try{
      await api(`/virtuals/${id}/effects`, {method:'POST', body: JSON.stringify({type:'singleColor', config:{color:'#ffffff', brightness:1.0}, fallback: 1.0})});
      toast(`Flashing ${devicesCache[id]?.config?.name || id} for 1s`);
    }catch(err){ toast('Identify failed: ' + err.message, true); }
  });
}

function renderPhysicalTubes(){
  const grid = $('#physicalTubesGrid');
  if(!grid) return;
  const tubes = typeof getTubeDevices === 'function'
    ? getTubeDevices()
    : Object.entries(devicesCache || {}).filter(([, d]) => d && d.type !== 'dummy');
  if(!tubes.length){
    grid.innerHTML = '<div class="empty">No physical tubes loaded yet.</div>';
    renderTubeAdvancedPanel([]);
    return;
  }
  initBulkCalFromTubes(tubes);
  grid.innerHTML = tubes.map(([id, d]) => renderTubeCardHtml(id, d)).join('');
  grid.querySelectorAll('.tube-card[data-tube-id]').forEach(card => wireTubeCardEvents(card));
  renderTubeAdvancedPanel(tubes);
}

let tubeAdvResizeTimer = null;
window.addEventListener('resize', () => {
  if(!activeTubeAdv.id) return;
  clearTimeout(tubeAdvResizeTimer);
  tubeAdvResizeTimer = setTimeout(positionTubeAdvancedPanel, 60);
});

// Bulk LedFx calibration controls
['#bulkWhiteMode', '#bulkWhiteGain', '#bulkWhiteTint', '#bulkGamma', '#bulkBlackCrush'].forEach(sel => {
  const el = $(sel);
  if(!el) return;
  el.addEventListener('input', syncBulkCalUi);
  el.addEventListener('change', syncBulkCalUi);
});
$('#bulkDitherBtn')?.addEventListener('click', e => {
  const btn = e.currentTarget;
  const next = !btn.classList.contains('on');
  btn.classList.toggle('on', next);
  btn.textContent = next ? 'Dither ON' : 'Dither OFF';
  syncBulkCalUi();
});
$('#bulkCalResetBtn')?.addEventListener('click', () => {
  if($('#bulkWhiteMode')) $('#bulkWhiteMode').value = 'None';
  if($('#bulkWhiteGain')) $('#bulkWhiteGain').value = '100';
  if($('#bulkWhiteTint')) $('#bulkWhiteTint').value = 'neutral';
  if($('#bulkGamma')) $('#bulkGamma').value = '1.0';
  if($('#bulkBlackCrush')) $('#bulkBlackCrush').value = '0';
  const dBtn = $('#bulkDitherBtn');
  if(dBtn){ dBtn.classList.remove('on'); dBtn.textContent = 'Dither OFF'; }
  syncBulkCalUi();
});
$('#bulkCalApplyBtn')?.addEventListener('click', async e => {
  const wledTubes = getWledTubes();
  if(!wledTubes.length){ toast('No WLED tubes found', true); return; }
  const btn = e.currentTarget;
  const patch = {
    white_mode: $('#bulkWhiteMode')?.value || 'None',
    white_gain: Math.max(0, Math.min(1, Number($('#bulkWhiteGain')?.value ?? 100) / 100)),
    white_tint: $('#bulkWhiteTint')?.value || 'neutral',
    output_gamma: Math.max(0.5, Math.min(3.5, Number($('#bulkGamma')?.value ?? 1.0))),
    black_crush: Math.max(0, Math.min(0.25, Number($('#bulkBlackCrush')?.value ?? 0) / 100)),
    temporal_dither: !!$('#bulkDitherBtn')?.classList.contains('on'),
  };
  btn.disabled = true;
  const prevText = btn.textContent;
  btn.textContent = `Applying to ${wledTubes.length} tubes...`;
  try{
    const results = await Promise.allSettled(
      wledTubes.map(async ([id]) => {
        await api(`/devices/${id}`, {method:'PUT', body: JSON.stringify({config: patch})});
        if(devicesCache[id]?.config) Object.assign(devicesCache[id].config, patch);
      })
    );
    const ok = results.filter(r => r.status === 'fulfilled').length;
    const fail = results.length - ok;
    renderPhysicalTubes();
    if(fail){
      toast(`Applied calibration to ${ok}/${results.length} WLED tubes (${fail} failed)`, true);
    }else{
      toast(`Applied calibration to all ${ok} WLED tubes`);
    }
  }finally{
    btn.disabled = false;
    btn.textContent = prevText;
  }
});

// Bulk WLED Firmware Settings controls
['#bulkFwNoGcBtn', '#bulkFwMaxBriBtn', '#bulkFwNoSleepBtn', '#bulkFwGcColBtn', '#bulkFwGcBriBtn'].forEach(sel => {
  $(sel)?.addEventListener('click', e => {
    e.currentTarget.classList.toggle('on');
    syncBulkFwUi(true);
  });
});
['#bulkFwRgbwm', '#bulkFwGamma', '#bulkFwMaxPwr', '#bulkFwTimeout'].forEach(sel => {
  const el = $(sel);
  if(!el) return;
  el.addEventListener('input', () => syncBulkFwUi(true));
  el.addEventListener('change', () => syncBulkFwUi(true));
});
syncBulkFwUi(false);

async function checkAllWledFirmware(triggerBtn){
  const wledTubes = getWledTubes();
  if(!wledTubes.length){ toast('No WLED tubes found', true); return; }
  const prevText = triggerBtn ? triggerBtn.textContent : '';
  if(triggerBtn){
    triggerBtn.disabled = true;
    triggerBtn.textContent = `Checking ${wledTubes.length} tubes...`;
  }
  try{
    const infos = await Promise.all(wledTubes.map(([id]) => fetchWledDiag(id)));
    const firstOnline = infos.find(i => i && i.online);
    if(firstOnline) populateBulkFwFromDiag(firstOnline);
    const onlineCnt = infos.filter(i => i && i.online).length;
    const warnCnt = infos.filter(i => i && i.double_gamma_warning).length;
    renderPhysicalTubes();
    if(warnCnt){
      toast(`Checked ${wledTubes.length} tubes: ${onlineCnt} reachable, ${warnCnt} double-gamma warning(s)`, true);
    }else{
      toast(`Checked ${wledTubes.length} tubes: ${onlineCnt} reachable`);
    }
  }finally{
    if(triggerBtn){
      triggerBtn.disabled = false;
      triggerBtn.textContent = prevText;
    }
  }
}

$('#checkWledFwBtn')?.addEventListener('click', e => checkAllWledFirmware(e.currentTarget));
$('#bulkFwReadBtn')?.addEventListener('click', e => checkAllWledFirmware(e.currentTarget));

// ── WLED mDNS Discovery & IP-Heal ──
let wledDiscoveryState = { devices: [], scanOnStartup: false, useMdnsHost: false };

function _pickDiscoveryAddr(item){
  if(wledDiscoveryState.useMdnsHost && item.hostname) return item.hostname;
  return item.ip || item.hostname || '';
}

function renderWledDiscoveryPanel(){
  const panel = $('#wledDiscoveryPanel');
  if(!panel) return;
  const items = wledDiscoveryState.devices || [];
  const changed = items.filter(d => d.status === 'ip_changed' && d.matched_device_id);
  const newItems = items.filter(d => d.status === 'new');
  const summaryParts = [`${items.length} WLED device${items.length === 1 ? '' : 's'} found`];
  if(changed.length) summaryParts.push(`${changed.length} IP changed`);
  if(newItems.length) summaryParts.push(`${newItems.length} new`);

  const rowsHtml = items.length ? items.map((d, idx) => {
    const targetAddr = _pickDiscoveryAddr(d);
    const metaBits = [];
    if(d.ip) metaBits.push(d.ip);
    if(d.hostname && d.hostname !== d.ip) metaBits.push(d.hostname);
    if(d.pixel_count != null) metaBits.push(`${d.pixel_count}px${d.rgbw_led ? ' RGBW' : ''}`);
    if(d.wifi_rssi != null) metaBits.push(`${d.wifi_rssi} dBm`);
    let badgeHtml = '';
    let actionHtml = '';
    if(d.status === 'ip_changed'){
      badgeHtml = `<span class="wd-badge is-warn">IP changed: ${escHtml(d.matched_device_ip || '?')} → ${escHtml(targetAddr)}</span>`;
      actionHtml = `<button type="button" class="btn primary" data-wd-act="heal" data-wd-idx="${idx}">Update IP (${escHtml(d.matched_device_name || d.matched_device_id)})</button>`;
    }else if(d.status === 'new'){
      badgeHtml = `<span class="wd-badge is-new">New Tube</span>`;
      actionHtml = `
        <button type="button" class="btn primary" data-wd-act="add" data-wd-idx="${idx}">Add</button>
        <button type="button" class="btn" data-wd-act="add_provision" data-wd-idx="${idx}" title="Add tube and push 36px SK6812 RGBW defaults">Add &amp; Provision</button>
      `;
    }else{
      const on = d.matched_device_online !== false;
      badgeHtml = `<span class="wd-badge ${on ? 'is-ok' : 'is-off'}">${on ? 'Matched · Online' : 'Matched · Offline'}</span>`;
      if(!on && d.matched_device_id){
        actionHtml = `<button type="button" class="btn" data-wd-act="connect" data-wd-idx="${idx}">Connect</button>`;
      }
    }
    return `
      <div class="wd-row">
        <div class="wd-info">
          <div class="wd-name">${escHtml(d.wled_name || d.hostname || d.ip || 'WLED')} ${badgeHtml}</div>
          <div class="wd-meta">${escHtml(metaBits.join(' · '))}</div>
        </div>
        <div class="wd-actions">${actionHtml}</div>
      </div>
    `;
  }).join('') : `<div class="status" style="padding:4px 0">No WLED devices answered mDNS (_wled._tcp.local.) on this network. Make sure your laptop is on the tubes' Wi-Fi/LAN and mDNS is enabled in WLED Wi-Fi settings.</div>`;

  panel.hidden = false;
  panel.innerHTML = `
    <div class="wd-head">
      <div class="wd-title">mDNS Tube Discovery · <span class="status">${escHtml(summaryParts.join(' · '))}</span></div>
      <div class="wd-head-actions">
        <label class="wd-chk" title="Save .local mDNS hostname instead of IPv4 address (prevents DHCP IP drift when mDNS is reliable)">
          <input type="checkbox" id="wdUseMdnsChk" ${wledDiscoveryState.useMdnsHost ? 'checked' : ''}> Use .local
        </label>
        <button type="button" class="tgl ${wledDiscoveryState.scanOnStartup ? 'on' : ''}" id="wdAutoScanBtn" title="Automatically browse mDNS for WLED tubes &amp; auto-heal changed IPs on LedFx startup">Auto-Scan on Startup ${wledDiscoveryState.scanOnStartup ? 'ON' : 'OFF'}</button>
        ${changed.length > 1 ? `<button type="button" class="btn primary" id="wdHealAllBtn">Update All Changed IPs (${changed.length})</button>` : ''}
        <button type="button" class="btn" id="wdCloseBtn" title="Hide discovery results">×</button>
      </div>
    </div>
    <div class="wd-list">${rowsHtml}</div>
  `;

  panel.querySelector('#wdUseMdnsChk')?.addEventListener('change', e => {
    wledDiscoveryState.useMdnsHost = !!e.currentTarget.checked;
    renderWledDiscoveryPanel();
  });
  panel.querySelector('#wdCloseBtn')?.addEventListener('click', () => {
    panel.hidden = true;
  });
  panel.querySelector('#wdAutoScanBtn')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    const next = !wledDiscoveryState.scanOnStartup;
    btn.disabled = true;
    try{
      await api('/config', {method:'PUT', body: JSON.stringify({scan_on_startup: next})});
      wledDiscoveryState.scanOnStartup = next;
      toast(next ? 'WLED auto-discovery on startup enabled' : 'WLED auto-discovery on startup disabled');
      renderWledDiscoveryPanel();
    }catch(err){
      toast('Failed to update scan_on_startup: ' + err.message, true);
    }finally{
      btn.disabled = false;
    }
  });
  panel.querySelector('#wdHealAllBtn')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = `Updating ${changed.length}...`;
    try{
      const payload = changed.map(d => ({
        device_id: d.matched_device_id,
        address: _pickDiscoveryAddr(d),
      }));
      const res = await api('/wled/discover', {
        method: 'POST',
        body: JSON.stringify({ action: 'heal_all', items: payload }),
      });
      const results = res?.data?.results || [];
      const okCnt = results.filter(r => r.ok).length;
      if(typeof loadDevices === 'function') await loadDevices();
      toast(`Updated ${okCnt}/${payload.length} tube IP(s)`);
      await scanWledTubes($('#scanWledBtn'));
    }catch(err){
      toast('Bulk IP update failed: ' + err.message, true);
      btn.disabled = false;
    }
  });
  panel.querySelectorAll('[data-wd-act]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const act = btn.dataset.wdAct;
      const item = items[Number(btn.dataset.wdIdx)];
      if(!item) return;
      const addr = _pickDiscoveryAddr(item);
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = act === 'heal' ? 'Updating...' : (act === 'connect' ? 'Connecting...' : 'Adding...');
      try{
        if(act === 'heal'){
          const res = await api('/wled/discover', {
            method: 'POST',
            body: JSON.stringify({ action: 'heal', device_id: item.matched_device_id, address: addr }),
          });
          const data = res?.data || res;
          if(typeof loadDevices === 'function') await loadDevices();
          toast(`Updated ${item.matched_device_name || item.matched_device_id} → ${addr}${data?.online ? ' (online)' : ''}`);
          item.status = 'matched';
          item.matched_device_ip = addr;
          item.matched_device_online = !!data?.online;
          renderWledDiscoveryPanel();
        }else if(act === 'connect'){
          const res = await api(`/devices/${item.matched_device_id}`, {method:'POST', body:'{}'});
          if(typeof loadDevices === 'function') await loadDevices();
          item.matched_device_online = res?.online !== false;
          toast(item.matched_device_online ? `Connected ${item.matched_device_name || item.matched_device_id}` : 'Tube still unreachable', !item.matched_device_online);
          renderWledDiscoveryPanel();
        }else if(act === 'add' || act === 'add_provision'){
          const provision = act === 'add_provision';
          const res = await api('/wled/discover', {
            method: 'POST',
            body: JSON.stringify({
              action: 'add',
              address: addr,
              name: item.wled_name || undefined,
              provision,
            }),
          });
          const data = res?.data || res;
          if(typeof loadDevices === 'function') await loadDevices();
          if(typeof loadVirtuals === 'function') await loadVirtuals();
          if(provision && !data?.provisioned){
            toast(`Added ${data?.name || item.wled_name || addr}, but provisioning failed: ${data?.provision_error || 'unreachable'}`, true);
          }else{
            toast(`Added ${data?.name || item.wled_name || addr}${data?.provisioned ? ' & provisioned 36px RGBW defaults' : ''}`);
          }
          item.status = 'matched';
          item.matched_device_id = data?.device_id || null;
          item.matched_device_name = data?.name || item.wled_name;
          item.matched_device_ip = data?.ip_address || addr;
          item.matched_device_online = data?.online !== false;
          renderWledDiscoveryPanel();
        }
      }catch(err){
        toast(`Action failed: ${err.message}`, true);
        btn.disabled = false;
        btn.textContent = prevText;
      }
    });
  });
}

async function scanWledTubes(triggerBtn){
  const prevText = triggerBtn ? triggerBtn.textContent : '';
  if(triggerBtn){
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Scanning mDNS...';
  }
  try{
    const res = await api('/wled/discover?timeout=2.5');
    const data = res?.data || res || {};
    wledDiscoveryState.devices = Array.isArray(data.devices) ? data.devices : [];
    wledDiscoveryState.scanOnStartup = !!data.scan_on_startup;
    renderWledDiscoveryPanel();
    const changedCnt = wledDiscoveryState.devices.filter(d => d.status === 'ip_changed').length;
    const newCnt = wledDiscoveryState.devices.filter(d => d.status === 'new').length;
    if(!wledDiscoveryState.devices.length){
      toast('No WLED tubes found via mDNS');
    }else if(changedCnt || newCnt){
      toast(`Found ${wledDiscoveryState.devices.length} WLED tube(s): ${changedCnt} IP changed, ${newCnt} new`);
    }else{
      toast(`Found ${wledDiscoveryState.devices.length} WLED tube(s) — all matched`);
    }
  }catch(err){
    toast('mDNS scan failed: ' + err.message, true);
  }finally{
    if(triggerBtn){
      triggerBtn.disabled = false;
      triggerBtn.textContent = prevText;
    }
  }
}

$('#scanWledBtn')?.addEventListener('click', e => scanWledTubes(e.currentTarget));

$('#bulkFwApplyBtn')?.addEventListener('click', async e => {
  const onlineTubes = getWledTubes().filter(([, d]) => d && d.online !== false);
  if(!onlineTubes.length){ toast('No online WLED tubes to write to', true); return; }
  const settings = readBulkFwPayload();
  const summaryLines = [
    `Write WLED firmware settings to flash on ${onlineTubes.length} online tube(s)?`,
    `RT γ: ${settings.realtime_gamma_disabled ? 'OFF' : 'ON'} · MaxBri: ${settings.force_max_brightness ? 'ON' : 'OFF'} · NoSleep: ${settings.wifi_sleep_disabled ? 'ON' : 'OFF'} · ABL: ${settings.max_current_ma > 0 ? settings.max_current_ma + 'mA' : 'OFF (0mA)'} · Timeout: ${settings.realtime_timeout_s}s`,
  ];
  if(!bulkFwLoaded) summaryLines.push('Note: You have not read live settings from tubes yet — defaults will be written.');
  const ok = typeof uiConfirm === 'function'
    ? await uiConfirm(summaryLines.join('\n'), { title: 'Write WLED Flash Settings', okText: `Write ${onlineTubes.length} Tubes`, danger: !bulkFwLoaded || settings.max_current_ma === 0 })
    : confirm(summaryLines.join('\n'));
  if(!ok) return;
  const btn = e.currentTarget;
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = `Writing ${onlineTubes.length} tubes...`;
  try{
    const results = await Promise.allSettled(
      onlineTubes.map(async ([id]) => {
        const res = await api(`/devices/${id}/wled_info`, {method:'PUT', body: JSON.stringify({settings})});
        const info = res?.data || res;
        if(info && typeof info === 'object') wledDiagCache[id] = info;
      })
    );
    const okCnt = results.filter(r => r.status === 'fulfilled').length;
    const fail = results.length - okCnt;
    renderPhysicalTubes();
    if(fail){
      toast(`Wrote WLED firmware settings to ${okCnt}/${onlineTubes.length} tubes (${fail} failed)`, true);
    }else{
      toast(`Wrote WLED firmware settings to all ${okCnt} online tubes (reboot recommended if Wi-Fi sleep changed)`);
    }
  }finally{
    btn.disabled = false;
    btn.textContent = prevText;
  }
});

$('#bulkFwRebootBtn')?.addEventListener('click', async e => {
  const onlineTubes = getWledTubes().filter(([, d]) => d && d.online !== false);
  if(!onlineTubes.length){ toast('No online WLED tubes to reboot', true); return; }
  const ok = typeof uiConfirm === 'function'
    ? await uiConfirm(`Reboot all ${onlineTubes.length} online WLED tubes now?`, { title: 'Reboot Online WLED Tubes', okText: 'Reboot All', danger: true })
    : confirm(`Reboot all ${onlineTubes.length} online WLED tubes now?`);
  if(!ok) return;
  const btn = e.currentTarget;
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = `Rebooting ${onlineTubes.length}...`;
  try{
    const results = await Promise.allSettled(
      onlineTubes.map(([id]) => api(`/devices/${id}/wled_info`, {method:'POST', body: JSON.stringify({action:'reboot'})}))
    );
    const ok = results.filter(r => r.status === 'fulfilled').length;
    toast(`Sent reboot to ${ok}/${onlineTubes.length} WLED tubes`);
  }finally{
    btn.disabled = false;
    btn.textContent = prevText;
  }
});

function renderVirtualsList(){
  syncVirtSubtabs();
  renderPhysicalTubes();
  if(typeof window.renderDmxVirtuals === 'function') window.renderDmxVirtuals();
}

$('#virtViewSeg')?.addEventListener('click', e => {
  const b = e.target.closest('button[data-vv]');
  if(!b) return;
  virtViewMode = b.dataset.vv;
  syncVirtSubtabs();
});

async function loadVirtuals(){
  try{
    const data = await api('/virtuals');
    const virtuals = data.virtuals || data;
    virtualsCache = virtuals || {};
    renderVirtualsList();
    refreshArranger();
    if(typeof syncVisSubscription === 'function') syncVisSubscription();
    if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
    if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    if(typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview();
  }catch(e){
    if($('#physicalTubesGrid')) $('#physicalTubesGrid').innerHTML = `<div class="empty">Failed to load virtuals: ${escHtml(e?.message || e)}</div>`;
  }
}

// ---- Live Hardware Health Strip in Header ----
function formatHealthAge(sec){
  if(sec === null || sec === undefined || !Number.isFinite(Number(sec))) return '';
  const s = Math.max(0, Number(sec));
  if(s < 1) return `${Math.round(s * 1000)}ms`;
  if(s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if(m < 60) return `${m}m ${Math.round(s % 60)}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function shortTubeLabel(id, d){
  const name = String(d?.config?.name || id || '');
  const m = name.match(/(\d{1,3})$/) || String(id || '').match(/(\d{1,3})$/);
  if(m) return m[1];
  return name.slice(0, 3).toUpperCase() || '?';
}

function classifyTubeHealth(d, diag){
  if(!d || d.online === false) return 'off';
  const h = d.health || {};
  const fps = Number(h.fps || 0);
  const targetFps = Number(h.target_fps || d.config?.refresh_rate || 0);
  const drops = Number(h.dropped_frames || 0);
  const weakRssi = !!(diag && diag.online && diag.wifi_rssi !== null && diag.wifi_rssi !== undefined && Number(diag.wifi_rssi) < -75);
  const dblGamma = !!(diag && diag.online && diag.double_gamma_warning);
  const lowFps = fps > 0.5 && targetFps > 0 && fps < targetFps * 0.65;
  if(drops > 0 || weakRssi || dblGamma || lowFps) return 'warn';
  if(fps > 0.5) return 'live';
  return 'idle';
}

function buildTubeHealthTooltip(id, d, diag, layoutName){
  const name = d?.config?.name || id;
  const ip = d?.config?.ip_address || '';
  const h = d?.health || {};
  const online = d?.online !== false;
  const lines = [`${name}${ip ? ` (${ip})` : ''}${layoutName ? ` · ${layoutName}` : ''} · ${online ? 'Online' : 'Offline'}`];
  if(!online){
    const reason = h.offline_reason || 'Unreachable';
    const offAge = formatHealthAge(h.offline_age_s);
    lines.push(`Reason: ${reason}${offAge ? ` (${offAge} ago)` : ''}`);
    const pktAge = formatHealthAge(h.last_packet_age_s);
    if(pktAge) lines.push(`Last packet: ${pktAge} ago`);
  }else{
    const fps = Number(h.fps || 0);
    const targetFps = Number(h.target_fps || d?.config?.refresh_rate || 0);
    const drops = Number(h.dropped_frames || 0);
    const pktAge = formatHealthAge(h.last_packet_age_s);
    const fpsTxt = fps > 0.5 ? `${fps.toFixed(0)}/${targetFps || '?'} fps` : 'idle (0 fps)';
    lines.push(`Stream: ${fpsTxt} · Drops: ${drops}${pktAge ? ` · Last pkt ${pktAge} ago` : ''}`);
  }
  if(diag && diag.online){
    const bits = [];
    if(diag.version) bits.push(`WLED v${diag.version}`);
    if(diag.wifi_rssi !== null && diag.wifi_rssi !== undefined){
      const sig = diag.wifi_signal !== null && diag.wifi_signal !== undefined ? ` (${diag.wifi_signal}%)` : '';
      bits.push(`Wi-Fi ${diag.wifi_rssi} dBm${sig}`);
    }
    if(diag.wled_fps !== null && diag.wled_fps !== undefined) bits.push(`WLED ${diag.wled_fps} fps`);
    if(bits.length) lines.push(bits.join(' · '));
    if(diag.double_gamma_warning) lines.push('Warning: Double gamma active (LedFx + WLED)');
  }
  lines.push(d?.type === 'wled' ? 'Click to open WLED FW drawer' : 'Click to open tube calibration');
  return lines.join('\n');
}

function jumpToTubeFirmwareDrawer(id){
  const tabBtn = document.querySelector('#tabs button[data-t="virtuals"]');
  if(tabBtn) tabBtn.click();
  virtViewMode = 'tubes';
  syncVirtSubtabs();
  const d = (devicesCache || {})[id];
  const isWled = d?.type === 'wled';
  activeTubeAdv = { id, tab: isWled ? 'fw' : 'cal' };
  renderPhysicalTubes();
  const card = document.querySelector(`#physicalTubesGrid .tube-card[data-tube-id="${CSS.escape(id)}"]`);
  if(card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  if(isWled && (!wledDiagCache[id] || !wledDiagCache[id].online)){
    fetchWledDiag(id).then(() => {
      if(activeTubeAdv.id === id) renderPhysicalTubes();
    });
  }
}

function getActiveLayoutHealthTubes(){
  const allTubes = typeof getTubeDevices === 'function' ? getTubeDevices() : [];
  if(!allTubes.length) return { tubes: [], activeMap: null };
  const hasLayouts = typeof layoutsCache !== 'undefined' && layoutsCache && Object.keys(layoutsCache).length > 0;
  if(hasLayouts && typeof getUsedActiveDevices === 'function'){
    const activeMap = getUsedActiveDevices();
    return {
      tubes: allTubes.filter(([id]) => activeMap.has(id)),
      activeMap,
    };
  }
  return { tubes: allTubes, activeMap: null };
}

function renderHeaderHealthStrip(){
  const host = $('#hdrHealthStrip');
  if(!host) return;
  const { tubes, activeMap } = getActiveLayoutHealthTubes();
  if(!tubes.length){
    host.hidden = true;
    host.innerHTML = '';
    return;
  }
  let onlineCnt = 0;
  let warnCnt = 0;
  let totalDrops = 0;
  let worstRssi = null;
  let firstOff = null;
  const chipsHtml = tubes.map(([id, d]) => {
    const diag = wledDiagCache[id];
    const cls = classifyTubeHealth(d, diag);
    if(cls !== 'off') onlineCnt++;
    else if(!firstOff) firstOff = [id, d];
    if(cls === 'warn') warnCnt++;
    totalDrops += Number(d?.health?.dropped_frames || 0);
    if(diag && diag.online && diag.wifi_rssi !== null && diag.wifi_rssi !== undefined){
      const r = Number(diag.wifi_rssi);
      if(worstRssi === null || r < worstRssi) worstRssi = r;
    }
    const lbl = shortTubeLabel(id, d);
    const layoutName = activeMap ? (activeMap.get(id) || '') : '';
    const tip = buildTubeHealthTooltip(id, d, diag, layoutName);
    return `<button type="button" class="hh-chip is-${cls}" data-hh-id="${escHtml(id)}" title="${escHtml(tip)}"><span class="hh-dot"></span>${escHtml(lbl)}</button>`;
  }).join('');

  const total = tubes.length;
  const sumCls = onlineCnt === 0 ? 'is-bad' : ((onlineCnt < total || warnCnt > 0) ? 'is-warn' : 'is-ok');
  const sumTip = `${onlineCnt}/${total} tubes online${warnCnt ? ` · ${warnCnt} warning(s)` : ''}${totalDrops ? ` · ${totalDrops} dropped frame(s)` : ''}${worstRssi !== null ? ` · min Wi-Fi ${worstRssi} dBm` : ''}\nClick to open Physical Tubes`;

  let metaHtml = '';
  if(onlineCnt < total && firstOff){
    const [offId, offDev] = firstOff;
    const offCount = total - onlineCnt;
    const offReason = offDev?.health?.offline_reason || 'offline';
    const offAge = formatHealthAge(offDev?.health?.offline_age_s);
    const shortReason = offReason.length > 26 ? `${offReason.slice(0, 25)}…` : offReason;
    const txt = offCount === 1
      ? `${shortTubeLabel(offId, offDev)}: ${shortReason}${offAge ? ` (${offAge})` : ''}`
      : `${offCount} offline${offAge ? ` · ${offAge}` : ''}`;
    metaHtml = `<span class="hh-meta is-bad" title="${escHtml(offReason)}">${escHtml(txt)}</span>`;
  }else if(totalDrops > 0){
    metaHtml = `<span class="hh-meta is-warn">${totalDrops} drop${totalDrops === 1 ? '' : 's'}</span>`;
  }else if(worstRssi !== null){
    const rCls = worstRssi < -75 ? 'is-warn' : '';
    metaHtml = `<span class="hh-meta ${rCls}">${worstRssi} dBm</span>`;
  }

  host.hidden = false;
  host.innerHTML = `<button type="button" class="hh-sum ${sumCls}" data-hh-all="1" title="${escHtml(sumTip)}">${onlineCnt}/${total}</button><div class="hh-chips">${chipsHtml}</div>${metaHtml}`;
  host.querySelector('[data-hh-all]')?.addEventListener('click', () => {
    const tabBtn = document.querySelector('#tabs button[data-t="virtuals"]');
    if(tabBtn) tabBtn.click();
    virtViewMode = 'tubes';
    syncVirtSubtabs();
  });
  host.querySelectorAll('[data-hh-id]').forEach(btn => {
    btn.addEventListener('click', () => jumpToTubeFirmwareDrawer(btn.dataset.hhId));
  });
}

let _healthPollBusy = false;
async function pollDeviceHealth(){
  if(_healthPollBusy || typeof HOST === 'undefined' || !HOST) return;
  if(typeof document !== 'undefined' && document.hidden) return;
  if(typeof ws !== 'undefined' && (!ws || ws.readyState !== WebSocket.OPEN)) return;
  _healthPollBusy = true;
  try{
    const proto = typeof _apiProto === 'function' ? _apiProto() : (location.protocol === 'https:' ? 'https' : 'http');
    const res = await fetch(`${proto}://${HOST}/api/devices`);
    if(!res.ok) return;
    const data = await res.json();
    const devs = data?.devices || {};
    let onlineChanged = false;
    for(const [id, d] of Object.entries(devs)){
      const prev = devicesCache[id];
      if(!prev || prev.online !== d.online){
        onlineChanged = true;
      }
      if(prev){
        prev.online = d.online;
        prev.health = d.health;
        if(Array.isArray(d.active_virtuals)) prev.active_virtuals = d.active_virtuals;
      }else{
        devicesCache[id] = d;
      }
    }
    if(onlineChanged){
      if(typeof invalidateTubeDevicesCache === 'function') invalidateTubeDevicesCache();
      const grid = $('#physicalTubesGrid');
      const activeEl = document.activeElement;
      const isEditingCard = !!(grid && activeEl && grid.contains(activeEl) && /^(INPUT|SELECT|TEXTAREA)$/.test(activeEl.tagName));
      if(!isEditingCard) renderPhysicalTubes();
    }
    renderHeaderHealthStrip();
  }catch(_e){
    // Ignore transient poll errors; WS reconnect handles connectivity state.
  }finally{
    _healthPollBusy = false;
  }
}

window.renderHeaderHealthStrip = renderHeaderHealthStrip;
window.jumpToTubeFirmwareDrawer = jumpToTubeFirmwareDrawer;
window.formatHealthAge = formatHealthAge;
window.shortTubeLabel = shortTubeLabel;
window.classifyTubeHealth = classifyTubeHealth;
window.buildTubeHealthTooltip = buildTubeHealthTooltip;

if(typeof window !== 'undefined' && typeof setInterval === 'function'){
  setInterval(pollDeviceHealth, 4000);
}
