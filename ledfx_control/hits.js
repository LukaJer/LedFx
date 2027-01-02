// ---- Hits (momentary & latchable Hold-to-FX pads via /api/virtuals_tools oneshot overlays & safe effect ramps) ----
const HITS = [
  { id:'hold-blackout', name:'Hold Blackout', short:'Blackout', kind:'hold-overlay', color:'#000000', cls:'hit-blackout', kbd:'Z', holdable:true },
  { id:'hold-dim',      name:'Hold Dim',      short:'Dim',      kind:'hold-dim',     cls:'hit-dim',     holdable:true },
  { id:'hold-blinder',  name:'Hold Blinder',  short:'Blinder',  kind:'hold-overlay', color:'#fff5e4', cls:'hit-blinder', kbd:'C', holdable:true },
  { id:'bloom',         name:'Bloom',         short:'Bloom',    kind:'oneshot',      color:'white', ramp:400, hold:100, fade:1200, cls:'hit-burst', holdable:false },
  { id:'punch',         name:'Palette Punch', short:'Punch',    kind:'punch',        cls:'hit-burst',   holdable:false },
  { id:'flash',         name:'Flash',         short:'Flash',    kind:'oneshot',      color:'white', ramp:10,  hold:150, fade:300,  cls:'hit-blinder', holdable:false },
  { id:'hold-strobe',   name:'Hold Strobe',   short:'Strobe',   kind:'strobe',       cls:'hit-strobe',  kbd:'X', holdable:true },
  { id:'hold-carve-strobe', name:'Carve Strobe', short:'Carve', kind:'overlay-fx',   cls:'hit-carve',   holdable:true },
  { id:'hold-sparkles', name:'Sparkles',      short:'Sparkles', kind:'overlay-fx',   cls:'hit-sparkle', holdable:true },
  { id:'hold-tint',     name:'Color Wash',    short:'Wash',     kind:'overlay-fx',   cls:'hit-tint',    holdable:true },
  { id:'buildup',       name:'Build Up',      short:'Build',    kind:'buildup',      cls:'hit-build',   kbd:'V', holdable:true },
  { id:'hit-scene',     name:'Hit Scene',     short:'Hit Scene',kind:'hit-scene',    cls:'hit-scene',   holdable:true },
];
const HIT_LATCH_SVG = '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M9.8 2.2l4 4-1.2 1.2-.9-.4-2.7 2.7.5 1.8-1.1 1.1-2.5-2.5-3.4 3.4-.9-.9 3.4-3.4-2.5-2.5 1.1-1.1 1.8.5 2.7-2.7-.4-.9 1.2-1.2z" fill="currentColor"/></svg>';
const DEFAULT_MASTER_VISIBLE_PADS = ['hold-blackout', 'hold-blinder', 'bloom', 'punch', 'hold-strobe', 'hold-carve-strobe', 'hold-sparkles', 'buildup', 'hit-scene'];
const DEFAULT_LAYOUT_VISIBLE_PADS = ['hold-blackout', 'hold-dim', 'hold-blinder', 'bloom', 'punch', 'hold-strobe', 'hold-sparkles', 'hit-scene'];
const DEFAULT_VISIBLE_PADS = [...DEFAULT_MASTER_VISIBLE_PADS];
const DEFAULT_FX_SETTINGS = {
  strobeColor: '#ffffff',
  strobeUsePalette: false,
  strobeRate: '1/4b',
  strobeFeel: 'punch',
  strobeBri: 100,
  linkDmxStrobe: false,
  carveRate: '1/4b',
  carveDuty: 35,
  sparkleColor: '#ffffff',
  sparkleUsePalette: false,
  sparkleCarve: false,
  sparkleSource: 'highs',
  sparkleGranularity: 'pixel',
  sparkleDensity: 35,
  tintColor: '#ff6600',
  tintUsePalette: true,
  tintOpacity: 45,
  blinderColor: '#fff5e4',
  blinderBri: 100,
  blinderFadeMs: 220,
  blinderLinkDmx: false,
  dimLevel: 15,
  flashColor: 'white',
  flashCustomColor: '#ffffff',
  flashBri: 100,
  flashFadeMs: 300,
  bloomColor: 'white',
  bloomCustomColor: '#ffffff',
  bloomBri: 100,
  bloomFadeMs: 1200,
  punchSlot: 'high_mid',
  punchAuto: true,
  punchColor: '#e84a0c',
  punchBri: 100,
  punchFadeMs: 250,
  buildBars: 4,
  buildPulses: true,
  buildDropFlash: true,
  buildFireQueue: false,
  visiblePads: [...DEFAULT_VISIBLE_PADS],
};
const hitSnapshots = {}, hitIntervals = {}, hitPressTokens = {}, buildUpState = {}, hitHoldPending = {}, activeOverlayHolds = {}, activeHoldMeta = {}, latchedHits = {}, masterActiveZones = {};
const FX_SETTINGS_KEY = 'ledfx_fx_pad_settings_v2';
const HIT_SYNC_KEY = 'ledfx_hit_sync_v1';
let fxPadSettingsMap = (() => {
  try{
    const raw = JSON.parse(localStorage.getItem(FX_SETTINGS_KEY) || 'null');
    if(raw && typeof raw === 'object') return raw;
  }catch(e){}
  return {};
})();
let hitSyncMap = (() => {
  try{
    const raw = JSON.parse(localStorage.getItem(HIT_SYNC_KEY) || 'null');
    if(raw && typeof raw === 'object') return raw;
  }catch(e){}
  return {};
})();
let liveHitSettingsScope = '__default__';

