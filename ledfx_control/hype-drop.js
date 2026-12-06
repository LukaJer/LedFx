// Master Energy / "Hype" Macro Dial, Drop & Breakdown HUD, and Cue-on-Drop
const HYPE_STORAGE_KEY = 'ledfx_hype_state';

let hypeState = (() => {
  const def = {
    hype: 55,
    scaleSpeed: true,
    scaleSens: true,
    scaleDecay: true,
    scaleBri: false,
    scaleElements: true,
    breakLatch: false,
    filterCycler: false,
    cueOnDrop: false,
    autoDropFlash: false,
  };
  try{
    const raw = JSON.parse(localStorage.getItem(HYPE_STORAGE_KEY) || 'null');
    if(raw && typeof raw === 'object'){
      const h = Number(raw.hype);
      return {
        hype: Number.isFinite(h) ? Math.max(0, Math.min(100, Math.round(h))) : def.hype,
        scaleSpeed: raw.scaleSpeed !== undefined ? !!raw.scaleSpeed : def.scaleSpeed,
        scaleSens: raw.scaleSens !== undefined ? !!raw.scaleSens : def.scaleSens,
        scaleDecay: raw.scaleDecay !== undefined ? !!raw.scaleDecay : def.scaleDecay,
        scaleBri: !!raw.scaleBri,
        scaleElements: raw.scaleElements !== undefined ? !!raw.scaleElements : def.scaleElements,
        breakLatch: !!raw.breakLatch,
        filterCycler: !!raw.filterCycler,
        cueOnDrop: !!raw.cueOnDrop,
        autoDropFlash: !!raw.autoDropFlash,
      };
    }
  }catch(e){}
  return def;
})();

function saveHypeState(){
  try{ localStorage.setItem(HYPE_STORAGE_KEY, JSON.stringify(hypeState)); }catch(e){}
}

function getHypeTier(hype){
  if(hype < 35) return { key: 'chill', label: 'CHILL', cls: 'tier-chill', intMode: 'Soft', snap: 20 };
  if(hype < 75) return { key: 'groove', label: 'GROOVE', cls: 'tier-groove', intMode: 'Normal', snap: 55 };
  return { key: 'peak', label: 'PEAK', cls: 'tier-peak', intMode: 'Peak', snap: 95 };
}

function getHypeMappedPcts(hype){
  const h = Math.max(0, Math.min(100, Number(hype) || 0));
  return {
    briPct: Math.round(38 + 0.62 * h),
    spdPct: Math.round(18 + 0.74 * h),
    snsPct: Math.round(28 + 0.60 * h),
  };
}

function syncHypeTogglesUI(){
  $('#hypeSpdBtn')?.classList.toggle('on', hypeState.scaleSpeed);
  $('#hypeSnsBtn')?.classList.toggle('on', hypeState.scaleSens);
  $('#hypeDecBtn')?.classList.toggle('on', hypeState.scaleDecay);
  $('#hypeBriBtn')?.classList.toggle('on', hypeState.scaleBri);
  $('#hypeElemBtn')?.classList.toggle('on', hypeState.scaleElements);
  $('#energyBreakLatchBtn')?.classList.toggle('on', hypeState.breakLatch);
  const filterBtn = $('#hypeFilterBtn');
  if(filterBtn){
    filterBtn.classList.toggle('on', hypeState.filterCycler);
    filterBtn.textContent = 'Filter Cycler ' + (hypeState.filterCycler ? 'ON' : 'OFF');
  }
  const cueBtn = $('#cueDropBtn');
  if(cueBtn){
    cueBtn.classList.toggle('on', hypeState.cueOnDrop);
    cueBtn.textContent = 'Cue on Drop ' + (hypeState.cueOnDrop ? 'ON' : 'OFF');
  }
  const flashBtn = $('#autoDropFlashBtn');
  if(flashBtn){
    flashBtn.classList.toggle('on', hypeState.autoDropFlash);
    flashBtn.textContent = 'Drop Flash ' + (hypeState.autoDropFlash ? 'ON' : 'OFF');
  }
}

