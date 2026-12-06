"""Makes the contest's Spotify playlist in the host's account, or refills it after swaps.

The script reads the list of songs from the contest backend. This is the same list that the site
shows, so it has no names. The script uses the music_tools package in ../ytmusic for the Spotify
login.

    micromamba run -n myenv python tools/playlists.py            # create or refill the Spotify playlist
    micromamba run -n myenv python tools/playlists.py --dry-run  # show the tracks, change nothing

Run it once when the contest reaches phase 2 (when the songs become visible), and again after
the swap phase. Later runs refill the same playlist, so the link stays the same.

The script saves the playlist link in the Sheet's Settings tab by itself, so that the site shows
it. For that, it needs the host_key from the Settings tab. Put it in tools/host.local.json as
{"host_key": "..."} (that file is never committed), or pass --host-key. Without the key, the
script prints the link for you to paste into the Settings tab.

Each song already carries the exact Spotify track id chosen on the site. If a song somehow has no
track id (for example, an unmatched migrated song), the script falls back to Spotify search and
prints a warning. You can also override any track in tools/spotify_overrides.json as
{"<song number or id>": "https://open.spotify.com/track/..."}.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATE_FILE = ROOT / "tools" / "playlists.local.json"
HOST_KEY_FILE = ROOT / "tools" / "host.local.json"
OVERRIDES_FILE = ROOT / "tools" / "spotify_overrides.json"
DEFAULT_MUSIC_TOOLS = ROOT.parent / "ytmusic"


def api_url_from_config() -> str:
    text = (ROOT / "docs" / "config.js").read_text(encoding="utf-8")
    m = re.search(r'API_URL\s*:\s*["\']([^"\']*)["\']', text)
    return m.group(1) if m else ""


def fetch_state(api: str) -> dict:
    sep = "&" if "?" in api else "?"
    req = urllib.request.Request(api + sep + "action=state", headers={"User-Agent": "song-contest-playlists"})
    with urllib.request.urlopen(req, timeout=60) as res:
        data = json.loads(res.read().decode("utf-8"))
    if not data.get("ok"):
        sys.exit(f"Backend error: {data.get('error')}")
    return data


def save_link(api: str, host_key: str, spotify_url: str) -> dict:
    """Sends the Spotify playlist link to the backend, which saves it in the Settings tab.

    Apps Script answers a POST with a redirect to the result, and urllib follows that redirect
    with a GET, which is what Apps Script expects.
    """
    body = {"action": "setPlaylists", "hostKey": host_key, "spotifyUrl": spotify_url}
    req = urllib.request.Request(api, data=json.dumps(body).encode("utf-8"), method="POST",
                                 headers={"Content-Type": "text/plain;charset=utf-8",
                                          "User-Agent": "song-contest-playlists"})
    with urllib.request.urlopen(req, timeout=60) as res:
        return json.loads(res.read().decode("utf-8"))


def load_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def spotify_id(link: str) -> str:
    """Track URI from a bare 22-char id, an open.spotify.com URL, or a spotify:track: URI."""
    s = str(link or "").strip()
    if re.fullmatch(r"[A-Za-z0-9]{22}", s):
        return f"spotify:track:{s}"
    m = re.search(r"track[/:]([A-Za-z0-9]{22})", s)
    return f"spotify:track:{m.group(1)}" if m else ""


def compact(text: str) -> str:
    """Lowercase letters and digits only, accents dropped: "Run–D.M.C." -> "rundmc"."""
    import unicodedata
    text = unicodedata.normalize("NFKD", str(text)).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]", "", text.lower())


def loose_match(provider, artist: str, title: str):
    """Fallback when music_tools' matcher misses only on punctuation (Run-DMC vs Run–D.M.C.)."""
    a, t = compact(artist), compact(re.sub(r"\s*[(\[].*?[)\]]", "", title))
    if not a or not t:
        return None
    for cand in provider.search_tracks(f"{artist} {title}", limit=10):
        ct = compact(re.sub(r"\s*[(\[].*?[)\]]|\s+-\s+.*$", "", cand.title))
        if (ct == t or ct.startswith(t) or t.startswith(ct)) and any(
                compact(x) and (a in compact(x) or compact(x) in a) for x in cand.artists):
            return cand
    return None


def import_music_tools(path: Path):
    if not (path / "music_tools").is_dir():
        sys.exit(f"music_tools not found in {path}. Pass --music-tools or set MUSIC_TOOLS_DIR.")
    sys.path.insert(0, str(path))
    from music_tools.providers import get_provider, search_url  # noqa: E402
    from music_tools.providers.base import Track  # noqa: E402
    from music_tools.core.matching import match_track  # noqa: E402
    return get_provider, search_url, Track, match_track


