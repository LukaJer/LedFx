# Plan A4 — Setups, Cross-Layout Sync & Role-Based Portable Scenes

> **Status:** Planned (Design Complete — Ready for Phased Implementation)
> **Scope:**
> 1. **Semantic Layout Roles & Role-Based Portable Scenes** (including non-destructive dynamic role-inferred fallback for all 192 existing concrete scenes)
> 2. **Cross-Layout Sync** (**Scene/Control Link** + opt-in zero-drift **Frame Mirror** with tube-aware L↔R transforms)
> 3. **Named Rig Setups & Whole-Rig Spatial Virtuals** (front → main → back whole-rig sweeps with DDP conflict arbitration)
> 4. **Multi-Zone Cues** (one-click choreographed snapshots across tubes + DMX + whole-rig)
> **Depends on:** Plan A3 (`LivePerformanceManager`, non-destructive runtime `compose_effect_config`, persistent `OverlayLayer`, already implemented)
> **Related docs:** [ROADMAP.md](../ROADMAP.md), [docs/fork/ARCHITECTURE.md](../docs/fork/ARCHITECTURE.md), [plans/A3_overlays_and_live_state.md](A3_overlays_and_live_state.md)

---

## 1. Motivation & Current Gaps

Today, the fork already supports multiple simultaneously enabled layouts (e.g., `libelle` + `pair-i` + `dmx-rig`) and exact-shape parent/child layout cloning (`pair-i` and `pair-ii` inheriting from `duo` via `parent_layout_id` + `role_map`). However, four live-rig limitations remain:

1. **Scenes are locked to concrete virtual IDs across different shapes:** `config/scenes.json` currently has **192 scenes** bound to layout-specific virtuals (`rotator3000`, `rotator6000`, `duo-pillars`, `single-tube`, `dragonfly`, `duo-copy`, `remap`, `duo-matrix`, etc.). A great scene authored on `Libelle` (6 tubes) cannot run on `Pair I` (2 tubes) or `Single` (1 tube) without manually duplicating it.
2. **No cross-layout sync or mirroring:** Running `Pair I` (`wledbb06`/`07`) and `Pair II` (`wledbb08`/`09`) as a matched front/back or left/right stage pair requires clicking scenes/palettes twice, and stochastic effects (`tube_beat_flash`, `tube_twinkle`, `tube_fluorescent`) immediately drift apart between the two pairs.
3. **No named Rig Setups or Whole-Rig sweeps:** Switching between venue rigs (*Full Club*: `Libelle` + `Pair I` + `DMX Rig`, *4-Tube*: `Pair I` + `Pair II`, *Desk Test*: `Single`) means manually toggling layouts in the Layouts tab, and there is no unified spatial virtual to run a front → mid → back depth wave across multiple layouts.
4. **No one-click Multi-Zone Cues:** Coordinating a cohesive look across `Libelle` + `Pair I` + `DMX Rig` requires switching decks and triggering 3 scenes sequentially instead of firing one atomic cue.

---

## 2. Zero-Breakage Compatibility Guarantees

All 192 existing scenes in `config/scenes.json`, all 6 existing layouts in `config/layouts.json` (`libelle`, `duo`, `pair-i`, `pair-ii`, `single`, `dmx-rig`), and all user virtuals in `config/virtuals.json` **must continue working identically with zero mandatory migration**:

| Invariant | How Plan A4 Enforces It |
| --- | --- |
| **Existing `config/scenes.json` unchanged** | `Scene.virtuals` stays untouched. New `Scene.roles` is optional (`dict[str, SceneVirtual] \| None = Field(None, json_schema_extra=_UNSET)`), so `model_dump()` omits it completely on all existing scenes. |
| **Existing `parent_layout_id` + `role_map` preserved** | `LayoutProfile.role_map` remains strictly `parent_vid -> child_vid` (preserving `pair-i` / `pair-ii` ↔ `duo` 1:1). Semantic roles live in a separate additive field `LayoutProfile.semantic_roles: dict[str, str]`. |
| **No mutation of user `virtuals.json` entries** | Whole-rig virtuals use a reserved `rig-<setup_id>-*` namespace (marked runtime/managed) and never edit or delete user-authored virtuals. |
| **Existing layout toggles work when no Setup is active** | `active_setup_id` defaults to `""`. When empty, `/control` and backend behave identically to today's manual layout enable/disable flow. |
| **Zero DDP double-write flicker** | Activating a whole-rig virtual cleanly clears conflicting zone virtuals sharing physical devices, and activating a zone scene cleanly clears conflicting whole-rig virtuals. Frame-mirror followers pause their own effect thread while mirrored. |
| **Split `ConfigStore` isolation & OpenAPI v2 intact** | Setups & Cues live in a new portable domain file `setups.json` (`X_LEGACY: {"omit": True}` on `LedFxConfig`). Neither `Scene` nor `LayoutProfile` is in `openapi/ledfx-v2.json`, so committed v2 spec tests stay green. |
| **DMX scenes stay first-class** | Existing `dmx-pars` / `dmx-wash` concrete scenes keep working directly in `dmx-rig`, and participate seamlessly in Setups and Multi-Zone Cues without forcing DMX into tube-only semantic roles. |

