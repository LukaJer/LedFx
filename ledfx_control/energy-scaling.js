// ---- Global speed / sensitivity (sliders removed; driven by Master Energy) ----
let speedT, sensT;
if($('#speedSlider')){
  $('#speedSlider').addEventListener('input', e=>{
    if($('#speedVal')) $('#speedVal').textContent = e.target.value+'%';
    clearTimeout(speedT); speedT = setTimeout(()=>setSpeed(e.target.value/100), 150);
  });
  $('#speedSlider').addEventListener('dblclick', ()=>{
    clearTimeout(speedT);
    const sid = activeDeckId && lastDeckScene[activeDeckId] ? lastDeckScene[activeDeckId] : lastScene;
    if(sid && sceneCtlMemory[sid]){ delete sceneCtlMemory[sid].spd; saveSceneCtlMemory(); }
    const { spd } = inferSceneCtlPct(sid);
    $('#speedSlider').value = spd; if($('#speedVal')) $('#speedVal').textContent = spd + '%';
    setSpeed(spd / 100, undefined, true);
  });
}
if($('#sensSlider')){
  $('#sensSlider').addEventListener('input', e=>{
    if($('#sensVal')) $('#sensVal').textContent = e.target.value+'%';
    clearTimeout(sensT); sensT = setTimeout(()=>setSensitivity(e.target.value/100), 150);
  });
  $('#sensSlider').addEventListener('dblclick', ()=>{
    clearTimeout(sensT);
    const sid = activeDeckId && lastDeckScene[activeDeckId] ? lastDeckScene[activeDeckId] : lastScene;
    if(sid && sceneCtlMemory[sid]){ delete sceneCtlMemory[sid].sns; saveSceneCtlMemory(); }
    const { sns } = inferSceneCtlPct(sid);
    $('#sensSlider').value = sns; if($('#sensVal')) $('#sensVal').textContent = sns + '%';
    setSensitivity(sns / 100, undefined, true);
  });
}
function scaleAroundDefault(prop, val, inv){
  if(!prop || typeof prop !== 'object') return null;
  const min = typeof prop.minimum === 'number' ? prop.minimum : 0;
  const max = typeof prop.maximum === 'number' ? prop.maximum : 1;
  if(max <= min) return null;
  const u = inv ? (1 - val) : val;
  let def = typeof prop.default === 'number' ? prop.default : (min + (max - min) * 0.5);
  def = Math.max(min, Math.min(max, def));
  let out;
  if(u <= 0.5){
    const t = u / 0.5;
    out = min + (def - min) * Math.pow(t, 1.35);
  }else{
    const t = (u - 0.5) / 0.5;
    out = def + (max - def) * Math.pow(t, 1.5);
  }
  return prop.type === 'integer' ? Math.round(out) : Number(out.toFixed(3));
}

function scaleFromBase(prop, baseVal, val, inv){
  if(!prop || typeof prop !== 'object') return null;
  const min = typeof prop.minimum === 'number' ? prop.minimum : 0;
  const max = typeof prop.maximum === 'number' ? prop.maximum : 1;
  if(max <= min) return null;
  let b = typeof baseVal === 'number'
    ? baseVal
    : (typeof prop.default === 'number' ? prop.default : (min + (max - min) * 0.5));
  b = Math.max(min, Math.min(max, b));
  const v = Math.max(0, Math.min(1, Number(val)));
  if(Math.abs(v - 0.5) < 1e-4){
    return prop.type === 'integer' ? Math.round(b) : Number(b.toFixed(3));
  }
  if(b === 0){
    return scaleAroundDefault(prop, v, inv);
  }
  const mult = v >= 0.5
    ? Math.pow(2.8, (v - 0.5) / 0.5)
    : Math.pow(1 / 0.35, (v - 0.5) / 0.5);
  const raw = inv ? (b / mult) : (b * mult);
  const clamped = Math.max(min, Math.min(max, raw));
  return prop.type === 'integer' ? Math.round(clamped) : Number(clamped.toFixed(3));
}

