import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from nhl_boxscore_fallback import outcome_from_box, rebuild_team_cards


class BoxscoreFallbackTests(unittest.TestCase):
    def fixture(self):
        def skater(i):
            return {"playerId":i,"goals":0,"assists":0,"sog":2,"hits":3,"blockedShots":1}
        box={"id":2026020001,"season":20262027,"gameType":2,"gameState":"OFF",
             "gameDate":"2026-10-01","startTimeUTC":"2026-10-01T23:00:00Z",
             "homeTeam":{"abbrev":"COL","score":1,"sog":30},
             "awayTeam":{"abbrev":"SJS","score":0,"sog":25},
             "gameOutcome":{"lastPeriodType":"SO"},"playerByGameStats":{
                 "homeTeam":{"forwards":[skater(1)],"defense":[],"goalies":[{"goalsAgainst":0,"saves":25}]},
                 "awayTeam":{"forwards":[skater(2)],"defense":[],"goalies":[{"goalsAgainst":0,"saves":30}]}}}
        landing={"id":box["id"],"season":box["season"],"gameState":"OFF","summary":{"scoring":[
            {"periodDescriptor":{"periodType":"SO"},"goals":[{"teamAbbrev":{"default":"COL"},"strength":"ev"}]}]}}
        return box, landing

    def test_scoreless_shootout_and_goalie_stats(self):
        box, landing=self.fixture()
        row=outcome_from_box(box,landing,str(box["id"]),str(box["season"]))
        self.assertEqual(row["teams"]["COL"],[1,0,0,0,1,25])
        self.assertEqual(row["teams"]["SJS"],[0,0,0,0,1,30])
        self.assertEqual(row["skaters"]["1"],[0,0,2,3,1])
        self.assertEqual(row["skaterTeams"]["2"],"SJS")
        self.assertEqual(row["homeTeam"],"COL")

    def test_missing_goals_or_unfinished_match_rejected(self):
        box, landing=self.fixture()
        box["gameOutcome"]["lastPeriodType"]="REG"
        with self.assertRaises(ValueError):
            outcome_from_box(box,landing,str(box["id"]),str(box["season"]))
        box["gameState"]="LIVE"
        with self.assertRaises(ValueError):
            outcome_from_box(box,landing,str(box["id"]),str(box["season"]))

    def test_team_cards_add_new_game_and_correct_known_shots(self):
        box, landing=self.fixture()
        gid=str(box["id"])
        first=outcome_from_box(box,landing,gid,str(box["season"]))
        old={"teamCards":[{"code":code,"name":code,"games":1,
                           "season":{"shotsFor":shots-1},"last5":[{"date":first["date"],"game":int(gid),"shotsFor":shots-1}]}
                          for code,shots in first["shotsFor"].items()]}
        second={**first,"date":"2026-10-02"}
        cards=rebuild_team_cards(old,{gid:first,"2026020002":second})
        self.assertEqual(cards[0]["season"]["shotsFor"],30)
        self.assertEqual(cards[0]["season"]["win"],1)
        self.assertEqual(cards[0]["games"],2)
