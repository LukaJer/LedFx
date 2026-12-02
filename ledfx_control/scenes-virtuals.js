let backendActiveSceneId = '';

const ROMAN_RANK = { I:1, II:2, III:3, IV:4, V:5, VI:6, VII:7, VIII:8, IX:9, X:10 };
const lastGroupVariant = {};
const variantCycleState = {};

function parseSceneVariantName(name){
  const trimmed = String(name || '').trim();
  const m = trimmed.match(/^(.*?)\s+(X|IX|IV|VI{0,3}|I{1,3})$/i);
  if(m){
    const roman = m[2].toUpperCase();
    const rank = ROMAN_RANK[roman];
    if(rank && m[1].trim()){
      const base = m[1].trim();
      return { base, key: base.toLowerCase(), roman, rank };
    }
  }
  return { base: trimmed, key: trimmed.toLowerCase(), roman: 'I', rank: 1 };
}

function groupScenesByRoman(ids){
  const map = new Map();
  const order = [];
  for(const id of ids){
    const rawName = scenesCache[id]?.name || id;
    const parsed = parseSceneVariantName(rawName);
    const k = parsed.key || id.toLowerCase();
    if(!map.has(k)){
      map.set(k, {
        baseKey: k,
        displayName: parsed.base || rawName,
        variants: [],
      });
      order.push(k);
    }
    const g = map.get(k);
    if(parsed.base && parsed.base.length < g.displayName.length){
      g.displayName = parsed.base;
    }
    g.variants.push({
      id,
      name: rawName,
      roman: parsed.roman,
      rank: parsed.rank,
    });
  }
  return order.map(k => {
    const g = map.get(k);
    g.variants.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
    const seenRank = new Map();
    for(const v of g.variants){
      const cnt = (seenRank.get(v.roman) || 0) + 1;
      seenRank.set(v.roman, cnt);
      v.label = cnt === 1 ? v.roman : `${v.roman} (${cnt})`;
    }
    const primary = g.variants[0];
    const tagSet = new Set();
    for(const v of g.variants){
      for(const t of getSceneTags(scenesCache[v.id])) tagSet.add(t);
    }
    return {
      baseKey: g.baseKey,
      displayName: g.displayName,
      primaryId: primary.id,
      variants: g.variants,
      allTags: [...tagSet],
    };
  }).sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base', numeric: true }));
}

function getVariantCycle(scopeKey){
  if(!variantCycleState[scopeKey]){
    variantCycleState[scopeKey] = { on: false, div: '16b', rand: false, nextAt: 0, busy: false };
  }
  return variantCycleState[scopeKey];
}

function getVisibleSceneIdsForScope(deckId){
  const allIds = Object.keys(scenesCache || {});
  if(deckId){
    return allIds.filter(sid => !isSceneHidden(sid) && sceneMatchesLayoutFor(scenesCache[sid], deckId));
  }
  return allIds.filter(sid => !isSceneHidden(sid) && sceneMatchesLayout(scenesCache[sid]));
}

function getActiveSceneForScope(deckId){
  const ids = getVisibleSceneIdsForScope(deckId);
  if(!ids.length) return '';
  const preferred = deckId ? lastDeckScene[deckId] : (activeDeckId ? lastDeckScene[activeDeckId] : lastScene);
  if(preferred && ids.includes(preferred)) return preferred;
  const scopeLid = deckId || activeDeckId || '';
  const activeIds = ids.filter(sid => isSceneLiveActive(scenesCache[sid], scopeLid));
  if(preferred && activeIds.includes(preferred)) return preferred;
  if(!deckId && !activeDeckId && backendActiveSceneId && activeIds.includes(backendActiveSceneId)) return backendActiveSceneId;
  return activeIds[0] || '';
}

function renderVariantBarInto(barEl, scopeKey, deckId, visibleIds, activeSid){
  if(!barEl) return;
  if(!activeSid){
    barEl.hidden = true;
    barEl.innerHTML = '';
    return;
  }
  const groups = groupScenesByRoman(visibleIds);
  const grp = groups.find(g => g.variants.some(v => v.id === activeSid));
  if(!grp || grp.variants.length < 2){
    barEl.hidden = true;
    barEl.innerHTML = '';
    return;
  }
  const vc = getVariantCycle(scopeKey);
  const pillsHtml = grp.variants.map(v =>
    `<button type="button" class="variant-pill ${v.id === activeSid ? 'cur' : ''}" data-var-sid="${escHtml(v.id)}" title="${escHtml(v.name)}">${escHtml(v.label)}</button>`
  ).join('');
  barEl.innerHTML = `
    <span class="variant-bar-lbl">${escHtml(grp.displayName)}</span>
    <div class="variant-pills">${pillsHtml}</div>
    <div class="variant-cyc">
      <button type="button" class="tgl ${vc.on ? 'on' : ''}" data-vcyc-btn title="Cycle through ${escHtml(grp.displayName)} variants">${vc.on ? 'Var Cycle ON' : 'Var Cycle OFF'}</button>
      <select data-vcyc-div title="Variant switch interval">
        <option value="4b" ${vc.div==='4b'?'selected':''}>1 Bar</option>
        <option value="8b" ${vc.div==='8b'?'selected':''}>2 Bars</option>
        <option value="16b" ${vc.div==='16b'?'selected':''}>4 Bars</option>
        <option value="32b" ${vc.div==='32b'?'selected':''}>8 Bars</option>
        <option value="15s" ${vc.div==='15s'?'selected':''}>15 s</option>
        <option value="30s" ${vc.div==='30s'?'selected':''}>30 s</option>
      </select>
      <button type="button" class="tgl ${vc.rand ? 'on' : ''}" data-vcyc-rand title="Toggle sequential vs random variant order">${vc.rand ? 'Rnd' : 'Seq'}</button>
    </div>`;
  barEl.hidden = false;

  barEl.querySelectorAll('[data-var-sid]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const vid = btn.dataset.varSid;
      if(vid) activateScene(vid, deckId);
    });
  });
  barEl.querySelector('[data-vcyc-btn]')?.addEventListener('click', e => {
    e.stopPropagation();
    vc.on = !vc.on;
    vc.nextAt = Date.now() + (typeof sceneIntervalMs === 'function' ? sceneIntervalMs(vc.div) : 8000);
    syncVariantBars();
  });
  barEl.querySelector('[data-vcyc-div]')?.addEventListener('change', e => {
    e.stopPropagation();
    vc.div = e.target.value || '16b';
    if(vc.on) vc.nextAt = Date.now() + (typeof sceneIntervalMs === 'function' ? sceneIntervalMs(vc.div) : 8000);
    syncVariantBars();
  });
  barEl.querySelector('[data-vcyc-rand]')?.addEventListener('click', e => {
    e.stopPropagation();
    vc.rand = !vc.rand;
    syncVariantBars();
  });
}

function syncVariantBars(){
  const mainBar = $('#sceneVariantBar');
  if(mainBar){
    const mainScope = activeDeckId || '__main__';
    const mainIds = getVisibleSceneIdsForScope(activeDeckId);
    const mainActive = getActiveSceneForScope(activeDeckId);
    renderVariantBarInto(mainBar, mainScope, activeDeckId, mainIds, mainActive);
  }
  document.querySelectorAll('.lprev-card[data-deck]').forEach(card => {
    const did = card.dataset.deck;
    const bar = card.querySelector('[data-variant-bar]');
    if(!did || !bar) return;
    const deckIds = getVisibleSceneIdsForScope(did);
    const deckActive = getActiveSceneForScope(did);
    renderVariantBarInto(bar, did, did, deckIds, deckActive);
  });
}

function stepVariantCycler(scopeKey){
  const vc = getVariantCycle(scopeKey);
  if(vc.busy) return;
  const deckId = scopeKey === '__main__' ? (activeDeckId || '') : scopeKey;
  const visibleIds = getVisibleSceneIdsForScope(deckId);
  const activeSid = getActiveSceneForScope(deckId);
  if(!activeSid || !visibleIds.length) return;
  const groups = groupScenesByRoman(visibleIds);
  const grp = groups.find(g => g.variants.some(v => v.id === activeSid));
  if(!grp || grp.variants.length < 2) return;
  const curIdx = Math.max(0, grp.variants.findIndex(v => v.id === activeSid));
  let nextIdx;
  if(vc.rand){
    const choices = grp.variants.map((_, i) => i).filter(i => i !== curIdx);
    nextIdx = choices[Math.floor(Math.random() * choices.length)] ?? ((curIdx + 1) % grp.variants.length);
  }else{
    nextIdx = (curIdx + 1) % grp.variants.length;
  }
  const next = grp.variants[nextIdx];
  if(!next) return;
  vc.busy = true;
  Promise.resolve(activateScene(next.id, deckId, { forceNow: true })).finally(() => { vc.busy = false; });
}

function tickVariantCyclers(now){
  for(const [scopeKey, vc] of Object.entries(variantCycleState)){
    if(!vc.on || vc.busy) continue;
    const interval = typeof sceneIntervalMs === 'function' ? sceneIntervalMs(vc.div) : 8000;
    if(now >= vc.nextAt){
      vc.nextAt = now + interval;
      stepVariantCycler(scopeKey);
    }
  }
}

