// Named Rig Setups, Whole-Rig Spatial Virtuals & Multi-Zone Cues UI (Plan A4.4)
const ZONE_ROLES = ['main', 'front', 'back', 'left', 'right', 'booth', 'dmx', 'accent'];

let setupsCache = {};
let setupCuesCache = {};
let activeSetupId = '';
let activeCueId = '';
let wholeRigState = { enabled: false, active: false, setupId: '', virtualIds: [], semanticRoles: {} };

let editingSetupId = null;
let editingSetupDraft = null;
let cuesBarCollapsed = false;

window.wholeRigState = wholeRigState;
window.setupsCache = setupsCache;
window.setupCuesCache = setupCuesCache;

function getSyntheticWholeRigProfile(){
  if(!wholeRigState || !wholeRigState.enabled) return null;
  const sem = (wholeRigState.semanticRoles && typeof wholeRigState.semanticRoles === 'object')
    ? wholeRigState.semanticRoles : {};
  const virtuals = {};
  for(const vid of (wholeRigState.virtualIds || [])){
    const v = typeof virtualsCache !== 'undefined' ? virtualsCache[vid] : null;
    virtuals[vid] = {
      rows: v?.config?.rows || 1,
      grouping: v?.config?.grouping || 1,
      segments: Array.isArray(v?.segments) ? v.segments : [],
    };
  }
  for(const vid of Object.values(sem)){
    if(vid && !virtuals[vid]){
      const v = typeof virtualsCache !== 'undefined' ? virtualsCache[vid] : null;
      virtuals[vid] = {
        rows: v?.config?.rows || 1,
        grouping: v?.config?.grouping || 1,
        segments: Array.isArray(v?.segments) ? v.segments : [],
      };
    }
  }
  // Collect ordered physical devices from active setup member layouts (falling back to virtual segments)
  const devSet = new Set();
  const devices = [];
  const activeSetup = activeSetupId && setupsCache ? setupsCache[activeSetupId] : null;
  const memberIds = Array.isArray(activeSetup?.zones)
    ? activeSetup.zones.map(z => z?.layout_id).filter(Boolean)
    : Object.keys(typeof layoutsCache !== 'undefined' ? layoutsCache : {});
  for(const lid of memberIds){
    const lp = typeof layoutsCache !== 'undefined' ? layoutsCache[lid] : null;
    if(!lp || lp.enabled === false) continue;
    const lpDevs = typeof getLayoutDevices === 'function' ? getLayoutDevices(lp) : (lp.devices || []);
    for(const did of lpDevs){
      if(did && !devSet.has(did)){
        devSet.add(did);
        devices.push(did);
      }
    }
  }
  if(!devices.length){
    for(const vspec of Object.values(virtuals)){
      for(const seg of (vspec.segments || [])){
        const did = Array.isArray(seg) ? seg[0] : '';
        if(did && !did.startsWith('gap-') && !devSet.has(did)){
          devSet.add(did);
          devices.push(did);
        }
      }
    }
  }
  return {
    name: 'All Rig',
    enabled: true,
    devices,
    virtuals,
    semantic_roles: sem,
    scene_tag: '',
  };
}
window.getSyntheticWholeRigProfile = getSyntheticWholeRigProfile;

