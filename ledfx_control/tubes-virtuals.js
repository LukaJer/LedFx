// Tubes & Virtuals tab UI (Tube Virtuals / Physical Tubes subtabs + DMX filter).
// Extracted from scenes-virtuals.js for maintainability.

let virtViewMode = 'virtuals';
let layoutVirtDmxOnly = true;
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

function renderPhysicalTubes(){
  const grid = $('#physicalTubesGrid');
  if(!grid) return;
  const tubes = typeof getTubeDevices === 'function'
    ? getTubeDevices()
    : Object.entries(devicesCache || {}).filter(([, d]) => d && d.type !== 'dummy');
  if(!tubes.length){
    grid.innerHTML = '<div class="empty">No physical tubes loaded yet.</div>';
    return;
  }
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
    return `
    <div class="vcard" data-tube-id="${escHtml(id)}">
      <div class="row">
        <div>
          <div class="vname">${escHtml(cfg.name || id)}</div>
          <div class="veffect">${escHtml(id)} · <span style="color:${online?'var(--ok)':'var(--bad)'}">${online?'online':'offline'}</span> · ${Number(cfg.pixel_count)||36}px</div>
        </div>
        <div class="switch ${active?'on':''}" data-tube-act="switch" title="Enable/disable device virtual"><i></i></div>
      </div>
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
      <div class="row2" style="margin:0">
        <button type="button" class="btn primary" data-tube-act="save">Save</button>
        <button type="button" class="btn" data-tube-act="reconnect">Reconnect</button>
        <button type="button" class="btn" data-tube-act="identify" title="Briefly flash this tube white">Identify</button>
      </div>
    </div>`;
  }).join('');

  grid.querySelectorAll('.vcard[data-tube-id]').forEach(card => {
    const id = card.dataset.tubeId;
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
    card.querySelector('[data-tube-act="save"]')?.addEventListener('click', async () => {
      const patch = {
        name: (card.querySelector('[data-tube-field="name"]')?.value || '').trim(),
        ip_address: (card.querySelector('[data-tube-field="ip_address"]')?.value || '').trim(),
        refresh_rate: Math.max(10, Math.min(120, Number(card.querySelector('[data-tube-field="refresh_rate"]')?.value) || 62)),
        center_offset: Math.max(0, Number(card.querySelector('[data-tube-field="center_offset"]')?.value) || 0),
        sync_mode: card.querySelector('[data-tube-field="sync_mode"]')?.value || 'DDP',
      };
      if(!patch.name || !patch.ip_address){ toast('Name and IP/Host are required', true); return; }
      try{
        await api(`/devices/${id}`, {method:'PUT', body: JSON.stringify({config: patch})});
        if(devicesCache[id]?.config) Object.assign(devicesCache[id].config, patch);
        if(typeof refreshArranger === 'function') refreshArranger();
        renderPhysicalTubes();
        toast(`Saved "${patch.name}"`);
      }catch(err){ toast('Save failed: ' + err.message, true); }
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
  });
}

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
    if($('#physicalTubesGrid')) $('#physicalTubesGrid').innerHTML = `<div class="empty">Failed to load virtuals: ${e.message}</div>`;
  }
}

