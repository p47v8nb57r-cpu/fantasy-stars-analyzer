import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import nhl_availability as availability

HAGEL = {"id": 8479542, "name": "Brandon Hagel", "team": "TBL", "lastPlayed": "2026-11-27"}
GAME = {"id": 2026020502, "date": "2026-12-10", "start": "2026-12-11T00:00:00Z",
        "state": "OFF", "away": "BOS", "home": "TBL", "awayNick": "Bruins",
        "homeNick": "Lightning", "awayName": "Boston Bruins", "homeName": "Tampa Bay Lightning"}
# Reduced fixture preserving NHL's joined section markup.
INJURIES = """## **BRUINS (17-11-1) at LIGHTNING (17-9-3)**
**Bruins projected lineup**
***Injured:** David Pastrnak (lower body)***Lightning projected lineup**
***Injured:** Brandon Hagel (lower body), Nikita Kucherov (undisclosed)***Status report**
Hagel returned to practice.
"""


class AvailabilityTest(unittest.TestCase):
    def test_joined_headings_keep_lightning_injuries(self):
        status = availability.parse_availability(INJURIES, GAME, [HAGEL])
        self.assertEqual(status["8479542"]["reason"], "injured")

    def test_missing_latest_preview_keeps_recent_injury_until_confirmed_appearance(self):
        from datetime import datetime

        class FixedDateTime(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2026, 12, 12, 12, tzinfo=tz)

        latest = {**GAME, "id": 2026020516, "date": "2026-12-11", "start": "2026-12-11T20:30:00Z"}
        future = {**GAME, "id": 2026020530, "date": "2026-12-13",
                  "start": "2026-12-14T01:00:00Z", "state": "FUT"}
        original_url = availability.preview_url(GAME)
        recent_url = availability.preview_url(latest)

        for latest_article in (None, {"articleBody": "## Bruins at Lightning\n**Lightning projected lineup**\nBrandon Hagel"}):
            def article(url, _headers):
                if url == original_url:
                    return {"articleBody": INJURIES, "datePublished": "2026-12-10T18:00:00Z"}
                return latest_article if url == recent_url else None

            with patch.object(availability, "preview_body", side_effect=article), \
                 patch.object(availability, "datetime", FixedDateTime), \
                 patch.object(availability, "news_article_urls", return_value=[]):
                reports, injuries = availability.forecast_availability([latest, GAME, future], [HAGEL], {})
            self.assertEqual(reports, {})
            self.assertEqual(injuries["8479542"]["date"], "2026-12-10")
            self.assertEqual(injuries["8479542"]["source"], original_url)


class NewsInjuryTest(unittest.TestCase):
    from datetime import datetime, timezone
    NOW = datetime(2026, 12, 27, 12, tzinfo=timezone.utc)
    GAME = {**GAME, "away": "DAL", "home": "MTL", "awayName": "Dallas Stars", "awayNick": "Stars",
            "homeName": "Montreal Canadiens", "homeNick": "Canadiens", "date": "2026-12-27",
            "start": "2026-12-28T00:00:00Z", "state": "FUT"}
    ROBERTSON = {"id": 8480027, "name": "Jason Robertson", "team": "DAL", "lastPlayed": "2026-12-22"}
    RANTANEN = {"id": 8478420, "name": "Mikko Rantanen", "team": "DAL", "lastPlayed": "2026-12-19"}
    URL = "https://www.nhl.com/news/dallas-stars-jason-robertson-mikko-rantanen-injury-status-update-december-26-2026"
    ARTICLE = {"headline": "Robertson, Rantanen each out weeks for Stars",
               "articleBody": 'Jason Robertson and Mikko Rantanen will each be out "a few weeks" for the Dallas Stars, coach Glen Gulutzan said Saturday.',
               "datePublished": "2026-12-26T18:18:00Z", "dateModified": "2026-12-26T21:20:43.914Z"}

    def parse(self, article=None, players=None, games=None):
        return availability.parse_news_injuries(article or self.ARTICLE, self.URL,
                                               players or [self.ROBERTSON, self.RANTANEN], games or [self.GAME], self.NOW)

    def test_grouped_robertson_report_excludes_both_by_id(self):
        injuries = self.parse()
        self.assertEqual(set(injuries), {"8480027", "8478420"})
        self.assertEqual(injuries["8480027"]["state"], "out")
        self.assertEqual(injuries["8480027"]["source"], self.URL)
        self.assertEqual(injuries["8480027"]["kind"], "news")

    def test_status_section_handles_uncertain_and_rejects_references_to_teammates(self):
        article = {**self.ARTICLE, "articleBody": "## **Dallas Stars**\nJason Robertson is day to day. Mikko Rantanen said Jason Robertson will miss the game."}
        injuries = self.parse(article)
        self.assertEqual(set(injuries), {"8480027"})
        self.assertEqual(injuries["8480027"]["state"], "uncertain")

    def test_clears_after_actual_appearance_or_team_change(self):
        self.assertNotIn("8480027", self.parse(players=[{**self.ROBERTSON, "lastPlayed":"2026-12-27"}, self.RANTANEN]))
        self.assertNotIn("8480027", self.parse(players=[{**self.ROBERTSON, "team":"MTL"}, self.RANTANEN]))
        game={**self.GAME, "date":"2026-12-26", "start":"2026-12-26T22:00:00Z", "state":"OFF"}
        self.assertNotIn("8480027", self.parse(players=[{**self.ROBERTSON, "lastPlayed":"2026-12-26"}, self.RANTANEN], games=[game]))

    def test_preserves_verified_news_when_feed_is_unavailable(self):
        previous=self.parse()
        with patch.object(availability, "news_article_urls", return_value=[]):
            actual=availability.merge_news_injuries({}, [self.GAME], [self.ROBERTSON, self.RANTANEN], {}, previous, self.NOW)
        self.assertEqual(actual, previous)


if __name__ == "__main__":
    unittest.main()
