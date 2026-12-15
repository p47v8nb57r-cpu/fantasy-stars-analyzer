"""Compare Yetric NHL outcomes against a Fantasy Stars results archive."""

import argparse
from collections import Counter, OrderedDict, defaultdict
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import json
import os
from pathlib import Path
from threading import Lock
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import build_opener, HTTPRedirectHandler, Request
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
API = "https://sports.yetric.net"
ARCHIVE = ("https://raw.githubusercontent.com/p47v8nb57r-cpu/"
           "fantasy-stars-analyzer/main/data/nhl-results-20262027.json")
NHL_DAY = ZoneInfo("America/New_York")
SKATER_FIELDS = ("goals", "assists", "shots_on_goal", "hits", "blocked_shots")
TEAM_FIELDS = ("wins", "pp_goals", "sh_goals", "goals_against", "shutouts", "saves")
GOLD_WEIGHTS = (10, 7, 4, 4, 4)
TEAM_WEIGHTS = (5, 1, 2, -4, 5, 1)
YETRIC_REQUEST_INTERVAL = 0.1
_request_lock = Lock()
_next_request = 0.0


def wait_for_request_slot():
    global _next_request
    with _request_lock:
        delay = _next_request - time.monotonic()
        if delay > 0:
            time.sleep(delay)
        _next_request = time.monotonic() + YETRIC_REQUEST_INTERVAL


def retry_after_seconds(header):
    try:
        return max(0, int(header))
    except (TypeError, ValueError):
        try:
            retry_at = parsedate_to_datetime(header)
            if retry_at.tzinfo is None:
                retry_at = retry_at.replace(tzinfo=timezone.utc)
            return max(0, retry_at.timestamp() - time.time())
        except (TypeError, ValueError, OverflowError):
            return 2


def pause_requests(seconds):
    global _next_request
    with _request_lock:
        _next_request = max(_next_request, time.monotonic() + seconds)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Yetric:
    def __init__(self):
        path = ROOT / ".env"
        values = {}
        if path.is_file():
            for line in path.read_text().splitlines():
                key, sep, value = line.partition("=")
                if sep and key.strip() in ("SPORTS_API_CLIENT_ID", "SPORTS_API_CLIENT_SECRET"):
                    values[key.strip()] = value.strip().strip("'\042")
        self.credentials = {}
        for name in ("CLIENT_ID", "CLIENT_SECRET"):
            key = "SPORTS_API_" + name
            value = os.getenv(key) or values.get(key)
            if not value:
                raise ValueError(f"{key} is missing")
            self.credentials[name.lower()] = value
        self.opener = build_opener(NoRedirect())
        self.etags = OrderedDict()
        self.token = None
        self.expiry = 0

    def request(self, path, *, data=None, token=None, content_type="application/x-www-form-urlencoded"):
        headers = {"Accept": "application/json", "User-Agent": "FantasyStarsAnalyzer/YetricPilot"}
        if data is not None:
            headers["Content-Type"] = content_type
        if token:
            headers["Authorization"] = "Bearer " + token
        cached = self.etags.get(path) if token and data is None else None
        if cached:
            headers["If-None-Match"] = cached[0]
        for attempt in range(4):
            wait_for_request_slot()
            try:
                with self.opener.open(Request(API + path, data=data, headers=headers), timeout=15) as result:
                    payload = json.load(result)
                    if token and data is None:
                        self.etags.pop(path, None)
                        if result.headers.get("ETag"):
                            self.etags[path] = (result.headers["ETag"], payload)
                            if len(self.etags) > 16:
                                self.etags.popitem(last=False)
                    return payload
            except HTTPError as error:
                if error.code == 304 and cached:
                    return cached[1]
                if error.code == 429:
                    pause_requests(retry_after_seconds(error.headers.get("Retry-After")))
                    if attempt < 3:
                        continue
                elif error.code in (500, 502, 503, 504) and attempt < 3:
                    time.sleep(2)
                    continue
                raise

    def get(self, path, **request_options):
        for attempt in range(2):
            if time.monotonic() >= self.expiry:
                reply = self.request("/v1/token", data=urlencode(
                    {"grant_type": "client_credentials", **self.credentials}
                ).encode())
                self.token = reply["access_token"]
                self.expiry = time.monotonic() + reply["expires_in"] - 30
            try:
                return self.request(path, token=self.token, **request_options)
            except HTTPError as error:
                if error.code != 401 or attempt:
                    raise
                self.expiry = 0

    def pages(self, endpoint, **params):
        cursor = params.pop("changed_since", None)
        if cursor is not None:
            yield from self.changed_pages(endpoint, cursor, **params)
            return
        offset = 0
        while True:
            page = self.get(endpoint + "?" + urlencode({**params, "limit": 100, "offset": offset}))
            batch = page["items"]
            yield from batch
            offset += len(batch)
            if offset >= page["total"]:
                return
            if not batch:
                raise ValueError("Yetric pagination ended before total")

    def changed_pages(self, endpoint, cursor, **params):
        limit = 100
        offset = 0
        by_id = {}
        while True:
            query = urlencode({**params, "changed_since": cursor, "limit": limit, "offset": offset})
            batch = self.get(endpoint + "?" + query)["items"]
            for row in batch:
                by_id[row["fixture"]["id"]] = row
            if len(batch) < limit:
                yield from by_id.values()
                return
            last = batch[-1]["fixture"]["updatedAt"]
            ties = sum(row["fixture"]["updatedAt"] == last for row in batch)
            offset = offset + ties if last == cursor else ties
            cursor = last