async function loadSetupsAndCues(){
  try{
    const res = await api('/setups');
    setupsCache = (res && res.setups && typeof res.setups === 'object') ? res.setups : {};
    setupCuesCache = (res && res.cues && typeof res.cues === 'object') ? res.cues : {};
    activeSetupId = String(res?.active_setup_id || '');
    activeCueId = String(res?.active_cue_id || '');
    if(res && res.whole_rig && typeof res.whole_rig === 'object'){
      wholeRigState = {
        enabled: !!res.whole_rig.enabled,
        active: !!res.whole_rig.active,
        setupId: String(res.whole_rig.setupId || ''),
        virtualIds: Array.isArray(res.whole_rig.virtualIds) ? [...res.whole_rig.virtualIds] : [],
        semanticRoles: (res.whole_rig.semanticRoles && typeof res.whole_rig.semanticRoles === 'object')
          ? { ...res.whole_rig.semanticRoles } : {},
      };
    }else{
      wholeRigState = { enabled: false, active: false, setupId: '', virtualIds: [], semanticRoles: {} };
    }
    window.setupsCache = setupsCache;
    window.setupCuesCache = setupCuesCache;
    window.wholeRigState = wholeRigState;
    renderRigSetupsOverview();
    renderMainSetupAndCuesBar();
    if(typeof renderDeckTabs === 'function') renderDeckTabs();
  }catch(e){
    console.warn('loadSetupsAndCues failed:', e);
    const box = $('#rigSetupsOverview');
    if(box){
      box.innerHTML = `<div class="empty">Could not load Rig Setups (${escHtml(e?.message || 'API error')}). Restart LedFx if you just updated.</div>`;
    }
  }
}
window.loadSetupsAndCues = loadSetupsAndCues;

function syncSetupsFromLiveState(st){
  if(!st || typeof st !== 'object') return;
  let changed = false;
  let deckChanged = false;
  if(typeof st.activeSetupId === 'string' && st.activeSetupId !== activeSetupId){
    activeSetupId = st.activeSetupId;
    changed = true;
  }
  if(typeof st.activeCueId === 'string' && st.activeCueId !== activeCueId){
    activeCueId = st.activeCueId;
    changed = true;
  }
  if(st.wholeRig && typeof st.wholeRig === 'object'){
    const prevEnabled = !!wholeRigState.enabled;
    const nextEnabled = !!st.wholeRig.enabled;
    const prevActive = !!wholeRigState.active;
    const nextActive = !!st.wholeRig.active;
    wholeRigState = {
      enabled: nextEnabled,
      active: nextActive,
      setupId: String(st.wholeRig.setupId || ''),
      virtualIds: Array.isArray(st.wholeRig.virtualIds) ? [...st.wholeRig.virtualIds] : [],
      semanticRoles: (st.wholeRig.semanticRoles && typeof st.wholeRig.semanticRoles === 'object')
        ? { ...st.wholeRig.semanticRoles } : {},
    };
    window.wholeRigState = wholeRigState;
    if(prevEnabled !== nextEnabled){
      deckChanged = true;
      changed = true;
    }else if(prevActive !== nextActive){
      changed = true;
    }
  }
  if(changed){
    renderRigSetupsOverview();
    renderMainSetupAndCuesBar();
  }
  if(deckChanged && typeof renderDeckTabs === 'function'){
    renderDeckTabs();
  }
}
window.syncSetupsFromLiveState = syncSetupsFromLiveState;

// ---- Main Tab: Setup Switcher & Multi-Zone Cues Bar ----------------------

