
#!/usr/bin/env python3
"""Fetch NHL stats, last-five-game form and current teams."""

import argparse
import json
import pathlib
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from nhl_availability import forecast_availability, evidence_time

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "data"
OUT.mkdir(exist_ok=True)

STATS_ROOT = "https://api.nhle.com/stats/rest/en/"
WEB_BASE = "https://api-web.nhle.com/v1"

HEADERS = {
    "User-Agent": "FantasyStarsAnalyzer/3.6 (GitHub Actions)",
    "Accept": "application/json",
}

SEASONS = ("20262027",)
FORM_LIMIT = 5
PLAYER_FORM_LIMIT = 10
REQUEST_DELAY = 0.08
REPORT_PAGE_SIZE = 100
NHL_TEAM_COUNT = 32


def fetch_json(url):
    last_error = None

    for attempt in range(4):
        try:
            req = urllib.request.Request(
                url,
                headers=HEADERS,
            )

            with urllib.request.urlopen(
                req,
                timeout=40,
            ) as response:
                return json.load(response)

        except Exception as exc:
            last_error = exc

            print(
                f"Request failed ({attempt + 1}/4): "
                f"{url}: {exc}",
                flush=True,
            )

            if attempt < 3:
                time.sleep(2 * (attempt + 1))

    raise RuntimeError(
        f"Cannot fetch {url}: {last_error}"
    )


def get_report(report, season):
    rows = get_paged_report("skater/" + report, season, ("playerId",))
    print(f"{report}: {len(rows)} skaters", flush=True)
    return rows


def get_paged_report(report, season, key_fields, *, games=False):
    filters = {
        "isAggregate": "false" if games else "true",
        "isGame": "true" if games else "false",
        "cayenneExp": (
            f"gameTypeId=2 and seasonId<={season} and seasonId>={season}"
        ),
        "limit": REPORT_PAGE_SIZE,
        "sort": json.dumps([{"property": key, "direction": "ASC"} for key in key_fields], separators=(",", ":")),
    }
    rows = []
    seen_ids = set()
    total = None

    while total is None or len(rows) < total:
        params = urllib.parse.urlencode({**filters, "start": len(rows)})
        payload = fetch_json(STATS_ROOT + report + "?" + params)
        page = payload.get("data")
        reported_total = payload.get("total")
        if (
            not isinstance(page, list)
            or not page
            or type(reported_total) is not int
            or reported_total < len(rows) + len(page)
        ):
            raise ValueError(f"Invalid {report} page at offset {len(rows)}")
        if total is not None and reported_total != total:
            raise ValueError(f"{report} total changed during pagination")
        total = reported_total

        for row in page:
            key = tuple(row.get(field) for field in key_fields)
            if None in key or key in seen_ids:
                raise ValueError(f"Missing or repeated row key in {report}: {key}")
            seen_ids.add(key)
        rows.extend(page)

    return rows


def number(row, *names):
    for name in names:
        if row.get(name) is not None:
            return row[name]

    return None


def localized(value):
    if isinstance(value, dict):
        return (
            value.get("default")
            or value.get("en")
            or ""
        )

    return value or ""


def get_current_teams(standings):
    """Build player ID to current NHL team mapping."""

    abbreviations = [localized(row.get("teamAbbrev")) for row in standings]
    if (
        len(abbreviations) != NHL_TEAM_COUNT
        or len(set(abbreviations)) != NHL_TEAM_COUNT
        or not all(abbreviations)
    ):
        raise ValueError(
            f"Expected {NHL_TEAM_COUNT} distinct NHL teams in standings"
        )

    teams = {}

    for abbrev in abbreviations:
        roster = fetch_json(f"{WEB_BASE}/roster/{abbrev}/current")
        for group in ("forwards", "defensemen", "goalies"):
            players = roster.get(group)
            if not isinstance(players, list) or not players:
                raise ValueError(f"Incomplete roster for {abbrev}: missing {group}")
            for player in players:
                pid = player.get("id")
                if pid is None:
                    raise ValueError(f"Missing player ID in {abbrev} roster")
                pid = str(pid)
                if pid in teams:
                    raise ValueError(
                        f"Repeated player {pid} in NHL rosters: {teams[pid]}, {abbrev}"
                    )
                teams[pid] = abbrev

        time.sleep(REQUEST_DELAY)

    if len(teams) < 100:
        raise ValueError(
            "Too few current NHL team mappings"
        )

    print(
        f"Current NHL team mappings: "
        f"{len(teams)}",
        flush=True,
    )

    return teams


