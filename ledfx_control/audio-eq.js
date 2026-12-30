// eq & spectrum analyzer
const EQ_BANDS = [
  {key:'eq_low', freq:60, label:'60 Hz'},
  {key:'eq_low_mid', freq:250, label:'250 Hz'},
  {key:'eq_mid', freq:1000, label:'1 kHz'},
  {key:'eq_high_mid', freq:4000, label:'4 kHz'},
  {key:'eq_high', freq:12000, label:'12 kHz'}
];
const EQ_PRESETS = {
  flat:     {eq_low:0,   eq_low_mid:0,   eq_mid:0,  eq_high_mid:0,  eq_high:0},
  basscut:  {eq_low:-12, eq_low_mid:-6,  eq_mid:0,  eq_high_mid:0,  eq_high:0},
  subboost: {eq_low:8,   eq_low_mid:3,   eq_mid:0,  eq_high_mid:0,  eq_high:2},
  scoop:    {eq_low:6,   eq_low_mid:2,   eq_mid:-6, eq_high_mid:3,  eq_high:6},
  crisp:    {eq_low:0,   eq_low_mid:-2,  eq_mid:0,  eq_high_mid:5,  eq_high:8}
};
let eqState = {eq_enabled:false, eq_low:0, eq_low_mid:0, eq_mid:0, eq_high_mid:0, eq_high:0, input_gain:1.0, autogain:false, autogain_target:0.5, autogain_speed:0.5, min_volume:0.2, pitch_method:'yinfft', onset_method:'hfc', onset_low_latency:'auto', tempo_method:'default', tempo_range:'auto', tempo_bpm:120, beat_oscillator_source:'beats', beat_advance_ms:0, pitch_tolerance:0.8, delay_ms:0, fft_size:4096, band_power_mode:'mean', beat_min_freq:20, beat_max_freq:100, beat_threshold:0.5, beat_bass_gate:true, beat_gate_threshold:0.35, beat_gate_delay:5.0, beat_gate_dampen:0.2, beat_gate_target:'beat_and_bass', beat_gate_mode:'hybrid', beat_gate_inhibit_sputter:true, beat_gate_inhibit_sparks:false, beat_lockout_pct:65};
const DEFAULT_BAND_MAX_FREQS = [250, 1000, 3500, 15000];
function normalizeBandMaxFreqs(raw){
  if(!Array.isArray(raw) || !raw.length) return [...DEFAULT_BAND_MAX_FREQS];
  const nums = raw.map(Number).filter(n => Number.isFinite(n) && n > 0);
  if(nums.length >= 4) return nums.slice(0, 4);
  if(nums.length === 3){
    const [bass, mid, high] = nums;
    let lowMid = (bass > 0 && mid > bass) ? Math.round(Math.sqrt(bass * mid)) : Math.round((bass + mid) / 2);
    if(mid > bass + 1) lowMid = Math.max(bass + 1, Math.min(mid - 1, lowMid));
    return [bass, lowMid, mid, high];
  }
  return [...DEFAULT_BAND_MAX_FREQS];
}
let melbanksState = {max_frequencies:[...DEFAULT_BAND_MAX_FREQS], min_frequency:20, peak_isolation:0.4, coeffs_type:'matt_mel', samples:24, normalization:'gain', pcen_time_constant:0.4};
let melbanksSaveTimer = null;
let eqSaveTimer = null;
const dirtyEqKeys = new Set();
const dirtyMelbanksKeys = new Set();
let specMel = [];
let specFreqs = null;
let specPeaks = [];
let specPeakHold = true;
let specRaf = 0;

function formatDb(v){
  const n = Number(v)||0;
  return (n>0?'+':'') + n.toFixed(1) + ' dB';
}

function syncEqUI(){
  const btn = $('#eqEnableBtn');
  btn.classList.toggle('on', !!eqState.eq_enabled);
  btn.textContent = eqState.eq_enabled ? 'EQ Active' : 'EQ Bypassed';
  EQ_BANDS.forEach(b=>{
    const val = Number(eqState[b.key]||0);
    const bandEl = document.querySelector(`.eq-band[data-band="${b.key}"]`);
    if(bandEl) bandEl.classList.toggle('bypassed', !eqState.eq_enabled);
    const slider = document.querySelector(`.eq-slider[data-band="${b.key}"]`);
    if(slider) slider.value = val;
    const dbEl = $('#db_'+b.key);
    if(dbEl){
      dbEl.textContent = formatDb(val);
      dbEl.className = 'eq-db ' + (val>0.05?'pos':(val<-0.05?'neg':'zero'));
    }
  });
  const gSl = $('#audioGainSlider'), gVal = $('#audioGainVal');
  if(gSl) gSl.value = eqState.input_gain;
  if(gVal) gVal.textContent = `${Number(eqState.input_gain).toFixed(1)}x`;
  const agBtn = $('#audioAutogainBtn'), agTgt = $('#audioAutogainTarget'), agVal = $('#audioAutogainVal');
  if(agBtn){
    agBtn.classList.toggle('on', !!eqState.autogain);
    agBtn.textContent = eqState.autogain ? 'Auto ON' : 'Auto OFF';
  }
  const energyPill = $('#stEnergyPill');
  if(energyPill) energyPill.hidden = !eqState.autogain;
  const energyBadge = $('#eqEnergyBadge');
  if(energyBadge) energyBadge.hidden = !eqState.autogain;
  if(agTgt) agTgt.value = eqState.autogain_target;
  if(agVal) agVal.textContent = `${Math.round(Number(eqState.autogain_target) * 100)}%`;
  const agSpd = $('#audioAutogainSpeed'), agSpdVal = $('#audioAutogainSpeedVal');
  if(agSpd) agSpd.value = eqState.autogain_speed ?? 0.5;
  if(agSpdVal) agSpdVal.textContent = `${Math.round(Number(eqState.autogain_speed ?? 0.5) * 100)}%`;
  const mvSl = $('#audioMinVolSlider'), mvVal = $('#audioMinVolVal');
  if(mvSl) mvSl.value = eqState.min_volume;
  if(mvVal) mvVal.textContent = `${Math.round(Number(eqState.min_volume) * 100)}%`;
  const btSl = $('#audioBeatThreshSlider'), btVal = $('#audioBeatThreshVal');
  if(btSl) btSl.value = eqState.beat_threshold ?? 0.5;
  if(btVal) btVal.textContent = `${Math.round(Number(eqState.beat_threshold ?? 0.5) * 100)}%`;
  const gtSl = $('#audioBeatGateThreshSlider'), gtVal = $('#audioBeatGateThreshVal');
  if(gtSl) gtSl.value = eqState.beat_gate_threshold ?? 0.35;
  if(gtVal) gtVal.textContent = `${Math.round(Number(eqState.beat_gate_threshold ?? 0.35) * 100)}%`;
  const gdSl = $('#audioBeatGateDelaySlider'), gdVal = $('#audioBeatGateDelayVal');
  if(gdSl) gdSl.value = eqState.beat_gate_delay ?? 5.0;
  if(gdVal) gdVal.textContent = `${Number(eqState.beat_gate_delay ?? 5.0).toFixed(1)}s`;
  const gdmSl = $('#audioBeatGateDampenSlider'), gdmVal = $('#audioBeatGateDampenVal');
  if(gdmSl) gdmSl.value = eqState.beat_gate_dampen ?? 0.2;
  if(gdmVal) gdmVal.textContent = `${Math.round((eqState.beat_gate_dampen ?? 0.2) * 100)}%`;
  const tgt = (eqState.beat_bass_gate === false) ? 'off' : (eqState.beat_gate_target || 'beat_and_bass');
  const dampBass = tgt === 'bass_only' || tgt === 'beat_and_bass';
  const dampBeat = tgt === 'beat_only' || tgt === 'beat_and_bass';
  const gateOn = dampBass || dampBeat;
  $('#audioBeatGateBassBtn')?.classList.toggle('on', dampBass);
  $('#audioBeatGateBeatBtn')?.classList.toggle('on', dampBeat);
  const sputterBtn = $('#audioBeatGateSputterBtn');
  const sparksBtn = $('#audioBeatGateSparksBtn');
  if(sputterBtn){
    sputterBtn.classList.toggle('on', eqState.beat_gate_inhibit_sputter !== false);
    sputterBtn.disabled = !gateOn;
    sputterBtn.style.opacity = gateOn ? '' : '0.45';
  }
  if(sparksBtn){
    sparksBtn.classList.toggle('on', Boolean(eqState.beat_gate_inhibit_sparks));
    sparksBtn.disabled = !gateOn;
    sparksBtn.style.opacity = gateOn ? '' : '0.45';
  }
  const gMode = eqState.beat_gate_mode || 'hybrid';
  document.querySelectorAll('.beat-gate-mode').forEach(b => b.classList.toggle('on', b.dataset.mode === gMode));
  if(!gateOn) updateBassGateBadge(false);
  const blSl = $('#audioBeatLockoutSlider'), blVal = $('#audioBeatLockoutVal');
  const blPct = Math.round(eqState.beat_lockout_pct ?? 65);
  if(blSl) blSl.value = blPct;
  if(blVal){
    const curBpm = (typeof bpm === 'number' && bpm >= 30) ? bpm : 0;
    const msStr = (curBpm > 0 && blPct > 0) ? ` (${Math.round((60000 / curBpm) * (blPct / 100))} ms)` : '';
    blVal.textContent = blPct === 0 ? 'Off' : `${blPct}%${msStr}`;
  }
  document.querySelectorAll('.beat-lock-pre').forEach(b => b.classList.toggle('on', Number(b.dataset.pct) === blPct));
  syncGateVisuals();
  if($('#onsetMethodSel')) $('#onsetMethodSel').value = eqState.onset_method || 'hfc';
  if($('#onsetLowLatencySel')) $('#onsetLowLatencySel').value = eqState.onset_low_latency || 'auto';
  if($('#tempoRangeSel')) $('#tempoRangeSel').value = eqState.tempo_range || 'auto';
  const isCustomTempo = (eqState.tempo_range || 'auto') === 'custom';
  if($('#tempoBpmWrap')) $('#tempoBpmWrap').hidden = !isCustomTempo;
  if($('#tempoBpmIn')) $('#tempoBpmIn').value = Math.round(Number(eqState.tempo_bpm ?? 120));
  if($('#tempoMethodSel')) $('#tempoMethodSel').value = eqState.tempo_method || 'default';
  if($('#beatOscSourceSel')) $('#beatOscSourceSel').value = eqState.beat_oscillator_source || 'beats';
  if($('#beatAdvanceSlider')) $('#beatAdvanceSlider').value = Math.round(Number(eqState.beat_advance_ms ?? 0));
  if($('#beatAdvanceVal')) $('#beatAdvanceVal').textContent = `${Math.round(Number(eqState.beat_advance_ms ?? 0))}ms`;
  const isPcen = (melbanksState.normalization || 'gain') === 'pcen';
  document.querySelectorAll('.input-profile-btn').forEach(b => {
    b.classList.toggle('on', b.dataset.profile === (isPcen ? 'mic' : 'booth'));
  });
  if($('#pcenTauWrap')) $('#pcenTauWrap').hidden = !isPcen;
  if($('#pcenTauSlider')) $('#pcenTauSlider').value = Number(melbanksState.pcen_time_constant ?? 0.4);
  if($('#pcenTauVal')) $('#pcenTauVal').textContent = `${Number(melbanksState.pcen_time_constant ?? 0.4).toFixed(2)}s`;
  if($('#inputProfileHint')){
    $('#inputProfileHint').textContent = isPcen
      ? (eqState.autogain ? 'PCEN + Autogain both ON (double-compression!)' : 'Room Mic · PCEN per-band active (Autogain OFF)')
      : (eqState.autogain ? 'Booth · Gain mode + Autogain ON' : 'Booth · Gain mode (Autogain available)');
  }
  if($('#pitchMethodSel')) $('#pitchMethodSel').value = eqState.pitch_method || 'yinfft';
  if($('#pitchTolSlider')) $('#pitchTolSlider').value = eqState.pitch_tolerance ?? 0.8;
  if($('#pitchTolVal')) $('#pitchTolVal').textContent = `${Math.round(Number(eqState.pitch_tolerance ?? 0.8) * 100)}%`;
  if($('#peakIsolSlider')) $('#peakIsolSlider').value = melbanksState.peak_isolation ?? 0.4;
  if($('#peakIsolVal')) $('#peakIsolVal').textContent = `${Math.round(Number(melbanksState.peak_isolation ?? 0.4) * 100)}%`;
  if($('#melCoeffSel')) $('#melCoeffSel').value = melbanksState.coeffs_type || 'matt_mel';
  if($('#melSamplesSel')) $('#melSamplesSel').value = String(melbanksState.samples || 24);
  const fftSel = $('#audioFftSizeSel');
  if(fftSel){
    const fftVal = Number(eqState.fft_size || 4096);
    const opt4096 = fftSel.querySelector('option[value="4096"]');
    if(opt4096) opt4096.hidden = (fftVal !== 4096);
    const strVal = String(fftVal);
    if(![...fftSel.options].some(o => o.value === strVal)){
      const customOpt = document.createElement('option');
      customOpt.value = strVal;
      customOpt.textContent = `${fftVal} (Custom)`;
      fftSel.appendChild(customOpt);
    }
    fftSel.value = strVal;
  }
  if($('#bandPowerModeSel')) $('#bandPowerModeSel').value = eqState.band_power_mode || 'mean';
  if($('#audioDelaySlider')) $('#audioDelaySlider').value = eqState.delay_ms ?? 0;
  if($('#audioDelayVal')) $('#audioDelayVal').textContent = `${Math.round(eqState.delay_ms || 0)}ms`;
  scheduleSpectrumDraw();
}

let autoReconnectDevices = true;
let offlineDeviceIds = [];

function syncAutoConnBtn(){
  const b = $('#autoConnBtn');
  if(!b) return;
  b.classList.toggle('on', autoReconnectDevices);
  b.textContent = autoReconnectDevices ? 'Auto-Connect ON' : 'Auto-Connect OFF';
}

async function loadDevices(){
  const holder = $('#offlineDevices');
  const btn = $('#connOfflineBtn');
  try{
    const data = await api('/devices');
    const devs = data.devices || {};
    devicesCache = devs;
    if(typeof invalidateTubeDevicesCache === 'function') invalidateTubeDevicesCache();
    refreshArranger();
    if(typeof syncLayoutUI === 'function') syncLayoutUI();
    if(typeof renderVirtualsList === 'function') renderVirtualsList();
    if(typeof window.renderHeaderHealthStrip === 'function') window.renderHeaderHealthStrip();
    if(typeof syncVisSubscription === 'function') syncVisSubscription();
    if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    const offline = Object.entries(devs).filter(([,d]) => d && d.online === false);
    offlineDeviceIds = offline.map(([id]) => id);
    if(btn) btn.textContent = offline.length ? `Connect Offline (${offline.length})` : 'All Tubes Online';
    if(!offline.length){
      holder.hidden = true;
      holder.innerHTML = '';
      return;
    }
    holder.hidden = false;
    holder.innerHTML = `<span class="status">Offline:</span>` + offline.map(([id, d]) =>
      `<button class="btn" data-dev="${escHtml(id)}">Connect ${escHtml(d.config?.name || id)}</button>`
    ).join('');
    holder.querySelectorAll('button[data-dev]').forEach(b => b.addEventListener('click', () => connectDevice(b.dataset.dev, b)));
  }catch(e){
    logCall('loadDevices: '+e.message, 'GET', 'err', 0);
  }
}

async function connectDevice(id, btn){
  const name = devicesCache[id]?.config?.name || id;
  const prevText = btn ? btn.textContent : '';
  if(btn){ btn.disabled = true; btn.textContent = 'Connecting...'; }
  try{
    const res = await api(`/devices/${id}`, {method:'POST', body:'{}'});
    await Promise.all([loadDevices(), loadVirtuals()]);
    if(res?.online === false || devicesCache[id]?.online === false){
      toast(`${name} is offline / unreachable`, true);
    }else{
      toast(`Connected ${name}`);
    }
  }catch(e){
    toast(`Connect ${name} failed: `+e.message, true);
  }finally{
    if(btn){ btn.disabled = false; btn.textContent = prevText; }
  }
}

$('#autoConnBtn').addEventListener('click', async ()=>{
  autoReconnectDevices = !autoReconnectDevices;
  syncAutoConnBtn();
  if(!HOST) return;
  try{
    await api('/config', {method:'PUT', body:JSON.stringify({auto_reconnect_devices:autoReconnectDevices})});
    toast(autoReconnectDevices ? 'Tube auto-connect enabled' : 'Tube auto-connect disabled');
  }catch(e){
    toast('Failed to update auto-connect: '+e.message, true);
  }
});

$('#connOfflineBtn').addEventListener('click', async e => {
  if(!HOST) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Connecting...';
  try{
    await loadDevices();
    if(!offlineDeviceIds.length){ toast('All tubes are already online'); return; }
    const total = offlineDeviceIds.length;
    const results = await Promise.allSettled(offlineDeviceIds.map(id => api(`/devices/${id}`, {method:'POST', body:'{}'})));
    await Promise.all([loadDevices(), loadVirtuals()]);
    const okCount = results.filter(r => r.status === 'fulfilled' && r.value?.online !== false).length;
    if(okCount === 0){
      toast(`0/${total} offline tubes reached (still offline)`, true);
    }else if(okCount < total){
      toast(`Connected ${okCount}/${total} tubes (${total - okCount} still offline)`);
    }else{
      toast(`Connected all ${okCount} offline tube${okCount===1?'':'s'}`);
    }
  }finally{
    btn.disabled = false;
    if(btn) btn.textContent = offlineDeviceIds.length ? `Connect Offline (${offlineDeviceIds.length})` : 'All Tubes Online';
  }
});