function renderMainSetupAndCuesBar(){
  const sec = $('#rigCuesSec');
  if(!sec) return;
  const setupEntries = Object.entries(setupsCache || {});
  const cueEntries = Object.entries(setupCuesCache || {}).filter(([, c]) =>
    !c?.setup_id || (activeSetupId && c.setup_id === activeSetupId)
  );
  const enabledCount = typeof getOrderedLayoutEntries === 'function'
    ? getOrderedLayoutEntries(true).length : 0;

  // Show on All Zones overview when >=2 layouts enabled or >=1 setup/cue exists
  const onAllZones = !activeDeckId;
  const shouldShow = onAllZones && (setupEntries.length > 0 || cueEntries.length > 0 || enabledCount >= 2);
  sec.hidden = !shouldShow;
  if(!shouldShow) return;

  const sel = $('#mainSetupSel');
  if(sel){
    sel.innerHTML = `<option value="">Setup: Manual</option>` + setupEntries.map(([sid, s]) =>
      `<option value="${escHtml(sid)}"${sid === activeSetupId ? ' selected' : ''}>Setup: ${escHtml(s.name || sid)}</option>`
    ).join('');
    sel.hidden = setupEntries.length === 0;
  }

  const rigPill = $('#mainWholeRigBadge');
  if(rigPill){
    rigPill.hidden = !wholeRigState.enabled;
    rigPill.classList.toggle('on', !!wholeRigState.active);
    rigPill.textContent = wholeRigState.active ? 'All Rig: LIVE' : 'All Rig Ready';
  }

  const grid = $('#rigCuesGrid');
  const toggleBtn = $('#toggleRigCuesBtn');
  if(toggleBtn){
    toggleBtn.setAttribute('aria-expanded', cuesBarCollapsed ? 'false' : 'true');
    const tri = toggleBtn.querySelector('.tri');
    if(tri) tri.innerHTML = cuesBarCollapsed ? '&#9656;' : '&#9662;';
  }
  if(!grid) return;
  grid.hidden = cuesBarCollapsed;

  if(!cueEntries.length){
    grid.innerHTML = '<div class="status" style="padding:2px 0">No Multi-Zone Cues yet — click <b>+ Snapshot Rig as Cue</b> to capture the current scenes across all active decks.</div>';
    return;
  }

  grid.innerHTML = cueEntries.map(([cid, cue]) => {
    const isOn = cid === activeCueId;
    const zChips = Object.entries(cue.zone_scenes || {}).map(([zk, sid]) => {
      const sName = scenesCache?.[sid]?.name || sid;
      const zLabel = zk === '__rig__' ? 'All Rig' : (layoutsCache?.[zk]?.name || zk);
      return `<span class="cue-zchip"><b>${escHtml(zLabel)}</b> ${escHtml(sName)}</span>`;
    }).join('');
    const palChip = cue.palette
      ? `<span class="cue-pchip" title="Palette: ${escHtml(cue.palette)}">${escHtml(cue.palette)}</span>`
      : '';
    return `
      <div class="cue-tile${isOn ? ' on' : ''}" data-cue-fire="${escHtml(cid)}" role="button" tabindex="0">
        <div class="cue-tile-head">
          <span class="cue-tile-name">${escHtml(cue.name || cid)}</span>
          <button type="button" class="cue-del-btn" data-cue-del="${escHtml(cid)}" title="Delete cue">&times;</button>
        </div>
        <div class="cue-tile-chips">${zChips}${palChip}</div>
      </div>
    `;
  }).join('');

  grid.querySelectorAll('[data-cue-fire]').forEach(el => {
    el.addEventListener('click', ev => {
      if(ev.target.closest('[data-cue-del]')) return;
      fireCueById(el.dataset.cueFire);
    });
  });
  grid.querySelectorAll('[data-cue-del]').forEach(btn => {
    btn.addEventListener('click', ev => {
      ev.stopPropagation();
      deleteCueById(btn.dataset.cueDel);
    });
  });
}
window.renderMainSetupAndCuesBar = renderMainSetupAndCuesBar;

async function fireCueById(cid){
  if(!cid) return;
  try{
    const res = await api('/cues', {
      method: 'PUT',
      body: JSON.stringify({ action: 'activate', id: cid }),
    });
    if(res?.state && typeof applyServerLiveState === 'function'){
      applyServerLiveState(res.state);
    }else{
      activeCueId = cid;
      renderMainSetupAndCuesBar();
    }
    const name = setupCuesCache?.[cid]?.name || cid;
    toast(`Cue fired: ${name}`);
  }catch(e){
    toast('Cue failed: ' + e.message, true);
  }
}

async function deleteCueById(cid){
  if(!cid) return;
  const name = setupCuesCache?.[cid]?.name || cid;
  if(!confirm(`Delete cue "${name}"?`)) return;
  try{
    await api('/cues', { method: 'DELETE', body: JSON.stringify({ id: cid }) });
    delete setupCuesCache[cid];
    if(activeCueId === cid) activeCueId = '';
    renderMainSetupAndCuesBar();
    toast(`Deleted cue "${name}"`);
  }catch(e){
    toast('Delete cue failed: ' + e.message, true);
  }
}

