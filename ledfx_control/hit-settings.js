// ---- Declarative Live Hit Settings UI (extracted from hits.js) ----
const HIT_RATE_OPTIONS = [
  ['1/2b', '1/2 Beat'],
  ['1/4b', '1/4 Beat'],
  ['1/8b', '1/8 Beat'],
  ['3hz', '3 Hz'],
  ['6hz', '6 Hz'],
  ['10hz', '10 Hz'],
  ['14hz', '14 Hz'],
];

const HIT_SETTINGS_CARDS = [
  {
    title: 'Hold Strobe',
    dotColor: '#38bdf8',
    pads: ['hold-strobe'],
    rows: [
      {
        kind: 'controls',
        label: 'Color',
        items: [
          { kind: 'color', field: 'strobeColor', fallback: '#ffffff', dimWhenTrue: 'strobeUsePalette', title: 'Custom strobe color (picking turns off Use Palette)' },
          { kind: 'toggle', field: 'strobeUsePalette', onLabel: 'Use Palette ON', offLabel: 'Use Palette', dimTarget: 'strobeColor' },
          { kind: 'toggle', field: 'linkDmxStrobe', onLabel: 'Link DMX ON', offLabel: 'Link DMX' },
        ],
      },
      {
        kind: 'controls',
        label: 'Rate & Feel',
        items: [
          { kind: 'select', field: 'strobeRate', options: HIT_RATE_OPTIONS },
          { kind: 'select', field: 'strobeFeel', options: [['sharp', 'Sharp 16ms'], ['punch', 'Punch 32ms'], ['wash', 'Wash 95ms']] },
        ],
      },
      { kind: 'slider', label: 'Brightness', field: 'strobeBri', attr: 'data-hs-num', min: 20, max: 100, step: 5, fallback: 100, unit: '%', leftHint: 'Less bright', rightHint: 'More bright' },
    ],
  },
  {
    title: 'Hold Blinder & Dim',
    dotColor: '#fff5e4',
    pads: ['hold-blinder', 'hold-dim'],
    subs: [
      {
        title: 'Hold Blinder',
        dotColor: '#fff5e4',
        pad: 'hold-blinder',
        hdrOnlyWhenHidden: true,
        rows: [
          {
            kind: 'controls',
            label: 'Blinder Color',
            items: [
              { kind: 'color', field: 'blinderColor', fallback: '#fff5e4' },
              { kind: 'toggle', field: 'blinderLinkDmx', onLabel: 'Link DMX ON', offLabel: 'Link DMX' },
            ],
          },
          { kind: 'slider', label: 'Blinder Bri', field: 'blinderBri', attr: 'data-hs-num', min: 20, max: 100, step: 5, fallback: 100, unit: '%', leftHint: 'Less bright', rightHint: 'More bright' },
          { kind: 'slider', label: 'Release Fade', field: 'blinderFadeMs', attr: 'data-hs-ms', min: 0, max: 800, step: 20, fallback: 220, allowZero: true, unit: 'ms', leftHint: 'Hard cut', rightHint: 'Smooth tail' },
        ],
      },
      {
        title: 'Hold Dim',
        dotColor: '#94a3b8',
        pad: 'hold-dim',
        rows: [
          { kind: 'slider', label: 'Hold Dim Level', field: 'dimLevel', attr: 'data-hs-num', min: 5, max: 50, step: 5, fallback: 15, unit: '%', leftHint: 'Near black', rightHint: 'Half level' },
        ],
      },
    ],
  },
  {
    title: 'Sparkles',
    dotColor: '#c084fc',
    pads: ['hold-sparkles'],
    rows: [
      {
        kind: 'controls',
        label: 'Color',
        items: [
          { kind: 'color', field: 'sparkleColor', fallback: '#ffffff', dimWhenTrue: 'sparkleUsePalette', title: 'Custom sparkle color (picking turns off Use Palette)' },
          { kind: 'toggle', field: 'sparkleUsePalette', onLabel: 'Use Palette ON', offLabel: 'Use Palette', dimTarget: 'sparkleColor' },
          { kind: 'toggle', field: 'sparkleCarve', onLabel: 'Dark Carve ON', offLabel: 'Dark Carve' },
        ],
      },
      {
        kind: 'controls',
        label: 'Source',
        items: [
          { kind: 'select', field: 'sparkleSource', options: [['highs', 'Highs'], ['high_mids', 'High-Mids'], ['beat', 'On Beat'], ['auto', 'Autonomous']] },
          { kind: 'select', field: 'sparkleGranularity', options: [['pixel', 'Pixels'], ['ring', 'Tube Rings']] },
        ],
      },
      { kind: 'slider', label: 'Density', field: 'sparkleDensity', attr: 'data-hs-num', min: 10, max: 100, step: 5, fallback: 35, unit: '%', leftHint: 'Sparse', rightHint: 'Dense' },
    ],
  },
  {
    title: 'Carve Strobe & Color Wash',
    dotColor: '#fb7185',
    pads: ['hold-carve-strobe', 'hold-tint'],
    subs: [
      {
        title: 'Carve Strobe',
        dotColor: '#fb7185',
        pad: 'hold-carve-strobe',
        hdrOnlyWhenHidden: true,
        rows: [
          {
            kind: 'controls',
            label: 'Carve Rate',
            items: [{ kind: 'select', field: 'carveRate', options: HIT_RATE_OPTIONS }],
          },
          { kind: 'slider', label: 'Carve Duty', field: 'carveDuty', attr: 'data-hs-num', min: 15, max: 75, step: 5, fallback: 35, unit: '%', leftHint: 'Brief cuts', rightHint: 'Heavy chop', title: 'Blackout carve duty cycle' },
        ],
      },
      {
        title: 'Color Wash',
        dotColor: '#2dd4bf',
        pad: 'hold-tint',
        rows: [
          {
            kind: 'controls',
            label: 'Wash Color',
            items: [
              { kind: 'color', field: 'tintColor', fallback: '#ff6600', dimWhenNotFalse: 'tintUsePalette', title: 'Custom wash color (picking turns off Use Palette)' },
              { kind: 'toggle', field: 'tintUsePalette', defaultTrue: true, onLabel: 'Use Palette ON', offLabel: 'Use Palette', dimTarget: 'tintColor' },
            ],
          },
          { kind: 'slider', label: 'Wash Opacity', field: 'tintOpacity', attr: 'data-hs-num', min: 15, max: 90, step: 5, fallback: 45, unit: '%', leftHint: 'Subtle tint', rightHint: 'Full wash', title: 'Wash opacity' },
        ],
      },
    ],
  },
  {
    title: 'Bloom, Punch & Flash',
    dotColor: '#e84a0c',
    pads: ['bloom', 'punch', 'flash'],
    rows: [
      {
        kind: 'controls',
        label: 'Shared Color',
        items: [
          {
            kind: 'select',
            field: 'punchSlot',
            options: [
              ['low', 'Palette Low'],
              ['low_mid', 'Palette Low-Mid'],
              ['high_mid', 'Palette High-Mid'],
              ['high', 'Palette High'],
              ['custom', 'Custom Color'],
            ],
          },
          { kind: 'color', field: 'punchColor', fallback: '#e84a0c', dimWhenNotCustom: 'punchSlot' },
        ],
      },
    ],
    subs: [
      {
        title: 'Palette Punch',
        dotColor: '#e84a0c',
        pad: 'punch',
        hdrOnlyWhenHidden: true,
        rows: [
          { kind: 'slider', label: 'Punch Fade', field: 'punchFadeMs', attr: 'data-hs-ms', min: 80, max: 800, step: 20, fallback: 250, unit: 'ms', leftHint: 'Snappy hit', rightHint: 'Long tail' },
        ],
      },
      {
        title: 'Bloom',
        dotColor: '#e84a0c',
        pad: 'bloom',
        hdrOnlyWhenHidden: true,
        rows: [
          { kind: 'slider', label: 'Bloom Fade', field: 'bloomFadeMs', attr: 'data-hs-ms', min: 300, max: 2500, step: 50, fallback: 1200, unit: 'ms', leftHint: 'Quick bloom', rightHint: 'Slow swell' },
        ],
      },
      {
        title: 'Flash',
        dotColor: '#f8fafc',
        pad: 'flash',
        rows: [
          {
            kind: 'controls',
            label: 'Flash Color',
            items: [
              { kind: 'select', field: 'flashColor', options: [['white', 'Pure White'], ['warm', 'Warm White'], ['palette', 'Palette Accent'], ['custom', 'Custom']] },
              { kind: 'color', field: 'flashCustomColor', fallback: '#ffffff', dimWhenNotCustom: 'flashColor' },
            ],
          },
          { kind: 'slider', label: 'Flash Bri', field: 'flashBri', attr: 'data-hs-num', min: 20, max: 100, step: 5, fallback: 100, unit: '%', leftHint: 'Less bright', rightHint: 'More bright' },
          { kind: 'slider', label: 'Flash Fade', field: 'flashFadeMs', attr: 'data-hs-ms', min: 60, max: 1000, step: 20, fallback: 300, unit: 'ms', leftHint: 'Snap flash', rightHint: 'Soft fade' },
        ],
      },
    ],
  },
  {
    title: 'Build Up',
    dotColor: '#f0a336',
    pads: ['buildup'],
    rows: [
      {
        kind: 'controls',
        label: 'Duration',
        items: [{ kind: 'selectInt', field: 'buildBars', options: [[2, '2 Bars'], [4, '4 Bars'], [8, '8 Bars']] }],
      },
      {
        kind: 'controls',
        label: 'Extras',
        items: [
          { kind: 'toggle', field: 'buildPulses', defaultTrue: true, onLabel: 'Pre-Drop Pulses', offLabel: 'Pre-Drop Pulses' },
          { kind: 'toggle', field: 'buildDropFlash', defaultTrue: true, onLabel: 'Drop Flash', offLabel: 'Drop Flash' },
          { kind: 'toggle', field: 'buildFireQueue', onLabel: 'Fire Queue', offLabel: 'Fire Queue', title: 'Trigger queued scene when Build Up finishes or releases' },
        ],
      },
    ],
  },
];