async function loadAudioConfig(forceClearDirty = false){
  if(forceClearDirty){
    dirtyEqKeys.clear();
    dirtyMelbanksKeys.clear();
  }
  try{
    const [cfg, devRes] = await Promise.all([api('/config'), api('/audio/devices').catch(()=>null)]);
    if(typeof cfg.auto_reconnect_devices === 'boolean'){
      autoReconnectDevices = cfg.auto_reconnect_devices;
      syncAutoConnBtn();
    }
    if(typeof cfg.visualisation_fps === 'number' && typeof setUiTargetFps === 'function'){
      setUiTargetFps(cfg.visualisation_fps, false);
    }
    const a = cfg.audio || {};
    if(!dirtyEqKeys.has('eq_enabled')) eqState.eq_enabled = Boolean(a.eq_enabled);
    EQ_BANDS.forEach(b=>{
      if(!dirtyEqKeys.has(b.key) && typeof a[b.key] === 'number') eqState[b.key] = a[b.key];
    });
    if(!dirtyEqKeys.has('input_gain') && typeof a.input_gain === 'number') eqState.input_gain = a.input_gain;
    if(!dirtyEqKeys.has('autogain') && typeof a.autogain === 'boolean') eqState.autogain = a.autogain;
    if(!dirtyEqKeys.has('autogain_target') && typeof a.autogain_target === 'number') eqState.autogain_target = a.autogain_target;
    if(!dirtyEqKeys.has('autogain_speed') && typeof a.autogain_speed === 'number') eqState.autogain_speed = a.autogain_speed;
    if(!dirtyEqKeys.has('min_volume') && typeof a.min_volume === 'number') eqState.min_volume = a.min_volume;
    if(!dirtyEqKeys.has('pitch_method') && typeof a.pitch_method === 'string') eqState.pitch_method = a.pitch_method;
    if(!dirtyEqKeys.has('onset_method') && typeof a.onset_method === 'string') eqState.onset_method = a.onset_method;
    if(!dirtyEqKeys.has('onset_low_latency') && typeof a.onset_low_latency === 'string') eqState.onset_low_latency = a.onset_low_latency;
    if(!dirtyEqKeys.has('tempo_method') && typeof a.tempo_method === 'string') eqState.tempo_method = a.tempo_method;
    if(!dirtyEqKeys.has('tempo_range') && typeof a.tempo_range === 'string') eqState.tempo_range = a.tempo_range;
    if(!dirtyEqKeys.has('tempo_bpm') && typeof a.tempo_bpm === 'number') eqState.tempo_bpm = a.tempo_bpm;
    if(!dirtyEqKeys.has('beat_oscillator_source') && typeof a.beat_oscillator_source === 'string') eqState.beat_oscillator_source = a.beat_oscillator_source;
    if(!dirtyEqKeys.has('beat_advance_ms') && typeof a.beat_advance_ms === 'number') eqState.beat_advance_ms = a.beat_advance_ms;
    if(!dirtyEqKeys.has('pitch_tolerance') && typeof a.pitch_tolerance === 'number') eqState.pitch_tolerance = a.pitch_tolerance;
    if(!dirtyEqKeys.has('delay_ms') && typeof a.delay_ms === 'number') eqState.delay_ms = a.delay_ms;
    if(!dirtyEqKeys.has('fft_size') && typeof a.fft_size === 'number') eqState.fft_size = a.fft_size;
    if(!dirtyEqKeys.has('band_power_mode') && typeof a.band_power_mode === 'string') eqState.band_power_mode = a.band_power_mode;
    if(!dirtyEqKeys.has('beat_min_freq') && typeof a.beat_min_freq === 'number') eqState.beat_min_freq = a.beat_min_freq;
    if(!dirtyEqKeys.has('beat_max_freq') && typeof a.beat_max_freq === 'number') eqState.beat_max_freq = a.beat_max_freq;
    if(!dirtyEqKeys.has('beat_threshold') && typeof a.beat_threshold === 'number') eqState.beat_threshold = a.beat_threshold;
    if(!dirtyEqKeys.has('beat_bass_gate') && typeof a.beat_bass_gate === 'boolean') eqState.beat_bass_gate = a.beat_bass_gate;
    if(!dirtyEqKeys.has('beat_gate_threshold') && typeof a.beat_gate_threshold === 'number') eqState.beat_gate_threshold = a.beat_gate_threshold;
    if(!dirtyEqKeys.has('beat_gate_delay') && typeof a.beat_gate_delay === 'number') eqState.beat_gate_delay = a.beat_gate_delay;
    if(!dirtyEqKeys.has('beat_gate_dampen') && typeof a.beat_gate_dampen === 'number') eqState.beat_gate_dampen = a.beat_gate_dampen;
    if(!dirtyEqKeys.has('beat_gate_target') && typeof a.beat_gate_target === 'string') eqState.beat_gate_target = a.beat_gate_target;
    if(!dirtyEqKeys.has('beat_gate_mode') && typeof a.beat_gate_mode === 'string') eqState.beat_gate_mode = a.beat_gate_mode;
    if(!dirtyEqKeys.has('beat_gate_inhibit_sputter') && typeof a.beat_gate_inhibit_sputter === 'boolean') eqState.beat_gate_inhibit_sputter = a.beat_gate_inhibit_sputter;
    if(!dirtyEqKeys.has('beat_gate_inhibit_sparks') && typeof a.beat_gate_inhibit_sparks === 'boolean') eqState.beat_gate_inhibit_sparks = a.beat_gate_inhibit_sparks;
    if(!dirtyEqKeys.has('beat_lockout_pct') && typeof a.beat_lockout_pct === 'number') eqState.beat_lockout_pct = a.beat_lockout_pct;
    const mb = cfg.melbanks || {};
    if(!dirtyMelbanksKeys.has('max_frequencies') && Array.isArray(mb.max_frequencies) && mb.max_frequencies.length >= 3){
      melbanksState.max_frequencies = normalizeBandMaxFreqs(mb.max_frequencies);
    }
    if(!dirtyMelbanksKeys.has('min_frequency') && typeof mb.min_frequency === 'number') melbanksState.min_frequency = mb.min_frequency;
    if(!dirtyMelbanksKeys.has('peak_isolation') && typeof mb.peak_isolation === 'number') melbanksState.peak_isolation = mb.peak_isolation;
    const prevCoeffsType = melbanksState.coeffs_type;
    const prevSamples = melbanksState.samples;
    if(!dirtyMelbanksKeys.has('coeffs_type') && typeof mb.coeffs_type === 'string') melbanksState.coeffs_type = mb.coeffs_type;
    if(!dirtyMelbanksKeys.has('samples') && typeof mb.samples === 'number') melbanksState.samples = mb.samples;
    if(!dirtyMelbanksKeys.has('normalization') && typeof mb.normalization === 'string') melbanksState.normalization = mb.normalization;
    if(!dirtyMelbanksKeys.has('pcen_time_constant') && typeof mb.pcen_time_constant === 'number') melbanksState.pcen_time_constant = mb.pcen_time_constant;
    if(melbanksState.coeffs_type !== prevCoeffsType || melbanksState.samples !== prevSamples){
      specPeaks = [];
      specFreqs = null;
      specGeomKey = '';
    }
    syncEqUI();
    if(devRes && devRes.devices){
      const sel = $('#audioDevSel');
      const activeIdx = String(devRes.active_device_index ?? '');
      sel.innerHTML = Object.entries(devRes.devices).map(([idx, name]) =>
        `<option value="${escHtml(idx)}" ${String(idx)===activeIdx?'selected':''}>${escHtml(name)}</option>`
      ).join('');
    }
  }catch(e){
    logCall('loadAudioConfig: '+e.message, 'GET', 'err', 0);
  }
}

$('#audioDevSel').addEventListener('change', async ()=>{
  if(!HOST) return;
  try{
    await api('/audio/devices', {method:'PUT', body:JSON.stringify({audio_device:Number($('#audioDevSel').value)})});
    toast('Audio input updated');
  }catch(e){
    toast('Audio device change failed: '+e.message, true);
  }
});

function scheduleEqSave(...keys){
  if(!HOST) return;
  for(const k of keys) dirtyEqKeys.add(k);
  clearTimeout(eqSaveTimer);
  eqSaveTimer = setTimeout(async ()=>{
    if(!HOST){ dirtyEqKeys.clear(); return; }
    const patch = {};
    const sendKeys = dirtyEqKeys.size ? [...dirtyEqKeys] : Object.keys(eqState);
    for(const k of sendKeys) patch[k] = eqState[k];
    try{
      await api('/config', {method:'PUT', body:JSON.stringify({audio:patch})});
      for(const k of sendKeys){
        if(eqState[k] === patch[k]) dirtyEqKeys.delete(k);
      }
    }catch(e){
      for(const k of sendKeys) dirtyEqKeys.delete(k);
      toast('EQ update failed: '+e.message, true);
    }
  }, 60);
}

$('#eqEnableBtn').addEventListener('click', ()=>{
  eqState.eq_enabled = !eqState.eq_enabled;
  syncEqUI();
  scheduleEqSave('eq_enabled');
});