---

## 3. Part 1 — Semantic Layout Roles & Role-Based Portable Scenes

### 3.1 Canonical Tube Role Vocabulary (`ledfx/roles.py`)

Each layout can map any subset of these canonical semantic roles to one of its virtuals:

| Category | Role Key | Meaning | Typical Geometry |
| --- | --- | --- | --- |
| **Core Geometry** | `all` | Whole layout as a single linear/span virtual | `rotator3000`, `duo-pillars`, `single-tube` |
| **Core Geometry** | `copy` | Whole layout in `copy` mode (same frame mirrored on every tube) | `dragonfly`, `duo-copy` |
| **Core Geometry** | `matrix` | Whole layout mapped as a 2D pixel grid | `remap`, `duo-matrix`, `single-matrix` |
| **Core Geometry** | `rings` | Ring-grouped linear view (`grouping=4` → 9 rings/tube) | Dedicated ring virtual, or `all` with runtime `virtual_config: {"grouping": 4}` |
| **Split / Symmetry** | `left` | Left half / wing of the layout | `leri` (or left tube of a pair) |
| **Split / Symmetry** | `right` | Right half / wing of the layout | `re` (or right tube of a pair) |
| **Split / Symmetry** | `odd` | Alternating odd-indexed tubes (`1, 3, 5…`) | Odd-tube virtual |
| **Split / Symmetry** | `even` | Alternating even-indexed tubes (`2, 4, 6…`) | Even-tube virtual |
| **Split / Symmetry** | `outer` | Outer perimeter / flanking tubes | Outer pair virtual |
| **Split / Symmetry** | `inner` | Inner / center tubes | Center tube(s) virtual |
| **Split / Symmetry** | `top` | Upper tier / front-most row | `libelle-top` |
| **Split / Symmetry** | `mid` | Middle tier / center row | `libelle-mid` |
| **Split / Symmetry** | `bottom` | Lower tier / rear-most row | `libelle-bottom` |

> **Child Layout Inheritance:** If a child layout (e.g., `pair-i`, `pair-ii`) has `parent_layout_id = "duo"` and leaves `semantic_roles` empty (or omits a key), `effective_semantic_roles(layout_id)` automatically inherits the parent's `semantic_roles` remapped through `child.role_map`! Child-level `semantic_roles` entries override inherited ones.

#### Initial Recommended Mapping for Existing `config/layouts.json`

| Layout | `all` | `copy` | `matrix` | `left` / `right` | `top` / `mid` / `bottom` |
| --- | --- | --- | --- | --- | --- |
| **`libelle`** | `rotator3000` | `dragonfly` | `remap` | `leri` / `re` | `libelle-top` / `libelle-mid` / `libelle-bottom` |
| **`duo`** *(inherited by `pair-i`, `pair-ii`)* | `duo-pillars` | `duo-copy` | `duo-matrix` | *(optional left/right virtuals, else fallback)* | — |
| **`single`** | `single-tube` | *(falls back to `all`)* | `single-matrix` | — | — |
| **`dmx-rig`** | *(uses concrete `dmx-pars`, `dmx-wash`)* | — | — | — | — |

*(Note: `rotator6000` in `libelle` is a circular-ordered 6-tube span; dynamic inverse lookup recognizes secondary alias virtuals such as `rotator6000` → `all` via an optional `role_aliases` heuristic or layout virtual inspection so existing `rotator6000` scenes also adapt cleanly to `Pair I` and `Single`!)*

### 3.2 Graceful Fallback Chain & Multi-Role Deduplication

When a scene targets a role that the destination layout does not explicitly define (e.g., a 3-tier `top`/`mid`/`bottom` scene played on `Pair I` or `Single`), `ledfx/roles.py` resolves it deterministically:

```python
ROLE_FALLBACKS: dict[str, tuple[str, ...]] = {
    "all":    ("all", "copy", "matrix"),
    "copy":   ("copy", "all"),
    "matrix": ("matrix", "all"),
    "rings":  ("rings", "all", "copy"),     # If falling back to "all"/"copy", inject grouping=4 unless scene overrides grouping
    "left":   ("left", "odd", "top", "all"),
    "right":  ("right", "even", "bottom", "all"),
    "odd":    ("odd", "left", "outer", "all"),
    "even":   ("even", "right", "inner", "all"),
    "outer":  ("outer", "top", "left", "odd", "all"),
    "inner":  ("inner", "mid", "right", "even", "all"),
    "top":    ("top", "outer", "left", "all"),
    "mid":    ("mid", "inner", "all"),
    "bottom": ("bottom", "outer", "right", "all"),
}
```

**Collision / Deduplication Rule:**
If multiple roles in one scene collapse onto the **same** concrete virtual on a smaller layout (for instance, `top`, `mid`, and `bottom` all fall back to `single-tube` on `Single`), we must **not** fire 3 conflicting effects on the same virtual. Instead:
1. Keep only **one** winner per resolved `target_vid`, prioritized by:
   - Exact (non-fallback) role match beats fallback match.
   - Among equal fallback distances: `all` > `mid` > `inner` > `left` > `odd` > `top` > `copy` > `matrix` > declaration order.