def scoreless_play(periods):
    played = [row for row in periods if row.get("kind") in ("REGULAR", "EXTRA_TIME")]
    regular = {row.get("ordinal") for row in played if row["kind"] == "REGULAR"}
    return regular == {1, 2, 3} and all(
        row.get("homeScore") == row.get("awayScore") == 0 for row in played
    )


def pp_goals(events, *, scoreless=False):
    if not isinstance(events, list) or (not scoreless and not any(event["type"] == "GOAL" for event in events)):
        raise ValueError("Missing Yetric goal events")
    goals = Counter()
    for event in events:
        if event["type"] == "GOAL":
            payload = event["payload"]
            if not (payload.get("provider_strength") or payload.get("strength")):
                raise ValueError("Missing Yetric goal strength")
            if "PP" in (payload.get("provider_strength"), payload.get("strength")):
                goals[event["teamId"]] += 1
    return goals


def score(stats, weights):
    return sum(value * weight for value, weight in zip(stats, weights))


def compare(api, archive, since, season):
    prefix = "/v1/competitions/nhl"
    ids = {row["person"]["id"]: ident["id"]
           for row in api.pages(prefix + "/player-stats", season=season, role="skater", identities="true")
           for ident in row.get("identities", []) if ident["namespace"] == "nhl-api"}
    index = defaultdict(list)
    for game_id, game in archive["games"].items():
        if game["date"] >= since:
            index[game["date"], tuple(sorted(game["teams"]))].append((game_id, game))
    report = {"reference_updated": archive.get("updated"), "since": since, "season": season,
              "counts": Counter(), "field_differences": Counter(), "differences": [],
              "unmatched_yetric_fixture_ids": [], "unmatched_nhl_game_ids": []}
    counts = report["counts"]
    seen = set()
    for box in api.pages(prefix + "/boxscores", season=season, status="FINISHED"):
        fixture = box["fixture"]
        day = datetime.fromisoformat(fixture["startsAt"].replace("Z", "+00:00")).astimezone(NHL_DAY).date().isoformat()
        if day < since:
            continue
        teams = {fixture[side]["id"]: fixture[side]["code"] for side in ("home", "away")}
        options = index[day, tuple(sorted(teams.values()))]
        if len(options) != 1:
            report["unmatched_yetric_fixture_ids"].append(fixture["id"])
            continue
        game_id, official = options[0]
        if game_id in seen:
            raise ValueError(f"Duplicate Yetric fixture for NHL game {game_id}")
        detail = api.get("/v1/fixtures/" + str(fixture["id"]))
        if not any(row["namespace"] == "nhl-api" and str(row["id"]) == game_id for row in detail["identities"]):
            raise ValueError(f"Fixture identity mismatch for NHL game {game_id}")
        try:
            pp = pp_goals(detail.get("events"), scoreless=scoreless_play(detail.get("periods") or []))
        except ValueError:
            pp = None
            report.setdefault("games_without_usable_goal_events", []).append(game_id)
        seen.add(game_id)
        counts["matched_games"] += 1
        players = {}
        goalie_goals = defaultdict(list)
        for row in box["players"]:
            stats = row.get("stats") or {}
            if row["status"] != "played":
                counts["players_" + row["status"]] += 1
                continue
            if "goals_against" in stats and "saves" in stats:
                goalie_goals[row["teamId"]].append(stats["goals_against"])
            else:
                player_id = ids.get(row["person"]["id"])
                if player_id is None:
                    counts["unmapped_skater_rows"] += 1
                else:
                    players[player_id] = stats
        for player_id, expected in official["skaters"].items():
            stats = players.get(player_id)
            if stats is None or any(type(stats.get(key)) not in (int, float) for key in SKATER_FIELDS):
                counts["unavailable_skater_rows"] += 1
                continue
            record(report, game_id, "skater", player_id, expected,
                   tuple(stats[key] for key in SKATER_FIELDS), SKATER_FIELDS, GOLD_WEIGHTS)
        for row in box["teams"]:
            tid, stats = row["teamId"], row["stats"]
            code = teams[tid]
            goalies = goalie_goals[tid]
            if (pp is None or not goalies or any(type(n) not in (int, float) for n in goalies)
                    or any(type(stats.get(key)) not in (int, float) for key in ("sh_goals", "shutouts", "saves"))
                    or not row.get("result")):
                counts["unavailable_team_rows"] += 1
                continue
            record(report, game_id, "team", code, official["teams"][code],
                   (int(row["result"] == "W"), pp[tid], stats["sh_goals"], sum(goalies),
                    stats["shutouts"], stats["saves"]), TEAM_FIELDS, TEAM_WEIGHTS)
    report["unmatched_nhl_game_ids"] = sorted(game_id for group in index.values() for game_id, _ in group if game_id not in seen)
    return report


