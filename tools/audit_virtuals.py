#!/usr/bin/env python3
"""Audit and safely prune unused virtuals and orphaned dummy devices in LedFx config."""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass, field
from pathlib import Path


@dataclass
class VirtualReport:
    vid: str
    is_device: str
    device_type: str
    layouts: list[str] = field(default_factory=list)
    role_map_refs: list[str] = field(default_factory=list)
    real_scenes: int = 0
    empty_scenes: int = 0
    external_segment_refs: list[str] = field(default_factory=list)
    other_file_refs: list[str] = field(default_factory=list)
    cached_effects: int = 0

    @property
    def category(self) -> str:
        if self.role_map_refs:
            return "child_inherited"
        if self.is_device and self.device_type != "dummy":
            return "hardware_device"
        if self.real_scenes > 0 or self.external_segment_refs or self.other_file_refs:
            return "active"
        if self.is_device and self.device_type == "dummy":
            return "orphaned_dummy"
        return "unused_logical"


def _load_json(path: Path) -> object:
    if not path.exists():
        return None
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _write_json(path: Path, data: object) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=4, sort_keys=True, ensure_ascii=False)
        fh.write("\n")
    tmp.replace(path)


def _as_dict_map(raw: object) -> dict[str, dict[str, object]]:
    out: dict[str, dict[str, object]] = {}
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, dict) and isinstance(item.get("id"), str):
                out[item["id"]] = item
    elif isinstance(raw, dict):
        for k, v in raw.items():
            if isinstance(k, str) and isinstance(v, dict):
                out[k] = v
    return out


def _collect_strings(obj: object, out: set[str]) -> None:
    if isinstance(obj, str):
        out.add(obj)
    elif isinstance(obj, list):
        for item in obj:
            _collect_strings(item, out)
    elif isinstance(obj, dict):
        for k, v in obj.items():
            if isinstance(k, str):
                out.add(k)
            _collect_strings(v, out)