$('#audioGainSlider')?.addEventListener('input', e => {
  eqState.input_gain = Number(e.target.value);
  syncEqUI();
  scheduleEqSave('input_gain');
});
$('#audioGainSlider')?.addEventListener('dblclick', () => {
  eqState.input_gain = 1.0;
  syncEqUI();
  scheduleEqSave('input_gain');
});
$('#audioAutogainBtn')?.addEventListener('click', () => {
  eqState.autogain = !eqState.autogain;
  if(eqState.autogain && melbanksState.normalization === 'pcen'){
    melbanksState.normalization = 'gain';
    scheduleMelbanksSave('normalization');
    toast('Autogain ON — switched Input Profile to Booth / Line-In (Gain)');
  }
  syncEqUI();
  scheduleEqSave('autogain');
});
$('#audioAutogainTarget')?.addEventListener('input', e => {
  eqState.autogain_target = Number(e.target.value);
  syncEqUI();
  scheduleEqSave('autogain_target');
});
$('#audioAutogainSpeed')?.addEventListener('input', e => {
  eqState.autogain_speed = Number(e.target.value);
  syncEqUI();
  scheduleEqSave('autogain_speed');
});
$('#audioMinVolSlider')?.addEventListener('input', e => {
  eqState.min_volume = Number(e.target.value);
  syncEqUI();
  scheduleEqSave('min_volume');
});
$('#audioBeatThreshSlider')?.addEventListener('input', e => {
  eqState.beat_threshold = Number(e.target.value);
  syncEqUI();
  scheduleEqSave('beat_threshold');
});
function toggleBeatGateDampen(which){
  const curTgt = (eqState.beat_bass_gate === false) ? 'off' : (eqState.beat_gate_target || 'beat_and_bass');
  let bass = curTgt === 'bass_only' || curTgt === 'beat_and_bass';
  let beat = curTgt === 'beat_only' || curTgt === 'beat_and_bass';
  if(which === 'bass') bass = !bass;
  else beat = !beat;
  if(bass && beat) eqState.beat_gate_target = 'beat_and_bass';
  else if(bass) eqState.beat_gate_target = 'bass_only';
  else if(beat) eqState.beat_gate_target = 'beat_only';
  else eqState.beat_gate_target = 'off';
  eqState.beat_bass_gate = bass || beat;
  syncEqUI();
  updateBassGateBadge(bassGateLiveActive);
  scheduleEqSave('beat_bass_gate', 'beat_gate_target');
  scheduleSpectrumDraw();
}
$('#audioBeatGateBassBtn')?.addEventListener('click', () => toggleBeatGateDampen('bass'));
$('#audioBeatGateBeatBtn')?.addEventListener('click', () => toggleBeatGateDampen('beat'));
$('#audioBeatGateSputterBtn')?.addEventListener('click', () => {
  eqState.beat_gate_inhibit_sputter = !(eqState.beat_gate_inhibit_sputter !== false);
  syncEqUI();
  scheduleEqSave('beat_gate_inhibit_sputter');
});
$('#audioBeatGateSparksBtn')?.addEventListener('click', () => {
  eqState.beat_gate_inhibit_sparks = !eqState.beat_gate_inhibit_sparks;
  syncEqUI();
  scheduleEqSave('beat_gate_inhibit_sparks');
});
document.querySelectorAll('.beat-gate-mode').forEach(btn => btn.addEventListener('click', () => {
  eqState.beat_gate_mode = btn.dataset.mode || 'hybrid';
  syncEqUI();
  scheduleEqSave('beat_gate_mode');
}));
$('#audioBeatGateThreshSlider')?.addEventListener('input', e => {
  eqState.beat_gate_threshold = Number(e.target.value);
  syncEqUI();
  scheduleEqSave('beat_gate_threshold');
  scheduleSpectrumDraw();
});
$('#audioBeatGateDelaySlider')?.addEventListener('input', e => {
  eqState.beat_gate_delay = Number(e.target.value);
  syncEqUI();
  scheduleEqSave('beat_gate_delay');
});
$('#audioBeatGateDampenSlider')?.addEventListener('input', e => {
  eqState.beat_gate_dampen = Number(e.target.value);
  syncEqUI();
  scheduleEqSave('beat_gate_dampen');
  scheduleSpectrumDraw();
});
$('#audioBeatLockoutSlider')?.addEventListener('input', e => {
  eqState.beat_lockout_pct = Number(e.target.value);
  syncEqUI();
  scheduleEqSave('beat_lockout_pct');
});
document.querySelectorAll('.beat-lock-pre').forEach(btn => btn.addEventListener('click', () => {
  eqState.beat_lockout_pct = Number(btn.dataset.pct);
  syncEqUI();
  scheduleEqSave('beat_lockout_pct');
}));
let lastBassGateState = null;
let bassGateLiveActive = false;
let bassShareLive = null;
let bassPunchLive = null;
let gateFlashScaleLive = 1.0;
let beatPeakLive = 0;
let estBpmLive = null;
let _lastMeterDomAt = 0;
const _meterLast = {};
function _setMeterText(el, key, txt){
  if(el && _meterLast[key] !== txt){ _meterLast[key] = txt; el.textContent = txt; }
}
function _setMeterScaleX(el, key, frac){
  const clamped = Math.max(0, Math.min(1, frac));
  const val = `scaleX(${clamped.toFixed(3)})`;
  if(el && _meterLast[key] !== val){ _meterLast[key] = val; el.style.transform = val; }
}
function updateGateAndBeatMeters(force = false){
  const eqPane = $('#pane-eq');
  if(eqPane && eqPane.hidden) return;
  const now = performance.now();
  if(!force && (now - _lastMeterDomAt) < 50) return;
  _lastMeterDomAt = now;
  const tgt = (eqState.beat_bass_gate === false) ? 'off' : (eqState.beat_gate_target || 'beat_and_bass');
  const enabled = tgt !== 'off';
  const active = enabled && bassGateLiveActive;
  const gateThr = Math.max(0.05, Math.min(0.95, Number(eqState.beat_gate_threshold ?? 0.35)));
  const bs = bassShareLive !== null ? bassShareLive : 0;
  const bsPct = Math.round(bs * 100);
  const gThrPct = Math.round(gateThr * 100);
  const gFill = $('#gateBassFill');
  if(gFill){
    _setMeterScaleX(gFill, 'gFill', bs);
    const gOpen = !active && bs >= gateThr;
    const gGated = active || bs < gateThr;
    if(_meterLast.gOpen !== gOpen){ _meterLast.gOpen = gOpen; gFill.classList.toggle('is-open', gOpen); }
    if(_meterLast.gGated !== gGated){ _meterLast.gGated = gGated; gFill.classList.toggle('is-gated', gGated); }
  }
  const gTick = $('#gateThrTick');
  if(gTick && _meterLast.gTick !== gThrPct){ _meterLast.gTick = gThrPct; gTick.style.left = `${gThrPct}%`; }
  const gLbl = $('#gateBassShareLbl');
  const punchTxt = bassPunchLive !== null ? ` · Punch ${Math.round(bassPunchLive * 100)}%` : '';
  _setMeterText(gLbl, 'gLbl', bassShareLive !== null ? `${bsPct}%${punchTxt} · TRH ${gThrPct}%` : `— · TRH ${gThrPct}%`);
  const gSt = $('#gateVuState');
  if(gSt){
    const gStTxt = !enabled ? 'OFF' : (active ? 'ACTIVE' : 'OPEN');
    const gStCls = 'vu-pill-txt ' + (!enabled ? '' : (active ? 'is-gated' : 'is-open'));
    _setMeterText(gSt, 'gStTxt', gStTxt);
    if(_meterLast.gStCls !== gStCls){ _meterLast.gStCls = gStCls; gSt.className = gStCls; }
  }
  const outFrac = enabled ? Math.max(0, Math.min(1, gateFlashScaleLive)) : 1;
  const outPct = Math.round(outFrac * 100);
  const oFill = $('#gateOutFill');
  if(oFill){
    _setMeterScaleX(oFill, 'oFill', outFrac);
    const oGated = active || outPct < 95;
    if(_meterLast.oGated !== oGated){ _meterLast.oGated = oGated; oFill.classList.toggle('is-gated', oGated); }
  }
  const oLbl = $('#gateOutLbl');
  _setMeterText(oLbl, 'oLbl', !enabled ? '100% · Bypassed' : (active ? `${outPct}% · Breakdown Glow` : `${outPct}% · Full`));

  // Beat Level VU + Live BPM Lockout playhead
  const beatThr = Math.max(0.05, Math.min(1, Number(eqState.beat_threshold ?? 0.5)));
  const bFrac = Math.max(0, Math.min(1, beatPeakLive));
  const bPct = Math.round(bFrac * 100);
  const bThrPct = Math.round(beatThr * 100);
  const isHit = beatPulse > 0.35;
  const bFill = $('#beatPeakFill');
  if(bFill){
    _setMeterScaleX(bFill, 'bFill', bFrac);
    if(_meterLast.bHit !== isHit){ _meterLast.bHit = isHit; bFill.classList.toggle('is-hit', isHit); }
  }
  const bTick = $('#beatThrTick');
  if(bTick && _meterLast.bTick !== bThrPct){ _meterLast.bTick = bThrPct; bTick.style.left = `${bThrPct}%`; }
  _setMeterText($('#beatLevelLbl'), 'bLbl', `${bPct}% · THR ${bThrPct}%`);

  const blPct = Math.max(0, Math.min(85, Math.round(eqState.beat_lockout_pct ?? 65)));
  const curBpm = (typeof bpm === 'number' && bpm >= 30) ? bpm : 120;
  const beatMs = 60000 / curBpm;
  const elapsed = lastBeatPulseAt > 0 ? (now - lastBeatPulseAt) : beatMs * 2;
  const phasePct = Math.max(0, Math.min(100, (elapsed / beatMs) * 100));
  const inLockout = elapsed < beatMs * (blPct / 100);
  const ph = $('#lockoutPlayhead');
  if(ph){
    const visible = lastBeatPulseAt > 0 && elapsed <= beatMs * 1.15;
    const opStr = visible ? '1' : '0';
    if(_meterLast.phOp !== opStr){ _meterLast.phOp = opStr; ph.style.opacity = opStr; }
    if(visible){
      const phLeft = `${phasePct.toFixed(1)}%`;
      if(_meterLast.phLeft !== phLeft){ _meterLast.phLeft = phLeft; ph.style.left = phLeft; }
      if(_meterLast.phLock !== inLockout){
        _meterLast.phLock = inLockout;
        ph.classList.toggle('in-lock', inLockout);
        ph.classList.toggle('in-ready', !inLockout);
      }
    }
  }
  const bSt = $('#beatVuState');
  if(bSt){
    const bStTxt = isHit ? '● HIT' : (inLockout && blPct > 0 ? 'LOCKED' : 'READY');
    const bStCls = isHit ? 'vu-pill-txt is-hit' : (inLockout && blPct > 0 ? 'vu-pill-txt is-gated' : 'vu-pill-txt is-open');
    _setMeterText(bSt, 'bStTxt', bStTxt);
    if(_meterLast.bStCls !== bStCls){ _meterLast.bStCls = bStCls; bSt.className = bStCls; }
  }
  _setMeterText($('#estBpmBadge'), 'estBpm', estBpmLive !== null ? `Est. BPM: ${estBpmLive.toFixed(1)}` : 'Est. BPM: —');
}
(function initVuThresholdDrags(){
  const bindTrack = (trackId, minV, maxV, onVal) => {
    const el = $(trackId);
    if(!el) return;
    let dragging = false;
    const apply = e => {
      const rect = el.getBoundingClientRect();
      if(!rect.width) return;
      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const snapped = Math.round(Math.max(minV, Math.min(maxV, frac)) * 20) / 20;
      onVal(snapped);
    };
    el.addEventListener('pointerdown', e => {
      dragging = true;
      el.setPointerCapture?.(e.pointerId);
      apply(e);
    });
    el.addEventListener('pointermove', e => { if(dragging) apply(e); });
    const stop = () => { dragging = false; };
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
  };
  bindTrack('#gateBassTrack', 0.05, 0.95, v => {
    eqState.beat_gate_threshold = v;
    syncEqUI();
    scheduleEqSave('beat_gate_threshold');
  });
  bindTrack('#beatLevelTrack', 0.05, 1.0, v => {
    eqState.beat_threshold = v;
    syncEqUI();
    scheduleEqSave('beat_threshold');
  });
})();
function syncGateVisuals(){
  const tgt = (eqState.beat_bass_gate === false) ? 'off' : (eqState.beat_gate_target || 'beat_and_bass');
  const dampBass = tgt === 'bass_only' || tgt === 'beat_and_bass';
  const dampBeat = tgt === 'beat_only' || tgt === 'beat_and_bass';
  const enabled = dampBass || dampBeat;
  const active = enabled && bassGateLiveActive;
  const mode = eqState.beat_gate_mode || 'hybrid';
  const gateThr = Number(eqState.beat_gate_threshold ?? 0.35);
  const gateThrPct = Math.round(gateThr * 100);
  const delay = Number(eqState.beat_gate_delay ?? 5.0);
  const dampPct = Math.round((eqState.beat_gate_dampen ?? 0.2) * 100);

  const modeLabels = { hybrid: 'Groove', energy: 'Bass Share', beat_timer: 'Beat Timer' };
  const modeDescs = {
    hybrid: `Stays open while Bass Share ≥ ${gateThrPct}% with rhythmic punch/kicks; closes on breakdowns or flat bass drones and snaps open on drops.`,
    energy: `Purely compares AGC-invariant Bass Share against Gate TRH (${gateThrPct}%) — steady basslines stay open.`,
    beat_timer: 'Closes strictly after Gate Delay seconds without a detected beat.'
  };
  const modeShort = {
    hybrid: `Bass Share ≥ ${gateThrPct}% + punch`,
    energy: `Bass Share ≥ ${gateThrPct}%`,
    beat_timer: 'Requires beats within delay'
  };
  if($('#gateModeDesc')) $('#gateModeDesc').textContent = modeDescs[mode] || modeDescs.hybrid;
  if($('#gfTriggerVal')) $('#gfTriggerVal').textContent = `${modeLabels[mode] || 'Hybrid'} · ${delay.toFixed(1)}s`;
  if($('#gfTriggerSub')) $('#gfTriggerSub').textContent = modeShort[mode] || '';
  $('#gfTrigger')?.classList.toggle('is-off', !enabled);

  const swNode = $('#gfSwitch');
  if(swNode){
    swNode.classList.toggle('is-off', !enabled);
    swNode.classList.toggle('is-active', active);
    swNode.classList.toggle('is-open', enabled && !active);
  }
  if($('#gfSwitchVal')){
    $('#gfSwitchVal').textContent = !enabled ? 'BYPASSED (OFF)' : (active ? `DAMPENING → ${dampPct}%` : 'OPEN (100%)');
  }
  if($('#gfSwitchSub')){
    $('#gfSwitchSub').textContent = !enabled
      ? 'Enable Bass or Beat below'
      : (active ? 'Breakdown detected — bass/beat reduced' : `Drops to ${dampPct}% when closed`);
  }

  const pBass = $('#gfPillBass'), pBeat = $('#gfPillBeat'), pMids = $('#gfPillMids');
  if(pBass){
    pBass.className = 'gn-pill' + (dampBass ? (active ? ' is-damping' : ' on') : '');
    pBass.textContent = dampBass ? (active ? `Bass ${dampPct}%` : 'Bass / Lows') : 'Bass (pass)';
  }
  if(pBeat){
    pBeat.className = 'gn-pill' + (dampBeat ? (active ? ' is-damping' : ' on') : '');
    pBeat.textContent = dampBeat ? (active ? `Beat ${dampPct}%` : 'Beat Power') : 'Beat (pass)';
  }
  if(pMids) pMids.className = 'gn-pill is-pass';

  const blPct = Math.round(eqState.beat_lockout_pct ?? 65);
  const fill = $('#lockoutBarFill');
  if(fill) fill.style.width = `${blPct}%`;
  const lbl = $('#lockoutVizLbl');
  if(lbl){
    const curBpm = (typeof bpm === 'number' && bpm >= 30) ? bpm : 0;
    const ms = curBpm > 0 ? Math.round((60000 / curBpm) * (blPct / 100)) : 0;
    lbl.textContent = blPct === 0
      ? 'Lockout OFF (no cooldown)'
      : `Locked out ${blPct}% of 1 beat${ms ? ` (${ms} ms @ ${Math.round(curBpm)} BPM)` : ''}`;
  }
  updateGateAndBeatMeters(true);
}
function updateBassGateBadge(active){
  bassGateLiveActive = !!active;
  const badge = $('#bassGateActiveBadge');
  const hdrPill = $('#hdrGatePill');
  const hdrTxt = $('#hdrGateTxt');
  const tgt = (eqState.beat_bass_gate === false) ? 'off' : (eqState.beat_gate_target || 'beat_and_bass');
  const enabled = tgt !== 'off';
  const state = !enabled ? 'off' : (active ? 'active' : 'open');
  if(state === lastBassGateState) return;
  lastBassGateState = state;
  if(hdrPill){
    hdrPill.classList.toggle('is-open', state === 'open');
    hdrPill.classList.toggle('is-active', state === 'active');
    hdrPill.classList.toggle('is-off', state === 'off');
  }
  if(hdrTxt){
    hdrTxt.textContent = state === 'off' ? 'GATE OFF' : (state === 'active' ? 'GATE ACTIVE' : 'GATE OPEN');
  }
  if(badge){
    if(state === 'off'){
      badge.textContent = 'GATE OFF';
      badge.style.background = 'rgba(255,255,255,0.06)';
      badge.style.borderColor = 'var(--line)';
      badge.style.color = 'var(--muted)';
    }else if(state === 'active'){
      badge.textContent = 'GATE ACTIVE';
      badge.style.background = 'rgba(245,158,11,0.22)';
      badge.style.borderColor = 'var(--amber)';
      badge.style.color = '#fcd34d';
    }else{
      badge.textContent = 'GATE OPEN';
      badge.style.background = 'rgba(34,197,94,0.14)';
      badge.style.borderColor = 'rgba(34,197,94,0.45)';
      badge.style.color = '#86efac';
    }
  }
  syncGateVisuals();
  scheduleSpectrumDraw();
}
function scheduleMelbanksSave(...keys){
  if(!HOST) return;
  for(const k of keys) dirtyMelbanksKeys.add(k);
  clearTimeout(melbanksSaveTimer);
  melbanksSaveTimer = setTimeout(async () => {
    if(!HOST){ dirtyMelbanksKeys.clear(); return; }
    const patch = {};
    const sendKeys = dirtyMelbanksKeys.size ? [...dirtyMelbanksKeys] : Object.keys(melbanksState);
    for(const k of sendKeys) patch[k] = melbanksState[k];
    try{
      await api('/config', {method:'PUT', body:JSON.stringify({melbanks:patch})});
      for(const k of sendKeys){
        if(melbanksState[k] === patch[k]) dirtyMelbanksKeys.delete(k);
      }
    }catch(e){
      for(const k of sendKeys) dirtyMelbanksKeys.delete(k);
      toast('Melbanks update failed: ' + e.message, true);
    }
  }, 80);
}
$('#onsetMethodSel')?.addEventListener('change', e => { eqState.onset_method = e.target.value; scheduleEqSave('onset_method'); });
$('#onsetLowLatencySel')?.addEventListener('change', e => { eqState.onset_low_latency = e.target.value; syncEqUI(); scheduleEqSave('onset_low_latency'); });
$('#tempoRangeSel')?.addEventListener('change', e => {
  eqState.tempo_range = e.target.value;
  syncEqUI();
  scheduleEqSave('tempo_range');
});
$('#tempoBpmIn')?.addEventListener('change', e => {
  const v = Math.max(50, Math.min(220, Math.round(Number(e.target.value) || 120)));
  eqState.tempo_bpm = v;
  syncEqUI();
  scheduleEqSave('tempo_bpm');
});
$('#tempoMethodSel')?.addEventListener('change', e => {
  eqState.tempo_method = e.target.value;
  syncEqUI();
  scheduleEqSave('tempo_method');
});
$('#beatOscSourceSel')?.addEventListener('change', e => {
  eqState.beat_oscillator_source = e.target.value;
  syncEqUI();
  scheduleEqSave('beat_oscillator_source');
});
$('#beatAdvanceSlider')?.addEventListener('input', e => {
  eqState.beat_advance_ms = Math.max(0, Math.min(200, Math.round(Number(e.target.value) || 0)));
  syncEqUI();
  scheduleEqSave('beat_advance_ms');
});
$('#beatAdvanceSlider')?.addEventListener('dblclick', () => {
  eqState.beat_advance_ms = 0;
  syncEqUI();
  scheduleEqSave('beat_advance_ms');
});
document.querySelectorAll('.input-profile-btn').forEach(btn => btn.addEventListener('click', () => {
  const prof = btn.dataset.profile === 'mic' ? 'mic' : 'booth';
  if(prof === 'mic'){
    melbanksState.normalization = 'pcen';
    const disabledAg = !!eqState.autogain;
    if(disabledAg){
      eqState.autogain = false;
      scheduleEqSave('autogain');
    }
    syncEqUI();
    scheduleMelbanksSave('normalization');
    toast(disabledAg
      ? 'Input Profile → Room Mic (PCEN enabled, Autogain disabled)'
      : 'Input Profile → Room Mic (PCEN per-band normalization)');
  }else{
    melbanksState.normalization = 'gain';
    syncEqUI();
    scheduleMelbanksSave('normalization');
    toast('Input Profile → Booth / Line-In (shared Gain mode)');
  }
}));
$('#pcenTauSlider')?.addEventListener('input', e => {
  melbanksState.pcen_time_constant = Number(e.target.value) || 0.4;
  syncEqUI();
  scheduleMelbanksSave('pcen_time_constant');
});
function applyAudioTuningToEqUI(tuning){
  if(!tuning || typeof tuning !== 'object') return;
  let changed = false;
  for(const k of ['tempo_range', 'tempo_bpm', 'onset_method', 'beat_min_freq', 'beat_max_freq']){
    if(k in tuning && eqState[k] !== tuning[k]){
      eqState[k] = tuning[k];
      dirtyEqKeys.delete(k);
      changed = true;
    }
  }
  if(changed) syncEqUI();
}
window.applyAudioTuningToEqUI = applyAudioTuningToEqUI;
$('#pitchMethodSel')?.addEventListener('change', e => { eqState.pitch_method = e.target.value; scheduleEqSave('pitch_method'); });
$('#pitchTolSlider')?.addEventListener('input', e => { eqState.pitch_tolerance = Number(e.target.value); syncEqUI(); scheduleEqSave('pitch_tolerance'); });
$('#peakIsolSlider')?.addEventListener('input', e => { melbanksState.peak_isolation = Number(e.target.value); syncEqUI(); scheduleMelbanksSave('peak_isolation'); });
$('#melCoeffSel')?.addEventListener('change', e => {
  melbanksState.coeffs_type = e.target.value;
  specPeaks = [];
  specFreqs = null;
  specGeomKey = '';
  syncEqUI();
  scheduleMelbanksSave('coeffs_type');
});
$('#melSamplesSel')?.addEventListener('change', e => {
  melbanksState.samples = Number(e.target.value) || 24;
  specPeaks = [];
  specFreqs = null;
  specGeomKey = '';
  syncEqUI();
  scheduleMelbanksSave('samples');
});
$('#audioFftSizeSel')?.addEventListener('change', e => {
  const nextFft = Number(e.target.value) || 2048;
  eqState.fft_size = nextFft;
  specPeaks = [];
  specFreqs = null;
  specGeomKey = '';
  syncEqUI();
  scheduleEqSave('fft_size');
  toast(`FFT size → ${nextFft} (${nextFft <= 1024 ? 'faster bands, ~17 ms less latency' : 'sharper sub-bass'})`);
});
$('#bandPowerModeSel')?.addEventListener('change', e => {
  const mode = e.target.value || 'mean';
  eqState.band_power_mode = mode;
  syncEqUI();
  scheduleEqSave('band_power_mode');
  const desc = mode === 'punch' ? '50% RMS + 50% peak' : (mode === 'rms' ? 'balanced RMS' : 'smooth mean');
  toast(`Band power → ${mode.toUpperCase()} (${desc})`);
});
$('#audioDelaySlider')?.addEventListener('input', e => { eqState.delay_ms = Number(e.target.value); syncEqUI(); scheduleEqSave('delay_ms'); });

document.querySelectorAll('.eq-slider').forEach(sl=>{
  sl.addEventListener('input', ()=>{
    const band = sl.dataset.band;
    eqState[band] = parseFloat(sl.value);
    const changed = [band];
    if(!eqState.eq_enabled){ eqState.eq_enabled = true; changed.push('eq_enabled'); }
    syncEqUI();
    scheduleEqSave(...changed);
  });
  sl.addEventListener('dblclick', ()=>{
    const band = sl.dataset.band;
    eqState[band] = 0;
    syncEqUI();
    scheduleEqSave(band);
  });
});

document.querySelectorAll('.eq-pre').forEach(btn=>{
  btn.addEventListener('click', ()=>{
    const p = EQ_PRESETS[btn.dataset.pre];
    if(!p) return;
    Object.assign(eqState, p);
    const changed = Object.keys(p);
    if(btn.dataset.pre !== 'flat'){ eqState.eq_enabled = true; changed.push('eq_enabled'); }
    syncEqUI();
    scheduleEqSave(...changed);
  });
});

$('#specPeakBtn').addEventListener('click', ()=>{
  specPeakHold = !specPeakHold;
  $('#specPeakBtn').classList.toggle('on', specPeakHold);
  if(!specPeakHold) specPeaks = [];
  scheduleSpectrumDraw();
});

$('#specResetPeaks').addEventListener('click', ()=>{
  specPeaks = [];
  scheduleSpectrumDraw();
});

$('#specResetZones')?.addEventListener('click', ()=>{
  melbanksState.min_frequency = 20;
  melbanksState.max_frequencies = [...DEFAULT_BAND_MAX_FREQS];
  eqState.beat_min_freq = 20;
  eqState.beat_max_freq = 100;
  scheduleSpectrumDraw();
  scheduleMelbanksSave('min_frequency', 'max_frequencies');
  scheduleEqSave('beat_min_freq', 'beat_max_freq');
  toast('Frequency zones reset (Bass / Low-Mid / High-Mid / High)');
});

