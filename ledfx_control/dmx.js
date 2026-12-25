/* DMX512 Universe, Device Types (Visual Channel Map), Address Map & Single-Device Inspector */
(function(){
  let dmxState = {
    dmx: { transport:'sim', com_port:'', refresh_rate:40, templates:{}, fixtures:{} },
    universe: { connected:false, error:'', channels:{} },
    serial_ports: [],
    overlaps: [],
  };
  let dmxPollTimer = null;
  let tplSlots = ['r', 'g', 'b'];
  let selectedFixtureId = '';
  let userCollapsedInspector = false;
  let editingFixtureId = '';
  let editingTemplateId = '';
  let dmxPushMode = true;
  let isDraggingFader = false;
  let userClosedAddDrawer = false;
  const faderSendTimers = {};
  const expandedFixtures = new Set();

  const CH_COLORS = {
    r: '#ef4444',
    g: '#22c55e',
    b: '#3b82f6',
    w: '#e2e8f0',
    dimmer: '#f59e0b',
    strobe: '#eab308',
    smoke: '#a855f7',
  };
  const KIND_COLORS = {
    color: '#6366f1',
    strobe: '#eab308',
    smoke: '#a855f7',
    generic: '#64748b',
  };

  function chColor(ch){
    const low = String(ch || '').toLowerCase();
    if(low.startsWith('const:')) return '#94a3b8';
    return CH_COLORS[low] || '#94a3b8';
  }

  function isDmxVisible(){
    const pane = $('#pane-dmx');
    return Boolean(pane && !pane.hidden);
  }

  function computeNextFreeAddress(){
    const cfg = dmxState.dmx || {};
    const templates = cfg.templates || {};
    const fixtures = cfg.fixtures || {};
    let maxEnd = 0;
    for(const f of Object.values(fixtures)){
      const tpl = templates[f.template_id] || { channels: ['r','g','b'], pixel_count: 1 };
      const span = Math.max(1, (tpl.channels || []).length) * Math.max(1, tpl.pixel_count || 1);
      const end = (f.start_address || 1) + span - 1;
      if(end > maxEnd) maxEnd = end;
    }
    return Math.min(512, maxEnd + 1);
  }

  function fixtureLiveRgb(f, tpl, chValues){
    const chs = tpl.channels || [];
    let r = 0, g = 0, b = 0, w = 0, dim = 255, hasDim = false;
    for(let i = 0; i < chs.length; i++){
      const addr = (f.start_address || 1) + i;
      const v = chValues[String(addr)] || 0;
      const c = String(chs[i] || '').toLowerCase();
      if(c === 'r') r = v;
      else if(c === 'g') g = v;
      else if(c === 'b') b = v;
      else if(c === 'w') w = v;
      else if(c === 'dimmer'){ dim = v; hasDim = true; }
    }
    const scale = hasDim ? (dim / 255) : 1;
    const rr = Math.min(255, Math.round((r + w * 0.7) * scale));
    const gg = Math.min(255, Math.round((g + w * 0.7) * scale));
    const bb = Math.min(255, Math.round((b + w * 0.7) * scale));
    return `rgb(${rr},${gg},${bb})`;
  }

  function fixtureChannelLevel(f, tpl, chValues, target){
    const chs = tpl.channels || [];
    let best = 0;
    for(let i = 0; i < chs.length; i++){
      if(String(chs[i] || '').toLowerCase() === target){
        const v = chValues[String((f.start_address || 1) + i)] || 0;
        if(v > best) best = v;
      }
    }
    return best;
  }

  function fixtureTopBarHtml(fid, f, tpl, chValues){
    const attr = `data-dmx-bar-fix="${escHtml(fid)}"`;
    if(tpl.kind === 'color'){
      return `<div class="dmx-swatch-bar" ${attr}><div style="width:100%;height:100%;background:${fixtureLiveRgb(f, tpl, chValues)}"></div></div>`;
    }
    if(tpl.kind === 'smoke'){
      const pct = Math.round((fixtureChannelLevel(f, tpl, chValues, 'smoke') / 255) * 100);
      return `<div class="dmx-swatch-bar" ${attr} title="Smoke output: ${pct}%"><div style="width:${pct}%;height:100%;background:linear-gradient(90deg,#9333ea,#d8b4fe);transition:width .1s"></div></div>`;
    }
    if(tpl.kind === 'strobe'){
      const sVal = fixtureChannelLevel(f, tpl, chValues, 'strobe');
      const dVal = fixtureChannelLevel(f, tpl, chValues, 'dimmer');
      const pct = Math.round((Math.max(sVal, dVal) / 255) * 100);
      return `<div class="dmx-swatch-bar" ${attr} title="Strobe level: ${pct}%"><div style="width:${pct}%;height:100%;background:linear-gradient(90deg,#eab308,#fef08a);transition:width .1s"></div></div>`;
    }
    return `<div class="dmx-swatch-bar" ${attr}><div style="width:100%;height:100%;background:${KIND_COLORS[tpl.kind] || '#64748b'};opacity:.5"></div></div>`;
  }

  let lastDmxStructKey = '';
  let dmxCellCache = [];
  let dmxBarCache = [];

  function updateDmxLiveValues(fixtures, templates, chValues){
    for(const item of dmxCellCache){
      const v = chValues[item.chStr] || 0;
      if(v !== item.lastV){
        item.lastV = v;
        item.valEl.textContent = String(v);
        item.fillEl.style.height = Math.round((v / 255) * 100) + '%';
      }
    }
    for(const item of dmxBarCache){
      const f = fixtures[item.fid];
      if(!f) continue;
      const tpl = templates[f.template_id];
      if(!tpl) continue;
      if(tpl.kind === 'color'){
        const rgb = fixtureLiveRgb(f, tpl, chValues);
        if(rgb !== item.lastVal){
          item.lastVal = rgb;
          item.innerEl.style.background = rgb;
        }
      }else if(tpl.kind === 'smoke'){
        const pct = Math.round((fixtureChannelLevel(f, tpl, chValues, 'smoke') / 255) * 100);
        if(pct !== item.lastVal){
          item.lastVal = pct;
          item.innerEl.style.width = pct + '%';
          item.barEl.title = `Smoke output: ${pct}%`;
        }
      }else if(tpl.kind === 'strobe'){
        const sVal = fixtureChannelLevel(f, tpl, chValues, 'strobe');
        const dVal = fixtureChannelLevel(f, tpl, chValues, 'dimmer');
        const pct = Math.round((Math.max(sVal, dVal) / 255) * 100);
        if(pct !== item.lastVal){
          item.lastVal = pct;
          item.innerEl.style.width = pct + '%';
          item.barEl.title = `Strobe level: ${pct}%`;
        }
      }
    }
    const inspDot = $('#dmxFixturesList [data-dmx-insp-dot]');
    if(inspDot && selectedFixtureId && fixtures[selectedFixtureId]){
      const f = fixtures[selectedFixtureId];
      const tpl = templates[f.template_id];
      if(tpl && tpl.kind === 'color'){
        inspDot.style.background = fixtureLiveRgb(f, tpl, chValues);
      }
    }
    if(!isDraggingFader){
      document.querySelectorAll('#dmxFixturesList [data-dmx-ch-fader]').forEach(inp => {
        const v = String(chValues[inp.dataset.dmxChFader] || 0);
        if(inp.value !== v){
          inp.value = v;
          if(inp.nextElementSibling) inp.nextElementSibling.textContent = v;
        }
      });
    }
  }

  function nextAutoNameForTemplate(tid){
    const cfg = dmxState.dmx || {};
    const tpl = (cfg.templates || {})[tid];
    if(!tpl) return '';
    const base = String(tpl.name || tid).replace(/\s*\(.*\)$/, '').trim();
    const existing = Object.values(cfg.fixtures || {});
    let n = existing.filter(f => f.template_id === tid).length + 1;
    const used = new Set(existing.map(f => String(f.name || '').toLowerCase()));
    while(used.has(`${base} ${n}`.toLowerCase())) n++;
    return `${base} ${n}`;
  }

  function selectFixTemplate(tid, forceAutoName, overrideAddr){
    if($('#dmxFixTplSel')) $('#dmxFixTplSel').value = tid;
    if((forceAutoName || !($('#dmxFixName')?.value)) && $('#dmxFixName') && document.activeElement !== $('#dmxFixName')){
      $('#dmxFixName').value = nextAutoNameForTemplate(tid);
    }
    if(overrideAddr !== undefined && $('#dmxFixAddr')){
      $('#dmxFixAddr').value = String(overrideAddr);
    }else if(!($('#dmxFixId')?.value) && $('#dmxFixAddr') && document.activeElement !== $('#dmxFixAddr')){
      $('#dmxFixAddr').value = String(computeNextFreeAddress());
    }
    document.querySelectorAll('#dmxFixTplBoxes [data-pick-tpl]').forEach(el => {
      el.classList.toggle('is-selected', el.dataset.pickTpl === tid);
    });
  }

  function openAddFixDrawer(opts){
    const drawer = $('#dmxAddFixDrawer');
    if(!drawer) return;
    drawer.hidden = false;
    userClosedAddDrawer = false;
    const isEdit = Boolean(opts && opts.editId);
    editingFixtureId = isEdit ? opts.editId : '';
    if($('#dmxFixDrawerTitle')) $('#dmxFixDrawerTitle').textContent = isEdit ? `Edit "${opts.name}"` : 'Add DMX Device';
    if($('#dmxSaveFixBtn')) $('#dmxSaveFixBtn').textContent = isEdit ? 'Save Changes' : '+ Add Device';
    if(isEdit){
      $('#dmxFixId').value = opts.editId;
      $('#dmxFixName').value = opts.name || '';
      $('#dmxFixAddr').value = String(opts.start_address || 1);
      selectFixTemplate(opts.template_id, false, opts.start_address);
    }else{
      $('#dmxFixId').value = '';
      const tid = (opts && opts.template_id) || $('#dmxFixTplSel')?.value || Object.keys(dmxState.dmx?.templates || {})[0] || '';
      selectFixTemplate(tid, true, opts && opts.start_address);
    }
    renderDmxUI();
  }

  function closeAddFixDrawer(){
    const drawer = $('#dmxAddFixDrawer');
    if(drawer) drawer.hidden = true;
    userClosedAddDrawer = true;
    editingFixtureId = '';
    if($('#dmxFixId')) $('#dmxFixId').value = '';
    renderDmxUI();
  }

  function openTplDrawer(tid){
    const drawer = $('#dmxTplDrawer');
    if(!drawer) return;
    drawer.hidden = false;
    const t = tid ? (dmxState.dmx?.templates || {})[tid] : null;
    editingTemplateId = t ? tid : '';
    if(t){
      $('#dmxTplFormTitle').textContent = `Edit "${t.name}"`;
      $('#dmxTplId').value = tid;
      $('#dmxTplName').value = t.name;
      $('#dmxTplKind').value = t.kind || 'color';
      $('#dmxTplPixels').value = String(t.pixel_count || 1);
      tplSlots = [...(t.channels || ['r','g','b'])];
    }else{
      $('#dmxTplFormTitle').textContent = 'New Device Type';
      $('#dmxTplId').value = '';
      $('#dmxTplName').value = '';
      $('#dmxTplKind').value = 'color';
      $('#dmxTplPixels').value = '1';
      tplSlots = ['r', 'g', 'b'];
    }
    renderChannelSlots();
    renderDmxUI();
  }

  function closeTplDrawer(){
    const drawer = $('#dmxTplDrawer');
    if(drawer) drawer.hidden = true;
    editingTemplateId = '';
    renderDmxUI();
  }

  function renderChannelSlots(){
    const wrap = $('#dmxChSlots');
    if(!wrap) return;
    if(!tplSlots.length){
      wrap.innerHTML = '<span class="status" style="font-size:12px">Click + buttons above to build the channel map…</span>';
      return;
    }
    wrap.innerHTML = tplSlots.map((ch, idx) => {
      const col = chColor(ch);
      const isConst = ch.startsWith('const:');
      const constVal = isConst ? (parseInt(ch.split(':')[1], 10) || 0) : 0;
      const body = isConst
        ? `const:<input type="number" min="0" max="255" value="${constVal}" data-slot-const="${idx}" style="width:54px;padding:2px 4px;font-size:12px;margin-left:3px">`
        : escHtml(ch.toUpperCase());
      return `<div style="display:inline-flex;align-items:center;gap:5px;padding:5px 8px;border-radius:6px;background:rgba(255,255,255,0.06);border:1px solid ${col}88;font-size:12px;font-family:ui-monospace,monospace">
        <span style="opacity:.65;font-size:11px">+${idx+1}</span>
        <span style="color:${col};font-weight:700">${body}</span>
        ${idx > 0 ? `<button type="button" class="btn sm" data-slot-move="${idx}" data-dir="-1" style="padding:2px 7px;font-size:12px" title="Move left">←</button>` : ''}
        ${idx < tplSlots.length - 1 ? `<button type="button" class="btn sm" data-slot-move="${idx}" data-dir="1" style="padding:2px 7px;font-size:12px" title="Move right">→</button>` : ''}
        <button type="button" class="btn sm danger" data-slot-del="${idx}" style="padding:2px 7px;font-size:12px" title="Remove">×</button>
      </div>`;
    }).join('');
  }

  async function loadDmxState(quiet){
    if(!HOST) return;
    try{
      const res = await api('/dmx');
      if(res && res.data){
        dmxState = res.data;
        renderDmxUI();
      }
    }catch(e){
      if(!quiet) toast('DMX load failed: ' + e.message, true);
    }
  }
  window.loadDmxState = loadDmxState;

  async function syncAfterDmxMutation(){
    try{
      await Promise.all([
        typeof loadDevices === 'function' ? loadDevices() : Promise.resolve(),
        typeof loadVirtuals === 'function' ? loadVirtuals() : Promise.resolve(),
      ]);
      renderDmxVirtuals();
    }catch(_){}
  }

  function renderDmxUI(){
    const cfg = dmxState.dmx || {};
    const uni = dmxState.universe || {};
    const templates = cfg.templates || {};
    const fixtures = cfg.fixtures || {};
    const ports = dmxState.serial_ports || [];
    const overlaps = dmxState.overlaps || [];
    const chValues = uni.channels || {};

    // Topbar status pill & dot
    const badge = $('#dmxStatusBadge');
    const dot = $('#dmxStatusDot');
    if(badge){
      if(uni.error){
        badge.textContent = `Error: ${uni.error}`;
        if(dot) dot.style.background = '#ef4444';
      }else if(cfg.transport === 'sim'){
        badge.textContent = `Sim · ${cfg.refresh_rate || 40} Hz`;
        if(dot) dot.style.background = '#60a5fa';
      }else if(uni.connected){
        badge.textContent = `${cfg.transport} · ${cfg.com_port}`;
        if(dot) dot.style.background = '#22c55e';
      }else{
        badge.textContent = `Disconnected (${cfg.transport})`;
        if(dot) dot.style.background = '#f59e0b';
      }
    }

    // Keep selectedFixtureId valid before building structural signature
    const sortedFixtures = Object.entries(fixtures).sort((a,b) => (a[1].start_address||1) - (b[1].start_address||1));
    if(!sortedFixtures.length){
      selectedFixtureId = '';
    }else if(selectedFixtureId && !fixtures[selectedFixtureId]){
      selectedFixtureId = userCollapsedInspector ? '' : sortedFixtures[0][0];
    }else if(!selectedFixtureId && !userCollapsedInspector){
      selectedFixtureId = sortedFixtures[0][0];
    }

    // Fast path: if only live channel values changed (routine 600 ms poll),
    // update cell readouts, bar heights, and faders in-place with zero DOM rebuild.
    const structKey = JSON.stringify([
      cfg.transport || 'sim',
      cfg.com_port || '',
      cfg.refresh_rate || 40,
      ports,
      overlaps,
      templates,
      fixtures,
      selectedFixtureId,
      editingFixtureId,
      editingTemplateId,
      [...expandedFixtures].sort(),
    ]);
    if(structKey === lastDmxStructKey && (dmxCellCache.length || !sortedFixtures.length)){
      updateDmxLiveValues(fixtures, templates, chValues);
      return;
    }
    lastDmxStructKey = structKey;

    // Universe drawer inputs (do not clobber while user has Universe Settings open)
    const uniDrawerOpen = $('#dmxUniDrawer') && !$('#dmxUniDrawer').hidden;
    if(!uniDrawerOpen){
      if($('#dmxTransportSel')) $('#dmxTransportSel').value = cfg.transport || 'sim';
      if($('#dmxRateSlider')) $('#dmxRateSlider').value = cfg.refresh_rate || 40;
      if($('#dmxRateVal')) $('#dmxRateVal').textContent = `${cfg.refresh_rate || 40} Hz`;
      const portSel = $('#dmxPortSel');
      if(portSel){
        const cur = cfg.com_port || '';
        const opts = ['<option value="">— None —</option>'];
        let found = !cur;
        for(const p of ports){
          if(p.device === cur) found = true;
          opts.push(`<option value="${escHtml(p.device)}" ${p.device===cur?'selected':''}>${escHtml(p.device)} (${escHtml(p.description)})</option>`);
        }
        if(cur && !found){
          opts.push(`<option value="${escHtml(cur)}" selected>${escHtml(cur)} (saved)</option>`);
        }
        portSel.innerHTML = opts.join('');
      }
    }

    // Parent Device Type picker boxes inside Add Device drawer
    const tplBoxes = $('#dmxFixTplBoxes');
    const tplSel = $('#dmxFixTplSel');
    const tplIds = Object.keys(templates);
    let curTpl = tplSel?.value || '';
    if(!curTpl || !templates[curTpl]) curTpl = tplIds[0] || '';
    if(tplSel) tplSel.value = curTpl;
    if(tplBoxes){
      tplBoxes.innerHTML = Object.entries(templates).map(([tid, t]) => {
        const col = KIND_COLORS[t.kind] || KIND_COLORS.generic;
        const on = tid === curTpl;
        const chSummary = (t.channels || []).join(' · ');
        return `<button type="button" class="dmx-tpl-pick ${on?'is-selected':''}" data-pick-tpl="${escHtml(tid)}" style="border-left:3px solid ${col}">
          <div style="font-size:12px;font-weight:700;margin-bottom:2px">${escHtml(t.name)}</div>
          <div style="font-size:10px;opacity:.75;font-family:ui-monospace,monospace">${(t.channels||[]).length}ch · ${escHtml(chSummary)}</div>
        </button>`;
      }).join('');
    }

    // Auto-open Add Device drawer if 0 devices exist and user didn't dismiss it
    if(!sortedFixtures.length && !userClosedAddDrawer && $('#dmxAddFixDrawer')?.hidden){
      openAddFixDrawer();
    }

    // Channel ownership map
    const chOwner = {};
    let maxPatchedEnd = 0;
    for(const [fid, f] of sortedFixtures){
      const tpl = templates[f.template_id] || { name: f.template_id, kind: 'generic', channels: ['r','g','b'], pixel_count: 1 };
      const chs = tpl.channels || ['r','g','b'];
      const px = Math.max(1, tpl.pixel_count || 1);
      for(let z = 0; z < px; z++){
        for(let c = 0; c < chs.length; c++){
          const addr = (f.start_address || 1) + z * chs.length + c;
          if(addr >= 1 && addr <= 512){
            if(addr > maxPatchedEnd) maxPatchedEnd = addr;
            if(!chOwner[addr]) chOwner[addr] = [];
            chOwner[addr].push({ fid, name: f.name, role: chs[c], kind: tpl.kind || 'generic' });
          }
        }
      }
    }

    // Overlap warning
    const warn = $('#dmxOverlapWarn');
    if(warn){
      if(overlaps.length){
        warn.style.display = 'block';
        warn.textContent = '⚠ Address Overlap: ' + overlaps.map(o => `${o.a_name} & ${o.b_name} (Ch ${o.start}–${o.end})`).join('; ');
      }else{
        warn.style.display = 'none';
      }
    }

    // DMX Address Map (Device boxes + compacted free gap pills + dashed "+ Add Device" tile)
    const grid = $('#dmxMonitorGrid');
    if(grid){
      const blocks = [];
      const renderedFids = new Set();
      let ch = 1;
      while(ch <= maxPatchedEnd){
        const owners = chOwner[ch] || [];
        if(owners.length > 0){
          const primaryFid = owners[0].fid;
          renderedFids.add(primaryFid);
          const f = fixtures[primaryFid];
          const tpl = templates[f.template_id] || { name: f.template_id, kind: 'generic', channels: [], pixel_count: 1 };
          const startCh = ch;
          const subCells = [];
          let hasOverlap = false;
          while(ch <= maxPatchedEnd && (chOwner[ch] || []).some(o => o.fid === primaryFid)){
            const curOwners = chOwner[ch] || [];
            if(curOwners.length > 1) hasOverlap = true;
            const v = chValues[String(ch)] || 0;
            const pct = Math.round((v / 255) * 100);
            const first = curOwners[0];
            const col = hasOverlap && curOwners.length > 1 ? '#ef4444' : chColor(first.role);
            const roleTxt = curOwners.length > 1 ? 'OVLP' : first.role.slice(0,5);
            subCells.push(`<div class="dmx-ch-cell" data-dmx-ch="${ch}" style="border-color:${col}66">
              <div class="dmx-ch-cell-fill" style="height:${pct}%;background:${col}40"></div>
              <span class="dmx-ch-num">${ch}</span>
              <span class="dmx-ch-val">${v}</span>
              <span class="dmx-ch-role" style="color:${col}">${escHtml(roleTxt)}</span>
            </div>`);
            ch++;
          }
          const endCh = ch - 1;
          const isSel = primaryFid === selectedFixtureId;
          const isEd = primaryFid === editingFixtureId;
          const swatchHtml = fixtureTopBarHtml(primaryFid, f, tpl, chValues);
          blocks.push(`<div class="dmx-dev-box ${isSel?'is-selected':''} ${isEd?'is-editing':''} ${hasOverlap?'is-overlap':''}" data-dmx-select-fix="${escHtml(primaryFid)}">
            ${swatchHtml}
            <div class="dmx-dev-box-hdr">
              <span class="dmx-dev-box-name">${escHtml(f.name)}</span>
              ${isEd ? '<span class="dmx-edit-badge">Editing</span>' : `<span class="dmx-dev-box-addr">Ch ${startCh}${endCh>startCh?'–'+endCh:''}</span>`}
            </div>
            <div class="dmx-subboxes">${subCells.join('')}</div>
          </div>`);
        }else{
          const gapStart = ch;
          while(ch <= maxPatchedEnd && !(chOwner[ch] && chOwner[ch].length)) ch++;
          const gapEnd = ch - 1;
          const count = gapEnd - gapStart + 1;
          blocks.push(`<button type="button" class="dmx-gap-pill" data-dmx-gap-addr="${gapStart}" title="Click to add a device at Ch ${gapStart}">
            <strong>+${count} free</strong>
            <span>Ch ${gapStart}${gapEnd>gapStart?'–'+gapEnd:''}</span>
          </button>`);
        }
      }
      // Render any fixture completely shadowed by an overlapping earlier fixture
      for(const [fid, f] of sortedFixtures){
        if(renderedFids.has(fid)) continue;
        const tpl = templates[f.template_id] || { name: f.template_id, kind: 'generic', channels: ['r','g','b'], pixel_count: 1 };
        const chs = tpl.channels || ['r','g','b'];
        const px = Math.max(1, tpl.pixel_count || 1);
        const startCh = f.start_address || 1;
        const endCh = Math.min(512, startCh + chs.length * px - 1);
        const isSel = fid === selectedFixtureId;
        const isEd = fid === editingFixtureId;
        const swatchHtml = fixtureTopBarHtml(fid, f, tpl, chValues);
        const subCells = [];
        for(let c = startCh; c <= endCh; c++){
          const v = chValues[String(c)] || 0;
          const pct = Math.round((v / 255) * 100);
          subCells.push(`<div class="dmx-ch-cell" data-dmx-ch="${c}" style="border-color:#ef444466">
            <div class="dmx-ch-cell-fill" style="height:${pct}%;background:#ef444440"></div>
            <span class="dmx-ch-num">${c}</span>
            <span class="dmx-ch-val">${v}</span>
            <span class="dmx-ch-role" style="color:#ef4444">OVLP</span>
          </div>`);
        }
        blocks.push(`<div class="dmx-dev-box is-overlap ${isSel?'is-selected':''} ${isEd?'is-editing':''}" data-dmx-select-fix="${escHtml(fid)}">
          ${swatchHtml}
          <div class="dmx-dev-box-hdr">
            <span class="dmx-dev-box-name">${escHtml(f.name)}</span>
            ${isEd ? '<span class="dmx-edit-badge">Editing</span>' : `<span class="dmx-dev-box-addr">Ch ${startCh}${endCh>startCh?'–'+endCh:''}</span>`}
          </div>
          <div class="dmx-subboxes">${subCells.join('')}</div>
        </div>`);
      }
      const nextFree = computeNextFreeAddress();
      blocks.push(`<button type="button" class="dmx-add-tile" data-dmx-add-at="${nextFree}" title="Patch a new DMX device starting at Ch ${nextFree}">
        <span style="font-size:15px;line-height:1">+ Add Device</span>
        <span style="font-size:10px;opacity:.75;font-family:ui-monospace,monospace">Next: Ch ${nextFree}</span>
      </button>`);
      grid.innerHTML = blocks.join('');
      dmxCellCache = [];
      grid.querySelectorAll('[data-dmx-ch]').forEach(el => {
        const chStr = el.dataset.dmxCh;
        const valEl = el.querySelector('.dmx-ch-val');
        const fillEl = el.querySelector('.dmx-ch-cell-fill');
        if(chStr && valEl && fillEl){
          dmxCellCache.push({ chStr, valEl, fillEl, lastV: chValues[chStr] || 0 });
        }
      });
      dmxBarCache = [];
      grid.querySelectorAll('[data-dmx-bar-fix]').forEach(barEl => {
        const fid = barEl.dataset.dmxBarFix;
        const innerEl = barEl.firstElementChild;
        if(fid && innerEl){
          dmxBarCache.push({ fid, barEl, innerEl, lastVal: null });
        }
      });
    }

    // Single Selected Device Inspector (right below the Address Map)
    const fixList = $('#dmxFixturesList');
    if(fixList){
      if(!selectedFixtureId || !fixtures[selectedFixtureId]){
        fixList.innerHTML = '';
      }else{
        const fid = selectedFixtureId;
        const f = fixtures[fid];
        const tpl = templates[f.template_id] || { name: f.template_id, kind: 'generic', channels: [], pixel_count: 1 };
        const chs = tpl.channels || [];
        const span = Math.max(1, chs.length) * Math.max(1, tpl.pixel_count || 1);
        const endAddr = Math.min(512, (f.start_address || 1) + span - 1);
        const col = KIND_COLORS[tpl.kind] || KIND_COLORS.generic;
        const isOpen = expandedFixtures.has(fid);
        const swatchDot = tpl.kind === 'color'
          ? `<span class="dmx-swatch-dot" data-dmx-insp-dot style="background:${fixtureLiveRgb(f, tpl, chValues)}"></span>`
          : '';
        const testBtn = (tpl.kind === 'smoke' || tpl.kind === 'strobe')
          ? `<button class="btn sm" data-dmx-hold="${escHtml(fid)}" data-dmx-ch="${escHtml(tpl.kind)}" style="padding:5px 12px;font-size:12px">Hold ${escHtml(tpl.kind)}</button>`
          : '';
        const devBadge = f.device_id
          ? `<span class="tag" style="font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(99,102,241,0.14);border:1px solid rgba(99,102,241,0.4);color:#c7d2fe">Virtual: ${escHtml(f.device_id)}</span>`
          : '';
        let fadersHtml = '';
        if(isOpen && chs.length){
          const rows = [];
          const px = Math.max(1, tpl.pixel_count || 1);
          for(let z = 0; z < px; z++){
            for(let c = 0; c < chs.length; c++){
              const addr = (f.start_address || 1) + z * chs.length + c;
              const curV = chValues[String(addr)] || 0;
              const lbl = px > 1 ? `Z${z+1} ${chs[c]}` : chs[c];
              const cc = chColor(chs[c]);
              rows.push(`<div class="dmx-fader-row">
                <span style="width:46px;opacity:.65">Ch ${addr}</span>
                <span style="width:72px;color:${cc};font-weight:700;text-transform:uppercase">${escHtml(lbl)}</span>
                <input type="range" min="0" max="255" value="${curV}" data-dmx-ch-fader="${addr}" style="flex:1;accent-color:${cc}">
                <span style="width:32px;text-align:right;font-weight:700">${curV}</span>
              </div>`);
            }
          }
          fadersHtml = `<div class="dmx-faders">${rows.join('')}</div>`;
        }
        const isEdFix = fid === editingFixtureId;
        fixList.innerHTML = `<div class="dmx-inspector ${isEdFix?'is-editing':''}" style="border-left-color:${isEdFix?'#f59e0b':col}">
          <div class="dmx-inspector-hdr">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              ${swatchDot}
              <strong style="font-size:16px;color:#ffffff">${escHtml(f.name)}</strong>
              ${isEdFix ? '<span class="dmx-edit-badge">Editing</span>' : ''}
              <span class="status" style="font-size:12px">${escHtml(tpl.name)}</span>
              ${devBadge}
            </div>
            <div class="dmx-addr-stepper">
              <button class="btn sm" data-dmx-swap="${escHtml(fid)}" data-dir="-1" title="Move before previous device">⇤</button>
              <button class="btn sm" data-dmx-nudge="${escHtml(fid)}" data-delta="-1" title="Address -1">−</button>
              <span class="dmx-addr-readout">Ch ${f.start_address}${endAddr>f.start_address?'–'+endAddr:''}</span>
              <button class="btn sm" data-dmx-nudge="${escHtml(fid)}" data-delta="1" title="Address +1">+</button>
              <button class="btn sm" data-dmx-swap="${escHtml(fid)}" data-dir="1" title="Move after next device">⇥</button>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;align-items:center">
            ${testBtn}
            <button class="btn sm ${isOpen?'on':''}" data-dmx-toggle-faders="${escHtml(fid)}" style="padding:5px 12px;font-size:12px">Faders</button>
            <button class="btn sm" data-dmx-edit-fix="${escHtml(fid)}" style="padding:5px 12px;font-size:12px">Edit</button>
            <button class="btn sm danger" data-dmx-del-fix="${escHtml(fid)}" style="padding:5px 12px;font-size:12px">Delete</button>
          </div>
          ${fadersHtml}
        </div>`;
      }
    }

    // Device Types subtab cards
    const tplList = $('#dmxTemplatesList');
    if(tplList){
      tplList.innerHTML = Object.entries(templates).map(([tid, t]) => {
        const chs = (t.channels || []).map((c, i) =>
          `<span class="dmx-ch-pill" style="border-color:${chColor(c)}88;color:${chColor(c)}">${i+1}:${escHtml(c)}</span>`
        ).join(' ');
        const col = KIND_COLORS[t.kind] || KIND_COLORS.generic;
        const isEdTpl = tid === editingTemplateId;
        return `<div class="dmx-tpl-card ${isEdTpl?'is-editing':''}" data-dmx-edit-tpl="${escHtml(tid)}" style="cursor:pointer;border-left-color:${isEdTpl?'#f59e0b':col}" title="Click to edit ${escHtml(t.name)}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <div style="display:flex;align-items:center;gap:6px;min-width:0">
              <strong style="font-size:14px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(t.name)}</strong>
              ${isEdTpl ? '<span class="dmx-edit-badge">Editing</span>' : ''}
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0;align-items:center">
              <button class="btn sm" data-dmx-clone-tpl="${escHtml(tid)}" style="padding:4px 10px;font-size:12px;white-space:nowrap">Use →</button>
              <button class="btn sm danger" data-dmx-del-tpl="${escHtml(tid)}" style="padding:4px 10px;font-size:12px;white-space:nowrap">×</button>
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center">${chs}${t.pixel_count > 1 ? `<span class="status" style="font-size:11px;margin-left:4px">×${t.pixel_count} zones</span>` : ''}</div>
        </div>`;
      }).join('') || '<div class="status">No device types yet.</div>';
    }
  }

  // Drawer toggles
  $('#dmxToggleUniverseBtn')?.addEventListener('click', () => {
    const d = $('#dmxUniverseDrawer');
    if(d) d.hidden = !d.hidden;
  });
  $('#dmxCloseUniverseBtn')?.addEventListener('click', () => {
    const d = $('#dmxUniverseDrawer');
    if(d) d.hidden = true;
  });
  $('#dmxOpenAddFixBtn')?.addEventListener('click', () => openAddFixDrawer());
  $('#dmxPushModeBtn')?.addEventListener('click', () => {
    dmxPushMode = !dmxPushMode;
    const b = $('#dmxPushModeBtn');
    if(b){
      b.classList.toggle('on', dmxPushMode);
      b.textContent = dmxPushMode ? 'Mode: Push' : 'Mode: Overlap';
    }
  });
  $('#dmxCloseAddFixBtn')?.addEventListener('click', closeAddFixDrawer);
  $('#dmxResetFixBtn')?.addEventListener('click', closeAddFixDrawer);
  $('#dmxOpenAddTplBtn')?.addEventListener('click', () => openTplDrawer(null));
  $('#dmxCloseTplBtn')?.addEventListener('click', closeTplDrawer);
  $('#dmxResetTplBtn')?.addEventListener('click', closeTplDrawer);

  // Channel-slot builder events
  $('#dmxChPalette')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-add-ch]');
    if(!btn) return;
    tplSlots.push(btn.dataset.addCh);
    renderChannelSlots();
  });
  $('#dmxChSlots')?.addEventListener('click', e => {
    const del = e.target.closest('[data-slot-del]');
    if(del){
      tplSlots.splice(Number(del.dataset.slotDel), 1);
      renderChannelSlots();
      return;
    }
    const mv = e.target.closest('[data-slot-move]');
    if(mv){
      const idx = Number(mv.dataset.slotMove);
      const dir = Number(mv.dataset.dir);
      const next = idx + dir;
      if(next >= 0 && next < tplSlots.length){
        const tmp = tplSlots[idx];
        tplSlots[idx] = tplSlots[next];
        tplSlots[next] = tmp;
        renderChannelSlots();
      }
    }
  });
  $('#dmxChSlots')?.addEventListener('input', e => {
    const inp = e.target.closest('[data-slot-const]');
    if(!inp) return;
    const idx = Number(inp.dataset.slotConst);
    const val = Math.max(0, Math.min(255, parseInt(inp.value, 10) || 0));
    tplSlots[idx] = `const:${val}`;
  });

  // Universe settings
  $('#dmxRateSlider')?.addEventListener('input', e => {
    if($('#dmxRateVal')) $('#dmxRateVal').textContent = `${e.target.value} Hz`;
  });
  $('#dmxRefreshBtn')?.addEventListener('click', () => loadDmxState(false));
  $('#dmxBlackoutBtn')?.addEventListener('click', async () => {
    try{
      await api('/dmx', { method:'POST', body:JSON.stringify({ action:'trigger', blackout:true }) });
      await loadDmxState(true);
      toast('DMX blackout sent');
    }catch(e){ toast('DMX blackout failed: ' + e.message, true); }
  });
  $('#dmxSaveUniverseBtn')?.addEventListener('click', async () => {
    try{
      await api('/dmx', {
        method: 'PUT',
        body: JSON.stringify({
          transport: $('#dmxTransportSel').value,
          com_port: $('#dmxPortSel').value,
          refresh_rate: Number($('#dmxRateSlider').value),
        }),
      });
      await loadDmxState(true);
      toast('DMX universe settings applied');
    }catch(e){ toast('DMX update failed: ' + e.message, true); }
  });

  // Save Device Type
  $('#dmxSaveTplBtn')?.addEventListener('click', async () => {
    const name = ($('#dmxTplName')?.value || '').trim();
    if(!name || !tplSlots.length){ toast('Enter a Device Type name and at least one channel', true); return; }
    try{
      await api('/dmx', {
        method: 'POST',
        body: JSON.stringify({
          action: 'save_template',
          id: ($('#dmxTplId')?.value || '').trim() || undefined,
          name,
          kind: $('#dmxTplKind').value,
          channels: tplSlots,
          pixel_count: Number($('#dmxTplPixels').value) || 1,
        }),
      });
      closeTplDrawer();
      await loadDmxState(true);
      toast('Device Type saved');
    }catch(e){ toast('Save failed: ' + e.message, true); }
  });

  // Add / Save Patched Device
  $('#dmxSaveFixBtn')?.addEventListener('click', async () => {
    const template_id = $('#dmxFixTplSel')?.value || '';
    const tpl = (dmxState.dmx?.templates || {})[template_id];
    let name = ($('#dmxFixName')?.value || '').trim();
    if(!name && tpl) name = nextAutoNameForTemplate(template_id);
    const start_address = Number($('#dmxFixAddr')?.value) || computeNextFreeAddress();
    if(!name || !template_id){ toast('Choose a Device Type and name', true); return; }
    const wasEdit = Boolean(($('#dmxFixId')?.value || '').trim());
    try{
      const res = await api('/dmx', {
        method: 'POST',
        body: JSON.stringify({
          action: 'save_fixture',
          id: ($('#dmxFixId')?.value || '').trim() || undefined,
          name,
          template_id,
          start_address,
          create_device: true,
        }),
      });
      if(res && res.data && res.data.fixture_id){
        selectedFixtureId = res.data.fixture_id;
        userCollapsedInspector = false;
      }
      await loadDmxState(true);
      if(wasEdit){
        closeAddFixDrawer();
      }else{
        // Keep drawer open & ready for rapid adding of the next device
        $('#dmxFixId').value = '';
        $('#dmxFixName').value = '';
        selectFixTemplate(template_id, true);
      }
      syncAfterDmxMutation();
      toast(wasEdit ? 'Device updated' : 'DMX device patched');
    }catch(e){ toast('Patch failed: ' + e.message, true); }
  });

  // Delegated actions on DMX pane
  $('#pane-dmx')?.addEventListener('click', async e => {
    const pickTpl = e.target.closest('[data-pick-tpl]');
    if(pickTpl){
      selectFixTemplate(pickTpl.dataset.pickTpl, !($('#dmxFixId')?.value));
      return;
    }
    const gapBtn = e.target.closest('[data-dmx-gap-addr]');
    if(gapBtn){
      openAddFixDrawer({ start_address: Number(gapBtn.dataset.dmxGapAddr) });
      return;
    }
    const addTile = e.target.closest('[data-dmx-add-at]');
    if(addTile){
      openAddFixDrawer({ start_address: Number(addTile.dataset.dmxAddAt) });
      return;
    }
    const cloneTpl = e.target.closest('[data-dmx-clone-tpl]');
    if(cloneTpl){
      setDmxSubTab('devices');
      openAddFixDrawer({ template_id: cloneTpl.dataset.dmxCloneTpl });
      return;
    }
    const delTpl = e.target.closest('[data-dmx-del-tpl]');
    if(delTpl){
      const tid = delTpl.dataset.dmxDelTpl;
      const t = (dmxState.dmx?.templates || {})[tid];
      if(!(await uiConfirm(`Delete Device Type "${t ? t.name : tid}"?`, { title: 'Delete Device Type', okText: 'Delete', danger: true }))) return;
      try{
        await api('/dmx', { method:'POST', body:JSON.stringify({ action:'delete_template', id:tid }) });
        await loadDmxState(true);
        toast('Device Type deleted');
      }catch(err){ toast('Delete failed: ' + err.message, true); }
      return;
    }
    const editTpl = e.target.closest('[data-dmx-edit-tpl]');
    if(editTpl){
      const tid = editTpl.dataset.dmxEditTpl;
      if(editingTemplateId === tid && !$('#dmxTplDrawer')?.hidden){
        closeTplDrawer();
      }else{
        openTplDrawer(tid);
      }
      return;
    }
    const swapBtn = e.target.closest('[data-dmx-swap]');
    if(swapBtn){
      const fid = swapBtn.dataset.dmxSwap;
      const dir = Number(swapBtn.dataset.dir);
      const templates = dmxState.dmx?.templates || {};
      const fixtures = dmxState.dmx?.fixtures || {};
      const sorted = Object.entries(fixtures).sort((a,b) => (a[1].start_address||1) - (b[1].start_address||1));
      const idx = sorted.findIndex(([id]) => id === fid);
      const otherIdx = idx + dir;
      if(idx >= 0 && otherIdx >= 0 && otherIdx < sorted.length){
        const spanOf = (f) => {
          const t = templates[f.template_id] || { channels: ['r','g','b'], pixel_count: 1 };
          return Math.max(1, (t.channels || []).length) * Math.max(1, t.pixel_count || 1);
        };
        const [firstId, firstF] = dir < 0 ? sorted[otherIdx] : sorted[idx];
        const [secondId, secondF] = dir < 0 ? sorted[idx] : sorted[otherIdx];
        const baseAddr = firstF.start_address || 1;
        const newSecondAddr = baseAddr;
        const newFirstAddr = Math.min(512, baseAddr + spanOf(secondF));
        try{
          await api('/dmx', { method:'POST', body:JSON.stringify({ action:'save_fixture', id:secondId, name:secondF.name, template_id:secondF.template_id, start_address:newSecondAddr, create_device:false }) });
          await api('/dmx', { method:'POST', body:JSON.stringify({ action:'save_fixture', id:firstId, name:firstF.name, template_id:firstF.template_id, start_address:newFirstAddr, create_device:false }) });
          await loadDmxState(true);
        }catch(err){ toast('Move failed: ' + err.message, true); }
      }
      return;
    }
    const nudge = e.target.closest('[data-dmx-nudge]');
    if(nudge){
      const fid = nudge.dataset.dmxNudge;
      const delta = Number(nudge.dataset.delta);
      const templates = dmxState.dmx?.templates || {};
      const fixtures = dmxState.dmx?.fixtures || {};
      const f = fixtures[fid];
      if(f){
        const spanOf = (fx) => {
          const t = templates[fx.template_id] || { channels: ['r','g','b'], pixel_count: 1 };
          return Math.max(1, (t.channels || []).length) * Math.max(1, t.pixel_count || 1);
        };
        const fSpan = spanOf(f);
        const maxStartFor = (span) => Math.max(1, 512 - span + 1);
        const nextAddr = Math.max(1, Math.min(maxStartFor(fSpan), (f.start_address || 1) + delta));
        const updates = [{ id: fid, f, start_address: nextAddr }];

        if(dmxPushMode && nextAddr !== (f.start_address || 1)){
          // Build working list of all fixtures sorted by start_address
          const items = Object.entries(fixtures).map(([id, fx]) => ({
            id,
            f: fx,
            start: id === fid ? nextAddr : (fx.start_address || 1),
            span: spanOf(fx),
          })).sort((a,b) => a.start - b.start || (a.id === fid ? -1 : 1));

          if(delta > 0){
            // Cascade push right within 512-channel universe bounds
            for(let i = 0; i < items.length - 1; i++){
              const curEnd = items[i].start + items[i].span - 1;
              if(items[i+1].start <= curEnd){
                items[i+1].start = Math.min(maxStartFor(items[i+1].span), curEnd + 1);
              }
            }
            // If tail hit 512 wall, pull backwards so nothing overlaps
            for(let i = items.length - 2; i >= 0; i--){
              const maxAllowed = items[i+1].start - items[i].span;
              if(items[i].start > maxAllowed){
                items[i].start = Math.max(1, maxAllowed);
              }
            }
          }else{
            // Cascade push left for any colliding devices before the nudged device
            const movedIdx = items.findIndex(it => it.id === fid);
            for(let i = movedIdx; i > 0; i--){
              const prevEnd = items[i-1].start + items[i-1].span - 1;
              if(prevEnd >= items[i].start){
                items[i-1].start = Math.max(1, items[i].start - items[i-1].span);
              }
            }
            // Enforce no overlap at Ch 1 wall by pushing forward from index 0
            for(let i = 0; i < movedIdx; i++){
              const curEnd = items[i].start + items[i].span - 1;
              if(items[i+1].start <= curEnd){
                items[i+1].start = Math.min(maxStartFor(items[i+1].span), curEnd + 1);
              }
            }
            // Pull devices further down (higher channels) toward the beginning to close gaps
            for(let i = movedIdx + 1; i < items.length; i++){
              const prevEnd = items[i-1].start + items[i-1].span - 1;
              items[i].start = Math.max(prevEnd + 1, items[i].start + delta);
            }
          }
          updates.length = 0;
          for(const it of items){
            if(it.start !== (it.f.start_address || 1)){
              updates.push({ id: it.id, f: it.f, start_address: it.start });
            }
          }
        }

        try{
          for(const u of updates){
            await api('/dmx', { method:'POST', body:JSON.stringify({ action:'save_fixture', id:u.id, name:u.f.name, template_id:u.f.template_id, start_address:u.start_address, create_device:false }) });
          }
          await loadDmxState(true);
        }catch(err){ toast('Address update failed: ' + err.message, true); }
      }
      return;
    }
    const togFad = e.target.closest('[data-dmx-toggle-faders]');
    if(togFad){
      const fid = togFad.dataset.dmxToggleFaders;
      if(expandedFixtures.has(fid)) expandedFixtures.delete(fid);
      else expandedFixtures.add(fid);
      renderDmxUI();
      return;
    }
    const editFix = e.target.closest('[data-dmx-edit-fix]');
    if(editFix){
      const fid = editFix.dataset.dmxEditFix;
      const f = (dmxState.dmx?.fixtures || {})[fid];
      if(f){
        openAddFixDrawer({ editId: fid, name: f.name, template_id: f.template_id, start_address: f.start_address });
      }
      return;
    }
    const delFix = e.target.closest('[data-dmx-del-fix]');
    if(delFix){
      const fid = delFix.dataset.dmxDelFix;
      const f = (dmxState.dmx?.fixtures || {})[fid];
      if(!(await uiConfirm(`Delete DMX device "${f ? f.name : fid}"?`, { title: 'Delete DMX Device', okText: 'Delete', danger: true }))) return;
      try{
        await api('/dmx', { method:'POST', body:JSON.stringify({ action:'delete_fixture', id:fid, delete_device:true }) });
        expandedFixtures.delete(fid);
        if(selectedFixtureId === fid) selectedFixtureId = '';
        await loadDmxState(true);
        syncAfterDmxMutation();
        toast('Device deleted');
      }catch(err){ toast('Delete failed: ' + err.message, true); }
      return;
    }
    const selFix = e.target.closest('[data-dmx-select-fix]');
    if(selFix){
      const clickedId = selFix.dataset.dmxSelectFix;
      if(selectedFixtureId === clickedId){
        selectedFixtureId = '';
        userCollapsedInspector = true;
        if(editingFixtureId === clickedId) closeAddFixDrawer();
      }else{
        selectedFixtureId = clickedId;
        userCollapsedInspector = false;
      }
      renderDmxUI();
    }
  });

  // Inline per-device faders (throttled + pause polling while dragging)
  $('#pane-dmx')?.addEventListener('pointerdown', e => {
    if(e.target.closest('[data-dmx-ch-fader]')) isDraggingFader = true;
  });
  $('#pane-dmx')?.addEventListener('input', e => {
    const fad = e.target.closest('[data-dmx-ch-fader]');
    if(!fad) return;
    const ch = Number(fad.dataset.dmxChFader);
    const val = Number(fad.value);
    if(fad.nextElementSibling) fad.nextElementSibling.textContent = String(val);
    if(!faderSendTimers[ch]){
      faderSendTimers[ch] = setTimeout(async () => {
        delete faderSendTimers[ch];
        const curEl = document.querySelector(`[data-dmx-ch-fader="${ch}"]`);
        const latestVal = curEl ? Number(curEl.value) : val;
        try{
          await api('/dmx', { method:'POST', body:JSON.stringify({ action:'trigger', address:ch, value:latestVal }) });
        }catch(_){}
      }, 35);
    }
  });

  // Momentary Hold-to-Test for Smoke/Strobe
  const sendHold = async (btn, val) => {
    const fid = btn.dataset.dmxHold;
    const chType = btn.dataset.dmxCh;
    btn.classList.toggle('on', val > 0);
    try{
      await api('/dmx', { method:'POST', body:JSON.stringify({ action:'trigger', fixture_id:fid, channel_type:chType, value:val }) });
      await loadDmxState(true);
    }catch(_){}
  };
  $('#pane-dmx')?.addEventListener('pointerdown', e => {
    const btn = e.target.closest('[data-dmx-hold]');
    if(btn) sendHold(btn, 255);
  });
  let manualSmokeHeld = false;
  let manualStrobeHeld = false;
  const releaseHolds = async () => {
    if(isDraggingFader){
      isDraggingFader = false;
      const pendingFlushes = [];
      for(const [chStr, t] of Object.entries(faderSendTimers)){
        clearTimeout(t);
        delete faderSendTimers[chStr];
        const ch = Number(chStr);
        const curEl = document.querySelector(`[data-dmx-ch-fader="${ch}"]`);
        if(curEl){
          pendingFlushes.push(
            api('/dmx', { method:'POST', body:JSON.stringify({ action:'trigger', address:ch, value:Number(curEl.value) }) }).catch(()=>{})
          );
        }
      }
      if(pendingFlushes.length) await Promise.all(pendingFlushes);
      loadDmxState(true);
    }
    document.querySelectorAll('#pane-dmx [data-dmx-hold].on').forEach(btn => sendHold(btn, 0));
    if(manualSmokeHeld){
      manualSmokeHeld = false;
      triggerDmxKind('smoke', 0, '#dmxTopSmokeBtn');
    }
    if(manualStrobeHeld){
      manualStrobeHeld = false;
      triggerDmxKind('strobe', 0, '#dmxTopStrobeBtn');
    }
  };
  window.addEventListener('pointerup', releaseHolds);
  window.addEventListener('pointercancel', releaseHolds);
  window.addEventListener('blur', releaseHolds);

  // Live Settings (Smoke Auto-Puff & DMX Strobe) — synced with config.json via /api/live_settings
  const LIVE_SETTINGS_KEY = 'ledfx_live_dmx_settings';
  let liveSettings = { smokeInterval: 90, smokeDuration: 3, smokePower: 100, strobeDmx: true, strobeTubes: false, strobeRate: 220, strobeDimmer: 100 };
  try{
    const saved = JSON.parse(localStorage.getItem(LIVE_SETTINGS_KEY) || 'null');
    if(saved && typeof saved === 'object'){
      if(saved.strobeTarget === 'both' && saved.strobeTubes === undefined) saved.strobeTubes = true;
      delete saved.strobeTarget;
      liveSettings = Object.assign(liveSettings, saved);
    }
  }catch(_){}
  function saveLiveSettings(skipServer){
    try{ localStorage.setItem(LIVE_SETTINGS_KEY, JSON.stringify(liveSettings)); }catch(_){}
    if(!skipServer && typeof window.queueSaveLiveSettings === 'function'){
      window.queueSaveLiveSettings({
        smokeInterval: liveSettings.smokeInterval,
        smokeDuration: liveSettings.smokeDuration,
        smokePower: liveSettings.smokePower,
        strobeDmx: liveSettings.strobeDmx !== false,
        strobeTubes: !!liveSettings.strobeTubes,
        strobeRate: liveSettings.strobeRate,
        strobeDimmer: liveSettings.strobeDimmer,
      });
    }
  }
  window.getLiveDmxSettings = () => ({
    smokeInterval: liveSettings.smokeInterval,
    smokeDuration: liveSettings.smokeDuration,
    smokePower: liveSettings.smokePower,
    strobeDmx: liveSettings.strobeDmx !== false,
    strobeTubes: !!liveSettings.strobeTubes,
    strobeRate: liveSettings.strobeRate,
    strobeDimmer: liveSettings.strobeDimmer,
  });
  window.applyLiveDmxSettings = s => {
    if(!s || typeof s !== 'object') return;
    if(s.smokeInterval !== undefined) liveSettings.smokeInterval = Number(s.smokeInterval);
    if(s.smokeDuration !== undefined) liveSettings.smokeDuration = Number(s.smokeDuration);
    if(s.smokePower !== undefined) liveSettings.smokePower = Number(s.smokePower);
    if(s.strobeDmx !== undefined) liveSettings.strobeDmx = !!s.strobeDmx;
    if(s.strobeTubes !== undefined) liveSettings.strobeTubes = !!s.strobeTubes;
    if(s.strobeRate !== undefined) liveSettings.strobeRate = Number(s.strobeRate);
    if(s.strobeDimmer !== undefined) liveSettings.strobeDimmer = Number(s.strobeDimmer);
    saveLiveSettings(true);
    syncLiveSettingsUI();
  };
  function syncLiveSettingsUI(){
    if($('#liveSmokeInterval')) $('#liveSmokeInterval').value = String(liveSettings.smokeInterval);
    if($('#liveSmokeIntervalVal')) $('#liveSmokeIntervalVal').textContent = `${liveSettings.smokeInterval}s`;
    if($('#liveSmokeDuration')) $('#liveSmokeDuration').value = String(liveSettings.smokeDuration);
    if($('#liveSmokeDurationVal')) $('#liveSmokeDurationVal').textContent = `${Number(liveSettings.smokeDuration).toFixed(1)}s`;
    if($('#liveSmokePower')) $('#liveSmokePower').value = String(liveSettings.smokePower);
    if($('#liveSmokePowerVal')) $('#liveSmokePowerVal').textContent = `${liveSettings.smokePower}%`;
    $('#liveStrobeTgtDmx')?.classList.toggle('on', liveSettings.strobeDmx !== false);
    $('#liveStrobeTgtTubes')?.classList.toggle('on', !!liveSettings.strobeTubes);
    if($('#liveStrobeRate')) $('#liveStrobeRate').value = String(liveSettings.strobeRate);
    if($('#liveStrobeRateVal')) $('#liveStrobeRateVal').textContent = String(liveSettings.strobeRate);
    if($('#liveStrobeDimmer')) $('#liveStrobeDimmer').value = String(liveSettings.strobeDimmer);
    if($('#liveStrobeDimmerVal')) $('#liveStrobeDimmerVal').textContent = `${liveSettings.strobeDimmer}%`;
  }
  $('#liveSmokeInterval')?.addEventListener('input', e => { liveSettings.smokeInterval = Number(e.target.value); syncLiveSettingsUI(); saveLiveSettings(); });
  $('#liveSmokeDuration')?.addEventListener('input', e => { liveSettings.smokeDuration = Number(e.target.value); syncLiveSettingsUI(); saveLiveSettings(); });
  $('#liveSmokePower')?.addEventListener('input', e => { liveSettings.smokePower = Number(e.target.value); syncLiveSettingsUI(); saveLiveSettings(); });
  $('#liveStrobeTgtDmx')?.addEventListener('click', () => { liveSettings.strobeDmx = !(liveSettings.strobeDmx !== false); syncLiveSettingsUI(); saveLiveSettings(); });
  $('#liveStrobeTgtTubes')?.addEventListener('click', () => { liveSettings.strobeTubes = !liveSettings.strobeTubes; syncLiveSettingsUI(); saveLiveSettings(); });
  $('#liveStrobeRate')?.addEventListener('input', e => { liveSettings.strobeRate = Number(e.target.value); syncLiveSettingsUI(); saveLiveSettings(); });
  $('#liveStrobeDimmer')?.addEventListener('input', e => { liveSettings.strobeDimmer = Number(e.target.value); syncLiveSettingsUI(); saveLiveSettings(); });
  syncLiveSettingsUI();

  // Top-bar DMX Smoke, Auto-Puff & DMX Strobe controls
  async function triggerDmxKind(kind, val, btnSel){
    const btn = btnSel ? $(btnSel) : null;
    if(btn) btn.classList.toggle('on', val > 0);
    if(kind === 'strobe' && liveSettings.strobeTubes){
      const preferMaster = (typeof activeDeckId === 'undefined' || !activeDeckId) || $('#hits')?.hidden;
      const pad = (preferMaster ? document.querySelector('#masterHitsBar .hit-btn[data-hit-id="strobe"]') : null)
        || document.querySelector('#hits .hit-strobe')
        || document.querySelector('#masterHitsBar .hit-btn[data-hit-id="strobe"]');
      if(pad){
        pad.dispatchEvent(new PointerEvent(val > 0 ? 'pointerdown' : 'pointerup', { bubbles: true }));
      }
    }
    if(kind === 'strobe' && liveSettings.strobeDmx === false) return;
    const payload = { action:'trigger', kind, value:val };
    if(kind === 'strobe'){
      payload.dimmer = val > 0 ? Math.round((Math.max(0, Math.min(100, Number(liveSettings.strobeDimmer) || 100)) / 100) * 255) : 0;
    }
    try{
      await api('/dmx', { method:'POST', body:JSON.stringify(payload) });
    }catch(_){}
  }
  window.dmxFireStrobe = (active) => triggerDmxKind('strobe', active ? liveSettings.strobeRate : 0, '#dmxTopStrobeBtn');

  let _smokeHits = [];
  $('#dmxTopSmokeBtn')?.addEventListener('pointerdown', e => {
    if(e.target?.closest('#dmxAutoPuffBtn')) return;
    manualSmokeHeld = true;
    const now = Date.now();
    _smokeHits = _smokeHits.filter(t => now - t < 15000);
    _smokeHits.push(now);
    if(_smokeHits.length === 5){
      _smokeHits = [];
      (window.eggToast || toast)('Careful, the smoke detector is watching 👀');
    }
    const val = Math.round((liveSettings.smokePower / 100) * 255);
    if(window._raveStats) window._raveStats.smoke++;
    triggerDmxKind('smoke', val, '#dmxTopSmokeBtn');
  });
  $('#dmxTopStrobeBtn')?.addEventListener('pointerdown', () => {
    manualStrobeHeld = true;
    if(window._raveStats) window._raveStats.strobes++;
    triggerDmxKind('strobe', liveSettings.strobeRate, '#dmxTopStrobeBtn');
  });

  // Auto-Puff timer (configurable interval, duration & power in Live Settings)
  let autoPuffOn = false;
  let autoPuffTimer = null;
  let autoPuffStopTimer = null;
  let autoPuffCountdown = liveSettings.smokeInterval;

  function syncAutoPuffBtn(){
    const b = $('#dmxAutoPuffBtn');
    if(!b) return;
    b.classList.toggle('on', autoPuffOn);
    b.textContent = 'Auto';
    if(!autoPuffOn){
      b.title = 'Toggle Auto-Puff smoke (configure in Live Settings)';
    }else{
      const m = Math.floor(autoPuffCountdown / 60);
      const s = String(autoPuffCountdown % 60).padStart(2, '0');
      b.title = `Auto-Puff ON · next puff in ${m}:${s}`;
    }
  }
  function fireAutoPuff(){
    clearTimeout(autoPuffStopTimer);
    const val = Math.round((liveSettings.smokePower / 100) * 255);
    triggerDmxKind('smoke', val, '#dmxTopSmokeBtn');
    autoPuffStopTimer = setTimeout(() => {
      autoPuffStopTimer = null;
      if(autoPuffOn && !manualSmokeHeld) triggerDmxKind('smoke', 0, '#dmxTopSmokeBtn');
    }, Math.max(500, liveSettings.smokeDuration * 1000));
  }
  $('#dmxAutoPuffBtn')?.addEventListener('pointerdown', e => { e.stopPropagation(); });
  $('#dmxAutoPuffBtn')?.addEventListener('click', e => {
    e.stopPropagation();
    autoPuffOn = !autoPuffOn;
    clearInterval(autoPuffTimer);
    autoPuffTimer = null;
    clearTimeout(autoPuffStopTimer);
    autoPuffStopTimer = null;
    if(autoPuffOn){
      autoPuffCountdown = liveSettings.smokeInterval;
      fireAutoPuff();
      autoPuffTimer = setInterval(() => {
        if(!autoPuffOn) return;
        autoPuffCountdown--;
        if(autoPuffCountdown <= 0){
          autoPuffCountdown = liveSettings.smokeInterval;
          fireAutoPuff();
        }
        syncAutoPuffBtn();
      }, 1000);
    }else{
      if(!manualSmokeHeld) triggerDmxKind('smoke', 0, '#dmxTopSmokeBtn');
    }
    syncAutoPuffBtn();
  });

  // Group all color DMX fixtures into a single multi-pixel LedFx Virtual
  $('#dmxGroupVirtBtn')?.addEventListener('click', async () => {
    const vName = await uiPrompt('Name for the grouped DMX Virtual:', 'DMX Group', { title: 'Group DMX Virtual', okText: 'Create' });
    if(!vName || !vName.trim()) return;
    try{
      const res = await api('/dmx', {
        method: 'POST',
        body: JSON.stringify({ action: 'group_virtual', name: vName.trim() }),
      });
      syncAfterDmxMutation();
      toast(`Created virtual "${vName.trim()}" (${(res?.data?.segments || []).length} fixtures)`);
    }catch(err){
      toast('Group failed: ' + err.message, true);
    }
  });

  let dmxShowDeviceVirtuals = false;
  function getDmxColorDevices(){
    return Object.entries(devicesCache || {})
      .filter(([, d]) => d && d.type === 'dmx_usb')
      .sort((a, b) => (a[1]?.config?.name || a[0]).localeCompare(b[1]?.config?.name || b[0], undefined, {numeric: true, sensitivity: 'base'}));
  }

  function renderDmxVirtuals(){
    const listEl = $('#dmxVirtualsList');
    const isDmx = vid => typeof isDmxVirtualId === 'function' && isDmxVirtualId(vid);
    const allDmxVirts = Object.entries(virtualsCache || {})
      .filter(([id, v]) => v && isDmx(id))
      .sort((a, b) => {
        if(!!a[1].is_device !== !!b[1].is_device) return a[1].is_device ? 1 : -1;
        return (a[1]?.config?.name || a[0]).localeCompare(b[1]?.config?.name || b[0], undefined, {numeric: true, sensitivity: 'base'});
      });
    const logicalCount = allDmxVirts.filter(([, v]) => !v.is_device).length;
    const subBtn = document.querySelector('#dmxSubTabs button[data-dmx-sub="virtuals"]');
    if(subBtn) subBtn.textContent = `DMX Virtuals (${logicalCount})`;
    if(!listEl) return;

    const shown = dmxShowDeviceVirtuals ? allDmxVirts : allDmxVirts.filter(([, v]) => !v.is_device);
    if(!shown.length){
      listEl.innerHTML = `<div class="empty">${allDmxVirts.length ? 'No grouped DMX virtuals yet. Click <b>+ Group All Color</b> or <b>+ New DMX Virtual</b>, or enable <b>Single-Fixture Virtuals</b>.' : 'No DMX virtuals found. Add color DMX fixtures first.'}</div>`;
      return;
    }

    const colorDevs = getDmxColorDevices();
    listEl.innerHTML = shown.map(([id, v]) => {
      const cfg = v.config || {};
      const active = !!v.active;
      const isDev = !!v.is_device;
      const eff = v.effect?.type ? `${v.effect.type}` : 'idle';
      const mapping = cfg.mapping || 'span';
      const grp = (typeof groups !== 'undefined' && groups && groups[id]) ? groups[id] : 'All';
      const segs = Array.isArray(v.segments) ? v.segments : [];
      const includedIds = new Set(segs.map(s => s[0]));
      const segPills = segs.length
        ? segs.map(s => `<span class="layout-pill">${escHtml(devicesCache?.[s[0]]?.config?.name || s[0])}</span>`).join('')
        : '<span class="status">no fixtures assigned</span>';
      const devChecks = !isDev && colorDevs.length ? `
        <div class="dmx-virt-devs" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">
          ${colorDevs.map(([did, d]) => {
            const on = includedIds.has(did);
            return `<label class="sd-chk" style="background:rgba(255,255,255,0.04);border:1px solid ${on ? 'rgba(99,102,241,0.55)' : 'rgba(255,255,255,0.1)'};padding:3px 7px;border-radius:6px;font-size:11px;cursor:pointer">
              <input type="checkbox" data-dmxv-dev="${escHtml(did)}" ${on ? 'checked' : ''}> ${escHtml(d.config?.name || did)}
            </label>`;
          }).join('')}
        </div>` : '';

      return `
      <div class="vcard" data-dmx-vid="${escHtml(id)}">
        <div class="row">
          <div>
            <div class="vname">${escHtml(cfg.name || id)} ${isDev ? '<span class="layout-pill" style="font-size:10px;opacity:.75">fixture</span>' : ''}</div>
            <div class="veffect">${escHtml(id)} · ${escHtml(eff)} · ${segs.length} seg${segs.length === 1 ? '' : 's'}</div>
          </div>
          <div class="switch ${active ? 'on' : ''}" data-dmxv-act="switch" title="Enable/disable DMX virtual"><i></i></div>
        </div>
        <div class="layout-card-tubes" style="margin-top:6px">${segPills}</div>
        <div class="tube-card-fields" style="margin-top:8px">
          <label>Target Group
            <select data-dmxv-field="group">
              ${['All','Accent','Left','Right'].map(g => `<option value="${g}" ${grp === g ? 'selected' : ''}>${g}</option>`).join('')}
            </select>
          </label>
          ${!isDev ? `
          <label>Mapping
            <select data-dmxv-field="mapping">
              <option value="span" ${mapping === 'span' ? 'selected' : ''}>span</option>
              <option value="copy" ${mapping === 'copy' ? 'selected' : ''}>copy</option>
            </select>
          </label>` : ''}
        </div>
        ${devChecks}
        ${!isDev ? `
        <div class="row2" style="margin:8px 0 0">
          <button type="button" class="btn sm primary" data-dmxv-act="save">Save</button>
          <button type="button" class="btn sm" data-dmxv-act="delete" style="color:var(--bad)">Delete</button>
        </div>` : ''}
      </div>`;
    }).join('');

    listEl.querySelectorAll('.vcard[data-dmx-vid]').forEach(card => {
      const vid = card.dataset.dmxVid;
      card.querySelector('[data-dmxv-act="switch"]')?.addEventListener('click', async e => {
        const sw = e.currentTarget;
        const on = !sw.classList.contains('on');
        try{
          await api(`/virtuals/${vid}`, { method: 'PUT', body: JSON.stringify({ active: on }) });
          sw.classList.toggle('on', on);
          if(virtualsCache[vid]) virtualsCache[vid].active = on;
        }catch(err){ toast('Toggle failed: ' + err.message, true); }
      });
      card.querySelector('[data-dmxv-field="group"]')?.addEventListener('change', e => {
        if(typeof groups !== 'undefined' && groups){
          groups[vid] = e.target.value;
          try{ localStorage.setItem('ledfx_groups', JSON.stringify(groups)); }catch(_){}
        }
        toast(`${virtualsCache[vid]?.config?.name || vid} → ${e.target.value}`);
      });
      card.querySelector('[data-dmxv-act="save"]')?.addEventListener('click', async () => {
        const mapping = card.querySelector('[data-dmxv-field="mapping"]')?.value || 'span';
        const checked = Array.from(card.querySelectorAll('input[data-dmxv-dev]:checked')).map(el => el.dataset.dmxvDev);
        const segs = checked.map(did => {
          const px = Math.max(1, Number(devicesCache?.[did]?.config?.pixel_count) || 1);
          return [did, 0, px - 1, false];
        });
        try{
          await api(`/virtuals/${vid}`, {
            method: 'POST',
            body: JSON.stringify({ segments: segs }),
          });
          await api('/virtuals', {
            method: 'POST',
            body: JSON.stringify({ id: vid, config: { ...(virtualsCache[vid]?.config || {}), mapping } }),
          });
          toast(`Saved "${virtualsCache[vid]?.config?.name || vid}" (${segs.length} fixtures)`);
          syncAfterDmxMutation();
        }catch(err){ toast('Save failed: ' + err.message, true); }
      });
      card.querySelector('[data-dmxv-act="delete"]')?.addEventListener('click', async () => {
        if(!(await uiConfirm(`Delete DMX virtual "${virtualsCache[vid]?.config?.name || vid}"?`, { title: 'Delete DMX Virtual', okText: 'Delete', danger: true }))) return;
        try{
          await api(`/virtuals/${vid}`, { method: 'DELETE' });
          toast(`Deleted "${vid}"`);
          syncAfterDmxMutation();
        }catch(err){ toast('Delete failed: ' + err.message, true); }
      });
    });
  }
  window.renderDmxVirtuals = renderDmxVirtuals;

  $('#dmxVirtShowDevBtn')?.addEventListener('click', e => {
    dmxShowDeviceVirtuals = !dmxShowDeviceVirtuals;
    e.currentTarget.classList.toggle('on', dmxShowDeviceVirtuals);
    renderDmxVirtuals();
  });
  $('#dmxVirtGroupAllBtn')?.addEventListener('click', () => $('#dmxGroupVirtBtn')?.click());
  $('#dmxVirtNewBtn')?.addEventListener('click', async () => {
    const vName = await uiPrompt('Name for new DMX virtual:', 'DMX Group', { title: 'New DMX Virtual', okText: 'Create' });
    if(!vName || !vName.trim()) return;
    try{
      const res = await api('/virtuals', {
        method: 'POST',
        body: JSON.stringify({ config: { name: vName.trim(), mapping: 'span', rows: 1 } }),
      });
      const newId = res?.virtual?.id || res?.id || '';
      const colorDevs = getDmxColorDevices();
      if(newId && colorDevs.length){
        const segs = colorDevs.map(([did, d]) => [did, 0, Math.max(1, Number(d?.config?.pixel_count) || 1) - 1, false]);
        await api(`/virtuals/${newId}`, { method: 'POST', body: JSON.stringify({ segments: segs }) });
      }
      syncAfterDmxMutation();
      toast(`Created DMX virtual "${vName.trim()}"`);
    }catch(err){ toast('Create failed: ' + err.message, true); }
  });

  function setDmxSubTab(sub){
    $('#dmxSubDevices').hidden = (sub !== 'devices');
    $('#dmxSubVirtuals').hidden = (sub !== 'virtuals');
    $('#dmxSubTypes').hidden = (sub !== 'types');
    document.querySelectorAll('#dmxSubTabs button[data-dmx-sub]').forEach(b => {
      b.classList.toggle('on', b.dataset.dmxSub === sub);
    });
    if(sub === 'virtuals') renderDmxVirtuals();
  }
  $('#dmxSubTabs')?.addEventListener('click', e => {
    const b = e.target.closest('button[data-dmx-sub]');
    if(b) setDmxSubTab(b.dataset.dmxSub);
  });

  renderChannelSlots();

  $('#tabs')?.addEventListener('click', e => {
    const b = e.target.closest('button[data-t]');
    if(!b) return;
    if(b.dataset.t === 'dmx'){
      loadDmxState(false);
      renderDmxVirtuals();
      if(!dmxPollTimer){
        dmxPollTimer = setInterval(() => { if(!document.hidden && isDmxVisible() && !isDraggingFader) loadDmxState(true); }, 600);
      }
    }
  });
})();