function getHypeTargetScopeLabel(){
  if(typeof activeDeckId !== 'undefined' && activeDeckId){
    return layoutsCache?.[activeDeckId]?.name || activeDeckId;
  }
  if(typeof mainTargetZone !== 'undefined' && mainTargetZone){
    return layoutsCache?.[mainTargetZone]?.name || mainTargetZone;
  }
  return 'All Zones';
}

function syncHypeUI(syncSliders){
  const h = hypeState.hype;
  const tier = getHypeTier(h);
  const sl = $('#hypeSlider');
  if(sl) sl.value = h;
  const valEl = $('#hypeVal');
  if(valEl) valEl.textContent = h + '%';
  const tierEl = $('#hypeTier');
  if(tierEl){
    tierEl.textContent = tier.label;
    tierEl.className = 'hype-tier ' + tier.cls;
  }
  const scopeEl = $('#hypeScope');
  if(scopeEl) scopeEl.textContent = getHypeTargetScopeLabel();
  document.querySelectorAll('.hype-snap').forEach(btn => {
    btn.classList.toggle('on', Number(btn.dataset.hype) === tier.snap);
  });
  if(typeof S !== 'undefined'){
    S.int = tier.intMode;
    document.querySelectorAll('.seg[data-k="int"] button').forEach(b => {
      b.classList.toggle('on', b.textContent === tier.intMode);
    });
    if(typeof updateStatus === 'function') updateStatus();
  }
  syncHypeTogglesUI();

  if(syncSliders){
    const { briPct, spdPct, snsPct } = getHypeMappedPcts(h);
    const z = (typeof activeDeckId !== 'undefined' && activeDeckId) ? activeDeckId : ((typeof mainTargetZone !== 'undefined' && mainTargetZone) ? mainTargetZone : '');
    const outBlocked = !hypeState.scaleBri ||
      (typeof blackoutOn !== 'undefined' && blackoutOn) ||
      (typeof whiteoutOn !== 'undefined' && whiteoutOn) ||
      (z && typeof deckOutMode !== 'undefined' && (deckOutMode[z] === 'black' || deckOutMode[z] === 'white'));
    if(!outBlocked){
      if($('#briSlider')) $('#briSlider').value = briPct;
      if($('#briVal')) $('#briVal').textContent = briPct + '%';
    }
    if($('#speedSlider')) $('#speedSlider').value = spdPct;
    if($('#speedVal')) $('#speedVal').textContent = spdPct + '%';
    if($('#sensSlider')) $('#sensSlider').value = snsPct;
    if($('#sensVal')) $('#sensVal').textContent = snsPct + '%';

    const deckCards = (typeof activeDeckId !== 'undefined' && activeDeckId)
      ? [document.querySelector(`.lprev-card[data-deck="${CSS.escape(activeDeckId)}"]`)].filter(Boolean)
      : [...document.querySelectorAll('.lprev-card[data-deck]')].filter(c => !z || c.dataset.deck === z);
    for(const card of deckCards){
      const did = card.dataset.deck;
      const dBlocked = !hypeState.scaleBri ||
        (typeof blackoutOn !== 'undefined' && blackoutOn) ||
        (typeof whiteoutOn !== 'undefined' && whiteoutOn) ||
        (did && typeof deckOutMode !== 'undefined' && (deckOutMode[did] === 'black' || deckOutMode[did] === 'white'));
      if(did && typeof getDeckCardCtl === 'function'){
        const dc = getDeckCardCtl(did);
        if(!dBlocked) dc.bri = briPct;
        dc.spd = spdPct;
        dc.sns = snsPct;
      }
      if(!dBlocked){
        const brEl = card.querySelector('[data-ctl="bri"]'), brVal = card.querySelector('[data-val="bri"]');
        if(brEl) brEl.value = briPct;
        if(brVal) brVal.textContent = briPct + '%';
      }
      const spEl = card.querySelector('[data-ctl="spd"]'), spVal = card.querySelector('[data-val="spd"]');
      if(spEl) spEl.value = spdPct;
      if(spVal) spVal.textContent = spdPct + '%';
      const snEl = card.querySelector('[data-ctl="sns"]'), snVal = card.querySelector('[data-val="sns"]');
      if(snEl) snEl.value = snsPct;
      if(snVal) snVal.textContent = snsPct + '%';
    }
  }
}

