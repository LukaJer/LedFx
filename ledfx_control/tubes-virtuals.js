// Tubes & Virtuals tab UI (Tube Virtuals / Physical Tubes subtabs + DMX filter + RGBW/Gamma & WLED Firmware UI).
// Extracted from scenes-virtuals.js for maintainability.

let virtViewMode = 'virtuals';
let layoutVirtDmxOnly = true;
const wledDiagCache = {};
let bulkCalInitialized = false;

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
function applyLayoutVirtDmxFilter(){
  document.querySelectorAll('#layoutVirtualsBox [data-lvirt]').forEach(btn => {
    const vid = btn.dataset.lvirt || '';
    if(!vid) return;
    btn.hidden = layoutVirtDmxOnly && !isDmxVirtualId(vid);
  });
}
$('#layoutVirtDmxOnlyBtn')?.addEventListener('click', () => {
  layoutVirtDmxOnly = !layoutVirtDmxOnly;
  $('#layoutVirtDmxOnlyBtn').classList.toggle('on', layoutVirtDmxOnly);
  applyLayoutVirtDmxFilter();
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
  return tubes.filter(([, d]) => d && d.type === 'wled');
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
  const noGc = !!$('#bulkFwNoGcBtn')?.classList.contains('on');
  const maxBri = !!$('#bulkFwMaxBriBtn')?.classList.contains('on');
  const noSleep = !!$('#bulkFwNoSleepBtn')?.classList.contains('on');
  const gamma = readNumInput($('#bulkFwGamma'), 2.8, 1.0, 3.0);
  const maxPwr = Math.round(readNumInput($('#bulkFwMaxPwr'), 0, 0, 65000));
  if($('#bulkFwNoGcBtn')) $('#bulkFwNoGcBtn').textContent = `Disable RT γ: ${noGc ? 'ON' : 'OFF'}`;
  if($('#bulkFwMaxBriBtn')) $('#bulkFwMaxBriBtn').textContent = `Force Max Bri: ${maxBri ? 'ON' : 'OFF'}`;
  if($('#bulkFwNoSleepBtn')) $('#bulkFwNoSleepBtn').textContent = `Disable Wi-Fi Sleep: ${noSleep ? 'ON' : 'OFF'}`;
  if($('#bulkFwGammaVal')) $('#bulkFwGammaVal').textContent = gamma.toFixed(1);
  const sum = $('#wledFwBulkSummary');
  if(sum){
    if(!bulkFwLoaded){
      sum.textContent = "Not loaded — click 'Read WLED Info' to inspect live /json/cfg";
    }else{
      const parts = [
        `RT γ ${noGc ? 'OFF' : 'ON'}`,
        `MaxBri ${maxBri ? 'ON' : 'OFF'}`,
        `NoSleep ${noSleep ? 'ON' : 'OFF'}`,
        maxPwr > 0 ? `ABL ${maxPwr}mA` : 'ABL OFF',
      ];
      sum.textContent = parts.join(' · ');
    }
  }
}

function populateBulkFwFromDiag(info){
  if(!info || !info.online) return;
  $('#bulkFwNoGcBtn')?.classList.toggle('on', !!info.realtime_gamma_disabled);
  $('#bulkFwMaxBriBtn')?.classList.toggle('on', !!info.force_max_brightness);
  $('#bulkFwNoSleepBtn')?.classList.toggle('on', !!info.wifi_sleep_disabled);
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
    realtime_gamma_disabled: !!$('#bulkFwNoGcBtn')?.classList.contains('on'),
    force_max_brightness: !!$('#bulkFwMaxBriBtn')?.classList.contains('on'),
    wifi_sleep_disabled: !!$('#bulkFwNoSleepBtn')?.classList.contains('on'),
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
      if(diag.wifi_sleep_disabled) extra.push('NoSleep');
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
      return info;
    }
  }catch(err){
    wledDiagCache[id] = { online: false, error: err.message };
  }
  return wledDiagCache[id];
}

function readCardFwPayload(card){
  return {
    realtime_gamma_disabled: !!card.querySelector('[data-fw-act="no_gc"]')?.classList.contains('on'),
    force_max_brightness: !!card.querySelector('[data-fw-act="max_bri"]')?.classList.contains('on'),
    wifi_sleep_disabled: !!card.querySelector('[data-fw-act="no_sleep"]')?.classList.contains('on'),
    auto_white_mode_id: Math.round(readNumInput(card.querySelector('[data-fw-field="auto_white_mode_id"]'), 2, 0, 4)),
    gamma_val: readNumInput(card.querySelector('[data-fw-field="gamma_val"]'), 2.8, 1.0, 3.0),
    gamma_color: !!card.querySelector('[data-fw-act="gc_col"]')?.classList.contains('on'),
    gamma_brightness: !!card.querySelector('[data-fw-act="gc_bri"]')?.classList.contains('on'),
    max_current_ma: Math.round(readNumInput(card.querySelector('[data-fw-field="max_current_ma"]'), 0, 0, 65000)),
    realtime_timeout_s: readNumInput(card.querySelector('[data-fw-field="realtime_timeout_s"]'), 2.5, 0.1, 65.0),
  };
}

