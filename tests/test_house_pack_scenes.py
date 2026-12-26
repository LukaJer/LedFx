import importlib
import pkgutil
from pathlib import Path

import ledfx.effects as effects_pkg
from ledfx.configuration.models import Scene
from ledfx.configuration.store import ConfigStore
from ledfx.effects import Effect
from ledfx.effects.twod import Twod

CONFIG_DIR = Path(__file__).resolve().parent.parent / "config"

EXPECTED_HOUSE_PACK_SCENES: dict[str, dict[str, object]] = {
    "front-candle-shimmer": {
        "name": "Candle Shimmer",
        "scene_tags": "chill,house",
        "virtuals": {"duo-pillars": "tube_lighthouse"},
    },
    "front-sunset-horizon": {
        "name": "Tide Pod",
        "scene_tags": "chill,house",
        "virtuals": {"duo-pillars": "tube_wave"},
    },
    "front-minimal-afterglow": {
        "name": "Goo Lagoon",
        "scene_tags": "chill,house",
        "virtuals": {"duo-matrix": "plasma2d"},
    },
    "deep-house-duo": {
        "name": "Onion Rings",
        "scene_tags": "chill,house",
        "virtuals": {"duo-pillars": "tube_ring_beat"},
    },
}


def _load_effect_registry() -> dict[str, type[Effect]]:
    for _, module_name, _ in pkgutil.iter_modules(
        effects_pkg.__path__, effects_pkg.__name__ + "."
    ):
        importlib.import_module(module_name)
    return Effect.registry()


def _load_config() -> dict[str, object]:
    store = ConfigStore.load(str(CONFIG_DIR), save_on_repair=False)
    return store.data.model_dump(mode="python")


def test_house_pack_scenes_present_with_expected_metadata() -> None:
    cfg = _load_config()
    scenes = cfg["scenes"]
    assert isinstance(scenes, dict)

    for scene_id, expected in EXPECTED_HOUSE_PACK_SCENES.items():
        assert scene_id in scenes, f"Missing scene {scene_id!r}"
        scene = scenes[scene_id]
        validated = Scene.model_validate(scene)
        assert validated.name == expected["name"]
        assert validated.scene_tags == expected["scene_tags"]
        assert validated.scene_image == "Wallpaper"

        expected_virtuals = expected["virtuals"]
        assert isinstance(expected_virtuals, dict)
        assert set(scene["virtuals"].keys()) == set(expected_virtuals.keys())
        for virtual_id, effect_type in expected_virtuals.items():
            entry = scene["virtuals"][virtual_id]
            assert entry["action"] == "activate"
            assert entry["type"] == effect_type


def test_virtual_ids_unique_and_layout_profiles_valid() -> None:
    cfg = _load_config()
    virtuals = cfg["virtuals"]
    assert isinstance(virtuals, list)
    ids = [v["id"] for v in virtuals if "id" in v]
    assert len(ids) == len(set(ids)), (
        f"Duplicate virtual IDs: {[vid for vid in set(ids) if ids.count(vid) > 1]}"
    )
    defined_virtual_ids = set(ids)

    scenes = cfg["scenes"]
    assert isinstance(scenes, dict)
    for scene_id in EXPECTED_HOUSE_PACK_SCENES:
        for virtual_id in scenes[scene_id]["virtuals"]:
            assert virtual_id in defined_virtual_ids, (
                f"Scene {scene_id!r} references missing virtual {virtual_id!r}"
            )

    layouts = cfg.get("layout_profiles", {})
    assert isinstance(layouts, dict)
    for layout_id, layout in layouts.items():
        for virtual_id in layout.get("virtuals", {}):
            assert virtual_id in defined_virtual_ids, (
                f"Layout {layout_id!r} references missing virtual {virtual_id!r}"
            )


def test_house_pack_effect_configs_validate_strictly() -> None:
    cfg = _load_config()
    scenes = cfg["scenes"]
    virtuals_by_id = {v["id"]: v for v in cfg["virtuals"] if "id" in v}
    registry = _load_effect_registry()

    for scene_id in EXPECTED_HOUSE_PACK_SCENES:
        for virtual_id, entry in scenes[scene_id]["virtuals"].items():
            effect_type = entry["type"]
            assert effect_type in registry, (
                f"Scene {scene_id!r} virtual {virtual_id!r} uses unknown effect {effect_type!r}"
            )
            effect_cls = registry[effect_type]
            if issubclass(effect_cls, Twod):
                rows = virtuals_by_id[virtual_id]["config"].get("rows", 1)
                assert rows > 1, (
                    f"2D effect {effect_type!r} in {scene_id!r} targets {virtual_id!r} with rows={rows}"
                )
            effect_cfg = entry["config"]
            assert isinstance(effect_cfg, dict)

            unknown_keys = set(effect_cfg.keys()) - set(
                effect_cls.Config.model_fields.keys()
            )
            assert not unknown_keys, (
                f"Scene {scene_id!r} virtual {virtual_id!r} has unknown config keys: {unknown_keys}"
            )

            validated = effect_cls.Config.model_validate(effect_cfg)
            assert validated is not None
