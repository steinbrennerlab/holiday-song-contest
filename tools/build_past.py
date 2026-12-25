"""Builds docs/past.data.json, the encrypted data for the "Previous years" page.

The source files stay on the host's computer (they are not in git):
  - 2024_results.txt: the Music League results page, copied as text.
  - Music Taste Allocation and Origin Form (Responses).xlsx: the 2025 Google Form responses.

The page asks "What is Thea's birthday?" and uses the answer to decrypt the data in the browser.
The answer is never stored in git. The script reads it from --password, from the
PAST_PASSWORD environment variable, or from "past_password" in tools/host.local.json.

Run from the project folder:  micromamba run -n myenv python tools/build_past.py
"""
import argparse
import base64
import hashlib
import io
import json
import math
import os
import re
import sys
from collections import defaultdict
from pathlib import Path

import openpyxl
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "past.data.json"
HOST_FILE = ROOT / "tools" / "host.local.json"
PHOTOS_DIR = ROOT / "tools" / "past_photos"
PHOTO_MAX_PX = 1400
ITERATIONS = 600_000  # PBKDF2 rounds; docs/past.js reads the number from the data file

# The same person can appear under different names in different years. Map each name to the
# name that the page shows.
ALIASES = {
    "Adam S": "Adam",
    "Sharon Zeng": "Sharon",
    "jdrabbit": "John",
    "jcradiojc": "Jai",
    "lion-monkey": "Sophia",
}
# Names that mean someone else in one year only, for example {2024: {"Alex": "Alex B"}}.
YEAR_ALIASES = {}

# The 2025 form recorded only song titles. The artists come from that year's Spotify playlist,
# "Shoreline xmas song share 2025", which has the same songs in the same order.
ARTISTS_2025 = {
    "Holdup": "Ethan Tasch",
    "No Está": "Carlos Di Sarli, Alberto Podestá",
    "Help Me": "Joni Mitchell",
    "Mundi": "Chuwi, Mobu",
    "LEFT RIGHT": "XG",
    "Man I Need": "Olivia Dean",
    "All Along the Watchtower": "Jimi Hendrix",
    "Cow Song": "Meredith Monk, Collin Walcott",
    "Used To Be A Cop (Live)": "Drive-By Truckers",
    "你快樂所以我快樂": "Faye Wong",
    "Dreaming": "Smallpools",
    "Spring Rain": "Ēriks Ešenvalds, The Pacific Lutheran Choir of the West",
    "Dear Bill": "Operation Mincemeat",
    "No One Will Ever Love You": "The Magnetic Fields",
    "Merry Christmas Mr. Lawrence": "Ryuichi Sakamoto",
    "I Should Live in Salt": "The National",
    "Saturday Nights": "Khalid",
    "NUEVAYoL": "Bad Bunny",
    "I'm in Love": "S.G. Goodman",
    "APT.": "ROSÉ, Bruno Mars",
    "Nắng Thủy Tinh": "Khánh Ly",
    "Dream 1 (before the wind blows it all away) - Pt. 3": "Max Richter",
    "東風": "Yellow Magic Orchestra",
    "Don't Dream It's Over": "Crowded House",
}


def namer(year):
    """Returns a function that maps a raw name to the name shown for that year."""
    extra = YEAR_ALIASES.get(year, {})

    def person(name):
        name = str(name or "").strip()
        return extra.get(name) or ALIASES.get(name, name)
    return person


# ---- The password ------------------------------------------------------------------------------

MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]


def normalize_date(text):
    """Turns a typed date into YYYY-MM-DD, or None. docs/past.js has the same rules.

    Accepts "Jan 5 2020", "January 5th, 2020", "5 Jan 2020", "1/5/2020", "1-5-20" and
    "2020-01-05". A date with only numbers is read as month/day/year unless it starts with the year.
    """
    s = re.sub(r"(\d+)(st|nd|rd|th)\b", r"\1", str(text or "").lower())
    month = None
    for word in re.findall(r"[a-z]+", s):
        if len(word) >= 3 and word[:3] in MONTHS:
            month = MONTHS.index(word[:3]) + 1
            break
    nums = re.findall(r"\d+", s)
    if month:
        if len(nums) != 2:
            return None
        day, year = (nums[1], nums[0]) if len(nums[0]) == 4 else (nums[0], nums[1])
    else:
        if len(nums) != 3:
            return None
        if len(nums[0]) == 4:
            year, month, day = nums
        else:
            month, day, year = nums
    y, m, d = int(year), int(month), int(day)
    if y < 100:
        y += 2000
    if not (1 <= m <= 12 and 1 <= d <= 31 and 1900 <= y <= 2100):
        return None
    return f"{y:04d}-{m:02d}-{d:02d}"


