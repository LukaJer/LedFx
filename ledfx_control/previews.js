// ---- Copy Scenes Between Layouts ----
let layoutCopySelected = new Set();
function renderLayoutCopyScenes(){
  const sel = $('#layoutCopySrcSel'), box = $('#layoutCopyScenesBox');
  if(!sel || !box) return;
  const allBtn = $('#layoutCopyAllBtn'), noneBtn = $('#layoutCopyNoneBtn'), copyBtn = $('#layoutCopyScenesBtn');
  const curParentId = $('#layoutParentSel')?.value || layoutsCache[layoutEditingId]?.parent_layout_id || '';
  if(curParentId){
    const pName = layoutsCache[curParentId]?.name || curParentId;
    sel.innerHTML = `<option value="">Inherited from ${escHtml(pName)}</option>`;
    sel.disabled = true;
    if(allBtn) allBtn.disabled = true;
    if(noneBtn) noneBtn.disabled = true;
    if(copyBtn) copyBtn.disabled = true;
    box.innerHTML = `<span class="status">Inherits scenes automatically from <b>${escHtml(pName)}</b> &mdash; no manual copying needed.</span>`;
    return;
  }
  sel.disabled = false;
  if(allBtn) allBtn.disabled = false;
  if(noneBtn) noneBtn.disabled = false;
  if(copyBtn) copyBtn.disabled = false;
  const curSrc = sel.value;
  const others = Object.entries(layoutsCache)
    .filter(([id, p]) => id !== layoutEditingId && p && !p.parent_layout_id)
    .sort((a, b) => (a[0] === 'duo' ? -1 : b[0] === 'duo' ? 1 : (a[1].name || a[0]).localeCompare(b[1].name || b[0])));
  sel.innerHTML = `<option value="">Choose template layout…</option>` + others.map(([id, p]) =>
    `<option value="${escHtml(id)}">${escHtml(p.name || id)}</option>`
  ).join('');
  if(curSrc && others.some(([id]) => id === curSrc)) sel.value = curSrc;
  else if(others.some(([id]) => id === 'duo')) sel.value = 'duo';
  else if(others.length) sel.value = others[0][0];

  const srcId = sel.value;
  if(!srcId || !layoutsCache[srcId]){
    box.innerHTML = '<span class="status">No other layouts available.</span>';
    return;
  }
  const srcVirts = new Set(Object.keys(layoutsCache[srcId].virtuals || {}));
  const srcScenes = Object.entries(scenesCache).filter(([, s]) =>
    Object.entries(s?.virtuals || {}).some(([vid, eff]) => eff && eff.type && srcVirts.has(vid))
  );
  if(!srcScenes.length){
    box.innerHTML = '<span class="status">No scenes found in selected layout.</span>';
    return;
  }
  box.innerHTML = srcScenes.map(([sid, s]) => `
    <button type="button" class="gchip ${layoutCopySelected.has(sid)?'sel':''}" data-csid="${escHtml(sid)}">${escHtml(s.name || sid)}</button>
  `).join('');
  box.querySelectorAll('[data-csid]').forEach(b => b.addEventListener('click', () => {
    const sid = b.dataset.csid;
    if(layoutCopySelected.has(sid)) layoutCopySelected.delete(sid);
    else layoutCopySelected.add(sid);
    b.classList.toggle('sel', layoutCopySelected.has(sid));
  }));
}
$('#layoutCopySrcSel')?.addEventListener('change', () => { layoutCopySelected.clear(); renderLayoutCopyScenes(); });
$('#layoutCopyAllBtn')?.addEventListener('click', () => {
  $('#layoutCopyScenesBox')?.querySelectorAll('[data-csid]').forEach(b => {
    layoutCopySelected.add(b.dataset.csid);
    b.classList.add('sel');
  });
});
$('#layoutCopyNoneBtn')?.addEventListener('click', () => {
  layoutCopySelected.clear();
  $('#layoutCopyScenesBox')?.querySelectorAll('[data-csid]').forEach(b => b.classList.remove('sel'));
});
$('#layoutCopyScenesBtn')?.addEventListener('click', async () => {
  const targetVirts = layoutEditVirtuals.size
    ? [...layoutEditVirtuals]
    : Object.keys(layoutsCache[layoutEditingId]?.virtuals || {});
  if(!targetVirts.length){
    toast('Select at least one virtual in "Virtuals in this Layout" first', true);
    return;
  }
  if(!layoutCopySelected.size){
    toast('Select one or more scenes to copy', true);
    return;
  }
  const dst1D = targetVirts.find(v => !v.includes('matrix')) || targetVirts[0];
  const dst2D = targetVirts.find(v => v.includes('matrix')) || dst1D;
  let ok = 0;
  for(const sid of layoutCopySelected){
    const sc = scenesCache[sid];
    if(!sc) continue;
    const newVmap = {};
    for(const [vid, eff] of Object.entries(sc.virtuals || {})){
      if(!eff || !eff.type) continue;
      const dst = vid.includes('matrix') ? dst2D : dst1D;
      newVmap[dst] = eff;
    }
    if(!Object.keys(newVmap).length) continue;
    try{
      await api('/scenes', {
        method: 'POST',
        body: JSON.stringify({
          name: sc.name || sid,
          scene_tags: sc.scene_tags || '',
          virtuals: newVmap,
        }),
      });
      ok++;
    }catch(e){}
  }
  await loadScenes();
  toast(`Copied ${ok} scene(s) to layout`);
});

// === LIVE TUBE EFFECT PREVIEW ===
function isPreviewVisible(){
  const pane = $('#pane-main');
  return pane && !pane.hidden;
}

function isLayoutPreviewVisible(){
  const pane = $('#pane-layout');
  const wrap = $('#layoutEditorWrap');
  return pane && !pane.hidden && (!wrap || !wrap.hidden) && !!$('#layoutPreviewCanvas');
}

function isVirtualsPreviewVisible(){
  const pane = $('#pane-virtuals');
  const sub = $('#virtSubVirtuals');
  return !!(pane && !pane.hidden && (!sub || !sub.hidden) && $('#virtPreviewCanvas'));
}

if($('#previewLiveBtn')) $('#previewLiveBtn').addEventListener('click', ()=>{
  previewLive = !previewLive;
  const btn = $('#previewLiveBtn');
  if(btn){
    btn.textContent = previewLive ? 'Live' : 'Paused';
    btn.classList.toggle('on', previewLive);
  }
  syncVisSubscription();
  if(previewLive) scheduleTubePreview();
  else if($('#previewMeta')) $('#previewMeta').textContent = 'paused';
});

let _lastPreviewDrawAt = 0;
let _previewThrottleT = 0;
function scheduleTubePreview(){
  if(previewRaf || document.hidden || !isPreviewVisible()) return;
  const minInterval = typeof getUiFrameMinIntervalMs === 'function' ? getUiFrameMinIntervalMs() : ((window.innerWidth <= 680) ? 45 : 28);
  if(minInterval > 0){
    const elapsed = performance.now() - _lastPreviewDrawAt;
    if(elapsed < minInterval){
      if(!_previewThrottleT){
        _previewThrottleT = setTimeout(()=>{
          _previewThrottleT = 0;
          scheduleTubePreview();
        }, Math.max(4, minInterval - elapsed));
      }
      return;
    }
  }
  previewRaf = requestAnimationFrame(()=>{
    previewRaf = 0;
    _lastPreviewDrawAt = performance.now();
    drawTubePreview();
  });
}

const deckOutMode = {}, deckOutSnapshot = {}, deckOutBusy = {}, deckFxOpen = {};
const deckZoneSync = {};
let _deckSyncPopoverEl = null;
let _deckSyncPopoverCleanup = null;

function getEnabledTubeLayouts(){
  return Object.entries(layoutsCache || {}).filter(([lid, prof]) => {
    if(!prof || prof.enabled === false) return false;
    if(typeof isDmxLayoutProfile === 'function' && isDmxLayoutProfile(lid, prof)) return false;
    return true;
  });
}

function getDeckSyncPillInfo(deckId){
  const cfg = deckZoneSync[deckId];
  if(cfg && cfg.mode && cfg.mode !== 'independent' && cfg.leader){
    const leaderName = layoutsCache[cfg.leader]?.name || cfg.leader;
    if(cfg.mode === 'frame_mirror'){
      const tMap = { reverse_tubes: 'Rev', flip_lr: 'L↔R', reverse_pixels: '1D Rev' };
      const tSuffix = tMap[cfg.transform] ? ` · ${tMap[cfg.transform]}` : '';
      return {
        cls: 'is-mirror',
        text: `🪞 ${leaderName}${tSuffix}`,
        title: `Frame Mirror from ${leaderName} (${cfg.transform || 'copy'}) — click to configure`,
      };
    }
    const fSuffix = cfg.invertFlip ? ' · ⇄' : '';
    return {
      cls: 'is-link',
      text: `🔗 ${leaderName}${fSuffix}`,
      title: `Scene Link from ${leaderName} — click to configure`,
    };
  }
  const followers = Object.entries(deckZoneSync)
    .filter(([, c]) => c && c.mode !== 'independent' && c.leader === deckId)
    .map(([fid]) => layoutsCache[fid]?.name || fid);
  if(followers.length){
    return {
      cls: 'is-leader',
      text: `★ Leader (${followers.length})`,
      title: `Sync leader for: ${followers.join(', ')}`,
    };
  }
  return {
    cls: '',
    text: 'Indep',
    title: 'Independent zone — click to Link or Frame-Mirror to another tube layout',
  };
}

function buildDeckSyncPillHtml(deckId, layoutProfile){
  if(typeof isDmxLayoutProfile === 'function' && isDmxLayoutProfile(deckId, layoutProfile)) return '';
  if(getEnabledTubeLayouts().length < 2) return '';
  const info = getDeckSyncPillInfo(deckId);
  return `<button type="button" class="deck-sync-pill ${info.cls}" data-deck-sync="${escHtml(deckId)}" title="${escHtml(info.title)}">${escHtml(info.text)}</button>`;
}

function refreshDeckSyncPills(){
  document.querySelectorAll('[data-deck-sync]').forEach(btn => {
    const did = btn.dataset.deckSync;
    if(!did) return;
    const info = getDeckSyncPillInfo(did);
    btn.className = 'deck-sync-pill' + (info.cls ? ' ' + info.cls : '');
    btn.textContent = info.text;
    btn.title = info.title;
  });
}

function syncZoneSyncFromServer(zoneSyncMap){
  for(const k of Object.keys(deckZoneSync)) delete deckZoneSync[k];
  if(zoneSyncMap && typeof zoneSyncMap === 'object'){
    for(const [lid, cfg] of Object.entries(zoneSyncMap)){
      if(cfg && typeof cfg === 'object' && cfg.mode && cfg.mode !== 'independent'){
        deckZoneSync[lid] = { ...cfg };
      }
    }
  }
  refreshDeckSyncPills();
}
window.syncZoneSyncFromServer = syncZoneSyncFromServer;

function closeDeckSyncPopover(){
  if(_deckSyncPopoverCleanup){
    _deckSyncPopoverCleanup();
    _deckSyncPopoverCleanup = null;
  }
  if(_deckSyncPopoverEl){
    _deckSyncPopoverEl.remove();
    _deckSyncPopoverEl = null;
  }
}

