"""Read matchup previews and recent injury news from official NHL sources."""

import json
import re
import unicodedata
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from urllib.parse import urljoin
from zoneinfo import ZoneInfo

MONTHS = (
    "january", "february", "march", "april", "may", "june", "july", "august",
    "september", "october", "november", "december",
)
NHL_NEWS = "https://www.nhl.com/news/"


def words(value):
    value = unicodedata.normalize("NFKD", value.lower())
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    return " ".join(re.findall(r"[a-z0-9]+", value))


class ArticleParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.structured = False
        self.article = None

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            self.structured = dict(attrs).get("type") == "application/ld+json"

    def handle_endtag(self, tag):
        if tag == "script":
            self.structured = False

    def handle_data(self, text):
        if not self.structured:
            return
        try:
            item = json.loads(text)
        except ValueError:
            return
        if isinstance(item, dict) and isinstance(item.get("articleBody"), str):
            self.article = item


def preview_url(game):
    day = date.fromisoformat(game["date"])
    away = words(game["awayName"]).replace(" ", "-")
    home = words(game["homeName"]).replace(" ", "-")
    return f"{NHL_NEWS}{away}-{home}-game-preview-{MONTHS[day.month - 1]}-{day.day}-{day.year}"


def preview_body(url, headers):
    try:
        request = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(request, timeout=12) as response:
            if response.geturl().rstrip("/") != url:
                return None
            parser = ArticleParser()
            parser.feed(response.read().decode("utf-8"))
            return parser.article
    except (OSError, UnicodeError):
        return None


OUT = re.compile(
    r"\b(?:will not play (?:tonight|today|in (?:this|the) game)|will not play$|"
    r"has been ruled out|is out indefinitely|"
    r"will miss (?:tonight|today|(?:this|the) game|his [a-z0-9]+ (?:straight|consecutive) game)|"
    r"will serve the [a-z0-9]+ of (?:his|a) [a-z0-9]+ game suspension)\b"
)
UNCERTAIN = re.compile(
    r"\b(?:game time decision|questionable|doubtful|day to day|decision on his status|may not dress|could return)\b"
)