def get_game_log(player_id, season):
    """Get completed regular-season games."""

    url = (
        f"{WEB_BASE}/player/{player_id}/"
        f"game-log/{season}/2"
    )

    payload = fetch_json(url)

    games = payload.get("gameLog")

    if not isinstance(games, list):
        raise ValueError(
            f"Missing gameLog for player {player_id}"
        )

    return games


def get_game_stats(game_id):
    """Get hits and blocks from the official completed-game boxscore."""
    from nhl_boxscore_fallback import box_rows

    game_id = str(game_id)
    season = game_id[:4] + str(int(game_id[:4]) + 1)
    payload = fetch_json(f"{WEB_BASE}/gamecenter/{game_id}/boxscore")
    players, _ = box_rows(payload, game_id, season)
    return {pid: {"hits": row[3], "blocks": row[4]} for pid, row in players.items()}


def team_form_games(games, current):
    """Select the latest consecutive NHL stints, newest match first."""
    if not current:
        return None
    split = 0
    while split < len(games) and localized(games[split].get("teamAbbrev")) == current:
        split += 1
    if split == len(games):
        return None
    former = localized(games[split].get("teamAbbrev"))
    if not former:
        return None
    end = split
    while end < len(games) and localized(games[end].get("teamAbbrev")) == former:
        end += 1
    return {"former": former, "before": games[split:min(end, split + FORM_LIMIT)],
            "after": games[:min(split, FORM_LIMIT)]}