function openDeckSyncPopover(anchorBtn, deckId){
  if(_deckSyncPopoverEl && _deckSyncPopoverEl.dataset.deckId === deckId){
    closeDeckSyncPopover();
    return;
  }
  closeDeckSyncPopover();

  const tubeLayouts = getEnabledTubeLayouts();
  const cur = deckZoneSync[deckId] || {
    mode: 'independent',
    leader: '',
    transform: 'copy',
    invertFlip: false,
    invertMirrorSides: false,
    phaseOffset: 0,
  };
  const leaderCandidates = tubeLayouts.filter(([lid]) => {
    if(lid === deckId) return false;
    const c = deckZoneSync[lid];
    return !(c && c.mode && c.mode !== 'independent');
  });
  const isCurrentLeader = Object.values(deckZoneSync).some(
    c => c && c.mode && c.mode !== 'independent' && c.leader === deckId
  );

  let mode = cur.mode || 'independent';
  let leader = cur.leader || (leaderCandidates[0]?.[0] || '');
  let transform = cur.transform || 'copy';
  let invertFlip = !!cur.invertFlip;
  let invertMirrorSides = !!cur.invertMirrorSides;
  let phaseOffset = Number(cur.phaseOffset) || 0;

  const pop = document.createElement('div');
  pop.className = 'deck-sync-pop';
  pop.dataset.deckId = deckId;
  const deckName = layoutsCache[deckId]?.name || deckId;

  const renderPop = () => {
    const leaderOpts = leaderCandidates.length
      ? leaderCandidates.map(([lid, prof]) => `<option value="${escHtml(lid)}" ${lid === leader ? 'selected' : ''}>${escHtml(prof.name || lid)}</option>`).join('')
      : '<option value="">No available leader</option>';
    const followerDisabled = isCurrentLeader ? 'disabled title="Unlink this layout\'s followers first"' : '';
    pop.innerHTML = `
      <div class="dsp-hdr">
        <span>Cross-Layout Sync · <b>${escHtml(deckName)}</b></span>
        <button type="button" class="dsp-x" data-dsp-close>&times;</button>
      </div>
      ${isCurrentLeader ? '<div class="dsp-warn">This layout is currently a leader. Unlink its followers before making it a follower.</div>' : ''}
      <div class="dsp-modes">
        <button type="button" class="tgl ${mode==='independent'?'on':''}" data-dsp-mode="independent">Indep</button>
        <button type="button" class="tgl ${mode==='scene_link'?'on':''}" data-dsp-mode="scene_link" ${followerDisabled}>🔗 Scene Link</button>
        <button type="button" class="tgl ${mode==='frame_mirror'?'on':''}" data-dsp-mode="frame_mirror" ${followerDisabled}>🪞 Frame Mirror</button>
      </div>
      ${mode !== 'independent' ? `
        <label class="dsp-row">
          <span>Leader Layout</span>
          <select data-dsp-leader>${leaderOpts}</select>
        </label>
      ` : ''}
      ${mode === 'frame_mirror' ? `
        <label class="dsp-row">
          <span>Spatial Transform</span>
          <select data-dsp-transform>
            <option value="copy" ${transform==='copy'?'selected':''}>Copy (Exact)</option>
            <option value="reverse_tubes" ${transform==='reverse_tubes'?'selected':''}>Reverse Tubes</option>
            <option value="flip_lr" ${transform==='flip_lr'?'selected':''}>Flip L↔R (Stage Mirror)</option>
            <option value="reverse_pixels" ${transform==='reverse_pixels'?'selected':''}>Reverse Pixels (1D)</option>
          </select>
        </label>
        <div class="dsp-hint">Zero-drift RGB mirror from leader. Follower Blackout / Whiteout / Strobe stay independent.</div>
      ` : ''}
      ${mode === 'scene_link' ? `
        <label class="dsp-chk"><input type="checkbox" data-dsp-flip ${invertFlip?'checked':''}> Invert Flip (opposite sweep)</label>
        <label class="dsp-chk"><input type="checkbox" data-dsp-sides ${invertMirrorSides?'checked':''}> Invert Mirror Sides / Direction</label>
        <label class="dsp-row">
          <span>Phase Offset (<span data-dsp-po-val>${Math.round(phaseOffset * 100)}%</span>)</span>
          <input type="range" data-dsp-po min="0" max="1" step="0.05" value="${phaseOffset}">
        </label>
        <div class="dsp-hint">Mirrors scene, palette, hue &amp; Break/Drop. Clicking a scene on this deck auto-unlinks.</div>
      ` : ''}
      <div class="dsp-actions">
        ${cur.mode && cur.mode !== 'independent' ? '<button type="button" class="btn" data-dsp-unlink>Unlink</button>' : ''}
        <button type="button" class="btn primary" data-dsp-apply ${(mode !== 'independent' && !leader) ? 'disabled' : ''}>Apply</button>
      </div>
    `;
    pop.querySelector('[data-dsp-close]')?.addEventListener('click', () => closeDeckSyncPopover());
    pop.querySelectorAll('[data-dsp-mode]').forEach(b => b.addEventListener('click', () => {
      mode = b.dataset.dspMode;
      renderPop();
    }));
    pop.querySelector('[data-dsp-leader]')?.addEventListener('change', e => {
      leader = e.target.value;
    });
    pop.querySelector('[data-dsp-transform]')?.addEventListener('change', e => {
      transform = e.target.value;
    });
    pop.querySelector('[data-dsp-flip]')?.addEventListener('change', e => {
      invertFlip = e.target.checked;
    });
    pop.querySelector('[data-dsp-sides]')?.addEventListener('change', e => {
      invertMirrorSides = e.target.checked;
    });
    pop.querySelector('[data-dsp-po]')?.addEventListener('input', e => {
      phaseOffset = Number(e.target.value) || 0;
      const lbl = pop.querySelector('[data-dsp-po-val]');
      if(lbl) lbl.textContent = Math.round(phaseOffset * 100) + '%';
    });
    pop.querySelector('[data-dsp-unlink]')?.addEventListener('click', async () => {
      if(typeof window.runLiveAction !== 'function') return;
      try{
        await window.runLiveAction('set_zone_sync', { layout_id: deckId, sync_mode: 'independent' });
        closeDeckSyncPopover();
        if(typeof toast === 'function') toast(`${deckName} unlinked`);
      }catch(err){
        if(typeof toast === 'function') toast('Unlink failed: ' + (err?.message || err), true);
      }
    });
    pop.querySelector('[data-dsp-apply]')?.addEventListener('click', async () => {
      if(typeof window.runLiveAction !== 'function') return;
      try{
        await window.runLiveAction('set_zone_sync', {
          layout_id: deckId,
          sync_mode: mode,
          sync_leader: mode === 'independent' ? '' : leader,
          mirror_transform: transform,
          invert_flip: invertFlip,
          invert_mirror_sides: invertMirrorSides,
          phase_offset: phaseOffset,
        });
        closeDeckSyncPopover();
        if(typeof toast === 'function'){
          const lName = layoutsCache[leader]?.name || leader;
          toast(mode === 'independent'
            ? `${deckName}: Independent`
            : `${deckName} → ${mode === 'frame_mirror' ? 'Mirror' : 'Link'} (${lName})`);
        }
      }catch(err){
        if(typeof toast === 'function') toast('Sync failed: ' + (err?.message || err), true);
      }
    });
  };

  renderPop();
  document.body.appendChild(pop);
  _deckSyncPopoverEl = pop;

  const rect = anchorBtn.getBoundingClientRect();
  const popW = pop.offsetWidth || 280;
  const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.right - popW));
  const top = Math.min(window.innerHeight - (pop.offsetHeight || 220) - 8, rect.bottom + 6);
  pop.style.left = left + 'px';
  pop.style.top = Math.max(8, top) + 'px';

  const onDocClick = (ev) => {
    if(pop.contains(ev.target) || anchorBtn.contains(ev.target)) return;
    closeDeckSyncPopover();
  };
  const onKey = (ev) => {
    if(ev.key === 'Escape') closeDeckSyncPopover();
  };
  setTimeout(() => {
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKey);
  }, 0);
  _deckSyncPopoverCleanup = () => {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKey);
  };
}
async function toggleDeckOutMode(deckId, mode, card){
  if(guardLock() || deckOutBusy[deckId]) return;
  deckOutBusy[deckId] = true;
  const cur = deckOutMode[deckId] || '';
  try{
    const nextMode = cur === mode ? '' : mode;
    deckOutMode[deckId] = nextMode;
    card?.querySelectorAll('[data-deck-out]').forEach(b => b.classList.toggle('on', b.dataset.deckOut === nextMode));
    if(typeof window.runLiveAction === 'function'){
      await window.runLiveAction('set_out_mode', { zone_id: deckId, mode: nextMode || 'normal' });
    }
  }catch(e){
    if(cur) deckOutMode[deckId] = cur;
    else delete deckOutMode[deckId];
    card?.querySelectorAll('[data-deck-out]').forEach(b => b.classList.toggle('on', b.dataset.deckOut === cur));
    if(typeof toast === 'function') toast('Deck output mode failed: ' + (e?.message || e), true);
  }finally{
    deckOutBusy[deckId] = false;
  }
}

let multiPreviewKey = '', multiCardRefs = {};

function buildDeckSceneButtonHtml(g, { chosenActive, orient, activeTag, orientOn, scyc, deckId }){
  const sid = g.primaryId;
  const s = scenesCache[sid];
  const vis = typeof buildSceneCardVisuals === 'function'
    ? buildSceneCardVisuals(s, g.variants, chosenActive, deckId || '')
    : { styleAttr: '', glyphHtml: '', pipsHtml: '', originBadgeHtml: '', activeEffs: Object.entries(s?.virtuals || {}).filter(([,eff]) => eff && eff.type) };
  const activeEffs = vis.activeEffs;
  const segStyles = [...new Set(activeEffs.map(([,eff]) => sceneSegmentStyle(eff)))];
  const strip = segStyles.length ? segStyles.map(st => `<span style="${st}"></span>`).join('') : '<span style="background:var(--panel2);opacity:.4"></span>';
  const isCur = g.variants.some(v => v.id === chosenActive);
  const orientOk = !orient || g.variants.some(v => typeof sceneMatchesOrientation !== 'function' || sceneMatchesOrientation(scenesCache[v.id], orient));
  const hide = !!(activeTag && !g.allTags.includes(activeTag)) || !!(orientOn && !orientOk);
  const inPool = !scyc.pool || g.variants.some(v => scyc.pool.has(v.id));
  const groupIdsStr = g.variants.map(v => v.id).join(',');
  const tagTip = g.allTags.length ? `\nTags: ${g.allTags.join(', ')}` : '';
  const tip = (g.variants.length > 1
    ? g.variants.map(v => `${v.label}: ${v.name}`).join('\n')
    : g.displayName) + tagTip;
  const badgesRow = (vis.originBadgeHtml || g.allTags.length)
    ? `<div class="scene-tags">${vis.originBadgeHtml}${g.allTags.map(t => `<span class="stag stag-${escHtml(t)}">${escHtml(t)}</span>`).join('')}</div>`
    : '';
  return `<button class="scene ${isCur?'cur':''}" ${vis.styleAttr} data-id="${escHtml(sid)}" data-group-key="${escHtml(g.baseKey)}" data-group-ids="${escHtml(groupIdsStr)}" data-tags="${escHtml(g.allTags.join(','))}" data-orient-ok="${orientOk?'1':'0'}" data-fullname="${escHtml(g.displayName)}" title="${escHtml(tip)}" ${hide?'hidden':''}><div class="scene-head">${vis.glyphHtml}<span class="scene-name">${escHtml(g.displayName)}</span><span class="cyc-pick ${inPool?'on':''}" data-scyc="${escHtml(sid)}" data-group-ids="${escHtml(groupIdsStr)}" title="Include in scene cycle">${inPool?'&#10003;':''}</span></div>${badgesRow}${vis.pipsHtml}<div class="scene-strip">${strip}</div></button>`;
}

const deckCrossLayoutFilter = {};

function buildDeckSceneCardsHtml(deckId, layoutProfile, scyc){
  const crossOn = !!deckCrossLayoutFilter[deckId];
  const isDmx = typeof isDmxLayoutProfile === 'function' && isDmxLayoutProfile(deckId, layoutProfile);
  const zIds = Object.keys(scenesCache).filter(sid => !isSceneHidden(sid) && sceneMatchesLayoutFor(scenesCache[sid], deckId, 0, { includeCrossLayout: crossOn }));
  const activeIds = zIds.filter(sid => isSceneLiveActive(scenesCache[sid], deckId));
  const preferred = lastDeckScene[deckId];
  let chosenActive = null;
  if(preferred && activeIds.includes(preferred)){
    chosenActive = preferred;
  }else if(activeIds.length){
    chosenActive = activeIds.sort((a,b)=>{
      const ca = Object.values(scenesCache[a]?.virtuals||{}).filter(e=>e&&e.type).length;
      const cb = Object.values(scenesCache[b]?.virtuals||{}).filter(e=>e&&e.type).length;
      return cb - ca;
    })[0];
  }
  const allTags = [...new Set(zIds.flatMap(sid => getSceneTags(scenesCache[sid])))].filter(t => !(typeof HIDDEN_MAIN_TAGS !== 'undefined' && HIDDEN_MAIN_TAGS.has(t))).sort();
  const activeTag = allTags.includes(deckTagFilter[deckId]) ? deckTagFilter[deckId] : '';
  const orient = (layoutProfile?.orientation || '').toLowerCase();
  const orientOn = !!(orient && deckOrientFilter[deckId]);
  const orientPillHtml = (orient === 'vertical' || orient === 'horizontal')
    ? `<button type="button" class="tag-pill ${orientOn ? 'on' : ''}" data-orient-filter="${escHtml(orient)}" title="Filter scenes compatible with ${escHtml(orient)} tubes">${orient === 'vertical' ? 'Vert Fit' : 'Horiz Fit'}</button>`
    : '';
  const crossPillHtml = !isDmx
    ? `<button type="button" class="tag-pill ${crossOn ? 'on' : ''}" data-cross-layout-filter="${escHtml(deckId)}" title="Include adaptable scenes from other tube layouts">Cross-Layout</button>`
    : '';
  const tagBarHtml = (allTags.length || orientPillHtml || crossPillHtml)
    ? `<div class="tag-bar">${allTags.length ? `<button class="tag-pill ${!activeTag?'on':''}" data-tag="">All</button>${allTags.map(t => `<button class="tag-pill ${activeTag===t?'on':''}" data-tag="${escHtml(t)}">${escHtml(t)}</button>`).join('')}` : ''}${orientPillHtml}${crossPillHtml}</div>`
    : '';
  const zGroups = typeof groupScenesByRoman === 'function'
    ? groupScenesByRoman(zIds)
    : zIds.map(sid => ({
        baseKey: sid.toLowerCase(),
        displayName: scenesCache[sid]?.name || sid,
        primaryId: sid,
        variants: [{ id: sid, label: 'I', name: scenesCache[sid]?.name || sid }],
        allTags: getSceneTags(scenesCache[sid]),
      }));
  const zHtml = zGroups.length
    ? zGroups.map(g => buildDeckSceneButtonHtml(g, { chosenActive, orient, activeTag, orientOn, scyc, deckId })).join('')
    : '<span class="status">No scenes for this layout</span>';
  return { tagBarHtml, zHtml };
}