let hypeApplyTimer = null;
async function applyHypeToDevices(zoneOverride){
  if(typeof guardLock === 'function' && guardLock()) return;
  const { briPct, spdPct, snsPct } = getHypeMappedPcts(hypeState.hype);
  const z = zoneOverride !== undefined
    ? (zoneOverride || undefined)
    : ((typeof activeDeckId !== 'undefined' && activeDeckId)
      ? activeDeckId
      : ((typeof mainTargetZone !== 'undefined' && mainTargetZone) ? mainTargetZone : undefined));
  const outBlocked = !hypeState.scaleBri ||
    (typeof blackoutOn !== 'undefined' && blackoutOn) ||
    (typeof whiteoutOn !== 'undefined' && whiteoutOn) ||
    (z && typeof deckOutMode !== 'undefined' && (deckOutMode[z] === 'black' || deckOutMode[z] === 'white'));
  const tasks = [];
  if(!outBlocked && typeof setZoneBrightness === 'function'){
    tasks.push(setZoneBrightness(briPct / 100, z));
  }
  if(hypeState.scaleSpeed && typeof setSpeed === 'function') tasks.push(setSpeed(spdPct / 100, z, true));
  if(hypeState.scaleSens && typeof setSensitivity === 'function') tasks.push(setSensitivity(snsPct / 100, z, true));
  if(hypeState.scaleDecay && typeof setDecay === 'function') tasks.push(setDecay(hypeState.hype / 100, z));
  if(hypeState.scaleElements && typeof setElements === 'function') tasks.push(setElements(hypeState.hype / 100, z));
  if(tasks.length) await Promise.all(tasks);
}

$('#hypeSlider')?.addEventListener('input', e => {
  const val = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0)));
  hypeState.hype = val;
  saveHypeState();
  syncHypeUI(true);
  clearTimeout(hypeApplyTimer);
  hypeApplyTimer = setTimeout(applyHypeToDevices, 120);
});

document.querySelectorAll('.hype-snap').forEach(btn => {
  btn.addEventListener('click', () => {
    const val = Math.max(0, Math.min(100, Math.round(Number(btn.dataset.hype) || 0)));
    hypeState.hype = val;
    saveHypeState();
    syncHypeUI(true);
    clearTimeout(hypeApplyTimer);
    applyHypeToDevices();
  });
});

$('#hypeSpdBtn')?.addEventListener('click', () => {
  hypeState.scaleSpeed = !hypeState.scaleSpeed;
  saveHypeState();
  syncHypeTogglesUI();
});
$('#hypeSnsBtn')?.addEventListener('click', () => {
  hypeState.scaleSens = !hypeState.scaleSens;
  saveHypeState();
  syncHypeTogglesUI();
});
$('#hypeDecBtn')?.addEventListener('click', () => {
  hypeState.scaleDecay = !hypeState.scaleDecay;
  saveHypeState();
  syncHypeTogglesUI();
});
$('#hypeBriBtn')?.addEventListener('click', () => {
  hypeState.scaleBri = !hypeState.scaleBri;
  saveHypeState();
  syncHypeTogglesUI();
  toast(hypeState.scaleBri ? 'Master Energy now scales Brightness' : 'Master Energy keeps Brightness independent');
});
$('#hypeElemBtn')?.addEventListener('click', () => {
  hypeState.scaleElements = !hypeState.scaleElements;
  saveHypeState();
  syncHypeTogglesUI();
});
$('#energyBreakLatchBtn')?.addEventListener('pointerdown', e => {
  e.preventDefault();
  e.stopPropagation();
  hypeState.breakLatch = !hypeState.breakLatch;
  saveHypeState();
  syncHypeTogglesUI();
  if(!hypeState.breakLatch && breakActive) endBreak();
  toast(hypeState.breakLatch ? 'Break Latch ON (click Break to toggle)' : 'Break Latch OFF (hold Break)');
});