function fxZoneKey(zoneOverride){
  if(zoneOverride === '__default__' || zoneOverride === '__master__') return '__default__';
  return zoneOverride || (typeof activeDeckId !== 'undefined' && activeDeckId) || (typeof mainTargetZone !== 'undefined' && mainTargetZone) || '__default__';
}
function getDefaultVisiblePads(zoneOverride){
  const k = fxZoneKey(zoneOverride);
  return (k && k !== '__default__') ? DEFAULT_LAYOUT_VISIBLE_PADS : DEFAULT_MASTER_VISIBLE_PADS;
}
function getFxPadSettings(zoneOverride){
  const k = fxZoneKey(zoneOverride);
  const defRaw = fxPadSettingsMap['__default__'] || {};
  const zoneRaw = (k && k !== '__default__') ? (fxPadSettingsMap[k] || {}) : {};
  const merged = { ...DEFAULT_FX_SETTINGS, ...defRaw, ...zoneRaw };
  if(k && k !== '__default__'){
    merged.visiblePads = Array.isArray(zoneRaw.visiblePads) ? zoneRaw.visiblePads : [...DEFAULT_LAYOUT_VISIBLE_PADS];
  }else{
    merged.visiblePads = Array.isArray(defRaw.visiblePads) ? defRaw.visiblePads : [...DEFAULT_MASTER_VISIBLE_PADS];
  }
  // Legacy compat: if punchAuto was explicitly false without punchSlot set
  if(zoneRaw.punchAuto === false && !zoneRaw.punchSlot) merged.punchSlot = 'custom';
  else if(defRaw.punchAuto === false && !defRaw.punchSlot && !zoneRaw.punchSlot) merged.punchSlot = 'custom';
  return merged;
}
function setFxPadSetting(zoneKey, field, val){
  const k = zoneKey || '__default__';
  if(!fxPadSettingsMap[k] || typeof fxPadSettingsMap[k] !== 'object') fxPadSettingsMap[k] = {};
  fxPadSettingsMap[k][field] = val;
  saveFxPadSettings();
}
function saveFxPadSettings(skipServer){
  try{ localStorage.setItem(FX_SETTINGS_KEY, JSON.stringify(fxPadSettingsMap)); }catch(e){}
  if(!skipServer && typeof queueSaveLiveSettings === 'function'){
    queueSaveLiveSettings({ hitSettings: fxPadSettingsMap });
  }
}
function isLayoutHitSynced(zoneId){
  if(!zoneId) return true;
  return hitSyncMap[zoneId] !== false;
}
function setLayoutHitSynced(zoneId, synced){
  if(!zoneId) return;
  hitSyncMap[zoneId] = !!synced;
  saveHitSyncMap();
}
function saveHitSyncMap(skipServer){
  try{ localStorage.setItem(HIT_SYNC_KEY, JSON.stringify(hitSyncMap)); }catch(e){}
  if(!skipServer && typeof queueSaveLiveSettings === 'function'){
    queueSaveLiveSettings({ hitSync: hitSyncMap });
  }
}
function getSyncedHitZones(){
  // When Whole-Rig mode is active, target __rig__ exclusively so member zones don't
  // double-stack overlays or race DDP arbitration against rig-* virtuals.
  if(window.wholeRigState?.active && isLayoutHitSynced('__rig__')){
    return ['__rig__'];
  }
  const enabled = Object.entries(layoutsCache || {})
    .filter(([, p]) => p && p.enabled !== false)
    .map(([id]) => id);
  return !enabled.length
    ? ['']
    : (enabled.length === 1 ? [...enabled] : enabled.filter(id => isLayoutHitSynced(id)));
}
function isHitVisibleForZone(hitId, zoneId){
  const s = getFxPadSettings(zoneId || '__default__');
  const list = Array.isArray(s.visiblePads) ? s.visiblePads : DEFAULT_VISIBLE_PADS;
  return list.includes(hitId);
}
window.isLayoutHitSynced = isLayoutHitSynced;
window.setLayoutHitSynced = setLayoutHitSynced;
window.isHitVisibleForZone = isHitVisibleForZone;
window.getFxPadSettings = getFxPadSettings;

function applyLiveHitSettings(srv){
  if(!srv || typeof srv !== 'object') return;
  const srvHits = srv.hitSettings && typeof srv.hitSettings === 'object' ? srv.hitSettings : null;
  const srvSync = srv.hitSync && typeof srv.hitSync === 'object' ? srv.hitSync : null;
  const migKey = 'ledfx_hit_settings_migrated_v1';
  const alreadyMigrated = localStorage.getItem(migKey) === '1';
  const hasSrvHits = srvHits && Object.keys(srvHits).length > 0;
  const hasLocalHits = fxPadSettingsMap && Object.keys(fxPadSettingsMap).length > 0;
  if(hasSrvHits){
    fxPadSettingsMap = JSON.parse(JSON.stringify(srvHits));
    saveFxPadSettings(true);
    localStorage.setItem(migKey, '1');
  }else if(!alreadyMigrated && hasLocalHits && typeof queueSaveLiveSettings === 'function'){
    queueSaveLiveSettings({ hitSettings: fxPadSettingsMap });
    localStorage.setItem(migKey, '1');
  }else if(srvHits){
    fxPadSettingsMap = {};
    saveFxPadSettings(true);
    localStorage.setItem(migKey, '1');
  }
  if(srvSync){
    hitSyncMap = { ...srvSync };
    saveHitSyncMap(true);
  }
  releaseMomentaryHits();
  renderMasterHits();
  renderHits();
  if(typeof renderLiveHitSettingsUI === 'function') renderLiveHitSettingsUI();
  multiPreviewKey = '';
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
}
window.applyLiveHitSettings = applyLiveHitSettings;

function resolveZoneResolvedPalette(zoneId){
  let raw = null;
  try{
    raw = getZoneActivePalette(zoneId) || (typeof curPalette !== 'undefined' ? curPalette : null) || null;
  }catch(_){
    return null;
  }
  if(!raw) return null;
  if(raw.kind === 'parametric' && typeof resolveParametricPalette === 'function'){
    return resolveParametricPalette(raw, getParamBaseHue(zoneId || '', raw.default_hue ?? 210));
  }
  return typeof normalizePaletteObj === 'function' ? normalizePaletteObj(raw) : raw;
}
function resolveZonePaletteSlotColor(zoneId, slot){
  const p = resolveZoneResolvedPalette(zoneId);
  if(!p) return '#e84a0c';
  if(slot === 'low') return p.low || p.colors?.[0] || '#e84a0c';
  if(slot === 'low_mid') return p.low_mid || p.colors?.[1] || '#e84a0c';
  if(slot === 'high_mid') return p.high_mid || p.colors?.[2] || '#e84a0c';
  if(slot === 'high') return p.high || p.colors?.[3] || '#ffffff';
  return p.high_mid || p.colors?.[2] || p.colors?.[0] || '#e84a0c';
}
function resolveBurstColor(zoneId){
  const fxs = getFxPadSettings(zoneId === '__master__' ? '__default__' : zoneId);
  const slot = fxs.punchSlot || (fxs.punchAuto === false ? 'custom' : 'high_mid');
  if(slot === 'custom') return fxs.punchColor || '#e84a0c';
  return resolveZonePaletteSlotColor(zoneId === '__master__' ? '' : zoneId, slot);
}
function resolveHitModeColor(mode, customHex, zoneId){
  if(mode === 'warm') return '#fff5e4';
  if(mode === 'palette') return resolveZonePaletteSlotColor(zoneId, 'high_mid');
  if(mode === 'custom') return customHex || '#ffffff';
  return '#ffffff';
}
function getStrobeParams(zoneOverride){
  const s = getFxPadSettings(zoneOverride);
  const effBpm = bpm >= 30 ? bpm : 128;
  const r = s.strobeRate || '1/4b';
  let ms = 120;
  if(r === '1/2b') ms = Math.round(30000 / effBpm);
  else if(r === '1/4b') ms = Math.round(15000 / effBpm);
  else if(r === '1/8b') ms = Math.round(7500 / effBpm);
  else if(r === '3hz') ms = 333;
  else if(r === '6hz') ms = 167;
  else if(r === '10hz') ms = 100;
  else if(r === '14hz') ms = 71;
  ms = Math.max(50, ms);

  const feel = s.strobeFeel || 'punch';
  let ramp = 1, hold = 32, fade = 32;
  if(feel === 'sharp'){ ramp = 1; hold = 16; fade = 16; }
  else if(feel === 'wash'){ ramp = 5; hold = 65; fade = 95; }
  if(hold + fade >= ms){
    hold = Math.max(8, Math.floor(ms * 0.4));
    fade = Math.max(10, Math.floor(ms * 0.45));
  }
  const bri = Math.max(0.1, Math.min(1.0, (Number(s.strobeBri) || 100) / 100));
  return { ms, ramp, hold, fade, bri };
}
function renderDeckFxSettings(){
  renderMasterHits();
  renderHits();
}
function resolveHitZone(zoneOverride){
  return zoneOverride !== undefined ? zoneOverride : (activeDeckId || mainTargetZone || '');
}
function zoneHoldKey(effZone, effTarget){
  return `${effZone || 'all'}:${effTarget || 'All'}`;
}
function hitKey(h, zoneOverride){ return `${zoneOverride || 'main'}:${h.id || h.name}`; }
function zoneHoldSet(keyOrZone){
  const zk = (typeof keyOrZone === 'string' && keyOrZone.includes(':'))
    ? keyOrZone
    : zoneHoldKey(resolveHitZone(keyOrZone), S.target);
  if(!activeOverlayHolds[zk]) activeOverlayHolds[zk] = new Set();
  return activeOverlayHolds[zk];
}
function renderHitPadHtml(h, idx, opts){
  const o = opts || {};
  const label = o.compact ? (h.short || h.name) : h.name;
  const zoneForTip = o.zoneId || '';
  const hitSceneName = (h.kind === 'hit-scene' && typeof window.getHitSceneLabel === 'function')
    ? window.getHitSceneLabel(zoneForTip === '__master__' ? '' : zoneForTip)
    : '';
  const tipParts = [h.name];
  if(h.kbd && o.showKbd !== false) tipParts.push(`[${h.kbd}]`);
  if(h.holdable) tipParts.push('Hold or click pin to latch');
  if(hitSceneName) tipParts.push(`Scene: ${hitSceneName}`);
  const latchHtml = h.holdable
    ? `<span class="hit-latch-btn" role="button" tabindex="-1" title="Pin / Latch ${escHtml(h.name)}">${HIT_LATCH_SVG}</span>`
    : '';
  const kbdHtml = (h.kbd && o.showKbd) ? `<span class="hit-kbd">${escHtml(h.kbd)}</span>` : '';
  const dataAttr = o.dataAttr || 'data-i';
  const tintStyle = (h.id === 'bloom' || h.id === 'punch')
    ? ` style="--hit-tint:${escHtml(o.burstColor || resolveBurstColor(zoneForTip))}"`
    : '';
  return `<button type="button" class="hit-btn ${h.cls||''} ${o.compact?'is-compact':''}" ${dataAttr}="${idx}" data-hit-id="${escHtml(h.id)}"${tintStyle} title="${escHtml(tipParts.join(' · '))}">${kbdHtml}<span class="hit-lbl">${escHtml(label)}</span>${latchHtml}<span class="hit-prog"></span></button>`;
}
window.renderHitPadHtml = renderHitPadHtml;

