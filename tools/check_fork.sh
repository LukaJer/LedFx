#!/usr/bin/env bash
# Offline verification runner for the LedFx DJ fork.
# Runs Python unit tests, ClassVar audit, AST typing/logging checks, and JS syntax/unit tests.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PYTHON="${PYTHON:-.venv/bin/python}"
if [[ ! -x "$PYTHON" ]]; then
  PYTHON="python3"
fi

echo "==> [1/5] Fork Python unit tests"
"$PYTHON" -m unittest -v \
  tests/test_overlays_and_live_state.py \
  tests/test_a2_waves_2_3.py \
  tests/test_rgbw_and_output_conditioning.py \
  tests/test_cleanup_waves_1_2.py \
  tests/test_upstream_reconciliation.py \
  tests/test_device_health.py \
  tests/test_portable_roles.py \
  tests/test_cross_layout_sync.py \
  tests/test_setups_and_cues.py
"$PYTHON" -m pytest -q --noconftest tests/test_layouts_sync.py

echo "==> [2/5] ClassVar audit"
"$PYTHON" tools/classvar_audit.py

echo "==> [3/5] AST check (no explicit Any, no _LOGGER f-strings / Ruff G004)"
"$PYTHON" - <<'PY'
import ast
import glob
import sys

patterns = [
    "ledfx/live_state.py",
    "ledfx/live/*.py",
    "ledfx/energy_scaling.py",
    "ledfx/palettes_engine.py",
    "ledfx/roles.py",
    "ledfx/effects/tube_*.py",
    "ledfx/effects/audio_dsp/*.py",
    "ledfx/devices/utils/*.py",
    "ledfx/api/layouts.py",
    "ledfx/api/setups.py",
    "ledfx/api/cues.py",
    "ledfx/api/dmx.py",
    "ledfx/api/wled_info.py",
    "ledfx/api/wled_discover.py",
    "ledfx/mdns_manager.py",
    "ledfx/api/live_state.py",
    "ledfx/api/live_state_action.py",
    "ledfx/api/overlays.py",
    "ledfx/api/overlay.py",
    "ledfx/api/genre_packs.py",
    "ledfx/api/palettes.py",
    "ledfx/api/live_settings.py",
    "ledfx/api/scene_preview.py",
    "tests/fakes.py",
]

files = sorted({p for pat in patterns for p in glob.glob(pat)})
errors = []

for path in files:
    with open(path, "r", encoding="utf-8") as fh:
        tree = ast.parse(fh.read(), filename=path)
    for node in ast.walk(tree):
        # Flag `from typing import Any` or `typing.Any`
        if isinstance(node, ast.ImportFrom) and node.module == "typing":
            for alias in node.names:
                if alias.name == "Any":
                    errors.append(f"{path}:{node.lineno}: explicit Any import")
        elif isinstance(node, ast.Attribute) and node.attr == "Any":
            errors.append(f"{path}:{node.lineno}: explicit Any attribute")
        # Flag Ruff G004: _LOGGER.<level>(f"...")
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if (
                isinstance(node.func.value, ast.Name)
                and node.func.value.id == "_LOGGER"
                and node.args
                and isinstance(node.args[0], ast.JoinedStr)
            ):
                errors.append(f"{path}:{node.lineno}: _LOGGER f-string (Ruff G004)")

if errors:
    print("\n".join(errors), file=sys.stderr)
    sys.exit(1)
print(f"Checked {len(files)} fork Python files: 0 issues.")
PY

echo "==> [4/5] JS syntax check"
for f in ledfx_control/*.js; do
  node --check "$f"
done
echo "Checked $(ls -1 ledfx_control/*.js | wc -l) JS files: OK."

echo "==> [5/5] JS unit tests"
node --test tests/js/*.test.mjs

echo "==> All fork checks passed."