def parse_availability(body, game, players, projected=None):
    away, home = game["away"], game["home"]
    nicknames = {words(game["awayNick"]): away, words(game["homeNick"]): home}
    heading = re.search(r"^\s*##\s*([^\n]+)", body, re.MULTILINE)
    if not heading:
        return None
    teams = re.split(r"\s+at\s+", heading.group(1), maxsplit=1, flags=re.IGNORECASE)
    teams = [words(name.split("(")[0]) for name in teams]
    if teams != [words(game["awayNick"]), words(game["homeNick"])]:
        return None

    # NHL's structured article sometimes joins an italic status line to the next bold heading.
    section_names = (*[f"{name} projected lineup" for name in (game["awayNick"], game["homeNick"])],
                     "status report")
    headings = "|".join(re.escape(name) for name in section_names)
    body = re.sub(rf"(?<=\S)\*{{3}}(?=(?:{headings})\*{{2}})", "*\n**", body, flags=re.IGNORECASE)

    candidates = [p for p in players if p["team"] in (away, home)]
    names = {}
    for player in players:
        names.setdefault(words(player["name"]), []).append(player)
    status = {}
    report = []
    current_team = None
    in_report = False
    for line in body.splitlines():
        line = line.replace("*", "").strip()
        lower = line.lower()
        if words(line) == "status report":
            in_report = True
        elif in_report:
            if line.startswith("#"):
                break
            if line:
                report.append(line)
        elif lower.endswith(" projected lineup"):
            current_team = nicknames.get(words(line[:-len(" projected lineup")]))
        elif lower.startswith(("injured:", "scratched:")) and current_team:
            label, rest = line.split(":", 1)
            for name in re.sub(r"\([^)]*\)", "", rest).split(","):
                matches = names.get(words(name), [])
                if len(matches) == 1 and matches[0]["team"] in (current_team, ""):
                    player = matches[0]
                    status[str(player["id"])] = {
                        "state": "uncertain", "reason": "injured" if label.lower() == "injured" else "scratch",
                        "name": player["name"],
                    }
        elif current_team and projected is not None:
            for name in re.split(r"\s+(?:-{2,}|[–—])\s+", line):
                matches = names.get(words(name), [])
                if len(matches) == 1 and matches[0]["team"] == current_team:
                    projected.add(str(matches[0]["id"]))

    aliases = {}
    for player in players:
        if player not in candidates and str(player["id"]) not in status:
            continue
        name = words(player["name"])
        if not name:
            continue
        for alias in {name, name.split()[-1]}:
            aliases.setdefault(alias, []).append(player)
    for sentence in re.split(r"\.{2,}|…+|[.!?]\s+", " ".join(report)):
        normalized = words(sentence)
        group = re.search(r"\beach (?:will not play|has been ruled out)\b", normalized)
        if group:
            subject = normalized[:group.start()].strip()
            grouped = {str(aliases[alias][0]["id"]) for alias in aliases if len(aliases[alias]) == 1
                       and re.search(r"\b" + re.escape(alias) + r"\b", subject)}
            if len(grouped) > 1 and len(subject.split()) <= 18:
                for player_id in grouped:
                    if status.get(player_id, {}).get("reason") in ("injured", "scratch"):
                        status[player_id]["state"] = "out"
                continue
        subject = next((key for key in sorted(aliases, key=len, reverse=True)
                        if normalized.startswith(key + " ")), None)
        if not subject or len(aliases[subject]) != 1:
            continue
        rest = normalized[len(subject):].strip()
        match = OUT.search(rest)
        uncertain = UNCERTAIN.search(rest)
        evidence = match or uncertain
        if not evidence or len(rest[:evidence.start()].split()) > 12:
            continue
        player = aliases[subject][0]
        player_id = str(player["id"])
        reason = status.get(player_id, {}).get("reason")
        status[player_id] = {
            "state": "out" if match else "uncertain",
            "reason": "injured" if reason == "injured" else "explicit",
            "name": player["name"],
        }
    return status


# Restrict news sources to official daily status reports and recent injury-related headlines.
NEWS_LINK = re.compile(r"\b(?:injury|injuries|injured|out|surgery|miss|status|return|returning)\b")
NEWS_OUT = re.compile(r"\b(?:will (?:each )?(?:be out|miss|not play)|(?:is|are) (?:each )?out (?:for|indefinitely|long term|until)|(?:has|have|was|were) (?:each )?(?:been )?(?:ruled out|placed on injured reserve))\b")
NEWS_UNCERTAIN = re.compile(r"\b(?:(?:is|are) (?:each )?(?:day to day|questionable|doubtful)|will (?:each )?be evaluated|has (?:a |an )?(?:[a-z]+ ){0,3}injury and will be evaluated)\b")
NEWS_INJURY = re.compile(r"\b(?:injury|injuries|injured|lower body|upper body|surgery|injured reserve|concussion)\b")
NEWS_ROLE = re.compile(r"\b(?:forwards?|defensemen|defenseman|goaltenders?|goalies?|centers?|wingers?|and|both|each)\b")


class NewsLinksParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = []

    def handle_starttag(self, tag, attrs):
        if tag != "a":
            return
        href = dict(attrs).get("href", "")
        url = urljoin(NHL_NEWS, href)
        if re.fullmatch(r"https://www\.nhl\.com/news/[a-z0-9-]+", url) and NEWS_LINK.search(words(url.removeprefix(NHL_NEWS))):
            if url not in self.urls:
                self.urls.append(url)


def news_article_urls(now, headers):
    # NHL's date labels use North American dates, which can differ from UTC.
    day = now.astimezone(ZoneInfo("America/New_York")).date()
    urls = [f"{NHL_NEWS}nhl-status-report-news-and-notes-{MONTHS[d.month-1]}-{d.day}-{d.year}"
            for d in (day - timedelta(days=i) for i in range(7))]
    try:
        with urllib.request.urlopen(urllib.request.Request(NHL_NEWS, headers=headers), timeout=12) as response:
            parser = NewsLinksParser()
            parser.feed(response.read().decode("utf-8"))
        urls.extend(parser.urls[:12])
    except (OSError, UnicodeError, ValueError):
        pass
    return list(dict.fromkeys(urls))