function renderHitStripHtml(zoneId, opts){
  const o = opts || {};
  const settingsKey = (zoneId === '__master__' || !zoneId) ? '__default__' : zoneId;
  const visible = HITS.map((h, i) => ({ h, i })).filter(({ h }) => isHitVisibleForZone(h.id, settingsKey));
  const burstColor = resolveBurstColor(zoneId || '__default__');
  const out = [];
  let i = 0;
  while(i < visible.length){
    const cur = visible[i];
    if(cur.h.id === 'bloom' || cur.h.id === 'punch'){
      const groupItems = [];
      while(i < visible.length && (visible[i].h.id === 'bloom' || visible[i].h.id === 'punch')){
        groupItems.push(visible[i]);
        i++;
      }
      const btnsHtml = groupItems.map(item => renderHitPadHtml(item.h, item.i, { ...o, zoneId, burstColor })).join('');
      const pickerHtml = `<button type="button" class="hit-burst-color" data-hit-burst-color data-color="${escHtml(burstColor)}" style="background:${escHtml(burstColor)}" title="Shared color for Bloom &amp; Punch (click to pick)"></button>`;
      out.push(`<span class="hit-burst-group" data-burst-group>${btnsHtml}${pickerHtml}</span>`);
      continue;
    }
    out.push(renderHitPadHtml(cur.h, cur.i, { ...o, zoneId, burstColor }));
    i++;
  }
  return out.join('');
}
window.renderHitStripHtml = renderHitStripHtml;

function syncAllHitBurstPickers(){
  const updGrp = (container, zoneKey) => {
    if(!container) return;
    const hex = resolveBurstColor(zoneKey);
    container.querySelectorAll('.hit-burst').forEach(b => b.style.setProperty('--hit-tint', hex));
    container.querySelectorAll('[data-hit-burst-color]').forEach(btn => {
      btn.dataset.color = hex;
      btn.style.background = hex;
    });
  };
  updGrp($('#masterHitsBar'), '__master__');
  updGrp($('#hits'), (typeof activeDeckId === 'string' && activeDeckId) ? activeDeckId : '__default__');
  document.querySelectorAll('.lprev-card[data-deck]').forEach(card => {
    updGrp(card.querySelector('.lprev-hits'), card.dataset.deck || '');
  });
}
window.syncAllHitBurstPickers = syncAllHitBurstPickers;

function bindHitStripBurstPicker(container, zoneOverride){
  if(!container) return;
  container.querySelectorAll('[data-hit-burst-color]').forEach(el => {
    const stopOnly = e => { e.stopPropagation(); };
    el.addEventListener('pointerdown', stopOnly);
    el.addEventListener('pointerup', stopOnly);
    el.addEventListener('click', e => {
      e.stopPropagation();
      const scope = (zoneOverride === '__master__' || !zoneOverride) ? '__default__' : zoneOverride;
      const cur = el.dataset.color || resolveBurstColor(zoneOverride || '__default__');
      openPureColorPopover(el, cur, val => {
        setFxPadSetting(scope, 'punchSlot', 'custom');
        setFxPadSetting(scope, 'punchColor', val);
        syncAllHitBurstPickers();
        if(typeof renderLiveHitSettingsUI === 'function') renderLiveHitSettingsUI();
      });
    });
  });
}
window.bindHitStripBurstPicker = bindHitStripBurstPicker;