def build_form(players, season):
    """Attach legacy form and an independent ten-appearance window for skaters."""

    game_logs = {}
    player_form_logs = {}
    team_samples = {}
    needed_games = set()

    print(
        f"Fetching game logs for "
        f"{len(players)} players...",
        flush=True,
    )

    for index, player in enumerate(
        players,
        start=1,
    ):
        pid = str(player["id"])

        try:
            games = get_game_log(
                pid,
                season,
            )

        except Exception as exc:
            print(
                f"Game log unavailable for "
                f"{pid}: {exc}",
                flush=True,
            )

            games = []

        games = sorted(
            (
                g for g in games
                if g.get("gameId")
                and g.get("gameDate")
            ),
            key=lambda g: (
                g["gameDate"],
                g["gameId"],
            ),
            reverse=True,
        )

        game_logs[pid] = games[:FORM_LIMIT]
        distinct = {}
        for game in games:
            distinct.setdefault(str(game["gameId"]), game)
        player_form_logs[pid] = list(distinct.values())[:PLAYER_FORM_LIMIT]
        sample = team_form_games(games, player["team"])
        if sample:
            team_samples[pid] = sample

        for game in game_logs[pid] + player_form_logs[pid] + (sample["before"] + sample["after"] if sample else []):
            needed_games.add(
                str(game["gameId"])
            )

        if index % 100 == 0:
            print(
                f"Game logs: "
                f"{index}/{len(players)}",
                flush=True,
            )

        time.sleep(REQUEST_DELAY)

    print(
        f"Fetching realtime stats for "
        f"{len(needed_games)} unique games...",
        flush=True,
    )

    realtime_by_game = {}

    for index, game_id in enumerate(
        sorted(needed_games),
        start=1,
    ):
        try:
            realtime_by_game[game_id] = (
                get_game_stats(game_id)
            )

        except Exception as exc:
            print(
                f"Realtime unavailable for "
                f"game {game_id}: {exc}",
                flush=True,
            )

            realtime_by_game[game_id] = {}

        if index % 100 == 0:
            print(
                f"Realtime games: "
                f"{index}/{len(needed_games)}",
                flush=True,
            )

        time.sleep(REQUEST_DELAY)

    complete_players = 0

    for player in players:
        pid = str(player["id"])
        player_games = player_form_logs.get(pid, [])
        games = game_logs.get(pid, [])
        sample = team_samples.get(pid)
        game_rows = {}
        player["lastPlayed"] = games[0]["gameDate"] if games else None
        player["recentGameDates"] = [game["gameDate"] for game in reversed(games)]

        sample_games = sample["before"] + sample["after"] if sample else []
        for game in {row["gameId"]: row for row in games + player_games + sample_games}.values():
            game_id = str(game["gameId"])

            realtime = (
                realtime_by_game
                .get(game_id, {})
                .get(pid)
            )

            if realtime is None:
                continue

            goals = number(
                game,
                "goals",
            )

            assists = number(
                game,
                "assists",
            )

            shots = number(
                game,
                "shots",
            )

            if (
                goals is None
                or assists is None
                or shots is None
            ):
                continue

            entry = {
                "gameId": game["gameId"],
                "date": game["gameDate"],
                "opponent": localized(
                    game.get("opponentAbbrev")
                ),
                "homeAway": game.get(
                    "homeRoadFlag",
                    "",
                ),
                "goals": goals,
                "assists": assists,
                "shots": shots,
                "hits": realtime["hits"],
                "blocks": realtime["blocks"],
            }

            entry["fptsBase"] = (
                goals * 7
                + assists * 4
                + shots
                + realtime["hits"]
                + realtime["blocks"]
            )

            entry["fptsGold"] = (
                goals * 10
                + assists * 7
                + shots * 4
                + realtime["hits"] * 4
                + realtime["blocks"] * 4
            )

            game_rows[game["gameId"]] = entry

        def complete_games(rows):
            return [game_rows[row["gameId"]] for row in reversed(rows) if row["gameId"] in game_rows]

        form = complete_games(games)
        player["last5"] = form
        player["last10"] = [
            {
                **game_rows.get(game["gameId"], {"gameId": game["gameId"], "date": game["gameDate"]}),
                "team": localized(game.get("teamAbbrev")),
            }
            for game in reversed(player_games)
        ]
        if sample:
            player["teamForm"] = {
                "former": sample["former"], "current": player["team"],
                "before": complete_games(sample["before"]), "after": complete_games(sample["after"]),
            }

        if form:
            complete_players += 1

            player["formAvgBase"] = round(
                sum(
                    g["fptsBase"]
                    for g in form
                ) / len(form),
                2,
            )

            player["formAvgGold"] = round(
                sum(
                    g["fptsGold"]
                    for g in form
                ) / len(form),
                2,
            )

        else:
            player["formAvgBase"] = None
            player["formAvgGold"] = None

    print(
        f"Players with available game form: "
        f"{complete_players}/{len(players)}",
        flush=True,
    )
    return {
        pid: [localized(game.get("teamAbbrev")) for game in games]
        for pid, games in game_logs.items()
    }


def detect_team_changes(players, previous, recent_game_teams, detected_at):
    """Track changes between confirmed NHL teams, including after a roster absence."""
    known_teams = {
        str(row["id"]): row.get("team") or row.get("lastNhlTeam")
        for row in previous.get("players", [])
    }
    changes = list(previous.get("teamChanges", []))
    for player in players:
        pid, current = str(player["id"]), player["team"]
        previous_team = known_teams.get(pid)
        if not current:
            if previous_team:
                player["lastNhlTeam"] = previous_team
            continue
        if not previous_team or ("teamChanges" not in previous and previous_team == current):
            previous_team = next(
                (team for team in recent_game_teams.get(pid, []) if team and team != current),
                previous_team,
            )
        if previous_team and previous_team != current:
            changes.append({
                "id": player["id"], "name": player["name"], "from": previous_team,
                "to": current, "detectedAt": detected_at,
            })
    return changes


