"""Generate the small version file used by the live app's update check."""

import json
import re
from pathlib import Path


def main():
    root = Path(__file__).resolve().parents[1]
    html = (root / "index.html").read_text(encoding="utf-8")
    title = re.search(r"<title>Fantasy Stars Analyzer (\d+\.\d+\.\d+)</title>", html)
    release_block = re.search(r'<script id="appReleases" type="application/json">(.*?)</script>', html, re.S)
    if not title or not release_block:
        raise SystemExit("Missing app version or release notes in index.html")
    version = title.group(1)
    releases = json.loads(release_block.group(1))
    if sum(row.get("version") == version and bool(row.get("summary", "").strip()) for row in releases) != 1:
        raise SystemExit(f"Expected exactly one release note for {version}")
    data = {"version": version, "releases": releases}
    (root / "version.json").write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
