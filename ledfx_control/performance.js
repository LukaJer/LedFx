// ---- Palette ----
const BAND_KEYS = ['low', 'low_mid', 'high_mid', 'high'];
const ALL_SLOT_KEYS = ['bg', 'low', 'low_mid', 'high_mid', 'high'];
const AUTO_ALT_MAP = { low: 'high_mid', low_mid: 'high', high_mid: 'low', high: 'low_mid' };
const HEX6_RE = /^#[0-9a-f]{6}$/i;

function normHex(v, fallback){
  if(typeof v === 'string'){
    const s = v.trim().toLowerCase();
    if(HEX6_RE.test(s)) return s;
  }
  return fallback;
}

// ---- OKLCH Parametric Color Engine ----
function normHue360(deg){
  const n = Number(deg);
  if(!Number.isFinite(n)) return 0;
  return ((Math.round(n) % 360) + 360) % 360;
}

function oklchToLinRgb(L, C, hDeg){
  const hRad = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

function oklchMaxChroma(L, hDeg){
  if(L <= 0.001 || L >= 0.999) return 0;
  let lo = 0, hi = 0.34;
  for(let i = 0; i < 8; i++){
    const mid = (lo + hi) * 0.5;
    const [r, g, b] = oklchToLinRgb(L, mid, hDeg);
    if(r >= -1e-4 && r <= 1.0001 && g >= -1e-4 && g <= 1.0001 && b >= -1e-4 && b <= 1.0001){
      lo = mid;
    }else{
      hi = mid;
    }
  }
  return lo;
}

function linToSrgbByte(c){
  const clamped = Math.max(0, Math.min(1, c));
  const gamma = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(gamma * 255)));
}

function oklchToHex(lPct, sPct, hDeg){
  const L = Math.max(0, Math.min(1, (Number(lPct) || 0) / 100));
  const sFrac = Math.max(0, Math.min(1, (Number(sPct) || 0) / 100));
  const h = ((Number(hDeg) || 0) % 360 + 360) % 360;
  const C = sFrac > 0.001 ? oklchMaxChroma(L, h) * sFrac : 0;
  const [rLin, gLin, bLin] = oklchToLinRgb(L, C, h);
  const toHex2 = n => linToSrgbByte(n).toString(16).padStart(2, '0');
  return `#${toHex2(rLin)}${toHex2(gLin)}${toHex2(bLin)}`;
}

function hexToOklch(hex){
  const h = normHex(hex, '#000000');
  const srgbToLin = v => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const r = srgbToLin(parseInt(h.slice(1, 3), 16));
  const g = srgbToLin(parseInt(h.slice(3, 5), 16));
  const b = srgbToLin(parseInt(h.slice(5, 7), 16));
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const bVal = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  const C = Math.sqrt(a * a + bVal * bVal);
  const hDeg = C > 1e-5 ? ((Math.atan2(bVal, a) * 180 / Math.PI) % 360 + 360) % 360 : 0;
  const maxC = C > 1e-5 ? oklchMaxChroma(L, hDeg) : 0;
  const lPct = Math.max(0, Math.min(100, Math.round(L * 100)));
  const sPct = maxC > 1e-4 ? Math.max(0, Math.min(100, Math.round((C / maxC) * 100))) : 0;
  return { l: lPct, s: sPct, h: Math.round(hDeg), C };
}

function convertColorPaletteToParametric(pal){
  const keys = ['bg', 'low', 'low_mid', 'high_mid', 'high'];
  const parsed = {};
  for(const k of keys) parsed[k] = hexToOklch(pal[k]);
  // Pick anchor hue from the first clearly chromatic band
  let anchorHue = 210;
  for(const k of ['low_mid', 'low', 'high_mid', 'high', 'bg']){
    if(parsed[k].s >= 10 && parsed[k].l > 3 && parsed[k].l < 97){
      anchorHue = parsed[k].h;
      break;
    }
  }
  const slots = {};
  for(const k of keys){
    const o = parsed[k];
    const isNeutral = o.s < 8 || o.l <= 2 || o.l >= 98;
    let dh = ((o.h - anchorHue + 540) % 360) - 180;
    if(Math.abs(dh) < 2) dh = 0;
    slots[k] = isNeutral
      ? { mode: 'fixed', dh: 0, s: 0, l: o.l, hex: normHex(pal[k], '#ffffff') }
      : { mode: 'hue', dh: Math.round(dh), s: o.s, l: o.l, hex: '' };
  }
  const raw = {
    name: pal.name || 'Custom',
    kind: 'parametric',
    bg: pal.bg,
    low: pal.low,
    low_mid: pal.low_mid,
    high_mid: pal.high_mid,
    high: pal.high,
    alt: {},
    group: pal.group || '',
    variant_label: pal.variant_label || '',
    role_map: pal.role_map || 'normal',
    builtin: false,
    default_hue: anchorHue,
    slots,
  };
  return resolveParametricPalette(raw, anchorHue);
}

let _cachedParamHueTrack = '';
function buildParametricHueTrackGradient(){
  if(_cachedParamHueTrack) return _cachedParamHueTrack;
  const stops = [];
  for(let h = 0; h <= 360; h += 15){
    let bestL = 0.62, bestC = 0;
    for(let l = 0.42; l <= 0.90; l += 0.04){
      const c = oklchMaxChroma(l, h);
      if(c > bestC){ bestC = c; bestL = l; }
    }
    stops.push(oklchToHex(bestL * 100, 100, h));
  }
  _cachedParamHueTrack = `linear-gradient(90deg, ${stops.join(', ')})`;
  return _cachedParamHueTrack;
}
window.buildParametricHueTrackGradient = buildParametricHueTrackGradient;

function normalizeParamSlots(rawSlots){
  const out = {};
  const defaults = {
    bg: { mode: 'hue', dh: 0, s: 100, l: 14, hex: '' },
    low: { mode: 'hue', dh: 0, s: 100, l: 34, hex: '' },
    low_mid: { mode: 'hue', dh: 0, s: 100, l: 48, hex: '' },
    high_mid: { mode: 'hue', dh: 8, s: 100, l: 66, hex: '' },
    high: { mode: 'hue', dh: 12, s: 100, l: 84, hex: '' },
  };
  for(const k of ALL_SLOT_KEYS){
    const src = (rawSlots && typeof rawSlots === 'object' && rawSlots[k] && typeof rawSlots[k] === 'object') ? rawSlots[k] : defaults[k];
    const mode = ['hue', 'neutral', 'fixed'].includes(src.mode) ? src.mode : 'hue';
    const dh = Math.max(-180, Math.min(180, Number.isFinite(Number(src.dh)) ? Number(src.dh) : defaults[k].dh));
    const s = Math.max(0, Math.min(100, Number.isFinite(Number(src.s)) ? Number(src.s) : defaults[k].s));
    const l = Math.max(0, Math.min(100, Number.isFinite(Number(src.l)) ? Number(src.l) : defaults[k].l));
    const hex = normHex(src.hex, '');
    out[k] = { mode, dh, s, l, hex };
  }
  return out;
}

function resolveParametricSlotHex(slot, baseHue){
  if(!slot) return '#ffffff';
  if(slot.mode === 'fixed') return normHex(slot.hex, '#ffffff');
  if(slot.mode === 'neutral') return oklchToHex(slot.l ?? 50, 0, 0);
  return oklchToHex(slot.l ?? 50, slot.s ?? 75, (Number(baseHue) || 0) + (Number(slot.dh) || 0));
}

function resolveParametricPalette(pal, baseHue){
  if(!pal || pal.kind !== 'parametric') return pal;
  const h = normHue360(baseHue !== undefined && baseHue !== null ? baseHue : (pal.default_hue ?? 210));
  const slots = normalizeParamSlots(pal.slots);
  const bg = resolveParametricSlotHex(slots.bg, h);
  const low = resolveParametricSlotHex(slots.low, h);
  const low_mid = resolveParametricSlotHex(slots.low_mid, h);
  const high_mid = resolveParametricSlotHex(slots.high_mid, h);
  const high = resolveParametricSlotHex(slots.high, h);
  return {
    ...pal,
    kind: 'parametric',
    slots,
    resolved_hue: h,
    bg,
    low,
    low_mid,
    high_mid,
    high,
    colors: [low, low_mid, high_mid, high],
  };
}
window.resolveParametricPalette = resolveParametricPalette;

function normalizePaletteObj(raw){
  if(!raw || typeof raw !== 'object') return null;
  const kind = raw.kind === 'parametric' ? 'parametric' : 'color';
  const legacy = Array.isArray(raw.colors) ? raw.colors.filter(c => typeof c === 'string' && HEX6_RE.test(c.trim())).map(c => c.trim().toLowerCase()) : [];
  const pick = (i, fb) => legacy.length ? legacy[Math.min(i, legacy.length - 1)] : fb;
  const bg = normHex(raw.bg || raw.bgColor, pick(0, '#090b10'));
  const low = normHex(raw.low, pick(0, '#c2410c'));
  const low_mid = normHex(raw.low_mid, pick(legacy.length > 1 ? 1 : 0, '#ea580c'));
  const high_mid = normHex(raw.high_mid, pick(legacy.length > 2 ? 2 : legacy.length - 1, '#f0a336'));
  const high = normHex(raw.high, pick(legacy.length - 1, '#ffe08a'));
  const alt = {};
  if(raw.alt && typeof raw.alt === 'object'){
    for(const k of BAND_KEYS){
      if(typeof raw.alt[k] === 'string' && HEX6_RE.test(raw.alt[k].trim())){
        alt[k] = raw.alt[k].trim().toLowerCase();
      }
    }
  }
  const roll = (typeof raw.roll === 'number' && !Number.isNaN(raw.roll)) ? raw.roll : undefined;
  const default_hue = normHue360(raw.default_hue !== undefined ? raw.default_hue : 210);
  const slots = kind === 'parametric' ? normalizeParamSlots(raw.slots) : {};
  const obj = {
    name: String(raw.name || 'Custom').trim() || 'Custom',
    kind,
    bg,
    low,
    low_mid,
    high_mid,
    high,
    alt,
    group: String(raw.group || '').trim(),
    variant_label: String(raw.variant_label || '').trim(),
    role_map: String(raw.role_map || raw.roleMap || 'normal').trim() || 'normal',
    roll,
    builtin: !!raw.builtin,
    default_hue,
    slots,
    colors: [low, low_mid, high_mid, high],
  };
  if(kind === 'parametric'){
    const h = typeof raw.resolved_hue === 'number' ? normHue360(raw.resolved_hue) : default_hue;
    return resolveParametricPalette(obj, h);
  }
  return obj;
}

const DEFAULT_PALETTE_ROWS = [
  ['Warm Amber', '#240901', '#8a2b06', '#c2410c', '#f0a336', '#ffe08a'],
  ['Cold Steel', '#06101f', '#143866', '#1d4e89', '#5aa9e6', '#c9e4ff'],
  ['Neon Punch', '#1c051a', '#7e22ce', '#c026d3', '#ff2e88', '#ff8ad8'],
  ['Forest', '#062111', '#0f4d28', '#1f7a3f', '#5fbf6b', '#c7f2c1'],
  ['Violet Haze', '#100824', '#3b1475', '#5b21b6', '#8b5cf6', '#ddd6fe'],
  ['Sunset', '#240310', '#7c0a2b', '#b3123f', '#ff5e3a', '#ffb37a'],
  ['Aqua Acid', '#021c1c', '#065f5b', '#0d9488', '#2dd4bf', '#d9f99d'],
  ['Cyberpunk', '#06081f', '#1e3a8a', '#2563eb', '#ec4899', '#22d3ee'],
  ['Crimson Club', '#1a0006', '#6b0f1a', '#991b1b', '#ef4444', '#fecaca'],
  ['Ultraviolet', '#0d021f', '#4c1d95', '#7c3aed', '#d946ef', '#67e8f9'],
  ['Gold Rush', '#170d00', '#633808', '#a16207', '#eab308', '#fef08a'],
  ['Ice Mint', '#051d2e', '#0369a1', '#0284c7', '#38bdf8', '#a7f3d0'],
  ['Lava', '#140300', '#6e2208', '#c2410c', '#f97316', '#fde047'],
  ['Techno White', '#0d0d10', '#3f3f46', '#71717a', '#d4d4d8', '#ffffff'],
  ['Miami', '#121030', '#6d28d9', '#ec4899', '#f472b6', '#2dd4bf'],
  ['Disco', '#160829', '#7c3aed', '#ec4899', '#fbbf24', '#22d3ee'],
  ['Emerald', '#011c16', '#065f46', '#047857', '#10b981', '#a7f3d0'],
  ['Police', '#07091f', '#cc0018', '#ff3b00', '#0044ff', '#00a6ff'],
  ['Fire & Ice', '#080d1a', '#cc1b00', '#ff7700', '#0066ff', '#00d9ff'],
  ['Laser Mint', '#140414', '#cc0066', '#ff4da6', '#00d4aa', '#00ff9d'],
  ['Solar Storm', '#140824', '#d94800', '#ffb700', '#6200ea', '#b347ff'],
  ['Toxic Voltage', '#0c031a', '#5ec400', '#00e676', '#7c00ff', '#d500f9'],
  ['Club Ember', '#1a040c', '#be123c', '#fb7185', '#0284c7', '#38bdf8'],
  ['Berghain Strobe', '#09090b', '#71717a', '#d4d4d8', '#b91c1c', '#ffffff'],
  ['Acid 303', '#021c1c', '#0f766e', '#14b8a6', '#a3e635', '#ecfccb'],
  ['Industrial Steel', '#0f172a', '#334155', '#64748b', '#f97316', '#fbbf24'],
  ['Dark Warehouse', '#09090b', '#3b0764', '#7e22ce', '#e11d48', '#fb7185'],
  ['Cold Laser', '#08121a', '#475569', '#94a3b8', '#06b6d4', '#e2e8f0'],
  ['Sodium Concrete', '#141417', '#3f3f46', '#71717a', '#ea580c', '#fdba74'],
  ['Hardgroove', '#180412', '#b91c1c', '#f97316', '#7c3aed', '#c084fc'],
  ['Subzero Pulse', '#080e1c', '#1e3a8a', '#1d4ed8', '#93c5fd', '#ffffff'],
  ['Deep Ember', '#240300', '#5c0800', '#991b00', '#e83b00', '#ff7a33'],
  ['Campfire', '#2b0500', '#7a0e00', '#b82400', '#ff6a00', '#ffb347'],
  ['Molten Gold', '#290a00', '#8c1e00', '#cc4400', '#ff9900', '#ffe066'],
  ['Smoldering Coal', '#1a0200', '#3d0400', '#7a1200', '#c42400', '#ff5722'],
  ['Sunset Ember', '#260300', '#6b0a00', '#b32400', '#ff4d00', '#ff944d'],
  ['Amber Glow', '#290700', '#731300', '#b83200', '#ff7b00', '#ffc266'],
  ['Nocturne Streetlamp', '#070b14', '#1a2f4b', '#3b5978', '#e8872a', '#ffd7a8'],
  ['Miss You Mist', '#0a0d12', '#2e3b4e', '#52657d', '#7a94a6', '#d9e6f2'],
  ['Vamp Noir', '#090408', '#3b0a1a', '#7a122c', '#b81d3a', '#ff8c42'],
  ['Abyssal Echo', '#020b12', '#063b4d', '#0b6e78', '#12a89d', '#7ef9ff'],
  ['Submerged Moss', '#030f0c', '#0b4236', '#137a5e', '#1fd190', '#c8fff0'],
  ['Midnight Surface', '#050816', '#162c6b', '#245294', '#3a7ca5', '#d6eeff'],
];

const DEFAULT_PARAMETRIC_PALETTES = [
  { name: 'Steel', default_hue: 215, slots: { bg: { mode: 'hue', dh: 0, s: 65, l: 14 }, low: { mode: 'hue', dh: 0, s: 72, l: 34 }, low_mid: { mode: 'hue', dh: 0, s: 80, l: 48 }, high_mid: { mode: 'hue', dh: 4, s: 78, l: 68 }, high: { mode: 'hue', dh: 6, s: 48, l: 88 } } },
  { name: 'Drift', default_hue: 185, slots: { bg: { mode: 'hue', dh: -14, s: 72, l: 13 }, low: { mode: 'hue', dh: -8, s: 82, l: 34 }, low_mid: { mode: 'hue', dh: 0, s: 88, l: 48 }, high_mid: { mode: 'hue', dh: 24, s: 88, l: 64 }, high: { mode: 'hue', dh: 44, s: 82, l: 82 } } },
  { name: 'Split', default_hue: 18, slots: { bg: { mode: 'hue', dh: 0, s: 58, l: 12 }, low: { mode: 'hue', dh: 0, s: 92, l: 46 }, low_mid: { mode: 'hue', dh: 20, s: 96, l: 56 }, high_mid: { mode: 'hue', dh: 180, s: 92, l: 54 }, high: { mode: 'hue', dh: -162, s: 92, l: 72 } } },
  { name: 'Triadic', default_hue: 275, slots: { bg: { mode: 'hue', dh: 0, s: 62, l: 14 }, low: { mode: 'hue', dh: 0, s: 88, l: 46 }, low_mid: { mode: 'hue', dh: 45, s: 92, l: 56 }, high_mid: { mode: 'hue', dh: 130, s: 92, l: 62 }, high: { mode: 'hue', dh: -135, s: 90, l: 74 } } },
  { name: 'Concrete', default_hue: 25, slots: { bg: { mode: 'neutral', dh: 0, s: 0, l: 14 }, low: { mode: 'neutral', dh: 0, s: 0, l: 34 }, low_mid: { mode: 'neutral', dh: 0, s: 0, l: 52 }, high_mid: { mode: 'hue', dh: 0, s: 94, l: 56 }, high: { mode: 'hue', dh: 12, s: 86, l: 78 } } },
  { name: 'Mania White', default_hue: 275, slots: { bg: { mode: 'hue', dh: 0, s: 85, l: 28 }, low: { mode: 'neutral', dh: 0, s: 0, l: 100 }, low_mid: { mode: 'neutral', dh: 0, s: 0, l: 100 }, high_mid: { mode: 'neutral', dh: 0, s: 0, l: 100 }, high: { mode: 'neutral', dh: 0, s: 0, l: 100 } } },
  { name: 'Mania Slate', default_hue: 310, slots: { bg: { mode: 'neutral', dh: 0, s: 0, l: 62 }, low: { mode: 'hue', dh: 0, s: 96, l: 56 }, low_mid: { mode: 'hue', dh: 0, s: 96, l: 56 }, high_mid: { mode: 'hue', dh: -42, s: 96, l: 52 }, high: { mode: 'hue', dh: -42, s: 96, l: 52 } } },
  { name: 'Ember', default_hue: 16, slots: { bg: { mode: 'hue', dh: -8, s: 86, l: 13 }, low: { mode: 'hue', dh: 0, s: 94, l: 28 }, low_mid: { mode: 'hue', dh: 10, s: 96, l: 42 }, high_mid: { mode: 'hue', dh: 22, s: 98, l: 54 }, high: { mode: 'hue', dh: 34, s: 96, l: 66 } } },
];

const PALETTES = [
  ...DEFAULT_PALETTE_ROWS.map(([name, bg, low, low_mid, high_mid, high]) =>
    normalizePaletteObj({ name, kind: 'color', bg, low, low_mid, high_mid, high, builtin: true })
  ),
  ...DEFAULT_PARAMETRIC_PALETTES.map(r =>
    normalizePaletteObj({ ...r, kind: 'parametric', builtin: true })
  ),
];

let applyBgEnabled = localStorage.getItem('ledfx_apply_bg') !== '0';
function syncApplyBgButtons(){
  const mainBtn = $('#applyBgBtn');
  if(mainBtn){
    mainBtn.classList.toggle('on', applyBgEnabled);
    mainBtn.setAttribute('aria-pressed', applyBgEnabled ? 'true' : 'false');
  }
  document.querySelectorAll('[data-apply-bg]').forEach(btn => {
    btn.classList.toggle('on', applyBgEnabled);
    btn.setAttribute('aria-pressed', applyBgEnabled ? 'true' : 'false');
  });
}
function isApplyBgEnabled(){ return applyBgEnabled; }
function toggleApplyBg(){
  applyBgEnabled = !applyBgEnabled;
  try{ localStorage.setItem('ledfx_apply_bg', applyBgEnabled ? '1' : '0'); }catch(e){}
  syncApplyBgButtons();
  toast(`Apply BG ${applyBgEnabled ? 'ON' : 'OFF'}`);
}
window.isApplyBgEnabled = isApplyBgEnabled;
window.toggleApplyBg = toggleApplyBg;
$('#applyBgBtn')?.addEventListener('click', toggleApplyBg);
syncApplyBgButtons();

function getPaletteGroupKey(p){
  return (p?.group && p.group.trim()) ? p.group.trim() : (p?.name || '');
}
function getPaletteGroups(kindFilter){
  const map = new Map();
  for(const p of PALETTES){
    if(kindFilter && (p.kind || 'color') !== kindFilter) continue;
    const key = getPaletteGroupKey(p);
    if(!map.has(key)) map.set(key, { key, displayName: key, kind: p.kind || 'color', items: [] });
    map.get(key).items.push(p);
  }
  const groups = [...map.values()];
  groups.forEach(g => {
    g.items.sort((a, b) => {
      const la = a.variant_label || a.name;
      const lb = b.variant_label || b.name;
      return la.localeCompare(lb, undefined, { sensitivity: 'base', numeric: true });
    });
  });
  groups.sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base', numeric: true }));
  return groups;
}
window.getPaletteGroups = getPaletteGroups;

const paramBaseHueByZone = {};
const paramHueTimers = {};
function getZoneActivePalette(zoneKey){
  const z = zoneKey || '';
  if(z) return getDeckCycle(z).pal || null;
  return curPalette || null;
}
function isZoneParametricActive(zoneKey){
  return getZoneActivePalette(zoneKey)?.kind === 'parametric';
}
function getParamBaseHue(zoneKey, fallbackHue){
  const z = zoneKey || '';
  if(z in paramBaseHueByZone) return paramBaseHueByZone[z];
  const active = getZoneActivePalette(z);
  if(active?.kind === 'parametric'){
    if(typeof active.resolved_hue === 'number') return normHue360(active.resolved_hue);
    return normHue360(active.default_hue ?? 210);
  }
  return normHue360(fallbackHue !== undefined ? fallbackHue : 210);
}
window.isZoneParametricActive = isZoneParametricActive;
window.getParamBaseHue = getParamBaseHue;

const palGroupActiveVariant = {};
function getActiveVariantForGroup(group, zoneKey){
  const zk = zoneKey || '__global__';
  const savedName = palGroupActiveVariant[zk]?.[group.key];
  if(savedName){
    const found = group.items.find(p => p.name === savedName);
    if(found) return found;
  }
  return group.items[0];
}
function rememberGroupVariant(pal, zoneKey){
  if(!pal) return;
  const zk = zoneKey || '__global__';
  const gk = getPaletteGroupKey(pal);
  if(!palGroupActiveVariant[zk]) palGroupActiveVariant[zk] = {};
  palGroupActiveVariant[zk][gk] = pal.name;
}

let palCycleSelected = null;
try{
  const savedPool = JSON.parse(localStorage.getItem('ledfx_cycle_pool') || 'null');
  if(Array.isArray(savedPool)) palCycleSelected = new Set(savedPool);
}catch(e){}
if(!palCycleSelected) palCycleSelected = new Set(getPaletteGroups().map(g => g.key));
function savePalCyclePool(){
  try{ localStorage.setItem('ledfx_cycle_pool', JSON.stringify([...palCycleSelected])); }catch(e){}
}

function isGroupInPool(group, pool){
  if(!pool) return false;
  if(pool.has(group.key)) return true;
  return group.items.some(p => pool.has(p.name));
}

function renderBandSegStyle(p, bandKey){
  const main = p[bandKey] || '#ffffff';
  const alt = p.alt?.[bandKey];
  if(alt) return `background:linear-gradient(135deg, ${main} 49%, ${alt} 51%)`;
  return `background:${main}`;
}

function renderPaletteBarsHtml(p){
  const labels = { low: 'Low', low_mid: 'Low-Mid', high_mid: 'High-Mid', high: 'High' };
  const segs = BAND_KEYS.map(k => {
    const tip = p.alt?.[k] ? `${labels[k]}: ${p[k]} / Alt: ${p.alt[k]}` : `${labels[k]}: ${p[k]}`;
    return `<span style="${renderBandSegStyle(p, k)}" title="${escHtml(tip)}"></span>`;
  }).join('');
  return `<div class="swatch-bars"><div class="strip2">${segs}</div><div class="bg-bar" style="background:${p.bg}" title="BG: ${escHtml(p.bg)}"></div></div>`;
}

function syncPaletteDisplay(){
  const mainPal = activeDeckId ? (getDeckCycle(activeDeckId).pal || null) : (curPalette || null);
  const mainGroup = mainPal ? getPaletteGroupKey(mainPal) : '';
  document.querySelectorAll('#palette .swatch, #paletteParam .swatch').forEach(el => {
    el.classList.toggle('cur', !!mainGroup && el.dataset.pgroup === mainGroup);
  });
  document.querySelectorAll('.lprev-card').forEach(card => {
    const did = card.dataset.deck;
    const deckPal = did ? (getDeckCycle(did).pal || null) : null;
    const deckGroup = deckPal ? getPaletteGroupKey(deckPal) : '';
    card.querySelectorAll('.lprev-pal .swatch, .lprev-pal-param .swatch').forEach(sw => {
      sw.classList.toggle('cur', !!deckGroup && sw.dataset.pgroup === deckGroup);
    });
  });
  if(typeof syncPaletteHueUI === 'function') syncPaletteHueUI();
}

const palOtherOpenByZone = {};
document.addEventListener('toggle', e => {
  const d = e.target;
  if(d && d.matches && d.matches('details.pal-other-details') && d.dataset.otherKey){
    palOtherOpenByZone[d.dataset.otherKey] = !!d.open;
  }
}, true);

function renderPaletteGridHtml(pool, activeName, idxAttr, zoneId, kindFilter){
  const moodSet = typeof getActiveMoodPaletteSet === 'function' ? getActiveMoodPaletteSet() : null;
  const pack = typeof getActiveGenrePack === 'function' ? getActiveGenrePack() : null;
  const groups = getPaletteGroups(kindFilter);
  const activePal = activeName ? PALETTES.find(p => p.name === activeName) : null;
  const activeGroupKey = activePal ? getPaletteGroupKey(activePal) : '';
  const zKey = zoneId || (activeDeckId || '');
  const hasZoneHue = zKey in paramBaseHueByZone;
  const zoneHue = hasZoneHue ? paramBaseHueByZone[zKey] : null;
  const swatchHtml = g => {
    const inPool = isGroupInPool(g, pool);
    const isCur = !!activeGroupKey && g.key === activeGroupKey;
    const rawPal = isCur && activePal ? activePal : getActiveVariantForGroup(g, zKey);
    const displayPal = rawPal?.kind === 'parametric'
      ? resolveParametricPalette(rawPal, zoneHue !== null ? zoneHue : rawPal.default_hue)
      : rawPal;
    const pIdx = PALETTES.indexOf(rawPal);
    const varLines = g.items.length > 1
      ? `<div class="pal-var-lines">${g.items.map(v => `<span class="pal-var-line ${v.name===rawPal.name?'on':''}" title="${escHtml(v.variant_label || v.name)}"></span>`).join('')}</div>`
      : '';
    const tip = g.items.length > 1
      ? `${g.displayName} (${rawPal.variant_label || rawPal.name}) — click active tile to cycle variants`
      : (rawPal?.kind === 'parametric' ? `${g.displayName} — Parametric recipe (Base Hue ${displayPal.resolved_hue}°)` : g.displayName);
    return `
    <div class="swatch ${isCur?'cur':''}" data-${idxAttr}="${pIdx}" data-pgroup="${escHtml(g.key)}" data-pkind="${escHtml(rawPal?.kind || 'color')}" role="button" tabindex="0" title="${escHtml(tip)}">
      <span class="cyc-pick ${inPool?'on':''}" data-cyc="${pIdx}" data-cyc-group="${escHtml(g.key)}" title="Include in palette cycle">${inPool?'✓':''}</span>
      ${renderPaletteBarsHtml(displayPal)}
      <div class="name">${escHtml(g.displayName)}</div>
      ${varLines}
    </div>`;
  };
  if(!moodSet){
    return groups.map(swatchHtml).join('');
  }
  const moodItems = [];
  const otherItems = [];
  let activeInOther = false;
  for(const g of groups){
    if(moodSet.has(g.key) || g.items.some(p => moodSet.has(p.name))){
      moodItems.push(swatchHtml(g));
    }else{
      otherItems.push(swatchHtml(g));
      if(activeGroupKey && g.key === activeGroupKey) activeInOther = true;
    }
  }
  if(!moodItems.length){
    return groups.map(swatchHtml).join('');
  }
  const packName = pack?.name || 'Pack';
  const hdrHtml = `<div class="pal-mood-hdr"><span>${escHtml(packName)} Mood (${moodItems.length})</span></div>`;
  const otherKey = `${zoneId || '__main__'}:${idxAttr || 'i'}:${kindFilter || 'all'}`;
  const isOtherOpen = (otherKey in palOtherOpenByZone) ? !!palOtherOpenByZone[otherKey] : activeInOther;
  const otherHtml = otherItems.length
    ? `<details class="pal-other-details" data-other-key="${escHtml(otherKey)}"${isOtherOpen ? ' open' : ''}><summary>Other (${otherItems.length})</summary><div class="pal-other-grid">${otherItems.join('')}</div></details>`
    : '';
  return hdrHtml + moodItems.join('') + otherHtml;
}
window.renderPaletteGridHtml = renderPaletteGridHtml;