function renderHitScopeBarHtml(scope, layouts, s, isCustomLayout){
  const scopePills = [
    `<button type="button" class="live-hit-scope-pill ${scope==='__default__'?'on':''}" data-hit-scope="__default__">Default (Master)</button>`,
    ...layouts.map(([id, p]) => {
      const hasOverride = fxPadSettingsMap[id] && Object.keys(fxPadSettingsMap[id]).length > 0;
      const synced = isLayoutHitSynced(id);
      return `<button type="button" class="live-hit-scope-pill ${scope===id?'on':''}" data-hit-scope="${escHtml(id)}">${escHtml(p.name || id)}${hasOverride?'<span class="hit-ovr-dot" title="Has custom overrides"></span>':''}<span class="hit-sync-badge ${synced?'on':''}">${synced?'Sync':'Indep'}</span></button>`;
    }),
  ].join('');

  const visList = Array.isArray(s.visiblePads) ? s.visiblePads : DEFAULT_VISIBLE_PADS;
  const visChips = HITS.map(h => {
    const on = visList.includes(h.id);
    return `<button type="button" class="tgl ${on?'on':''}" data-hit-vis="${escHtml(h.id)}" style="padding:5px 10px;font-size:11px">${escHtml(h.name)}</button>`;
  }).join('');

  const resetBtnHtml = scope !== '__default__'
    ? `<button type="button" class="btn sm" id="liveHitResetScopeBtn" ${isCustomLayout?'':'disabled'} title="Clear per-layout overrides and inherit Default (Master) settings">Reset to Default</button>`
    : '';
  const syncBtnHtml = scope !== '__default__'
    ? `<button type="button" class="tgl ${isLayoutHitSynced(scope)?'on':''}" id="liveHitSyncScopeBtn" style="padding:5px 11px;font-size:11px" title="Include this layout when firing Master Hits">${isLayoutHitSynced(scope)?'Master Sync ON':'Master Sync OFF'}</button>`
    : '';

  return `
    <div class="live-trig-scope-bar" style="justify-content:space-between">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <span class="live-trig-scope-lbl">Configure</span>
        <div style="display:flex;flex-wrap:wrap;gap:6px">${scopePills}</div>
      </div>
      <div style="display:flex;align-items:center;gap:6px">${syncBtnHtml}${resetBtnHtml}</div>
    </div>
    <div class="live-hit-vis-bar">
      <span class="live-trig-scope-lbl">Visible Pads</span>
      <div style="display:flex;flex-wrap:wrap;gap:6px">${visChips}</div>
    </div>`;
}

