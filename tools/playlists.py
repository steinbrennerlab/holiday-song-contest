"""Makes the contest's Spotify and YouTube Music playlists in the host's accounts, or fills them again.

The script reads the list of songs from the contest backend. This is the same list that the site
shows, so it has no names. The script uses the music_tools package in ../ytmusic for the logins
and for finding the songs on Spotify.

    micromamba run -n myenv python tools/playlists.py            # both services
    micromamba run -n myenv python tools/playlists.py --dry-run  # show the Spotify matches, change nothing
    micromamba run -n myenv python tools/playlists.py --only spotify

Run it once when the contest reaches phase 2 (when the songs become visible), and again after
the swap phase. Later runs fill the same playlists again, so the links stay the same.

The script saves the playlist links in the Sheet's Settings tab by itself, so that the site shows
them. For that, it needs the host_key from the Settings tab. Put it in tools/host.local.json as
{"host_key": "..."} (that file is never committed), or pass --host-key. Without the key, the
script prints the links for you to paste into the Settings tab.

YouTube Music gets the exact videos from the contest. Spotify gets the best search match for each
title and artist, and the script lists the songs that it could not find, with a search link. To
fix one, put the right track in tools/spotify_overrides.json as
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


def save_links(api: str, host_key: str, links: dict) -> dict:
    """Sends the playlist links to the backend, which saves them in the Settings tab.

    Apps Script answers a POST with a redirect to the result, and urllib follows that redirect
    with a GET, which is what Apps Script expects.
    """
    body = {"action": "setPlaylists", "hostKey": host_key}
    if links.get("spotify_url"):
        body["spotifyUrl"] = links["spotify_url"]
    if links.get("youtube_playlist_url"):
        body["youtubePlaylistUrl"] = links["youtube_playlist_url"]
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
    """Track id from an open.spotify.com URL or spotify:track: URI."""
    m = re.search(r"track[/:]([A-Za-z0-9]{22})", link)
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


def ytmusic_playlist(get_provider, songs, title, description, saved, dry_run):
    print("\n== YouTube Music ==")
    videos = [s["video"] for s in songs]
    if dry_run:
        print(f"Would add {len(videos)} videos in site order.")
        return None
    yt = get_provider("ytmusic", cached=False)
    yt.connect()
    pid = saved.get("ytmusic")
    if pid:
        try:
            existing = yt.get_playlist_tracks(pid)
            if existing:
                yt.remove_tracks(pid, existing)
            print(f"Refilling existing playlist {pid} (removed {len(existing)} tracks).")
        except Exception as e:  # deleted by hand, or headers changed accounts
            print(f"Existing playlist {pid} not usable ({e}); making a new one.")
            pid = None
    if not pid:
        # Unlisted: anyone with the link can play it, it just isn't searchable.
        pid = yt.yt.create_playlist(title=title, description=description, privacy_status="UNLISTED")
        print(f"Created unlisted playlist {pid}.")
    added, skipped = yt.add_tracks(pid, videos, on_skip=lambda i: print(f"  skipped #{i} (YouTube refused it)"))
    print(f"Added {added} of {len(videos)}" + (f", {skipped} skipped" if skipped else "") + ".")
    saved["ytmusic"] = pid
    return f"https://music.youtube.com/playlist?list={pid}"


def spotify_playlist(get_provider, search_url, Track, match_track, songs, title, description, saved, dry_run):
    print("\n== Spotify ==")
    sp = get_provider("spotify")
    sp.connect()
    overrides = load_json(OVERRIDES_FILE)
    uris = []
    for s in songs:
        forced = overrides.get(str(s["n"])) or overrides.get(s["id"])
        uri, found = "", ""
        if forced:
            uri, found = spotify_id(forced), "(override)"
        else:
            hit = match_track(sp, Track(artist=s["artist"], title=s["title"]))
            if hit:
                uri, found = hit.id, hit.display()
            else:
                hit = loose_match(sp, s["artist"], s["title"])
                if hit:
                    uri, found = hit.id, hit.display() + "   (loose match: check it)"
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
    ap.add_argument("--only", choices=["spotify", "ytmusic"], help="build just one service")
    ap.add_argument("--title", help="playlist name (default: the contest title)")
    ap.add_argument("--dry-run", action="store_true", help="show matches, create nothing")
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
    links = {}

    if args.only in (None, "spotify"):
        links["spotify_url"] = spotify_playlist(get_provider, search_url, Track, match_track,
                                                        songs, title, description, saved, args.dry_run)
    if args.only in (None, "ytmusic"):
        links["youtube_playlist_url"] = ytmusic_playlist(get_provider, songs, title, description, saved, args.dry_run)

    if not args.dry_run:
        STATE_FILE.write_text(json.dumps(all_saved, indent=2), encoding="utf-8")
    made = {k: v for k, v in links.items() if v}
    if not made:
        return
    if host_key:
        result = save_links(api, host_key, made)
        if result.get("ok"):
            print("\nSaved the playlist links in the Sheet's Settings tab. The site shows them now:")
            for k, v in made.items():
                print(f"  {k:<22} {v}")
            return
        print(f"\nThe backend did not save the links: {result.get('error')}")
    else:
        print(f"\nThere is no host key, so the script can't save the links in the Sheet. To save them "
              f"automatically next time, copy host_key from the Settings tab into "
              f"{HOST_KEY_FILE.relative_to(ROOT)} as {{\"host_key\": \"...\"}}.")
    print("Paste these into the Sheet's Settings tab:")
    for k, v in made.items():
        print(f"  {k:<22} {v}")


if __name__ == "__main__":
    main()