2. When `rings` falls back to `all`/`copy`, merge `{"grouping": 4}` into the runtime `virtual_config` (unless the scene entry already specifies `virtual_config.grouping`), restoring the virtual's base config on deactivation just like existing `SCENE_VIRTUAL_CONFIG_KEYS`.

### 3.3 Unified Scene Resolution Pipeline (`resolve_scene_for_layout`)

Single pure function in `ledfx/roles.py`, used identically by `Scenes.activate()`, `Scenes.deactivate()`, `Scenes.is_active()`, `LivePerformanceManager._resolve_scene_target_vids()`, and `ScenePreviewEndpoint` (and mirrored in JS `core.js`):

```python
@dataclass(frozen=True)
class ResolvedSceneTarget:
    target_vid: str
    entry: SceneVirtual
    source_key: str               # original virtual_id or role name
    via: Literal["direct", "role_map", "semantic_role", "inferred_role"]
    fallback_from: str | None = None
    extra_virtual_config: dict[str, object] | None = None
```

Resolution order for `(scene, layout_id)`:

1. **No `layout_id` passed (legacy global call):** Use `scene.virtuals` directly (100% identical to today). If `scene.virtuals` is empty and `scene.roles` is set, resolve `scene.roles` against `active_layout_id` (or all enabled tube layouts).
2. **Tier A — Direct & `parent_layout_id`/`role_map` matches in `scene.virtuals`:**
   - Check if any active (`action != "ignore"` and non-empty) entry in `scene.virtuals` matches a virtual owned by `layout_id` directly, or maps via `layout.role_map`.
   - If matched and `scene.roles` is absent → return those exact targets (**zero behavior change** for all 192 existing scenes on their native layouts and `pair-i`/`pair-ii`!).
3. **Tier B — Explicit `scene.roles`:**
   - Resolve each `(role_name, scene_virtual)` in `scene.roles` against `effective_semantic_roles(layout_id)` using `ROLE_FALLBACKS` + deduplication.
   - If `scene.virtuals` *also* contains concrete entries belonging directly to `layout_id` (e.g., a hybrid scene with portable tube roles + explicit `dmx-pars`/`dmx-wash`, or a layout-specific override for `libelle`), concrete matches win on their specific virtuals and merge alongside role-resolved targets.
4. **Tier C — Dynamic Role-Inferred Fallback (cross-layout playback of existing 192 concrete scenes!):**
   - Triggers **only** when `layout_id` is specified, `scene.roles` is empty, and Tier A found **zero** matching virtuals in `layout_id` (for example: playing a `Libelle` `rotator3000` scene on `Pair I` or `Single`, or playing a `Pair` `duo-pillars` scene on `Libelle`).
   - **Step 1 (Inverse Role Lookup):** For each active `src_vid` in `scene.virtuals`, infer its semantic role:
     - First check every layout's `semantic_roles` for `vid == src_vid` (e.g. `rotator3000 -> "all"`, `dragonfly -> "copy"`, `remap -> "matrix"`, `leri -> "left"`, `re -> "right"`, `libelle-top -> "top"`).
     - Secondary geometry heuristic for unmapped non-DMX tube virtuals (like `rotator6000`):
       - If virtual belongs to a DMX layout (`dmx-rig` or DMX devices) → **never** auto-infer onto tube layouts (prevents DMX PAR scenes from accidentally hijacking tubes, and vice-versa!).
       - Else if `rows > 1` and `grouping == 1` → infer `"matrix"`.
       - Else if `mapping == "copy"` → infer `"copy"`.
       - Else if `grouping == 4` → infer `"rings"`.
       - Else → infer `"all"`.
   - **Step 2 (Forward Role Resolution):** Resolve the inferred roles against `effective_semantic_roles(layout_id)` via `ROLE_FALLBACKS` + deduplication!
   - **Step 3 (Safety Guard):** Skip if the target layout has no tube semantic roles (e.g., `dmx-rig`) so tube scenes never accidentally overwrite DMX fixtures.

### 3.4 Data Model Changes (Part 1)

In `ledfx/configuration/models.py`:

```python
class LayoutProfile(LedFxModel):
    ...
    parent_layout_id: str = ""
    role_map: dict[str, str] = Field(default_factory=dict)          # existing: parent_vid -> child_vid
    semantic_roles: dict[str, str] = Field(default_factory=dict)    # NEW: semantic_role -> virtual_id
    orientation: Literal["", "vertical", "horizontal"] = ""

class Scene(LedFxModel):
    name: str
    ...
    virtuals: dict[VirtualId, SceneVirtual] = {}                    # existing: concrete virtuals (unchanged)
    roles: dict[str, SceneVirtual] | None = Field(                  # NEW: portable semantic role targets
        None, json_schema_extra=_UNSET
    )
```

---

## 4. Part 2 — Cross-Layout Sync (`Scene Link` & `Frame Mirror`)

Cross-layout sync operates at the **layout/zone level** and is coordinated server-side by a new `SyncMixin` (`ledfx/live/sync.py`) inside `LivePerformanceManager` so desktop browsers, mobile/iPad clients, cyclers, Break/Drop, and API calls stay 100% consistent.

### 4.1 Sync Modes Per Zone

Each enabled layout can operate in one of three runtime sync modes (configured in a Setup or toggled live on the Main deck card):