function renderScenes(){
  const el = $('#scenes');
  const allIds = Object.keys(scenesCache);
  if(!allIds.length){
    el.innerHTML = '<div class="empty">No scenes saved in LedFx yet.</div>';
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    return;
  }
  const ids = allIds.filter(id => !isSceneHidden(id) && sceneMatchesLayout(scenesCache[id]));
  if(!ids.length){
    el.innerHTML = '<div class="empty">No scenes match this layout tag. Click "All Scenes" to show everything.</div>';
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    return;
  }
  const activeIds = ids.filter(id => isSceneLiveActive(scenesCache[id], activeDeckId));
  const deckLast = activeDeckId ? lastDeckScene[activeDeckId] : lastScene;
  let chosenActive = null;
  if(deckLast && activeIds.includes(deckLast)){
    chosenActive = deckLast;
  }else if(!activeDeckId && backendActiveSceneId && activeIds.includes(backendActiveSceneId)){
    chosenActive = backendActiveSceneId;
  }else if(activeIds.length){
    chosenActive = activeIds.sort((a,b)=>{
      const ca = Object.values(scenesCache[a]?.virtuals||{}).filter(e=>e&&e.type).length;
      const cb = Object.values(scenesCache[b]?.virtuals||{}).filter(e=>e&&e.type).length;
      return cb - ca;
    })[0];
  }
  if(chosenActive){
    syncSceneDisplay(chosenActive);
    if(activeDeckId) lastDeckScene[activeDeckId] = chosenActive;
  }
  if(typeof renderSceneEditor === 'function' && !cloningVirtualInEditor){
    const edTarget = activeDeckId ? (chosenActive || '') : '';
    if(!activeDeckId || editingSceneId !== edTarget || !Object.keys(sceneDraftVirtuals).length){
      renderSceneEditor(edTarget);
    }
  }
  const groups = groupScenesByRoman(ids);
  const scopeKey = activeDeckId || '__main__';
  if(chosenActive){
    const curParsed = parseSceneVariantName(scenesCache[chosenActive]?.name || chosenActive);
    lastGroupVariant[`${scopeKey}::${curParsed.key}`] = chosenActive;
  }
  el.innerHTML = groups.map(g => {
    const repId = g.primaryId;
    const repScene = scenesCache[repId];
    const activeEffs = Object.entries(repScene?.virtuals || {}).filter(([,eff]) => eff && eff.type);
    const types = [...new Set(activeEffs.map(([,eff]) => eff.type))];
    const summary = types.length
      ? (types.length <= 2 ? types.join(' + ') : `${types[0]} +${types.length - 1}`) + ` · ${activeEffs.length}v`
      : 'no active effects';
    const segStyles = [...new Set(activeEffs.map(([,eff]) => sceneSegmentStyle(eff)))];
    const strip = segStyles.length
      ? segStyles.map(st => `<span style="${st}"></span>`).join('')
      : '<span style="background:var(--panel2);opacity:.4"></span>';
    const tip = g.variants.length > 1
      ? g.variants.map(v => `${v.label}: ${v.name}`).join('\n')
      : (activeEffs.length
          ? activeEffs.map(([vid, eff]) => `${vid}: ${eff.preset ? `${eff.type} (${eff.preset})` : eff.type}`).join('\n')
          : 'No active effects in this scene');
    const isCur = g.variants.some(v => v.id === chosenActive);
    const activePool = activeDeckId ? getDeckSceneCycle(activeDeckId).pool : sceneCycleSelected;
    const inPool = !activePool || g.variants.some(v => activePool.has(v.id));
    const groupIdsStr = g.variants.map(v => v.id).join(',');
    const badgeHtml = g.variants.length >= 2 ? `<span class="var-badge" title="${g.variants.length} variants">${g.variants.length}&times;</span>` : '';
    return `<button class="scene ${isCur?'cur':''}" data-id="${escHtml(repId)}" data-group-key="${escHtml(g.baseKey)}" data-group-ids="${escHtml(groupIdsStr)}" data-tags="${escHtml(g.allTags.join(','))}" data-fullname="${escHtml(g.displayName)}" title="${escHtml(tip)}">
      <div class="scene-head"><span class="scene-name">${escHtml(g.displayName)}</span>${badgeHtml}<span class="cyc-pick ${inPool?'on':''}" data-scyc="${escHtml(repId)}" data-group-ids="${escHtml(groupIdsStr)}" title="Include in scene cycle">${inPool?'&#10003;':''}</span></div>
      <div class="scene-meta">${escHtml(summary)}</div>
      ${renderTagBadges(g.allTags)}
      <div class="scene-strip">${strip}</div>
    </button>`;
  }).join('');
  el.querySelectorAll('.scene').forEach(b => {
    b.addEventListener('click', e => {
      if(e.target.closest('.cyc-pick')) return;
      const groupIds = (b.dataset.groupIds || b.dataset.id || '').split(',').filter(Boolean);
      const remembered = b.dataset.groupKey ? lastGroupVariant[`${scopeKey}::${b.dataset.groupKey}`] : '';
      const targetId = (remembered && groupIds.includes(remembered)) ? remembered : b.dataset.id;
      activateScene(targetId);
    });
  });
  el.querySelectorAll('.cyc-pick[data-scyc]').forEach(pk => pk.addEventListener('click', e => {
    e.stopPropagation();
    const groupIds = (pk.dataset.groupIds || pk.dataset.scyc || '').split(',').filter(Boolean);
    if(activeDeckId){
      const scyc = getDeckSceneCycle(activeDeckId);
      if(!scyc.pool) scyc.pool = new Set(getSceneCycleTargetIds(activeDeckId));
      const allIn = groupIds.every(gid => scyc.pool.has(gid));
      for(const gid of groupIds){
        if(allIn) scyc.pool.delete(gid);
        else scyc.pool.add(gid);
      }
      multiPreviewKey = '';
    }else{
      if(!sceneCycleSelected) sceneCycleSelected = new Set(Object.keys(scenesCache || {}));
      const allIn = groupIds.every(gid => sceneCycleSelected.has(gid));
      for(const gid of groupIds){
        if(allIn) sceneCycleSelected.delete(gid);
        else sceneCycleSelected.add(gid);
      }
      saveSceneCyclePool();
    }
    renderScenes();
    if(typeof syncSceneCycleUI === 'function') syncSceneCycleUI();
  }));
  syncVariantBars();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  if(typeof syncDropQueueUI === 'function') syncDropQueueUI();
}

async function loadScenes(){
  const el = $('#scenes');
  try{
    const data = await api('/scenes');
    const scenes = data.scenes || data;
    scenesCache = scenes || {};
    backendActiveSceneId = data.active_scene_id || '';
    if(Object.keys(scenesCache).length){
      let pruned = false;
      for(const sid of [...hiddenScenes]){
        if(!(sid in scenesCache)){ hiddenScenes.delete(sid); pruned = true; }
      }
      if(pruned) saveHiddenScenes();
    }
    multiPreviewKey = '';
    renderScenes();
  }catch(e){ el.innerHTML = `<div class="empty">Failed to load scenes: ${e.message}</div>`; }
}

const lastDeckScene = {};
const activePalettePatch = {};
const sceneActivateTokens = {};
let cloningVirtualInEditor = false;
async function activateScene(id, deckId, opts){
  if(guardLock()) return;
  if(!opts?.forceNow && typeof tryQueueDropScene === 'function' && tryQueueDropScene(id, deckId)) return;
  if(typeof whiteoutOn !== 'undefined' && whiteoutOn){
    whiteoutOn = false;
    whiteoutSnap = null;
    if(typeof syncWhiteoutUI === 'function') syncWhiteoutUI();
  }
  const targetDeck = opts?.globalScope ? '' : (deckId || activeDeckId || '');
  const scopeKey = targetDeck || '__global__';
  const tok = (sceneActivateTokens[scopeKey] = (sceneActivateTokens[scopeKey] || 0) + 1);
  const sc = scenesCache[id];
  const rm = typeof getLayoutRoleMap === 'function' ? getLayoutRoleMap(targetDeck) : null;
  const resolvedEntries = typeof resolveSceneVirtualsForLayout === 'function'
    ? resolveSceneVirtualsForLayout(sc, targetDeck)
    : Object.entries(sc?.virtuals || {}).map(([vid, eff]) => ({ sourceVid: vid, targetVid: vid, eff }));
  for(const { targetVid } of resolvedEntries) delete activePalettePatch[targetVid];
  await quantWait(S.trans==='Quantize'?(S.qnt==='Now'?'Bar':S.qnt):'Now');
  if(sceneActivateTokens[scopeKey] !== tok) return;
  if(targetDeck){
    lastDeckScene[targetDeck] = id;
    if(typeof getDeckCycle === 'function') getDeckCycle(targetDeck).pal = null;
  }
  const actParsed = parseSceneVariantName(scenesCache[id]?.name || id);
  lastGroupVariant[`${targetDeck || '__main__'}::${actParsed.key}`] = id;
  if(!deckId || deckId === activeDeckId) syncSceneDisplay(id);
  const btnMatchesSid = b => b.dataset.id === id || (b.dataset.groupIds || '').split(',').includes(id);
  document.querySelectorAll('#scenes .scene').forEach(b=>b.classList.toggle('cur', btnMatchesSid(b)));
  document.querySelectorAll('.lprev-card').forEach(card=>{
    const cid = card.dataset.deck;
    const cardBtns = [...card.querySelectorAll('.lprev-scenes .scene')];
    const hasScene = cardBtns.some(btnMatchesSid);
    if(targetDeck ? cid === targetDeck : hasScene){
      cardBtns.forEach(b=>b.classList.toggle('cur', btnMatchesSid(b)));
      if(!targetDeck && cid){
        lastDeckScene[cid] = id;
        lastGroupVariant[`${cid}::${actParsed.key}`] = id;
        if(typeof getDeckCycle === 'function') getDeckCycle(cid).pal = null;
      }
    }
  });
  syncVariantBars();
  if(typeof syncPaletteDisplay === 'function') syncPaletteDisplay();
  try{
    const sceneActiveVids = new Set(
      resolvedEntries
        .filter(({ eff }) => eff && eff.type && eff.action !== 'stop' && eff.action !== 'ignore')
        .map(({ targetVid }) => targetVid)
    );
    const ignoredTargetVids = new Set(
      resolvedEntries
        .filter(({ eff }) => eff?.action === 'ignore')
        .map(({ targetVid }) => targetVid)
    );
    const touchedDevs = new Set();
    for(const vid of sceneActiveVids){
      const segs = virtualsCache[vid]?.segments || (targetDeck && layoutsCache[targetDeck]?.virtuals?.[vid]?.segments) || [];
      for(const seg of segs){
        if(Array.isArray(seg) && seg[0]) touchedDevs.add(seg[0]);
      }
    }
    const deckVids = new Set(targetDeck ? Object.keys(layoutsCache[targetDeck]?.virtuals || {}) : []);
    const staleVids = [];
    for(const [otherVid, v] of Object.entries(virtualsCache || {})){
      if(!v?.active) continue;
      if(sceneActiveVids.has(otherVid) || ignoredTargetVids.has(otherVid)) continue;
      const inDeck = !v.is_device && deckVids.has(otherVid);
      const overlapsTube = Array.isArray(v.segments) && v.segments.some(seg => Array.isArray(seg) && touchedDevs.has(seg[0]));
      if(inDeck || overlapsTube) staleVids.push(otherVid);
    }

    const activateBody = { id, action: 'activate' };
    if(rm && targetDeck) activateBody.layout_id = targetDeck;
    await api('/scenes', {method:'PUT', body: JSON.stringify(activateBody)});
    if(sceneActivateTokens[scopeKey] !== tok) return;
    for(const { targetVid, eff } of resolvedEntries){
      if(eff?.action === 'stop'){
        if(virtualsCache[targetVid]) virtualsCache[targetVid].active = false;
        delete virtualFrames[targetVid];
        delete virtualFrameAt[targetVid];
        delete virtualShapes[targetVid];
      }else if(eff && eff.type && eff.action !== 'ignore'){
        if(!virtualsCache[targetVid]) virtualsCache[targetVid] = {};
        virtualsCache[targetVid].active = true;
        virtualsCache[targetVid].effect = { type: eff.type, config: { ...(eff.config || {}) } };
      }
    }
    if(staleVids.length){
      await Promise.all(staleVids.map(otherVid => {
        delete virtualFrames[otherVid];
        delete virtualFrameAt[otherVid];
        delete virtualShapes[otherVid];
        return api(`/virtuals/${encodeURIComponent(otherVid)}`, { method: 'PUT', body: JSON.stringify({ active: false }) }).catch(()=>{});
      }));
      if(sceneActivateTokens[scopeKey] !== tok) return;
    }
    toast('Scene activated');
    await loadVirtuals();
    if(sceneActivateTokens[scopeKey] !== tok) return;
    if(typeof restoreSceneCtl === 'function') await restoreSceneCtl(id, targetDeck);
    if(sceneActivateTokens[scopeKey] !== tok) return;
    if(typeof blackoutOn !== 'undefined' && blackoutOn && typeof applyBlackoutToVirtuals === 'function'){
      await applyBlackoutToVirtuals(resolvedEntries.map(e => e.targetVid));
    }
    if(sceneActivateTokens[scopeKey] !== tok) return;
    if(typeof renderSceneEditor === 'function' && activeDeckId) renderSceneEditor(id);
  }catch(e){ toast('Scene failed: ' + e.message, true); }
}

$('#updateSceneBtn').addEventListener('click', async ()=>{
  if(guardLock()) return;
  if(activeDeckId && editingSceneId && editingSceneId === lastScene && Object.keys(sceneDraftVirtuals).length){
    await saveEditedScene(false);
    return;
  }
  if(!lastScene || lastScene === '—' || !scenesCache[lastScene]){
    toast('Select or activate a scene first', true);
    return;
  }
  const sceneName = scenesCache[lastScene].name || lastScene;
  if(!confirm(`Overwrite scene "${sceneName}" with current live effects?`)) return;
  try{
    const existing = scenesCache[lastScene].virtuals || {};
    const hasTracked = Object.values(existing).some(e => e && (e.type || e.action === 'activate'));
    if(!hasTracked){
      await api('/scenes', {method:'POST', body: JSON.stringify({id:lastScene, snapshot:true})});
    }else{
      const vData = await api('/virtuals');
      const liveV = vData.virtuals || {};
      const merged = {};
      for(const [vid, oldEntry] of Object.entries(existing)){
        const act = oldEntry?.action;
        if(act === 'ignore' || act === 'stop' || act === 'forceblack' || (!act && !oldEntry?.type)){
          merged[vid] = oldEntry;
          continue;
        }
        const eff = liveV[vid]?.effect;
        merged[vid] = eff && eff.type
          ? {action:'activate', type:eff.type, config:eff.config || {}}
          : {action:'stop'};
      }
      await api('/scenes', {method:'POST', body: JSON.stringify({id:lastScene, virtuals:merged})});
    }
    toast(`Updated scene "${sceneName}"`);
    await loadScenes();
  }catch(e){
    toast('Update scene failed: ' + e.message, true);
  }
});