def password_from(args):
    pw = args.password or os.environ.get("PAST_PASSWORD")
    if not pw and HOST_FILE.exists():
        pw = json.loads(HOST_FILE.read_text(encoding="utf-8")).get("past_password")
    if not pw:
        sys.exit('No password. Add "past_password" to tools/host.local.json, or pass --password.')
    norm = normalize_date(pw)
    if not norm:
        sys.exit(f'The password "{pw}" is not a date that the page can read.')
    return norm


def encrypt(data, password):
    salt, iv = os.urandom(16), os.urandom(12)
    key = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS, 32)
    plain = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")

    def b64(b):
        return base64.b64encode(b).decode("ascii")
    return {
        "v": 1, "kdf": "PBKDF2-SHA256", "iterations": ITERATIONS, "cipher": "AES-256-GCM",
        "salt": b64(salt), "iv": b64(iv), "data": b64(AESGCM(key).encrypt(iv, plain, None)),
    }


# ---- Shared helpers ----------------------------------------------------------------------------

def rank_by(items, key):
    """Gives each item a rank; ties share a rank."""
    for it in items:
        it["rank"] = 1 + sum(1 for o in items if key(o) > key(it))


def divisiveness_of(votes):
    """Population standard deviation of points from eligible voters, rounded to 2 decimals."""
    if not votes:
        return 0.0
    mean = sum(votes) / len(votes)
    variance = sum((x - mean) ** 2 for x in votes) / len(votes)
    return round(math.sqrt(variance), 2)


def divisive_ranking(songs):
    ranked = [
        {
            "title": s["title"], "artist": s["artist"], "submitter": s["submitter"],
            "points": s["points"], "voters": s["voters"],
            "divisiveness": s["divisiveness"], "votes": s["votes"],
        }
        for s in songs if s["divisiveness"] > 0
    ]
    ranked.sort(key=lambda s: (-s["divisiveness"], -s["points"], s["title"].lower()))
    rank_by(ranked, lambda s: s["divisiveness"])
    return ranked


def player_totals(songs):
    by = defaultdict(lambda: {"points": 0, "songs": []})
    for s in songs:
        p = by[s["submitter"]]
        p["points"] += s["points"]
        p["songs"].append({"title": s["title"], "points": s["points"]})
    players = [{"name": n, **v} for n, v in by.items()]
    for p in players:
        p["songs"].sort(key=lambda x: -x["points"])
    players.sort(key=lambda p: (-p["points"], p["name"].lower()))
    rank_by(players, lambda p: p["points"])
    return players


def supporters_of(votes, submitter):
    """The (voter, points) pairs that gave a song points, highest first. "own" marks the submitter's own vote."""
    given = sorted((v for v in votes if v[1] > 0), key=lambda v: (-v[1], v[0].lower()))
    return [{"name": n, "points": p, **({"own": True} if n == submitter else {})} for n, p in given]


# ---- 2024: Music League ----------------------------------------------------------------------