def evidence_time(evidence):
    times = []
    for key in ("published", "updated"):
        try:
            value = datetime.fromisoformat(evidence.get(key, "").replace("Z", "+00:00"))
            if value.tzinfo is not None:
                times.append(value)
        except (AttributeError, TypeError, ValueError):
            pass
    return max(times, default=datetime.min.replace(tzinfo=timezone.utc))


def named_subject(subject, names):
    # Only accept a complete subject composed of full player names and conjunctions.
    # This prevents attributing a teammate's injury to a player quoted in the article.
    subject = NEWS_ROLE.sub(" ", subject).split()
    subject = " ".join(subject)
    found = []
    while subject:
        name = next((name for name in sorted(names, key=len, reverse=True)
                     if subject == name or subject.startswith(name + " ")), None)
        if not name or len(names[name]) != 1:
            return []
        found.append(names[name][0])
        subject = subject[len(name):].strip()
    return found


def played_after_news(player, evidence, games):
    played = player.get("lastPlayed")
    if not played:
        return False
    if played > evidence["date"]:
        return True
    if played != evidence["date"]:
        return False
    # A same-day postgame injury is still valid; a subsequent actual appearance clears it.
    for game in games:
        if (game["date"] == played and game["state"] in ("FINAL", "OFF") and
                player["team"] in (game["away"], game["home"])):
            start = datetime.fromisoformat(game["start"].replace("Z", "+00:00"))
            if start > evidence_time(evidence):
                return True
    return False


def parse_news_injuries(article, url, players, games, now):
    evidence = {"source": url, "published": article.get("datePublished"),
                "updated": article.get("dateModified") or article.get("datePublished"), "kind": "news"}
    try:
        published = datetime.fromisoformat(evidence["published"].replace("Z", "+00:00"))
        if published.tzinfo is None or published > now or now-published >= timedelta(days=7):
            return {}
    except (AttributeError, TypeError, ValueError):
        return {}
    evidence["date"] = published.astimezone(ZoneInfo("America/New_York")).date().isoformat()
    teams = {}
    for game in games:
        for side in ("away", "home"):
            teams[game[side]] = {words(game[side+"Name"]), words(game[side+"Nick"])}
    sections = re.split(r"##\s*\*\*([^*\n]+)\*\*", article["articleBody"])
    groups = [(None, sections[0])] + list(zip(sections[1::2], sections[2::2]))
    injuries = {}
    for heading, body in groups:
        team = next((code for code, aliases in teams.items() if heading and words(heading) in aliases), None)
        if heading and not team:
            continue
        names = {}
        for player in players:
            if player.get("team") in teams and (not team or player["team"] == team):
                names.setdefault(words(player["name"]), []).append(player)
        for sentence in re.split(r"\.{2,}|…+|[.!?]\s+|\n+", body):
            normalized = words(re.sub(r"\([^)]*\)", "", sentence))
            # Exact explicit statements only; retrospective descriptions of injuries are insufficient.
            match = NEWS_OUT.search(normalized)
            uncertain = NEWS_UNCERTAIN.search(normalized)
            statement = match or uncertain
            if not statement:
                continue
            subject = named_subject(normalized[:statement.start()], names)
            if not subject:
                continue
            if not team:
                # Standalone articles must identify the player's current team in the headline or sentence.
                context = words(article.get("headline", "") + " " + sentence)
                if any(not any(re.search(r"\b"+re.escape(alias)+r"\b", context) for alias in teams[p["team"]]) for p in subject):
                    continue
            for player in subject:
                pid = str(player["id"])
                if played_after_news(player, evidence, games):
                    continue
                if pid not in injuries or match:
                    reason = "injured" if NEWS_INJURY.search(words(sentence + " " + url.removeprefix(NHL_NEWS))) else "explicit"
                    injuries[pid] = {**evidence, "team": player["team"], "state": "out" if match else "uncertain", "reason": reason}
    return injuries