| Mode | Behavior | Best For |
| --- | --- | --- |
| **`independent`** *(default)* | Completely standalone zone (today's behavior). | Independent `Libelle` + `DMX Rig`, or asymmetric multi-zone looks. |
| **`scene_link`** | **Control / Scene Sync:** Scene activation, Palette, Hue Shift, Keep Palette, Break, Drop, and Cyclers on the leader automatically mirror onto followers via `resolve_scene_for_layout()`. Followers run their own effect instances, with optional non-destructive follower modifiers (`flip_effect`, `phase_offset`). | `Pair I` + `Pair II` running the same scene with organic independent sparkle/random picks or opposite sweep directions, or `Libelle` + `Pair I` synced to the same portable scene. |
| **`frame_mirror`** | **Zero-Drift Pixel Frame Mirror:** Follower virtuals pause their own effect threads and receive exact rendered RGB frames pushed directly from leader virtuals at 45–60 FPS, with optional spatial transform (`copy`, `reverse_tubes`, `flip_lr`, `reverse_pixels`). | Matched pairs (`Pair I` ↔ `Pair II`) where stochastic effects (`tube_beat_flash`, `tube_twinkle`, `tube_fluorescent`) must flash the exact same rings/tubes in lockstep! |

### 4.2 Scene/Control Link (`scene_link`) Details

- **Link Topology:** Directed `leader_layout_id -> follower_layout_id(s)` (validated acyclic, max depth 1 — a follower cannot itself be a leader, keeping behavior immediately predictable mid-gig).
- **What propagates automatically from leader → followers:**
  - `activate_scene_locked(scene_id, zone_id=leader)` → resolves and activates `scene_id` on every `scene_link` follower (respecting each follower's own `semantic_roles` + `role_map`!).
  - Palette changes, Palette Rotation, Hue Shift, Keep Palette, Break/Drop triggers on leader → mirrored to followers.
- **Per-Follower Non-Destructive Overrides** (applied inside `ComposerMixin.compose_effect_config()`, never written to `scenes.json` or `virtuals.json`):
  - `invert_flip: bool` — XOR-flips `flip` on the follower's effect (so outward/scroll waves mirror opposite directions between front and back!).
  - `invert_mirror_sides: bool` — flips `mirror_sides` / `direction` on tube effects if supported in `schema_props`.
  - `phase_offset: float` (`0.0..1.0`, default `0.0`) — shifts `beat_offset` / `gradient_roll` / `tube_phase_spread` where present in `schema_props`.
- **What stays independent per zone:**
  - Deck Blackout, Whiteout, Dim, and Strobe overlays (`zone_out_mode` + `OverlayLayer`), so you can black out `Pair II` while `Pair I` keeps playing!
  - Manual deck click on a follower: offers a clear visual badge (`🔗 Linked → Pair I`). Clicking a different scene directly on a follower either detaches it to `independent` (default, with toast `"Pair II unlinked from Pair I"`) so the DJ never gets blocked by a stuck lock mid-set.

### 4.3 Frame Mirror (`frame_mirror`) Architecture in `ledfx/virtuals.py`

#### Virtual Pairing
When `follower_layout` enters `frame_mirror` mode following `leader_layout`, `SyncMixin` pairs their virtuals:
1. If both share the same `parent_layout_id` (e.g., `pair-i` and `pair-ii` under `duo`): pair by shared parent virtual ID (`duo-pillars ↔ pair-ii-pillars`, `duo-copy ↔ pair-ii-copy`, `duo-matrix ↔ pair-ii-matrix`) — 100% exact!
2. Otherwise: pair by matching `effective_semantic_roles` (`all ↔ all`, `copy ↔ copy`, `matrix ↔ matrix`, `left ↔ left`, `right ↔ right`).

#### Lock-Safe Push Pipeline (`Virtual`)
To avoid render-thread deadlocks, double-flushing, or dropped frames:
1. On `Virtual`:
   - `self._mirror_targets: list[tuple[Virtual, str]] = []` (leader stores its active followers + transform name).
   - `self._mirror_source_id: str | None = None` (follower records its leader; while set, `follower.is_mirror_follower` is `True`).
2. When attaching a mirror pair `(leader_v, follower_v, transform)`:
   - Stop `follower_v`'s own effect thread (clearing any active effect non-destructively or pausing its thread without clearing persisted config), activate `follower_v`'s segments (`follower_v.activate_segments()`), and ensure `Virtuals.check_and_deactivate_devices()` treats `follower_v.is_mirror_follower` as active so follower WLED devices stay online!
   - Register `(follower_v, transform)` in `leader_v._mirror_targets` under `leader_v.lock`.
3. On every leader frame inside `Virtual.thread_function()` (right after `self.assembled_frame` is computed and **before** leader-specific `_oneshots` are applied, or right after `flush` using a clean snapshot of the pre-overlay `pixels`):
   - Snapshot `targets = tuple(self._mirror_targets)` while holding `self.lock`, then **release `leader.lock` before pushing to followers** (strict lock ordering → zero deadlock possibility!).
   - Call `follower_v.push_mirrored_frame(pixels_copy, transform, source_mapping=leader_v.config.mapping, source_rows=leader_v.config.rows)`.
4. Inside `follower_v.push_mirrored_frame(...)`:
   - Acquire `follower_v.lock` (non-blocking `acquire(blocking=False)` — if follower is momentarily busy, skip 1 frame rather than ever stalling the leader's 45–60 FPS render thread!).
   - Apply spatial transform `transform_mirrored_frame(pixels, target_len, transform)`:
     - **`copy`**: Exact pixel copy (nearest/linear interpolated only if `len(pixels) != target_len`).
     - **`reverse_tubes`**: When `len(pixels) % 36 == 0` (standard 36-px RGBW tubes), reshapes `(n_tubes, 36, 3)` and reverses tube axis `[::-1, :, :]` → `[T0, T1]` becomes `[T1, T0]` while keeping vertical top/bottom intact!
     - **`flip_lr`**: Reverses tube order `(n_tubes, 36, 3)[::-1]` **AND** flips the 4 sides within each tube `(n_tubes, 4, 9, 3)[:, [3, 2, 1, 0], :, :]` (exact horizontal stage mirror!).
     - **`reverse_pixels`**: Full 1D reversal `pixels[::-1]` (great for linear strips or DMX PAR bars).
   - Run `follower_v._update_oneshots()` and flush through `follower_v`'s existing `_flush_simple_segments()` / `_flush_complex_segments()` path so **follower-local overlays (Blackout, Whiteout, Dim, Strobe) still composite independently!**
   - Call `follower_v._fire_update_event(mirrored_pixels)` so the follower's live Sim View / Optics preview in `/control` animates identically in real time!
5. **Clean Teardown:** Switching follower back to `independent`/`scene_link`, disabling the layout, or changing Setup removes the target from `leader_v._mirror_targets`, clears `follower_v._mirror_source_id`, flushes black if `flush_on_deactivate` is set, and runs `check_and_deactivate_devices()`.

---

## 5. Part 3 — Named Rig Setups & Whole-Rig Spatial Virtuals

### 5.1 Data Model (`config/setups.json`)

Added to `ledfx/configuration/models.py` and persisted in a new portable domain file `setups.json` (`ConfigStore.DOMAIN_FILES`):

```python
ZoneRole = Literal["main", "front", "back", "left", "right", "booth", "dmx", "accent"]
SyncMode = Literal["independent", "scene_link", "frame_mirror"]
MirrorTransform = Literal["copy", "reverse_tubes", "flip_lr", "reverse_pixels"]

class SetupZone(LedFxModel):
    layout_id: str
    zone_role: ZoneRole = "main"
    order: int = 0                                      # Depth/sweep order (0=front -> N=back)
    sync_mode: SyncMode = "independent"
    sync_leader: str = ""                               # layout_id of leader when linked/mirrored
    mirror_transform: MirrorTransform = "copy"
    invert_flip: bool = False                           # scene_link follower option
    phase_offset: float = Field(0.0, ge=0.0, le=1.0)   # scene_link follower option

class WholeRigConfig(LedFxModel):
    enabled: bool = False
    include_dmx: bool = False                           # Keep tube-only by default so 36px tube math stays crisp

class RigSetup(LedFxModel):
    name: str
    description: str = ""
    zones: list[SetupZone] = Field(default_factory=list)
    whole_rig: WholeRigConfig = Field(default_factory=WholeRigConfig)

class SetupCue(LedFxModel):
    name: str
    setup_id: str = ""                                  # "" = global cue; or scoped to a setup
    tags: str = ""
    notes: str = ""
    # Keys may be a zone_role ("main", "front", "dmx"), a concrete layout_id, or "__rig__"
    zone_scenes: dict[str, str] = Field(default_factory=dict)
    palette: str = ""                                   # Optional palette override on cue fire
    hue_shift: int | None = Field(None, ge=-180, le=180)
    sync_overrides: dict[str, SyncMode] = Field(default_factory=dict)
```

On `LedFxConfig`:
```python
setups: dict[str, RigSetup] = Field(default_factory=dict, json_schema_extra={X_LEGACY: {"omit": True}})
active_setup_id: str = Field("", json_schema_extra={X_LEGACY: {"omit": True}})
setup_cues: dict[str, SetupCue] = Field(default_factory=dict, json_schema_extra={X_LEGACY: {"omit": True}})
```

> **Storage Note:** To keep `ConfigStore.DOMAIN_FILES` clean (1 field ↔ 1 file, or a wrapper `SetupsFile` like `dmx.json`), store `setups` and `setup_cues` together in `config/setups.json` (mirroring the `DMX_FILE_NAME` pattern in `ledfx/configuration/store.py`), while `active_setup_id` stays in `config.json` (machine-local, just like `active_layout_id`).

### 5.2 Whole-Rig Spatial Virtuals (`rig-<setup_id>-*`)

When `setup.whole_rig.enabled` is `True`, activating the Setup auto-provisions (or updates) up to 4 managed virtuals stitched from the Setup's ordered tube zones (`order` ascending, e.g., `front` (`pair-i`) → `main` (`libelle`) → `back` (`pair-ii`)):

| Managed Virtual ID | Mapping | Geometry | Enables |
| --- | --- | --- | --- |
| `rig-<id>-all` | `span` | All tubes across all tube zones concatenated in zone `order` (36 px/tube) | Full-room linear sweeps, chases, `tube_beat_flash`, `tube_lighthouse`, `tube_piston` across all 8–10 tubes! |
| `rig-<id>-copy` | `copy` | All tubes across all tube zones in `copy` mode | Full-room identical per-tube visuals (`tube_monolith_shadow`, `tube_interference`, `tube_halo`) at 1× render cost! |
| `rig-<id>-depth` | `span` | 1 segment-group per zone tier (`front` → `main` → `back`, or `rows = N_zones`) | **Front-to-Back Depth Wave** sweeps across stage depth! |
| `rig-<id>-rings` | `span`, `grouping=4` | All tubes ring-grouped (9 rings/tube) | Synchronized ring pulses across the entire rig. |

Plus a synthetic runtime zone `"__rig__"` whose `semantic_roles` map:
- `all` → `rig-<id>-all`
- `copy` → `rig-<id>-copy`
- `rings` → `rig-<id>-rings`
- `top` / `mid` / `bottom` (when 2–3 zones exist) → `front` / `main` / `back` zone `all` virtuals!
  *(That means an existing 3-tier `top`/`mid`/`bottom` portable scene automatically turns into a **Front / Main / Back** depth choreography across the entire room!)*

#### Critical Hardware Invariant — Whole-Rig vs. Per-Zone DDP Arbitration
Because `rig-<id>-all` shares physical WLED devices with `libelle` (`rotator3000`) and `pair-i` (`duo-pillars`), **two active virtuals must never flush competing frames to the same WLED IP at the same time**:
- **Rule 1:** Activating a scene on `"__rig__"` (a Whole-Rig sweep) automatically clears active effects on all member zone virtuals (and temporarily suspends any `frame_mirror` links between those zones so `rig-<id>-*` owns the devices exclusively).
- **Rule 2:** Activating a scene on any individual member zone (e.g., `libelle` or `pair-i`) automatically clears active effects on all `rig-<id>-*` virtuals first (and restores configured `frame_mirror` links), handing control cleanly back to per-zone decks!
- **Rule 3:** Managed `rig-<id>-*` virtuals are tagged `auto_generated = True` (or `managed_by_setup = setup_id`) so they are excluded from user virtual deletion clutter and deactivated cleanly when switching away from the Setup.

### 5.3 Multi-Zone Cues (`SetupCue`)

A **Cue** is a lightweight, named rig state that fires atomically in one click:
- Example 1 — *"Warehouse Peak"*: `main (libelle)` → `Beat Helix`, `front (pair-i)` → `Strobe Pillars`, `dmx (dmx-rig)` → `DMX Bass Pulse`, `palette` → `"Neon Acid"`.
- Example 2 — *"Full-Room Depth Sweep"*: `__rig__` → `Tube Tide` (sweeps across all 8–10 tubes front-to-back) + `dmx` → `DMX UV Deep`.
- Example 3 — *"4-Tube Mirror Drop"*: `front (pair-i)` → `Beat Flash II`, `sync_overrides: {"pair-ii": "frame_mirror"}`, `dmx` → `DMX Drop Whiteout`.

**Atomic Execution (`LivePerformanceManager.activate_cue_atomic(cue_id)`):**
1. Acquires `self._lock`.
2. Applies `sync_overrides` (if any) before activating scenes.
3. Applies cue `palette` / `hue_shift` (if specified) *before* activating scenes so Frame 0 renders with the cue's exact colors (zero flash, reusing Plan A3's pre-activation composer!).
4. Resolves each key in `cue.zone_scenes`:
   - `"__rig__"` → targets active Setup's Whole-Rig zone (arbitrating per-zone virtuals).
   - Matching `zone_role` in active Setup (e.g. `"main"`, `"front"`, `"dmx"`) → resolves to that zone's `layout_id` (making Cues portable across different Setups too!).
   - Concrete `layout_id` → targets that layout directly.
5. Activates each target zone via `_activate_scene_locked(..., persist=True)` — skipping follower layouts that are actively synced/mirrored to a leader already activated by the same cue.
6. Broadcasts a single `Event.LIVE_STATE_UPDATE` snapshot.

**Capture Current Rig as Cue:** One click in Main → All Zones reads `live_state.active_scenes` across every enabled layout (plus active palette/hue) and opens a tiny name+tags modal to save it as a `SetupCue`.

---

## 6. REST API & Live State Surface

### 6.1 New Endpoints (`ledfx/api/setups.py`)
- `GET /api/setups` — returns `{ active_setup_id, setups, cues, runtime_sync }`.
- `POST /api/setups` — create or update a `RigSetup` (validates no duplicate physical devices across its zones, acyclic `sync_leader` links).
- `PUT /api/setups` — `{ action: "activate", id }` or `{ action: "deactivate" }` (switches enabled layouts, applies zone sync/mirrors, provisions/syncs `rig-*` virtuals).
- `DELETE /api/setups` — `{ id }` (deletes Setup; cleans up any `rig-<id>-*` managed virtuals).
- `GET / POST / PUT / DELETE /api/cues` — CRUD + `{ action: "activate", id }` (routed through `LivePerformanceManager.activate_cue_atomic`).

### 6.2 Backwards-Compatible Extensions to Existing Endpoints
- `POST /api/layouts` (`ledfx/api/layouts.py`): accepts optional `semantic_roles: dict[str, str]`; validates keys against known canonical roles (or logs warning) and values against layout virtual IDs.
- `POST /api/scenes` (`ledfx/api/scenes.py`): accepts optional `roles: dict[str, dict]`; validates `SceneVirtual` entries identically to `virtuals`.
- `PUT /api/scenes` (`ledfx/api/scenes.py`): existing `layout_id` parameter now flows through `resolve_scene_for_layout()` (so direct, `role_map`, explicit `roles`, and dynamic inferred fallback all work automatically).
- `POST /api/scenes/{scene_id}/preview` (`ledfx/api/scene_preview.py`): accepts optional `layout_id` in request body so hover previews render role-based and cross-layout-adapted scenes directly onto the target layout's geometry!
- `POST /api/live_state/action` (`ledfx/api/live_state_action.py`): adds actions:
  - `set_zone_sync`: `{ layout_id, sync_mode, sync_leader, mirror_transform, invert_flip, phase_offset }`
  - `activate_cue`: `{ cue_id }`
  - `activate_setup`: `{ setup_id }`
- `GET /api/live_state` / `Event.LIVE_STATE_UPDATE`: includes `active_setup_id`, `active_cue_id`, and `zone_sync: dict[layout_id, { mode, leader, transform, invert_flip, phase_offset }]`.

---

## 7. Frontend UX (`ledfx_control/` — Vanilla JS)

Keeping `/control` fast, zero-build, and uncluttered for live DJ use:

1. **Layouts Tab (`core.js`, `previews.js`):**
   - **Semantic Roles panel** inside the Layout Editor: compact 2-column dropdown grid (`all`, `copy`, `matrix`, `rings`, `left`, `right`, `odd`, `even`, `outer`, `inner`, `top`, `mid`, `bottom`) with a one-click **"Auto-Detect Roles"** button that infers mappings from virtual names/rows/mapping/grouping. Child layouts show inherited mappings dimmed with an override dropdown.
   - **Rig Setups section** at the top of the Layouts tab: cards for saved Setups (e.g., *Full Club*, *4-Tube Mirror*, *Desk Single*) with **Activate**, **Edit**, and **New Setup** drawer (pick layouts, drag/arrow sweep order, pick `zone_role`, configure default `Indep | Scene Link | Frame Mirror` + transform, toggle **Whole-Rig Virtuals**).
2. **Main Tab — All Zones Overview (`core.js`, `previews.js`, `scenes-virtuals.js`):**
   - **Active Setup pill** next to the `CONTROL ZONE` bar (quick switcher when ≥ 1 Setup is defined; shows `Manual` when none is active).
   - **Live Sync pill on each deck preview card** (when ≥ 2 tube layouts are enabled): compact clickable badge showing `Indep`, `🔗 Link → Pair I`, or `🪞 Mirror → Pair I` — clicking cycles or opens a tiny inline popover to change mode/leader/transform (`Copy` / `Flip L↔R` / `Rev Tubes`) mid-gig without leaving Main!
   - **Multi-Zone Cues bar** (collapsible strip above or alongside deck previews on All Zones): one-click cue tiles with zone summary chips + **"+ Snapshot Rig as Cue"** button.
   - **Whole-Rig deck tab** (`All Rig` / `Rig Sweep`) automatically appears in `#deckTabs` when the active Setup enables `whole_rig`.
3. **Main Tab — Per-Deck Scene Grid (`scenes-virtuals.js`):**
   - Portable (`roles`) scenes automatically appear on every compatible tube deck with a subtle **`PORTABLE`** glyph/badge.
   - Add a compact **"Cross-Layout"** toggle chip next to the scene search/filter bar (off by default to keep the grid clean): turning it ON reveals dynamically-adaptable scenes from other tube layouts (with a small source-layout tag like `from Libelle`), complete with live hover preview rendered onto the current deck's tubes!
4. **Scene Designer (`scene-designer.js`):**
   - **Target Mode toggle** (`Layout Virtuals` | `Portable Roles`) at the top of the virtuals list.
   - In **Portable Roles** mode, rows are keyed by semantic role (`all`, `copy`, `left`, `right`, `top`, `mid`, `bottom`, etc.) and display a live target pill (`→ rotator3000` when viewing `Libelle`, `→ duo-pillars` when viewing `Pair`, `→ single-tube (fallback)` when viewing `Single`) so you can instantly audition the exact same portable scene across every layout pill!
   - **"Convert to Portable"** button on existing concrete scenes: converts `virtuals` → `roles` using the layout's `semantic_roles`, letting you migrate favorite scenes gradually at your own pace.

---

## 8. Phased Implementation & Verification Plan

Each phase is self-contained, leaves the app 100% runnable and backwards-compatible, and ships with offline unit tests registered in `tools/check_fork.sh`.

### Phase 1 — Semantic Roles & Portable Scene Engine *(Backend + Config)*
- Add `ledfx/roles.py` (`CANONICAL_ROLES`, `ROLE_FALLBACKS`, `effective_semantic_roles`, `infer_roles_from_virtuals`, `resolve_scene_for_layout`).
- Add `LayoutProfile.semantic_roles` and `Scene.roles` in `ledfx/configuration/models.py`.
- Wire `resolve_scene_for_layout()` into `ledfx/scenes.py`, `ledfx/api/scenes.py`, `ledfx/api/layouts.py`, `ledfx/live/triggers.py`, `ledfx/live/cyclers.py`, and `ledfx/api/scene_preview.py`.
- Populate non-breaking `semantic_roles` on `libelle`, `duo`, and `single` in `config/layouts.json`.
- **Tests:** `tests/test_portable_roles.py` covering direct compat across all 192 existing scenes, `pair-i`/`pair-ii` inheritance, explicit `roles`, fallback chain + multi-role collision deduplication, dynamic cross-layout inference, DMX isolation guard, and `ScenePreviewEndpoint` with `layout_id`.

### Phase 2 — Portable Roles UI & Scene Designer *(Frontend)*
- Add Semantic Roles editor + Auto-Detect in Layouts tab (`ledfx_control/core.js`, `ledfx-control.html`).
- Add Portable Roles mode, live layout target badges, and **"Convert to Portable"** button in Scene Designer (`ledfx_control/scene-designer.js`).
- Add portable scene matching + opt-in **"Cross-Layout"** filter + deck-aware hover preview in `ledfx_control/core.js`, `ledfx_control/scenes-virtuals.js`, `ledfx_control/previews.js`.
- **Tests:** `tests/js/portable_roles.test.mjs` verifying JS role resolution matches Python `ledfx/roles.py` 1:1.

### Phase 3 — Cross-Layout Sync (`Scene Link` & `Frame Mirror`) *(Backend + Frontend)*
- Add lock-safe `Virtual._mirror_targets` / `push_mirrored_frame()` + `transform_mirrored_frame()` (`copy`, `reverse_tubes`, `flip_lr`, `reverse_pixels`) in `ledfx/virtuals.py`, plus `is_mirror_follower` support in `Virtuals.check_and_deactivate_devices()`.
- Add `ledfx/live/sync.py` (`SyncMixin`) for `scene_link` propagation, non-destructive follower modifiers (`invert_flip`, `phase_offset`), `frame_mirror` attach/detach/cycle-guard, and `zone_sync` live-state sync.
- Add `set_zone_sync` action in `ledfx/api/live_state_action.py` and per-deck live Sync/Mirror pills in Main (`ledfx_control/previews.js`, `ledfx_control/performance.js`).
- **Tests:** `tests/test_cross_layout_sync.py` covering `scene_link` propagation, follower `invert_flip`, `frame_mirror` exact pixel transforms (`copy`, `reverse_tubes`, `flip_lr`), independent follower overlays (Blackout/Whiteout on follower while mirrored), cycle rejection, and clean teardown.

### Phase 4 — Named Rig Setups, Whole-Rig Virtuals & Multi-Zone Cues *(Backend + Frontend)*
- Add `RigSetup`, `SetupZone`, `WholeRigConfig`, `SetupCue` models (`ledfx/configuration/models.py`) and `setups.json` split-file persistence (`ledfx/configuration/store.py`).
- Add `ledfx/api/setups.py` (`/api/setups`, `/api/cues`), whole-rig `rig-<id>-*` virtual provisioning + DDP conflict arbitration in `SyncMixin`, and `activate_cue_atomic()`.
- Add Setup Manager in Layouts tab + Setup switcher, Whole-Rig deck tab, and Multi-Zone Cues strip (+ "Snapshot Rig as Cue") on Main (`ledfx_control/core.js`, `ledfx_control/previews.js`, `ledfx_control/scenes-virtuals.js`, `ledfx-control.html`).
- Update `docs/fork/ARCHITECTURE.md`, `ledfx_control/README.md`, `AGENTS.md`, `tools/check_fork.sh`, and `ROADMAP.md`.
- **Tests:** `tests/test_setups_and_cues.py` covering Setup activation/deactivation, device conflict rejection, `rig-*` virtual generation & DDP arbitration, `setups.json` round-trip persistence, and atomic Multi-Zone Cue execution.

---

## 9. Verification & Hardware Sign-Off Checklist

Before marking Plan A4 complete:
- [ ] `bash tools/check_fork.sh` passes (including all 4 new test suites + JS tests + `classvar_audit.py` + AST `Any`/`G004` check).
- [ ] `uv run pytest -v --noconftest tests/api_v2/test_committed_spec.py tests/api_v2/test_spec_lint.py` passes unchanged.
- [ ] `.venv/bin/ruff check` passes with 0 warnings on all touched Python files.
- [ ] Regression check: load existing `config/` (`192` scenes, `6` layouts) and verify every existing scene resolves to its exact original virtual(s) on its native layout and `pair-i`/`pair-ii`.
- [ ] Physical rig verification on `wledbb00`–`09`: confirm `Pair I ↔ Pair II` `frame_mirror` (`flip_lr` & `reverse_tubes`) has zero visible lag/drift on `tube_beat_flash`, and confirm switching between Whole-Rig sweep and per-zone scenes produces zero DDP packet fighting.
