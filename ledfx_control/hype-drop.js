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
    scaleBeatSkip: true,
    scaleAmbience: true,
    ambBaseline: 0,
    ambChillLift: 65,
    ambPeakDarken: 70,
    ambZeroThresh: 30,
    breakLatch: false,
    filterCycler: false,
    cueOnDrop: false,
    autoDropFlash: false,
    autoBreakdown: false,
    autoDrop: false,
    packDriveEnergy: true,
    packDrivePalettes: true,
  };
  try{
    const raw = JSON.parse(localStorage.getItem(HYPE_STORAGE_KEY) || 'null');
    if(raw && typeof raw === 'object'){
      const h = Number(raw.hype);
      const ab = Number(raw.ambBaseline);
      const al = Number(raw.ambChillLift);
      const ad = Number(raw.ambPeakDarken);
      const az = Number(raw.ambZeroThresh);
      return {
        hype: Number.isFinite(h) ? Math.max(0, Math.min(100, Math.round(h))) : def.hype,
        scaleSpeed: raw.scaleSpeed !== undefined ? !!raw.scaleSpeed : def.scaleSpeed,
        scaleSens: raw.scaleSens !== undefined ? !!raw.scaleSens : def.scaleSens,
        scaleDecay: raw.scaleDecay !== undefined ? !!raw.scaleDecay : def.scaleDecay,
        scaleBri: !!raw.scaleBri,
        scaleElements: raw.scaleElements !== undefined ? !!raw.scaleElements : def.scaleElements,
        scaleBeatSkip: raw.scaleBeatSkip !== undefined ? !!raw.scaleBeatSkip : def.scaleBeatSkip,
        scaleAmbience: raw.scaleAmbience !== undefined ? !!raw.scaleAmbience : def.scaleAmbience,
        ambBaseline: Number.isFinite(ab) ? Math.max(-50, Math.min(80, Math.round(ab))) : def.ambBaseline,
        ambChillLift: Number.isFinite(al) ? Math.max(0, Math.min(100, Math.round(al))) : def.ambChillLift,
        ambPeakDarken: Number.isFinite(ad) ? Math.max(0, Math.min(100, Math.round(ad))) : def.ambPeakDarken,
        ambZeroThresh: Number.isFinite(az) ? Math.max(10, Math.min(45, Math.round(az))) : def.ambZeroThresh,
        breakLatch: !!raw.breakLatch,
        filterCycler: !!raw.filterCycler,
        cueOnDrop: !!raw.cueOnDrop,
        autoDropFlash: !!raw.autoDropFlash,
        autoBreakdown: !!raw.autoBreakdown,
        autoDrop: !!raw.autoDrop,
        packDriveEnergy: raw.packDriveEnergy !== undefined ? !!raw.packDriveEnergy : true,
        packDrivePalettes: raw.packDrivePalettes !== undefined ? !!raw.packDrivePalettes : true,
      };
    }
  }catch(e){}
  return def;
})();

const NEUTRAL_ENERGY_RANGE = {
  speed_min: 0.18, speed_mid: 0.55, speed_max: 0.92,
  sens_min: 0.28, sens_mid: 0.58, sens_max: 0.88,
  decay_min: 0.0, decay_mid: 0.50, decay_max: 1.0,
  elements_min: 0.0, elements_mid: 0.50, elements_max: 1.0,
  bri_min: 0.38, bri_mid: 0.69, bri_max: 1.0,
};
function resolveRangeTriplet(r, minK, midK, maxK){
  const lo = Number.isFinite(Number(r?.[minK])) ? Number(r[minK]) : 0;
  const hi = Number.isFinite(Number(r?.[maxK])) ? Number(r[maxK]) : 1;
  const rawMid = r?.[midK];
  const mid = (rawMid !== null && rawMid !== undefined && Number.isFinite(Number(rawMid)))
    ? Math.max(lo, Math.min(hi, Number(rawMid)))
    : (lo + hi) / 2;
  return [lo, mid, hi];
}
function evalTriCurve(lo, mid, hi, t){
  const u = Math.max(0, Math.min(1, t));
  if(u <= 0.5) return Math.max(0, Math.min(1, lo + (mid - lo) * (u * 2)));
  return Math.max(0, Math.min(1, mid + (hi - mid) * ((u - 0.5) * 2)));
}
let genrePacksCache = {};
let activeGenrePackId = '';
let genrePacksInitialized = false;
let prePackPalPool = null;
let editingPackId = '';
let packDraft = null;

function getActiveGenrePack(){
  if(!activeGenrePackId) return null;
  return genrePacksCache[activeGenrePackId] || null;
}
function getActiveEnergyRange(){
  const p = hypeState.packDriveEnergy ? getActiveGenrePack() : null;
  return (p && p.energy_range) ? { ...NEUTRAL_ENERGY_RANGE, ...p.energy_range } : NEUTRAL_ENERGY_RANGE;
}
function getActiveMoodPaletteSet(){
  if(!hypeState.packDrivePalettes) return null;
  const p = getActiveGenrePack();
  if(!p || !Array.isArray(p.palettes) || !p.palettes.length) return null;
  return new Set(p.palettes);
}
window.getActiveGenrePack = getActiveGenrePack;
window.getActiveMoodPaletteSet = getActiveMoodPaletteSet;

function saveHypeState(){
  try{ localStorage.setItem(HYPE_STORAGE_KEY, JSON.stringify(hypeState)); }catch(e){}
}

function getHypeTier(hype){
  if(hype <= 0) return { key: 'chill', label: '🧊 CHILLIN', cls: 'tier-chill', intMode: 'Soft', snap: 20 };
  if(hype < 35) return { key: 'chill', label: 'CHILL', cls: 'tier-chill', intMode: 'Soft', snap: 20 };
  if(hype < 75) return { key: 'groove', label: 'GROOVE', cls: 'tier-groove', intMode: 'Normal', snap: 55 };
  if(hype >= 100) return { key: 'peak', label: '🔥 FULL SEND', cls: 'tier-peak', intMode: 'Peak', snap: 95 };
  return { key: 'peak', label: 'PEAK', cls: 'tier-peak', intMode: 'Peak', snap: 95 };
}

function getHypeMappedPcts(hype){
  const t = Math.max(0, Math.min(100, Number(hype) || 0)) / 100;
  const r = getActiveEnergyRange();
  const [bLo, bMid, bHi] = resolveRangeTriplet(r, 'bri_min', 'bri_mid', 'bri_max');
  const [spLo, spMid, spHi] = resolveRangeTriplet(r, 'speed_min', 'speed_mid', 'speed_max');
  const [snLo, snMid, snHi] = resolveRangeTriplet(r, 'sens_min', 'sens_mid', 'sens_max');
  const [dLo, dMid, dHi] = resolveRangeTriplet(r, 'decay_min', 'decay_mid', 'decay_max');
  const [eLo, eMid, eHi] = resolveRangeTriplet(r, 'elements_min', 'elements_mid', 'elements_max');
  return {
    briPct: Math.round(evalTriCurve(bLo, bMid, bHi, t) * 100),
    spdPct: Math.round(evalTriCurve(spLo, spMid, spHi, t) * 100),
    snsPct: Math.round(evalTriCurve(snLo, snMid, snHi, t) * 100),
    decVal: evalTriCurve(dLo, dMid, dHi, t),
    elemVal: evalTriCurve(eLo, eMid, eHi, t),
  };
}

function getAmbienceOpts(){
  return {
    baseline: (Number(hypeState.ambBaseline) || 0) / 100,
    chillLift: (Number(hypeState.ambChillLift) ?? 65) / 100,
    peakDarken: (Number(hypeState.ambPeakDarken) ?? 70) / 100,
    zeroThresh: (Number(hypeState.ambZeroThresh) ?? 30) / 100,
  };
}

function syncHypeAmbienceTuningUI(){
  const base = Number(hypeState.ambBaseline) || 0;
  const lift = Number(hypeState.ambChillLift) ?? 65;
  const dark = Number(hypeState.ambPeakDarken) ?? 70;
  const zero = Number(hypeState.ambZeroThresh) ?? 30;
  if($('#hypeAmbBaseSl')) $('#hypeAmbBaseSl').value = base;
  if($('#hypeAmbBaseVal')) $('#hypeAmbBaseVal').textContent = (base > 0 ? '+' : '') + base + '%';
  if($('#hypeAmbLiftSl')) $('#hypeAmbLiftSl').value = lift;
  if($('#hypeAmbLiftVal')) $('#hypeAmbLiftVal').textContent = lift + '%';
  if($('#hypeAmbDarkSl')) $('#hypeAmbDarkSl').value = dark;
  if($('#hypeAmbDarkVal')) $('#hypeAmbDarkVal').textContent = dark + '%';
  if($('#hypeAmbZeroSl')) $('#hypeAmbZeroSl').value = zero;
  if($('#hypeAmbZeroVal')) $('#hypeAmbZeroVal').textContent = '<' + zero + '%';
  const ro = $('#hypeAmbReadout');
  if(ro){
    const e = (Number(hypeState.hype) || 0) / 100;
    const parts = [];
    if(hypeState.scaleAmbience){
      if(e < zero / 100) parts.push('Zero-BG wakeup active');
      else if(e < 0.55) parts.push('Chill ambient lift');
      else if(e > 0.60) parts.push('Peak base darken');
      else parts.push('Groove neutral base');
      if(base !== 0) parts.push(`Baseline ${base > 0 ? '+' : ''}${base}%`);
    }else{
      parts.push('Ambience OFF');
    }
    if(hypeState.scaleBeatSkip){
      const skipHint = e < 0.18 ? 'sparse (up to ÷4)' : (e < 0.38 ? 'relaxed (+1 skip)' : (e >= 0.88 ? 'every kick (÷1)' : (e >= 0.72 ? 'tighter (÷2)' : 'scene default')));
      parts.push(`Beat Skip: ${skipHint}`);
    }else{
      parts.push('Beat Skip OFF');
    }
    ro.textContent = parts.join(' · ');
  }
}

function setHypeCardState(sel, on){
  const el = $(sel);
  if(!el) return;
  el.classList.toggle('on', !!on);
  const st = el.querySelector('.hype-card-state');
  if(st) st.textContent = on ? 'ON' : 'OFF';
}