function isHitPending(key){
  if(hitHoldPending[key]) return true;
  const prefix = `${key}::`;
  for(const k of Object.keys(hitHoldPending)){
    if(k.startsWith(prefix)) return true;
  }
  return false;
}
function isHitPendingOrHeld(key){
  if(activeHoldMeta[key] || hitHoldPending[key]) return true;
  const prefix = `${key}::`;
  for(const k of Object.keys(activeHoldMeta)){
    if(k.startsWith(prefix)) return true;
  }
  for(const k of Object.keys(hitHoldPending)){
    if(k.startsWith(prefix)) return true;
  }
  return false;
}
function bindHitPadEvents(btn, h, zoneOverride){
  if(!btn || !h) return;
  const key = hitKey(h, zoneOverride);
  const latchEl = btn.querySelector('.hit-latch-btn');
  if(latchEl){
    const toggleLatch = e => {
      e.stopPropagation();
      e.preventDefault();
      if(e.button !== undefined && e.button !== 0) return;
      if(latchedHits[key]){
        delete latchedHits[key];
        btn.classList.remove('latched');
        latchEl.classList.remove('on');
        hitUp(h, btn, zoneOverride, true);
      }else{
        latchedHits[key] = true;
        btn.classList.add('latched');
        latchEl.classList.add('on');
        if(!btn.classList.contains('active')){
          hitDown(h, btn, zoneOverride);
        }else{
          persistLatchedHitToServer(h, key, zoneOverride);
        }
      }
    };
    latchEl.addEventListener('pointerdown', toggleLatch);
    latchEl.addEventListener('pointerup', e => {
      e.stopPropagation();
      e.preventDefault();
    });
    latchEl.addEventListener('click', e => {
      e.stopPropagation();
      e.preventDefault();
    });
  }
  btn.addEventListener('pointerdown', e => {
    if(e.button !== undefined && e.button !== 0) return;
    if(e.target.closest('.hit-latch-btn') || e.target.closest('.hit-inline-color')) return;
    e.stopPropagation();
    if(latchedHits[key]){
      delete latchedHits[key];
      btn.classList.remove('latched');
      btn.querySelector('.hit-latch-btn')?.classList.remove('on');
      hitUp(h, btn, zoneOverride, true);
      return;
    }
    if(e.shiftKey && h.holdable){
      latchedHits[key] = true;
      btn.classList.add('latched');
      btn.querySelector('.hit-latch-btn')?.classList.add('on');
      hitDown(h, btn, zoneOverride);
      return;
    }
    try{ btn.setPointerCapture(e.pointerId); }catch(_){}
    hitDown(h, btn, zoneOverride);
  });
  btn.addEventListener('pointerup', e => {
    if(e.target.closest('.hit-latch-btn') || e.target.closest('.hit-inline-color')) return;
    e.stopPropagation();
    try{ if(btn.hasPointerCapture && btn.hasPointerCapture(e.pointerId)) btn.releasePointerCapture(e.pointerId); }catch(_){}
    if(!latchedHits[key]) hitUp(h, btn, zoneOverride);
  });
  btn.addEventListener('pointercancel', () => { if(!latchedHits[key]) hitUp(h, btn, zoneOverride); });
  btn.addEventListener('lostpointercapture', () => { if(!latchedHits[key]) hitUp(h, btn, zoneOverride); });
  btn.addEventListener('pointerleave', e => {
    if(!latchedHits[key] && !(btn.hasPointerCapture && btn.hasPointerCapture(e.pointerId))) hitUp(h, btn, zoneOverride);
  });
}
window.bindHitPadEvents = bindHitPadEvents;

let _involuntaryHitRelease = false;
function releaseMomentaryHits(){
  _involuntaryHitRelease = true;
  try{
    for(const btn of document.querySelectorAll('.hit-btn.active')){
      if(btn.classList.contains('latched')) continue;
      if(typeof btn._hitRelease === 'function'){
        btn._hitRelease();
      }else{
        btn.classList.remove('active');
        const prog = btn.querySelector('.hit-prog');
        if(prog) prog.style.width = '0%';
      }
    }
  }finally{
    _involuntaryHitRelease = false;
  }
}
window.releaseMomentaryHits = releaseMomentaryHits;

async function runHoldLiveAction(action, payload){
  if(typeof window.runLiveAction !== 'function') return;
  try{
    return await window.runLiveAction(action, payload);
  }catch(err){
    if(action === 'hold_end'){
      await new Promise(r => setTimeout(r, 120));
      try{
        return await window.runLiveAction(action, payload);
      }catch(retryErr){
        if(typeof toast === 'function') toast('Hold release failed (' + (payload?.pad_id || 'pad') + '): ' + (retryErr?.message || retryErr), 'err');
      }
    }else if(typeof toast === 'function'){
      toast('Hold start failed (' + (payload?.pad_id || 'pad') + '): ' + (err?.message || err), 'err');
    }
  }
}

function cancelActiveHits(){
  const hadActiveHitScene = !!document.querySelector('.hit-btn[data-hit-id="hit-scene"].active');
  for(const k of Object.keys(latchedHits)) delete latchedHits[k];
  for(const btn of document.querySelectorAll('.hit-btn.active, .hit-btn.latched')){
    btn.classList.remove('latched');
    btn.querySelector('.hit-latch-btn')?.classList.remove('on');
    if(typeof btn._hitRelease === 'function'){
      btn._hitRelease();
    }else{
      btn.classList.remove('active');
      const prog = btn.querySelector('.hit-prog');
      if(prog) prog.style.width = '0%';
    }
  }
  for(const k of Object.keys(hitIntervals)){
    clearInterval(hitIntervals[k]);
    delete hitIntervals[k];
  }
  // Clean up any orphaned holds whose DOM buttons were replaced before release
  for(const [k, meta] of Object.entries(activeHoldMeta)){
    delete activeHoldMeta[k];
    if(meta?.linkedDmxStrobe){
      api('/dmx', { method: 'POST', body: JSON.stringify({ action: 'trigger', kind: 'strobe', value: 0 }) }).catch(()=>{});
    }
    if(meta?.overlayPadId && typeof window.runLiveAction === 'function'){
      runHoldLiveAction('hold_end', {
        pad_id: meta.overlayPadId,
        zone_id: meta.effZone || undefined,
        params: { fade_ms: 0 },
      });
    }
    if(meta?.holdKey && activeOverlayHolds[meta.holdKey]){
      delete activeOverlayHolds[meta.holdKey];
    }
  }
  for(const [k, snap] of Object.entries(hitSnapshots)){
    delete hitSnapshots[k];
    if(snap && typeof snap === 'object'){
      for(const [id, bri] of Object.entries(snap)){
        api(`/virtuals/${id}/effects`, { method:'PUT', body: JSON.stringify({ config: { brightness: bri } }) }).catch(()=>{});
      }
    }
  }
  if(hadActiveHitScene && typeof endHitSceneHold === 'function') endHitSceneHold().catch(()=>{});
  for(const k of Object.keys(buildUpState)) delete buildUpState[k];
  for(const k of Object.keys(masterActiveZones)) delete masterActiveZones[k];
}
function renderMasterHits(){
  const box = $('#masterHitsBar');
  if(!box) return;
  box.innerHTML = renderHitStripHtml('__master__', { compact: true, showKbd: true, dataAttr: 'data-mi-hit' });
  box.querySelectorAll('.hit-btn').forEach(btn => {
    const h = HITS[Number(btn.dataset.miHit)];
    bindHitPadEvents(btn, h, '__master__');
  });
  bindHitStripBurstPicker(box, '__master__');
  if(window.serverLiveState?.activeHolds) syncActiveHoldsFromServer(window.serverLiveState.activeHolds);
}
window.renderMasterHits = renderMasterHits;