def audit_config(
    config_dir: Path,
) -> tuple[dict[str, VirtualReport], list[str]]:
    virtuals_map = _as_dict_map(_load_json(config_dir / "virtuals.json"))
    devices_map = _as_dict_map(_load_json(config_dir / "devices.json"))
    layouts_raw = _load_json(config_dir / "layouts.json")
    scenes_raw = _load_json(config_dir / "scenes.json")

    layouts: dict[str, dict[str, object]] = (
        layouts_raw if isinstance(layouts_raw, dict) else {}
    )
    scenes: dict[str, dict[str, object]] = (
        scenes_raw if isinstance(scenes_raw, dict) else {}
    )

    other_strings: dict[str, set[str]] = {}
    for fname in (
        "live_settings.json",
        "genre_packs.json",
        "setups.json",
        "dmx.json",
        "config.json",
    ):
        raw = _load_json(config_dir / fname)
        found: set[str] = set()
        if raw is not None:
            _collect_strings(raw, found)
        other_strings[fname] = found

    reports: dict[str, VirtualReport] = {}
    for vid, vdata in virtuals_map.items():
        is_dev = vdata.get("is_device")
        is_dev_str = is_dev if isinstance(is_dev, str) else ""
        dev_type = ""
        if is_dev_str and is_dev_str in devices_map:
            dt = devices_map[is_dev_str].get("type")
            if isinstance(dt, str):
                dev_type = dt
        effects = vdata.get("effects")
        eff_count = len(effects) if isinstance(effects, dict) else 0
        reports[vid] = VirtualReport(
            vid=vid,
            is_device=is_dev_str,
            device_type=dev_type,
            cached_effects=eff_count,
        )

    broken: list[str] = []

    # 1. Check virtuals.json segment references
    for vid, vdata in virtuals_map.items():
        segs = vdata.get("segments")
        if not isinstance(segs, list):
            continue
        for seg in segs:
            if not isinstance(seg, list) or not seg or not isinstance(seg[0], str):
                continue
            target = seg[0]
            if target != vid and target in reports:
                reports[target].external_segment_refs.append(f"virtual:{vid}")
            if target not in devices_map and target not in virtuals_map:
                broken.append(f"virtual '{vid}' references missing device/virtual '{target}'")

    # 2. Check layouts.json membership, role_map, and segment references
    for lid, ldata in layouts.items():
        if not isinstance(ldata, dict):
            continue
        l_devs = ldata.get("devices")
        if isinstance(l_devs, list):
            for dev_id in l_devs:
                if isinstance(dev_id, str) and dev_id not in devices_map:
                    broken.append(f"layout '{lid}' references missing device '{dev_id}'")
        l_virts = ldata.get("virtuals")
        if isinstance(l_virts, dict):
            for vid, vcfg in l_virts.items():
                if vid in reports:
                    reports[vid].layouts.append(lid)
                else:
                    broken.append(f"layout '{lid}' references missing virtual '{vid}'")
                if isinstance(vcfg, dict):
                    segs = vcfg.get("segments")
                    if isinstance(segs, list):
                        for seg in segs:
                            if not isinstance(seg, list) or not seg or not isinstance(seg[0], str):
                                continue
                            target = seg[0]
                            if target != vid and target in reports:
                                reports[target].external_segment_refs.append(
                                    f"layout:{lid}/{vid}"
                                )
                            if target not in devices_map and target not in virtuals_map:
                                broken.append(
                                    f"layout '{lid}' virtual '{vid}' segment references missing '{target}'"
                                )
        role_map = ldata.get("role_map")
        if isinstance(role_map, dict):
            for pvid, cvid in role_map.items():
                if isinstance(pvid, str):
                    if pvid in reports:
                        reports[pvid].role_map_refs.append(f"{lid}:parent")
                    else:
                        broken.append(
                            f"layout '{lid}' role_map parent '{pvid}' references missing virtual"
                        )
                if isinstance(cvid, str):
                    if cvid in reports:
                        reports[cvid].role_map_refs.append(f"{lid}:{pvid}")
                    else:
                        broken.append(
                            f"layout '{lid}' role_map '{pvid}' -> missing virtual '{cvid}'"
                        )
        sem_roles = ldata.get("semantic_roles")
        if isinstance(sem_roles, dict):
            for rkey, rvid in sem_roles.items():
                if isinstance(rvid, str) and rvid not in reports:
                    broken.append(
                        f"layout '{lid}' semantic_roles['{rkey}'] references missing virtual '{rvid}'"
                    )
        vsets = ldata.get("virtual_sets")
        if isinstance(vsets, dict):
            for sname, svids in vsets.items():
                if isinstance(svids, list):
                    for svid in svids:
                        if isinstance(svid, str) and svid not in reports:
                            broken.append(
                                f"layout '{lid}' virtual_sets['{sname}'] references missing virtual '{svid}'"
                            )

    # 3. Check scenes.json references (concrete virtuals + portable Scene.roles)
    used_scene_roles: dict[str, int] = {}
    for sid, sdata in scenes.items():
        if not isinstance(sdata, dict):
            continue
        svirts = sdata.get("virtuals")
        if isinstance(svirts, dict):
            for vid, scfg in svirts.items():
                is_empty = isinstance(scfg, dict) and len(scfg) == 0
                if vid in reports:
                    if is_empty:
                        reports[vid].empty_scenes += 1
                    else:
                        reports[vid].real_scenes += 1
                elif not is_empty:
                    broken.append(f"scene '{sid}' references missing virtual '{vid}'")
        sroles = sdata.get("roles")
        if isinstance(sroles, dict):
            for rkey, rcfg in sroles.items():
                if isinstance(rkey, str) and isinstance(rcfg, dict) and len(rcfg) > 0:
                    used_scene_roles[rkey] = used_scene_roles.get(rkey, 0) + 1

    if used_scene_roles:
        for ldata in layouts.values():
            if not isinstance(ldata, dict):
                continue
            sem_roles = ldata.get("semantic_roles")
            if not isinstance(sem_roles, dict):
                continue
            for rkey, rvid in sem_roles.items():
                if isinstance(rvid, str) and rvid in reports and rkey in used_scene_roles:
                    reports[rvid].real_scenes += used_scene_roles[rkey]

    # 4. Check other config files
    for vid, rep in reports.items():
        for fname, strings in other_strings.items():
            if vid in strings:
                rep.other_file_refs.append(fname)

    return reports, broken