async function openSnapshotCueModal(){
  const ls = (typeof window !== 'undefined' && window.serverLiveState && typeof window.serverLiveState === 'object')
    ? window.serverLiveState
    : {};
  const activeScenes = (ls.activeScenes && typeof ls.activeScenes === 'object') ? ls.activeScenes : {};
  const zoneScenes = {};

  if(wholeRigState.active && activeScenes.__rig__){
    zoneScenes.__rig__ = activeScenes.__rig__;
  }
  const enabled = typeof getOrderedLayoutEntries === 'function' ? getOrderedLayoutEntries(true) : [];
  const activeSetup = activeSetupId ? setupsCache?.[activeSetupId] : null;
  const roleByLid = {};
  if(activeSetup && Array.isArray(activeSetup.zones)){
    for(const z of activeSetup.zones){
      if(z.layout_id && z.zone_role) roleByLid[z.layout_id] = z.zone_role;
    }
  }
  for(const [lid] of enabled){
    const sid = activeScenes[lid];
    if(!sid) continue;
    // Skip follower layouts driven by an active sync leader
    const syncEntry = typeof deckZoneSync === 'object' ? deckZoneSync?.[lid] : null;
    if(syncEntry && syncEntry.mode && syncEntry.mode !== 'independent' && syncEntry.leader && activeScenes[syncEntry.leader]){
      continue;
    }
    const key = roleByLid[lid] || lid;
    zoneScenes[key] = sid;
  }

  if(!Object.keys(zoneScenes).length){
    toast('Activate at least one scene on a deck first before snapshotting a cue', true);
    return;
  }

  const name = typeof uiPrompt === 'function'
    ? await uiPrompt('Cue name (captures current scenes & palette across active decks):', '', { title: 'Snapshot Rig Cue', okText: 'Save Cue' })
    : prompt('Cue name (captures current scenes & palette across active decks):');
  if(!name || !name.trim()) return;

  const activePal = (ls.activePalette && typeof ls.activePalette === 'object')
    ? (ls.activePalette.__all__ || Object.values(ls.activePalette).find(Boolean) || '')
    : '';
  const syncOverrides = {};
  if(typeof deckZoneSync === 'object' && deckZoneSync){
    for(const [lid, cfg] of Object.entries(deckZoneSync)){
      if(cfg && cfg.mode){
        syncOverrides[lid] = cfg.mode;
      }
    }
  }

  try{
    const res = await api('/cues', {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        setup_id: activeSetupId || '',
        zone_scenes: zoneScenes,
        palette: activePal || '',
        sync_overrides: syncOverrides,
      }),
    });
    if(res?.cue?.id){
      const { id, ...rest } = res.cue;
      setupCuesCache[id] = rest;
    }else{
      await loadSetupsAndCues();
    }
    renderMainSetupAndCuesBar();
    toast(`Saved cue "${name.trim()}"`);
  }catch(e){
    toast('Save cue failed: ' + e.message, true);
  }
}

// ---- Layouts Tab: Named Rig Setups Manager & Editor ----------------------