function syncHypeOptionsSummary(){
  const sum = $('#hypeOptsSummary');
  if(!sum) return;
  const chips = [];
  if(hypeState.scaleSpeed) chips.push('<span class="hype-sum-chip">Speed</span>');
  if(hypeState.scaleSens) chips.push('<span class="hype-sum-chip">Sens</span>');
  if(hypeState.scaleDecay) chips.push('<span class="hype-sum-chip">Decay</span>');
  if(hypeState.scaleBri) chips.push('<span class="hype-sum-chip">Bri</span>');
  if(hypeState.scaleElements) chips.push('<span class="hype-sum-chip">Elements</span>');
  if(hypeState.scaleBeatSkip) chips.push('<span class="hype-sum-chip">Beat Skip</span>');
  if(hypeState.scaleAmbience) chips.push('<span class="hype-sum-chip">Ambience</span>');
  const base = Number(hypeState.ambBaseline) || 0;
  if(hypeState.scaleAmbience && base !== 0){
    chips.push(`<span class="hype-sum-chip amb">BG ${base > 0 ? '+' : ''}${base}%</span>`);
  }
  if(hypeState.filterCycler) chips.push('<span class="hype-sum-chip auto">Filter Cycler</span>');
  if(hypeState.cueOnDrop) chips.push('<span class="hype-sum-chip auto">Cue on Drop</span>');
  if(hypeState.autoDropFlash) chips.push('<span class="hype-sum-chip auto">Drop Flash</span>');
  if(hypeState.autoBreakdown || hypeState.autoDrop) chips.push('<span class="hype-sum-chip auto">Auto Break/Drop</span>');
  sum.innerHTML = chips.length ? chips.join('') : '<span class="hype-sum-chip muted">No scaling active</span>';
}

function syncHypeTogglesUI(){
  setHypeCardState('#hypeSpdBtn', hypeState.scaleSpeed);
  setHypeCardState('#hypeSnsBtn', hypeState.scaleSens);
  setHypeCardState('#hypeDecBtn', hypeState.scaleDecay);
  setHypeCardState('#hypeBriBtn', hypeState.scaleBri);
  setHypeCardState('#hypeElemBtn', hypeState.scaleElements);
  setHypeCardState('#hypeSkipBtn', hypeState.scaleBeatSkip);
  setHypeCardState('#hypeAmbBtn', hypeState.scaleAmbience);
  $('#energyBreakLatchBtn')?.classList.toggle('on', hypeState.breakLatch);
  $('#packDriveEnergyBtn')?.classList.toggle('on', hypeState.packDriveEnergy);
  $('#packDrivePalBtn')?.classList.toggle('on', hypeState.packDrivePalettes);
  setHypeCardState('#hypeFilterBtn', hypeState.filterCycler);
  setHypeCardState('#cueDropBtn', hypeState.cueOnDrop);
  setHypeCardState('#autoDropFlashBtn', hypeState.autoDropFlash);
  syncHypeAmbienceTuningUI();
  syncHypeOptionsSummary();
}

function getHypeTargetScopeLabel(){
  if(typeof activeDeckId !== 'undefined' && activeDeckId){
    return (typeof getLayoutOrRigProfile === 'function' ? getLayoutOrRigProfile(activeDeckId)?.name : layoutsCache?.[activeDeckId]?.name) || activeDeckId;
  }
  if(typeof mainTargetZone !== 'undefined' && mainTargetZone){
    return (typeof getLayoutOrRigProfile === 'function' ? getLayoutOrRigProfile(mainTargetZone)?.name : layoutsCache?.[mainTargetZone]?.name) || mainTargetZone;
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
  if(syncSliders && typeof S !== 'undefined'){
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
  const z = zoneOverride !== undefined
    ? (zoneOverride || undefined)
    : ((typeof activeDeckId !== 'undefined' && activeDeckId)
      ? activeDeckId
      : ((typeof mainTargetZone !== 'undefined' && mainTargetZone) ? mainTargetZone : undefined));
  await patchLiveState({
    hype: hypeState.hype,
    scaleSpeed: hypeState.scaleSpeed,
    scaleSens: hypeState.scaleSens,
    scaleDecay: hypeState.scaleDecay,
    scaleBri: hypeState.scaleBri,
    scaleElements: hypeState.scaleElements,
    scaleBeatSkip: hypeState.scaleBeatSkip,
    scaleAmbience: hypeState.scaleAmbience,
    ambBaseline: hypeState.ambBaseline,
    ambChillLift: hypeState.ambChillLift,
    ambPeakDarken: hypeState.ambPeakDarken,
    ambZeroThresh: hypeState.ambZeroThresh,
    ...(z ? { zoneId: z } : {}),
  });
}

let _hypeSliderDragging = false;
let _hypeSliderGuardUntil = 0;
const _ambSliderGuardUntil = {};
const _hypeSliderEl = $('#hypeSlider');
if(_hypeSliderEl){
  _hypeSliderEl.addEventListener('pointerdown', () => {
    _hypeSliderDragging = true;
    _hypeSliderGuardUntil = performance.now() + 450;
  });
  const _endHypeDrag = () => {
    if(!_hypeSliderDragging) return;
    _hypeSliderDragging = false;
    _hypeSliderGuardUntil = performance.now() + 350;
  };
  _hypeSliderEl.addEventListener('pointerup', _endHypeDrag);
  _hypeSliderEl.addEventListener('pointercancel', _endHypeDrag);
  _hypeSliderEl.addEventListener('change', _endHypeDrag);
  window.addEventListener('pointerup', _endHypeDrag);
  window.addEventListener('blur', _endHypeDrag);
  _hypeSliderEl.addEventListener('input', e => {
    if(typeof guardLock === 'function' && guardLock()){
      syncHypeUI(false);
      return;
    }
    _hypeSliderGuardUntil = performance.now() + 450;
    const val = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0)));
    hypeState.hype = val;
    saveHypeState();
    syncHypeUI(true);
    clearTimeout(hypeApplyTimer);
    hypeApplyTimer = setTimeout(applyHypeToDevices, 120);
  });
}

