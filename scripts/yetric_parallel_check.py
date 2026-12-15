"""Observe scoring readiness and revisions in Yetric and the published NHL archive."""

import argparse
from datetime import date, datetime, timezone
import json
from pathlib import Path
from tempfile import NamedTemporaryFile
import time
from urllib.error import URLError

from yetric_pilot import ARCHIVE, NoRedirect, SKATER_FIELDS, TEAM_FIELDS, Yetric, build_opener

COMPETITION = "/v1/competitions/nhl"
SOURCES = ("nhl", "yetric")


def now():
    return datetime.now(timezone.utc).isoformat()


def match_key(day, teams):
    return day + ":" + "-".join(sorted(teams))


def pack(rows, fields):
    if not rows or any(len(values) != len(fields) or any(type(v) is not int for v in values)
                       for values in rows.values()):
        return None
    return {f"{entity}.{field}": value for entity, values in rows.items()
            for field, value in zip(fields, values)}


def scoring(skater_rows, team_rows):
    players = pack(skater_rows, SKATER_FIELDS)
    teams = pack(team_rows, TEAM_FIELDS)
    if players is None or teams is None or len(team_rows) != 2:
        return None
    return {**players, **teams}


def nhl_snapshot(season, days, reference):
    with build_opener(NoRedirect()).open(reference, timeout=20) as response:
        archive = json.load(response)
    if archive["season"] != season.replace("/", ""):
        raise ValueError("NHL archive is for another season")
    return {match_key(game["date"], game["teams"]): {
        "id": game_id, "status": "published", "updated_at": archive.get("updated"),
        "facts": scoring(game["skaters"], game["teams"]),
    } for game_id, game in archive["games"].items() if game["date"] in days}


class YetricSource:
    def __init__(self, api, season):
        self.api = api
        self.season = season
        self.ids = None

    def player_id(self, person_id):
        if self.ids is None:
            rows = self.api.pages(COMPETITION + "/player-stats", season=self.season,
                                  role="skater", identities="true")
            self.ids = {r["person"]["id"]: str(i["id"]) for r in rows
                        for i in r.get("identities", []) if i["namespace"] == "nhl-api"}
        if person_id not in self.ids:
            person = self.api.get(f"/v1/people/{person_id}")
            self.ids[person_id] = next((str(i["id"]) for i in person["identities"]
                                        if i["namespace"] == "nhl-api"), None)
        return self.ids[person_id]

    def match_facts(self, game, codes):
        if game["fixture"]["status"] != "FINISHED" or not game.get("detail"):
            return None
        skaters, teams = {}, {}
        goalie_ga = {team_id: [] for team_id in codes}
        skater_teams = set()
        for row in game["players"]:
            if row["status"] == "no_data":
                return None
            if row["status"] != "played":
                continue
            facts = row.get("facts") or {}
            team_id = row["teamId"]
            if row["role"] == "goalie":
                goalie_ga[team_id].append(facts.get("goals_against"))
                continue
            ident = self.player_id(row["person"]["id"])
            if not ident or ident in skaters:
                return None
            skaters[ident] = [facts.get(field) for field in SKATER_FIELDS]
            skater_teams.add(team_id)
        if skater_teams != set(codes):
            return None
        for row in game["teams"]:
            team_id = row["teamId"]
            ga = goalie_ga[team_id]
            charged = sum(ga) if ga and all(type(value) is int for value in ga) else None
            facts = row.get("facts") or {}
            teams[codes[team_id]] = [charged if field == "goals_against" else facts.get(field)
                                     for field in TEAM_FIELDS]
        return scoring(skaters, teams)

    def snapshot(self, days):
        rows = {}
        for day in days:
            for game in self.api.pages(COMPETITION + "/fantasy", season=self.season,
                                       date=day, tz="America/New_York"):
                fixture = game["fixture"]
                codes = {fixture[side]["id"]: fixture[side]["code"] for side in ("home", "away")}
                key = match_key(day, codes.values())
                if key in rows:
                    raise ValueError(f"Ambiguous match {key}")
                rows[key] = {"id": fixture["id"], "status": fixture["status"],
                             "updated_at": fixture.get("updatedAt"),
                             "facts": self.match_facts(game, codes)}
        return rows


def differences(before, after):
    return {field: [before.get(field), after.get(field)]
            for field in sorted(before.keys() | after.keys()) if before.get(field) != after.get(field)}


def observe(state, source, rows, observed_at):
    for key, row in rows.items():
        record = state["matches"].setdefault(key, {}).setdefault(source, {"revisions": []})
        record.update(id=row["id"], status=row["status"], source_updated_at=row["updated_at"],
                      observed_at=observed_at, complete=row["facts"] is not None)
        if not record["complete"]:
            continue
        if "facts" in record:
            changes = differences(record["facts"], row["facts"])
            if changes:
                record["revisions"].append({"observed_at": observed_at, "changes": changes})
        else:
            record["first_complete_at"] = observed_at
        record["facts"] = row["facts"]


def run_once(state, readers):
    errors = {}
    for source, read in readers.items():
        try:
            rows = read()
        except (URLError, TimeoutError, ValueError, KeyError) as error:
            errors[source] = {"type": type(error).__name__, "http_status": getattr(error, "code", None)}
            continue
        observe(state, source, rows, now())
    state["last_run"] = {"at": now(), "errors": errors}


def summary(state, days):
    result = {}
    for key, match in sorted(state["matches"].items()):
        if key[:10] not in days:
            continue
        item = {source: {k: v for k, v in match.get(source, {}).items() if k != "facts"}
                for source in SOURCES}
        if not state["last_run"]["errors"] and all(
            match.get(source, {}).get("complete") for source in SOURCES
        ):
            item["differences_nhl_to_yetric"] = differences(match["nhl"]["facts"], match["yetric"]["facts"])
            item["first_complete_delta_seconds"] = (
                datetime.fromisoformat(match["yetric"]["first_complete_at"])
                - datetime.fromisoformat(match["nhl"]["first_complete_at"])
            ).total_seconds()
        result[key] = item
    return {"last_run": state["last_run"], "matches": result}


def save(path, state):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as handle:
        json.dump(state, handle, separators=(",", ":"))
        temporary = Path(handle.name)
    temporary.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", type=lambda value: date.fromisoformat(value).isoformat(),
                        action="append", required=True, help="NHL match date (repeatable)")
    parser.add_argument("--season", default="2026/2027")
    parser.add_argument("--state", required=True, type=Path)
    parser.add_argument("--reference", default=ARCHIVE, help="Published archive URL")
    parser.add_argument("--interval", type=int, help="Seconds between observations. Default: run once.")
    args = parser.parse_args()
    if args.interval is not None and args.interval <= 0:
        parser.error("--interval must be positive")
    days = sorted(set(args.date))
    state = (json.loads(args.state.read_text()) if args.state.exists()
             else {"season": args.season, "matches": {}})
    if state["season"] != args.season:
        parser.error("Use a separate state file for each season")
    yetric = YetricSource(Yetric(), args.season)
    readers = {"nhl": lambda: nhl_snapshot(args.season, days, args.reference),
               "yetric": lambda: yetric.snapshot(days)}
    while True:
        run_once(state, readers)
        save(args.state, state)
        print(json.dumps(summary(state, days)), flush=True)
        if args.interval is None:
            return int(bool(state["last_run"]["errors"]))
        time.sleep(args.interval)


if __name__ == "__main__":
    raise SystemExit(main())
