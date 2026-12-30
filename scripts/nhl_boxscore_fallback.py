"""Rebuild NHL snapshots from the published archive and official gamecenter data."""

import json
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from math import isclose

FIELDS = ("goals", "assists", "shots", "hits", "blocks")
TEAM_FIELDS = ("win", "ppg", "shg", "against", "shutout", "saves")
NHL_DAY = ZoneInfo("America/New_York")


def read_snapshot(path, season):
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("season") != season:
        raise ValueError(f"Wrong season in {path.name}")
    return data


def write_snapshot(path, data):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    temporary.replace(path)


def box_rows(box, gid, season):
    if (str(box["id"]) != gid or str(box["season"]) != season or box["gameType"] != 2
            or box["gameState"] not in ("FINAL", "OFF")):
        raise ValueError(f"No final NHL boxscore for {gid}")
    players, memberships = {}, {}
    for side in ("homeTeam", "awayTeam"):
        code = box[side]["abbrev"]
        groups = box["playerByGameStats"][side]
        skaters = groups["forwards"] + groups["defense"]
        if not skaters:
            raise ValueError(f"Missing skaters for {code} in {gid}")
        for player in skaters:
            pid = str(player["playerId"])
            row = [player[key] for key in ("goals", "assists", "sog", "hits", "blockedShots")]
            if pid in players or any(type(value) is not int or value < 0 for value in row):
                raise ValueError(f"Incomplete skater row {pid} in {gid}")
            players[pid] = row
            memberships[pid] = code
    return players, memberships


def outcome_from_box(box, landing, gid, season):
    players, memberships = box_rows(box, gid, season)
    if (str(landing["id"]) != gid or str(landing["season"]) != season
            or landing["gameState"] not in ("FINAL", "OFF")):
        raise ValueError(f"No final NHL scoring summary for {gid}")
    goals = [goal for period in landing["summary"]["scoring"]
             if period["periodDescriptor"]["periodType"] != "SO" for goal in period["goals"]]
    teams, shots_for = {}, {}
    for side, other in (("homeTeam", "awayTeam"), ("awayTeam", "homeTeam")):
        code, opponent = box[side]["abbrev"], box[other]["abbrev"]
        ours = [g for g in goals if g["teamAbbrev"]["default"] == code]
        theirs = [g for g in goals if g["teamAbbrev"]["default"] == opponent]
        if any(g["strength"] not in ("ev", "pp", "sh") for g in ours + theirs):
            raise ValueError(f"Unknown goal strength in {gid}")
        # A shootout contributes one extra goal to the official final score.
        shootout = box.get("gameOutcome", {}).get("lastPeriodType") == "SO"
        expected = box[side]["score"] - int(shootout and box[side]["score"] > box[other]["score"])
        if len(ours) != expected:
            raise ValueError(f"Incomplete scoring summary for {code} in {gid}")
        goalies = box["playerByGameStats"][side]["goalies"]
        if not goalies:
            raise ValueError(f"Missing goalie rows for {code} in {gid}")
        stats = [int(box[side]["score"] > box[other]["score"]),
                 sum(g["strength"] == "pp" for g in ours),
                 sum(g["strength"] == "sh" for g in ours),
                 sum(g["goalsAgainst"] for g in goalies), int(not theirs),
                 sum(g["saves"] for g in goalies)]
        shots = box[side]["sog"]
        if any(type(value) is not int or value < 0 for value in stats + [shots]):
            raise ValueError(f"Incomplete team statistics for {code} in {gid}")
        teams[code], shots_for[code] = stats, shots
    return {"date": box["gameDate"], "start": box["startTimeUTC"], "teams": teams,
            "skaters": players, "skaterTeams": memberships, "shotsFor": shots_for,
            "homeTeam": box["homeTeam"]["abbrev"]}