document.querySelectorAll('.hype-snap').forEach(btn => {
  btn.addEventListener('click', () => {
    if(typeof guardLock === 'function' && guardLock()) return;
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
  patchLiveState({ scaleSpeed: hypeState.scaleSpeed }).catch(()=>{});
});
$('#hypeSnsBtn')?.addEventListener('click', () => {
  hypeState.scaleSens = !hypeState.scaleSens;
  saveHypeState();
  syncHypeTogglesUI();
  patchLiveState({ scaleSens: hypeState.scaleSens }).catch(()=>{});
});
$('#hypeDecBtn')?.addEventListener('click', () => {
  hypeState.scaleDecay = !hypeState.scaleDecay;
  saveHypeState();
  syncHypeTogglesUI();
  patchLiveState({ scaleDecay: hypeState.scaleDecay }).catch(()=>{});
});
$('#hypeBriBtn')?.addEventListener('click', () => {
  hypeState.scaleBri = !hypeState.scaleBri;
  saveHypeState();
  syncHypeTogglesUI();
  patchLiveState({ scaleBri: hypeState.scaleBri }).catch(()=>{});
  toast(hypeState.scaleBri ? 'Master Energy now scales Brightness' : 'Master Energy keeps Brightness independent');
});
$('#hypeElemBtn')?.addEventListener('click', () => {
  hypeState.scaleElements = !hypeState.scaleElements;
  saveHypeState();
  syncHypeTogglesUI();
  patchLiveState({ scaleElements: hypeState.scaleElements }).catch(()=>{});
});
$('#hypeSkipBtn')?.addEventListener('click', () => {
  hypeState.scaleBeatSkip = !hypeState.scaleBeatSkip;
  saveHypeState();
  syncHypeTogglesUI();
  patchLiveState({ scaleBeatSkip: hypeState.scaleBeatSkip }).catch(()=>{});
});
$('#hypeAmbBtn')?.addEventListener('click', () => {
  hypeState.scaleAmbience = !hypeState.scaleAmbience;
  saveHypeState();
  syncHypeTogglesUI();
  patchLiveState({ scaleAmbience: hypeState.scaleAmbience }).catch(()=>{});
});
$('#hypeOptsToggle')?.addEventListener('click', () => {
  const drawer = $('#hypeOptsDrawer');
  const btn = $('#hypeOptsToggle');
  if(!drawer || !btn) return;
  const open = drawer.hidden;
  drawer.hidden = !open;
  btn.classList.toggle('on', open);
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if(open) syncHypeAmbienceTuningUI();
});
function bindHypeAmbSlider(id, key, min, max){
  const el = $(id);
  if(!el) return;
  el.addEventListener('pointerdown', () => {
    _ambSliderGuardUntil[key] = performance.now() + 450;
  });
  el.addEventListener('input', e => {
    _ambSliderGuardUntil[key] = performance.now() + 450;
    const v = Math.max(min, Math.min(max, Math.round(Number(e.target.value) || 0)));
    hypeState[key] = v;
    saveHypeState();
    syncHypeAmbienceTuningUI();
    syncHypeOptionsSummary();
    clearTimeout(hypeApplyTimer);
    hypeApplyTimer = setTimeout(() => {
      patchLiveState({ [key]: v }).catch(()=>{});
    }, 90);
  });
}
bindHypeAmbSlider('#hypeAmbBaseSl', 'ambBaseline', -50, 80);
bindHypeAmbSlider('#hypeAmbLiftSl', 'ambChillLift', 0, 100);
bindHypeAmbSlider('#hypeAmbDarkSl', 'ambPeakDarken', 0, 100);
bindHypeAmbSlider('#hypeAmbZeroSl', 'ambZeroThresh', 10, 45);
$('#hypeAmbResetBtn')?.addEventListener('click', () => {
  hypeState.ambBaseline = 0;
  hypeState.ambChillLift = 65;
  hypeState.ambPeakDarken = 70;
  hypeState.ambZeroThresh = 30;
  saveHypeState();
  syncHypeAmbienceTuningUI();
  patchLiveState({
    ambBaseline: 0,
    ambChillLift: 65,
    ambPeakDarken: 70,
    ambZeroThresh: 30,
  }).catch(()=>{});
  toast('Ambience tuning reset');
});
$('#energyBreakLatchBtn')?.addEventListener('pointerdown', e => {
  e.preventDefault();
  e.stopPropagation();
  hypeState.breakLatch = !hypeState.breakLatch;
  saveHypeState();
  syncHypeTogglesUI();
  patchLiveState({ breakLatch: hypeState.breakLatch }).catch(()=>{});
  if(!hypeState.breakLatch && breakActive) endBreak();
  toast(hypeState.breakLatch ? 'Break Latch ON (click Break to toggle)' : 'Break Latch OFF (hold Break)');
});

$('#hypeFilterBtn')?.addEventListener('click', () => {
  hypeState.filterCycler = !hypeState.filterCycler;
  saveHypeState();
  syncHypeTogglesUI();
  patchLiveState({ filterCycler: hypeState.filterCycler }).catch(()=>{});
  toast(hypeState.filterCycler ? 'Hype Cycler filter ON' : 'Hype Cycler filter OFF');
});

$('#cueDropBtn')?.addEventListener('click', () => {
  hypeState.cueOnDrop = !hypeState.cueOnDrop;
  saveHypeState();
  syncHypeTogglesUI();
  patchLiveState({ cueOnDrop: hypeState.cueOnDrop }).catch(()=>{});
  if(!hypeState.cueOnDrop) clearDropQueue();
  toast(hypeState.cueOnDrop ? 'Cue on Drop ON — clicked scenes wait for next Drop' : 'Cue on Drop OFF');
});

$('#autoDropFlashBtn')?.addEventListener('click', () => {
  hypeState.autoDropFlash = !hypeState.autoDropFlash;
  saveHypeState();
  syncHypeTogglesUI();
  patchLiveState({ autoDropFlash: hypeState.autoDropFlash }).catch(()=>{});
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

function clearDropQueue(fromServer){
  queuedDropScene = null;
  syncDropQueueUI();
  if(!fromServer) runLiveAction('clear_queue', {}).catch(()=>{});
}

function queueDropScene(id, deckId){
  if(!id) return false;
  queuedDropScene = { id, deckId: deckId || '' };
  syncDropQueueUI();
  runLiveAction('queue_scene', { scene_id: id, zone_id: deckId || undefined }).catch(()=>{});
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
  if(typeof loadVirtuals === 'function') await loadVirtuals().catch(() => {});
  if(typeof syncMainCtlSliders === 'function') syncMainCtlSliders();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
}

// ---- Full Virtual Effect Snapshot & Per-Layout Break/Drop/Hit Scene Mapping ----
const SCENE_TRIG_KEY = 'ledfx_scene_triggers_v1';
let sceneTriggerMap = (() => {
  try{
    const raw = JSON.parse(localStorage.getItem(SCENE_TRIG_KEY) || 'null');
    if(raw && typeof raw === 'object') return raw;
  }catch(e){}
  return {};
})();
function saveSceneTriggerMap(skipServer){
  try{ localStorage.setItem(SCENE_TRIG_KEY, JSON.stringify(sceneTriggerMap)); }catch(e){}
  if(!skipServer && typeof queueSaveLiveSettings === 'function'){
    queueSaveLiveSettings({ sceneTriggers: sceneTriggerMap });
  }
}

let _liveSettingsSaveT = null;
let _liveSettingsPending = {};
function queueSaveLiveSettings(patch){
  if(!patch || typeof patch !== 'object') return;
  Object.assign(_liveSettingsPending, patch);
  clearTimeout(_liveSettingsSaveT);
  _liveSettingsSaveT = setTimeout(async () => {
    const body = _liveSettingsPending;
    _liveSettingsPending = {};
    if(!Object.keys(body).length) return;
    try{
      await api('/live_settings', { method: 'PUT', body: JSON.stringify(body) });
    }catch(e){
      if(typeof logCall === 'function') logCall('saveLiveSettings: ' + e.message, 'PUT', 'err', 0);
    }
  }, 250);
}
window.queueSaveLiveSettings = queueSaveLiveSettings;

async function loadLiveSettings(){
  try{
    const res = await api('/live_settings');
    const srv = res?.live_settings;
    if(!srv || typeof srv !== 'object') return;
    // One-time migration from legacy browser localStorage if server config is still at defaults
    const migKey = 'ledfx_live_settings_migrated_v1';
    if(localStorage.getItem(migKey) !== '1'){
      const hasSrvTriggers = srv.sceneTriggers && Object.keys(srv.sceneTriggers).length > 0;
      const hasLocalTriggers = sceneTriggerMap && Object.keys(sceneTriggerMap).length > 0;
      const localDmx = typeof window.getLiveDmxSettings === 'function' ? window.getLiveDmxSettings() : null;
      const hasLegacyDmx = !!localStorage.getItem('ledfx_live_dmx_settings');
      if(!hasSrvTriggers && (hasLocalTriggers || hasLegacyDmx)){
        const migPatch = {
          ...(localDmx || {}),
          autoBreak: !!hypeState.autoBreakdown,
          autoDrop: !!hypeState.autoDrop,
          packDriveEnergy: hypeState.packDriveEnergy !== false,
          packDrivePalettes: hypeState.packDrivePalettes !== false,
          sceneTriggers: sceneTriggerMap || {},
        };
        await api('/live_settings', { method: 'PUT', body: JSON.stringify(migPatch) });
        localStorage.setItem(migKey, '1');
        if(typeof window.applyLiveHitSettings === 'function'){
          window.applyLiveHitSettings(srv);
        }
        return;
      }
      localStorage.setItem(migKey, '1');
    }
    if(typeof window.applyLiveDmxSettings === 'function'){
      window.applyLiveDmxSettings(srv);
    }
    if(typeof window.applyLiveHitSettings === 'function'){
      window.applyLiveHitSettings(srv);
    }
    if(srv.sceneTriggers && typeof srv.sceneTriggers === 'object'){
      sceneTriggerMap = JSON.parse(JSON.stringify(srv.sceneTriggers));
      saveSceneTriggerMap(true);
    }
    if(typeof srv.autoBreak === 'boolean') hypeState.autoBreakdown = srv.autoBreak;
    if(typeof srv.autoDrop === 'boolean') hypeState.autoDrop = srv.autoDrop;
    if(typeof srv.packDriveEnergy === 'boolean') hypeState.packDriveEnergy = srv.packDriveEnergy;
    if(typeof srv.packDrivePalettes === 'boolean') hypeState.packDrivePalettes = srv.packDrivePalettes;
    saveHypeState();
    syncAutoEnergyUI();
    syncHypeTogglesUI();
    renderLiveSceneTriggerSelects();
    if(genrePacksInitialized){
      if(hypeState.packDrivePalettes && activeGenrePackId){
        applyPackPalettePool(activeGenrePackId);
      }else if(typeof renderPalettes === 'function'){
        renderPalettes();
      }
    }
  }catch(e){
    if(typeof logCall === 'function') logCall('loadLiveSettings: ' + e.message, 'GET', 'err', 0);
  }
}
window.loadLiveSettings = loadLiveSettings;
function getSceneTriggerEntry(zoneId){
  const key = zoneId || '__all__';
  return sceneTriggerMap[key] || sceneTriggerMap['__all__'] || { breakScene: '', dropScene: '', hitScene: '' };
}
function snapshotFullVirtualEffects(z, zoneIds){
  const snap = {};
  const idList = Array.isArray(zoneIds) && zoneIds.length
    ? [...new Set(zoneIds.flatMap(zid => targets(zid || undefined)))]
    : targets(z);
  for(const id of idList){
    const v = virtualsCache[id];
    if(!v) continue;
    snap[id] = {
      type: v.effect?.type || null,
      config: v.effect?.config ? JSON.parse(JSON.stringify(v.effect.config)) : null,
      active: !!v.active,
    };
  }
  return snap;
}
async function restoreFullVirtualEffects(snap){
  if(!snap) return;
  const jobs = Object.entries(snap).map(([id, s]) => {
    if(s.active && s.type){
      const rawCfg = s.config || {};
      const props = effectsSchema[s.type]?.schema?.properties;
      const cleanCfg = {};
      for(const [k, v] of Object.entries(rawCfg)){
        if(v === undefined || v === null) continue;
        if(props && k !== 'palette_slots' && !Object.prototype.hasOwnProperty.call(props, k)) continue;
        cleanCfg[k] = v;
      }
      return api(`/virtuals/${id}/effects`, {
        method: 'POST',
        body: JSON.stringify({ type: s.type, config: cleanCfg }),
      }).then(() => {
        if(virtualsCache[id]){
          virtualsCache[id].active = true;
          virtualsCache[id].effect = { type: s.type, config: cleanCfg };
        }
      }).catch(err => {
        console.warn('restoreFullVirtualEffects failed for', id, err);
      });
    }
    // Stop any virtual that wasn't active before the momentary scene fired
    return api(`/virtuals/${id}/effects`, { method: 'DELETE' }).then(() => {
      if(virtualsCache[id]){
        virtualsCache[id].active = false;
        virtualsCache[id].effect = {};
      }
    }).catch(() => {});
  });
  await Promise.all(jobs);
  if(typeof loadVirtuals === 'function') await loadVirtuals().catch(() => {});
  if(typeof syncMainCtlSliders === 'function') syncMainCtlSliders();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
}
async function activateMomentaryScene(sceneId, zoneId){
  const sc = sceneId ? scenesCache[sceneId] : null;
  if(!sc) return false;
  const rm = (zoneId && typeof getLayoutRoleMap === 'function') ? getLayoutRoleMap(zoneId) : null;
  const resolved = typeof resolveSceneVirtualsForLayout === 'function'
    ? resolveSceneVirtualsForLayout(sc, zoneId || '')
    : Object.entries(sc.virtuals || {}).map(([vid, eff]) => ({ sourceVid: vid, targetVid: vid, eff }));

  // Optimistically mark target virtuals active so Sim View renders on the very first frame
  const activeSet = new Set();
  for(const { targetVid, eff } of resolved){
    if(targetVid && eff && eff.type && eff.action !== 'stop' && eff.action !== 'ignore'){
      activeSet.add(targetVid);
      if(virtualsCache[targetVid]){
        virtualsCache[targetVid].active = true;
        virtualsCache[targetVid].effect = { type: eff.type, config: eff.config ? JSON.parse(JSON.stringify(eff.config)) : {} };
      }
    }
  }
  // Stop stale overlapping virtuals in this zone so they don't fight the Drop/Break scene
  const staleStopJobs = [];
  for(const id of targets(zoneId || undefined)){
    if(!activeSet.has(id) && virtualsCache[id]?.active){
      virtualsCache[id].active = false;
      staleStopJobs.push(api(`/virtuals/${id}/effects`, { method: 'DELETE' }).catch(() => {}));
    }
  }
  const activateBody = { id: sceneId, action: 'activate' };
  if(rm && zoneId) activateBody.layout_id = zoneId;
  await Promise.all([
    ...staleStopJobs,
    api('/scenes', { method: 'PUT', body: JSON.stringify(activateBody) }),
  ]);
  if(typeof loadVirtuals === 'function') await loadVirtuals().catch(() => {});
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  return true;
}
function collectMomentarySceneJobs(z, field){
  if(Array.isArray(z)){
    const jobs = [];
    const seen = new Set();
    for(const lid of z){
      const sid = getSceneTriggerEntry(lid)[field];
      if(sid && scenesCache[sid]){
        const key = `${lid}::${sid}`;
        if(!seen.has(key)){ seen.add(key); jobs.push({ zoneId: lid, sceneId: sid }); }
      }
    }
    if(!jobs.length && !z.length){
      const fallback = sceneTriggerMap['__all__']?.[field];
      if(fallback && scenesCache[fallback]) jobs.push({ zoneId: '', sceneId: fallback });
    }
    return jobs;
  }
  if(z){
    const sid = getSceneTriggerEntry(z)[field];
    return (sid && scenesCache[sid]) ? [{ zoneId: z, sceneId: sid }] : [];
  }
  const activeIds = Object.keys(layoutsCache || {}).filter(id => layoutsCache[id]?.enabled !== false);
  const jobs = [];
  const seen = new Set();
  for(const lid of activeIds){
    const sid = getSceneTriggerEntry(lid)[field];
    if(sid && scenesCache[sid]){
      const key = `${lid}::${sid}`;
      if(!seen.has(key)){ seen.add(key); jobs.push({ zoneId: lid, sceneId: sid }); }
    }
  }
  if(!jobs.length){
    const fallback = sceneTriggerMap['__all__']?.[field];
    if(fallback && scenesCache[fallback]) jobs.push({ zoneId: '', sceneId: fallback });
  }
  return jobs;
}

let breakInFlight = null;
let dropInFlight = null;
let breakDropRestoreInFlight = null;
let breakFullRestore = null;
let dropFullRestore = null;
const hitSceneStates = {}; // scopeKey -> { active, restore, inFlight }
let autoBreakEngaged = false;
let lastBreakdownActive = false;
let lastBreakdownHandledAt = 0;

function hitSceneScopeKey(zoneId){
  if(Array.isArray(zoneId)) return '__master__';
  return String(zoneId || '__default__');
}

async function startHitSceneHold(zoneId, latched){
  if(typeof guardLock === 'function' && guardLock()) return false;
  const hitJobs = collectMomentarySceneJobs(zoneId, 'hitScene');
  if(!hitJobs.length){
    if(typeof toast === 'function') toast('No Hit Scene assigned — configure in Live Settings', true);
    return false;
  }
  const z = Array.isArray(zoneId) ? '' : (zoneId || '');
  try{
    await runLiveAction('hit_scene_set', { active: true, zone_id: z || undefined, latched: !!latched });
    return true;
  }catch(e){
    if(typeof toast === 'function') toast('Hit Scene failed: ' + e.message, true);
    return false;
  }
}

async function endHitSceneHold(zoneId){
  const z = Array.isArray(zoneId) ? '' : (zoneId || '');
  await runLiveAction('hit_scene_set', { active: false, zone_id: z || undefined }).catch(()=>{});
}

async function startBreak(){
  if(breakActive || (typeof guardLock === 'function' && guardLock())) return;
  breakActive = true;
  $('#energyBreakBtn')?.classList.add('on');
  const z = getEnergyTargetZone();
  try{
    await runLiveAction('break_set', { active: true, zone_id: z || undefined });
  }catch(e){
    breakActive = !!(window.serverLiveState?.breakActive);
    $('#energyBreakBtn')?.classList.toggle('on', breakActive);
    if(typeof toast === 'function') toast('Break failed: ' + (e?.message || e), true);
  }
}

async function endBreak(){
  if(!breakActive) return;
  const prevBreak = breakActive;
  const prevAuto = autoBreakEngaged;
  breakActive = false;
  autoBreakEngaged = false;
  $('#energyBreakBtn')?.classList.remove('on');
  try{
    await runLiveAction('break_set', { active: false });
  }catch(e){
    breakActive = window.serverLiveState ? !!window.serverLiveState.breakActive : prevBreak;
    autoBreakEngaged = breakActive ? prevAuto : false;
    $('#energyBreakBtn')?.classList.toggle('on', breakActive);
    if(typeof toast === 'function') toast('Release Break failed: ' + (e?.message || e), true);
  }
}

async function startDrop(){
  if(typeof guardLock === 'function' && guardLock()) return;
  if(dropBoostActive) return;
  dropBoostActive = true;
  $('#energyDropBtn')?.classList.add('on');
  const z = getEnergyTargetZone();
  try{
    await runLiveAction('drop_set', { active: true, zone_id: z || undefined });
  }catch(e){
    dropBoostActive = !!(window.serverLiveState?.dropActive);
    $('#energyDropBtn')?.classList.toggle('on', dropBoostActive);
    if(typeof toast === 'function') toast('Drop failed: ' + (e?.message || e), true);
  }
}

async function endDrop(){
  $('#energyDropBtn')?.classList.remove('on');
  if(!dropBoostActive) return;
  const prevDrop = dropBoostActive;
  dropBoostActive = false;
  try{
    await runLiveAction('drop_set', { active: false });
  }catch(e){
    dropBoostActive = window.serverLiveState ? !!window.serverLiveState.dropActive : prevDrop;
    $('#energyDropBtn')?.classList.toggle('on', dropBoostActive);
    if(typeof toast === 'function') toast('Release Drop failed: ' + (e?.message || e), true);
  }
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
  window.addEventListener('pointerup', releaseBreak);
  window.addEventListener('blur', releaseBreak);
}

const dropBtnEl = $('#energyDropBtn');
if(dropBtnEl){
  dropBtnEl.addEventListener('pointerdown', e => {
    e.preventDefault();
    startDrop();
  });
  const releaseDrop = () => { if(dropBoostActive || dropBtnEl.classList.contains('on')) endDrop(); };
  dropBtnEl.addEventListener('pointerup', releaseDrop);
  dropBtnEl.addEventListener('pointercancel', releaseDrop);
  dropBtnEl.addEventListener('pointerleave', releaseDrop);
  window.addEventListener('pointerup', releaseDrop);
  window.addEventListener('blur', releaseDrop);
}

async function fireQueuedScene(){
  if(!queuedDropScene) return false;
  queuedDropScene = null;
  syncDropQueueUI();
  await runLiveAction('fire_queue', {});
  return true;
}
window.fireQueuedScene = fireQueuedScene;

$('#dropQueueFireBtn')?.addEventListener('click', () => {
  fireQueuedScene().catch(() => {});
});

$('#dropQueueClearBtn')?.addEventListener('click', () => {
  clearDropQueue();
});

function triggerOneshotFlash(zFlash){
  if(typeof S === 'undefined' || S.lock || typeof tool !== 'function') return;
  const globalBlackout = typeof blackoutOn !== 'undefined' && blackoutOn;
  const deckBlackout = zFlash && typeof deckOutMode !== 'undefined' && deckOutMode[zFlash] === 'black';
  const hasOverlayHold = typeof activeOverlayHolds !== 'undefined' && Object.values(activeOverlayHolds).some(s => s && s.size > 0);
  if(globalBlackout || deckBlackout || hasOverlayHold) return;
  let flashIds = undefined;
  if(!zFlash && typeof deckOutMode !== 'undefined' && typeof layoutsCache !== 'undefined' && typeof targets === 'function'){
    const blackVids = new Set();
    for(const [did, mode] of Object.entries(deckOutMode)){
      if(mode === 'black'){
        for(const vid of Object.keys(layoutsCache[did]?.virtuals || {})) blackVids.add(vid);
      }
    }
    if(blackVids.size){
      flashIds = targets(undefined).filter(id => virtualsCache[id]?.active && !blackVids.has(id));
    }
  }
  if(flashIds === undefined || flashIds.length){
    tool({ tool: 'oneshot', color: 'white', ramp: 5, hold: S.guard ? 90 : 160, fade: S.guard ? 220 : 380 }, 'POST', zFlash, flashIds).catch(() => {});
  }
}
window.triggerOneshotFlash = triggerOneshotFlash;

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

  // Backend LivePerformanceManager drives Auto Breakdown / Auto Drop / Cue-on-Drop / Drop Flash
  // directly from Event.GRAPH_UPDATE so multiple browser tabs never double-fire.
  lastBreakdownActive = isBreakdown;
  lastDropActive = isDrop;
}
window.handleEnergyTelemetry = handleEnergyTelemetry;

// ---- Backend LivePerformanceManager Bridge (Plan A3 Phase 3) ----
window.serverLiveState = null;

function syncLiveGlobalFromServer(st, now){
  let hypeDirty = false;
  if(typeof st.hype === 'number' && !_hypeSliderDragging && now >= _hypeSliderGuardUntil){
    const nextHype = Math.max(0, Math.min(100, Math.round(st.hype)));
    if(hypeState.hype !== nextHype){
      hypeState.hype = nextHype;
      hypeDirty = true;
    }
  }
  for(const k of ['scaleSpeed','scaleSens','scaleDecay','scaleBri','scaleElements','scaleBeatSkip','scaleAmbience','breakLatch','filterCycler','cueOnDrop','autoDropFlash','packDriveEnergy','packDrivePalettes']){
    if(typeof st[k] === 'boolean' && hypeState[k] !== st[k]){
      hypeState[k] = st[k];
      hypeDirty = true;
    }
  }
  if(typeof st.autoBreak === 'boolean' && hypeState.autoBreakdown !== st.autoBreak){
    hypeState.autoBreakdown = st.autoBreak;
    hypeDirty = true;
  }
  if(typeof st.autoDrop === 'boolean' && hypeState.autoDrop !== st.autoDrop){
    hypeState.autoDrop = st.autoDrop;
    hypeDirty = true;
  }
  for(const k of ['ambBaseline','ambChillLift','ambPeakDarken','ambZeroThresh']){
    if(typeof st[k] === 'number' && now >= (_ambSliderGuardUntil[k] || 0)){
      const nextAmb = Math.round(st[k]);
      if(hypeState[k] !== nextAmb){
        hypeState[k] = nextAmb;
        hypeDirty = true;
      }
    }
  }
  if(hypeDirty){
    saveHypeState();
    syncHypeUI(true);
    if(typeof syncAutoEnergyUI === 'function') syncAutoEnergyUI();
  }
  if(typeof st.masterBlackout === 'boolean' && typeof blackoutOn !== 'undefined'){
    blackoutOn = st.masterBlackout;
    if(typeof syncBlackoutUI === 'function') syncBlackoutUI();
  }
  if(typeof st.masterWhiteout === 'boolean' && typeof whiteoutOn !== 'undefined'){
    whiteoutOn = st.masterWhiteout;
    if(typeof syncWhiteoutUI === 'function') syncWhiteoutUI();
  }
  if(typeof st.breakActive === 'boolean'){
    breakActive = st.breakActive;
    $('#energyBreakBtn')?.classList.toggle('on', breakActive);
  }
  if(typeof st.dropActive === 'boolean'){
    dropBoostActive = st.dropActive;
    $('#energyDropBtn')?.classList.toggle('on', dropBoostActive);
  }
  if('queuedScene' in st){
    queuedDropScene = st.queuedScene && st.queuedScene.scene_id
      ? { id: st.queuedScene.scene_id, deckId: st.queuedScene.zone_id || '' }
      : null;
    syncDropQueueUI();
  }
}

function syncLiveZonesFromServer(st){
  if(st.zoneSync && typeof st.zoneSync === 'object' && typeof window.syncZoneSyncFromServer === 'function'){
    window.syncZoneSyncFromServer(st.zoneSync);
  }
  if(typeof window.syncSetupsFromLiveState === 'function'){
    window.syncSetupsFromLiveState(st);
  }
  if(st.zoneOutMode && typeof st.zoneOutMode === 'object' && typeof deckOutMode === 'object'){
    for(const k of Object.keys(deckOutMode)) delete deckOutMode[k];
    for(const [did, mode] of Object.entries(st.zoneOutMode)){
      if(mode === 'black' || mode === 'white') deckOutMode[did] = mode;
    }
    document.querySelectorAll('.lprev-card[data-deck]').forEach(card => {
      const m = deckOutMode[card.dataset.deck] || '';
      card.querySelectorAll('[data-deck-out]').forEach(b => b.classList.toggle('on', b.dataset.deckOut === m));
    });
  }
  if(typeof st.applyBg === 'boolean' && typeof applyBgEnabled !== 'undefined'){
    applyBgEnabled = st.applyBg;
    if(typeof syncApplyBgButtons === 'function') syncApplyBgButtons();
  }
  if(st.keepPalette && typeof st.keepPalette === 'object' && typeof keepPaletteMap === 'object'){
    for(const [zk, on] of Object.entries(st.keepPalette)){
      const localKey = zk === '__all__' ? '__global__' : zk;
      keepPaletteMap[localKey] = !!on;
    }
    if(typeof syncKeepPaletteUI === 'function') syncKeepPaletteUI();
  }
  if(st.paramBaseHue && typeof st.paramBaseHue === 'object' && typeof paramBaseHueByZone === 'object'){
    let hueChanged = false;
    for(const [zk, h] of Object.entries(st.paramBaseHue)){
      const localKey = zk === '__all__' ? '' : zk;
      if(paramBaseHueByZone[localKey] !== h){
        paramBaseHueByZone[localKey] = h;
        hueChanged = true;
      }
    }
    if(hueChanged){
      if(typeof updateParametricSwatchPreviews === 'function') updateParametricSwatchPreviews('');
      if(typeof syncPaletteHueUI === 'function') syncPaletteHueUI();
    }
  }
  if(st.activePalette && typeof st.activePalette === 'object' && typeof PALETTES !== 'undefined'){
    const gPalName = st.activePalette.__all__ || '';
    const gFound = gPalName ? PALETTES.find(p => p.name === gPalName) : null;
    if(typeof curPalette !== 'undefined'){
      curPalette = gFound || null;
      if($('#stPal')) $('#stPal').textContent = gFound ? gFound.name : '—';
    }
    if(typeof deckCycleState === 'object' && deckCycleState){
      for(const [dk, dc] of Object.entries(deckCycleState)){
        if(!dc) continue;
        const zName = st.activePalette[dk] || gPalName || '';
        dc.pal = zName ? (PALETTES.find(p => p.name === zName) || null) : null;
      }
    }
    for(const [zk, pname] of Object.entries(st.activePalette)){
      if(zk === '__all__' || !pname) continue;
      const found = PALETTES.find(p => p.name === pname);
      if(found && typeof getDeckCycle === 'function'){
        getDeckCycle(zk).pal = found;
      }
    }
    if(typeof syncPaletteDisplay === 'function') syncPaletteDisplay();
    if(typeof syncPaletteHueUI === 'function') syncPaletteHueUI();
  }
  if(st.activeScenes && typeof st.activeScenes === 'object'){
    let sceneChanged = false;
    const gSid = st.activeScenes.__all__ || '';
    if(gSid && typeof scenesCache === 'object' && scenesCache[gSid]){
      if(typeof lastScene !== 'undefined' && lastScene !== gSid){
        lastScene = gSid;
        sceneChanged = true;
      }
      if($('#stScene')) $('#stScene').textContent = scenesCache[gSid].name || gSid;
      if(typeof lastGroupVariant === 'object' && typeof parseSceneVariantName === 'function'){
        const p = parseSceneVariantName(scenesCache[gSid].name || gSid);
        lastGroupVariant[`__main__::${p.key}`] = gSid;
      }
    }
    for(const [zk, sid] of Object.entries(st.activeScenes)){
      if(zk === '__all__' || !sid) continue;
      if(typeof lastDeckScene === 'object' && lastDeckScene[zk] !== sid){
        lastDeckScene[zk] = sid;
        sceneChanged = true;
      }
      if(typeof lastGroupVariant === 'object' && typeof parseSceneVariantName === 'function' && typeof scenesCache === 'object' && scenesCache[sid]){
        const p = parseSceneVariantName(scenesCache[sid].name || sid);
        lastGroupVariant[`${zk}::${p.key}`] = sid;
      }
    }
    if(sceneChanged){
      const curForMain = (typeof activeDeckId === 'string' && activeDeckId)
        ? (st.activeScenes[activeDeckId] || lastDeckScene[activeDeckId] || '')
        : (gSid || (typeof lastScene === 'string' ? lastScene : ''));
      if(curForMain){
        document.querySelectorAll('#scenes .scene').forEach(b => {
          const gids = (b.dataset.groupIds || b.dataset.id || '').split(',').filter(Boolean);
          const match = gids.includes(curForMain);
          b.classList.toggle('cur', match);
          b.querySelectorAll('.scene-pip[data-var-id]').forEach(p => {
            p.classList.toggle('on', p.dataset.varId === curForMain);
          });
        });
      }
      document.querySelectorAll('.lprev-card[data-deck]').forEach(card => {
        const dk = card.dataset.deck;
        const dSid = st.activeScenes[dk] || gSid || (typeof lastDeckScene === 'object' ? lastDeckScene[dk] : '') || '';
        if(!dSid) return;
        card.querySelectorAll('.lprev-scenes .scene').forEach(b => {
          const gids = (b.dataset.groupIds || b.dataset.id || '').split(',').filter(Boolean);
          b.classList.toggle('cur', gids.includes(dSid));
          b.querySelectorAll('.scene-pip[data-var-id]').forEach(p => {
            p.classList.toggle('on', p.dataset.varId === dSid);
          });
        });
      });
      if(typeof syncVariantBars === 'function') syncVariantBars();
    }
  }
}

function syncLiveHoldsFromServer(st){
  if(st.activeHolds && typeof st.activeHolds === 'object' && typeof window.syncActiveHoldsFromServer === 'function'){
    window.syncActiveHoldsFromServer(st.activeHolds);
  }
}

function syncLiveCyclersFromServer(st){
  if((st.paletteCyclers || st.sceneCyclers) && typeof window.syncCyclersFromServer === 'function'){
    window.syncCyclersFromServer(st.paletteCyclers, st.sceneCyclers);
  }
}

function applyServerLiveState(st){
  if(!st || typeof st !== 'object') return;
  window.serverLiveState = st;
  syncLiveGlobalFromServer(st, performance.now());
  syncLiveZonesFromServer(st);
  syncLiveHoldsFromServer(st);
  syncLiveCyclersFromServer(st);
  if(typeof window.syncDesignerLiveModifiersBadge === 'function'){
    window.syncDesignerLiveModifiersBadge();
  }
}
window.applyServerLiveState = applyServerLiveState;

let _livePatchSeq = 0;
async function patchLiveState(patch){
  const seq = ++_livePatchSeq;
  const res = await api('/live_state', {
    method: 'PATCH',
    body: JSON.stringify(patch || {}),
  });
  if(res?.live_state && seq === _livePatchSeq) applyServerLiveState(res.live_state);
  return res?.live_state || null;
}
window.patchLiveState = patchLiveState;

async function runLiveAction(action, payload){
  const res = await api('/live_state/action', {
    method: 'POST',
    body: JSON.stringify({ ...(payload || {}), action }),
  });
  if(res?.live_state) applyServerLiveState(res.live_state);
  return res?.live_state || null;
}
window.runLiveAction = runLiveAction;

async function loadLiveState(){
  try{
    const res = await api('/live_state');
    const st = res?.live_state;
    if(!st) return null;
    const migKey = 'ledfx_live_state_migrated_v1';
    if(localStorage.getItem(migKey) !== '1'){
      const hasLegacyLocal = !!(
        localStorage.getItem('ledfx_hype_v1') ||
        localStorage.getItem('ledfx_keep_pal_v1')
      );
      if(st.energyActive || !hasLegacyLocal){
        localStorage.setItem(migKey, '1');
      }else{
        const kpOut = {};
        if(typeof keepPaletteMap === 'object' && keepPaletteMap){
          for(const [k, v] of Object.entries(keepPaletteMap)){
            kpOut[k === '__global__' ? '__all__' : k] = !!v;
          }
        }
        const migPatch = {
          hype: hypeState.hype,
          scaleSpeed: hypeState.scaleSpeed,
          scaleSens: hypeState.scaleSens,
          scaleDecay: hypeState.scaleDecay,
          scaleBri: hypeState.scaleBri,
          scaleElements: hypeState.scaleElements,
          scaleBeatSkip: hypeState.scaleBeatSkip,
          scaleAmbience: hypeState.scaleAmbience,
          ambBaseline: hypeState.ambBaseline,
          ambChillLift: hypeState.ambChillLift,
          ambPeakDarken: hypeState.ambPeakDarken,
          ambZeroThresh: hypeState.ambZeroThresh,
          breakLatch: hypeState.breakLatch,
          filterCycler: hypeState.filterCycler,
          cueOnDrop: hypeState.cueOnDrop,
          autoDropFlash: hypeState.autoDropFlash,
          applyBg: typeof applyBgEnabled === 'boolean' ? applyBgEnabled : true,
          ...(Object.keys(kpOut).length ? { keepPalette: kpOut } : {}),
        };
        try{
          await patchLiveState(migPatch);
          localStorage.setItem(migKey, '1');
          return window.serverLiveState;
        }catch(_e){}
      }
    }
    applyServerLiveState(st);
    return st;
  }catch(_e){
    return null;
  }
}
window.loadLiveState = loadLiveState;

// ---- Live Settings UI for Break/Drop/Hit Scenes & Auto Breakdown/Drop ----
function syncAutoEnergyUI(){
  const anyAuto = !!(hypeState.autoBreakdown || hypeState.autoDrop);
  const topBtn = $('#autoEnergyTrigBtn');
  if(topBtn){
    setHypeCardState('#autoEnergyTrigBtn', anyAuto);
  }
  syncHypeOptionsSummary();
  const abBtn = $('#liveAutoBreakBtn');
  if(abBtn){
    abBtn.classList.toggle('on', !!hypeState.autoBreakdown);
    abBtn.textContent = hypeState.autoBreakdown ? 'Auto Breakdown ON' : 'Auto Breakdown OFF';
  }
  const adBtn = $('#liveAutoDropBtn');
  if(adBtn){
    adBtn.classList.toggle('on', !!hypeState.autoDrop);
    adBtn.textContent = hypeState.autoDrop ? 'Auto Drop ON' : 'Auto Drop OFF';
  }
}

let liveTrigCheckedLayouts = new Set();

function renderLiveSceneTriggerSelects(){
  const layBox = $('#liveTrigLayoutsBox');
  const bBox = $('#liveBreakSceneBoxes');
  const dBox = $('#liveDropSceneBoxes');
  const hBox = $('#liveHitSceneBoxes');
  if(!layBox || !bBox || !dBox || !hBox) return;

  const layEntries = Object.entries(layoutsCache || {})
    .filter(([, p]) => p && p.enabled !== false)
    .sort((a, b) => (a[1].name || a[0]).localeCompare(b[1].name || b[0]));
  const allKeys = layEntries.length ? layEntries.map(([id]) => id) : ['__all__'];

  // Initialize checked set to all active layouts if empty or stale
  const validChecked = Array.from(liveTrigCheckedLayouts).filter(k => allKeys.includes(k));
  if(!validChecked.length){
    liveTrigCheckedLayouts = new Set(allKeys);
  }else{
    liveTrigCheckedLayouts = new Set(validChecked);
  }

  layBox.innerHTML = layEntries.length
    ? layEntries.map(([id, p]) => {
        const chk = liveTrigCheckedLayouts.has(id);
        return `<label class="live-trig-lay-pill ${chk ? 'on' : ''}">
          <input type="checkbox" data-trig-lay="${escHtml(id)}" ${chk ? 'checked' : ''}> ${escHtml(p.name || id)}
        </label>`;
      }).join('')
    : '<span class="status">All Zones (Default)</span>';

  layBox.querySelectorAll('input[data-trig-lay]').forEach(el => {
    el.addEventListener('change', () => {
      const id = el.dataset.trigLay;
      if(el.checked) liveTrigCheckedLayouts.add(id);
      else liveTrigCheckedLayouts.delete(id);
      renderLiveSceneTriggerSelects();
    });
  });

  const targetKeys = liveTrigCheckedLayouts.size ? Array.from(liveTrigCheckedLayouts) : ['__all__'];
  const getCommonVal = field => {
    const vals = new Set(targetKeys.map(k => (sceneTriggerMap[k]?.[field] || '')));
    return vals.size === 1 ? Array.from(vals)[0] : '__mixed__';
  };

  const renderBoxGroup = (container, tag, field, defaultLabel) => {
    const tagged = Object.entries(scenesCache || {})
      .filter(([, s]) => {
        const tags = typeof getSceneTags === 'function' ? getSceneTags(s) : [];
        return tags.includes(tag);
      })
      .sort((a, b) => (a[1]?.name || a[0]).localeCompare(b[1]?.name || b[0]));

    const activeVal = getCommonVal(field);
    const defaultHtml = `<button type="button" class="live-trig-tile ${activeVal === '' ? 'on' : ''}" data-trig-field="${field}" data-trig-scene=""><span>${escHtml(defaultLabel)}</span></button>`;
    const sceneHtml = tagged.map(([id, s]) => {
      const isOn = activeVal === id;
      const cols = typeof extractSceneColors === 'function' ? (extractSceneColors(s) || []) : [];
      const bar = cols.length
        ? `<span class="live-trig-bar">${cols.slice(0, 4).map(c => `<i style="flex:1;background:${c}"></i>`).join('')}</span>`
        : '';
      return `<button type="button" class="live-trig-tile ${isOn ? 'on' : ''}" data-trig-field="${field}" data-trig-scene="${escHtml(id)}">${bar}<span>${escHtml(s?.name || id)}</span></button>`;
    }).join('');
    const emptyHint = !tagged.length
      ? `<div class="live-trig-empty">Tag a scene <b>${tag}</b> in Scene Designer</div>`
      : '';
    container.innerHTML = defaultHtml + sceneHtml + emptyHint;

    container.querySelectorAll('button[data-trig-field]').forEach(btn => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.trigField;
        const sid = btn.dataset.trigScene || '';
        for(const k of targetKeys){
          if(!sceneTriggerMap[k]) sceneTriggerMap[k] = { breakScene: '', dropScene: '', hitScene: '' };
          sceneTriggerMap[k][f] = sid;
        }
        saveSceneTriggerMap();
        renderLiveSceneTriggerSelects();
      });
    });
  };

  renderBoxGroup(bBox, 'break', 'breakScene', 'Default (Strip-Back)');
  renderBoxGroup(dBox, 'drop', 'dropScene', 'Default (Boost)');
  renderBoxGroup(hBox, 'hit', 'hitScene', 'None');
  syncAutoEnergyUI();
  if(typeof window.renderLiveHitSettingsUI === 'function') window.renderLiveHitSettingsUI();
  if(typeof window.renderMasterHits === 'function') window.renderMasterHits();
}
window.renderLiveSceneTriggerSelects = renderLiveSceneTriggerSelects;
window.getHitSceneLabel = function(zoneId){
  const sid = getSceneTriggerEntry(zoneId)?.hitScene;
  if(!sid || !scenesCache[sid]) return '';
  return scenesCache[sid].name || sid;
};
$('#liveAutoBreakBtn')?.addEventListener('click', async () => {
  const prev = hypeState.autoBreakdown;
  hypeState.autoBreakdown = !prev;
  if(!hypeState.autoBreakdown && autoBreakEngaged && breakActive) endBreak();
  saveHypeState();
  syncAutoEnergyUI();
  try{
    await patchLiveState({ autoBreak: !!hypeState.autoBreakdown });
  }catch(e){
    hypeState.autoBreakdown = prev;
    saveHypeState();
    syncAutoEnergyUI();
    if(typeof toast === 'function') toast('Auto Breakdown failed: ' + (e?.message || e), true);
  }
});
$('#liveAutoDropBtn')?.addEventListener('click', async () => {
  const prev = hypeState.autoDrop;
  hypeState.autoDrop = !prev;
  saveHypeState();
  syncAutoEnergyUI();
  try{
    await patchLiveState({ autoDrop: !!hypeState.autoDrop });
  }catch(e){
    hypeState.autoDrop = prev;
    saveHypeState();
    syncAutoEnergyUI();
    if(typeof toast === 'function') toast('Auto Drop failed: ' + (e?.message || e), true);
  }
});
$('#autoEnergyTrigBtn')?.addEventListener('click', async () => {
  const prevBreak = hypeState.autoBreakdown;
  const prevDrop = hypeState.autoDrop;
  const next = !(prevBreak || prevDrop);
  hypeState.autoBreakdown = next;
  hypeState.autoDrop = next;
  if(!next && autoBreakEngaged && breakActive) endBreak();
  saveHypeState();
  syncAutoEnergyUI();
  try{
    await patchLiveState({ autoBreak: next, autoDrop: next });
    toast(next ? 'Auto Breakdown & Drop ON' : 'Auto Breakdown & Drop OFF');
  }catch(e){
    hypeState.autoBreakdown = prevBreak;
    hypeState.autoDrop = prevDrop;
    saveHypeState();
    syncAutoEnergyUI();
    if(typeof toast === 'function') toast('Auto Breakdown & Drop failed: ' + (e?.message || e), true);
  }
});
$('#tabs')?.addEventListener('click', e => {
  const b = e.target.closest('button[data-t]');
  if(b && b.dataset.t === 'live-settings'){
    renderLiveSceneTriggerSelects();
    renderLivePackManager();
  }
});
syncAutoEnergyUI();