let beatZoneAvg = 0, beatPulse = 0, lastBeatPulseAt = 0;
let lastAgcDomAt = 0, lastSpecMetaAt = 0, lastAgcText = '', lastSpecMetaText = '';
function updateAgcReadout(telemetry){
  const el = $('#agcReadout');
  if(!el || !telemetry || typeof telemetry !== 'object') return;
  const now = performance.now();
  if(now - lastAgcDomAt < 100) return;
  lastAgcDomAt = now;
  const parts = [];
  if(typeof telemetry.agcGain === 'number') parts.push(`AGC ${telemetry.agcGain.toFixed(2)}x`);
  else parts.push(eqState.autogain ? 'AGC 1.00x' : 'AGC off');
  if(typeof telemetry.melGain === 'number') parts.push(`Mel ${telemetry.melGain.toFixed(2)}`);
  if(typeof telemetry.audioVol === 'number') parts.push(`Vol ${telemetry.audioVol.toFixed(2)}`);
  const isHeld = telemetry.energyState === 'breakdown' && !!eqState.autogain;
  let txt = parts.join(' · ');
  if(isHeld) txt += ' · HOLD';
  if(txt !== lastAgcText){
    lastAgcText = txt;
    el.textContent = txt;
  }
  const gated = typeof telemetry.audioVol === 'number' && telemetry.audioVol <= (eqState.min_volume ?? 0.2);
  el.classList.toggle('gated', gated);
  el.classList.toggle('held', isHeld);
  el.classList.toggle('active', !gated && !!eqState.autogain && !isHeld);
}
function updateSpectrumData(mel, freqs, telemetry){
  updateAgcReadout(telemetry);
  if(telemetry && typeof telemetry.bassShare === 'number' && Number.isFinite(telemetry.bassShare)){
    bassShareLive = Math.max(0, Math.min(1, telemetry.bassShare));
  }
  if(telemetry && typeof telemetry.bassPunch === 'number' && Number.isFinite(telemetry.bassPunch)){
    bassPunchLive = Math.max(0, Math.min(1, telemetry.bassPunch));
  }
  if(telemetry && typeof telemetry.gateFlashScale === 'number' && Number.isFinite(telemetry.gateFlashScale)){
    gateFlashScaleLive = Math.max(0, Math.min(1, telemetry.gateFlashScale));
  }
  if(telemetry && typeof telemetry.detBpm === 'number' && Number.isFinite(telemetry.detBpm) && telemetry.detBpm >= 30 && telemetry.detBpm <= 300){
    estBpmLive = telemetry.detBpm;
  }
  specMel = mel;
  specFreqs = (freqs && freqs.length === mel.length) ? freqs : null;
  const hasValidFreqs = Boolean(specFreqs && specFreqs.length === mel.length);
  if(specPeaks.length !== mel.length) specPeaks = new Array(mel.length).fill(0);
  for(let i=0; i<mel.length; i++){
    const norm = Math.min(1, Math.max(0, mel[i]));
    specPeaks[i] = Math.max(specPeaks[i] * 0.985, norm);
  }
  const bMin = eqState.beat_min_freq || 20, bMax = eqState.beat_max_freq || 100;
  let bSum = 0, bCnt = 0, bRawPeak = 0;
  for(let i=0; i<mel.length; i++){
    const f = (hasValidFreqs && specFreqs[i]) ? specFreqs[i] : 20 * Math.pow(800, i / Math.max(1, mel.length - 1));
    if(f >= bMin && f <= bMax){
      const rawV = Math.min(1, Math.max(0, mel[i]));
      bSum += rawV;
      if(rawV > bRawPeak) bRawPeak = rawV;
      bCnt++;
    }
  }
  const bEnergy = bCnt ? (bSum / bCnt) : 0;
  beatPeakLive = Math.max(bRawPeak, beatPeakLive * 0.82);
  const beatThr = Math.max(0.05, Math.min(1, eqState.beat_threshold ?? 0.5));
  const now = performance.now();
  const curBpm = (typeof bpm === 'number' && bpm >= 30) ? bpm : 120;
  const blPct = Math.max(0, Math.min(85, Number(eqState.beat_lockout_pct ?? 65)));
  const minLockMs = Math.max(100, (60000 / curBpm) * (blPct / 100));
  if(bRawPeak >= beatThr && bEnergy > beatZoneAvg * 1.45 && (now - lastBeatPulseAt > minLockMs)){
    beatPulse = 1.0;
    lastBeatPulseAt = now;
  }else{
    beatPulse = Math.max(0, beatPulse * 0.86);
  }
  beatZoneAvg = beatZoneAvg * 0.85 + bEnergy * 0.15;
  scheduleHeaderSpectrumDraw();
  const eqPane = $('#pane-eq');
  if(eqPane && !eqPane.hidden){
    updateGateAndBeatMeters(false);
    if(now - lastSpecMetaAt >= 100){
      lastSpecMetaAt = now;
      const meta = $('#specMeta');
      if(meta){
        let maxIdx = 0;
        for(let i=1; i<mel.length; i++) if(mel[i] > mel[maxIdx]) maxIdx = i;
        const peakHz = (hasValidFreqs && specFreqs[maxIdx]) ? Math.round(specFreqs[maxIdx]) + ' Hz' : `bin ${maxIdx}`;
        const mTxt = `${mel.length} bins · peak ${peakHz} · energy ${Math.round(energy*100)}%`;
        if(mTxt !== lastSpecMetaText){
          lastSpecMetaText = mTxt;
          meta.textContent = mTxt;
        }
      }
    }
    scheduleSpectrumDraw();
  }
}

let hdrSpecRaf = 0, hdrSpecGradW = 0, hdrSpecFillGrad = null, hdrSpecStrokeGrad = null;
let hdrCssW = 0, hdrCssH = 0, specCssW = 0, specCssH = 0;
let specBarGradH = 0, specBarGrad = null;
let specGeomKey = '', specGeom = null;
let specEqKey = '', specEqPts = null;

function invalidateSpectrumSize(){
  specCssW = 0;
  specCssH = 0;
  hdrCssW = 0;
  hdrCssH = 0;
  specGeomKey = '';
  specEqKey = '';
}

if(typeof ResizeObserver === 'function'){
  const ro = new ResizeObserver(entries => {
    for(const entry of entries){
      const cr = entry.contentRect;
      if(entry.target.id === 'hdrSpecCanvas'){
        hdrCssW = cr.width;
        hdrCssH = cr.height;
      }else if(entry.target.id === 'specCanvas'){
        specCssW = cr.width;
        specCssH = cr.height;
        specGeomKey = '';
        specEqKey = '';
      }
    }
  });
  const hc = $('#hdrSpecCanvas');
  const sc = $('#specCanvas');
  if(hc) ro.observe(hc);
  if(sc) ro.observe(sc);
}

let _lastHdrSpecDraw = 0;
let _hdrSpecThrottleT = 0;
function scheduleHeaderSpectrumDraw(){
  if(hdrSpecRaf || document.hidden) return;
  const minInterval = typeof getUiFrameMinIntervalMs === 'function' ? getUiFrameMinIntervalMs() : ((window.innerWidth <= 680) ? 50 : 28);
  if(minInterval > 0){
    const elapsed = performance.now() - _lastHdrSpecDraw;
    if(elapsed < minInterval){
      if(!_hdrSpecThrottleT){
        _hdrSpecThrottleT = setTimeout(()=>{
          _hdrSpecThrottleT = 0;
          scheduleHeaderSpectrumDraw();
        }, Math.max(4, minInterval - elapsed));
      }
      return;
    }
  }
  hdrSpecRaf = requestAnimationFrame(()=>{
    hdrSpecRaf = 0;
    _lastHdrSpecDraw = performance.now();
    drawHeaderSpectrum();
  });
}
let _hdrSpecVals = new Float32Array(72);
function drawHeaderSpectrum(){
  const canvas = $('#hdrSpecCanvas');
  if(!canvas || document.hidden) return;
  const dpr = (window.innerWidth <= 680) ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  if(!hdrCssW || !hdrCssH){
    hdrCssW = canvas.clientWidth || 320;
    hdrCssH = canvas.clientHeight || 40;
  }
  const cw = hdrCssW;
  const ch = hdrCssH;
  const tw = Math.round(cw * dpr), th = Math.round(ch * dpr);
  if(canvas.width !== tw || canvas.height !== th){ canvas.width = tw; canvas.height = th; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  if(!specMel || !specMel.length) return;
  const pts = Math.max(36, Math.min(72, Math.floor(cw / 6)));
  if(_hdrSpecVals.length < pts) _hdrSpecVals = new Float32Array(pts);
  const vals = _hdrSpecVals;
  for(let i = 0; i < pts; i++){
    const idx = Math.min(specMel.length - 1, Math.floor((i / (pts - 1)) * (specMel.length - 1)));
    vals[i] = Math.min(1, Math.max(0, specMel[idx]));
  }
  const baseY = ch - 2;
  const maxH = ch - 5;
  if(hdrSpecGradW !== cw || !hdrSpecFillGrad){
    hdrSpecGradW = cw;
    hdrSpecFillGrad = ctx.createLinearGradient(0, 0, cw, 0);
    hdrSpecFillGrad.addColorStop(0, 'rgba(69, 212, 131, 0.36)');
    hdrSpecFillGrad.addColorStop(0.5, 'rgba(240, 163, 54, 0.40)');
    hdrSpecFillGrad.addColorStop(1, 'rgba(130, 170, 255, 0.36)');
    hdrSpecStrokeGrad = ctx.createLinearGradient(0, 0, cw, 0);
    hdrSpecStrokeGrad.addColorStop(0, '#45d483');
    hdrSpecStrokeGrad.addColorStop(0.5, '#f0a336');
    hdrSpecStrokeGrad.addColorStop(1, '#82aaff');
  }
  ctx.fillStyle = hdrSpecFillGrad;
  ctx.beginPath();
  ctx.moveTo(0, baseY);
  for(let i = 0; i < pts; i++){
    const x = (i / (pts - 1)) * cw;
    const y = baseY - vals[i] * maxH;
    if(i === 0) ctx.lineTo(x, y);
    else{
      const px = ((i - 1) / (pts - 1)) * cw;
      const py = baseY - vals[i - 1] * maxH;
      ctx.quadraticCurveTo(px, py, (px + x) * 0.5, (py + y) * 0.5);
    }
  }
  ctx.lineTo(cw, baseY - vals[pts - 1] * maxH);
  ctx.lineTo(cw, baseY);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = hdrSpecStrokeGrad;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  for(let i = 0; i < pts; i++){
    const x = (i / (pts - 1)) * cw;
    const y = baseY - vals[i] * maxH;
    if(i === 0) ctx.moveTo(x, y);
    else{
      const px = ((i - 1) / (pts - 1)) * cw;
      const py = baseY - vals[i - 1] * maxH;
      ctx.quadraticCurveTo(px, py, (px + x) * 0.5, (py + y) * 0.5);
    }
  }
  ctx.lineTo(cw, baseY - vals[pts - 1] * maxH);
  ctx.stroke();
}
$('#hdrSpecCanvas')?.addEventListener('click', ()=>{
  const eqTab = document.querySelector('#tabs button[data-t="eq"]');
  if(eqTab) eqTab.click();
});

let _lastSpecDrawAt = 0;
let _specThrottleT = 0;
let _fallbackBinFreqsKey = '';
let _fallbackBinFreqs = null;
let _specBgCanvas = null;
let _specBgCtx = null;
let _specBgKey = '';
function scheduleSpectrumDraw(){
  if(specRaf || document.hidden) return;
  const minInterval = typeof getUiFrameMinIntervalMs === 'function' ? getUiFrameMinIntervalMs() : ((window.innerWidth <= 680) ? 50 : 28);
  if(minInterval > 0){
    const elapsed = performance.now() - _lastSpecDrawAt;
    if(elapsed < minInterval){
      if(!_specThrottleT){
        _specThrottleT = setTimeout(()=>{
          _specThrottleT = 0;
          scheduleSpectrumDraw();
        }, Math.max(4, minInterval - elapsed));
      }
      return;
    }
  }
  specRaf = requestAnimationFrame(()=>{
    specRaf = 0;
    _lastSpecDrawAt = performance.now();
    drawSpectrum();
  });
}

let dragZoneIdx = -1; // -1=none, 0=beatMin, 1=beatMax, 2=bassMin, 3=bassMax, 4=lowMidMax, 5=highMidMax, 6=highMax
let hoverZoneIdx = -1;
(function initSpectrumDrag(){
  const canvas = $('#specCanvas');
  if(!canvas) return;
  const getRange = () => {
    const rect = canvas.getBoundingClientRect();
    const validFreqs = specFreqs && specFreqs.length === specMel.length && specFreqs.length > 1;
    const minHz = 20;
    const maxHz = validFreqs ? Math.max(15000, specFreqs[specFreqs.length-1]) : 16000;
    const padL = 8, padR = 8, plotW = Math.max(10, rect.width - padL - padR);
    const logMin = Math.log2(minHz), logMax = Math.log2(maxHz);
    return {
      rect, minHz, maxHz, padL, plotW, logMin, logMax,
      xForHz: hz => padL + ((Math.log2(Math.min(maxHz, Math.max(minHz, hz))) - logMin) / (logMax - logMin)) * plotW,
      hzForX: x => Math.round(Math.pow(2, logMin + Math.max(0, Math.min(1, (x - padL) / plotW)) * (logMax - logMin))),
    };
  };
  const getHandles = () => {
    const freqs = normalizeBandMaxFreqs(melbanksState.max_frequencies);
    return [eqState.beat_min_freq || 20, eqState.beat_max_freq || 100, melbanksState.min_frequency || 20, freqs[0], freqs[1], freqs[2], freqs[3]];
  };
  const pickHandle = (r, lx, ly, maxDist) => {
    const handles = getHandles();
    const plotBottom = r.rect.height - 42;
    const inBobStrip = ly >= plotBottom - 4;
    const inGraph = ly >= 18 && ly < plotBottom - 4;
    if(!inBobStrip && !inGraph) return -1;
    let best = -1, bestDist = Infinity;
    handles.forEach((hz, idx) => {
      const isBeat = idx <= 1;
      if(inBobStrip && isBeat) return;
      if(inGraph && !isBeat) return;
      const dx = Math.abs(lx - r.xForHz(hz));
      if(dx < maxDist && dx < bestDist){ bestDist = dx; best = idx; }
    });
    return best;
  };
  canvas.addEventListener('pointerdown', e => {
    const r = getRange();
    const lx = e.clientX - r.rect.left, ly = e.clientY - r.rect.top;
    const best = pickHandle(r, lx, ly, 14);
    if(best >= 0){
      dragZoneIdx = best;
      hoverZoneIdx = best;
      canvas.setPointerCapture?.(e.pointerId);
      scheduleSpectrumDraw();
    }
  });
  canvas.addEventListener('pointermove', e => {
    const r = getRange();
    const lx = e.clientX - r.rect.left, ly = e.clientY - r.rect.top;
    if(dragZoneIdx < 0){
      const near = pickHandle(r, lx, ly, 12);
      canvas.style.cursor = near >= 0 ? 'ew-resize' : 'default';
      if(near !== hoverZoneIdx){ hoverZoneIdx = near; scheduleSpectrumDraw(); }
      return;
    }
    let hz = Math.max(20, Math.min(15000, r.hzForX(lx)));
    if(dragZoneIdx === 0){
      eqState.beat_min_freq = Math.max(20, Math.min(5000, hz, (eqState.beat_max_freq || 100) - 10));
      scheduleSpectrumDraw();
      scheduleEqSave('beat_min_freq');
    }else if(dragZoneIdx === 1){
      eqState.beat_max_freq = Math.max(30, (eqState.beat_min_freq || 20) + 10, Math.min(hz, 10000));
      scheduleSpectrumDraw();
      scheduleEqSave('beat_max_freq');
    }else{
      const nextMax = normalizeBandMaxFreqs(melbanksState.max_frequencies);
      const minFreq = melbanksState.min_frequency || 20;
      if(dragZoneIdx === 2){
        melbanksState.min_frequency = Math.min(hz, nextMax[0] - 20);
        melbanksState.max_frequencies = nextMax;
        scheduleSpectrumDraw();
        scheduleMelbanksSave('min_frequency');
      }else if(dragZoneIdx === 3){
        nextMax[0] = Math.max(minFreq + 20, Math.min(hz, nextMax[1] - 40));
        melbanksState.max_frequencies = nextMax;
        scheduleSpectrumDraw();
        scheduleMelbanksSave('max_frequencies');
      }else if(dragZoneIdx === 4){
        nextMax[1] = Math.max(nextMax[0] + 40, Math.min(hz, nextMax[2] - 80));
        melbanksState.max_frequencies = nextMax;
        scheduleSpectrumDraw();
        scheduleMelbanksSave('max_frequencies');
      }else if(dragZoneIdx === 5){
        nextMax[2] = Math.max(nextMax[1] + 80, Math.min(hz, nextMax[3] - 200));
        melbanksState.max_frequencies = nextMax;
        scheduleSpectrumDraw();
        scheduleMelbanksSave('max_frequencies');
      }else if(dragZoneIdx === 6){
        nextMax[3] = Math.max(6000, nextMax[2] + 200, hz);
        melbanksState.max_frequencies = nextMax;
        scheduleSpectrumDraw();
        scheduleMelbanksSave('max_frequencies');
      }
    }
  });
  const endDrag = () => { if(dragZoneIdx >= 0){ dragZoneIdx = -1; scheduleSpectrumDraw(); } };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => { if(hoverZoneIdx >= 0){ hoverZoneIdx = -1; scheduleSpectrumDraw(); } });
})();

function eqGainAtFreq(hz){
  const logF = Math.log2(Math.max(20, hz));
  const pts = EQ_BANDS.map(b=>({x:Math.log2(b.freq), y:Number(eqState[b.key]||0)}));
  if(logF <= pts[0].x) return pts[0].y;
  if(logF >= pts[pts.length-1].x) return pts[pts.length-1].y;
  for(let i=0; i<pts.length-1; i++){
    if(logF >= pts[i].x && logF <= pts[i+1].x){
      const t = (logF - pts[i].x) / (pts[i+1].x - pts[i].x);
      return pts[i].y + t * (pts[i+1].y - pts[i].y);
    }
  }
  return 0;
}