function renderHitSliderRowHtml(opts){
  const { label, attr, field, min, max, step, value, unit, leftHint, rightHint, title } = opts;
  const titleAttr = title ? ` title="${escHtml(title)}"` : '';
  return `
          <label class="live-hit-slider"${titleAttr}>
            <span class="live-hit-slider-top">
              <span class="live-set-lbl">${escHtml(label)}</span>
              <span class="live-set-val" data-hs-val="${escHtml(field)}">${value}${unit}</span>
            </span>
            <input type="range" ${attr}="${escHtml(field)}" min="${min}" max="${max}" step="${step}" value="${value}">
            <span class="se-slider-hints"><span>${escHtml(leftHint)}</span><span>${escHtml(rightHint)}</span></span>
          </label>`;
}

function renderHitCardHdrHtml(title, dotColor, isAllHidden){
  const hiddenBadge = isAllHidden ? '<span class="live-hit-hidden-pill" title="Hidden in Visible Pads for this scope">Hidden</span>' : '';
  return `
        <div class="live-hit-box-hdr">
          <span class="live-hit-box-title"><span class="live-hit-dot" style="--hit-dot:${escHtml(dotColor)}"></span>${escHtml(title)}</span>
          ${hiddenBadge}
        </div>`;
}

function renderHitSubHdrHtml(title, dotColor, isHidden){
  const dot = dotColor ? `<span class="live-hit-dot" style="--hit-dot:${escHtml(dotColor)};width:6px;height:6px"></span>` : '';
  const hiddenBadge = isHidden ? '<span class="live-hit-hidden-pill" title="Hidden in Visible Pads for this scope">Hidden</span>' : '';
  return `
          <div class="live-hit-sub-hdr">
            <span class="live-hit-box-title">${dot}${escHtml(title)}</span>
            ${hiddenBadge}
          </div>`;
}