def scheduled_games(days, season):
    for day in days:
        for game in day.get("games", []):
            if (
                str(game.get("season")) != season
                or game.get("gameType") != 2
                or game.get("gameScheduleState") in ("PPD", "CNCL")
            ):
                continue
            home = localized(game.get("homeTeam", {}).get("abbrev"))
            away = localized(game.get("awayTeam", {}).get("abbrev"))
            start = game.get("startTimeUTC")
            if home and away and start and day.get("date"):
                yield {
                    "id": game.get("id"), "date": day["date"], "start": start, "home": home, "away": away,
                    "state": game.get("gameState", ""),
                }, game


def matchup_preview(match, game):
    away_nick = localized(game["awayTeam"].get("commonName"))
    home_nick = localized(game["homeTeam"].get("commonName"))
    if not away_nick or not home_nick:
        return None
    return {
        **match,
        "awayNick": away_nick, "homeNick": home_nick,
        "awayName": f'{localized(game["awayTeam"].get("placeName"))} {away_nick}',
        "homeName": f'{localized(game["homeTeam"].get("placeName"))} {home_nick}',
    }


def get_lineup_data(season, standings, players=(), previous_injuries=None):
    schedule = fetch_json(f"{WEB_BASE}/schedule/now")
    schedule_checked_at = datetime.now(timezone.utc).isoformat()
    days = schedule.get("gameWeek")
    if not isinstance(days, list):
        raise ValueError("NHL schedule has no gameWeek")

    games = []
    previews = {}
    for match, game in scheduled_games(days, season):
        games.append(match)
        preview = matchup_preview(match, game)
        if preview:
            previews[match["id"]] = preview

    previous_date = schedule.get("previousStartDate") or schedule.get("prevStartDate")
    if games and players and previous_date:
        try:
            previous = fetch_json(f"{WEB_BASE}/schedule/{previous_date}")
            for match, game in scheduled_games(previous["gameWeek"], season):
                if match["state"] in ("FINAL", "OFF"):
                    preview = matchup_preview(match, game)
                    if preview:
                        previews.setdefault(match["id"], preview)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            print(f"::warning::Previous NHL schedule could not be read: {exc}", flush=True)

    scout_games = []
    if games:
        for _ in range(2):
            next_date = schedule.get("nextStartDate")
            if not next_date:
                break
            try:
                schedule = fetch_json(f"{WEB_BASE}/schedule/{next_date}")
                scout_games.extend(match for match, _ in scheduled_games(schedule["gameWeek"], season))
            except (OSError, ValueError, KeyError, TypeError) as exc:
                print(f"::warning::Extended NHL schedule could not be read: {exc}", flush=True)
                break

    defense = {}
    total_games = 0
    total_goals = 0
    for row in standings:
        if str(row.get("seasonId")) != season or row.get("gameTypeId") != 2:
            continue
        team = localized(row.get("teamAbbrev"))
        played = row.get("gamesPlayed")
        allowed = row.get("goalAgainst")
        if team and isinstance(played, int) and played > 0 and isinstance(allowed, int) and allowed >= 0:
            defense[team] = allowed / played
            total_games += played
            total_goals += allowed

    availability, recent_injuries = {}, {}
    availability_checked_at = None
    if players:
        try:
            availability, recent_injuries = forecast_availability(previews.values(), players, HEADERS, previous_injuries)
            availability_checked_at = datetime.now(timezone.utc).isoformat()
        except (ValueError, TypeError) as exc:
            print(f"::warning::NHL availability reports could not be read: {exc}", flush=True)
    print(f"NHL availability: {len(availability)} match previews", flush=True)
    return {
        "updated": datetime.now(timezone.utc).isoformat(),
        "games": games,
        "scoutGames": scout_games,
        "scheduleCheckedAt": schedule_checked_at,
        "availabilityCheckedAt": availability_checked_at,
        "availability": availability,
        "recentInjuries": recent_injuries,
        "goalsAgainstPerGame": defense,
        "leagueGoalsAgainstPerGame": total_goals / total_games if total_games else None,
    }