function drawSpectrum(){
  const canvas = $('#specCanvas');
  if(!canvas) return;
  const dpr = (window.innerWidth <= 680) ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  if(!specCssW || !specCssH){
    const rect = canvas.getBoundingClientRect();
    specCssW = rect.width;
    specCssH = rect.height;
  }
  if(!specCssW || !specCssH) return;
  const W = specCssW, H = specCssH;
  const w = Math.round(W * dpr);
  const h = Math.round(H * dpr);
  if(canvas.width !== w || canvas.height !== h){ canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  const padL = 8, padR = 8, padT = 24, padB = 42;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  ctx.clearRect(0, 0, W, H);

  const validFreqs = specFreqs && specFreqs.length === specMel.length && specFreqs.length > 1;
  const minHz = 20;
  const maxHz = validFreqs ? Math.max(15000, specFreqs[specFreqs.length-1]) : 16000;
  const logMin = Math.log2(minHz), logMax = Math.log2(maxHz);
  const xForHz = hz => padL + ((Math.log2(Math.min(maxHz, Math.max(minHz, hz))) - logMin) / (logMax - logMin)) * plotW;

  // Detection band overlays (Bass, Low-Mid, High-Mid, High melbanks + Beat zone)
  const minFreq = melbanksState.min_frequency || 20;
  const [bassMax, lowMidMax, highMidMax, highMax] = normalizeBandMaxFreqs(melbanksState.max_frequencies);
  const beatMin = eqState.beat_min_freq || 20;
  const beatMax = eqState.beat_max_freq || 100;
  const beatAlpha = (0.12 + beatPulse * 0.24).toFixed(3);
  const bandZones = [
    { label: 'BASS',   lo: minFreq,    hi: bassMax,    fill: 'rgba(240,163,54,0.10)',  stroke: 'rgba(240,163,54,0.70)',  text: '#fcd34d', leftHandleIdx: 2, rightHandleIdx: 3, track: 'below' },
    { label: 'LO-MID', lo: bassMax,    hi: lowMidMax,  fill: 'rgba(69,212,131,0.08)',  stroke: 'rgba(69,212,131,0.70)',  text: '#6ee7b7', rightHandleIdx: 4, track: 'below' },
    { label: 'HI-MID', lo: lowMidMax,  hi: highMidMax, fill: 'rgba(167,139,250,0.08)', stroke: 'rgba(167,139,250,0.72)', text: '#c4b5fd', rightHandleIdx: 5, track: 'below' },
    { label: 'HIGH',   lo: highMidMax, hi: highMax,    fill: 'rgba(56,189,248,0.08)',  stroke: 'rgba(56,189,248,0.70)',  text: '#7dd3fc', rightHandleIdx: 6, track: 'below' },
    { label: 'BEAT',   lo: beatMin,    hi: beatMax,    fill: `rgba(244,63,94,${beatAlpha})`, stroke: 'rgba(244,63,94,0.80)', text: '#fda4af', leftHandleIdx: 0, rightHandleIdx: 1, track: 'bottom', isBeat: true },
  ];

  // Cache static background layer (grid, zone tints, dashed handles, outlined Hz labels, tooltip, EQ curve)
  // onto an offscreen canvas so 60 FPS live redraws only blit + draw bars + 5 tiny % labels.
  const activeIdx = dragZoneIdx >= 0 ? dragZoneIdx : hoverZoneIdx;
  const bgKey = `${w}:${h}:${dpr}:${minHz}:${maxHz}:${minFreq}:${bassMax}:${lowMidMax}:${highMidMax}:${highMax}:${beatMin}:${beatMax}:${dragZoneIdx}:${hoverZoneIdx}:${eqState.eq_enabled?1:0}:${eqState.eq_low}:${eqState.eq_low_mid}:${eqState.eq_mid}:${eqState.eq_high_mid}:${eqState.eq_high}`;
  if(!_specBgCanvas){
    _specBgCanvas = document.createElement('canvas');
    _specBgCtx = _specBgCanvas.getContext('2d');
  }
  if(_specBgCtx && _specBgKey !== bgKey){
    _specBgKey = bgKey;
    if(_specBgCanvas.width !== w || _specBgCanvas.height !== h){
      _specBgCanvas.width = w;
      _specBgCanvas.height = h;
    }
    const bctx = _specBgCtx;
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bctx.clearRect(0, 0, W, H);

    const drawHandleStatic = (hz, hIdx, stroke, text, track) => {
      const hx = xForHz(hz);
      const active = dragZoneIdx === hIdx || hoverZoneIdx === hIdx;
      const isBelow = track === 'below';
      const isBottom = track === 'bottom';
      const dotY = isBelow ? (padT + plotH + 7) : (isBottom ? (padT + plotH - 4) : (padT + 4));
      const lblY = isBelow ? (padT + plotH + 23) : (isBottom ? (padT + plotH - 16) : (padT + 16));
      bctx.save();
      bctx.setLineDash([4, 3]);
      bctx.strokeStyle = active ? '#ffffff' : stroke;
      bctx.lineWidth = active ? 2.2 : 1.5;
      bctx.beginPath(); bctx.moveTo(hx, padT - 2); bctx.lineTo(hx, padT + plotH + 2); bctx.stroke();
      bctx.setLineDash([]);
      bctx.fillStyle = active ? '#ffffff' : text;
      bctx.strokeStyle = 'rgba(10,12,18,0.9)';
      bctx.lineWidth = 1.6;
      bctx.beginPath(); bctx.arc(hx, dotY, active ? 7.5 : 6, 0, Math.PI * 2); bctx.fill(); bctx.stroke();
      bctx.font = 'bold 11px ui-monospace,monospace';
      bctx.textAlign = 'center';
      const lblX = Math.min(W - 28, Math.max(28, hx));
      bctx.lineWidth = 3;
      bctx.strokeStyle = 'rgba(10,12,18,0.88)';
      bctx.strokeText(`${Math.round(hz)}Hz`, lblX, lblY);
      bctx.fillText(`${Math.round(hz)}Hz`, lblX, lblY);
      bctx.restore();
    };

    for(let zi = 0; zi < bandZones.length; zi++){
      const bz = bandZones[zi];
      if(bz.hi <= minHz || bz.lo >= maxHz) continue;
      if(!bz.isBeat){
        const x0 = xForHz(Math.max(minHz, bz.lo));
        const x1 = xForHz(Math.min(maxHz, bz.hi));
        if(x1 - x0 > 4){
          bctx.fillStyle = bz.fill;
          bctx.fillRect(x0, padT, x1 - x0, plotH);
        }
      }
      if(bz.leftHandleIdx !== undefined) drawHandleStatic(bz.lo, bz.leftHandleIdx, bz.stroke, bz.text, bz.track);
      if(bz.rightHandleIdx !== undefined) drawHandleStatic(bz.hi, bz.rightHandleIdx, bz.stroke, bz.text, bz.track);
    }

    if(activeIdx >= 0){
      const hNames = ['BEAT Min', 'BEAT Max', 'BASS Min', 'BASS Max', 'LO-MID Max', 'HI-MID Max', 'HIGH Max'];
      const hVals = [beatMin, beatMax, minFreq, bassMax, lowMidMax, highMidMax, highMax];
      const hColors = ['#fda4af', '#fda4af', '#fcd34d', '#fcd34d', '#34d399', '#a78bfa', '#7dd3fc'];
      const hz = Math.round(hVals[activeIdx] || 0);
      const txt = `${hNames[activeIdx]} · ${hz} Hz`;
      const hx = xForHz(hz);
      bctx.save();
      bctx.font = 'bold 11px ui-monospace,monospace';
      const tw = bctx.measureText(txt).width + 16;
      const tx = Math.min(W - tw - 6, Math.max(6, hx - tw * 0.5));
      const ty = activeIdx <= 1 ? (padT + plotH - 42) : (padT + plotH - 26);
      bctx.fillStyle = 'rgba(15,23,42,0.94)';
      bctx.strokeStyle = hColors[activeIdx];
      bctx.lineWidth = 1.2;
      bctx.beginPath();
      bctx.roundRect ? bctx.roundRect(tx, ty, tw, 20, 5) : bctx.rect(tx, ty, tw, 20);
      bctx.fill(); bctx.stroke();
      bctx.fillStyle = hColors[activeIdx];
      bctx.textAlign = 'center';
      bctx.fillText(txt, tx + tw * 0.5, ty + 14);
      bctx.restore();
    }

    // Horizontal intensity grid
    bctx.strokeStyle = 'rgba(255,255,255,0.06)';
    bctx.lineWidth = 1;
    for(let i=1; i<=4; i++){
      const y = padT + plotH * (1 - i/4);
      bctx.beginPath(); bctx.moveTo(padL, y); bctx.lineTo(W - padR, y); bctx.stroke();
    }

    // Vertical log-frequency grid at EQ band centers
    bctx.font = '11px system-ui,sans-serif';
    bctx.textAlign = 'center';
    EQ_BANDS.forEach(b=>{
      if(b.freq < minHz || b.freq > maxHz) return;
      const x = xForHz(b.freq);
      bctx.strokeStyle = 'rgba(255,255,255,0.08)';
      bctx.beginPath(); bctx.moveTo(x, padT); bctx.lineTo(x, padT + plotH); bctx.stroke();
      bctx.fillStyle = '#8b8e94';
      bctx.fillText(b.label, x, H - 6);
    });

    // EQ response curve overlay (-24 dB .. +24 dB mapped around plot mid)
    const midY = padT + plotH * 0.5;
    const steps = 64;
    const eqKey = `${W}:${H}:${minHz}:${maxHz}:${eqState.eq_low}:${eqState.eq_low_mid}:${eqState.eq_mid}:${eqState.eq_high_mid}:${eqState.eq_high}`;
    if(specEqKey !== eqKey || !specEqPts){
      specEqKey = eqKey;
      specEqPts = new Float32Array((steps + 1) * 2);
      for(let s=0; s<=steps; s++){
        const frac = s / steps;
        const hz = Math.pow(2, logMin + frac * (logMax - logMin));
        const db = eqGainAtFreq(hz);
        specEqPts[s * 2] = padL + frac * plotW;
        specEqPts[s * 2 + 1] = midY - (db / 24) * (plotH * 0.45);
      }
    }
    bctx.save();
    bctx.beginPath();
    for(let s=0; s<=steps; s++){
      const x = specEqPts[s * 2];
      const y = specEqPts[s * 2 + 1];
      if(s === 0) bctx.moveTo(x, y); else bctx.lineTo(x, y);
    }
    bctx.strokeStyle = eqState.eq_enabled ? '#3ecf8e' : 'rgba(139,142,148,0.45)';
    bctx.lineWidth = eqState.eq_enabled ? 2 : 1.25;
    if(!eqState.eq_enabled) bctx.setLineDash([4, 4]);
    bctx.stroke();
    bctx.restore();
  }

  // 1) Blit cached static background
  if(_specBgCanvas) ctx.drawImage(_specBgCanvas, 0, 0, W, H);

  // 2) Dynamic BEAT zone fill + pulse border
  const beatZone = bandZones[4];
  if(beatZone && beatZone.hi > minHz && beatZone.lo < maxHz){
    const bx0 = xForHz(Math.max(minHz, beatZone.lo));
    const bx1 = xForHz(Math.min(maxHz, beatZone.hi));
    const bzw = bx1 - bx0;
    if(bzw > 4){
      ctx.fillStyle = beatZone.fill;
      ctx.fillRect(bx0, padT, bzw, plotH);
      if(beatPulse > 0.15){
        ctx.strokeStyle = `rgba(244,63,94,${(beatPulse * 0.9).toFixed(2)})`;
        ctx.lineWidth = 2;
        ctx.strokeRect(bx0 + 0.5, padT + 0.5, Math.max(1, bzw - 1), plotH - 1);
      }
    }
  }

  // 3) Dynamic band percentage labels
  const n = specMel.length;
  const hasFreqs = Boolean(specFreqs && specFreqs.length === n);
  let binFreqs = hasFreqs ? specFreqs : null;
  if(!binFreqs && n > 0){
    const fk = `${n}:${minHz}:${maxHz}`;
    if(_fallbackBinFreqsKey !== fk){
      _fallbackBinFreqsKey = fk;
      _fallbackBinFreqs = new Float32Array(n);
      const ratio = maxHz / minHz;
      const denom = Math.max(1, n - 1);
      for(let i = 0; i < n; i++) _fallbackBinFreqs[i] = minHz * Math.pow(ratio, i / denom);
    }
    binFreqs = _fallbackBinFreqs;
  }
  const bandLvl = (lo, hi) => {
    if(!n || !binFreqs) return 0;
    let sum = 0, cnt = 0;
    for(let i=0; i<n; i++){
      const f = binFreqs[i];
      if(f >= lo && f <= hi){ sum += Math.min(1, Math.max(0, specMel[i])); cnt++; }
    }
    return cnt ? Math.round((sum / cnt) * 100) : 0;
  };
  ctx.font = 'bold 12px system-ui,sans-serif';
  ctx.textAlign = 'center';
  for(let zi = 0; zi < bandZones.length; zi++){
    const bz = bandZones[zi];
    if(bz.hi <= minHz || bz.lo >= maxHz) continue;
    const x0 = xForHz(Math.max(minHz, bz.lo));
    const x1 = xForHz(Math.min(maxHz, bz.hi));
    const zw = x1 - x0;
    if(zw <= 4) continue;
    const pct = bandLvl(bz.lo, bz.hi);
    const pulseDot = (bz.isBeat && beatPulse > 0.25) ? ' ●' : '';
    ctx.fillStyle = bz.text;
    const labelY = bz.isBeat ? (padT + 18) : 16;
    const lblTxt = zw > 58 ? `${bz.label}${pulseDot} ${pct}%` : `${bz.label}${pulseDot}`;
    ctx.fillText(lblTxt, x0 + zw * 0.5, labelY);
  }

  // 4) Spectrum bars + peak hold
  if(n > 0){
    if(specBarGradH !== plotH || !specBarGrad){
      specBarGradH = plotH;
      specBarGrad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
      specBarGrad.addColorStop(0, '#ff7a3d');
      specBarGrad.addColorStop(0.45, '#f0a336');
      specBarGrad.addColorStop(1, 'rgba(240,163,54,0.18)');
    }

    const gKey = `${n}:${W}:${minHz}:${maxHz}:${hasFreqs ? `${specFreqs.length}:${specFreqs[0]}:${specFreqs[n>>1]}` : 0}`;
    if(specGeomKey !== gKey || !specGeom){
      specGeomKey = gKey;
      const xs = new Float32Array(n);
      for(let i=0; i<n; i++){
        xs[i] = hasFreqs ? xForHz(specFreqs[i]) : (padL + ((i + 0.5) / n) * plotW);
      }
      const bxArr = new Float32Array(n);
      const bwArr = new Float32Array(n);
      for(let i=0; i<n; i++){
        const left = i === 0 ? padL : (xs[i-1] + xs[i]) * 0.5;
        const right = i === n - 1 ? (W - padR) : (xs[i] + xs[i+1]) * 0.5;
        bxArr[i] = left + 0.75;
        bwArr[i] = Math.max(2, right - left - 1.5);
      }
      specGeom = { bx: bxArr, bw: bwArr };
    }

    const { bx: bxArr, bw: bwArr } = specGeom;
    ctx.fillStyle = specBarGrad;
    for(let i=0; i<n; i++){
      const norm = Math.min(1, Math.max(0, specMel[i]));
      const bh = norm * plotH;
      ctx.fillRect(bxArr[i], padT + plotH - bh, bwArr[i], bh);
    }

    if(specPeakHold){
      ctx.fillStyle = '#fff3d6';
      for(let i=0; i<n; i++){
        if(specPeaks[i] > 0.01){
          const py = padT + plotH - Math.min(1, specPeaks[i]) * plotH;
          ctx.fillRect(bxArr[i], py - 1.5, bwArr[i], 2);
        }
      }
    }
  }

  ctx.restore();
}

window.addEventListener('resize', ()=>{ invalidateSpectrumSize(); const p=$('#pane-eq'); if(p && !p.hidden) scheduleSpectrumDraw(); });

// blackout & keyboard shortcuts
let blackoutOn = false, blackoutBusy = false, savedBri = 80, blackoutBriSnap = {};
function saveBlackoutState(){}
function syncBlackoutUI(){
  const btn = $('#blackoutBtn');
  if(btn){
    btn.classList.toggle('on', blackoutOn);
    btn.textContent = blackoutOn ? 'Blackout ON' : 'Blackout OFF';
  }
  const bigBtn = $('#stBlackoutBtn');
  if(bigBtn){
    bigBtn.classList.toggle('on', blackoutOn);
    const b = bigBtn.querySelector('b');
    if(b) b.textContent = blackoutOn ? 'BLACKOUT ON' : 'BLACKOUT';
  }
}
function syncWhiteoutUI(){
  const wBtn = $('#stWhiteoutBtn');
  if(wBtn){
    wBtn.classList.toggle('on', whiteoutOn);
    const b = wBtn.querySelector('b');
    if(b) b.textContent = whiteoutOn ? 'WHITEOUT ON' : 'WHITEOUT';
  }
}
syncBlackoutUI();
async function applyBlackoutToVirtuals(){
  // Backed by persistent SolidHoldOverlay on the server; survives scene switches automatically.
  return [];
}
async function toggleBlackout(){
  if(guardLock() || blackoutBusy || whiteoutBusy) return;
  blackoutBusy = true;
  const prevBlack = blackoutOn, prevWhite = whiteoutOn;
  try{
    const nextOn = !blackoutOn;
    blackoutOn = nextOn;
    if(nextOn) whiteoutOn = false;
    syncBlackoutUI();
    syncWhiteoutUI();
    if(typeof window.runLiveAction === 'function'){
      await window.runLiveAction('set_out_mode', { mode: nextOn ? 'black' : 'normal' });
    }
    toast(nextOn ? 'Blackout ON' : 'Blackout OFF');
  }catch(e){
    blackoutOn = prevBlack;
    whiteoutOn = prevWhite;
    syncBlackoutUI();
    syncWhiteoutUI();
    toast('Blackout failed: ' + e.message, true);
  }finally{
    blackoutBusy = false;
  }
}
$('#blackoutBtn')?.addEventListener('click', toggleBlackout);
$('#stBlackoutBtn')?.addEventListener('click', toggleBlackout);

let whiteoutOn = false, whiteoutBusy = false, whiteoutSnap = null;
async function toggleWhiteout(){
  if(guardLock() || whiteoutBusy || blackoutBusy) return;
  whiteoutBusy = true;
  const prevBlack = blackoutOn, prevWhite = whiteoutOn;
  try{
    const nextOn = !whiteoutOn;
    whiteoutOn = nextOn;
    if(nextOn) blackoutOn = false;
    syncBlackoutUI();
    syncWhiteoutUI();
    if(typeof window.runLiveAction === 'function'){
      await window.runLiveAction('set_out_mode', { mode: nextOn ? 'white' : 'normal' });
    }
    toast(nextOn ? 'Whiteout ON' : 'Whiteout OFF');
  }catch(e){
    blackoutOn = prevBlack;
    whiteoutOn = prevWhite;
    syncBlackoutUI();
    syncWhiteoutUI();
    toast('Whiteout failed: ' + e.message, true);
  }finally{
    whiteoutBusy = false;
  }
}
$('#stWhiteoutBtn')?.addEventListener('click', toggleWhiteout);

document.addEventListener('keydown', e => {
  if(e.ctrlKey || e.metaKey || e.altKey) return;
  if(!$('#cmdPalModal')?.hidden) return;
  const tag = (e.target.tagName || '').toUpperCase();
  if(['INPUT','SELECT','TEXTAREA'].includes(tag) || e.target?.isContentEditable) return;
  if(e.key >= '1' && e.key <= '9'){
    if($('#pane-main')?.hidden || $('#deckGridMain')?.hidden || $('#mainScenesSec')?.hidden) return;
    const btns = document.querySelectorAll('#scenes .scene');
    const targetBtn = btns[Number(e.key) - 1];
    if(targetBtn) activateScene(targetBtn.dataset.id);
  }else if(e.key === 'b' || e.key === 'B'){
    toggleBlackout();
  }else if(e.key === 't' || e.key === 'T'){
    if(typeof tapBpm === 'function') tapBpm();
  }else if(e.key === 'e' || e.key === 'E'){
    document.querySelector('#tabs button[data-t="eq"]')?.click();
  }else if(e.key === 'm' || e.key === 'M'){
    document.querySelector('#tabs button[data-t="main"]')?.click();
  }
});

// tube arranger / unified virtual editor
let tubeInvRotMap = {};
try{
  const savedInvRot = JSON.parse(localStorage.getItem('ledfx_tube_inv_rot') || '{}');
  if(savedInvRot && typeof savedInvRot === 'object' && !Array.isArray(savedInvRot)) tubeInvRotMap = savedInvRot;
}catch(e){}
function getTubeInvRot(devId){ return !!tubeInvRotMap[devId]; }
function setTubeInvRot(devId, val){
  if(!devId) return;
  if(val) tubeInvRotMap[devId] = true;
  else delete tubeInvRotMap[devId];
  try{ localStorage.setItem('ledfx_tube_inv_rot', JSON.stringify(tubeInvRotMap)); }catch(e){}
}

let arrState = [];
let arrLayoutFilter = 'all';
let arrVirtSearch = '';
const ARR_SET_PREFIX = '__vset__:';
const ARR_SET_COLORS = ['#f0a336', '#38bdf8', '#4ade80', '#f472b6', '#a78bfa', '#fb923c'];
let arrActiveSet = null;
let arrSetFocusVid = '';
let arrSetMemberDrafts = {};

function parseArrSetValue(val){
  if(typeof val !== 'string' || !val.startsWith(ARR_SET_PREFIX)) return null;
  const rest = val.slice(ARR_SET_PREFIX.length);
  const sep = rest.indexOf(':');
  if(sep < 1) return null;
  const layoutId = rest.slice(0, sep);
  const setName = rest.slice(sep + 1);
  const lp = layoutsCache?.[layoutId];
  const rawVids = lp?.virtual_sets?.[setName];
  if(!Array.isArray(rawVids)) return null;
  const members = rawVids.filter(v => typeof v === 'string' && virtualsCache[v] && !virtualsCache[v].is_device);
  if(members.length < 2) return null;
  return { layoutId, setName, members };
}

function getArrActiveSetVirtualIds(){
  return arrActiveSet ? [...arrActiveSet.members] : [];
}

function getArrangerBaseVirtuals(){
  const isDmx = vid => typeof isDmxVirtualId === 'function' && isDmxVirtualId(vid);
  const entries = Object.entries(virtualsCache || {})
    .filter(([id, v]) => v && !v.is_device && !isDmx(id))
    .sort((a, b) => (a[1]?.config?.name || a[0]).localeCompare(b[1]?.config?.name || b[0]));
  return entries.length
    ? entries
    : Object.entries(virtualsCache || {}).filter(([id, v]) => v && !isDmx(id));
}

function renderArrVirtFilterStrip(baseEntries){
  const strip = $('#arrVirtFilterStrip');
  if(!strip) return;
  const metaById = new Map();
  let tplCount = 0;
  let unassignedCount = 0;
  const layoutCounts = new Map();

  for(const [id] of baseEntries){
    const m = typeof getVirtualMeta === 'function' ? getVirtualMeta(id) : { layouts: [], isTemplate: false };
    metaById.set(id, m);
    if(m.isTemplate) tplCount++;
    if(!m.layouts.length) unassignedCount++;
    for(const l of m.layouts){
      layoutCounts.set(l.id, (layoutCounts.get(l.id) || 0) + 1);
    }
  }

  const orderedLayouts = typeof getOrderedLayoutEntries === 'function'
    ? getOrderedLayoutEntries(false)
    : Object.entries(layoutsCache || {});
  const parentTplIds = typeof getParentTemplateLayoutIds === 'function'
    ? getParentTemplateLayoutIds()
    : new Set();

  const pills = [{ key: 'all', label: `All (${baseEntries.length})` }];
  if(tplCount > 0) pills.push({ key: '__tpl__', label: `Templates (${tplCount})` });
  for(const [lid, lp] of orderedLayouts){
    const cnt = layoutCounts.get(lid) || 0;
    if(!cnt || parentTplIds.has(lid)) continue;
    pills.push({ key: lid, label: `${lp.name || lid} (${cnt})`, inactive: lp.enabled === false });
  }
  if(unassignedCount > 0) pills.push({ key: '__unassigned__', label: `Unassigned (${unassignedCount})` });

  if(!pills.some(p => p.key === arrLayoutFilter)) arrLayoutFilter = 'all';

  strip.innerHTML = pills.map(p =>
    `<button type="button" class="gchip ${arrLayoutFilter === p.key ? 'sel' : ''} ${p.inactive ? 'is-inactive' : ''}" data-arr-lfilt="${escHtml(p.key)}">${escHtml(p.label)}</button>`
  ).join('');
  strip.querySelectorAll('[data-arr-lfilt]').forEach(btn => {
    btn.addEventListener('click', () => {
      arrLayoutFilter = btn.dataset.arrLfilt || 'all';
      refreshArranger();
    });
  });
}

function selectArrangerVirtual(vid){
  if(!vid) return;
  const sel = $('#arrVirtSel');
  if(!sel) return;
  let hasOpt = [...sel.options].some(o => o.value === vid);
  if(!hasOpt){
    arrLayoutFilter = 'all';
    arrVirtSearch = '';
    const searchEl = $('#arrVirtSearchIn');
    if(searchEl) searchEl.value = '';
    refreshArranger();
    hasOpt = [...sel.options].some(o => o.value === vid);
  }
  if(hasOpt){
    sel.value = vid;
    sel.dispatchEvent(new Event('change'));
  }
}

function refreshArranger(){
  const sel = $('#arrVirtSel');
  if(!sel) return;
  const prev = sel.value;
  const baseList = getArrangerBaseVirtuals();
  renderArrVirtFilterStrip(baseList);

  if(!baseList.length){
    sel.innerHTML = '<option value="">No tube virtuals loaded</option>';
    renderVirtOrderStrip('');
    renderArrangerTemplateBanner('');
    return;
  }

  const q = arrVirtSearch.trim().toLowerCase();
  const filtered = baseList.filter(([id, v]) => {
    const meta = typeof getVirtualMeta === 'function' ? getVirtualMeta(id) : { layouts: [], isTemplate: false };
    if(arrLayoutFilter === '__tpl__' && !meta.isTemplate) return false;
    else if(arrLayoutFilter === '__unassigned__' && meta.layouts.length > 0) return false;
    else if(arrLayoutFilter !== 'all' && arrLayoutFilter !== '__tpl__' && arrLayoutFilter !== '__unassigned__'){
      if(!meta.layouts.some(l => l.id === arrLayoutFilter)) return false;
    }
    if(q){
      const name = String(v?.config?.name || id).toLowerCase();
      const layoutNames = meta.layouts.map(l => l.name.toLowerCase()).join(' ');
      if(!name.includes(q) && !id.toLowerCase().includes(q) && !layoutNames.includes(q)) return false;
    }
    return true;
  });

  if(!filtered.length){
    sel.innerHTML = '<option value="">No matching virtuals</option>';
    renderVirtOrderStrip('');
    renderArrangerTemplateBanner('');
    return;
  }

  // Group into <optgroup> by owning layout: Templates -> Active Layouts -> Inactive Layouts -> Unassigned
  const groupsMap = new Map();
  const addToGroup = (key, label, rank, item) => {
    if(!groupsMap.has(key)) groupsMap.set(key, { label, rank, items: [] });
    groupsMap.get(key).items.push(item);
  };

  const validOptionIds = [];
  const tplIds = typeof getParentTemplateLayoutIds === 'function' ? getParentTemplateLayoutIds() : new Set();
  for(const [lid, lp] of Object.entries(layoutsCache || {})){
    const vsets = lp?.virtual_sets;
    if(!vsets || typeof vsets !== 'object') continue;
    if(arrLayoutFilter === '__unassigned__') continue;
    if(arrLayoutFilter === '__tpl__' && !tplIds.has(lid)) continue;
    if(arrLayoutFilter !== 'all' && arrLayoutFilter !== '__tpl__' && arrLayoutFilter !== lid) continue;
    for(const [setName, rawVids] of Object.entries(vsets)){
      if(!Array.isArray(rawVids)) continue;
      const members = rawVids.filter(v => typeof v === 'string' && virtualsCache[v] && !virtualsCache[v].is_device);
      if(members.length < 2) continue;
      if(q){
        const lName = String(lp.name || lid).toLowerCase();
        const hit = setName.toLowerCase().includes(q)
          || lName.includes(q)
          || members.some(m => m.toLowerCase().includes(q) || String(virtualsCache[m]?.config?.name || '').toLowerCase().includes(q));
        if(!hit) continue;
      }
      const uniqueTubes = new Set();
      members.forEach(m => {
        (virtualsCache[m]?.segments || []).forEach(s => { if(s?.[0]) uniqueTubes.add(s[0]); });
      });
      const optId = `${ARR_SET_PREFIX}${lid}:${setName}`;
      validOptionIds.push(optId);
      addToGroup(
        `vset:${lid}`,
        `Sets · ${lp.name || lid}`,
        -1,
        { id: optId, optLabel: `SET · ${setName} (${members.length}v · ${uniqueTubes.size}t)` }
      );
    }
  }

  for(const [id, v] of filtered){
    const meta = typeof getVirtualMeta === 'function'
      ? getVirtualMeta(id)
      : { layouts: [], isTemplate: false, tubeCount: 0, sceneCount: 0, parentVid: null };
    const vName = v?.config?.name || id;
    const scLabel = meta.sceneCount > 0
      ? `${meta.sceneCount} scene${meta.sceneCount === 1 ? '' : 's'}`
      : (meta.parentVid ? 'inherited' : '0 scenes');
    const optLabel = `${vName} (${meta.tubeCount}t · ${scLabel})`;

    const tplLayout = meta.layouts.find(l => l.isTemplate);
    const activeLayout = meta.layouts.find(l => l.enabled && !l.isTemplate);
    const inactiveLayout = meta.layouts.find(l => !l.enabled && !l.isTemplate);

    if(tplLayout){
      addToGroup(`tpl:${tplLayout.id}`, `TPL · ${tplLayout.name}`, 0, { id, optLabel });
    }else if(activeLayout){
      addToGroup(`act:${activeLayout.id}`, activeLayout.name, 1, { id, optLabel });
    }else if(inactiveLayout){
      addToGroup(`inact:${inactiveLayout.id}`, `${inactiveLayout.name} (inactive)`, 2, { id, optLabel });
    }else{
      addToGroup('unassigned', 'Unassigned', 3, { id, optLabel });
    }
  }

  const orderedGroups = [...groupsMap.values()].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label));
  sel.innerHTML = orderedGroups.map(g =>
    `<optgroup label="${escHtml(g.label)}">${g.items.map(it =>
      `<option value="${escHtml(it.id)}">${escHtml(it.optLabel)}</option>`
    ).join('')}</optgroup>`
  ).join('');

  const flatIds = [...validOptionIds, ...filtered.map(([id]) => id)];
  sel.value = (prev && flatIds.includes(prev)) ? prev : flatIds[0];
  loadArrangerFromVirtual(sel.value);
  if(typeof renderStageGrid === 'function') renderStageGrid();
}