function renderHitControlItemHtml(item, s){
  if(item.kind === 'color'){
    const dimmed = (item.dimWhenTrue && !!s[item.dimWhenTrue])
      || (item.dimWhenNotFalse && s[item.dimWhenNotFalse] !== false)
      || (item.dimWhenNotCustom && s[item.dimWhenNotCustom] !== 'custom');
    const titleAttr = item.title ? ` title="${escHtml(item.title)}"` : '';
    return `<input type="color" data-hs="${escHtml(item.field)}" class="fx-color-in" value="${escHtml(s[item.field] || item.fallback || '#ffffff')}"${dimmed ? ' style="opacity:.45"' : ''}${titleAttr}>`;
  }
  if(item.kind === 'toggle'){
    const isOn = item.defaultTrue ? (s[item.field] !== false) : !!s[item.field];
    const titleAttr = item.title ? ` title="${escHtml(item.title)}"` : '';
    const dimAttr = item.dimTarget ? ` data-hs-dim="${escHtml(item.dimTarget)}"` : '';
    return `<button type="button" class="tgl ${isOn ? 'on' : ''}" data-hs-tgl="${escHtml(item.field)}" data-on-lbl="${escHtml(item.onLabel)}" data-off-lbl="${escHtml(item.offLabel)}"${dimAttr}${titleAttr}>${escHtml(isOn ? item.onLabel : item.offLabel)}</button>`;
  }
  if(item.kind === 'select'){
    const optsHtml = item.options.map(([val, lbl]) =>
      `<option value="${escHtml(val)}" ${s[item.field] === val ? 'selected' : ''}>${escHtml(lbl)}</option>`
    ).join('');
    return `<select data-hs="${escHtml(item.field)}">${optsHtml}</select>`;
  }
  if(item.kind === 'selectInt'){
    const curVal = Number(s[item.field]);
    const optsHtml = item.options.map(([val, lbl]) =>
      `<option value="${val}" ${curVal === val ? 'selected' : ''}>${escHtml(lbl)}</option>`
    ).join('');
    return `<select data-hs-int="${escHtml(item.field)}">${optsHtml}</select>`;
  }
  return '';
}

function renderHitSettingRowHtml(row, s){
  if(row.kind === 'slider'){
    const raw = Number(s[row.field]);
    const value = row.allowZero
      ? (Number.isFinite(raw) ? raw : row.fallback)
      : (raw || row.fallback);
    return renderHitSliderRowHtml({ ...row, value });
  }
  if(row.kind === 'controls'){
    return `
          <div class="live-set-row is-controls">
            <span class="live-set-lbl">${escHtml(row.label)}</span>
            <div class="live-set-row-ctrl">
              ${row.items.map(it => renderHitControlItemHtml(it, s)).join('')}
            </div>
          </div>`;
  }
  return '';
}

