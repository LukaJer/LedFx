from types import SimpleNamespace

from ledfx.configuration.fields import VirtualIdStr
from ledfx.configuration.models import SceneVirtual, VirtualConfig
from ledfx.scenes import Scenes
from ledfx.virtuals import Virtual


def test_scene_virtual_optional_virtual_config():
    plain = SceneVirtual(type="fade", config={"gradient": "Rainbow"})
    assert "virtual_config" not in plain.model_dump()

    overridden = SceneVirtual(
        type="fade",
        config={"gradient": "Rainbow"},
        virtual_config={"mapping": "copy", "rows": 2, "grouping": 4, "rotate": 1},
    )
    dumped = overridden.model_dump()
    assert dumped["virtual_config"] == {
        "mapping": "copy",
        "rows": 2,
        "grouping": 4,
        "rotate": 1,
    }


def test_apply_scene_virtual_config_runtime_and_restore():
    base_cfg = VirtualConfig(
        name="Front", mapping="span", rows=1, grouping=1, rotate=0
    )
    runtime_history: list[VirtualConfig] = []

    class FakeVirtual:
        def __init__(self, cfg: VirtualConfig) -> None:
            self.config = cfg

    fake_virtual = FakeVirtual(base_cfg)

    class FakeVirtuals:
        def get(self, virtual_id: str) -> FakeVirtual | None:
            return fake_virtual if virtual_id == "front" else None

        def set_runtime_config(
            self, virtual_id: VirtualIdStr, config: VirtualConfig
        ) -> FakeVirtual:
            fake_virtual.config = config
            runtime_history.append(config)
            return fake_virtual

    fake_ledfx = SimpleNamespace(virtuals=FakeVirtuals())
    scenes = Scenes(fake_ledfx)

    # Apply scene-specific override: mutates runtime config only and caches base
    scenes._apply_scene_virtual_config(
        VirtualIdStr("front"),
        {"mapping": "copy", "rows": 2, "grouping": 4, "rotate": 1, "ignored": 99},
    )
    assert fake_virtual.config.mapping == "copy"
    assert fake_virtual.config.rows == 2
    assert fake_virtual.config.grouping == 4
    assert fake_virtual.config.rotate == 1
    assert scenes._base_virtual_configs["front"] is base_cfg

    # Switch to a scene without virtual_config: restores base config
    scenes._apply_scene_virtual_config(VirtualIdStr("front"), None)
    assert fake_virtual.config == base_cfg
    assert "front" not in scenes._base_virtual_configs
    assert len(runtime_history) == 2


def test_clear_base_virtual_config():
    base_cfg = VirtualConfig(name="Front")
    fake_ledfx = SimpleNamespace(virtuals=SimpleNamespace())
    scenes = Scenes(fake_ledfx)
    scenes._base_virtual_configs["front"] = base_cfg

    scenes.clear_base_virtual_config("front")
    assert "front" not in scenes._base_virtual_configs


def test_apply_scene_virtual_config_restores_entry_after_runtime_preview():
    entry_cfg = VirtualConfig(
        name="Rotator6000", mapping="span", rows=1, grouping=1, rotate=0
    )
    preview_cfg = VirtualConfig(
        name="Rotator6000", mapping="copy", rows=1, grouping=4, rotate=0
    )

    class FakeVirtual:
        def __init__(self, cfg: VirtualConfig, stored: VirtualConfig) -> None:
            self.config = cfg
            self.entry = SimpleNamespace(config=stored)

    fake_virtual = FakeVirtual(preview_cfg, entry_cfg)

    class FakeVirtuals:
        def get(self, virtual_id: str) -> FakeVirtual | None:
            return fake_virtual if virtual_id == "rotator6000" else None

        def set_runtime_config(
            self, virtual_id: VirtualIdStr, config: VirtualConfig
        ) -> FakeVirtual:
            fake_virtual.config = config
            return fake_virtual

    scenes = Scenes(SimpleNamespace(virtuals=FakeVirtuals()))

    # Even without _base_virtual_configs entry, switching to a scene without
    # virtual_config restores virtual.entry.config.
    scenes._apply_scene_virtual_config(VirtualIdStr("rotator6000"), None)
    assert fake_virtual.config == entry_cfg


def test_replace_config_invalidates_cached_props_without_active_effect():
    def _ignore_event(_ev: object) -> None:
        return None

    def _no_device(_did: object) -> None:
        return None

    base_cfg = VirtualConfig(
        name="Tube", mapping="span", rows=1, grouping=1, rotate=0
    )
    fake_ledfx = SimpleNamespace(
        config=SimpleNamespace(
            global_transitions=False,
            devices={},
        ),
        events=SimpleNamespace(fire_event=_ignore_event),
        devices=SimpleNamespace(get=_no_device),
    )
    virtual = Virtual(fake_ledfx, base_cfg)
    virtual._segments = [["dev1", 0, 35, False]]
    virtual.__dict__["pixel_count"] = 36
    virtual.__dict__["effective_pixel_count"] = 36
    virtual.__dict__["group_size"] = 1

    grouped_cfg = VirtualConfig(
        name="Tube", mapping="copy", rows=1, grouping=4, rotate=0
    )
    virtual.replace_config(grouped_cfg, sync_entry=False)

    assert virtual.config == grouped_cfg
    assert virtual.effective_pixel_count == 9
    assert virtual.group_size == 4