// ---- Unified Genre / Vibe Packs ----
const PACK_RANGE_FIELDS = [
  { key: 'speed',    label: 'Speed',    minK: 'speed_min',    midK: 'speed_mid',    maxK: 'speed_max' },
  { key: 'sens',     label: 'Sens',     minK: 'sens_min',     midK: 'sens_mid',     maxK: 'sens_max' },
  { key: 'decay',    label: 'Decay',    minK: 'decay_min',    midK: 'decay_mid',    maxK: 'decay_max' },
  { key: 'elements', label: 'Elements', minK: 'elements_min', midK: 'elements_mid', maxK: 'elements_max' },
  { key: 'bri',      label: 'Bri',      minK: 'bri_min',      midK: 'bri_mid',      maxK: 'bri_max' },
];

function applyPackPalettePool(packId, forceRestore){
  const pack = (hypeState.packDrivePalettes && packId) ? genrePacksCache[packId] : null;
  if(!prePackPalPool){
    try{
      const saved = JSON.parse(localStorage.getItem('ledfx_pre_pack_pool') || 'null');
      if(Array.isArray(saved) && saved.length) prePackPalPool = new Set(saved);
    }catch{}
  }
  if(pack && Array.isArray(pack.palettes) && pack.palettes.length){
    if(!prePackPalPool && typeof palCycleSelected !== 'undefined' && palCycleSelected){
      prePackPalPool = new Set(palCycleSelected);
      try{ localStorage.setItem('ledfx_pre_pack_pool', JSON.stringify([...prePackPalPool])); }catch{}
    }
    const moodSet = new Set(pack.palettes);
    if(typeof palCycleSelected !== 'undefined'){
      palCycleSelected = new Set(moodSet);
    }
    if(typeof deckCycleState !== 'undefined' && deckCycleState){
      for(const dc of Object.values(deckCycleState)){
        if(dc && dc.pool) dc.pool = new Set(moodSet);
      }
    }
  }else if((!packId || forceRestore) && prePackPalPool){
    if(typeof palCycleSelected !== 'undefined'){
      palCycleSelected = new Set(prePackPalPool);
      if(typeof savePalCyclePool === 'function') savePalCyclePool();
    }
    if(typeof deckCycleState !== 'undefined' && deckCycleState){
      for(const dc of Object.values(deckCycleState)){
        if(dc && dc.pool) dc.pool = new Set(prePackPalPool);
      }
    }
    prePackPalPool = null;
    try{ localStorage.removeItem('ledfx_pre_pack_pool'); }catch{}
  }
  if(typeof multiPreviewKey !== 'undefined') multiPreviewKey = '';
  if(typeof renderPalettes === 'function') renderPalettes();
  if(typeof syncPalCycleUI === 'function') syncPalCycleUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  if(typeof pushPaletteCyclerToServer === 'function'){
    if(typeof palCycleOn !== 'undefined' && palCycleOn) pushPaletteCyclerToServer('');
    if(typeof deckCycleState === 'object' && deckCycleState){
      for(const [dk, dc] of Object.entries(deckCycleState)){
        if(dc && dc.on) pushPaletteCyclerToServer(dk);
      }
    }
  }
}