$('#hypeFilterBtn')?.addEventListener('click', () => {
  hypeState.filterCycler = !hypeState.filterCycler;
  saveHypeState();
  syncHypeTogglesUI();
  toast(hypeState.filterCycler ? 'Hype Cycler filter ON' : 'Hype Cycler filter OFF');
});

$('#cueDropBtn')?.addEventListener('click', () => {
  hypeState.cueOnDrop = !hypeState.cueOnDrop;
  saveHypeState();
  syncHypeTogglesUI();
  if(!hypeState.cueOnDrop) clearDropQueue();
  toast(hypeState.cueOnDrop ? 'Cue on Drop ON — clicked scenes wait for next Drop' : 'Cue on Drop OFF');
});

$('#autoDropFlashBtn')?.addEventListener('click', () => {
  hypeState.autoDropFlash = !hypeState.autoDropFlash;
  saveHypeState();
  syncHypeTogglesUI();
  toast(hypeState.autoDropFlash ? 'Auto Drop Flash ON' : 'Auto Drop Flash OFF');
});

function filterSceneIdsByHype(ids){
  if(!hypeState.filterCycler || !Array.isArray(ids) || !ids.length) return ids;
  const h = hypeState.hype;
  const filtered = ids.filter(id => {
    const tags = typeof getSceneTags === 'function' ? getSceneTags(scenesCache[id]) : [];
    if(h < 35) return tags.includes('chill');
    if(h < 75) return tags.some(t => t === 'house' || t === 'chill' || t === 'trippy');
    return tags.some(t => t === 'dynamic' || t === 'strobe' || t === 'techno' || t === 'peak' || t === 'hard') || !tags.includes('chill');
  });
  return filtered.length ? filtered : ids;
}

// Drop & Breakdown HUD + Cue-on-Drop
let queuedDropScene = null;
let lastDropActive = false;
let lastDropHandledAt = 0;

function syncDropQueueUI(){
  const bar = $('#dropQueueBar');
  const txt = $('#dropQueueText');
  const sw = $('#dropQueueSwatch');
  const dropBtn = $('#energyDropBtn');
  const qId = queuedDropScene ? queuedDropScene.id : '';
  document.querySelectorAll('.scene[data-id]').forEach(btn => {
    btn.classList.toggle('drop-queued', !!qId && btn.dataset.id === qId);
  });
  if(dropBtn){
    dropBtn.classList.toggle('has-queue', !!queuedDropScene);
    dropBtn.textContent = queuedDropScene ? 'Drop ▶' : 'Drop';
  }
  if(bar){
    bar.hidden = !queuedDropScene;
  }
  if(sw){
    const cols = queuedDropScene && typeof extractSceneColors === 'function'
      ? (extractSceneColors(scenesCache[queuedDropScene.id]) || [])
      : [];
    sw.innerHTML = cols.length ? cols.slice(0, 4).map(c => `<i style="background:${c}"></i>`).join('') : '';
    sw.hidden = !cols.length;
  }
  if(txt){
    const name = queuedDropScene ? (scenesCache[queuedDropScene.id]?.name || queuedDropScene.id) : '—';
    txt.textContent = queuedDropScene ? `Next on Drop: ${name}` : 'Queued: —';
  }
}

function clearDropQueue(){
  queuedDropScene = null;
  syncDropQueueUI();
}

function queueDropScene(id, deckId){
  if(!id) return false;
  queuedDropScene = { id, deckId: deckId || '' };
  syncDropQueueUI();
  if(typeof toast === 'function') toast('Queued for Drop: ' + (scenesCache[id]?.name || id));
  return true;
}

