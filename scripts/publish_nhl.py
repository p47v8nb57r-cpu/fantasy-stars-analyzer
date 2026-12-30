"""Publish generated NHL files on top of current main, comparing snapshots by timestamp."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from datetime import datetime
import time

from nhl_boxscore_fallback import snapshot_mismatches

VERIFIED = {"data/nhl-20262027.json", "data/nhl-results-20262027.json"}
DATA_FILES = VERIFIED | {"data/nhl-20252026.json"}
PORTRAIT_MANIFEST = "assets/players/portraits.json"


def git(*args, env=None, data=None, check=True):
    return subprocess.run(
        ("git", *args), input=data, stdout=subprocess.PIPE, check=check, env=env,
    )


def tree_files(ref):
    records = git("ls-tree", "-r", "-z", ref, "--", "data", "assets/players").stdout
    return {
        path.decode(): fields.split()[2].decode()
        for row in records.split(b"\0") if row
        for fields, path in [row.split(b"\t", 1)]
    }


def timestamp(data):
    value = datetime.fromisoformat(json.loads(data)["updated"])
    if value.tzinfo is None:
        raise ValueError("NHL snapshot has no timezone")
    return value


def generated_files():
    names = git("ls-files", "-m", "-o", "--exclude-standard", "-z",
                "--", "data", "assets/players").stdout.decode().split("\0")
    return {
        name: Path(name).read_bytes() for name in sorted(set(names))
        if (name in DATA_FILES or name == PORTRAIT_MANIFEST
            or name.startswith("assets/players/") and name.endswith(".png"))
        and Path(name).is_file()
    }


def publish(candidates):
    original = tree_files("HEAD")
    local = {path: git("hash-object", "-w", "--stdin", data=body).stdout.decode().strip()
             for path, body in candidates.items()}
    for delay in (2, 5, None):
        git("fetch", "--no-tags", "origin", "refs/heads/main")
        base = git("rev-parse", "FETCH_HEAD").stdout.decode().strip()
        remote = tree_files(base)
        selected = {}
        # The manifest and the images refer to each other. Keep the remote set
        # if a portrait update already advanced it after this job checked out.
        portraits_changed = any(
            original.get(path) != remote.get(path)
            for path in original.keys() | remote.keys() if path.startswith("assets/players/")
        )
        for path, blob in local.items():
            previous = remote.get(path)
            if path in DATA_FILES:
                if previous and timestamp(candidates[path]) <= timestamp(git("cat-file", "blob", previous).stdout):
                    print(f"Keeping equally fresh or newer main snapshot for {path}", flush=True)
                    continue
            elif portraits_changed:
                continue
            if previous != blob:
                selected[path] = blob

        winners = {**remote, **selected}
        expected = {path: timestamp(git("cat-file", "blob", winners[path]).stdout).isoformat()
                    for path in sorted(VERIFIED & winners.keys())}
        if not selected:
            return expected
        if selected.keys() & VERIFIED and VERIFIED <= winners.keys():
            players, results = (json.loads(git("cat-file", "blob", winners[path]).stdout)
                                for path in ("data/nhl-20262027.json", "data/nhl-results-20262027.json"))
            differences = snapshot_mismatches(players, results["games"])
            if differences:
                raise ValueError(f"Refusing inconsistent NHL publication: {differences[:10]}")

        with tempfile.TemporaryDirectory() as directory:
            env = dict(os.environ, GIT_INDEX_FILE=str(Path(directory) / "index"))
            git("read-tree", base, env=env)
            for path, blob in selected.items():
                git("update-index", "--add", "--cacheinfo", f"100644,{blob},{path}", env=env)
            tree = git("write-tree", env=env).stdout.decode().strip()
        commit = git("commit-tree", tree, "-p", base, "-m", "Update NHL statistics").stdout.decode().strip()
        # A concurrent push rejects this non-force push. Re-read main and compare again.
        if git("push", "origin", f"{commit}:refs/heads/main", check=False).returncode == 0:
            return expected
        if delay is not None:
            time.sleep(delay)
    raise RuntimeError("Could not publish NHL data after three push attempts")


if __name__ == "__main__":
    candidates = generated_files()
    if candidates:
        expected = publish(candidates)
        Path(sys.argv[1]).write_text(json.dumps(expected))
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("verify=true", file=output)