function buildMultiDeckCardHtml(id, p, enabledCount, deckCollapsed){
  const scyc = getDeckSceneCycle(id);
  const { tagBarHtml, zHtml } = buildDeckSceneCardsHtml(id, p, scyc);
  const dc = getDeckCycle(id);
  const palColorHtml = typeof renderPaletteGridHtml === 'function'
    ? renderPaletteGridHtml(dc.pool, dc.pal?.name || '', 'pi', id, 'color')
    : '';
  const palParamHtml = typeof renderPaletteGridHtml === 'function'
    ? renderPaletteGridHtml(dc.pool, dc.pal?.name || '', 'pi', id, 'parametric')
    : '';
  const deckIsParam = dc.pal?.kind === 'parametric';
  const deckDefHue = Math.round(dc.pal?.default_hue ?? 210);
  const deckLiveHue = typeof getParamBaseHue === 'function' ? getParamBaseHue(id, deckDefHue) : deckDefHue;
  const deckHueTrack = typeof buildParametricHueTrackGradient === 'function' ? buildParametricHueTrackGradient() : '';
  const hitsHtml = typeof renderHitStripHtml === 'function'
    ? renderHitStripHtml(id, { compact: true, showKbd: false, dataAttr: 'data-hi' })
    : '';
  const hitSynced = typeof isLayoutHitSynced === 'function' ? isLayoutHitSynced(id) : true;
  const macrosHtml = (typeof MACROS !== 'undefined' ? MACROS : []).map((m, mi) => {
    const pal = macroPalette(m);
    const tip = `${pal.name} · Speed ${Math.round(m.sp*100)}% · Sens ${Math.round(m.se*100)}%`;
    return `<div class="macro-wrap"><button type="button" class="macro" data-mi="${mi}" title="${escHtml(tip)}" style="background:linear-gradient(135deg,${pal.colors.join(',')})">${escHtml(m.n)}</button></div>`;
  }).join('');
  const scCol = !!(deckCollapsed && deckCollapsed[id + ':scenes']);
  const palCol = !!(deckCollapsed && deckCollapsed[id + ':pal']);
  const ctl = typeof getDeckCardCtl === 'function' ? getDeckCardCtl(id) : { bri: 80, spd: 50, sns: 50 };
  const orient = (p.orientation || '').toLowerCase();
  const inheritParts = [];
  if(p.parent_layout_id) inheritParts.push(`&crarr; ${escHtml(layoutsCache[p.parent_layout_id]?.name || p.parent_layout_id)}`);
  if(orient) inheritParts.push(escHtml(orient === 'horizontal' ? 'horiz' : orient));
  const inheritHtml = inheritParts.length ? `<span class="status" style="font-size:10px">${inheritParts.join(' &middot; ')}</span>` : '';
  const applyBgOn = typeof isApplyBgEnabled === 'function' && isApplyBgEnabled();
  const keepPalOn = typeof isKeepPalette === 'function' && isKeepPalette(id);
  const palModeOptsHtml = typeof renderPalCycleModeOptionsHtml === 'function'
    ? renderPalCycleModeOptionsHtml(deckIsParam, dc.mode)
    : `
      <option value="bpm_pal" ${dc.mode==='bpm_pal'?'selected':''}>BPM → Next Palette</option>
      <option value="bpm_var" ${dc.mode==='bpm_var'?'selected':''}>BPM → Next Variant</option>
      <option value="bpm_rot" ${dc.mode==='bpm_rot'?'selected':''}>BPM → Rotate Colors</option>
      <option value="audio_pal" ${dc.mode==='audio_pal'?'selected':''}>Audio Peak → Next Palette</option>
      <option value="audio_var" ${dc.mode==='audio_var'?'selected':''}>Audio Peak → Next Variant</option>
      <option value="audio_rot" ${dc.mode==='audio_rot'?'selected':''}>Audio Peak → Rotate Colors</option>`;
  const syncPillHtml = buildDeckSyncPillHtml(id, p);
  return `
  <div class="lprev-card" data-deck="${escHtml(id)}">
    <div class="lprev-top">
      <div class="lprev-top-left">
        <div class="lprev-head" data-open-tab title="Click to open ${escHtml(p.name || id)} tab">
          <span class="lprev-title">${escHtml(p.name || id)}</span>${inheritHtml}
          <span class="status" data-meta></span>
        </div>
        <div class="lprev-bri"><input type="range" data-ctl="bri" min="0" max="100" value="${ctl.bri}" title="Layout Brightness"><span class="lprev-bri-val" data-val="bri">${ctl.bri}%</span></div>
      </div>
      ${syncPillHtml}
    </div>
    ${enabledCount > 1 ? `<div class="lprev-hits-top">
      <div class="lprev-hits">${hitsHtml}</div>
      <button type="button" class="tgl lprev-hit-sync ${hitSynced?'on':''}" data-hit-sync title="Sync this layout to Master Hits in the top bar">${hitSynced?'Sync':'Indep'}</button>
    </div>` : ''}
    <canvas data-open-tab title="Click to open ${escHtml(p.name || id)} tab"></canvas>
    <div class="lprev-sub compact-hide">Vibe Macros</div>
    <div class="macros lprev-macros compact-hide">${macrosHtml}</div>
    <div class="lprev-sub"><span class="lprev-fold ${scCol?'collapsed':''}" data-fold-toggle="scenes"><span class="tri">&#9662;</span> Scenes</span></div>
    <div class="variant-bar" data-variant-bar hidden></div>
    <div data-fold-body="scenes" class="${scCol?'lprev-box-collapsed':''}">
    ${tagBarHtml}
    <div class="lprev-scenes">${zHtml}</div>
    <div class="pal-cyc" style="margin-top:6px">
      <button class="tgl ${scyc.on?'on':''}" data-scyc-btn>${scyc.on?'Scene Cycle ON':'Scene Cycle OFF'}</button>
      <select data-scyc-div title="Scene switch interval">
        <option value="4b" ${scyc.div==='4b'?'selected':''}>1 Bar</option>
        <option value="8b" ${scyc.div==='8b'?'selected':''}>2 Bars</option>
        <option value="16b" ${scyc.div==='16b'?'selected':''}>4 Bars</option>
        <option value="32b" ${scyc.div==='32b'?'selected':''}>8 Bars</option>
        <option value="15s" ${scyc.div==='15s'?'selected':''}>15 s</option>
        <option value="30s" ${scyc.div==='30s'?'selected':''}>30 s</option>
        <option value="60s" ${scyc.div==='60s'?'selected':''}>60 s</option>
      </select>
      <button class="btn" data-scyc-all style="padding:5px 9px;font-size:11px" title="Include all scenes in cycle">All</button>
      <button class="btn" data-scyc-none style="padding:5px 9px;font-size:11px" title="Clear scene cycle selection">None</button>
      <label class="status" style="display:inline-flex;align-items:center;gap:4px;cursor:pointer"><input type="checkbox" data-scyc-rand ${scyc.rand?'checked':''}> Shuffle</label>
    </div>
    </div>
    <div class="lprev-sub" style="display:flex;align-items:center;justify-content:space-between;gap:8px"><span class="lprev-fold ${palCol?'collapsed':''}" data-fold-toggle="pal"><span class="tri">&#9662;</span> Palette</span><span style="display:inline-flex;align-items:center;gap:6px"><button type="button" class="btn" data-shift-pal title="Rotate the active palette's colors by 1 step" style="padding:4px 9px;font-size:11px">&#8635; Shift</button><button type="button" class="tgl ${applyBgOn?'on':''}" data-apply-bg aria-pressed="${applyBgOn?'true':'false'}" title="Apply palette background color to effects" style="padding:4px 9px;font-size:11px">Apply BG</button><button type="button" class="tgl ${keepPalOn?'on':''}" data-keep-pal="${escHtml(id)}" aria-pressed="${keepPalOn?'true':'false'}" title="Keep the active palette when switching scenes on this layout" style="padding:4px 9px;font-size:11px">Keep Palette</button><button type="button" class="btn full-color-btn" data-full-color style="${deckFullColor[id]?`border-color:${deckFullColor[id]}`:''}" title="Apply a solid pure color to this layout"><span class="fc-dot" style="${deckFullColor[id]?`background:${deckFullColor[id]}`:''}"></span><span>Full Color</span></button></span></div>
    <div data-fold-body="pal" class="${palCol?'lprev-box-collapsed':''}">
    <div class="lprev-pal-split">
      <div class="pal-box pal-box-color">
        <div class="pal-box-hdr">Color Palettes</div>
        <div class="lprev-pal">${palColorHtml}</div>
      </div>
      <div class="pal-box pal-box-param">
        <div class="pal-box-hdr">Parametric</div>
        <div class="lprev-pal lprev-pal-param">${palParamHtml}</div>
      </div>
    </div>
    <div class="pal-hue-bar ${deckIsParam?'':'is-disabled'}" data-pal-hue-bar="${escHtml(id)}" title="Base Hue (0°–360°) for the active Parametric palette. Double-click or press ↺ to reset to recipe default.">
      <span class="pal-hue-lbl">Base Hue</span>
      <input type="range" class="pal-hue-slider" data-pal-hue-slider aria-label="Base Hue" min="0" max="359" step="1" value="${deckLiveHue}" style="${deckHueTrack?`background:${deckHueTrack}`:''}" ${deckIsParam?'':'disabled'}>
      <span class="pal-hue-val ${deckIsParam?'is-shifted':''}" data-pal-hue-val>${deckIsParam?`${deckLiveHue}°`:'—'}</span>
      <button type="button" class="btn pal-hue-rst" data-pal-hue-reset title="Reset Base Hue to recipe default" ${deckIsParam && deckLiveHue !== deckDefHue ? '' : 'disabled'}>&#8634;</button>
    </div>
    <div class="pal-cyc">
      <button class="tgl ${dc.on?'on':''}" data-cyc-btn>${dc.on?'Cycle ON':'Cycle OFF'}</button>
      <select data-cyc-mode title="Cycler mode">
        ${palModeOptsHtml}
      </select>
      <select data-cyc-div title="BPM divider">
        <option value="0.5" ${dc.div===0.5?'selected':''}>1/2 Beat</option>
        <option value="1" ${dc.div===1?'selected':''}>1 Beat</option>
        <option value="2" ${dc.div===2?'selected':''}>2 Beats</option>
        <option value="4" ${dc.div===4?'selected':''}>1 Bar (4 Beats)</option>
        <option value="8" ${dc.div===8?'selected':''}>2 Bars (8 Beats)</option>
        <option value="16" ${dc.div===16?'selected':''}>4 Bars (16 Beats)</option>
      </select>
      <button class="btn" data-cyc-all style="padding:5px 9px;font-size:11px" title="Include all palettes in cycle">All</button>
      <button class="btn" data-cyc-none style="padding:5px 9px;font-size:11px" title="Clear cycle selection">None</button>
      <label class="status" style="display:inline-flex;align-items:center;gap:4px;cursor:pointer"><input type="checkbox" data-cyc-rand ${dc.rand?'checked':''}> Shuffle</label>
    </div>
    <div class="status" style="margin-top:6px;line-height:1.45;font-size:10px">
      <b>BPM</b>: steady beat timer &middot; <b>Audio Peak</b>: bass spike trigger &middot; <b>Next Palette</b>: next pooled palette &middot; <b>Rotate Colors</b>: shifts current palette stops.
    </div>
    </div>
  </div>`;
}

function wireDeckScenes(card, deckId){
  card.querySelectorAll('.tag-bar .tag-pill[data-tag]').forEach(tb => tb.addEventListener('click', e => {
    e.stopPropagation();
    const tag = tb.dataset.tag || '';
    deckTagFilter[deckId] = tag;
    applyDeckTagFilter(card, tag);
  }));
  card.querySelectorAll('.tag-bar [data-orient-filter]').forEach(ob => ob.addEventListener('click', e => {
    e.stopPropagation();
    deckOrientFilter[deckId] = !deckOrientFilter[deckId];
    ob.classList.toggle('on', !!deckOrientFilter[deckId]);
    applyDeckTagFilter(card, deckTagFilter[deckId] || '');
  }));
  card.querySelectorAll('[data-cross-layout-filter]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const did = btn.dataset.crossLayoutFilter || deckId;
      deckCrossLayoutFilter[did] = !deckCrossLayoutFilter[did];
      multiPreviewKey = '';
      if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    });
  });

  card.querySelectorAll('.lprev-scenes .scene').forEach(btn => {
    const resolveTargetId = () => {
      const groupIds = (btn.dataset.groupIds || btn.dataset.id || '').split(',').filter(Boolean);
      const activeSid = typeof getActiveSceneForScope === 'function' ? getActiveSceneForScope(deckId) : '';
      if(groupIds.length >= 2 && activeSid && groupIds.includes(activeSid)){
        const idx = groupIds.indexOf(activeSid);
        return groupIds[(idx + 1) % groupIds.length];
      }
      const gKey = btn.dataset.groupKey || '';
      const remembered = (typeof lastGroupVariant !== 'undefined' && gKey) ? lastGroupVariant[`${deckId}::${gKey}`] : '';
      return (remembered && groupIds.includes(remembered)) ? remembered : btn.dataset.id;
    };
    btn.addEventListener('click', e => {
      e.stopPropagation();
      if(e.target.closest('.cyc-pick')) return;
      const pip = e.target.closest('.scene-pip[data-var-id]');
      const targetId = pip ? pip.dataset.varId : resolveTargetId();
      if(e.shiftKey && typeof queueDropScene === 'function'){
        queueDropScene(targetId, deckId);
        return;
      }
      activateScene(targetId, deckId);
    });
    btn.addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      if(typeof queueDropScene === 'function') queueDropScene(resolveTargetId(), deckId);
    });
  });
  card.querySelectorAll('.lprev-scenes .cyc-pick').forEach(pk => pk.addEventListener('click', e => {
    e.stopPropagation();
    const scyc = getDeckSceneCycle(deckId);
    if(!scyc.pool) scyc.pool = new Set(typeof getSceneCycleTargetIds === 'function' ? getSceneCycleTargetIds(deckId) : [...card.querySelectorAll('.lprev-scenes .scene')].map(b => b.dataset.id));
    const groupIds = (pk.dataset.groupIds || pk.dataset.scyc || '').split(',').filter(Boolean);
    const allIn = groupIds.every(gid => scyc.pool.has(gid));
    for(const gid of groupIds){
      if(allIn) scyc.pool.delete(gid);
      else scyc.pool.add(gid);
    }
    pk.classList.toggle('on', !allIn);
    pk.textContent = !allIn ? '✓' : '';
    if(typeof pushSceneCyclerToServer === 'function') pushSceneCyclerToServer(deckId);
  }));
}

function wireDeckPalettes(card, deckId){
  card.querySelector('[data-shift-pal]')?.addEventListener('click', e => {
    e.stopPropagation();
    if(typeof shiftPaletteColors === 'function') shiftPaletteColors(deckId);
  });
  const hueBar = card.querySelector('[data-pal-hue-bar]');
  if(hueBar){
    hueBar.addEventListener('click', e => e.stopPropagation());
    const hSl = hueBar.querySelector('[data-pal-hue-slider]');
    const hRst = hueBar.querySelector('[data-pal-hue-reset]');
    hSl?.addEventListener('input', e => {
      e.stopPropagation();
      if(typeof applyLivePaletteHueShift === 'function') applyLivePaletteHueShift(deckId, Number(e.target.value), false);
    });
    hSl?.addEventListener('change', e => {
      e.stopPropagation();
      if(typeof applyLivePaletteHueShift === 'function') applyLivePaletteHueShift(deckId, Number(e.target.value), true);
    });
    hSl?.addEventListener('dblclick', e => {
      e.stopPropagation();
      if(typeof applyLivePaletteHueShift === 'function') applyLivePaletteHueShift(deckId, null, true);
    });
    hRst?.addEventListener('click', e => {
      e.stopPropagation();
      if(typeof applyLivePaletteHueShift === 'function') applyLivePaletteHueShift(deckId, null, true);
    });
  }
  card.querySelector('[data-full-color]')?.addEventListener('click', e => {
    e.stopPropagation();
    const btn = e.currentTarget;
    const curHex = deckFullColor[deckId] || getDeckCycle(deckId).pal?.colors?.[0] || '#ff0000';
    openPureColorPopover(btn, curHex, (hex, isLiveInput) => {
      const pal = { name: `Full ${hex}`, colors: [hex, hex, hex, hex] };
      deckFullColor[deckId] = hex;
      getDeckCycle(deckId).pal = pal;
      const dot = btn.querySelector('.fc-dot');
      if(dot) dot.style.background = hex;
      btn.style.borderColor = hex;
      applyPalette(pal, !!isLiveInput, deckId);
    });
  });
  card.querySelectorAll('.lprev-pal .swatch').forEach(sw => sw.addEventListener('click', e => {
    e.stopPropagation();
    if(e.target.closest('.cyc-pick')) return;
    const groupKey = sw.dataset.pgroup || '';
    if(typeof clickPaletteGroupTile === 'function' && groupKey){
      clickPaletteGroupTile(groupKey, deckId);
    }else{
      const pal = PALETTES[Number(sw.dataset.pi)];
      if(pal){ getDeckCycle(deckId).pal = pal; applyPalette(pal, false, deckId, { userClick: true }); }
    }
  }));
  card.querySelectorAll('.lprev-pal .cyc-pick').forEach(pk => pk.addEventListener('click', e => {
    e.stopPropagation();
    const dc = getDeckCycle(deckId);
    const groupKey = pk.dataset.cycGroup || '';
    if(!groupKey) return;
    if(dc.pool.has(groupKey)) dc.pool.delete(groupKey);
    else dc.pool.add(groupKey);
    const on = dc.pool.has(groupKey);
    pk.classList.toggle('on', on);
    pk.textContent = on ? '✓' : '';
    if(typeof pushPaletteCyclerToServer === 'function') pushPaletteCyclerToServer(deckId);
  }));
  card.querySelector('[data-apply-bg]')?.addEventListener('click', e => {
    e.stopPropagation();
    if(typeof toggleApplyBg === 'function') toggleApplyBg();
  });
  card.querySelector('[data-keep-pal]')?.addEventListener('click', e => {
    e.stopPropagation();
    if(typeof toggleKeepPalette === 'function') toggleKeepPalette(deckId);
  });
}

