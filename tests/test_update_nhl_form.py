import sys
from urllib.parse import parse_qs, urlparse
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import update_nhl


class PlayerFormImportTest(unittest.TestCase):
    def test_season_reports_use_canonical_filters_and_compact_sort(self):
        def fetch(url):
            query = parse_qs(urlparse(url).query)
            self.assertEqual(query["cayenneExp"], [
                "gameTypeId=2 and seasonId<=20262027 and seasonId>=20262027"
            ])
            self.assertEqual(query["sort"], ['[{"property":"gameId","direction":"ASC"},{"property":"teamId","direction":"ASC"}]'])
            self.assertEqual(query["isGame"], ["true"])
            start = int(query["start"][0])
            return {"total":3,"data":[{"gameId":i,"teamId":i}
                                      for i in range(start,min(start+2,3))]}

        with patch.object(update_nhl, "REPORT_PAGE_SIZE", 2), patch.object(update_nhl, "fetch_json", side_effect=fetch):
            rows = update_nhl.get_paged_report("team/summary","20262027",("gameId","teamId"),games=True)
        self.assertEqual(len(rows),3)

    def test_game_form_uses_official_boxscore(self):
        def player(pid):
            return {"playerId":pid,"goals":0,"assists":0,"sog":2,"hits":3,"blockedShots":1}
        box={"id":2026020555,"season":20262027,"gameType":2,"gameState":"OFF",
             "homeTeam":{"abbrev":"COL"},"awayTeam":{"abbrev":"SJS"},
             "playerByGameStats":{"homeTeam":{"forwards":[player(1)],"defense":[]},
                                  "awayTeam":{"forwards":[player(2)],"defense":[]}}}
        with patch.object(update_nhl, "fetch_json", return_value=box) as fetch:
            self.assertEqual(update_nhl.get_game_stats("2026020555")["1"],{"hits":3,"blocks":1})
        fetch.assert_called_once_with(update_nhl.WEB_BASE+"/gamecenter/2026020555/boxscore")

    def test_windows_use_player_appearances_and_keep_missing_rows(self):
        logs = [
            {"gameId": day, "gameDate": f"2026-11-{day:02}", "goals": 0,
             "assists": 0, "shots": 0, "teamAbbrev": "SEA" if day > 8 else "MIN"}
            for day in range(1, 13)
        ]
        players = [{"id": pid, "team": "SEA"} for pid in (1, 2)]

        def stats(game_id):
            return {} if int(game_id) in (4, 6, 9) else {
                "1": {"hits": 0, "blocks": 0}, "2": {"hits": 0, "blocks": 0},
            }

        with patch.object(update_nhl, "get_game_log", return_value=logs + [logs[3]]), \
             patch.object(update_nhl, "get_game_stats", side_effect=stats) as fetched, \
             patch.object(update_nhl.time, "sleep"):
            update_nhl.build_form(players, "20262027")

        player = players[0]
        self.assertEqual([row["gameId"] for row in player["last10"]], list(range(3, 13)))
        self.assertEqual([row["gameId"] for row in player["last5"]], [8, 10, 11, 12])
        self.assertEqual(len([row for row in player["last10"] if "shots" in row]), 7)
        self.assertEqual(player["last10"][0]["shots"], 0)
        self.assertEqual(player["last10"][0]["team"], "MIN")
        self.assertEqual(len(fetched.call_args_list), len({call.args[0] for call in fetched.call_args_list}))
        self.assertEqual([row["gameId"] for row in player["teamForm"]["after"]], [10, 11, 12])


if __name__ == "__main__":
    unittest.main()


class AppearanceReconciliationTest(unittest.TestCase):
    def test_comeback_clears_old_report_but_keeps_newer_report(self):
        players = [{"id": 8479345, "lastPlayed": "2026-11-28"},
                   {"id": 2, "lastPlayed": "2026-12-27"},
                   {"id": 3, "lastPlayed": "2026-12-27"}]
        injuries = {"8479345": {"date": "2026-12-26", "published": "2026-12-26T17:14:20Z"},
                    "2": {"date": "2026-12-28", "published": "2026-12-29T04:30:00Z"},
                    "3": {"date": "2026-12-28", "published": "2026-12-28T20:00:00Z"}}
        games = {"2026020622": {"date": "2026-12-28", "start": "2026-12-29T00:00:00Z",
                                "skaters": {"8479345": [1, 0, 1, 0, 1], "2": [0]*5}}}
        update_nhl.reconcile_appearances(players, {"recentInjuries": injuries}, games)
        self.assertEqual(players[0]["lastPlayed"], "2026-12-28")
        self.assertNotIn("8479345", injuries)
        self.assertIn("2", injuries)
        self.assertIn("3", injuries)
        self.assertEqual(players[2]["lastPlayed"], "2026-12-27")

    def test_results_only_refreshes_player_snapshot_after_archiving(self):
        cards, games = [{"code": "WSH"}], {"2026020622": {}}
        with patch.object(update_nhl, "get_team_cards", return_value=(cards, games)), \
             patch.object(update_nhl, "write_round_results") as archive, \
             patch.object(update_nhl, "refresh_player_appearances") as refresh:
            self.assertEqual(update_nhl.refresh_team_cards("20262027", results_only=True), cards)
            archive.assert_called_once_with("20262027", games)
            refresh.assert_called_once_with("20262027", cards)
