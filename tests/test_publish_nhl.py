import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import publish_nhl


def git(cwd, *args):
    return subprocess.check_output(
        ("git", *args), cwd=cwd, text=True, stderr=subprocess.PIPE,
    ).strip()


def snapshot(hour):
    return json.dumps({"updated": f"2026-12-11T{hour:02}:00:00+00:00"})


class PublishTest(unittest.TestCase):
    def test_retry_uses_latest_main_and_only_publishes_fresher_files(self):
        with tempfile.TemporaryDirectory() as directory:
            seed = Path(directory) / "seed"
            local = Path(directory) / "local"
            remote = Path(directory) / "remote.git"
            seed.mkdir()
            git(seed, "init", "-b", "main")
            git(seed, "config", "user.name", "Test")
            git(seed, "config", "user.email", "test@example.com")
            (seed / "data").mkdir()
            season = "data/nhl-20262027.json"
            results = "data/nhl-results-20262027.json"
            for name in (season, results):
                (seed / name).write_text(snapshot(8))
            git(seed, "add", ".")
            git(seed, "commit", "-m", "Seed")
            git(seed, "clone", "--bare", ".", str(remote))
            git(seed, "remote", "add", "origin", str(remote))
            git(seed, "clone", str(remote), str(local))
            git(local, "config", "user.name", "Test")
            git(local, "config", "user.email", "test@example.com")
            (local / season).write_text(snapshot(10))
            (local / results).write_text(snapshot(9))

            real_git = publish_nhl.git
            push_attempts = 0

            def racing_git(*args, **kwargs):
                nonlocal push_attempts
                if args[0] == "push":
                    push_attempts += 1
                    if push_attempts == 1:
                        (seed / results).write_text(snapshot(11))
                        (seed / "unrelated.txt").write_text("keep this")
                        git(seed, "add", ".")
                        git(seed, "commit", "-m", "Concurrent publication")
                        git(seed, "push", "origin", "main")
                return real_git(*args, **kwargs)

            cwd = Path.cwd()
            try:
                os.chdir(local)
                with patch.object(publish_nhl, "git", side_effect=racing_git), \
                     patch.object(publish_nhl.time, "sleep"):
                    expected = publish_nhl.publish(publish_nhl.generated_files())
                # A stale generated snapshot is harmless even after a later job.
                self.assertEqual(publish_nhl.publish({results: snapshot(9).encode()}), expected)
            finally:
                os.chdir(cwd)

            self.assertEqual(push_attempts, 2)
            self.assertEqual(expected[season], "2026-12-11T10:00:00+00:00")
            self.assertEqual(expected[results], "2026-12-11T11:00:00+00:00")
            self.assertEqual(git(remote, "show", f"main:{season}"), snapshot(10))
            self.assertEqual(git(remote, "show", f"main:{results}"), snapshot(11))
            self.assertEqual(git(remote, "show", "main:unrelated.txt"), "keep this")
            self.assertEqual((local / results).read_text(), snapshot(9))


if __name__ == "__main__":
    unittest.main()