function wireDeckCyclers(card, deckId){
  const cycBtn = card.querySelector('[data-cyc-btn]');
  const cycMode = card.querySelector('[data-cyc-mode]');
  const cycDiv = card.querySelector('[data-cyc-div]');
  cycBtn?.addEventListener('click', e => {
    e.stopPropagation();
    const dc = getDeckCycle(deckId);
    dc.on = !dc.on;
    dc.nextAt = Date.now();
    cycBtn.classList.toggle('on', dc.on);
    cycBtn.textContent = dc.on ? 'Cycle ON' : 'Cycle OFF';
    if(typeof pushPaletteCyclerToServer === 'function') pushPaletteCyclerToServer(deckId);
  });
  cycMode?.addEventListener('change', e => {
    getDeckCycle(deckId).mode = e.target.value;
    if(typeof pushPaletteCyclerToServer === 'function') pushPaletteCyclerToServer(deckId);
  });
  cycDiv?.addEventListener('change', e => {
    const dc = getDeckCycle(deckId);
    dc.div = Number(e.target.value) || 1;
    dc.nextAt = Date.now();
    if(typeof pushPaletteCyclerToServer === 'function') pushPaletteCyclerToServer(deckId);
  });
  card.querySelector('[data-cyc-all]')?.addEventListener('click', e => {
    e.stopPropagation();
    const dc = getDeckCycle(deckId);
    dc.pool = new Set(typeof getPaletteGroups === 'function' ? getPaletteGroups().map(g => g.key) : PALETTES.map(p => p.name));
    card.querySelectorAll('.lprev-pal .cyc-pick').forEach(pk => { pk.classList.add('on'); pk.textContent = '✓'; });
    if(typeof pushPaletteCyclerToServer === 'function') pushPaletteCyclerToServer(deckId);
  });
  card.querySelector('[data-cyc-none]')?.addEventListener('click', e => {
    e.stopPropagation();
    getDeckCycle(deckId).pool.clear();
    card.querySelectorAll('.lprev-pal .cyc-pick').forEach(pk => { pk.classList.remove('on'); pk.textContent = ''; });
    if(typeof pushPaletteCyclerToServer === 'function') pushPaletteCyclerToServer(deckId);
  });
  card.querySelector('[data-cyc-rand]')?.addEventListener('change', e => {
    e.stopPropagation();
    getDeckCycle(deckId).rand = e.target.checked;
    if(typeof pushPaletteCyclerToServer === 'function') pushPaletteCyclerToServer(deckId);
  });

  card.querySelector('[data-scyc-btn]')?.addEventListener('click', e => {
    e.stopPropagation();
    const scyc = getDeckSceneCycle(deckId);
    scyc.on = !scyc.on;
    scyc.nextAt = Date.now() + sceneIntervalMs(scyc.div);
    e.currentTarget.classList.toggle('on', scyc.on);
    e.currentTarget.textContent = scyc.on ? 'Scene Cycle ON' : 'Scene Cycle OFF';
    if(typeof pushSceneCyclerToServer === 'function') pushSceneCyclerToServer(deckId);
  });
  card.querySelector('[data-scyc-all]')?.addEventListener('click', e => {
    e.stopPropagation();
    const scyc = getDeckSceneCycle(deckId);
    const allIds = [];
    card.querySelectorAll('.lprev-scenes .scene').forEach(b => {
      const gids = (b.dataset.groupIds || b.dataset.id || '').split(',').filter(Boolean);
      for(const gid of gids) allIds.push(gid);
    });
    scyc.pool = new Set(allIds);
    card.querySelectorAll('.lprev-scenes .cyc-pick').forEach(pk => { pk.classList.add('on'); pk.textContent = '✓'; });
    if(typeof pushSceneCyclerToServer === 'function') pushSceneCyclerToServer(deckId);
  });
  card.querySelector('[data-scyc-none]')?.addEventListener('click', e => {
    e.stopPropagation();
    getDeckSceneCycle(deckId).pool = new Set();
    card.querySelectorAll('.lprev-scenes .cyc-pick').forEach(pk => { pk.classList.remove('on'); pk.textContent = ''; });
    if(typeof pushSceneCyclerToServer === 'function') pushSceneCyclerToServer(deckId);
  });
  card.querySelector('[data-scyc-div]')?.addEventListener('change', e => {
    e.stopPropagation();
    const scyc = getDeckSceneCycle(deckId);
    scyc.div = e.target.value;
    scyc.nextAt = Date.now() + sceneIntervalMs(scyc.div);
    if(typeof pushSceneCyclerToServer === 'function') pushSceneCyclerToServer(deckId);
  });
  card.querySelector('[data-scyc-rand]')?.addEventListener('change', e => {
    e.stopPropagation();
    getDeckSceneCycle(deckId).rand = e.target.checked;
    if(typeof pushSceneCyclerToServer === 'function') pushSceneCyclerToServer(deckId);
  });
}

function wireDeckControlsAndHits(card, deckId){
  card.querySelectorAll('.lprev-macros .macro').forEach(mb => mb.addEventListener('click', async e => {
    e.stopPropagation();
    if(guardLock()) return;
    const m = MACROS[Number(mb.dataset.mi)];
    if(!m) return;
    const pal = macroPalette(m);
    await quantWait(S.qnt);
    const spEl = card.querySelector('[data-ctl="spd"]'), spVal = card.querySelector('[data-val="spd"]');
    if(spEl) spEl.value = m.sp * 100;
    if(spVal) spVal.textContent = Math.round(m.sp * 100) + '%';
    const snEl = card.querySelector('[data-ctl="sns"]'), snVal = card.querySelector('[data-val="sns"]');
    if(snEl) snEl.value = m.se * 100;
    if(snVal) snVal.textContent = Math.round(m.se * 100) + '%';
    getDeckCycle(deckId).pal = pal;
    applyPalette(pal, false, deckId);
    setSpeed(m.sp, deckId);
    setSensitivity(m.se, deckId);
  }));
  card.querySelectorAll('[data-deck-out]').forEach(ob => ob.addEventListener('click', e => {
    e.stopPropagation();
    toggleDeckOutMode(deckId, ob.dataset.deckOut, card);
  }));
  card.querySelector('[data-deck-sync]')?.addEventListener('click', e => {
    e.stopPropagation();
    if(guardLock()) return;
    openDeckSyncPopover(e.currentTarget, deckId);
  });
  card.querySelectorAll('[data-open-tab]').forEach(el => el.addEventListener('click', e => {
    e.stopPropagation();
    const tabBtn = [...document.querySelectorAll('#tabs button[data-t="main"]')].find(b => (b.dataset.deck || '') === deckId);
    if(tabBtn){
      tabBtn.click();
    }else if(typeof renderDeckTabs === 'function'){
      activeDeckId = deckId;
      renderDeckTabs();
      if(typeof renderScenes === 'function') renderScenes();
      if(typeof renderPalettes === 'function') renderPalettes();
      if(typeof syncPaletteHueUI === 'function') syncPaletteHueUI();
      if(typeof syncKeepPaletteUI === 'function') syncKeepPaletteUI();
      if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    }
  }));
  card.querySelectorAll('[data-fold-toggle]').forEach(ft => ft.addEventListener('click', e => {
    e.stopPropagation();
    const which = ft.dataset.foldToggle;
    const body = card.querySelector(`[data-fold-body="${which}"]`);
    const nowCol = !ft.classList.contains('collapsed');
    ft.classList.toggle('collapsed', nowCol);
    if(body) body.classList.toggle('lprev-box-collapsed', nowCol);
    try{
      const map = JSON.parse(localStorage.getItem('ledfx_deck_collapsed') || '{}');
      map[deckId + ':' + which] = nowCol;
      localStorage.setItem('ledfx_deck_collapsed', JSON.stringify(map));
    }catch(err){}
  }));

  let zBriT, zSpdT, zSnsT;
  card.querySelector('[data-ctl="bri"]')?.addEventListener('input', e => {
    const v = Number(e.target.value);
    const lbl = card.querySelector('[data-val="bri"]'); if(lbl) lbl.textContent = v + '%';
    clearTimeout(zBriT); zBriT = setTimeout(() => setZoneBrightness(v / 100, deckId), 150);
  });
  card.querySelector('[data-ctl="spd"]')?.addEventListener('input', e => {
    const v = Number(e.target.value);
    const lbl = card.querySelector('[data-val="spd"]'); if(lbl) lbl.textContent = v + '%';
    clearTimeout(zSpdT); zSpdT = setTimeout(() => setSpeed(v / 100, deckId), 150);
  });
  card.querySelector('[data-ctl="spd"]')?.addEventListener('dblclick', e => {
    clearTimeout(zSpdT);
    e.target.value = 50;
    const lbl = card.querySelector('[data-val="spd"]'); if(lbl) lbl.textContent = '50%';
    setSpeed(0.5, deckId, true);
  });
  card.querySelector('[data-ctl="sns"]')?.addEventListener('input', e => {
    const v = Number(e.target.value);
    const lbl = card.querySelector('[data-val="sns"]'); if(lbl) lbl.textContent = v + '%';
    clearTimeout(zSnsT); zSnsT = setTimeout(() => setSensitivity(v / 100, deckId), 150);
  });
  card.querySelector('[data-ctl="sns"]')?.addEventListener('dblclick', e => {
    clearTimeout(zSnsT);
    e.target.value = 50;
    const lbl = card.querySelector('[data-val="sns"]'); if(lbl) lbl.textContent = '50%';
    setSensitivity(0.5, deckId, true);
  });

  card.querySelector('[data-hit-sync]')?.addEventListener('click', e => {
    e.stopPropagation();
    if(typeof isLayoutHitSynced !== 'function' || typeof setLayoutHitSynced !== 'function') return;
    const next = !isLayoutHitSynced(deckId);
    setLayoutHitSynced(deckId, next);
    e.currentTarget.classList.toggle('on', next);
    e.currentTarget.textContent = next ? 'Sync' : 'Indep';
    if(typeof renderLiveHitSettingsUI === 'function') renderLiveHitSettingsUI();
  });
  card.querySelectorAll('.lprev-hits .hit-btn').forEach(hb => {
    const h = HITS[Number(hb.dataset.hi)];
    if(!h) return;
    if(typeof bindHitPadEvents === 'function') bindHitPadEvents(hb, h, deckId);
  });
  if(typeof bindHitStripBurstPicker === 'function') bindHitStripBurstPicker(card.querySelector('.lprev-hits'), deckId);
}

function wireMultiDeckCard(card, deckId){
  wireDeckControlsAndHits(card, deckId);
  wireDeckScenes(card, deckId);
  wireDeckPalettes(card, deckId);
  wireDeckCyclers(card, deckId);
}

function rebuildMultiDeckGrid(multiGrid, enabledLayouts){
  if(typeof releaseMomentaryHits === 'function') releaseMomentaryHits();
  let deckCollapsed = {};
  try{ deckCollapsed = JSON.parse(localStorage.getItem('ledfx_deck_collapsed') || '{}'); }catch(e){}
  multiGrid.innerHTML = enabledLayouts.map(([id, p]) => buildMultiDeckCardHtml(id, p, enabledLayouts.length, deckCollapsed)).join('');
  multiCardRefs = {};
  multiGrid.querySelectorAll('.lprev-card').forEach(card => {
    const deckId = card.dataset.deck;
    multiCardRefs[deckId] = {
      canvas: card.querySelector('canvas'),
      meta: card.querySelector('[data-meta]'),
    };
    wireMultiDeckCard(card, deckId);
  });
  if(typeof syncVariantBars === 'function') syncVariantBars();
  if(typeof syncDropQueueUI === 'function') syncDropQueueUI();
  if(typeof syncActiveHoldsFromServer === 'function' && window.serverLiveState?.activeHolds){
    syncActiveHoldsFromServer(window.serverLiveState.activeHolds);
  }
}

let _multiPreviewSceneCount = -1;
let _multiPreviewLayoutSig = '';
function drawTubePreview(){
  if(document.hidden || !isPreviewVisible()) return;
  const singleCanvas = $('#tubePreviewCanvas');
  const multiGrid = $('#multiPreviewGrid');
  const enabledLayouts = getOrderedLayoutEntries(true);
  if(!activeDeckId && enabledLayouts.length && multiGrid && singleCanvas){
    singleCanvas.hidden = true;
    multiGrid.hidden = false;
    const scCount = Object.keys(scenesCache).length;
    const layoutSig = enabledLayouts.map(([id, p]) => `${id}:${p?.name||''}`).join('|');
    if(!multiPreviewKey || scCount !== _multiPreviewSceneCount || layoutSig !== _multiPreviewLayoutSig){
      _multiPreviewSceneCount = scCount;
      _multiPreviewLayoutSig = layoutSig;
      const key = enabledLayouts.map(([id, p]) => `${id}:${p.name}:${p.scene_tag||''}:${p.parent_layout_id||''}:${p.orientation||''}`).join('|') + '::' + Object.keys(scenesCache).map(k => `${k}=${scenesCache[k]?.scene_tags||''}`).join(',');
      if(key !== multiPreviewKey){
        multiPreviewKey = key;
        rebuildMultiDeckGrid(multiGrid, enabledLayouts);
      }
    }
    const meta = $('#previewMeta');
    const metaTxt = `${enabledLayouts.length} layout(s) · click a preview to open tab`;
    if(meta && meta.textContent !== metaTxt) meta.textContent = metaTxt;
    enabledLayouts.forEach(([id, p]) => {
      const ref = multiCardRefs[id];
      if(!ref) return;
      renderTubeCanvas(ref.canvas, ref.meta, p, id);
    });
    return;
  }
  if(multiGrid) multiGrid.hidden = true;
  if(singleCanvas){
    singleCanvas.hidden = false;
    const deckLayout = activeDeckId ? (typeof getLayoutOrRigProfile === 'function' ? getLayoutOrRigProfile(activeDeckId) : layoutsCache[activeDeckId]) : null;
    renderTubeCanvas(singleCanvas, $('#previewMeta'), deckLayout, activeDeckId);
  }
}

// Single source of truth for mapping a virtual frame onto a physical device's pixel buffer.
// Mirrors ledfx/virtuals.py (_flush_simple_segments): handles span, copy, split-device copy,
// 2D matrix rows, and per-segment inversion.
const _devPxScratch = new Map();
function mapVirtualFrameToDevicePixels(virt, vFrame, vShape, devId, pixelCount){
  const vCount = vFrame ? Math.floor(vFrame.length / 3) : 0;
  if(!vCount || !Array.isArray(virt?.segments) || !virt.segments.length) return null;
  const isCopy = virt?.config?.mapping === 'copy';
  let totalPhys = 0;
  let maxSegLen = 0;
  let devTotalLen = 0;
  let devSegCount = 0;
  let devMaxSegLen = 0;
  for(const seg of virt.segments){
    const sl = Math.max(0, (Number(seg[2]) || 0) - (Number(seg[1]) || 0) + 1);
    totalPhys += sl;
    if(sl > maxSegLen) maxSegLen = sl;
    if(seg[0] === devId && sl > 0){
      devTotalLen += sl;
      devSegCount++;
      if(sl > devMaxSegLen) devMaxSegLen = sl;
    }
  }
  if(!totalPhys || !devSegCount) return null;
  const splitDevCopy = isCopy && devSegCount > 1 && devTotalLen === maxSegLen && devMaxSegLen < maxSegLen;
  const virtRows = Math.max(1, Number(virt?.config?.rows) || 1);
  const virtCols = totalPhys / virtRows;
  const fRows = Array.isArray(vShape) ? (Number(vShape[0]) || 1) : 1;
  const fCols = Array.isArray(vShape) ? (Number(vShape[1]) || vCount) : vCount;
  const use2D = virtRows > 1 && fRows > 1 && fRows * fCols === vCount && totalPhys % virtRows === 0;
  const needLen = pixelCount * 3;
  let out = _devPxScratch.get(devId);
  if(!(out instanceof Uint8Array) || out.length !== needLen){
    out = new Uint8Array(needLen);
    _devPxScratch.set(devId, out);
  }
  for(let p = 0; p < needLen; p += 3){ out[p] = 20; out[p + 1] = 20; out[p + 2] = 32; }
  let offset = 0;
  let devOffset = 0;
  for(const seg of virt.segments){
    const sDev = seg[0], start = Number(seg[1]) || 0, end = Number(seg[2]) || 0, inv = !!seg[3];
    const segLen = Math.max(0, end - start + 1);
    if(sDev === devId && segLen > 0){
      for(let k = 0; k < segLen; k++){
        const dst = inv ? (end - k) : (start + k);
        if(dst >= 0 && dst < pixelCount){
          const doff = dst * 3;
          if(use2D){
            const vIdx = offset + k;
            const vr = Math.floor(vIdx / virtCols);
            const vc = vIdx % virtCols;
            const fr = Math.min(fRows - 1, Math.max(0, Math.round((vr + 0.5) * fRows / virtRows - 0.5)));
            const fc = Math.min(fCols - 1, Math.max(0, Math.round((vc + 0.5) * fCols / virtCols - 0.5)));
            const soff = (fr * fCols + fc) * 3;
            out[doff] = vFrame[soff];
            out[doff + 1] = vFrame[soff + 1];
            out[doff + 2] = vFrame[soff + 2];
          }else{
            const pos = splitDevCopy
              ? (devOffset + k + 0.5) * (vCount / devTotalLen) - 0.5
              : isCopy
                ? (k + 0.5) * (vCount / segLen) - 0.5
                : (offset + k + 0.5) * (vCount / totalPhys) - 0.5;
            const i0 = Math.max(0, Math.min(vCount - 1, Math.floor(pos)));
            const i1 = Math.max(0, Math.min(vCount - 1, i0 + 1));
            const t = Math.max(0, Math.min(1, pos - i0));
            const s0 = i0 * 3, s1 = i1 * 3;
            out[doff] = (vFrame[s0] + (vFrame[s1] - vFrame[s0]) * t + 0.5) | 0;
            out[doff + 1] = (vFrame[s0 + 1] + (vFrame[s1 + 1] - vFrame[s0 + 1]) * t + 0.5) | 0;
            out[doff + 2] = (vFrame[s0 + 2] + (vFrame[s1 + 2] - vFrame[s0 + 2]) * t + 0.5) | 0;
          }
        }
      }
      devOffset += segLen;
    }
    offset += segLen;
  }
  return out;
}

