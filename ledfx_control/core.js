const IS_SERVED_FROM_LEDFX = location.protocol.startsWith('http') && (location.pathname === '/control' || location.pathname === '/dj');
let HOST = IS_SERVED_FROM_LEDFX ? location.host : (localStorage.getItem('ledfx_host') || '');
let effectTypes = [];
let virtualsCache = {};
let devicesCache = {};
let _tubeDevsCache = null;
let _tubeDevsCacheSource = null;
let _tubeDevsCacheDevCount = -1;
let _tubeDevsCacheAt = 0;
function invalidateTubeDevicesCache(){
  _tubeDevsCache = null;
  _tubeDevsCacheSource = null;
  _tubeDevsCacheDevCount = -1;
  _tubeDevsCacheAt = 0;
}
function getTubeDevices(){
  const src = (typeof devicesCache !== 'undefined' && devicesCache) ? devicesCache : {};
  const now = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
  const devCount = Object.keys(src).length;
  if(_tubeDevsCache && _tubeDevsCache.length && _tubeDevsCacheSource === src && devCount === _tubeDevsCacheDevCount && (now - _tubeDevsCacheAt) < 500){
    return _tubeDevsCache;
  }
  _tubeDevsCache = Object.entries(src)
    .filter(([, d]) => d && d.type !== 'dummy' && d.type !== 'dmx_usb')
    .sort((a, b) => (a[1]?.config?.name || a[0]).localeCompare(b[1]?.config?.name || b[0], undefined, {numeric:true, sensitivity:'base'}));
  _tubeDevsCacheSource = src;
  _tubeDevsCacheDevCount = devCount;
  _tubeDevsCacheAt = now;
  return _tubeDevsCache;
}
document.getElementById('host').value = HOST;

const $ = s => document.querySelector(s);
function toast(msg, err){
  const t = $('#toast'); t.textContent = msg; t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(t._h); t._h = setTimeout(()=>t.classList.remove('show'), 2600);
}
let palettePartyOn = localStorage.getItem('ledfx_palette_party') !== '0';
window.palettePartyEnabled = () => palettePartyOn;

function eggToast(msg, ms = 5500){
  const t = $('#eggToast') || $('#toast');
  if(!t) return;
  t.textContent = msg;
  t.className = t.id === 'eggToast' ? 'egg-toast show' : 'toast show';
  clearTimeout(t._h);
  t._h = setTimeout(()=>t.classList.remove('show'), ms);
}
window.eggToast = eggToast;
function setConnected(on){
  $('#dot').classList.toggle('on', on);
  $('#statusText').textContent = on ? 'connected · ' + HOST : 'disconnected';
}
function _apiProto(){
  return (typeof location !== 'undefined' && location.protocol === 'https:') ? 'https' : 'http';
}
async function api(path, opts){
  const t0=performance.now();
  let res;
  try{
    res = await fetch(`${_apiProto()}://${HOST}/api${path}`, {
      headers: {'Content-Type':'application/json'},
      ...opts
    });
  }catch(err){
    if(err?.name === 'AbortError') throw err;
    setConnected(false);
    logCall(path, opts?.method||'GET', 'NET', Math.round(performance.now()-t0));
    throw err;
  }
  const raw = await res.text();
  logCall(path, opts?.method||'GET', res.status, Math.round(performance.now()-t0));
  let data = {};
  try{ data = raw ? JSON.parse(raw) : {}; }catch(e){ console.error('Non-JSON response from', path, raw); }
  if(!res.ok || data.status === 'failed'){
    console.error('LedFx API error', path, opts?.method||'GET', res.status, data);
    throw new Error(data.payload?.reason || data.reason || data.error || `${res.status} ${res.statusText}`);
  }
  return data;
}

$('#connectBtn').addEventListener('click', () => connect());
$('#host').addEventListener('keydown', e => { if(e.key === 'Enter') connect(); });
function showUiModal({ title = 'Confirm', message = '', promptMode = false, defaultValue = '', okText = 'OK', danger = false } = {}){
  return new Promise(resolve => {
    const backdrop = $('#uiModal');
    const titleEl = $('#uiModalTitle');
    const msgEl = $('#uiModalMsg');
    const inEl = $('#uiModalIn');
    const okBtn = $('#uiModalOk');
    const cancelBtn = $('#uiModalCancel');
    if(!backdrop || !okBtn || !cancelBtn){
      resolve(promptMode ? prompt(message, defaultValue) : confirm(message));
      return;
    }
    titleEl.textContent = title;
    msgEl.textContent = message;
    inEl.hidden = !promptMode;
    inEl.value = promptMode ? String(defaultValue ?? '') : '';
    okBtn.textContent = okText;
    okBtn.style.background = danger ? 'var(--bad)' : '';
    okBtn.style.borderColor = danger ? 'var(--bad)' : '';
    okBtn.style.color = danger ? '#fff' : '';
    backdrop.hidden = false;
    const cleanup = val => {
      backdrop.hidden = true;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      backdrop.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onOk = () => cleanup(promptMode ? inEl.value : true);
    const onCancel = () => cleanup(promptMode ? null : false);
    const onBackdrop = e => { if(e.target === backdrop) onCancel(); };
    const onKey = e => {
      if(e.key === 'Escape'){ e.preventDefault(); onCancel(); }
      else if(e.key === 'Enter'){ e.preventDefault(); onOk(); }
    };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    backdrop.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
    if(promptMode){ inEl.focus(); inEl.select(); } else okBtn.focus();
  });
}
function uiConfirm(message, opts = {}){
  return showUiModal({ title: opts.title || 'Confirm', message, promptMode: false, okText: opts.okText || 'Confirm', danger: !!opts.danger });
}
function uiPrompt(message, defaultValue = '', opts = {}){
  return showUiModal({ title: opts.title || 'Input', message, promptMode: true, defaultValue, okText: opts.okText || 'OK' });
}
window.uiConfirm = uiConfirm;
window.uiPrompt = uiPrompt;

async function refreshAfterConfigReload(){
  await Promise.all([loadLayouts(), loadScenes(), loadVirtuals(), loadDevices(), typeof loadAudioConfig === 'function' ? loadAudioConfig(true) : null, typeof loadGenrePacks === 'function' ? loadGenrePacks() : null, typeof loadPalettes === 'function' ? loadPalettes() : null, typeof loadLiveSettings === 'function' ? loadLiveSettings() : null, typeof loadLiveState === 'function' ? loadLiveState() : null, loadConfigFiles(), loadConfigBackups()]);
  if(typeof loadDmxState === 'function') await loadDmxState();
  if(typeof renderDmxVirtuals === 'function') renderDmxVirtuals();
  if(typeof multiPreviewKey !== 'undefined') multiPreviewKey = '';
  renderDeckTabs();
  renderScenes();
  if(typeof refreshSceneDesignerIfVisible === 'function') refreshSceneDesignerIfVisible();
}

function formatCfgBytes(bytes){
  if(!bytes) return '0 B';
  if(bytes < 1024) return `${bytes} B`;
  if(bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerJsonDownload(filename, content){
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let _pendingImportTarget = '';

function openCfgFilePicker(targetFilename){
  const picker = $('#cfgFilePicker');
  if(!picker) return;
  _pendingImportTarget = targetFilename;
  picker.value = '';
  picker.click();
}

$('#cfgFilePicker')?.addEventListener('change', async e => {
  const file = e.target.files && e.target.files[0];
  const target = _pendingImportTarget;
  _pendingImportTarget = '';
  if(!file || !target) return;
  let parsed;
  try{
    const text = await file.text();
    parsed = JSON.parse(text);
  }catch(err){
    toast('Invalid JSON file: ' + err.message, true);
    return;
  }
  const label = target === 'full' ? 'the full configuration (all split files)' : target;
  const ok = await uiConfirm(
    `Load "${file.name}" into ${label}? Current data in ${label} will be replaced.`,
    { title: target === 'full' ? 'Load Full Config' : `Load ${target}`, okText: 'Load' }
  );
  if(!ok) return;
  try{
    const res = await api('/config', {
      method: 'POST',
      body: JSON.stringify({ action: 'file_import', filename: target, data: parsed })
    });
    toast(res.message || `Loaded ${target}`);
    if(Array.isArray(res.files)) renderConfigFiles(res);
    await refreshAfterConfigReload();
  }catch(err){
    toast(`Load ${target} failed: ` + err.message, true);
  }
});

function renderConfigFiles(res){
  const box = $('#cfgFilesList');
  if(!box) return;
  const dirEl = $('#cfgDirPath');
  if(dirEl && res?.config_dir) dirEl.textContent = res.config_dir;
  const safeEl = $('#cfgSafeBadge');
  if(safeEl){
    safeEl.hidden = !res?.read_only;
    if(res?.error) safeEl.title = res.error;
  }
  const list = Array.isArray(res?.files) ? res.files : [];
  if(!list.length){
    box.innerHTML = '<div class="status">No config files reported.</div>';
    return;
  }
  const portable = list.filter(f => f.portable);
  const local = list.filter(f => !f.portable);

  const renderCard = f => {
    const dt = f.mtime ? new Date(f.mtime * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'not on disk';
    const sz = f.exists ? formatCfgBytes(f.size) : 'missing';
    const tagCls = f.portable ? 'portable' : 'local';
    const tagTxt = f.portable ? 'Portable' : 'Local';
    const loadBtn = f.portable
      ? `<button type="button" class="btn" data-cfg-load="${escHtml(f.filename)}" title="Load a JSON file into ${escHtml(f.filename)}">Load…</button>`
      : '';
    return `<div class="cfg-file-card${f.portable ? '' : ' is-local'}">
      <div class="cfg-file-top">
        <div class="cfg-file-title">
          <span class="cfg-file-name">${escHtml(f.filename)}</span>
          <span class="cfg-file-sub">${escHtml(f.label)} · ${escHtml(f.summary || '')}</span>
        </div>
        <span class="cfg-file-tag ${tagCls}">${tagTxt}</span>
      </div>
      <div class="cfg-file-bottom">
        <span class="cfg-file-meta">${escHtml(sz)} · ${escHtml(dt)}</span>
        <div class="cfg-file-btns">
          <button type="button" class="btn" data-cfg-reload="${escHtml(f.filename)}" title="Hot-reload ${escHtml(f.filename)} from disk">↻ Reload</button>
          ${loadBtn}
          <button type="button" class="btn" data-cfg-dl="${escHtml(f.filename)}" title="Download ${escHtml(f.filename)}">↓ Save</button>
        </div>
      </div>
    </div>`;
  };

  let html = '';
  if(portable.length){
    html += `<div><div class="cfg-group-lbl">Portable Domain Files (sync across laptops)</div><div class="cfg-files-grid">${portable.map(renderCard).join('')}</div></div>`;
  }
  if(local.length){
    html += `<div><div class="cfg-group-lbl">Machine-Local Settings</div><div class="cfg-files-grid">${local.map(renderCard).join('')}</div></div>`;
  }
  box.innerHTML = html;

  box.querySelectorAll('[data-cfg-reload]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const fn = btn.dataset.cfgReload;
      if(!fn) return;
      try{
        const r = await api('/config', { method: 'POST', body: JSON.stringify({ action: 'file_reload', filename: fn }) });
        toast(r.message || `Reloaded ${fn}`);
        await refreshAfterConfigReload();
      }catch(e){
        toast(`Reload ${fn} failed: ` + e.message, true);
      }
    });
  });
  box.querySelectorAll('[data-cfg-load]').forEach(btn => {
    btn.addEventListener('click', () => {
      const fn = btn.dataset.cfgLoad;
      if(fn) openCfgFilePicker(fn);
    });
  });
  box.querySelectorAll('[data-cfg-dl]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const fn = btn.dataset.cfgDl;
      if(!fn) return;
      try{
        const r = await api('/config', { method: 'POST', body: JSON.stringify({ action: 'file_download', filename: fn }) });
        triggerJsonDownload(r.filename || fn, r.content || '');
        toast(`Downloaded ${r.filename || fn}`);
      }catch(e){
        toast(`Download ${fn} failed: ` + e.message, true);
      }
    });
  });
}

async function loadConfigFiles(){
  try{
    const res = await api('/config', { method: 'POST', body: JSON.stringify({ action: 'files_list' }) });
    renderConfigFiles(res);
  }catch(e){
    const box = $('#cfgFilesList');
    if(box) box.innerHTML = `<div class="status">Failed to load config files: ${escHtml(e.message)}</div>`;
  }
}
window.loadConfigFiles = loadConfigFiles;

$('#cfgFilesRefreshBtn')?.addEventListener('click', loadConfigFiles);
$('#cfgImportFullBtn')?.addEventListener('click', () => openCfgFilePicker('full'));
$('#cfgExportFullBtn')?.addEventListener('click', async () => {
  try{
    const r = await api('/config', { method: 'POST', body: JSON.stringify({ action: 'file_download', filename: 'full' }) });
    triggerJsonDownload(r.filename || 'ledfx-config.json', r.content || '');
    toast(`Exported ${r.filename || 'ledfx-config.json'}`);
  }catch(e){
    toast('Export full config failed: ' + e.message, true);
  }
});

$('#reloadConfigBtn')?.addEventListener('click', async e => {
  try{
    const res = await api('/config', { method: 'POST', body: JSON.stringify({ action: 'reload' }) });
    if(e.shiftKey) eggToast('Config reloaded with extra bass 🔊');
    else toast(res.payload?.reason || 'Reloaded all config files from disk');
    await refreshAfterConfigReload();
  }catch(err){
    toast('Reload config failed: ' + err.message, true);
  }
});

