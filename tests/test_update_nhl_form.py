import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import update_nhl


class PlayerFormImportTest(unittest.TestCase):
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
