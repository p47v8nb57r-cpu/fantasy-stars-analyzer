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
                 patch.object(availability, "datetime", FixedDateTime):
                reports, injuries = availability.forecast_availability([latest, GAME, future], [HAGEL], {})
            self.assertEqual(reports, {})
            self.assertEqual(injuries["8479542"]["date"], "2026-12-10")
            self.assertEqual(injuries["8479542"]["source"], original_url)


if __name__ == "__main__":
    unittest.main()