def collect_games(nhl, season, archive):
    games = dict(archive["games"])
    if not games:
        raise ValueError("Fallback requires an existing results archive")
    latest = max(datetime.fromisoformat(game["date"]).date() for game in games.values())
    today = datetime.now(NHL_DAY).date()
    start = min(latest, today) - timedelta(days=3)
    wanted = set()
    for offset in range((today - start).days + 1):
        day = (start + timedelta(days=offset)).isoformat()
        schedule = nhl.fetch_json(f"{nhl.WEB_BASE}/score/{day}")
        for match, _ in nhl.scheduled_games([{"date": day, "games": schedule["games"]}], season):
            if match["state"] in ("FINAL", "OFF"):
                wanted.add(str(match["id"]))
    wanted.update(gid for gid, game in games.items() if not game.get("skaters") or len(game.get("teams", {})) != 2)

    def complete(gid):
        box = nhl.fetch_json(f"{nhl.WEB_BASE}/gamecenter/{gid}/boxscore")
        landing = nhl.fetch_json(f"{nhl.WEB_BASE}/gamecenter/{gid}/landing")
        return gid, outcome_from_box(box, landing, gid, season)

    with ThreadPoolExecutor(max_workers=4) as pool:
        for gid, game in pool.map(complete, sorted(wanted)):
            games[gid] = game
    print(f"Boxscore fallback: {len(wanted)} final games refreshed, {len(games)} archived", flush=True)
    return games


def form_entry(gid, game, pid, team):
    row = game["skaters"][pid]
    opponent = next(code for code in game["teams"] if code != team)
    return {"gameId": int(gid), "date": game["date"], "team": team, "opponent": opponent,
            "homeAway": ("H" if game["homeTeam"] == team else "R") if game.get("homeTeam") else "", **dict(zip(FIELDS, row)),
            "fptsBase": sum(v*w for v,w in zip(row,(7,4,1,1,1))),
            "fptsGold": sum(v*w for v,w in zip(row,(10,7,4,4,4)))}


def rebuild_players(nhl, season, previous, games, current_teams):
    appearances = defaultdict(list)
    for gid, game in sorted(games.items(), key=lambda pair: (pair[1]["date"], pair[0])):
        for pid, row in game["skaters"].items():
            if len(row) != 5 or any(type(value) is not int or value < 0 for value in row):
                raise ValueError(f"Incomplete archive row {gid}/{pid}")
            appearances[pid].append(gid)
    old = {str(player["id"]): player for player in previous["players"]}
    missing_games = set()
    known = {}
    for pid, ids in appearances.items():
        saved = old.get(pid, {})
        known[pid] = {str(row["gameId"]): row for row in saved.get("last10", []) if row.get("team")}
        for section in ("before", "after"):
            sample = saved.get("teamForm", {})
            code = sample.get("former" if section == "before" else "current")
            for row in sample.get(section, []):
                if code:
                    known[pid].setdefault(str(row["gameId"]), {**row, "team":code})
        missing_games.update(gid for gid in ids[-10:]
                             if pid not in games[gid].get("skaterTeams", {}) and gid not in known[pid])
    def metadata(gid):
        box = nhl.fetch_json(f"{nhl.WEB_BASE}/gamecenter/{gid}/boxscore")
        _, memberships = box_rows(box, gid, season)
        return gid, memberships, box["homeTeam"]["abbrev"]
    with ThreadPoolExecutor(max_workers=4) as pool:
        for gid, memberships, home in pool.map(metadata, sorted(missing_games)):
            games[gid] = {**games[gid], "skaterTeams": memberships, "homeTeam": home}

    players, recent_teams = [], {}
    for pid, ids in appearances.items():
        prior = old.get(pid)
        if prior is None:
            person = nhl.fetch_json(f"{nhl.WEB_BASE}/player/{pid}/landing")
            if str(person["playerId"]) != pid:
                raise ValueError(f"Wrong NHL player {pid}")
            prior = {"id": int(pid), "name": f'{nhl.localized(person["firstName"])} {nhl.localized(person["lastName"])}',
                     "pos": person["position"]}
        team = current_teams.get(pid, "")
        player = {**prior, "team": team, "rosterStatus": "nhl" if team else "outside",
                  "games": len(ids), **{field: sum(games[gid]["skaters"][pid][i] for gid in ids)
                                     for i, field in enumerate(FIELDS)}}
        forms = []
        for gid in ids[-10:]:
            meta = known[pid].get(gid, {})
            code = games[gid].get("skaterTeams", {}).get(pid) or meta.get("team")
            if code not in games[gid]["teams"]:
                raise ValueError(f"Unknown historical team for {pid} in {gid}")
            entry = form_entry(gid, games[gid], pid, code)
            entry["homeAway"] = entry["homeAway"] or meta.get("homeAway", "")
            forms.append(entry)
        player["last10"], player["last5"] = forms, forms[-5:]
        player["lastPlayed"] = forms[-1]["date"]
        player["recentGameDates"] = [row["date"] for row in forms[-5:]]
        for level in ("Base", "Gold"):
            player["formAvg"+level] = round(sum(row["fpts"+level] for row in forms[-5:])/len(forms[-5:]),2)
        # Reuse known stints, preserving up to five games before a trade.
        combined = {}
        for gid, meta in known[pid].items():
            if gid in games and pid in games[gid]["skaters"] and meta["team"] in games[gid]["teams"]:
                entry = form_entry(gid, games[gid], pid, meta["team"])
                entry["homeAway"] = entry["homeAway"] or meta.get("homeAway", "")
                combined[gid] = entry
        combined.update({str(row["gameId"]): row for row in forms})
        history = sorted(combined.values(), key=lambda row: (row["date"], int(row["gameId"])), reverse=True)
        sample = nhl.team_form_games([{**row,"teamAbbrev":row["team"]} for row in history], team)
        player.pop("teamForm", None)
        if sample:
            player["teamForm"] = {"former":sample["former"],"current":team,
                                  "before":list(reversed(sample["before"])), "after":list(reversed(sample["after"]))}
        recent_teams[pid] = [row["team"] for row in reversed(forms[-5:])]
        players.append(player)
    return players, recent_teams