function renderHits(){
  const el = $('#hits');
  if(!el) return;
  const enabledCount = typeof getOrderedLayoutEntries === 'function' ? getOrderedLayoutEntries(true).length : 0;
  el.hidden = enabledCount <= 1;
  const deckZone = activeDeckId || '';
  const z = deckZone || '__default__';
  el.innerHTML = renderHitStripHtml(z, { compact: false, showKbd: true, dataAttr: 'data-i' });
  el.querySelectorAll('.hit-btn').forEach(btn => {
    const h = HITS[Number(btn.dataset.i)];
    bindHitPadEvents(btn, h, deckZone);
  });
  bindHitStripBurstPicker(el, z);
  if(window.serverLiveState?.activeHolds) syncActiveHoldsFromServer(window.serverLiveState.activeHolds);
}
function activeHitVirtualIds(zoneOverride){
  return targets(zoneOverride).filter(id => virtualsCache[id]?.active);
}
async function tool(body, method, zoneOverride, explicitIds){
  const m = method || (body?.tool === 'oneshot' ? 'POST' : 'PUT');
  if(Array.isArray(explicitIds)){
    if(!explicitIds.length) return;
    await Promise.all(explicitIds.map(id=>api(`/virtuals_tools/${id}`, {method:m, body: JSON.stringify(body)}).catch(()=>{})));
    return;
  }
  if(explicitIds === null) return api('/virtuals_tools', {method:m, body: JSON.stringify(body)});
  const effZone = resolveHitZone(zoneOverride);
  if(!effZone && S.target==='All') return api('/virtuals_tools', {method:m, body: JSON.stringify(body)});
  const ids = activeHitVirtualIds(effZone);
  if(!ids.length) return;
  await Promise.all(ids.map(id=>api(`/virtuals_tools/${id}`, {method:m, body: JSON.stringify(body)}).catch(()=>{})));
}
function readHitSpeed(btn){
  const cardSpd = btn?.closest('.lprev-card')?.querySelector('[data-ctl="spd"]');
  if(cardSpd) return Number(cardSpd.value) / 100;
  if($('#speedSlider')) return Number($('#speedSlider').value) / 100;
  if(typeof getHypeMappedPcts === 'function' && typeof hypeState === 'object' && hypeState){
    const mapped = getHypeMappedPcts(hypeState.hype);
    if(mapped && Number.isFinite(mapped.spdPct)) return mapped.spdPct / 100;
  }
  return 0.55;
}
function readHitBri(btn, zoneOverride){
  const card = btn?.closest('.lprev-card') || (zoneOverride ? document.querySelector(`.lprev-card[data-deck="${CSS.escape(zoneOverride)}"]`) : null);
  const cardBri = card?.querySelector('[data-ctl="bri"]');
  const el = cardBri || $('#briSlider');
  return Number(el ? el.value : 80) / 100;
}
function syncHitSliders(spd01, bri01, btn, zoneOverride){
  const spdPct = Math.round(spd01 * 100);
  const briPct = Math.round(bri01 * 100);
  const card = btn?.closest('.lprev-card') || (zoneOverride ? document.querySelector(`.lprev-card[data-deck="${CSS.escape(zoneOverride)}"]`) : null);
  if(card){
    const spEl = card.querySelector('[data-ctl="spd"]'), spVal = card.querySelector('[data-val="spd"]');
    if(spEl) spEl.value = spdPct;
    if(spVal) spVal.textContent = spdPct + '%';
    const brEl = card.querySelector('[data-ctl="bri"]'), brVal = card.querySelector('[data-val="bri"]');
    if(brEl) brEl.value = briPct;
    if(brVal) brVal.textContent = briPct + '%';
  }
  if(!zoneOverride || zoneOverride === activeDeckId){
    if($('#speedSlider')) $('#speedSlider').value = spdPct;
    if($('#speedVal')) $('#speedVal').textContent = spdPct + '%';
    if($('#briSlider')) $('#briSlider').value = briPct;
    if($('#briVal')) $('#briVal').textContent = briPct + '%';
  }
}

function isHitLatched(key){
  if(!key) return false;
  if(latchedHits[key]) return true;
  const base = key.split('::')[0];
  return base !== key && !!latchedHits[base];
}

async function dispatchHoldStartAction(key, padId, meta, params){
  if(typeof window.runLiveAction !== 'function') return;
  const p = runHoldLiveAction('hold_start', {
    pad_id: padId,
    zone_id: meta.effZone || undefined,
    latched: isHitLatched(key),
    params,
  });
  hitHoldPending[key] = p;
  await p;
  if(hitHoldPending[key] === p) delete hitHoldPending[key];
}

async function persistLatchedHitToServer(h, key, zoneOverride){
  if(!h || !h.holdable) return;
  if(h.kind === 'hit-scene'){
    if(typeof startHitSceneHold !== 'function') return;
    if(zoneOverride === '__master__'){
      const zones = masterActiveZones[key] || getSyncedHitZones();
      const p = startHitSceneHold(zones, true);
      hitHoldPending[key] = p;
      await p;
      if(hitHoldPending[key] === p) delete hitHoldPending[key];
    }else{
      const effZone = resolveHitZone(zoneOverride);
      const p = startHitSceneHold(effZone, true);
      hitHoldPending[key] = p;
      await p;
      if(hitHoldPending[key] === p) delete hitHoldPending[key];
    }
    return;
  }
  const zones = zoneOverride === '__master__'
    ? (masterActiveZones[key] || getSyncedHitZones())
    : [resolveHitZone(zoneOverride)];
  await Promise.all(zones.map(zid => {
    const subKey = zoneOverride === '__master__' ? `${key}::${zid || 'all'}` : key;
    const meta = activeHoldMeta[subKey] || { effZone: zid };
    return dispatchHoldStartAction(subKey, h.id, meta, {});
  }));
}

function buildOverlayFxHoldParams(h, fxs, meta){
  if(h.id === 'hold-sparkles'){
    const col = fxs.sparkleCarve
      ? '#000000'
      : (fxs.sparkleUsePalette ? resolveZonePaletteSlotColor(meta.effZone, 'high') : (fxs.sparkleColor || '#ffffff'));
    meta.releaseFadeMs = 240;
    return {
      color: col,
      brightness: 1.0,
      density: Math.max(0.05, Math.min(1.0, (Number(fxs.sparkleDensity) || 35) / 100)),
      decay_ms: 220,
      source: fxs.sparkleSource || 'highs',
      granularity: fxs.sparkleGranularity || 'pixel',
      blend_mode: fxs.sparkleCarve ? 'carve' : 'alpha',
      fade_ms: 240,
    };
  }
  if(h.id === 'hold-carve-strobe'){
    const r = fxs.carveRate || '1/4b';
    const isBpm = r.endsWith('b');
    const bpmDiv = r === '1/2b' ? 2 : (r === '1/8b' ? 8 : 4);
    const rateHz = r === '3hz' ? 3 : (r === '6hz' ? 6 : (r === '10hz' ? 10 : (r === '14hz' ? 14 : 10)));
    meta.releaseFadeMs = 40;
    return {
      color: '#000000',
      rate_hz: rateHz,
      duty_cycle: Math.max(0.1, Math.min(0.85, (Number(fxs.carveDuty) || 35) / 100)),
      bpm_sync: isBpm,
      bpm_div: bpmDiv,
      blend_mode: 'carve',
      fade_ms: 40,
    };
  }
  if(h.id === 'hold-tint'){
    const col = fxs.tintUsePalette
      ? resolveZonePaletteSlotColor(meta.effZone, 'high_mid')
      : (fxs.tintColor || '#ff6600');
    meta.releaseFadeMs = 240;
    return {
      color: col,
      brightness: 1.0,
      opacity: Math.max(0.1, Math.min(0.95, (Number(fxs.tintOpacity) || 45) / 100)),
      blend_mode: 'alpha',
      ramp_ms: 120,
      fade_ms: 240,
    };
  }
  return {};
}