def parse_music_league(path):
    person = namer(2024)
    lines = [ln.strip() for ln in path.read_text(encoding="utf-8").splitlines()]
    lines = [ln for ln in lines if ln]
    starts = [i for i, ln in enumerate(lines) if ln == "Album art"]
    all_voters = set()
    raw_songs = []
    for n, start in enumerate(starts):
        block = lines[start + 1:(starts[n + 1] if n + 1 < len(starts) else len(lines))]
        # title, artist, album, "from Spotify", points, "N voters", rank, "User avatar", submitter, then votes
        title, artist = block[0], block[1]
        assert block[3] == "from Spotify", block[:5]
        points = int(block[4])
        assert re.fullmatch(r"\d+ voters?", block[5]), block[5]
        assert block[7] == "User avatar", block[7]
        submitter = person(block[8])
        votes = []
        rest = block[9:]
        i = 0
        while i < len(rest):
            assert rest[i] == "User avatar", rest[i:i + 3]
            voter = person(rest[i + 1])
            i += 2
            # A vote is the voter's name and points, sometimes with a comment between them.
            # A name followed only by a comment is the submitter's own comment, with no points.
            while i < len(rest) and rest[i] != "User avatar" and not rest[i].isdigit():
                i += 1
            if i < len(rest) and rest[i].isdigit():
                votes.append({"voter": voter, "points": int(rest[i])})
                all_voters.add(voter)
                i += 1
        assert sum(v["points"] for v in votes) == points, (title, votes, points)
        raw_songs.append((title, artist, submitter, points, votes))

    songs = []
    for title, artist, submitter, points, votes in raw_songs:
        other_votes = [v["points"] for v in votes if v["voter"] != submitter]
        eligible = len(all_voters) - (1 if submitter in all_voters else 0)
        vote_vec = sorted(other_votes + [0] * max(0, eligible - len(other_votes)), reverse=True)
        songs.append({
            "title": title, "artist": artist, "submitter": submitter,
            "points": points, "voters": len(votes),
            "supporters": supporters_of([(v["voter"], v["points"]) for v in votes], submitter),
            "divisiveness": divisiveness_of(vote_vec), "votes": vote_vec,
        })
    songs.sort(key=lambda s: -s["points"])
    rank_by(songs, lambda s: s["points"])
    return {
        "year": 2024,
        "title": "Songs for Xmas",
        "how": "Played on Music League. Each player gave out points to the other players' songs.",
        "songs": songs,
        "players": player_totals(songs),
        "divisive": divisive_ranking(songs),
    }


# ---- 2025: Google Form -----------------------------------------------------------------------

# The form didn't require a name, and two people left it blank. The answer-key table in the
# spreadsheet lists the voters in the same order as the responses, which gives the missing names.
FORM_ORDER_2025 = ["Adam", "Jai", "John", "Jeannette", "Justine", "Sharon", "Tyler", "Sophia"]


def parse_form_2025(path):
    person = namer(2025)
    wb = openpyxl.load_workbook(path, data_only=True)
    rows = list(wb.worksheets[0].iter_rows(values_only=True))
    titles = [str(t) for t in rows[1][2:26]]
    key_row = next(r for r in rows[10:] if r[0] is None and r[27])  # who really picked each song
    pickers = [person(k) for k in key_row[27:51]]
    ballots = rows[2:2 + len(FORM_ORDER_2025)]
    for name, b in zip(FORM_ORDER_2025, ballots):
        if b[1]:
            assert person(b[1]) == name, (b[1], name)
    missing = [t for t in titles if t not in ARTISTS_2025]
    assert not missing, f"no artist for {missing}"

    songs = []
    for j, title in enumerate(titles):
        pts = voters = right = guessers = 0
        right_by = []
        guesses = []
        named_votes = []
        other_votes = []
        for name, b in zip(FORM_ORDER_2025, ballots):
            p = int(b[2 + j] or 0)
            named_votes.append((name, p))
            if name != pickers[j]:
                other_votes.append(p)
            if p:
                pts += p
                voters += 1
            g = person(b[27 + j])
            if g and name != pickers[j]:
                guessers += 1
                guesses.append({"by": name, "guess": g})
                if g == pickers[j]:
                    right += 1
                    right_by.append(name)
        vote_vec = sorted(other_votes, reverse=True)
        songs.append({
            "title": title, "artist": ARTISTS_2025[title], "submitter": pickers[j],
            "points": pts, "voters": voters,
            "supporters": supporters_of(named_votes, pickers[j]),
            "divisiveness": divisiveness_of(vote_vec), "votes": vote_vec,
            "guessers": guessers, "guessedRight": right, "guessedRightBy": sorted(right_by),
            "guesses": guesses,
        })
    songs.sort(key=lambda s: -s["points"])
    rank_by(songs, lambda s: s["points"])

    # Guessing scores count only the other players' songs, the same rule as the current site.
    guessing = []
    for name, b in zip(FORM_ORDER_2025, ballots):
        made = right = possible = 0
        for j in range(len(titles)):
            if pickers[j] == name:
                continue
            possible += 1
            g = person(b[27 + j])
            if g:
                made += 1
                right += g == pickers[j]
        guessing.append({"name": name, "right": right, "made": made, "possible": possible})
    guessing.sort(key=lambda g: (-g["right"], g["name"].lower()))
    rank_by(guessing, lambda g: g["right"])

    return {
        "year": 2025,
        "title": "Music Taste Allocation and Origin",
        "how": "Played with a Google Form. Each player had 24 points, with at most 5 for one song, "
               "and guessed who picked each song.",
        "songs": songs,
        "players": player_totals(songs),
        "divisive": divisive_ranking(songs),
        "guessing": guessing,
        "notes": [
            "The form recorded song titles only. The artists come from that year's Spotify playlist.",
            "One ballot gave out 25 points, including 5 points to the voter's own song. "
            "The totals here keep those points, as they were counted at the time.",
            "The guessing scores count only the other players' songs.",
        ],
    }


