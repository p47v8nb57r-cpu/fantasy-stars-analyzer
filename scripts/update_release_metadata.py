"""Generate release metadata and the standalone update history."""

import json
import re
from html import escape
from pathlib import Path


def history_page(root, releases):
    notes = sorted(releases, key=lambda item: tuple(map(int, item["version"].split("."))), reverse=True)
    entries = "\n".join(
        f'<li><h3>{escape(item["version"])}</h3><p>{escape(item["summary"])}</p></li>'
        for item in notes
    )
    checklist_sections = []
    repo = "https://github.com/p47v8nb57r-cpu/fantasy-stars-analyzer/blob/main/"
    for path, label in (("UPPDATERINGSFORSLAG.md", "Genomförda uppdateringsförslag"), ("ISSUES.md", "Åtgärdade ärenden")):
        source = (root / path).read_text(encoding="utf-8")
        titles = re.findall(r"^(?:- |\d+\. )\[x\] \*\*(.+?)\*\*", source, re.M | re.I)
        items = "".join(f"<li>{escape(title)}</li>" for title in titles)
        checklist_sections.append(f'<section><h2>{label}</h2><ul>{items}</ul><p><a href="{repo}{path}">Läs dokumentationen i repot</a></p></section>')
    return f"""<!doctype html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Uppdateringshistorik – Fantasy Stars Analyzer</title>
<style>
:root {{ color-scheme: light dark; font-family: system-ui,sans-serif; line-height: 1.55; }}
body {{ max-width: 48rem; margin: auto; padding: 1.5rem; }}
h1 {{ font-size: clamp(1.75rem, 7vw, 2.5rem); line-height: 1.15; }}
h3 {{ margin: 0; font-variant-numeric: tabular-nums; }}
.releases {{ list-style: none; padding: 0; }}
.releases li {{ border-block-start: 1px solid GrayText; padding: .75rem 0; }}
.releases p {{ margin: .2rem 0 0; }}
</style>
</head>
<body>
<main>
<p><a href="./">Fantasy Stars Analyzer</a></p>
<h1>Uppdateringshistorik</h1>
<section aria-labelledby="releaseHeading">
<h2 id="releaseHeading">Versionsnotiser</h2>
<ol class="releases">
{entries}
</ol>
</section>
{"".join(checklist_sections)}
</main>
</body>
</html>
"""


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
    (root / "all_updates_history.html").write_text(history_page(root, releases), encoding="utf-8")


if __name__ == "__main__":
    main()