function renderRigSetupsOverview(){
  const box = $('#rigSetupsOverview');
  if(!box) return;
  const entries = Object.entries(setupsCache || {});
  if(!entries.length){
    box.innerHTML = '<div class="empty">No Rig Setups saved yet. Click <b>+ New Setup</b> to group layouts, sync/mirror links, and optional Whole-Rig sweeps.</div>';
    return;
  }
  box.innerHTML = entries.map(([sid, s]) => {
    const isActive = sid === activeSetupId;
    const zones = Array.isArray(s.zones) ? [...s.zones].sort((a, b) => (a.order || 0) - (b.order || 0)) : [];
    const zonePills = zones.map(z => {
      const lName = layoutsCache?.[z.layout_id]?.name || z.layout_id;
      const syncGlyph = z.sync_mode === 'frame_mirror' ? ' 🪞' : (z.sync_mode === 'scene_link' ? ' 🔗' : '');
      return `<span class="layout-pill">${escHtml(z.zone_role || 'main')}: ${escHtml(lName)}${syncGlyph}</span>`;
    }).join('');
    const rigBadge = s.whole_rig?.enabled
      ? `<span class="layout-pill setup-rig-pill">Whole-Rig</span>`
      : '';
    return `
      <div class="layout-card ${isActive ? 'on' : ''}">
        <div class="layout-card-head">
          <strong>${escHtml(s.name || sid)}</strong>
          <span class="status">${isActive ? 'ACTIVE' : `${zones.length} zone${zones.length === 1 ? '' : 's'}`}</span>
        </div>
        ${s.description ? `<div class="status" style="margin-bottom:6px">${escHtml(s.description)}</div>` : ''}
        <div class="layout-card-pills">${zonePills}${rigBadge}</div>
        <div class="row2" style="margin:8px 0 0;gap:6px">
          ${isActive
            ? `<button type="button" class="btn" data-setup-deact="${escHtml(sid)}">Deactivate</button>`
            : `<button type="button" class="btn primary" data-setup-act="${escHtml(sid)}">Activate</button>`
          }
          <button type="button" class="btn" data-setup-edit="${escHtml(sid)}">Edit</button>
          <button type="button" class="btn" style="color:var(--bad)" data-setup-del="${escHtml(sid)}">Delete</button>
        </div>
      </div>
    `;
  }).join('');

  box.querySelectorAll('[data-setup-act]').forEach(b => b.addEventListener('click', () => activateSetupById(b.dataset.setupAct)));
  box.querySelectorAll('[data-setup-deact]').forEach(b => b.addEventListener('click', () => deactivateActiveSetup()));
  box.querySelectorAll('[data-setup-edit]').forEach(b => b.addEventListener('click', () => openSetupEditor(b.dataset.setupEdit)));
  box.querySelectorAll('[data-setup-del]').forEach(b => b.addEventListener('click', () => deleteSetupById(b.dataset.setupDel)));
}
window.renderRigSetupsOverview = renderRigSetupsOverview;

async function activateSetupById(sid){
  if(!sid){
    await deactivateActiveSetup();
    return;
  }
  try{
    const res = await api('/setups', {
      method: 'PUT',
      body: JSON.stringify({ action: 'activate', id: sid }),
    });
    activeSetupId = String(res?.active_setup_id || sid);
    await Promise.all([
      typeof loadLayouts === 'function' ? loadLayouts() : null,
      typeof loadVirtuals === 'function' ? loadVirtuals() : null,
      loadSetupsAndCues(),
    ]);
    if(res?.state && typeof applyServerLiveState === 'function'){
      applyServerLiveState(res.state);
    }
    toast(`Activated setup "${setupsCache?.[sid]?.name || sid}"`);
  }catch(e){
    toast('Activate setup failed: ' + e.message, true);
    renderMainSetupAndCuesBar();
  }
}

async function deactivateActiveSetup(){
  try{
    const res = await api('/setups', {
      method: 'PUT',
      body: JSON.stringify({ action: 'deactivate' }),
    });
    activeSetupId = '';
    await Promise.all([
      typeof loadVirtuals === 'function' ? loadVirtuals() : null,
      loadSetupsAndCues(),
    ]);
    if(res?.state && typeof applyServerLiveState === 'function'){
      applyServerLiveState(res.state);
    }
    toast('Switched to Manual setup mode');
  }catch(e){
    toast('Deactivate setup failed: ' + e.message, true);
  }
}