def get_team_cards(season):
    reports = {
        "team/summary": ("gameId", "teamId"),
        "team/powerplay": ("gameId", "teamId"),
        "team/penaltykill": ("gameId", "teamId"),
        "goalie/summary": ("gameId", "playerId"),
    }
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {
            report: pool.submit(get_paged_report, report, season, keys, games=True)
            for report, keys in reports.items()
        }
        rows = {report: job.result() for report, job in jobs.items()}

    key_for = lambda row: (row["gameId"], row["teamId"])
    pp = {key_for(row): row for row in rows["team/powerplay"]}
    pk = {key_for(row): row for row in rows["team/penaltykill"]}
    by_game = {}
    goalies = {}
    for row in rows["team/summary"]:
        by_game.setdefault(row["gameId"], []).append(row)
    for row in rows["goalie/summary"]:
        key = (row["gameId"], row.get("teamAbbrev"))
        totals = goalies.setdefault(key, {"saves": 0, "against": 0})
        totals["saves"] += row["saves"]
        totals["against"] += row["goalsAgainst"]

    teams = {}
    outcomes = {}
    for game, sides in by_game.items():
        if len(sides) != 2:
            raise ValueError(f"Missing opposing team in game {game}")
        for row, opponent in (sides, sides[::-1]):
            code = opponent["opponentTeamAbbrev"]
            key = key_for(row)
            our_goalies = goalies.get((game, code))
            their_goalies = goalies.get((game, row["opponentTeamAbbrev"]))
            if not code or key not in pp or key not in pk or our_goalies is None or their_goalies is None:
                raise ValueError(f"Incomplete team or goalie reports for {code} in game {game}")
            team = teams.setdefault(code, {"code": code, "name": row["teamFullName"], "results": []})
            result = {
                "date": row["gameDate"], "game": game, "win": row["wins"],
                "ppg": pp[key]["powerPlayGoalsFor"], "shg": pk[key]["shGoalsFor"],
                "against": our_goalies["against"], "shutout": row["teamShutouts"],
                "saves": our_goalies["saves"], "shotsFor": row["shotsForPerGame"],
                "goalsFor": their_goalies["against"], "ppAgainst": pk[key]["ppGoalsAgainst"],
                "shAgainst": pp[key]["shGoalsAgainst"], "scoreless": opponent["teamShutouts"],
            }
            team["results"].append(result)
            outcome = outcomes.setdefault(str(game), {"date": row["gameDate"], "teams": {}})
            outcome.setdefault("shotsFor", {})[code] = result["shotsFor"]
            if row.get("homeRoad") == "H":
                outcome["homeTeam"] = code
            outcome["teams"][code] = [result[key] for key in ("win", "ppg", "shg", "against", "shutout", "saves")]

    team_cards = []
    for team in teams.values():
        games = sorted(team.pop("results"), key=lambda row: (row["date"], row["game"]))
        team["games"] = len(games)
        team["season"] = {
            field: sum(row[field] for row in games) / len(games)
            for field in games[0] if field not in ("date", "game")
        }
        team["last5"] = games[-FORM_LIMIT:]
        team_cards.append(team)
    print(f"Team cards: {len(team_cards)} teams, {len(by_game)} completed games", flush=True)
    return sorted(team_cards, key=lambda team: team["code"]), outcomes