function renderPhysicalTubes(){
  const grid = $('#physicalTubesGrid');
  if(!grid) return;
  // Snapshot open <details> drawers per tube so Load/Write/Save doesn't snap them shut
  const openDrawers = new Set();
  grid.querySelectorAll('.vcard[data-tube-id]').forEach(card => {
    const tid = card.dataset.tubeId;
    card.querySelectorAll('details.tube-cal-details').forEach((det, idx) => {
      if(det.open) openDrawers.add(`${tid}::${idx}`);
    });
  });
  const tubes = typeof getTubeDevices === 'function'
    ? getTubeDevices()
    : Object.entries(devicesCache || {}).filter(([, d]) => d && d.type !== 'dummy');
  if(!tubes.length){
    grid.innerHTML = '<div class="empty">No physical tubes loaded yet.</div>';
    return;
  }
  initBulkCalFromTubes(tubes);

  grid.innerHTML = tubes.map(([id, d]) => {
    const cfg = d?.config || {};
    const online = d?.online !== false;
    const devVirt = virtualsCache[id];
    const active = devVirt ? !!devVirt.active : online;
    const activeIn = Array.isArray(d?.active_virtuals) && d.active_virtuals.length
      ? d.active_virtuals.map(vid => `<span class="layout-pill">${escHtml(virtualsCache[vid]?.config?.name || vid)}</span>`).join('')
      : '<span class="status">no active virtual</span>';
    const invRot = typeof getTubeInvRot === 'function' ? getTubeInvRot(id) : false;
    const syncMode = cfg.sync_mode || 'DDP';
    const isWled = d?.type === 'wled';
    const whiteMode = cfg.white_mode || 'None';
    const whiteGainPct = Math.round(Number(cfg.white_gain ?? 1.0) * 100);
    const whiteTint = cfg.white_tint || 'neutral';
    const outputGamma = Number(cfg.output_gamma ?? 1.0);
    const blackCrushPct = Number(cfg.black_crush ?? 0.0) * 100;
    const ditherOn = !!cfg.temporal_dither;
    const diag = wledDiagCache[id];
    const fwLoaded = !!(diag && diag.online);
    const fwNoGc = fwLoaded ? !!diag.realtime_gamma_disabled : true;
    const fwMaxBri = fwLoaded ? !!diag.force_max_brightness : true;
    const fwNoSleep = fwLoaded ? !!diag.wifi_sleep_disabled : true;
    const fwRgbwm = fwLoaded && diag.auto_white_mode_id !== undefined ? Number(diag.auto_white_mode_id) : 2;
    const fwGamma = fwLoaded && diag.gamma_val !== undefined ? Number(diag.gamma_val) : 2.8;
    const fwGcCol = fwLoaded ? diag.gamma_color !== false : true;
    const fwGcBri = fwLoaded ? !!diag.gamma_brightness : false;
    const fwMaxPwr = fwLoaded && diag.max_current_ma !== undefined ? Math.round(Number(diag.max_current_ma)) : 0;
    const fwTimeout = fwLoaded && diag.realtime_timeout_s !== undefined ? Number(diag.realtime_timeout_s) : 2.5;

    return `
    <div class="vcard" data-tube-id="${escHtml(id)}" data-tube-type="${escHtml(d?.type || '')}">
      <div class="row">
        <div>
          <div class="vname">${escHtml(cfg.name || id)}</div>
          <div class="veffect">${escHtml(id)} · <span style="color:${online?'var(--ok)':'var(--bad)'}">${online?'online':'offline'}</span> · ${Number(cfg.pixel_count)||36}px</div>
        </div>
        <div class="switch ${active?'on':''}" data-tube-act="switch" title="Enable/disable device virtual"><i></i></div>
      </div>
      ${renderTubeCalBadges(cfg, diag)}
      <div class="layout-card-tubes" style="margin-top:6px">${activeIn}</div>
      <div class="tube-card-fields">
        <label>Name<input type="text" data-tube-field="name" value="${escHtml(cfg.name || id)}"></label>
        <label>IP / Host<input type="text" data-tube-field="ip_address" value="${escHtml(cfg.ip_address || '')}"></label>
        <label>Refresh (Hz)<input type="number" min="10" max="120" data-tube-field="refresh_rate" value="${Number(cfg.refresh_rate) || 62}"></label>
        <label>Center Offset<input type="number" min="0" max="35" data-tube-field="center_offset" value="${Number(cfg.center_offset) || 0}"></label>
        <label>Sync Mode
          <select data-tube-field="sync_mode">
            ${['DDP','UDP','E131'].map(m => `<option value="${m}" ${syncMode===m?'selected':''}>${m}</option>`).join('')}
          </select>
        </label>
        <label style="justify-content:flex-end">
          <button type="button" class="tgl ${invRot?'on':''}" data-tube-act="invrot" title="Mark this tube as having inverted 4-bar rotation (bars 3→0)">${invRot?'Inv Rotation ON':'Inv Rotation OFF'}</button>
        </label>
      </div>
      <details class="tube-cal-details">
        <summary>Output &amp; RGBW Calibration (LedFx)</summary>
        <div class="tube-cal-card-grid">
          ${isWled || d?.type === 'ddp' ? `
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
          <label>White Gain <span class="val" data-tube-val="white_gain">${whiteGainPct}%</span>
            <input type="range" min="0" max="100" step="5" data-tube-field="white_gain" value="${whiteGainPct}">
          </label>` : ''}
          <label>Output Gamma <span class="val" data-tube-val="output_gamma">${outputGamma.toFixed(1)}</span>
            <input type="range" min="0.5" max="3.5" step="0.1" data-tube-field="output_gamma" value="${outputGamma.toFixed(1)}">
          </label>
          <label>Black Crush <span class="val" data-tube-val="black_crush">${blackCrushPct.toFixed(1)}%</span>
            <input type="range" min="0" max="25" step="0.5" data-tube-field="black_crush" value="${blackCrushPct.toFixed(1)}">
          </label>
          <label style="justify-content:flex-end">
            <button type="button" class="tgl ${ditherOn?'on':''}" data-tube-act="dither" title="4-phase ordered temporal dithering on non-zero channels">${ditherOn?'Dither ON':'Dither OFF'}</button>
          </label>
        </div>
      </details>
      ${isWled ? `
      <details class="tube-cal-details">
        <summary>WLED Firmware (Device Flash)${fwLoaded ? ` · v${escHtml(diag.version || '')}` : ''}</summary>
        <div class="tube-cal-card-grid">
          <label>Realtime γ (no-gc)
            <button type="button" class="tgl ${fwNoGc?'on':''}" data-fw-act="no_gc">${fwNoGc?'Disable RT γ: ON':'Disable RT γ: OFF'}</button>
          </label>
          <label>Realtime Bri (maxbri)
            <button type="button" class="tgl ${fwMaxBri?'on':''}" data-fw-act="max_bri">${fwMaxBri?'Force Max Bri: ON':'Force Max Bri: OFF'}</button>
          </label>
          <label>Wi-Fi Sleep
            <button type="button" class="tgl ${fwNoSleep?'on':''}" data-fw-act="no_sleep">${fwNoSleep?'No Sleep: ON':'No Sleep: OFF'}</button>
          </label>
          <label>Auto-White (rgbwm)
            <select data-fw-field="auto_white_mode_id">
              ${WLED_RGBWM_OPTIONS.map(([v, lbl]) => `<option value="${v}" ${fwRgbwm===v?'selected':''}>${escHtml(lbl)}</option>`).join('')}
            </select>
          </label>
          <label>WLED γ <span class="val" data-fw-val="gamma_val">${fwGamma.toFixed(1)}</span>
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
        </div>
        <div class="row2" style="margin:8px 0 0">
          <button type="button" class="btn" data-fw-act="load">Read WLED Info</button>
          <button type="button" class="btn primary" data-fw-act="write">Write to WLED</button>
          <button type="button" class="btn danger" data-fw-act="reboot">Reboot</button>
        </div>
      </details>` : ''}
      <div class="row2" style="margin:0">
        <button type="button" class="btn primary" data-tube-act="save">Save</button>
        <button type="button" class="btn" data-tube-act="reconnect">Reconnect</button>
        <button type="button" class="btn" data-tube-act="identify" title="Briefly flash this tube white">Identify</button>
        ${isWled ? '<button type="button" class="btn" data-tube-act="check_wled" title="Inspect WLED /json/cfg realtime gamma &amp; auto-white">Read WLED Info</button>' : ''}
      </div>
    </div>`;
  }).join('');

  grid.querySelectorAll('.vcard[data-tube-id]').forEach(card => {
    const id = card.dataset.tubeId;
    card.querySelectorAll('details.tube-cal-details').forEach((det, idx) => {
      if(openDrawers.has(`${id}::${idx}`)) det.open = true;
    });
    const isRgbwCapable = card.dataset.tubeType === 'wled' || card.dataset.tubeType === 'ddp';
    syncCardCalControls(card);

    card.querySelectorAll('[data-tube-field="white_mode"],[data-tube-field="white_gain"],[data-tube-field="output_gamma"],[data-tube-field="black_crush"],[data-fw-field="gamma_val"]').forEach(el => {
      el.addEventListener('input', () => syncCardCalControls(card));
      el.addEventListener('change', () => syncCardCalControls(card));
    });

    card.querySelector('[data-tube-act="dither"]')?.addEventListener('click', e => {
      const btn = e.currentTarget;
      const next = !btn.classList.contains('on');
      btn.classList.toggle('on', next);
      btn.textContent = next ? 'Dither ON' : 'Dither OFF';
    });

    const fwToggleLabels = {
      no_gc: ['Disable RT γ: ON', 'Disable RT γ: OFF'],
      max_bri: ['Force Max Bri: ON', 'Force Max Bri: OFF'],
      no_sleep: ['No Sleep: ON', 'No Sleep: OFF'],
      gc_col: ['Color γ', 'Color γ'],
      gc_bri: ['Bri γ', 'Bri γ'],
    };
    Object.entries(fwToggleLabels).forEach(([act, [onTxt, offTxt]]) => {
      card.querySelector(`[data-fw-act="${act}"]`)?.addEventListener('click', e => {
        const btn = e.currentTarget;
        const next = !btn.classList.contains('on');
        btn.classList.toggle('on', next);
        btn.textContent = next ? onTxt : offTxt;
      });
    });

    card.querySelector('[data-fw-act="load"]')?.addEventListener('click', async e => {
      const btn = e.currentTarget;
      const name = devicesCache[id]?.config?.name || id;
      btn.disabled = true;
      btn.textContent = 'Loading...';
      const info = await fetchWledDiag(id);
      renderPhysicalTubes();
      if(info?.online){
        toast(`Loaded WLED settings from ${name}`);
      }else{
        toast(`${name}: ${info?.error || 'WLED unreachable'}`, true);
      }
    });

    card.querySelector('[data-fw-act="write"]')?.addEventListener('click', async e => {
      const btn = e.currentTarget;
      const name = devicesCache[id]?.config?.name || id;
      const settings = readCardFwPayload(card);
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

    card.querySelector('[data-fw-act="reboot"]')?.addEventListener('click', async e => {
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
      btn.textContent = next ? 'Inv Rotation ON' : 'Inv Rotation OFF';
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
        output_gamma: readNumInput(card.querySelector('[data-tube-field="output_gamma"]'), 1.0, 0.5, 3.5),
        black_crush: readNumInput(card.querySelector('[data-tube-field="black_crush"]'), 0, 0, 25) / 100,
        temporal_dither: !!card.querySelector('[data-tube-act="dither"]')?.classList.contains('on'),
      };
      if(isRgbwCapable){
        patch.white_mode = card.querySelector('[data-tube-field="white_mode"]')?.value || 'None';
        patch.white_gain = readNumInput(card.querySelector('[data-tube-field="white_gain"]'), 100, 0, 100) / 100;
        patch.white_tint = card.querySelector('[data-tube-field="white_tint"]')?.value || 'neutral';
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
    card.querySelector('[data-tube-act="check_wled"]')?.addEventListener('click', async e => {
      const btn = e.currentTarget;
      const name = devicesCache[id]?.config?.name || id;
      btn.disabled = true;
      btn.textContent = 'Checking...';
      const info = await fetchWledDiag(id);
      if(info?.online) populateBulkFwFromDiag(info);
      renderPhysicalTubes();
      if(info?.online){
        toast(`${name}: WLED ${info.version || ''} · RT γ ${info.realtime_gamma_disabled ? 'OFF' : 'ON'} · Auto-W ${info.auto_white_mode || 'None'}`);
      }else{
        toast(`${name}: ${info?.error || 'WLED unreachable'}`, true);
      }
    });
  });
}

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
    if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
    if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    if(typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview();
  }catch(e){
    if($('#physicalTubesGrid')) $('#physicalTubesGrid').innerHTML = `<div class="empty">Failed to load virtuals: ${escHtml(e?.message || e)}</div>`;
  }
}