function tryQueueDropScene(id, deckId){
  if(!hypeState.cueOnDrop) return false;
  return queueDropScene(id, deckId);
}

// ---- Manual Break (momentary / latch) & Drop (fire queued or momentary boost) ----
let breakActive = false;
let breakRestoreMap = null;
let dropBoostActive = false;
let dropBoostRestoreMap = null;

function getEnergyTargetZone(){
  return (typeof activeDeckId !== 'undefined' && activeDeckId)
    ? activeDeckId
    : ((typeof mainTargetZone !== 'undefined' && mainTargetZone) ? mainTargetZone : undefined);
}

function buildBreakPatch(effType, curCfg, baseCfg){
  const props = effectsSchema[effType]?.schema?.properties || {};
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const patch = {};
  if(typeof buildSpeedPatch === 'function') Object.assign(patch, buildSpeedPatch(effType, 0.25, baseCfg));
  if(typeof buildDecayPatch === 'function') Object.assign(patch, buildDecayPatch(effType, 0.20, baseCfg));
  if(typeof buildSensPatch === 'function') Object.assign(patch, buildSensPatch(effType, 0.30, baseCfg));
  const curBri = typeof curCfg?.brightness === 'number' ? curCfg.brightness : 1.0;
  patch.brightness = Number(Math.max(0.15, curBri * 0.55).toFixed(4));
  if(has('flash_count')) patch.flash_count = 1;
  if(has('flash_2_enabled')) patch.flash_2_enabled = false;
  return patch;
}

function buildDropBoostPatch(effType, curCfg, baseCfg){
  const props = effectsSchema[effType]?.schema?.properties || {};
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const patch = {};
  if(typeof buildSpeedPatch === 'function') Object.assign(patch, buildSpeedPatch(effType, 1.0, baseCfg));
  if(typeof buildDecayPatch === 'function') Object.assign(patch, buildDecayPatch(effType, 1.0, baseCfg));
  if(typeof buildSensPatch === 'function') Object.assign(patch, buildSensPatch(effType, 1.0, baseCfg));
  if(typeof buildElementsPatch === 'function') Object.assign(patch, buildElementsPatch(effType, 1.0, baseCfg));
  patch.brightness = 1.0;
  if(has('flash_brightness')) patch.flash_brightness = 1.0;
  if(has('flash_2_enabled')) patch.flash_2_enabled = true;
  if(has('flash_2_brightness')) patch.flash_2_brightness = 1.0;
  if(has('flash_count') && typeof props.flash_count.maximum === 'number'){
    patch.flash_count = Math.min(props.flash_count.maximum, Math.max(patch.flash_count || 2, 4));
  }
  if(has('flash_2_count') && typeof props.flash_2_count.maximum === 'number'){
    patch.flash_2_count = Math.min(props.flash_2_count.maximum, Math.max(patch.flash_2_count || 2, 4));
  }
  return patch;
}

function snapshotVirtualRestore(z, patchBuilder){
  const restore = {};
  const updates = [];
  for(const id of targets(z)){
    const v = virtualsCache[id];
    if(!v?.effect?.type) continue;
    const props = effectsSchema[v.effect.type]?.schema?.properties || {};
    const curCfg = v.effect.config || {};
    const baseCfg = typeof ensureBaseCfgForVirtual === 'function' ? ensureBaseCfgForVirtual(id, v) : curCfg;
    const patch = patchBuilder(v.effect.type, curCfg, baseCfg);
    if(!Object.keys(patch).length) continue;
    const saved = {};
    for(const k of Object.keys(patch)){
      if(k in curCfg) saved[k] = curCfg[k];
      else if(baseCfg && k in baseCfg) saved[k] = baseCfg[k];
      else if(props[k] && 'default' in props[k]) saved[k] = props[k].default;
    }
    restore[id] = saved;
    updates.push({ id, patch });
  }
  return { restore, updates };
}