function buildSpeedPatch(effType, val, baseCfg){
  const props = effectsSchema[effType]?.schema?.properties || {};
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const pick = (k, inv) => scaleFromBase(props[k], baseCfg?.[k], val, inv);
  const patch = {};
  for(const k of ['step_period','scroll_time','pulse_period','min_beat_gap']){
    if(has(k)){ const v = pick(k, true); if(v !== null) patch[k] = v; }
  }
  for(const k of [
    'speed','scroll_per_sec','gradient_speed','roll_speed','base_game_speed',
    'add_speed','wave_speed','element_2_speed','twist_speed','warmup_speed',
    'cooldown_speed','drift_speed','idle_speed','velocity','spawn_rate',
    'flicker_rate','sparkle_rate','strobe_rate','modulation_speed',
    'speed_option_1','attack_speed','release_speed'
  ]){
    if(has(k)){ const v = pick(k, false); if(v !== null) patch[k] = v; }
  }
  if(!Object.keys(patch).length){
    if(has('strobe_decay')){ const v = pick('strobe_decay', true); if(v !== null) patch.strobe_decay = v; }
    else if(has('decay')){ const v = pick('decay', true); if(v !== null) patch.decay = v; }
    else if(has('strobe_decay_rate')){ const v = pick('strobe_decay_rate', true); if(v !== null) patch.strobe_decay_rate = v; }
    else if(has('kick_decay') || has('snare_decay')){
      if(has('kick_decay')){ const v = pick('kick_decay', true); if(v !== null) patch.kick_decay = v; }
      if(has('snare_decay')){ const v = pick('snare_decay', true); if(v !== null) patch.snare_decay = v; }
    }
    else if(has('gradient_roll')){ const v = pick('gradient_roll', false); if(v !== null) patch.gradient_roll = v; }
  }
  return patch;
}

function buildDecayPatch(effType, val, baseCfg){
  const props = effectsSchema[effType]?.schema?.properties || {};
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const pick = (k, inv) => scaleFromBase(props[k], baseCfg?.[k], val, inv);
  const patch = {};
  for(const k of ['decay','flash_2_decay','base_decay','shadow_decay','spark_decay','spark_2_decay','strobe_decay','strobe_decay_rate','kick_decay','snare_decay','bass_decay_rate','sparks_decay_rate']){
    if(has(k)){ const v = pick(k, true); if(v !== null) patch[k] = v; }
  }
  return patch;
}

function buildElementsPatch(effType, val, baseCfg){
  const props = effectsSchema[effType]?.schema?.properties || {};
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const pick = (k, inv) => scaleFromBase(props[k], baseCfg?.[k], val, inv);
  const patch = {};
  if(effType === 'tube_beat_flash'){
    const v = Math.max(0, Math.min(1, Number(val) || 0));
    if(has('flash_count')){
      const p = props.flash_count;
      const min = typeof p.minimum === 'number' ? p.minimum : 1;
      const max = typeof p.maximum === 'number' ? p.maximum : 6;
      const base = Number.isFinite(Number(baseCfg?.flash_count)) ? Number(baseCfg.flash_count) : Number(p.default ?? 1);
      const raw = v <= 0.5
        ? base * (0.4 + 1.2 * v)
        : base + ((v - 0.5) / 0.5) * Math.max(2.5, base * 2.0);
      patch.flash_count = Math.max(min, Math.min(max, Math.round(raw)));
    }
    if(has('flash_2_count')){
      const p = props.flash_2_count;
      const min = typeof p.minimum === 'number' ? p.minimum : 1;
      const max = typeof p.maximum === 'number' ? p.maximum : 8;
      const base = Number.isFinite(Number(baseCfg?.flash_2_count)) ? Number(baseCfg.flash_2_count) : Number(p.default ?? 1);
      const raw = v <= 0.5
        ? base * (0.33 + 1.34 * v)
        : base + ((v - 0.5) / 0.5) * Math.max(3, base * 1.4);
      patch.flash_2_count = Math.max(min, Math.min(max, Math.round(raw)));
    }
    return patch;
  }
  for(const k of ['flash_count','flash_2_count','bloom_count']){
    if(has(k)){ const v = pick(k, false); if(v !== null) patch[k] = Math.max(1, Math.round(v)); }
  }
  return patch;
}