def load_photo(year):
    """Loads tools/past_photos/<year>.(jpg|jpeg|png), strips EXIF, resizes, and returns a data URL."""
    for ext in (".jpg", ".jpeg", ".png"):
        path = PHOTOS_DIR / f"{year}{ext}"
        if path.exists():
            with Image.open(path) as img:
                img = ImageOps.exif_transpose(img).convert("RGB")
                img.thumbnail((PHOTO_MAX_PX, PHOTO_MAX_PX), Image.LANCZOS)
                buf = io.BytesIO()
                img.save(buf, format="JPEG", quality=82, optimize=True)
            b64 = base64.b64encode(buf.getvalue()).decode("ascii")
            return f"data:image/jpeg;base64,{b64}", len(buf.getvalue())
    return None, 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--password", help="the answer to the question on the page (normally read from host.local.json)")
    args = ap.parse_args()
    password = password_from(args)

    years = []
    form = ROOT / "Music Taste Allocation and Origin Form (Responses).xlsx"
    league = ROOT / "2024_results.txt"
    if form.exists():
        years.append(parse_form_2025(form))
    if league.exists():
        years.append(parse_music_league(league))
    if not years:
        sys.exit("No source files found.")
    years.sort(key=lambda y: -y["year"])
    # The ranked Spotify playlists from tools/past_playlists.py, if it has been run.
    playlists = ROOT / "tools" / "past_playlists.local.json"
    saved = json.loads(playlists.read_text(encoding="utf-8")) if playlists.exists() else {}
    photo_kb = {}
    for y in years:
        if saved.get(str(y["year"])):
            y["spotifyUrl"] = "https://open.spotify.com/playlist/" + saved[str(y["year"])]
        photo_url, size = load_photo(y["year"])
        if photo_url:
            y["photo"] = photo_url
            photo_kb[y["year"]] = size / 1024
    OUT.write_text(json.dumps(encrypt({"years": years}, password)) + "\n", encoding="utf-8")
    for y in years:
        top = y["players"][0]
        div = y["divisive"][0] if y.get("divisive") else None
        div_str = f'; most divisive "{div["title"]}" ({div["divisiveness"]:.2f})' if div else ""
        ph_str = f'; photo {photo_kb[y["year"]]:.0f} KB' if y["year"] in photo_kb else ""
        names = sorted(p["name"] for p in y["players"])
        print(f'{y["year"]}: {len(y["songs"])} songs; top song "{y["songs"][0]["title"]}"; '
              f'top player {top["name"]} ({top["points"]}){div_str}{ph_str}; '
              f'players: {", ".join(names)}; playlist: {y.get("spotifyUrl", "none")}')
    print(f"Wrote {OUT.relative_to(ROOT)} (encrypted, {OUT.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