def rebuild_team_cards(previous, games):
    old = {team["code"]: team for team in previous["teamCards"]}
    rows = defaultdict(list)
    for gid, game in sorted(games.items(), key=lambda pair: (pair[1]["date"], pair[0])):
        for code, values in game["teams"].items():
            opponent = next(other for other in game["teams"] if other != code)
            their = dict(zip(TEAM_FIELDS, game["teams"][opponent]))
            rows[code].append({"date":game["date"],"game":int(gid),**dict(zip(TEAM_FIELDS,values)),
                               "shotsFor":game.get("shotsFor",{}).get(code),
                               "goalsFor":their["against"],"ppAgainst":their["ppg"],
                               "shAgainst":their["shg"],"scoreless":their["shutout"]})
    cards=[]
    for code, results in sorted(rows.items()):
        prior = old[code]
        prior_rows = {row["game"]:row for row in prior["last5"]}
        last = max((row["date"],row["game"]) for row in prior["last5"])
        previous_games = [row for row in results if (row["date"],row["game"])<=last]
        if len(previous_games)!=prior["games"]:
            raise ValueError(f"Archive/previous team-card coverage differs for {code}")
        shot_total = round(prior["season"]["shotsFor"]*prior["games"])
        for row in results:
            old_row=prior_rows.get(row["game"])
            if (row["date"],row["game"])>last:
                if row["shotsFor"] is None:
                    raise ValueError(f"Missing shots for new game {row['game']}")
                shot_total+=row["shotsFor"]
            elif old_row and row["shotsFor"] is not None:
                shot_total+=row["shotsFor"]-old_row["shotsFor"]
            elif old_row:
                row["shotsFor"]=old_row["shotsFor"]
        if any(row["shotsFor"] is None for row in results[-5:]):
            raise ValueError(f"Incomplete recent team form for {code}")
        season={field:sum(row[field] for row in results)/len(results)
                for field in results[0] if field not in ("date","game","shotsFor")}
        season["shotsFor"]=(sum(row["shotsFor"] for row in results) if all(row["shotsFor"] is not None for row in results) else shot_total)/len(results)
        cards.append({"code":code,"name":prior["name"],"games":len(results),"season":season,"last5":results[-5:]})
    return cards