async function hitDownSingleZone(h, key, tok, btn, effZone, isPrimaryProgress, burstColorOverride){
  const effTarget = S.target || 'All';
  const holdKey = zoneHoldKey(effZone, effTarget);
  const useGlobalAll = !effZone && effTarget === 'All';
  const capturedIds = useGlobalAll ? null : activeHitVirtualIds(effZone);
  const meta = { effZone, effTarget, holdKey, useGlobalAll, ids: capturedIds || [] };
  const fxs = getFxPadSettings(effZone);

  if(h.kind === 'oneshot'){
    const m = INT[S.int] || 1;
    const isBloom = h.id === 'bloom';
    const col = isBloom
      ? (burstColorOverride || resolveBurstColor(effZone))
      : resolveHitModeColor(fxs.flashColor, fxs.flashCustomColor, effZone);
    const bri = Math.max(0.1, Math.min(1.0, (Number(isBloom ? fxs.bloomBri : fxs.flashBri) || 100) / 100));
    const fade = Math.round((Number(isBloom ? fxs.bloomFadeMs : fxs.flashFadeMs) || h.fade) * m);
    await tool({ tool:'oneshot', color:col, ramp:h.ramp, hold:Math.round(h.hold*m), fade, brightness:bri }, 'POST', meta.effZone, meta.useGlobalAll ? null : meta.ids);
  }
  else if(h.kind === 'punch'){
    const c = burstColorOverride || resolveBurstColor(effZone);
    const bri = Math.max(0.1, Math.min(1.0, (Number(fxs.punchBri) || 100) / 100));
    const m = INT[S.int] || 1;
    const fade = Math.round((Number(fxs.punchFadeMs) || 250) * m);
    await tool({ tool:'oneshot', color:c, ramp:10, hold:Math.round(120*m), fade, brightness:bri }, 'POST', meta.effZone, meta.useGlobalAll ? null : meta.ids);
  }
  else if(h.kind === 'hold-overlay'){
    const isBlinder = h.id === 'hold-blinder';
    const col = isBlinder ? (fxs.blinderColor || '#fff5e4') : (h.color || '#000000');
    const bri = isBlinder ? Math.max(0.1, Math.min(1.0, (Number(fxs.blinderBri) || 100) / 100)) : 1.0;
    meta.overlayPadId = h.id;
    meta.blinderColor = col;
    meta.blinderBri = bri;
    const rawFade = fxs.blinderFadeMs;
    const parsedFade = (rawFade !== undefined && rawFade !== '' && Number.isFinite(Number(rawFade))) ? Math.max(0, Number(rawFade)) : 160;
    meta.blinderFadeMs = isBlinder ? parsedFade : 80;
    activeHoldMeta[key] = meta;
    zoneHoldSet(meta.holdKey).add(key);
    if(isBlinder && fxs.blinderLinkDmx){
      meta.linkedDmxStrobe = true;
      api('/dmx', { method: 'POST', body: JSON.stringify({ action: 'trigger', kind: 'strobe', value: 255 }) }).catch(()=>{});
    }
    await dispatchHoldStartAction(key, h.id, meta, { color: col, brightness: bri, ramp_ms: 10, fade_ms: meta.blinderFadeMs });
  }
  else if(h.kind === 'hold-dim'){
    const dimBri = Math.max(0.05, Math.min(0.6, (Number(fxs.dimLevel) || 15) / 100));
    meta.overlayPadId = 'hold-dim';
    activeHoldMeta[key] = meta;
    await dispatchHoldStartAction(key, 'hold-dim', meta, { scale: dimBri, ramp_ms: 40, fade_ms: 180 });
  }
  else if(h.kind === 'buildup'){
    meta.overlayPadId = 'buildup';
    activeHoldMeta[key] = meta;
    if(hitIntervals[key]){ clearInterval(hitIntervals[key]); delete hitIntervals[key]; }
    const bars = Number(fxs.buildBars) || 4;
    const effBpm = bpm >= 30 ? bpm : 128;
    const totalMs = (60000 / effBpm) * (bars * 4);
    const st = buildUpState[key] = {
      startAt: Date.now(),
      totalMs,
      zoneOverride: meta.effZone,
      btn,
    };
    await dispatchHoldStartAction(key, 'buildup', meta, {
      color: '#ffffff',
      bars,
      bpm: effBpm,
      pulses: fxs.buildPulses !== false,
      drop_flash: fxs.buildDropFlash !== false,
      fire_queue: !!fxs.buildFireQueue,
      fade_ms: 180,
    });
    // Lightweight local UI-only progress bar (zero HTTP requests)
    if(isPrimaryProgress){
      hitIntervals[key] = setInterval(() => {
        if(!btn.classList.contains('active') || hitPressTokens[key] !== tok){
          clearInterval(hitIntervals[key]);
          delete hitIntervals[key];
          return;
        }
        const pct = Math.min(1, (Date.now() - st.startAt) / st.totalMs);
        const prog = btn.querySelector('.hit-prog');
        if(prog) prog.style.width = (pct * 100).toFixed(1) + '%';
        if(pct >= 1){
          clearInterval(hitIntervals[key]);
          delete hitIntervals[key];
        }
      }, 60);
    }
  }
  else if(h.kind === 'overlay-fx'){
    meta.overlayPadId = h.id;
    activeHoldMeta[key] = meta;
    const params = buildOverlayFxHoldParams(h, fxs, meta);
    await dispatchHoldStartAction(key, h.id, meta, params);
  }
  else if(h.kind === 'strobe'){
    meta.overlayPadId = 'hold-strobe';
    activeHoldMeta[key] = meta;
    if(hitIntervals[key]){ clearInterval(hitIntervals[key]); delete hitIntervals[key]; }
    if(fxs.linkDmxStrobe){
      meta.linkedDmxStrobe = true;
      api('/dmx', { method: 'POST', body: JSON.stringify({ action: 'trigger', kind: 'strobe', value: 255 }) }).catch(()=>{});
    }
    const sp = getStrobeParams(meta.effZone);
    const rp = resolveZoneResolvedPalette(meta.effZone);
    const palCols = (rp && Array.isArray(rp.colors) && rp.colors.length) ? rp.colors : ['#ffffff'];
    const col = fxs.strobeUsePalette ? palCols[0] : (fxs.strobeColor || '#ffffff');
    const r = fxs.strobeRate || '1/4b';
    const isBpm = r.endsWith('b');
    const bpmDiv = r === '1/2b' ? 2 : (r === '1/8b' ? 8 : 4);
    const rateHz = Math.max(1, Math.min(24, 1000 / Math.max(45, sp.ms)));
    const duty = fxs.strobeFeel === 'sharp' ? 0.22 : (fxs.strobeFeel === 'wash' ? 0.45 : 0.30);
    await dispatchHoldStartAction(key, 'hold-strobe', meta, {
      color: col,
      brightness: sp.bri,
      rate_hz: rateHz,
      duty_cycle: duty,
      bpm_sync: isBpm,
      bpm_div: bpmDiv,
      blend_mode: col.toLowerCase() === '#000000' ? 'carve' : 'alpha',
      fade_ms: 50,
    });
  }
}