function clickPaletteGroupTile(groupKey, zoneOverride){
  const group = getPaletteGroups().find(g => g.key === groupKey);
  if(!group || !group.items.length) return;
  const targetZone = zoneOverride !== undefined ? zoneOverride : (activeDeckId || '');
  const curZonePal = targetZone ? getDeckCycle(targetZone).pal : curPalette;
  const curGroup = curZonePal ? getPaletteGroupKey(curZonePal) : '';
  let nextPal;
  if(curGroup === group.key && group.items.length > 1){
    const curIdx = group.items.findIndex(p => p.name === curZonePal.name);
    nextPal = group.items[(curIdx + 1) % group.items.length];
  }else{
    nextPal = getActiveVariantForGroup(group, targetZone);
  }
  rememberGroupVariant(nextPal, targetZone);
  let palToApply = nextPal;
  if(nextPal.kind === 'parametric'){
    const liveHue = (targetZone in paramBaseHueByZone)
      ? paramBaseHueByZone[targetZone]
      : normHue360(nextPal.default_hue ?? 210);
    paramBaseHueByZone[targetZone] = liveHue;
    if(!targetZone){
      for(const id of Object.keys(layoutsCache || {})){
        if(layoutsCache[id]?.enabled !== false) paramBaseHueByZone[id] = liveHue;
      }
    }
    palToApply = resolveParametricPalette(nextPal, liveHue);
  }
  if(targetZone) getDeckCycle(targetZone).pal = palToApply;
  applyPalette(palToApply, false, zoneOverride, { userClick: true });
  renderPalettes();
  updateParametricSwatchPreviews(targetZone);
  if(typeof syncPalCycleUI === 'function') syncPalCycleUI();
  if(group.items.length > 1){
    multiPreviewKey = '';
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  }
}
window.clickPaletteGroupTile = clickPaletteGroupTile;

function updateParametricSwatchPreviews(zoneKey){
  const z = zoneKey || '';
  const updateContainer = (root, hueZone) => {
    if(!root) return;
    const hasHue = hueZone in paramBaseHueByZone;
    const hVal = hasHue ? paramBaseHueByZone[hueZone] : null;
    root.querySelectorAll('.swatch[data-pkind="parametric"]').forEach(sw => {
      const idx = Number(sw.dataset.i ?? sw.dataset.pi);
      const raw = PALETTES[idx];
      if(!raw || raw.kind !== 'parametric') return;
      const resolved = resolveParametricPalette(raw, hVal !== null ? hVal : raw.default_hue);
      const spans = sw.querySelectorAll('.strip2 span');
      BAND_KEYS.forEach((k, bi) => {
        if(spans[bi]) spans[bi].style.background = resolved[k];
      });
      const bgBar = sw.querySelector('.bg-bar');
      if(bgBar) bgBar.style.background = resolved.bg;
    });
  };
  const mainZone = activeDeckId || '';
  if(!z || z === mainZone){
    updateContainer($('#paletteParam'), mainZone);
  }
  document.querySelectorAll('.lprev-card').forEach(card => {
    const did = card.dataset.deck || '';
    if(!z || z === did){
      updateContainer(card.querySelector('.lprev-pal-param'), did);
    }
  });
}
window.updateParametricSwatchPreviews = updateParametricSwatchPreviews;

function extractLivePaletteForZone(zoneId){
  const ids = typeof targets === 'function' ? targets(zoneId || undefined) : Object.keys(virtualsCache || {});
  const activeIds = ids.filter(id => virtualsCache[id]?.active && virtualsCache[id]?.effect?.type);
  const runIds = activeIds.length ? activeIds : ids.filter(id => virtualsCache[id]?.effect?.type);
  const hexRe = /^#[0-9a-f]{6}$/i;
  const cols = [];
  let bgHex = null;
  const pushHex = c => {
    if(typeof c !== 'string') return;
    const norm = c.trim().toLowerCase();
    if(hexRe.test(norm) && !cols.includes(norm)) cols.push(norm);
  };
  const bgKeys = ['base_color', 'ember_color', 'background_color'];
  const keyOrder = [
    'color_lows','lows_color','color_low','low_band','edge_color','sub_color','wave_color',
    'tide_color','ripple_color','halo_color','filament_color','tube_color','tube_alt_color','element_2_color','color_mids','mids_color','color_mid','color_high_mid','mid_band','flash_alt_color',
    'flash_2_color','halo_mid_color','ripple_alt_color','snare_color','hat_color','spark_color','spark_2_color',
    'flash_color','accent_color','bloom_color','shimmer_color','color_high','high_color','high_band','color_peak','peak_color','color_max','center_color','kick_color','color'
  ];
  const bandSlots = {};
  const altSlots = {};
  const normHex = v => (typeof v === 'string' && hexRe.test(v.trim())) ? v.trim().toLowerCase() : null;
  for(const id of runIds){
    const effType = virtualsCache[id]?.effect?.type || '';
    const cfg = virtualsCache[id]?.effect?.config || {};
    if(!bgHex){
      for(const bk of bgKeys){
        const h = normHex(cfg[bk]);
        if(h){ bgHex = h; break; }
      }
    }
    if(effType === 'tube_fluorescent'){
      const setSlot = (trig, hex) => {
        if(!hex) return;
        const slot = bandSlotForTrigger(trig);
        if(!bandSlots[slot]) bandSlots[slot] = hex;
        pushHex(hex);
      };
      if((cfg.base_wave_mode || 'plasma_wave') !== 'flat'){
        const wb = cfg.wave_band || 'bass';
        setSlot(wb === 'none' ? 'low' : wb, normHex(cfg.wave_color));
      }
      const t1 = cfg.trigger_source || 'highs';
      setSlot(t1, normHex(cfg.tube_color));
      if(cfg.alt_tube_color){
        const altHex = normHex(cfg.tube_alt_color);
        const s1 = bandSlotForTrigger(t1);
        if(altHex && !altSlots[s1]) altSlots[s1] = altHex;
      }
      if(cfg.element_2_enabled !== false){
        const t2Raw = cfg.element_2_trigger || 'beat';
        const t2 = t2Raw === 'continuous' ? 'high_mids' : t2Raw;
        setSlot(t2, normHex(cfg.element_2_color));
      }
      if(cols.length >= 2) break;
      continue;
    }
    if(effType === 'scan_multi'){
      const setSlot = (slot, hex) => {
        if(!hex) return;
        if(!bandSlots[slot]) bandSlots[slot] = hex;
        pushHex(hex);
      };
      if(cfg.enable_low !== false) setSlot('low', normHex(cfg.color_low));
      if(cfg.enable_mid !== false) setSlot('low_mid', normHex(cfg.color_mid));
      if(cfg.enable_high_mid) setSlot('high_mid', normHex(cfg.color_high_mid));
      if(cfg.enable_high !== false) setSlot('high', normHex(cfg.color_high));
      if(cols.length >= 2) break;
      continue;
    }
    if(effType === 'tube_monolith_shadow'){
      const setSlot = (trig, hex) => {
        if(!hex) return;
        const slot = bandSlotForTrigger(trig);
        if(!bandSlots[slot]) bandSlots[slot] = hex;
        pushHex(hex);
      };
      const sh = normHex(cfg.shadow_color);
      if(sh && sh !== '#000000') setSlot(cfg.carve_trigger || 'lows', sh);
      if(cfg.spark_enabled !== false) setSlot(cfg.spark_trigger || 'highs', normHex(cfg.accent_color));
      if(cfg.spark_2_enabled) setSlot(cfg.spark_2_trigger || 'high_mids', normHex(cfg.spark_2_color));
      if(cols.length >= 2) break;
      continue;
    }
    if(effType === 'tube_interference'){
      const setSlot = (slot, hex) => {
        if(!hex) return;
        if(!bandSlots[slot]) bandSlots[slot] = hex;
        pushHex(hex);
      };
      setSlot('low', normHex(cfg.wave_a_color));
      setSlot('low_mid', normHex(cfg.pulse_color));
      setSlot('high_mid', normHex(cfg.wave_b_color));
      setSlot('high', normHex(cfg.grain_color));
      if(cols.length >= 2) break;
      continue;
    }
    for(const k of keyOrder){
      if(k in cfg) pushHex(cfg[k]);
      if(cols.length >= 4) break;
    }
    if(cols.length < 2 && typeof cfg.gradient === 'string' && typeof parseGradientStops === 'function'){
      const stops = parseGradientStops(cfg.gradient);
      if(stops.length >= 2){
        const idxs = stops.length <= 4
          ? stops.map((_, i) => i)
          : [0, Math.floor((stops.length - 1) / 3), Math.floor((stops.length - 1) * 2 / 3), stops.length - 1];
        for(const idx of idxs) pushHex(stops[idx]?.color);
      }
    }
    if(cols.length >= 2) break;
  }
  if(!cols.length && !bgHex) return null;
  const c0 = bandSlots.low || cols[0] || bgHex || '#c2410c';
  const c1 = bandSlots.low_mid || cols[1] || c0;
  const c2 = bandSlots.high_mid || cols[2] || c1;
  const c3 = bandSlots.high || cols[3] || c2;
  return normalizePaletteObj({ name: 'Live Colors', bg: bgHex || '#090b10', low: c0, low_mid: c1, high_mid: c2, high: c3, alt: altSlots });
}
window.extractLivePaletteForZone = extractLivePaletteForZone;

function renderPalettes(){
  const dc = activeDeckId ? getDeckCycle(activeDeckId) : null;
  const activeName = dc ? (dc.pal?.name || '') : (curPalette?.name || '');
  const pool = dc ? dc.pool : palCycleSelected;
  const colorBox = $('#palette');
  const paramBox = $('#paletteParam');
  if(colorBox) colorBox.innerHTML = renderPaletteGridHtml(pool, activeName, 'i', activeDeckId || '', 'color');
  if(paramBox) paramBox.innerHTML = renderPaletteGridHtml(pool, activeName, 'i', activeDeckId || '', 'parametric');
  document.querySelectorAll('#palette .swatch, #paletteParam .swatch').forEach(el=>el.addEventListener('click', e => {
    if(e.target.closest('.cyc-pick')) return;
    const gk = el.dataset.pgroup;
    if(gk) clickPaletteGroupTile(gk, undefined);
  }));
  document.querySelectorAll('#palette .cyc-pick, #paletteParam .cyc-pick').forEach(el=>el.addEventListener('click', e => {
    e.stopPropagation();
    const gk = el.dataset.cycGroup;
    if(!gk) return;
    const targetPool = activeDeckId ? getDeckCycle(activeDeckId).pool : palCycleSelected;
    if(targetPool.has(gk)) targetPool.delete(gk);
    else targetPool.add(gk);
    if(activeDeckId) multiPreviewKey = '';
    else savePalCyclePool();
    renderPalettes();
    if(typeof syncPalCycleUI === 'function') syncPalCycleUI();
  }));
}
function toGradientString(colors){
  const list = Array.isArray(colors) && colors.length ? colors : ['#ffffff'];
  const n = list.length;
  const stops = list.map((c, i) => {
    const s = String(c ?? '').trim();
    let r = 255, g = 255, b = 255;
    let m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(s);
    if(m){
      r = parseInt(m[1].slice(0, 2), 16);
      g = parseInt(m[1].slice(2, 4), 16);
      b = parseInt(m[1].slice(4, 6), 16);
    }else if((m = /^#([0-9a-f]{3})$/i.exec(s))){
      r = parseInt(m[1][0] + m[1][0], 16);
      g = parseInt(m[1][1] + m[1][1], 16);
      b = parseInt(m[1][2] + m[1][2], 16);
    }else if((m = /^rgba?\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)(?:\s*,\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+))?\s*\)$/i.exec(s))){
      r = Math.max(0, Math.min(255, Math.round(Number(m[1]))));
      g = Math.max(0, Math.min(255, Math.round(Number(m[2]))));
      b = Math.max(0, Math.min(255, Math.round(Number(m[3]))));
    }
    const pct = n === 1 ? 0 : (i / (n - 1) * 100).toFixed(2);
    return `rgb(${r}, ${g}, ${b}) ${pct}%`;
  }).join(', ');
  return `linear-gradient(90deg, ${stops})`;
}

function bandSlotForTrigger(trigger){
  const t = String(trigger || '').toLowerCase().trim();
  if(t === 'bass' || t === 'lows' || t === 'low') return 'low';
  if(t === 'beat' || t === 'low_mids' || t === 'low_mid') return 'low_mid';
  if(t === 'high_mids' || t === 'high_mid' || t === 'mids' || t === 'mid') return 'high_mid';
  if(t === 'highs' || t === 'high' || t === 'any_onset') return 'high';
  return 'low_mid';
}
function mapBandSlot(slot, roleMap){
  if(roleMap === 'reverse' || roleMap === 'accent'){
    if(slot === 'low') return 'high';
    if(slot === 'low_mid') return 'high_mid';
    if(slot === 'high_mid') return 'low_mid';
    if(slot === 'high') return 'low';
  }
  return slot;
}
function pickBandColor(pal, trigger, roleMap){
  const slot = mapBandSlot(bandSlotForTrigger(trigger), roleMap);
  return pal[slot] || pal.low_mid;
}
function pickAltColor(pal, trigger, roleMap){
  const slot = mapBandSlot(bandSlotForTrigger(trigger), roleMap);
  if(pal.alt?.[slot]) return pal.alt[slot];
  const autoSlot = AUTO_ALT_MAP[slot] || 'high';
  return pal[autoSlot] || pal.high;
}

const BASE_COLOR_TUBE_EFFECTS = new Set([
  'tube_beat_flash', 'tube_tide', 'tube_echo', 'tube_halo',
  'tube_fluorescent', 'tube_amp_glow', 'tube_reese_swell',
  'tube_break_relay', 'tube_band_play', 'tube_twinkle', 'tube_interference',
]);
const NO_BG_EFFECTS = new Set([
  'tube_monolith_shadow', 'singleColor', 'filter',
]);

function buildColorPatch(effType, effConfig, colors, opts){
  const pal = normalizePaletteObj(
    (opts && (opts.low || opts.bg || opts.colors)) ? opts : { colors }
  );
  if(!pal) return {};
  const props = { ...(effConfig || {}), ...(effectsSchema[effType]?.schema?.properties || {}) };
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const roleMap = opts?.role_map || opts?.roleMap || pal.role_map || 'normal';
  const applyBg = opts?.applyBg !== undefined ? !!opts.applyBg : applyBgEnabled;

  const cBg = pal.bg;
  const cLow = pickBandColor(pal, 'low', roleMap);
  const cLowMid = pickBandColor(pal, 'low_mid', roleMap);
  const cHighMid = pickBandColor(pal, 'high_mid', roleMap);
  const cHigh = pickBandColor(pal, 'high', roleMap);

  const bandColors = roleMap === 'reverse' || roleMap === 'accent'
    ? [pal.high, pal.high_mid, pal.low_mid, pal.low]
    : [pal.low, pal.low_mid, pal.high_mid, pal.high];
  const grad = toGradientString(bandColors);
  const patch = {};

  if(has('gradient')) patch.gradient = grad;
  if(has('use_gradient')) patch.use_gradient = true;
  if(has('power_gradient') && !Array.isArray(props.power_gradient?.enum)) patch.power_gradient = grad;
  if(opts?.roll !== undefined && opts.roll >= 0 && has('gradient_roll')) patch.gradient_roll = Number(opts.roll);

  // Background color: only for effects without their own base_color/ember_color (avoid double-adding in Effect.get_pixels),
  // and for gradient effects only when background_brightness > 10% (> 0.1)
  if(applyBg && has('background_color') && !BASE_COLOR_TUBE_EFFECTS.has(effType) && !NO_BG_EFFECTS.has(effType)){
    const isGradEff = has('gradient') || (has('power_gradient') && !Array.isArray(props.power_gradient?.enum));
    const bgBri = Number(effConfig?.background_brightness ?? props.background_brightness?.default ?? 1);
    if(!isGradEff || bgBri > 0.1){
      patch.background_color = cBg;
    }
  }

  // Generic / classic effect color fields
  if(has('color_lows')) patch.color_lows = cLow;
  if(has('color_mids')) patch.color_mids = cHighMid;
  if(has('color_high')) patch.color_high = cHigh;
  if(has('lows_color')) patch.lows_color = cLow;
  if(has('mids_color')) patch.mids_color = cHighMid;
  if(has('high_color')) patch.high_color = cHigh;
  if(has('color_low')) patch.color_low = cLow;
  if(has('color_high_mid')){
    if(has('color_mid')) patch.color_mid = cLowMid;
    patch.color_high_mid = cHighMid;
  }else if(has('color_mid')){
    patch.color_mid = cHighMid;
  }
  if(has('color_min')) patch.color_min = cLow;
  if(has('color_max')) patch.color_max = cHigh;
  if(has('color_peak')) patch.color_peak = cHigh;
  if(has('peak_color')) patch.peak_color = cHigh;
  if(has('sparks_color')) patch.sparks_color = cHigh;
  if(has('sparkle_color')) patch.sparkle_color = cHigh;
  if(has('low_band')) patch.low_band = cLow;
  if(has('mid_band')) patch.mid_band = cHighMid;
  if(has('high_band')) patch.high_band = cHigh;
  if(has('color_beat')) patch.color_beat = cLowMid;
  if(has('color_bar')) patch.color_bar = pickAltColor(pal, 'beat', roleMap);
  if(has('center_color')) patch.center_color = cHigh;
  if(has('edge_color')) patch.edge_color = cLow;
  if(has('color_scan')) patch.color_scan = cLowMid;
  if(has('strobe_color')) patch.strobe_color = cHigh;
  if(has('pixel_color')) patch.pixel_color = cHigh;
  if(has('hit_color')) patch.hit_color = cHigh;
  if(has('text_color')) patch.text_color = cHigh;
  if(has('color')) patch.color = cLowMid;
  if(has('flash_color')) patch.flash_color = cHigh;

  // Trigger-driven tube effect mappings
  if(effType === 'tube_beat_flash'){
    const t1 = effConfig?.trigger_source || 'beat';
    const t2 = effConfig?.flash_2_trigger || 'highs';
    if(applyBg) patch.base_color = cBg;
    patch.flash_color = pickBandColor(pal, t1, roleMap);
    patch.flash_alt_color = pickAltColor(pal, t1, roleMap);
    patch.flash_2_color = pickBandColor(pal, t2, roleMap);
  }else if(effType === 'tube_tide'){
    const tb = effConfig?.audio_band || 'lows';
    const ab = effConfig?.accent_band || 'highs';
    if(applyBg) patch.base_color = cBg;
    patch.tide_color = pickBandColor(pal, tb, roleMap);
    patch.accent_color = pickBandColor(pal, ab, roleMap);
  }else if(effType === 'tube_echo'){
    const rt = effConfig?.ripple_trigger || 'beat';
    const bt = effConfig?.bloom_trigger || 'highs';
    if(applyBg) patch.base_color = cBg;
    patch.ripple_color = pickBandColor(pal, rt, roleMap);
    patch.ripple_alt_color = pickAltColor(pal, rt, roleMap);
    patch.bloom_color = pickBandColor(pal, bt, roleMap);
  }else if(effType === 'tube_halo'){
    const hb = effConfig?.halo_band || 'lows';
    const cb = effConfig?.curtain_band || 'high_mids';
    const sb = effConfig?.shimmer_band || 'highs';
    if(applyBg) patch.base_color = cBg;
    patch.halo_color = pickBandColor(pal, hb, roleMap);
    patch.halo_mid_color = pickBandColor(pal, cb, roleMap);
    patch.shimmer_color = pickBandColor(pal, sb, roleMap);
  }else if(effType === 'tube_fluorescent'){
    const wb = effConfig?.wave_band || 'bass';
    const t1 = effConfig?.trigger_source || 'highs';
    const t2Raw = effConfig?.element_2_trigger || 'beat';
    const t2 = t2Raw === 'continuous' ? 'high_mids' : t2Raw;
    if(applyBg) patch.base_color = cBg;
    patch.wave_color = pickBandColor(pal, wb === 'none' ? 'low' : wb, roleMap);
    patch.tube_color = pickBandColor(pal, t1, roleMap);
    if(effConfig?.alt_tube_color) patch.tube_alt_color = pickAltColor(pal, t1, roleMap);
    if(effConfig?.element_2_enabled !== false){
      const sameSlot = bandSlotForTrigger(t2) === bandSlotForTrigger(t1);
      patch.element_2_color = sameSlot ? pickAltColor(pal, t2, roleMap) : pickBandColor(pal, t2, roleMap);
    }
  }else if(effType === 'tube_amp_glow'){
    const db = effConfig?.drive_band || 'low_mids';
    if(applyBg) patch.ember_color = cBg;
    patch.filament_color = pickBandColor(pal, db, roleMap);
    patch.bloom_color = cHighMid;
    patch.spark_color = cHigh;
  }else if(effType === 'tube_reese_swell'){
    if(applyBg) patch.base_color = cBg;
    patch.sub_color = cLow;
    patch.reese_color = cHighMid;
  }else if(effType === 'tube_break_relay'){
    if(applyBg) patch.base_color = cBg;
    patch.kick_color = cLowMid;
    patch.snare_color = cHighMid;
    patch.hat_color = cHigh;
  }else if(effType === 'tube_band_play'){
    const band = effConfig?.band || 'lows';
    if(applyBg) patch.base_color = cBg;
    patch.color = pickBandColor(pal, band, roleMap);
  }else if(effType === 'tube_twinkle'){
    if(applyBg) patch.base_color = cBg;
    patch.ring_color = cLowMid;
    patch.ring_alt_color = cHighMid;
    patch.twinkle_color = cHigh;
    patch.twinkle_alt_color = pickAltColor(pal, 'high', roleMap);
  }else if(effType === 'tube_monolith_shadow'){
    if(applyBg) patch.base_color = cBg;
    patch.accent_color = pickBandColor(pal, effConfig?.spark_trigger || 'highs', roleMap);
    if(effConfig?.spark_2_enabled){
      patch.spark_2_color = pickBandColor(pal, effConfig?.spark_2_trigger || 'high_mids', roleMap);
    }
    if(effConfig?.shadow_color && String(effConfig.shadow_color).toLowerCase() !== '#000000'){
      patch.shadow_color = pickBandColor(pal, effConfig?.carve_trigger || 'lows', roleMap);
    }
  }else if(effType === 'tube_interference'){
    if(applyBg) patch.base_color = cBg;
    patch.wave_a_color = cLow;
    patch.wave_b_color = cHighMid;
    patch.pulse_color = cLowMid;
    patch.grain_color = cHigh;
  }
  return patch;
}

const paletteApplyTokens = {};
const paletteHueShiftByZone = {};
const paletteHueBaseByZone = {};
const paletteHueTimers = {};

function getPaletteHueShift(zoneKey){
  return Number(paletteHueShiftByZone[zoneKey || ''] || 0);
}

function shiftHexHue(hex, deg){
  if(!deg || typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex.trim())) return hex;
  const [h, s, l] = hexToHsl(hex.trim());
  if(s < 2) return hex.trim().toLowerCase();
  return hslToHex(h + deg, s, l);
}

function shiftPaletteByHue(pal, deg){
  if(!pal || !deg) return pal;
  const shiftStr = s => typeof s === 'string' ? s.replace(/#[0-9a-f]{6}/gi, m => shiftHexHue(m, deg)) : s;
  const out = { ...pal };
  for(const k of ['bg', 'low', 'low_mid', 'high_mid', 'high']){
    if(typeof pal[k] === 'string') out[k] = shiftHexHue(pal[k], deg);
  }
  if(Array.isArray(pal.colors)){
    out.colors = pal.colors.map(c => shiftHexHue(c, deg));
  }
  if(pal.alt && typeof pal.alt === 'object'){
    const altOut = {};
    for(const [ak, av] of Object.entries(pal.alt)){
      altOut[ak] = shiftHexHue(av, deg);
    }
    out.alt = altOut;
  }
  if(typeof pal.grad === 'string') out.grad = shiftStr(pal.grad);
  return out;
}

function formatHueDeg(deg){
  const n = Math.round(Number(deg) || 0);
  return n > 0 ? `+${n}°` : `${n}°`;
}

function getZoneBasePaletteForHue(z){
  const dc = z ? getDeckCycle(z) : null;
  if(paletteHueBaseByZone[z]) return paletteHueBaseByZone[z];
  if(dc && dc.pal) return dc.pal;
  if(!z && curPalette) return curPalette;
  if(typeof extractLivePaletteForZone === 'function'){
    const live = extractLivePaletteForZone(z);
    if(live) return live;
  }
  return curPalette || PALETTES[0] || null;
}

function buildPaletteHueTrackGradient(pal){
  const candidates = [];
  if(pal){
    for(const k of ['low_mid', 'low', 'high_mid', 'high', 'bg']){
      if(typeof pal[k] === 'string' && /^#[0-9a-f]{6}$/i.test(pal[k].trim())) candidates.push(pal[k].trim());
    }
    if(Array.isArray(pal.colors)){
      for(const c of pal.colors){
        if(typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c.trim())) candidates.push(c.trim());
      }
    }
  }
  let anchor = null;
  let bestSat = 0;
  for(const hex of candidates){
    const [h, s, l] = hexToHsl(hex);
    if(s >= 12){ anchor = [h, s, l]; break; }
    if(s > bestSat){ bestSat = s; anchor = [h, s, l]; }
  }
  if(!anchor || anchor[1] < 2){
    return 'linear-gradient(90deg, #4b515e, #8d95a6, #4b515e)';
  }
  const h0 = anchor[0];
  const sPct = Math.round(Math.max(45, Math.min(80, anchor[1])));
  const lPct = Math.round(Math.max(42, Math.min(56, anchor[2])));
  const stops = [-180, -120, -60, 0, 60, 120, 180].map(off => {
    const hh = ((h0 + off) % 360 + 360) % 360;
    return `hsl(${Math.round(hh)}, ${sPct}%, ${lPct}%)`;
  });
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

function resetPaletteHueState(zoneKey){
  const z = zoneKey || '';
  clearTimeout(paletteHueTimers[z]);
  delete paletteHueTimers[z];
  paletteHueShiftByZone[z] = 0;
  delete paletteHueBaseByZone[z];
}

function syncPaletteHueUI(){
  const trackGrad = buildParametricHueTrackGradient();
  const applyBar = (bar, sl, val, rst, zoneKey) => {
    const active = getZoneActivePalette(zoneKey);
    const isParam = active?.kind === 'parametric';
    const defHue = normHue360(active?.default_hue ?? 210);
    const liveHue = isParam ? getParamBaseHue(zoneKey, defHue) : defHue;
    if(bar) bar.classList.toggle('is-disabled', !isParam);
    if(sl){
      sl.disabled = !isParam;
      sl.style.background = trackGrad;
      if(Number(sl.value) !== liveHue) sl.value = String(liveHue);
    }
    if(val){
      val.textContent = isParam ? `${liveHue}°` : '—';
      val.classList.toggle('is-shifted', isParam);
    }
    if(rst) rst.disabled = !isParam || liveHue === defHue;
  };
  const mainZone = activeDeckId || (typeof mainTargetZone === 'string' ? mainTargetZone : '') || '';
  applyBar($('#palHueBar'), $('#palHueSlider'), $('#palHueVal'), $('#palHueReset'), mainZone);
  document.querySelectorAll('[data-pal-hue-bar]').forEach(bar => {
    const z = bar.dataset.palHueBar || '';
    applyBar(
      bar,
      bar.querySelector('[data-pal-hue-slider]'),
      bar.querySelector('[data-pal-hue-val]'),
      bar.querySelector('[data-pal-hue-reset]'),
      z
    );
  });
  if(typeof resolveBurstColor === 'function'){
    try{
      const updGrp = (container, zoneKey) => {
        if(!container) return;
        const hex = resolveBurstColor(zoneKey);
        container.querySelectorAll('.hit-burst').forEach(b => b.style.setProperty('--hit-tint', hex));
        container.querySelectorAll('[data-hit-burst-color]').forEach(inp => { inp.value = hex; });
      };
      updGrp($('#masterHitsBar'), '__master__');
      updGrp($('#hits'), activeDeckId || '__default__');
      document.querySelectorAll('.lprev-card[data-deck]').forEach(card => {
        updGrp(card.querySelector('.lprev-hits'), card.dataset.deck || '');
      });
    }catch(_){}
  }
}

function applyLivePaletteHueShift(zoneOverride, deg, immediate){
  if(guardLock()){ syncPaletteHueUI(); return; }
  const z = zoneOverride !== undefined ? zoneOverride : (activeDeckId || (typeof mainTargetZone === 'string' ? mainTargetZone : '') || '');
  const active = getZoneActivePalette(z);
  if(!active || active.kind !== 'parametric'){
    syncPaletteHueUI();
    return;
  }
  const nextHue = (deg === null || deg === undefined)
    ? normHue360(active.default_hue ?? 210)
    : normHue360(deg);
  paramBaseHueByZone[z] = nextHue;
  if(!z){
    for(const id of Object.keys(layoutsCache || {})){
      if(layoutsCache[id]?.enabled !== false) paramBaseHueByZone[id] = nextHue;
    }
  }
  syncPaletteHueUI();
  updateParametricSwatchPreviews(z);
  const run = () => {
    const resolved = resolveParametricPalette(active, nextHue);
    applyPalette(resolved, true, z, { fromParamHue: true });
  };
  clearTimeout(paramHueTimers[z]);
  if(immediate) run();
  else paramHueTimers[z] = setTimeout(run, 70);
}

async function applyPalette(p, quiet, zoneOverride, opts){
  if(!quiet && guardLock()) return;
  if(quiet && S.lock) return;
  const targetZone = zoneOverride !== undefined ? zoneOverride : (activeDeckId || (typeof mainTargetZone === 'string' ? mainTargetZone : '') || '');
  const tokKey = targetZone || '__global__';
  const tok = (paletteApplyTokens[tokKey] = (paletteApplyTokens[tokKey] || 0) + 1);
  if(p?.kind === 'parametric' && !opts?.fromParamHue){
    const h = typeof p.resolved_hue === 'number'
      ? normHue360(p.resolved_hue)
      : getParamBaseHue(targetZone, p.default_hue);
    paramBaseHueByZone[targetZone] = h;
    if(typeof p.resolved_hue !== 'number'){
      p = resolveParametricPalette(p, h);
    }
  }
  if(!opts?.fromHueShift && !opts?.fromParamHue){
    clearTimeout(paramHueTimers[targetZone]);
    delete paramHueTimers[targetZone];
    clearTimeout(paletteHueTimers[targetZone]);
    delete paletteHueTimers[targetZone];
    paletteHueShiftByZone[targetZone] = 0;
    paletteHueBaseByZone[targetZone] = p;
  }
  if(targetZone){
    getDeckCycle(targetZone).pal = p;
  }else{
    for(const [id, lp] of Object.entries(layoutsCache || {})){
      if(lp?.enabled !== false) getDeckCycle(id).pal = p;
    }
  }
  if(!targetZone || targetZone === activeDeckId){
    curPalette=p;
    if($('#stPal')) $('#stPal').textContent=p.name;
  }
  syncPaletteDisplay();
  if(!opts?.fromParamHue && typeof syncPalCycleUI === 'function') syncPalCycleUI();
  if(!quiet && p?.name){
    const pn = p.name.toLowerCase();
    if(opts?.userClick && Math.random() < 0.2){
      if(pn === 'police' && typeof window.triggerPoliceFlash === 'function') window.triggerPoliceFlash(2600);
      else if(pn === 'acid 303') (window.eggToast || toast)('TB-303 resonance: 100% 🎛️', 2600);
    }
    if(typeof window.setPaletteWeather === 'function'){
      const enabledDecks = Object.entries(layoutsCache || {})
        .filter(([, lp]) => lp?.enabled !== false)
        .map(([id]) => id);
      const names = enabledDecks.length
        ? enabledDecks.map(id => (getDeckCycle(id)?.pal?.name || '').toLowerCase()).filter(Boolean)
        : [pn];
      const allKnown = !enabledDecks.length || names.length === enabledDecks.length;
      const rules = [
        ['ice', /\b(ice|cold|frost|arctic|winter|glacier|snow|mint)\b/],
        ['lava', /\b(fire|lava|ember|inferno|coal|flame|campfire)\b/],
        ['rainbow', /\b(rainbow|disco|pride|spectrum|cyberpunk|miami|vapor|synth|retrowave|sunset)\b/],
        ['forest', /\b(forest|emerald|moss|jungle)\b/],
        ['ocean', /\b(ocean|sea|aqua|tide|coral|teal|lagoon)\b/],
        ['acid', /\b(acid|toxic|voltage|slime|radioactive)\b/],
        ['vamp', /\b(vamp|noir|crimson|blood|goth)\b/],
      ];
      const matched = (allKnown && names.length) ? rules.find(([, rx]) => names.every(n => rx.test(n))) : null;
      window.setPaletteWeather(matched ? matched[0] : '');
    }
  }
  if(!quiet){
    try{
      const vData = await api('/virtuals');
      if(vData?.virtuals || vData) virtualsCache = vData.virtuals || vData || virtualsCache;
    }catch(_e){}
    if(paletteApplyTokens[tokKey] !== tok) return;
  }
  let ok=0, skip=0;
  const targetIds = targets(zoneOverride).filter(id => virtualsCache[id]?.effect?.type);
  const activeIds = targetIds.filter(id => virtualsCache[id]?.active);
  const runIds = activeIds.length ? activeIds : targetIds;
  for(const id of runIds){
    if(paletteApplyTokens[tokKey] !== tok) return;
    const v = virtualsCache[id];
    const patch = buildColorPatch(v.effect.type, v.effect.config, p.colors, p);
    if(!Object.keys(patch).length){ skip++; continue; }
    const nextCfg = { ...(v.effect.config || {}), ...patch };
    try{
      let res;
      if(v.active){
        try{
          res = await api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({type:v.effect.type, config:patch})});
        }catch(_putErr){
          res = await api(`/virtuals/${id}/effects`, {method:'POST', body: JSON.stringify({type:v.effect.type, config:nextCfg})});
        }
      }else{
        res = await api(`/virtuals/${id}/effects`, {method:'POST', body: JSON.stringify({type:v.effect.type, config:nextCfg})});
      }
      v.effect.config = (res?.effect?.config && typeof res.effect.config === 'object') ? res.effect.config : nextCfg;
      v.active = true;
      activePalettePatch[id] = patch;
      ok++;
    }catch(e){
      console.error('applyPalette failed for', id, e);
      skip++;
    }
  }
  if(editingSceneId && runIds.some(id => id in sceneDraftVirtuals)){
    for(const id of runIds){
      if(sceneDraftVirtuals[id]?.config && activePalettePatch[id]){
        Object.assign(sceneDraftVirtuals[id].config, activePalettePatch[id]);
      }
    }
    const body = $('#sceneEditorBody');
    if(body){
      for(const id of runIds){
        const draft = sceneDraftVirtuals[id];
        if(!draft) continue;
        for(const [k, v] of Object.entries(activePalettePatch[id] || {})){
          const field = body.querySelector(`.se-field[data-vid="${CSS.escape(id)}"][data-key="${CSS.escape(k)}"]`);
          if(!field) continue;
          const inp = field.querySelector('[data-se-input]');
          if(inp){
            if(inp.type === 'checkbox') inp.checked = Boolean(v);
            else if(inp.type === 'range' && typeof updateSeFieldSliderValue === 'function') updateSeFieldSliderValue(field, v);
            else inp.value = String(v);
          }
          const gc = field.querySelector('[data-se-grad-canvas]');
          if(gc && typeof drawGradCanvas === 'function' && typeof parseGradientStops === 'function'){
            drawGradCanvas(gc, parseGradientStops(String(v)), -1, -1);
          }
          const colBtn = field.querySelector('.se-color-btn');
          if(colBtn) colBtn.style.background = String(v);
          const hexEl = field.querySelector('.se-color-hex');
          if(hexEl) hexEl.textContent = String(v);
        }
      }
    }
  }
  if(!quiet){
    if(ok === 0) toast(skip ? `${p.name}: ${skip} virtual(s) could not be updated` : 'No active virtuals found for this layout', true);
    else toast(skip ? `${p.name} applied to ${ok} virtual(s) (${skip} fixed-color skipped)` : `${p.name} applied`);
  }
}