def snapshot_mismatches(snapshot, games):
    """Detect scoring revisions even when no new appearance has been recorded."""
    appearances = defaultdict(list)
    team_rows = defaultdict(list)
    for gid, game in sorted(games.items(), key=lambda pair: (pair[1]['date'], pair[0])):
        for pid, row in game['skaters'].items():
            appearances[pid].append((gid, game['date'], row))
        for code, row in game['teams'].items():
            other = next(values for team, values in game['teams'].items() if team != code)
            metrics = {**dict(zip(TEAM_FIELDS, row)), 'goalsFor': other[3], 'ppAgainst': other[1],
                       'shAgainst': other[2], 'scoreless': other[4], 'shotsFor': game.get('shotsFor', {}).get(code)}
            team_rows[code].append((gid, game['date'], metrics))
    players = {str(p['id']): p for p in snapshot['players']}
    cards = {c['code']: c for c in snapshot['teamCards']}
    mismatches = set()
    for pid in players.keys() | appearances.keys():
        p, rows = players.get(pid), appearances.get(pid, [])
        if not p or not rows or p.get('games') != len(rows) or p.get('lastPlayed') != rows[-1][1]:
            mismatches.add('player:' + pid)
            continue
        if any(p.get(field) != sum(r[2][i] for r in rows) for i, field in enumerate(FIELDS)):
            mismatches.add('player:' + pid)
        for window in (5, 10):
            form = p.get(f'last{window}', [])
            expected = rows[-window:]
            if len(form) != len(expected) or any(str(g.get('gameId')) != gid or g.get('date') != day or
                    any(g.get(k) != values[i] for i, k in enumerate(FIELDS))
                    for g, (gid, day, values) in zip(form, expected)):
                mismatches.add('player:' + pid)
        history = {gid: values for gid, _, values in rows}
        for section in ('before', 'after'):
            for g in (p.get('teamForm') or {}).get(section, []):
                values = history.get(str(g.get('gameId')))
                if values is None or any(g.get(k) != values[i] for i, k in enumerate(FIELDS)):
                    mismatches.add('player:' + pid)
    for code in cards.keys() | team_rows.keys():
        card, rows = cards.get(code), team_rows.get(code, [])
        if not card or not rows or card.get('games') != len(rows):
            mismatches.add('team:' + code)
            continue
        for key in rows[0][2]:
            values = [r[2][key] for r in rows]
            if all(v is not None for v in values) and not isclose(card['season'].get(key, float('inf')), sum(values)/len(values), abs_tol=1e-8):
                mismatches.add('team:' + code)
        form = card.get('last5', [])
        expected = rows[-5:]
        if len(form) != len(expected) or any(str(g.get('game')) != gid or g.get('date') != day or
                any(v is not None and g.get(k) != v for k, v in metrics.items())
                for g, (gid, day, metrics) in zip(form, expected)):
            mismatches.add('team:' + code)
    return sorted(mismatches)


def refresh(nhl, season, results_only=False):
    archive_path=nhl.OUT/f"nhl-results-{season}.json"
    players_path=nhl.OUT/f"nhl-{season}.json"
    archive=read_snapshot(archive_path,season)
    previous=read_snapshot(players_path,season)
    games=collect_games(nhl,season,archive)
    if results_only:
        if games!=archive["games"]:
            write_snapshot(archive_path,{**archive,"updated":datetime.now(timezone.utc).isoformat(),"games":games})
        return
    standings=nhl.fetch_json(f"{nhl.WEB_BASE}/standings/now")["standings"]
    teams=nhl.get_current_teams(standings)
    players,recent_teams=rebuild_players(nhl,season,previous,games,teams)
    if len(players)<len(previous["players"]):
        raise ValueError("Fallback unexpectedly removed players")
    cards=rebuild_team_cards(previous,games)
    stamp=datetime.now(timezone.utc).isoformat()
    result={**previous,"updated":stamp,"players":players,"teamCards":cards,
            "teamChanges":nhl.detect_team_changes(players,previous,recent_teams,stamp),
            "lineup":nhl.get_lineup_data(season,standings,players,previous.get("lineup",{}).get("recentInjuries"))}
    nhl.reconcile_appearances(players, result["lineup"], games)
    if games!=archive["games"]:
        write_snapshot(archive_path,{**archive,"updated":stamp,"games":games})
    write_snapshot(players_path,result)
