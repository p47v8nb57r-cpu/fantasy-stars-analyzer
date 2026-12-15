import sys
import unittest
from pathlib import Path
from urllib.error import URLError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from yetric_parallel_check import observe, run_once, scoring, summary


class ParallelCheckTest(unittest.TestCase):
    def test_scoring_keeps_zeros_and_requires_all_fields(self):
        teams = {"NYR": [1, 0, 0, 0, 1, 22], "BUF": [0, 0, 0, 1, 0, 19]}
        self.assertEqual(scoring({"42": [0, 0, 0, 0, 0]}, teams)["42.hits"], 0)
        teams["NYR"][-1] = None
        self.assertIsNone(scoring({"42": [0, 0, 0, 0, 0]}, teams))

    def test_incomplete_feed_preserves_baseline_and_later_logs_correction(self):
        state = {"matches": {}}
        key = "2026-12-14:BUF-NYR"

        def rows(facts):
            return {key: {"id": 12, "status": "FINISHED", "updated_at": None, "facts": facts}}

        observe(state, "yetric", rows({"NYR.saves": 21}), "first")
        observe(state, "yetric", rows(None), "second")
        record = state["matches"][key]["yetric"]
        self.assertFalse(record["complete"])
        self.assertEqual(record["facts"], {"NYR.saves": 21})
        observe(state, "yetric", rows({"NYR.saves": 22}), "third")
        self.assertEqual(record["first_complete_at"], "first")
        self.assertEqual(record["revisions"], [{"observed_at": "third",
                                               "changes": {"NYR.saves": [21, 22]}}])

        def network_error():
            raise URLError("unavailable")

        run_once(state, {"nhl": network_error, "yetric": lambda: rows({"NYR.saves": 22})})
        self.assertIn("nhl", state["last_run"]["errors"])
        self.assertNotIn("differences_nhl_to_yetric", summary(state, [key[:10]])["matches"][key])
