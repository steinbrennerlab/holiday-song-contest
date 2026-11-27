"""Makes a Spotify playlist for each earlier contest, with the songs in ranked order.

The tracks come from that year's original Spotify playlist in the host's account, matched by
title, so they are the exact recordings that people heard. A song that isn't there is searched
for instead. The new playlists are not shown on the host's Spotify profile, but anyone with the
link can open them. The links go into the encrypted data of the "Previous years" page, so only
people who answer the question see them.

The playlist ids are saved in tools/past_playlists.local.json (not in git). Running the script
again refills the same playlists. Afterwards, run tools/build_past.py to put the links on the page.

Run from the project folder:  micromamba run -n myenv python tools/past_playlists.py
"""
import json
import os
import re
import sys
import unicodedata
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import build_past  # noqa: E402

SAVED = HERE / "past_playlists.local.json"
MUSIC_TOOLS = Path(os.environ.get("MUSIC_TOOLS_DIR", HERE.parent.parent / "ytmusic"))

# Each year's original playlist in the host's Spotify account.
SOURCES = {
    2025: "73XCRkM5BBXQQm8fsbVwWa",  # Shoreline xmas song share 2025
    2024: "1ijl4oxwYuV0uYTmOpbp9o",  # Point reyes xmas 2024 song share
}


def compact(text):
    """Lowercase letters and digits only, with accents and "(Live)" or "- Remastered" removed."""
    text = re.sub(r"\s*[(\[].*?[)\]]|\s+-\s+.*$", "", str(text))
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode() or text
    return re.sub(r"[^a-z0-9]", "", text.lower()) or text.lower()


def main():
    sys.path.insert(0, str(MUSIC_TOOLS))
    from music_tools.providers import get_provider
    from music_tools.providers.base import Track
    from music_tools.core.matching import match_track

    years = []
    form = build_past.ROOT / "Music Taste Allocation and Origin Form (Responses).xlsx"
    league = build_past.ROOT / "2024_results.txt"
    if form.exists():
        years.append(build_past.parse_form_2025(form))
    if league.exists():
        years.append(build_past.parse_music_league(league))

    sp = get_provider("spotify")
    sp.connect()
    saved = json.loads(SAVED.read_text(encoding="utf-8")) if SAVED.exists() else {}

    for y in years:
        year = y["year"]
        print(f"\n== {year} ==")
        source = {}
        if SOURCES.get(year):
            for t in sp.get_playlist_tracks(SOURCES[year]):
                source.setdefault(compact(t.title), t.id)
        uris = []
        for s in y["songs"]:
            uri = source.get(compact(s["title"]))
            how = "from the original playlist"
            if not uri:
                hit = match_track(sp, Track(artist=s["artist"], title=s["title"]))
                uri = hit.id if hit else ""
                how = f"search: {hit.display()}" if hit else "NOT FOUND"
            print(f"  {s['rank']:>2}. {s['title']} - {s['artist']}  ({how})")
            if uri:
                uris.append(uri)
        print(f"Matched {len(uris)} of {len(y['songs'])}.")

        title = f"Song contest {year}, ranked"
        description = f"The songs from the {year} family song contest, from first place to last."
        pid = saved.get(str(year))
        if pid:
            try:
                sp.sp.playlist_replace_items(pid, [])
                print(f"Refilling the existing playlist {pid}.")
            except Exception as e:  # deleted by hand
                print(f"The saved playlist {pid} can't be used ({e}); making a new one.")
                pid = None
        if not pid:
            pid = sp.create_playlist(title, description, private=True)
            print(f"Made the playlist {pid} (not shown on the profile).")
        sp.add_tracks(pid, uris)
        saved[str(year)] = pid
        print(f"https://open.spotify.com/playlist/{pid}")

    SAVED.write_text(json.dumps(saved, indent=1) + "\n", encoding="utf-8")
    print(f"\nSaved the playlist ids in {SAVED.name}. Now run tools/build_past.py.")


if __name__ == "__main__":
    main()