def get_result_boxscore(game_id, season, team_codes):
    payload = fetch_json(f"{WEB_BASE}/gamecenter/{game_id}/boxscore")
    if (
        str(payload.get("id")) != game_id
        or str(payload.get("season")) != season
        or payload.get("gameType") != 2
        or payload.get("gameState") not in ("FINAL", "OFF")
    ):
        raise ValueError(f"No final boxscore for game {game_id}")
    skaters = {}
    memberships = {}
    codes = set()
    for side, groups in payload["playerByGameStats"].items():
        code = payload[side]["abbrev"]
        codes.add(code)
        players = groups["forwards"] + groups["defense"]
        if not players:
            raise ValueError(f"No skater rows for {code} in game {game_id}")
        for player in players:
            pid = str(player["playerId"])
            values = [player[field] for field in ("goals", "assists", "sog", "hits", "blockedShots")]
            if not pid.isdigit() or pid in skaters or any(type(value) is not int or value < 0 for value in values):
                raise ValueError(f"Incomplete skater statistics for {pid} in game {game_id}")
            skaters[pid] = values
            memberships[pid] = code
    if codes != set(team_codes):
        raise ValueError(f"Team mismatch in game {game_id}")
    result = {"skaters": skaters, "skaterTeams": memberships, "homeTeam": payload["homeTeam"]["abbrev"]}
    start = payload.get("startTimeUTC")
    if isinstance(start, str) and start.endswith("Z"):
        try:
            datetime.fromisoformat(start.replace("Z", "+00:00"))
            result["start"] = start
        except ValueError:
            pass
    return result


def write_round_results(season, games):
    path = OUT / f"nhl-results-{season}.json"
    old = json.loads(path.read_text(encoding="utf-8")).get("games", {}) if path.exists() else {}
    refresh_since = (datetime.now(timezone.utc).date() - timedelta(days=3)).isoformat()
    results = dict(old)

    def complete_game(game_id, entry):
        previous = old.get(game_id, {})
        saved = {field: previous[field] for field in ("skaters", "start", "skaterTeams", "homeTeam") if field in previous}
        if saved.get("skaters") and entry["date"] < refresh_since:
            return game_id, {**saved, **entry}
        try:
            return game_id, {**entry, **saved, **get_result_boxscore(game_id, season, entry["teams"])}
        except (KeyError, TypeError, RuntimeError, ValueError) as exc:
            print(f"::warning::Skater outcome unavailable for {game_id}: {exc}", flush=True)
            return game_id, {**entry, **saved} if saved.get("skaters") else None

    with ThreadPoolExecutor(max_workers=8) as pool:
        for game_id, entry in pool.map(lambda item: complete_game(*item), games.items()):
            if entry is not None:
                results[game_id] = entry
    if results == old and path.exists():
        print("Round results unchanged", flush=True)
        return
    output = {"season": season, "updated": datetime.now(timezone.utc).isoformat(), "games": results}
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(output, separators=(",", ":")), encoding="utf-8")
    temp.replace(path)
    print(f"Round results: {len(results)} games, {sum('skaters' in row for row in results.values())} with skaters", flush=True)


def refresh_team_cards(season, results_only=False):
    try:
        cards, results = get_team_cards(season)
    except (RuntimeError, ValueError) as error:
        import sys
        from nhl_boxscore_fallback import refresh, rebuild_team_cards, read_snapshot
        print(f"::warning::NHL team reports unavailable: {error}. Using gamecenter fallback.", flush=True)
        refresh(sys.modules[__name__], season, results_only=True)
        previous = read_snapshot(OUT / f"nhl-{season}.json", season)
        archive = read_snapshot(OUT / f"nhl-results-{season}.json", season)
        cards = rebuild_team_cards(previous, archive["games"])
    else:
        write_round_results(season, results)
    if results_only:
        refresh_player_appearances(season, cards)
    return cards


def archive_appearances(games):
    """Latest verified final appearance for each skater, irrespective of team."""
    latest = {}
    for game in sorted(games.values(), key=lambda row: (row["date"], row.get("start", ""))):
        for pid in game.get("skaters", {}):
            latest[pid] = game
    return latest


