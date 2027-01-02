// ---- Tube Arranger / Unified Virtual Editor & Graphical Stage Grid ----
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
  let tplCount = 0;
  let unassignedCount = 0;
  const layoutCounts = new Map();

  for(const [id] of baseEntries){
    const m = typeof getVirtualMeta === 'function' ? getVirtualMeta(id) : { layouts: [], isTemplate: false };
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
  const filtered = baseList.filter(([id]) => {
    const meta = typeof getVirtualMeta === 'function' ? getVirtualMeta(id) : { layouts: [], isTemplate: false };
    if(arrLayoutFilter === '__tpl__' && !meta.isTemplate) return false;
    else if(arrLayoutFilter === '__unassigned__' && meta.layouts.length > 0) return false;
    else if(arrLayoutFilter !== 'all' && arrLayoutFilter !== '__tpl__' && arrLayoutFilter !== '__unassigned__'){
      if(!meta.layouts.some(l => l.id === arrLayoutFilter)) return false;
    }
    if(q && typeof virtualMatchesQuery === 'function' && !virtualMatchesQuery(id, q)) return false;
    return true;
  });

  // Group into <optgroup> by owning layout: Sets -> Templates -> Active Layouts -> Inactive Layouts -> Unassigned
  const groupsMap = new Map();
  const addToGroup = (key, label, rank, item) => {
    if(!groupsMap.has(key)) groupsMap.set(key, { label, rank, items: [] });
    groupsMap.get(key).items.push(item);
  };

  const validOptionIds = [];
  const tplIds = typeof getParentTemplateLayoutIds === 'function' ? getParentTemplateLayoutIds() : new Set();
  for(const [lid, lp] of Object.entries(layoutsCache || {})){
    if(arrLayoutFilter === '__unassigned__') continue;
    if(arrLayoutFilter === '__tpl__' && !tplIds.has(lid)) continue;
    if(arrLayoutFilter !== 'all' && arrLayoutFilter !== '__tpl__' && arrLayoutFilter !== lid) continue;
    const validSets = typeof getLayoutValidVirtualSets === 'function' ? getLayoutValidVirtualSets(lid) : [];
    for(const s of validSets){
      if(q){
        const lName = String(lp.name || lid).toLowerCase();
        const hit = s.name.toLowerCase().includes(q)
          || lName.includes(q)
          || s.members.some(m => typeof virtualMatchesQuery === 'function' && virtualMatchesQuery(m, q));
        if(!hit) continue;
      }
      const optId = `${ARR_SET_PREFIX}${lid}:${s.name}`;
      validOptionIds.push(optId);
      addToGroup(
        `vset:${lid}`,
        `Sets · ${lp.name || lid}`,
        -1,
        { id: optId, optLabel: `SET · ${s.name} (${s.members.length}v · ${s.tubeCount}t)` }
      );
    }
  }

  if(!filtered.length && !validOptionIds.length){
    arrActiveSet = null;
    arrSetFocusVid = '';
    arrSetMemberDrafts = {};
    sel.innerHTML = '<option value="">No matching virtuals</option>';
    renderVirtOrderStrip('');
    renderArrangerTemplateBanner('');
    if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
    return;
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

    const bucket = typeof getVirtualLayoutBucket === 'function'
      ? getVirtualLayoutBucket(id)
      : { key: 'unassigned', label: 'Unassigned', rank: 3 };
    addToGroup(bucket.key, bucket.label, bucket.rank, { id, optLabel });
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
    if(typeof syncVisSubscription === 'function') syncVisSubscription();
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
    if(typeof syncVisSubscription === 'function') syncVisSubscription();
    return;
  }
  renderArrangerTemplateBanner(vid);
  const draft = buildTubeListFromVirtual(vid);
  applyControlsFromDraft(vid, draft);
  renderArrangerTubes();
  if(typeof syncVisSubscription === 'function') syncVisSubscription();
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

// ---- Unified Stage Grid Helpers (used by Virtual Single, Virtual Set, and Layout Editor grids) ----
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

function getGridDirInfo(dirId, fallbackIdx = 2){
  const dir = GRID_DIRS.find(x => x.id === dirId) || GRID_DIRS[fallbackIdx] || GRID_DIRS[0];
  const startEdge = dir.horiz ? (dir.inv ? 'right' : 'left') : (dir.inv ? 'bottom' : 'top');
  return { dir, startEdge };
}

function buildNormalizedStageGrid(srcCells, entriesByDev, fallbackCols){
  if(!entriesByDev || !entriesByDev.size) return { cols: 1, rows: 1, byPos: new Map(), size: 0 };
  const items = [];
  const placed = new Set();
  for(const [key, cell] of Object.entries(srcCells || {})){
    if(!cell || !entriesByDev.has(cell.deviceId)) continue;
    const [r, c] = key.split(',').map(Number);
    const { dir } = getGridDirInfo(cell.dir, 2);
    items.push({ r, c, deviceId: cell.deviceId, dir, meta: entriesByDev.get(cell.deviceId) });
    placed.add(cell.deviceId);
  }
  if(items.length){
    const minR = Math.min(...items.map(x => x.r));
    const minC = Math.min(...items.map(x => x.c));
    items.forEach(x => { x.r -= minR; x.c -= minC; });
    const maxR = Math.max(...items.map(x => x.r));
    let extraC = 0;
    for(const [devId, meta] of entriesByDev.entries()){
      if(!placed.has(devId)){
        items.push({ r: maxR + 1, c: extraC++, deviceId: devId, dir: GRID_DIRS[2], meta });
      }
    }
  }else{
    const perRow = Math.max(1, fallbackCols || 2);
    let idx = 0;
    for(const [devId, meta] of entriesByDev.entries()){
      items.push({ r: Math.floor(idx / perRow), c: idx % perRow, deviceId: devId, dir: GRID_DIRS[2], meta });
      idx++;
    }
  }
  const cols = Math.max(1, Math.max(...items.map(x => x.c)) + 1);
  const rows = Math.max(1, Math.max(...items.map(x => x.r)) + 1);
  const byPos = new Map(items.map(it => [`${it.r},${it.c}`, it]));
  return { cols, rows, byPos, size: items.length };
}

function renderStageGridMatrix(gridEl, { cols, rows, byPos, minColPx, renderEmpty, renderItem }){
  gridEl.style.gridTemplateColumns = `repeat(${cols}, minmax(${minColPx}px, 1fr))`;
  let html = '';
  for(let r = 0; r < rows; r++){
    for(let c = 0; c < cols; c++){
      const key = `${r},${c}`;
      const it = byPos.get(key);
      html += it ? renderItem(it, key) : renderEmpty(key);
    }
  }
  gridEl.innerHTML = html;
}

function renderVirtGridFlipCellHtml({ deviceId, dir, tube, extraClass, extraAttrs, styleAttr, title, headerHtml }){
  const startEdge = dir.horiz ? (dir.inv ? 'right' : 'left') : (dir.inv ? 'bottom' : 'top');
  const fx = dir.horiz ? !!tube?.invert : !!tube?.flipRot;
  const fy = dir.horiz ? !!tube?.flipRot : !!tube?.invert;
  return `<div class="gcell filled start-${startEdge}${extraClass ? ' ' + extraClass : ''}" data-vdev="${escHtml(deviceId)}" data-horiz="${dir.horiz?'1':'0'}"${extraAttrs || ''}${styleAttr || ''} title="${escHtml(title)}">
    ${headerHtml}
    <span class="gdir">${dir.label} · start ${startEdge}</span>
    <div class="gflips">
      <button type="button" class="gflip ${fx?'on':''}" data-vflip="x" title="${dir.horiz?'Flip Length (Invert rings)':'Invert Bar Rotation (3→0)'}">Flip X</button>
      <button type="button" class="gflip ${fy?'on':''}" data-vflip="y" title="${dir.horiz?'Invert Bar Rotation (3→0)':'Flip Length (Invert rings)'}">Flip Y</button>
    </div>
  </div>`;
}

function renderVirtualStageGrid(){
  const grid = $('#virtStageGrid');
  if(!grid) return;

  if(arrActiveSet){
    const lp = layoutsCache?.[arrActiveSet.layoutId]
      || Object.values(layoutsCache || {}).find(p => p?.virtuals && (arrActiveSet.members[0] in p.virtuals) && p.grid_cells && Object.keys(p.grid_cells).length);
    const entryByDev = new Map();
    arrActiveSet.members.forEach((mvid, mIdx) => {
      const draft = arrSetMemberDrafts[mvid];
      if(!draft) return;
      const color = ARR_SET_COLORS[mIdx % ARR_SET_COLORS.length];
      const mName = virtualsCache[mvid]?.config?.name || mvid;
      draft.tubes.filter(t => t.included).forEach((t, idx) => {
        if(!entryByDev.has(t.deviceId)){
          entryByDev.set(t.deviceId, { tube: t, memberVid: mvid, memberName: mName, color, order: idx + 1 });
        }
      });
    });
    const layout = buildNormalizedStageGrid(lp?.grid_cells || {}, entryByDev, 2);
    if(!layout.size){
      grid.innerHTML = '<div class="empty">Include tubes below to see their stage grid.</div>';
      return;
    }
    renderStageGridMatrix(grid, {
      cols: layout.cols,
      rows: layout.rows,
      byPos: layout.byPos,
      minColPx: 105,
      renderEmpty: () => '<div class="gcell" style="opacity:.25;cursor:default">—</div>',
      renderItem: it => {
        const { tube, memberVid, memberName, color, order } = it.meta;
        const name = tube?.name || it.deviceId;
        const isFocus = memberVid === arrSetFocusVid;
        return renderVirtGridFlipCellHtml({
          deviceId: it.deviceId,
          dir: it.dir,
          tube,
          extraClass: `arr-set-cell ${isFocus ? 'is-focus' : ''}`,
          extraAttrs: ` data-vmember="${escHtml(memberVid)}"`,
          styleAttr: ` style="--set-clr:${color}"`,
          title: `${memberName} #${order}: ${name} (click to focus ${memberName})`,
          headerHtml: `<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;justify-content:center">
            <span class="arr-set-cell-tag" style="background:${color}22;border-color:${color};color:${color}">${escHtml(memberName)} #${order}</span>
            <span>${escHtml(name)}</span>
          </div>`,
        });
      },
    });
    return;
  }

  const vid = $('#arrVirtSel')?.value || '';
  const chosen = arrState.filter(t => t.included);
  if(!chosen.length){
    grid.innerHTML = '<div class="empty">Include tubes below to see their stage grid.</div>';
    return;
  }
  const ownerEntry = vid
    ? Object.entries(layoutsCache || {}).find(([, lp]) => lp?.virtuals && (vid in lp.virtuals) && lp.grid_cells && Object.keys(lp.grid_cells).length)
    : null;
  const entryByDev = new Map(chosen.map((t, i) => [t.deviceId, { tube: t, order: i + 1 }]));
  const rowCfg = Math.max(1, Number($('#arrRows')?.value) || 1);
  const perRow = Math.max(1, Math.ceil(chosen.length / rowCfg));
  const layout = buildNormalizedStageGrid(ownerEntry?.[1]?.grid_cells || {}, entryByDev, perRow);
  renderStageGridMatrix(grid, {
    cols: layout.cols,
    rows: layout.rows,
    byPos: layout.byPos,
    minColPx: 105,
    renderEmpty: () => '<div class="gcell" style="opacity:.25;cursor:default">—</div>',
    renderItem: it => {
      const { tube, order } = it.meta;
      const name = tube?.name || it.deviceId;
      return renderVirtGridFlipCellHtml({
        deviceId: it.deviceId,
        dir: it.dir,
        tube,
        title: `Tube #${order}: ${name}`,
        headerHtml: `<div style="display:flex;align-items:center;gap:5px"><span class="tube-order-num">#${order}</span><span>${escHtml(name)}</span></div>`,
      });
    },
  });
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
    if(typeof renderVirtualStageGrid === 'function') renderVirtualStageGrid();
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
$('#arrPreRow')?.addEventListener('click', ()=>{
  const el = $('#arrRows');
  if(el){ el.value = 1; el.dispatchEvent(new Event('change')); }
});
$('#arrPre2x5')?.addEventListener('click', ()=>{
  const el = $('#arrRows');
  if(el){ el.value = 2; el.dispatchEvent(new Event('change')); }
});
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

function renderStageGrid(){
  const pal = $('#gridPalette'), grid = $('#stageGrid');
  if(!pal || !grid) return;
  const devs = getTubeDevices();
  if((!gridBrush || (gridBrush !== '__ERASE__' && !devs.some(([id]) => id === gridBrush))) && devs.length) gridBrush = devs[0][0];
  const placedDevs = new Set(Object.values(gridCells).map(c => c.deviceId));
  pal.innerHTML = `<button class="gchip ${gridBrush==='__ERASE__'?'sel':''}" data-dev="__ERASE__">Eraser</button>` +
    devs.map(([id, d]) => `<button class="gchip ${gridBrush===id?'sel':''} ${placedDevs.has(id)?'placed':''}" data-dev="${escHtml(id)}">${escHtml(d.config?.name || id)}</button>`).join('');

  const byPos = new Map(Object.entries(gridCells));
  renderStageGridMatrix(grid, {
    cols: gridCols,
    rows: gridRows,
    byPos,
    minColPx: 84,
    renderEmpty: key => `<div class="gcell" data-key="${key}">+</div>`,
    renderItem: (cell, key) => {
      const d = devicesCache[cell.deviceId];
      const name = d?.config?.name || cell.deviceId;
      const { dir, startEdge } = getGridDirInfo(cell.dir, 0);
      return `<div class="gcell filled start-${startEdge}" data-key="${key}" title="Start at ${startEdge} (blue edge)">
        <span>${escHtml(name)}</span>
        <span class="gdir">${dir.label} · start ${startEdge}</span>
      </div>`;
    },
  });
  $('#gridInfo').textContent = `${placedDevs.size} tube(s) placed on ${gridCols}×${gridRows} grid`;
  saveStageGrid();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
}

$('#gridPalette')?.addEventListener('click', e => {
  const btn = e.target.closest('.gchip');
  if(!btn) return;
  gridBrush = btn.dataset.dev;
  renderStageGrid();
});

$('#stageGrid')?.addEventListener('click', e => {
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

$('#stageGrid')?.addEventListener('contextmenu', e => {
  const cellEl = e.target.closest('.gcell');
  if(!cellEl) return;
  e.preventDefault();
  delete gridCells[cellEl.dataset.key];
  renderStageGrid();
});

$('#gridCols')?.addEventListener('change', e => { gridCols = Math.max(1, Math.min(12, Number(e.target.value)||1)); renderStageGrid(); });
$('#gridRows')?.addEventListener('change', e => { gridRows = Math.max(1, Math.min(12, Number(e.target.value)||1)); renderStageGrid(); });
$('#gridClearBtn')?.addEventListener('click', () => { gridCells = {}; renderStageGrid(); });