function renderHitCardFromSchema(card, s, visSet){
  const cardHidden = card.pads.every(pid => !visSet.has(pid));
  const topRowsHtml = (card.rows || []).map(r => renderHitSettingRowHtml(r, s)).join('');
  const subsHtml = (card.subs || []).map(sub => {
    const subHidden = !visSet.has(sub.pad);
    const showHdr = sub.hdrOnlyWhenHidden ? (!cardHidden && subHidden) : true;
    return `
          <div class="live-hit-sub${!cardHidden && subHidden ? ' is-hidden' : ''}">
            ${showHdr ? renderHitSubHdrHtml(sub.title, sub.dotColor, !cardHidden && subHidden) : ''}
            ${sub.rows.map(r => renderHitSettingRowHtml(r, s)).join('')}
          </div>`;
  }).join('');

  return `
      <div class="live-hit-box${cardHidden ? ' is-hidden' : ''}">
        ${renderHitCardHdrHtml(card.title, card.dotColor, cardHidden)}
        <div class="live-set-rows">
          ${topRowsHtml}
          ${subsHtml}
        </div>
      </div>`;
}

function markScopeOverrideInPlace(root, scope){
  if(scope === '__default__') return;
  const resetBtn = root.querySelector('#liveHitResetScopeBtn');
  if(resetBtn) resetBtn.disabled = false;
  const pill = root.querySelector(`.live-hit-scope-pill[data-hit-scope="${CSS.escape(scope)}"]`);
  if(pill && !pill.querySelector('.hit-ovr-dot')){
    const badge = pill.querySelector('.hit-sync-badge');
    const dot = document.createElement('span');
    dot.className = 'hit-ovr-dot';
    dot.title = 'Has custom overrides';
    if(badge) pill.insertBefore(dot, badge);
    else pill.appendChild(dot);
  }
}