def prune_virtuals(
    config_dir: Path,
    target_ids: list[str],
    reports: dict[str, VirtualReport],
) -> tuple[list[str], list[str]]:
    pruned_virtuals: list[str] = []
    pruned_devices: list[str] = []
    target_set = set(target_ids)

    # Validate safety of every requested target
    for vid in sorted(target_set):
        if vid not in reports:
            raise ValueError(f"Unknown virtual ID: {vid}")
        rep = reports[vid]
        if rep.category not in ("unused_logical", "orphaned_dummy"):
            raise ValueError(
                f"Refusing to prune '{vid}' (category={rep.category}, "
                f"real_scenes={rep.real_scenes}, role_map_refs={rep.role_map_refs}, "
                f"external_segment_refs={rep.external_segment_refs}, "
                f"other_file_refs={rep.other_file_refs})"
            )

    dummy_device_ids = {
        reports[vid].is_device
        for vid in target_set
        if reports[vid].category == "orphaned_dummy" and reports[vid].is_device
    }

    # 1. virtuals.json
    vpath = config_dir / "virtuals.json"
    vraw = _load_json(vpath)
    if isinstance(vraw, list):
        new_vlist = [
            item
            for item in vraw
            if not (isinstance(item, dict) and item.get("id") in target_set)
        ]
        pruned_virtuals = sorted(target_set)
        _write_json(vpath, new_vlist)
    elif isinstance(vraw, dict):
        new_vdict = {k: v for k, v in vraw.items() if k not in target_set}
        pruned_virtuals = sorted(target_set)
        _write_json(vpath, new_vdict)

    # 2. devices.json (only orphaned dummy devices)
    if dummy_device_ids:
        dpath = config_dir / "devices.json"
        draw = _load_json(dpath)
        if isinstance(draw, list):
            new_dlist = [
                item
                for item in draw
                if not (isinstance(item, dict) and item.get("id") in dummy_device_ids)
            ]
            pruned_devices = sorted(dummy_device_ids)
            _write_json(dpath, new_dlist)
        elif isinstance(draw, dict):
            new_ddict = {k: v for k, v in draw.items() if k not in dummy_device_ids}
            pruned_devices = sorted(dummy_device_ids)
            _write_json(dpath, new_ddict)

    # 3. layouts.json
    lpath = config_dir / "layouts.json"
    lraw = _load_json(lpath)
    if isinstance(lraw, dict):
        changed_layouts = False
        for ldata in lraw.values():
            if not isinstance(ldata, dict):
                continue
            lvirts = ldata.get("virtuals")
            if isinstance(lvirts, dict):
                for vid in list(lvirts.keys()):
                    if vid in target_set:
                        del lvirts[vid]
                        changed_layouts = True
            ldevs = ldata.get("devices")
            if isinstance(ldevs, list) and dummy_device_ids:
                filtered = [d for d in ldevs if d not in dummy_device_ids]
                if len(filtered) != len(ldevs):
                    ldata["devices"] = filtered
                    changed_layouts = True
            sem_roles = ldata.get("semantic_roles")
            if isinstance(sem_roles, dict):
                for rkey in list(sem_roles.keys()):
                    if sem_roles[rkey] in target_set:
                        del sem_roles[rkey]
                        changed_layouts = True
            vsets = ldata.get("virtual_sets")
            if isinstance(vsets, dict):
                for sname in list(vsets.keys()):
                    svids = vsets[sname]
                    if isinstance(svids, list):
                        filtered_vids = [v for v in svids if v not in target_set]
                        if len(filtered_vids) != len(svids):
                            if len(filtered_vids) >= 2:
                                vsets[sname] = filtered_vids
                            else:
                                del vsets[sname]
                            changed_layouts = True
        if changed_layouts:
            _write_json(lpath, lraw)

    # 4. scenes.json (remove empty {} snapshot entries for pruned virtuals)
    spath = config_dir / "scenes.json"
    sraw = _load_json(spath)
    if isinstance(sraw, dict):
        changed_scenes = False
        for sdata in sraw.values():
            if not isinstance(sdata, dict):
                continue
            svirts = sdata.get("virtuals")
            if isinstance(svirts, dict):
                for vid in list(svirts.keys()):
                    if vid in target_set and svirts[vid] == {}:
                        del svirts[vid]
                        changed_scenes = True
        if changed_scenes:
            _write_json(spath, sraw)

    return pruned_virtuals, pruned_devices


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Audit and safely prune unused virtuals and orphaned dummy devices."
    )
    parser.add_argument(
        "--config-dir",
        type=Path,
        default=Path("config"),
        help="Path to LedFx config directory (default: config)",
    )
    parser.add_argument(
        "--prune-safe",
        action="store_true",
        help="Prune all verified unused logical virtuals and orphaned dummy devices.",
    )
    parser.add_argument(
        "--prune",
        nargs="+",
        metavar="VID",
        help="Explicit list of virtual IDs to prune (still validated as safe).",
    )
    args = parser.parse_args(argv)

    reports, broken = audit_config(args.config_dir)

    by_cat: dict[str, list[VirtualReport]] = {}
    for rep in reports.values():
        by_cat.setdefault(rep.category, []).append(rep)

    print(f"Audited {len(reports)} virtuals in {args.config_dir}:")
    for cat in (
        "active",
        "child_inherited",
        "hardware_device",
        "unused_logical",
        "orphaned_dummy",
    ):
        items = sorted(by_cat.get(cat, []), key=lambda r: r.vid)
        print(f"\n[{cat}] ({len(items)})")
        for r in items:
            lay = ",".join(r.layouts) if r.layouts else "-"
            print(
                f"  {r.vid:28s} scenes={r.real_scenes}/{r.empty_scenes} "
                f"layouts={lay} dev={r.device_type or '-'}"
            )

    if broken:
        print(f"\nBROKEN REFERENCES ({len(broken)}):")
        for msg in broken:
            print(f"  - {msg}")
    else:
        print("\nBroken references: 0")

    targets: list[str] = []
    if args.prune_safe:
        targets = [
            r.vid
            for r in reports.values()
            if r.category in ("unused_logical", "orphaned_dummy")
        ]
    elif args.prune:
        targets = list(args.prune)

    if targets:
        pruned_v, pruned_d = prune_virtuals(args.config_dir, targets, reports)
        print(
            f"\nPruned {len(pruned_v)} virtual(s): {', '.join(pruned_v)}"
        )
        if pruned_d:
            print(
                f"Pruned {len(pruned_d)} orphaned dummy device(s): {', '.join(pruned_d)}"
            )
        post_reports, post_broken = audit_config(args.config_dir)
        print(
            f"Post-prune check: {len(post_reports)} virtuals remaining, "
            f"{len(post_broken)} broken references."
        )
        if post_broken:
            for msg in post_broken:
                print(f"  - {msg}")
            return 1
    elif broken:
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
