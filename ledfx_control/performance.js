// ---- v3: status, macros, groups, quantize, scene-cycler, tabs, lab, diagnostics ----
const S={target:'All',qnt:'Now',int:'Normal',trans:'Cut',guard:true,lock:false};
const INT={Soft:.5,Normal:1,Peak:1.8};
const groups = JSON.parse(localStorage.getItem('ledfx_groups')||'{}');
let curPalette=(PALETTES.find(p => p.name === 'Warm Amber') || PALETTES[0]), lastScene='—', taps=[], bpm=0, beatRef=0, buildT=null;
let keepPaletteMap = {};
try{
  const parsed = JSON.parse(localStorage.getItem('ledfx_keep_palette_map') || '{}');
  if(parsed && typeof parsed === 'object') keepPaletteMap = parsed;
}catch(e){}
function isKeepPalette(deckId){
  const key = deckId || activeDeckId || '__global__';
  return Boolean(keepPaletteMap[key]);
}
function syncKeepPaletteUI(){
  const btn = $('#keepPaletteBtn');
  if(btn){
    const on = isKeepPalette(activeDeckId);
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  document.querySelectorAll('[data-keep-pal]').forEach(b => {
    const on = isKeepPalette(b.dataset.keepPal || '');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}
function toggleKeepPalette(deckId){
  const key = deckId || activeDeckId || '__global__';
  keepPaletteMap[key] = !keepPaletteMap[key];
  try{ localStorage.setItem('ledfx_keep_palette_map', JSON.stringify(keepPaletteMap)); }catch(e){}
  syncKeepPaletteUI();
  if(typeof window.patchLiveState === 'function'){
    const srvKey = key === '__global__' ? '__all__' : key;
    window.patchLiveState({ keepPalette: { [srvKey]: !!keepPaletteMap[key] } }).catch(()=>{});
  }
  const label = (typeof getLayoutOrRigProfile === 'function' ? getLayoutOrRigProfile(key)?.name : layoutsCache[key]?.name) || key;
  toast(`${label}: Keep Palette ${keepPaletteMap[key] ? 'ON' : 'OFF'}`);
}
syncKeepPaletteUI();
$('#keepPaletteBtn')?.addEventListener('click', () => toggleKeepPalette(activeDeckId));
const callLog=[];
function logCall(path,method,status,ms){
  callLog.unshift(`${new Date().toLocaleTimeString()}  ${method.padEnd(5)} ${status}  ${ms}ms  ${path}`);
  if(callLog.length>60) callLog.pop();
  const el=$('#log'); if(el && !$('#pane-diag').hidden) el.textContent=callLog.join('\n');
}
function getDisabledOnlyLayoutVirtuals(){
  const enabledVirts = new Set();
  const disabledVirts = new Set();
  for(const prof of Object.values(layoutsCache || {})){
    const vids = Object.keys(prof?.virtuals || {});
    if(prof?.enabled !== false) vids.forEach(v => enabledVirts.add(v));
    else vids.forEach(v => disabledVirts.add(v));
  }
  enabledVirts.forEach(v => disabledVirts.delete(v));
  return disabledVirts;
}
function targets(zoneOverride){
  const zoneId = zoneOverride !== undefined ? zoneOverride : (activeDeckId || mainTargetZone);
  const deck = zoneId ? (typeof getLayoutOrRigProfile === 'function' ? getLayoutOrRigProfile(zoneId) : layoutsCache[zoneId]) : null;
  const deckVirts = deck && deck.virtuals && Object.keys(deck.virtuals).length ? new Set(Object.keys(deck.virtuals)) : null;
  const disabledOnly = deckVirts ? null : getDisabledOnlyLayoutVirtuals();
  return Object.keys(virtualsCache).filter(id => (!deckVirts || deckVirts.has(id)) && (!disabledOnly || !disabledOnly.has(id)) && (S.target==='All' || groups[id]===S.target));
}
function guardLock(){ if(S.lock){ toast('Perform-Lock is ON — only hits are active', true); return true; } return false; }
function quantWait(mode){
  if(mode==='Now'||!bpm) return Promise.resolve();
  const unit=(60000/bpm)*(mode==='Bar'?4:16), now=Date.now();
  return new Promise(r=>setTimeout(r, unit-((now-(beatRef||now))%unit)));
}
// live audio energy meter (LedFx websocket, graph_update events)
let ws=null, wsReconnectT=null, wsWasDropped=false, lastAudio=0, lastWsMsg=0, runMax=0.0001, wsSeen=0, levels=null, energy=0;
let previewLive = true, viewMode = localStorage.getItem('ledfx_view_mode') || 'sim', uiTargetFps = Number(localStorage.getItem('ledfx_ui_fps')) === 60 ? 60 : 30, tubeOpticsMode = localStorage.getItem('ledfx_tube_optics') === 'optics' ? 'optics' : 'grid', visFrames = {}, visFrameAt = {}, virtualFrames = {}, virtualShapes = {}, virtualFrameAt = {}, previewRaf = 0;
function getUiFrameMinIntervalMs(){
  if(uiTargetFps >= 60) return 0;
  return (typeof window !== 'undefined' && window.innerWidth <= 680) ? 45 : 28;
}
function syncUiFpsUI(){
  document.querySelectorAll('[data-ui-fps]').forEach(el => {
    const active = Number(el.dataset.uiFps) === uiTargetFps;
    el.classList.toggle('on', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}
async function setUiTargetFps(fps, persistServer = true){
  const next = Number(fps) >= 45 ? 60 : 30;
  const changed = uiTargetFps !== next;
  uiTargetFps = next;
  localStorage.setItem('ledfx_ui_fps', String(next));
  syncUiFpsUI();
  if(persistServer && changed && HOST){
    try{
      await api('/config', { method: 'PUT', body: JSON.stringify({ visualisation_fps: next }) });
      if(typeof toast === 'function') toast(`Preview & Spectrum set to ${next} FPS`);
    }catch(e){
      if(typeof toast === 'function') toast('Failed to save FPS: ' + (e?.message || e), true);
    }
  }
}
syncUiFpsUI();
const TUBE_OPTICS_DEFAULTS = { smooth: true, wrap: 50, blur: 55, gamma: 2.2, glow: 50 };
function loadTubeOpticsCfg(){
  try{
    const raw = JSON.parse(localStorage.getItem('ledfx_tube_optics_cfg') || 'null');
    if(!raw || typeof raw !== 'object') return { ...TUBE_OPTICS_DEFAULTS };
    return {
      smooth: raw.smooth !== undefined ? !!raw.smooth : TUBE_OPTICS_DEFAULTS.smooth,
      wrap: Number.isFinite(Number(raw.wrap)) ? Math.max(0, Math.min(100, Math.round(Number(raw.wrap)))) : TUBE_OPTICS_DEFAULTS.wrap,
      blur: Number.isFinite(Number(raw.blur)) ? Math.max(0, Math.min(100, Math.round(Number(raw.blur)))) : TUBE_OPTICS_DEFAULTS.blur,
      gamma: Number.isFinite(Number(raw.gamma)) ? Math.max(1.0, Math.min(2.8, Math.round(Number(raw.gamma) * 10) / 10)) : TUBE_OPTICS_DEFAULTS.gamma,
      glow: Number.isFinite(Number(raw.glow)) ? Math.max(0, Math.min(100, Math.round(Number(raw.glow)))) : TUBE_OPTICS_DEFAULTS.glow,
    };
  }catch(_){
    return { ...TUBE_OPTICS_DEFAULTS };
  }
}
let tubeOpticsCfg = loadTubeOpticsCfg();
function syncViewModeUI(){
  const isSim = viewMode === 'sim';
  const btn = $('#viewModeBtn');
  if(btn){
    btn.classList.toggle('on', isSim);
    btn.textContent = isSim ? 'Sim View' : 'Real View';
  }
  document.querySelectorAll('[data-view-mode]').forEach(el => {
    const active = el.dataset.viewMode === viewMode;
    el.classList.toggle('on', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}
function setViewMode(mode){
  const next = mode === 'real' ? 'real' : 'sim';
  if(viewMode === next) return;
  viewMode = next;
  localStorage.setItem('ledfx_view_mode', viewMode);
  syncViewModeUI();
  syncVisSubscription();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
  if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
  if(typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview();
}
function scheduleAllTubePreviews(){
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
  if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
  if(typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview();
}
function syncTubeOpticsUI(){
  const isOptics = tubeOpticsMode === 'optics';
  const btn = $('#tubeOpticsBtn');
  if(btn){
    btn.classList.toggle('on', isOptics);
    btn.textContent = isOptics ? 'Optics (Diffused)' : 'Grid (Raw LEDs)';
    btn.setAttribute('aria-pressed', isOptics ? 'true' : 'false');
  }
  document.querySelectorAll('[data-optics-mode]').forEach(el => {
    const active = el.dataset.opticsMode === tubeOpticsMode;
    el.classList.toggle('on', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  const qBtn = $('#opticsQuickBtn');
  const qDrawer = $('#opticsQuickDrawer');
  if(qBtn) qBtn.hidden = !isOptics;
  if(qDrawer && !isOptics){
    qDrawer.hidden = true;
    if(qBtn) qBtn.classList.remove('on');
  }
  const sBlock = $('#opticsSettingsBlock');
  if(sBlock) sBlock.classList.toggle('is-dimmed', !isOptics);
  document.querySelectorAll('[data-optics-cfg]').forEach(el => {
    const k = el.dataset.opticsCfg;
    if(!(k in tubeOpticsCfg)) return;
    if(k === 'smooth'){
      const on = !!tubeOpticsCfg.smooth;
      el.classList.toggle('on', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
      el.textContent = on ? 'Borderless: ON' : 'Borderless: OFF';
    }else if(el.tagName === 'INPUT'){
      el.value = String(tubeOpticsCfg[k]);
    }
  });
  document.querySelectorAll('[data-optics-val]').forEach(el => {
    const k = el.dataset.opticsVal;
    if(!(k in tubeOpticsCfg)) return;
    el.textContent = k === 'gamma' ? Number(tubeOpticsCfg.gamma).toFixed(1) : `${Math.round(Number(tubeOpticsCfg[k]))}%`;
  });
}
function setTubeOpticsCfg(patch){
  if(!patch || typeof patch !== 'object') return;
  const next = { ...tubeOpticsCfg };
  if('smooth' in patch) next.smooth = !!patch.smooth;
  if('wrap' in patch) next.wrap = Math.max(0, Math.min(100, Math.round(Number(patch.wrap) || 0)));
  if('blur' in patch) next.blur = Math.max(0, Math.min(100, Math.round(Number(patch.blur) || 0)));
  if('gamma' in patch) next.gamma = Math.max(1.0, Math.min(2.8, Math.round((Number(patch.gamma) || 2.2) * 10) / 10));
  if('glow' in patch) next.glow = Math.max(0, Math.min(100, Math.round(Number(patch.glow) || 0)));
  tubeOpticsCfg = next;
  try{ localStorage.setItem('ledfx_tube_optics_cfg', JSON.stringify(tubeOpticsCfg)); }catch(_){}
  syncTubeOpticsUI();
  scheduleAllTubePreviews();
}
function resetTubeOpticsCfg(){
  setTubeOpticsCfg(TUBE_OPTICS_DEFAULTS);
}
function setTubeOpticsMode(mode){
  const next = mode === 'optics' ? 'optics' : 'grid';
  if(tubeOpticsMode === next) return;
  tubeOpticsMode = next;
  localStorage.setItem('ledfx_tube_optics', tubeOpticsMode);
  syncTubeOpticsUI();
  scheduleAllTubePreviews();
}
syncViewModeUI();
syncTubeOpticsUI();
$('#openLedfxUiBtn')?.addEventListener('click', ()=>{
  const h = HOST || ($('#host')?.value || '').trim().replace(/^https?:\/\//,'').replace(/\/+$/,'') || location.host;
  const proto = location.protocol === 'https:' ? 'https:' : 'http:';
  window.open(`${proto}//${h}/`, '_blank', 'noopener');
});
$('#viewModeBtn')?.addEventListener('click', ()=>{
  setViewMode(viewMode === 'sim' ? 'real' : 'sim');
});
$('#tubeOpticsBtn')?.addEventListener('click', ()=>{
  setTubeOpticsMode(tubeOpticsMode === 'optics' ? 'grid' : 'optics');
});
$('#opticsQuickBtn')?.addEventListener('click', ()=>{
  const drawer = $('#opticsQuickDrawer');
  const btn = $('#opticsQuickBtn');
  if(!drawer || !btn) return;
  const nextOpen = drawer.hidden;
  drawer.hidden = !nextOpen;
  btn.classList.toggle('on', nextOpen);
  btn.setAttribute('aria-expanded', String(nextOpen));
});
document.addEventListener('keydown', e => {
  if(e.key !== 'Escape') return;
  const drawer = $('#opticsQuickDrawer');
  const btn = $('#opticsQuickBtn');
  if(drawer && !drawer.hidden){
    drawer.hidden = true;
    if(btn){ btn.classList.remove('on'); btn.setAttribute('aria-expanded', 'false'); }
  }
});
document.addEventListener('click', e => {
  const vm = e.target?.closest?.('[data-view-mode]');
  if(vm){ setViewMode(vm.dataset.viewMode); return; }
  const fpsBtn = e.target?.closest?.('[data-ui-fps]');
  if(fpsBtn){ setUiTargetFps(Number(fpsBtn.dataset.uiFps), true); return; }
  const om = e.target?.closest?.('[data-optics-mode]');
  if(om){ setTubeOpticsMode(om.dataset.opticsMode); return; }
  const sm = e.target?.closest?.('[data-optics-cfg="smooth"]');
  if(sm){ setTubeOpticsCfg({ smooth: !tubeOpticsCfg.smooth }); return; }
  const rst = e.target?.closest?.('[data-optics-reset]');
  if(rst){ resetTubeOpticsCfg(); return; }
});
document.addEventListener('input', e => {
  const inp = e.target?.closest?.('input[data-optics-cfg]');
  if(!inp) return;
  const k = inp.dataset.opticsCfg;
  if(k && k !== 'smooth'){
    setTubeOpticsCfg({ [k]: Number(inp.value) });
  }
});
function decodeVisPixels(px, targetBuf){
  if(typeof px === 'string'){
    try{
      const bin = atob(px);
      const n3 = Math.floor(bin.length / 3) * 3;
      const out = (targetBuf instanceof Uint8Array && targetBuf.length === n3) ? targetBuf : new Uint8Array(n3);
      for(let i = 0; i < n3; i++) out[i] = bin.charCodeAt(i);
      return out;
    }catch(e){ return null; }
  }
  if(Array.isArray(px)){
    if(px.length === 3 && Array.isArray(px[0]) && px[0].length !== 3){
      const n = px[0].length;
      const n3 = n * 3;
      const out = (targetBuf instanceof Uint8Array && targetBuf.length === n3) ? targetBuf : new Uint8Array(n3);
      for(let i = 0; i < n; i++){
        const o = i * 3;
        out[o] = px[0][i]; out[o + 1] = px[1][i]; out[o + 2] = px[2][i];
      }
      return out;
    }
    const n = px.length;
    const n3 = n * 3;
    const out = (targetBuf instanceof Uint8Array && targetBuf.length === n3) ? targetBuf : new Uint8Array(n3);
    for(let i = 0; i < n; i++){
      const p = px[i], o = i * 3;
      if(p){ out[o] = p[0] || 0; out[o + 1] = p[1] || 0; out[o + 2] = p[2] || 0; }
    }
    return out;
  }
  return null;
}
const VIS_BINARY_MAGIC = 0x4C;
const VIS_BINARY_VERSION = 1;
const VIS_BINARY_HEADER_BYTES = 12;

function decodeBinaryVisFrame(buf, subById){
  if(!(buf instanceof ArrayBuffer) || buf.byteLength < VIS_BINARY_HEADER_BYTES) return null;
  const dv = new DataView(buf);
  if(dv.getUint8(0) !== VIS_BINARY_MAGIC || dv.getUint8(1) !== VIS_BINARY_VERSION) return null;
  const bpp = dv.getUint8(3);
  if(bpp !== 3) return null;
  const isDev = (dv.getUint8(2) & 1) !== 0;
  const subId = dv.getUint32(4, true);
  const rows = dv.getUint16(8, true);
  const cols = dv.getUint16(10, true);
  const meta = subById ? subById.get(subId) : null;
  if(!meta || !meta.visId) return null;
  const byteLen = rows * cols * 3;
  if(byteLen <= 0 || VIS_BINARY_HEADER_BYTES + byteLen > buf.byteLength) return null;
  return {
    visId: meta.visId,
    isDev,
    shape: [rows, cols],
    pixels: new Uint8Array(buf, VIS_BINARY_HEADER_BYTES, byteLen),
  };
}

let _visSubsByKey = new Map();
let _visSubsById = new Map();
let _nextVisSubId = 100;
let _graphSubscribed = false;
function needsVisSubscription(){
  if(!previewLive || document.hidden) return false;
  if(typeof isPreviewVisible === 'function' && isPreviewVisible()) return true;
  if(typeof isLayoutPreviewVisible === 'function' && isLayoutPreviewVisible()) return true;
  if(typeof isVirtualsPreviewVisible === 'function' && isVirtualsPreviewVisible()) return true;
  if(typeof isDesignerPreviewVisible === 'function' && isDesignerPreviewVisible()) return true;
  return false;
}
function computeDesiredVisTargets(){
  const out = new Map();
  if(!needsVisSubscription()) return out;
  const add = (visId, isDev) => {
    if(!visId) return;
    const key = `${isDev ? 'd' : 'v'}:${visId}`;
    if(!out.has(key)) out.set(key, { visId, isDev: !!isDev });
  };
  const isSim = viewMode === 'sim';
  const virtIds = Object.keys(virtualsCache || {});
  const addAllVirtuals = () => { for(let i = 0; i < virtIds.length; i++) add(virtIds[i], false); };
  const addAllTubes = () => {
    const tubes = typeof getTubeDevicesCached === 'function'
      ? getTubeDevicesCached()
      : Object.entries(devicesCache || {}).filter(([, d]) => d && d.type !== 'dummy' && d.type !== 'dmx_usb');
    for(let i = 0; i < tubes.length; i++) add(tubes[i][0], true);
  };

  if(typeof isVirtualsPreviewVisible === 'function' && isVirtualsPreviewVisible()){
    const setVids = typeof getArrActiveSetVirtualIds === 'function' ? getArrActiveSetVirtualIds() : [];
    const targetVids = setVids.length ? setVids : (($('#arrVirtSel')?.value || '') ? [$('#arrVirtSel').value] : []);
    for(const vid of targetVids){
      add(vid, false);
      if(!isSim){
        const segs = virtualsCache[vid]?.segments || [];
        for(let i = 0; i < segs.length; i++) add(segs[i]?.[0], true);
      }
    }
    return out;
  }
  if(typeof isDesignerPreviewVisible === 'function' && isDesignerPreviewVisible()){
    const lay = (typeof sdLayoutId === 'string' && sdLayoutId) ? layoutsCache?.[sdLayoutId] : null;
    if(isSim){
      let added = 0;
      if(typeof sdDraftVirtuals === 'object' && sdDraftVirtuals){
        for(const vid of Object.keys(sdDraftVirtuals)){
          if(virtualsCache[vid]){ add(vid, false); added++; }
        }
      }
      if(lay?.virtuals){
        for(const vid of Object.keys(lay.virtuals)){ add(vid, false); added++; }
      }
      if(!added) addAllVirtuals();
    }else if(lay && typeof getLayoutDevices === 'function'){
      const devs = getLayoutDevices(lay);
      if(devs.length) for(let i = 0; i < devs.length; i++) add(devs[i], true);
      else addAllTubes();
    }else{
      addAllTubes();
    }
    return out;
  }
  if(typeof isLayoutPreviewVisible === 'function' && isLayoutPreviewVisible()){
    if(isSim){
      addAllVirtuals();
    }else if(typeof gridCells === 'object' && gridCells && Object.keys(gridCells).length){
      for(const cell of Object.values(gridCells)){ if(cell?.deviceId) add(cell.deviceId, true); }
    }else{
      addAllTubes();
    }
    return out;
  }
  // Main / Deck preview
  if(isSim){
    addAllVirtuals();
  }else if(activeDeckId && typeof getLayoutDevices === 'function'){
    const deckProf = typeof getLayoutOrRigProfile === 'function' ? getLayoutOrRigProfile(activeDeckId) : layoutsCache?.[activeDeckId];
    const devs = deckProf ? getLayoutDevices(deckProf) : [];
    if(devs.length) for(let i = 0; i < devs.length; i++) add(devs[i], true);
    else addAllTubes();
  }else{
    addAllTubes();
  }
  return out;
}
function syncVisSubscription(force = false){
  if(!ws || ws.readyState !== 1){
    _visSubsByKey.clear();
    _visSubsById.clear();
    return;
  }
  if(force){
    _visSubsByKey.clear();
    _visSubsById.clear();
  }
  const desired = computeDesiredVisTargets();
  for(const [key, sub] of _visSubsByKey){
    if(!desired.has(key)){
      ws.send(JSON.stringify({ id: sub.subId, type: 'unsubscribe_event', event_type: 'visualisation_update' }));
      _visSubsByKey.delete(key);
      _visSubsById.delete(sub.subId);
    }
  }
  for(const [key, t] of desired){
    if(!_visSubsByKey.has(key)){
      const subId = _nextVisSubId++;
      if(_nextVisSubId > 2147483000) _nextVisSubId = 100;
      const entry = { key, subId, visId: t.visId, isDev: t.isDev };
      _visSubsByKey.set(key, entry);
      _visSubsById.set(subId, entry);
      ws.send(JSON.stringify({
        id: subId,
        type: 'subscribe_event',
        event_type: 'visualisation_update',
        binary: true,
        event_filter: { vis_id: t.visId, is_device: t.isDev },
      }));
    }
  }
}
function needsGraphSubscription(){
  if(!document.hidden) return true;
  if(autoBpm) return true;
  if(typeof hypeState !== 'undefined' && hypeState && (hypeState.autoBreakdown || hypeState.autoDrop || hypeState.autoDropFlash)) return true;
  if(typeof queuedDropScene !== 'undefined' && queuedDropScene) return true;
  if(palCycleOn && palCycleMode.startsWith('audio_')) return true;
  if(Object.values(deckCycleState).some(dc => dc.on && dc.mode.startsWith('audio_'))) return true;
  return false;
}
function syncGraphSubscription(force = false){
  if(!ws || ws.readyState !== 1){ _graphSubscribed = false; return; }
  const want = needsGraphSubscription();
  if(!force && want === _graphSubscribed) return;
  _graphSubscribed = want;
  if(want){
    ws.send(JSON.stringify({id:1,type:'subscribe_event',event_type:'graph_update',event_filter:{},ack:true}));
  }else{
    ws.send(JSON.stringify({id:1,type:'unsubscribe_event',event_type:'graph_update'}));
  }
}
document.addEventListener('visibilitychange', () => {
  syncGraphSubscription();
  syncVisSubscription();
  if(!document.hidden){
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
    if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
    if(typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview();
    if(typeof scheduleHeaderSpectrumDraw === 'function') scheduleHeaderSpectrumDraw();
  }
});
function findArr(o,d=0){
  if(Array.isArray(o)&&o.length>3&&typeof o[0]==='number') return o;
  if(o&&typeof o==='object'&&d<4) for(const k in o){ const r=findArr(o[k],d+1); if(r) return r; }
  return null;
}
function applyDecodedVisFrame(visId, isDev, px, shape){
  if(!visId || !px) return;
  const now = performance.now();
  if(isDev === false){
    virtualFrames[visId] = px;
    virtualShapes[visId] = shape ?? null;
    virtualFrameAt[visId] = now;
  }else{
    visFrames[visId] = px;
    visFrameAt[visId] = now;
  }
  if(previewLive && typeof scheduleTubePreview === 'function') scheduleTubePreview();
  if(previewLive && typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
  if(previewLive && typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
  if(previewLive && typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview();
}
function connectWS(){
  clearTimeout(wsReconnectT);
  if(ws){ const old=ws; ws=null; try{old.onclose=null; old.close();}catch(e){} }
  if(!HOST) return;
  const wsProto = (typeof location !== 'undefined' && location.protocol === 'https:') ? 'wss' : 'ws';
  const sock=new WebSocket(`${wsProto}://${HOST}/api/websocket`);
  sock.binaryType = 'arraybuffer';
  ws=sock;
  sock.onopen=()=>{
    lastWsMsg = Date.now();
    setConnected(true);
    _graphSubscribed = false;
    syncGraphSubscription(true);
    logCall('subscribe graph_update','WS','sent',0);
    ws.send(JSON.stringify({id:3,type:'subscribe_event',event_type:'live_state_update',event_filter:{}}));
    ws.send(JSON.stringify({id:4,type:'subscribe_event',event_type:'devices_updated',event_filter:{}}));
    syncVisSubscription(true);
    if(wsWasDropped){
      wsWasDropped=false;
      loadSchema()
        .then(() => Promise.all([loadLayouts(), loadScenes(), loadVirtuals(), loadAudioConfig(), loadDevices(), typeof loadGenrePacks === 'function' ? loadGenrePacks() : null, typeof loadLiveSettings === 'function' ? loadLiveSettings() : null, typeof loadLiveState === 'function' ? loadLiveState() : null]))
        .then(()=>{ if(typeof refreshSceneDesignerIfVisible === 'function') refreshSceneDesignerIfVisible(); })
        .catch(()=>{});
    }
  };
  sock.onmessage=ev=>{
    lastWsMsg = Date.now();
    if(ev.data instanceof ArrayBuffer){
      const frame = decodeBinaryVisFrame(ev.data, _visSubsById);
      if(frame) applyDecodedVisFrame(frame.visId, frame.isDev, frame.pixels, frame.shape);
      return;
    }
    let m; try{ m=JSON.parse(ev.data); }catch(e){ return; }
    const evtType = m.event_type || m.data?.event_type;
    if(evtType === 'live_state_update'){
      const st = m.live_state ?? m.data?.live_state;
      if(st && typeof window.applyServerLiveState === 'function'){
        window.applyServerLiveState(st);
      }
      return;
    }
    if(evtType === 'devices_updated'){
      clearTimeout(window._devicesUpdatedDebounce);
      window._devicesUpdatedDebounce = setTimeout(() => {
        if(typeof loadDevices === 'function') loadDevices();
      }, 250);
      return;
    }
    if(evtType === 'visualisation_update'){
      const visId = m.vis_id ?? m.data?.vis_id;
      const isDev = m.is_device ?? m.data?.is_device;
      const rawPx = m.pixels ?? m.data?.pixels;
      const existingBuf = visId ? (isDev === false ? virtualFrames[visId] : visFrames[visId]) : null;
      const px = decodeVisPixels(rawPx, existingBuf);
      applyDecodedVisFrame(visId, isDev, px, m.shape ?? m.data?.shape ?? null);
      return;
    }
    if(wsSeen<8){ wsSeen++; logCall(ev.data.slice(0,160),'WS','msg',0); }
    const arr = Array.isArray(m.melbank)
      ? m.melbank
      : (Array.isArray(m.data?.melbank) ? m.data.melbank : findArr(m));
    if(!arr || !arr.length) return;
    let maxV = 0.0001, sumV = 0;
    for(let i = 0; i < arr.length; i++){
      const v = arr[i];
      if(v > maxV) maxV = v;
      sumV += v;
    }
    runMax = Math.max(0.25, Math.min(1.0, Math.max(runMax * 0.994, maxV)));
    if(!Array.isArray(levels) || levels.length !== 48) levels = new Array(48).fill(0);
    for(let i = 0; i < 48; i++){
      const a = arr[Math.floor((i / 48) * arr.length)];
      levels[i] = Math.min(1, a / runMax);
    }
    energy = sumV / arr.length / runMax; lastAudio = Date.now();
    // Audio-peak palette cycling now runs natively on the backend (LivePerformanceManager).
    const freqs = Array.isArray(m.frequencies) ? m.frequencies : (Array.isArray(m.data?.frequencies) ? m.data.frequencies : null);
    const detBpm = m.bpm ?? m.data?.bpm;
    if(autoBpm && typeof detBpm === 'number' && detBpm >= 30 && detBpm <= 240){
      const rounded = Math.round(detBpm);
      if(rounded !== bpm){ bpm = rounded; updateStatus(); }
    }
    const agcGain = m.agc_gain ?? m.data?.agc_gain;
    const melGain = m.mel_gain ?? m.data?.mel_gain;
    const audioVol = m.volume ?? m.data?.volume;
    if(typeof audioVol === 'number' && Number.isFinite(audioVol)) inputAmp = Math.max(0, Math.min(1, audioVol));
    if(Boolean(m.input_clip ?? m.data?.input_clip) || (typeof audioVol === 'number' && audioVol >= 0.99)){
      lastClipAt = Date.now();
    }
    const energyState = m.energy_state ?? m.data?.energy_state;
    const dropNow = Boolean(m.drop_now ?? m.data?.drop_now);
    const bassRatio = m.bass_ratio ?? m.data?.bass_ratio;
    const bassGateActive = m.bass_gate_active ?? m.data?.bass_gate_active;
    const bassShare = m.bass_share ?? m.data?.bass_share;
    const bassPunch = m.bass_punch ?? m.data?.bass_punch;
    const gateFlashScale = m.gate_flash_scale ?? m.data?.gate_flash_scale;
    updateSpectrumData(arr, freqs, { agcGain, melGain, audioVol, energyState, dropNow, bassRatio, bassGateActive, bassShare, bassPunch, gateFlashScale, detBpm });
    if(typeof updateBassGateBadge === 'function') updateBassGateBadge(bassGateActive);
    if(typeof handleEnergyTelemetry === 'function') handleEnergyTelemetry({ energyState, dropNow, bassRatio });
  };
  sock.onerror=()=>logCall('websocket error','WS','err',0);
  sock.onclose=()=>{
    if(ws===sock){
      setConnected(false);
      wsWasDropped=true;
      if(HOST){ logCall('websocket closed, reconnecting','WS','close',0); wsReconnectT=setTimeout(connectWS, 1000); }
    }
  };
}
let lastEnergyWidth = '', lastAudioText = '', inputAmp = 0, inputAmpSmooth = 0, lastClipAt = 0, lastClipShown = false;
const eFillEl = $('#eFill'), stAudioEl = $('#stAudio'), vuClipBadgeEl = $('#vuClipBadge'), topEnergyEl = eFillEl?.parentElement || null;
setInterval(()=>{
  if(document.hidden) return;
  const now = Date.now();
  const on = now - lastAudio < 2000;
  const target = on ? inputAmp : 0;
  const coeff = target > inputAmpSmooth ? 0.45 : 0.14;
  inputAmpSmooth += (target - inputAmpSmooth) * coeff;
  if(inputAmpSmooth < 0.002) inputAmpSmooth = 0;
  const pct = Math.min(100, Math.round(inputAmpSmooth*1000)/10);
  const clipStr = `inset(0 ${(100 - pct).toFixed(1)}% 0 0)`;
  if(eFillEl && clipStr !== lastEnergyWidth){ lastEnergyWidth = clipStr; eFillEl.style.clipPath = clipStr; }
  const clipping = on && (now - lastClipAt < 1800);
  if(clipping !== lastClipShown){
    lastClipShown = clipping;
    if(vuClipBadgeEl) vuClipBadgeEl.hidden = !clipping;
    if(topEnergyEl) topEnergyEl.classList.toggle('is-clipping', clipping);
  }
  const aTxt = on
    ? 'live from LedFx'
    : (ws && ws.readyState === 1 ? 'connected, idle' : (ws && ws.readyState === 0 ? 'connecting…' : 'no stream'));
  if(stAudioEl && aTxt !== lastAudioText){ lastAudioText = aTxt; stAudioEl.textContent = aTxt; }
},60);
document.addEventListener('visibilitychange', () => {
  if(!document.hidden && HOST && (!ws || ws.readyState !== 1)){
    wsWasDropped = true;
    connectWS();
  }
});
// segmented controls
document.querySelectorAll('.seg').forEach(g=>g.addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return;
  g.querySelectorAll('button').forEach(x=>x.classList.toggle('on',x===b)); S[g.dataset.k]=b.textContent; updateStatus();
}));
// toggles
$('#guardBtn')?.addEventListener('click',e=>{ S.guard=!S.guard; e.target.classList.toggle('on',S.guard); e.target.textContent='Strobe Guard '+(S.guard?'ON':'OFF'); updateStatus(); });
$('#openHitLiveSettingsBtn')?.addEventListener('click',()=>{
  liveHitSettingsScope = activeDeckId || '__default__';
  const tabBtn = document.querySelector('#tabs button[data-t="live-settings"]');
  if(tabBtn) tabBtn.click();
  setTimeout(()=>{ $('#liveHitsCard')?.scrollIntoView({ behavior:'smooth', block:'start' }); }, 60);
});
$('#lockBtn').addEventListener('click',e=>{ S.lock=!S.lock; e.target.classList.toggle('on',S.lock); e.target.textContent='Perform-Lock '+(S.lock?'ON':'OFF'); document.body.classList.toggle('locked',S.lock); updateStatus(); });
$('#apBtn')?.addEventListener('click',()=>{ toggleSceneCycle(); });
// tap & auto tempo
let autoBpm = false;
let _bpmSyncT = null, _lastSyncedBpm = -1;
function syncActiveBpmToBackend(){
  const val = (typeof bpm === 'number' && bpm >= 30 && bpm <= 300) ? bpm : 0;
  if(val === _lastSyncedBpm) return;
  clearTimeout(_bpmSyncT);
  _bpmSyncT = setTimeout(() => {
    _lastSyncedBpm = val;
    api('/config', {method:'PUT', body:JSON.stringify({audio:{active_bpm: val}})}).catch(()=>{});
    if(typeof syncEqUI === 'function') syncEqUI();
  }, 250);
}
function syncBpmModeUI(){
  const b = $('#autoBpmBtn');
  if(b){
    b.classList.toggle('on', autoBpm);
    b.textContent = autoBpm ? 'Auto' : 'Tap';
  }
}
function tapBpm(){
  autoBpm = false; syncBpmModeUI();
  const now=Date.now(); if(taps.length&&now-taps[taps.length-1]>2000) taps=[]; taps.push(now); if(taps.length>6) taps.shift(); beatRef=now;
  if(taps.length>1){
    const raw = Math.round(60000/((taps[taps.length-1]-taps[0])/(taps.length-1)));
    bpm = Math.max(30, Math.min(240, raw));
    updateStatus();
    syncActiveBpmToBackend();
  }
}
$('#autoBpmBtn')?.addEventListener('click', e => {
  e.stopPropagation();
  autoBpm = !autoBpm;
  syncBpmModeUI();
  if(autoBpm){
    clearTimeout(_bpmSyncT);
    _lastSyncedBpm = -1;
    api('/config', {method:'PUT', body:JSON.stringify({audio:{active_bpm: 0}})}).catch(()=>{});
  } else {
    syncActiveBpmToBackend();
  }
  toast(autoBpm ? 'Auto BPM ON' : 'Manual Tap BPM');
});
$('#autoBpmBtn')?.addEventListener('keydown', e => { e.stopPropagation(); });
$('#stBpm')?.addEventListener('click', e => {
  e.stopPropagation();
  const inp = $('#stBpmInput'), lbl = $('#stBpm');
  if(!inp || !lbl) return;
  lbl.hidden = true;
  inp.hidden = false;
  inp.value = bpm || 120;
  inp.focus();
  inp.select();
});
function commitManualBpm(){
  const inp = $('#stBpmInput'), lbl = $('#stBpm');
  if(!inp || !lbl || inp.hidden) return;
  const v = Math.round(Number(inp.value));
  inp.hidden = true;
  lbl.hidden = false;
  if(Number.isFinite(v) && v >= 30 && v <= 240){
    autoBpm = false;
    bpm = v;
    syncBpmModeUI();
    updateStatus();
    syncActiveBpmToBackend();
  }
}
$('#stBpmInput')?.addEventListener('click', e => e.stopPropagation());
$('#stBpmInput')?.addEventListener('blur', commitManualBpm);
$('#stBpmInput')?.addEventListener('keydown', e => {
  e.stopPropagation();
  if(e.key === 'Enter'){ e.preventDefault(); commitManualBpm(); }
  else if(e.key === 'Escape'){
    e.preventDefault();
    const inp = $('#stBpmInput'), lbl = $('#stBpm');
    if(inp) inp.hidden = true;
    if(lbl) lbl.hidden = false;
  }
});
$('#tapBtn')?.addEventListener('click', tapBpm);
$('#stBpmBox')?.addEventListener('click', tapBpm);
$('#stBpmBox')?.addEventListener('keydown', e => {
  if(e.target !== e.currentTarget) return;
  if(e.key==='Enter'||e.key===' '){ e.preventDefault(); tapBpm(); }
});
let _lastBpmEgg = 0;
function checkBpmMilestone(val){
  const r = Math.round(val || 0);
  if(r === _lastBpmEgg) return;
  _lastBpmEgg = r;
  const fn = window.eggToast || toast;
  if(r === 174) fn('174 BPM — DnB license verified');
  else if(r === 140) fn('140 BPM — Techno / Dubstep sweet spot');
  else if(r === 69) fn('69 BPM — Nice.');
}
let _metronomeDone = false;
const _metTaps = [];
$('#tapBtn')?.addEventListener('click', () => {
  if(_metronomeDone) return;
  const now = performance.now();
  if(_metTaps.length && now - _metTaps[_metTaps.length - 1] > 2000) _metTaps.length = 0;
  _metTaps.push(now);
  if(_metTaps.length >= 8){
    const recent = _metTaps.slice(-8);
    const diffs = [];
    for(let i = 1; i < recent.length; i++) diffs.push(recent[i] - recent[i - 1]);
    const avg = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const maxDev = Math.max(...diffs.map(d => Math.abs(d - avg)));
    if(maxDev < 12){
      _metronomeDone = true;
      (window.eggToast || toast)('Human metronome 🎯');
    }
  }
});
$('#bpmDn')?.addEventListener('click',()=>{ autoBpm=false; syncBpmModeUI(); bpm = Math.max(30, (bpm || 120) - 1); updateStatus(); syncActiveBpmToBackend(); checkBpmMilestone(bpm); });
$('#bpmUp')?.addEventListener('click',()=>{ autoBpm=false; syncBpmModeUI(); bpm = Math.min(240, (bpm || 120) + 1); updateStatus(); syncActiveBpmToBackend(); checkBpmMilestone(bpm); });
// brightness
let briT; $('#briSlider').addEventListener('input',e=>{ $('#briVal').textContent=e.target.value+'%'; clearTimeout(briT); briT=setTimeout(async()=>{
  const patch = {brightness:e.target.value/100};
  for(const id of targets()){ if(!virtualsCache[id]?.active) continue; try{ await api(`/virtuals/${id}/effects`,{method:'PUT',body:JSON.stringify({config:patch})}); patchVirtualConfigCache(id, patch); }catch(err){} } },150); });
// macros
const DEFAULT_MACROS = [
  {n:'Warm Groove',    pal:'Warm Amber',   sp:0.50, se:0.60},
  {n:'Cold Breakdown', pal:'Cold Steel',   sp:0.25, se:0.45},
  {n:'Peak Stutter',   pal:'Neon Punch',   sp:0.90, se:0.85},
  {n:'Build Up',       pal:'Sunset',       sp:0.70, se:0.70},
  {n:'Tropical Flow',  pal:'Forest',       sp:0.45, se:0.55},
  {n:'Dark Techno',    pal:'Crimson Club', sp:0.65, se:0.80},
  {n:'Acid Rave',      pal:'Aqua Acid',    sp:0.82, se:0.78},
  {n:'Afterhours',     pal:'Violet Haze',  sp:0.30, se:0.40},
];
let MACROS = (() => {
  try{
    const saved = JSON.parse(localStorage.getItem('ledfx_vibe_macros') || 'null');
    if(Array.isArray(saved) && saved.length) return saved;
  }catch(e){}
  return DEFAULT_MACROS.map(m => ({...m}));
})();
function saveMacros(){
  try{ localStorage.setItem('ledfx_vibe_macros', JSON.stringify(MACROS)); }catch(e){}
}
function macroPalette(m){
  if(m.pal){
    const found = PALETTES.find(p => p.name === m.pal);
    if(found) return found;
  }
  if(typeof m.p === 'number' && PALETTES[m.p]) return PALETTES[m.p];
  return PALETTES[0];
}
function renderMacros(){
  $('#macros').innerHTML = MACROS.map((m,i) => {
    const pal = macroPalette(m);
    const title = `${pal.name} · Speed ${Math.round(m.sp*100)}% · Sens ${Math.round(m.se*100)}%`;
    return `<div class="macro-wrap"><button class="macro" data-i="${i}" title="${escHtml(title)}" style="background:linear-gradient(135deg,${pal.colors.map(escHtml).join(',')})">${escHtml(m.n)}</button><button class="macro-del" data-del="${i}" title="Remove macro">&times;</button></div>`;
  }).join('');
  document.querySelectorAll('#macros .macro').forEach(b => b.addEventListener('click', async () => {
    if(guardLock()) return;
    const m = MACROS[b.dataset.i];
    if(!m) return;
    const pal = macroPalette(m);
    await quantWait(S.qnt);
    if($('#speedSlider')) $('#speedSlider').value = m.sp * 100;
    if($('#speedVal')) $('#speedVal').textContent = Math.round(m.sp * 100) + '%';
    if($('#sensSlider')) $('#sensSlider').value = m.se * 100;
    if($('#sensVal')) $('#sensVal').textContent = Math.round(m.se * 100) + '%';
    const z = activeDeckId || mainTargetZone || undefined;
    applyPalette(pal, false, z);
    setSpeed(m.sp, z);
    setSensitivity(m.se, z);
  }));
  document.querySelectorAll('#macros .macro-del').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    const idx = Number(b.dataset.del);
    MACROS.splice(idx, 1);
    saveMacros();
    multiPreviewKey = '';
    renderMacros();
  }));
}
$('#macroSaveBtn')?.addEventListener('click', async () => {
  const palName = curPalette?.name || PALETTES[0]?.name || 'Warm Amber';
  const mapped = (typeof getHypeMappedPcts === 'function' && typeof hypeState === 'object' && hypeState)
    ? getHypeMappedPcts(hypeState.hype)
    : null;
  const sp = $('#speedSlider') ? Number($('#speedSlider').value) / 100 : (mapped && Number.isFinite(mapped.spdPct) ? mapped.spdPct / 100 : 0.5);
  const se = $('#sensSlider') ? Number($('#sensSlider').value) / 100 : (mapped && Number.isFinite(mapped.snsPct) ? mapped.snsPct / 100 : 0.5);
  const name = await uiPrompt('Name for this Vibe Macro:', `${palName} ${Math.round(sp*100)}%`, { title: 'Save Vibe Macro', okText: 'Save' });
  if(!name || !name.trim()) return;
  MACROS.push({ n: name.trim(), pal: palName, sp, se });
  saveMacros();
  multiPreviewKey = '';
  renderMacros();
  toast(`Saved Vibe Macro "${name.trim()}"`);
});
$('#macroResetBtn')?.addEventListener('click', () => {
  MACROS = DEFAULT_MACROS.map(m => ({...m}));
  saveMacros();
  multiPreviewKey = '';
  renderMacros();
  toast('Restored default Vibe Macros');
});
// palette lab + color cycler

// ---- Palette Color Cycler ----
const COLOR_CYCLE_MODES = [
  ['bpm_pal', 'BPM → Next Palette'],
  ['bpm_var', 'BPM → Next Variant'],
  ['bpm_rot', 'BPM → Rotate Colors'],
  ['audio_pal', 'Audio Peak → Next Palette'],
  ['audio_var', 'Audio Peak → Next Variant'],
  ['audio_rot', 'Audio Peak → Rotate Colors'],
];
const PARAM_CYCLE_MODES = [
  ['param_smooth', 'Smooth Hue Drift'],
  ['bpm_jump45', 'BPM → Hue Jump (+45°)'],
  ['bpm_jump90', 'BPM → Hue Jump (+90°)'],
  ['bpm_jump137', 'BPM → Hue Jump (Golden)'],
  ['bpm_param_rec', 'BPM → Next Recipe'],
  ['audio_jump90', 'Audio Peak → Hue Jump'],
  ['audio_param_rec', 'Audio Peak → Next Recipe'],
];
function coercePalCycleMode(isParam, mode){
  const list = isParam ? PARAM_CYCLE_MODES : COLOR_CYCLE_MODES;
  if(list.some(([v]) => v === mode)) return mode;
  return list[0][0];
}
function renderPalCycleModeOptionsHtml(isParam, currentMode){
  const list = isParam ? PARAM_CYCLE_MODES : COLOR_CYCLE_MODES;
  const eff = coercePalCycleMode(isParam, currentMode);
  return list.map(([val, lbl]) => `<option value="${val}" ${val === eff ? 'selected' : ''}>${lbl}</option>`).join('');
}
window.renderPalCycleModeOptionsHtml = renderPalCycleModeOptionsHtml;

let palCycleOn = false, palCycleMode = 'bpm_pal', palCycleDiv = 1, palCycleRand = false, palCycleIdx = 0, palCycleNextAt = 0, palCycleSmoothAt = 0, palCycleBusy = false, palBassAvg = 0.05, palLastPeakAt = 0;
const deckCycleState = {};
function getDeckCycle(deckId){
  if(!deckCycleState[deckId]){
    deckCycleState[deckId] = {
      on: false, mode: 'bpm_pal', div: 1, rand: false, idx: 0, nextAt: 0, smoothAt: 0, busy: false, lastPeakAt: 0,
      pal: null, pool: new Set(palCycleSelected ? [...palCycleSelected] : getPaletteGroups().map(g => g.key))
    };
  }
  return deckCycleState[deckId];
}
function pickNextIdx(len, curIdx, rand){
  if(len <= 1) return 0;
  if(!rand) return (curIdx + 1) % len;
  let next = Math.floor(Math.random() * len);
  if(next === curIdx) next = (curIdx + 1 + Math.floor(Math.random() * (len - 1))) % len;
  return next;
}
function rotatePaletteBands(base){
  const norm = normalizePaletteObj(base);
  if(!norm) return null;
  const nextAlt = {};
  if(norm.alt?.low_mid) nextAlt.low = norm.alt.low_mid;
  if(norm.alt?.high_mid) nextAlt.low_mid = norm.alt.high_mid;
  if(norm.alt?.high) nextAlt.high_mid = norm.alt.high;
  if(norm.alt?.low) nextAlt.high = norm.alt.low;
  if(norm.kind === 'parametric' && norm.slots){
    const s = norm.slots;
    return normalizePaletteObj({
      ...norm,
      slots: {
        ...s,
        low: s.low_mid || s.low,
        low_mid: s.high_mid || s.low_mid,
        high_mid: s.high || s.high_mid,
        high: s.low || s.high,
      },
      alt: nextAlt,
    });
  }
  return normalizePaletteObj({
    ...norm,
    low: norm.low_mid,
    low_mid: norm.high_mid,
    high_mid: norm.high,
    high: norm.low,
    alt: nextAlt,
  });
}
function nextVariantInGroup(curPal, rand, zoneKey){
  const active = curPal || PALETTES[0];
  if(!active) return null;
  const gk = getPaletteGroupKey(active);
  const grp = getPaletteGroups().find(g => g.key === gk);
  if(!grp || grp.items.length <= 1) return null;
  const curIdx = Math.max(0, grp.items.findIndex(p => p.name === active.name));
  const nextIdx = pickNextIdx(grp.items.length, curIdx, rand);
  const nextPal = grp.items[nextIdx];
  rememberGroupVariant(nextPal, zoneKey);
  return nextPal;
}
function shiftPaletteColors(zoneOverride){
  if(guardLock()) return;
  const deckId = zoneOverride !== undefined ? zoneOverride : (activeDeckId || '');
  const dc = deckId ? getDeckCycle(deckId) : null;
  const activePal = (dc && dc.pal) || curPalette;
  const isKnownServer = !!(activePal?.name && PALETTES.some(x => x.name === activePal.name));
  if(isKnownServer && typeof window.runLiveAction === 'function'){
    const nextPal = rotatePaletteBands(activePal);
    if(nextPal){
      if(dc) dc.pal = nextPal;
      if(!deckId || deckId === activeDeckId) curPalette = nextPal;
      if(typeof syncPaletteDisplay === 'function') syncPaletteDisplay();
    }
    window.runLiveAction('shift_palette', { zone_id: deckId || undefined, steps: 1 }).catch(e => {
      toast('Shift palette failed: ' + e.message, true);
    });
    return;
  }
  const sid = deckId ? lastDeckScene[deckId] : (lastDeckScene[''] || (typeof lastScene !== 'undefined' ? lastScene : ''));
  const sceneCols = sid && typeof extractSceneColors === 'function' ? extractSceneColors(scenesCache[sid]) : null;
  const base = activePal || (sceneCols && sceneCols.length > 1 ? { name: scenesCache[sid]?.name || sid, colors: sceneCols } : null) || PALETTES[0];
  const nextPal = rotatePaletteBands(base);
  if(!nextPal) return;
  if(dc) dc.pal = nextPal;
  applyPalette(nextPal, false, deckId, { forceDirect: true });
}
$('#shiftPaletteBtn')?.addEventListener('click', () => shiftPaletteColors());
$('#palHueSlider')?.addEventListener('input', e => applyLivePaletteHueShift(undefined, Number(e.target.value), false));
$('#palHueSlider')?.addEventListener('change', e => applyLivePaletteHueShift(undefined, Number(e.target.value), true));
$('#palHueSlider')?.addEventListener('dblclick', () => applyLivePaletteHueShift(undefined, null, true));
$('#palHueReset')?.addEventListener('click', () => applyLivePaletteHueShift(undefined, null, true));

function resolveParamStepForZone(mode, rand, zoneKey, pool, curIdxRef){
  const z = zoneKey || '';
  const active = getZoneActivePalette(z);
  const firstParam = PALETTES.find(p => p.kind === 'parametric') || null;
  if(mode === 'bpm_jump45' || mode === 'bpm_jump90' || mode === 'bpm_jump137' || mode === 'audio_jump90'){
    const base = active?.kind === 'parametric' ? active : firstParam;
    if(!base) return null;
    const baseStep = mode === 'bpm_jump45' ? 45 : (mode === 'bpm_jump137' ? 137 : 90);
    const step = rand ? (35 + Math.floor(Math.random() * 145)) : baseStep;
    const nextHue = normHue360(getParamBaseHue(z, base.default_hue) + step);
    paramBaseHueByZone[z] = nextHue;
    if(!z){
      for(const id of Object.keys(layoutsCache || {})){
        if(layoutsCache[id]?.enabled !== false) paramBaseHueByZone[id] = nextHue;
      }
    }
    updateParametricSwatchPreviews(z);
    return { pal: resolveParametricPalette(base, nextHue), fromParamHue: true };
  }
  if(mode === 'bpm_param_rec' || mode === 'audio_param_rec'){
    let groups = getPaletteGroups('parametric').filter(g => isGroupInPool(g, pool));
    if(!groups.length) groups = getPaletteGroups('parametric');
    if(!groups.length) return null;
    curIdxRef.idx = pickNextIdx(groups.length, curIdxRef.idx, rand);
    const raw = getActiveVariantForGroup(groups[curIdxRef.idx], z);
    const h = getParamBaseHue(z, raw.default_hue);
    paramBaseHueByZone[z] = h;
    return { pal: resolveParametricPalette(raw, h), fromParamHue: false };
  }
  return null;
}

function stepSmoothParamHue(zoneKey, div, dtMs, onDone){
  const z = zoneKey || '';
  const active = getZoneActivePalette(z);
  if(!active || active.kind !== 'parametric'){ onDone(); return; }
  const effBpm = bpm || 120;
  const dtBeats = dtMs / (60000 / effBpm);
  const degPerBeat = 30 / Math.max(0.5, Number(div) || 1);
  const delta = Math.max(1, Math.round(dtBeats * degPerBeat));
  const nextHue = normHue360(getParamBaseHue(z, active.default_hue) + delta);
  paramBaseHueByZone[z] = nextHue;
  if(!z){
    for(const id of Object.keys(layoutsCache || {})){
      if(layoutsCache[id]?.enabled !== false) paramBaseHueByZone[id] = nextHue;
    }
  }
  updateParametricSwatchPreviews(z);
  const resolved = resolveParametricPalette(active, nextHue);
  applyPalette(resolved, true, z, { fromParamHue: true }).finally(onDone);
}

function stepDeckPalCycler(deckId){
  const dc = getDeckCycle(deckId);
  if(!layoutsCache[deckId] || layoutsCache[deckId].enabled === false){
    dc.on = false;
    return;
  }
  if(dc.busy || !dc.on || S.lock || !HOST) return;
  const paramRes = resolveParamStepForZone(dc.mode, dc.rand, deckId, dc.pool, dc);
  if(paramRes){
    dc.pal = paramRes.pal;
    dc.busy = true;
    applyPalette(paramRes.pal, true, deckId, { fromParamHue: paramRes.fromParamHue }).finally(() => { dc.busy = false; });
    return;
  }
  let nextPal;
  if(dc.mode.endsWith('_rot')){
    const deckSid = lastDeckScene[deckId];
    const sceneCols = deckSid && typeof extractSceneColors === 'function' ? extractSceneColors(scenesCache[deckSid]) : null;
    const base = dc.pal || (sceneCols ? { name: scenesCache[deckSid]?.name || deckSid, colors: sceneCols } : null) || curPalette || PALETTES[0];
    nextPal = rotatePaletteBands(base);
    if(!nextPal) return;
    dc.pal = nextPal;
  }else if(dc.mode.endsWith('_var')){
    nextPal = nextVariantInGroup(dc.pal || curPalette, dc.rand, deckId);
    if(!nextPal) return;
    dc.pal = nextPal;
  }else{
    const groups = getPaletteGroups('color').filter(g => isGroupInPool(g, dc.pool));
    if(!groups.length) return;
    dc.idx = pickNextIdx(groups.length, dc.idx, dc.rand);
    nextPal = getActiveVariantForGroup(groups[dc.idx], deckId);
    dc.pal = nextPal;
  }
  dc.busy = true;
  applyPalette(nextPal, true, deckId).finally(() => { dc.busy = false; });
}
function checkAudioPeakCycler(lvls){
  if(!HOST || !Array.isArray(lvls) || !lvls.length) return;
  const anyDeckAudio = Object.values(deckCycleState).some(dc => dc.on && dc.mode.startsWith('audio_'));
  const globalAudio = palCycleOn && palCycleMode.startsWith('audio_');
  if(!globalAudio && !anyDeckAudio) return;
  const bins = Math.min(10, lvls.length);
  let sum = 0;
  for(let i = 0; i < bins; i++) sum += lvls[i];
  const bass = sum / bins;
  const now = Date.now();
  const isPeak = bass > 0.14 && bass > palBassAvg * 1.42;
  if(isPeak){
    if(globalAudio && now - palLastPeakAt > 360){
      palLastPeakAt = now;
      stepPalCycler();
    }
    for(const [did, dc] of Object.entries(deckCycleState)){
      if(dc.on && dc.mode.startsWith('audio_') && now - dc.lastPeakAt > 360){
        dc.lastPeakAt = now;
        stepDeckPalCycler(did);
      }
    }
  }
  palBassAvg = palBassAvg * 0.90 + bass * 0.10;
}
let _syncingCyclersFromServer = false;
let _palCycleWasOn = false;
let _sceneCycleWasOn = false;

function updateCyclePillLabel(pill, row, on){
  if(!pill) return;
  const open = row ? !row.hidden : false;
  pill.classList.toggle('on', !!on);
  pill.setAttribute('aria-expanded', String(open));
  pill.textContent = `Cycle: ${on ? 'ON' : 'OFF'} ${open ? '▴' : '▾'}`;
}

function syncPalCycleUI(){
  const btn = $('#palCycleBtn');
  if(btn){
    const dc = activeDeckId ? getDeckCycle(activeDeckId) : null;
    const isParam = isZoneParametricActive(activeDeckId || '');
    const on = dc ? dc.on : palCycleOn;
    const rawMode = dc ? dc.mode : palCycleMode;
    const mode = coercePalCycleMode(isParam, rawMode);
    if(dc) dc.mode = mode;
    else palCycleMode = mode;
    if(mode !== rawMode && on && !_syncingCyclersFromServer){
      pushPaletteCyclerToServer(activeDeckId || '');
    }
    const div = dc ? dc.div : palCycleDiv;
    const rand = dc ? !!dc.rand : palCycleRand;
    const pool = dc ? dc.pool : palCycleSelected;
    const modeSel = $('#palCycleMode');
    if(modeSel){
      const nextKind = isParam ? 'parametric' : 'color';
      if(modeSel.dataset.palKind !== nextKind){
        modeSel.innerHTML = renderPalCycleModeOptionsHtml(isParam, mode);
        modeSel.dataset.palKind = nextKind;
      }
      modeSel.value = mode;
    }
    if($('#palCycleDiv')) $('#palCycleDiv').value = String(div);
    if($('#palCycleRand')) $('#palCycleRand').checked = rand;
    btn.classList.toggle('on', on);
    btn.textContent = on ? 'Cycle ON' : 'Cycle OFF';
    const palPill = $('#palCycleTogglePill');
    const palRow = $('#palCycleRow');
    if(palRow && on && !_palCycleWasOn) palRow.hidden = false;
    _palCycleWasOn = !!on;
    updateCyclePillLabel(palPill, palRow, on);
    const info = $('#palCycleInfo');
    const poolCount = getPaletteGroups(isParam ? 'parametric' : 'color').filter(g => isGroupInPool(g, pool)).length;
    if(info){
      if(!on) info.textContent = `manual · ${poolCount} selected`;
      else if(mode === 'param_smooth'){
        info.textContent = `smooth drift · ${getParamBaseHue(activeDeckId || '')}°`;
      }else if(mode.includes('_jump')){
        const effBpm = bpm || 120;
        info.textContent = mode.startsWith('bpm') ? `${effBpm} BPM · hue jump` : 'audio peak · hue jump';
      }else if(mode.endsWith('_param_rec')){
        const effBpm = bpm || 120;
        info.textContent = mode.startsWith('bpm') ? `${effBpm} BPM · ÷${div} (${poolCount} rec)` : `audio peak (${poolCount} rec)`;
      }else if(mode.endsWith('_var')){
        const effBpm = bpm || 120;
        const active = dc ? dc.pal : curPalette;
        const grp = active ? getPaletteGroups().find(g => g.key === getPaletteGroupKey(active)) : null;
        const vCnt = grp ? grp.items.length : 0;
        info.textContent = mode.startsWith('bpm') ? `${effBpm} BPM · ÷${div} (${vCnt} var)` : `audio peak (${vCnt} var)`;
      }else{
        const effBpm = bpm || 120;
        info.textContent = mode.startsWith('bpm') ? `${effBpm} BPM · ÷${div} (${poolCount})` : `audio peak (${poolCount})`;
      }
    }
  }
  document.querySelectorAll('.lprev-card').forEach(card => {
    const did = card.dataset.deck;
    if(!did) return;
    const sel = card.querySelector('[data-cyc-mode]');
    if(!sel) return;
    const dc = getDeckCycle(did);
    const isParam = isZoneParametricActive(did);
    const prevDeckMode = dc.mode;
    const coerced = coercePalCycleMode(isParam, dc.mode);
    dc.mode = coerced;
    if(coerced !== prevDeckMode && dc.on && !_syncingCyclersFromServer){
      pushPaletteCyclerToServer(did);
    }
    const nextKind = isParam ? 'parametric' : 'color';
    if(sel.dataset.palKind !== nextKind){
      sel.innerHTML = renderPalCycleModeOptionsHtml(isParam, coerced);
      sel.dataset.palKind = nextKind;
    }
    if(sel.value !== coerced) sel.value = coerced;
  });
}
function stepPalCycler(){
  if(palCycleBusy || !palCycleOn || S.lock || !HOST) return;
  const mode = palCycleMode;
  const ref = { idx: palCycleIdx };
  const paramRes = resolveParamStepForZone(mode, palCycleRand, '', palCycleSelected, ref);
  if(paramRes){
    palCycleIdx = ref.idx;
    palCycleBusy = true;
    applyPalette(paramRes.pal, true, '', { fromParamHue: paramRes.fromParamHue }).finally(() => { palCycleBusy = false; });
    return;
  }
  let nextPal;
  if(mode.endsWith('_rot')){
    nextPal = rotatePaletteBands(curPalette || PALETTES[0]);
    if(!nextPal) return;
  }else if(mode.endsWith('_var')){
    nextPal = nextVariantInGroup(curPalette, palCycleRand, '');
    if(!nextPal) return;
  }else{
    const groups = getPaletteGroups('color').filter(g => isGroupInPool(g, palCycleSelected));
    if(!groups.length) return;
    palCycleIdx = pickNextIdx(groups.length, palCycleIdx, palCycleRand);
    nextPal = getActiveVariantForGroup(groups[palCycleIdx], '');
  }
  palCycleBusy = true;
  applyPalette(nextPal, true, '').finally(() => { palCycleBusy = false; });
}
function pushPaletteCyclerToServer(zoneId){
  if(typeof window.runLiveAction !== 'function') return;
  const z = zoneId || '';
  const dc = z ? getDeckCycle(z) : null;
  const on = dc ? !!dc.on : !!palCycleOn;
  const mode = dc ? dc.mode : palCycleMode;
  const div = Number(dc ? dc.div : palCycleDiv) || 1;
  const rand = dc ? !!dc.rand : !!palCycleRand;
  const poolSet = dc ? dc.pool : palCycleSelected;
  const pool = poolSet ? [...poolSet] : null;
  window.runLiveAction('cycler_set', {
    kind: 'palette',
    zone_id: z || undefined,
    on,
    mode,
    div,
    rand,
    pool,
  }).catch(()=>{});
}
window.pushPaletteCyclerToServer = pushPaletteCyclerToServer;

function pushSceneCyclerToServer(zoneId){
  if(typeof window.runLiveAction !== 'function') return;
  const z = zoneId || '';
  const scyc = z ? getDeckSceneCycle(z) : null;
  const on = scyc ? !!scyc.on : !!sceneCycleOn;
  const div = String(scyc ? scyc.div : sceneCycleDiv || '16b');
  const rand = scyc ? !!scyc.rand : !!sceneCycleRand;
  const poolSet = scyc ? scyc.pool : sceneCycleSelected;
  const pool = poolSet ? [...poolSet] : null;
  window.runLiveAction('cycler_set', {
    kind: 'scene',
    zone_id: z || undefined,
    on,
    div,
    rand,
    pool,
  }).catch(()=>{});
}
window.pushSceneCyclerToServer = pushSceneCyclerToServer;

function syncCyclersFromServer(palCyclers, sceneCyclers){
  _syncingCyclersFromServer = true;
  try{
  if(palCyclers && typeof palCyclers === 'object'){
    const g = palCyclers.__all__;
    if(g && typeof g === 'object'){
      palCycleOn = !!g.on;
      if(typeof g.mode === 'string' && g.mode) palCycleMode = g.mode;
      if(typeof g.div === 'number' && Number.isFinite(g.div)) palCycleDiv = g.div;
      palCycleRand = !!g.rand;
      if(typeof g.nextAtMs === 'number') palCycleNextAt = g.nextAtMs;
    }
    for(const [zk, st] of Object.entries(palCyclers)){
      if(zk === '__all__' || !st || typeof st !== 'object') continue;
      const dc = getDeckCycle(zk);
      dc.on = !!st.on;
      if(typeof st.mode === 'string' && st.mode) dc.mode = st.mode;
      if(typeof st.div === 'number' && Number.isFinite(st.div)) dc.div = st.div;
      dc.rand = !!st.rand;
      if(typeof st.nextAtMs === 'number') dc.nextAt = st.nextAtMs;
      const card = document.querySelector(`.lprev-card[data-deck="${CSS.escape(zk)}"]`);
      if(card){
        const btn = card.querySelector('[data-cyc-btn]');
        if(btn){ btn.classList.toggle('on', dc.on); btn.textContent = dc.on ? 'Cycle ON' : 'Cycle OFF'; }
        const sel = card.querySelector('[data-cyc-mode]');
        if(sel && sel.value !== dc.mode) sel.value = dc.mode;
        const dSel = card.querySelector('[data-cyc-div]');
        if(dSel && dSel.value !== String(dc.div)) dSel.value = String(dc.div);
        const rChk = card.querySelector('[data-cyc-rand]');
        if(rChk) rChk.checked = dc.rand;
      }
    }
    syncPalCycleUI();
  }
  if(sceneCyclers && typeof sceneCyclers === 'object'){
    const g = sceneCyclers.__all__;
    if(g && typeof g === 'object'){
      sceneCycleOn = !!g.on;
      if(g.div) sceneCycleDiv = String(g.div);
      sceneCycleRand = !!g.rand;
      if(typeof g.nextAtMs === 'number') sceneCycleNextAt = g.nextAtMs;
    }
    for(const [zk, st] of Object.entries(sceneCyclers)){
      if(zk === '__all__' || !st || typeof st !== 'object') continue;
      const scyc = getDeckSceneCycle(zk);
      scyc.on = !!st.on;
      if(st.div) scyc.div = String(st.div);
      scyc.rand = !!st.rand;
      if(typeof st.nextAtMs === 'number') scyc.nextAt = st.nextAtMs;
      const card = document.querySelector(`.lprev-card[data-deck="${CSS.escape(zk)}"]`);
      if(card){
        const btn = card.querySelector('[data-scyc-btn]');
        if(btn){ btn.classList.toggle('on', scyc.on); btn.textContent = scyc.on ? 'Scene Cycle ON' : 'Scene Cycle OFF'; }
        const dSel = card.querySelector('[data-scyc-div]');
        if(dSel && dSel.value !== scyc.div) dSel.value = scyc.div;
        const rChk = card.querySelector('[data-scyc-rand]');
        if(rChk) rChk.checked = scyc.rand;
      }
    }
    syncSceneCycleUI();
  }
  }finally{
    _syncingCyclersFromServer = false;
  }
}
window.syncCyclersFromServer = syncCyclersFromServer;

$('#palPoolAllBtn')?.addEventListener('click', () => {
  const allKeys = getPaletteGroups().map(g => g.key);
  if(activeDeckId){
    getDeckCycle(activeDeckId).pool = new Set(allKeys);
    multiPreviewKey = '';
  }else{
    palCycleSelected = new Set(allKeys);
    savePalCyclePool();
  }
  renderPalettes(); syncPalCycleUI();
  pushPaletteCyclerToServer(activeDeckId || '');
});
$('#palPoolNoneBtn')?.addEventListener('click', () => {
  if(activeDeckId){
    getDeckCycle(activeDeckId).pool.clear();
    multiPreviewKey = '';
  }else{
    palCycleSelected.clear();
    savePalCyclePool();
  }
  renderPalettes(); syncPalCycleUI();
  pushPaletteCyclerToServer(activeDeckId || '');
});
$('#palCycleBtn')?.addEventListener('click', () => {
  if(activeDeckId){
    const dc = getDeckCycle(activeDeckId);
    dc.on = !dc.on;
    dc.nextAt = Date.now();
    multiPreviewKey = '';
  }else{
    palCycleOn = !palCycleOn;
    palCycleNextAt = Date.now();
  }
  syncPalCycleUI();
  pushPaletteCyclerToServer(activeDeckId || '');
});
$('#palCycleMode')?.addEventListener('change', e => {
  if(activeDeckId){ getDeckCycle(activeDeckId).mode = e.target.value; multiPreviewKey = ''; }
  else{ palCycleMode = e.target.value; }
  syncPalCycleUI();
  pushPaletteCyclerToServer(activeDeckId || '');
});
$('#palCycleDiv')?.addEventListener('change', e => {
  if(activeDeckId){
    const dc = getDeckCycle(activeDeckId);
    dc.div = Number(e.target.value) || 1;
    dc.nextAt = Date.now();
    multiPreviewKey = '';
  }else{
    palCycleDiv = Number(e.target.value) || 1;
    palCycleNextAt = Date.now();
  }
  syncPalCycleUI();
  pushPaletteCyclerToServer(activeDeckId || '');
});
$('#palCycleRand')?.addEventListener('change', e => {
  if(activeDeckId){ getDeckCycle(activeDeckId).rand = e.target.checked; multiPreviewKey = ''; }
  else{ palCycleRand = e.target.checked; }
  pushPaletteCyclerToServer(activeDeckId || '');
});

let sceneCycleSelected = null;
try{
  const savedScyc = JSON.parse(localStorage.getItem('ledfx_scene_cycle_pool') || 'null');
  if(Array.isArray(savedScyc)) sceneCycleSelected = new Set(savedScyc);
}catch(e){}
function saveSceneCyclePool(){
  if(!sceneCycleSelected) return;
  try{ localStorage.setItem('ledfx_scene_cycle_pool', JSON.stringify([...sceneCycleSelected])); }catch(e){}
}
let sceneCycleOn = false, sceneCycleDiv = '16b', sceneCycleRand = false, sceneCycleIdx = 0, sceneCycleNextAt = 0, sceneCycleBusy = false;
const deckSceneCycleState = {};
function getDeckSceneCycle(deckId){
  if(!deckSceneCycleState[deckId]){
    deckSceneCycleState[deckId] = { on: false, div: '16b', rand: false, idx: 0, nextAt: 0, busy: false, pool: null };
  }
  return deckSceneCycleState[deckId];
}
function sceneIntervalMs(val){
  const s = String(val || '16b');
  if(s.endsWith('s')) return Math.max(1000, Number(s.slice(0, -1)) * 1000);
  const beats = Number(s.replace('b','')) || 16;
  return (60000 / (bpm || 120)) * beats;
}
function getSceneCycleTargetIds(deckId){
  const all = Object.keys(scenesCache || {});
  if(deckId){
    return all.filter(id => !isSceneHidden(id) && sceneMatchesLayoutFor(scenesCache[id], deckId));
  }
  return all.filter(id => !isSceneHidden(id) && sceneMatchesLayout(scenesCache[id]));
}
function syncSceneCycleUI(){
  const scyc = activeDeckId ? getDeckSceneCycle(activeDeckId) : null;
  const on = scyc ? scyc.on : sceneCycleOn;
  const div = scyc ? scyc.div : sceneCycleDiv;
  const rand = scyc ? !!scyc.rand : sceneCycleRand;
  const pool = scyc ? scyc.pool : sceneCycleSelected;
  const nextAt = scyc ? scyc.nextAt : sceneCycleNextAt;
  if($('#sceneCycleDiv')) $('#sceneCycleDiv').value = div;
  if($('#sceneCycleRand')) $('#sceneCycleRand').checked = rand;
  const btn = $('#sceneCycleBtn');
  if(btn){
    btn.classList.toggle('on', on);
    btn.textContent = on ? 'Scene Cycle ON' : 'Scene Cycle OFF';
  }
  const scPill = $('#sceneCycleTogglePill');
  const scRow = $('#sceneCycleRow');
  if(scRow && on && !_sceneCycleWasOn) scRow.hidden = false;
  _sceneCycleWasOn = !!on;
  updateCyclePillLabel(scPill, scRow, on);
  const apBtn = $('#apBtn');
  if(apBtn){
    apBtn.classList.toggle('on', on);
    apBtn.textContent = 'Auto-pilot ' + (on ? 'ON' : 'OFF');
  }
  const info = $('#sceneCycleInfo');
  if(info){
    const visIds = getSceneCycleTargetIds(activeDeckId);
    const poolCnt = pool ? visIds.filter(id => pool.has(id)).length : visIds.length;
    if(!on){ info.textContent = `${poolCnt} selected`; }
    else if(poolCnt === 0){
      info.textContent = 'pool empty · paused';
    }else{
      const divLbl = $('#sceneCycleDiv')?.selectedOptions?.[0]?.textContent || div;
      const left = nextAt > 0 ? Math.max(0, Math.ceil((nextAt - Date.now()) / 1000)) : 0;
      info.textContent = left > 0 ? `${divLbl} · ${poolCnt} selected · ${left}s` : `${divLbl} · ${poolCnt} selected`;
    }
  }
}
function toggleSceneCycle(){
  if(activeDeckId){
    const scyc = getDeckSceneCycle(activeDeckId);
    scyc.on = !scyc.on;
    scyc.nextAt = Date.now() + sceneIntervalMs(scyc.div);
    multiPreviewKey = '';
  }else{
    sceneCycleOn = !sceneCycleOn;
    sceneCycleNextAt = Date.now() + sceneIntervalMs(sceneCycleDiv);
  }
  syncSceneCycleUI();
  pushSceneCyclerToServer(activeDeckId || '');
}
function stepSceneCycler(){
  if(S.lock || sceneCycleBusy) return;
  let ids = getSceneCycleTargetIds('');
  if(sceneCycleSelected) ids = ids.filter(id => sceneCycleSelected.has(id));
  if(typeof filterSceneIdsByHype === 'function') ids = filterSceneIdsByHype(ids);
  if(!ids.length) return;
  sceneCycleIdx = pickNextIdx(ids.length, sceneCycleIdx, sceneCycleRand);
  sceneCycleBusy = true;
  Promise.resolve(activateScene(ids[sceneCycleIdx], '', { forceNow: true, globalScope: true })).finally(() => { sceneCycleBusy = false; });
}
function stepDeckSceneCycler(deckId){
  const scyc = getDeckSceneCycle(deckId);
  if(!layoutsCache[deckId] || layoutsCache[deckId].enabled === false){
    scyc.on = false;
    return;
  }
  if(S.lock || scyc.busy || !scyc.on) return;
  let ids = getSceneCycleTargetIds(deckId);
  if(scyc.pool) ids = ids.filter(id => scyc.pool.has(id));
  if(typeof filterSceneIdsByHype === 'function') ids = filterSceneIdsByHype(ids);
  if(!ids.length) return;
  scyc.idx = pickNextIdx(ids.length, scyc.idx, scyc.rand);
  scyc.busy = true;
  Promise.resolve(activateScene(ids[scyc.idx], deckId, { forceNow: true })).finally(() => { scyc.busy = false; });
}
$('#sceneCycleBtn')?.addEventListener('click', toggleSceneCycle);
$('#sceneCycleDiv')?.addEventListener('change', e => {
  if(activeDeckId){
    const scyc = getDeckSceneCycle(activeDeckId);
    scyc.div = e.target.value;
    scyc.nextAt = Date.now() + sceneIntervalMs(scyc.div);
    multiPreviewKey = '';
  }else{
    sceneCycleDiv = e.target.value || '16b';
    sceneCycleNextAt = Date.now() + sceneIntervalMs(sceneCycleDiv);
  }
  syncSceneCycleUI();
  pushSceneCyclerToServer(activeDeckId || '');
});
$('#sceneCycleRand')?.addEventListener('change', e => {
  if(activeDeckId){ getDeckSceneCycle(activeDeckId).rand = e.target.checked; multiPreviewKey = ''; }
  else{ sceneCycleRand = e.target.checked; }
  pushSceneCyclerToServer(activeDeckId || '');
});
$('#scenePoolAllBtn')?.addEventListener('click', () => {
  if(activeDeckId){
    getDeckSceneCycle(activeDeckId).pool = new Set(getSceneCycleTargetIds(activeDeckId));
    multiPreviewKey = '';
  }else{
    sceneCycleSelected = new Set(Object.keys(scenesCache || {}));
    saveSceneCyclePool();
  }
  renderScenes();
  syncSceneCycleUI();
  pushSceneCyclerToServer(activeDeckId || '');
});
$('#scenePoolNoneBtn')?.addEventListener('click', () => {
  if(activeDeckId){
    getDeckSceneCycle(activeDeckId).pool = new Set();
    multiPreviewKey = '';
  }else{
    sceneCycleSelected = new Set();
    saveSceneCyclePool();
  }
  renderScenes();
  syncSceneCycleUI();
  pushSceneCyclerToServer(activeDeckId || '');
});

// Palette, Scene, and Smooth Parametric Hue Drift cyclers now run on the backend
// (LivePerformanceManager._cycler_loop). Keep only lightweight local UI variant ticks.
setInterval(() => {
  if(!HOST || document.hidden) return;
  if(typeof tickVariantCyclers === 'function') tickVariantCyclers(Date.now());
}, 100);
// tabs
$('#tabs').addEventListener('click',e=>{ const b=e.target.closest('button'); if(!b) return;
  if(typeof releaseMomentaryHits === 'function') releaseMomentaryHits(); else cancelActiveHits();
  if(b.dataset.t==='main') activeDeckId = b.dataset.deck || '';
  document.querySelectorAll('#tabs button').forEach(x=>x.classList.toggle('on',x===b));
  document.querySelectorAll('.pane').forEach(p=>p.hidden=p.id!=='pane-'+b.dataset.t);
  if(b.dataset.t==='diag'){
    $('#log').textContent=callLog.join('\n')||'no calls yet';
    if(typeof loadConfigFiles === 'function') loadConfigFiles();
  }
  if(b.dataset.t==='eq'){ if(typeof invalidateSpectrumSize === 'function') invalidateSpectrumSize(); requestAnimationFrame(drawSpectrum); }
  if(b.dataset.t==='main'){ renderDeckTabs(); renderScenes(); renderPalettes(); syncPalCycleUI(); syncSceneCycleUI(); syncFullColorUI(); syncMainCtlSliders(); syncPaletteHueUI(); if(typeof syncKeepPaletteUI === 'function') syncKeepPaletteUI(); if(typeof renderDeckFxSettings === 'function') renderDeckFxSettings(); if(typeof scheduleTubePreview === 'function') scheduleTubePreview(); }
  if(b.dataset.t==='designer'){ if(typeof renderSceneDesigner === 'function') renderSceneDesigner({ syncActive: true }); if(typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview(); }
  if(b.dataset.t==='virtuals'){ if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview(); }
  if(b.dataset.t==='lab'){
    if(typeof renderLabFromActivePills === 'function') renderLabFromActivePills();
    if(typeof renderParamLabSavedList === 'function') renderParamLabSavedList();
  }
  if(b.dataset.t==='layout'){ if(typeof renderLayoutEditorBoxes === 'function') renderLayoutEditorBoxes(); if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview(); }
  if(b.dataset.t==='live-settings'){ if(typeof renderLiveHitSettingsUI === 'function') renderLiveHitSettingsUI(); }
  syncVisSubscription(); });
$('#resync').addEventListener('click',()=>connect());
// status + scene cycler countdown
function updateStatus(){
  if($('#stBpm')) $('#stBpm').textContent=bpm||'—';
  const vs=Object.values(virtualsCache); const virtTxt=vs.length?`${vs.filter(v=>v.active).length}/${vs.length} active`:'—';
  if($('#stVirt')) $('#stVirt').textContent=virtTxt;
  if($('#virtCount')) $('#virtCount').textContent=vs.length?`(${virtTxt})`:'';
  if($('#stMode')) $('#stMode').textContent=`${S.qnt} · ${S.int} · ${S.trans} · ${S.guard?'guard':'no guard'}${S.lock?' · LOCK':''}`;
  if($('#diagInfo')) $('#diagInfo').textContent=HOST?`host ${HOST} · ${Object.keys(virtualsCache).length} virtuals`:'not connected';
}
setInterval(()=>{
  if(document.hidden) return;
  updateStatus();
  if(sceneCycleOn || (activeDeckId && getDeckSceneCycle(activeDeckId).on)) syncSceneCycleUI();
},1000);

$('#sceneCycleTogglePill')?.addEventListener('click', () => {
  const row = $('#sceneCycleRow');
  if(row) row.hidden = !row.hidden;
  const scyc = activeDeckId ? getDeckSceneCycle(activeDeckId) : null;
  updateCyclePillLabel($('#sceneCycleTogglePill'), row, scyc ? scyc.on : sceneCycleOn);
});
$('#palCycleTogglePill')?.addEventListener('click', () => {
  const row = $('#palCycleRow');
  if(row) row.hidden = !row.hidden;
  const dc = activeDeckId ? getDeckCycle(activeDeckId) : null;
  updateCyclePillLabel($('#palCycleTogglePill'), row, dc ? dc.on : palCycleOn);
});

const COMPACT_MODE_KEY = 'ledfx_compact_mode_v1';
let compactModeOn = localStorage.getItem(COMPACT_MODE_KEY) === '1';
function applyCompactMode(on){
  compactModeOn = !!on;
  document.body.classList.toggle('compact-mode', compactModeOn);
  const btn = $('#compactModeBtn');
  if(btn){
    btn.classList.toggle('on', compactModeOn);
    btn.setAttribute('aria-pressed', String(compactModeOn));
  }
  try{ localStorage.setItem(COMPACT_MODE_KEY, compactModeOn ? '1' : '0'); }catch(_){}
}
$('#compactModeBtn')?.addEventListener('click', () => applyCompactMode(!compactModeOn));
applyCompactMode(compactModeOn);
window.toggleCompactMode = () => applyCompactMode(!compactModeOn);