function buildBeatSkipPatch(effType, energy, baseCfg, restore){
  const props = effectsSchema[effType]?.schema?.properties || {};
  const p = props.beat_skip;
  if(!p || p.type !== 'integer') return {};
  const min = typeof p.minimum === 'number' ? p.minimum : 1;
  const max = typeof p.maximum === 'number' ? p.maximum : 4;
  const baseSkip = Math.max(min, Math.min(max, Math.round(
    Number.isFinite(Number(baseCfg?.beat_skip)) ? Number(baseCfg.beat_skip) : Number(p.default ?? 1)
  )));
  if(restore) return { beat_skip: baseSkip };
  const e = Math.max(0, Math.min(1, Number(energy) || 0));
  let skip = baseSkip;
  if(e < 0.18) skip = Math.min(max, Math.max(3, baseSkip + 2));
  else if(e < 0.38) skip = Math.min(max, baseSkip + 1);
  else if(e >= 0.88) skip = min;
  else if(e >= 0.72) skip = Math.max(min, Math.ceil(baseSkip / 2));
  return { beat_skip: Math.max(min, Math.min(max, Math.round(skip))) };
}

function buildAmbiencePatch(effType, energy, baseCfg, opts, restore){
  const props = effectsSchema[effType]?.schema?.properties || {};
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const patch = {};
  const e = Math.max(0, Math.min(1, Number(energy) || 0));
  const baseline = Number.isFinite(Number(opts?.baseline)) ? Number(opts.baseline) : 0;
  const chillLift = Number.isFinite(Number(opts?.chillLift)) ? Number(opts.chillLift) : 0.65;
  const peakDarken = Number.isFinite(Number(opts?.peakDarken)) ? Number(opts.peakDarken) : 0.70;
  const zeroThresh = Number.isFinite(Number(opts?.zeroThresh)) ? Number(opts.zeroThresh) : 0.30;

  let ambKey = null;
  if(effType !== 'tube_monolith_shadow'){
    if(has('base_brightness')) ambKey = 'base_brightness';
    else if(has('ember_brightness')) ambKey = 'ember_brightness';
    else if(has('background_brightness')){
      const bgCol = String(baseCfg?.background_color ?? props.background_color?.default ?? '').trim().toLowerCase();
      if(bgCol && bgCol !== '#000000' && bgCol !== '#000' && bgCol !== 'black') ambKey = 'background_brightness';
    }
  }
  if(ambKey){
    const p = props[ambKey];
    const min = typeof p.minimum === 'number' ? p.minimum : 0;
    const max = typeof p.maximum === 'number' ? p.maximum : 1;
    const baseVal = Number.isFinite(Number(baseCfg?.[ambKey])) ? Number(baseCfg[ambKey]) : Number(p.default ?? 0);
    if(restore){
      patch[ambKey] = Number(Math.max(min, Math.min(max, baseVal)).toFixed(3));
    }else{
      const groove = 0.55;
      let target;
      if(baseVal <= 0.01){
        let wake = 0;
        if(zeroThresh > 0 && e < zeroThresh){
          const u = (zeroThresh - e) / zeroThresh;
          wake = Math.pow(u, 1.35) * chillLift * 0.55;
        }
        target = wake + Math.max(0, baseline);
      }else if(e < groove){
        const chillT = (groove - e) / groove;
        const lift = chillT * chillLift * Math.max(0.18, 0.72 - baseVal * 0.45);
        target = baseVal + lift + baseline;
      }else{
        const peakT = (e - groove) / (1 - groove);
        const darkMult = Math.max(0.05, 1 - peakT * peakDarken);
        target = baseVal * darkMult + baseline;
      }
      patch[ambKey] = Number(Math.max(min, Math.min(max, target)).toFixed(3));
    }
  }

  for(const fk of ['flash_brightness','flash_2_brightness']){
    if(!has(fk)) continue;
    const p = props[fk];
    const min = typeof p.minimum === 'number' ? p.minimum : 0;
    const max = typeof p.maximum === 'number' ? p.maximum : 1;
    const baseVal = Number.isFinite(Number(baseCfg?.[fk])) ? Number(baseCfg[fk]) : Number(p.default ?? 1);
    if(restore || e >= 0.55){
      patch[fk] = Number(Math.max(min, Math.min(max, baseVal)).toFixed(3));
    }else{
      const chillT = (0.55 - e) / 0.55;
      const mult = 1 - chillT * 0.58;
      patch[fk] = Number(Math.max(min, Math.min(max, baseVal * mult)).toFixed(3));
    }
  }
  return patch;
}

