"""From re-anchor-agent run uv run python ../contracts/agent/export.py."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "re-anchor-agent"))
from app.main import app

Path(__file__).with_name("openapi.json").write_text(
    json.dumps(app.openapi(), indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n"
)