async function selectGenrePack(packId, opts){
  const nextId = (packId && genrePacksCache[packId]) ? packId : '';
  activeGenrePackId = nextId;
  if(nextId) editingPackId = nextId;
  else editingPackId = '';
  packDraft = null;
  renderLivePackManager();
  syncHypeUI(true);
  applyPackPalettePool(nextId);
  if(hypeState.packDriveEnergy && !opts?.skipApply){
    applyHypeToDevices();
  }
  if(!opts?.skipPersist){
    try{
      const res = await api('/genre_packs', { method: 'PUT', body: JSON.stringify({ id: nextId }) });
      if(res?.applied_audio_tuning && typeof applyAudioTuningToEqUI === 'function'){
        applyAudioTuningToEqUI(res.applied_audio_tuning);
      }
    }catch(e){
      if(typeof toast === 'function') toast('Pack save failed: ' + e.message, true);
    }
  }
  if(!opts?.quiet && typeof toast === 'function'){
    const nm = nextId ? (genrePacksCache[nextId]?.name || nextId) : 'Off (Neutral)';
    toast(`Genre Pack: ${nm}`);
  }
}
window.selectGenrePack = selectGenrePack;

function makeDraftFromPack(id){
  const p = id ? genrePacksCache[id] : null;
  if(!p) return null;
  return {
    id,
    name: p.name || id,
    color: p.color || '#7c3aed',
    builtin: !!p.builtin,
    energy_range: { ...NEUTRAL_ENERGY_RANGE, ...(p.energy_range || {}) },
    palettes: new Set(Array.isArray(p.palettes) ? p.palettes : []),
    effect_feel: p.effect_feel && typeof p.effect_feel === 'object' ? JSON.parse(JSON.stringify(p.effect_feel)) : {},
  };
}