// ---- Layout Tab Scene / Effect Settings Editor ----
let editingSceneId = '', sceneDraftVirtuals = {}, sceneDraftSourceVid = {}, sceneReplacedVirtuals = new Set();
const SE_SKIP_KEYS = new Set(['diag', 'test', 'dump', 'advanced']);

function resolveGradientCss(val){
  if(typeof val !== 'string') return 'linear-gradient(90deg, #ff0000, #0000ff)';
  const g = LEDFX_GRADIENTS[val] || val.trim();
  return /^(#|rgb|hsl|linear-gradient|radial-gradient)/i.test(g) ? g : 'linear-gradient(90deg, #ff0000, #0000ff)';
}

function parseGradientStops(raw){
  const resolved = String(LEDFX_GRADIENTS[raw] || raw || '').trim();
  const rgbToHex = (r, g, b) => '#' + [r, g, b].map(x => Math.max(0, Math.min(255, Math.round(Number(x)))).toString(16).padStart(2, '0')).join('');
  if(/^#[0-9a-f]{6}$/i.test(resolved)) return [{color: resolved.toLowerCase(), pos: 0}, {color: resolved.toLowerCase(), pos: 100}];
  const stops = [];
  const re = /(#[0-9a-f]{6}|rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)|rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*[\d.]+\s*\))(?:\s+([\d.]+)%)?/gi;
  let m;
  while((m = re.exec(resolved)) !== null){
    let col = m[1].toLowerCase();
    if(col.startsWith('rgb')){
      const nums = col.match(/\d+/g);
      if(nums && nums.length >= 3) col = rgbToHex(nums[0], nums[1], nums[2]);
    }
    stops.push({ color: col, pos: m[2] !== undefined ? Math.round(Number(m[2])) : null });
  }
  if(!stops.length) return [{color:'#ff0000', pos:0}, {color:'#0000ff', pos:100}];
  if(stops.length === 1) return [{color: stops[0].color, pos: 0}, {color: stops[0].color, pos: 100}];
  return stops.map((s, i) => ({
    color: s.color,
    pos: s.pos !== null ? Math.max(0, Math.min(100, s.pos)) : Math.round((i / (stops.length - 1)) * 100),
  }));
}
function buildGradientString(stops){
  const sorted = [...stops].sort((a, b) => a.pos - b.pos);
  return `linear-gradient(90deg, ${sorted.map(s => `${s.color} ${s.pos.toFixed(2)}%`).join(', ')})`;
}
function sampleGradientAt(stops, pct){
  const sorted = [...stops].sort((a, b) => a.pos - b.pos);
  if(!sorted.length) return '#ffffff';
  if(pct <= sorted[0].pos) return sorted[0].color;
  if(pct >= sorted[sorted.length - 1].pos) return sorted[sorted.length - 1].color;
  for(let i = 0; i < sorted.length - 1; i++){
    const a = sorted[i], b = sorted[i + 1];
    if(pct >= a.pos && pct <= b.pos){
      const t = (b.pos === a.pos) ? 0 : (pct - a.pos) / (b.pos - a.pos);
      const pa = [parseInt(a.color.slice(1,3),16), parseInt(a.color.slice(3,5),16), parseInt(a.color.slice(5,7),16)];
      const pb = [parseInt(b.color.slice(1,3),16), parseInt(b.color.slice(3,5),16), parseInt(b.color.slice(5,7),16)];
      return '#' + [0,1,2].map(k => Math.round(pa[k] + (pb[k] - pa[k]) * t).toString(16).padStart(2, '0')).join('');
    }
  }
  return sorted[0].color;
}
function gradStopHsv(hex){
  if(typeof hexToHsv === 'function') return hexToHsv(hex);
  const m = String(hex || '').trim().match(/^#([0-9a-f]{6})$/i);
  if(!m) return [0, 1, 1];
  const r = parseInt(m[1].slice(0,2), 16) / 255;
  const g = parseInt(m[1].slice(2,4), 16) / 255;
  const b = parseInt(m[1].slice(4,6), 16) / 255;
  return [0, 1, Math.max(r, g, b)];
}
function gradStopCoords(s, W, H){
  const padX = 10, plotW = Math.max(10, W - padX * 2);
  const barTop = 6, barH = Math.max(40, H - 12);
  const [, , v] = gradStopHsv(s.color);
  return {
    x: padX + (s.pos / 100) * plotW,
    y: barTop + (1 - v) * barH,
    v,
    padX,
    plotW,
    barTop,
    barH,
  };
}
function drawGradCanvas(canvas, stops, activeIdx, hoverIdx){
  if(!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  if(!rect.width || !rect.height) return;
  const W = rect.width, H = rect.height;
  const cw = Math.round(W * dpr), ch = Math.round(H * dpr);
  if(canvas.width !== cw || canvas.height !== ch){ canvas.width = cw; canvas.height = ch; }
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);

  const padX = 10, plotW = Math.max(10, W - padX * 2);
  const barTop = 6, barH = Math.max(40, H - 12);
  const sorted = [...stops].sort((a, b) => a.pos - b.pos);

  // Single tall gradient bar
  const grad = ctx.createLinearGradient(padX, 0, padX + plotW, 0);
  sorted.forEach(s => grad.addColorStop(Math.max(0, Math.min(1, s.pos / 100)), s.color));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(padX, barTop, plotW, barH, 7) : ctx.rect(padX, barTop, plotW, barH);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.2)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Straight brightness (HSV Value) segments connecting sorted stop points
  if(sorted.length >= 2){
    const pts = sorted.map(s => gradStopCoords(s, W, H));
    const traceLine = () => {
      ctx.beginPath();
      pts.forEach((pt, i) => { if(i === 0) ctx.moveTo(pt.x, pt.y); else ctx.lineTo(pt.x, pt.y); });
    };
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    traceLine();
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 3.2;
    ctx.stroke();
    traceLine();
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  // Single handle dot per stop inside the gradient bar
  stops.forEach((s, idx) => {
    const { x, y } = gradStopCoords(s, W, H);
    const isAct = idx === activeIdx || idx === hoverIdx;
    const rad = isAct ? 6.5 : 5.5;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath(); ctx.arc(x, y, rad + 1.6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = s.color;
    ctx.strokeStyle = isAct ? '#f0a336' : '#ffffff';
    ctx.lineWidth = isAct ? 2.4 : 1.6;
    ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  });

  // Hover / drag tooltip pill inside the bar
  const tipIdx = activeIdx >= 0 ? activeIdx : hoverIdx;
  if(tipIdx >= 0 && stops[tipIdx]){
    const ts = stops[tipIdx];
    const { x: tx, y: ty, v: tv } = gradStopCoords(ts, W, H);
    const txt = `${ts.color.toUpperCase()} · ${Math.round(ts.pos)}% · Bri ${Math.round(tv * 100)}%`;
    ctx.font = 'bold 10px ui-monospace,monospace';
    const tw = ctx.measureText(txt).width + 12;
    const bx = Math.min(W - tw - 4, Math.max(4, tx - tw * 0.5));
    const by = ty > barTop + 28 ? barTop + 6 : barTop + barH - 24;
    ctx.fillStyle = 'rgba(12,13,18,0.88)';
    ctx.strokeStyle = ts.color;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(bx, by, tw, 18, 5) : ctx.rect(bx, by, tw, 18);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#eae7e0';
    ctx.textAlign = 'center';
    ctx.fillText(txt, bx + tw * 0.5, by + 12.5);
  }
  ctx.restore();
}

const EFFECT_FIELD_LAYOUTS = {
  tube_beat_flash: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      base_color: 'Base Color',
      base_brightness: 'Base Bri',
      base_pulse: 'Base Pulse',
      base_pulse_source: 'Pulse Frequency',
      flash_color: 'Flash Color',
      alt_flash_color: 'Alternate Color',
      flash_alt_color: 'Alt Color',
      flash_brightness: 'Brightness',
      flash_element: 'Element',
      flash_count: 'Count',
      pick_mode: 'Pattern',
      flash_style: 'Shape',
      trigger_source: 'Frequency',
      min_beat_gap: 'Min Gap',
      beat_skip: 'Beat Skip',
      flash_2_enabled: 'Enable Flash 2',
      flash_2_color: 'Color',
      flash_2_brightness: 'Brightness',
      flash_2_element: 'Element',
      flash_2_trigger: 'Frequency',
      flash_2_count: 'Count',
      flash_2_decay: 'Decay',
      flash_2_sensitivity: 'Sensitivity',
      flash_2_min_gap: 'Min Gap',
    },
    groups: [
      { title: 'Base Layer', sub: 'resting glow across all tubes', keys: ['base_color', 'base_brightness', 'base_pulse', { key: 'base_pulse_source', cond: 'base_pulse' }] },
      {
        title: 'Flash 1 · Primary',
        sub: 'main beat / band flash',
        keys: [
          'flash_color', 'alt_flash_color',
          { key: 'flash_alt_color', cond: 'alt_flash_color' },
          'flash_brightness', 'flash_element', 'flash_count', 'pick_mode', 'flash_style',
          'trigger_source', 'sensitivity', 'decay', 'decay_curve', 'attack_hold', 'min_beat_gap', 'beat_skip',
        ],
      },
      {
        title: 'Flash 2 · Secondary Layer',
        sub: 'independent element & frequency band',
        keys: [
          'flash_2_enabled',
          { key: 'flash_2_color', cond: 'flash_2_enabled' },
          { key: 'flash_2_brightness', cond: 'flash_2_enabled' },
          { key: 'flash_2_element', cond: 'flash_2_enabled' },
          { key: 'flash_2_trigger', cond: 'flash_2_enabled' },
          { key: 'flash_2_count', cond: 'flash_2_enabled' },
          { key: 'flash_2_decay', cond: 'flash_2_enabled' },
          { key: 'flash_2_sensitivity', cond: 'flash_2_enabled' },
          { key: 'flash_2_min_gap', cond: 'flash_2_enabled' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_band_play: {
    hide: ['gradient', 'gradient_roll', 'color_by_intensity', 'reactivity', 'beat_flash', 'background_color', 'background_brightness'],
    labels: {
      base_color: 'Base Color',
      base_brightness: 'Base Bri',
      color: 'Active Color',
      threshold: 'Noise Gate',
      smoothing: 'Pulse Smooth',
      sparkle_rate: 'Sparkle Rate',
      sparkle_attack: 'Sparkle Attack',
    },
    groups: [
      { title: 'Band & Motion', sub: 'frequency band, gating & ring/side pattern', keys: ['band', 'mode', 'sensitivity', 'threshold', 'smoothing', 'decay', 'speed'] },
      { title: 'Sparkle', sub: 'rate & fade-in for ring/band sparkle modes', keys: ['sparkle_rate', 'sparkle_attack'] },
      { title: 'Colors', sub: 'two-color resting to active blend', keys: ['base_color', 'base_brightness', 'color'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_tide: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      base_color: 'Base Color',
      base_brightness: 'Base Bri',
      tide_mode: 'Swell Mode',
      tide_color: 'Swell Color',
      tide_brightness: 'Swell Bri',
      tide_width: 'Width / Softness',
      tube_spread: 'Tube Spread',
      audio_band: 'Audio Band',
      accent_enabled: 'Enable Accent Bloom',
      accent_color: 'Accent Color',
      accent_brightness: 'Accent Bri',
      accent_element: 'Element',
      accent_band: 'Trigger Band',
      accent_sensitivity: 'Sensitivity',
      accent_attack: 'Attack Time',
      accent_decay: 'Decay',
    },
    groups: [
      { title: 'Base Layer', sub: 'uniform resting glow', keys: ['base_color', 'base_brightness'] },
      { title: 'Primary Swell', sub: 'ring tide, horizon & pendulum', keys: ['tide_mode', 'tide_color', 'tide_brightness', 'tide_width', 'speed', 'tube_spread', 'audio_band', 'reactivity'] },
      {
        title: 'Accent Bloom Layer',
        sub: 'optional slow-attack ring / bar / tube shimmer',
        keys: [
          'accent_enabled',
          { key: 'accent_color', cond: 'accent_enabled' },
          { key: 'accent_brightness', cond: 'accent_enabled' },
          { key: 'accent_element', cond: 'accent_enabled' },
          { key: 'accent_band', cond: 'accent_enabled' },
          { key: 'accent_sensitivity', cond: 'accent_enabled' },
          { key: 'accent_attack', cond: 'accent_enabled' },
          { key: 'accent_decay', cond: 'accent_enabled' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_echo: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      base_color: 'Base Color',
      base_brightness: 'Base Bri',
      base_pulse: 'Base Pulse',
      base_pulse_source: 'Pulse Frequency',
      ripple_mode: 'Path',
      ripple_color: 'Ripple Color',
      alt_ripple_color: 'Alternate Color',
      ripple_alt_color: 'Alt Color',
      ripple_brightness: 'Ripple Bri',
      ripple_width: 'Ring Width',
      ripple_scope: 'Tube Scope',
      ripple_trigger: 'Trigger',
      ripple_min_gap: 'Min Gap',
      bloom_enabled: 'Enable Filament Bloom',
      bloom_color: 'Bloom Color',
      bloom_brightness: 'Bloom Bri',
      bloom_element: 'Element',
      bloom_trigger: 'Trigger',
      bloom_count: 'Count',
      bloom_attack: 'Warm-up Time',
      bloom_decay: 'Cool-down',
      bloom_sensitivity: 'Sensitivity',
    },
    groups: [
      { title: 'Base Layer', sub: 'resting glow & subtle breathing', keys: ['base_color', 'base_brightness', 'base_pulse', { key: 'base_pulse_source', cond: 'base_pulse' }] },
      {
        title: 'Echo Ripples',
        sub: 'traveling soft Gaussian rings / cascades',
        keys: [
          'ripple_mode', 'ripple_color', 'alt_ripple_color',
          { key: 'ripple_alt_color', cond: 'alt_ripple_color' },
          'ripple_brightness', 'speed', 'ripple_width', 'ripple_scope', 'ripple_trigger', 'sensitivity', 'ripple_min_gap',
        ],
      },
      {
        title: 'Filament Bloom Layer',
        sub: 'slow warm-up & cool-down bars / rings / tubes',
        keys: [
          'bloom_enabled',
          { key: 'bloom_color', cond: 'bloom_enabled' },
          { key: 'bloom_brightness', cond: 'bloom_enabled' },
          { key: 'bloom_element', cond: 'bloom_enabled' },
          { key: 'bloom_trigger', cond: 'bloom_enabled' },
          { key: 'bloom_count', cond: 'bloom_enabled' },
          { key: 'bloom_attack', cond: 'bloom_enabled' },
          { key: 'bloom_decay', cond: 'bloom_enabled' },
          { key: 'bloom_sensitivity', cond: 'bloom_enabled' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_halo: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      halo_mode: 'Orbit Mode',
      base_color: 'Shadow Color',
      halo_color: 'Highlight Color',
      halo_mid_color: 'Mid / Veil Color',
      shadow_floor: 'Shadow Floor',
      halo_brightness: 'Highlight Bri',
      halo_softness: 'Wrap Tightness',
      tube_spread: 'Tube Spread',
      halo_band: 'Audio Band',
      curtain_enabled: 'Enable Ring Curtain',
      curtain_mode: 'Curtain Style',
      curtain_amount: 'Curtain Depth',
      curtain_band: 'Curtain Band',
      shimmer_enabled: 'Enable Shimmer',
      shimmer_color: 'Shimmer Color',
      shimmer_brightness: 'Shimmer Bri',
      shimmer_element: 'Element',
      shimmer_band: 'Trigger Band',
      shimmer_decay: 'Decay',
    },
    groups: [
      { title: 'Halo & Orbit (4 Bars)', sub: '3D light & shadow wrap around each tube', keys: ['halo_mode', 'base_color', 'halo_mid_color', 'halo_color', 'shadow_floor', 'halo_brightness', 'halo_softness', 'speed', 'tube_spread', 'halo_band', 'reactivity'] },
      {
        title: 'Ring Curtain Layer',
        sub: 'vertical 9-ring depth shaping',
        keys: [
          'curtain_enabled',
          { key: 'curtain_mode', cond: 'curtain_enabled' },
          { key: 'curtain_amount', cond: 'curtain_enabled' },
          { key: 'curtain_band', cond: 'curtain_enabled' },
        ],
      },
      {
        title: 'Shimmer Accent Layer',
        sub: 'optional subtle ring / bar / tube glow',
        keys: [
          'shimmer_enabled',
          { key: 'shimmer_color', cond: 'shimmer_enabled' },
          { key: 'shimmer_brightness', cond: 'shimmer_enabled' },
          { key: 'shimmer_element', cond: 'shimmer_enabled' },
          { key: 'shimmer_band', cond: 'shimmer_enabled' },
          { key: 'shimmer_decay', cond: 'shimmer_enabled' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
};

function findMatchingGradientName(raw){
  const cur = String(raw || '').trim();
  const userHit = typeof userGradients === 'object'
    ? Object.keys(userGradients).find(pn => pn === cur || userGradients[pn] === cur)
    : '';
  if(userHit) return userHit;
  return Object.keys(LEDFX_GRADIENTS).find(pn => pn === cur || LEDFX_GRADIENTS[pn] === cur) || '';
}
function renderSingleEffectField(vid, k, def, val, labelText, condKey, isDim){
  const dispLbl = labelText || k.replace(/_/g, ' ');
  const tipAttr = def.description ? ` title="${escHtml(def.description)}"` : '';
  const condAttr = condKey ? ` data-se-cond="${escHtml(condKey)}"` : '';
  const dimCls = isDim ? ' se-field-dim' : '';
  const isGrad = k === 'gradient' || def.format === 'gradient' || (typeof val === 'string' && val.includes('gradient('));
  if(isGrad){
    const curGrad = String(val || '');
    const matchedPreset = findMatchingGradientName(curGrad);
    const savedList = typeof getSavedGradientsList === 'function'
      ? getSavedGradientsList()
      : Object.keys(LEDFX_GRADIENTS).map(name => ({ name, css: LEDFX_GRADIENTS[name], isUser: false }));
    const presetsHtml = savedList.map(g => {
      const css = g.css || LEDFX_GRADIENTS[g.name] || '';
      const curCls = g.name === matchedPreset ? ' cur' : '';
      const usrCls = g.isUser ? ' is-user' : '';
      return `<button type="button" class="se-gpre${curCls}${usrCls}" data-se-gpre="${escHtml(g.name)}" title="${escHtml(g.name)}">
        <span class="se-gpre-bar" style="background:${escHtml(css)}"></span>
        <span class="se-gpre-name">${escHtml(g.name)}</span>
      </button>`;
    }).join('');
    return `<div class="se-field se-grad-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr} data-orig-grad="${escHtml(curGrad)}">
      <div class="se-grad-head">
        <label${tipAttr}><span>${escHtml(dispLbl)}</span><span class="se-grad-name">${escHtml(matchedPreset || 'custom')}</span></label>
        <div class="se-grad-actions">
          <button type="button" class="btn" data-se-grad-rev>Reverse</button>
          <button type="button" class="btn" data-se-grad-reset title="Reset gradient to original">Reset</button>
          <button type="button" class="btn" data-se-grad-raw-btn title="Show/hide raw CSS gradient text">CSS</button>
        </div>
      </div>
      <canvas class="se-grad-canvas" data-se-grad-canvas></canvas>
      <div class="se-grad-hint"><b>Click</b> dot to pick color &middot; <b>Drag</b> left/right (%) or up/down (brightness) &middot; <b>Click</b> bar to add &middot; <b>Right-click</b> dot to remove</div>
      <input type="text" data-se-input value="${escHtml(curGrad)}" hidden style="margin-top:6px;width:100%;font-size:11px" />
      <div class="se-grad-presets" data-se-grad-presets>${presetsHtml}</div>
    </div>`;
  }
  if(def.type === 'boolean' || typeof val === 'boolean'){
    return `<div class="se-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr}>
      <label class="se-bool"${tipAttr}><span>${escHtml(dispLbl)}</span><input type="checkbox" data-se-input ${val?'checked':''} /></label>
    </div>`;
  }
  if(Array.isArray(def.enum) && def.enum.length){
    const opts = def.enum.map(ev => `<option value="${escHtml(ev)}" ${String(ev)===String(val)?'selected':''}>${escHtml(ev)}</option>`).join('');
    return `<div class="se-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr}>
      <label${tipAttr}><span>${escHtml(dispLbl)}</span></label>
      <select data-se-input>${opts}</select>
    </div>`;
  }
  if(def.type === 'number' || def.type === 'integer' || typeof val === 'number'){
    const min = def.minimum ?? 0;
    const max = def.maximum ?? (typeof val === 'number' && val > 1 ? Math.max(10, val * 2) : 1);
    const step = def.type === 'integer' ? 1 : Number(((max - min) / 100 || 0.01).toPrecision(2));
    const numVal = Number(val ?? min);
    return `<div class="se-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr}>
      <label${tipAttr}><span>${escHtml(dispLbl)}</span><span data-se-val>${escHtml(numVal)}</span></label>
      <input type="range" data-se-input data-num="${def.type==='integer'?'int':'float'}" min="${min}" max="${max}" step="${step}" value="${numVal}" />
    </div>`;
  }
  const isColor = !isGrad && (def.type === 'color' || def.format === 'color' || (typeof val === 'string' && (k.includes('color') || /^#[0-9a-f]{6}$/i.test(val))));
  if(isColor){
    const hex = /^#[0-9a-f]{6}$/i.test(String(val)) ? String(val).toLowerCase() : '#ffffff';
    return `<div class="se-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr}>
      <label${tipAttr}><span>${escHtml(dispLbl)}</span></label>
      <div class="se-color-row">
        <input type="hidden" data-se-input value="${escHtml(hex)}" />
        <button type="button" class="se-color-btn" data-se-color-btn style="background:${escHtml(hex)}" title="Open Color Picker"></button>
        <span class="se-color-hex">${escHtml(hex)}</span>
      </div>
    </div>`;
  }
  return `<div class="se-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr}>
    <label${tipAttr}><span>${escHtml(dispLbl)}</span></label>
    <input type="text" data-se-input value="${escHtml(val ?? '')}" />
  </div>`;
}

function buildEffectFieldsHtml(vid, type, mergedCfg){
  const effMeta = effectsSchema[type] || {};
  const schemaProps = effMeta.schema?.properties || {};
  const layout = EFFECT_FIELD_LAYOUTS[type];
  const hiddenKeys = new Set([
    ...(Array.isArray(effMeta.hidden_keys) ? effMeta.hidden_keys : []),
    ...(layout?.hide || []),
  ]);
  const keys = Object.keys(schemaProps).length ? Object.keys(schemaProps) : Object.keys(mergedCfg);
  const activeKeys = keys.filter(k => !SE_SKIP_KEYS.has(k) && !hiddenKeys.has(k) && k in mergedCfg);

  if(!layout){
    return activeKeys.map(k => renderSingleEffectField(vid, k, schemaProps[k] || {}, mergedCfg[k])).join('');
  }

  const activeSet = new Set(activeKeys);
  const used = new Set();
  const labels = layout.labels || {};
  const parts = [];

  for(const grp of layout.groups || []){
    const grpHtml = [];
    for(const item of grp.keys){
      const k = typeof item === 'string' ? item : item.key;
      const condKey = typeof item === 'string' ? '' : (item.cond || '');
      if(!activeSet.has(k)) continue;
      used.add(k);
      const isDim = !!(condKey && !mergedCfg[condKey]);
      grpHtml.push(renderSingleEffectField(vid, k, schemaProps[k] || {}, mergedCfg[k], labels[k], condKey, isDim));
    }
    if(grpHtml.length){
      parts.push(`<div class="se-group-head"><span>${escHtml(grp.title)}</span>${grp.sub ? `<span class="se-group-sub">— ${escHtml(grp.sub)}</span>` : ''}</div>`);
      parts.push(...grpHtml);
    }
  }

  const extraHtml = activeKeys
    .filter(k => !used.has(k))
    .map(k => renderSingleEffectField(vid, k, schemaProps[k] || {}, mergedCfg[k], labels[k]));
  if(extraHtml.length){
    parts.push(`<div class="se-group-head"><span>Other</span></div>`);
    parts.push(...extraHtml);
  }
  return parts.join('');
}

function wireEffectFields(container, draftMap, livePush){
  container.querySelectorAll('.se-field[data-vid][data-key]').forEach(field => {
    const vid = field.dataset.vid, key = field.dataset.key;
    const inp = field.querySelector('[data-se-input]');
    const gradCanvas = field.querySelector('[data-se-grad-canvas]');
    let sendT = null;
    const pushUpdate = (newVal, immediate) => {
      if(!draftMap[vid]) return;
      draftMap[vid].config[key] = newVal;
      const shouldPush = typeof livePush === 'function' ? livePush(vid, key, newVal) : !!livePush;
      if(!shouldPush) return;
      if(virtualsCache[vid]?.effect?.config) virtualsCache[vid].effect.config[key] = newVal;
      const send = () => {
        const draft = draftMap[vid];
        if(!draft) return;
        return api(`/virtuals/${vid}/effects`, {method:'PUT', body: JSON.stringify({type: draft.type, config:{[key]: newVal}})})
          .catch(() => api(`/virtuals/${vid}/effects`, {method:'POST', body: JSON.stringify({type: draft.type, config: draft.config})}))
          .then(() => {
            if(virtualsCache[vid]){
              virtualsCache[vid].active = true;
              if(!virtualsCache[vid].effect || virtualsCache[vid].effect.type !== draft.type){
                virtualsCache[vid].effect = { type: draft.type, config: { ...draft.config } };
              }
            }
          })
          .catch(e => toast('Update failed: ' + e.message, true));
      };
      if(immediate){ clearTimeout(sendT); send(); }
      else{ clearTimeout(sendT); sendT = setTimeout(send, 100); }
    };
    if(gradCanvas && inp){
      let dragStopIdx = -1, hoverStopIdx = -1;
      let stopHsMem = [];
      const seedHsMem = (list) => {
        stopHsMem = list.map(st => {
          const [h, s, v] = gradStopHsv(st.color);
          return (s > 0.01 && v > 0.01) ? [h, s] : null;
        });
      };
      const nearestColoredHs = (list, targetPos, skipIdx) => {
        let bestDist = Infinity, bestHs = null;
        list.forEach((other, idx) => {
          if(idx === skipIdx) return;
          const [oh, os, ov] = gradStopHsv(other.color);
          if(os > 0.05 && ov > 0.05){
            const d = Math.abs(other.pos - targetPos);
            if(d < bestDist){ bestDist = d; bestHs = [oh, os]; }
          }
        });
        return bestHs;
      };
      const syncMemOnSort = (list) => {
        const tagged = list.map((s, idx) => ({ ...s, _hs: stopHsMem[idx] || null }));
        tagged.sort((a, b) => a.pos - b.pos);
        stopHsMem = tagged.map(s => s._hs);
      };
      const setActivePresetChip = (presetName) => {
        field.querySelectorAll('.se-gpre').forEach(btn => {
          btn.classList.toggle('cur', !!presetName && btn.dataset.seGpre === presetName);
        });
      };
      seedHsMem(parseGradientStops(inp.value));
      const redrawCanvas = (stopsList) => {
        drawGradCanvas(gradCanvas, stopsList || parseGradientStops(inp.value), dragStopIdx, hoverStopIdx);
      };
      const syncGradUI = (gVal, labelTxt, immediate, stopsList) => {
        inp.value = gVal;
        redrawCanvas(stopsList || parseGradientStops(gVal));
        const lbl = field.querySelector('.se-grad-name');
        if(lbl) lbl.textContent = labelTxt || 'custom';
        setActivePresetChip(labelTxt && labelTxt !== 'custom' ? labelTxt : '');
        pushUpdate(gVal, immediate);
      };
      const pickStopColor = (anchorEl, stopIdx) => {
        const list = parseGradientStops(inp.value);
        const st = list[stopIdx];
        if(!st || typeof openPureColorPopover !== 'function') return;
        openPureColorPopover(anchorEl, st.color, (hx, isLive) => {
          const curList = parseGradientStops(inp.value);
          if(!curList[stopIdx]) return;
          curList[stopIdx].color = hx;
          const [h, sat, v] = gradStopHsv(hx);
          if(sat > 0.01 && v > 0.01) stopHsMem[stopIdx] = [h, sat];
          syncGradUI(buildGradientString(curList), 'custom', !isLive, curList);
        });
      };
      requestAnimationFrame(() => redrawCanvas());
      let liveStops = parseGradientStops(inp.value);
      let downX = 0, downY = 0, didDrag = false, dragHue = 0, dragSat = 1;
      const hitStop = (lx, ly, rect, list) => {
        let best = -1, bestD = 14;
        list.forEach((s, idx) => {
          const { x: sx, y: sy } = gradStopCoords(s, rect.width, rect.height);
          const d = Math.hypot(lx - sx, ly - sy);
          if(d < bestD){ bestD = d; best = idx; }
        });
        return best;
      };
      gradCanvas.addEventListener('pointerdown', e => {
        if(e.button === 2) return;
        const rect = gradCanvas.getBoundingClientRect();
        const lx = e.clientX - rect.left, ly = e.clientY - rect.top;
        liveStops = parseGradientStops(inp.value);
        const hit = hitStop(lx, ly, rect, liveStops);
        if(hit >= 0){
          dragStopIdx = hit;
          hoverStopIdx = hit;
          downX = lx;
          downY = ly;
          didDrag = false;
          const [h, sat, v] = gradStopHsv(liveStops[hit].color);
          if(sat < 0.01 && v < 0.02){
            const mem = stopHsMem[hit] || nearestColoredHs(liveStops, liveStops[hit].pos, hit) || [0, 0];
            dragHue = mem[0];
            dragSat = mem[1];
          }else{
            dragHue = h;
            dragSat = sat;
          }
          if(dragSat > 0.01) stopHsMem[hit] = [dragHue, dragSat];
          gradCanvas.setPointerCapture?.(e.pointerId);
          redrawCanvas(liveStops);
        }else{
          const padX = 10, plotW = Math.max(10, rect.width - padX * 2);
          const barTop = 6, barH = Math.max(40, rect.height - 12);
          const pct = Math.round(Math.max(0, Math.min(100, ((lx - padX) / plotW) * 100)));
          const v = Math.max(0.02, Math.min(1, 1 - (ly - barTop) / barH));
          const col = sampleGradientAt(liveStops, pct);
          let [h, sat] = gradStopHsv(col);
          if(sat < 0.01){
            const nb = nearestColoredHs(liveStops, pct, -1);
            if(nb){ h = nb[0]; sat = nb[1]; }
          }
          const newCol = typeof hsvToHex === 'function' ? hsvToHex(h, sat, v) : col;
          liveStops.push({ color: newCol, pos: pct });
          stopHsMem.push(sat > 0.01 ? [h, sat] : null);
          syncMemOnSort(liveStops);
          syncGradUI(buildGradientString(liveStops), 'custom', true);
        }
      });
      gradCanvas.addEventListener('pointermove', e => {
        const rect = gradCanvas.getBoundingClientRect();
        const lx = e.clientX - rect.left, ly = e.clientY - rect.top;
        if(dragStopIdx < 0){
          const hit = hitStop(lx, ly, rect, parseGradientStops(inp.value));
          gradCanvas.style.cursor = hit >= 0 ? 'grab' : 'crosshair';
          if(hit !== hoverStopIdx){ hoverStopIdx = hit; redrawCanvas(); }
          return;
        }
        if(Math.hypot(lx - downX, ly - downY) > 3) didDrag = true;
        if(!didDrag) return;
        gradCanvas.style.cursor = 'grabbing';
        const padX = 10, plotW = Math.max(10, rect.width - padX * 2);
        const barTop = 6, barH = Math.max(40, rect.height - 12);
        const pct = Math.round(Math.max(0, Math.min(100, ((lx - padX) / plotW) * 100)));
        const v = Math.max(0, Math.min(1, 1 - (ly - barTop) / barH));
        const st = liveStops[dragStopIdx];
        if(!st) return;
        st.pos = pct;
        if(typeof hsvToHex === 'function') st.color = hsvToHex(dragHue, dragSat, v);
        syncGradUI(buildGradientString(liveStops), 'custom', false, liveStops);
      });
      const endGradDrag = () => {
        if(dragStopIdx < 0) return;
        const idx = dragStopIdx;
        dragStopIdx = -1;
        gradCanvas.style.cursor = 'grab';
        if(!didDrag){
          redrawCanvas(liveStops);
          pickStopColor(gradCanvas, idx);
          return;
        }
        syncMemOnSort(liveStops);
        syncGradUI(buildGradientString(liveStops), 'custom', true);
      };
      gradCanvas.addEventListener('pointerup', endGradDrag);
      gradCanvas.addEventListener('pointercancel', endGradDrag);
      gradCanvas.addEventListener('pointerleave', () => { if(dragStopIdx < 0 && hoverStopIdx >= 0){ hoverStopIdx = -1; redrawCanvas(); } });
      gradCanvas.addEventListener('contextmenu', e => {
        e.preventDefault();
        const rect = gradCanvas.getBoundingClientRect();
        const list = parseGradientStops(inp.value);
        if(list.length <= 2) return;
        const hit = hitStop(e.clientX - rect.left, e.clientY - rect.top, rect, list);
        if(hit >= 0){
          list.splice(hit, 1);
          stopHsMem.splice(hit, 1);
          syncGradUI(buildGradientString(list), 'custom', true);
        }
      });
      field.querySelector('[data-se-grad-raw-btn]')?.addEventListener('click', e => {
        inp.hidden = !inp.hidden;
        e.currentTarget.classList.toggle('on', !inp.hidden);
      });
      field.querySelector('[data-se-grad-rev]')?.addEventListener('click', () => {
        const list = parseGradientStops(inp.value).map(s => ({ color: s.color, pos: 100 - s.pos })).reverse();
        stopHsMem.reverse();
        syncGradUI(buildGradientString(list), 'custom', true);
      });
      field.querySelector('[data-se-grad-reset]')?.addEventListener('click', () => {
        const origGrad = field.dataset.origGrad ?? '';
        const matched = findMatchingGradientName(origGrad);
        seedHsMem(parseGradientStops(origGrad));
        syncGradUI(origGrad, matched || 'custom', true);
      });
      field.querySelectorAll('[data-se-gpre]').forEach(btn => {
        btn.addEventListener('click', () => {
          const pname = btn.dataset.seGpre;
          const gVal = (typeof userGradients === 'object' && userGradients[pname]) || LEDFX_GRADIENTS[pname] || pname;
          seedHsMem(parseGradientStops(gVal));
          syncGradUI(gVal, pname, true);
        });
      });
    }
    if(!inp) return;
    if(inp.type === 'range'){
      inp.addEventListener('input', () => {
        const v = inp.dataset.num === 'int' ? parseInt(inp.value, 10) : Number(inp.value);
        const valEl = field.querySelector('[data-se-val]');
        if(valEl) valEl.textContent = v;
        container.querySelectorAll(`.se-field[data-vid="${CSS.escape(vid)}"][data-se-cond="${CSS.escape(key)}"]`).forEach(dep => {
          dep.classList.toggle('se-field-dim', !(v > 0));
        });
        pushUpdate(v, false);
      });
      inp.addEventListener('change', () => {
        const v = inp.dataset.num === 'int' ? parseInt(inp.value, 10) : Number(inp.value);
        pushUpdate(v, true);
      });
    }else if(inp.type === 'color' || field.querySelector('[data-se-color-btn]')){
      const colBtn = field.querySelector('[data-se-color-btn]');
      const hexEl = field.querySelector('.se-color-hex');
      if(colBtn){
        colBtn.addEventListener('click', e => {
          e.stopPropagation();
          if(typeof openPureColorPopover !== 'function') return;
          openPureColorPopover(colBtn, inp.value || '#ffffff', (hx, isLive) => {
            inp.value = hx;
            colBtn.style.background = hx;
            if(hexEl) hexEl.textContent = hx;
            pushUpdate(hx, !isLive);
          });
        });
      }else{
        inp.addEventListener('input', () => {
          if(hexEl) hexEl.textContent = inp.value;
          pushUpdate(inp.value, false);
        });
        inp.addEventListener('change', () => pushUpdate(inp.value, true));
      }
    }else if(inp.type === 'checkbox'){
      inp.addEventListener('change', () => {
        container.querySelectorAll(`.se-field[data-vid="${CSS.escape(vid)}"][data-se-cond="${CSS.escape(key)}"]`).forEach(dep => {
          dep.classList.toggle('se-field-dim', !inp.checked);
        });
        pushUpdate(inp.checked, true);
      });
    }else{
      inp.addEventListener('change', () => {
        const gc = field.querySelector('[data-se-grad-canvas]');
        if(gc) drawGradCanvas(gc, parseGradientStops(inp.value), -1, -1);
        pushUpdate(inp.value, true);
      });
    }
  });
}

let mainScenesHidden = localStorage.getItem('ledfx_main_scenes_hidden') === '1';
function syncMainScenesVisibility(){
  const sec = $('#mainScenesSec'), btn = $('#toggleMainScenesBtn');
  if(sec) sec.classList.toggle('collapsed', mainScenesHidden);
  if(btn) btn.setAttribute('aria-expanded', String(!mainScenesHidden));
}
syncMainScenesVisibility();
$('#toggleMainScenesBtn')?.addEventListener('click', ()=>{
  mainScenesHidden = !mainScenesHidden;
  localStorage.setItem('ledfx_main_scenes_hidden', mainScenesHidden ? '1' : '0');
  syncMainScenesVisibility();
});
$('#toggleMainScenesBtn')?.addEventListener('keydown', e => {
  if(e.key === 'Enter' || e.key === ' '){
    e.preventDefault();
    $('#toggleMainScenesBtn').click();
  }
});

let mainPaletteHidden = localStorage.getItem('ledfx_main_palette_hidden') === '1';
function syncMainPaletteVisibility(){
  const sec = $('#mainPaletteSec'), btn = $('#toggleMainPaletteBtn');
  if(sec) sec.classList.toggle('collapsed', mainPaletteHidden);
  if(btn) btn.setAttribute('aria-expanded', String(!mainPaletteHidden));
}
syncMainPaletteVisibility();
$('#toggleMainPaletteBtn')?.addEventListener('click', ()=>{
  mainPaletteHidden = !mainPaletteHidden;
  localStorage.setItem('ledfx_main_palette_hidden', mainPaletteHidden ? '1' : '0');
  syncMainPaletteVisibility();
});
$('#toggleMainPaletteBtn')?.addEventListener('keydown', e => {
  if(e.key === 'Enter' || e.key === ' '){
    e.preventDefault();
    $('#toggleMainPaletteBtn').click();
  }
});

function defaultEffectConfig(type){
  const props = (effectsSchema[type] || {}).schema?.properties || {};
  const out = {};
  for(const [k, def] of Object.entries(props)){
    if(def && 'default' in def) out[k] = def.default;
  }
  return out;
}

function buildVirtualMappingBarHtml(vid){
  const vCfg = virtualsCache[vid]?.config || {};
  return `<div class="arr-grid" style="margin-bottom:10px;padding:8px 10px;background:var(--panel2);border:1px solid var(--line);border-radius:8px">
    <label>Mapping
      <select data-st-map="${escHtml(vid)}" style="background:var(--bg);border:1px solid var(--line);color:var(--text);padding:5px 8px;border-radius:6px">
        <option value="span" ${(vCfg.mapping||'span')==='span'?'selected':''}>span</option>
        <option value="copy" ${vCfg.mapping==='copy'?'selected':''}>copy</option>
      </select>
    </label>
    <label>Rows <input type="number" data-st-rows="${escHtml(vid)}" min="1" max="32" value="${vCfg.rows || 1}" style="width:58px"></label>
    <label>Grouping
      <select data-st-grp="${escHtml(vid)}" style="background:var(--bg);border:1px solid var(--line);color:var(--text);padding:5px 8px;border-radius:6px">
        <option value="1" ${Number(vCfg.grouping||1)===1?'selected':''}>1 (Full 36px)</option>
        <option value="4" ${Number(vCfg.grouping||1)===4?'selected':''}>4 (Ring-Grouped)</option>
      </select>
    </label>
    <label>Rotate
      <select data-st-rot="${escHtml(vid)}" style="background:var(--bg);border:1px solid var(--line);color:var(--text);padding:5px 8px;border-radius:6px">
        ${[0,1,2,3].map(r => `<option value="${r}" ${Number(vCfg.rotate||0)===r?'selected':''}>${r * 90}°</option>`).join('')}
      </select>
    </label>
    <button type="button" class="btn" data-st-apply-virt="${escHtml(vid)}" style="padding:5px 10px;font-size:11px">Apply Virtual Mapping</button>
    <button type="button" class="btn" data-st-clone-virt="${escHtml(vid)}" style="padding:5px 10px;font-size:11px" title="Create a new virtual copy with these mapping settings for this scene">+ Clone Virtual for Scene</button>
    <span class="status" style="font-size:10px">(virtual-wide unless cloned)</span>
  </div>`;
}

function readVirtualMappingBar(container, vid){
  return {
    mapping: container.querySelector(`[data-st-map="${CSS.escape(vid)}"]`)?.value || 'span',
    rows: Math.max(1, Number(container.querySelector(`[data-st-rows="${CSS.escape(vid)}"]`)?.value) || 1),
    grouping: Math.max(1, Number(container.querySelector(`[data-st-grp="${CSS.escape(vid)}"]`)?.value) || 1),
    rotate: Number(container.querySelector(`[data-st-rot="${CSS.escape(vid)}"]`)?.value) || 0,
  };
}

function wireVirtualMappingBar(container, draftMap, onCloned){
  container.querySelectorAll('[data-st-apply-virt]').forEach(btn => btn.addEventListener('click', async () => {
    const vid = btn.dataset.stApplyVirt;
    const cfgPatch = readVirtualMappingBar(container, vid);
    try{
      await api('/virtuals', {method:'POST', body: JSON.stringify({id: vid, config: cfgPatch})});
      if(virtualsCache[vid]?.config) Object.assign(virtualsCache[vid].config, cfgPatch);
      toast(`Updated virtual "${vid}" mapping`);
    }catch(e){ toast('Failed to update virtual: ' + e.message, true); }
  }));
  container.querySelectorAll('[data-st-clone-virt]').forEach(btn => btn.addEventListener('click', async () => {
    const vid = btn.dataset.stCloneVirt;
    const orig = virtualsCache[vid];
    if(!orig){ toast('Virtual not loaded', true); return; }
    const origName = orig.config?.name || vid;
    const newName = prompt(`New virtual name (cloned from "${origName}"):`, `${origName} Copy`);
    if(!newName || !newName.trim()) return;
    const cfgPatch = readVirtualMappingBar(container, vid);
    const newCfg = { ...(orig.config || {}), ...cfgPatch, name: newName.trim() };
    try{
      const created = await api('/virtuals', {method:'POST', body: JSON.stringify({config: newCfg})});
      const newVid = created.virtual?.id;
      if(!newVid) throw new Error('Server did not return new virtual id');
      if(Array.isArray(orig.segments) && orig.segments.length){
        await api(`/virtuals/${newVid}`, {method:'POST', body: JSON.stringify({segments: orig.segments})});
      }
      for(const [lid, lp] of Object.entries(layoutsCache)){
        if(lp?.virtuals && vid in lp.virtuals){
          const updatedVirts = {
            ...lp.virtuals,
            [newVid]: { segments: orig.segments || [], rows: cfgPatch.rows, grouping: cfgPatch.grouping },
          };
          await api('/layouts', {method:'POST', body: JSON.stringify({
            id: lid, name: lp.name || lid, scene_tag: lp.scene_tag || '', devices: lp.devices || [],
            virtuals: updatedVirts, grid_cells: lp.grid_cells, enabled: lp.enabled !== false,
          })});
        }
      }
      if(draftMap && draftMap[vid]){
        const draft = draftMap[vid];
        delete draftMap[vid];
        draftMap[newVid] = draft;
        await api(`/virtuals/${vid}`, {method:'PUT', body: JSON.stringify({active: false})}).catch(()=>{});
        await api(`/virtuals/${newVid}/effects`, {method:'POST', body: JSON.stringify({type: draft.type, config: draft.config})});
      }
      cloningVirtualInEditor = true;
      try{
        await loadLayouts();
        await loadVirtuals();
      }finally{
        cloningVirtualInEditor = false;
      }
      toast(`Cloned "${newName.trim()}" (${newVid}) — click Save/Update Scene to bind it`);
      if(typeof onCloned === 'function') onCloned(vid, newVid);
    }catch(e){ toast('Clone virtual failed: ' + e.message, true); }
  }));
}

function renderSceneEditor(sceneId){
  const sec = $('#sceneEditorSec'), body = $('#sceneEditorBody'), titleEl = $('#sceneEditorTitle');
  if(!sec || !body) return;
  if(!activeDeckId){
    sec.hidden = true;
    editingSceneId = '';
    sceneDraftVirtuals = {};
    sceneDraftSourceVid = {};
    sceneReplacedVirtuals = new Set();
    return;
  }
  if(!sceneId || !scenesCache[sceneId]){
    sec.hidden = false;
    editingSceneId = '';
    sceneDraftVirtuals = {};
    sceneDraftSourceVid = {};
    sceneReplacedVirtuals = new Set();
    if(titleEl) titleEl.textContent = '';
    body.innerHTML = '<div class="empty">Select a scene above to adjust its effect &amp; mapping settings.</div>';
    return;
  }
  const s = scenesCache[sceneId];
  const resolved = typeof resolveSceneVirtualsForLayout === 'function'
    ? resolveSceneVirtualsForLayout(s, activeDeckId)
    : Object.entries(s.virtuals || {}).map(([vid, eff]) => ({ sourceVid: vid, targetVid: vid, eff }));
  const entries = resolved.filter(({ eff }) => eff && eff.type);
  const deckParentId = layoutsCache[activeDeckId]?.parent_layout_id || '';
  const parentSuffix = deckParentId ? ` (via ${layoutsCache[deckParentId]?.name || deckParentId})` : '';
  if(!entries.length){
    sec.hidden = false;
    editingSceneId = sceneId;
    sceneDraftVirtuals = {};
    sceneDraftSourceVid = {};
    sceneReplacedVirtuals = new Set();
    if(titleEl) titleEl.textContent = `— ${s.name || sceneId}${parentSuffix}`;
    body.innerHTML = '<div class="empty">This scene has no active effects to edit.</div>';
    return;
  }
  sec.hidden = false;
  editingSceneId = sceneId;
  if(titleEl) titleEl.textContent = `— ${s.name || sceneId}${parentSuffix}`;
  sceneDraftVirtuals = {};
  sceneDraftSourceVid = {};
  sceneReplacedVirtuals = new Set();

  body.innerHTML = entries.map(({ sourceVid, targetVid, eff }) => {
    const type = eff.type;
    const mergedCfg = { ...defaultEffectConfig(type), ...(eff.config || {}), ...(activePalettePatch[targetVid] || {}) };
    sceneDraftVirtuals[targetVid] = { action: 'activate', type, config: JSON.parse(JSON.stringify(mergedCfg)) };
    sceneDraftSourceVid[targetVid] = sourceVid;
    const fieldsHtml = buildEffectFieldsHtml(targetVid, type, mergedCfg);
    const vName = virtualsCache[targetVid]?.config?.name || targetVid;
    return `<div class="se-vcard">
      <div class="se-head"><span class="se-vname">${escHtml(vName)}</span><span class="se-etype">${escHtml(type)}</span></div>
      ${buildVirtualMappingBarHtml(targetVid)}
      <div class="se-grid">${fieldsHtml || '<span class="status">No editable properties</span>'}</div>
    </div>`;
  }).join('');

  const bindInline = () => {
    wireEffectFields(body, sceneDraftVirtuals, true);
    wireVirtualMappingBar(body, sceneDraftVirtuals, (oldVid) => {
      sceneReplacedVirtuals.add(sceneDraftSourceVid[oldVid] || oldVid);
      body.innerHTML = Object.entries(sceneDraftVirtuals).map(([vid, d]) => {
        const fieldsHtml = buildEffectFieldsHtml(vid, d.type, d.config);
        const vName = virtualsCache[vid]?.config?.name || vid;
        return `<div class="se-vcard">
          <div class="se-head"><span class="se-vname">${escHtml(vName)}</span><span class="se-etype">${escHtml(d.type)}</span></div>
          ${buildVirtualMappingBarHtml(vid)}
          <div class="se-grid">${fieldsHtml || '<span class="status">No editable properties</span>'}</div>
        </div>`;
      }).join('');
      bindInline();
    });
  };
  bindInline();
}

async function saveEditedScene(asNew){
  if(!editingSceneId || !scenesCache[editingSceneId]){
    toast('Select a scene first', true);
    return;
  }
  const orig = scenesCache[editingSceneId];
  const remappedDraft = {};
  for(const [targetVid, draft] of Object.entries(sceneDraftVirtuals)){
    const srcVid = sceneDraftSourceVid[targetVid] || targetVid;
    remappedDraft[srcVid] = draft;
  }
  const mergedVirtuals = {};
  for(const [vid, oldEntry] of Object.entries(orig.virtuals || {})){
    if(sceneReplacedVirtuals.has(vid)){
      mergedVirtuals[vid] = { action: 'stop' };
      continue;
    }
    if(remappedDraft[vid]) mergedVirtuals[vid] = remappedDraft[vid];
    else mergedVirtuals[vid] = oldEntry;
  }
  for(const [vid, draft] of Object.entries(remappedDraft)){
    if(!(vid in mergedVirtuals)) mergedVirtuals[vid] = draft;
  }
  try{
    if(asNew){
      const suggested = `${orig.name || editingSceneId} Custom`;
      const newName = prompt('Save modified scene as:', suggested);
      if(!newName || !newName.trim()) return;
      const cleanName = newName.trim();
      const dup = Object.values(scenesCache).find(sc => (sc?.name || '').toLowerCase() === cleanName.toLowerCase());
      if(dup && !confirm(`A scene named "${dup.name}" already exists. Save anyway?`)) return;
      const res = await api('/scenes', {
        method: 'POST',
        body: JSON.stringify({
          name: cleanName,
          scene_tags: orig.scene_tags || '',
          virtuals: JSON.parse(JSON.stringify(mergedVirtuals)),
        }),
      });
      const newId = res.scene?.id;
      toast(`Saved new scene "${cleanName}"`);
      await loadScenes();
      if(newId) await activateScene(newId, activeDeckId);
    }else{
      if(!confirm(`Overwrite scene "${orig.name || editingSceneId}"?`)) return;
      await api('/scenes', {
        method: 'POST',
        body: JSON.stringify({ id: editingSceneId, virtuals: JSON.parse(JSON.stringify(mergedVirtuals)) }),
      });
      for(const vid of Object.keys(mergedVirtuals)) delete activePalettePatch[vid];
      for(const vid of Object.keys(sceneDraftVirtuals)) delete activePalettePatch[vid];
      toast(`Updated scene "${orig.name || editingSceneId}"`);
      await loadScenes();
      renderSceneEditor(editingSceneId);
    }
  }catch(e){
    toast('Save scene failed: ' + e.message, true);
  }
}

$('#sceneEditorSaveBtn')?.addEventListener('click', () => saveEditedScene(false));
$('#sceneEditorSaveAsBtn')?.addEventListener('click', () => saveEditedScene(true));

// ---- Dedicated Scene Editor / Creator Tab ----
let hiddenScenes = new Set();
try{
  const savedHidden = JSON.parse(localStorage.getItem('ledfx_hidden_scenes') || '[]');
  if(Array.isArray(savedHidden)) hiddenScenes = new Set(savedHidden);
}catch(e){}
function isSceneHidden(sid){ return !!sid && hiddenScenes.has(sid); }
function saveHiddenScenes(){
  try{ localStorage.setItem('ledfx_hidden_scenes', JSON.stringify([...hiddenScenes])); }catch(e){}
}
function toggleSceneHidden(sid, force){
  if(!sid) return;
  const hide = force !== undefined ? !!force : !hiddenScenes.has(sid);
  if(hide) hiddenScenes.add(sid);
  else hiddenScenes.delete(sid);
  saveHiddenScenes();
  if($('#stHideLiveChk') && studioSceneId === sid) $('#stHideLiveChk').checked = hide;
  renderStudioPicker();
  renderScenes();
}

let studioSceneId = '', studioDraftVirtuals = {}, studioPreservedVirtuals = {};
function loadStudioScene(sid){
  studioSceneId = sid || '';
  const sc = sid ? scenesCache[sid] : null;
  if($('#stSceneSel')) $('#stSceneSel').value = studioSceneId;
  if($('#stNameIn')) $('#stNameIn').value = sc ? (sc.name || sid) : '';
  if($('#stTagsIn')) $('#stTagsIn').value = sc ? (sc.scene_tags || '') : '';
  if($('#stHideLiveChk')){
    $('#stHideLiveChk').disabled = !studioSceneId;
    $('#stHideLiveChk').checked = isSceneHidden(studioSceneId);
  }
  studioDraftVirtuals = {};
  studioPreservedVirtuals = {};
  if(sc && sc.virtuals){
    for(const [vid, eff] of Object.entries(sc.virtuals)){
      if(eff && eff.type){
        studioDraftVirtuals[vid] = {
          action: 'activate',
          type: eff.type,
          config: { ...defaultEffectConfig(eff.type), ...(eff.config || {}) },
        };
      }else if(eff && typeof eff === 'object'){
        studioPreservedVirtuals[vid] = JSON.parse(JSON.stringify(eff));
      }
    }
  }
  renderStudioPicker();
  renderStudioVirtuals();
}

function renderStudioPicker(){
  const box = $('#stScenePicker');
  if(!box) return;
  const allIds = Object.keys(scenesCache || {}).sort((a,b) => (scenesCache[a]?.name||a).localeCompare(scenesCache[b]?.name||b));
  if(!allIds.length){
    box.innerHTML = '<div class="empty">No scenes saved in LedFx yet.</div>';
    if($('#stPickerCount')) $('#stPickerCount').textContent = '';
    return;
  }
  const q = ($('#stSceneSearch')?.value || '').trim().toLowerCase();
  const filt = $('#stFilterSel')?.value || 'all';
  const layoutFilt = $('#stLayoutFilter')?.value || '';
  const shown = allIds.filter(id => {
    const sc = scenesCache[id];
    const hid = isSceneHidden(id);
    if(filt === 'visible' && hid) return false;
    if(filt === 'hidden' && !hid) return false;
    if(layoutFilt){
      const layout = layoutsCache[layoutFilt];
      if(layout){
        const lVirts = new Set(Object.keys(layout.virtuals || {}));
        const sVirts = Object.entries(sc?.virtuals || {}).filter(([,e]) => e && e.type).map(([vid]) => vid);
        const lTag = (layout.scene_tag || '').trim().toLowerCase();
        const sTags = String(sc?.scene_tags || '').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean);
        const matchesVirt = lVirts.size && sVirts.length && sVirts.some(vid => lVirts.has(vid));
        const matchesTag = lTag && sTags.includes(lTag);
        if(!matchesVirt && !matchesTag) return false;
      }
    }
    if(!q) return true;
    const name = String(sc?.name || id).toLowerCase();
    const tags = String(sc?.scene_tags || '').toLowerCase();
    const virts = Object.keys(sc?.virtuals || {}).join(' ').toLowerCase();
    return name.includes(q) || tags.includes(q) || virts.includes(q) || id.toLowerCase().includes(q);
  });
  if($('#stPickerCount')) $('#stPickerCount').textContent = `${shown.length}/${allIds.length} scenes (${hiddenScenes.size} hidden)`;
  if(!shown.length){
    box.innerHTML = '<div class="empty">No scenes match the current filter.</div>';
    return;
  }
  box.innerHTML = shown.map(id => {
    const sc = scenesCache[id];
    const hid = isSceneHidden(id);
    const activeEffs = Object.entries(sc?.virtuals || {}).filter(([,eff]) => eff && eff.type);
    const vList = activeEffs.map(([vid]) => vid).slice(0, 2).join(', ') + (activeEffs.length > 2 ? ` +${activeEffs.length - 2}` : '');
    const segStyles = [...new Set(activeEffs.map(([,eff]) => sceneSegmentStyle(eff)))];
    const strip = segStyles.length ? segStyles.map(st => `<span style="${st}"></span>`).join('') : '<span style="background:var(--panel);opacity:.4"></span>';
    return `<div class="st-scard ${id===studioSceneId?'cur':''} ${hid?'is-hidden':''}" data-st-pick="${escHtml(id)}" role="button" tabindex="0">
      <div class="st-scard-top">
        <span class="st-scard-name" title="${escHtml(sc?.name || id)}">${escHtml(sc?.name || id)}</span>
        <button type="button" class="st-hide-btn ${hid?'on':''}" data-st-hide="${escHtml(id)}" title="${hid?'Show in Live Controls':'Hide from Live Controls'}">${hid?'Hidden':'Hide'}</button>
      </div>
      <div class="st-scard-meta">${escHtml(vList || 'empty')}${sc?.scene_tags ? ` · ${escHtml(sc.scene_tags)}` : ''}</div>
      <div class="scene-strip">${strip}</div>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-st-pick]').forEach(card => card.addEventListener('click', e => {
    if(e.target.closest('[data-st-hide]')) return;
    loadStudioScene(card.dataset.stPick);
  }));
  box.querySelectorAll('[data-st-hide]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    toggleSceneHidden(btn.dataset.stHide);
  }));
}

function populateStudioLayoutFilter(){
  const lFiltSel = $('#stLayoutFilter');
  if(!lFiltSel) return;
  const prev = lFiltSel.value;
  const layouts = typeof getOrderedLayoutEntries === 'function' ? getOrderedLayoutEntries(false) : Object.entries(layoutsCache || {});
  lFiltSel.innerHTML = `<option value="">All Layouts</option>` + layouts.map(([lid, lp]) =>
    `<option value="${escHtml(lid)}" ${prev===lid?'selected':''}>${escHtml(lp?.name || lid)}</option>`
  ).join('');
}

function renderSceneStudio(){
  populateStudioLayoutFilter();
  const sel = $('#stSceneSel'), addSel = $('#stAddVirtSel');
  if(sel){
    const cur = studioSceneId;
    sel.innerHTML = `<option value="">(New Scene)</option>` + Object.keys(scenesCache).sort().map(id =>
      `<option value="${escHtml(id)}">${escHtml(scenesCache[id]?.name || id)}</option>`
    ).join('');
    if(cur && scenesCache[cur]) sel.value = cur;
    else if(!cur && lastScene && scenesCache[lastScene] && !Object.keys(studioDraftVirtuals).length){
      loadStudioScene(lastScene);
      return;
    }
  }
  if(addSel){
    const vIds = Object.keys(virtualsCache).filter(id => !virtualsCache[id]?.is_device).sort();
    addSel.innerHTML = `<option value="">Choose virtual to add…</option>` + vIds.map(id =>
      `<option value="${escHtml(id)}">${escHtml(virtualsCache[id]?.config?.name || id)} (${escHtml(id)})</option>`
    ).join('');
  }
  renderStudioPicker();
  renderStudioVirtuals();
}

function renderStudioVirtuals(){
  const body = $('#stVirtualsBody');
  if(!body) return;
  const entries = Object.entries(studioDraftVirtuals);
  if(!entries.length){
    body.innerHTML = '<div class="empty">No active virtuals in this scene yet. Choose a virtual above and click "+ Add Virtual to Scene".</div>';
    return;
  }
  body.innerHTML = entries.map(([vid, draft]) => {
    const vObj = virtualsCache[vid] || {};
    const vCfg = vObj.config || {};
    const vName = vCfg.name || vid;
    const effOpts = effectTypes.map(t => `<option value="${escHtml(t)}" ${t===draft.type?'selected':''}>${escHtml(t)}</option>`).join('');
    const fieldsHtml = buildEffectFieldsHtml(vid, draft.type, draft.config);
    return `<div class="se-vcard" data-st-vcard="${escHtml(vid)}">
      <div class="se-head" style="flex-wrap:wrap;gap:8px">
        <div><span class="se-vname">${escHtml(vName)}</span> <span class="status">(${escHtml(vid)})</span></div>
        <div class="row2" style="margin:0;gap:8px">
          <select data-st-eff="${escHtml(vid)}" style="background:var(--panel2);border:1px solid var(--line);color:var(--text);padding:5px 9px;border-radius:7px;font-size:12px">${effOpts}</select>
          <button type="button" class="btn" data-st-remove="${escHtml(vid)}" style="padding:5px 9px;font-size:11px;color:var(--bad)">Remove</button>
        </div>
      </div>
      ${buildVirtualMappingBarHtml(vid)}
      <div class="se-grid">${fieldsHtml || '<span class="status">No editable properties</span>'}</div>
    </div>`;
  }).join('');

  wireEffectFields(body, studioDraftVirtuals, true);
  wireVirtualMappingBar(body, studioDraftVirtuals, () => renderStudioVirtuals());

  body.querySelectorAll('[data-st-eff]').forEach(sel => sel.addEventListener('change', async () => {
    const vid = sel.dataset.stEff, newType = sel.value;
    studioDraftVirtuals[vid] = { action: 'activate', type: newType, config: defaultEffectConfig(newType) };
    try{
      await api(`/virtuals/${vid}/effects`, {method:'POST', body: JSON.stringify({type: newType, config: studioDraftVirtuals[vid].config})});
    }catch(e){}
    renderStudioVirtuals();
  }));
  body.querySelectorAll('[data-st-remove]').forEach(btn => btn.addEventListener('click', () => {
    delete studioDraftVirtuals[btn.dataset.stRemove];
    renderStudioVirtuals();
  }));
}

$('#stSceneSel')?.addEventListener('change', e => loadStudioScene(e.target.value));
$('#stSceneSearch')?.addEventListener('input', renderStudioPicker);
$('#stLayoutFilter')?.addEventListener('change', renderStudioPicker);
$('#stFilterSel')?.addEventListener('change', renderStudioPicker);
$('#stHideLiveChk')?.addEventListener('change', e => {
  if(studioSceneId) toggleSceneHidden(studioSceneId, e.target.checked);
});
$('#stNewBtn')?.addEventListener('click', () => {
  studioSceneId = '';
  if($('#stSceneSel')) $('#stSceneSel').value = '';
  if($('#stNameIn')) $('#stNameIn').value = '';
  if($('#stTagsIn')) $('#stTagsIn').value = '';
  if($('#stHideLiveChk')){ $('#stHideLiveChk').checked = false; $('#stHideLiveChk').disabled = true; }
  studioDraftVirtuals = {};
  studioPreservedVirtuals = {};
  renderStudioPicker();
  renderStudioVirtuals();
});
$('#stQuickTags')?.addEventListener('click', e => {
  const b = e.target.closest('[data-qtag]');
  if(!b || !$('#stTagsIn')) return;
  const tag = b.dataset.qtag;
  const cur = new Set($('#stTagsIn').value.split(',').map(t => t.trim().toLowerCase()).filter(Boolean));
  if(cur.has(tag)) cur.delete(tag); else cur.add(tag);
  $('#stTagsIn').value = [...cur].join(', ');
});
$('#stAddVirtBtn')?.addEventListener('click', () => {
  const vid = $('#stAddVirtSel')?.value;
  if(!vid){ toast('Choose a virtual first', true); return; }
  if(studioDraftVirtuals[vid]){ toast('Virtual already in scene'); return; }
  delete studioPreservedVirtuals[vid];
  const liveEff = virtualsCache[vid]?.effect;
  const type = (liveEff && liveEff.type) || effectTypes[0] || 'fade';
  studioDraftVirtuals[vid] = {
    action: 'activate',
    type,
    config: { ...defaultEffectConfig(type), ...((liveEff && liveEff.config) || {}) },
  };
  renderStudioVirtuals();
});
$('#stPreviewBtn')?.addEventListener('click', async () => {
  for(const [vid, draft] of Object.entries(studioDraftVirtuals)){
    try{ await api(`/virtuals/${vid}/effects`, {method:'POST', body: JSON.stringify({type: draft.type, config: draft.config})}); }
    catch(e){ toast(`Preview ${vid} failed: ${e.message}`, true); return; }
  }
  toast('Previewing draft scene live');
});

async function saveStudioScene(forceNew){
  const name = ($('#stNameIn')?.value || '').trim();
  if(!name){ toast('Enter a scene name', true); return; }
  if(!Object.keys(studioDraftVirtuals).length){ toast('Add at least one virtual to the scene', true); return; }
  const tags = [...new Set(($('#stTagsIn')?.value || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean))].join(',');
  const mergedVirtuals = {
    ...JSON.parse(JSON.stringify(studioPreservedVirtuals)),
    ...JSON.parse(JSON.stringify(studioDraftVirtuals)),
  };
  const payload = { name, scene_tags: tags, virtuals: mergedVirtuals };
  if(!forceNew && studioSceneId && scenesCache[studioSceneId]){
    if(!confirm(`Overwrite existing scene "${scenesCache[studioSceneId].name || studioSceneId}"?`)) return;
    payload.id = studioSceneId;
  }else if(forceNew){
    const dup = Object.values(scenesCache).find(sc => (sc?.name || '').toLowerCase() === name.toLowerCase());
    if(dup && !confirm(`A scene named "${dup.name}" already exists. Save anyway?`)) return;
  }
  try{
    const res = await api('/scenes', {method:'POST', body: JSON.stringify(payload)});
    const savedId = res.scene?.id || studioSceneId;
    toast(`${payload.id ? 'Updated' : 'Created'} scene "${name}"`);
    await loadScenes();
    if(savedId) loadStudioScene(savedId);
  }catch(e){ toast('Save scene failed: ' + e.message, true); }
}
$('#stSaveBtn')?.addEventListener('click', () => saveStudioScene(false));
$('#stSaveAsBtn')?.addEventListener('click', () => saveStudioScene(true));
$('#stDelBtn')?.addEventListener('click', async () => {
  if(!studioSceneId || !scenesCache[studioSceneId]){ toast('Select a saved scene to delete', true); return; }
  const sName = scenesCache[studioSceneId].name || studioSceneId;
  if(!confirm(`Delete scene "${sName}"?`)) return;
  try{
    await api('/scenes', {method:'DELETE', body: JSON.stringify({id: studioSceneId})});
    toast(`Deleted "${sName}"`);
    studioSceneId = '';
    studioDraftVirtuals = {};
    studioPreservedVirtuals = {};
    await loadScenes();
    renderSceneStudio();
  }catch(e){ toast('Delete failed: ' + e.message, true); }
});

let virtViewMode = 'virtuals';
function renderVirtualsList(){
  const el = $('#virtuals');
  if(!el) return;
  const ids = Object.keys(virtualsCache || {});
  if(!ids.length){ el.innerHTML = '<div class="empty">No virtuals configured in LedFx yet.</div>'; return; }
  const logicalIds = ids.filter(id => !virtualsCache[id]?.is_device).sort();
  const tubeIds = ids.filter(id => !!virtualsCache[id]?.is_device).sort();
  document.querySelectorAll('#virtViewSeg button').forEach(b => {
    const mode = b.dataset.vv;
    b.classList.toggle('on', mode === virtViewMode);
    b.textContent = mode === 'virtuals' ? `Virtuals (${logicalIds.length})` : `Tubes (${tubeIds.length})`;
  });
  const shown = virtViewMode === 'tubes' ? tubeIds : logicalIds;
  if(!shown.length){
    el.innerHTML = `<div class="empty">No ${virtViewMode === 'tubes' ? 'physical tubes' : 'logical virtuals'} found.</div>`;
    return;
  }
  el.innerHTML = shown.map(id => virtualCard(id, virtualsCache[id])).join('');
  shown.forEach(id => wireVirtual(id, virtualsCache[id]));
}
$('#virtViewSeg')?.addEventListener('click', e => {
  const b = e.target.closest('button[data-vv]');
  if(!b) return;
  virtViewMode = b.dataset.vv;
  renderVirtualsList();
});

async function loadVirtuals(){
  const el = $('#virtuals');
  try{
    const data = await api('/virtuals');
    const virtuals = data.virtuals || data;
    virtualsCache = virtuals || {};
    renderVirtualsList();
    refreshArranger();
    if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    if(typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview();
  }catch(e){ el.innerHTML = `<div class="empty">Failed to load virtuals: ${e.message}</div>`; }
}

function virtualCard(id, v){
  const active = !!v.active;
  const effectType = v.effect && v.effect.type ? v.effect.type : null;
  const opts = effectTypes.map(t => `<option value="${t}" ${t===effectType?'selected':''}>${t}</option>`).join('') || `<option value="">(no effects loaded — see console)</option>`;
  return `
  <div class="vcard" data-id="${id}">
    <div class="row">
      <div>
        <div class="vname">${v.config?.name || id}</div>
        <div class="veffect" data-role="effect">${effectType ? 'effect: ' + effectType : 'no active effect'}</div>
      </div>
      <div class="switch ${active?'on':''}" data-role="switch"><i></i></div>
    </div>
    <select data-role="group" title="target group">${['All','Accent','Left','Right'].map(g=>`<option ${groups[id]===g?'selected':''}>${g}</option>`).join('')}</select>
    <select data-role="effectSelect"><option value="">choose effect…</option>${opts}</select>
    <button class="btn apply" data-role="apply">Apply Effect</button>
    <div class="sliders" data-role="sliders"></div>
  </div>`;
}

function wireVirtual(id, v){
  const card = document.querySelector(`.vcard[data-id="${id}"]`);
  card.querySelector('[data-role="switch"]').addEventListener('click', async (e) => {
    const sw = e.currentTarget;
    const on = !sw.classList.contains('on');
    try{
      await api(`/virtuals/${id}`, {method:'PUT', body: JSON.stringify({active:on})});
      sw.classList.toggle('on', on);
      if(virtualsCache[id]) virtualsCache[id].active = on;
    }catch(err){ toast('Toggle failed: ' + err.message, true); }
  });
  card.querySelector('[data-role="apply"]').addEventListener('click', async () => {
    const type = card.querySelector('[data-role="effectSelect"]').value;
    if(!type) return;
    try{
      await api(`/virtuals/${id}/effects`, {method:'POST', body: JSON.stringify({type, config:{}})});
      card.querySelector('[data-role="effect"]').textContent = 'effect: ' + type;
      toast('Effect applied');
      loadEffectSliders(id, card);
    }catch(err){ toast('Apply failed: ' + err.message, true); }
  });
  if(v.effect && v.effect.type) loadEffectSliders(id, card);
}

async function loadEffectSliders(id, card){
  const holder = card.querySelector('[data-role="sliders"]');
  holder.innerHTML = '';
  try{
    const data = await api(`/virtuals/${id}/effects`);
    const cfg = data.effect?.config || data.config || {};
    const type = data.effect?.type;
    if(!type) return;
    const props = (effectsSchema[type] || {}).schema?.properties || {};
    Object.entries(props).forEach(([key, def]) => {
      if(def.type !== 'number' && def.type !== 'integer') return;
      if(!(key in cfg)) return;
      const min = def.minimum ?? 0, max = def.maximum ?? 1, step = (max-min)/100 || 0.01;
      const wrap = document.createElement('div');
      wrap.className = 'slider';
      wrap.innerHTML = `<label><span>${key}</span><span>${cfg[key]}</span></label>
        <input type="range" min="${min}" max="${max}" step="${step}" value="${cfg[key]}">`;
      const input = wrap.querySelector('input');
      input.addEventListener('change', async () => {
        try{
          await api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({config:{[key]: Number(input.value)}})});
          wrap.querySelector('span:last-child').textContent = input.value;
        }catch(err){ toast('Update failed: ' + err.message, true); }
      });
      input.addEventListener('input', () => { wrap.querySelector('span:last-child').textContent = input.value; });
      holder.appendChild(wrap);
    });
  }catch(e){ /* effect has no readable schema, skip sliders */ }
}

