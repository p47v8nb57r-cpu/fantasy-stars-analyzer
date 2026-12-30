import copy
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import nhl_recovery as recovery

SEASON = "20262027"
NOW = datetime(2026, 12, 30, 9, tzinfo=timezone.utc)
DAY = "2026-12-29"


def official(gid, day=DAY, state="OFF", schedule_state="OK"):
    return {"id": int(gid), "season": int(SEASON), "gameType": 2, "gameDate": day,
            "gameState": state, "gameScheduleState": schedule_state, "homeTeam": {"abbrev": "COL"}, "awayTeam": {"abbrev": "SJS"}}


def outcome(day, pid="1"):
    return {"date": day, "teams": {"COL": [1, 0, 0, 1, 0, 20], "SJS": [0, 0, 0, 2, 0, 20]}, "skaters": {pid: [1, 0, 2, 0, 0]}}


def snapshot(day):
    return {"season": SEASON, "players": [{"id": 1, "lastPlayed": day, "last10": [{"date": day}]}], "teamCards": []}


class RecoveryTests(unittest.TestCase):
    def test_only_confirmed_regular_season_finals_and_bad_date(self):
        rows = [official("2026020626"), official("2026020627", state="LIVE"), official("2026020628", schedule_state="PPD")]
        results = recovery.official_finals({"currentDate": DAY, "games": rows}, DAY, SEASON)
        self.assertEqual(list(results), ["2026020626"])
        with self.assertRaises(ValueError):
            recovery.official_finals({"currentDate": "2026-12-28", "games": rows}, DAY, SEASON)

    def test_missing_and_incomplete_final_detected_and_probe_bounded(self):
        archive = {"season": SEASON, "games": {"2026020625": outcome("2026-12-28")}}
        players = snapshot("2026-12-28")
        fetch = lambda day: {"currentDate": day, "games": [official("2026020626")] if day == DAY else []}
        r = recovery.check(archive, players, SEASON, fetch, NOW)
        self.assertEqual(r["missing"], ["2026020626"])
        archive["games"]["2026020626"] = outcome(DAY)
        self.assertEqual(recovery.check(archive, players, SEASON, fetch, NOW)["stalePlayers"], ["1"])
        self.assertEqual(recovery.check(archive, snapshot(DAY), SEASON, fetch, NOW)["missing"], [])
        archive["games"]["2026020626"]["skaters"] = {}
        self.assertEqual(recovery.check(archive, players, SEASON, fetch, NOW)["missing"], ["2026020626"])
        older = {"games": {"2026020001": outcome("2026-10-01")}}
        self.assertLessEqual(len(recovery.probe_dates(older, NOW)), recovery.LOOKBACK_DAYS)

    def test_noop_when_archive_complete_and_check_does_not_mutate(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp);archive = {"season": SEASON, "games": {"2026020626": outcome(DAY)}}
            ap = path / f"nhl-results-{SEASON}.json";pp = path / f"nhl-{SEASON}.json"
            ap.write_text(json.dumps(archive));pp.write_text(json.dumps(snapshot(DAY)))
            before = (ap.read_bytes(), pp.read_bytes());calls = []
            nhl = SimpleNamespace(OUT=path, WEB_BASE="fake", fetch_json=lambda url: {"games": [official("2026020626")] if url.endswith(DAY) else []},
                                  refresh_team_cards=lambda *args, **kwargs: calls.append("update"))
            recovery.recover(nhl, SEASON, NOW);recovery.recover(nhl, SEASON, NOW, check_only=True)
            self.assertEqual(calls, []);self.assertEqual(before, (ap.read_bytes(), pp.read_bytes()))

    def test_recovery_reuses_normal_result_only_and_fallback_if_rest_lags(self):
        for primary_lags in (False, True):
            with self.subTest(primary_lags=primary_lags), tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp);ap = path / f"nhl-results-{SEASON}.json";pp = path / f"nhl-{SEASON}.json"
                prior = {"season": SEASON, "games": {"2026020625": outcome("2026-12-28")}};ap.write_text(json.dumps(prior));pp.write_text(json.dumps(snapshot("2026-12-28")))
                complete = copy.deepcopy(prior);complete["games"]["2026020626"] = outcome(DAY);calls = []
                def primary(season, results_only):
                    self.assertTrue(results_only);calls.append("primary")
                    if not primary_lags:ap.write_text(json.dumps(complete));pp.write_text(json.dumps(snapshot(DAY)))
                def fallback(nhl, season, results_only):
                    self.assertTrue(results_only);calls.append("fallback");ap.write_text(json.dumps(complete))
                def players(season, cards):calls.append("players");pp.write_text(json.dumps(snapshot(DAY)))
                nhl = SimpleNamespace(OUT=path, WEB_BASE="fake", fetch_json=lambda url: {"games": [official("2026020626")] if url.endswith(DAY) else []},
                                      refresh_team_cards=primary, refresh_player_appearances=players)
                with patch("nhl_boxscore_fallback.refresh", side_effect=fallback), patch("nhl_boxscore_fallback.rebuild_team_cards", return_value=[]):
                    recovery.recover(nhl, SEASON, NOW);recovery.recover(nhl, SEASON, NOW)
                self.assertEqual(calls, ["primary", "fallback", "players"] if primary_lags else ["primary"])

    def test_unresolved_final_fails_before_publication(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp);ap = path / f"nhl-results-{SEASON}.json";pp = path / f"nhl-{SEASON}.json"
            ap.write_text(json.dumps({"season": SEASON, "games": {"2026020625": outcome("2026-12-28")}}));pp.write_text(json.dumps(snapshot("2026-12-28")))
            nhl = SimpleNamespace(OUT=path, WEB_BASE="fake", fetch_json=lambda url: {"games": [official("2026020626")] if url.endswith(DAY) else []},
                                  refresh_team_cards=lambda *a, **k: None,refresh_player_appearances=lambda *a, **k: None)
            with patch("nhl_boxscore_fallback.refresh"), patch("nhl_boxscore_fallback.rebuild_team_cards", return_value=[]):
                with self.assertRaisesRegex(ValueError, "Recovery verification failed"):
                    recovery.recover(nhl, SEASON, NOW)


if __name__ == "__main__":
    unittest.main()