function renderConfigBackups(list){
  const box = $('#cfgBackupList');
  if(!box) return;
  if(!Array.isArray(list) || !list.length){
    box.innerHTML = '<span class="status">No snapshots saved yet.</span>';
    return;
  }
  box.innerHTML = list.map(b => {
    const dt = b.mtime ? new Date(b.mtime * 1000).toLocaleString() : '';
    const kb = b.size ? formatCfgBytes(b.size) : '';
    return `<div class="row2" style="justify-content:space-between;padding:5px 8px;border:1px solid var(--line);border-radius:8px;margin-bottom:5px;background:var(--panel2)">
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
        <strong style="font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace">${escHtml(b.filename)}</strong>
        <span class="status">${escHtml(dt)}${kb ? ' · ' + kb : ''}</span>
      </div>
      <div style="display:flex;gap:6px">
        <button type="button" class="btn" data-bk-dl="${escHtml(b.filename)}">↓ Save</button>
        <button type="button" class="btn" data-bk-restore="${escHtml(b.filename)}">Restore</button>
        <button type="button" class="btn" style="color:var(--bad)" data-bk-del="${escHtml(b.filename)}">Delete</button>
      </div>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-bk-dl]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const fn = btn.dataset.bkDl;
      if(!fn) return;
      try{
        const res = await api('/config', { method: 'POST', body: JSON.stringify({ action: 'backup_download', filename: fn }) });
        triggerJsonDownload(res.filename || fn, res.content || '');
        toast(`Downloaded ${fn}`);
      }catch(e){
        toast('Download backup failed: ' + e.message, true);
      }
    });
  });
  box.querySelectorAll('[data-bk-restore]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const fn = btn.dataset.bkRestore;
      if(!fn || !(await uiConfirm(`Restore all config files from snapshot "${fn}"? Current unsaved changes will be overwritten.`, { title: 'Restore Snapshot', okText: 'Restore' }))) return;
      try{
        const res = await api('/config', { method: 'POST', body: JSON.stringify({ action: 'backup_restore', filename: fn }) });
        toast(res.payload?.reason || `Restored ${fn}`);
        await refreshAfterConfigReload();
      }catch(e){
        toast('Restore failed: ' + e.message, true);
      }
    });
  });
  box.querySelectorAll('[data-bk-del]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const fn = btn.dataset.bkDel;
      if(!fn || !(await uiConfirm(`Delete snapshot "${fn}"?`, { title: 'Delete Snapshot', okText: 'Delete', danger: true }))) return;
      try{
        const res = await api('/config', { method: 'POST', body: JSON.stringify({ action: 'backup_delete', filename: fn }) });
        renderConfigBackups(res.backups || []);
        toast(`Deleted ${fn}`);
      }catch(e){
        toast('Delete snapshot failed: ' + e.message, true);
      }
    });
  });
}

async function loadConfigBackups(){
  try{
    const res = await api('/config', { method: 'POST', body: JSON.stringify({ action: 'backup_list' }) });
    renderConfigBackups(res.backups || []);
  }catch(e){
    const box = $('#cfgBackupList');
    if(box) box.innerHTML = `<span class="status">Failed to load backups: ${escHtml(e.message)}</span>`;
  }
}
window.loadConfigBackups = loadConfigBackups;

$('#cfgBackupRefreshBtn')?.addEventListener('click', loadConfigBackups);
$('#cfgBackupCreateBtn')?.addEventListener('click', async () => {
  const lbl = ($('#cfgBackupLabel')?.value || '').trim();
  try{
    const res = await api('/config', { method: 'POST', body: JSON.stringify({ action: 'backup_create', label: lbl }) });
    if($('#cfgBackupLabel')) $('#cfgBackupLabel').value = '';
    renderConfigBackups(res.backups || []);
    if(lbl.toLowerCase().includes('final')) eggToast(`Saved ${res.filename || ''}! (Definitely the final one 😉)`);
    else toast(`Saved snapshot ${res.filename || ''}`);
  }catch(e){
    toast('Save snapshot failed: ' + e.message, true);
  }
});

// Harmless UI-only easter eggs
window._raveStats = { drops: 0, smoke: 0, strobes: 0, startedAt: Date.now() };
(function initEasterEggs(){
  // 1. Secret theme mode: Ctrl+Alt+B or triple-click Audio badge (randomized N++-style pool)
  const secretThemes = [
    { cls: 'berghain-mode', msg: 'Berghain Mode — Heute leider nicht.' },
    { cls: 'afterhour-neon', msg: 'Afterhour Neon unlocked ✨' },
    { cls: 'vaporwave-mode', msg: 'Vaporwave Mode 🌴' },
    { cls: 'terminal-mode', msg: 'CRT Terminal Mode 📟' },
    { cls: 'darkroom-mode', msg: 'Darkroom Red Mode 🔴' },
    { cls: 'npp-gold', msg: 'Gold Rush ✨' },
    { cls: 'npp-gameboy', msg: 'Gameboy DMG 🕹️' },
    { cls: 'npp-blueprint', msg: 'Blueprint 📐' },
    { cls: 'npp-inverted', msg: 'Inverted Daylight ☀️' },
    { cls: 'npp-toxic', msg: 'Toxic Acid ☣️' },
    { cls: 'npp-sunset', msg: 'Outrun Sunset 🌅' },
    { cls: 'npp-arctic', msg: 'Arctic Ice ❄️' },
  ];
  let themeQueue = [];
  let activeThemeCls = '';
  const clearSecretThemes = () => {
    for(const t of secretThemes) document.body.classList.remove(t.cls);
    activeThemeCls = '';
  };
  const cycleTheme = (reset = false) => {
    if(reset){
      clearSecretThemes();
      toast('Back to normal UI');
      return;
    }
    if(!themeQueue.length){
      themeQueue = [...secretThemes];
      for(let i = themeQueue.length - 1; i > 0; i--){
        const j = Math.floor(Math.random() * (i + 1));
        [themeQueue[i], themeQueue[j]] = [themeQueue[j], themeQueue[i]];
      }
      themeQueue.push({ cls: '', msg: 'Back to normal UI' });
    }
    const next = themeQueue.shift();
    clearSecretThemes();
    if(next.cls){
      document.body.classList.add(next.cls);
      activeThemeCls = next.cls;
      eggToast(next.msg);
    }else{
      toast(next.msg);
    }
  };
  document.addEventListener('keydown', e => {
    if(e.ctrlKey && e.altKey && (e.key === 'b' || e.key === 'B')){
      e.preventDefault();
      cycleTheme(e.shiftKey);
    }
  });
  let audioClicks = [];
  $('#stAudio')?.addEventListener('click', () => {
    const now = Date.now();
    audioClicks = audioClicks.filter(t => now - t < 1200);
    audioClicks.push(now);
    if(audioClicks.length >= 3){ audioClicks = []; cycleTheme(); }
  });

  // 2. Triple-click VU bar -> 10s rainbow VU
  let vuClicks = [];
  let vuTimer = null;
  $('#eFill')?.parentElement?.addEventListener('click', () => {
    const now = Date.now();
    vuClicks = vuClicks.filter(t => now - t < 1200);
    vuClicks.push(now);
    if(vuClicks.length >= 3){
      vuClicks = [];
      const bar = $('#eFill')?.parentElement;
      if(bar){
        bar.classList.add('vu-rainbow');
        eggToast('🌈 Rainbow VU (10s)');
        clearTimeout(vuTimer);
        vuTimer = setTimeout(() => bar.classList.remove('vu-rainbow'), 10000);
      }
    }
  });

  // 3. Double-click Diagnostics heading -> Matrix log styling
  document.querySelectorAll('#pane-diag h2').forEach(h => {
    if(h.textContent.trim().toLowerCase() === 'diagnostics'){
      h.style.cursor = 'pointer';
      h.addEventListener('dblclick', () => {
        const log = $('#log');
        if(log){
          const on = log.classList.toggle('matrix-log');
          if(on) eggToast('Wake up, Neo…');
          else toast('Matrix mode OFF');
        }
      });
    }
  });

  // 4. Blackout panic counter (6 clicks in 10s)
  let boClicks = [];
  $('#stBlackoutBtn')?.addEventListener('click', () => {
    const now = Date.now();
    boClicks = boClicks.filter(t => now - t < 10000);
    boClicks.push(now);
    if(boClicks.length >= 6){
      boClicks = [];
      eggToast('Congrats, you invented manual strobe');
    }
  });

  // 5. Triple-click Main tab -> Session Rave Stats
  $('#energyDropBtn')?.addEventListener('pointerdown', () => { if(window._raveStats) window._raveStats.drops++; });
  let mainClicks = [];
  document.querySelector('#tabs button[data-t="main"]')?.addEventListener('click', () => {
    const now = Date.now();
    mainClicks = mainClicks.filter(t => now - t < 1200);
    mainClicks.push(now);
    if(mainClicks.length >= 3){
      mainClicks = [];
      const mins = Math.max(1, Math.round((Date.now() - window._raveStats.startedAt) / 60000));
      uiConfirm(
        `Session time: ${mins} min\nDrops fired: ${window._raveStats.drops}\nSmoke puffs: ${window._raveStats.smoke}\nStrobe hits: ${window._raveStats.strobes}`,
        { title: '🎛️ Session Rave Stats', okText: 'Nice' }
      );
    }
  });

  // 6. Recurring hydration reminder (every 2h, or every 1h between 03:00 and 06:00)
  const scheduleHydration = () => {
    const hr = new Date().getHours();
    const afterhours = hr >= 3 && hr < 6;
    setTimeout(() => {
      eggToast(afterhours ? 'Hydration check 💧 (afterhours edition)' : 'Hydration check 💧', 5500);
      scheduleHydration();
    }, (afterhours ? 1 : 2) * 60 * 60 * 1000);
  };
  scheduleHydration();

  // 6b. Palette weather easter egg (ice / lava / rainbow / forest / acid / vamp / ocean)
  const weatherClasses = ['weather-ice','weather-lava','weather-rainbow','weather-forest','weather-acid','weather-vamp','weather-ocean'];
  const weatherMsgs = {
    ice: '❄️ Sub-Zero Mode — Stay frosty!',
    lava: '🌋 Floor is Lava!',
    rainbow: '🌈 Disco / Miami Spectrum!',
    forest: '🌿 Into the Dark Forest',
    acid: '☣️ Acid Bath Activated!',
    vamp: '🧛 Midnight Noir Mode',
    ocean: '🌊 Deep Sea Dive',
  };
  let curWeather = '';
  let weatherEl = null;
  let weatherTimer = null;
  let nyanEl = null;
  window.setPaletteWeather = mode => {
    if(!palettePartyOn) mode = '';
    if(mode === curWeather) return;
    curWeather = mode || '';
    document.body.classList.remove(...weatherClasses);
    clearTimeout(weatherTimer);
    if(weatherEl){ weatherEl.remove(); weatherEl = null; }
    if(nyanEl){ nyanEl.remove(); nyanEl = null; }
    if(!curWeather) return;
    document.body.classList.add('weather-' + curWeather);
    const host = document.querySelector('.hdr-brand');
    if(host && (curWeather === 'rainbow' || curWeather === 'vamp' || curWeather === 'ocean')){
      nyanEl = document.createElement('div');
      nyanEl.className = 'nyan-wrap';
      if(curWeather === 'rainbow'){
        nyanEl.innerHTML = `<div class="nyan-trail"></div><svg class="nyan-cat" viewBox="0 0 34 24" shape-rendering="crispEdges"><rect x="4" y="4" width="20" height="16" fill="#f9a8d4" stroke="#f5d0a9" stroke-width="2"/><rect x="8" y="7" width="2" height="2" fill="#ec4899"/><rect x="14" y="9" width="2" height="2" fill="#ef4444"/><rect x="10" y="13" width="2" height="2" fill="#ec4899"/><rect x="18" y="12" width="2" height="2" fill="#f43f5e"/><rect x="20" y="7" width="11" height="11" rx="2" fill="#9ca3af"/><polygon points="21,7 23,2 25,7" fill="#9ca3af"/><polygon points="27,7 29,2 31,7" fill="#9ca3af"/><rect x="23" y="10" width="2" height="2" fill="#111"/><rect x="28" y="10" width="2" height="2" fill="#111"/><rect x="22" y="13" width="2" height="2" fill="#f472b6"/><rect x="29" y="13" width="2" height="2" fill="#f472b6"/><rect x="25" y="13" width="3" height="1" fill="#111"/><rect x="6" y="20" width="3" height="3" fill="#9ca3af"/><rect x="19" y="20" width="3" height="3" fill="#9ca3af"/><rect x="1" y="11" width="4" height="3" fill="#9ca3af"/></svg>`;
      }else if(curWeather === 'vamp'){
        nyanEl.innerHTML = `<svg class="nyan-cat" viewBox="0 0 34 20" shape-rendering="crispEdges"><polygon points="2,10 10,3 13,9 17,6 21,9 24,3 32,10 25,14 21,11 17,15 13,11 9,14" fill="#e11d48"/><rect x="14" y="9" width="2" height="2" fill="#fff"/><rect x="18" y="9" width="2" height="2" fill="#fff"/></svg>`;
      }else if(curWeather === 'ocean'){
        nyanEl.innerHTML = `<svg class="nyan-cat" style="width:28px;height:24px" viewBox="0 0 28 24" shape-rendering="crispEdges"><rect x="4" y="2" width="18" height="14" rx="2" fill="#facc15" stroke="#ca8a04" stroke-width="1"/><rect x="7" y="4" width="2" height="2" fill="#ca8a04"/><rect x="17" y="5" width="2" height="2" fill="#ca8a04"/><rect x="8" y="6" width="4" height="4" fill="#fff"/><rect x="14" y="6" width="4" height="4" fill="#fff"/><rect x="10" y="7" width="2" height="2" fill="#0284c7"/><rect x="16" y="7" width="2" height="2" fill="#0284c7"/><rect x="12" y="10" width="2" height="1" fill="#facc15"/><rect x="9" y="12" width="8" height="2" fill="#7f1d1d"/><rect x="11" y="12" width="2" height="2" fill="#fff"/><rect x="14" y="12" width="2" height="2" fill="#fff"/><rect x="4" y="16" width="18" height="2" fill="#fff"/><rect x="12" y="16" width="2" height="3" fill="#dc2626"/><rect x="4" y="18" width="18" height="3" fill="#78350f"/><rect x="7" y="21" width="2" height="3" fill="#facc15"/><rect x="17" y="21" width="2" height="3" fill="#facc15"/></svg><svg class="nyan-cat" style="width:20px;height:20px;margin-left:14px" viewBox="0 0 20 20" shape-rendering="crispEdges"><path d="M3,10 C3,4 17,4 17,10 Z" fill="#f472b6"/><rect x="6" y="6" width="2" height="2" fill="#be185d"/><rect x="12" y="7" width="2" height="2" fill="#be185d"/><rect x="5" y="10" width="2" height="7" fill="#f9a8d4"/><rect x="9" y="10" width="2" height="8" fill="#f9a8d4"/><rect x="13" y="10" width="2" height="6" fill="#f9a8d4"/></svg>`;
        if(Math.random() < 0.35){
          const quotes = ["I'm ready! 🍍", 'Is mayonnaise an instrument? 🎺', 'Bikini Bottom Rave 🪼', 'Imagination ✨🍍'];
          eggToast(quotes[Math.floor(Math.random() * quotes.length)], 3000);
        }
      }
      host.appendChild(nyanEl);
    }
    if(curWeather !== 'vamp'){
      weatherEl = document.createElement('div');
      weatherEl.className = 'weather-fx';
      const prismCols = ['#ef4444','#f59e0b','#eab308','#22c55e','#06b6d4','#6366f1','#ec4899'];
      const count = 14;
      for(let i = 0; i < count; i++){
        const p = document.createElement('span');
        if(curWeather === 'ice'){
          p.className = 'w-flake';
          p.textContent = i % 3 === 0 ? '❄' : (i % 3 === 1 ? '❅' : '✦');
          p.style.fontSize = (12 + (i % 4) * 4) + 'px';
        }else if(curWeather === 'lava'){
          p.className = 'w-ember';
          const sz = 5 + (i % 4) * 2;
          p.style.width = sz + 'px'; p.style.height = sz + 'px';
        }else if(curWeather === 'rainbow'){
          p.className = 'w-prism';
          const c = prismCols[i % prismCols.length];
          p.style.width = (7 + (i % 3) * 3) + 'px'; p.style.height = (7 + (i % 3) * 3) + 'px';
          p.style.background = c; p.style.color = c;
        }else if(curWeather === 'forest'){
          if(i % 3 === 0){
            p.className = 'w-flake';
            p.textContent = i % 6 === 0 ? '🍃' : '🌿';
            p.style.fontSize = (13 + (i % 3) * 4) + 'px';
          }else{
            p.className = 'w-firefly';
            p.style.top = (12 + (i * 6.7) % 78) + 'vh';
          }
        }else if(curWeather === 'acid' || curWeather === 'ocean'){
          if(curWeather === 'ocean' && i % 4 === 0){
            p.className = 'w-flower';
            p.textContent = i % 8 === 0 ? '🍍' : '✿';
            p.style.color = i % 3 === 0 ? '#f472b6' : (i % 3 === 1 ? '#facc15' : '#a855f7');
          }else{
            p.className = curWeather === 'acid' ? 'w-acid' : 'w-bubble';
            const sz = 7 + (i % 4) * 4;
            p.style.width = sz + 'px'; p.style.height = sz + 'px';
          }
        }
        p.style.left = ((i * 7.1 + (i % 3) * 1.9) % 96) + 'vw';
        p.style.animationDuration = (4.8 + (i % 5) * 1.3) + 's';
        p.style.animationDelay = (-i * 0.65) + 's';
        weatherEl.appendChild(p);
      }
      document.body.appendChild(weatherEl);
      weatherTimer = setTimeout(() => {
        if(!weatherEl) return;
        weatherEl.style.transition = 'opacity 1.2s ease-out';
        weatherEl.style.opacity = '0';
        const el = weatherEl;
        weatherTimer = setTimeout(() => { el.remove(); if(weatherEl === el) weatherEl = null; }, 1250);
      }, 15000);
    }
  };
  let policeEl = null, policeTimer = null;
  window.triggerPoliceFlash = (ms = 2600) => {
    if(!policeEl){
      policeEl = document.createElement('div');
      policeEl.className = 'police-overlay';
      document.body.appendChild(policeEl);
    }
    clearTimeout(policeTimer);
    policeTimer = setTimeout(() => {
      if(policeEl){ policeEl.remove(); policeEl = null; }
    }, ms);
  };

  // 7. Secret DVD Bounce screensaver (Ctrl+Alt+D or 10 min idle)
  let dvdEl = null, dvdRaf = 0, idleTimer = null;
  const dvdColors = ['#f59e0b','#ec4899','#06b6d4','#22c55e','#a855f7','#ef4444'];
  const stopDvd = () => {
    if(dvdRaf){ cancelAnimationFrame(dvdRaf); dvdRaf = 0; }
    if(dvdEl){ dvdEl.remove(); dvdEl = null; }
  };
  const startDvd = () => {
    if(dvdEl) return;
    dvdEl = document.createElement('div');
    dvdEl.className = 'dvd-bounce';
    dvdEl.textContent = 'LedFx';
    document.body.appendChild(dvdEl);
    let x = 80, y = 80, vx = 2.4, vy = 1.9, ci = 0;
    const step = () => {
      if(!dvdEl) return;
      const w = dvdEl.offsetWidth || 90, h = dvdEl.offsetHeight || 38;
      x += vx; y += vy;
      let hitX = false, hitY = false;
      if(x <= 0 || x + w >= window.innerWidth){ vx = -vx; x = Math.max(0, Math.min(window.innerWidth - w, x)); hitX = true; }
      if(y <= 0 || y + h >= window.innerHeight){ vy = -vy; y = Math.max(0, Math.min(window.innerHeight - h, y)); hitY = true; }
      if(hitX || hitY){
        ci = (ci + 1) % dvdColors.length;
        dvdEl.style.borderColor = dvdColors[ci];
        dvdEl.style.color = dvdColors[ci];
        dvdEl.style.boxShadow = `0 0 24px ${dvdColors[ci]}88`;
        if(hitX && hitY) eggToast('CORNER HIT! 🎯');
      }
      dvdEl.style.left = x + 'px';
      dvdEl.style.top = y + 'px';
      dvdRaf = requestAnimationFrame(step);
    };
    dvdRaf = requestAnimationFrame(step);
  };
  const resetIdle = () => {
    stopDvd();
    clearTimeout(idleTimer);
    idleTimer = setTimeout(startDvd, 10 * 60 * 1000);
  };
  ['pointerdown','keydown'].forEach(ev => document.addEventListener(ev, e => {
    if(ev === 'keydown' && e.ctrlKey && e.altKey && (e.key === 'd' || e.key === 'D')){
      e.preventDefault();
      if(dvdEl) stopDvd(); else startDvd();
      return;
    }
    resetIdle();
  }, { passive: false }));
  resetIdle();

  const syncPalettePartyBtn = () => {
    const b = $('#easterEggsBtn');
    if(!b) return;
    b.classList.toggle('on', palettePartyOn);
    b.textContent = palettePartyOn ? 'Palette Party: ON' : 'Palette Party: OFF';
  };
  syncPalettePartyBtn();
  $('#easterEggsBtn')?.addEventListener('click', () => {
    palettePartyOn = !palettePartyOn;
    localStorage.setItem('ledfx_palette_party', palettePartyOn ? '1' : '0');
    syncPalettePartyBtn();
    if(!palettePartyOn) window.setPaletteWeather('');
    toast(`Palette Party ${palettePartyOn ? 'ON' : 'OFF'}`);
  });
})();

let serverInfo = null;
let silenceSceneState = { enabled: false, scene_id: null, timeout_seconds: 5, state: 'normal', silence_scene_active: false, timeout_pending: false };
let _silenceSaveT = null;

function renderBuildVersion(info){
  const el = $('#stBuildVersion');
  if(!el) return;
  if(!info){ el.textContent = '—'; return; }
  const ver = info.version ? `v${info.version}` : 'LedFx';
  const rawSha = (info.git_sha || (info.github_sha && info.github_sha !== 'unknown' ? info.github_sha : '') || '').trim();
  const sha = rawSha ? rawSha.slice(0, 7) : '';
  const uiTag = (() => {
    const src = document.querySelector('script[src*="ledfx_control/core.js"]')?.getAttribute('src') || '';
    const m = src.match(/[?&]v=([^&]+)/);
    return m ? m[1] : '';
  })();
  const parts = [ver];
  if(sha) parts.push(`git ${sha}`);
  if(uiTag) parts.push(`UI ${uiTag}`);
  el.textContent = parts.join(' · ');
}

function syncSilenceSceneUI(){
  const st = silenceSceneState || {};
  const enBtn = $('#silenceEnableBtn');
  if(enBtn){
    enBtn.classList.toggle('on', !!st.enabled);
    enBtn.textContent = st.enabled ? 'Enabled' : 'Disabled';
  }
  const sel = $('#silenceSceneSel');
  if(sel){
    const curId = st.scene_id || '';
    const entries = Object.entries(typeof scenesCache === 'object' && scenesCache ? scenesCache : {})
      .sort((a, b) => String(a[1]?.name || a[0]).localeCompare(String(b[1]?.name || b[0])));
    const opts = ['<option value="">(None selected)</option>'];
    let found = !curId;
    for(const [id, sc] of entries){
      if(id === curId) found = true;
      opts.push(`<option value="${escHtml(id)}">${escHtml(sc?.name || id)}</option>`);
    }
    if(!found && curId){
      opts.push(`<option value="${escHtml(curId)}">${escHtml(curId)} (missing)</option>`);
    }
    sel.innerHTML = opts.join('');
    sel.value = curId;
  }
  const sl = $('#silenceTimeoutSl');
  const valEl = $('#silenceTimeoutVal');
  const secs = Math.max(1, Math.min(120, Math.round(Number(st.timeout_seconds ?? 5))));
  if(sl) sl.value = String(secs);
  if(valEl) valEl.textContent = `${secs}s`;
  const badge = $('#silenceStateBadge');
  if(badge){
    if(!st.enabled){
      badge.textContent = 'Off';
      badge.style.color = '';
      badge.style.borderColor = '';
    }else if(st.silence_scene_active){
      badge.textContent = 'Active (Silent)';
      badge.style.color = 'var(--amber)';
      badge.style.borderColor = 'var(--amber)';
    }else if(st.timeout_pending){
      badge.textContent = 'Countdown…';
      badge.style.color = 'var(--amber)';
      badge.style.borderColor = '';
    }else{
      badge.textContent = 'Armed';
      badge.style.color = 'var(--ok)';
      badge.style.borderColor = 'rgba(69,212,131,.45)';
    }
  }
}

async function saveSilenceSceneConfig(patch){
  silenceSceneState = { ...silenceSceneState, ...patch };
  syncSilenceSceneUI();
  if(!HOST) return;
  try{
    await api('/config', {
      method: 'PUT',
      body: JSON.stringify({
        silence_scene: {
          enabled: !!silenceSceneState.enabled,
          scene_id: silenceSceneState.scene_id || null,
          timeout_seconds: Number(silenceSceneState.timeout_seconds ?? 5),
        },
      }),
    });
    const info = await api('/info');
    if(info?.silence_scene){
      silenceSceneState = { ...silenceSceneState, ...info.silence_scene };
      syncSilenceSceneUI();
    }
  }catch(e){
    toast('Failed to save silence scene: ' + e.message, true);
  }
}

$('#silenceEnableBtn')?.addEventListener('click', () => {
  const next = !silenceSceneState.enabled;
  if(next && !silenceSceneState.scene_id){
    toast('Pick an Intermission Scene first', true);
    return;
  }
  saveSilenceSceneConfig({ enabled: next });
});
$('#silenceSceneSel')?.addEventListener('change', e => {
  const val = e.target.value || null;
  saveSilenceSceneConfig({ scene_id: val, enabled: val ? silenceSceneState.enabled : false });
});
$('#silenceTimeoutSl')?.addEventListener('input', e => {
  const secs = Math.max(1, Math.min(120, Math.round(Number(e.target.value) || 5)));
  silenceSceneState.timeout_seconds = secs;
  const valEl = $('#silenceTimeoutVal');
  if(valEl) valEl.textContent = `${secs}s`;
  clearTimeout(_silenceSaveT);
  _silenceSaveT = setTimeout(() => saveSilenceSceneConfig({ timeout_seconds: secs }), 260);
});

let connectRetryT = null;
async function connect(silent){
  const isSilent = silent === true;
  clearTimeout(connectRetryT);
  connectRetryT = null;
  HOST = $('#host').value.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  $('#host').value = HOST;
  if(!HOST){ if(!isSilent) toast('Enter a host:port', true); return; }
  localStorage.setItem('ledfx_host', HOST);
  try{
    const info = await api('/info');
    serverInfo = info;
    renderBuildVersion(info);
    if(info?.silence_scene){
      silenceSceneState = { ...silenceSceneState, ...info.silence_scene };
      syncSilenceSceneUI();
    }
    setConnected(true); wsSeen=0; connectWS();
    const hr = new Date().getHours();
    toast((hr >= 3 && hr < 6) ? `Connected to ${info.name} ${info.version} — Still going strong 🌙` : `Connected to ${info.name} ${info.version}`);
    await Promise.all([loadSchema(), loadGradients(), loadLayouts(), loadScenes(), loadVirtuals(), loadAudioConfig(true), loadDevices(), typeof loadGenrePacks === 'function' ? loadGenrePacks() : null, typeof loadPalettes === 'function' ? loadPalettes() : null, typeof loadLiveSettings === 'function' ? loadLiveSettings() : null, typeof loadLiveState === 'function' ? loadLiveState() : null, typeof loadSetupsAndCues === 'function' ? loadSetupsAndCues() : null, loadConfigFiles(), loadConfigBackups()]);
    if(typeof migrateLocalSceneNotesToConfig === 'function') migrateLocalSceneNotesToConfig().catch(()=>{});
    if(typeof multiPreviewKey !== 'undefined') multiPreviewKey = '';
    renderDeckTabs();
    renderScenes();
    if(typeof drawTubePreview === 'function' && !document.hidden && typeof isPreviewVisible === 'function' && isPreviewVisible()){
      drawTubePreview();
    }else if(typeof scheduleTubePreview === 'function'){
      scheduleTubePreview();
    }
    if(typeof refreshSceneDesignerIfVisible === 'function') refreshSceneDesignerIfVisible();
  }catch(e){
    setConnected(false);
    if(!isSilent) toast('Could not reach LedFx (retrying…): ' + e.message, true);
    if(HOST){
      connectRetryT = setTimeout(() => connect(true), 1200);
    }
  }
}

let effectsSchema = {};
async function loadSchema(){
  try{
    const s = await api('/schema?schemas=effects');
    effectsSchema = s.effects || s.schema || s || {};
    effectTypes = Object.keys(effectsSchema).filter(k => !['status','effects'].includes(k));
    if(!effectTypes.length) toast('No effect types found — check console (F12) for the raw schema response', true);
  }catch(e){ effectTypes = []; effectsSchema = {}; toast('Failed to load effect list: ' + e.message, true); }
}

function escHtml(s){
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

const LEDFX_GRADIENTS = {
  Rainbow: 'linear-gradient(90deg, rgb(255,0,0) 0%, rgb(255,120,0) 14%, rgb(255,200,0) 28%, rgb(0,255,0) 42%, rgb(0,199,140) 56%, rgb(0,0,255) 70%, rgb(128,0,128) 84%, rgb(255,0,178) 98%)',
  Dancefloor: 'linear-gradient(90deg, rgb(255,0,0) 0%, rgb(255,0,178) 50%, rgb(0,0,255) 100%)',
  Plasma: 'linear-gradient(90deg, rgb(0,0,255) 0%, rgb(128,0,128) 25%, rgb(255,0,0) 50%, rgb(255,40,0) 75%, rgb(255,200,0) 100%)',
  Ocean: 'linear-gradient(90deg, rgb(0,255,255) 0%, rgb(0,0,255) 100%)',
  Viridis: 'linear-gradient(90deg, rgb(128,0,128) 0%, rgb(0,0,255) 25%, rgb(0,128,128) 50%, rgb(0,255,0) 75%, rgb(255,200,0) 100%)',
  Jungle: 'linear-gradient(90deg, rgb(0,255,0) 0%, rgb(34,139,34) 50%, rgb(255,120,0) 100%)',
  Spring: 'linear-gradient(90deg, rgb(255,0,178) 0%, rgb(255,40,0) 50%, rgb(255,200,0) 100%)',
  Winter: 'linear-gradient(90deg, rgb(0,199,140) 0%, rgb(0,255,50) 100%)',
  Frost: 'linear-gradient(90deg, rgb(0,0,255) 0%, rgb(0,255,255) 33%, rgb(128,0,128) 66%, rgb(255,0,178) 99%)',
  Sunset: 'linear-gradient(90deg, rgb(0,0,128) 0%, rgb(255,120,0) 50%, rgb(255,0,0) 100%)',
  Borealis: 'linear-gradient(90deg, rgb(255,40,0) 0%, rgb(128,0,128) 33%, rgb(0,199,140) 66%, rgb(0,255,0) 99%)',
  Rust: 'linear-gradient(90deg, rgb(255,40,0) 0%, rgb(255,0,0) 100%)',
  Winamp: 'linear-gradient(90deg, rgb(0,255,0) 0%, rgb(255,200,0) 25%, rgb(255,120,0) 50%, rgb(255,40,0) 75%, rgb(255,0,0) 100%)'
};
let userGradients = {};
async function loadGradients(){
  try{
    const res = await api('/colors');
    const g = res?.gradients || {};
    if(g.builtin && typeof g.builtin === 'object') Object.assign(LEDFX_GRADIENTS, g.builtin);
    userGradients = (g.user && typeof g.user === 'object') ? g.user : {};
  }catch(e){}
}
function getSavedGradientsList(){
  const list = [];
  Object.keys(userGradients).sort((a, b) => a.localeCompare(b)).forEach(name => {
    list.push({ name, css: userGradients[name], isUser: true });
  });
  Object.keys(LEDFX_GRADIENTS).forEach(name => {
    if(!(name in userGradients)) list.push({ name, css: LEDFX_GRADIENTS[name], isUser: false });
  });
  return list;
}

// _safeCssColorVal() is provided by color-utils.js
function sceneSegmentStyle(eff){
  const c = eff?.config || {};
  if(typeof c.gradient === 'string'){
    const g = _safeCssColorVal(LEDFX_GRADIENTS[c.gradient] || c.gradient);
    if(g && /^(#|rgb|hsl|linear-gradient|radial-gradient)/i.test(g)) return `background:${g}`;
  }
  const colors = [];
  for(const [k, v] of Object.entries(c)){
    if(k === 'background_color' || typeof v !== 'string') continue;
    const sv = _safeCssColorVal(v);
    if(sv && (/^#[0-9a-f]{3,8}$/i.test(sv) || /^rgb/i.test(sv) || /^linear-gradient/i.test(sv))) colors.push(sv);
  }
  if(colors.length === 1) return `background:${colors[0]}`;
  if(colors.length > 1) return `background:linear-gradient(90deg,${colors.join(',')})`;
  const bg = _safeCssColorVal(c.background_color);
  if(bg && bg !== '#000000' && /^(#|rgb|hsl)/i.test(bg)) return `background:${bg}`;
  return 'background:linear-gradient(90deg,var(--amber),var(--amber2));opacity:.55';
}

let scenesCache = {};

function extractSceneColors(s){
  const cols = [];
  const entries = [
    ...Object.values(s?.virtuals || {}),
    ...Object.values(s?.roles || {}),
  ];
  for(const eff of entries){
    if(!eff || !eff.type || !eff.config) continue;
    for(const [k, v] of Object.entries(eff.config)){
      if(k === 'background_color' || typeof v !== 'string') continue;
      const matches = v.match(/#[0-9a-f]{3,8}|rgba?\([^)]+\)/gi);
      if(matches) cols.push(...matches);
    }
  }
  return cols.length ? cols : null;
}

const deckTagFilter = {};
const deckOrientFilter = {};
const HIDDEN_MAIN_TAGS = new Set(['break', 'drop', 'hit']);
function getSceneTags(s){
  if(!s || !s.scene_tags) return [];
  return String(s.scene_tags).split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
}
function renderTagBadges(tags){
  if(!tags.length) return '';
  return `<div class="scene-tags">${tags.map(t => `<span class="stag stag-${escHtml(t)}">${escHtml(t)}</span>`).join('')}</div>`;
}
function applyDeckTagFilter(card, tag){
  card.querySelectorAll('.tag-bar .tag-pill[data-tag]').forEach(b => b.classList.toggle('on', (b.dataset.tag || '') === tag));
  const deckId = card.dataset.deck || '';
  const orientOn = !!(deckId && deckOrientFilter[deckId]);
  const orient = (layoutsCache[deckId]?.orientation || '').toLowerCase();
  card.querySelectorAll('.lprev-scenes .scene').forEach(btn => {
    const tags = (btn.dataset.tags || '').split(',').filter(Boolean);
    const hideByTag = !!(tag && !tags.includes(tag));
    const hideByOrient = !!(orientOn && orient && btn.dataset.orientOk === '0');
    btn.hidden = hideByTag || hideByOrient;
  });
}
async function editSceneTags(sid){
  const s = scenesCache[sid];
  if(!s) return;
  const cur = getSceneTags(s).join(', ');
  const input = await uiPrompt(`Edit tags for "${s.name || sid}" (comma-separated, e.g. chill, house, dynamic, trippy):`, cur, { title: 'Edit Scene Tags', okText: 'Save' });
  if(input === null) return;
  const cleaned = [...new Set(input.split(',').map(t => t.trim().toLowerCase()).filter(Boolean))].join(',');
  try{
    await api('/scenes', {method:'POST', body: JSON.stringify({id: sid, scene_tags: cleaned})});
    s.scene_tags = cleaned;
    renderScenes();
    toast(cleaned ? `Tags saved: ${cleaned}` : 'Tags cleared');
  }catch(e){ toast('Failed to save tags: ' + e.message, true); }
}
function syncSceneDisplay(id){
  const s = scenesCache[id];
  const label = s?.name || id;
  lastScene = id;
  if($('#stScene')) $('#stScene').textContent = label;
  const cols = extractSceneColors(s);
  if(cols){
    curPalette = {name: label, colors: cols};
    if($('#stPal')) $('#stPal').textContent = label;
  }
  if(typeof syncPaletteDisplay === 'function') syncPaletteDisplay();
}

let layoutsCache = {};
let activeLayoutId = '';
let activeDeckId = '';
let mainTargetZone = '';
let layoutEditingId = '';
let layoutEditorOpen = false;
let layoutEditDevices = new Set();
let layoutEditVirtuals = new Set();
let layoutEditVirtualSets = {};
let layoutEditingSetName = '';
let layoutDraftSetMembers = new Set();
let showAllScenes = false;
let showCrossLayoutScenes = false;
let layoutEditSemanticRoles = {};

// ---- Semantic Roles & Portable Scene Resolution (mirrors ledfx/roles.py) ----
const CANONICAL_ROLES = [
  'all', 'copy', 'matrix', 'rings',
  'left', 'right', 'odd', 'even',
  'outer', 'inner', 'top', 'mid', 'bottom',
];

const ROLE_LABELS = {
  all: 'All (Span)',
  copy: 'Copy (Mirror)',
  matrix: 'Matrix (2D)',
  rings: 'Rings (Grp 4)',
  left: 'Left Wing',
  right: 'Right Wing',
  odd: 'Odd Tubes',
  even: 'Even Tubes',
  outer: 'Outer Tubes',
  inner: 'Inner Tubes',
  top: 'Top / Front',
  mid: 'Mid / Center',
  bottom: 'Bottom / Rear',
};

const ROLE_FALLBACKS = {
  all: ['all', 'copy', 'matrix'],
  copy: ['copy', 'all'],
  matrix: ['matrix', 'all'],
  rings: ['rings', 'all', 'copy'],
  left: ['left', 'odd', 'top', 'all'],
  right: ['right', 'even', 'bottom', 'all'],
  odd: ['odd', 'left', 'outer', 'all'],
  even: ['even', 'right', 'inner', 'all'],
  outer: ['outer', 'top', 'left', 'odd', 'all'],
  inner: ['inner', 'mid', 'right', 'even', 'all'],
  top: ['top', 'outer', 'left', 'all'],
  mid: ['mid', 'inner', 'all'],
  bottom: ['bottom', 'outer', 'right', 'all'],
};

const ROLE_COLLISION_PRIORITY = {
  all: 0, mid: 1, inner: 2, left: 3, odd: 4, top: 5,
  copy: 6, matrix: 7, rings: 8, right: 9, even: 10, outer: 11, bottom: 12,
};

function _entryAction(entry){
  if(!entry || typeof entry !== 'object') return 'ignore';
  if(entry.action != null) return String(entry.action);
  if(entry.type == null && entry.config == null) return 'ignore';
  return 'activate';
}

function isSceneEntryActionable(entry){
  if(!entry || typeof entry !== 'object' || !Object.keys(entry).length) return false;
  return _entryAction(entry) !== 'ignore';
}

function isPortableScene(scene){
  const roles = scene?.roles;
  if(!roles || typeof roles !== 'object') return false;
  return Object.values(roles).some(isSceneEntryActionable);
}

function _effectiveSemanticRolesInner(layoutId, profiles, visited){
  if(!layoutId || !profiles) return {};
  const profile = profiles[layoutId];
  if(!profile || visited.has(layoutId)) return {};
  visited.add(layoutId);

  const roles = {};
  const parentId = String(profile.parent_layout_id || '').trim();
  const rm = (profile.role_map && typeof profile.role_map === 'object') ? profile.role_map : {};
  const ownVirts = (profile.virtuals && typeof profile.virtuals === 'object') ? profile.virtuals : {};
  if(parentId && profiles[parentId]){
    const parentRoles = _effectiveSemanticRolesInner(parentId, profiles, visited);
    const hasRm = Object.keys(rm).length > 0;
    for(const [rName, pVid] of Object.entries(parentRoles)){
      if(rm[pVid]) roles[rName] = rm[pVid];
      else if(!hasRm && (pVid in ownVirts)) roles[rName] = pVid;
    }
  }
  const ownRoles = (profile.semantic_roles && typeof profile.semantic_roles === 'object') ? profile.semantic_roles : {};
  for(const [rName, vid] of Object.entries(ownRoles)){
    if(typeof rName === 'string' && typeof vid === 'string' && vid.trim()){
      roles[rName] = vid.trim();
    }
  }
  return roles;
}

function effectiveSemanticRoles(layoutId, profiles = layoutsCache){
  return _effectiveSemanticRolesInner(layoutId, profiles, new Set());
}

function getInheritedSemanticRoles(layoutId, profiles = layoutsCache){
  if(!layoutId || !profiles) return {};
  const profile = profiles[layoutId];
  const parentId = String(profile?.parent_layout_id || '').trim();
  if(!parentId || !profiles[parentId]) return {};
  const parentRoles = effectiveSemanticRoles(parentId, profiles);
  const rm = (profile.role_map && typeof profile.role_map === 'object') ? profile.role_map : {};
  const ownVirts = (profile.virtuals && typeof profile.virtuals === 'object') ? profile.virtuals : {};
  const hasRm = Object.keys(rm).length > 0;
  const inherited = {};
  for(const [rName, pVid] of Object.entries(parentRoles)){
    if(rm[pVid]) inherited[rName] = rm[pVid];
    else if(!hasRm && (pVid in ownVirts)) inherited[rName] = pVid;
  }
  return inherited;
}

function _deviceIsDmx(devId, devices){
  if(!devId || !devices) return false;
  const dev = devices[devId];
  return !!(dev && String(dev.type || '').toLowerCase() === 'dmx');
}

function isDmxLayoutProfile(layoutId, profile, devices = devicesCache){
  if(!profile) return false;
  if(String(profile.scene_tag || '').trim().toLowerCase() === 'dmx') return true;
  if(String(layoutId || '').toLowerCase().includes('dmx')) return true;
  if(profile.semantic_roles && Object.keys(profile.semantic_roles).length) return false;
  const pv = profile.virtuals || {};
  const vids = Object.keys(pv);
  if(vids.length){
    if(vids.every(v => v.toLowerCase().startsWith('dmx'))) return true;
    if(devices){
      const segDevs = [];
      for(const vm of Object.values(pv)){
        for(const seg of (vm?.segments || [])){
          if(Array.isArray(seg) && typeof seg[0] === 'string' && !seg[0].startsWith('gap-')){
            segDevs.push(seg[0]);
          }
        }
      }
      if(segDevs.length && segDevs.every(d => _deviceIsDmx(d, devices))) return true;
    }
  }
  return false;
}

function _virtualIsDmx(vid, { layouts = layoutsCache, virtuals = virtualsCache, devices = devicesCache } = {}){
  if(String(vid || '').toLowerCase().startsWith('dmx')) return true;
  if(layouts){
    for(const [lid, prof] of Object.entries(layouts)){
      if(prof?.virtuals && (vid in prof.virtuals) && isDmxLayoutProfile(lid, prof, devices)) return true;
    }
  }
  const lv = virtuals?.[vid];
  if(lv && Array.isArray(lv.segments) && lv.segments.length && devices){
    const segDevs = lv.segments
      .filter(s => Array.isArray(s) && typeof s[0] === 'string' && !s[0].startsWith('gap-'))
      .map(s => s[0]);
    if(segDevs.length && segDevs.every(d => _deviceIsDmx(d, devices))) return true;
  }
  return false;
}

function _extractVirtualGeometry(vid, { layouts = layoutsCache, virtuals = virtualsCache } = {}){
  const lv = virtuals?.[vid];
  if(lv?.config){
    return {
      rows: Number(lv.config.rows || 1) || 1,
      grouping: Number(lv.config.grouping || 1) || 1,
      mapping: String(lv.config.mapping || 'span') || 'span',
    };
  }
  if(layouts){
    for(const prof of Object.values(layouts)){
      const vm = prof?.virtuals?.[vid];
      if(vm){
        return {
          rows: Number(vm.rows || 1) || 1,
          grouping: Number(vm.grouping || 1) || 1,
          mapping: 'span',
        };
      }
    }
  }
  return null;
}

function inferRoleForVirtual(srcVid, opts = {}){
  const layouts = opts.layouts !== undefined ? opts.layouts : layoutsCache;
  const virtuals = opts.virtuals !== undefined ? opts.virtuals : virtualsCache;
  const devices = opts.devices !== undefined ? opts.devices : devicesCache;
  if(!srcVid || String(srcVid).startsWith('gap-')) return null;
  if(_virtualIsDmx(srcVid, { layouts, virtuals, devices })) return null;

  if(layouts){
    for(const lid of Object.keys(layouts)){
      const sem = effectiveSemanticRoles(lid, layouts);
      for(const rName of CANONICAL_ROLES){
        if(sem[rName] === srcVid) return rName;
      }
      for(const [rName, mappedVid] of Object.entries(sem)){
        if(mappedVid === srcVid) return rName;
      }
    }
  }

  const geom = _extractVirtualGeometry(srcVid, { layouts, virtuals });
  if(!geom) return null;
  if(geom.rows > 1 && geom.grouping === 1) return 'matrix';
  if(geom.mapping === 'copy') return 'copy';
  if(geom.grouping === 4) return 'rings';
  return 'all';
}

function autoDetectSemanticRolesForVirtuals(vids, opts = {}){
  const virtuals = opts.virtuals !== undefined ? opts.virtuals : virtualsCache;
  const devices = opts.devices !== undefined ? opts.devices : devicesCache;
  const detected = {};
  const list = [...(vids || [])].filter(v => v && !_virtualIsDmx(v, { layouts: opts.layouts || layoutsCache, virtuals, devices }));
  if(!list.length) return detected;

  const scoreName = (vid) => {
    const nm = String(virtuals?.[vid]?.config?.name || vid).toLowerCase();
    return `${vid.toLowerCase()} ${nm}`;
  };
  const segCount = (vid) => (virtuals?.[vid]?.segments || []).filter(s => Array.isArray(s) && s[0] && !String(s[0]).startsWith('gap-')).length;

  const nameMatchers = [
    ['top', /\b(top|front)\b|[-_]top$/],
    ['mid', /\b(mid|middle|center)\b|[-_]mid$/],
    ['bottom', /\b(bot|bottom|back|rear)\b|[-_]bot(tom)?$/],
    ['left', /\b(left|leri|li)\b|[-_]left$/],
    ['right', /\b(right|re)\b|[-_]right$/],
    ['odd', /\bodd\b|[-_]odd$/],
    ['even', /\beven\b|[-_]even$/],
    ['outer', /\bouter\b|[-_]outer$/],
    ['inner', /\binner\b|[-_]inner$/],
    ['rings', /\brings?\b|[-_]rings?$/],
    ['matrix', /\b(matrix|remap|grid|2d)\b/],
    ['copy', /\b(copy|dragonfly|mirror|sync)\b/],
  ];

  const used = new Set();
  for(const [role, re] of nameMatchers){
    if(detected[role]) continue;
    const hit = list.find(v => !used.has(v) && re.test(scoreName(v)));
    if(hit){
      detected[role] = hit;
      used.add(hit);
    }
  }

  for(const vid of list){
    if(used.has(vid)) continue;
    const geom = _extractVirtualGeometry(vid, { layouts: opts.layouts || layoutsCache, virtuals });
    if(!geom) continue;
    if(!detected.matrix && geom.rows > 1 && geom.grouping === 1){
      detected.matrix = vid;
      used.add(vid);
    }else if(!detected.copy && geom.mapping === 'copy'){
      detected.copy = vid;
      used.add(vid);
    }else if(!detected.rings && geom.grouping === 4){
      detected.rings = vid;
      used.add(vid);
    }
  }

  if(!detected.all){
    const remaining = list.filter(v => !used.has(v));
    const pool = remaining.length ? remaining : list;
    pool.sort((a, b) => segCount(b) - segCount(a) || a.localeCompare(b));
    if(pool[0]) detected.all = pool[0];
  }
  return detected;
}

function _resolveRoleEntries(roleEntries, semRoles, via){
  const winners = new Map(); // targetVid -> { rank: [dist, prio, declIdx], target }
  roleEntries.forEach(([roleName, entry, sourceKey], declIdx) => {
    if(!isSceneEntryActionable(entry)) return;
    const chain = ROLE_FALLBACKS[roleName] || [roleName, 'all'];
    let matchedVid = '';
    let matchedRole = '';
    let distance = 0;
    for(let i = 0; i < chain.length; i++){
      const cand = chain[i];
      const v = semRoles[cand];
      if(v){
        matchedVid = v;
        matchedRole = cand;
        distance = i;
        break;
      }
    }
    if(!matchedVid) return;

    const fallbackFrom = matchedRole !== roleName ? roleName : null;
    let extraVirtualConfig = null;
    if(
      roleName === 'rings'
      && matchedRole !== 'rings'
      && !(entry.virtual_config && typeof entry.virtual_config === 'object' && ('grouping' in entry.virtual_config))
    ){
      extraVirtualConfig = { grouping: 4 };
    }

    const target = {
      targetVid: matchedVid,
      entry,
      sourceKey,
      via,
      fallbackFrom,
      extraVirtualConfig,
    };
    const rank = [distance, ROLE_COLLISION_PRIORITY[roleName] ?? 50, declIdx];
    const prev = winners.get(matchedVid);
    if(!prev || rank[0] < prev.rank[0] || (rank[0] === prev.rank[0] && (rank[1] < prev.rank[1] || (rank[1] === prev.rank[1] && rank[2] < prev.rank[2])))){
      winners.set(matchedVid, { rank, target });
    }
  });

  return [...winners.values()]
    .sort((a, b) => a.rank[2] - b.rank[2])
    .map(item => item.target);
}

function resolveSceneForLayout(scene, layoutId = '', opts = {}){
  if(!scene || typeof scene !== 'object') return [];
  const layouts = opts.layouts !== undefined ? opts.layouts : layoutsCache;
  const virtuals = opts.virtuals !== undefined ? opts.virtuals : virtualsCache;
  const devices = opts.devices !== undefined ? opts.devices : devicesCache;
  const activeLid = opts.activeLayoutId !== undefined ? opts.activeLayoutId : activeLayoutId;
  const allowInferred = opts.allowInferred !== undefined ? opts.allowInferred : true;
  const explicitRm = opts.roleMap !== undefined ? opts.roleMap : null;

  const sceneVirts = scene.virtuals && typeof scene.virtuals === 'object' ? scene.virtuals : {};
  const sceneRoles = scene.roles && typeof scene.roles === 'object' ? scene.roles : {};
  const hasRoles = Object.values(sceneRoles).some(isSceneEntryActionable);
  const normLid = String(layoutId || '').trim();

  // Case 1: Legacy global call
  if(!normLid && !explicitRm){
    const directTargets = Object.entries(sceneVirts)
      .filter(([, entry]) => isSceneEntryActionable(entry))
      .map(([vid, entry]) => ({ targetVid: vid, entry, sourceKey: vid, via: 'direct', fallbackFrom: null, extraVirtualConfig: null }));
    if(!hasRoles) return directTargets;

    const candLayouts = [];
    if(layouts){
      if(activeLid && layouts[activeLid] && layouts[activeLid].enabled !== false && Object.keys(effectiveSemanticRoles(activeLid, layouts)).length){
        candLayouts.push(activeLid);
      }
      if(!candLayouts.length){
        for(const [lid, prof] of Object.entries(layouts)){
          if(prof?.enabled !== false && Object.keys(effectiveSemanticRoles(lid, layouts)).length){
            candLayouts.push(lid);
          }
        }
      }
    }
    const occupied = new Set(directTargets.map(t => t.targetVid));
    const merged = [...directTargets];
    const roleItems = Object.entries(sceneRoles).map(([r, e]) => [r, e, r]);
    for(const lid of candLayouts){
      const sem = effectiveSemanticRoles(lid, layouts);
      for(const rt of _resolveRoleEntries(roleItems, sem, 'semantic_role')){
        if(!occupied.has(rt.targetVid)){
          occupied.add(rt.targetVid);
          merged.push(rt);
        }
      }
    }
    return merged;
  }

  // Case 2: explicit roleMap without layoutId
  if(!normLid && explicitRm){
    return Object.entries(sceneVirts)
      .filter(([vid, entry]) => (vid in explicitRm) && isSceneEntryActionable(entry))
      .map(([vid, entry]) => ({ targetVid: explicitRm[vid], entry, sourceKey: vid, via: 'role_map', fallbackFrom: null, extraVirtualConfig: null }));
  }

  // Case 3+: layoutId provided
  let effLayouts = layouts;
  if(normLid === '__rig__' && (!effLayouts || !effLayouts.__rig__) && typeof window.getSyntheticWholeRigProfile === 'function'){
    const rigProf = window.getSyntheticWholeRigProfile();
    if(rigProf) effLayouts = { ...(effLayouts || {}), __rig__: rigProf };
  }
  const profile = effLayouts?.[normLid];
  if(!profile){
    if(explicitRm){
      return Object.entries(sceneVirts)
        .filter(([vid, entry]) => (vid in explicitRm) && isSceneEntryActionable(entry))
        .map(([vid, entry]) => ({ targetVid: explicitRm[vid], entry, sourceKey: vid, via: 'role_map', fallbackFrom: null, extraVirtualConfig: null }));
    }
    return [];
  }

  const ownedVids = new Set(Object.keys(profile.virtuals || {}));
  const profRm = (profile.role_map && typeof profile.role_map === 'object' && Object.keys(profile.role_map).length) ? profile.role_map : null;
  const effRm = explicitRm || profRm;

  // Tier A: Direct & role_map matches
  const tierA = [];
  const seenTargets = new Set();
  for(const [srcVid, entry] of Object.entries(sceneVirts)){
    if(!isSceneEntryActionable(entry)) continue;
    if(effRm && (srcVid in effRm)){
      const targetVid = effRm[srcVid];
      if(!seenTargets.has(targetVid)){
        seenTargets.add(targetVid);
        tierA.push({ targetVid, entry, sourceKey: srcVid, via: 'role_map', fallbackFrom: null, extraVirtualConfig: null });
      }
    }else if(ownedVids.has(srcVid) && !seenTargets.has(srcVid)){
      seenTargets.add(srcVid);
      tierA.push({ targetVid: srcVid, entry, sourceKey: srcVid, via: 'direct', fallbackFrom: null, extraVirtualConfig: null });
    }
  }

  if(tierA.length && !hasRoles) return tierA;

  const semRoles = effectiveSemanticRoles(normLid, effLayouts);

  // Tier B: Explicit scene.roles
  if(hasRoles){
    if(!Object.keys(semRoles).length || isDmxLayoutProfile(normLid, profile, devices)) return tierA;
    const roleItems = Object.entries(sceneRoles).map(([r, e]) => [r, e, r]);
    const tierB = _resolveRoleEntries(roleItems, semRoles, 'semantic_role');
    const merged = [...tierA];
    for(const rt of tierB){
      if(!seenTargets.has(rt.targetVid)){
        seenTargets.add(rt.targetVid);
        merged.push(rt);
      }
    }
    return merged;
  }

  // Tier C: Dynamic role-inferred fallback
  if(!allowInferred) return [];
  if(!Object.keys(semRoles).length || isDmxLayoutProfile(normLid, profile, devices)) return [];

  const inferredItems = [];
  for(const [srcVid, entry] of Object.entries(sceneVirts)){
    if(!isSceneEntryActionable(entry)) continue;
    const inferredRole = inferRoleForVirtual(srcVid, { layouts, virtuals, devices });
    if(inferredRole) inferredItems.push([inferredRole, entry, srcVid]);
  }
  if(!inferredItems.length) return [];
  return _resolveRoleEntries(inferredItems, semRoles, 'inferred_role');
}

function getSceneOriginLayout(scene, excludeLid = '', profiles = layoutsCache){
  if(!scene || isPortableScene(scene) || !profiles) return null;
  const sVids = Object.entries(scene.virtuals || {})
    .filter(([, e]) => isSceneEntryActionable(e))
    .map(([vid]) => vid);
  if(!sVids.length) return null;
  const entries = Object.entries(profiles).sort((a, b) => {
    const ap = a[1]?.parent_layout_id ? 1 : 0;
    const bp = b[1]?.parent_layout_id ? 1 : 0;
    return ap - bp || a[0].localeCompare(b[0]);
  });
  for(const [lid, prof] of entries){
    if(lid === excludeLid || !prof?.virtuals) continue;
    if(sVids.some(vid => vid in prof.virtuals)){
      return { id: lid, name: prof.name || lid };
    }
  }
  return null;
}

function getLayoutRoleMap(lid){
  const rm = lid ? layoutsCache[lid]?.role_map : null;
  if(!rm || typeof rm !== 'object' || Array.isArray(rm)) return null;
  return Object.keys(rm).length ? rm : null;
}

function resolveSceneVirtualsForLayout(scene, lid, opts = {}){
  const resolved = resolveSceneForLayout(scene, lid, opts);
  return resolved.map(t => ({
    sourceVid: t.sourceKey,
    targetVid: t.targetVid,
    eff: t.entry,
    via: t.via,
    fallbackFrom: t.fallbackFrom,
    extraVirtualConfig: t.extraVirtualConfig,
  }));
}

function sceneMatchesOrientation(s, orient){
  const o = String(orient || '').trim().toLowerCase();
  if(!o) return true;
  const tags = getSceneTags(s);
  const hasVert = tags.includes('vertical') || tags.includes('vert');
  const hasHoriz = tags.includes('horizontal') || tags.includes('horiz');
  if(o === 'vertical') return !(hasHoriz && !hasVert);
  if(o === 'horizontal') return !(hasVert && !hasHoriz);
  return true;
}

function getLayoutOrRigProfile(lid){
  if(!lid) return null;
  if(lid === '__rig__' && typeof getSyntheticWholeRigProfile === 'function'){
    return getSyntheticWholeRigProfile();
  }
  return layoutsCache?.[lid] || null;
}

function sceneMatchesLayoutFor(s, lid, _depth = 0, opts = null){
  if(showAllScenes || !lid) return true;
  const layout = getLayoutOrRigProfile(lid);
  if(!layout) return true;
  const tag = (layout.scene_tag || '').trim().toLowerCase();
  const raw = String(s?.scene_tags || '').trim().toLowerCase();
  const tags = raw ? raw.split(',').map(x=>x.trim()).filter(Boolean) : [];
  if(tags.includes('all')) return true;

  // Explicit portable scenes match any compatible non-DMX layout automatically.
  if(isPortableScene(s)){
    const portTargets = resolveSceneForLayout(s, lid, { allowInferred: false });
    if(portTargets.length > 0) return true;
  }

  const layoutVirts = new Set(Object.keys(layout.virtuals || {}));
  const sceneVirts = Object.entries(s?.virtuals || {}).filter(([,e]) => e && e.type).map(([vid]) => vid);
  let directMatch = false;
  if(layoutVirts.size && sceneVirts.length){
    directMatch = sceneVirts.some(vid => layoutVirts.has(vid));
  }else if(tag){
    directMatch = tags.includes(tag);
  }else{
    directMatch = !layoutVirts.size && !sceneVirts.length && !isPortableScene(s);
  }
  if(directMatch) return true;
  if(layout.parent_layout_id && layoutsCache[layout.parent_layout_id] && _depth < 2){
    if(sceneMatchesLayoutFor(s, layout.parent_layout_id, _depth + 1, { includeCrossLayout: false })) return true;
  }

  // Opt-in Cross-Layout mode: dynamically adaptable concrete scenes from other tube layouts.
  const includeCross = opts && opts.includeCrossLayout !== undefined
    ? !!opts.includeCrossLayout
    : !!showCrossLayoutScenes;
  if(includeCross && _depth === 0 && !isPortableScene(s)){
    const inferred = resolveSceneForLayout(s, lid, { allowInferred: true });
    if(inferred.some(t => t.via === 'inferred_role')) return true;
  }
  return false;
}

function sceneMatchesLayout(s, opts = null){
  return sceneMatchesLayoutFor(s, activeDeckId || activeLayoutId, 0, opts);
}

function getLayoutDevices(p){
  if(!p) return [];
  if(Array.isArray(p.devices) && p.devices.length) return p.devices;
  if(p.grid_cells && typeof p.grid_cells === 'object'){
    return [...new Set(Object.values(p.grid_cells).map(c => c?.deviceId).filter(Boolean))];
  }
  return [];
}

function getParentTemplateLayoutIds(){
  const ids = new Set();
  for(const [lid, lp] of Object.entries(layoutsCache || {})){
    if(!lp) continue;
    if(lp.parent_layout_id) ids.add(lp.parent_layout_id);
    if(lp.is_template === true) ids.add(lid);
  }
  return ids;
}

function getChildLayoutsForParent(parentId){
  if(!parentId) return [];
  return getOrderedLayoutEntries(false).filter(([, lp]) => lp && lp.parent_layout_id === parentId);
}

function getSegmentStructureSig(segs){
  if(!Array.isArray(segs) || !segs.length) return '';
  // Map device IDs to ordinal indices so remapped child devices compare structurally against parent
  const devOrder = new Map();
  let nextIdx = 0;
  return segs.map(s => {
    if(!Array.isArray(s) || !s[0]) return '';
    const did = String(s[0]);
    if(!devOrder.has(did)) devOrder.set(did, nextIdx++);
    return `${devOrder.get(did)}:${Number(s[1]) || 0}-${Number(s[2]) || 0}:${s[3] ? 1 : 0}`;
  }).join('|');
}

function getVirtualDriftVsParent(childVid, parentVid, childLayoutId){
  const pv = virtualsCache[parentVid];
  const cv = virtualsCache[childVid];
  const reasons = [];
  if(!pv) return { drifted: false, reasons };
  const pRows = Number(pv.config?.rows) || 1;
  const pGrp = Number(pv.config?.grouping) || 1;
  const pMap = pv.config?.mapping || 'span';
  const pSegArr = Array.isArray(pv.segments) ? pv.segments : [];
  const pSegs = pSegArr.length;
  const pSig = getSegmentStructureSig(pSegArr);

  if(childVid === parentVid){
    const snap = childLayoutId ? layoutsCache[childLayoutId]?.virtuals?.[childVid] : null;
    if(!snap) return { drifted: false, reasons };
    const sRows = Number(snap.rows) || 1;
    const sGrp = Number(snap.grouping) || 1;
    const sSegArr = Array.isArray(snap.segments) ? snap.segments : [];
    const sSegs = sSegArr.length;
    if(sRows !== pRows) reasons.push(`rows ${sRows} vs ${pRows}`);
    if(sGrp !== pGrp) reasons.push(`grouping ${sGrp} vs ${pGrp}`);
    if(sSegs !== pSegs) reasons.push(`${sSegs} segs vs ${pSegs}`);
    else if(getSegmentStructureSig(sSegArr) !== pSig) reasons.push('segment order/invert');
    return { drifted: reasons.length > 0, reasons };
  }
  if(!cv) return { drifted: true, reasons: ['missing virtual'] };
  const cRows = Number(cv.config?.rows) || 1;
  const cGrp = Number(cv.config?.grouping) || 1;
  const cMap = cv.config?.mapping || 'span';
  const cSegArr = Array.isArray(cv.segments) ? cv.segments : [];
  const cSegs = cSegArr.length;
  if(cRows !== pRows) reasons.push(`rows ${cRows} vs ${pRows}`);
  if(cGrp !== pGrp) reasons.push(`grouping ${cGrp} vs ${pGrp}`);
  if(cMap !== pMap) reasons.push(`mapping ${cMap} vs ${pMap}`);
  if(cSegs !== pSegs) reasons.push(`${cSegs} segs vs ${pSegs}`);
  else if(getSegmentStructureSig(cSegArr) !== pSig) reasons.push('segment order/invert');
  return { drifted: reasons.length > 0, reasons };
}

function getChildLayoutDrift(parentId, childId){
  const parent = layoutsCache[parentId];
  const child = layoutsCache[childId];
  if(!parent || !child) return { drifted: false, details: [] };
  const details = [];
  const roleMap = child.role_map || {};
  for(const pvid of Object.keys(parent.virtuals || {})){
    const cvid = roleMap[pvid];
    if(!cvid){
      details.push(`${pvid}: missing`);
      continue;
    }
    const d = getVirtualDriftVsParent(cvid, pvid, childId);
    if(d.drifted) details.push(`${cvid}: ${d.reasons.join(', ')}`);
  }
  return { drifted: details.length > 0, details };
}

async function syncParentLayoutToChildren(parentId, { snapshotParent = true, isolateShared = false } = {}){
  if(!parentId || !layoutsCache[parentId]) return null;
  const parentName = layoutsCache[parentId].name || parentId;
  try{
    const res = await api('/layouts', {
      method: 'POST',
      body: JSON.stringify({
        action: 'sync_children',
        id: parentId,
        snapshot_parent: snapshotParent,
        isolate_shared: isolateShared,
      }),
    });
    if(res.layouts && typeof res.layouts === 'object') layoutsCache = res.layouts;
    if(typeof multiPreviewKey !== 'undefined') multiPreviewKey = '';
    if(typeof loadVirtuals === 'function') await loadVirtuals();
    await loadLayouts();
    const updL = (res.updated_layouts || []).length;
    const crV = (res.created_virtuals || []).length;
    const updV = (res.updated_virtuals || []).length;
    const warns = res.warnings || [];
    const parts = [`Synced "${parentName}" → ${updL} child layout(s)`];
    if(crV || updV) parts.push(`${updV} updated, ${crV} created`);
    if(warns.length) parts.push(`${warns.length} warning(s)`);
    toast(parts.join(' · '), warns.length > 0 && updL === 0);
    if(warns.length) logCall('sync_children warnings: ' + warns.join(' | '), 'POST', 'warn', 0);
    return res;
  }catch(e){
    toast(`Sync "${parentName}" failed: ` + e.message, true);
    return null;
  }
}

function openNewChildLayoutEditor(parentId){
  openLayoutEditor('');
  const psel = $('#layoutParentSel');
  if(psel && parentId){
    psel.value = parentId;
    psel.dispatchEvent(new Event('change'));
  }
  const chk = $('#layoutProvisionChk');
  if(chk) chk.checked = true;
  syncLayoutInheritUI(false);
  renderLayoutEditorBoxes();
  $('#layoutNameIn')?.focus();
}

let _virtMetaCache = null;
let _virtMetaRefs = { v: null, l: null, s: null, vLen: -1, lLen: -1, sLen: -1 };

function invalidateVirtualMetaCache(){
  _virtMetaCache = null;
}

function getVirtualMetaIndex(){
  const vCache = virtualsCache || {};
  const lCache = layoutsCache || {};
  const sCache = scenesCache || {};
  const vLen = Object.keys(vCache).length;
  const lLen = Object.keys(lCache).length;
  const sLen = Object.keys(sCache).length;
  if(
    _virtMetaCache
    && _virtMetaRefs.v === vCache
    && _virtMetaRefs.l === lCache
    && _virtMetaRefs.s === sCache
    && _virtMetaRefs.vLen === vLen
    && _virtMetaRefs.lLen === lLen
    && _virtMetaRefs.sLen === sLen
  ){
    return _virtMetaCache;
  }

  const parentTplIds = getParentTemplateLayoutIds();
  const layoutsByVid = new Map();
  const isTemplateByVid = new Set();
  const parentInfoByVid = new Map();
  const childVidsByVid = new Map();

  for(const [lid, lp] of Object.entries(lCache)){
    if(!lp) continue;
    const lpIsTpl = parentTplIds.has(lid);
    if(lp.virtuals && typeof lp.virtuals === 'object'){
      const layoutEntry = {
        id: lid,
        name: lp.name || lid,
        enabled: lp.enabled !== false,
        isTemplate: lpIsTpl,
        parentLayoutId: lp.parent_layout_id || null,
      };
      for(const vid of Object.keys(lp.virtuals)){
        let list = layoutsByVid.get(vid);
        if(!list){ list = []; layoutsByVid.set(vid, list); }
        list.push(layoutEntry);
        if(lpIsTpl) isTemplateByVid.add(vid);
      }
    }
    if(lp.parent_layout_id && lp.role_map && typeof lp.role_map === 'object'){
      for(const [pvid, cvid] of Object.entries(lp.role_map)){
        if(cvid && pvid !== cvid){
          parentInfoByVid.set(cvid, { parentLayoutId: lp.parent_layout_id, parentVid: pvid });
          let cset = childVidsByVid.get(pvid);
          if(!cset){ cset = new Set(); childVidsByVid.set(pvid, cset); }
          cset.add(cvid);
        }
      }
    }
  }

  const sceneCountByVid = new Map();
  for(const sc of Object.values(sCache)){
    if(!sc?.virtuals || typeof sc.virtuals !== 'object') continue;
    for(const [vid, eff] of Object.entries(sc.virtuals)){
      if(eff && (eff.type || eff.action === 'activate')){
        sceneCountByVid.set(vid, (sceneCountByVid.get(vid) || 0) + 1);
      }
    }
  }

  _virtMetaRefs = { v: vCache, l: lCache, s: sCache, vLen, lLen, sLen };
  _virtMetaCache = {
    layoutsByVid,
    isTemplateByVid,
    parentInfoByVid,
    childVidsByVid,
    sceneCountByVid,
    byVid: new Map(),
  };
  return _virtMetaCache;
}

function getVirtualMeta(vid){
  const idx = getVirtualMetaIndex();
  const cached = idx.byVid.get(vid);
  if(cached) return cached;

  const v = (virtualsCache || {})[vid] || null;
  const layouts = idx.layoutsByVid.get(vid) || [];
  const isTemplate = idx.isTemplateByVid.has(vid);
  const pInfo = idx.parentInfoByVid.get(vid);
  const childVidSet = idx.childVidsByVid.get(vid);

  let segs = Array.isArray(v?.segments) && v.segments.length ? v.segments : null;
  if(!segs){
    for(const l of layouts){
      const lSegs = layoutsCache[l.id]?.virtuals?.[vid]?.segments;
      if(Array.isArray(lSegs) && lSegs.length){ segs = lSegs; break; }
    }
  }
  const tubeIds = [];
  const seenTubes = new Set();
  for(const seg of (segs || [])){
    const did = Array.isArray(seg) ? seg[0] : null;
    if(did && !String(did).startsWith('gap-') && !seenTubes.has(did)){
      seenTubes.add(did);
      tubeIds.push(did);
    }
  }

  const isDmx = typeof isDmxVirtualId === 'function'
    ? isDmxVirtualId(vid)
    : String(vid || '').toLowerCase().startsWith('dmx-');

  const cfg = v?.config || {};
  const meta = {
    layouts,
    isTemplate,
    parentLayoutId: pInfo ? pInfo.parentLayoutId : null,
    parentVid: pInfo ? pInfo.parentVid : null,
    childVids: childVidSet ? [...childVidSet] : [],
    tubeIds,
    tubeCount: tubeIds.length,
    rows: Number(cfg.rows) || 1,
    grouping: Number(cfg.grouping) || 1,
    mapping: cfg.mapping || 'span',
    sceneCount: idx.sceneCountByVid.get(vid) || 0,
    isDmx,
  };
  idx.byVid.set(vid, meta);
  return meta;
}

function virtualMatchesQuery(vid, query){
  const q = String(query || '').trim().toLowerCase();
  if(!q) return true;
  const vName = String((virtualsCache || {})[vid]?.config?.name || vid).toLowerCase();
  if(vName.includes(q) || String(vid || '').toLowerCase().includes(q)) return true;
  const meta = getVirtualMeta(vid);
  return meta.layouts.some(l => String(l.name || '').toLowerCase().includes(q));
}

function getVirtualLayoutBucket(vid, excludeLayoutId = ''){
  const meta = getVirtualMeta(vid);
  const candLayouts = excludeLayoutId
    ? meta.layouts.filter(l => l.id !== excludeLayoutId)
    : meta.layouts;
  const tpl = candLayouts.find(l => l.isTemplate);
  if(tpl) return { key: `tpl:${tpl.id}`, label: `TPL · ${tpl.name}`, rank: 0 };
  const act = candLayouts.find(l => l.enabled && !l.isTemplate);
  if(act) return { key: `act:${act.id}`, label: act.name, rank: 1 };
  const inact = candLayouts.find(l => !l.enabled && !l.isTemplate);
  if(inact) return { key: `inact:${inact.id}`, label: `${inact.name} (inactive)`, rank: 2 };
  return { key: 'unassigned', label: 'Unassigned', rank: 3 };
}

function getLayoutValidVirtualSets(layoutId){
  const lp = (layoutsCache || {})[layoutId];
  const raw = lp?.virtual_sets;
  if(!raw || typeof raw !== 'object') return [];
  const out = [];
  for(const [setName, rawVids] of Object.entries(raw)){
    if(!Array.isArray(rawVids)) continue;
    const members = rawVids.filter(v => typeof v === 'string' && virtualsCache[v] && !virtualsCache[v].is_device);
    if(members.length < 2) continue;
    const uniqueTubes = new Set();
    for(const m of members){
      for(const t of getVirtualMeta(m).tubeIds) uniqueTubes.add(t);
    }
    out.push({ name: setName, members, tubeCount: uniqueTubes.size });
  }
  return out;
}

function getUsedActiveDevices(excludeLayoutId){
  const used = new Map();
  for(const [id, p] of Object.entries(layoutsCache)){
    if(!p || p.enabled === false || id === excludeLayoutId) continue;
    for(const did of getLayoutDevices(p)){
      if(!used.has(did)) used.set(did, p.name || id);
    }
  }
  return used;
}

function findLayoutTubeConflict(layoutId, devIds){
  const used = getUsedActiveDevices(layoutId);
  for(const did of devIds){
    if(used.has(did)) return { devId: did, layoutName: used.get(did) };
  }
  return null;
}

let layoutOrder = [];
try{
  const savedOrder = JSON.parse(localStorage.getItem('ledfx_layout_order') || '[]');
  if(Array.isArray(savedOrder)) layoutOrder = savedOrder;
}catch(e){}

function getOrderedLayoutEntries(onlyEnabled){
  let entries = Object.entries(layoutsCache);
  if(onlyEnabled) entries = entries.filter(([, p]) => p && p.enabled !== false);
  const rank = new Map(layoutOrder.map((id, i) => [id, i]));
  return entries.sort((a, b) => {
    const ra = rank.has(a[0]) ? rank.get(a[0]) : 9999;
    const rb = rank.has(b[0]) ? rank.get(b[0]) : 9999;
    return ra - rb || a[0].localeCompare(b[0]);
  });
}

function moveLayoutOrder(id, delta){
  const parentTemplateIds = getParentTemplateLayoutIds();
  const visible = getOrderedLayoutEntries(false)
    .filter(([lid]) => !parentTemplateIds.has(lid))
    .map(([lid]) => lid);
  const idx = visible.indexOf(id);
  const next = idx + delta;
  if(idx < 0 || next < 0 || next >= visible.length) return;
  const allIds = getOrderedLayoutEntries(false).map(([lid]) => lid);
  const a = allIds.indexOf(visible[idx]);
  const b = allIds.indexOf(visible[next]);
  if(a < 0 || b < 0) return;
  [allIds[a], allIds[b]] = [allIds[b], allIds[a]];
  layoutOrder = allIds;
  try{ localStorage.setItem('ledfx_layout_order', JSON.stringify(layoutOrder)); }catch(e){}
  multiPreviewKey = '';
  renderLayoutsOverview();
  renderDeckTabs();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
}

function renderDeckTabs(){
  const holder = $('#deckTabs');
  if(!holder) return;
  const enabled = getOrderedLayoutEntries(true);
  const hasWholeRig = !!(typeof window.wholeRigState === 'object' && window.wholeRigState && window.wholeRigState.enabled);
  const rigTabHtml = hasWholeRig
    ? `<button data-t="main" data-deck="__rig__" class="deck-tab-rig">All Rig</button>`
    : '';
  holder.innerHTML = enabled.map(([id, p]) =>
    `<button data-t="main" data-deck="${escHtml(id)}">${escHtml(p.name || id)}</button>`
  ).join('') + rigTabHtml;
  if(activeDeckId === '__rig__'){
    if(!hasWholeRig) activeDeckId = '';
  }else if(activeDeckId && (!layoutsCache[activeDeckId] || layoutsCache[activeDeckId].enabled === false)){
    activeDeckId = '';
  }
  const mainVisible = !$('#pane-main').hidden;
  document.querySelectorAll('#tabs button[data-t="main"]').forEach(b => {
    b.classList.toggle('on', mainVisible && (b.dataset.deck || '') === activeDeckId);
  });
  const deckGrid = $('#deckGridMain');
  if(deckGrid) deckGrid.hidden = !activeDeckId && enabled.length > 0;
  const mainScenesSec = $('#mainScenesSec');
  if(mainScenesSec) mainScenesSec.hidden = !activeDeckId && enabled.length > 0;
  const hitsEl = $('#hits');
  if(hitsEl) hitsEl.hidden = enabled.length <= 1;
  const zoneBar = $('#mainZoneBar');
  if(zoneBar){
    if(!activeDeckId && enabled.length){
      if(mainTargetZone && mainTargetZone !== '__rig__' && (!layoutsCache[mainTargetZone] || layoutsCache[mainTargetZone].enabled === false)) mainTargetZone = '';
      if(mainTargetZone === '__rig__' && !hasWholeRig) mainTargetZone = '';
      zoneBar.hidden = false;
      zoneBar.innerHTML = `<span class="status">CONTROL ZONE</span><div class="seg" id="zoneSeg"><button data-z="" class="${!mainTargetZone?'on':''}">All Zones</button>` +
        enabled.map(([id, p]) => `<button data-z="${escHtml(id)}" class="${mainTargetZone===id?'on':''}">${escHtml(p.name || id)}</button>`).join('') +
        (hasWholeRig ? `<button data-z="__rig__" class="${mainTargetZone==='__rig__'?'on':''}">All Rig</button>` : '') +
        `</div>`;
      zoneBar.querySelectorAll('#zoneSeg button').forEach(b => b.addEventListener('click', () => {
        mainTargetZone = b.dataset.z || '';
        renderDeckTabs();
      }));
    }else{
      zoneBar.hidden = true;
    }
  }
  if(typeof renderMainSetupAndCuesBar === 'function') renderMainSetupAndCuesBar();
  if(typeof syncHypeUI === 'function') syncHypeUI(false);
}

function renderTemplatesOverview(parentTemplateIds){
  const sec = $('#templatesOverviewSec');
  const box = $('#templatesOverview');
  if(!sec || !box) return;
  const tplEntries = getOrderedLayoutEntries(false).filter(([id]) => parentTemplateIds.has(id));
  sec.hidden = !tplEntries.length;
  if(!tplEntries.length){
    box.innerHTML = '';
    return;
  }
  box.innerHTML = tplEntries.map(([tid, p]) => {
    const devs = getLayoutDevices(p);
    const vCount = Object.keys(p.virtuals || {}).length;
    const children = getChildLayoutsForParent(tid);
    const driftedChildren = [];
    const childPills = children.length
      ? children.map(([cid, cp]) => {
          const drift = getChildLayoutDrift(tid, cid);
          if(drift.drifted) driftedChildren.push({ name: cp.name || cid, details: drift.details });
          const actTxt = cp.enabled !== false ? ' · Active' : '';
          const driftCls = drift.drifted ? ' is-drifted' : '';
          const driftTitle = drift.drifted ? `Drift: ${drift.details.join('; ')}` : 'In sync with template';
          return `<span class="layout-pill tpl-child-pill${driftCls}" title="${escHtml(driftTitle)}">${escHtml(cp.name || cid)}${actTxt}${drift.drifted ? ' ⚠' : ''}</span>`;
        }).join('')
      : '<span class="layout-pill">no child layouts yet</span>';
    const driftHtml = children.length
      ? (driftedChildren.length
          ? `<div class="tpl-drift-badge is-warn" title="${escHtml(driftedChildren.map(d => `${d.name}: ${d.details.join('; ')}`).join(' | '))}">⚠ Drift on ${escHtml(driftedChildren.map(d => d.name).join(', '))}</div>`
          : '<div class="tpl-drift-badge is-ok">✓ Children in sync</div>')
      : '';
    return `
      <div class="layout-card tpl-card">
        <div class="layout-card-head">
          <div>
            <div class="layout-card-title"><span class="sd-lp-tpl" style="margin-right:6px;vertical-align:1px">TPL</span>${escHtml(p.name || tid)}</div>
            <div class="status">${p.scene_tag ? `tag: ${escHtml(p.scene_tag)} · ` : ''}${devs.length} tube(s) · ${vCount} virtual(s) · ${children.length} child${children.length === 1 ? '' : 'ren'}</div>
          </div>
          ${driftHtml}
        </div>
        <div class="layout-card-tubes">${childPills}</div>
        <div class="row2" style="margin:2px 0 0">
          <button type="button" class="btn" data-tpledit="${escHtml(tid)}" style="padding:5px 10px;font-size:12px">Edit Template</button>
          <button type="button" class="btn" data-tplchild="${escHtml(tid)}" style="padding:5px 10px;font-size:12px">+ New Child</button>
          <button type="button" class="btn primary" data-tplsync="${escHtml(tid)}" ${children.length ? '' : 'disabled'} style="padding:5px 10px;font-size:12px" title="Snapshot parent virtuals and sync geometry to all child layouts">Sync to Children</button>
        </div>
      </div>`;
  }).join('');
  box.querySelectorAll('[data-tpledit]').forEach(b => b.addEventListener('click', () => {
    openLayoutEditor(b.dataset.tpledit);
    toast(`Editing template "${layoutsCache[b.dataset.tpledit]?.name || b.dataset.tpledit}"`);
  }));
  box.querySelectorAll('[data-tplchild]').forEach(b => b.addEventListener('click', () => {
    openNewChildLayoutEditor(b.dataset.tplchild);
  }));
  box.querySelectorAll('[data-tplsync]').forEach(b => b.addEventListener('click', async () => {
    b.disabled = true;
    try{ await syncParentLayoutToChildren(b.dataset.tplsync); }
    finally{ b.disabled = false; }
  }));
}

function renderLayoutsOverview(){
  const box = $('#layoutsOverview');
  if(!box) return;
  const parentTemplateIds = getParentTemplateLayoutIds();
  renderTemplatesOverview(parentTemplateIds);
  const entries = getOrderedLayoutEntries(false).filter(([id]) => !parentTemplateIds.has(id));
  if(!entries.length){
    box.innerHTML = '<div class="empty">No saved layouts yet. Configure one below and click Save Layout.</div>';
    return;
  }
  box.innerHTML = entries.map(([id, p], idx) => {
    const active = p.enabled !== false;
    const devs = getLayoutDevices(p);
    const vCount = Object.keys(p.virtuals || {}).length;
    const roleCount = Object.keys(effectiveSemanticRoles(id)).length;
    const conflict = !active ? findLayoutTubeConflict(id, devs) : null;
    const pills = devs.length
      ? devs.map(did => `<span class="layout-pill">${escHtml(devicesCache[did]?.config?.name || did)}</span>`).join('')
      : '<span class="layout-pill">no tubes assigned</span>';
    return `
      <div class="layout-card ${active?'on':''}">
        <div class="layout-card-head">
          <div>
            <div class="layout-card-title">${escHtml(p.name || id)}</div>
            <div class="status">${p.parent_layout_id ? `&crarr; ${escHtml(layoutsCache[p.parent_layout_id]?.name || p.parent_layout_id)} &middot; ` : ''}${p.orientation ? `${escHtml(p.orientation)} &middot; ` : ''}${p.scene_tag ? `tag: ${escHtml(p.scene_tag)} · ` : ''}${devs.length} tube(s) · ${vCount} virtual(s)${roleCount ? ` · ${roleCount} role${roleCount===1?'':'s'}` : ''}</div>
          </div>
          <button class="tgl ${active?'on':''}" data-ltog="${escHtml(id)}" ${conflict ? `title="Conflict: ${escHtml(conflict.devId)} is active in ${escHtml(conflict.layoutName)}"` : ''}>${active ? 'Active' : 'Inactive'}</button>
        </div>
        <div class="layout-card-tubes">${pills}</div>
        ${conflict ? `<div class="status" style="color:var(--warn)">Blocked: ${escHtml(devicesCache[conflict.devId]?.config?.name || conflict.devId)} active in "${escHtml(conflict.layoutName)}"</div>` : ''}
        <div class="row2" style="margin:2px 0 0">
          <button class="btn" data-lmove="${escHtml(id)}" data-dir="-1" ${idx===0?'disabled':''} style="padding:5px 8px;font-size:12px" title="Move earlier on Main page">&larr;</button>
          <button class="btn" data-lmove="${escHtml(id)}" data-dir="1" ${idx===entries.length-1?'disabled':''} style="padding:5px 8px;font-size:12px" title="Move later on Main page">&rarr;</button>
          <button class="btn" data-ledit="${escHtml(id)}" style="padding:5px 10px;font-size:12px">Edit</button>
          <button class="btn" data-lapply="${escHtml(id)}" style="padding:5px 10px;font-size:12px" title="Push this layout's saved virtual segments &amp; geometry to LedFx now">Apply</button>
        </div>
      </div>`;
  }).join('');
  box.querySelectorAll('[data-lmove]').forEach(b => b.addEventListener('click', () => {
    moveLayoutOrder(b.dataset.lmove, Number(b.dataset.dir));
  }));
  box.querySelectorAll('[data-ltog]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.ltog, p = layoutsCache[id];
    if(!p) return;
    const nextEnabled = p.enabled === false;
    if(nextEnabled){
      const conflict = findLayoutTubeConflict(id, getLayoutDevices(p));
      if(conflict){
        const dName = devicesCache[conflict.devId]?.config?.name || conflict.devId;
        toast(`Cannot activate "${p.name}": ${dName} is already active in "${conflict.layoutName}"`, true);
        return;
      }
    }
    try{
      await api('/layouts', {method:'POST', body:JSON.stringify({id, enabled: nextEnabled, snapshot: false})});
      if(!nextEnabled){
        if(activeDeckId === id) activeDeckId = '';
        if(typeof variantCycleState !== 'undefined' && variantCycleState[id]) variantCycleState[id].on = false;
        if(typeof deckSceneCycleState !== 'undefined' && deckSceneCycleState[id]) deckSceneCycleState[id].on = false;
        if(typeof deckCycleState !== 'undefined' && deckCycleState[id]) deckCycleState[id].on = false;
      }
      await loadLayouts();
      if(typeof loadVirtuals === 'function') await loadVirtuals();
      toast(`${p.name} ${nextEnabled ? 'activated' : 'deactivated'}`);
    }catch(e){ toast('Toggle layout failed: '+e.message, true); }
  }));
  box.querySelectorAll('[data-ledit]').forEach(b => b.addEventListener('click', () => {
    openLayoutEditor(b.dataset.ledit);
    toast(`Editing "${layoutsCache[b.dataset.ledit]?.name || b.dataset.ledit}"`);
  }));
  box.querySelectorAll('[data-lapply]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.lapply;
    try{
      const res = await api('/layouts', {method:'PUT', body:JSON.stringify({id})});
      activeLayoutId = res.active_layout_id || id;
      syncLayoutUI(); renderScenes(); await loadVirtuals();
      toast(`Layout "${layoutsCache[id]?.name || id}" applied`);
    }catch(e){ toast('Apply layout failed: '+e.message, true); }
  }));
}

function renderLayoutEditorBoxes(){
  if(!layoutEditorOpen) return;
  const devBox = $('#layoutDevicesBox'), virtBox = $('#layoutVirtualsBox');
  const parentId = $('#layoutParentSel')?.value || layoutsCache[layoutEditingId]?.parent_layout_id || '';
  const reqCount = parentId && layoutsCache[parentId] ? getLayoutDevices(layoutsCache[parentId]).length : 0;
  if(devBox){
    const devHint = devBox.previousElementSibling;
    if(devHint){
      devHint.textContent = reqCount > 0
        ? `Tubes in this Layout — select exactly ${reqCount} (${layoutEditDevices.size}/${reqCount})`
        : 'Tubes in this Layout (empty = all tubes)';
    }
    const used = getUsedActiveDevices(layoutEditingId);
    const tubes = typeof getTubeDevices === 'function' ? getTubeDevices() : Object.entries(devicesCache);
    const atLimit = reqCount > 0 && layoutEditDevices.size >= reqCount;
    devBox.innerHTML = tubes.length
      ? tubes.map(([id, d]) => {
          const isSel = layoutEditDevices.has(id);
          const inOther = used.get(id);
          const title = inOther ? `Currently active in "${inOther}" (deactivate that layout before activating this one)` : '';
          const badge = inOther ? ' •' : '';
          return `<button type="button" class="gchip ${isSel?'sel':''}" data-ldev="${escHtml(id)}" ${title ? `title="${escHtml(title)}"` : ''} ${!isSel && atLimit ? 'disabled style="opacity:.45;cursor:not-allowed"' : (inOther && !isSel ? 'style="border-color:rgba(245,158,11,.45)"' : '')}>${escHtml(d.config?.name || id)}${badge}</button>`;
        }).join('')
      : '<span class="status">No physical tubes loaded</span>';
    devBox.querySelectorAll('[data-ldev]').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.ldev;
      if(layoutEditDevices.has(id)){
        layoutEditDevices.delete(id);
      }else{
        if(reqCount > 0 && layoutEditDevices.size >= reqCount){
          toast(`Parent "${layoutsCache[parentId]?.name || parentId}" uses exactly ${reqCount} tube(s)`, true);
          return;
        }
        layoutEditDevices.add(id);
      }
      renderLayoutEditorBoxes();
    }));
  }
  if(virtBox){
    const virts = Object.entries(virtualsCache)
      .filter(([, v]) => v && !v.is_device)
      .sort((a, b) => (a[1]?.config?.name || a[0]).localeCompare(b[1]?.config?.name || b[0]));
    virtBox.innerHTML = virts.length
      ? virts.map(([id, v]) => {
          const meta = getVirtualMeta(id);
          const vName = v.config?.name || id;
          const tubeTxt = meta.isDmx ? 'DMX' : `${meta.tubeCount}t`;
          const otherOwners = meta.layouts.filter(l => l.id !== layoutEditingId).map(l => l.name);
          const ownerBadge = otherOwners.length
            ? `<span class="lvirt-owner">${escHtml(otherOwners[0])}${otherOwners.length > 1 ? ` +${otherOwners.length - 1}` : ''}</span>`
            : '';
          const title = `${vName} (${id}) · ${tubeTxt}${otherOwners.length ? ' · in ' + otherOwners.join(', ') : ''}`;
          return `<button type="button" class="gchip lvirt-chip ${layoutEditVirtuals.has(id)?'sel':''}" data-lvirt="${escHtml(id)}" title="${escHtml(title)}"><span>${escHtml(vName)}</span><span class="lvirt-meta">· ${escHtml(tubeTxt)}</span>${ownerBadge}</button>`;
        }).join('')
      : '<span class="status">No virtuals loaded</span>';
    virtBox.querySelectorAll('[data-lvirt]').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.lvirt;
      if(layoutEditVirtuals.has(id)) layoutEditVirtuals.delete(id);
      else layoutEditVirtuals.add(id);
      renderLayoutEditorBoxes();
    }));
    if(typeof applyLayoutVirtFilter === 'function') applyLayoutVirtFilter();
  }
  if(typeof renderLayoutSemanticRolesEditor === 'function') renderLayoutSemanticRolesEditor();
  renderLayoutVirtualSetsEditor();
  if(typeof renderLayoutCopyScenes === 'function') renderLayoutCopyScenes();
}

function renderLayoutSemanticRolesEditor(){
  const sec = $('#layoutSemanticRolesSec');
  const box = $('#layoutSemanticRolesBox');
  const sum = $('#layoutRolesSummary');
  if(!sec || !box) return;

  const existing = layoutEditingId ? layoutsCache[layoutEditingId] : null;
  const tagVal = ($('#layoutTagIn')?.value || existing?.scene_tag || '').trim().toLowerCase();
  const isDmx = tagVal === 'dmx' || (existing && isDmxLayoutProfile(layoutEditingId, existing));
  sec.hidden = !!isDmx;
  if(isDmx) return;

  const inherited = layoutEditingId ? getInheritedSemanticRoles(layoutEditingId) : {};
  const parentId = $('#layoutParentSel')?.value || existing?.parent_layout_id || '';
  const parentName = parentId ? (layoutsCache[parentId]?.name || parentId) : '';

  const candSet = new Set([...layoutEditVirtuals]);
  if(existing?.virtuals){
    for(const vid of Object.keys(existing.virtuals)) candSet.add(vid);
  }
  for(const vid of Object.values(layoutEditSemanticRoles || {})){
    if(vid) candSet.add(vid);
  }
  for(const vid of Object.values(inherited)){
    if(vid) candSet.add(vid);
  }
  const candVids = [...candSet]
    .filter(vid => vid && !_virtualIsDmx(vid))
    .sort((a, b) => (virtualsCache[a]?.config?.name || a).localeCompare(virtualsCache[b]?.config?.name || b));

  const ownCount = Object.values(layoutEditSemanticRoles || {}).filter(Boolean).length;
  const inhCount = Object.keys(inherited).filter(r => !layoutEditSemanticRoles?.[r]).length;
  if(sum){
    if(ownCount || inhCount){
      const parts = [];
      if(ownCount) parts.push(`${ownCount} mapped`);
      if(inhCount) parts.push(`${inhCount} inherited from ${parentName || 'parent'}`);
      sum.textContent = parts.join(' · ');
    }else{
      sum.textContent = 'Map roles for portable & cross-layout scenes';
    }
  }

  box.innerHTML = CANONICAL_ROLES.map(role => {
    const ownVal = layoutEditSemanticRoles?.[role] || '';
    const inhVal = inherited[role] || '';
    const isInheritedOnly = !ownVal && !!inhVal;
    const inhLabel = inhVal
      ? `Inherited: ${virtualsCache[inhVal]?.config?.name || inhVal}`
      : '— None —';
    const opts = [
      `<option value="">${escHtml(inhLabel)}</option>`,
      ...candVids.map(vid => {
        const vName = virtualsCache[vid]?.config?.name || vid;
        const label = vName !== vid ? `${vName} (${vid})` : vid;
        return `<option value="${escHtml(vid)}" ${ownVal === vid ? 'selected' : ''}>${escHtml(label)}</option>`;
      }),
    ].join('');
    return `<label class="sem-role-row ${isInheritedOnly ? 'is-inherited' : (ownVal ? 'is-mapped' : '')}">
      <span class="sem-role-key" title="${escHtml(ROLE_LABELS[role] || role)}"><code>${escHtml(role)}</code><span class="sem-role-sub">${escHtml(ROLE_LABELS[role] || '')}</span></span>
      <select data-sem-role="${escHtml(role)}">${opts}</select>
    </label>`;
  }).join('');

  box.querySelectorAll('select[data-sem-role]').forEach(sel => {
    sel.addEventListener('change', () => {
      const role = sel.dataset.semRole;
      if(!role) return;
      if(sel.value) layoutEditSemanticRoles[role] = sel.value;
      else delete layoutEditSemanticRoles[role];
      renderLayoutSemanticRolesEditor();
    });
  });
}

function resetLayoutSetDraft(){
  layoutEditingSetName = '';
  layoutDraftSetMembers = new Set();
  if($('#layoutSetNameIn')) $('#layoutSetNameIn').value = '';
  if($('#layoutSetSaveBtn')) $('#layoutSetSaveBtn').textContent = '+ Add Set';
  if($('#layoutSetCancelBtn')) $('#layoutSetCancelBtn').hidden = true;
}

function renderLayoutVirtualSetsEditor(){
  const listEl = $('#layoutVirtSetsList');
  const membersBox = $('#layoutSetMembersBox');
  if(!listEl || !membersBox) return;

  const entries = Object.entries(layoutEditVirtualSets || {});
  if(!entries.length){
    listEl.innerHTML = '<div class="status" style="opacity:.75">No virtual sets yet. Pick 2+ virtuals below and name the set.</div>';
  }else{
    listEl.innerHTML = entries.map(([setName, vids]) => {
      const isEditing = layoutEditingSetName === setName;
      const memberTags = (Array.isArray(vids) ? vids : []).map(vid => {
        const vName = virtualsCache[vid]?.config?.name || vid;
        const missing = layoutEditVirtuals.size > 0 && !layoutEditVirtuals.has(vid);
        return `<span class="lvset-tag ${missing ? 'is-missing' : ''}" title="${escHtml(vid)}${missing ? ' (not selected in layout)' : ''}">${escHtml(vName)}</span>`;
      }).join('');
      return `<div class="lvset-row ${isEditing ? 'is-editing' : ''}">
        <span class="lvset-name">${escHtml(setName)}</span>
        <span class="lvset-tags">${memberTags}</span>
        <span class="lvset-actions">
          <button type="button" class="btn lvset-btn" data-lvset-edit="${escHtml(setName)}">Edit</button>
          <button type="button" class="btn lvset-btn danger" data-lvset-del="${escHtml(setName)}" title="Delete set">&times;</button>
        </span>
      </div>`;
    }).join('');
    listEl.querySelectorAll('[data-lvset-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.lvsetEdit;
        if(!name || !layoutEditVirtualSets[name]) return;
        layoutEditingSetName = name;
        layoutDraftSetMembers = new Set(layoutEditVirtualSets[name] || []);
        if($('#layoutSetNameIn')){
          $('#layoutSetNameIn').value = name;
          $('#layoutSetNameIn').focus();
        }
        if($('#layoutSetSaveBtn')) $('#layoutSetSaveBtn').textContent = 'Save Set';
        if($('#layoutSetCancelBtn')) $('#layoutSetCancelBtn').hidden = false;
        renderLayoutVirtualSetsEditor();
      });
    });
    listEl.querySelectorAll('[data-lvset-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.lvsetDel;
        if(!name) return;
        delete layoutEditVirtualSets[name];
        if(layoutEditingSetName === name) resetLayoutSetDraft();
        renderLayoutVirtualSetsEditor();
      });
    });
  }

  const candidateIds = layoutEditVirtuals.size
    ? [...layoutEditVirtuals]
    : Object.keys(virtualsCache || {}).filter(id => !virtualsCache[id]?.is_device);
  candidateIds.sort((a, b) => (virtualsCache[a]?.config?.name || a).localeCompare(virtualsCache[b]?.config?.name || b));
  if(!candidateIds.length){
    membersBox.innerHTML = '<span class="status">Select virtuals above to build a set.</span>';
  }else{
    membersBox.innerHTML = candidateIds.map(vid => {
      const vName = virtualsCache[vid]?.config?.name || vid;
      const on = layoutDraftSetMembers.has(vid);
      return `<button type="button" class="gchip ${on ? 'sel' : ''}" data-lvset-mem="${escHtml(vid)}" title="${escHtml(vid)}">${escHtml(vName)}</button>`;
    }).join('');
    membersBox.querySelectorAll('[data-lvset-mem]').forEach(btn => {
      btn.addEventListener('click', () => {
        const vid = btn.dataset.lvsetMem;
        if(!vid) return;
        if(layoutDraftSetMembers.has(vid)) layoutDraftSetMembers.delete(vid);
        else layoutDraftSetMembers.add(vid);
        renderLayoutVirtualSetsEditor();
      });
    });
  }
}

function syncLayoutParentSelect(selectedId){
  const psel = $('#layoutParentSel');
  if(!psel) return;
  const curVal = selectedId !== undefined ? selectedId : psel.value;
  const parentTplIds = getParentTemplateLayoutIds();
  const candidates = Object.entries(layoutsCache)
    .filter(([lid, p]) => lid !== layoutEditingId && p && !p.parent_layout_id && getLayoutDevices(p).length > 0)
    .sort((a, b) => {
      const aTpl = parentTplIds.has(a[0]) ? 0 : 1;
      const bTpl = parentTplIds.has(b[0]) ? 0 : 1;
      return aTpl - bTpl || (a[1].name || a[0]).localeCompare(b[1].name || b[0]);
    });
  const opts = candidates
    .map(([lid, p]) => {
      const cnt = getLayoutDevices(p).length;
      return `<option value="${escHtml(lid)}">Parent: ${escHtml(p.name || lid)} (${cnt} tube${cnt===1?'':'s'})</option>`;
    })
    .join('');
  psel.innerHTML = `<option value="">No inheritance (Standalone)</option>${opts}`;
  psel.value = (curVal && candidates.some(([lid]) => lid === curVal)) ? curVal : '';
}

function syncLayoutInheritUI(isExistingLayout){
  const hasParent = !!($('#layoutParentSel')?.value);
  const inheritOpts = $('#layoutInheritOpts');
  const standaloneOpts = $('#layoutStandaloneOpts');
  const copySec = $('#layoutCopySec');
  const chk = $('#layoutProvisionChk');
  const virtWrap = $('#layoutVirtualsWrap');
  const setsWrap = $('#layoutVirtSetsWrap');
  if(inheritOpts) inheritOpts.hidden = !hasParent;
  if(standaloneOpts) standaloneOpts.hidden = hasParent;
  if(copySec) copySec.hidden = hasParent;
  if(chk && !isExistingLayout) chk.checked = hasParent;
  if(virtWrap) virtWrap.hidden = hasParent && !!chk?.checked;
  if(setsWrap) setsWrap.hidden = hasParent && !!chk?.checked;
}

function openLayoutEditor(id){
  layoutEditorOpen = true;
  const wrap = $('#layoutEditorWrap');
  if(wrap) wrap.hidden = false;
  loadLayoutIntoEditor(id || '');
  syncLayoutUI();
  if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
  if(typeof syncVisSubscription === 'function') syncVisSubscription();
  wrap?.scrollIntoView({behavior:'smooth', block:'start'});
  if(!id) $('#layoutNameIn')?.focus();
}

function closeLayoutEditor(){
  layoutEditorOpen = false;
  layoutEditingId = '';
  const wrap = $('#layoutEditorWrap');
  if(wrap) wrap.hidden = true;
  if(typeof syncVisSubscription === 'function') syncVisSubscription();
}

function loadLayoutIntoEditor(id){
  layoutEditingId = id || '';
  const p = layoutsCache[id];
  syncLayoutParentSelect(p ? (p.parent_layout_id || '') : '');
  if(!p){
    if($('#layoutNameIn')) $('#layoutNameIn').value = '';
    if($('#layoutTagIn')) $('#layoutTagIn').value = '';
    if($('#layoutOrientSel')) $('#layoutOrientSel').value = '';
    if($('#layoutEnabledChk')) $('#layoutEnabledChk').checked = true;
    if($('#layoutProvisionChk')) $('#layoutProvisionChk').checked = false;
    syncLayoutInheritUI(false);
    layoutEditDevices = new Set();
    layoutEditVirtuals = new Set();
    layoutEditSemanticRoles = {};
    layoutEditVirtualSets = {};
    resetLayoutSetDraft();
    if(typeof setLayoutVirtFilterMode === 'function') setLayoutVirtFilterMode('all', true);
    renderLayoutEditorBoxes();
    if(typeof gridCells !== 'undefined'){
      gridCells = {};
      if(typeof renderStageGrid === 'function') renderStageGrid();
    }
    return;
  }
  if($('#layoutNameIn')) $('#layoutNameIn').value = p.name || id;
  if($('#layoutTagIn')) $('#layoutTagIn').value = p.scene_tag || '';
  if($('#layoutOrientSel')) $('#layoutOrientSel').value = p.orientation || '';
  if($('#layoutEnabledChk')) $('#layoutEnabledChk').checked = p.enabled !== false;
  if($('#layoutProvisionChk')) $('#layoutProvisionChk').checked = false;
  syncLayoutInheritUI(true);
  layoutEditDevices = new Set(Array.isArray(p.devices) ? p.devices : []);
  layoutEditVirtuals = new Set(Object.keys(p.virtuals || {}));
  layoutEditSemanticRoles = (p.semantic_roles && typeof p.semantic_roles === 'object')
    ? { ...p.semantic_roles }
    : {};
  layoutEditVirtualSets = (p.virtual_sets && typeof p.virtual_sets === 'object')
    ? JSON.parse(JSON.stringify(p.virtual_sets))
    : {};
  resetLayoutSetDraft();
  if(typeof setLayoutVirtFilterMode === 'function'){
    const pvids = Object.keys(p.virtuals || {});
    const isDmxOnlyLayout = (id === 'dmx-rig') || (
      layoutEditDevices.size === 0 &&
      pvids.length > 0 &&
      typeof isDmxVirtualId === 'function' &&
      pvids.every(vid => isDmxVirtualId(vid))
    );
    setLayoutVirtFilterMode(isDmxOnlyLayout ? 'dmx' : 'all', true);
  }
  renderLayoutEditorBoxes();
  if(p.grid_cols && p.grid_rows && typeof renderStageGrid === 'function'){
    gridCols = p.grid_cols;
    gridRows = p.grid_rows;
    gridCells = (p.grid_cells && typeof p.grid_cells === 'object') ? JSON.parse(JSON.stringify(p.grid_cells)) : {};
    if($('#gridCols')) $('#gridCols').value = gridCols;
    if($('#gridRows')) $('#gridRows').value = gridRows;
    renderStageGrid();
  }else if(typeof gridCells !== 'undefined'){
    gridCells = {};
    if(typeof renderStageGrid === 'function') renderStageGrid();
  }
}

function syncLayoutUI(){
  syncLayoutParentSelect();
  const editing = !!(layoutEditingId && layoutsCache[layoutEditingId]);
  const modeBadge = $('#layoutModeBadge');
  if(modeBadge){
    modeBadge.textContent = editing ? `Editing: ${layoutsCache[layoutEditingId].name || layoutEditingId}` : 'Creating New Layout';
    modeBadge.style.borderColor = editing ? 'var(--amber)' : 'var(--ok)';
    modeBadge.style.color = editing ? 'var(--amber)' : 'var(--ok)';
  }
  const saveBtn = $('#saveLayoutBtn');
  if(saveBtn) saveBtn.textContent = editing ? 'Update Layout' : 'Create Layout';
  const delBtn = $('#deleteLayoutBtn');
  if(delBtn) delBtn.hidden = !editing;
  renderDeckTabs();
  renderLayoutsOverview();
  renderLayoutEditorBoxes();
  if(typeof window.renderHeaderHealthStrip === 'function') window.renderHeaderHealthStrip();
  if(typeof renderLabFromActivePills === 'function') renderLabFromActivePills();
  if(layoutEditorOpen && typeof renderStageGrid === 'function') renderStageGrid();
}

async function loadLayouts(){
  try{
    const data = await api('/layouts');
    layoutsCache = data.layouts || {};
    activeLayoutId = data.active_layout_id || '';
    if(layoutEditorOpen && layoutEditingId && layoutsCache[layoutEditingId]) loadLayoutIntoEditor(layoutEditingId);
    syncLayoutUI();
    renderScenes();
    if(typeof refreshArranger === 'function') refreshArranger();
    if(typeof syncVisSubscription === 'function') syncVisSubscription();
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    if(typeof refreshSceneDesignerIfVisible === 'function') refreshSceneDesignerIfVisible();
  }catch(e){
    logCall('loadLayouts: '+e.message, 'GET', 'err', 0);
  }
}

$('#newLayoutBtn')?.addEventListener('click', () => {
  openLayoutEditor('');
});

$('#cancelLayoutBtn')?.addEventListener('click', () => {
  closeLayoutEditor();
});

function commitLayoutSetDraft(){
  const nameIn = $('#layoutSetNameIn');
  const name = (nameIn?.value || '').trim();
  if(!name){ toast('Enter a name for the virtual set', true); nameIn?.focus(); return; }
  const members = [...layoutDraftSetMembers];
  if(members.length < 2){
    toast('Select at least 2 virtuals for a virtual set', true);
    return;
  }
  if(layoutEditingSetName && layoutEditingSetName !== name){
    delete layoutEditVirtualSets[layoutEditingSetName];
  }
  layoutEditVirtualSets[name] = members;
  resetLayoutSetDraft();
  renderLayoutVirtualSetsEditor();
}

$('#layoutSetSaveBtn')?.addEventListener('click', commitLayoutSetDraft);
$('#layoutSetCancelBtn')?.addEventListener('click', () => {
  resetLayoutSetDraft();
  renderLayoutVirtualSetsEditor();
});
$('#layoutSetNameIn')?.addEventListener('keydown', e => {
  if(e.key === 'Enter'){
    e.preventDefault();
    commitLayoutSetDraft();
  }
});

$('#deleteLayoutBtn')?.addEventListener('click', async () => {
  const id = layoutEditingId;
  if(!id || !layoutsCache[id]) return;
  const name = layoutsCache[id].name || id;
  if(!(await uiConfirm(`Delete layout "${name}"? This cannot be undone.`, { title: 'Delete Layout', okText: 'Delete', danger: true }))) return;
  try{
    await api('/layouts', {method:'DELETE', body:JSON.stringify({id})});
    if(activeLayoutId === id) activeLayoutId = '';
    if(activeDeckId === id) activeDeckId = '';
    closeLayoutEditor();
    await loadLayouts();
    toast(`Layout "${name}" deleted`);
  }catch(e){ toast('Delete layout failed: '+e.message, true); }
});

$('#layoutProvisionChk')?.addEventListener('change', () => {
  syncLayoutInheritUI(true);
});

function toRomanNumeral(num){
  const table = [
    [1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],
    [100,'C'],[90,'XC'],[50,'L'],[40,'XL'],
    [10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I'],
  ];
  let n = Math.max(1, Math.floor(num)), out = '';
  for(const [val, sym] of table){
    while(n >= val){ out += sym; n -= val; }
  }
  return out;
}

function nextChildLayoutName(parentId){
  const baseName = (layoutsCache[parentId]?.name || parentId || 'Pair').trim();
  const existing = new Set(
    Object.entries(layoutsCache || {}).map(([id, p]) => (p?.name || id).trim().toLowerCase())
  );
  for(let n = 1; n <= 100; n++){
    const cand = `${baseName} ${toRomanNumeral(n)}`;
    if(!existing.has(cand.toLowerCase())) return cand;
  }
  return `${baseName} ${Object.keys(layoutsCache || {}).length + 1}`;
}

$('#layoutParentSel')?.addEventListener('change', () => {
  const pid = $('#layoutParentSel')?.value || '';
  if(!pid && $('#layoutOrientSel')) $('#layoutOrientSel').value = '';
  syncLayoutInheritUI(false);
  renderLayoutEditorBoxes();
  const nameIn = $('#layoutNameIn');
  if(!layoutEditingId && pid && nameIn){
    const cur = nameIn.value.trim();
    const isAutoName = !cur || /\s+(M|CM|D|CD|C|XC|L|XL|X|IX|V|IV|I)+$/i.test(cur);
    if(isAutoName) nameIn.value = nextChildLayoutName(pid);
  }
});

$('#layoutAutoRolesBtn')?.addEventListener('click', () => {
  const existing = layoutEditingId ? layoutsCache[layoutEditingId] : null;
  const vids = layoutEditVirtuals.size
    ? [...layoutEditVirtuals]
    : Object.keys(existing?.virtuals || {});
  if(!vids.length){
    toast('Select virtuals in this layout first', true);
    return;
  }
  const detected = autoDetectSemanticRolesForVirtuals(vids);
  const count = Object.keys(detected).length;
  if(!count){
    toast('No tube roles could be auto-detected from selected virtuals', true);
    return;
  }
  layoutEditSemanticRoles = { ...layoutEditSemanticRoles, ...detected };
  renderLayoutSemanticRolesEditor();
  toast(`Auto-detected ${count} semantic role${count === 1 ? '' : 's'} (click Save to persist)`);
});

$('#layoutClearRolesBtn')?.addEventListener('click', () => {
  layoutEditSemanticRoles = {};
  renderLayoutSemanticRolesEditor();
});

$('#layoutTagIn')?.addEventListener('input', () => {
  renderLayoutSemanticRolesEditor();
});

$('#saveLayoutBtn').addEventListener('click', async ()=>{
  const name = $('#layoutNameIn').value.trim();
  const scene_tag = $('#layoutTagIn').value.trim();
  if(!name){ toast('Enter a layout name', true); return; }
  const isEnabled = $('#layoutEnabledChk') ? $('#layoutEnabledChk').checked : true;
  const parent_layout_id = $('#layoutParentSel') ? $('#layoutParentSel').value : '';
  const orientation = $('#layoutOrientSel') ? $('#layoutOrientSel').value : '';
  const provision_from_parent = Boolean(parent_layout_id && $('#layoutProvisionChk')?.checked);
  const placedOnGrid = Object.values(gridCells || {}).map(c => c?.deviceId).filter(Boolean);
  const devList = layoutEditDevices.size ? [...layoutEditDevices] : [...new Set(placedOnGrid)];
  const reqCount = parent_layout_id && layoutsCache[parent_layout_id] ? getLayoutDevices(layoutsCache[parent_layout_id]).length : 0;
  if(parent_layout_id && reqCount > 0 && devList.length !== reqCount){
    toast(`Layout with parent "${layoutsCache[parent_layout_id]?.name || parent_layout_id}" requires exactly ${reqCount} tube(s) (currently ${devList.length} selected)`, true);
    return;
  }
  if(provision_from_parent && !devList.length){
    toast('Select the tubes for this pair before saving', true);
    return;
  }
  if(isEnabled && devList.length){
    const conflict = findLayoutTubeConflict(layoutEditingId, devList);
    if(conflict){
      const dName = devicesCache[conflict.devId]?.config?.name || conflict.devId;
      toast(`Cannot activate "${name}": ${dName} is already active in "${conflict.layoutName}"`, true);
      return;
    }
  }
  const cleanedRoles = {};
  for(const [rKey, rVid] of Object.entries(layoutEditSemanticRoles || {})){
    if(rKey && typeof rVid === 'string' && rVid.trim()) cleanedRoles[rKey] = rVid.trim();
  }
  const payload = {
    name,
    scene_tag,
    enabled: isEnabled,
    devices: devList,
    parent_layout_id,
    orientation,
    provision_from_parent,
    grid_cols: typeof gridCols === 'number' ? gridCols : 5,
    grid_rows: typeof gridRows === 'number' ? gridRows : 2,
    grid_cells: typeof sanitizeGridCells === 'function' ? sanitizeGridCells(gridCells) : {},
    snapshot: !provision_from_parent,
  };
  if(layoutEditingId && layoutsCache[layoutEditingId]) payload.id = layoutEditingId;
  if(!provision_from_parent) payload.semantic_roles = cleanedRoles;
  if(!provision_from_parent && (layoutEditVirtuals.size || (layoutEditingId && layoutsCache[layoutEditingId]))) payload.virtual_ids = [...layoutEditVirtuals];
  if(!provision_from_parent) payload.virtual_sets = layoutEditVirtualSets;
  try{
    const res = await api('/layouts', {method:'POST', body:JSON.stringify(payload)});
    if(res.layout){
      layoutsCache[res.layout.id] = res.layout;
      if(res.layout.enabled !== false){
        activeLayoutId = res.layout.id;
      }else if(activeLayoutId === res.layout.id){
        activeLayoutId = '';
      }
      layoutEditingId = res.layout.id;
    }
    if(typeof multiPreviewKey !== 'undefined') multiPreviewKey = '';
    if(typeof loadVirtuals === 'function') await loadVirtuals();
    closeLayoutEditor();
    await loadLayouts();
    toast(provision_from_parent ? `Provisioned pair "${name}"` : `Saved layout "${name}"`);
  }catch(e){
    toast('Save layout failed: '+e.message, true);
  }
});

$('#crossLayoutBtn')?.addEventListener('click', ()=>{
  showCrossLayoutScenes = !showCrossLayoutScenes;
  $('#crossLayoutBtn').classList.toggle('on', showCrossLayoutScenes);
  if(typeof renderScenes === 'function') renderScenes();
});

$('#allScenesBtn').addEventListener('click', ()=>{
  showAllScenes = !showAllScenes;
  $('#allScenesBtn').classList.toggle('on', showAllScenes);
  renderScenes();
});

function isSceneLiveActive(s, lid = ''){
  if(!s) return false;
  const resolved = typeof resolveSceneVirtualsForLayout === 'function'
    ? resolveSceneVirtualsForLayout(s, lid)
    : Object.entries(s.virtuals || {}).map(([vid, eff]) => ({ sourceVid: vid, targetVid: vid, eff }));
  const effs = resolved.filter(({ eff }) => eff && eff.type && eff.action !== 'stop' && eff.action !== 'ignore');
  if(!effs.length) return false;
  if(!Object.keys(virtualsCache || {}).length) return !!s.active && !getLayoutRoleMap(lid);
  return effs.every(({ targetVid, eff }) => {
    const lv = virtualsCache[targetVid];
    return !!(lv && lv.active && lv.effect && lv.effect.type === eff.type);
  });
}