function renderLivePackEditor(){
  const ed = $('#livePackEditor');
  if(!ed) return;
  if(!editingPackId || (!genrePacksCache[editingPackId] && editingPackId !== '__new__')){
    ed.hidden = true;
    return;
  }
  if(!packDraft || packDraft.id !== editingPackId){
    packDraft = editingPackId === '__new__'
      ? { id: '__new__', name: '', color: '#10b981', builtin: false, energy_range: { ...NEUTRAL_ENERGY_RANGE }, palettes: new Set(), effect_feel: {} }
      : makeDraftFromPack(editingPackId);
  }
  if(!packDraft){ ed.hidden = true; return; }
  ed.hidden = false;

  const nameIn = $('#livePackName');
  const colIn = $('#livePackColor');
  const delBtn = $('#livePackDelBtn');
  if(nameIn) nameIn.value = packDraft.name;
  if(colIn) colIn.value = packDraft.color;
  if(delBtn) delBtn.hidden = editingPackId === '__new__';

  const rangesBox = $('#livePackRanges');
  if(rangesBox){
    const er = packDraft.energy_range;
    const col = packDraft.color || '#10b981';
    rangesBox.innerHTML = PACK_RANGE_FIELDS.map(f => {
      const [loF, midF, hiF] = resolveRangeTriplet(er, f.minK, f.midK, f.maxK);
      er[f.minK] = Number(loF.toFixed(2));
      er[f.midK] = Number(midF.toFixed(2));
      er[f.maxK] = Number(hiF.toFixed(2));
      const lo = Math.round(loF * 100);
      const mid = Math.round(midF * 100);
      const hi = Math.round(hiF * 100);
      return `<div class="pack-range-row" data-rf="${f.key}">
        <span class="live-set-lbl">${f.label}</span>
        <div class="tri-slider" data-tri="${f.key}" style="--tri-col:${escHtml(col)}">
          <div class="tri-track">
            <div class="tri-fill" style="left:${lo}%;width:${Math.max(0, hi - lo)}%"></div>
            <div class="tri-thumb is-min" data-handle="min" style="left:${lo}%" title="Min (0% Energy): ${lo}%"></div>
            <div class="tri-thumb is-mid" data-handle="mid" style="left:${mid}%" title="Mid (50% Energy): ${mid}%"></div>
            <div class="tri-thumb is-max" data-handle="max" style="left:${hi}%" title="Max (100% Energy): ${hi}%"></div>
          </div>
        </div>
        <span class="pack-range-val" data-rv="${f.key}">${lo} / <b>${mid}</b> / ${hi}%</span>
      </div>`;
    }).join('');

    rangesBox.querySelectorAll('.tri-slider[data-tri]').forEach(slider => {
      const rf = PACK_RANGE_FIELDS.find(x => x.key === slider.dataset.tri);
      if(!rf) return;
      const track = slider.querySelector('.tri-track');
      const fill = slider.querySelector('.tri-fill');
      const thMin = slider.querySelector('[data-handle="min"]');
      const thMid = slider.querySelector('[data-handle="mid"]');
      const thMax = slider.querySelector('[data-handle="max"]');
      const rv = slider.closest('.pack-range-row')?.querySelector(`[data-rv="${rf.key}"]`);

      const pctFromX = clientX => {
        const rect = track.getBoundingClientRect();
        if(!rect.width) return 0;
        return Math.max(0, Math.min(100, Math.round(((clientX - rect.left) / rect.width) * 100)));
      };
      const syncTriVisuals = () => {
        const lo = Math.round((packDraft.energy_range[rf.minK] ?? 0) * 100);
        const mid = Math.round((packDraft.energy_range[rf.midK] ?? ((lo + 100) / 200)) * 100);
        const hi = Math.round((packDraft.energy_range[rf.maxK] ?? 1) * 100);
        if(fill){ fill.style.left = lo + '%'; fill.style.width = Math.max(0, hi - lo) + '%'; }
        if(thMin){ thMin.style.left = lo + '%'; thMin.title = `Min (0% Energy): ${lo}%`; }
        if(thMid){ thMid.style.left = mid + '%'; thMid.title = `Mid (50% Energy): ${mid}%`; }
        if(thMax){ thMax.style.left = hi + '%'; thMax.title = `Max (100% Energy): ${hi}%`; }
        if(rv) rv.innerHTML = `${lo} / <b>${mid}</b> / ${hi}%`;
      };
      const applyDrag = (handle, pct) => {
        const v = Number((pct / 100).toFixed(2));
        const curLo = packDraft.energy_range[rf.minK] ?? 0;
        const curMid = packDraft.energy_range[rf.midK] ?? 0.5;
        const curHi = packDraft.energy_range[rf.maxK] ?? 1;
        if(handle === 'min'){
          packDraft.energy_range[rf.minK] = Math.min(v, curMid);
        }else if(handle === 'mid'){
          packDraft.energy_range[rf.midK] = Math.max(curLo, Math.min(v, curHi));
        }else if(handle === 'max'){
          packDraft.energy_range[rf.maxK] = Math.max(v, curMid);
        }
        syncTriVisuals();
      };

      let activeHandle = null;
      let activeEl = null;
      slider.addEventListener('pointerdown', e => {
        e.preventDefault();
        const hit = e.target.closest('[data-handle]');
        if(hit){
          activeHandle = hit.dataset.handle;
          activeEl = hit;
        }else{
          const p = pctFromX(e.clientX);
          const lo = Math.round((packDraft.energy_range[rf.minK] ?? 0) * 100);
          const mid = Math.round((packDraft.energy_range[rf.midK] ?? 0.5) * 100);
          const hi = Math.round((packDraft.energy_range[rf.maxK] ?? 1) * 100);
          const dists = [
            { h: 'min', el: thMin, d: Math.abs(p - lo) },
            { h: 'mid', el: thMid, d: Math.abs(p - mid) },
            { h: 'max', el: thMax, d: Math.abs(p - hi) },
          ].sort((a, b) => a.d - b.d);
          activeHandle = dists[0].h;
          activeEl = dists[0].el;
          applyDrag(activeHandle, p);
        }
        activeEl?.classList.add('dragging');
        try{ slider.setPointerCapture(e.pointerId); }catch(_){}
      });
      slider.addEventListener('pointermove', e => {
        if(!activeHandle) return;
        applyDrag(activeHandle, pctFromX(e.clientX));
      });
      const endDrag = e => {
        if(!activeHandle) return;
        activeEl?.classList.remove('dragging');
        activeHandle = null;
        activeEl = null;
        try{ if(slider.hasPointerCapture?.(e.pointerId)) slider.releasePointerCapture(e.pointerId); }catch(_){}
      };
      slider.addEventListener('pointerup', endDrag);
      slider.addEventListener('pointercancel', endDrag);
    });
  }

  const palGrid = $('#livePackPalGrid');
  const palList = typeof PALETTES !== 'undefined' ? PALETTES : [];
  const palGroups = typeof getPaletteGroups === 'function'
    ? getPaletteGroups()
    : palList.map(p => ({ key: p.name, displayName: p.name, items: [p] }));
  const palCountEl = $('#livePackPalCount');
  const countSelectedGroups = () => palGroups.filter(g => g.items.some(p => packDraft.palettes.has(p.name))).length;
  if(palCountEl) palCountEl.textContent = `(${countSelectedGroups()} / ${palGroups.length})`;
  if(palGrid){
    palGrid.innerHTML = palGroups.map((g, gi) => {
      const on = g.items.some(p => packDraft.palettes.has(p.name));
      const rep = g.items[0] || {};
      const isGrp = g.items.length > 1;
      const isParam = rep.kind === 'parametric';
      const tip = isGrp
        ? `${g.displayName} (${g.items.length} variants: ${g.items.map(p => p.variant_label || p.name).join(', ')})`
        : (isParam ? `${g.displayName} (Parametric recipe)` : g.displayName);
      const badge = isGrp
        ? `<span style="opacity:.65;font-size:10px;margin-left:2px">&times;${g.items.length}</span>`
        : (isParam ? `<span style="opacity:.65;font-size:10px;margin-left:3px" title="Parametric">&#8734;</span>` : '');
      return `<button type="button" class="pack-pal-chip ${on ? 'on' : ''}" data-pack-grp="${gi}" title="${escHtml(tip)}">
        <span class="pack-pal-strip">${(rep.colors || []).map(c => `<span style="background:${c}"></span>`).join('')}</span>
        <span>${escHtml(g.displayName)}${badge}</span>
      </button>`;
    }).join('');
    palGrid.querySelectorAll('[data-pack-grp]').forEach(btn => {
      btn.addEventListener('click', () => {
        const g = palGroups[Number(btn.dataset.packGrp)];
        if(!g || !packDraft) return;
        const wasOn = g.items.some(p => packDraft.palettes.has(p.name));
        if(wasOn){
          g.items.forEach(p => packDraft.palettes.delete(p.name));
        }else{
          g.items.forEach(p => packDraft.palettes.add(p.name));
        }
        btn.classList.toggle('on', !wasOn);
        if(palCountEl) palCountEl.textContent = `(${countSelectedGroups()} / ${palGroups.length})`;
      });
    });
  }
}