def merge_news_injuries(recent_injuries, games, players, headers, previous, now):
    players_by_id = {str(p["id"]): p for p in players}
    candidates = {}
    # Keep a previously verified news report through temporary network/source failures.
    for pid, row in (previous or {}).items():
        player = players_by_id.get(pid)
        if (row.get("kind") == "news" and player and row.get("team") == player["team"] and
                row.get("date") and not played_after_news(player, row, games) and
                timedelta(0) <= now-evidence_time(row) < timedelta(days=7)):
            candidates[pid] = row
    urls = news_article_urls(now, headers)
    with ThreadPoolExecutor(max_workers=4) as pool:
        for url, article in zip(urls, pool.map(lambda url: preview_body(url, headers), urls)):
            if not article:
                continue
            for pid, row in parse_news_injuries(article, url, players, games, now).items():
                if pid not in candidates or evidence_time(row)>evidence_time(candidates[pid]):
                    candidates[pid] = row
    for pid, row in candidates.items():
        prior = recent_injuries.get(pid)
        if not prior or evidence_time(row)>evidence_time(prior):
            recent_injuries[pid] = row
    return recent_injuries


def forecast_availability(games, players, headers, previous=None):
    games = list(games)
    now = datetime.now(timezone.utc)
    upcoming = [g for g in games if g["state"] in ("FUT", "PRE") and g.get("id") and
                datetime.fromisoformat(g["start"].replace("Z", "+00:00")) > now]
    dates = set(sorted({g["date"] for g in upcoming})[:3])

    cutoff = (now.date() - timedelta(days=6)).isoformat()
    completed = sorted((g for g in games if g["state"] in ("FINAL", "OFF") and
                        g.get("id") and g["date"] >= cutoff), key=lambda g: g["start"], reverse=True)
    recent = []
    attempts = {}
    for game in completed:
        teams = (game["away"], game["home"])
        if any(attempts.get(team, 0) < 2 for team in teams):
            recent.append(game)
            for team in teams:
                attempts[team] = attempts.get(team, 0) + 1

    def report(game):
        url = preview_url(game)
        article = preview_body(url, headers)
        if not article:
            slug = url.removeprefix(NHL_NEWS)
            for nickname in (game["homeNick"], game["awayNick"]):
                club = words(nickname).replace(" ", "")
                url = f"https://www.nhl.com/{club}/news/{slug}"
                article = preview_body(url, headers)
                if article:
                    break
        if not article:
            return None
        projected = set()
        players_for_match = parse_availability(article["articleBody"], game, players, projected)
        if players_for_match is None:
            return None
        return str(game["id"]), {
            "source": url, "published": article.get("datePublished"),
            "updated": article.get("dateModified") or article.get("datePublished"),
            "players": players_for_match, "projected": sorted(projected.difference(players_for_match)),
        }

    future = [g for g in upcoming if g["date"] in dates]
    with ThreadPoolExecutor(max_workers=8) as pool:
        reports = dict(result for result in pool.map(report, future + recent) if result)

    recent_injuries = {}
    players_by_id = {str(player["id"]): player for player in players}
    handled = set()
    for game in recent:
        evidence = reports.get(str(game["id"]))
        if not evidence:
            continue
        for player_id in evidence["projected"]:
            last_played = players_by_id[player_id].get("lastPlayed")
            if last_played and last_played >= game["date"]:
                handled.add(player_id)
        for player_id, status in evidence["players"].items():
            if player_id in handled or status["reason"] != "injured":
                continue
            player = players_by_id[player_id]
            if player["team"] not in (game["away"], game["home"]):
                continue
            handled.add(player_id)
            recent_injuries[player_id] = {
                "date": game["date"], "team": player["team"], "source": evidence["source"],
                "published": evidence["published"], "updated": evidence["updated"],
                "state": status["state"],
            }
    recent_injuries = merge_news_injuries(recent_injuries, games, players, headers, previous, now)
    return {str(g["id"]): reports[str(g["id"])] for g in future if str(g["id"]) in reports}, recent_injuries