def spotify_playlist(get_provider, search_url, Track, match_track, songs, title, description, saved, dry_run):
    print("\n== Spotify ==")
    sp = None
    overrides = load_json(OVERRIDES_FILE)
    uris = []
    needs_search = any(
        not (overrides.get(str(s["n"])) or overrides.get(s["id"]) or spotify_id(s.get("track") or s.get("url")))
        for s in songs
    )
    if needs_search or not dry_run:
        sp = get_provider("spotify")
        sp.connect()

    for s in songs:
        forced = overrides.get(str(s["n"])) or overrides.get(s["id"])
        uri, found = "", ""
        if forced:
            uri, found = spotify_id(forced), "(override)"
        elif spotify_id(s.get("track") or s.get("url")):
            uri = spotify_id(s.get("track") or s.get("url"))
            found = f"{uri}  (saved on site)"
        else:
            hit = match_track(sp, Track(artist=s["artist"], title=s["title"]))
            if hit:
                uri, found = hit.id, hit.display() + "  (fallback search)"
            else:
                hit = loose_match(sp, s["artist"], s["title"])
                if hit:
                    uri, found = hit.id, hit.display() + "  (loose fallback: check it)"
        label = f"#{s['n']:>2} {s['artist']} - {s['title']}"
        if uri:
            uris.append(uri)
            print(f"  {label}\n      -> {found}")
        else:
            link = search_url("spotify", f"{s['artist']} {s['title']}")
            print(f"  {label}\n      -> NO MATCH  {link}")

    missing = len(songs) - len(uris)
    print(f"Matched {len(uris)} of {len(songs)}." + (" Add misses to tools/spotify_overrides.json and rerun." if missing else ""))
    if dry_run:
        return None
    pid = saved.get("spotify")
    if pid:
        try:
            sp.sp.playlist_replace_items(pid, [])
            print(f"Refilling existing playlist {pid}.")
        except Exception as e:
            print(f"Existing playlist {pid} not usable ({e}); making a new one.")
            pid = None
    if not pid:
        pid = sp.create_playlist(title, description, private=False)
        print(f"Created public playlist {pid}.")
    sp.add_tracks(pid, uris)
    saved["spotify"] = pid
    return f"https://open.spotify.com/playlist/{pid}"


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--api", help="Apps Script web app URL (default: from docs/config.js)")
    ap.add_argument("--music-tools", type=Path, default=Path(os.environ.get("MUSIC_TOOLS_DIR", DEFAULT_MUSIC_TOOLS)),
                    help="folder that contains music_tools/ (default: ../ytmusic)")
    ap.add_argument("--title", help="playlist name (default: the contest title)")
    ap.add_argument("--dry-run", action="store_true", help="show tracks, create nothing")
    ap.add_argument("--host-key", help="host_key from the Settings tab (default: from tools/host.local.json)")
    args = ap.parse_args()
    host_key = (args.host_key or os.environ.get("SONG_CONTEST_HOST_KEY")
                or load_json(HOST_KEY_FILE).get("host_key") or "").strip()

    api = args.api or api_url_from_config()
    if not api:
        sys.exit("No backend URL. Set API_URL in docs/config.js or pass --api.")
    state = fetch_state(api)
    songs = state.get("songs")
    if not songs:
        sys.exit(f"The contest is in phase {state['phase']}; songs are only listed in phases 2-4.")
    title = args.title or state["title"]
    description = "Song numbers match the contest site. No peeking at who picked what!"
    print(f"{title}: {len(songs)} songs (phase {state['phase']}).")

    get_provider, search_url, Track, match_track = import_music_tools(args.music_tools)
    all_saved = load_json(STATE_FILE)
    saved = all_saved.setdefault(api, {})

    spotify_url = spotify_playlist(get_provider, search_url, Track, match_track,
                                   songs, title, description, saved, args.dry_run)
    if not args.dry_run:
        STATE_FILE.write_text(json.dumps(all_saved, indent=2), encoding="utf-8")
    if not spotify_url:
        return
    if host_key:
        result = save_link(api, host_key, spotify_url)
        if result.get("ok"):
            print(f"\nSaved the Spotify playlist link in the Sheet's Settings tab. The site shows it now:\n  spotify_url  {spotify_url}")
            return
        print(f"\nThe backend did not save the link: {result.get('error')}")
    else:
        print(f"\nThere is no host key, so the script can't save the link in the Sheet. To save it "
              f"automatically next time, copy host_key from the Settings tab into "
              f"{HOST_KEY_FILE.relative_to(ROOT)} as {{\"host_key\": \"...\"}}.")
    print(f"Paste this into the Sheet's Settings tab:\n  spotify_url  {spotify_url}")


if __name__ == "__main__":
    main()