function buildSegmentsFromTubes(tubes){
  const chosen = (tubes || []).filter(t => t.included);
  const segs = [];
  for(const t of chosen){
    const px = Math.max(1, t.pixelCount || 36);
    if((t.flipRot || t.invert) && px >= 4 && px % 4 === 0){
      const per = Math.floor(px / 4);
      if(t.flipRot){
        for(let s = 3; s >= 0; s--){
          segs.push([t.deviceId, s * per, (s + 1) * per - 1, !!t.invert]);
        }
      }else{
        for(let s = 0; s < 4; s++){
          segs.push([t.deviceId, s * per, (s + 1) * per - 1, !!t.invert]);
        }
      }
    }else{
      segs.push([t.deviceId, 0, px - 1, !!t.invert]);
    }
  }
  return segs;
}

function buildArrangerSegments(){
  return buildSegmentsFromTubes(arrState);
}

function renderVirtOrderStrip(vid){
  const strip = $('#virtOrderStrip'), sum = $('#virtOrderSummary'), rawEl = $('#virtRawSegs');
  if(!strip) return;
  const effectiveVid = arrActiveSet ? arrSetFocusVid : vid;
  const v = effectiveVid ? virtualsCache[effectiveVid] : null;
  const chosen = arrState.filter(t => t.included);
  if(!v || !chosen.length){
    strip.innerHTML = '<span class="status">No tubes included in this virtual.</span>';
    if(sum) sum.textContent = '0 tubes · 0 segs';
    if(rawEl) rawEl.innerHTML = '';
    return;
  }
  const previewSegs = buildArrangerSegments();
  const savedSegs = Array.isArray(v.segments) ? v.segments : [];
  if(sum){
    const prefix = arrActiveSet ? `${v.config?.name || effectiveVid}: ` : '';
    sum.textContent = `${prefix}${chosen.length} tube(s) · ${previewSegs.length} pending seg(s) (${savedSegs.length} saved)`;
  }
  let pxOffset = 0;
  strip.innerHTML = chosen.map((t, idx) => {
    const px = Math.max(1, t.pixelCount || 36);
    const startIdx = pxOffset;
    const endIdx = pxOffset + px - 1;
    pxOffset += px;
    const arrow = t.invert ? '&#9664; inv' : '&#9654;';
    const rotBadge = t.flipRot ? ' · ↻ bars 3→0' : '';
    return `${idx > 0 ? '<span class="virt-order-arrow">&rarr;</span>' : ''}<span class="virt-order-chip ${t.invert?'inv':''}"><span class="virt-order-num">#${idx+1}</span><span>${escHtml(t.name)}</span><span class="status">[${startIdx}–${endIdx}] ${arrow}${rotBadge}</span></span>`;
  }).join('');
  if(rawEl){
    const listToShow = savedSegs.length ? savedSegs : previewSegs;
    rawEl.innerHTML = listToShow.map((s, idx) => {
      const devName = devicesCache[s[0]]?.config?.name || s[0];
      return `<span class="virt-raw-pill">#${idx+1} ${escHtml(devName)} [${s[1]}–${s[2]}]${s[3]?' ◀':' ▶'}</span>`;
    }).join('');
  }
}

