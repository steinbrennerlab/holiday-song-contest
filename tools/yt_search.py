"""Search YouTube for the local preview (tools/dev-server.js), so that the preview shows real videos.

The real site searches with the YouTube Data API inside Apps Script. This script uses the public
YouTube Music search from ytmusicapi instead, which needs no login and no API key.

    python tools/yt_search.py "Wham Last Christmas"

It prints a JSON list of up to 5 results: [{"video": ..., "title": ..., "channel": ...}].
"""

import json
import sys

from ytmusicapi import YTMusic


def main():
    query = " ".join(sys.argv[1:]).strip()
    results = []
    if query:
        for item in YTMusic().search(query, filter="videos", limit=5)[:5]:
            if item.get("videoId"):
                artists = ", ".join(a.get("name", "") for a in item.get("artists") or [])
                results.append({"video": item["videoId"], "title": item.get("title", ""), "channel": artists})
    print(json.dumps(results))


if __name__ == "__main__":
    main()