async function hitUpSingleZone(h, key, btn, effZone, isPrimaryProgress, sharedFiredQueued){
  const meta = activeHoldMeta[key] || (() => {
    const effTarget = S.target || 'All';
    const useGlobalAll = !effZone && effTarget === 'All';
    return {
      effZone,
      effTarget,
      holdKey: zoneHoldKey(effZone, effTarget),
      useGlobalAll,
      ids: useGlobalAll ? [] : activeHitVirtualIds(effZone),
    };
  })();
  delete activeHoldMeta[key];
  if(meta.linkedDmxStrobe){
    const otherDmxStrobe = Object.values(activeHoldMeta).some(m => m && m.linkedDmxStrobe);
    if(!otherDmxStrobe){
      api('/dmx', { method: 'POST', body: JSON.stringify({ action: 'trigger', kind: 'strobe', value: 0 }) }).catch(()=>{});
    }
  }
  if(h.kind !== 'oneshot' && h.kind !== 'punch'){
    hitPressTokens[key] = (hitPressTokens[key] || 0) + 1;
  }
  const releaseTok = hitPressTokens[key];
  if(h.kind === 'buildup'){
    if(hitIntervals[key]){ clearInterval(hitIntervals[key]); delete hitIntervals[key]; }
    delete buildUpState[key];
    if(hitHoldPending[key]){
      try{ await hitHoldPending[key]; }catch(_){}
      delete hitHoldPending[key];
    }
    if(hitPressTokens[key] === releaseTok && typeof window.runLiveAction === 'function'){
      await runHoldLiveAction('hold_end', {
        pad_id: 'buildup',
        zone_id: meta.effZone || undefined,
        params: { fade_ms: 180, cancel: !!_involuntaryHitRelease },
      });
    }
  }
  else if(h.kind === 'overlay-fx'){
    if(hitHoldPending[key]){
      try{ await hitHoldPending[key]; }catch(_){}
      delete hitHoldPending[key];
    }
    if(hitPressTokens[key] === releaseTok && typeof window.runLiveAction === 'function'){
      await runHoldLiveAction('hold_end', {
        pad_id: h.id,
        zone_id: meta.effZone || undefined,
        params: { fade_ms: meta.releaseFadeMs ?? 180 },
      });
    }
  }
  else if(h.kind === 'hold-overlay'){
    const holdSet = zoneHoldSet(meta.holdKey);
    holdSet.delete(key);
    if(hitHoldPending[key]){
      try{ await hitHoldPending[key]; }catch(_){}
      delete hitHoldPending[key];
    }
    if(hitPressTokens[key] === releaseTok && typeof window.runLiveAction === 'function'){
      await runHoldLiveAction('hold_end', {
        pad_id: h.id,
        zone_id: meta.effZone || undefined,
        params: { fade_ms: meta.blinderFadeMs ?? 120 },
      });
    }
  }
  else if(h.kind === 'hold-dim'){
    if(hitHoldPending[key]){
      try{ await hitHoldPending[key]; }catch(_){}
      delete hitHoldPending[key];
    }
    if(hitPressTokens[key] === releaseTok && typeof window.runLiveAction === 'function'){
      await runHoldLiveAction('hold_end', {
        pad_id: 'hold-dim',
        zone_id: meta.effZone || undefined,
        params: { fade_ms: 180 },
      });
    }
  }
  else if(h.kind === 'strobe'){
    if(hitIntervals[key]){ clearInterval(hitIntervals[key]); delete hitIntervals[key]; }
    if(hitHoldPending[key]){
      try{ await hitHoldPending[key]; }catch(_){}
      delete hitHoldPending[key];
    }
    if(hitPressTokens[key] === releaseTok && typeof window.runLiveAction === 'function'){
      await runHoldLiveAction('hold_end', {
        pad_id: 'hold-strobe',
        zone_id: meta.effZone || undefined,
        params: { fade_ms: 50 },
      });
    }
  }
}

async function hitDown(h, btn, zoneOverride){
  if(!h || !btn || btn.classList.contains('active')) return;
  const key = hitKey(h, zoneOverride);
  const tok = (hitPressTokens[key] = (hitPressTokens[key] || 0) + 1);
  btn.classList.add('active');
  btn._hitRelease = () => hitUp(h, btn, zoneOverride, true);
  if(h.kind === 'oneshot' || h.kind === 'punch'){
    await quantWait(S.qnt);
    if(hitPressTokens[key] !== tok) return;
    if(!btn.classList.contains('active')){
      btn.classList.add('active');
      setTimeout(()=>{ if(hitPressTokens[key] === tok) btn.classList.remove('active'); }, 150);
    }
  }
  try{
    if(zoneOverride === '__master__'){
      const zones = getSyncedHitZones();
      if(!zones.length){
        btn.classList.remove('active');
        delete latchedHits[key];
        btn.classList.remove('latched');
        btn.querySelector('.hit-latch-btn')?.classList.remove('on');
        toast('No layouts synced to Master Hits — toggle Sync on a layout card', true);
        return;
      }
      if(h.kind === 'hit-scene'){
        if(typeof startHitSceneHold === 'function'){
          masterActiveZones[key] = zones;
          const p = startHitSceneHold(zones, !!latchedHits[key]);
          hitHoldPending[key] = p;
          const ok = await p;
          if(hitHoldPending[key] === p) delete hitHoldPending[key];
          if(hitPressTokens[key] !== tok) return;
          if(!ok){
            delete masterActiveZones[key];
            btn.classList.remove('active');
            delete latchedHits[key];
            btn.classList.remove('latched');
            btn.querySelector('.hit-latch-btn')?.classList.remove('on');
          }
        }
        return;
      }
      masterActiveZones[key] = zones;
      const masterBurstCol = (h.id === 'bloom' || h.id === 'punch') ? resolveBurstColor('__master__') : null;
      await Promise.all(zones.map((zid, idx) => {
        const subKey = `${key}::${zid || 'all'}`;
        hitPressTokens[subKey] = tok;
        return hitDownSingleZone(h, subKey, tok, btn, zid, idx === 0, masterBurstCol);
      }));
      return;
    }
    const effZone = resolveHitZone(zoneOverride);
    if(h.kind === 'hit-scene'){
      if(typeof startHitSceneHold === 'function'){
        const p = startHitSceneHold(effZone, !!latchedHits[key]);
        hitHoldPending[key] = p;
        const ok = await p;
        if(hitHoldPending[key] === p) delete hitHoldPending[key];
        if(hitPressTokens[key] !== tok) return;
        if(!ok){
          btn.classList.remove('active');
          delete latchedHits[key];
          btn.classList.remove('latched');
          btn.querySelector('.hit-latch-btn')?.classList.remove('on');
        }
      }
      return;
    }
    await hitDownSingleZone(h, key, tok, btn, effZone, true);
  }catch(e){ toast(h.name + ' failed: ' + e.message, true); }
}