function renderLivePackManager(){
  const tiles = $('#livePackTiles');
  if(!tiles) return;
  const entries = Object.entries(genrePacksCache || {});
  const offTile = `<button type="button" class="pack-tile ${!activeGenrePackId ? 'on' : ''}" data-live-pack="" style="--pack-col:#94a3b8">
    <div class="pack-tile-head"><span>Off / Neutral</span></div>
    <div class="pack-tile-meta">Default 1:1 range · All palettes</div>
  </button>`;
  const packTilesHtml = entries.map(([id, p]) => {
    const col = p?.color || '#7c3aed';
    const isOn = activeGenrePackId === id;
    const er = { ...NEUTRAL_ENERGY_RANGE, ...(p?.energy_range || {}) };
    const [, spMidF] = resolveRangeTriplet(er, 'speed_min', 'speed_mid', 'speed_max');
    const [, decMidF] = resolveRangeTriplet(er, 'decay_min', 'decay_mid', 'decay_max');
    const spMid = Math.round(spMidF * 100);
    const decMid = Math.round(decMidF * 100);
    const pCnt = (p?.palettes || []).length;
    return `<button type="button" class="pack-tile ${isOn ? 'on' : ''}" data-live-pack="${escHtml(id)}" style="--pack-col:${escHtml(col)}">
      <div class="pack-tile-head"><span>${escHtml(p?.name || id)}</span><span class="pack-dot" style="background:${escHtml(col)}"></span></div>
      <div class="pack-tile-meta">50% Spd ${spMid}% · Dec ${decMid}% · ${pCnt} pals</div>
    </button>`;
  }).join('');
  tiles.innerHTML = offTile + packTilesHtml;
  tiles.querySelectorAll('[data-live-pack]').forEach(btn => {
    btn.addEventListener('click', () => {
      selectGenrePack(btn.dataset.livePack || '');
    });
  });
  renderLivePackEditor();
}
window.renderLivePackManager = renderLivePackManager;

