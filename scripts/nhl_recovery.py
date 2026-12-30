"""Recover confirmed NHL finals missing from the ordinary result/player snapshots."""

import argparse
from datetime import datetime, timedelta, timezone
from math import isfinite
from pathlib import Path
from zoneinfo import ZoneInfo
from nhl_boxscore_fallback import snapshot_mismatches

NHL_DAY = ZoneInfo("America/New_York")
LOOKBACK_DAYS = 7
FINAL_STATES = {"FINAL", "OFF"}


def valid_counts(row, length):
    return isinstance(row, list) and len(row) == length and all(
        type(value) in (int, float) and isfinite(value) and value >= 0 and int(value) == value
        for value in row
    )


def complete_result(game, match=None):
    if not isinstance(game, dict):
        return False
    teams = game.get("teams")
    skaters = game.get("skaters")
    if (not isinstance(teams, dict) or len(teams) != 2 or
            not all(valid_counts(row, 6) for row in teams.values()) or
            sum(row[0] for row in teams.values()) != 1 or
            any(row[0] > 1 or row[4] > 1 or row[4] == 1 and row[3] > 0 for row in teams.values()) or
            not isinstance(skaters, dict) or not skaters or
            not all(pid.isdigit() and valid_counts(row, 5) for pid, row in skaters.items())):
        return False
    return match is None or (game.get("date") == match["date"] and set(teams) == {match["home"], match["away"]})


def official_finals(payload, day, season):
    if not isinstance(payload, dict) or not isinstance(payload.get("games"), list):
        raise ValueError(f"Invalid official NHL score response for {day}")
    if payload.get("currentDate", day) != day:
        raise ValueError(f"Wrong NHL score date for {day}")
    result = {}
    for game in payload["games"]:
        if (str(game.get("season")) != season or game.get("gameType") != 2 or
                game.get("gameScheduleState") in ("PPD", "CNCL") or game.get("gameState") not in FINAL_STATES):
            continue
        gid = str(game.get("id", ""))
        home = game.get("homeTeam", {}).get("abbrev")
        away = game.get("awayTeam", {}).get("abbrev")
        if not gid.isdigit() or game.get("gameDate") != day or not home or not away or home == away or gid in result:
            raise ValueError(f"Invalid final NHL fixture on {day}")
        result[gid] = {"date": day, "home": home, "away": away}
    return result


def probe_dates(archive, now):
    if not archive.get("games"):
        raise ValueError("Recovery requires an existing results archive")
    today = now.astimezone(NHL_DAY).date()
    latest = max(datetime.fromisoformat(game["date"]).date() for game in archive["games"].values())
    if latest > today:
        raise ValueError("Archive contains a future NHL date")
    # Include the previous NHL date for delayed finals and partial slates. Bound the probe;
    # the ordinary season updater will catch up the complete archive when recovery is triggered.
    start = max(today - timedelta(days=LOOKBACK_DAYS - 1), latest - timedelta(days=1))
    return [(start + timedelta(days=offset)).isoformat() for offset in range((today-start).days+1)]


def missing_finals(archive, finals):
    return sorted(gid for gid, match in finals.items() if not complete_result(archive["games"].get(gid), match))


def stale_player_ids(players, archive):
    latest = {}
    for game in archive["games"].values():
        if not complete_result(game):
            continue
        for pid in game["skaters"]:
            latest[pid] = max(latest.get(pid, ""), game["date"])
    old = {str(player["id"]): player for player in players["players"]}
    return sorted(pid for pid, day in latest.items() if pid not in old or
                  day > (old[pid].get("lastPlayed") or "") or
                  day > (old[pid].get("last10") or old[pid].get("last5") or [{}])[-1].get("date", ""))


def check(archive, players, season, fetch_score, now):
    if archive.get("season") != season or players.get("season") != season:
        raise ValueError("Recovery snapshot season mismatch")
    dates = probe_dates(archive, now)
    finals = {}
    for day in dates:
        finals.update(official_finals(fetch_score(day), day, season))
    return {"dates": dates, "finals": finals, "missing": missing_finals(archive, finals),
            "stalePlayers": stale_player_ids(players, archive),
            "revisions": snapshot_mismatches(players, {gid: game for gid, game in archive["games"].items() if complete_result(game)})}


def recover(nhl, season, now, check_only=False):
    from nhl_boxscore_fallback import read_snapshot, refresh, rebuild_team_cards

    archive_path = nhl.OUT / f"nhl-results-{season}.json"
    player_path = nhl.OUT / f"nhl-{season}.json"
    def read():
        return read_snapshot(archive_path, season), read_snapshot(player_path, season)
    archive, players = read()
    before = check(archive, players, season, lambda day: nhl.fetch_json(f"{nhl.WEB_BASE}/score/{day}"), now)
    print(f"NHL recovery: checked {len(before['dates'])} NHL dates, {len(before['finals'])} confirmed finals, "
          f"{len(before['missing'])} missing results, {len(before['stalePlayers'])} stale player appearances, "
          f"{len(before['revisions'])} inconsistent scoring records", flush=True)
    if before["missing"]:
        print("Missing confirmed finals: " + ", ".join(before["missing"]), flush=True)
    if check_only or not (before["missing"] or before["stalePlayers"] or before["revisions"]):
        return before

    # The normal result-only entry point owns the scoring, roster and injury logic.
    if before["missing"] or before["stalePlayers"]:
        nhl.refresh_team_cards(season, results_only=True)
    else:
        nhl.refresh_player_appearances(season, rebuild_team_cards(players, archive["games"]))
    current, players = read()
    remaining = missing_finals(current, before["finals"])
    if remaining:
        # A successful REST response may still lag gamecenter. Use the existing verified fallback.
        print("::warning::Confirmed finals still missing from Stats REST; using gamecenter fallback", flush=True)
        refresh(nhl, season, results_only=True)
        current, players = read()
        cards = rebuild_team_cards(players, current["games"])
        nhl.refresh_player_appearances(season, cards)
        current, players = read()
    unresolved = missing_finals(current, before["finals"])
    stale = stale_player_ids(players, current)
    old_valid = {gid for gid, game in archive["games"].items() if complete_result(game)}
    revisions = snapshot_mismatches(players, current["games"])
    if unresolved or stale or revisions or any(not complete_result(current["games"].get(gid)) for gid in old_valid):
        raise ValueError(f"Recovery verification failed: {len(unresolved)} missing finals, {len(stale)} stale player appearances, {len(revisions)} inconsistent scoring records")
    print(f"NHL recovery verified: {len(current['games'])} archived games; all confirmed finals and player appearances present", flush=True)
    return before


if __name__ == "__main__":
    import update_nhl as nhl

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Read-only check; do not write NHL snapshots")
    parser.add_argument("--data-dir", type=Path, help="Use an explicit local snapshot directory for a check")
    args = parser.parse_args()
    if args.data_dir:
        if not args.check:
            parser.error("--data-dir requires --check")
        nhl.OUT = args.data_dir
    for season in nhl.SEASONS:
        recover(nhl, season, datetime.now(timezone.utc), args.check)