async function sendVirtualUpdates(updates){
  const jobs = updates.map(({ id, patch }) =>
    api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({config:patch})})
      .then(()=>{ if(typeof patchVirtualConfigCache === 'function') patchVirtualConfigCache(id, patch); })
      .catch(()=>{})
  );
  await Promise.all(jobs);
}

async function restoreVirtualSnapshot(restoreMap){
  if(!restoreMap) return;
  const updates = Object.entries(restoreMap)
    .filter(([, saved]) => saved && Object.keys(saved).length)
    .map(([id, saved]) => ({ id, patch: saved }));
  await sendVirtualUpdates(updates);
}

let breakInFlight = null;
let dropInFlight = null;

async function startBreak(){
  if(breakActive || (typeof guardLock === 'function' && guardLock())) return;
  breakActive = true;
  $('#energyBreakBtn')?.classList.add('on');
  const { restore, updates } = snapshotVirtualRestore(getEnergyTargetZone(), buildBreakPatch);
  breakRestoreMap = restore;
  const p = sendVirtualUpdates(updates);
  breakInFlight = p;
  await p;
  if(breakInFlight === p) breakInFlight = null;
}

async function endBreak(){
  if(!breakActive) return;
  breakActive = false;
  $('#energyBreakBtn')?.classList.remove('on');
  const map = breakRestoreMap;
  breakRestoreMap = null;
  if(breakInFlight) await breakInFlight;
  await restoreVirtualSnapshot(map);
}

async function startDrop(){
  if(typeof guardLock === 'function' && guardLock()) return;
  const inheritedRestore = breakActive ? breakRestoreMap : null;
  if(breakActive){
    breakActive = false;
    $('#energyBreakBtn')?.classList.remove('on');
    breakRestoreMap = null;
  }
  $('#energyDropBtn')?.classList.add('on');
  if(queuedDropScene){
    const q = queuedDropScene;
    clearDropQueue();
    if(typeof activateScene === 'function') activateScene(q.id, q.deckId, { forceNow: true });
    if(hypeState.autoDropFlash && typeof triggerOneshotFlash === 'function'){
      triggerOneshotFlash(q.deckId || getEnergyTargetZone());
    }
    return;
  }
  if(dropBoostActive) return;
  dropBoostActive = true;
  const { restore, updates } = snapshotVirtualRestore(getEnergyTargetZone(), buildDropBoostPatch);
  if(inheritedRestore){
    for(const [id, saved] of Object.entries(inheritedRestore)){
      restore[id] = { ...(restore[id] || {}), ...saved };
    }
  }
  dropBoostRestoreMap = restore;
  const p = sendVirtualUpdates(updates);
  dropInFlight = p;
  if(hypeState.autoDropFlash && typeof triggerOneshotFlash === 'function'){
    triggerOneshotFlash(getEnergyTargetZone());
  }
  await p;
  if(dropInFlight === p) dropInFlight = null;
}

async function endDrop(){
  $('#energyDropBtn')?.classList.remove('on');
  if(!dropBoostActive) return;
  dropBoostActive = false;
  const map = dropBoostRestoreMap;
  dropBoostRestoreMap = null;
  if(dropInFlight) await dropInFlight;
  await restoreVirtualSnapshot(map);
}

const breakBtnEl = $('#energyBreakBtn');
if(breakBtnEl){
  breakBtnEl.addEventListener('pointerdown', e => {
    e.preventDefault();
    if(hypeState.breakLatch){
      if(breakActive) endBreak();
      else startBreak();
    }else{
      startBreak();
    }
  });
  const releaseBreak = () => { if(!hypeState.breakLatch && breakActive) endBreak(); };
  breakBtnEl.addEventListener('pointerup', releaseBreak);
  breakBtnEl.addEventListener('pointercancel', releaseBreak);
  breakBtnEl.addEventListener('pointerleave', releaseBreak);
}