const _canvasSizeCache = new WeakMap();
const _canvasRO = (typeof ResizeObserver !== 'undefined')
  ? new ResizeObserver(entries => {
      for(const entry of entries){
        const r = entry.contentRect;
        if(r && r.width > 0 && r.height > 0){
          _canvasSizeCache.set(entry.target, { w: r.width, h: r.height });
        }
      }
    })
  : null;
function getCanvasCssSize(canvas, fallbackW, fallbackH){
  let sz = _canvasSizeCache.get(canvas);
  if(!sz){
    const w = canvas.clientWidth || fallbackW;
    const h = canvas.clientHeight || fallbackH;
    sz = { w, h };
    if(canvas.clientWidth > 0 && canvas.clientHeight > 0){
      _canvasSizeCache.set(canvas, sz);
      if(_canvasRO) _canvasRO.observe(canvas);
    }
  }
  return sz;
}
function getPreviewDpr(){
  return (window.innerWidth <= 680) ? 1 : Math.min(window.devicePixelRatio || 1, 2);
}

function getTubeDevicesCached(){
  if(typeof getTubeDevices === 'function') return getTubeDevices();
  return Object.entries(devicesCache || {})
    .filter(([, d]) => d && d.type !== 'dummy' && d.type !== 'dmx_usb')
    .sort((a, b) => (a[1]?.config?.name || a[0]).localeCompare(b[1]?.config?.name || b[0], undefined, {numeric:true, sensitivity:'base'}));
}

// ---- Tube Optics (frosted polycarbonate diffuser simulation) ----
// Simulates: (1) 4-side circumferential wrap bleed, (2) ±2-ring longitudinal diffuser
// scatter, (3) human LED perceptual brightness (inverse gamma), and (4) borderless
// bilinear surface blending via a reusable offscreen tile canvas.
const TUBE_OPTICS_LUT_SIZE = 1024;
let _opticsGammaVal = -1;
const _opticsGammaLut = new Uint8Array(TUBE_OPTICS_LUT_SIZE + 1);
function getTubeOpticsGammaLut(gamma){
  const g = Math.max(1.0, Math.min(2.8, Number(gamma) || 2.2));
  if(g !== _opticsGammaVal){
    _opticsGammaVal = g;
    const invGamma = 1 / g;
    for(let i = 0; i <= TUBE_OPTICS_LUT_SIZE; i++){
      _opticsGammaLut[i] = Math.round(Math.pow(i / TUBE_OPTICS_LUT_SIZE, invGamma) * 255);
    }
  }
  return _opticsGammaLut;
}
let _opticsWrapScratch = new Float32Array(36 * 3);
let _opticsOutScratch = new Uint8Array(36 * 3);
let _opticsTileCanvas = null;
let _opticsTileCtx = null;
let _opticsTileImg = null;
function getOpticsTileSurface(cols, rows){
  if(!_opticsTileCanvas && typeof document !== 'undefined'){
    _opticsTileCanvas = document.createElement('canvas');
    _opticsTileCtx = _opticsTileCanvas.getContext('2d');
  }
  if(!_opticsTileCanvas || !_opticsTileCtx) return null;
  if(_opticsTileCanvas.width !== cols || _opticsTileCanvas.height !== rows || !_opticsTileImg){
    _opticsTileCanvas.width = cols;
    _opticsTileCanvas.height = rows;
    _opticsTileImg = _opticsTileCtx.createImageData(cols, rows);
  }
  return { canvas: _opticsTileCanvas, ctx: _opticsTileCtx, img: _opticsTileImg };
}

function getActiveTubeOpticsCfg(){
  if(typeof tubeOpticsCfg !== 'undefined' && tubeOpticsCfg) return tubeOpticsCfg;
  return { smooth: true, wrap: 50, blur: 55, gamma: 2.2, glow: 50 };
}

function applyTubeOptics(pixels, pCount, sides, segsPerSide, outBuf, cfg){
  const total = Math.max(0, Math.min(pCount | 0, (sides | 0) * (segsPerSide | 0)));
  const need = total * 3;
  if(!pixels || !need) return null;
  if(_opticsWrapScratch.length < need) _opticsWrapScratch = new Float32Array(need);
  let out = (outBuf instanceof Uint8Array && outBuf.length >= need) ? outBuf : _opticsOutScratch;
  if(out.length < need){
    _opticsOutScratch = new Uint8Array(need);
    out = _opticsOutScratch;
  }
  const oCfg = cfg || getActiveTubeOpticsCfg();
  const wrapAmt = Math.max(0, Math.min(1, (Number(oCfg.wrap ?? 50)) / 100));
  const blurAmt = Math.max(0, Math.min(1, (Number(oCfg.blur ?? 55)) / 100));
  const wrap = _opticsWrapScratch;
  const inv255 = 1 / 255;

  // Step 1: 4-side diffuser wrap bleed in linear light space (energy-conserving)
  if(sides === 4 && wrapAmt > 0.001){
    const wOpp = 0.25 * Math.pow(wrapAmt, 1.8);
    const wAdj = Math.min(0.25, 0.36 * wrapAmt - 0.11 * wrapAmt * wrapAmt);
    const wSelf = Math.max(0, 1 - 2 * wAdj - wOpp);
    for(let s = 0; s < 4; s++){
      const sL = (s + 3) & 3;
      const sR = (s + 1) & 3;
      const sO = (s + 2) & 3;
      const baseSelf = s * segsPerSide;
      const baseL = sL * segsPerSide;
      const baseR = sR * segsPerSide;
      const baseO = sO * segsPerSide;
      for(let k = 0; k < segsPerSide; k++){
        const o0 = (baseSelf + k) * 3;
        const oL = (baseL + k) * 3;
        const oR = (baseR + k) * 3;
        const oO = (baseO + k) * 3;
        wrap[o0]     = (pixels[o0]     * wSelf + (pixels[oL]     + pixels[oR])     * wAdj + pixels[oO]     * wOpp) * inv255;
        wrap[o0 + 1] = (pixels[o0 + 1] * wSelf + (pixels[oL + 1] + pixels[oR + 1]) * wAdj + pixels[oO + 1] * wOpp) * inv255;
        wrap[o0 + 2] = (pixels[o0 + 2] * wSelf + (pixels[oL + 2] + pixels[oR + 2]) * wAdj + pixels[oO + 2] * wOpp) * inv255;
      }
    }
  }else{
    for(let i = 0; i < need; i++){
      wrap[i] = pixels[i] * inv255;
    }
  }

  // Step 2: ±2-ring longitudinal blur (renormalized at tube ends) + Step 3: inverse gamma LUT
  const w1 = blurAmt > 0.001 ? 0.22 * (1 - Math.pow(1 - blurAmt, 2.5)) : 0;
  const w2 = blurAmt > 0.001 ? 0.16 * Math.pow(blurAmt, 1.4) : 0;
  const w0 = Math.max(0, 1 - 2 * w1 - 2 * w2);
  const kWeights = [w2, w1, w0, w1, w2];
  const lut = getTubeOpticsGammaLut(oCfg.gamma);
  const lutMax = TUBE_OPTICS_LUT_SIZE;
  for(let s = 0; s < sides; s++){
    const sBase = s * segsPerSide;
    for(let k = 0; k < segsPerSide; k++){
      let lr = 0, lg = 0, lb = 0;
      if(blurAmt <= 0.001){
        const noff = (sBase + k) * 3;
        lr = wrap[noff]; lg = wrap[noff + 1]; lb = wrap[noff + 2];
      }else{
        let r = 0, g = 0, b = 0, wSum = 0;
        for(let d = -2; d <= 2; d++){
          const nk = k + d;
          if(nk < 0 || nk >= segsPerSide) continue;
          const wt = kWeights[d + 2];
          if(wt <= 0) continue;
          const noff = (sBase + nk) * 3;
          r += wrap[noff] * wt;
          g += wrap[noff + 1] * wt;
          b += wrap[noff + 2] * wt;
          wSum += wt;
        }
        const invW = wSum > 0 ? (1 / wSum) : 0;
        lr = r * invW;
        lg = g * invW;
        lb = b * invW;
      }
      const ir = lr <= 0 ? 0 : (lr >= 1 ? lutMax : ((lr * lutMax + 0.5) | 0));
      const ig = lg <= 0 ? 0 : (lg >= 1 ? lutMax : ((lg * lutMax + 0.5) | 0));
      const ib = lb <= 0 ? 0 : (lb >= 1 ? lutMax : ((lb * lutMax + 0.5) | 0));
      const doff = (sBase + k) * 3;
      out[doff] = lut[ir];
      out[doff + 1] = lut[ig];
      out[doff + 2] = lut[ib];
    }
  }
  return out;
}