async function hitUp(h, btn, zoneOverride, forceRelease){
  if(!btn || !btn.classList.contains('active')) return;
  const key = hitKey(h, zoneOverride);
  if(!forceRelease && latchedHits[key]) return;
  delete latchedHits[key];
  btn.classList.remove('latched');
  btn.querySelector('.hit-latch-btn')?.classList.remove('on');
  btn.classList.remove('active');
  delete btn._hitRelease;
  const prog = btn.querySelector('.hit-prog');
  if(prog) prog.style.width = '0%';

  if(zoneOverride === '__master__'){
    if(h.kind === 'hit-scene'){
      hitPressTokens[key] = (hitPressTokens[key] || 0) + 1;
      const releaseTok = hitPressTokens[key];
      const zones = masterActiveZones[key] || getSyncedHitZones();
      delete masterActiveZones[key];
      if(hitHoldPending[key]){
        try{ await hitHoldPending[key]; }catch(_){}
        delete hitHoldPending[key];
      }
      if(hitPressTokens[key] === releaseTok && typeof endHitSceneHold === 'function'){
        await endHitSceneHold(zones);
      }
      return;
    }
    const zones = masterActiveZones[key] || getSyncedHitZones();
    delete masterActiveZones[key];
    await Promise.all(zones.map((zid, idx) => {
      const subKey = `${key}::${zid || 'all'}`;
      return hitUpSingleZone(h, subKey, btn, zid, idx === 0, false);
    }));
    return;
  }
  const effZone = resolveHitZone(zoneOverride);
  if(h.kind === 'hit-scene'){
    hitPressTokens[key] = (hitPressTokens[key] || 0) + 1;
    const releaseTok = hitPressTokens[key];
    if(hitHoldPending[key]){
      try{ await hitHoldPending[key]; }catch(_){}
      delete hitHoldPending[key];
    }
    if(hitPressTokens[key] === releaseTok && typeof endHitSceneHold === 'function'){
      await endHitSceneHold(effZone);
    }
    return;
  }
  await hitUpSingleZone(h, key, btn, effZone, true);
}

// ---- Live Settings: Per-Layout Hits & Hold-to-FX Configuration ----
// Live Hit Settings UI moved to hit-settings.js

function syncActiveHoldsFromServer(activeHolds){
  if(!activeHolds || typeof activeHolds !== 'object') return;
  const activeByZone = new Map();
  for(const info of Object.values(activeHolds)){
    if(!info || !info.pad_id) continue;
    const z = (info.zone_id && info.zone_id !== '__all__') ? info.zone_id : '';
    const k = `${z}:${info.pad_id}`;
    activeByZone.set(k, !!info.latched);
  }
  const syncedZones = typeof getSyncedHitZones === 'function' ? getSyncedHitZones() : [];
  const syncStrip = (container, zoneOverride, matchZone) => {
    if(!container) return;
    const z = matchZone !== undefined ? matchZone : (zoneOverride === '__master__' ? '' : (zoneOverride || ''));
    container.querySelectorAll('.hit-btn[data-hit-id]').forEach(btn => {
      const pid = btn.dataset.hitId;
      const h = HITS.find(x => x.id === pid);
      if(!h || !h.holdable) return;
      const key = hitKey(h, zoneOverride);
      const isGlobalMatch = activeByZone.has(`:${pid}`);
      let matched = false;
      let isLatched = false;
      if(zoneOverride === '__master__'){
        const syncedNonEmpty = syncedZones.filter(Boolean);
        let targetZones = syncedNonEmpty;
        if(pid === 'hit-scene' && typeof getSceneTriggerEntry === 'function'){
          const configured = syncedNonEmpty.filter(sz => !!getSceneTriggerEntry(sz)?.hitScene);
          if(configured.length) targetZones = configured;
        }
        const allSyncedMatch = targetZones.length > 0 && targetZones.every(sz => activeByZone.has(`${sz}:${pid}`));
        matched = isGlobalMatch || allSyncedMatch;
        if(matched){
          isLatched = !!activeByZone.get(`:${pid}`) || (allSyncedMatch && targetZones.some(sz => activeByZone.get(`${sz}:${pid}`)));
        }
      }else if(z){
        const zoneDirect = activeByZone.has(`${z}:${pid}`);
        const zoneGlobal = isGlobalMatch && isLayoutHitSynced(z);
        matched = zoneDirect || zoneGlobal;
        isLatched = (zoneDirect && !!activeByZone.get(`${z}:${pid}`)) || (zoneGlobal && !!activeByZone.get(`:${pid}`));
      }else{
        matched = isGlobalMatch;
        isLatched = matched && !!activeByZone.get(`:${pid}`);
      }
      if(matched){
        btn.classList.add('active');
        if(isLatched){
          latchedHits[key] = true;
          btn.classList.add('latched');
          btn.querySelector('.hit-latch-btn')?.classList.add('on');
        }else if(!isHitPending(key)){
          delete latchedHits[key];
          btn.classList.remove('latched');
          btn.querySelector('.hit-latch-btn')?.classList.remove('on');
        }
      }else if(!isHitPendingOrHeld(key)){
        delete latchedHits[key];
        btn.classList.remove('active');
        btn.classList.remove('latched');
        btn.querySelector('.hit-latch-btn')?.classList.remove('on');
      }
    });
  };
  syncStrip($('#masterHitsBar'), '__master__', '');
  const deckZone = (typeof activeDeckId === 'string' && activeDeckId) ? activeDeckId : '';
  syncStrip($('#hits'), deckZone, deckZone);
  document.querySelectorAll('.lprev-card[data-deck]').forEach(card => {
    const dk = card.dataset.deck || '';
    syncStrip(card.querySelector('.lprev-hits'), dk, dk);
  });
}
window.syncActiveHoldsFromServer = syncActiveHoldsFromServer;

window.addEventListener('blur', releaseMomentaryHits);
document.addEventListener('visibilitychange', () => { if(document.hidden) releaseMomentaryHits(); });
document.addEventListener('keydown', e => {
  if(e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  if(!$('#cmdPalModal')?.hidden || !$('#uiModal')?.hidden) return;
  const tag = (e.target?.tagName || '').toUpperCase();
  if(['INPUT','SELECT','TEXTAREA'].includes(tag) || e.target?.isContentEditable) return;
  if($('#pane-main')?.hidden) return;
  const k = (e.key || '').toLowerCase();
  const idx = HITS.findIndex(h => h.kbd && h.kbd.toLowerCase() === k);
  if(idx < 0) return;
  const h = HITS[idx];
  const onMain = !activeDeckId;
  const singleLayout = (typeof getOrderedLayoutEntries === 'function' ? getOrderedLayoutEntries(true).length : 0) <= 1;
  if(onMain || singleLayout){
    const mBtn = document.querySelector(`#masterHitsBar .hit-btn[data-hit-id="${h.id}"]`);
    if(mBtn) hitDown(h, mBtn, '__master__');
    return;
  }
  if($('#deckGridMain')?.hidden || $('#hits')?.hidden) return;
  const btn = document.querySelector(`#hits .hit-btn[data-hit-id="${h.id}"]`);
  if(btn) hitDown(h, btn, activeDeckId || '');
});
document.addEventListener('keyup', e => {
  const k = (e.key || '').toLowerCase();
  const idx = HITS.findIndex(h => h.kbd && h.kbd.toLowerCase() === k);
  if(idx < 0) return;
  const h = HITS[idx];
  const mBtn = document.querySelector(`#masterHitsBar .hit-btn[data-hit-id="${h.id}"]`);
  if(mBtn && mBtn.classList.contains('active')) hitUp(h, mBtn, '__master__');
  const btn = document.querySelector(`#hits .hit-btn[data-hit-id="${h.id}"]`);
  if(btn && btn.classList.contains('active')) hitUp(h, btn, activeDeckId || '');
});

// Initial hit UI render deferred until after curPalette/deckCycleState initialize
queueMicrotask(() => {
  renderMasterHits();
  renderHits();
  renderLiveHitSettingsUI();
});