function renderArrangerTemplateBanner(vid){
  const banner = $('#arrTplBanner');
  const syncBtn = $('#arrApplySyncBtn');
  if(!banner && !syncBtn) return;
  const meta = (vid && typeof getVirtualMeta === 'function') ? getVirtualMeta(vid) : null;
  if(!meta){
    if(banner){ banner.hidden = true; banner.innerHTML = ''; }
    if(syncBtn) syncBtn.hidden = true;
    return;
  }

  if(meta.isTemplate){
    const tplLayout = meta.layouts.find(l => l.isTemplate);
    const children = (tplLayout && typeof getChildLayoutsForParent === 'function')
      ? getChildLayoutsForParent(tplLayout.id)
      : [];
    const childNames = children.map(([cid, cp]) => cp.name || cid);
    const drifted = children.filter(([cid]) => typeof getChildLayoutDrift === 'function' && getChildLayoutDrift(tplLayout.id, cid).drifted);
    if(syncBtn){
      syncBtn.hidden = !tplLayout || children.length === 0;
      syncBtn.dataset.tplId = tplLayout ? tplLayout.id : '';
      syncBtn.textContent = `Apply & Sync to ${children.length} Child${children.length === 1 ? '' : 'ren'}`;
    }
    if(banner){
      banner.hidden = false;
      const driftTag = children.length
        ? (drifted.length
            ? `<span class="tpl-drift-badge is-warn">⚠ Drift on ${escHtml(drifted.map(([, cp]) => cp.name).join(', '))}</span>`
            : '<span class="tpl-drift-badge is-ok">✓ Children in sync</span>')
        : '';
      banner.innerHTML = `
        <div class="arr-tpl-left">
          <span class="sd-lp-tpl">TPL</span>
          <span>Template for <b>${childNames.length ? escHtml(childNames.join(', ')) : 'no child layouts yet'}</b></span>
          ${driftTag}
        </div>
        ${tplLayout && children.length ? `<div class="arr-tpl-actions"><button type="button" class="btn sm" id="arrBannerSyncNowBtn">Sync Now</button></div>` : ''}`;
      banner.querySelector('#arrBannerSyncNowBtn')?.addEventListener('click', async () => {
        if(typeof syncParentLayoutToChildren === 'function'){
          await syncParentLayoutToChildren(tplLayout.id);
          loadArrangerFromVirtual(vid);
        }
      });
    }
    return;
  }

  if(syncBtn) syncBtn.hidden = true;

  if(meta.parentVid && meta.parentLayoutId){
    const parentLayoutName = layoutsCache[meta.parentLayoutId]?.name || meta.parentLayoutId;
    const parentVirtName = virtualsCache[meta.parentVid]?.config?.name || meta.parentVid;
    const drift = typeof getVirtualDriftVsParent === 'function'
      ? getVirtualDriftVsParent(vid, meta.parentVid)
      : { drifted: false, reasons: [] };
    if(banner){
      banner.hidden = false;
      const driftTag = drift.drifted
        ? `<span class="tpl-drift-badge is-warn" title="${escHtml(drift.reasons.join(', '))}">⚠ Drift: ${escHtml(drift.reasons.join(', '))}</span>`
        : '<span class="tpl-drift-badge is-ok">✓ Matches parent</span>';
      banner.innerHTML = `
        <div class="arr-tpl-left">
          <span class="arr-derived-pill">DERIVED</span>
          <span>Derived from <b>${escHtml(parentLayoutName)}</b> &rarr; <b>${escHtml(parentVirtName)}</b></span>
          ${driftTag}
        </div>
        <div class="arr-tpl-actions">
          <button type="button" class="btn sm" id="arrJumpParentBtn">Jump to Parent</button>
          <button type="button" class="btn sm primary" id="arrSyncFromParentBtn">Sync from Parent</button>
        </div>`;
      banner.querySelector('#arrJumpParentBtn')?.addEventListener('click', () => {
        selectArrangerVirtual(meta.parentVid);
      });
      banner.querySelector('#arrSyncFromParentBtn')?.addEventListener('click', async () => {
        if(typeof syncParentLayoutToChildren === 'function'){
          await syncParentLayoutToChildren(meta.parentLayoutId);
          loadArrangerFromVirtual(vid);
        }
      });
    }
    return;
  }

  if(banner){ banner.hidden = true; banner.innerHTML = ''; }
}

function buildTubeListFromVirtual(vid){
  const v = virtualsCache[vid];
  const segs = Array.isArray(v?.segments) ? v.segments : [];
  const devSegs = new Map();
  segs.forEach(s => {
    const devId = s[0];
    if(!devicesCache[devId]) return;
    if(!devSegs.has(devId)) devSegs.set(devId, []);
    devSegs.get(devId).push(s);
  });

  const next = [];
  for(const [devId, list] of devSegs.entries()){
    const d = devicesCache[devId];
    const px = d.config?.pixel_count || 36;
    const per = Math.floor(px / 4);
    const isRevBars = list.length === 4 && Number(list[0][1]) > Number(list[3][1]) && Number(list[0][1]) === 3 * per;
    next.push({
      deviceId: devId,
      name: d.config?.name || devId,
      online: d.online !== false,
      pixelCount: px,
      included: true,
      invert: Boolean(list[0][3]),
      flipRot: isRevBars,
      savedInvert: Boolean(list[0][3]),
      savedFlipRot: isRevBars,
    });
  }
  Object.entries(devicesCache).forEach(([devId, d]) => {
    if(devSegs.has(devId) || d?.type === 'dummy' || d?.type === 'dmx_usb') return;
    next.push({
      deviceId: devId,
      name: d.config?.name || devId,
      online: d.online !== false,
      pixelCount: d.config?.pixel_count || 36,
      included: false,
      invert: false,
      flipRot: getTubeInvRot(devId),
      savedInvert: false,
      savedFlipRot: false,
    });
  });
  return {
    rows: Math.max(1, Number(v?.config?.rows) || 1),
    grouping: Math.max(1, Number(v?.config?.grouping) || 1),
    mapping: v?.config?.mapping || 'span',
    tubes: next,
  };
}

function syncActiveSetDraftFromControls(){
  if(!arrActiveSet || !arrSetFocusVid) return;
  const draft = arrSetMemberDrafts[arrSetFocusVid];
  if(!draft) return;
  draft.rows = Math.max(1, Number($('#arrRows')?.value) || draft.rows || 1);
  draft.grouping = Math.max(1, Number($('#arrGrouping')?.value) || draft.grouping || 1);
  draft.mapping = $('#arrMapping')?.value || draft.mapping || 'span';
  draft.tubes = arrState;
}

function applyControlsFromDraft(vid, draft){
  const v = virtualsCache[vid];
  if($('#arrRows')) $('#arrRows').value = draft.rows || 1;
  const grp = String(draft.grouping || 1);
  const gSel = $('#arrGrouping');
  if(gSel){
    if(![...gSel.options].some(o => o.value === grp)){
      gSel.insertAdjacentHTML('beforeend', `<option value="${escHtml(grp)}">Custom (grouping=${escHtml(grp)})</option>`);
    }
    gSel.value = grp;
  }
  if($('#arrMapping')) $('#arrMapping').value = draft.mapping || 'span';
  if($('#virtActiveBtn') && v){
    const act = !!v.active;
    $('#virtActiveBtn').classList.toggle('on', act);
    $('#virtActiveBtn').textContent = act ? 'Active' : 'Paused';
  }
  if($('#virtGroupSel') && typeof groups !== 'undefined'){
    $('#virtGroupSel').value = groups[vid] || 'All';
  }
  arrState = draft.tubes;
}

function renderArrangerSetBanner(){
  const banner = $('#arrTplBanner');
  const syncBtn = $('#arrApplySyncBtn');
  if(syncBtn) syncBtn.hidden = true;
  if(!banner || !arrActiveSet) return;
  banner.hidden = false;
  const pillsHtml = arrActiveSet.members.map((mvid, idx) => {
    const color = ARR_SET_COLORS[idx % ARR_SET_COLORS.length];
    const vName = virtualsCache[mvid]?.config?.name || mvid;
    const draft = arrSetMemberDrafts[mvid];
    const cnt = draft ? draft.tubes.filter(t => t.included).length : 0;
    const isFocus = mvid === arrSetFocusVid;
    return `<button type="button" class="gchip arr-set-pill ${isFocus ? 'sel' : ''}" data-arr-set-focus="${escHtml(mvid)}" style="--set-clr:${color}" title="Edit ${escHtml(vName)} (${escHtml(mvid)}) controls &amp; tube order">
      <span class="arr-set-dot" style="background:${color}"></span><span>${escHtml(vName)}</span><span class="status">${cnt}t</span>
    </button>`;
  }).join('');
  banner.innerHTML = `
    <div class="arr-tpl-left arr-set-bar">
      <span class="sd-vset-badge">SET</span>
      <b>${escHtml(arrActiveSet.setName)}</b>
      <span class="status">Editing member:</span>
      <div class="arr-set-pills">${pillsHtml}</div>
    </div>
    <div class="arr-tpl-actions">
      <button type="button" class="btn sm" id="arrSetOpenSingleBtn" title="Switch to single-virtual view for the focused member">Open Single &nearr;</button>
    </div>`;
  banner.querySelectorAll('[data-arr-set-focus]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.arrSetFocus;
      if(!target || !arrSetMemberDrafts[target]) return;
      syncActiveSetDraftFromControls();
      arrSetFocusVid = target;
      applyControlsFromDraft(target, arrSetMemberDrafts[target]);
      renderArrangerSetBanner();
      renderArrangerTubes();
    });
  });
  banner.querySelector('#arrSetOpenSingleBtn')?.addEventListener('click', () => {
    if(arrSetFocusVid) selectArrangerVirtual(arrSetFocusVid);
  });
}

function loadArrangerFromVirtual(vid){
  const parsedSet = parseArrSetValue(vid);
  const delBtn = $('#delVirtBtn');
  const applyBtn = $('#arrApplyBtn');
  if(parsedSet){
    const prevFocus = arrActiveSet && arrActiveSet.layoutId === parsedSet.layoutId && arrActiveSet.setName === parsedSet.setName
      ? arrSetFocusVid
      : '';
    arrActiveSet = parsedSet;
    arrSetMemberDrafts = {};
    for(const mvid of parsedSet.members){
      arrSetMemberDrafts[mvid] = buildTubeListFromVirtual(mvid);
    }
    arrSetFocusVid = (prevFocus && parsedSet.members.includes(prevFocus)) ? prevFocus : parsedSet.members[0];
    if(delBtn) delBtn.hidden = true;
    if(applyBtn) applyBtn.textContent = `Apply Set (${parsedSet.members.length}v)`;
    applyControlsFromDraft(arrSetFocusVid, arrSetMemberDrafts[arrSetFocusVid]);
    renderArrangerSetBanner();
    renderArrangerTubes();
    return;
  }

  arrActiveSet = null;
  arrSetFocusVid = '';
  arrSetMemberDrafts = {};
  if(delBtn) delBtn.hidden = false;
  if(applyBtn) applyBtn.textContent = 'Apply to Virtual';

  const v = virtualsCache[vid];
  if(!v){
    renderArrangerTemplateBanner('');
    return;
  }
  renderArrangerTemplateBanner(vid);
  const draft = buildTubeListFromVirtual(vid);
  applyControlsFromDraft(vid, draft);
  renderArrangerTubes();
}

function renderArrangerTubes(){
  const holder = $('#arrTubes');
  if(!holder) return;
  if(!arrState.length){
    holder.innerHTML = '<div class="empty">No devices loaded yet.</div>';
    renderVirtOrderStrip($('#arrVirtSel')?.value || '');
    return;
  }
  let incOrder = 0;
  holder.innerHTML = arrState.map((t, i) => {
    const orderLbl = t.included ? `#${++incOrder}` : '—';
    return `
    <div class="tube-row ${t.included?'':'excluded'}" data-idx="${i}">
      <div class="tube-main">
        <span class="tube-order-num">${orderLbl}</span>
        <input type="checkbox" data-act="inc" ${t.included?'checked':''}>
        <span class="tube-name">${escHtml(t.name)}</span>
        <span class="tube-badge ${t.online?'on':''}">${t.online?'online':'offline'} · ${t.pixelCount}px</span>
      </div>
      <div class="tube-controls">
        <button type="button" class="tgl ${t.invert?'on':''}" data-act="inv" title="Reverse ring order along the tube length (0↔35)">${t.invert?'Flip Length ON':'Normal'}</button>
        <button type="button" class="tgl ${t.flipRot?'on':''}" data-act="rot" title="Invert bar rotation around the 4 tube sides (3→2→1→0)">${t.flipRot?'Inv Rot ON':'Bars 0→3'}</button>
        <button type="button" class="btn" data-act="up" ${i===0?'disabled':''}>&#9650;</button>
        <button type="button" class="btn" data-act="dn" ${i===arrState.length-1?'disabled':''}>&#9660;</button>
      </div>
    </div>`;
  }).join('');
  if(arrActiveSet) renderArrangerSetBanner();
  renderVirtOrderStrip($('#arrVirtSel')?.value || '');
  renderVirtualStageGrid();
  if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
}

function getVirtualGridLayoutItems(vid){
  const chosen = arrState.filter(t => t.included);
  if(!chosen.length) return { cols: 1, rows: 1, items: [] };
  const ownerEntry = vid
    ? Object.entries(layoutsCache || {}).find(([, lp]) => lp?.virtuals && (vid in lp.virtuals) && lp.grid_cells && Object.keys(lp.grid_cells).length)
    : null;
  const srcCells = ownerEntry?.[1]?.grid_cells || {};
  const devOrder = new Map(chosen.map((t, i) => [t.deviceId, i + 1]));
  const items = [];
  const placed = new Set();
  for(const [key, cell] of Object.entries(srcCells)){
    if(!cell || !devOrder.has(cell.deviceId)) continue;
    const [r, c] = key.split(',').map(Number);
    const dir = GRID_DIRS.find(x => x.id === cell.dir) || GRID_DIRS[2];
    items.push({ r, c, deviceId: cell.deviceId, dir, order: devOrder.get(cell.deviceId) });
    placed.add(cell.deviceId);
  }
  if(items.length){
    const minR = Math.min(...items.map(x => x.r));
    const minC = Math.min(...items.map(x => x.c));
    items.forEach(x => { x.r -= minR; x.c -= minC; });
    const maxR = Math.max(...items.map(x => x.r));
    let extraC = 0;
    chosen.forEach(t => {
      if(!placed.has(t.deviceId)){
        items.push({ r: maxR + 1, c: extraC++, deviceId: t.deviceId, dir: GRID_DIRS[2], order: devOrder.get(t.deviceId) });
      }
    });
  }else{
    const rowCfg = Math.max(1, Number($('#arrRows')?.value) || 1);
    const perRow = Math.max(1, Math.ceil(chosen.length / rowCfg));
    chosen.forEach((t, idx) => {
      items.push({ r: Math.floor(idx / perRow), c: idx % perRow, deviceId: t.deviceId, dir: GRID_DIRS[2], order: idx + 1 });
    });
  }
  const cols = Math.max(1, Math.max(...items.map(x => x.c)) + 1);
  const rows = Math.max(1, Math.max(...items.map(x => x.r)) + 1);
  return { cols, rows, items };
}