// ---- Global speed / sensitivity (sliders removed; driven by Master Energy) ----
let speedT, sensT;
if($('#speedSlider')){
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
if($('#sensSlider')){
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

function scaleFromBase(prop, baseVal, val, inv){
  if(!prop || typeof prop !== 'object') return null;
  const min = typeof prop.minimum === 'number' ? prop.minimum : 0;
  const max = typeof prop.maximum === 'number' ? prop.maximum : 1;
  if(max <= min) return null;
  let b = typeof baseVal === 'number'
    ? baseVal
    : (typeof prop.default === 'number' ? prop.default : (min + (max - min) * 0.5));
  b = Math.max(min, Math.min(max, b));
  const v = Math.max(0, Math.min(1, Number(val)));
  if(Math.abs(v - 0.5) < 1e-4){
    return prop.type === 'integer' ? Math.round(b) : Number(b.toFixed(3));
  }
  if(b === 0){
    return scaleAroundDefault(prop, v, inv);
  }
  const mult = v >= 0.5
    ? Math.pow(2.8, (v - 0.5) / 0.5)
    : Math.pow(1 / 0.35, (v - 0.5) / 0.5);
  const raw = inv ? (b / mult) : (b * mult);
  const clamped = Math.max(min, Math.min(max, raw));
  return prop.type === 'integer' ? Math.round(clamped) : Number(clamped.toFixed(3));
}

function buildSpeedPatch(effType, val, baseCfg){
  const props = effectsSchema[effType]?.schema?.properties || {};
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const pick = (k, inv) => scaleFromBase(props[k], baseCfg?.[k], val, inv);
  const patch = {};
  for(const k of ['step_period','scroll_time','pulse_period','min_beat_gap']){
    if(has(k)){ const v = pick(k, true); if(v !== null) patch[k] = v; }
  }
  for(const k of [
    'speed','scroll_per_sec','gradient_speed','roll_speed','base_game_speed',
    'add_speed','wave_speed','element_2_speed','twist_speed','warmup_speed',
    'cooldown_speed','drift_speed','idle_speed','velocity','spawn_rate',
    'flicker_rate','sparkle_rate','strobe_rate','modulation_speed',
    'speed_option_1','attack_speed','release_speed'
  ]){
    if(has(k)){ const v = pick(k, false); if(v !== null) patch[k] = v; }
  }
  if(!Object.keys(patch).length){
    if(has('strobe_decay')){ const v = pick('strobe_decay', true); if(v !== null) patch.strobe_decay = v; }
    else if(has('decay')){ const v = pick('decay', true); if(v !== null) patch.decay = v; }
    else if(has('strobe_decay_rate')){ const v = pick('strobe_decay_rate', true); if(v !== null) patch.strobe_decay_rate = v; }
    else if(has('kick_decay') || has('snare_decay')){
      if(has('kick_decay')){ const v = pick('kick_decay', true); if(v !== null) patch.kick_decay = v; }
      if(has('snare_decay')){ const v = pick('snare_decay', true); if(v !== null) patch.snare_decay = v; }
    }
    else if(has('gradient_roll')){ const v = pick('gradient_roll', false); if(v !== null) patch.gradient_roll = v; }
  }
  return patch;
}

function buildDecayPatch(effType, val, baseCfg){
  const props = effectsSchema[effType]?.schema?.properties || {};
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const pick = (k, inv) => scaleFromBase(props[k], baseCfg?.[k], val, inv);
  const patch = {};
  for(const k of ['decay','flash_2_decay','base_decay','shadow_decay','spark_decay','spark_2_decay','strobe_decay','strobe_decay_rate','kick_decay','snare_decay','bass_decay_rate','sparks_decay_rate']){
    if(has(k)){ const v = pick(k, true); if(v !== null) patch[k] = v; }
  }
  return patch;
}

function buildElementsPatch(effType, val, baseCfg){
  const props = effectsSchema[effType]?.schema?.properties || {};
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

function buildBeatSkipPatch(effType, energy, baseCfg, restore){
  const props = effectsSchema[effType]?.schema?.properties || {};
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

function buildAmbiencePatch(effType, energy, baseCfg, opts, restore){
  const props = effectsSchema[effType]?.schema?.properties || {};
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

function buildSensPatch(effType, val, baseCfg){
  const props = effectsSchema[effType]?.schema?.properties || {};
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const patch = {};
  for(const k of [
    'reactivity','sensitivity','flash_2_sensitivity','element_2_sensitivity',
    'bloom_sensitivity','accent_sensitivity','multiplier','power_multiplier',
    'spin_multiplier','size_multiplication','speed_multiplication'
  ]){
    if(has(k)){ const v = scaleFromBase(props[k], baseCfg?.[k], val, false); if(v !== null) patch[k] = v; }
  }
  for(const k of ['lows_sensitivity','mids_sensitivity','high_sensitivity','threshold','threshold_lows','threshold_mids','sparkles_threshold','strobe_threshold']){
    if(has(k)){ const v = scaleFromBase(props[k], baseCfg?.[k], val, true); if(v !== null) patch[k] = v; }
  }
  return patch;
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

// ---- Hits (momentary & latchable Hold-to-FX pads via /api/virtuals_tools oneshot overlays & safe effect ramps) ----
const HITS = [
  { id:'hold-blackout', name:'Hold Blackout', short:'Blackout', kind:'hold-overlay', color:'#000000', cls:'hit-blackout', kbd:'Z', holdable:true },
  { id:'hold-dim',      name:'Hold Dim',      short:'Dim',      kind:'hold-dim',     cls:'hit-dim',     holdable:true },
  { id:'hold-blinder',  name:'Hold Blinder',  short:'Blinder',  kind:'hold-overlay', color:'#fff5e4', cls:'hit-blinder', kbd:'C', holdable:true },
  { id:'bloom',         name:'Bloom',         short:'Bloom',    kind:'oneshot',      color:'white', ramp:400, hold:100, fade:1200, cls:'hit-burst', holdable:false },
  { id:'punch',         name:'Palette Punch', short:'Punch',    kind:'punch',        cls:'hit-burst',   holdable:false },
  { id:'flash',         name:'Flash',         short:'Flash',    kind:'oneshot',      color:'white', ramp:10,  hold:150, fade:300,  cls:'hit-blinder', holdable:false },
  { id:'hold-strobe',   name:'Hold Strobe',   short:'Strobe',   kind:'strobe',       cls:'hit-strobe',  kbd:'X', holdable:true },
  { id:'buildup',       name:'Build Up',      short:'Build',    kind:'buildup',      cls:'hit-build',   kbd:'V', holdable:true },
  { id:'hit-scene',     name:'Hit Scene',     short:'Hit Scene',kind:'hit-scene',    cls:'hit-scene',   holdable:true },
];
const HIT_LATCH_SVG = '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M9.8 2.2l4 4-1.2 1.2-.9-.4-2.7 2.7.5 1.8-1.1 1.1-2.5-2.5-3.4 3.4-.9-.9 3.4-3.4-2.5-2.5 1.1-1.1 1.8.5 2.7-2.7-.4-.9 1.2-1.2z" fill="currentColor"/></svg>';
const DEFAULT_MASTER_VISIBLE_PADS = ['hold-blinder', 'bloom', 'punch', 'hold-strobe', 'buildup', 'hit-scene'];
const DEFAULT_LAYOUT_VISIBLE_PADS = ['hold-blackout', 'hold-dim', 'hold-blinder', 'bloom', 'punch', 'hold-strobe', 'hit-scene'];
const DEFAULT_VISIBLE_PADS = [...DEFAULT_MASTER_VISIBLE_PADS];
const DEFAULT_FX_SETTINGS = {
  strobeColor: '#ffffff',
  strobeUsePalette: false,
  strobeRate: '1/4b',
  strobeFeel: 'punch',
  strobeBri: 100,
  linkDmxStrobe: false,
  blinderColor: '#fff5e4',
  blinderBri: 100,
  blinderFadeMs: 220,
  blinderLinkDmx: false,
  dimLevel: 15,
  flashColor: 'white',
  flashCustomColor: '#ffffff',
  flashBri: 100,
  flashFadeMs: 300,
  bloomColor: 'white',
  bloomCustomColor: '#ffffff',
  bloomBri: 100,
  bloomFadeMs: 1200,
  punchSlot: 'high_mid',
  punchAuto: true,
  punchColor: '#e84a0c',
  punchBri: 100,
  punchFadeMs: 250,
  buildBars: 4,
  buildPulses: true,
  buildDropFlash: true,
  buildFireQueue: false,
  visiblePads: [...DEFAULT_VISIBLE_PADS],
};
const hitSnapshots = {}, hitIntervals = {}, hitPressTokens = {}, buildUpState = {}, hitHoldPending = {}, activeOverlayHolds = {}, activeHoldMeta = {}, latchedHits = {}, masterActiveZones = {};
const FX_SETTINGS_KEY = 'ledfx_fx_pad_settings_v2';
const HIT_SYNC_KEY = 'ledfx_hit_sync_v1';
let fxPadSettingsMap = (() => {
  try{
    const raw = JSON.parse(localStorage.getItem(FX_SETTINGS_KEY) || 'null');
    if(raw && typeof raw === 'object') return raw;
  }catch(e){}
  return {};
})();
let hitSyncMap = (() => {
  try{
    const raw = JSON.parse(localStorage.getItem(HIT_SYNC_KEY) || 'null');
    if(raw && typeof raw === 'object') return raw;
  }catch(e){}
  return {};
})();
let liveHitSettingsScope = '__default__';

function fxZoneKey(zoneOverride){
  if(zoneOverride === '__default__' || zoneOverride === '__master__') return '__default__';
  return zoneOverride || (typeof activeDeckId !== 'undefined' && activeDeckId) || (typeof mainTargetZone !== 'undefined' && mainTargetZone) || '__default__';
}
function getDefaultVisiblePads(zoneOverride){
  const k = fxZoneKey(zoneOverride);
  return (k && k !== '__default__') ? DEFAULT_LAYOUT_VISIBLE_PADS : DEFAULT_MASTER_VISIBLE_PADS;
}
function getFxPadSettings(zoneOverride){
  const k = fxZoneKey(zoneOverride);
  const defRaw = fxPadSettingsMap['__default__'] || {};
  const zoneRaw = (k && k !== '__default__') ? (fxPadSettingsMap[k] || {}) : {};
  const merged = { ...DEFAULT_FX_SETTINGS, ...defRaw, ...zoneRaw };
  if(k && k !== '__default__'){
    merged.visiblePads = Array.isArray(zoneRaw.visiblePads) ? zoneRaw.visiblePads : [...DEFAULT_LAYOUT_VISIBLE_PADS];
  }else{
    merged.visiblePads = Array.isArray(defRaw.visiblePads) ? defRaw.visiblePads : [...DEFAULT_MASTER_VISIBLE_PADS];
  }
  // Legacy compat: if punchAuto was explicitly false without punchSlot set
  if(zoneRaw.punchAuto === false && !zoneRaw.punchSlot) merged.punchSlot = 'custom';
  else if(defRaw.punchAuto === false && !defRaw.punchSlot && !zoneRaw.punchSlot) merged.punchSlot = 'custom';
  return merged;
}
function setFxPadSetting(zoneKey, field, val){
  const k = zoneKey || '__default__';
  if(!fxPadSettingsMap[k] || typeof fxPadSettingsMap[k] !== 'object') fxPadSettingsMap[k] = {};
  fxPadSettingsMap[k][field] = val;
  saveFxPadSettings();
}
function saveFxPadSettings(skipServer){
  try{ localStorage.setItem(FX_SETTINGS_KEY, JSON.stringify(fxPadSettingsMap)); }catch(e){}
  if(!skipServer && typeof queueSaveLiveSettings === 'function'){
    queueSaveLiveSettings({ hitSettings: fxPadSettingsMap });
  }
}
function isLayoutHitSynced(zoneId){
  if(!zoneId) return true;
  return hitSyncMap[zoneId] !== false;
}
function setLayoutHitSynced(zoneId, synced){
  if(!zoneId) return;
  hitSyncMap[zoneId] = !!synced;
  saveHitSyncMap();
}
function saveHitSyncMap(skipServer){
  try{ localStorage.setItem(HIT_SYNC_KEY, JSON.stringify(hitSyncMap)); }catch(e){}
  if(!skipServer && typeof queueSaveLiveSettings === 'function'){
    queueSaveLiveSettings({ hitSync: hitSyncMap });
  }
}
function getSyncedHitZones(){
  const enabled = Object.entries(layoutsCache || {})
    .filter(([, p]) => p && p.enabled !== false)
    .map(([id]) => id);
  if(!enabled.length) return [''];
  return enabled.filter(id => isLayoutHitSynced(id));
}
function isHitVisibleForZone(hitId, zoneId){
  const s = getFxPadSettings(zoneId || '__default__');
  const list = Array.isArray(s.visiblePads) ? s.visiblePads : DEFAULT_VISIBLE_PADS;
  return list.includes(hitId);
}
window.isLayoutHitSynced = isLayoutHitSynced;
window.setLayoutHitSynced = setLayoutHitSynced;
window.isHitVisibleForZone = isHitVisibleForZone;
window.getFxPadSettings = getFxPadSettings;

function applyLiveHitSettings(srv){
  if(!srv || typeof srv !== 'object') return;
  const srvHits = srv.hitSettings && typeof srv.hitSettings === 'object' ? srv.hitSettings : null;
  const srvSync = srv.hitSync && typeof srv.hitSync === 'object' ? srv.hitSync : null;
  const migKey = 'ledfx_hit_settings_migrated_v1';
  const alreadyMigrated = localStorage.getItem(migKey) === '1';
  const hasSrvHits = srvHits && Object.keys(srvHits).length > 0;
  const hasLocalHits = fxPadSettingsMap && Object.keys(fxPadSettingsMap).length > 0;
  if(hasSrvHits){
    fxPadSettingsMap = JSON.parse(JSON.stringify(srvHits));
    saveFxPadSettings(true);
    localStorage.setItem(migKey, '1');
  }else if(!alreadyMigrated && hasLocalHits && typeof queueSaveLiveSettings === 'function'){
    queueSaveLiveSettings({ hitSettings: fxPadSettingsMap });
    localStorage.setItem(migKey, '1');
  }else if(srvHits){
    fxPadSettingsMap = {};
    saveFxPadSettings(true);
    localStorage.setItem(migKey, '1');
  }
  if(srvSync){
    hitSyncMap = { ...srvSync };
    saveHitSyncMap(true);
  }
  cancelActiveHits();
  renderMasterHits();
  renderHits();
  if(typeof renderLiveHitSettingsUI === 'function') renderLiveHitSettingsUI();
  multiPreviewKey = '';
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
}
window.applyLiveHitSettings = applyLiveHitSettings;

function resolveZoneResolvedPalette(zoneId){
  let raw = null;
  try{
    raw = getZoneActivePalette(zoneId) || (typeof curPalette !== 'undefined' ? curPalette : null) || null;
  }catch(_){
    return null;
  }
  if(!raw) return null;
  if(raw.kind === 'parametric' && typeof resolveParametricPalette === 'function'){
    return resolveParametricPalette(raw, getParamBaseHue(zoneId || '', raw.default_hue ?? 210));
  }
  return typeof normalizePaletteObj === 'function' ? normalizePaletteObj(raw) : raw;
}
function resolveZonePaletteSlotColor(zoneId, slot){
  const p = resolveZoneResolvedPalette(zoneId);
  if(!p) return '#e84a0c';
  if(slot === 'low') return p.low || p.colors?.[0] || '#e84a0c';
  if(slot === 'low_mid') return p.low_mid || p.colors?.[1] || '#e84a0c';
  if(slot === 'high_mid') return p.high_mid || p.colors?.[2] || '#e84a0c';
  if(slot === 'high') return p.high || p.colors?.[3] || '#ffffff';
  return p.high_mid || p.colors?.[2] || p.colors?.[0] || '#e84a0c';
}
function resolveBurstColor(zoneId){
  const fxs = getFxPadSettings(zoneId === '__master__' ? '__default__' : zoneId);
  const slot = fxs.punchSlot || (fxs.punchAuto === false ? 'custom' : 'high_mid');
  if(slot === 'custom') return fxs.punchColor || '#e84a0c';
  return resolveZonePaletteSlotColor(zoneId === '__master__' ? '' : zoneId, slot);
}
function resolveHitModeColor(mode, customHex, zoneId){
  if(mode === 'warm') return '#fff5e4';
  if(mode === 'palette') return resolveZonePaletteSlotColor(zoneId, 'high_mid');
  if(mode === 'custom') return customHex || '#ffffff';
  return '#ffffff';
}
function getStrobeParams(zoneOverride){
  const s = getFxPadSettings(zoneOverride);
  const effBpm = bpm >= 30 ? bpm : 128;
  const r = s.strobeRate || '1/4b';
  let ms = 120;
  if(r === '1/2b') ms = Math.round(30000 / effBpm);
  else if(r === '1/4b') ms = Math.round(15000 / effBpm);
  else if(r === '1/8b') ms = Math.round(7500 / effBpm);
  else if(r === '3hz') ms = 333;
  else if(r === '6hz') ms = 167;
  else if(r === '10hz') ms = 100;
  else if(r === '14hz') ms = 71;
  ms = Math.max(50, ms);

  const feel = s.strobeFeel || 'punch';
  let ramp = 1, hold = 32, fade = 32;
  if(feel === 'sharp'){ ramp = 1; hold = 16; fade = 16; }
  else if(feel === 'wash'){ ramp = 5; hold = 65; fade = 95; }
  if(hold + fade >= ms){
    hold = Math.max(8, Math.floor(ms * 0.4));
    fade = Math.max(10, Math.floor(ms * 0.45));
  }
  const bri = Math.max(0.1, Math.min(1.0, (Number(s.strobeBri) || 100) / 100));
  return { ms, ramp, hold, fade, bri };
}
function renderDeckFxSettings(){
  renderMasterHits();
  renderHits();
}
function resolveHitZone(zoneOverride){
  return zoneOverride !== undefined ? zoneOverride : (activeDeckId || mainTargetZone || '');
}
function zoneHoldKey(effZone, effTarget){
  return `${effZone || 'all'}:${effTarget || 'All'}`;
}
function hitKey(h, zoneOverride){ return `${zoneOverride || 'main'}:${h.id || h.name}`; }
function zoneHoldSet(keyOrZone){
  const zk = (typeof keyOrZone === 'string' && keyOrZone.includes(':'))
    ? keyOrZone
    : zoneHoldKey(resolveHitZone(keyOrZone), S.target);
  if(!activeOverlayHolds[zk]) activeOverlayHolds[zk] = new Set();
  return activeOverlayHolds[zk];
}
function renderHitPadHtml(h, idx, opts){
  const o = opts || {};
  const label = o.compact ? (h.short || h.name) : h.name;
  const zoneForTip = o.zoneId || '';
  const hitSceneName = (h.kind === 'hit-scene' && typeof window.getHitSceneLabel === 'function')
    ? window.getHitSceneLabel(zoneForTip === '__master__' ? '' : zoneForTip)
    : '';
  const tipParts = [h.name];
  if(h.kbd && o.showKbd !== false) tipParts.push(`[${h.kbd}]`);
  if(h.holdable) tipParts.push('Hold or click pin to latch');
  if(hitSceneName) tipParts.push(`Scene: ${hitSceneName}`);
  const latchHtml = h.holdable
    ? `<span class="hit-latch-btn" role="button" tabindex="-1" title="Pin / Latch ${escHtml(h.name)}">${HIT_LATCH_SVG}</span>`
    : '';
  const kbdHtml = (h.kbd && o.showKbd) ? `<span class="hit-kbd">${escHtml(h.kbd)}</span>` : '';
  const dataAttr = o.dataAttr || 'data-i';
  const tintStyle = (h.id === 'bloom' || h.id === 'punch')
    ? ` style="--hit-tint:${escHtml(o.burstColor || resolveBurstColor(zoneForTip))}"`
    : '';
  return `<button type="button" class="hit-btn ${h.cls||''} ${o.compact?'is-compact':''}" ${dataAttr}="${idx}" data-hit-id="${escHtml(h.id)}"${tintStyle} title="${escHtml(tipParts.join(' · '))}">${kbdHtml}<span class="hit-lbl">${escHtml(label)}</span>${latchHtml}<span class="hit-prog"></span></button>`;
}
window.renderHitPadHtml = renderHitPadHtml;

function renderHitStripHtml(zoneId, opts){
  const o = opts || {};
  const settingsKey = (zoneId === '__master__' || !zoneId) ? '__default__' : zoneId;
  const visible = HITS.map((h, i) => ({ h, i })).filter(({ h }) => isHitVisibleForZone(h.id, settingsKey));
  const burstColor = resolveBurstColor(zoneId || '__default__');
  const out = [];
  let i = 0;
  while(i < visible.length){
    const cur = visible[i];
    if(cur.h.id === 'bloom' || cur.h.id === 'punch'){
      const groupItems = [];
      while(i < visible.length && (visible[i].h.id === 'bloom' || visible[i].h.id === 'punch')){
        groupItems.push(visible[i]);
        i++;
      }
      const btnsHtml = groupItems.map(item => renderHitPadHtml(item.h, item.i, { ...o, zoneId, burstColor })).join('');
      const pickerHtml = `<button type="button" class="hit-burst-color" data-hit-burst-color data-color="${escHtml(burstColor)}" style="background:${escHtml(burstColor)}" title="Shared color for Bloom &amp; Punch (click to pick)"></button>`;
      out.push(`<span class="hit-burst-group" data-burst-group>${btnsHtml}${pickerHtml}</span>`);
      continue;
    }
    out.push(renderHitPadHtml(cur.h, cur.i, { ...o, zoneId, burstColor }));
    i++;
  }
  return out.join('');
}
window.renderHitStripHtml = renderHitStripHtml;

function bindHitStripBurstPicker(container, zoneOverride){
  if(!container) return;
  container.querySelectorAll('[data-hit-burst-color]').forEach(el => {
    const stopOnly = e => { e.stopPropagation(); };
    el.addEventListener('pointerdown', stopOnly);
    el.addEventListener('pointerup', stopOnly);
    el.addEventListener('click', e => {
      e.stopPropagation();
      const scope = (zoneOverride === '__master__' || !zoneOverride) ? '__default__' : zoneOverride;
      const cur = el.dataset.color || resolveBurstColor(zoneOverride || '__default__');
      openPureColorPopover(el, cur, val => {
        el.dataset.color = val;
        el.style.background = val;
        setFxPadSetting(scope, 'punchSlot', 'custom');
        setFxPadSetting(scope, 'punchColor', val);
        const grp = el.closest('[data-burst-group]');
        grp?.querySelectorAll('.hit-burst').forEach(b => b.style.setProperty('--hit-tint', val));
        if(typeof renderLiveHitSettingsUI === 'function') renderLiveHitSettingsUI();
      });
    });
  });
}
window.bindHitStripBurstPicker = bindHitStripBurstPicker;

function bindHitPadEvents(btn, h, zoneOverride){
  if(!btn || !h) return;
  const key = hitKey(h, zoneOverride);
  const latchEl = btn.querySelector('.hit-latch-btn');
  if(latchEl){
    latchEl.addEventListener('pointerdown', e => {
      e.stopPropagation();
      e.preventDefault();
    });
    latchEl.addEventListener('pointerup', e => {
      e.stopPropagation();
      e.preventDefault();
    });
    latchEl.addEventListener('click', e => {
      e.stopPropagation();
      e.preventDefault();
      if(latchedHits[key]){
        delete latchedHits[key];
        btn.classList.remove('latched');
        latchEl.classList.remove('on');
        hitUp(h, btn, zoneOverride, true);
      }else{
        latchedHits[key] = true;
        btn.classList.add('latched');
        latchEl.classList.add('on');
        if(!btn.classList.contains('active')) hitDown(h, btn, zoneOverride);
      }
    });
  }
  const bloomColEl = btn.querySelector('[data-hit-bloom-color]');
  if(bloomColEl){
    const stopOnly = e => { e.stopPropagation(); };
    bloomColEl.addEventListener('pointerdown', stopOnly);
    bloomColEl.addEventListener('pointerup', stopOnly);
    bloomColEl.addEventListener('click', stopOnly);
    bloomColEl.addEventListener('input', e => {
      e.stopPropagation();
      const scope = (zoneOverride === '__master__' || !zoneOverride) ? '__default__' : zoneOverride;
      setFxPadSetting(scope, 'bloomColor', 'custom');
      setFxPadSetting(scope, 'bloomCustomColor', e.target.value);
      if(typeof renderLiveHitSettingsUI === 'function') renderLiveHitSettingsUI();
    });
  }
  btn.addEventListener('pointerdown', e => {
    if(e.target.closest('.hit-latch-btn') || e.target.closest('.hit-inline-color')) return;
    e.stopPropagation();
    if(latchedHits[key]){
      delete latchedHits[key];
      btn.classList.remove('latched');
      btn.querySelector('.hit-latch-btn')?.classList.remove('on');
      hitUp(h, btn, zoneOverride, true);
      return;
    }
    if(e.shiftKey && h.holdable){
      latchedHits[key] = true;
      btn.classList.add('latched');
      btn.querySelector('.hit-latch-btn')?.classList.add('on');
      hitDown(h, btn, zoneOverride);
      return;
    }
    try{ btn.setPointerCapture(e.pointerId); }catch(_){}
    hitDown(h, btn, zoneOverride);
  });
  btn.addEventListener('pointerup', e => {
    if(e.target.closest('.hit-latch-btn') || e.target.closest('.hit-inline-color')) return;
    e.stopPropagation();
    try{ if(btn.hasPointerCapture && btn.hasPointerCapture(e.pointerId)) btn.releasePointerCapture(e.pointerId); }catch(_){}
    if(!latchedHits[key]) hitUp(h, btn, zoneOverride);
  });
  btn.addEventListener('pointercancel', () => { if(!latchedHits[key]) hitUp(h, btn, zoneOverride); });
  btn.addEventListener('lostpointercapture', () => { if(!latchedHits[key]) hitUp(h, btn, zoneOverride); });
  btn.addEventListener('pointerleave', e => {
    if(!latchedHits[key] && !(btn.hasPointerCapture && btn.hasPointerCapture(e.pointerId))) hitUp(h, btn, zoneOverride);
  });
}
window.bindHitPadEvents = bindHitPadEvents;

function cancelActiveHits(){
  for(const k of Object.keys(latchedHits)) delete latchedHits[k];
  for(const btn of document.querySelectorAll('.hit-btn.active, .hit-btn.latched')){
    btn.classList.remove('latched');
    btn.querySelector('.hit-latch-btn')?.classList.remove('on');
    if(typeof btn._hitRelease === 'function'){
      btn._hitRelease();
    }else{
      btn.classList.remove('active');
      const prog = btn.querySelector('.hit-prog');
      if(prog) prog.style.width = '0%';
    }
  }
  for(const k of Object.keys(hitIntervals)){
    clearInterval(hitIntervals[k]);
    delete hitIntervals[k];
  }
  // Clean up any orphaned holds whose DOM buttons were replaced before release
  for(const [k, meta] of Object.entries(activeHoldMeta)){
    delete activeHoldMeta[k];
    if(meta?.linkedDmxStrobe){
      api('/dmx', { method: 'POST', body: JSON.stringify({ action: 'strobe', level: 0 }) }).catch(()=>{});
    }
    if(meta?.holdKey && activeOverlayHolds[meta.holdKey]){
      delete activeOverlayHolds[meta.holdKey];
      tool({ tool:'oneshot' }, 'PUT', meta.effZone, meta.useGlobalAll ? null : meta.ids).catch(()=>{});
    }
  }
  for(const [k, snap] of Object.entries(hitSnapshots)){
    delete hitSnapshots[k];
    if(snap && typeof snap === 'object'){
      for(const [id, bri] of Object.entries(snap)){
        api(`/virtuals/${id}/effects`, { method:'PUT', body: JSON.stringify({ config: { brightness: bri } }) }).catch(()=>{});
      }
    }
  }
  if(typeof endHitSceneHold === 'function') endHitSceneHold().catch(()=>{});
  for(const k of Object.keys(buildUpState)) delete buildUpState[k];
  for(const k of Object.keys(masterActiveZones)) delete masterActiveZones[k];
}
function renderMasterHits(){
  const box = $('#masterHitsBar');
  if(!box) return;
  box.innerHTML = renderHitStripHtml('__master__', { compact: true, showKbd: true, dataAttr: 'data-mi-hit' });
  box.querySelectorAll('.hit-btn').forEach(btn => {
    const h = HITS[Number(btn.dataset.miHit)];
    bindHitPadEvents(btn, h, '__master__');
  });
  bindHitStripBurstPicker(box, '__master__');
}
window.renderMasterHits = renderMasterHits;

function renderHits(){
  const el = $('#hits');
  if(!el) return;
  const z = activeDeckId || '__default__';
  el.innerHTML = renderHitStripHtml(z, { compact: false, showKbd: true, dataAttr: 'data-i' });
  el.querySelectorAll('.hit-btn').forEach(btn => {
    const h = HITS[Number(btn.dataset.i)];
    bindHitPadEvents(btn, h);
  });
  bindHitStripBurstPicker(el, z);
}
function activeHitVirtualIds(zoneOverride){
  return targets(zoneOverride).filter(id => virtualsCache[id]?.active);
}
async function tool(body, method, zoneOverride, explicitIds){
  const m = method || (body?.tool === 'oneshot' ? 'POST' : 'PUT');
  if(Array.isArray(explicitIds)){
    if(!explicitIds.length) return;
    await Promise.all(explicitIds.map(id=>api(`/virtuals_tools/${id}`, {method:m, body: JSON.stringify(body)}).catch(()=>{})));
    return;
  }
  if(explicitIds === null) return api('/virtuals_tools', {method:m, body: JSON.stringify(body)});
  const effZone = resolveHitZone(zoneOverride);
  if(!effZone && S.target==='All') return api('/virtuals_tools', {method:m, body: JSON.stringify(body)});
  const ids = activeHitVirtualIds(effZone);
  if(!ids.length) return;
  await Promise.all(ids.map(id=>api(`/virtuals_tools/${id}`, {method:m, body: JSON.stringify(body)}).catch(()=>{})));
}
function readHitSpeed(btn){
  const cardSpd = btn?.closest('.lprev-card')?.querySelector('[data-ctl="spd"]');
  if(cardSpd) return Number(cardSpd.value) / 100;
  if($('#speedSlider')) return Number($('#speedSlider').value) / 100;
  if(typeof getHypeMappedPcts === 'function' && typeof hypeState === 'object' && hypeState){
    const mapped = getHypeMappedPcts(hypeState.hype);
    if(mapped && Number.isFinite(mapped.speed)) return mapped.speed / 100;
  }
  return 0.55;
}
function readHitBri(btn, zoneOverride){
  const card = btn?.closest('.lprev-card') || (zoneOverride ? document.querySelector(`.lprev-card[data-deck="${CSS.escape(zoneOverride)}"]`) : null);
  const cardBri = card?.querySelector('[data-ctl="bri"]');
  const el = cardBri || $('#briSlider');
  return Number(el ? el.value : 80) / 100;
}
function syncHitSliders(spd01, bri01, btn, zoneOverride){
  const spdPct = Math.round(spd01 * 100);
  const briPct = Math.round(bri01 * 100);
  const card = btn?.closest('.lprev-card') || (zoneOverride ? document.querySelector(`.lprev-card[data-deck="${CSS.escape(zoneOverride)}"]`) : null);
  if(card){
    const spEl = card.querySelector('[data-ctl="spd"]'), spVal = card.querySelector('[data-val="spd"]');
    if(spEl) spEl.value = spdPct;
    if(spVal) spVal.textContent = spdPct + '%';
    const brEl = card.querySelector('[data-ctl="bri"]'), brVal = card.querySelector('[data-val="bri"]');
    if(brEl) brEl.value = briPct;
    if(brVal) brVal.textContent = briPct + '%';
  }
  if(!zoneOverride || zoneOverride === activeDeckId){
    if($('#speedSlider')) $('#speedSlider').value = spdPct;
    if($('#speedVal')) $('#speedVal').textContent = spdPct + '%';
    if($('#briSlider')) $('#briSlider').value = briPct;
    if($('#briVal')) $('#briVal').textContent = briPct + '%';
  }
}

async function hitDownSingleZone(h, key, tok, btn, effZone, isPrimaryProgress, burstColorOverride){
  const effTarget = S.target || 'All';
  const holdKey = zoneHoldKey(effZone, effTarget);
  const useGlobalAll = !effZone && effTarget === 'All';
  const capturedIds = useGlobalAll ? null : activeHitVirtualIds(effZone);
  const meta = { effZone, effTarget, holdKey, useGlobalAll, ids: capturedIds || [] };
  const fxs = getFxPadSettings(effZone);

  if(h.kind === 'oneshot'){
    const m = INT[S.int] || 1;
    const isBloom = h.id === 'bloom';
    const col = isBloom
      ? (burstColorOverride || resolveBurstColor(effZone))
      : resolveHitModeColor(fxs.flashColor, fxs.flashCustomColor, effZone);
    const bri = Math.max(0.1, Math.min(1.0, (Number(isBloom ? fxs.bloomBri : fxs.flashBri) || 100) / 100));
    const fade = Math.round((Number(isBloom ? fxs.bloomFadeMs : fxs.flashFadeMs) || h.fade) * m);
    await tool({ tool:'oneshot', color:col, ramp:h.ramp, hold:Math.round(h.hold*m), fade, brightness:bri }, 'POST', meta.effZone, meta.useGlobalAll ? null : meta.ids);
  }
  else if(h.kind === 'punch'){
    const c = burstColorOverride || resolveBurstColor(effZone);
    const bri = Math.max(0.1, Math.min(1.0, (Number(fxs.punchBri) || 100) / 100));
    const m = INT[S.int] || 1;
    const fade = Math.round((Number(fxs.punchFadeMs) || 250) * m);
    await tool({ tool:'oneshot', color:c, ramp:10, hold:Math.round(120*m), fade, brightness:bri }, 'POST', meta.effZone, meta.useGlobalAll ? null : meta.ids);
  }
  else if(h.kind === 'hold-overlay'){
    activeHoldMeta[key] = meta;
    const holdSet = zoneHoldSet(meta.holdKey);
    holdSet.add(key);
    const isBlinder = h.id === 'hold-blinder';
    const col = isBlinder ? (fxs.blinderColor || '#fff5e4') : (h.color || '#000000');
    const bri = isBlinder ? Math.max(0.1, Math.min(1.0, (Number(fxs.blinderBri) || 100) / 100)) : 1.0;
    meta.blinderColor = col;
    meta.blinderBri = bri;
    meta.blinderFadeMs = isBlinder ? Math.max(0, Number(fxs.blinderFadeMs) || 0) : 0;
    if(isBlinder && (fxs.blinderLinkDmx || fxs.linkDmxStrobe)){
      meta.linkedDmxStrobe = true;
      api('/dmx', { method: 'POST', body: JSON.stringify({ action: 'strobe', level: 255 }) }).catch(()=>{});
    }
    const p = tool({ tool:'oneshot', color:col, ramp:1, hold:60000, fade:1, brightness:bri }, 'POST', meta.effZone, meta.useGlobalAll ? null : meta.ids).catch(()=>{});
    hitHoldPending[key] = p;
    await p;
    if(hitHoldPending[key] === p) delete hitHoldPending[key];
  }
  else if(h.kind === 'hold-dim'){
    activeHoldMeta[key] = meta;
    const dimBri = Math.max(0.05, Math.min(0.6, (Number(fxs.dimLevel) || 15) / 100));
    const ids = activeHitVirtualIds(meta.effZone).filter(id => virtualsCache[id]?.effect?.type);
    const snap = {};
    for(const id of ids){
      const curB = virtualsCache[id]?.effect?.config?.brightness;
      snap[id] = typeof curB === 'number' ? curB : 1.0;
    }
    hitSnapshots[key] = snap;
    const p = Promise.all(ids.map(id =>
      api(`/virtuals/${id}/effects`, { method:'PUT', body: JSON.stringify({ config:{ brightness: dimBri } }) })
        .then(()=>{ patchVirtualConfigCache(id, { brightness: dimBri }); })
        .catch(()=>{})
    ));
    hitHoldPending[key] = p;
    await p;
    if(hitHoldPending[key] === p) delete hitHoldPending[key];
  }
  else if(h.kind === 'buildup'){
    activeHoldMeta[key] = meta;
    if(hitIntervals[key]){ clearInterval(hitIntervals[key]); delete hitIntervals[key]; }
    const bars = Number(fxs.buildBars) || 4;
    const effBpm = bpm >= 30 ? bpm : 128;
    const totalMs = (60000 / effBpm) * (bars * 4);
    const ids = activeHitVirtualIds(meta.effZone).filter(id => virtualsCache[id]?.effect?.type);
    const baseVirt = {};
    for(const id of ids){
      const eff = virtualsCache[id].effect;
      const cfg = eff.config || {};
      const restoreCfg = {};
      for(const k of Object.keys(buildSpeedPatch(eff.type, 0.5, cfg))){
        if(k in cfg) restoreCfg[k] = cfg[k];
      }
      if('brightness' in cfg) restoreCfg.brightness = cfg.brightness;
      baseVirt[id] = { type: eff.type, restoreCfg };
    }
    const st = buildUpState[key] = {
      startAt: Date.now(),
      totalMs,
      baseSpd: readHitSpeed(btn),
      baseBri: readHitBri(btn, meta.effZone),
      baseVirt,
      pct: 0,
      zoneOverride: meta.effZone,
      btn,
      lastPulseAt: 0,
      dropped: false,
      busy: false,
      pending: null,
      buildPulses: fxs.buildPulses !== false,
      buildDropFlash: fxs.buildDropFlash !== false,
      buildFireQueue: !!fxs.buildFireQueue,
    };
    hitIntervals[key] = setInterval(()=>{
      if(!btn.classList.contains('active') || hitPressTokens[key] !== tok){
        clearInterval(hitIntervals[key]);
        delete hitIntervals[key];
        return;
      }
      const now = Date.now();
      const pct = Math.min(1, (now - st.startAt) / st.totalMs);
      st.pct = pct;
      if(isPrimaryProgress){
        const prog = btn.querySelector('.hit-prog');
        if(prog) prog.style.width = (pct * 100).toFixed(1) + '%';
      }
      if(!st.dropped){
        const spd = st.baseSpd + (1 - st.baseSpd) * pct;
        const bri = Math.min(1, st.baseBri + (1 - st.baseBri) * (pct * 0.85));
        syncHitSliders(spd, bri, btn, meta.effZone);
        if(!st.busy){
          st.busy = true;
          const reqs = Object.entries(st.baseVirt).map(([id, info]) => {
            const patch = { ...buildSpeedPatch(info.type, spd), brightness: Number(bri.toFixed(3)) };
            return api(`/virtuals/${id}/effects`, { method:'PUT', body: JSON.stringify({ config: patch }) })
              .then(()=>{ patchVirtualConfigCache(id, patch); })
              .catch(()=>{});
          });
          st.pending = Promise.all(reqs).finally(()=>{ st.busy = false; });
        }
        if(st.buildPulses && pct >= 0.72 && now - st.lastPulseAt >= 280){
          st.lastPulseAt = now;
          tool({ tool:'oneshot', color:'white', ramp:5, hold:35, fade:80 }, 'POST', meta.effZone, meta.useGlobalAll ? null : meta.ids).catch(()=>{});
        }
        if(pct >= 1){
          st.dropped = true;
          clearInterval(hitIntervals[key]);
          delete hitIntervals[key];
          if(st.buildDropFlash){
            tool({ tool:'oneshot', color:'white', ramp:5, hold:160, fade:450 }, 'POST', meta.effZone, meta.useGlobalAll ? null : meta.ids).catch(()=>{});
          }
          if(st.buildFireQueue && isPrimaryProgress && typeof fireQueuedScene === 'function'){
            fireQueuedScene().catch(()=>{});
          }
        }
      }
    }, 200);
  }
  else if(h.kind === 'strobe'){
    activeHoldMeta[key] = meta;
    if(hitIntervals[key]){ clearInterval(hitIntervals[key]); delete hitIntervals[key]; }
    if(fxs.linkDmxStrobe){
      meta.linkedDmxStrobe = true;
      api('/dmx', { method: 'POST', body: JSON.stringify({ action: 'strobe', level: 255 }) }).catch(()=>{});
    }
    let stepIdx = 0;
    const fireStrobe = () => {
      const sNow = getFxPadSettings(meta.effZone);
      const sp = getStrobeParams(meta.effZone);
      const rp = resolveZoneResolvedPalette(meta.effZone);
      const palCols = (rp && Array.isArray(rp.colors) && rp.colors.length) ? rp.colors : ['#ffffff'];
      const col = sNow.strobeUsePalette ? palCols[(stepIdx++) % palCols.length] : (sNow.strobeColor || '#ffffff');
      tool({ tool:'oneshot', color:col, ramp:sp.ramp, hold:sp.hold, fade:sp.fade, brightness:sp.bri }, 'POST', meta.effZone, meta.useGlobalAll ? null : meta.ids).catch(()=>{});
    };
    const sp0 = getStrobeParams(meta.effZone);
    fireStrobe();
    hitIntervals[key] = setInterval(fireStrobe, sp0.ms);
  }
}

async function hitUpSingleZone(h, key, btn, effZone, isPrimaryProgress){
  const meta = activeHoldMeta[key] || (() => {
    const effTarget = S.target || 'All';
    const useGlobalAll = !effZone && effTarget === 'All';
    return {
      effZone,
      effTarget,
      holdKey: zoneHoldKey(effZone, effTarget),
      useGlobalAll,
      ids: useGlobalAll ? [] : activeHitVirtualIds(effZone),
    };
  })();
  delete activeHoldMeta[key];
  if(meta.linkedDmxStrobe){
    api('/dmx', { method: 'POST', body: JSON.stringify({ action: 'strobe', level: 0 }) }).catch(()=>{});
  }
  if(h.kind !== 'oneshot' && h.kind !== 'punch'){
    hitPressTokens[key] = (hitPressTokens[key] || 0) + 1;
  }
  if(h.kind === 'buildup'){
    if(hitIntervals[key]){ clearInterval(hitIntervals[key]); delete hitIntervals[key]; }
    const st = buildUpState[key];
    delete buildUpState[key];
    if(st){
      if(st.pending){ try{ await st.pending; }catch(_){} }
      let firedQueued = false;
      if(!st.dropped && st.pct >= 0.25){
        if(st.buildDropFlash){
          tool({ tool:'oneshot', color:'white', ramp:5, hold:160, fade:450 }, 'POST', meta.effZone, meta.useGlobalAll ? null : meta.ids).catch(()=>{});
        }
        if(st.buildFireQueue && isPrimaryProgress && typeof fireQueuedScene === 'function'){
          firedQueued = await fireQueuedScene().catch(()=>false);
        }
      }
      if(!firedQueued){
        syncHitSliders(st.baseSpd, st.baseBri, btn, meta.effZone);
        await Promise.all(Object.entries(st.baseVirt).map(([id, info]) => {
          const cfg = Object.keys(info.restoreCfg).length ? info.restoreCfg : { ...buildSpeedPatch(info.type, st.baseSpd), brightness: st.baseBri };
          return api(`/virtuals/${id}/effects`, { method:'PUT', body: JSON.stringify({ config: cfg }) })
            .then(()=>{ patchVirtualConfigCache(id, cfg); })
            .catch(()=>{});
        }));
      }
    }
  }
  else if(h.kind === 'hold-overlay'){
    const holdSet = zoneHoldSet(meta.holdKey);
    holdSet.delete(key);
    if(hitHoldPending[key]){
      try{ await hitHoldPending[key]; }catch(_){}
      delete hitHoldPending[key];
    }
    if(holdSet.size === 0){
      await tool({ tool:'oneshot' }, 'PUT', meta.effZone, meta.useGlobalAll ? null : meta.ids).catch(()=>{});
      if(h.id === 'hold-blinder' && meta.blinderFadeMs > 0){
        await tool({ tool:'oneshot', color:meta.blinderColor || '#fff5e4', ramp:1, hold:1, fade:meta.blinderFadeMs, brightness:meta.blinderBri ?? 1.0 }, 'POST', meta.effZone, meta.useGlobalAll ? null : meta.ids).catch(()=>{});
      }
    }
  }
  else if(h.kind === 'hold-dim'){
    const snap = hitSnapshots[key];
    delete hitSnapshots[key];
    if(hitHoldPending[key]){
      try{ await hitHoldPending[key]; }catch(_){}
      delete hitHoldPending[key];
    }
    if(snap){
      await Promise.all(Object.entries(snap).map(([id, b]) =>
        api(`/virtuals/${id}/effects`, { method:'PUT', body: JSON.stringify({ config:{ brightness: b } }) })
          .then(()=>{ patchVirtualConfigCache(id, { brightness: b }); })
          .catch(()=>{})
      ));
    }
  }
  else if(h.kind === 'strobe'){
    if(hitIntervals[key]){ clearInterval(hitIntervals[key]); delete hitIntervals[key]; }
    if(zoneHoldSet(meta.holdKey).size === 0){
      tool({ tool:'oneshot' }, 'PUT', meta.effZone, meta.useGlobalAll ? null : meta.ids).catch(()=>{});
    }
  }
}

async function hitDown(h, btn, zoneOverride){
  if(!h || !btn || btn.classList.contains('active')) return;
  const key = hitKey(h, zoneOverride);
  const tok = (hitPressTokens[key] = (hitPressTokens[key] || 0) + 1);
  btn.classList.add('active');
  btn._hitRelease = () => hitUp(h, btn, zoneOverride, true);
  if(h.kind === 'oneshot' || h.kind === 'punch'){
    await quantWait(S.qnt);
    if(hitPressTokens[key] !== tok) return;
    if(!btn.classList.contains('active')){
      btn.classList.add('active');
      setTimeout(()=>{ if(hitPressTokens[key] === tok) btn.classList.remove('active'); }, 150);
    }
  }
  try{
    if(zoneOverride === '__master__'){
      const zones = getSyncedHitZones();
      if(!zones.length){
        btn.classList.remove('active');
        delete latchedHits[key];
        btn.classList.remove('latched');
        btn.querySelector('.hit-latch-btn')?.classList.remove('on');
        toast('No layouts synced to Master Hits — toggle Sync on a layout card', true);
        return;
      }
      if(h.kind === 'hit-scene'){
        if(typeof startHitSceneHold === 'function'){
          const ok = await startHitSceneHold(zones);
          if(!ok){
            btn.classList.remove('active');
            delete latchedHits[key];
            btn.classList.remove('latched');
            btn.querySelector('.hit-latch-btn')?.classList.remove('on');
          }
        }
        return;
      }
      masterActiveZones[key] = zones;
      const masterBurstCol = (h.id === 'bloom' || h.id === 'punch') ? resolveBurstColor('__master__') : null;
      await Promise.all(zones.map((zid, idx) => {
        const subKey = `${key}::${zid || 'all'}`;
        hitPressTokens[subKey] = tok;
        return hitDownSingleZone(h, subKey, tok, btn, zid, idx === 0, masterBurstCol);
      }));
      return;
    }
    const effZone = resolveHitZone(zoneOverride);
    if(h.kind === 'hit-scene'){
      if(typeof startHitSceneHold === 'function'){
        const ok = await startHitSceneHold(effZone);
        if(!ok){
          btn.classList.remove('active');
          delete latchedHits[key];
          btn.classList.remove('latched');
          btn.querySelector('.hit-latch-btn')?.classList.remove('on');
        }
      }
      return;
    }
    await hitDownSingleZone(h, key, tok, btn, effZone, true);
  }catch(e){ toast(h.name + ' failed: ' + e.message, true); }
}

async function hitUp(h, btn, zoneOverride, forceRelease){
  if(!btn || !btn.classList.contains('active')) return;
  const key = hitKey(h, zoneOverride);
  if(!forceRelease && latchedHits[key]) return;
  delete latchedHits[key];
  btn.classList.remove('latched');
  btn.querySelector('.hit-latch-btn')?.classList.remove('on');
  btn.classList.remove('active');
  delete btn._hitRelease;
  const prog = btn.querySelector('.hit-prog');
  if(prog) prog.style.width = '0%';

  if(zoneOverride === '__master__'){
    if(h.kind === 'hit-scene'){
      if(typeof endHitSceneHold === 'function') await endHitSceneHold(['__master__']);
      return;
    }
    const zones = masterActiveZones[key] || getSyncedHitZones();
    delete masterActiveZones[key];
    await Promise.all(zones.map((zid, idx) => {
      const subKey = `${key}::${zid || 'all'}`;
      return hitUpSingleZone(h, subKey, btn, zid, idx === 0);
    }));
    return;
  }
  const effZone = resolveHitZone(zoneOverride);
  if(h.kind === 'hit-scene'){
    if(typeof endHitSceneHold === 'function') await endHitSceneHold(effZone);
    return;
  }
  await hitUpSingleZone(h, key, btn, effZone, true);
}

// ---- Live Settings: Per-Layout Hits & Hold-to-FX Configuration ----
function renderLiveHitSettingsUI(){
  const root = $('#liveHitSettingsRoot');
  if(!root) return;
  const layouts = Object.entries(layoutsCache || {}).filter(([, p]) => p && p.enabled !== false);
  if(liveHitSettingsScope !== '__default__' && !layouts.some(([id]) => id === liveHitSettingsScope)){
    liveHitSettingsScope = '__default__';
  }
  const scope = liveHitSettingsScope;
  const s = getFxPadSettings(scope);
  const isCustomLayout = scope !== '__default__' && fxPadSettingsMap[scope] && Object.keys(fxPadSettingsMap[scope]).length > 0;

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

  root.innerHTML = `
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
    </div>
    <div class="live-hit-grid">
      <div class="live-hit-box">
        <div class="live-hit-box-hdr">Hold Strobe</div>
        <div class="live-set-rows">
          <div class="live-set-row is-controls">
            <span class="live-set-lbl">Color</span>
            <div class="live-set-row-ctrl">
              <input type="color" data-hs="strobeColor" class="fx-color-in" value="${escHtml(s.strobeColor || '#ffffff')}">
              <button type="button" class="tgl ${s.strobeUsePalette?'on':''}" data-hs-tgl="strobeUsePalette">${s.strobeUsePalette?'Use Palette ON':'Use Palette'}</button>
              <button type="button" class="tgl ${s.linkDmxStrobe?'on':''}" data-hs-tgl="linkDmxStrobe">${s.linkDmxStrobe?'Link DMX ON':'Link DMX'}</button>
            </div>
          </div>
          <div class="live-set-row is-controls">
            <span class="live-set-lbl">Rate &amp; Feel</span>
            <div class="live-set-row-ctrl">
              <select data-hs="strobeRate">
                <option value="1/2b" ${s.strobeRate==='1/2b'?'selected':''}>1/2 Beat</option>
                <option value="1/4b" ${s.strobeRate==='1/4b'?'selected':''}>1/4 Beat</option>
                <option value="1/8b" ${s.strobeRate==='1/8b'?'selected':''}>1/8 Beat</option>
                <option value="3hz" ${s.strobeRate==='3hz'?'selected':''}>3 Hz</option>
                <option value="6hz" ${s.strobeRate==='6hz'?'selected':''}>6 Hz</option>
                <option value="10hz" ${s.strobeRate==='10hz'?'selected':''}>10 Hz</option>
                <option value="14hz" ${s.strobeRate==='14hz'?'selected':''}>14 Hz</option>
              </select>
              <select data-hs="strobeFeel">
                <option value="sharp" ${s.strobeFeel==='sharp'?'selected':''}>Sharp 16ms</option>
                <option value="punch" ${s.strobeFeel==='punch'?'selected':''}>Punch 32ms</option>
                <option value="wash" ${s.strobeFeel==='wash'?'selected':''}>Wash 95ms</option>
              </select>
            </div>
          </div>
          <label class="live-set-row">
            <span class="live-set-lbl">Brightness</span>
            <input type="range" data-hs-num="strobeBri" min="20" max="100" step="5" value="${Number(s.strobeBri)||100}">
            <span class="live-set-val" data-hs-val="strobeBri">${Number(s.strobeBri)||100}%</span>
          </label>
        </div>
      </div>

      <div class="live-hit-box">
        <div class="live-hit-box-hdr">Hold Blinder &amp; Hold Dim</div>
        <div class="live-set-rows">
          <div class="live-set-row is-controls">
            <span class="live-set-lbl">Blinder Color</span>
            <div class="live-set-row-ctrl">
              <input type="color" data-hs="blinderColor" class="fx-color-in" value="${escHtml(s.blinderColor || '#fff5e4')}">
              <button type="button" class="tgl ${s.blinderLinkDmx?'on':''}" data-hs-tgl="blinderLinkDmx">${s.blinderLinkDmx?'Link DMX ON':'Link DMX'}</button>
            </div>
          </div>
          <label class="live-set-row">
            <span class="live-set-lbl">Blinder Bri</span>
            <input type="range" data-hs-num="blinderBri" min="20" max="100" step="5" value="${Number(s.blinderBri)||100}">
            <span class="live-set-val" data-hs-val="blinderBri">${Number(s.blinderBri)||100}%</span>
          </label>
          <label class="live-set-row">
            <span class="live-set-lbl">Release Fade</span>
            <input type="range" data-hs-ms="blinderFadeMs" min="0" max="800" step="20" value="${Number(s.blinderFadeMs)??220}">
            <span class="live-set-val" data-hs-val="blinderFadeMs">${Number(s.blinderFadeMs)??220}ms</span>
          </label>
          <label class="live-set-row">
            <span class="live-set-lbl">Hold Dim Level</span>
            <input type="range" data-hs-num="dimLevel" min="5" max="50" step="5" value="${Number(s.dimLevel)||15}">
            <span class="live-set-val" data-hs-val="dimLevel">${Number(s.dimLevel)||15}%</span>
          </label>
        </div>
      </div>

      <div class="live-hit-box">
        <div class="live-hit-box-hdr">Build Up</div>
        <div class="live-set-rows">
          <div class="live-set-row is-controls">
            <span class="live-set-lbl">Duration</span>
            <div class="live-set-row-ctrl">
              <select data-hs-int="buildBars">
                <option value="2" ${Number(s.buildBars)===2?'selected':''}>2 Bars</option>
                <option value="4" ${Number(s.buildBars)===4?'selected':''}>4 Bars</option>
                <option value="8" ${Number(s.buildBars)===8?'selected':''}>8 Bars</option>
              </select>
            </div>
          </div>
          <div class="live-set-row is-controls">
            <span class="live-set-lbl">Extras</span>
            <div class="live-set-row-ctrl" style="flex-wrap:wrap">
              <button type="button" class="tgl ${s.buildPulses!==false?'on':''}" data-hs-tgl="buildPulses">Pre-Drop Pulses</button>
              <button type="button" class="tgl ${s.buildDropFlash!==false?'on':''}" data-hs-tgl="buildDropFlash">Drop Flash</button>
              <button type="button" class="tgl ${s.buildFireQueue?'on':''}" data-hs-tgl="buildFireQueue" title="Trigger queued scene when Build Up finishes or releases">Fire Queue</button>
            </div>
          </div>
        </div>
      </div>

      <div class="live-hit-box">
        <div class="live-hit-box-hdr">Bloom &amp; Punch (Shared Color)</div>
        <div class="live-set-rows">
          <div class="live-set-row is-controls">
            <span class="live-set-lbl">Shared Color</span>
            <div class="live-set-row-ctrl">
              <select data-hs="punchSlot">
                <option value="low" ${s.punchSlot==='low'?'selected':''}>Palette Low</option>
                <option value="low_mid" ${s.punchSlot==='low_mid'?'selected':''}>Palette Low-Mid</option>
                <option value="high_mid" ${s.punchSlot==='high_mid'?'selected':''}>Palette High-Mid</option>
                <option value="high" ${s.punchSlot==='high'?'selected':''}>Palette High</option>
                <option value="custom" ${s.punchSlot==='custom'?'selected':''}>Custom Color</option>
              </select>
              <input type="color" data-hs="punchColor" class="fx-color-in" value="${escHtml(s.punchColor || '#e84a0c')}" ${s.punchSlot==='custom'?'':'style="opacity:.45"'}>
            </div>
          </div>
          <label class="live-set-row">
            <span class="live-set-lbl">Punch Fade</span>
            <input type="range" data-hs-ms="punchFadeMs" min="80" max="800" step="20" value="${Number(s.punchFadeMs)||250}">
            <span class="live-set-val" data-hs-val="punchFadeMs">${Number(s.punchFadeMs)||250}ms</span>
          </label>
          <label class="live-set-row">
            <span class="live-set-lbl">Bloom Fade</span>
            <input type="range" data-hs-ms="bloomFadeMs" min="300" max="2500" step="50" value="${Number(s.bloomFadeMs)||1200}">
            <span class="live-set-val" data-hs-val="bloomFadeMs">${Number(s.bloomFadeMs)||1200}ms</span>
          </label>
        </div>
      </div>
    </div>
  `;

  // Bind scope selector pills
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
  // Visible pad toggles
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
  // Color & select inputs
  root.querySelectorAll('[data-hs]').forEach(el => {
    const field = el.dataset.hs;
    const isColor = el.tagName === 'INPUT' && el.type === 'color';
    const ev = el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener(ev, () => {
      setFxPadSetting(scope, field, el.value);
      if(field === 'strobeColor'){
        setFxPadSetting(scope, 'strobeUsePalette', false);
        el.style.opacity = '';
        const tgl = root.querySelector('[data-hs-tgl="strobeUsePalette"]');
        if(tgl){ tgl.classList.remove('on'); tgl.textContent = 'Palette OFF'; }
      }
      if(field === 'punchColor'){
        setFxPadSetting(scope, 'punchSlot', 'custom');
        el.style.opacity = '';
        const sel = root.querySelector('select[data-hs="punchSlot"]');
        if(sel) sel.value = 'custom';
      }
      if(field === 'punchSlot' || field === 'punchColor'){
        renderMasterHits();
        renderHits();
        multiPreviewKey = '';
        if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
      }
      if(!isColor && ev === 'change'){
        renderLiveHitSettingsUI();
      }
    });
    if(isColor){
      el.addEventListener('change', () => renderLiveHitSettingsUI());
    }
  });
  root.querySelectorAll('[data-hs-int]').forEach(el => {
    el.addEventListener('change', () => {
      setFxPadSetting(scope, el.dataset.hsInt, Number(el.value) || 4);
    });
  });
  root.querySelectorAll('[data-hs-tgl]').forEach(btn => {
    btn.addEventListener('click', () => {
      const field = btn.dataset.hsTgl;
      const cur = !!getFxPadSettings(scope)[field];
      setFxPadSetting(scope, field, !cur);
      renderLiveHitSettingsUI();
    });
  });
  root.querySelectorAll('[data-hs-num]').forEach(el => {
    const field = el.dataset.hsNum;
    el.addEventListener('input', () => {
      const v = Number(el.value);
      setFxPadSetting(scope, field, v);
      const valEl = root.querySelector(`[data-hs-val="${field}"]`);
      if(valEl) valEl.textContent = v + '%';
    });
  });
  root.querySelectorAll('[data-hs-ms]').forEach(el => {
    const field = el.dataset.hsMs;
    el.addEventListener('input', () => {
      const v = Number(el.value);
      setFxPadSetting(scope, field, v);
      const valEl = root.querySelector(`[data-hs-val="${field}"]`);
      if(valEl) valEl.textContent = v + 'ms';
    });
  });
}
window.renderLiveHitSettingsUI = renderLiveHitSettingsUI;

window.addEventListener('blur', cancelActiveHits);
document.addEventListener('visibilitychange', () => { if(document.hidden) cancelActiveHits(); });
document.addEventListener('keydown', e => {
  if(e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = (e.target?.tagName || '').toUpperCase();
  if(['INPUT','SELECT','TEXTAREA'].includes(tag) || e.target?.isContentEditable) return;
  if($('#pane-main')?.hidden) return;
  const k = (e.key || '').toLowerCase();
  const idx = HITS.findIndex(h => h.kbd && h.kbd.toLowerCase() === k);
  if(idx < 0) return;
  const h = HITS[idx];
  const onMain = !activeDeckId;
  if(onMain){
    const mBtn = document.querySelector(`#masterHitsBar .hit-btn[data-hit-id="${h.id}"]`);
    if(mBtn){ hitDown(h, mBtn, '__master__'); return; }
  }
  if($('#deckGridMain')?.hidden) return;
  const btn = document.querySelector(`#hits .hit-btn[data-hit-id="${h.id}"]`);
  if(btn) hitDown(h, btn);
});
document.addEventListener('keyup', e => {
  const k = (e.key || '').toLowerCase();
  const idx = HITS.findIndex(h => h.kbd && h.kbd.toLowerCase() === k);
  if(idx < 0) return;
  const h = HITS[idx];
  const mBtn = document.querySelector(`#masterHitsBar .hit-btn[data-hit-id="${h.id}"]`);
  if(mBtn && mBtn.classList.contains('active')){ hitUp(h, mBtn, '__master__'); return; }
  const btn = document.querySelector(`#hits .hit-btn[data-hit-id="${h.id}"]`);
  if(btn) hitUp(h, btn);
});

// Initial hit UI render deferred until after curPalette/deckCycleState initialize
queueMicrotask(() => {
  renderMasterHits();
  renderHits();
  renderLiveHitSettingsUI();
});
// ---- v3: status, macros, groups, quantize, scene-cycler, tabs, lab, diagnostics ----
const S={target:'All',qnt:'Now',int:'Normal',trans:'Cut',guard:true,lock:false};
const INT={Soft:.5,Normal:1,Peak:1.8};
const groups = JSON.parse(localStorage.getItem('ledfx_groups')||'{}');
let curPalette=PALETTES[0], lastScene='—', taps=[], bpm=0, beatRef=0, buildT=null;
let keepPaletteMap = {};
try{
  const parsed = JSON.parse(localStorage.getItem('ledfx_keep_palette_map') || '{}');
  if(parsed && typeof parsed === 'object') keepPaletteMap = parsed;
}catch(e){}
function isKeepPalette(deckId){
  const key = deckId || activeDeckId || '__global__';
  return Boolean(keepPaletteMap[key]);
}
function syncKeepPaletteUI(){
  const btn = $('#keepPaletteBtn');
  if(btn){
    const on = isKeepPalette(activeDeckId);
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  document.querySelectorAll('[data-keep-pal]').forEach(b => {
    const on = isKeepPalette(b.dataset.keepPal || '');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}
function toggleKeepPalette(deckId){
  const key = deckId || activeDeckId || '__global__';
  keepPaletteMap[key] = !keepPaletteMap[key];
  try{ localStorage.setItem('ledfx_keep_palette_map', JSON.stringify(keepPaletteMap)); }catch(e){}
  syncKeepPaletteUI();
  const label = (typeof layoutsCache === 'object' && layoutsCache[key]?.name) || key;
  toast(`${label}: Keep Palette ${keepPaletteMap[key] ? 'ON' : 'OFF'}`);
}
syncKeepPaletteUI();
$('#keepPaletteBtn')?.addEventListener('click', () => toggleKeepPalette(activeDeckId));
const callLog=[];
function logCall(path,method,status,ms){
  callLog.unshift(`${new Date().toLocaleTimeString()}  ${method.padEnd(5)} ${status}  ${ms}ms  ${path}`);
  if(callLog.length>60) callLog.pop();
  const el=$('#log'); if(el && !$('#pane-diag').hidden) el.textContent=callLog.join('\n');
}
function getDisabledOnlyLayoutVirtuals(){
  const enabledVirts = new Set();
  const disabledVirts = new Set();
  for(const prof of Object.values(layoutsCache || {})){
    const vids = Object.keys(prof?.virtuals || {});
    if(prof?.enabled !== false) vids.forEach(v => enabledVirts.add(v));
    else vids.forEach(v => disabledVirts.add(v));
  }
  enabledVirts.forEach(v => disabledVirts.delete(v));
  return disabledVirts;
}
function targets(zoneOverride){
  const zoneId = zoneOverride !== undefined ? zoneOverride : (activeDeckId || mainTargetZone);
  const deck = zoneId ? layoutsCache[zoneId] : null;
  const deckVirts = deck && deck.virtuals && Object.keys(deck.virtuals).length ? new Set(Object.keys(deck.virtuals)) : null;
  const disabledOnly = deckVirts ? null : getDisabledOnlyLayoutVirtuals();
  return Object.keys(virtualsCache).filter(id => (!deckVirts || deckVirts.has(id)) && (!disabledOnly || !disabledOnly.has(id)) && (S.target==='All' || groups[id]===S.target));
}
function guardLock(){ if(S.lock){ toast('Perform-Lock is ON — only hits are active', true); return true; } return false; }
function quantWait(mode){
  if(mode==='Now'||!bpm) return Promise.resolve();
  const unit=(60000/bpm)*(mode==='Bar'?4:16), now=Date.now();
  return new Promise(r=>setTimeout(r, unit-((now-(beatRef||now))%unit)));
}
// live audio energy meter (LedFx websocket, graph_update events)
let ws=null, wsReconnectT=null, wsWasDropped=false, lastAudio=0, lastWsMsg=0, runMax=0.0001, wsSeen=0, levels=null, energy=0;
let previewLive = true, viewMode = localStorage.getItem('ledfx_view_mode') || 'sim', visFrames = {}, visFrameAt = {}, virtualFrames = {}, virtualShapes = {}, virtualFrameAt = {}, previewRaf = 0;
function syncViewModeUI(){
  const btn = $('#viewModeBtn');
  if(!btn) return;
  const isSim = viewMode === 'sim';
  btn.classList.toggle('on', isSim);
  btn.textContent = isSim ? 'Sim View' : 'Real View';
}
syncViewModeUI();
$('#openLedfxUiBtn')?.addEventListener('click', ()=>{
  const h = HOST || ($('#host')?.value || '').trim().replace(/^https?:\/\//,'').replace(/\/+$/,'') || location.host;
  const proto = location.protocol === 'https:' ? 'https:' : 'http:';
  window.open(`${proto}//${h}/`, '_blank', 'noopener');
});
$('#viewModeBtn')?.addEventListener('click', ()=>{
  viewMode = viewMode === 'sim' ? 'real' : 'sim';
  localStorage.setItem('ledfx_view_mode', viewMode);
  syncViewModeUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
});
function decodeVisPixels(px, targetBuf){
  if(typeof px === 'string'){
    try{
      const bin = atob(px);
      const n3 = Math.floor(bin.length / 3) * 3;
      const out = (targetBuf instanceof Uint8Array && targetBuf.length === n3) ? targetBuf : new Uint8Array(n3);
      for(let i = 0; i < n3; i++) out[i] = bin.charCodeAt(i);
      return out;
    }catch(e){ return null; }
  }
  if(Array.isArray(px)){
    if(px.length === 3 && Array.isArray(px[0]) && px[0].length !== 3){
      const n = px[0].length;
      const n3 = n * 3;
      const out = (targetBuf instanceof Uint8Array && targetBuf.length === n3) ? targetBuf : new Uint8Array(n3);
      for(let i = 0; i < n; i++){
        const o = i * 3;
        out[o] = px[0][i]; out[o + 1] = px[1][i]; out[o + 2] = px[2][i];
      }
      return out;
    }
    const n = px.length;
    const n3 = n * 3;
    const out = (targetBuf instanceof Uint8Array && targetBuf.length === n3) ? targetBuf : new Uint8Array(n3);
    for(let i = 0; i < n; i++){
      const p = px[i], o = i * 3;
      if(p){ out[o] = p[0] || 0; out[o + 1] = p[1] || 0; out[o + 2] = p[2] || 0; }
    }
    return out;
  }
  return null;
}
let _visSubscribed = false;
function needsVisSubscription(){
  if(!previewLive || document.hidden) return false;
  if(typeof isPreviewVisible === 'function' && isPreviewVisible()) return true;
  if(typeof isLayoutPreviewVisible === 'function' && isLayoutPreviewVisible()) return true;
  if(typeof isVirtualsPreviewVisible === 'function' && isVirtualsPreviewVisible()) return true;
  if(typeof isDesignerPreviewVisible === 'function' && isDesignerPreviewVisible()) return true;
  return false;
}
function syncVisSubscription(force = false){
  if(!ws || ws.readyState !== 1){ _visSubscribed = false; return; }
  const want = needsVisSubscription();
  if(!force && want === _visSubscribed) return;
  _visSubscribed = want;
  if(want){
    ws.send(JSON.stringify({id:2,type:'subscribe_event',event_type:'visualisation_update',event_filter:{}}));
  }else{
    ws.send(JSON.stringify({id:2,type:'unsubscribe_event',event_type:'visualisation_update'}));
  }
}
document.addEventListener('visibilitychange', () => {
  syncVisSubscription();
  if(!document.hidden){
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
    if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
    if(typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview();
    if(typeof scheduleHeaderSpectrumDraw === 'function') scheduleHeaderSpectrumDraw();
  }
});
function findArr(o,d=0){
  if(Array.isArray(o)&&o.length>3&&typeof o[0]==='number') return o;
  if(o&&typeof o==='object'&&d<4) for(const k in o){ const r=findArr(o[k],d+1); if(r) return r; }
  return null;
}
function connectWS(){
  clearTimeout(wsReconnectT);
  if(ws){ const old=ws; ws=null; try{old.onclose=null; old.close();}catch(e){} }
  if(!HOST) return;
  const sock=new WebSocket(`ws://${HOST}/api/websocket`);
  ws=sock;
  sock.onopen=()=>{
    lastWsMsg = Date.now();
    setConnected(true);
    sock.send(JSON.stringify({id:1,type:'subscribe_event',event_type:'graph_update',event_filter:{},ack:true}));
    logCall('subscribe graph_update','WS','sent',0);
    _visSubscribed = false;
    if(needsVisSubscription()) syncVisSubscription(true);
    if(wsWasDropped){
      wsWasDropped=false;
      loadSchema()
        .then(() => Promise.all([loadLayouts(), loadScenes(), loadVirtuals(), loadAudioConfig(), loadDevices(), typeof loadGenrePacks === 'function' ? loadGenrePacks() : null, typeof loadLiveSettings === 'function' ? loadLiveSettings() : null]))
        .then(()=>{ if(typeof refreshSceneDesignerIfVisible === 'function') refreshSceneDesignerIfVisible(); })
        .catch(()=>{});
    }
  };
  sock.onmessage=ev=>{
    lastWsMsg = Date.now();
    let m; try{ m=JSON.parse(ev.data); }catch(e){ return; }
    const evtType = m.event_type || m.data?.event_type;
    if(evtType === 'visualisation_update'){
      const visId = m.vis_id ?? m.data?.vis_id;
      const isDev = m.is_device ?? m.data?.is_device;
      const rawPx = m.pixels ?? m.data?.pixels;
      const existingBuf = visId ? (isDev === false ? virtualFrames[visId] : visFrames[visId]) : null;
      const px = decodeVisPixels(rawPx, existingBuf);
      if(visId && px){
        const now = performance.now();
        if(isDev === false){
          virtualFrames[visId] = px;
          virtualShapes[visId] = m.shape ?? m.data?.shape ?? null;
          virtualFrameAt[visId] = now;
        }
        else{ visFrames[visId] = px; visFrameAt[visId] = now; }
        if(previewLive && typeof scheduleTubePreview === 'function') scheduleTubePreview();
        if(previewLive && typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
        if(previewLive && typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
        if(previewLive && typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview();
      }
      return;
    }
    if(wsSeen<8){ wsSeen++; logCall(ev.data.slice(0,160),'WS','msg',0); }
    const arr = Array.isArray(m.melbank)
      ? m.melbank
      : (Array.isArray(m.data?.melbank) ? m.data.melbank : findArr(m));
    if(!arr || !arr.length) return;
    let maxV = 0.0001, sumV = 0;
    for(let i = 0; i < arr.length; i++){
      const v = arr[i];
      if(v > maxV) maxV = v;
      sumV += v;
    }
    runMax = Math.max(0.25, Math.min(1.0, Math.max(runMax * 0.994, maxV)));
    if(!Array.isArray(levels) || levels.length !== 48) levels = new Array(48).fill(0);
    for(let i = 0; i < 48; i++){
      const a = arr[Math.floor((i / 48) * arr.length)];
      levels[i] = Math.min(1, a / runMax);
    }
    energy = sumV / arr.length / runMax; lastAudio = Date.now();
    if(typeof checkAudioPeakCycler === 'function') checkAudioPeakCycler(levels);
    const freqs = Array.isArray(m.frequencies) ? m.frequencies : (Array.isArray(m.data?.frequencies) ? m.data.frequencies : null);
    const detBpm = m.bpm ?? m.data?.bpm;
    if(autoBpm && typeof detBpm === 'number' && detBpm >= 30 && detBpm <= 240){
      const rounded = Math.round(detBpm);
      if(rounded !== bpm){ bpm = rounded; updateStatus(); }
    }
    const agcGain = m.agc_gain ?? m.data?.agc_gain;
    const melGain = m.mel_gain ?? m.data?.mel_gain;
    const audioVol = m.volume ?? m.data?.volume;
    if(typeof audioVol === 'number' && Number.isFinite(audioVol)) inputAmp = Math.max(0, Math.min(1, audioVol));
    const energyState = m.energy_state ?? m.data?.energy_state;
    const dropNow = Boolean(m.drop_now ?? m.data?.drop_now);
    const bassRatio = m.bass_ratio ?? m.data?.bass_ratio;
    const bassGateActive = m.bass_gate_active ?? m.data?.bass_gate_active;
    const bassShare = m.bass_share ?? m.data?.bass_share;
    const bassPunch = m.bass_punch ?? m.data?.bass_punch;
    const gateFlashScale = m.gate_flash_scale ?? m.data?.gate_flash_scale;
    updateSpectrumData(arr, freqs, { agcGain, melGain, audioVol, energyState, dropNow, bassRatio, bassGateActive, bassShare, bassPunch, gateFlashScale, detBpm });
    if(typeof updateBassGateBadge === 'function') updateBassGateBadge(bassGateActive);
    if(typeof handleEnergyTelemetry === 'function') handleEnergyTelemetry({ energyState, dropNow, bassRatio });
  };
  sock.onerror=()=>logCall('websocket error','WS','err',0);
  sock.onclose=()=>{
    if(ws===sock){
      setConnected(false);
      wsWasDropped=true;
      if(HOST){ logCall('websocket closed, reconnecting','WS','close',0); wsReconnectT=setTimeout(connectWS, 1000); }
    }
  };
}
let lastEnergyWidth = '', lastAudioText = '', inputAmp = 0, inputAmpSmooth = 0;
const eFillEl = $('#eFill'), stAudioEl = $('#stAudio');
setInterval(()=>{
  if(document.hidden) return;
  const on=Date.now()-lastAudio<2000;
  const target = on ? inputAmp : 0;
  const coeff = target > inputAmpSmooth ? 0.45 : 0.14;
  inputAmpSmooth += (target - inputAmpSmooth) * coeff;
  if(inputAmpSmooth < 0.002) inputAmpSmooth = 0;
  const wStr = Math.min(100, Math.round(inputAmpSmooth*1000)/10)+'%';
  if(eFillEl && wStr !== lastEnergyWidth){ lastEnergyWidth = wStr; eFillEl.style.width = wStr; }
  const aTxt = on
    ? 'live from LedFx'
    : (ws && ws.readyState === 1 ? 'connected, idle' : (ws && ws.readyState === 0 ? 'connecting…' : 'no stream'));
  if(stAudioEl && aTxt !== lastAudioText){ lastAudioText = aTxt; stAudioEl.textContent = aTxt; }
},60);
document.addEventListener('visibilitychange', () => {
  if(!document.hidden && HOST && (!ws || ws.readyState !== 1)){
    wsWasDropped = true;
    connectWS();
  }
});
// segmented controls
document.querySelectorAll('.seg').forEach(g=>g.addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return;
  g.querySelectorAll('button').forEach(x=>x.classList.toggle('on',x===b)); S[g.dataset.k]=b.textContent; updateStatus();
}));
// toggles
$('#guardBtn')?.addEventListener('click',e=>{ S.guard=!S.guard; e.target.classList.toggle('on',S.guard); e.target.textContent='Strobe Guard '+(S.guard?'ON':'OFF'); updateStatus(); });
$('#openHitLiveSettingsBtn')?.addEventListener('click',()=>{
  liveHitSettingsScope = activeDeckId || '__default__';
  const tabBtn = document.querySelector('#tabs button[data-t="live-settings"]');
  if(tabBtn) tabBtn.click();
  setTimeout(()=>{ $('#liveHitsCard')?.scrollIntoView({ behavior:'smooth', block:'start' }); }, 60);
});
$('#lockBtn').addEventListener('click',e=>{ S.lock=!S.lock; e.target.classList.toggle('on',S.lock); e.target.textContent='Perform-Lock '+(S.lock?'ON':'OFF'); document.body.classList.toggle('locked',S.lock); updateStatus(); });
$('#apBtn')?.addEventListener('click',()=>{ toggleSceneCycle(); });
// tap & auto tempo
let autoBpm = false;
let _bpmSyncT = null, _lastSyncedBpm = -1;
function syncActiveBpmToBackend(){
  const val = (typeof bpm === 'number' && bpm >= 30 && bpm <= 300) ? bpm : 0;
  if(val === _lastSyncedBpm) return;
  clearTimeout(_bpmSyncT);
  _bpmSyncT = setTimeout(() => {
    _lastSyncedBpm = val;
    api('/config', {method:'PUT', body:JSON.stringify({audio:{active_bpm: val}})}).catch(()=>{});
    if(typeof syncEqUI === 'function') syncEqUI();
  }, 250);
}
function syncBpmModeUI(){
  const b = $('#autoBpmBtn');
  if(b){
    b.classList.toggle('on', autoBpm);
    b.textContent = autoBpm ? 'Auto' : 'Tap';
  }
}
function tapBpm(){
  autoBpm = false; syncBpmModeUI();
  const now=Date.now(); if(taps.length&&now-taps[taps.length-1]>2000) taps=[]; taps.push(now); if(taps.length>6) taps.shift(); beatRef=now;
  if(taps.length>1){
    const raw = Math.round(60000/((taps[taps.length-1]-taps[0])/(taps.length-1)));
    bpm = Math.max(30, Math.min(240, raw));
    updateStatus();
    syncActiveBpmToBackend();
  }
}
$('#autoBpmBtn')?.addEventListener('click', e => {
  e.stopPropagation();
  autoBpm = !autoBpm;
  syncBpmModeUI();
  if(autoBpm){
    _lastSyncedBpm = -1;
    api('/config', {method:'PUT', body:JSON.stringify({audio:{active_bpm: 0}})}).catch(()=>{});
  } else {
    syncActiveBpmToBackend();
  }
  toast(autoBpm ? 'Auto BPM ON' : 'Manual Tap BPM');
});
$('#autoBpmBtn')?.addEventListener('keydown', e => { e.stopPropagation(); });
$('#stBpm')?.addEventListener('click', e => {
  e.stopPropagation();
  const inp = $('#stBpmInput'), lbl = $('#stBpm');
  if(!inp || !lbl) return;
  lbl.hidden = true;
  inp.hidden = false;
  inp.value = bpm || 120;
  inp.focus();
  inp.select();
});
function commitManualBpm(){
  const inp = $('#stBpmInput'), lbl = $('#stBpm');
  if(!inp || !lbl || inp.hidden) return;
  const v = Math.round(Number(inp.value));
  inp.hidden = true;
  lbl.hidden = false;
  if(Number.isFinite(v) && v >= 30 && v <= 240){
    autoBpm = false;
    bpm = v;
    syncBpmModeUI();
    updateStatus();
    syncActiveBpmToBackend();
  }
}
$('#stBpmInput')?.addEventListener('click', e => e.stopPropagation());
$('#stBpmInput')?.addEventListener('blur', commitManualBpm);
$('#stBpmInput')?.addEventListener('keydown', e => {
  e.stopPropagation();
  if(e.key === 'Enter'){ e.preventDefault(); commitManualBpm(); }
  else if(e.key === 'Escape'){
    e.preventDefault();
    const inp = $('#stBpmInput'), lbl = $('#stBpm');
    if(inp) inp.hidden = true;
    if(lbl) lbl.hidden = false;
  }
});
$('#tapBtn')?.addEventListener('click', tapBpm);
$('#stBpmBox')?.addEventListener('click', tapBpm);
$('#stBpmBox')?.addEventListener('keydown', e => {
  if(e.target !== e.currentTarget) return;
  if(e.key==='Enter'||e.key===' '){ e.preventDefault(); tapBpm(); }
});
let _lastBpmEgg = 0;
function checkBpmMilestone(val){
  const r = Math.round(val || 0);
  if(r === _lastBpmEgg) return;
  _lastBpmEgg = r;
  const fn = window.eggToast || toast;
  if(r === 174) fn('174 BPM — DnB license verified');
  else if(r === 140) fn('140 BPM — Techno / Dubstep sweet spot');
  else if(r === 69) fn('69 BPM — Nice.');
}
let _metronomeDone = false;
const _metTaps = [];
$('#tapBtn')?.addEventListener('click', () => {
  if(_metronomeDone) return;
  const now = performance.now();
  if(_metTaps.length && now - _metTaps[_metTaps.length - 1] > 2000) _metTaps.length = 0;
  _metTaps.push(now);
  if(_metTaps.length >= 8){
    const recent = _metTaps.slice(-8);
    const diffs = [];
    for(let i = 1; i < recent.length; i++) diffs.push(recent[i] - recent[i - 1]);
    const avg = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const maxDev = Math.max(...diffs.map(d => Math.abs(d - avg)));
    if(maxDev < 12){
      _metronomeDone = true;
      (window.eggToast || toast)('Human metronome 🎯');
    }
  }
});
$('#bpmDn')?.addEventListener('click',()=>{ autoBpm=false; syncBpmModeUI(); bpm = Math.max(30, (bpm || 120) - 1); updateStatus(); syncActiveBpmToBackend(); checkBpmMilestone(bpm); });
$('#bpmUp')?.addEventListener('click',()=>{ autoBpm=false; syncBpmModeUI(); bpm = Math.min(240, (bpm || 120) + 1); updateStatus(); syncActiveBpmToBackend(); checkBpmMilestone(bpm); });
// brightness
let briT; $('#briSlider').addEventListener('input',e=>{ $('#briVal').textContent=e.target.value+'%'; clearTimeout(briT); briT=setTimeout(async()=>{
  const patch = {brightness:e.target.value/100};
  for(const id of targets()){ if(!virtualsCache[id]?.active) continue; try{ await api(`/virtuals/${id}/effects`,{method:'PUT',body:JSON.stringify({config:patch})}); patchVirtualConfigCache(id, patch); }catch(err){} } },150); });
// macros
const DEFAULT_MACROS = [
  {n:'Warm Groove',    pal:'Warm Amber',   sp:0.50, se:0.60},
  {n:'Cold Breakdown', pal:'Cold Steel',   sp:0.25, se:0.45},
  {n:'Peak Stutter',   pal:'Neon Punch',   sp:0.90, se:0.85},
  {n:'Build Up',       pal:'Sunset',       sp:0.70, se:0.70},
  {n:'Tropical Flow',  pal:'Forest',       sp:0.45, se:0.55},
  {n:'Dark Techno',    pal:'Crimson Club', sp:0.65, se:0.80},
  {n:'Acid Rave',      pal:'Aqua Acid',    sp:0.82, se:0.78},
  {n:'Afterhours',     pal:'Violet Haze',  sp:0.30, se:0.40},
];
let MACROS = (() => {
  try{
    const saved = JSON.parse(localStorage.getItem('ledfx_vibe_macros') || 'null');
    if(Array.isArray(saved) && saved.length) return saved;
  }catch(e){}
  return DEFAULT_MACROS.map(m => ({...m}));
})();
function saveMacros(){
  try{ localStorage.setItem('ledfx_vibe_macros', JSON.stringify(MACROS)); }catch(e){}
}
function macroPalette(m){
  if(m.pal){
    const found = PALETTES.find(p => p.name === m.pal);
    if(found) return found;
  }
  if(typeof m.p === 'number' && PALETTES[m.p]) return PALETTES[m.p];
  return PALETTES[0];
}
function renderMacros(){
  $('#macros').innerHTML = MACROS.map((m,i) => {
    const pal = macroPalette(m);
    const title = `${pal.name} · Speed ${Math.round(m.sp*100)}% · Sens ${Math.round(m.se*100)}%`;
    return `<div class="macro-wrap"><button class="macro" data-i="${i}" title="${escHtml(title)}" style="background:linear-gradient(135deg,${pal.colors.join(',')})">${escHtml(m.n)}</button><button class="macro-del" data-del="${i}" title="Remove macro">&times;</button></div>`;
  }).join('');
  document.querySelectorAll('#macros .macro').forEach(b => b.addEventListener('click', async () => {
    if(guardLock()) return;
    const m = MACROS[b.dataset.i];
    if(!m) return;
    const pal = macroPalette(m);
    await quantWait(S.qnt);
    if($('#speedSlider')) $('#speedSlider').value = m.sp * 100;
    if($('#speedVal')) $('#speedVal').textContent = Math.round(m.sp * 100) + '%';
    if($('#sensSlider')) $('#sensSlider').value = m.se * 100;
    if($('#sensVal')) $('#sensVal').textContent = Math.round(m.se * 100) + '%';
    const z = activeDeckId || mainTargetZone || undefined;
    applyPalette(pal, false, z);
    setSpeed(m.sp, z);
    setSensitivity(m.se, z);
  }));
  document.querySelectorAll('#macros .macro-del').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    const idx = Number(b.dataset.del);
    MACROS.splice(idx, 1);
    saveMacros();
    multiPreviewKey = '';
    renderMacros();
  }));
}
$('#macroSaveBtn')?.addEventListener('click', async () => {
  const palName = curPalette?.name || PALETTES[0]?.name || 'Warm Amber';
  const mapped = (typeof getHypeMappedPcts === 'function' && typeof hypeState === 'object' && hypeState)
    ? getHypeMappedPcts(hypeState.hype)
    : null;
  const sp = $('#speedSlider') ? Number($('#speedSlider').value) / 100 : (mapped && Number.isFinite(mapped.speed) ? mapped.speed / 100 : 0.5);
  const se = $('#sensSlider') ? Number($('#sensSlider').value) / 100 : (mapped && Number.isFinite(mapped.sens) ? mapped.sens / 100 : 0.5);
  const name = await uiPrompt('Name for this Vibe Macro:', `${palName} ${Math.round(sp*100)}%`, { title: 'Save Vibe Macro', okText: 'Save' });
  if(!name || !name.trim()) return;
  MACROS.push({ n: name.trim(), pal: palName, sp, se });
  saveMacros();
  multiPreviewKey = '';
  renderMacros();
  toast(`Saved Vibe Macro "${name.trim()}"`);
});
$('#macroResetBtn')?.addEventListener('click', () => {
  MACROS = DEFAULT_MACROS.map(m => ({...m}));
  saveMacros();
  multiPreviewKey = '';
  renderMacros();
  toast('Restored default Vibe Macros');
});
// palette lab + color cycler
const DEFAULT_PALETTES = PALETTES.map(p => normalizePaletteObj(p));
function sortPalettes(){
  PALETTES.sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || ''), undefined, { sensitivity: 'base', numeric: true }));
}
sortPalettes();

function replacePalettesList(rawList){
  if(!Array.isArray(rawList) || !rawList.length) return;
  const prevGroupKeys = new Set(getPaletteGroups().map(g => g.key));
  PALETTES.length = 0;
  for(const item of rawList){
    const norm = normalizePaletteObj(item);
    if(norm) PALETTES.push(norm);
  }
  sortPalettes();
  // Ensure newly added groups are in the cycle pool by default (unless a Genre Pack owns the pool)
  const packDriven = typeof activeGenrePackId !== 'undefined' && typeof hypeState !== 'undefined'
    && hypeState?.packDrivePalettes && activeGenrePackId
    && genrePacksCache?.[activeGenrePackId]?.palettes?.length;
  if(!packDriven){
    for(const g of getPaletteGroups()){
      if(!prevGroupKeys.has(g.key)){
        palCycleSelected?.add(g.key);
        if(typeof deckCycleState !== 'undefined' && deckCycleState){
          for(const dc of Object.values(deckCycleState)){
            if(dc && dc.pool) dc.pool.add(g.key);
          }
        }
      }
    }
  }
  multiPreviewKey = '';
  renderPalettes();
  if(typeof renderMacros === 'function') renderMacros();
  if(typeof renderLabSavedPalettes === 'function') renderLabSavedPalettes();
  if(typeof renderParamLabSavedList === 'function') renderParamLabSavedList();
  if(typeof syncPalCycleUI === 'function') syncPalCycleUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
}

async function loadPalettes(){
  if(!HOST) return;
  try{
    const data = await api('/palettes');
    if(Array.isArray(data?.palettes) && data.palettes.length){
      replacePalettesList(data.palettes);
      // One-time migration of legacy localStorage custom palettes into config.json
      if(localStorage.getItem('ledfx_palettes_migrated_v1') !== '1'){
        try{
          const legacy = JSON.parse(localStorage.getItem('ledfx_custom_palettes') || '[]');
          if(Array.isArray(legacy) && legacy.length){
            const existing = new Set(PALETTES.map(p => p.name.toLowerCase()));
            for(const item of legacy){
              const norm = normalizePaletteObj(item);
              if(norm && !existing.has(norm.name.toLowerCase())){
                const res = await api('/palettes', { method: 'POST', body: JSON.stringify({ action: 'upsert', palette: norm }) });
                if(Array.isArray(res?.palettes)) replacePalettesList(res.palettes);
              }
            }
          }
          localStorage.setItem('ledfx_palettes_migrated_v1', '1');
        }catch(_migErr){}
      }
    }
  }catch(e){
    if(typeof logCall === 'function') logCall('loadPalettes: ' + e.message, 'GET', 'err', 0);
  }
}
window.loadPalettes = loadPalettes;

let labBgColor = '#240901';
let labBaseColors = ['#8a2b06','#c2410c','#f0a336','#ffe08a'];
let labAltColors = {}; // { low?: '#...', low_mid?: '#...', high_mid?: '#...', high?: '#...' }
let labEditingOrigName = '';

function hexToHsl(hex){
  let r=parseInt(hex.slice(1,3),16)/255, g=parseInt(hex.slice(3,5),16)/255, b=parseInt(hex.slice(5,7),16)/255;
  const max=Math.max(r,g,b), min=Math.min(r,g,b), l=(max+min)/2;
  let h=0, s=0;
  if(max!==min){
    const d=max-min;
    s = l>0.5 ? d/(2-max-min) : d/(max+min);
    h = max===r ? (g-b)/d + (g<b?6:0) : max===g ? (b-r)/d + 2 : (r-g)/d + 4;
    h *= 60;
  }
  return [h, s*100, l*100];
}
function hslToHex(h, s, l){
  h = ((h % 360) + 360) % 360;
  s = Math.max(0, Math.min(100, s)) / 100;
  l = Math.max(0, Math.min(100, l)) / 100;
  const a = s * Math.min(l, 1 - l);
  const f = n => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * c).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}
function shiftHexByLabHsl(hex){
  const dh = Number($('#labHue')?.value) || 0;
  const sm = (Number($('#labSat')?.value) || 100) / 100;
  const lm = (Number($('#labLight')?.value) || 100) / 100;
  if(dh === 0 && sm === 1 && lm === 1) return hex;
  const [h, s, l] = hexToHsl(hex);
  return hslToHex(h + dh, s * sm, l * lm);
}
function labColors(){
  return labBaseColors.map(shiftHexByLabHsl);
}
function buildLabPaletteObj(){
  const cols = labColors();
  const roll = Number($('#labRoll')?.value);
  const alt = {};
  for(const k of BAND_KEYS){
    if(labAltColors[k]) alt[k] = shiftHexByLabHsl(labAltColors[k]);
  }
  return normalizePaletteObj({
    name: $('#labName')?.value.trim() || 'Custom',
    bg: shiftHexByLabHsl(labBgColor),
    low: cols[0],
    low_mid: cols[1],
    high_mid: cols[2],
    high: cols[3],
    alt,
    group: $('#labGroup')?.value.trim() || '',
    variant_label: $('#labVariantLabel')?.value.trim() || '',
    role_map: $('#labRoleMap')?.value || 'normal',
    roll: roll >= 0 ? roll : undefined,
  });
}
function syncLabUI(){
  const pal = buildLabPaletteObj();
  const strip = $('#labPreviewStrip');
  if(strip){
    strip.innerHTML = BAND_KEYS.map(k => `<span style="${renderBandSegStyle(pal, k)}"></span>`).join('');
  }
  const bgBar = $('#labBgPreviewBar');
  if(bgBar) bgBar.style.background = pal.bg;
  const bgInp = $('#labBgColor');
  if(bgInp) bgInp.value = pal.bg;
  const bgHx = $('#labBgHex');
  if(bgHx) bgHx.textContent = pal.bg;

  BAND_KEYS.forEach((k, i) => {
    const stopEl = document.querySelector(`#labStops .lab-stop[data-band="${k}"]`);
    if(!stopEl) return;
    const inp = stopEl.querySelector('input[data-role]');
    const hx = stopEl.querySelector('.hex');
    if(inp) inp.value = pal[k];
    if(hx) hx.textContent = pal[k];
    const altBtn = stopEl.querySelector(`[data-alt-tgl="${k}"]`);
    const altInp = stopEl.querySelector(`[data-alt-col="${k}"]`);
    const hasAlt = !!labAltColors[k];
    if(altBtn){
      altBtn.classList.toggle('on', hasAlt);
      altBtn.textContent = hasAlt ? 'Alt Split' : 'Alt Auto';
    }
    if(altInp){
      altInp.disabled = !hasAlt;
      altInp.value = hasAlt ? pal.alt[k] : pal[AUTO_ALT_MAP[k]];
    }
  });
  if($('#labHueVal')) $('#labHueVal').textContent = `${$('#labHue').value}°`;
  if($('#labSatVal')) $('#labSatVal').textContent = `${$('#labSat').value}%`;
  if($('#labLightVal')) $('#labLightVal').textContent = `${$('#labLight').value}%`;
  const rv = Number($('#labRoll')?.value);
  const rvEl = $('#labRollVal');
  if(rvEl){
    if(rv < 0){ rvEl.textContent = 'keep'; rvEl.title = 'Keep current scene gradient roll'; }
    else{ rvEl.textContent = `${Math.round((rv / 10) * 100)}%`; rvEl.title = `Raw: ${rv.toFixed(1)} (0–10)`; }
  }
}
let labSelectedIdx = -1;
function loadPaletteIntoLab(idx){
  const p = PALETTES[idx];
  if(!p) return;
  labSelectedIdx = idx;
  labEditingOrigName = p.name;
  labBgColor = p.bg || '#090b10';
  labBaseColors = [p.low, p.low_mid, p.high_mid, p.high];
  labAltColors = { ...(p.alt || {}) };
  if($('#labName')) $('#labName').value = p.name;
  if($('#labGroup')) $('#labGroup').value = p.group || '';
  if($('#labVariantLabel')) $('#labVariantLabel').value = p.variant_label || '';
  if($('#labHue')) $('#labHue').value = 0;
  if($('#labSat')) $('#labSat').value = 100;
  if($('#labLight')) $('#labLight').value = 100;
  if($('#labRoleMap')) $('#labRoleMap').value = p.role_map || 'normal';
  if($('#labRoll')) $('#labRoll').value = p.roll !== undefined ? p.roll : -1;
  syncLabUI();
  renderLabSavedPalettes();
}
syncLabUI();

const PURE_COLORS = [
  {name:'Red', hex:'#ff0000'}, {name:'Orange', hex:'#ff6600'}, {name:'Yellow', hex:'#ffff00'},
  {name:'Green', hex:'#00ff00'}, {name:'Cyan', hex:'#00ffff'}, {name:'Blue', hex:'#0000ff'},
  {name:'Purple', hex:'#8b00ff'}, {name:'Magenta', hex:'#ff00ff'}, {name:'White', hex:'#ffffff'},
  {name:'Black', hex:'#000000'},
];
const SAVED_COLORS_KEY = 'ledfx_saved_colors';
const DEFAULT_SAVED_COLORS = ['#ff0000', '#ff7800', '#f0a336', '#00e5ff', '#3b82f6', '#a855f7', '#ff2e88', '#ffffff'];
let savedColors = (() => {
  try{
    const raw = JSON.parse(localStorage.getItem(SAVED_COLORS_KEY) || 'null');
    if(Array.isArray(raw)) return raw.filter(c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)).map(c => c.toLowerCase());
  }catch(e){}
  return [...DEFAULT_SAVED_COLORS];
})();
function persistSavedColors(){
  try{ localStorage.setItem(SAVED_COLORS_KEY, JSON.stringify(savedColors)); }catch(e){}
}
function hsvToHex(h, s, v){
  h = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if(h < 60){ r = c; g = x; }
  else if(h < 120){ r = x; g = c; }
  else if(h < 180){ g = c; b = x; }
  else if(h < 240){ g = x; b = c; }
  else if(h < 300){ r = x; b = c; }
  else{ r = c; b = x; }
  return '#' + [r + m, g + m, b + m].map(n => Math.max(0, Math.min(255, Math.round(n * 255))).toString(16).padStart(2, '0')).join('');
}
function hexToHsv(hex){
  const m = String(hex || '').trim().match(/^#([0-9a-f]{6})$/i);
  if(!m) return [0, 1, 1];
  const r = parseInt(m[1].slice(0,2), 16) / 255;
  const g = parseInt(m[1].slice(2,4), 16) / 255;
  const b = parseInt(m[1].slice(4,6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if(d > 1e-6){
    if(max === r) h = 60 * (((g - b) / d) % 6);
    else if(max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if(h < 0) h += 360;
  }
  const s = max <= 1e-6 ? 0 : d / max;
  return [h, s, max];
}
let purePopoverEl = null;
function closePureColorPopover(){
  if(purePopoverEl){
    purePopoverEl._cleanup?.();
    purePopoverEl.remove();
    purePopoverEl = null;
  }
}
document.addEventListener('pointerdown', e => {
  if(purePopoverEl && !purePopoverEl.contains(e.target)) closePureColorPopover();
});
function openPureColorPopover(anchorEl, currentHex, onPick){
  closePureColorPopover();
  const initHex = /^#[0-9a-f]{6}$/i.test(String(currentHex || '')) ? String(currentHex).toLowerCase() : '#ff0000';
  let [curH, curS, curV] = hexToHsv(initHex);
  let curHex = initHex;
  const pop = document.createElement('div');
  pop.className = 'pure-pop';
  pop.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center">
      <span class="status" style="font-weight:700;color:var(--text)">Color Picker</span>
      <button type="button" class="btn" data-pop-close style="padding:1px 6px;font-size:11px">&times;</button>
    </div>
    <div class="cw-wrap">
      <canvas class="cw-canvas" width="176" height="176" data-cw-canvas></canvas>
      <div class="cw-val-row">
        <span>Bri</span>
        <input type="range" class="cw-val-slider" data-cw-val min="0" max="100" value="${Math.round(curV * 100)}">
      </div>
    </div>
    <div class="cw-hex-row">
      <span class="cw-prev-dot" data-cw-dot style="background:${escHtml(curHex)}"></span>
      <input type="text" class="cw-hex-in" data-cw-hex value="${escHtml(curHex)}" maxlength="7" spellcheck="false" title="Hex color">
      <button type="button" class="btn" data-cw-save style="padding:4px 8px;font-size:11px" title="Save current color below">+ Save</button>
    </div>
    <div class="pure-pop-grid">
      ${PURE_COLORS.map(c => `<button type="button" class="pure-swatch" data-hex="${c.hex}" title="${c.name} (${c.hex})" style="background:${c.hex}"></button>`).join('')}
    </div>
    <div class="saved-colors-sec">
      <div class="saved-colors-head">
        <span class="status" style="font-size:10px;font-weight:700;letter-spacing:.05em;text-transform:uppercase">Saved Colors</span>
      </div>
      <div class="saved-colors-grid" data-cw-saved></div>
    </div>`;
  document.body.appendChild(pop);
  purePopoverEl = pop;
  const r = anchorEl.getBoundingClientRect();
  const pw = 268, ph = pop.offsetHeight || 360;
  const left = Math.min(window.innerWidth - pw - 8, Math.max(8, r.left));
  const top = (r.bottom + ph + 8 <= window.innerHeight) ? (r.bottom + 6) : Math.max(8, r.top - ph - 6);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';

  let liveTimer = 0, lastLiveAt = 0, pendingHex = null;
  const clearLiveTimer = () => {
    if(liveTimer){ clearTimeout(liveTimer); liveTimer = 0; }
    pendingHex = null;
  };
  const emitColor = (hex, isLive) => {
    if(!isLive){
      clearLiveTimer();
      onPick(hex, false);
      return;
    }
    const now = performance.now();
    const elapsed = now - lastLiveAt;
    if(elapsed >= 75){
      clearLiveTimer();
      lastLiveAt = now;
      onPick(hex, true);
    }else{
      pendingHex = hex;
      if(!liveTimer){
        liveTimer = setTimeout(() => {
          liveTimer = 0;
          const next = pendingHex;
          pendingHex = null;
          if(next != null && purePopoverEl === pop){
            lastLiveAt = performance.now();
            onPick(next, true);
          }
        }, 75 - elapsed);
      }
    }
  };
  pop._cleanup = clearLiveTimer;

  const cwCanvas = pop.querySelector('[data-cw-canvas]');
  const valSlider = pop.querySelector('[data-cw-val]');
  const hexIn = pop.querySelector('[data-cw-hex]');
  const dotEl = pop.querySelector('[data-cw-dot]');
  const savedBox = pop.querySelector('[data-cw-saved]');

  // Cache HiDPI anti-aliased wheel pixels at full brightness (V=1); Bri slider controls brightness independently
  const cssSize = 176, dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pxSize = Math.round(cssSize * dpr);
  const center = cssSize / 2, wheelRad = center - 9;
  if(cwCanvas && (cwCanvas.width !== pxSize || cwCanvas.height !== pxSize)){
    cwCanvas.width = pxSize;
    cwCanvas.height = pxSize;
  }
  let wheelCanvas = null;
  const drawWheel = () => {
    if(!cwCanvas) return;
    const ctx = cwCanvas.getContext('2d');
    if(!wheelCanvas){
      wheelCanvas = document.createElement('canvas');
      wheelCanvas.width = pxSize;
      wheelCanvas.height = pxSize;
      const wctx = wheelCanvas.getContext('2d');
      const img = wctx.createImageData(pxSize, pxSize);
      const d = img.data;
      const pxCenter = pxSize / 2, pxRad = wheelRad * dpr;
      for(let y = 0; y < pxSize; y++){
        for(let x = 0; x < pxSize; x++){
          const dx = x - pxCenter + 0.5, dy = y - pxCenter + 0.5;
          const dist = Math.hypot(dx, dy);
          if(dist <= pxRad + 1.0){
            const s = Math.min(1, dist / pxRad);
            const h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
            const c = s, xx = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = 1 - c;
            let rr = 0, gg = 0, bb = 0;
            if(h < 60){ rr = c; gg = xx; }
            else if(h < 120){ rr = xx; gg = c; }
            else if(h < 180){ gg = c; bb = xx; }
            else if(h < 240){ gg = xx; bb = c; }
            else if(h < 300){ rr = xx; bb = c; }
            else{ rr = c; bb = xx; }
            const alpha = dist <= pxRad - 0.5 ? 255 : Math.max(0, Math.min(255, Math.round((pxRad + 0.5 - dist) * 255)));
            const off = (y * pxSize + x) * 4;
            d[off] = Math.round((rr + m) * 255);
            d[off + 1] = Math.round((gg + m) * 255);
            d[off + 2] = Math.round((bb + m) * 255);
            d[off + 3] = alpha;
          }
        }
      }
      wctx.putImageData(img, 0, 0);
      wctx.save();
      wctx.scale(dpr, dpr);
      wctx.strokeStyle = 'rgba(255,255,255,0.20)';
      wctx.lineWidth = 1.2;
      wctx.beginPath();
      wctx.arc(center, center, wheelRad, 0, Math.PI * 2);
      wctx.stroke();
      wctx.restore();
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pxSize, pxSize);
    ctx.drawImage(wheelCanvas, 0, 0);
    ctx.scale(dpr, dpr);
    const ang = curH * Math.PI / 180;
    const rr = curS * wheelRad;
    const px = center + Math.cos(ang) * rr;
    const py = center + Math.sin(ang) * rr;
    ctx.fillStyle = hsvToHex(curH, curS, 1);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.arc(px, py, 6.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(px, py, 7.6, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  };

  const syncWheelUI = () => {
    curHex = hsvToHex(curH, curS, curV);
    if(dotEl) dotEl.style.background = curHex;
    if(hexIn && document.activeElement !== hexIn) hexIn.value = curHex;
    if(valSlider){
      valSlider.value = String(Math.round(curV * 100));
      valSlider.style.background = `linear-gradient(90deg, #000000, ${hsvToHex(curH, curS, 1)})`;
    }
    drawWheel();
  };

  const renderSavedColors = () => {
    if(!savedBox) return;
    if(!savedColors.length){
      savedBox.innerHTML = '<span class="status" style="font-size:11px">No saved colors yet — click + Save</span>';
      return;
    }
    savedBox.innerHTML = savedColors.map((hx, idx) => `
      <div class="saved-col-wrap">
        <button type="button" class="saved-col-chip" data-sc-hex="${escHtml(hx)}" title="${escHtml(hx)}" style="background:${escHtml(hx)}"></button>
        <button type="button" class="saved-col-del" data-sc-del="${idx}" title="Delete ${escHtml(hx)}">&times;</button>
      </div>`).join('');
    savedBox.querySelectorAll('[data-sc-hex]').forEach(btn => btn.addEventListener('click', () => {
      const hx = btn.dataset.scHex;
      [curH, curS, curV] = hexToHsv(hx);
      syncWheelUI();
      emitColor(hx, false);
      closePureColorPopover();
    }));
    savedBox.querySelectorAll('[data-sc-del]').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const idx = Number(btn.dataset.scDel);
      if(idx >= 0 && idx < savedColors.length){
        savedColors.splice(idx, 1);
        persistSavedColors();
        renderSavedColors();
      }
    }));
  };

  syncWheelUI();
  renderSavedColors();

  pop.addEventListener('pointerdown', e => e.stopPropagation());
  pop.querySelector('[data-pop-close]')?.addEventListener('click', closePureColorPopover);
  pop.querySelectorAll('.pure-swatch').forEach(sw => sw.addEventListener('click', () => {
    const hx = sw.dataset.hex;
    [curH, curS, curV] = hexToHsv(hx);
    syncWheelUI();
    emitColor(hx, false);
    closePureColorPopover();
  }));

  if(cwCanvas){
    let draggingWheel = false;
    const pickFromWheel = (e, isLive) => {
      const rect = cwCanvas.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * cssSize - center;
      const y = ((e.clientY - rect.top) / rect.height) * cssSize - center;
      curH = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
      curS = Math.min(1, Math.hypot(x, y) / wheelRad);
      if(curV < 0.05) curV = 1.0;
      syncWheelUI();
      emitColor(curHex, isLive);
    };
    cwCanvas.addEventListener('pointerdown', e => {
      draggingWheel = true;
      cwCanvas.setPointerCapture?.(e.pointerId);
      pickFromWheel(e, true);
    });
    cwCanvas.addEventListener('pointermove', e => {
      if(draggingWheel) pickFromWheel(e, true);
    });
    const endWheel = e => {
      if(!draggingWheel) return;
      draggingWheel = false;
      pickFromWheel(e, false);
    };
    cwCanvas.addEventListener('pointerup', endWheel);
    cwCanvas.addEventListener('pointercancel', () => { draggingWheel = false; });
  }

  valSlider?.addEventListener('input', () => {
    curV = Math.max(0, Math.min(1, Number(valSlider.value) / 100));
    syncWheelUI();
    emitColor(curHex, true);
  });
  valSlider?.addEventListener('change', () => {
    curV = Math.max(0, Math.min(1, Number(valSlider.value) / 100));
    syncWheelUI();
    emitColor(curHex, false);
  });
  hexIn?.addEventListener('input', () => {
    const v = hexIn.value.trim();
    if(/^#[0-9a-f]{6}$/i.test(v)){
      [curH, curS, curV] = hexToHsv(v);
      syncWheelUI();
      emitColor(v.toLowerCase(), true);
    }
  });
  hexIn?.addEventListener('change', () => {
    const v = hexIn.value.trim();
    if(/^#[0-9a-f]{6}$/i.test(v)){
      [curH, curS, curV] = hexToHsv(v);
      syncWheelUI();
      emitColor(v.toLowerCase(), false);
    }else{
      hexIn.value = curHex;
    }
  });
  pop.querySelector('[data-cw-save]')?.addEventListener('click', () => {
    const hx = curHex.toLowerCase();
    if(!savedColors.includes(hx)){
      savedColors.unshift(hx);
      if(savedColors.length > 20) savedColors.pop();
      persistSavedColors();
      renderSavedColors();
    }
  });
}

const deckFullColor = {};
let globalFullColor = '';
function syncFullColorUI(){
  const btn = $('#fullColorBtn'), dot = $('#fullColorDot');
  if(!btn || !dot) return;
  const z = activeDeckId || mainTargetZone || '';
  const hex = z ? (deckFullColor[z] || '') : globalFullColor;
  dot.style.background = hex || '';
  btn.style.borderColor = hex || '';
}
$('#fullColorBtn')?.addEventListener('click', e => {
  e.stopPropagation();
  const z = activeDeckId || mainTargetZone || undefined;
  const curHex = (z ? deckFullColor[z] : globalFullColor) || curPalette?.colors?.[0] || '#ff0000';
  openPureColorPopover(e.currentTarget, curHex, (hex, isLiveInput) => {
    const pal = { name: `Full ${hex}`, colors: [hex, hex, hex, hex] };
    if(z) deckFullColor[z] = hex;
    else globalFullColor = hex;
    if(activeDeckId) getDeckCycle(activeDeckId).pal = pal;
    if(!isLiveInput) multiPreviewKey = '';
    syncFullColorUI();
    applyPalette(pal, !!isLiveInput, z);
  });
});

document.querySelectorAll('#labStops .lab-stop').forEach(el => {
  const band = el.dataset.band;
  const mainWrap = el.querySelector('.lab-stop-main');
  const mainInp = band === 'bg' ? el.querySelector('#labBgColor') : el.querySelector('input[data-role]');
  const openStopPop = e => {
    e.preventDefault();
    e.stopPropagation();
    const curHex = band === 'bg' ? labBgColor : (labBaseColors[Number(el.dataset.stopIdx)] || '#ff0000');
    openPureColorPopover(mainWrap || el, curHex, hex => {
      $('#labHue').value = 0; $('#labSat').value = 100; $('#labLight').value = 100;
      if(band === 'bg') labBgColor = hex;
      else labBaseColors[Number(el.dataset.stopIdx)] = hex;
      syncLabUI();
    });
  };
  if(mainWrap) mainWrap.addEventListener('click', openStopPop);
  if(mainInp) mainInp.addEventListener('click', openStopPop);

  if(band && band !== 'bg'){
    const altBtn = el.querySelector(`[data-alt-tgl="${band}"]`);
    const altInp = el.querySelector(`[data-alt-col="${band}"]`);
    altBtn?.addEventListener('click', e => {
      e.stopPropagation();
      if(labAltColors[band]){
        delete labAltColors[band];
      }else{
        const pal = buildLabPaletteObj();
        labAltColors[band] = pal[AUTO_ALT_MAP[band]] || '#ffffff';
      }
      syncLabUI();
    });
    altInp?.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if(!labAltColors[band]) return;
      openPureColorPopover(altInp, labAltColors[band], hex => {
        $('#labHue').value = 0; $('#labSat').value = 100; $('#labLight').value = 100;
        labAltColors[band] = hex;
        syncLabUI();
      });
    });
  }
});
['#labHue','#labSat','#labLight','#labRoll'].forEach(id => $(id)?.addEventListener('input', syncLabUI));
$('#labResetHslBtn')?.addEventListener('click', () => {
  $('#labHue').value = 0; $('#labSat').value = 100; $('#labLight').value = 100; $('#labRoll').value = -1;
  syncLabUI();
});
$('#labReverseBtn')?.addEventListener('click', () => {
  labBaseColors.reverse();
  const nextAlt = {};
  if(labAltColors.low) nextAlt.high = labAltColors.low;
  if(labAltColors.low_mid) nextAlt.high_mid = labAltColors.low_mid;
  if(labAltColors.high_mid) nextAlt.low_mid = labAltColors.high_mid;
  if(labAltColors.high) nextAlt.low = labAltColors.high;
  labAltColors = nextAlt;
  syncLabUI();
});
$('#labRotateBtn')?.addEventListener('click', () => {
  labBaseColors.push(labBaseColors.shift());
  const nextAlt = {};
  if(labAltColors.low_mid) nextAlt.low = labAltColors.low_mid;
  if(labAltColors.high_mid) nextAlt.low_mid = labAltColors.high_mid;
  if(labAltColors.high) nextAlt.high_mid = labAltColors.high;
  if(labAltColors.low) nextAlt.high = labAltColors.low;
  labAltColors = nextAlt;
  syncLabUI();
});
$('#labAddVariantBtn')?.addEventListener('click', () => {
  const curName = ($('#labName')?.value || '').trim() || 'Palette';
  const grp = ($('#labGroup')?.value || '').trim() || curName;
  const existingInGrp = PALETTES.filter(p => getPaletteGroupKey(p).toLowerCase() === grp.toLowerCase());
  const romans = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
  const nextLabel = romans[existingInGrp.length] || `V${existingInGrp.length + 1}`;
  if($('#labGroup')) $('#labGroup').value = grp;
  if($('#labVariantLabel')) $('#labVariantLabel').value = nextLabel;
  if($('#labName')) $('#labName').value = `${grp} ${nextLabel}`;
  labEditingOrigName = '';
  labSelectedIdx = -1;
  renderLabSavedPalettes();
  toast(`Drafting variant "${grp} ${nextLabel}" — tweak colors & click Save Palette`);
});
function loadLabFromLayout(layoutId, label){
  const livePal = extractLivePaletteForZone(layoutId || '');
  if(!livePal){
    toast(`No active effect colors found${label ? ` in ${label}` : ''}`, true);
    return;
  }
  labBgColor = livePal.bg;
  labBaseColors = [livePal.low, livePal.low_mid, livePal.high_mid, livePal.high];
  labAltColors = { ...(livePal.alt || {}) };
  $('#labHue').value = 0; $('#labSat').value = 100; $('#labLight').value = 100;
  $('#labName').value = label ? `From ${label}` : 'From Active';
  labEditingOrigName = '';
  syncLabUI();
  toast(`Loaded colors from ${label || 'active effect'}`);
}
function renderLabFromActivePills(){
  const box = $('#labFromActivePills');
  if(!box) return;
  const enabled = Object.entries(layoutsCache || {})
    .filter(([, p]) => p && p.enabled !== false)
    .sort((a, b) => (a[1].order ?? 0) - (b[1].order ?? 0));
  if(!enabled.length){
    box.innerHTML = `<button type="button" class="sd-layout-pill" data-lab-from="">From Active Effect</button>`;
  }else{
    box.innerHTML = `<span class="status" style="margin-right:2px;font-size:11px">From Active:</span>` + enabled.map(([id, p]) => {
      const name = p.name || id;
      const vids = Object.keys(p.virtuals || {});
      const hasLive = vids.some(v => virtualsCache[v]?.active && virtualsCache[v]?.effect?.type);
      return `<button type="button" class="sd-layout-pill" data-lab-from="${escHtml(id)}" data-lab-from-name="${escHtml(name)}" title="Pull live colors from ${escHtml(name)}">${hasLive ? '<span class="sd-lp-dot"></span>' : ''}${escHtml(name)}</button>`;
    }).join('');
  }
  box.querySelectorAll('[data-lab-from]').forEach(btn => {
    btn.addEventListener('click', () => loadLabFromLayout(btn.dataset.labFrom || '', btn.dataset.labFromName || ''));
  });
}
window.renderLabFromActivePills = renderLabFromActivePills;
renderLabFromActivePills();
$('#labApply').addEventListener('click', () => applyPalette(buildLabPaletteObj(), false, undefined, { userClick: true }));
function renderLabSavedPalettes(){
  const box = $('#labSavedPalettes'), cnt = $('#labPalCount');
  const q = ($('#labSearch')?.value || '').trim().toLowerCase();
  const clr = $('#labSearchClear');
  if(clr) clr.hidden = !q;
  const colorPals = PALETTES.filter(p => (p.kind || 'color') === 'color');
  const groups = getPaletteGroups('color');
  const matchedGroups = [];
  let matchedPalCount = 0;
  for(const g of groups){
    const groupMatches = !q || g.displayName.toLowerCase().includes(q);
    const items = groupMatches
      ? g.items
      : g.items.filter(p => (p.name || '').toLowerCase().includes(q) || (p.variant_label || '').toLowerCase().includes(q));
    if(items.length){
      matchedGroups.push({ ...g, items });
      matchedPalCount += items.length;
    }
  }
  if(cnt) cnt.textContent = q ? `(${matchedPalCount} / ${colorPals.length})` : `(${colorPals.length})`;
  if(!box) return;
  if(!colorPals.length){
    box.innerHTML = '<div class="empty">No color palettes left. Create one below or click Restore Built-in Palettes.</div>';
    return;
  }
  if(!matchedGroups.length){
    box.innerHTML = `<div class="empty">No palettes matching "${escHtml(q)}".</div>`;
    return;
  }
  const renderCard = (p, inGroupBox) => {
    const i = PALETTES.indexOf(p);
    const subLabel = (!inGroupBox && p.group)
      ? `<span style="font-size:9px;color:var(--amber);opacity:.85">${escHtml(p.group)}</span>`
      : '';
    return `
    <div class="swatch ${i===labSelectedIdx?'cur':''}" data-pick-pal="${i}" role="button" tabindex="0" style="display:flex;flex-direction:column;gap:5px">
      ${renderPaletteBarsHtml(p)}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
        <span class="name" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(p.name)}</span>
        <button type="button" class="btn" data-del-pal="${i}" style="padding:2px 7px;font-size:11px;color:var(--bad)" title="Delete ${escHtml(p.name)}">&times;</button>
      </div>
      ${subLabel}
    </div>`;
  };
  box.innerHTML = matchedGroups.map(g => {
    const isGrouped = g.items.length > 1 || !!g.items[0]?.group;
    if(!isGrouped) return renderCard(g.items[0], false);
    return `
    <div class="lab-pal-group" style="--grp-n:${g.items.length}">
      <div class="lab-pal-group-hdr">
        <span>${escHtml(g.displayName)}</span>
        <span class="lab-pal-group-cnt">${g.items.length} ${g.items.length === 1 ? 'variant' : 'variants'}</span>
      </div>
      <div class="lab-pal-group-items">${g.items.map(p => renderCard(p, true)).join('')}</div>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-pick-pal]').forEach(sw => sw.addEventListener('click', e => {
    if(e.target.closest('[data-del-pal]')) return;
    loadPaletteIntoLab(Number(sw.dataset.pickPal));
  }));
  box.querySelectorAll('[data-del-pal]').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    deletePaletteAt(Number(b.dataset.delPal));
  }));
}
$('#labSearch')?.addEventListener('input', renderLabSavedPalettes);
$('#labSearchClear')?.addEventListener('click', () => {
  if($('#labSearch')) $('#labSearch').value = '';
  renderLabSavedPalettes();
  $('#labSearch')?.focus();
});

async function deletePaletteAt(idx){
  const p = PALETTES[idx];
  if(!p) return;
  if(!(await uiConfirm(`Delete palette "${p.name}"?`, { title: 'Delete Palette', okText: 'Delete', danger: true }))) return;
  const adjustSelection = () => {
    if(labSelectedIdx === idx){ labSelectedIdx = -1; labEditingOrigName = ''; }
    else if(labSelectedIdx > idx) labSelectedIdx--;
    if(plabSelectedIdx === idx){ plabSelectedIdx = -1; plabEditingOrigName = ''; }
    else if(plabSelectedIdx > idx) plabSelectedIdx--;
  };
  if(HOST){
    try{
      const res = await api('/palettes', { method: 'POST', body: JSON.stringify({ action: 'delete', name: p.name }) });
      if(Array.isArray(res?.palettes)){
        adjustSelection();
        replacePalettesList(res.palettes);
        toast(`Deleted palette "${p.name}"`);
        return;
      }
    }catch(e){
      toast(`Delete failed: ${e.message}`, true);
      return;
    }
  }
  PALETTES.splice(idx, 1);
  adjustSelection();
  multiPreviewKey = '';
  renderPalettes(); renderMacros(); renderLabSavedPalettes(); renderParamLabSavedList(); syncPalCycleUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  toast(`Deleted palette "${p.name}"`);
}

$('#labDelPresetBtn')?.addEventListener('click', () => {
  if(labSelectedIdx < 0 || !PALETTES[labSelectedIdx]){ toast('Click a palette box above first', true); return; }
  deletePaletteAt(labSelectedIdx);
});
$('#labRestoreDefaultsBtn')?.addEventListener('click', async () => {
  if(HOST){
    try{
      const res = await api('/palettes', { method: 'POST', body: JSON.stringify({ action: 'restore_defaults' }) });
      if(Array.isArray(res?.palettes)){
        replacePalettesList(res.palettes);
        toast('Restored built-in palettes');
        return;
      }
    }catch(e){
      toast(`Restore failed: ${e.message}`, true);
      return;
    }
  }
  for(const dp of DEFAULT_PALETTES){
    if(!PALETTES.some(p => p.name === dp.name)){
      PALETTES.push(normalizePaletteObj(dp));
      palCycleSelected?.add(getPaletteGroupKey(dp));
    }
  }
  sortPalettes();
  savePalCyclePool();
  multiPreviewKey = '';
  renderPalettes(); renderMacros(); renderLabSavedPalettes(); syncPalCycleUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  toast('Restored built-in palettes');
});

$('#labSave').addEventListener('click', async () => {
  const p = buildLabPaletteObj();
  if(!p || !p.name){ toast('Enter a palette name first', true); return; }
  const prevName = (labSelectedIdx >= 0 && labEditingOrigName) ? labEditingOrigName : '';
  const nameConflict = PALETTES.find(x => x.name.toLowerCase() === p.name.toLowerCase());
  if(prevName && p.name.toLowerCase() !== prevName.toLowerCase()){
    const msg = nameConflict
      ? `This will rename "${prevName}" and overwrite existing palette "${nameConflict.name}". Continue? (Use "+ Add Variant" to save as a new palette instead.)`
      : `This will rename & replace "${prevName}" with "${p.name}". Continue? (Use "+ Add Variant" to keep "${prevName}" and save as a new palette.)`;
    if(!(await uiConfirm(msg, { title: 'Overwrite Palette?', okText: 'Overwrite', danger: true }))) return;
  }else if(nameConflict){
    if(!(await uiConfirm(`Overwrite existing palette "${nameConflict.name}"?`, { title: 'Overwrite Palette?', okText: 'Overwrite' }))) return;
  }
  if(HOST){
    try{
      const res = await api('/palettes', {
        method: 'POST',
        body: JSON.stringify({ action: 'upsert', palette: p, prev_name: prevName }),
      });
      if(Array.isArray(res?.palettes)){
        palCycleSelected?.add(getPaletteGroupKey(p));
        savePalCyclePool();
        replacePalettesList(res.palettes);
        labSelectedIdx = PALETTES.findIndex(x => x.name.toLowerCase() === p.name.toLowerCase());
        labEditingOrigName = p.name;
        renderLabSavedPalettes();
        toast(`Saved palette "${p.name}" to config.json`);
        return;
      }
    }catch(e){
      toast(`Save failed: ${e.message}`, true);
      return;
    }
  }
  const existingIdx = PALETTES.findIndex(x => x.name.toLowerCase() === (prevName || p.name).toLowerCase());
  if(existingIdx >= 0) PALETTES[existingIdx] = p;
  else PALETTES.push(p);
  palCycleSelected?.add(getPaletteGroupKey(p));
  savePalCyclePool();
  sortPalettes();
  labSelectedIdx = PALETTES.findIndex(x => x.name === p.name);
  labEditingOrigName = p.name;
  multiPreviewKey = '';
  renderPalettes(); renderMacros(); renderLabSavedPalettes(); syncPalCycleUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  toast(`Saved palette "${p.name}"`);
});
renderLabSavedPalettes();

// ---- Palette Lab Subtabs & Parametric Palette Editor ----
let labActiveSubtab = 'color';
let plabSelectedIdx = -1;
let plabEditingOrigName = '';
let plabTestHue = 215;
let plabDraftSlots = normalizeParamSlots(DEFAULT_PARAMETRIC_PALETTES[0]?.slots);

const PLAB_SLOT_META = [
  ['low', 'Low (Bass)'],
  ['low_mid', 'Low-Mid (Beat)'],
  ['high_mid', 'High-Mid'],
  ['high', 'High (Sparks)'],
  ['bg', 'Background'],
];

function setLabSubtab(tab){
  labActiveSubtab = (tab === 'parametric' || tab === 'param') ? 'parametric' : 'color';
  document.querySelectorAll('#labSubtabSeg button').forEach(b => {
    const on = b.dataset.labTab === labActiveSubtab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  const cv = $('#labColorView'), pv = $('#labParamView');
  if(cv) cv.hidden = labActiveSubtab !== 'color';
  if(pv) pv.hidden = labActiveSubtab !== 'parametric';
  if(labActiveSubtab === 'parametric'){
    renderParamLabSavedList();
    if(plabSelectedIdx < 0){
      const firstIdx = PALETTES.findIndex(p => p.kind === 'parametric');
      if(firstIdx >= 0) loadParamIntoLab(firstIdx);
      else renderParamLabSlots();
    }else{
      updateParamLabPreview();
    }
  }
}
$('#labSubtabSeg')?.addEventListener('click', e => {
  const b = e.target.closest('button[data-lab-tab]');
  if(b) setLabSubtab(b.dataset.labTab);
});

function buildParamLabObj(){
  const name = ($('#plabName')?.value || '').trim() || 'My Recipe';
  const defHue = normHue360($('#plabDefaultHue')?.value ?? plabTestHue);
  const group = ($('#plabGroup')?.value || '').trim();
  const variant_label = ($('#plabVariantLabel')?.value || '').trim();
  const role_map = ($('#plabRoleMap')?.value || 'normal').trim() || 'normal';
  const slots = normalizeParamSlots(plabDraftSlots);
  return normalizePaletteObj({
    name,
    kind: 'parametric',
    default_hue: defHue,
    slots,
    group,
    variant_label,
    role_map,
    builtin: false,
  });
}

function updateParamLabPreview(){
  const previewPal = resolveParametricPalette({ kind: 'parametric', slots: plabDraftSlots, default_hue: plabTestHue }, plabTestHue);
  const strip = $('#plabPreviewStrip');
  if(strip){
    strip.innerHTML = BAND_KEYS.map(k => `<span style="background:${previewPal[k]}"></span>`).join('');
  }
  const bgBar = $('#plabBgPreviewBar');
  if(bgBar) bgBar.style.background = previewPal.bg;
  const th = $('#plabTestHue');
  if(th){
    th.style.background = buildParametricHueTrackGradient();
    if(Number(th.value) !== plabTestHue) th.value = String(plabTestHue);
  }
  const thVal = $('#plabTestHueVal');
  if(thVal) thVal.textContent = `${plabTestHue}°`;
  for(const [k] of PLAB_SLOT_META){
    const row = document.querySelector(`#plabSlots .plab-slot-row[data-slot="${k}"]`);
    if(!row) continue;
    const chip = row.querySelector('.plab-slot-chip');
    const hexEl = row.querySelector('.plab-slot-hex');
    if(chip) chip.style.background = previewPal[k];
    if(hexEl) hexEl.textContent = previewPal[k];
  }
}

function renderParamLabSlots(){
  const box = $('#plabSlots');
  if(!box) return;
  const previewPal = resolveParametricPalette({ kind: 'parametric', slots: plabDraftSlots, default_hue: plabTestHue }, plabTestHue);
  box.innerHTML = PLAB_SLOT_META.map(([k, lbl]) => {
    const sl = plabDraftSlots[k] || { mode: 'hue', dh: 0, s: 100, l: 50, hex: '' };
    const isFixed = sl.mode === 'fixed' || sl.mode === 'neutral';
    const fixedHex = sl.mode === 'neutral'
      ? resolveParametricSlotHex(sl, plabTestHue)
      : normHex(sl.hex, previewPal[k] || '#ffffff');
    return `
    <div class="plab-slot-row" data-slot="${k}">
      <div class="plab-slot-head">
        <span class="plab-slot-chip" style="background:${previewPal[k]}"></span>
        <div>
          <div class="plab-slot-lbl">${lbl}</div>
          <div class="plab-slot-hex">${previewPal[k]}</div>
        </div>
      </div>
      <select class="plab-slot-mode" data-plab-mode="${k}">
        <option value="hue" ${!isFixed?'selected':''}>Follow Hue</option>
        <option value="fixed" ${isFixed?'selected':''}>Fixed Color</option>
      </select>
      ${isFixed ? `
        <div class="plab-fixed-wrap se-color-row">
          <button type="button" class="se-color-btn" data-plab-color-btn="${k}" style="background:${fixedHex}" title="Open Color Picker"></button>
          <span class="se-color-hex" data-plab-hex-lbl="${k}">${fixedHex}</span>
          <span class="status">Pinned color (ignores Base Hue)</span>
        </div>
      ` : `
        <div class="plab-ctrl">
          <label><span>Hue Offset</span><span data-plab-val="${k}:dh">${sl.dh > 0 ? '+' : ''}${Math.round(sl.dh)}°</span></label>
          <input type="range" data-plab-r="${k}:dh" min="-180" max="180" step="1" value="${Math.round(sl.dh)}">
        </div>
        <div class="plab-ctrl">
          <label><span>Saturation</span><span data-plab-val="${k}:s">${Math.round(sl.s)}%</span></label>
          <input type="range" data-plab-r="${k}:s" min="0" max="100" step="1" value="${Math.round(sl.s)}">
        </div>
        <div class="plab-ctrl">
          <label><span>Lightness</span><span data-plab-val="${k}:l">${Math.round(sl.l)}%</span></label>
          <input type="range" data-plab-r="${k}:l" min="0" max="100" step="1" value="${Math.round(sl.l)}">
        </div>
      `}
    </div>`;
  }).join('');

  box.querySelectorAll('[data-plab-mode]').forEach(sel => sel.addEventListener('change', () => {
    const k = sel.dataset.plabMode;
    const prevHex = resolveParametricSlotHex(plabDraftSlots[k], plabTestHue);
    plabDraftSlots[k].mode = sel.value;
    if(sel.value === 'fixed' && !normHex(plabDraftSlots[k].hex, '')){
      plabDraftSlots[k].hex = prevHex;
    }
    renderParamLabSlots();
    updateParamLabPreview();
  }));
  box.querySelectorAll('[data-plab-r]').forEach(inp => inp.addEventListener('input', () => {
    const [k, field] = inp.dataset.plabR.split(':');
    const v = Number(inp.value);
    plabDraftSlots[k][field] = v;
    const valEl = box.querySelector(`[data-plab-val="${k}:${field}"]`);
    if(valEl){
      valEl.textContent = field === 'dh' ? `${v > 0 ? '+' : ''}${Math.round(v)}°` : `${Math.round(v)}%`;
    }
    updateParamLabPreview();
  }));
  box.querySelectorAll('[data-plab-color-btn]').forEach(btn => btn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    const k = btn.dataset.plabColorBtn;
    const curHex = resolveParametricSlotHex(plabDraftSlots[k], plabTestHue);
    openPureColorPopover(btn, curHex, hex => {
      plabDraftSlots[k].mode = 'fixed';
      plabDraftSlots[k].hex = hex.toLowerCase();
      btn.style.background = hex;
      const lbl = box.querySelector(`[data-plab-hex-lbl="${k}"]`);
      if(lbl) lbl.textContent = hex.toLowerCase();
      updateParamLabPreview();
    });
  }));
  updateParamLabPreview();
}

function loadParamIntoLab(idx){
  const p = PALETTES[idx];
  if(!p || p.kind !== 'parametric') return;
  plabSelectedIdx = idx;
  plabEditingOrigName = p.name;
  plabDraftSlots = normalizeParamSlots(p.slots);
  plabTestHue = normHue360(p.default_hue ?? 215);
  if($('#plabName')) $('#plabName').value = p.name;
  if($('#plabDefaultHue')) $('#plabDefaultHue').value = String(plabTestHue);
  if($('#plabGroup')) $('#plabGroup').value = p.group || '';
  if($('#plabVariantLabel')) $('#plabVariantLabel').value = p.variant_label || '';
  if($('#plabRoleMap')) $('#plabRoleMap').value = p.role_map || 'normal';
  renderParamLabSavedList();
  renderParamLabSlots();
}

function newParamInLab(){
  plabSelectedIdx = -1;
  plabEditingOrigName = '';
  plabTestHue = 215;
  plabDraftSlots = normalizeParamSlots({});
  if($('#plabName')) $('#plabName').value = 'New Recipe';
  if($('#plabDefaultHue')) $('#plabDefaultHue').value = '215';
  if($('#plabGroup')) $('#plabGroup').value = '';
  if($('#plabVariantLabel')) $('#plabVariantLabel').value = '';
  if($('#plabRoleMap')) $('#plabRoleMap').value = 'normal';
  renderParamLabSavedList();
  renderParamLabSlots();
  $('#plabName')?.focus();
}

function renderParamLabSavedList(){
  const box = $('#plabSavedList'), cnt = $('#plabCount');
  const paramPals = PALETTES.filter(p => p.kind === 'parametric');
  if(cnt) cnt.textContent = `(${paramPals.length})`;
  if(!box) return;
  if(!paramPals.length){
    box.innerHTML = '<div class="empty">No parametric palettes yet. Click + New Recipe or Restore Built-ins.</div>';
    return;
  }
  box.innerHTML = paramPals.map(p => {
    const i = PALETTES.indexOf(p);
    const resolved = resolveParametricPalette(p, p.default_hue);
    return `
    <div class="swatch ${i===plabSelectedIdx?'cur':''}" data-pick-ppal="${i}" role="button" tabindex="0" style="display:flex;flex-direction:column;gap:5px">
      ${renderPaletteBarsHtml(resolved)}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
        <span class="name" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(p.name)}</span>
        <button type="button" class="btn" data-del-ppal="${i}" style="padding:2px 7px;font-size:11px;color:var(--bad)" title="Delete ${escHtml(p.name)}">&times;</button>
      </div>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-pick-ppal]').forEach(sw => sw.addEventListener('click', e => {
    if(e.target.closest('[data-del-ppal]')) return;
    loadParamIntoLab(Number(sw.dataset.pickPpal));
  }));
  box.querySelectorAll('[data-del-ppal]').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    deletePaletteAt(Number(b.dataset.delPpal));
  }));
}
window.renderParamLabSavedList = renderParamLabSavedList;

$('#plabTestHue')?.addEventListener('input', e => {
  plabTestHue = normHue360(e.target.value);
  updateParamLabPreview();
});
$('#plabSetDefHueBtn')?.addEventListener('click', () => {
  if($('#plabDefaultHue')) $('#plabDefaultHue').value = String(plabTestHue);
  toast(`Default hue set to ${plabTestHue}°`);
});
$('#plabNewBtn')?.addEventListener('click', newParamInLab);
$('#plabDelBtn')?.addEventListener('click', () => {
  if(plabSelectedIdx < 0 || !PALETTES[plabSelectedIdx]){ toast('Click a parametric recipe above first', true); return; }
  deletePaletteAt(plabSelectedIdx);
});
$('#plabRestoreDefaultsBtn')?.addEventListener('click', () => $('#labRestoreDefaultsBtn')?.click());
$('#plabApplyBtn')?.addEventListener('click', () => {
  const p = buildParamLabObj();
  const resolved = resolveParametricPalette(p, plabTestHue);
  const z = activeDeckId || '';
  paramBaseHueByZone[z] = plabTestHue;
  if(!z){
    for(const [id, lp] of Object.entries(layoutsCache || {})){
      if(lp?.enabled !== false){
        paramBaseHueByZone[id] = plabTestHue;
        updateParametricSwatchPreviews(id);
      }
    }
  }
  applyPalette(resolved, false, undefined, { userClick: true });
  updateParametricSwatchPreviews(z);
});
$('#plabSaveBtn')?.addEventListener('click', async () => {
  const p = buildParamLabObj();
  if(!p || !p.name){ toast('Enter a recipe name first', true); return; }
  const prevName = (plabSelectedIdx >= 0 && plabEditingOrigName) ? plabEditingOrigName : '';
  const nameConflict = PALETTES.find(x => x.name.toLowerCase() === p.name.toLowerCase());
  if(prevName && p.name.toLowerCase() !== prevName.toLowerCase()){
    const msg = nameConflict
      ? `This will rename "${prevName}" and overwrite existing palette "${nameConflict.name}". Continue?`
      : `This will rename & replace "${prevName}" with "${p.name}". Continue?`;
    if(!(await uiConfirm(msg, { title: 'Overwrite Recipe?', okText: 'Overwrite', danger: true }))) return;
  }else if(nameConflict){
    if(!(await uiConfirm(`Overwrite existing recipe "${nameConflict.name}"?`, { title: 'Overwrite Recipe?', okText: 'Overwrite' }))) return;
  }
  if(HOST){
    try{
      const res = await api('/palettes', {
        method: 'POST',
        body: JSON.stringify({ action: 'upsert', palette: p, prev_name: prevName }),
      });
      if(Array.isArray(res?.palettes)){
        palCycleSelected?.add(getPaletteGroupKey(p));
        savePalCyclePool();
        replacePalettesList(res.palettes);
        plabSelectedIdx = PALETTES.findIndex(x => x.name.toLowerCase() === p.name.toLowerCase());
        plabEditingOrigName = p.name;
        renderParamLabSavedList();
        toast(`Saved parametric recipe "${p.name}"`);
        return;
      }
    }catch(e){
      toast(`Save failed: ${e.message}`, true);
      return;
    }
  }
  const existingIdx = PALETTES.findIndex(x => x.name.toLowerCase() === (prevName || p.name).toLowerCase());
  if(existingIdx >= 0) PALETTES[existingIdx] = p;
  else PALETTES.push(p);
  palCycleSelected?.add(getPaletteGroupKey(p));
  savePalCyclePool();
  sortPalettes();
  plabSelectedIdx = PALETTES.findIndex(x => x.name === p.name);
  plabEditingOrigName = p.name;
  multiPreviewKey = '';
  renderPalettes(); renderMacros(); renderLabSavedPalettes(); renderParamLabSavedList(); syncPalCycleUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  toast(`Saved parametric recipe "${p.name}"`);
});

$('#labToParamBtn')?.addEventListener('click', async () => {
  const cur = buildLabPaletteObj();
  if(!cur || !cur.name){ toast('Enter a palette name first', true); return; }
  const paramPal = convertColorPaletteToParametric(cur);
  const wasSaved = labSelectedIdx >= 0 && PALETTES[labSelectedIdx];
  const prevName = wasSaved ? (labEditingOrigName || PALETTES[labSelectedIdx].name) : '';
  if(wasSaved){
    const nameConflict = PALETTES.find(x => x.name.toLowerCase() === paramPal.name.toLowerCase());
    if(nameConflict && paramPal.name.toLowerCase() !== prevName.toLowerCase()){
      const ok = await uiConfirm(
        `A palette named "${nameConflict.name}" already exists. Moving "${prevName}" as "${paramPal.name}" will overwrite it. Continue?`,
        { title: 'Overwrite Palette', okText: 'Overwrite', danger: true }
      );
      if(!ok) return;
    }
    if(HOST){
      try{
        const res = await api('/palettes', {
          method: 'POST',
          body: JSON.stringify({ action: 'upsert', palette: paramPal, prev_name: prevName }),
        });
        if(Array.isArray(res?.palettes)){
          replacePalettesList(res.palettes);
        }
      }catch(e){
        toast(`Move failed: ${e.message}`, true);
        return;
      }
    }else{
      PALETTES[labSelectedIdx] = paramPal;
      sortPalettes();
      multiPreviewKey = '';
      renderPalettes(); renderMacros(); renderLabSavedPalettes(); syncPalCycleUI();
    }
    labSelectedIdx = -1;
    labEditingOrigName = '';
    const newIdx = PALETTES.findIndex(x => x.name.toLowerCase() === paramPal.name.toLowerCase());
    setLabSubtab('parametric');
    renderParamLabSavedList();
    if(newIdx >= 0) loadParamIntoLab(newIdx);
    toast(`Moved "${paramPal.name}" to Parametric Palettes`);
  }else{
    setLabSubtab('parametric');
    plabSelectedIdx = -1;
    plabEditingOrigName = '';
    plabDraftSlots = normalizeParamSlots(paramPal.slots);
    plabTestHue = normHue360(paramPal.default_hue ?? 210);
    if($('#plabName')) $('#plabName').value = paramPal.name;
    if($('#plabGroup')) $('#plabGroup').value = paramPal.group || '';
    if($('#plabVariantLabel')) $('#plabVariantLabel').value = paramPal.variant_label || '';
    if($('#plabRoleMap')) $('#plabRoleMap').value = paramPal.role_map || 'normal';
    if($('#plabDefaultHue')) $('#plabDefaultHue').value = String(plabTestHue);
    if($('#plabTestHue')) $('#plabTestHue').value = String(plabTestHue);
    renderParamLabSlots();
    toast(`Converted "${paramPal.name}" to Parametric — click Save Recipe to keep`);
  }
});

$('#plabToColorBtn')?.addEventListener('click', async () => {
  const cur = buildParamLabObj();
  if(!cur || !cur.name){ toast('Enter a recipe name first', true); return; }
  const resolved = resolveParametricPalette(cur, plabTestHue);
  const colorPal = normalizePaletteObj({
    name: resolved.name,
    kind: 'color',
    bg: resolved.bg,
    low: resolved.low,
    low_mid: resolved.low_mid,
    high_mid: resolved.high_mid,
    high: resolved.high,
    alt: {},
    group: resolved.group || '',
    variant_label: resolved.variant_label || '',
    role_map: resolved.role_map || 'normal',
    builtin: false,
  });
  const wasSaved = plabSelectedIdx >= 0 && PALETTES[plabSelectedIdx];
  const prevName = wasSaved ? (plabEditingOrigName || PALETTES[plabSelectedIdx].name) : '';
  if(wasSaved){
    const nameConflict = PALETTES.find(x => x.name.toLowerCase() === colorPal.name.toLowerCase());
    if(nameConflict && colorPal.name.toLowerCase() !== prevName.toLowerCase()){
      const ok = await uiConfirm(
        `A palette named "${nameConflict.name}" already exists. Moving "${prevName}" as "${colorPal.name}" will overwrite it. Continue?`,
        { title: 'Overwrite Palette', okText: 'Overwrite', danger: true }
      );
      if(!ok) return;
    }
    if(HOST){
      try{
        const res = await api('/palettes', {
          method: 'POST',
          body: JSON.stringify({ action: 'upsert', palette: colorPal, prev_name: prevName }),
        });
        if(Array.isArray(res?.palettes)){
          replacePalettesList(res.palettes);
        }
      }catch(e){
        toast(`Move failed: ${e.message}`, true);
        return;
      }
    }else{
      PALETTES[plabSelectedIdx] = colorPal;
      sortPalettes();
      multiPreviewKey = '';
      renderPalettes(); renderMacros(); renderLabSavedPalettes(); renderParamLabSavedList(); syncPalCycleUI();
    }
    plabSelectedIdx = -1;
    plabEditingOrigName = '';
    const newIdx = PALETTES.findIndex(x => x.name.toLowerCase() === colorPal.name.toLowerCase());
    setLabSubtab('color');
    renderLabSavedPalettes();
    if(newIdx >= 0) loadPaletteIntoLab(newIdx);
    toast(`Moved "${colorPal.name}" to Color Palettes (at ${plabTestHue}°)`);
  }else{
    setLabSubtab('color');
    labSelectedIdx = -1;
    labEditingOrigName = '';
    if(typeof setLabStops === 'function'){
      setLabStops([colorPal.low, colorPal.low_mid, colorPal.high_mid, colorPal.high], colorPal.bg, {});
    }
    if($('#labName')) $('#labName').value = colorPal.name;
    if($('#labGroup')) $('#labGroup').value = colorPal.group || '';
    if($('#labVariantLabel')) $('#labVariantLabel').value = colorPal.variant_label || '';
    if($('#labRoleMap')) $('#labRoleMap').value = colorPal.role_map || 'normal';
    toast(`Converted "${colorPal.name}" to Color Palette — click Save Palette to keep`);
  }
});

$('#labCloneToParamBtn')?.addEventListener('click', () => {
  const cur = buildLabPaletteObj();
  if(!cur || !cur.name){ toast('Enter a palette name first', true); return; }
  const paramPal = convertColorPaletteToParametric(cur);
  const cloneName = `${cur.name} (Param)`;
  setLabSubtab('parametric');
  plabSelectedIdx = -1;
  plabEditingOrigName = '';
  plabDraftSlots = normalizeParamSlots(paramPal.slots);
  plabTestHue = normHue360(paramPal.default_hue ?? 210);
  if($('#plabName')) $('#plabName').value = cloneName;
  if($('#plabGroup')) $('#plabGroup').value = paramPal.group || '';
  if($('#plabVariantLabel')) $('#plabVariantLabel').value = paramPal.variant_label || '';
  if($('#plabRoleMap')) $('#plabRoleMap').value = paramPal.role_map || 'normal';
  if($('#plabDefaultHue')) $('#plabDefaultHue').value = String(plabTestHue);
  if($('#plabTestHue')) $('#plabTestHue').value = String(plabTestHue);
  renderParamLabSlots();
  toast(`Cloned "${cur.name}" to Parametric draft — click Save Recipe to keep`);
});

$('#plabCloneToColorBtn')?.addEventListener('click', () => {
  const cur = buildParamLabObj();
  if(!cur || !cur.name){ toast('Enter a recipe name first', true); return; }
  const resolved = resolveParametricPalette(cur, plabTestHue);
  const cloneName = `${cur.name} (${plabTestHue}°)`;
  setLabSubtab('color');
  labSelectedIdx = -1;
  labEditingOrigName = '';
  if(typeof setLabStops === 'function'){
    setLabStops([resolved.low, resolved.low_mid, resolved.high_mid, resolved.high], resolved.bg, {});
  }
  if($('#labName')) $('#labName').value = cloneName;
  if($('#labGroup')) $('#labGroup').value = resolved.group || '';
  if($('#labVariantLabel')) $('#labVariantLabel').value = resolved.variant_label || '';
  if($('#labRoleMap')) $('#labRoleMap').value = resolved.role_map || 'normal';
  toast(`Cloned "${cur.name}" at ${plabTestHue}° to Color draft — click Save Palette to keep`);
});
renderParamLabSavedList();

// ---- Palette Color Cycler ----
const COLOR_CYCLE_MODES = [
  ['bpm_pal', 'BPM → Next Palette'],
  ['bpm_var', 'BPM → Next Variant'],
  ['bpm_rot', 'BPM → Rotate Colors'],
  ['audio_pal', 'Audio Peak → Next Palette'],
  ['audio_var', 'Audio Peak → Next Variant'],
  ['audio_rot', 'Audio Peak → Rotate Colors'],
];
const PARAM_CYCLE_MODES = [
  ['param_smooth', 'Smooth Hue Drift'],
  ['bpm_jump45', 'BPM → Hue Jump (+45°)'],
  ['bpm_jump90', 'BPM → Hue Jump (+90°)'],
  ['bpm_jump137', 'BPM → Hue Jump (Golden)'],
  ['bpm_param_rec', 'BPM → Next Recipe'],
  ['audio_jump90', 'Audio Peak → Hue Jump'],
  ['audio_param_rec', 'Audio Peak → Next Recipe'],
];
function coercePalCycleMode(isParam, mode){
  const list = isParam ? PARAM_CYCLE_MODES : COLOR_CYCLE_MODES;
  if(list.some(([v]) => v === mode)) return mode;
  return list[0][0];
}
function renderPalCycleModeOptionsHtml(isParam, currentMode){
  const list = isParam ? PARAM_CYCLE_MODES : COLOR_CYCLE_MODES;
  const eff = coercePalCycleMode(isParam, currentMode);
  return list.map(([val, lbl]) => `<option value="${val}" ${val === eff ? 'selected' : ''}>${lbl}</option>`).join('');
}
window.renderPalCycleModeOptionsHtml = renderPalCycleModeOptionsHtml;

let palCycleOn = false, palCycleMode = 'bpm_pal', palCycleDiv = 1, palCycleRand = false, palCycleIdx = 0, palCycleNextAt = 0, palCycleSmoothAt = 0, palCycleBusy = false, palBassAvg = 0.05, palLastPeakAt = 0;
const deckCycleState = {};
function getDeckCycle(deckId){
  if(!deckCycleState[deckId]){
    deckCycleState[deckId] = {
      on: false, mode: 'bpm_pal', div: 1, rand: false, idx: 0, nextAt: 0, smoothAt: 0, busy: false, lastPeakAt: 0,
      pal: null, pool: new Set(palCycleSelected ? [...palCycleSelected] : getPaletteGroups().map(g => g.key))
    };
  }
  return deckCycleState[deckId];
}
function pickNextIdx(len, curIdx, rand){
  if(len <= 1) return 0;
  if(!rand) return (curIdx + 1) % len;
  let next = Math.floor(Math.random() * len);
  if(next === curIdx) next = (curIdx + 1 + Math.floor(Math.random() * (len - 1))) % len;
  return next;
}
function rotatePaletteBands(base){
  const norm = normalizePaletteObj(base);
  if(!norm) return null;
  const nextAlt = {};
  if(norm.alt?.low_mid) nextAlt.low = norm.alt.low_mid;
  if(norm.alt?.high_mid) nextAlt.low_mid = norm.alt.high_mid;
  if(norm.alt?.high) nextAlt.high_mid = norm.alt.high;
  if(norm.alt?.low) nextAlt.high = norm.alt.low;
  if(norm.kind === 'parametric' && norm.slots){
    const s = norm.slots;
    return normalizePaletteObj({
      ...norm,
      slots: {
        ...s,
        low: s.low_mid || s.low,
        low_mid: s.high_mid || s.low_mid,
        high_mid: s.high || s.high_mid,
        high: s.low || s.high,
      },
      alt: nextAlt,
    });
  }
  return normalizePaletteObj({
    ...norm,
    low: norm.low_mid,
    low_mid: norm.high_mid,
    high_mid: norm.high,
    high: norm.low,
    alt: nextAlt,
  });
}
function nextVariantInGroup(curPal, rand, zoneKey){
  const active = curPal || PALETTES[0];
  if(!active) return null;
  const gk = getPaletteGroupKey(active);
  const grp = getPaletteGroups().find(g => g.key === gk);
  if(!grp || grp.items.length <= 1) return null;
  const curIdx = Math.max(0, grp.items.findIndex(p => p.name === active.name));
  const nextIdx = pickNextIdx(grp.items.length, curIdx, rand);
  const nextPal = grp.items[nextIdx];
  rememberGroupVariant(nextPal, zoneKey);
  return nextPal;
}
function shiftPaletteColors(zoneOverride){
  if(guardLock()) return;
  const deckId = zoneOverride !== undefined ? zoneOverride : (activeDeckId || '');
  const dc = deckId ? getDeckCycle(deckId) : null;
  const sid = deckId ? lastDeckScene[deckId] : (lastDeckScene[''] || activeSceneId);
  const sceneCols = sid && typeof extractSceneColors === 'function' ? extractSceneColors(scenesCache[sid]) : null;
  const base = (dc && dc.pal) || (sceneCols && sceneCols.length > 1 ? { name: scenesCache[sid]?.name || sid, colors: sceneCols } : null) || curPalette || PALETTES[0];
  const nextPal = rotatePaletteBands(base);
  if(!nextPal) return;
  if(dc) dc.pal = nextPal;
  applyPalette(nextPal, false, deckId);
}
$('#shiftPaletteBtn')?.addEventListener('click', () => shiftPaletteColors());
$('#palHueSlider')?.addEventListener('input', e => applyLivePaletteHueShift(undefined, Number(e.target.value), false));
$('#palHueSlider')?.addEventListener('change', e => applyLivePaletteHueShift(undefined, Number(e.target.value), true));
$('#palHueSlider')?.addEventListener('dblclick', () => applyLivePaletteHueShift(undefined, null, true));
$('#palHueReset')?.addEventListener('click', () => applyLivePaletteHueShift(undefined, null, true));

function resolveParamStepForZone(mode, rand, zoneKey, pool, curIdxRef){
  const z = zoneKey || '';
  const active = getZoneActivePalette(z);
  const firstParam = PALETTES.find(p => p.kind === 'parametric') || null;
  if(mode === 'bpm_jump45' || mode === 'bpm_jump90' || mode === 'bpm_jump137' || mode === 'audio_jump90'){
    const base = active?.kind === 'parametric' ? active : firstParam;
    if(!base) return null;
    const baseStep = mode === 'bpm_jump45' ? 45 : (mode === 'bpm_jump137' ? 137 : 90);
    const step = rand ? (35 + Math.floor(Math.random() * 145)) : baseStep;
    const nextHue = normHue360(getParamBaseHue(z, base.default_hue) + step);
    paramBaseHueByZone[z] = nextHue;
    if(!z){
      for(const id of Object.keys(layoutsCache || {})){
        if(layoutsCache[id]?.enabled !== false) paramBaseHueByZone[id] = nextHue;
      }
    }
    updateParametricSwatchPreviews(z);
    return { pal: resolveParametricPalette(base, nextHue), fromParamHue: true };
  }
  if(mode === 'bpm_param_rec' || mode === 'audio_param_rec'){
    let groups = getPaletteGroups('parametric').filter(g => isGroupInPool(g, pool));
    if(!groups.length) groups = getPaletteGroups('parametric');
    if(!groups.length) return null;
    curIdxRef.idx = pickNextIdx(groups.length, curIdxRef.idx, rand);
    const raw = getActiveVariantForGroup(groups[curIdxRef.idx], z);
    const h = getParamBaseHue(z, raw.default_hue);
    paramBaseHueByZone[z] = h;
    return { pal: resolveParametricPalette(raw, h), fromParamHue: false };
  }
  return null;
}

function stepSmoothParamHue(zoneKey, div, dtMs, onDone){
  const z = zoneKey || '';
  const active = getZoneActivePalette(z);
  if(!active || active.kind !== 'parametric'){ onDone(); return; }
  const effBpm = bpm || 120;
  const dtBeats = dtMs / (60000 / effBpm);
  const degPerBeat = 30 / Math.max(0.5, Number(div) || 1);
  const delta = Math.max(1, Math.round(dtBeats * degPerBeat));
  const nextHue = normHue360(getParamBaseHue(z, active.default_hue) + delta);
  paramBaseHueByZone[z] = nextHue;
  if(!z){
    for(const id of Object.keys(layoutsCache || {})){
      if(layoutsCache[id]?.enabled !== false) paramBaseHueByZone[id] = nextHue;
    }
  }
  updateParametricSwatchPreviews(z);
  const resolved = resolveParametricPalette(active, nextHue);
  applyPalette(resolved, true, z, { fromParamHue: true }).finally(onDone);
}

function stepDeckPalCycler(deckId){
  const dc = getDeckCycle(deckId);
  if(!layoutsCache[deckId] || layoutsCache[deckId].enabled === false){
    dc.on = false;
    return;
  }
  if(dc.busy || !dc.on || S.lock || !HOST) return;
  const paramRes = resolveParamStepForZone(dc.mode, dc.rand, deckId, dc.pool, dc);
  if(paramRes){
    dc.pal = paramRes.pal;
    dc.busy = true;
    applyPalette(paramRes.pal, true, deckId, { fromParamHue: paramRes.fromParamHue }).finally(() => { dc.busy = false; });
    return;
  }
  let nextPal;
  if(dc.mode.endsWith('_rot')){
    const deckSid = lastDeckScene[deckId];
    const sceneCols = deckSid && typeof extractSceneColors === 'function' ? extractSceneColors(scenesCache[deckSid]) : null;
    const base = dc.pal || (sceneCols ? { name: scenesCache[deckSid]?.name || deckSid, colors: sceneCols } : null) || curPalette || PALETTES[0];
    nextPal = rotatePaletteBands(base);
    if(!nextPal) return;
    dc.pal = nextPal;
  }else if(dc.mode.endsWith('_var')){
    nextPal = nextVariantInGroup(dc.pal || curPalette, dc.rand, deckId);
    if(!nextPal) return;
    dc.pal = nextPal;
  }else{
    const groups = getPaletteGroups('color').filter(g => isGroupInPool(g, dc.pool));
    if(!groups.length) return;
    dc.idx = pickNextIdx(groups.length, dc.idx, dc.rand);
    nextPal = getActiveVariantForGroup(groups[dc.idx], deckId);
    dc.pal = nextPal;
  }
  dc.busy = true;
  applyPalette(nextPal, true, deckId).finally(() => { dc.busy = false; });
}
function checkAudioPeakCycler(lvls){
  if(!HOST || !Array.isArray(lvls) || !lvls.length) return;
  const anyDeckAudio = Object.values(deckCycleState).some(dc => dc.on && dc.mode.startsWith('audio_'));
  const globalAudio = palCycleOn && palCycleMode.startsWith('audio_');
  if(!globalAudio && !anyDeckAudio) return;
  const bins = Math.min(10, lvls.length);
  let sum = 0;
  for(let i = 0; i < bins; i++) sum += lvls[i];
  const bass = sum / bins;
  const now = Date.now();
  const isPeak = bass > 0.14 && bass > palBassAvg * 1.42;
  if(isPeak){
    if(globalAudio && now - palLastPeakAt > 360){
      palLastPeakAt = now;
      stepPalCycler();
    }
    for(const [did, dc] of Object.entries(deckCycleState)){
      if(dc.on && dc.mode.startsWith('audio_') && now - dc.lastPeakAt > 360){
        dc.lastPeakAt = now;
        stepDeckPalCycler(did);
      }
    }
  }
  palBassAvg = palBassAvg * 0.90 + bass * 0.10;
}
function syncPalCycleUI(){
  const btn = $('#palCycleBtn');
  if(btn){
    const dc = activeDeckId ? getDeckCycle(activeDeckId) : null;
    const isParam = isZoneParametricActive(activeDeckId || '');
    const on = dc ? dc.on : palCycleOn;
    const rawMode = dc ? dc.mode : palCycleMode;
    const mode = coercePalCycleMode(isParam, rawMode);
    if(dc) dc.mode = mode;
    else palCycleMode = mode;
    const div = dc ? dc.div : palCycleDiv;
    const rand = dc ? !!dc.rand : palCycleRand;
    const pool = dc ? dc.pool : palCycleSelected;
    const modeSel = $('#palCycleMode');
    if(modeSel){
      const nextKind = isParam ? 'parametric' : 'color';
      if(modeSel.dataset.palKind !== nextKind){
        modeSel.innerHTML = renderPalCycleModeOptionsHtml(isParam, mode);
        modeSel.dataset.palKind = nextKind;
      }
      modeSel.value = mode;
    }
    if($('#palCycleDiv')) $('#palCycleDiv').value = String(div);
    if($('#palCycleRand')) $('#palCycleRand').checked = rand;
    btn.classList.toggle('on', on);
    btn.textContent = on ? 'Cycle ON' : 'Cycle OFF';
    const info = $('#palCycleInfo');
    const poolCount = getPaletteGroups(isParam ? 'parametric' : 'color').filter(g => isGroupInPool(g, pool)).length;
    if(info){
      if(!on) info.textContent = `manual · ${poolCount} selected`;
      else if(mode === 'param_smooth'){
        info.textContent = `smooth drift · ${getParamBaseHue(activeDeckId || '')}°`;
      }else if(mode.includes('_jump')){
        const effBpm = bpm || 120;
        info.textContent = mode.startsWith('bpm') ? `${effBpm} BPM · hue jump` : 'audio peak · hue jump';
      }else if(mode.endsWith('_param_rec')){
        const effBpm = bpm || 120;
        info.textContent = mode.startsWith('bpm') ? `${effBpm} BPM · ÷${div} (${poolCount} rec)` : `audio peak (${poolCount} rec)`;
      }else if(mode.endsWith('_var')){
        const effBpm = bpm || 120;
        const active = dc ? dc.pal : curPalette;
        const grp = active ? getPaletteGroups().find(g => g.key === getPaletteGroupKey(active)) : null;
        const vCnt = grp ? grp.items.length : 0;
        info.textContent = mode.startsWith('bpm') ? `${effBpm} BPM · ÷${div} (${vCnt} var)` : `audio peak (${vCnt} var)`;
      }else{
        const effBpm = bpm || 120;
        info.textContent = mode.startsWith('bpm') ? `${effBpm} BPM · ÷${div} (${poolCount})` : `audio peak (${poolCount})`;
      }
    }
  }
  document.querySelectorAll('.lprev-card').forEach(card => {
    const did = card.dataset.deck;
    if(!did) return;
    const sel = card.querySelector('[data-cyc-mode]');
    if(!sel) return;
    const dc = getDeckCycle(did);
    const isParam = isZoneParametricActive(did);
    const coerced = coercePalCycleMode(isParam, dc.mode);
    dc.mode = coerced;
    const nextKind = isParam ? 'parametric' : 'color';
    if(sel.dataset.palKind !== nextKind){
      sel.innerHTML = renderPalCycleModeOptionsHtml(isParam, coerced);
      sel.dataset.palKind = nextKind;
    }
    if(sel.value !== coerced) sel.value = coerced;
  });
}
function stepPalCycler(){
  if(palCycleBusy || !palCycleOn || S.lock || !HOST) return;
  const mode = palCycleMode;
  const ref = { idx: palCycleIdx };
  const paramRes = resolveParamStepForZone(mode, palCycleRand, '', palCycleSelected, ref);
  if(paramRes){
    palCycleIdx = ref.idx;
    palCycleBusy = true;
    applyPalette(paramRes.pal, true, '', { fromParamHue: paramRes.fromParamHue }).finally(() => { palCycleBusy = false; });
    return;
  }
  let nextPal;
  if(mode.endsWith('_rot')){
    nextPal = rotatePaletteBands(curPalette || PALETTES[0]);
    if(!nextPal) return;
  }else if(mode.endsWith('_var')){
    nextPal = nextVariantInGroup(curPalette, palCycleRand, '');
    if(!nextPal) return;
  }else{
    const groups = getPaletteGroups('color').filter(g => isGroupInPool(g, palCycleSelected));
    if(!groups.length) return;
    palCycleIdx = pickNextIdx(groups.length, palCycleIdx, palCycleRand);
    nextPal = getActiveVariantForGroup(groups[palCycleIdx], '');
  }
  palCycleBusy = true;
  applyPalette(nextPal, true, '').finally(() => { palCycleBusy = false; });
}
$('#palPoolAllBtn')?.addEventListener('click', () => {
  const allKeys = getPaletteGroups().map(g => g.key);
  if(activeDeckId){
    getDeckCycle(activeDeckId).pool = new Set(allKeys);
    multiPreviewKey = '';
  }else{
    palCycleSelected = new Set(allKeys);
    savePalCyclePool();
  }
  renderPalettes(); syncPalCycleUI();
});
$('#palPoolNoneBtn')?.addEventListener('click', () => {
  if(activeDeckId){
    getDeckCycle(activeDeckId).pool.clear();
    multiPreviewKey = '';
  }else{
    palCycleSelected.clear();
    savePalCyclePool();
  }
  renderPalettes(); syncPalCycleUI();
});
$('#palCycleBtn')?.addEventListener('click', () => {
  if(activeDeckId){
    const dc = getDeckCycle(activeDeckId);
    dc.on = !dc.on;
    dc.nextAt = Date.now();
    multiPreviewKey = '';
  }else{
    palCycleOn = !palCycleOn;
    palCycleNextAt = Date.now();
  }
  syncPalCycleUI();
});
$('#palCycleMode')?.addEventListener('change', e => {
  if(activeDeckId){ getDeckCycle(activeDeckId).mode = e.target.value; multiPreviewKey = ''; }
  else{ palCycleMode = e.target.value; }
  syncPalCycleUI();
});
$('#palCycleDiv')?.addEventListener('change', e => {
  if(activeDeckId){
    const dc = getDeckCycle(activeDeckId);
    dc.div = Number(e.target.value) || 1;
    dc.nextAt = Date.now();
    multiPreviewKey = '';
  }else{
    palCycleDiv = Number(e.target.value) || 1;
    palCycleNextAt = Date.now();
  }
  syncPalCycleUI();
});
$('#palCycleRand')?.addEventListener('change', e => {
  if(activeDeckId){ getDeckCycle(activeDeckId).rand = e.target.checked; multiPreviewKey = ''; }
  else{ palCycleRand = e.target.checked; }
});

let sceneCycleSelected = null;
try{
  const savedScyc = JSON.parse(localStorage.getItem('ledfx_scene_cycle_pool') || 'null');
  if(Array.isArray(savedScyc)) sceneCycleSelected = new Set(savedScyc);
}catch(e){}
function saveSceneCyclePool(){
  if(!sceneCycleSelected) return;
  try{ localStorage.setItem('ledfx_scene_cycle_pool', JSON.stringify([...sceneCycleSelected])); }catch(e){}
}
let sceneCycleOn = false, sceneCycleDiv = '16b', sceneCycleRand = false, sceneCycleIdx = 0, sceneCycleNextAt = 0, sceneCycleBusy = false;
const deckSceneCycleState = {};
function getDeckSceneCycle(deckId){
  if(!deckSceneCycleState[deckId]){
    deckSceneCycleState[deckId] = { on: false, div: '16b', rand: false, idx: 0, nextAt: 0, busy: false, pool: null };
  }
  return deckSceneCycleState[deckId];
}
function sceneIntervalMs(val){
  const s = String(val || '16b');
  if(s.endsWith('s')) return Math.max(1000, Number(s.slice(0, -1)) * 1000);
  const beats = Number(s.replace('b','')) || 16;
  return (60000 / (bpm || 120)) * beats;
}
function getSceneCycleTargetIds(deckId){
  const all = Object.keys(scenesCache || {});
  if(deckId){
    return all.filter(id => !isSceneHidden(id) && sceneMatchesLayoutFor(scenesCache[id], deckId));
  }
  return all.filter(id => !isSceneHidden(id) && sceneMatchesLayout(scenesCache[id]));
}
function syncSceneCycleUI(){
  const scyc = activeDeckId ? getDeckSceneCycle(activeDeckId) : null;
  const on = scyc ? scyc.on : sceneCycleOn;
  const div = scyc ? scyc.div : sceneCycleDiv;
  const rand = scyc ? !!scyc.rand : sceneCycleRand;
  const pool = scyc ? scyc.pool : sceneCycleSelected;
  const nextAt = scyc ? scyc.nextAt : sceneCycleNextAt;
  if($('#sceneCycleDiv')) $('#sceneCycleDiv').value = div;
  if($('#sceneCycleRand')) $('#sceneCycleRand').checked = rand;
  const btn = $('#sceneCycleBtn');
  if(btn){
    btn.classList.toggle('on', on);
    btn.textContent = on ? 'Scene Cycle ON' : 'Scene Cycle OFF';
  }
  const apBtn = $('#apBtn');
  if(apBtn){
    apBtn.classList.toggle('on', on);
    apBtn.textContent = 'Auto-pilot ' + (on ? 'ON' : 'OFF');
  }
  const info = $('#sceneCycleInfo');
  if(info){
    const visIds = getSceneCycleTargetIds(activeDeckId);
    const poolCnt = pool ? visIds.filter(id => pool.has(id)).length : visIds.length;
    if(!on){ info.textContent = `${poolCnt} selected`; }
    else{
      const divLbl = $('#sceneCycleDiv')?.selectedOptions?.[0]?.textContent || div;
      const left = Math.max(0, Math.ceil((nextAt - Date.now()) / 1000));
      info.textContent = `${divLbl} · ${poolCnt} selected · ${left}s`;
    }
  }
}
function toggleSceneCycle(){
  if(activeDeckId){
    const scyc = getDeckSceneCycle(activeDeckId);
    scyc.on = !scyc.on;
    scyc.nextAt = Date.now() + sceneIntervalMs(scyc.div);
    multiPreviewKey = '';
  }else{
    sceneCycleOn = !sceneCycleOn;
    sceneCycleNextAt = Date.now() + sceneIntervalMs(sceneCycleDiv);
  }
  syncSceneCycleUI();
}
function stepSceneCycler(){
  if(S.lock || sceneCycleBusy) return;
  let ids = getSceneCycleTargetIds('');
  if(sceneCycleSelected) ids = ids.filter(id => sceneCycleSelected.has(id));
  if(typeof filterSceneIdsByHype === 'function') ids = filterSceneIdsByHype(ids);
  if(!ids.length) return;
  sceneCycleIdx = pickNextIdx(ids.length, sceneCycleIdx, sceneCycleRand);
  sceneCycleBusy = true;
  Promise.resolve(activateScene(ids[sceneCycleIdx], '', { forceNow: true, globalScope: true })).finally(() => { sceneCycleBusy = false; });
}
function stepDeckSceneCycler(deckId){
  const scyc = getDeckSceneCycle(deckId);
  if(!layoutsCache[deckId] || layoutsCache[deckId].enabled === false){
    scyc.on = false;
    return;
  }
  if(S.lock || scyc.busy || !scyc.on) return;
  let ids = getSceneCycleTargetIds(deckId);
  if(scyc.pool) ids = ids.filter(id => scyc.pool.has(id));
  if(typeof filterSceneIdsByHype === 'function') ids = filterSceneIdsByHype(ids);
  if(!ids.length) return;
  scyc.idx = pickNextIdx(ids.length, scyc.idx, scyc.rand);
  scyc.busy = true;
  Promise.resolve(activateScene(ids[scyc.idx], deckId, { forceNow: true })).finally(() => { scyc.busy = false; });
}
$('#sceneCycleBtn')?.addEventListener('click', toggleSceneCycle);
$('#sceneCycleDiv')?.addEventListener('change', e => {
  if(activeDeckId){
    const scyc = getDeckSceneCycle(activeDeckId);
    scyc.div = e.target.value;
    scyc.nextAt = Date.now() + sceneIntervalMs(scyc.div);
    multiPreviewKey = '';
  }else{
    sceneCycleDiv = e.target.value || '16b';
    sceneCycleNextAt = Date.now() + sceneIntervalMs(sceneCycleDiv);
  }
  syncSceneCycleUI();
});
$('#sceneCycleRand')?.addEventListener('change', e => {
  if(activeDeckId){ getDeckSceneCycle(activeDeckId).rand = e.target.checked; multiPreviewKey = ''; }
  else{ sceneCycleRand = e.target.checked; }
});
$('#scenePoolAllBtn')?.addEventListener('click', () => {
  if(activeDeckId){
    getDeckSceneCycle(activeDeckId).pool = new Set(getSceneCycleTargetIds(activeDeckId));
    multiPreviewKey = '';
  }else{
    sceneCycleSelected = new Set(Object.keys(scenesCache || {}));
    saveSceneCyclePool();
  }
  renderScenes();
  syncSceneCycleUI();
});
$('#scenePoolNoneBtn')?.addEventListener('click', () => {
  if(activeDeckId){
    getDeckSceneCycle(activeDeckId).pool = new Set();
    multiPreviewKey = '';
  }else{
    sceneCycleSelected = new Set();
    saveSceneCyclePool();
  }
  renderScenes();
  syncSceneCycleUI();
});

setInterval(() => {
  if(!HOST) return;
  const now = Date.now();
  if(palCycleOn){
    const mode = palCycleMode;
    if(mode === 'param_smooth'){
      if(!palCycleBusy && !S.lock && now - palCycleSmoothAt >= 150){
        const dt = palCycleSmoothAt ? Math.min(500, now - palCycleSmoothAt) : 150;
        palCycleSmoothAt = now;
        palCycleBusy = true;
        stepSmoothParamHue('', palCycleDiv, dt, () => { palCycleBusy = false; });
      }
    }else if(mode.startsWith('bpm')){
      const effBpm = bpm || 120;
      const div = Number(palCycleDiv) || 1;
      const intervalMs = (60000 / effBpm) * div;
      if(now >= palCycleNextAt){
        palCycleNextAt = now + intervalMs;
        stepPalCycler();
      }
    }
  }
  for(const [did, dc] of Object.entries(deckCycleState)){
    if(!dc.on) continue;
    if(!layoutsCache[did] || layoutsCache[did].enabled === false){
      dc.on = false;
      continue;
    }
    if(dc.mode === 'param_smooth'){
      if(!dc.busy && !S.lock && now - (dc.smoothAt || 0) >= 150){
        const dt = dc.smoothAt ? Math.min(500, now - dc.smoothAt) : 150;
        dc.smoothAt = now;
        dc.busy = true;
        stepSmoothParamHue(did, dc.div, dt, () => { dc.busy = false; });
      }
      continue;
    }
    if(!dc.mode.startsWith('bpm')) continue;
    const effBpm = bpm || 120;
    const intervalMs = (60000 / effBpm) * (dc.div || 1);
    if(now >= dc.nextAt){
      dc.nextAt = now + intervalMs;
      stepDeckPalCycler(did);
    }
  }
  if(sceneCycleOn && now >= sceneCycleNextAt){
    sceneCycleNextAt = now + sceneIntervalMs(sceneCycleDiv);
    stepSceneCycler();
    syncSceneCycleUI();
  }
  for(const [did, scyc] of Object.entries(deckSceneCycleState)){
    if(!scyc.on) continue;
    if(!layoutsCache[did] || layoutsCache[did].enabled === false){
      scyc.on = false;
      continue;
    }
    if(now >= scyc.nextAt){
      scyc.nextAt = now + sceneIntervalMs(scyc.div);
      stepDeckSceneCycler(did);
    }
  }
  if(typeof tickVariantCyclers === 'function') tickVariantCyclers(now);
}, 50);
// tabs
$('#tabs').addEventListener('click',e=>{ const b=e.target.closest('button'); if(!b) return;
  cancelActiveHits();
  if(b.dataset.t==='main') activeDeckId = b.dataset.deck || '';
  document.querySelectorAll('#tabs button').forEach(x=>x.classList.toggle('on',x===b));
  document.querySelectorAll('.pane').forEach(p=>p.hidden=p.id!=='pane-'+b.dataset.t);
  if(b.dataset.t==='diag'){
    $('#log').textContent=callLog.join('\n')||'no calls yet';
    if(typeof loadConfigFiles === 'function') loadConfigFiles();
  }
  if(b.dataset.t==='eq'){ if(typeof invalidateSpectrumSize === 'function') invalidateSpectrumSize(); requestAnimationFrame(drawSpectrum); }
  if(b.dataset.t==='main'){ renderDeckTabs(); renderScenes(); renderPalettes(); syncPalCycleUI(); syncSceneCycleUI(); syncFullColorUI(); syncMainCtlSliders(); syncPaletteHueUI(); if(typeof syncKeepPaletteUI === 'function') syncKeepPaletteUI(); if(typeof renderDeckFxSettings === 'function') renderDeckFxSettings(); if(typeof scheduleTubePreview === 'function') scheduleTubePreview(); }
  if(b.dataset.t==='designer'){ if(typeof renderSceneDesigner === 'function') renderSceneDesigner({ syncActive: true }); if(typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview(); }
  if(b.dataset.t==='virtuals'){ if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview(); }
  if(b.dataset.t==='lab'){
    if(typeof renderLabFromActivePills === 'function') renderLabFromActivePills();
    if(typeof renderParamLabSavedList === 'function') renderParamLabSavedList();
  }
  if(b.dataset.t==='layout'){ if(typeof renderLayoutEditorBoxes === 'function') renderLayoutEditorBoxes(); if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview(); }
  if(b.dataset.t==='live-settings'){ if(typeof renderLiveHitSettingsUI === 'function') renderLiveHitSettingsUI(); }
  syncVisSubscription(); });
$('#resync').addEventListener('click',()=>connect());
// status + scene cycler countdown
function updateStatus(){
  if($('#stBpm')) $('#stBpm').textContent=bpm||'—';
  const vs=Object.values(virtualsCache); const virtTxt=vs.length?`${vs.filter(v=>v.active).length}/${vs.length} active`:'—';
  if($('#stVirt')) $('#stVirt').textContent=virtTxt;
  if($('#virtCount')) $('#virtCount').textContent=vs.length?`(${virtTxt})`:'';
  if($('#stMode')) $('#stMode').textContent=`${S.qnt} · ${S.int} · ${S.trans} · ${S.guard?'guard':'no guard'}${S.lock?' · LOCK':''}`;
  if($('#diagInfo')) $('#diagInfo').textContent=HOST?`host ${HOST} · ${Object.keys(virtualsCache).length} virtuals`:'not connected';
}
setInterval(()=>{
  if(document.hidden) return;
  updateStatus();
  if(sceneCycleOn || (activeDeckId && getDeckSceneCycle(activeDeckId).on)) syncSceneCycleUI();
},1000);