def record(report, game_id, kind, entity, expected, actual, fields, weights):
    report["counts"][kind + "_compared"] += 1
    changes = {key: {"nhl": before, "yetric": after}
               for key, before, after in zip(fields, expected, actual) if before != after}
    if changes:
        report["field_differences"].update(f"{kind}.{key}" for key in changes)
        delta = score(actual, weights) - score(expected, weights)
        report["counts"][kind + "_fpts_differences"] += bool(delta)
        report["differences"].append({"game": game_id, "kind": kind, "entity": entity,
                                      "fields": changes, "fpts_delta": delta})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--since", required=True, help="Earliest NHL match date (YYYY-MM-DD)")
    parser.add_argument("--reference", type=Path, help="Local archive. Defaults to the NHL archive on main.")
    args = parser.parse_args()
    since = datetime.strptime(args.since, "%Y-%m-%d").date().isoformat()
    try:
        if args.reference:
            archive = json.loads(args.reference.read_text())
        else:
            with build_opener(NoRedirect()).open(ARCHIVE, timeout=15) as response:
                archive = json.load(response)
        label = archive["season"][:4] + "/" + archive["season"][4:]
        report = compare(Yetric(), archive, since, label)
    except HTTPError as error:
        parser.exit(1, f"Pilot request failed with HTTP {error.code}\n")
    except (URLError, TimeoutError) as error:
        parser.exit(1, f"Pilot network request failed ({type(error).__name__})\n")
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