def reconcile_appearances(players, lineup, games):
    latest = archive_appearances(games)
    injuries = lineup.get("recentInjuries", {})
    for player in players:
        pid = str(player["id"])
        game = latest.get(pid)
        if not game:
            continue
        last = player.get("lastPlayed") or ""
        if game["date"] >= last:
            player["lastPlayed"] = game["date"]
            if game.get("start"):
                player["lastPlayedStart"] = game["start"]
        injury = injuries.get(pid)
        if injury and injury.get("date"):
            played_after = player.get("lastPlayed", "") > injury["date"]
            if game["date"] >= injury["date"] and game.get("start"):
                start = datetime.fromisoformat(game["start"].replace("Z", "+00:00"))
                reported = evidence_time(injury)
                if reported.year > 1:
                    played_after = start > reported
            if played_after:
                injuries.pop(pid)


def refresh_player_appearances(season, cards):
    """Reconcile player and team scoring with the complete final-results archive."""
    import sys
    from nhl_boxscore_fallback import read_snapshot, rebuild_players, write_snapshot, snapshot_mismatches, rebuild_team_cards

    path = OUT / f"nhl-{season}.json"
    if not path.exists():
        return
    previous = read_snapshot(path, season)
    archive_path = OUT / f"nhl-results-{season}.json"
    archive = read_snapshot(archive_path, season)
    games = archive["games"]
    old = {str(player["id"]): player for player in previous["players"]}
    latest = archive_appearances(games)
    differences = snapshot_mismatches(previous, games)
    if not differences:
        return
    print(f"Reconciling revised NHL statistics: {len(differences)} player/team records", flush=True)
    new_appearances = any(pid not in old or game["date"] > (old[pid].get("lastPlayed") or "")
                          for pid, game in latest.items())
    standings = fetch_json(f"{WEB_BASE}/standings/now")["standings"] if new_appearances else None
    teams = get_current_teams(standings) if new_appearances else {pid: p.get("team", "") for pid, p in old.items()}
    cards = rebuild_team_cards(previous, games)
    players, recent_teams = rebuild_players(sys.modules[__name__], season, previous, games, teams)
    by_id = {str(player["id"]): player for player in players}
    if any(pid not in by_id or by_id[pid]["games"] < player["games"] or
           (by_id[pid].get("lastPlayed") or "") < (player.get("lastPlayed") or "")
           for pid, player in old.items()):
        raise ValueError("Final archive is not complete enough to replace player statistics")
    old_lineup = previous.get("lineup", {})
    try:
        lineup = get_lineup_data(season, standings, players, old_lineup.get("recentInjuries")) if new_appearances else old_lineup
    except (ValueError, RuntimeError, KeyError, TypeError, OSError) as exc:
        print(f"::warning::Availability refresh unavailable: {exc}", flush=True)
        lineup = old_lineup
    for pid, injury in old_lineup.get("recentInjuries", {}).items():
        current = lineup.setdefault("recentInjuries", {}).get(pid)
        if not current or evidence_time(injury) > evidence_time(current):
            lineup["recentInjuries"][pid] = injury
    reconcile_appearances(players, lineup, games)
    stamp = datetime.now(timezone.utc).isoformat()
    result = {**previous, "updated": stamp, "players": players, "teamCards": cards,
              "teamChanges": detect_team_changes(players, previous, recent_teams, stamp), "lineup": lineup}
    unresolved = snapshot_mismatches(result, games)
    if unresolved:
        raise ValueError(f"NHL snapshot remains inconsistent: {unresolved[:10]}")
    write_snapshot(path, result)
    print(f"Updated player appearances from final results: {len(players)} skaters", flush=True)