const dropBtnEl = $('#energyDropBtn');
if(dropBtnEl){
  dropBtnEl.addEventListener('pointerdown', e => {
    e.preventDefault();
    startDrop();
  });
  const releaseDrop = () => { endDrop(); };
  dropBtnEl.addEventListener('pointerup', releaseDrop);
  dropBtnEl.addEventListener('pointercancel', releaseDrop);
  dropBtnEl.addEventListener('pointerleave', releaseDrop);
}

$('#dropQueueFireBtn')?.addEventListener('click', () => {
  if(!queuedDropScene) return;
  const q = queuedDropScene;
  clearDropQueue();
  if(typeof activateScene === 'function') activateScene(q.id, q.deckId, { forceNow: true });
});

$('#dropQueueClearBtn')?.addEventListener('click', () => {
  clearDropQueue();
});

let lastPillMode = '', lastBadgeText = '';
function handleEnergyTelemetry(telemetry){
  if(!telemetry || typeof telemetry !== 'object') return;
  const state = telemetry.energyState || 'normal';
  const dropNow = !!telemetry.dropNow;
  const isDrop = dropNow || state === 'drop';
  const isBreakdown = !isDrop && state === 'breakdown';
  const ratioTxt = typeof telemetry.bassRatio === 'number' && Number.isFinite(telemetry.bassRatio)
    ? telemetry.bassRatio.toFixed(2) + 'x'
    : '';

  const pillMode = isDrop ? 'drop' : (isBreakdown ? 'breakdown' : 'normal');
  if(pillMode !== lastPillMode){
    lastPillMode = pillMode;
    const pill = $('#stEnergyPill');
    const valEl = $('#stEnergyVal');
    if(pill){
      pill.classList.toggle('is-breakdown', isBreakdown);
      pill.classList.toggle('is-drop', isDrop);
    }
    if(valEl){
      valEl.textContent = isDrop ? 'DROP!' : (isBreakdown ? 'BREAKDOWN · AGC HELD' : 'NORMAL');
    }
  }

  const stateLbl = isDrop ? 'DROP!' : (isBreakdown ? 'BREAKDOWN' : 'NORMAL');
  const badgeText = ratioTxt ? `${stateLbl} · ${ratioTxt}` : stateLbl;
  const badge = $('#eqEnergyBadge');
  if(badge){
    if(badgeText !== lastBadgeText){
      lastBadgeText = badgeText;
      badge.textContent = badgeText;
    }
    badge.classList.toggle('is-breakdown', isBreakdown);
    badge.classList.toggle('is-drop', isDrop);
  }

  const now = Date.now();
  if(isDrop && !lastDropActive && (now - lastDropHandledAt > 1500)){
    lastDropHandledAt = now;
    if(queuedDropScene){
      const { id, deckId } = queuedDropScene;
      clearDropQueue();
      if(typeof activateScene === 'function') activateScene(id, deckId, { forceNow: true });
      if(typeof toast === 'function') toast('Drop! Activated ' + (scenesCache[id]?.name || id));
    }
    if(hypeState.autoDropFlash && typeof S !== 'undefined' && !S.lock && typeof tool === 'function'){
      tool({ tool: 'oneshot', color: 'white', ramp: 5, hold: S.guard ? 90 : 160, fade: S.guard ? 220 : 380 }).catch(() => {});
    }
  }
  lastDropActive = isDrop;
}

async function resetEnergyBaseline(){
  try{
    await api('/audio/energy/reset', { method: 'POST' });
    lastDropActive = false;
    lastDropHandledAt = 0;
    handleEnergyTelemetry({ energyState: 'normal', dropNow: false, bassRatio: 1.0 });
    if(typeof toast === 'function') toast('Energy baseline reset');
  }catch(e){
    if(typeof toast === 'function') toast('Energy reset failed: ' + e.message, true);
  }
}

$('#resetEnergyBtn')?.addEventListener('click', resetEnergyBaseline);
$('#eqResetEnergyBtn')?.addEventListener('click', resetEnergyBaseline);

syncHypeUI(false);
syncDropQueueUI();