function buildSensPatch(effType, val, baseCfg){
  const props = effectsSchema[effType]?.schema?.properties || {};
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const patch = {};
  for(const k of [
    'reactivity','sensitivity','flash_2_sensitivity','element_2_sensitivity',
    'bloom_sensitivity','accent_sensitivity','multiplier','power_multiplier',
    'spin_multiplier','size_multiplication','speed_multiplication'
  ]){
    if(has(k)){ const v = scaleFromBase(props[k], baseCfg?.[k], val, false); if(v !== null) patch[k] = v; }
  }
  for(const k of ['lows_sensitivity','mids_sensitivity','high_sensitivity','threshold','threshold_lows','threshold_mids','sparkles_threshold','strobe_threshold']){
    if(has(k)){ const v = scaleFromBase(props[k], baseCfg?.[k], val, true); if(v !== null) patch[k] = v; }
  }
  return patch;
}

const sceneCtlMemory = {};
const sceneBaseEffectCfg = {};
function captureSceneBaseCfg(vid, eff){
  if(!vid || !eff || !eff.type) return;
  sceneBaseEffectCfg[vid] = {
    type: eff.type,
    config: JSON.parse(JSON.stringify(eff.config || {})),
  };
}
function findSavedSceneEffectForVirtual(id, effType){
  if(!id || !effType || typeof scenesCache !== 'object' || !scenesCache) return null;
  const preferred = [];
  if(typeof lastDeckScene === 'object' && lastDeckScene){
    for(const sid of Object.values(lastDeckScene)){
      if(sid && !preferred.includes(sid)) preferred.push(sid);
    }
  }
  if(typeof lastScene === 'string' && lastScene && lastScene !== '—' && !preferred.includes(lastScene)){
    preferred.push(lastScene);
  }
  for(const sid of preferred){
    const scEff = scenesCache[sid]?.virtuals?.[id];
    if(scEff && scEff.type === effType && scEff.config && typeof scEff.config === 'object'){
      return scEff.config;
    }
  }
  for(const sc of Object.values(scenesCache)){
    const scEff = sc?.virtuals?.[id];
    if(scEff && scEff.type === effType && scEff.config && typeof scEff.config === 'object'){
      return scEff.config;
    }
  }
  return null;
}
function ensureBaseCfgForVirtual(id, v){
  const eff = v?.effect;
  if(!eff?.type) return null;
  if(!sceneBaseEffectCfg[id] || sceneBaseEffectCfg[id].type !== eff.type){
    const savedCfg = findSavedSceneEffectForVirtual(id, eff.type);
    const baseEff = savedCfg
      ? { type: eff.type, config: { ...(eff.config || {}), ...savedCfg } }
      : eff;
    captureSceneBaseCfg(id, baseEff);
  }
  return sceneBaseEffectCfg[id]?.config || eff.config || {};
}
function saveSceneCtlMemory(){}
function unscaleAroundDefault(prop, curVal, inv){
  if(!prop || typeof prop !== 'object' || typeof curVal !== 'number') return null;
  const min = typeof prop.minimum === 'number' ? prop.minimum : 0;
  const max = typeof prop.maximum === 'number' ? prop.maximum : 1;
  if(max <= min) return null;
  let def = typeof prop.default === 'number' ? prop.default : (min + (max - min) * 0.5);
  def = Math.max(min, Math.min(max, def));
  const clamped = Math.max(min, Math.min(max, curVal));
  let u;
  if(clamped <= def){
    const denom = Math.max(1e-6, def - min);
    u = 0.5 * Math.pow((clamped - min) / denom, 1 / 1.35);
  }else{
    const denom = Math.max(1e-6, max - def);
    u = 0.5 + 0.5 * Math.pow((clamped - def) / denom, 1 / 1.5);
  }
  const val = inv ? (1 - u) : u;
  return Math.max(0, Math.min(100, Math.round(val * 100)));
}
const deckCardCtl = {};
function getDeckCardCtl(deckId){
  if(!deckCardCtl[deckId]) deckCardCtl[deckId] = { bri: 80, spd: 50, sns: 50 };
  return deckCardCtl[deckId];
}
function inferSceneCtlPct(){
  return { spd: 50, sns: 50 };
}
function syncMainCtlSliders(){
  const dc = activeDeckId ? getDeckCardCtl(activeDeckId) : null;
  const spdPct = dc ? dc.spd : 50;
  const snsPct = dc ? dc.sns : 50;
  if($('#speedSlider')) $('#speedSlider').value = spdPct;
  if($('#speedVal')) $('#speedVal').textContent = spdPct + '%';
  if($('#sensSlider')) $('#sensSlider').value = snsPct;
  if($('#sensVal')) $('#sensVal').textContent = snsPct + '%';
}
function recordSceneCtl(){}
async function restoreSceneCtl(sceneId, deckId){
  const sc = scenesCache[sceneId];
  const targetDeck = deckId || activeDeckId;
  if(sc?.virtuals){
    const entries = typeof resolveSceneVirtualsForLayout === 'function'
      ? resolveSceneVirtualsForLayout(sc, targetDeck)
      : Object.entries(sc.virtuals).map(([vid, eff]) => ({ sourceVid: vid, targetVid: vid, eff }));
    for(const { targetVid, eff: scEff } of entries){
      if(!scEff || !scEff.type || scEff.action === 'stop' || scEff.action === 'ignore') continue;
      const liveEff = virtualsCache[targetVid]?.effect;
      const mergedCfg = liveEff?.type === scEff.type
        ? { ...(liveEff.config || {}), ...(scEff.config || {}) }
        : (scEff.config || {});
      captureSceneBaseCfg(targetVid, { type: scEff.type, config: mergedCfg });
    }
  }
  const spdPct = 50;
  const snsPct = 50;
  if(targetDeck){
    const dc = getDeckCardCtl(targetDeck);
    dc.spd = spdPct;
    dc.sns = snsPct;
  }
  if(!deckId || deckId === activeDeckId){
    if($('#speedSlider')) $('#speedSlider').value = spdPct;
    if($('#speedVal')) $('#speedVal').textContent = spdPct + '%';
    if($('#sensSlider')) $('#sensSlider').value = snsPct;
    if($('#sensVal')) $('#sensVal').textContent = snsPct + '%';
  }
  if(targetDeck){
    const card = document.querySelector(`.lprev-card[data-deck="${CSS.escape(targetDeck)}"]`);
    if(card){
      const spEl = card.querySelector('[data-ctl="spd"]'), spVal = card.querySelector('[data-val="spd"]');
      if(spEl) spEl.value = spdPct;
      if(spVal) spVal.textContent = spdPct + '%';
      const snEl = card.querySelector('[data-ctl="sns"]'), snVal = card.querySelector('[data-val="sns"]');
      if(snEl) snEl.value = snsPct;
      if(snVal) snVal.textContent = snsPct + '%';
    }
  }
}

