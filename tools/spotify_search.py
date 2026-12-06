"""Search Spotify for the local preview (tools/dev-server.js), so the preview shows real tracks.

Reads SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET (or SPOTIPY_CLIENT_ID / SPOTIPY_CLIENT_SECRET)
from the environment or from ../ytmusic/.env, using only the Python standard library.

    python tools/spotify_search.py search "Wham Last Christmas"
    python tools/spotify_search.py track 2FRnf9qhLbvw8fu4IBXx78
"""

import base64
import json
import os
import sys
import urllib.parse
import urllib.request
from pathlib import Path


def load_creds():
    cid = os.environ.get("SPOTIFY_CLIENT_ID") or os.environ.get("SPOTIPY_CLIENT_ID") or ""
    sec = os.environ.get("SPOTIFY_CLIENT_SECRET") or os.environ.get("SPOTIPY_CLIENT_SECRET") or ""
    if cid and sec:
        return cid.strip(), sec.strip()
    root = Path(__file__).resolve().parent.parent
    for env_path in (root / ".env", root.parent / "ytmusic" / ".env"):
        if not env_path.is_file():
            continue
        vals = {}
        for line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            vals[k.strip()] = v.strip().strip('"').strip("'")
        cid = vals.get("SPOTIFY_CLIENT_ID") or vals.get("SPOTIPY_CLIENT_ID") or cid
        sec = vals.get("SPOTIFY_CLIENT_SECRET") or vals.get("SPOTIPY_CLIENT_SECRET") or sec
        if cid and sec:
            return cid, sec
    raise RuntimeError("Missing Spotify credentials in env or ../ytmusic/.env")


def get_token(cid, sec):
    auth = base64.b64encode(f"{cid}:{sec}".encode("utf-8")).decode("ascii")
    data = urllib.parse.urlencode({"grant_type": "client_credentials"}).encode("utf-8")
    req = urllib.request.Request(
        "https://accounts.spotify.com/api/token",
        data=data,
        headers={"Authorization": f"Basic {auth}", "Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as res:
        return json.loads(res.read().decode("utf-8"))["access_token"]


def fmt(item):
    if not item or not item.get("id"):
        return None
    imgs = (item.get("album") or {}).get("images") or []
    image = ""
    for im in imgs:
        if im.get("url") and im.get("width") and 150 <= im["width"] <= 350:
            image = im["url"]
            break
    if not image and imgs:
        image = imgs[1 if len(imgs) > 1 else 0].get("url", "")
    return {
        "track": item["id"],
        "title": item.get("name", ""),
        "artist": ", ".join(a.get("name", "") for a in (item.get("artists") or []) if a.get("name")),
        "album": (item.get("album") or {}).get("name", ""),
        "image": image,
    }


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "search"
    arg = " ".join(sys.argv[2:]).strip()
    cid, sec = load_creds()
    token = get_token(cid, sec)
    headers = {"Authorization": f"Bearer {token}"}

    if mode == "track":
        url = f"https://api.spotify.com/v1/tracks/{urllib.parse.quote(arg)}"
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=15) as res:
            print(json.dumps(fmt(json.loads(res.read().decode("utf-8")))))
        return

    url = f"https://api.spotify.com/v1/search?q={urllib.parse.quote(arg)}&type=track&limit=5"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=15) as res:
        items = (json.loads(res.read().decode("utf-8")).get("tracks") or {}).get("items") or []
    print(json.dumps([x for x in (fmt(it) for it in items) if x]))


if __name__ == "__main__":
    main()