async function deleteSetupById(sid){
  const name = setupsCache?.[sid]?.name || sid;
  if(!confirm(`Delete Rig Setup "${name}"?`)) return;
  try{
    await api('/setups', { method: 'DELETE', body: JSON.stringify({ id: sid }) });
    delete setupsCache[sid];
    if(activeSetupId === sid) activeSetupId = '';
    if(editingSetupId === sid) closeSetupEditor();
    await loadSetupsAndCues();
    if(typeof loadVirtuals === 'function') await loadVirtuals();
    toast(`Deleted setup "${name}"`);
  }catch(e){
    toast('Delete setup failed: ' + e.message, true);
  }
}

function openSetupEditor(sid){
  const wrap = $('#setupEditorWrap');
  if(!wrap) return;
  editingSetupId = sid || '';
  const existing = sid ? setupsCache?.[sid] : null;
  if(existing){
    editingSetupDraft = {
      name: existing.name || sid,
      description: existing.description || '',
      whole_rig: {
        enabled: !!existing.whole_rig?.enabled,
        include_dmx: !!existing.whole_rig?.include_dmx,
      },
      zones: (existing.zones || []).map((z, idx) => ({
        layout_id: z.layout_id || '',
        zone_role: z.zone_role || 'main',
        order: Number.isFinite(Number(z.order)) ? Number(z.order) : idx,
        sync_mode: z.sync_mode || 'independent',
        sync_leader: z.sync_leader || '',
        mirror_transform: z.mirror_transform || 'copy',
        invert_flip: !!z.invert_flip,
        invert_mirror_sides: !!z.invert_mirror_sides,
        phase_offset: Number(z.phase_offset) || 0,
      })).sort((a, b) => a.order - b.order),
    };
  }else{
    const enabledLayouts = typeof getOrderedLayoutEntries === 'function'
      ? getOrderedLayoutEntries(true) : [];
    editingSetupDraft = {
      name: '',
      description: '',
      whole_rig: { enabled: false, include_dmx: false },
      zones: enabledLayouts.map(([lid, prof], idx) => ({
        layout_id: lid,
        zone_role: (String(prof?.scene_tag || '').toLowerCase() === 'dmx' || lid.includes('dmx'))
          ? 'dmx'
          : (idx === 0 ? 'main' : (idx === 1 ? 'front' : 'back')),
        order: idx,
        sync_mode: 'independent',
        sync_leader: '',
        mirror_transform: 'copy',
        invert_flip: false,
        invert_mirror_sides: false,
        phase_offset: 0,
      })),
    };
  }
  $('#setupModeBadge').textContent = editingSetupId ? `Editing: ${editingSetupDraft.name}` : 'Creating New Setup';
  $('#setupNameIn').value = editingSetupDraft.name;
  $('#setupDescIn').value = editingSetupDraft.description;
  $('#setupWholeRigChk').checked = !!editingSetupDraft.whole_rig.enabled;
  $('#setupWholeRigDmxChk').checked = !!editingSetupDraft.whole_rig.include_dmx;
  $('#saveSetupBtn').textContent = editingSetupId ? 'Save Setup' : 'Create Setup';
  renderSetupZonesEditor();
  wrap.hidden = false;
  wrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function closeSetupEditor(){
  const wrap = $('#setupEditorWrap');
  if(wrap) wrap.hidden = true;
  editingSetupId = null;
  editingSetupDraft = null;
}

function renderSetupZonesEditor(){
  const list = $('#setupZonesList');
  if(!list || !editingSetupDraft) return;
  const parentTplIds = typeof getParentTemplateLayoutIds === 'function' ? getParentTemplateLayoutIds() : new Set();
  const allLayouts = Object.entries(layoutsCache || {}).filter(([id, p]) => !parentTplIds.has(id) || p?.enabled !== false);
  const zones = editingSetupDraft.zones;
  if(!zones.length){
    list.innerHTML = '<div class="status">No zones added yet. Click <b>+ Add Zone</b> below.</div>';
    return;
  }
  const memberIds = zones.map(z => z.layout_id).filter(Boolean);

  list.innerHTML = zones.map((z, idx) => {
    const layoutOpts = allLayouts.map(([lid, p]) =>
      `<option value="${escHtml(lid)}"${lid === z.layout_id ? ' selected' : ''}>${escHtml(p.name || lid)}</option>`
    ).join('');
    const roleOpts = ZONE_ROLES.map(r =>
      `<option value="${r}"${r === z.zone_role ? ' selected' : ''}>${r}</option>`
    ).join('');
    const leaderOpts = memberIds.filter(lid => lid !== z.layout_id).map(lid =>
      `<option value="${escHtml(lid)}"${lid === z.sync_leader ? ' selected' : ''}>${escHtml(layoutsCache?.[lid]?.name || lid)}</option>`
    ).join('');
    const showLeader = z.sync_mode !== 'independent';
    const showTransform = z.sync_mode === 'frame_mirror';
    const showFlip = z.sync_mode === 'scene_link';

    return `
      <div class="setup-zone-row" data-sz-idx="${idx}">
        <span class="setup-zone-ord">#${idx + 1}</span>
        <select data-sz-field="layout_id" title="Layout">${layoutOpts}</select>
        <select data-sz-field="zone_role" title="Zone Role">${roleOpts}</select>
        <select data-sz-field="sync_mode" title="Sync Mode">
          <option value="independent"${z.sync_mode === 'independent' ? ' selected' : ''}>Indep</option>
          <option value="scene_link"${z.sync_mode === 'scene_link' ? ' selected' : ''}>🔗 Scene Link</option>
          <option value="frame_mirror"${z.sync_mode === 'frame_mirror' ? ' selected' : ''}>🪞 Frame Mirror</option>
        </select>
        ${showLeader ? `<select data-sz-field="sync_leader" title="Sync Leader"><option value="">Leader…</option>${leaderOpts}</select>` : ''}
        ${showTransform ? `
          <select data-sz-field="mirror_transform" title="Mirror Transform">
            <option value="copy"${z.mirror_transform === 'copy' ? ' selected' : ''}>Copy</option>
            <option value="reverse_tubes"${z.mirror_transform === 'reverse_tubes' ? ' selected' : ''}>Rev Tubes</option>
            <option value="flip_lr"${z.mirror_transform === 'flip_lr' ? ' selected' : ''}>Flip L↔R</option>
            <option value="reverse_pixels"${z.mirror_transform === 'reverse_pixels' ? ' selected' : ''}>Rev Pixels</option>
          </select>` : ''}
        ${showFlip ? `<label class="status" style="display:inline-flex;align-items:center;gap:4px"><input type="checkbox" data-sz-field="invert_flip"${z.invert_flip ? ' checked' : ''}>Inv Flip</label>` : ''}
        <div class="setup-zone-btns">
          <button type="button" class="btn sm" data-sz-up="${idx}"${idx === 0 ? ' disabled' : ''} title="Move earlier in sweep order">&uarr;</button>
          <button type="button" class="btn sm" data-sz-dn="${idx}"${idx === zones.length - 1 ? ' disabled' : ''} title="Move later in sweep order">&darr;</button>
          <button type="button" class="btn sm" style="color:var(--bad)" data-sz-rm="${idx}" title="Remove zone">&times;</button>
        </div>
      </div>
    `;
  }).join('');

  list.querySelectorAll('.setup-zone-row').forEach(row => {
    const idx = Number(row.dataset.szIdx);
    row.querySelectorAll('[data-sz-field]').forEach(inp => {
      inp.addEventListener('change', () => {
        const f = inp.dataset.szField;
        const val = inp.type === 'checkbox' ? inp.checked : inp.value;
        editingSetupDraft.zones[idx][f] = val;
        if(f === 'sync_mode' || f === 'layout_id') renderSetupZonesEditor();
      });
    });
  });
  list.querySelectorAll('[data-sz-up]').forEach(b => b.addEventListener('click', () => {
    const i = Number(b.dataset.szUp);
    if(i > 0){
      const tmp = editingSetupDraft.zones[i - 1];
      editingSetupDraft.zones[i - 1] = editingSetupDraft.zones[i];
      editingSetupDraft.zones[i] = tmp;
      renderSetupZonesEditor();
    }
  }));
  list.querySelectorAll('[data-sz-dn]').forEach(b => b.addEventListener('click', () => {
    const i = Number(b.dataset.szDn);
    if(i < editingSetupDraft.zones.length - 1){
      const tmp = editingSetupDraft.zones[i + 1];
      editingSetupDraft.zones[i + 1] = editingSetupDraft.zones[i];
      editingSetupDraft.zones[i] = tmp;
      renderSetupZonesEditor();
    }
  }));
  list.querySelectorAll('[data-sz-rm]').forEach(b => b.addEventListener('click', () => {
    editingSetupDraft.zones.splice(Number(b.dataset.szRm), 1);
    renderSetupZonesEditor();
  }));
}

async function saveSetupEditor(){
  if(!editingSetupDraft) return;
  const name = ($('#setupNameIn')?.value || '').trim();
  if(!name){
    toast('Enter a setup name', true);
    return;
  }
  const zones = editingSetupDraft.zones.map((z, idx) => ({
    ...z,
    order: idx,
  }));
  const payload = {
    name,
    description: ($('#setupDescIn')?.value || '').trim(),
    zones,
    whole_rig: {
      enabled: !!$('#setupWholeRigChk')?.checked,
      include_dmx: !!$('#setupWholeRigDmxChk')?.checked,
    },
  };
  if(editingSetupId) payload.id = editingSetupId;
  try{
    await api('/setups', { method: 'POST', body: JSON.stringify(payload) });
    closeSetupEditor();
    await loadSetupsAndCues();
    if(typeof loadLayouts === 'function') await loadLayouts();
    if(typeof loadVirtuals === 'function') await loadVirtuals();
    toast(`Saved Rig Setup "${name}"`);
  }catch(e){
    toast('Save setup failed: ' + e.message, true);
  }
}

// Wire static DOM controls once DOM is ready
(() => {
  $('#newSetupBtn')?.addEventListener('click', () => openSetupEditor(''));
  $('#cancelSetupBtn')?.addEventListener('click', closeSetupEditor);
  $('#saveSetupBtn')?.addEventListener('click', saveSetupEditor);
  $('#addSetupZoneBtn')?.addEventListener('click', () => {
    if(!editingSetupDraft) return;
    const used = new Set(editingSetupDraft.zones.map(z => z.layout_id));
    const parentTplIds = typeof getParentTemplateLayoutIds === 'function' ? getParentTemplateLayoutIds() : new Set();
    const nextEntry = Object.entries(layoutsCache || {}).find(([lid, p]) => !used.has(lid) && (!parentTplIds.has(lid) || p?.enabled !== false));
    if(!nextEntry){
      toast('All layouts are already in this setup', true);
      return;
    }
    const [lid, prof] = nextEntry;
    editingSetupDraft.zones.push({
      layout_id: lid,
      zone_role: (String(prof?.scene_tag || '').toLowerCase() === 'dmx' || lid.includes('dmx')) ? 'dmx' : 'accent',
      order: editingSetupDraft.zones.length,
      sync_mode: 'independent',
      sync_leader: '',
      mirror_transform: 'copy',
      invert_flip: false,
      invert_mirror_sides: false,
      phase_offset: 0,
    });
    renderSetupZonesEditor();
  });
  $('#mainSetupSel')?.addEventListener('change', ev => {
    activateSetupById(ev.target.value || '');
  });
  $('#snapshotCueBtn')?.addEventListener('click', openSnapshotCueModal);
  $('#toggleRigCuesBtn')?.addEventListener('click', () => {
    cuesBarCollapsed = !cuesBarCollapsed;
    renderMainSetupAndCuesBar();
  });
})();