function renderVirtualStageGrid(){
  const grid = $('#virtStageGrid');
  if(!grid) return;
  if(arrActiveSet){
    const lp = layoutsCache?.[arrActiveSet.layoutId]
      || Object.values(layoutsCache || {}).find(p => p?.virtuals && (arrActiveSet.members[0] in p.virtuals) && p.grid_cells && Object.keys(p.grid_cells).length);
    const srcCells = lp?.grid_cells || {};
    const entryByDev = new Map();
    arrActiveSet.members.forEach((mvid, mIdx) => {
      const draft = arrSetMemberDrafts[mvid];
      if(!draft) return;
      const color = ARR_SET_COLORS[mIdx % ARR_SET_COLORS.length];
      const mName = virtualsCache[mvid]?.config?.name || mvid;
      const chosen = draft.tubes.filter(t => t.included);
      chosen.forEach((t, idx) => {
        if(!entryByDev.has(t.deviceId)){
          entryByDev.set(t.deviceId, { tube: t, memberVid: mvid, memberName: mName, color, order: idx + 1 });
        }
      });
    });
    if(!entryByDev.size){
      grid.innerHTML = '<div class="empty">Include tubes below to see their stage grid.</div>';
      return;
    }
    const items = [];
    const placed = new Set();
    for(const [key, cell] of Object.entries(srcCells)){
      if(!cell || !entryByDev.has(cell.deviceId)) continue;
      const [r, c] = key.split(',').map(Number);
      const dir = GRID_DIRS.find(x => x.id === cell.dir) || GRID_DIRS[2];
      items.push({ r, c, deviceId: cell.deviceId, dir, meta: entryByDev.get(cell.deviceId) });
      placed.add(cell.deviceId);
    }
    if(items.length){
      const minR = Math.min(...items.map(x => x.r));
      const minC = Math.min(...items.map(x => x.c));
      items.forEach(x => { x.r -= minR; x.c -= minC; });
      const maxR = Math.max(...items.map(x => x.r));
      let extraC = 0;
      for(const [devId, meta] of entryByDev.entries()){
        if(!placed.has(devId)){
          items.push({ r: maxR + 1, c: extraC++, deviceId: devId, dir: GRID_DIRS[2], meta });
        }
      }
    }else{
      let idx = 0;
      for(const [devId, meta] of entryByDev.entries()){
        items.push({ r: Math.floor(idx / 2), c: idx % 2, deviceId: devId, dir: GRID_DIRS[2], meta });
        idx++;
      }
    }
    const cols = Math.max(1, Math.max(...items.map(x => x.c)) + 1);
    const rows = Math.max(1, Math.max(...items.map(x => x.r)) + 1);
    const byPos = new Map(items.map(it => [`${it.r},${it.c}`, it]));
    grid.style.gridTemplateColumns = `repeat(${cols}, minmax(105px, 1fr))`;
    let html = '';
    for(let r = 0; r < rows; r++){
      for(let c = 0; c < cols; c++){
        const it = byPos.get(`${r},${c}`);
        if(!it){
          html += `<div class="gcell" style="opacity:.25;cursor:default">—</div>`;
          continue;
        }
        const { tube: t, memberVid, memberName, color, order } = it.meta;
        const name = t?.name || it.deviceId;
        const dir = it.dir || GRID_DIRS[2];
        const fx = dir.horiz ? !!t?.invert : !!t?.flipRot;
        const fy = dir.horiz ? !!t?.flipRot : !!t?.invert;
        const startEdge = dir.horiz ? (dir.inv ? 'right' : 'left') : (dir.inv ? 'bottom' : 'top');
        const isFocus = memberVid === arrSetFocusVid;
        html += `<div class="gcell filled start-${startEdge} arr-set-cell ${isFocus ? 'is-focus' : ''}" data-vdev="${escHtml(it.deviceId)}" data-vmember="${escHtml(memberVid)}" data-horiz="${dir.horiz?'1':'0'}" style="--set-clr:${color}" title="${escHtml(memberName)} #${order}: ${escHtml(name)} (click to focus ${escHtml(memberName)})">
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;justify-content:center">
            <span class="arr-set-cell-tag" style="background:${color}22;border-color:${color};color:${color}">${escHtml(memberName)} #${order}</span>
            <span>${escHtml(name)}</span>
          </div>
          <span class="gdir">${dir.label} · start ${startEdge}</span>
          <div class="gflips">
            <button type="button" class="gflip ${fx?'on':''}" data-vflip="x" title="${dir.horiz?'Flip Length (Invert rings)':'Invert Bar Rotation (3→0)'}">Flip X</button>
            <button type="button" class="gflip ${fy?'on':''}" data-vflip="y" title="${dir.horiz?'Invert Bar Rotation (3→0)':'Flip Length (Invert rings)'}">Flip Y</button>
          </div>
        </div>`;
      }
    }
    grid.innerHTML = html;
    return;
  }

  const vid = $('#arrVirtSel')?.value || '';
  const { cols, rows, items } = getVirtualGridLayoutItems(vid);
  if(!items.length){
    grid.innerHTML = '<div class="empty">Include tubes below to see their stage grid.</div>';
    return;
  }
  const byPos = new Map(items.map(it => [`${it.r},${it.c}`, it]));
  const stateByDev = new Map(arrState.map(t => [t.deviceId, t]));
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(105px, 1fr))`;
  let html = '';
  for(let r = 0; r < rows; r++){
    for(let c = 0; c < cols; c++){
      const it = byPos.get(`${r},${c}`);
      if(!it){
        html += `<div class="gcell" style="opacity:.25;cursor:default">—</div>`;
        continue;
      }
      const t = stateByDev.get(it.deviceId);
      const name = t?.name || it.deviceId;
      const dir = it.dir || GRID_DIRS[2];
      const fx = dir.horiz ? !!t?.invert : !!t?.flipRot;
      const fy = dir.horiz ? !!t?.flipRot : !!t?.invert;
      const startEdge = dir.horiz ? (dir.inv ? 'right' : 'left') : (dir.inv ? 'bottom' : 'top');
      html += `<div class="gcell filled start-${startEdge}" data-vdev="${escHtml(it.deviceId)}" data-horiz="${dir.horiz?'1':'0'}" title="Tube #${it.order}: ${escHtml(name)}">
        <div style="display:flex;align-items:center;gap:5px"><span class="tube-order-num">#${it.order}</span><span>${escHtml(name)}</span></div>
        <span class="gdir">${dir.label} · start ${startEdge}</span>
        <div class="gflips">
          <button type="button" class="gflip ${fx?'on':''}" data-vflip="x" title="${dir.horiz?'Flip Length (Invert rings)':'Invert Bar Rotation (3→0)'}">Flip X</button>
          <button type="button" class="gflip ${fy?'on':''}" data-vflip="y" title="${dir.horiz?'Invert Bar Rotation (3→0)':'Flip Length (Invert rings)'}">Flip Y</button>
        </div>
      </div>`;
    }
  }
  grid.innerHTML = html;
}

$('#virtStageGrid')?.addEventListener('click', e => {
  const cell = e.target.closest('[data-vdev]');
  if(!cell) return;
  const flipBtn = e.target.closest('[data-vflip]');
  const devId = cell.dataset.vdev;
  const memberVid = cell.dataset.vmember || '';
  if(!flipBtn){
    if(arrActiveSet && memberVid && memberVid !== arrSetFocusVid && arrSetMemberDrafts[memberVid]){
      syncActiveSetDraftFromControls();
      arrSetFocusVid = memberVid;
      applyControlsFromDraft(memberVid, arrSetMemberDrafts[memberVid]);
      renderArrangerSetBanner();
      renderArrangerTubes();
    }
    return;
  }
  if(!devId) return;
  const targetTubes = (arrActiveSet && memberVid && arrSetMemberDrafts[memberVid])
    ? arrSetMemberDrafts[memberVid].tubes
    : arrState;
  const t = targetTubes.find(x => x.deviceId === devId);
  if(!t) return;
  const horiz = cell.dataset.horiz === '1';
  const axis = flipBtn.dataset.vflip;
  if((horiz && axis === 'x') || (!horiz && axis === 'y')){
    t.invert = !t.invert;
  }else{
    t.flipRot = !t.flipRot;
  }
  renderArrangerTubes();
});

$('#arrVirtSel')?.addEventListener('change', e => loadArrangerFromVirtual(e.target.value));
$('#arrVirtSearchIn')?.addEventListener('input', e => {
  arrVirtSearch = e.target.value || '';
  refreshArranger();
});
function stepArrangerVirtual(delta){
  const sel = $('#arrVirtSel');
  if(!sel) return;
  const vals = [...sel.options].map(o => o.value).filter(Boolean);
  if(vals.length < 2) return;
  const idx = vals.indexOf(sel.value);
  const next = vals[((idx < 0 ? 0 : idx) + delta + vals.length) % vals.length];
  sel.value = next;
  sel.dispatchEvent(new Event('change'));
}
$('#arrVirtPrevBtn')?.addEventListener('click', () => stepArrangerVirtual(-1));
$('#arrVirtNextBtn')?.addEventListener('click', () => stepArrangerVirtual(1));
['#arrMapping', '#arrRows', '#arrGrouping'].forEach(sel => {
  $(sel)?.addEventListener('change', () => {
    syncActiveSetDraftFromControls();
    if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
  });
});
$('#arrTubes')?.addEventListener('click', e => {
  const row = e.target.closest('.tube-row');
  if(!row) return;
  const i = Number(row.dataset.idx);
  const act = e.target.dataset.act;
  if(!act) return;
  if(act === 'inc') arrState[i].included = e.target.checked;
  else if(act === 'inv') arrState[i].invert = !arrState[i].invert;
  else if(act === 'rot') arrState[i].flipRot = !arrState[i].flipRot;
  else if(act === 'up' && i > 0){ [arrState[i-1], arrState[i]] = [arrState[i], arrState[i-1]]; }
  else if(act === 'dn' && i < arrState.length - 1){ [arrState[i], arrState[i+1]] = [arrState[i+1], arrState[i]]; }
  renderArrangerTubes();
});
$('#arrPreRow')?.addEventListener('click', ()=>{ if($('#arrRows')) $('#arrRows').value = 1; });
$('#arrPre2x5')?.addEventListener('click', ()=>{ if($('#arrRows')) $('#arrRows').value = 2; });
$('#arrIncludeOnline')?.addEventListener('click', ()=>{ arrState.forEach(t => t.included = t.online); renderArrangerTubes(); });
$('#arrIncludeAll')?.addEventListener('click', ()=>{ arrState.forEach(t => t.included = true); renderArrangerTubes(); });
$('#arrInvertAlt')?.addEventListener('click', ()=>{
  let k = 0;
  arrState.forEach(t => { if(t.included){ t.invert = (k % 2 === 1); k++; } });
  renderArrangerTubes();
});

$('#virtActiveBtn')?.addEventListener('click', async () => {
  const vid = arrActiveSet ? arrSetFocusVid : $('#arrVirtSel')?.value;
  if(!vid || !virtualsCache[vid]) return;
  const nextActive = !virtualsCache[vid].active;
  try{
    await api(`/virtuals/${vid}`, {method:'PUT', body: JSON.stringify({active: nextActive})});
    virtualsCache[vid].active = nextActive;
    $('#virtActiveBtn').classList.toggle('on', nextActive);
    $('#virtActiveBtn').textContent = nextActive ? 'Active' : 'Paused';
    toast(`${vid} ${nextActive ? 'activated' : 'paused'}`);
  }catch(e){ toast('Toggle failed: ' + e.message, true); }
});

$('#virtGroupSel')?.addEventListener('change', e => {
  const vid = arrActiveSet ? arrSetFocusVid : $('#arrVirtSel')?.value;
  if(!vid || typeof groups === 'undefined') return;
  groups[vid] = e.target.value;
  localStorage.setItem('ledfx_groups', JSON.stringify(groups));
});

$('#newVirtBtn')?.addEventListener('click', async () => {
  const name = ((await uiPrompt('New virtual name:', '', { title: 'New Virtual', okText: 'Create' })) || '').trim();
  if(!name) return;
  try{
    const res = await api('/virtuals', {method:'POST', body: JSON.stringify({config:{name}})});
    const newId = res.virtual?.id || '';
    await loadVirtuals();
    if(newId){
      selectArrangerVirtual(newId);
    }
    toast(`Created virtual "${name}"`);
  }catch(e){ toast('Create virtual failed: ' + e.message, true); }
});

$('#delVirtBtn')?.addEventListener('click', async () => {
  const vid = $('#arrVirtSel')?.value;
  if(!vid || !virtualsCache[vid]) return;
  const vName = virtualsCache[vid]?.config?.name || vid;
  if(!(await uiConfirm(`Delete virtual "${vName}" (${vid})?`, { title: 'Delete Virtual', okText: 'Delete', danger: true }))) return;
  try{
    await api(`/virtuals/${vid}`, {method:'DELETE'});
    toast(`Deleted virtual "${vName}"`);
    await loadVirtuals();
  }catch(e){ toast('Delete virtual failed: ' + e.message, true); }
});

async function applyArrangerVirtual(){
  if(arrActiveSet){
    syncActiveSetDraftFromControls();
    for(const mvid of arrActiveSet.members){
      const draft = arrSetMemberDrafts[mvid];
      if(!draft || !draft.tubes.some(t => t.included)){
        const mName = virtualsCache[mvid]?.config?.name || mvid;
        toast(`Select at least one tube for "${mName}"`, true);
        return false;
      }
    }
    try{
      for(const mvid of arrActiveSet.members){
        const draft = arrSetMemberDrafts[mvid];
        const segments = buildSegmentsFromTubes(draft.tubes);
        await api('/virtuals', {
          method: 'POST',
          body: JSON.stringify({ id: mvid, config: { rows: draft.rows, grouping: draft.grouping, mapping: draft.mapping } }),
        });
        await api(`/virtuals/${mvid}`, { method: 'POST', body: JSON.stringify({ segments }) });
      }
      toast(`Updated set "${arrActiveSet.setName}" (${arrActiveSet.members.length} virtuals)`);
      await loadVirtuals();
      if(typeof renderLayoutsOverview === 'function') renderLayoutsOverview();
      return true;
    }catch(e){
      toast('Apply set failed: ' + e.message, true);
      return false;
    }
  }
  const vid = $('#arrVirtSel')?.value;
  if(!vid) return false;
  const chosen = arrState.filter(t => t.included);
  if(!chosen.length){ toast('Select at least one tube', true); return false; }
  const rows = Math.max(1, Number($('#arrRows')?.value) || 1);
  const grouping = Math.max(1, Number($('#arrGrouping')?.value) || 1);
  const mapping = $('#arrMapping')?.value || 'span';
  const segments = buildArrangerSegments();
  try{
    await api('/virtuals', {method:'POST', body:JSON.stringify({id:vid, config:{rows, grouping, mapping}})});
    await api(`/virtuals/${vid}`, {method:'POST', body:JSON.stringify({segments})});
    toast(`Updated "${vid}" (${chosen.length} tubes, ${segments.length} segs, rows=${rows}, grouping=${grouping})`);
    await loadVirtuals();
    if(typeof renderLayoutsOverview === 'function') renderLayoutsOverview();
    return true;
  }catch(e){
    toast('Apply arrangement failed: '+e.message, true);
    return false;
  }
}

$('#arrApplyBtn')?.addEventListener('click', () => { applyArrangerVirtual(); });

$('#arrApplySyncBtn')?.addEventListener('click', async () => {
  const btn = $('#arrApplySyncBtn');
  const tplId = btn?.dataset.tplId || '';
  if(!tplId) return;
  btn.disabled = true;
  try{
    const ok = await applyArrangerVirtual();
    if(ok && typeof syncParentLayoutToChildren === 'function'){
      await syncParentLayoutToChildren(tplId);
      const vid = $('#arrVirtSel')?.value || '';
      if(vid) renderArrangerTemplateBanner(vid);
    }
  }finally{
    btn.disabled = false;
  }
});

// graphical stage grid
const GRID_DIRS = [
  {id:'H+', label:'H →', horiz:true,  inv:false},
  {id:'H-', label:'H ←', horiz:true,  inv:true},
  {id:'V+', label:'V ↓', horiz:false, inv:false},
  {id:'V-', label:'V ↑', horiz:false, inv:true},
];
let gridCols = 5, gridRows = 2, gridCells = {}, gridBrush = '';
try{
  const savedGrid = JSON.parse(localStorage.getItem('ledfx_stage_grid') || 'null');
  if(savedGrid && typeof savedGrid === 'object'){
    if(savedGrid.cols) gridCols = Math.max(1, Math.min(12, Number(savedGrid.cols) || 5));
    if(savedGrid.rows) gridRows = Math.max(1, Math.min(12, Number(savedGrid.rows) || 2));
    if(savedGrid.cells && typeof savedGrid.cells === 'object') gridCells = savedGrid.cells;
    const gcIn = $('#gridCols'), grIn = $('#gridRows');
    if(gcIn) gcIn.value = gridCols;
    if(grIn) grIn.value = gridRows;
  }
}catch(e){}

function isFlipped(v){ return v === true || v === '1' || v === 'true'; }
function sanitizeGridCells(cells){
  const out = {};
  if(!cells || typeof cells !== 'object') return out;
  for(const [k, c] of Object.entries(cells)){
    if(!c || !c.deviceId) continue;
    const entry = { deviceId: String(c.deviceId), dir: String(c.dir || 'H+') };
    if(isFlipped(c.flipX)) entry.flipX = '1';
    if(isFlipped(c.flipY)) entry.flipY = '1';
    out[k] = entry;
  }
  return out;
}
function saveStageGrid(){
  try{ localStorage.setItem('ledfx_stage_grid', JSON.stringify({cols:gridCols, rows:gridRows, cells:gridCells})); }catch(e){}
}

function renderStageGrid(){
  const pal = $('#gridPalette'), grid = $('#stageGrid');
  if(!pal || !grid) return;
  const devs = getTubeDevices();
  if((!gridBrush || (gridBrush !== '__ERASE__' && !devs.some(([id]) => id === gridBrush))) && devs.length) gridBrush = devs[0][0];
  const placedDevs = new Set(Object.values(gridCells).map(c => c.deviceId));
  pal.innerHTML = `<button class="gchip ${gridBrush==='__ERASE__'?'sel':''}" data-dev="__ERASE__">Eraser</button>` +
    devs.map(([id, d]) => `<button class="gchip ${gridBrush===id?'sel':''} ${placedDevs.has(id)?'placed':''}" data-dev="${escHtml(id)}">${escHtml(d.config?.name || id)}</button>`).join('');

  grid.style.gridTemplateColumns = `repeat(${gridCols}, minmax(84px, 1fr))`;
  let html = '';
  for(let r=0; r<gridRows; r++){
    for(let c=0; c<gridCols; c++){
      const key = `${r},${c}`;
      const cell = gridCells[key];
      if(cell){
        const d = devicesCache[cell.deviceId];
        const name = d?.config?.name || cell.deviceId;
        const dir = GRID_DIRS.find(x=>x.id===cell.dir) || GRID_DIRS[0];
        const startEdge = dir.horiz ? (dir.inv ? 'right' : 'left') : (dir.inv ? 'bottom' : 'top');
        html += `<div class="gcell filled start-${startEdge}" data-key="${key}" title="Start at ${startEdge} (blue edge)">
          <span>${escHtml(name)}</span>
          <span class="gdir">${dir.label} · start ${startEdge}</span>
        </div>`;
      }else{
        html += `<div class="gcell" data-key="${key}">+</div>`;
      }
    }
  }
  grid.innerHTML = html;
  $('#gridInfo').textContent = `${placedDevs.size} tube(s) placed on ${gridCols}×${gridRows} grid`;
  saveStageGrid();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
}

$('#gridPalette').addEventListener('click', e => {
  const btn = e.target.closest('.gchip');
  if(!btn) return;
  gridBrush = btn.dataset.dev;
  renderStageGrid();
});

$('#stageGrid').addEventListener('click', e => {
  const cellEl = e.target.closest('.gcell');
  if(!cellEl) return;
  const key = cellEl.dataset.key;
  if(gridBrush === '__ERASE__'){
    delete gridCells[key];
  }else if(gridCells[key]){
    const curIdx = GRID_DIRS.findIndex(x=>x.id===gridCells[key].dir);
    gridCells[key].dir = GRID_DIRS[(curIdx + 1) % GRID_DIRS.length].id;
  }else if(gridBrush){
    for(const [k, v] of Object.entries(gridCells)){
      if(v.deviceId === gridBrush) delete gridCells[k];
    }
    gridCells[key] = {deviceId:gridBrush, dir: gridCols >= 6 && gridRows === 1 ? 'V+' : 'H+'};
  }
  renderStageGrid();
});

$('#stageGrid').addEventListener('contextmenu', e => {
  const cellEl = e.target.closest('.gcell');
  if(!cellEl) return;
  e.preventDefault();
  delete gridCells[cellEl.dataset.key];
  renderStageGrid();
});

$('#gridCols')?.addEventListener('change', e => { gridCols = Math.max(1, Math.min(12, Number(e.target.value)||1)); renderStageGrid(); });
$('#gridRows')?.addEventListener('change', e => { gridRows = Math.max(1, Math.min(12, Number(e.target.value)||1)); renderStageGrid(); });
$('#gridClearBtn')?.addEventListener('click', () => { gridCells = {}; renderStageGrid(); });

