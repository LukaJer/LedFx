// ---- Global speed / sensitivity (sliders removed; driven by Master Energy) ----
let speedT, sensT;
if(typeof $ === 'function' && $('#speedSlider')){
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
if(typeof $ === 'function' && $('#sensSlider')){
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

// ---- Declarative per-effect scaling metadata (Plan A2 Wave 1) ----
// Roles:
//   'speed' -> spatial velocity / autonomous rate (direct: higher = faster)
//   'gap'   -> cooldown / lockout period in seconds (inverse: higher Energy -> shorter gap)
//   'decay' -> persistence (inv:true, higher = longer tail) or decay rate (inv:false, higher = faster fade)
//   'sens'  -> audio reactivity / gain (inv:false) or trigger threshold (inv:true)
const KEY_ROLE_DEFAULTS = {
  // Motion speed (direct: higher = faster)
  speed:            { role: 'speed', inv: false },
  scroll_per_sec:   { role: 'speed', inv: false },
  gradient_speed:   { role: 'speed', inv: false },
  roll_speed:       { role: 'speed', inv: false },
  base_game_speed:  { role: 'speed', inv: false },
  add_speed:        { role: 'speed', inv: false },
  wave_speed:       { role: 'speed', inv: false },
  element_2_speed:  { role: 'speed', inv: false },
  twist_speed:      { role: 'speed', inv: false },
  warmup_speed:     { role: 'speed', inv: false },
  drift_speed:      { role: 'speed', inv: false, skipIfZero: true },
  idle_speed:       { role: 'speed', inv: false, skipIfZero: true },
  velocity:         { role: 'speed', inv: false },
  spawn_rate:       { role: 'speed', inv: false },
  flicker_rate:     { role: 'speed', inv: false, maxMult: 1.8 },
  sparkle_rate:     { role: 'speed', inv: false, maxMult: 2.0 },
  strobe_rate:      { role: 'speed', inv: false, maxMult: 1.8 },
  modulation_speed: { role: 'speed', inv: false },
  speed_option_1:   { role: 'speed', inv: false },
  attack_speed:     { role: 'speed', inv: false },
  hum_speed:        { role: 'speed', inv: false, skipIfZero: true },
  breathe_speed:    { role: 'speed', inv: false },
  ring_drift:       { role: 'speed', inv: false, skipIfZero: true },
  twinkle_speed:    { role: 'speed', inv: false },
  min_speed:        { role: 'speed', inv: false, skipIfZero: true },

  // Period / cooldown gaps (inverse seconds: higher Energy -> shorter gap)
  step_period:       { role: 'gap', inv: true },
  scroll_time:       { role: 'gap', inv: true },
  pulse_period:      { role: 'gap', inv: true },
  min_beat_gap:      { role: 'gap', inv: true, minClamp: 0.06 },
  flash_2_min_gap:   { role: 'gap', inv: true, minClamp: 0.05 },
  min_gap:           { role: 'gap', inv: true, minClamp: 0.06 },
  element_2_min_gap: { role: 'gap', inv: true, minClamp: 0.08 },
  ripple_min_gap:    { role: 'gap', inv: true, minClamp: 0.12 },
  pulse_min_gap:     { role: 'gap', inv: true, minClamp: 0.10 },
  min_kick_gap:      { role: 'gap', inv: true, minClamp: 0.08 },
  min_snare_gap:     { role: 'gap', inv: true, minClamp: 0.08 },
  hat_min_gap:       { role: 'gap', inv: true, minClamp: 0.05 },
  kick_cooldown:     { role: 'gap', inv: true, minClamp: 0.08 },

  // Persistence decays (higher = longer tail -> inv: true so Peak = snappier)
  decay:          { role: 'decay', inv: true },
  base_decay:     { role: 'decay', inv: true },
  flash_2_decay:  { role: 'decay', inv: true },
  element_2_decay:{ role: 'decay', inv: true },
  accent_decay:   { role: 'decay', inv: true },
  shimmer_decay:  { role: 'decay', inv: true },
  bloom_decay:    { role: 'decay', inv: true },
  pulse_decay:    { role: 'decay', inv: true },
  grain_decay:    { role: 'decay', inv: true },
  shadow_decay:   { role: 'decay', inv: true },
  spark_decay:    { role: 'decay', inv: true },
  spark_2_decay:  { role: 'decay', inv: true },
  sparkle_decay:  { role: 'decay', inv: true },
  kick_decay:     { role: 'decay', inv: true },
  snare_decay:    { role: 'decay', inv: true },
  hat_decay:      { role: 'decay', inv: true },
  bass_decay:     { role: 'decay', inv: true },
  trail_decay:    { role: 'decay', inv: true },
  strobe_decay:   { role: 'decay', inv: true },

  // Rate-based decays (higher = FASTER fade -> inv: false so Peak = snappier!)
  cooldown_speed:        { role: 'decay', inv: false },
  release_speed:         { role: 'decay', inv: false },
  sag_recovery:          { role: 'decay', inv: false },
  strobe_decay_rate:     { role: 'decay', inv: false },
  bass_strobe_decay_rate:{ role: 'decay', inv: false },
  bass_decay_rate:       { role: 'decay', inv: false },
  sparks_decay_rate:     { role: 'decay', inv: false },
  decay_per_sec:         { role: 'decay', inv: false },
  fade_rate:             { role: 'decay', inv: false },
  impulse_decay:         { role: 'decay', inv: false },
  peak_decay:            { role: 'decay', inv: false },
  spin_decay:            { role: 'decay', inv: false },
  beat_decay:            { role: 'decay', inv: false },

  // Sensitivity / reactivity (direct: higher = more reactive)
  reactivity:            { role: 'sens', inv: false },
  sensitivity:           { role: 'sens', inv: false },
  flash_2_sensitivity:   { role: 'sens', inv: false },
  element_2_sensitivity: { role: 'sens', inv: false },
  bloom_sensitivity:     { role: 'sens', inv: false },
  accent_sensitivity:    { role: 'sens', inv: false },
  bass_sensitivity:      { role: 'sens', inv: false },
  spark_2_sensitivity:   { role: 'sens', inv: false },
  sparkle_sensitivity:   { role: 'sens', inv: false },
  multiplier:            { role: 'sens', inv: false },
  power_multiplier:      { role: 'sens', inv: false },
  spin_multiplier:       { role: 'sens', inv: false },
  size_multiplication:   { role: 'sens', inv: false },
  speed_multiplication:  { role: 'sens', inv: false },

  // Threshold / inverse sensitivity (higher = stricter -> inv: true so Peak = more reactive)
  lows_sensitivity:      { role: 'sens', inv: true },
  mids_sensitivity:      { role: 'sens', inv: true },
  high_sensitivity:      { role: 'sens', inv: true },
  threshold:             { role: 'sens', inv: true },
  threshold_lows:        { role: 'sens', inv: true },
  threshold_mids:        { role: 'sens', inv: true },
  sparkles_threshold:    { role: 'sens', inv: true },
  strobe_threshold:      { role: 'sens', inv: true },
};

// Explicit per-effect overrides eliminating naming collisions, dead sliders, and double-scaling
const EFFECT_SCALING_OVERRIDES = {
  strobe:               { strobe_decay: { role: 'decay', inv: false }, beat_decay: { role: 'decay', inv: false } },
  tube_kick_strobe:     { speed: null, reactivity: null, strobe_decay: { role: 'decay', inv: true } },
  scan_multi:           { decay: null, trail_decay: { role: 'decay', inv: true }, multiplier: { role: 'sens', inv: false, maxMult: 1.4 } },
  scan:                 { multiplier: { role: 'sens', inv: false, maxMult: 1.4 } },
  plasmawled:           { speed_multiplication: null },
  tube_tiktok:          { idle_speed: null }, // speed already multiplies idle_speed
  tube_monolith_shadow: {
    high_sensitivity:    { role: 'sens', inv: false },
    bass_sensitivity:    { role: 'sens', inv: false },
    spark_2_sensitivity: { role: 'sens', inv: false },
  },
  tube_piston:          { speed: null, sparkle_sensitivity: { role: 'sens', inv: false } },
  tube_ring_beat:       { speed: null, reactivity: null },
  tube_solid_beat:      { speed: null, reactivity: null },
  tube_split_vu:        { speed: null },
  tube_gate:            { reactivity: null },
  pixels:               { speed: null },
  gradient:             { gradient_roll: null }, // speed already governs TemporalEffect step rate
};

function resolveScalingRule(effType, key){
  const ov = effType ? EFFECT_SCALING_OVERRIDES[effType] : null;
  if(ov && Object.prototype.hasOwnProperty.call(ov, key)){
    return ov[key]; // null = explicitly disabled for this effect
  }
  if(Object.prototype.hasOwnProperty.call(KEY_ROLE_DEFAULTS, key)){
    return KEY_ROLE_DEFAULTS[key];
  }
  return null;
}

function getSchemaPropsForEffect(effType, schemaOverride){
  if(schemaOverride && typeof schemaOverride === 'object') return schemaOverride;
  if(typeof effectsSchema === 'object' && effectsSchema && effectsSchema[effType]?.schema?.properties){
    return effectsSchema[effType].schema.properties;
  }
  return {};
}

function scaleFromBase(prop, baseVal, val, inv, rule){
  if(!prop || typeof prop !== 'object') return null;
  const min = typeof prop.minimum === 'number' ? prop.minimum : 0;
  const max = typeof prop.maximum === 'number' ? prop.maximum : 1;
  if(max <= min) return null;
  let b = typeof baseVal === 'number'
    ? baseVal
    : (typeof prop.default === 'number' ? prop.default : (min + (max - min) * 0.5));
  b = Math.max(min, Math.min(max, b));
  if(rule?.skipIfZero && Math.abs(b) < 1e-9){
    return prop.type === 'integer' ? 0 : 0;
  }
  const v = Math.max(0, Math.min(1, Number(val)));
  if(Math.abs(v - 0.5) < 1e-4){
    return prop.type === 'integer' ? Math.round(b) : Number(b.toFixed(3));
  }
  if(b === 0){
    return scaleAroundDefault(prop, v, inv);
  }
  const upMax = (typeof rule?.maxMult === 'number' && rule.maxMult > 1) ? rule.maxMult : 2.8;
  const downMin = (typeof rule?.minMult === 'number' && rule.minMult > 0 && rule.minMult < 1) ? rule.minMult : 0.35;
  const mult = v >= 0.5
    ? Math.pow(upMax, (v - 0.5) / 0.5)
    : Math.pow(1 / downMin, (v - 0.5) / 0.5);
  const raw = inv ? (b / mult) : (b * mult);
  const effMin = typeof rule?.minClamp === 'number' ? Math.max(min, Math.min(b, rule.minClamp)) : min;
  const effMax = typeof rule?.maxClamp === 'number' ? Math.min(max, Math.max(b, rule.maxClamp)) : max;
  const clamped = Math.max(effMin, Math.min(effMax, raw));
  return prop.type === 'integer' ? Math.round(clamped) : Number(clamped.toFixed(3));
}

function buildRolePatch(effType, roles, val, baseCfg, schemaOverride){
  const props = getSchemaPropsForEffect(effType, schemaOverride);
  const patch = {};
  for(const k of Object.keys(props)){
    const rule = resolveScalingRule(effType, k);
    if(!rule || !roles.includes(rule.role)) continue;
    const v = scaleFromBase(props[k], baseCfg?.[k], val, !!rule.inv, rule);
    if(v !== null) patch[k] = v;
  }
  return patch;
}

function buildSpeedPatch(effType, val, baseCfg, schemaOverride){
  return buildRolePatch(effType, ['speed', 'gap'], val, baseCfg, schemaOverride);
}

function buildDecayPatch(effType, val, baseCfg, schemaOverride){
  return buildRolePatch(effType, ['decay'], val, baseCfg, schemaOverride);
}

function buildElementsPatch(effType, val, baseCfg, schemaOverride){
  const props = getSchemaPropsForEffect(effType, schemaOverride);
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

function buildBeatSkipPatch(effType, energy, baseCfg, restore, schemaOverride){
  const props = getSchemaPropsForEffect(effType, schemaOverride);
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

function buildAmbiencePatch(effType, energy, baseCfg, opts, restore, schemaOverride){
  const props = getSchemaPropsForEffect(effType, schemaOverride);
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

function buildSensPatch(effType, val, baseCfg, schemaOverride){
  return buildRolePatch(effType, ['sens'], val, baseCfg, schemaOverride);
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

if(typeof module !== 'undefined' && module.exports){
  module.exports = {
    KEY_ROLE_DEFAULTS,
    EFFECT_SCALING_OVERRIDES,
    resolveScalingRule,
    scaleAroundDefault,
    scaleFromBase,
    buildRolePatch,
    buildSpeedPatch,
    buildDecayPatch,
    buildSensPatch,
    buildElementsPatch,
    buildBeatSkipPatch,
    buildAmbiencePatch,
  };
}