function patchVirtualConfigCache(id, patch){
  const eff = virtualsCache[id]?.effect;
  if(!eff || !patch || typeof patch !== 'object') return;
  if(!eff.config || typeof eff.config !== 'object') eff.config = {};
  Object.assign(eff.config, patch);
}

async function setSpeed(val, zoneOverride, _skipRecord){
  const z = zoneOverride || activeDeckId || '';
  if(z) getDeckCardCtl(z).spd = Math.round(val * 100);
  const jobs = [];
  for(const id of targets(zoneOverride)){
    const v = virtualsCache[id];
    if(!v?.effect?.type) continue;
    const baseCfg = ensureBaseCfgForVirtual(id, v);
    const patch = buildSpeedPatch(v.effect.type, val, baseCfg);
    if(!Object.keys(patch).length) continue;
    jobs.push(
      api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({config:patch})})
        .then(()=>{ patchVirtualConfigCache(id, patch); })
        .catch(()=>{})
    );
  }
  await Promise.all(jobs);
}
async function setDecay(val, zoneOverride){
  const jobs = [];
  for(const id of targets(zoneOverride)){
    const v = virtualsCache[id];
    if(!v?.effect?.type) continue;
    const baseCfg = ensureBaseCfgForVirtual(id, v);
    const patch = buildDecayPatch(v.effect.type, val, baseCfg);
    if(!Object.keys(patch).length) continue;
    jobs.push(
      api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({config:patch})})
        .then(()=>{ patchVirtualConfigCache(id, patch); })
        .catch(()=>{})
    );
  }
  await Promise.all(jobs);
}
async function setElements(val, zoneOverride){
  const jobs = [];
  for(const id of targets(zoneOverride)){
    const v = virtualsCache[id];
    if(!v?.effect?.type) continue;
    const baseCfg = ensureBaseCfgForVirtual(id, v);
    const patch = buildElementsPatch(v.effect.type, val, baseCfg);
    if(!Object.keys(patch).length) continue;
    jobs.push(
      api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({config:patch})})
        .then(()=>{ patchVirtualConfigCache(id, patch); })
        .catch(()=>{})
    );
  }
  await Promise.all(jobs);
}
async function setBeatSkip(energy, zoneOverride, restore){
  const jobs = [];
  for(const id of targets(zoneOverride)){
    const v = virtualsCache[id];
    if(!v?.effect?.type) continue;
    const baseCfg = ensureBaseCfgForVirtual(id, v);
    const patch = buildBeatSkipPatch(v.effect.type, energy, baseCfg, restore);
    if(!Object.keys(patch).length) continue;
    jobs.push(
      api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({config:patch})})
        .then(()=>{ patchVirtualConfigCache(id, patch); })
        .catch(()=>{})
    );
  }
  await Promise.all(jobs);
}
async function setAmbience(energy, opts, zoneOverride, restore){
  const jobs = [];
  for(const id of targets(zoneOverride)){
    const v = virtualsCache[id];
    if(!v?.effect?.type) continue;
    const baseCfg = ensureBaseCfgForVirtual(id, v);
    const patch = buildAmbiencePatch(v.effect.type, energy, baseCfg, opts, restore);
    if(!Object.keys(patch).length) continue;
    jobs.push(
      api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({config:patch})})
        .then(()=>{ patchVirtualConfigCache(id, patch); })
        .catch(()=>{})
    );
  }
  await Promise.all(jobs);
}
async function setZoneBrightness(val, zoneOverride){
  const z = zoneOverride || activeDeckId || '';
  const briPct = Math.round(val * 100);
  if(z){
    getDeckCardCtl(z).bri = briPct;
    const card = document.querySelector(`.lprev-card[data-deck="${CSS.escape(z)}"]`);
    if(card){
      const brEl = card.querySelector('[data-ctl="bri"]');
      const brVal = card.querySelector('[data-val="bri"]');
      if(brEl) brEl.value = briPct;
      if(brVal) brVal.textContent = briPct + '%';
    }
  }
  const patch = {brightness:val};
  const jobs = [];
  for(const id of targets(zoneOverride)){
    const v = virtualsCache[id];
    if(!v?.effect?.type) continue;
    jobs.push(
      api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({config:patch})})
        .then(()=>{ patchVirtualConfigCache(id, patch); })
        .catch(()=>{})
    );
  }
  await Promise.all(jobs);
}
async function setSensitivity(val, zoneOverride, _skipRecord){
  const z = zoneOverride || activeDeckId || '';
  if(z) getDeckCardCtl(z).sns = Math.round(val * 100);
  const jobs = [];
  for(const id of targets(zoneOverride)){
    const v = virtualsCache[id];
    if(!v?.effect?.type) continue;
    const baseCfg = ensureBaseCfgForVirtual(id, v);
    const patch = buildSensPatch(v.effect.type, val, baseCfg);
    if(Object.keys(patch).length){
      jobs.push(api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({config:patch})}).then(()=>{ patchVirtualConfigCache(id, patch); }).catch(()=>{}));
    }
  }
  await Promise.all(jobs);
}
async function applyHypeBatch(opts){
  if(!opts || typeof opts !== 'object') return;
  const { zoneOverride, virtualIds, bri, spd, sns, dec, elem, beatSkipEnergy, ambienceEnergy, ambienceOpts } = opts;
  const z = zoneOverride || activeDeckId || '';
  if(z){
    const dc = getDeckCardCtl(z);
    if(typeof bri === 'number') dc.bri = Math.round(bri * 100);
    if(typeof spd === 'number') dc.spd = Math.round(spd * 100);
    if(typeof sns === 'number') dc.sns = Math.round(sns * 100);
  }
  const vids = (Array.isArray(virtualIds) && virtualIds.length) ? virtualIds : targets(zoneOverride);
  const outBlockedVids = new Set();
  if(!zoneOverride && typeof deckOutMode !== 'undefined' && typeof layoutsCache !== 'undefined'){
    for(const [did, mode] of Object.entries(deckOutMode)){
      if(mode === 'black' || mode === 'white'){
        for(const vid of Object.keys(layoutsCache[did]?.virtuals || {})) outBlockedVids.add(vid);
      }
    }
  }
  const jobs = [];
  for(const id of vids){
    const v = virtualsCache[id];
    if(!v?.effect?.type) continue;
    const baseCfg = ensureBaseCfgForVirtual(id, v);
    const merged = {};
    if(typeof bri === 'number' && !outBlockedVids.has(id)) merged.brightness = bri;
    if(typeof spd === 'number') Object.assign(merged, buildSpeedPatch(v.effect.type, spd, baseCfg));
    if(typeof sns === 'number') Object.assign(merged, buildSensPatch(v.effect.type, sns, baseCfg));
    if(typeof dec === 'number') Object.assign(merged, buildDecayPatch(v.effect.type, dec, baseCfg));
    if(typeof elem === 'number') Object.assign(merged, buildElementsPatch(v.effect.type, elem, baseCfg));
    if(typeof beatSkipEnergy === 'number') Object.assign(merged, buildBeatSkipPatch(v.effect.type, beatSkipEnergy, baseCfg));
    if(typeof ambienceEnergy === 'number') Object.assign(merged, buildAmbiencePatch(v.effect.type, ambienceEnergy, baseCfg, ambienceOpts));
    if(!Object.keys(merged).length) continue;
    jobs.push(
      api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({config:merged})})
        .then(()=>{ patchVirtualConfigCache(id, merged); })
        .catch(()=>{})
    );
  }
  if(jobs.length) await Promise.all(jobs);
}