def normalize(season):
    print(
        f"Processing NHL season {season}...",
        flush=True,
    )

    summary = get_report(
        "summary",
        season,
    )

    realtime = get_report(
        "realtime",
        season,
    )

    print(
        "Fetching current NHL team rosters...",
        flush=True,
    )

    standings = fetch_json(f"{WEB_BASE}/standings/now").get("standings", [])
    current_teams = get_current_teams(standings)

    real_by_id = {
        str(row.get("playerId")): row
        for row in realtime
    }

    players = []

    for s in summary:
        pid = s.get("playerId")

        r = real_by_id.get(
            str(pid)
        )

        if not r:
            continue

        hits = number(
            r,
            "hits",
        )

        blocks = number(
            r,
            "blockedShotAttempts",
            "blockedShots",
            "blocks",
        )

        if hits is None or blocks is None:
            raise ValueError(
                "NHL realtime report lacks "
                "hits/blocked shots fields"
            )

        games = number(
            s,
            "gamesPlayed",
            "games",
        )

        if (
            not games
            or not s.get("skaterFullName")
        ):
            continue

        team = current_teams.get(
            str(pid),
            "",
        )

        players.append({
            "id": pid,
            "name": s["skaterFullName"],
            "team": team,
            "rosterStatus": "nhl" if team else "outside",
            "pos": s.get(
                "positionCode",
                "",
            ),
            "games": games,
            "goals": number(
                s,
                "goals",
            ) or 0,
            "assists": number(
                s,
                "assists",
            ) or 0,
            "shots": number(
                s,
                "shots",
            ) or 0,
            "hits": hits,
            "blocks": blocks,
        })

    if len(players) < 100:
        raise ValueError(
            f"Only {len(players)} skaters matched "
            f"(summary: {len(summary)}, realtime: {len(realtime)}): "
            "refusing to publish incomplete data"
        )

    with_team = sum(
        bool(p["team"])
        for p in players
    )

    print(
        f"Players with current team: "
        f"{with_team}/{len(players)}",
        flush=True,
    )

    recent_game_teams = build_form(
        players,
        season,
    )

    result = {
        "season": season,
        "updated": datetime.now(
            timezone.utc
        ).isoformat(),
        "players": players,
    }

    target = (
        OUT / f"nhl-{season}.json"
    )
    previous = json.loads(target.read_text(encoding="utf-8")) if target.exists() else {}
    result["teamChanges"] = detect_team_changes(players, previous, recent_game_teams, result["updated"])

    for field, fetch in (
        ("teamCards", lambda: refresh_team_cards(season)),
        ("lineup", lambda: get_lineup_data(season, standings, players, previous.get("lineup", {}).get("recentInjuries"))),
    ):
        try:
            result[field] = fetch()
        except (ValueError, RuntimeError, KeyError, TypeError) as exc:
            print(f"::warning::Could not refresh {field}: {exc}", flush=True)
            if field in previous:
                result[field] = previous[field]

    results_path = OUT / f"nhl-results-{season}.json"
    if results_path.exists():
        try:
            outcomes = json.loads(results_path.read_text(encoding="utf-8"))
            if isinstance(outcomes, dict) and outcomes.get("season") == season and isinstance(outcomes.get("games"), dict):
                reconcile_appearances(players, result.get("lineup", {}), outcomes["games"])
        except (ValueError, OSError, KeyError, TypeError) as exc:
            print(f"::warning::Last appearance fallback unavailable: {exc}", flush=True)

    temp = target.with_suffix(
        ".tmp"
    )

    temp.write_text(
        json.dumps(
            result,
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )

    temp.replace(target)

    if "teamCards" in result and results_path.exists():
        refresh_player_appearances(season, result["teamCards"])

    print(
        f"Wrote {target}: "
        f"{len(players)} skaters",
        flush=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results-only", action="store_true", help="Refresh completed match outcomes only")
    args = parser.parse_args()
    for season_id in SEASONS:
        if args.results_only:
            refresh_team_cards(season_id, results_only=True)
            continue
        try:
            normalize(season_id)
        except (RuntimeError, ValueError) as error:
            import sys
            from nhl_boxscore_fallback import refresh
            print(f"::warning::NHL season reports unavailable: {error}. Using gamecenter fallback.", flush=True)
            refresh(sys.modules[__name__], season_id)