async function loadGenrePacks(){
  try{
    const prevActive = activeGenrePackId;
    const data = await api('/genre_packs');
    genrePacksCache = data?.packs || {};
    activeGenrePackId = data?.active_genre_pack_id || '';
    if(activeGenrePackId && !genrePacksCache[activeGenrePackId]) activeGenrePackId = '';
    if(!editingPackId || (editingPackId !== '__new__' && !genrePacksCache[editingPackId])){
      editingPackId = activeGenrePackId;
    }
    packDraft = null;
    renderLivePackManager();
    syncHypeUI(false);
    const shouldSyncPool = !genrePacksInitialized || prevActive !== activeGenrePackId;
    genrePacksInitialized = true;
    if(shouldSyncPool && activeGenrePackId) applyPackPalettePool(activeGenrePackId);
    else if(typeof renderPalettes === 'function') renderPalettes();
  }catch(e){
    if(typeof logCall === 'function') logCall('loadGenrePacks: ' + e.message, 'GET', 'err', 0);
  }
}
window.loadGenrePacks = loadGenrePacks;

$('#packDriveEnergyBtn')?.addEventListener('click', () => {
  hypeState.packDriveEnergy = !hypeState.packDriveEnergy;
  saveHypeState();
  queueSaveLiveSettings({ packDriveEnergy: !!hypeState.packDriveEnergy });
  syncHypeUI(true);
  applyHypeToDevices();
  toast(`Pack Energy Range ${hypeState.packDriveEnergy ? 'ON' : 'OFF'}`);
});
$('#packDrivePalBtn')?.addEventListener('click', () => {
  hypeState.packDrivePalettes = !hypeState.packDrivePalettes;
  saveHypeState();
  queueSaveLiveSettings({ packDrivePalettes: !!hypeState.packDrivePalettes });
  syncHypeTogglesUI();
  if(hypeState.packDrivePalettes && activeGenrePackId){
    applyPackPalettePool(activeGenrePackId);
  }else{
    applyPackPalettePool('', true);
  }
  toast(`Pack Mood Palettes ${hypeState.packDrivePalettes ? 'ON' : 'OFF'}`);
});

$('#livePackName')?.addEventListener('input', e => {
  if(packDraft) packDraft.name = e.target.value;
});
$('#livePackColor')?.addEventListener('input', e => {
  if(packDraft){
    packDraft.color = e.target.value;
    document.querySelectorAll('#livePackRanges .tri-slider').forEach(el => {
      el.style.setProperty('--tri-col', packDraft.color);
    });
  }
});
$('#livePackPalAllBtn')?.addEventListener('click', () => {
  if(!packDraft || typeof PALETTES === 'undefined') return;
  packDraft.palettes = new Set(PALETTES.map(p => p.name));
  renderLivePackEditor();
});
$('#livePackPalNoneBtn')?.addEventListener('click', () => {
  if(!packDraft) return;
  packDraft.palettes.clear();
  renderLivePackEditor();
});
$('#livePackNewBtn')?.addEventListener('click', () => {
  editingPackId = '__new__';
  packDraft = {
    id: '__new__',
    name: 'My Pack',
    color: '#10b981',
    builtin: false,
    energy_range: { ...NEUTRAL_ENERGY_RANGE },
    palettes: new Set(),
    effect_feel: {},
  };
  renderLivePackEditor();
  $('#livePackName')?.focus();
});
$('#livePackDupBtn')?.addEventListener('click', () => {
  const src = activeGenrePackId ? genrePacksCache[activeGenrePackId] : null;
  editingPackId = '__new__';
  packDraft = {
    id: '__new__',
    name: src ? `${src.name} Copy` : 'Custom Pack',
    color: src?.color || '#10b981',
    builtin: false,
    energy_range: { ...NEUTRAL_ENERGY_RANGE, ...(src?.energy_range || {}) },
    palettes: new Set(Array.isArray(src?.palettes) ? src.palettes : []),
    effect_feel: src?.effect_feel ? JSON.parse(JSON.stringify(src.effect_feel)) : {},
  };
  renderLivePackEditor();
  $('#livePackName')?.focus();
});
$('#livePackSaveBtn')?.addEventListener('click', async () => {
  if(!packDraft) return;
  const name = (packDraft.name || '').trim();
  if(!name){ toast('Enter a pack name first', true); return; }
  const body = {
    name,
    color: packDraft.color || '#7c3aed',
    energy_range: packDraft.energy_range,
    palettes: [...packDraft.palettes],
    effect_feel: packDraft.effect_feel || {},
    activate: true,
  };
  if(packDraft.id && packDraft.id !== '__new__') body.id = packDraft.id;
  try{
    const res = await api('/genre_packs', { method: 'POST', body: JSON.stringify(body) });
    genrePacksCache = res?.packs || genrePacksCache;
    activeGenrePackId = res?.id || res?.active_genre_pack_id || activeGenrePackId;
    editingPackId = activeGenrePackId;
    packDraft = null;
    renderLivePackManager();
    syncHypeUI(true);
    applyPackPalettePool(activeGenrePackId);
    if(hypeState.packDriveEnergy) applyHypeToDevices();
    toast(`Saved Genre Pack "${name}"`);
  }catch(e){
    toast('Save pack failed: ' + e.message, true);
  }
});
$('#livePackDelBtn')?.addEventListener('click', async () => {
  if(!editingPackId || editingPackId === '__new__') return;
  const nm = genrePacksCache[editingPackId]?.name || editingPackId;
  if(!(await uiConfirm(`Delete Genre Pack "${nm}"?`, { title: 'Delete Genre Pack', okText: 'Delete', danger: true }))) return;
  try{
    const res = await api('/genre_packs', { method: 'DELETE', body: JSON.stringify({ id: editingPackId }) });
    genrePacksCache = res?.packs || {};
    activeGenrePackId = res?.active_genre_pack_id || '';
    editingPackId = activeGenrePackId;
    packDraft = null;
    renderLivePackManager();
    syncHypeUI(true);
    applyPackPalettePool(activeGenrePackId);
    toast(`Deleted Genre Pack "${nm}"`);
  }catch(e){
    toast('Delete pack failed: ' + e.message, true);
  }
});
$('#livePackResetBtn')?.addEventListener('click', async () => {
  if(!(await uiConfirm('Restore the 4 built-in packs (House, DnB, Techno, Warehouse) to their defaults? Custom packs will be kept.', { title: 'Reset Default Packs', okText: 'Reset' }))) return;
  try{
    const res = await api('/genre_packs', { method: 'PUT', body: JSON.stringify({ action: 'reset_defaults' }) });
    genrePacksCache = res?.packs || genrePacksCache;
    packDraft = null;
    renderLivePackManager();
    syncHypeUI(true);
    if(activeGenrePackId){
      applyPackPalettePool(activeGenrePackId);
      if(hypeState.packDriveEnergy) applyHypeToDevices();
    }
    toast('Restored built-in Genre Packs');
  }catch(e){
    toast('Reset packs failed: ' + e.message, true);
  }
});

async function resetEnergyBaseline(){
  try{
    await api('/audio/energy/reset', { method: 'POST' });
    lastDropActive = false;
    lastDropHandledAt = 0;
    handleEnergyTelemetry({ energyState: 'normal', dropNow: false, bassRatio: 1.0 });
    if(typeof bassShare !== 'undefined') bassShare = 0.5;
    if(typeof gateFlashScale !== 'undefined') gateFlashScale = 1.0;
    if(typeof updateBassGateBadge === 'function') updateBassGateBadge(false);
    if(typeof updateGateAndBeatMeters === 'function') updateGateAndBeatMeters();
    if(typeof toast === 'function') toast('Gate & energy baseline reset');
  }catch(e){
    if(typeof toast === 'function') toast('Energy reset failed: ' + e.message, true);
  }
}

$('#resetEnergyBtn')?.addEventListener('click', resetEnergyBaseline);
$('#eqResetEnergyBtn')?.addEventListener('click', resetEnergyBaseline);
$('#gateResetBtn')?.addEventListener('click', resetEnergyBaseline);

syncHypeUI(false);
syncDropQueueUI();