function renderDmxSpotlightCanvas(ctx, w, h, deckLayout, virtualOverrides, syntheticFrames, meta){
  const layoutVids = deckLayout?.virtuals ? Object.keys(deckLayout.virtuals) : [];
  const activeVids = layoutVids.filter(vid => {
    const v = virtualsCache[vid];
    if(!v) return false;
    // Don't draw hundreds of DMX spotlight circles for tube virtuals
    const segs = Array.isArray(v.segments) ? v.segments : [];
    let totalPx = 0;
    for(const s of segs) totalPx += Math.max(1, (Number(s[2]) || 0) - (Number(s[1]) || 0) + 1);
    return totalPx <= 32;
  });
  if(!activeVids.length) return false;

  const nowMs = performance.now();
  const rowH = h / activeVids.length;
  let liveCount = 0;
  activeVids.forEach((vid, rIdx) => {
    const virt = (virtualOverrides && virtualOverrides[vid]) || virtualsCache[vid] || {};
    const vFrame = syntheticFrames ? syntheticFrames[vid] : virtualFrames[vid];
    const fresh = syntheticFrames
      ? !!(vFrame && vFrame.length >= 3)
      : (!!virt.active && vFrame && (nowMs - (virtualFrameAt[vid] || 0) <= 3000));
    if(fresh) liveCount++;
    const segs = Array.isArray(virt.segments) ? virt.segments : [];
    let segCount = 0;
    for(const s of segs) segCount += Math.max(1, (Number(s[2]) || 0) - (Number(s[1]) || 0) + 1);
    const pxCount = Math.max(1, segCount || (vFrame ? Math.floor(vFrame.length / 3) : 1));
    const cy = rIdx * rowH + rowH * 0.52;
    const padX = 28;
    const stepX = pxCount > 1 ? (w - padX * 2) / (pxCount - 1) : 0;
    const rad = Math.max(10, Math.min(24, rowH * 0.28, pxCount > 1 ? stepX * 0.34 : 24));

    ctx.fillStyle = 'rgba(226,232,240,0.7)';
    ctx.font = 'bold 10px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(virt.config?.name || vid, 10, rIdx * rowH + 6);

    for(let i = 0; i < pxCount; i++){
      const cx = pxCount > 1 ? (padX + i * stepX) : (w / 2);
      let r = 0, g = 0, b = 0;
      if(fresh && vFrame && vFrame.length >= 3){
        const fLen = Math.floor(vFrame.length / 3);
        const fi = Math.min(fLen - 1, Math.floor((i / pxCount) * fLen));
        r = Math.max(0, Math.min(255, Math.round(vFrame[fi * 3] || 0)));
        g = Math.max(0, Math.min(255, Math.round(vFrame[fi * 3 + 1] || 0)));
        b = Math.max(0, Math.min(255, Math.round(vFrame[fi * 3 + 2] || 0)));
      }
      const bri = Math.max(r, g, b) / 255;
      // Ambient glow halo (fast concentric alpha fills — avoids per-fixture CanvasGradient allocations)
      if(bri > 0.02){
        ctx.fillStyle = `rgba(${r},${g},${b},${(0.16 * bri).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 2.05, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(${r},${g},${b},${(0.32 * bri).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      // Fixture bezel
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = bri > 0.08 ? `rgba(${r},${g},${b},0.9)` : 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Glowing lens core
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.beginPath();
      ctx.arc(cx, cy, rad * 0.78, 0, Math.PI * 2);
      ctx.fill();
      // Fixture index
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.font = '9px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(i + 1), cx, cy + rad + 4);
    }
  });
  if(meta){
    const mTxt = `${activeVids.length} DMX group${activeVids.length===1?'':'s'} · ${liveCount ? 'live' : 'idle'}`;
    if(meta.textContent !== mTxt) meta.textContent = mTxt;
  }
  return true;
}

function resolveTubePreviewPixels(devs, deckLayout, deckId, preferredVids, virtualOverrides, syntheticFrames){
  const now = performance.now();
  const curViewMode = typeof viewMode !== 'undefined' ? viewMode : 'sim';
  const deckVirtSet = deckLayout?.virtuals ? new Set(Object.keys(deckLayout.virtuals)) : null;
  const curSid = (deckId && typeof lastDeckScene !== 'undefined' && lastDeckScene[deckId])
    || (typeof lastScene !== 'undefined' && lastScene && lastScene !== '—' ? lastScene : '');
  const sceneVirtSet = curSid && scenesCache[curSid]?.virtuals
    ? new Set(
        Object.entries(scenesCache[curSid].virtuals)
          .filter(([, e]) => e && e.type && e.action !== 'stop' && e.action !== 'ignore')
          .map(([vid]) => vid)
      )
    : null;
  const prefRank = Array.isArray(preferredVids) && preferredVids.length
    ? new Map(preferredVids.map((id, i) => [id, i]))
    : null;
  const virtSource = [];
  if(syntheticFrames){
    for(const [id, vFrame] of Object.entries(syntheticFrames)){
      if(!vFrame || !vFrame.length) continue;
      const baseV = (virtualOverrides && virtualOverrides[id]) || virtualsCache[id];
      if(!baseV) continue;
      virtSource.push([id, { ...baseV, active: true }]);
    }
  }else{
    for(const [id, rawV] of Object.entries(virtualsCache)){
      const v = virtualOverrides ? (virtualOverrides[id] || rawV) : rawV;
      if(!v?.active || !virtualFrames[id] || (now - (virtualFrameAt[id] || 0) > 2000)) continue;
      virtSource.push([id, v]);
    }
  }
  const forceSimOverride = !!virtualOverrides || !!syntheticFrames;
  const orderedVirtuals = (curViewMode === 'real' && !forceSimOverride) ? null : virtSource.sort((a, b) => {
    if(prefRank){
      const aPref = prefRank.has(a[0]) ? prefRank.get(a[0]) : 9999;
      const bPref = prefRank.has(b[0]) ? prefRank.get(b[0]) : 9999;
      if(aPref !== bPref) return aPref - bPref;
    }
    const aScene = sceneVirtSet ? (sceneVirtSet.has(a[0]) ? 1 : 0) : 0;
    const bScene = sceneVirtSet ? (sceneVirtSet.has(b[0]) ? 1 : 0) : 0;
    if(aScene !== bScene) return bScene - aScene;
    const aDeck = deckVirtSet ? (deckVirtSet.has(a[0]) ? 1 : 0) : 0;
    const bDeck = deckVirtSet ? (deckVirtSet.has(b[0]) ? 1 : 0) : 0;
    if(aDeck !== bDeck) return bDeck - aDeck;
    return a[0].localeCompare(b[0]);
  });

  function getTubePixelsFromVirtuals(devId, pixelCount){
    for(const [vid, virt] of orderedVirtuals){
      const vFrame = syntheticFrames ? syntheticFrames[vid] : virtualFrames[vid];
      if(syntheticFrames){
        if(!vFrame) continue;
      }else{
        if(!virt?.active || !vFrame || (now - (virtualFrameAt[vid] || 0) > 2000)) continue;
      }
      const out = mapVirtualFrameToDevicePixels(virt, vFrame, syntheticFrames ? null : virtualShapes[vid], devId, pixelCount);
      if(out) return { pixels: out, vid };
    }
    return null;
  }

  let streaming = 0, viaVirt = 0, simVid = '';
  const resolvedPixels = {};
  for(const [id, dev] of devs){
    const n = dev?.config?.pixel_count || 36;
    const directFresh = !syntheticFrames && visFrames[id]?.length && (dev?.online !== false || (now - (visFrameAt[id] || 0) < 1500));
    if(curViewMode === 'real' && !forceSimOverride){
      if(directFresh){
        resolvedPixels[id] = visFrames[id];
        streaming++;
      }
    }else if(forceSimOverride){
      const fromVirt = getTubePixelsFromVirtuals(id, n);
      if(fromVirt){
        resolvedPixels[id] = fromVirt.pixels;
        viaVirt++;
        if(!simVid) simVid = fromVirt.vid;
      }else if(directFresh){
        resolvedPixels[id] = visFrames[id];
        streaming++;
      }
    }else{
      const fallback = getTubePixelsFromVirtuals(id, n);
      if(fallback){
        resolvedPixels[id] = fallback.pixels;
        if(!simVid) simVid = fallback.vid;
        viaVirt++;
      }else if(directFresh){
        resolvedPixels[id] = visFrames[id];
        streaming++;
      }
    }
  }
  return { resolvedPixels, streaming, viaVirt, simVid };
}

function computeTubeLayoutCells(devs, deckLayout, w, h){
  const activeGridCells = (deckLayout && deckLayout.grid_cells && Object.keys(deckLayout.grid_cells).length)
    ? deckLayout.grid_cells
    : (typeof gridCells !== 'undefined' && gridCells ? gridCells : {});
  const defaultVertDir = (typeof GRID_DIRS !== 'undefined' && GRID_DIRS[2])
    ? GRID_DIRS[2]
    : { id: 'V+', horiz: false, inv: false };
  const defaultHorizDir = (typeof GRID_DIRS !== 'undefined' && GRID_DIRS[0])
    ? GRID_DIRS[0]
    : { id: 'H+', horiz: true, inv: false };
  const checkFlip = typeof isFlipped === 'function'
    ? isFlipped
    : (v => v === true || v === '1' || v === 'true');
  const tubeMap = Object.fromEntries(devs);
  const placedItems = [];
  const placedIds = new Set();
  for(const [key, cell] of Object.entries(activeGridCells)){
    if(!cell || !tubeMap[cell.deviceId]) continue;
    const [rr, cc] = key.split(',').map(Number);
    const dir = (typeof GRID_DIRS !== 'undefined' ? GRID_DIRS.find(x => x.id === cell.dir) : null) || defaultHorizDir;
    placedItems.push({ id: cell.deviceId, dev: tubeMap[cell.deviceId], r: rr, c: cc, dir, flipX: checkFlip(cell.flipX), flipY: checkFlip(cell.flipY) });
    placedIds.add(cell.deviceId);
  }

  let items;
  if(placedItems.length){
    let minR = placedItems[0].r, minC = placedItems[0].c;
    for(let i = 1; i < placedItems.length; i++){
      if(placedItems[i].r < minR) minR = placedItems[i].r;
      if(placedItems[i].c < minC) minC = placedItems[i].c;
    }
    let maxR = 0;
    for(let i = 0; i < placedItems.length; i++){
      placedItems[i].r -= minR;
      placedItems[i].c -= minC;
      if(placedItems[i].r > maxR) maxR = placedItems[i].r;
    }
    const unplaced = devs.filter(([id]) => !placedIds.has(id));
    unplaced.forEach(([id, dev], i) => {
      placedItems.push({ id, dev, r: maxR + 1, c: i, dir: defaultVertDir, flipX: false, flipY: false });
    });
    items = placedItems;
  }else{
    items = devs.map(([id, dev], i) => ({ id, dev, r: 0, c: i, dir: defaultVertDir, flipX: false, flipY: false }));
  }

  let maxRowIdx = 0, maxColIdx = 0;
  for(let i = 0; i < items.length; i++){
    if(items[i].r > maxRowIdx) maxRowIdx = items[i].r;
    if(items[i].c > maxColIdx) maxColIdx = items[i].c;
  }
  const nRows = Math.max(1, maxRowIdx + 1);
  const nCols = Math.max(1, maxColIdx + 1);
  const padX = 12, padY = 10, gapX = 12, gapY = 12;
  const slotW = Math.max(44, (w - padX * 2 - gapX * (nCols - 1)) / nCols);
  const slotH = Math.max(44, (h - padY * 2 - gapY * (nRows - 1)) / nRows);

  for(let i = 0; i < items.length; i++){
    const it = items[i];
    it.sx = padX + it.c * (slotW + gapX);
    it.sy = padY + it.r * (slotH + gapY);
    it.slotW = slotW;
    it.slotH = slotH;
  }
  return items;
}

function paintTubeDeviceCell(ctx, cell, rawPixels, opts){
  const { id, dev, sx, sy, slotW, slotH, dir, flipX, flipY } = cell;
  const { useOptics, opticsCfg, glowScale } = opts;
  const online = dev?.online !== false;
  const pCount = rawPixels ? Math.floor(rawPixels.length / 3) : 0;
  const n = pCount || dev?.config?.pixel_count || 36;
  const sides = (n >= 4 && n % 4 === 0) ? 4 : 1;
  const segsPerSide = Math.max(1, Math.floor(n / sides));
  const pixels = (useOptics && pCount > 0)
    ? (applyTubeOptics(rawPixels, pCount, sides, segsPerSide, null, opticsCfg) || rawPixels)
    : rawPixels;
  const horiz = !!dir.horiz;
  const matCols = horiz ? segsPerSide : sides;
  const matRows = horiz ? sides : segsPerSide;

  const labelH = 14;
  const availW = Math.max(24, slotW - 4);
  const availH = Math.max(24, slotH - labelH - 4);
  const cellW = horiz
    ? Math.max(4, Math.min(56, availW / matCols))
    : Math.max(3, Math.min(22, availW / matCols, (availH / matRows) * 0.9));
  const cellH = horiz
    ? Math.max(3, Math.min(18, availH / matRows, cellW * 0.65))
    : Math.max(4, Math.min(36, availH / matRows));
  const bodyW = cellW * matCols;
  const bodyH = cellH * matRows;
  const bx = Math.round(sx + (slotW - bodyW) / 2);
  const by = Math.round(sy + (availH - bodyH) / 2);

  // Outer frosted diffuser ambient halo in Optics mode (2 fast fills, zero shadowBlur)
  if(useOptics && pCount > 0 && glowScale > 0.01){
    let sumR = 0, sumG = 0, sumB = 0;
    const sampleCount = Math.min(pCount, sides * segsPerSide);
    for(let i = 0; i < sampleCount; i++){
      const o = i * 3;
      sumR += pixels[o]; sumG += pixels[o + 1]; sumB += pixels[o + 2];
    }
    const avgR = Math.round(sumR / sampleCount);
    const avgG = Math.round(sumG / sampleCount);
    const avgB = Math.round(sumB / sampleCount);
    const avgBri = Math.max(avgR, avgG, avgB) / 255;
    if(avgBri > 0.04){
      const outerA = Math.min(0.45, 0.11 * avgBri * glowScale);
      const innerA = Math.min(0.65, 0.20 * avgBri * glowScale);
      ctx.fillStyle = `rgba(${avgR},${avgG},${avgB},${outerA.toFixed(3)})`;
      ctx.beginPath();
      ctx.roundRect(bx - 8, by - 8, bodyW + 16, bodyH + 16, 10);
      ctx.fill();
      ctx.fillStyle = `rgba(${avgR},${avgG},${avgB},${innerA.toFixed(3)})`;
      ctx.beginPath();
      ctx.roundRect(bx - 5, by - 5, bodyW + 10, bodyH + 10, 7);
      ctx.fill();
    }
  }

  // Tube housing
  ctx.fillStyle = useOptics ? '#12131c' : '#0c0d14';
  ctx.strokeStyle = online ? (useOptics ? '#43455e' : '#34344a') : '#6b2334';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(bx - 3, by - 3, bodyW + 6, bodyH + 6, useOptics ? 6 : 5);
  ctx.fill();
  ctx.stroke();

  // 4x9 (or 9x4 horizontal) segment matrix
  const segGapX = useOptics ? 0 : (cellW >= 5 ? 1 : 0.4);
  const segGapY = useOptics ? 0 : (cellH >= 5 ? 1 : 0.4);
  const drawW = useOptics ? (cellW + 0.5) : Math.max(1, cellW - segGapX);
  const drawH = useOptics ? (cellH + 0.5) : Math.max(1, cellH - segGapY);
  if(useOptics){
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(bx, by, bodyW, bodyH, 4);
    ctx.clip();
  }
  const smoothTile = (useOptics && opticsCfg?.smooth) ? getOpticsTileSurface(matCols, matRows) : null;
  if(smoothTile){
    const d = smoothTile.img.data;
    for(let s = 0; s < sides; s++){
      for(let k = 0; k < segsPerSide; k++){
        const idx = s * segsPerSide + k;
        let cr = 24, cg = 24, cb = 38;
        if(idx < pCount){
          const off = idx * 3;
          cr = pixels[off]; cg = pixels[off + 1]; cb = pixels[off + 2];
        }
        const posAlong = dir.inv ? (segsPerSide - 1 - k) : k;
        let mc = horiz ? posAlong : s;
        let mr = horiz ? s : posAlong;
        if(flipX) mc = matCols - 1 - mc;
        if(flipY) mr = matRows - 1 - mr;
        const pOff = (mr * matCols + mc) * 4;
        d[pOff] = cr;
        d[pOff + 1] = cg;
        d[pOff + 2] = cb;
        d[pOff + 3] = 255;
      }
    }
    smoothTile.ctx.putImageData(smoothTile.img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'low';
    ctx.drawImage(smoothTile.canvas, 0, 0, matCols, matRows, bx, by, bodyW, bodyH);
  }else{
    let lastRgb = -1;
    for(let s = 0; s < sides; s++){
      for(let k = 0; k < segsPerSide; k++){
        const idx = s * segsPerSide + k;
        let cr = 24, cg = 24, cb = 38;
        if(idx < pCount){
          const off = idx * 3;
          cr = pixels[off]; cg = pixels[off + 1]; cb = pixels[off + 2];
        }
        const rgb = (cr << 16) | (cg << 8) | cb;
        if(rgb !== lastRgb){
          lastRgb = rgb;
          ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
        }
        const posAlong = dir.inv ? (segsPerSide - 1 - k) : k;
        let mc = horiz ? posAlong : s;
        let mr = horiz ? s : posAlong;
        if(flipX) mc = matCols - 1 - mc;
        if(flipY) mr = matRows - 1 - mr;
        ctx.fillRect(bx + mc * cellW + segGapX * 0.5, by + mr * cellH + segGapY * 0.5, drawW, drawH);
      }
    }
  }
  if(useOptics){
    ctx.restore();
  }

  // Start-of-tube marker (LED 0 edge, independent of Flip X/Y)
  ctx.fillStyle = '#38bdf8';
  if(horiz){
    const mx = dir.inv ? (bx + bodyW + 1) : (bx - 3.5);
    ctx.fillRect(mx, by - 1, 2.5, bodyH + 2);
  }else{
    const my = dir.inv ? (by + bodyH + 1) : (by - 3.5);
    ctx.fillRect(bx - 1, my, bodyW + 2, 2.5);
  }

  // Label
  const label = (dev?.config?.name || id).slice(0, 12);
  ctx.fillStyle = online ? '#b6b6ca' : '#ff6b86';
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(online ? label : `${label} (off)`, sx + slotW / 2, by + bodyH + 5);
}

const _tubeCellsCache = new WeakMap();
function getTubeLayoutCellsCached(canvas, devs, deckLayout, deckId, w, h){
  const gridRef = (deckLayout && deckLayout.grid_cells && Object.keys(deckLayout.grid_cells).length)
    ? deckLayout.grid_cells
    : (typeof gridCells !== 'undefined' && gridCells ? gridCells : null);
  let devsSig = '';
  for(let i = 0; i < devs.length; i++) devsSig += (i ? ',' : '') + devs[i][0];
  let gridSig = '';
  if(gridRef){
    const keys = Object.keys(gridRef).sort();
    const parts = new Array(keys.length);
    for(let i = 0; i < keys.length; i++){
      const k = keys[i];
      const c = gridRef[k];
      parts[i] = c ? `${k}:${c.deviceId || ''}:${c.dir || ''}:${c.flipX ? 1 : 0}:${c.flipY ? 1 : 0}` : k;
    }
    gridSig = parts.join('|');
  }
  const prev = canvas ? _tubeCellsCache.get(canvas) : null;
  if(prev && prev.w === w && prev.h === h && prev.deckId === (deckId || '') && prev.devsSig === devsSig && prev.gridSig === gridSig){
    // Refresh dev refs in place in case online status updated without changing geometry
    const byId = prev.byId;
    for(let i = 0; i < devs.length; i++){
      const cell = byId.get(devs[i][0]);
      if(cell) cell.dev = devs[i][1];
    }
    return prev.cells;
  }
  const cells = computeTubeLayoutCells(devs, deckLayout, w, h);
  if(canvas){
    const byId = new Map();
    for(let i = 0; i < cells.length; i++) byId.set(cells[i].id, cells[i]);
    _tubeCellsCache.set(canvas, { w, h, deckId: deckId || '', devsSig, gridSig, cells, byId });
  }
  return cells;
}

function renderTubeCanvas(canvas, meta, deckLayout, deckId, preferredVids, virtualOverrides, syntheticFrames){
  if(!canvas) return;
  const dpr = getPreviewDpr();
  const { w, h } = getCanvasCssSize(canvas, 640, 180);
  const tw = Math.round(w * dpr), th = Math.round(h * dpr);
  if(canvas.width !== tw || canvas.height !== th){
    canvas.width = tw;
    canvas.height = th;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  let devs = getTubeDevicesCached();
  if(deckLayout){
    const allowedList = getLayoutDevices(deckLayout);
    const allowed = new Set(allowedList);
    devs = devs.filter(([id]) => allowed.has(id));
  }
  if(!devs.length){
    if(!Object.keys(devicesCache || {}).length){
      const isConn = $('#dot')?.classList.contains('on');
      if(meta) meta.textContent = isConn ? 'No devices' : 'Loading devices…';
      return;
    }
    if(renderDmxSpotlightCanvas(ctx, w, h, deckLayout, virtualOverrides, syntheticFrames, meta)) return;
    if(meta) meta.textContent = deckLayout ? 'no tubes assigned' : 'no tubes';
    ctx.fillStyle = '#74748c';
    ctx.font = '12px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Connect to LedFx to preview live tube pixels', w / 2, h / 2);
    return;
  }

  const { resolvedPixels, streaming, viaVirt, simVid } = resolveTubePreviewPixels(
    devs, deckLayout, deckId, preferredVids, virtualOverrides, syntheticFrames
  );
  if(meta){
    const mTxt = !previewLive
      ? 'paused'
      : (streaming ? `${streaming}/${devs.length} streaming`
        : (viaVirt ? `${viaVirt}/${devs.length} simulated (${simVid || 'offline'})`
          : `0/${devs.length} streaming`));
    if(meta.textContent !== mTxt) meta.textContent = mTxt;
  }

  const cells = getTubeLayoutCellsCached(canvas, devs, deckLayout, deckId, w, h);
  const useOptics = typeof tubeOpticsMode !== 'undefined' && tubeOpticsMode === 'optics';
  const opticsCfg = useOptics ? getActiveTubeOpticsCfg() : null;
  const glowScale = opticsCfg ? Math.max(0, Math.min(2, (Number(opticsCfg.glow ?? 50)) / 50)) : 0;
  const paintOpts = { useOptics, opticsCfg, glowScale };
  for(let i = 0; i < cells.length; i++){
    paintTubeDeviceCell(ctx, cells[i], resolvedPixels[cells[i].id], paintOpts);
  }
}

let layoutPreviewRaf = 0;
let _lastLayoutPreviewAt = 0;
let _layoutPreviewThrottleT = 0;
function scheduleLayoutPreview(){
  if(layoutPreviewRaf || document.hidden || !isLayoutPreviewVisible()) return;
  const minInterval = typeof getUiFrameMinIntervalMs === 'function' ? getUiFrameMinIntervalMs() : ((window.innerWidth <= 680) ? 45 : 28);
  if(minInterval > 0){
    const elapsed = performance.now() - _lastLayoutPreviewAt;
    if(elapsed < minInterval){
      if(!_layoutPreviewThrottleT){
        _layoutPreviewThrottleT = setTimeout(()=>{
          _layoutPreviewThrottleT = 0;
          scheduleLayoutPreview();
        }, Math.max(4, minInterval - elapsed));
      }
      return;
    }
  }
  layoutPreviewRaf = requestAnimationFrame(()=>{
    layoutPreviewRaf = 0;
    _lastLayoutPreviewAt = performance.now();
    drawLayoutPreview();
  });
}

function drawLayoutPreview(){
  const canvas = $('#layoutPreviewCanvas');
  if(!canvas || !isLayoutPreviewVisible()) return;
  const meta = $('#layoutPreviewMeta');
  if(gridCells && Object.keys(gridCells).length){
    const placedIds = [...new Set(Object.values(gridCells).map(c => c?.deviceId).filter(Boolean))];
    const previewLayout = {
      devices: placedIds,
      grid_cols: gridCols,
      grid_rows: gridRows,
      grid_cells: gridCells,
    };
    renderTubeCanvas(canvas, meta, previewLayout);
    return;
  }
  const dpr = getPreviewDpr();
  const { w, h } = getCanvasCssSize(canvas, 640, 190);
  const tw = Math.round(w * dpr), th = Math.round(h * dpr);
  if(canvas.width !== tw || canvas.height !== th){
    canvas.width = tw;
    canvas.height = th;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const selId = $('#arrVirtSel')?.value || Object.keys(virtualsCache)[0] || '';
  const virt = virtualsCache[selId];
  if(!virt){
    if(meta) meta.textContent = 'no virtual selected';
    ctx.fillStyle = '#74748c';
    ctx.font = '12px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Connect to LedFx to preview the active virtual layout', w / 2, h / 2);
    return;
  }

  const segs = Array.isArray(virt.segments) ? virt.segments : [];
  const rows = Math.max(1, Number(virt.config?.rows) || 1);
  const grouping = Math.max(1, Number(virt.config?.grouping) || 1);
  if(meta) meta.textContent = `${selId} · ${rows} row${rows>1?'s':''} · grouping=${grouping} · ${segs.length} seg${segs.length!==1?'s':''}`;

  if(!segs.length){
    ctx.fillStyle = '#74748c';
    ctx.font = '12px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`Virtual "${selId}" has no segments mapped`, w / 2, h / 2);
    return;
  }

  const perRow = Math.max(1, Math.ceil(segs.length / rows));
  const padX = 12, padY = 10, gapX = 10, gapY = 10;
  const cellW = Math.max(40, (w - padX * 2 - gapX * (perRow - 1)) / perRow);
  const cellH = Math.max(24, (h - padY * 2 - gapY * (rows - 1)) / rows);

  const vFrame = virtualFrames[selId];
  const vShape = virtualShapes[selId];
  const mappedByDev = new Map();

  segs.forEach((seg, i) => {
    const devId = seg[0], start = Number(seg[1]) || 0, end = Number(seg[2]) || 0, inv = !!seg[3];
    const r = Math.floor(i / perRow), c = i % perRow;
    const x = padX + c * (cellW + gapX);
    const y = padY + r * (cellH + gapY);

    ctx.fillStyle = '#10101a';
    ctx.strokeStyle = inv ? '#8c6b2f' : '#2d2d42';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x, y, cellW, cellH, 6);
    ctx.fill();
    ctx.stroke();

    const stripY = y + 6;
    const stripH = Math.max(6, cellH - 24);
    const stripX = x + 6;
    const stripW = Math.max(12, cellW - 12);
    const isOnline = devicesCache[devId]?.online !== false;
    const hasFreshReal = previewMode === 'real' && visFrames[devId] && (performance.now() - (visFrameAt[devId] || 0)) < 1500;
    let frame = (isOnline && hasFreshReal) ? visFrames[devId] : null;
    if(!frame && vFrame){
      if(!mappedByDev.has(devId)){
        const devPx = devicesCache[devId]?.config?.pixel_count || Math.max(36, end + 1);
        mappedByDev.set(devId, mapVirtualFrameToDevicePixels(virt, vFrame, vShape, devId, devPx));
      }
      frame = mappedByDev.get(devId);
    }
    const fCount = frame ? Math.floor(frame.length / 3) : 0;
    const count = Math.max(1, end - start + 1);
    const pxW = stripW / count;
    const drawPxW = Math.max(1, pxW - (pxW > 3 ? 0.6 : 0));
    let lastRgb = -1;
    for(let k = 0; k < count; k++){
      let cr = 24, cg = 24, cb = 38;
      if(fCount){
        const srcIdx = inv ? (end - k) : (start + k);
        if(srcIdx >= 0 && srcIdx < fCount){
          const off = srcIdx * 3;
          cr = frame[off]; cg = frame[off + 1]; cb = frame[off + 2];
        }
      }
      const rgb = (cr << 16) | (cg << 8) | cb;
      if(rgb !== lastRgb){
        lastRgb = rgb;
        ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
      }
      ctx.fillRect(stripX + k * pxW, stripY, drawPxW, stripH);
    }

    const name = (devicesCache[devId]?.config?.name || devId).slice(0, 12);
    ctx.fillStyle = '#c5c5d8';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${name} [${start}-${end}]${inv ? ' ◀' : ' ▶'}`, x + 6, y + cellH - 4);
  });
}

let virtPreviewRaf = 0;
let _lastVirtPreviewAt = 0;
let _virtPreviewThrottleT = 0;
function scheduleVirtualsPreview(){
  if(virtPreviewRaf || document.hidden || !isVirtualsPreviewVisible()) return;
  const minInterval = typeof getUiFrameMinIntervalMs === 'function' ? getUiFrameMinIntervalMs() : ((window.innerWidth <= 680) ? 45 : 28);
  if(minInterval > 0){
    const elapsed = performance.now() - _lastVirtPreviewAt;
    if(elapsed < minInterval){
      if(!_virtPreviewThrottleT){
        _virtPreviewThrottleT = setTimeout(()=>{
          _virtPreviewThrottleT = 0;
          scheduleVirtualsPreview();
        }, Math.max(4, minInterval - elapsed));
      }
      return;
    }
  }
  virtPreviewRaf = requestAnimationFrame(()=>{
    virtPreviewRaf = 0;
    _lastVirtPreviewAt = performance.now();
    drawVirtualsPreview();
  });
}

let _virtPreviewPlan = null;
let _virtPreviewPlanKey = '';

function invalidateVirtualsPreviewCache(){
  _virtPreviewPlan = null;
  _virtPreviewPlanKey = '';
}

function _tubesSig(tubes){
  if(!Array.isArray(tubes) || !tubes.length) return '';
  let s = '';
  for(let i = 0; i < tubes.length; i++){
    const t = tubes[i];
    if(!t) continue;
    s += `${t.deviceId}:${t.included?1:0}:${t.invert?1:0}:${t.startPx??''}:${t.endPx??''}:${t.flipX?1:0}:${t.flipY?1:0}:${t.barShift??0}|`;
  }
  return s;
}

function _getVirtualsPreviewPlan(){
  if(typeof arrActiveSet !== 'undefined' && arrActiveSet && Array.isArray(arrActiveSet.members) && arrActiveSet.members.length){
    const members = arrActiveSet.members;
    const draftSig = members.map(mvid => {
      const d = (typeof arrSetMemberDrafts === 'object' && arrSetMemberDrafts) ? arrSetMemberDrafts[mvid] : null;
      return d ? `${mvid}=${d.rows}/${d.grouping}/${d.mapping}/${_tubesSig(d.tubes)}` : mvid;
    }).join(';');
    const lp = layoutsCache?.[arrActiveSet.layoutId]
      || Object.values(layoutsCache || {}).find(p => p?.virtuals && (members[0] in p.virtuals) && p.grid_cells && Object.keys(p.grid_cells).length);
    const key = `set|${arrActiveSet.layoutId || ''}|${members.join(',')}|${draftSig}|${lp ? Object.keys(lp.grid_cells || {}).length : 0}`;
    if(
      _virtPreviewPlan
      && _virtPreviewPlanKey === key
      && _virtPreviewPlan.vCache === virtualsCache
      && _virtPreviewPlan.lCache === layoutsCache
    ){
      return _virtPreviewPlan;
    }

    const gridCellsSrc = lp?.grid_cells || {};
    const devIdSet = new Set();
    const virtualOverrides = {};
    const previewVirts = {};
    members.forEach(mvid => {
      previewVirts[mvid] = {};
      const draft = (typeof arrSetMemberDrafts === 'object' && arrSetMemberDrafts) ? arrSetMemberDrafts[mvid] : null;
      const baseVirt = virtualsCache[mvid];
      if(draft && baseVirt && typeof buildSegmentsFromTubes === 'function'){
        const incTubes = draft.tubes.filter(t => t.included);
        incTubes.forEach(t => devIdSet.add(t.deviceId));
        if(incTubes.length){
          virtualOverrides[mvid] = {
            ...baseVirt,
            segments: buildSegmentsFromTubes(draft.tubes),
            config: {
              ...(baseVirt.config || {}),
              rows: draft.rows || baseVirt.config?.rows || 1,
              grouping: draft.grouping || baseVirt.config?.grouping || 1,
              mapping: draft.mapping || baseVirt.config?.mapping || 'span',
            },
          };
        }
      }else if(baseVirt){
        (baseVirt.segments || []).forEach(s => { if(s?.[0]) devIdSet.add(s[0]); });
      }
    });
    const devIds = [...devIdSet];
    const filteredCells = {};
    for(const [k, cell] of Object.entries(gridCellsSrc)){
      if(cell && devIdSet.has(cell.deviceId)){
        const fx = isFlipped(cell.flipX);
        const fy = isFlipped(cell.flipY);
        filteredCells[k] = { deviceId: cell.deviceId, dir: cell.dir || 'V+', ...(fx ? { flipX: '1' } : {}), ...(fy ? { flipY: '1' } : {}) };
      }
    }
    _virtPreviewPlanKey = key;
    _virtPreviewPlan = {
      vCache: virtualsCache,
      lCache: layoutsCache,
      previewLayout: { devices: devIds, grid_cells: filteredCells, virtuals: previewVirts },
      ownerLayoutId: arrActiveSet.layoutId || '',
      targetVids: members,
      virtualOverrides: Object.keys(virtualOverrides).length ? virtualOverrides : null,
    };
    return _virtPreviewPlan;
  }

  const vid = $('#arrVirtSel')?.value || '';
  const rowsVal = $('#arrRows')?.value || '';
  const grpVal = $('#arrGrouping')?.value || '';
  const mapVal = $('#arrMapping')?.value || '';
  const arrSig = typeof arrState !== 'undefined' ? _tubesSig(arrState) : '';
  const key = `single|${vid}|${rowsVal}|${grpVal}|${mapVal}|${arrSig}`;
  if(
    _virtPreviewPlan
    && _virtPreviewPlanKey === key
    && _virtPreviewPlan.vCache === virtualsCache
    && _virtPreviewPlan.lCache === layoutsCache
  ){
    return _virtPreviewPlan;
  }

  const devIds = typeof arrState !== 'undefined' && Array.isArray(arrState) && arrState.some(t => t.included)
    ? arrState.filter(t => t.included).map(t => t.deviceId)
    : [...new Set((virtualsCache[vid]?.segments || []).map(s => s[0]).filter(Boolean))];
  const ownerEntry = vid
    ? Object.entries(layoutsCache || {}).find(([, lp]) => lp?.virtuals && (vid in lp.virtuals) && lp.grid_cells && Object.keys(lp.grid_cells).length)
    : null;
  const gridCellsSrc = ownerEntry?.[1]?.grid_cells || {};
  // Keep grid_cells strictly as physical mounting orientation; simulate pending
  // arranger segments/mapping directly via virtualOverrides (no flipX/flipY XOR hacks).
  const filteredCells = {};
  if(devIds.length){
    const devSet = new Set(devIds);
    for(const [k, cell] of Object.entries(gridCellsSrc)){
      if(cell && devSet.has(cell.deviceId)){
        const fx = isFlipped(cell.flipX);
        const fy = isFlipped(cell.flipY);
        filteredCells[k] = { deviceId: cell.deviceId, dir: cell.dir || 'V+', ...(fx ? { flipX: '1' } : {}), ...(fy ? { flipY: '1' } : {}) };
      }
    }
  }
  let virtualOverrides = null;
  if(vid && virtualsCache[vid] && typeof buildArrangerSegments === 'function' && Array.isArray(arrState) && arrState.some(t => t.included)){
    const pendingSegs = buildArrangerSegments();
    const baseVirt = virtualsCache[vid];
    virtualOverrides = {
      [vid]: {
        ...baseVirt,
        segments: pendingSegs,
        config: {
          ...(baseVirt.config || {}),
          rows: Math.max(1, Number(rowsVal) || baseVirt.config?.rows || 1),
          grouping: Math.max(1, Number(grpVal) || baseVirt.config?.grouping || 1),
          mapping: mapVal || baseVirt.config?.mapping || 'span',
        },
      },
    };
  }
  _virtPreviewPlanKey = key;
  _virtPreviewPlan = {
    vCache: virtualsCache,
    lCache: layoutsCache,
    previewLayout: { devices: devIds, grid_cells: filteredCells, virtuals: vid ? { [vid]: {} } : {} },
    ownerLayoutId: ownerEntry?.[0] || '',
    targetVids: vid ? [vid] : null,
    virtualOverrides,
  };
  return _virtPreviewPlan;
}

function drawVirtualsPreview(){
  const canvas = $('#virtPreviewCanvas');
  if(!canvas || !isVirtualsPreviewVisible()) return;
  const meta = $('#virtPreviewMeta');
  const plan = _getVirtualsPreviewPlan();
  renderTubeCanvas(canvas, meta, plan.previewLayout, plan.ownerLayoutId, plan.targetVids, plan.virtualOverrides);
}

$('#arrVirtSel')?.addEventListener('change', () => {
  if(typeof syncVisSubscription === 'function') syncVisSubscription();
  scheduleLayoutPreview();
  scheduleVirtualsPreview();
});

window.addEventListener('resize', () => {
  if(isPreviewVisible()) scheduleTubePreview();
  if(isLayoutPreviewVisible()) scheduleLayoutPreview();
  if(isVirtualsPreviewVisible()) scheduleVirtualsPreview();
});

document.addEventListener('visibilitychange', () => {
  if(!document.hidden){
    if(isPreviewVisible()) scheduleTubePreview();
    if(isLayoutPreviewVisible()) scheduleLayoutPreview();
    if(isVirtualsPreviewVisible()) scheduleVirtualsPreview();
  }
});

window.addEventListener('focus', () => {
  if(!document.hidden && isPreviewVisible()){
    const multiGrid = $('#multiPreviewGrid');
    if(!multiPreviewKey && getOrderedLayoutEntries(true).length && multiGrid && !multiGrid.children.length){
      scheduleTubePreview();
    }
  }
});

renderMacros();
renderPalettes();
scheduleTubePreview();
if(HOST){
  // Wait for all deferred scripts (hype-drop.js, setups.js, dmx.js, etc.) to finish
  // executing before running initial connect() so loadSetupsAndCues/loadLiveState exist.
  document.addEventListener('DOMContentLoaded', () => connect(), { once: true });
}

// ---- Floating Scene Hover Preview Popover (offscreen backend render) ----
(function initSceneHoverPreview(){
  const HOVER_DELAY_MS = 300;
  const CACHE_MAX = 40;
  const previewCache = new Map(); // cacheKey -> { frames, fps, virtuals: { [vid]: { pixel_count, bytes: Uint8Array } } }
  let popEl = null;
  let hoverTimer = null;
  let activeTile = null;
  let activeAbort = null;
  let animRaf = 0;
  let animStart = 0;
  let animCtx = null;

  function ensurePop(){
    if(popEl) return popEl;
    popEl = document.createElement('div');
    popEl.id = 'sceneHoverPop';
    popEl.className = 'scene-hover-pop';
    popEl.hidden = true;
    popEl.innerHTML = `
      <div class="shp-head">
        <span class="shp-ico"></span>
        <span class="shp-title"></span>
        <span class="shp-badge" hidden></span>
      </div>
      <div class="shp-canvas-wrap">
        <canvas class="shp-canvas"></canvas>
        <div class="shp-loading" hidden>Rendering preview…</div>
      </div>
      <div class="shp-meta"></div>
      <div class="shp-notes" hidden></div>
    `;
    document.body.appendChild(popEl);
    return popEl;
  }

  function stopAnim(){
    if(animRaf){ cancelAnimationFrame(animRaf); animRaf = 0; }
    animCtx = null;
  }

  function hidePop(){
    clearTimeout(hoverTimer);
    hoverTimer = null;
    if(activeAbort){ try{ activeAbort.abort(); }catch(_){} activeAbort = null; }
    stopAnim();
    activeTile = null;
    if(popEl) popEl.hidden = true;
  }

  function decodeB64Bytes(b64){
    const bin = atob(b64 || '');
    const out = new Uint8Array(bin.length);
    for(let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function positionPop(anchorEl){
    if(!popEl || !anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const pw = popEl.offsetWidth || 280;
    const ph = popEl.offsetHeight || 156;
    const pad = 12;
    let left = rect.left + (rect.width - pw) / 2;
    left = Math.max(pad, Math.min(window.innerWidth - pw - pad, left));
    let top = rect.top - ph - 10;
    if(top < pad) top = Math.min(window.innerHeight - ph - pad, rect.bottom + 10);
    popEl.style.left = Math.round(left) + 'px';
    popEl.style.top = Math.round(top) + 'px';
  }

  function buildKeepPaletteOverrides(scene, deckId){
    if(typeof isKeepPalette !== 'function' || !isKeepPalette(deckId || '')) return { overrides: {}, keptPalName: '' };
    if(typeof resolveZoneResolvedPalette !== 'function' || typeof buildColorPatch !== 'function') return { overrides: {}, keptPalName: '' };
    const pal = resolveZoneResolvedPalette(deckId || '');
    if(!pal || !pal.colors) return { overrides: {}, keptPalName: '' };
    const applyBg = typeof isApplyBgEnabled === 'function' ? isApplyBgEnabled() : true;
    const roleMap = pal.role_map || 'normal';
    const overrides = {};
    const resolved = typeof resolveSceneForLayout === 'function'
      ? resolveSceneForLayout(scene, deckId || '', { allowInferred: true })
      : Object.entries(scene?.virtuals || {}).map(([vid, entry]) => ({ targetVid: vid, entry }));
    for(const { targetVid, entry: eff } of resolved){
      if(!eff || !eff.type || eff.action === 'stop' || eff.action === 'ignore' || eff.action === 'forceblack') continue;
      const patch = buildColorPatch(eff.type, eff.config || {}, pal.colors, { ...pal, applyBg, roleMap });
      if(patch && Object.keys(patch).length) overrides[targetVid] = patch;
    }
    return { overrides, keptPalName: pal.name || '' };
  }

  function resolveDeckForTile(tile){
    const card = tile.closest('.lprev-card[data-deck]');
    if(card?.dataset?.deck) return card.dataset.deck;
    if(typeof activeDeckId === 'string' && activeDeckId) return activeDeckId;
    const enabled = typeof getOrderedLayoutEntries === 'function' ? getOrderedLayoutEntries(true) : [];
    return enabled.length === 1 ? enabled[0][0] : '';
  }

  function resolveTargetSceneId(tile, pip){
    if(pip?.dataset?.varId) return pip.dataset.varId;
    const deckId = resolveDeckForTile(tile);
    const groupIds = (tile.dataset.groupIds || tile.dataset.id || '').split(',').filter(Boolean);
    const scopeKey = deckId || '__main__';
    const activeSid = typeof getActiveSceneForScope === 'function' ? getActiveSceneForScope(deckId) : '';
    if(activeSid && groupIds.includes(activeSid)) return activeSid;
    const remembered = tile.dataset.groupKey && typeof lastGroupVariant !== 'undefined'
      ? lastGroupVariant[`${scopeKey}::${tile.dataset.groupKey}`]
      : '';
    if(remembered && groupIds.includes(remembered)) return remembered;
    return tile.dataset.id || groupIds[0] || '';
  }

  function remapVirtualFramesForLayout(rawVirtuals, deckLayout){
    const rm = (deckLayout && deckLayout.parent_layout_id && deckLayout.role_map && typeof deckLayout.role_map === 'object')
      ? deckLayout.role_map
      : null;
    if(!rm) return rawVirtuals;
    const mapped = {};
    for(const [vid, data] of Object.entries(rawVirtuals)){
      const targetVid = rm[vid] || vid;
      mapped[targetVid] = data;
    }
    return mapped;
  }

  function startPlayback(canvas, deckLayout, deckId, scene, decoded){
    stopAnim();
    const mappedVirtuals = remapVirtualFramesForLayout(decoded.virtuals || {}, deckLayout);
    const preferredVids = Object.keys(mappedVirtuals);
    if(!preferredVids.length) return;

    // Build per-virtual config overrides from resolved scene targets (including rings fallback grouping=4)
    const virtualOverrides = {};
    const resolvedTargets = typeof resolveSceneForLayout === 'function'
      ? resolveSceneForLayout(scene, deckId || '', { allowInferred: true })
      : Object.entries(scene?.virtuals || {}).map(([svid, entry]) => ({ targetVid: svid, entry, extraVirtualConfig: null }));
    for(const { targetVid, entry, extraVirtualConfig } of resolvedTargets){
      const baseV = virtualsCache[targetVid];
      if(!baseV) continue;
      const mergedVc = {
        ...(extraVirtualConfig || {}),
        ...(entry?.virtual_config && typeof entry.virtual_config === 'object' ? entry.virtual_config : {}),
      };
      if(Object.keys(mergedVc).length){
        virtualOverrides[targetVid] = {
          ...baseV,
          active: true,
          config: { ...(baseV.config || {}), ...mergedVc },
        };
      }
    }
    const overridesArg = Object.keys(virtualOverrides).length ? virtualOverrides : null;

    animStart = performance.now();
    animCtx = { canvas, deckLayout, deckId, preferredVids, overridesArg, mappedVirtuals, frames: decoded.frames || 24, fps: decoded.fps || 15, lastFrameIdx: -1 };

    const tick = (now) => {
      if(!animCtx || !popEl || popEl.hidden || document.hidden || (activeTile && !activeTile.isConnected)){
        hidePop();
        return;
      }
      const elapsedSec = (now - animStart) / 1000;
      const frameIdx = Math.floor(elapsedSec * animCtx.fps) % Math.max(1, animCtx.frames);
      if(frameIdx !== animCtx.lastFrameIdx){
        animCtx.lastFrameIdx = frameIdx;
        const frameMap = {};
        for(const [vid, info] of Object.entries(animCtx.mappedVirtuals)){
          const stride = info.pixel_count * 3;
          const start = frameIdx * stride;
          if(start + stride <= info.bytes.length){
            frameMap[vid] = info.bytes.subarray(start, start + stride);
          }
        }
        renderTubeCanvas(animCtx.canvas, null, animCtx.deckLayout, animCtx.deckId, animCtx.preferredVids, animCtx.overridesArg, frameMap);
      }
      animRaf = requestAnimationFrame(tick);
    };
    animRaf = requestAnimationFrame(tick);
  }

  async function openForTile(tile, pip){
    if(!tile || !tile.isConnected) return;
    stopAnim();
    const sid = resolveTargetSceneId(tile, pip);
    const scene = scenesCache[sid];
    if(!scene) return;

    const deckId = resolveDeckForTile(tile);
    const deckLayout = deckId ? (typeof getLayoutOrRigProfile === 'function' ? getLayoutOrRigProfile(deckId) : (layoutsCache[deckId] || null)) : null;
    const pop = ensurePop();
    const resolvedForMeta = typeof resolveSceneForLayout === 'function'
      ? resolveSceneForLayout(scene, deckId || '', { allowInferred: true })
      : Object.entries(scene.virtuals || {}).map(([vid, entry]) => ({ targetVid: vid, entry }));
    const activeEffs = resolvedForMeta
      .map(r => [r.targetVid, r.entry])
      .filter(([, e]) => e && e.type && e.action !== 'stop' && e.action !== 'ignore' && e.action !== 'forceblack');
    const types = [...new Set(activeEffs.map(([, e]) => e.type))];
    const { overrides, keptPalName } = buildKeepPaletteOverrides(scene, deckId);

    const icoEl = pop.querySelector('.shp-ico');
    const titleEl = pop.querySelector('.shp-title');
    const badgeEl = pop.querySelector('.shp-badge');
    const metaEl = pop.querySelector('.shp-meta');
    const notesEl = pop.querySelector('.shp-notes');
    const loadingEl = pop.querySelector('.shp-loading');
    const canvas = pop.querySelector('.shp-canvas');

    if(icoEl) icoEl.innerHTML = typeof sceneEffectGlyphSvg === 'function' ? sceneEffectGlyphSvg(types) : '';
    if(titleEl) titleEl.textContent = scene.name || sid;
    if(badgeEl){
      if(keptPalName){
        badgeEl.textContent = `Palette: ${keptPalName}`;
        badgeEl.hidden = false;
      }else{
        badgeEl.hidden = true;
      }
    }
    if(metaEl){
      const names = types.map(t => (typeof getEffectMeta === 'function' ? getEffectMeta(t).name : t));
      metaEl.textContent = names.length ? names.join(' · ') : 'No active effects';
    }
    if(notesEl){
      const noteText = (typeof getSceneNotes === 'function' ? getSceneNotes(sid) : '').trim();
      if(noteText){
        notesEl.textContent = noteText;
        notesEl.hidden = false;
      }else{
        notesEl.hidden = true;
      }
    }

    pop.hidden = false;
    positionPop(tile);

    const curBpm = (typeof bpm === 'number' && bpm >= 60 && bpm <= 200) ? Math.round(bpm) : 128;
    const cacheKey = JSON.stringify([sid, deckId, curBpm, overrides]);
    const cached = previewCache.get(cacheKey);
    if(cached){
      if(loadingEl) loadingEl.hidden = true;
      startPlayback(canvas, deckLayout, deckId, scene, cached);
      return;
    }

    if(loadingEl){
      loadingEl.textContent = 'Rendering preview…';
      loadingEl.hidden = false;
    }
    const ctx = canvas.getContext('2d');
    if(ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);

    if(activeAbort){ try{ activeAbort.abort(); }catch(_){} }
    const ctrl = new AbortController();
    activeAbort = ctrl;

    try{
      const reqBody = { frames: 24, fps: 15, bpm: curBpm, config_overrides: overrides };
      if(deckId) reqBody.layout_id = deckId;
      const data = await api(`/scenes/${encodeURIComponent(sid)}/preview`, {
        method: 'POST',
        body: JSON.stringify(reqBody),
        signal: ctrl.signal,
      });
      if(ctrl.signal.aborted || activeTile !== tile) return;
      const decodedVirtuals = {};
      for(const [vid, vInfo] of Object.entries(data?.virtuals || {})){
        if(vInfo?.frames_b64 && vInfo?.pixel_count > 0){
          decodedVirtuals[vid] = {
            pixel_count: Number(vInfo.pixel_count),
            bytes: decodeB64Bytes(vInfo.frames_b64),
          };
        }
      }
      const decoded = {
        frames: Number(data?.frames) || 24,
        fps: Number(data?.fps) || 15,
        virtuals: decodedVirtuals,
      };
      previewCache.set(cacheKey, decoded);
      if(previewCache.size > CACHE_MAX){
        const oldest = previewCache.keys().next().value;
        if(oldest !== undefined) previewCache.delete(oldest);
      }
      if(loadingEl) loadingEl.hidden = true;
      startPlayback(canvas, deckLayout, deckId, scene, decoded);
      positionPop(tile);
    }catch(err){
      if(err?.name === 'AbortError') return;
      if(loadingEl){
        loadingEl.textContent = 'Preview unavailable';
        loadingEl.hidden = false;
      }
    }finally{
      if(activeAbort === ctrl) activeAbort = null;
    }
  }

  let activePip = null;
  window.clearSceneHoverPreviewCache = () => {
    previewCache.clear();
    hidePop();
  };

  document.addEventListener('pointerover', e => {
    if(e.pointerType === 'touch') return;
    const tile = e.target?.closest?.('.scene');
    if(!tile) return;
    if(e.target.closest('.cyc-pick')) return;
    const pip = e.target.closest('.scene-pip[data-var-id]') || null;
    if(tile === activeTile && pip === activePip) return;
    clearTimeout(hoverTimer);
    activeTile = tile;
    activePip = pip;
    hoverTimer = setTimeout(() => {
      if(activeTile === tile && activePip === pip && tile.isConnected) openForTile(tile, pip);
    }, HOVER_DELAY_MS);
  });

  document.addEventListener('pointerout', e => {
    if(!activeTile) return;
    const related = e.relatedTarget;
    if(related && activeTile.contains(related)) return;
    activePip = null;
    hidePop();
  });

  document.addEventListener('visibilitychange', () => { if(document.hidden){ activePip = null; hidePop(); } });

  document.addEventListener('pointerdown', hidePop, true);
  window.addEventListener('scroll', hidePop, true);
  window.addEventListener('blur', hidePop);
  document.addEventListener('keydown', e => { if(e.key === 'Escape') hidePop(); });
})();