function wireLiveHitSettingsEvents(root, scope){
  root.querySelectorAll('[data-hit-scope]').forEach(btn => {
    btn.addEventListener('click', () => {
      liveHitSettingsScope = btn.dataset.hitScope || '__default__';
      renderLiveHitSettingsUI();
    });
  });
  root.querySelector('#liveHitResetScopeBtn')?.addEventListener('click', () => {
    if(scope === '__default__') return;
    delete fxPadSettingsMap[scope];
    saveFxPadSettings();
    renderLiveHitSettingsUI();
    renderMasterHits();
    renderHits();
    multiPreviewKey = '';
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    toast('Reset layout hit settings to Default');
  });
  root.querySelector('#liveHitSyncScopeBtn')?.addEventListener('click', () => {
    if(scope === '__default__') return;
    setLayoutHitSynced(scope, !isLayoutHitSynced(scope));
    renderLiveHitSettingsUI();
    multiPreviewKey = '';
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  });
  root.querySelectorAll('[data-hit-vis]').forEach(btn => {
    btn.addEventListener('click', () => {
      const hid = btn.dataset.hitVis;
      const cur = new Set(Array.isArray(getFxPadSettings(scope).visiblePads) ? getFxPadSettings(scope).visiblePads : DEFAULT_VISIBLE_PADS);
      if(cur.has(hid)) cur.delete(hid); else cur.add(hid);
      setFxPadSetting(scope, 'visiblePads', [...cur]);
      renderLiveHitSettingsUI();
      renderMasterHits();
      renderHits();
      multiPreviewKey = '';
      if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    });
  });

  const paletteToggleByColorField = {
    strobeColor: 'strobeUsePalette',
    sparkleColor: 'sparkleUsePalette',
    tintColor: 'tintUsePalette',
  };
  const selectColorPair = {
    punchSlot: 'punchColor',
    flashColor: 'flashCustomColor',
  };
  const colorToSelectPair = {
    punchColor: 'punchSlot',
    flashCustomColor: 'flashColor',
  };

  root.querySelectorAll('[data-hs]').forEach(el => {
    const field = el.dataset.hs;
    const ev = el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener(ev, () => {
      setFxPadSetting(scope, field, el.value);
      markScopeOverrideInPlace(root, scope);
      const palToggleField = paletteToggleByColorField[field];
      if(palToggleField){
        setFxPadSetting(scope, palToggleField, false);
        el.style.opacity = '';
        const tgl = root.querySelector(`[data-hs-tgl="${palToggleField}"]`);
        if(tgl){
          tgl.classList.remove('on');
          tgl.textContent = tgl.dataset.offLbl || 'Use Palette';
        }
      }
      const pairedSelField = colorToSelectPair[field];
      if(pairedSelField){
        setFxPadSetting(scope, pairedSelField, 'custom');
        el.style.opacity = '';
        const sel = root.querySelector(`select[data-hs="${pairedSelField}"]`);
        if(sel) sel.value = 'custom';
      }
      const pairedColorField = selectColorPair[field];
      if(pairedColorField){
        const colorEl = root.querySelector(`input[data-hs="${pairedColorField}"]`);
        if(colorEl) colorEl.style.opacity = el.value === 'custom' ? '' : '0.45';
      }
      if(field === 'punchSlot' || field === 'punchColor'){
        if(typeof syncAllHitBurstPickers === 'function') syncAllHitBurstPickers();
      }
    });
  });

  root.querySelectorAll('[data-hs-int]').forEach(el => {
    el.addEventListener('change', () => {
      setFxPadSetting(scope, el.dataset.hsInt, Number(el.value) || 4);
      markScopeOverrideInPlace(root, scope);
    });
  });

  root.querySelectorAll('[data-hs-tgl]').forEach(btn => {
    btn.addEventListener('click', () => {
      const field = btn.dataset.hsTgl;
      const cur = !!getFxPadSettings(scope)[field];
      const next = !cur;
      setFxPadSetting(scope, field, next);
      markScopeOverrideInPlace(root, scope);
      btn.classList.toggle('on', next);
      btn.textContent = next ? (btn.dataset.onLbl || btn.textContent) : (btn.dataset.offLbl || btn.textContent);
      const dimTarget = btn.dataset.hsDim;
      if(dimTarget){
        const colorEl = root.querySelector(`input[data-hs="${dimTarget}"]`);
        if(colorEl) colorEl.style.opacity = next ? '0.45' : '';
      }
    });
  });

  root.querySelectorAll('[data-hs-num]').forEach(el => {
    const field = el.dataset.hsNum;
    el.addEventListener('input', () => {
      const v = Number(el.value);
      setFxPadSetting(scope, field, v);
      markScopeOverrideInPlace(root, scope);
      const valEl = root.querySelector(`[data-hs-val="${field}"]`);
      if(valEl) valEl.textContent = v + '%';
    });
  });

  root.querySelectorAll('[data-hs-ms]').forEach(el => {
    const field = el.dataset.hsMs;
    el.addEventListener('input', () => {
      const v = Number(el.value);
      setFxPadSetting(scope, field, v);
      markScopeOverrideInPlace(root, scope);
      const valEl = root.querySelector(`[data-hs-val="${field}"]`);
      if(valEl) valEl.textContent = v + 'ms';
    });
  });
}

function renderLiveHitSettingsUI(){
  const root = $('#liveHitSettingsRoot');
  if(!root) return;
  const layouts = Object.entries(layoutsCache || {}).filter(([, p]) => p && p.enabled !== false);
  if(liveHitSettingsScope !== '__default__' && !layouts.some(([id]) => id === liveHitSettingsScope)){
    liveHitSettingsScope = '__default__';
  }
  const scope = liveHitSettingsScope;
  const s = getFxPadSettings(scope);
  const visSet = new Set(Array.isArray(s.visiblePads) ? s.visiblePads : getDefaultVisiblePads(scope));
  const isCustomLayout = scope !== '__default__' && fxPadSettingsMap[scope] && Object.keys(fxPadSettingsMap[scope]).length > 0;

  root.innerHTML = `
    ${renderHitScopeBarHtml(scope, layouts, s, isCustomLayout)}
    <div class="live-hit-grid">
      ${HIT_SETTINGS_CARDS.map(card => renderHitCardFromSchema(card, s, visSet)).join('')}
    </div>
  `;
  wireLiveHitSettingsEvents(root, scope);
}
window.renderLiveHitSettingsUI = renderLiveHitSettingsUI;
