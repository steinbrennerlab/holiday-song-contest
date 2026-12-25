# 2026 Song Contest

**The live site: https://steinbrennerlab.org/holiday-song-contest/**

This is a small website for a song contest among family and friends. Each player submits two
songs, which can be any songs at all, not only holiday songs. Then everyone says which songs they already know, players can swap a song that
too many people knew, everyone listens, gives out points and guesses who picked each song, and
the reveal shows who picked which song. The site has no notes or comments, because the group
talks about the songs together at the live reveal.

- **Website:** a static site on GitHub Pages, in the `docs/` folder (plain HTML, CSS and
  JavaScript, with no build step).
- **Data:** a Google Sheet. A Google Apps Script web app (`apps-script/Code.gs`) reads and
  writes the Sheet for the site.
- **Finding songs:** players type the title and artist of each song. The backend searches
  Spotify for the track, and the player can check it, cycle to another match, or paste a Spotify
  link.
- **Playlists:** `tools/playlists.py` creates and refills a public Spotify playlist in the host's
  account using the exact Spotify tracks that players selected, and saves the link for the site.
- **Moving to the next phase:** the host changes one cell in the Sheet (`Settings` → `phase`).
  This doesn't need any change to the code.

## The five phases

| # | Phase | What players see | What players do |
|---|---|---|---|
| 1 | Submit | A form with two song slots, and the names of the players who have submitted | Enter a nickname that nobody else uses, and the title and artist of each song, and check the Spotify track that the site found. They can send fewer songs and add the rest later |
| 2 | Songs we know | The songs in a shuffled order (with no names), a link to play them all, and the list of players | Enter their name and tick every song that they already know |
| 3 | Swap | How many players knew each song | If they want to, swap any of their songs for a different one |
| 4 | Listen & vote | The final list of songs, including any swaps, and a link to play them all | Enter their name, give out points (25 in total, and at most 5 to one song), and guess who picked each song. The guesses are optional |
| 5 | Reveal | The winning song, song rankings, each player's total points, the most divisive songs, the best guessers, and every song's points, submitter, familiarity, and everyone's guesses of who picked it, right or wrong | Download the results as a CSV file |

In phases 2 and 4, only players who submitted songs can take part. A name that has no songs
gets an error message.

### Keeping the host from seeing who picked which song

The host also plays, so the site tries to keep the host from finding out by accident.

- The Sheet stores submitter names and ballots in base64 (`b64:...`), so a quick look at the
  Sheet shows nothing readable. Anyone who tries can decode base64, so this only prevents
  accidents.
- The backend doesn't send any submitter names to the site before phase 5, so the names can't
  be found in the browser.
- The songs appear in a shuffled order instead of the order in which they were submitted. The
  order is the same for everyone and is set by `shuffle_seed`. The list of players is sorted
  alphabetically.
- **A player's name works as their key.** The site uses it to find their songs when they want
  to change or swap them, and to stop them from ticking or voting for their own songs. Names
  match when they differ only in capital letters, spaces or punctuation ("Beth Ann" matches
  "beth-ann"). There is no password, so a player who typed someone else's name would see that
  person's songs. The contest relies on players not doing that.

## Setup (about 10 minutes)

### 1. Make the Sheet and the backend

1. Create a new Google Sheet, for example *2026 Song Contest*.
2. Choose **Extensions → Apps Script**. Delete the starter code, paste in all of
   `apps-script/Code.gs`, and save. (If `appsscript.json` is visible via **Project Settings →
   Show "appsscript.json" manifest file in editor**, paste `apps-script/appsscript.json` too.)
3. Turn on Spotify search. In the Apps Script editor, open **Project Settings** (gear icon) →
   **Script Properties → Add script property**, and add:
   - `SPOTIFY_CLIENT_ID`
   - `SPOTIFY_CLIENT_SECRET`
   (Use the credentials from your Spotify Developer app — the same ones in `../ytmusic/.env`. The
   Spotify app owner account must have Spotify Premium. The script caches the OAuth token for ~50
   minutes and each search for 6 hours.)
4. Choose **Deploy → New deployment**. Click the gear icon and choose **Web app**. Set
   *Execute as* to **Me** and *Who has access* to **Anyone**, and click **Deploy**. Google asks
   you to authorize the script. Choose your account, then *Advanced → Go to (project) (unsafe)*
   → *Allow*. (Google calls it "unsafe" only because Google hasn't reviewed a script that you
   wrote yourself.) Copy the **Web app URL**, which ends in `/exec`.

5. Give the script permission to connect to Spotify. Choose **`checkSpotify`** in the function
   menu at the top of the editor and click **Run**, then allow permissions as in step 4. Check the
   Execution log for `"The Spotify search works."` (You can also run **`setup`** at any time — it
   only creates missing tabs and settings.)

If your Google account is in Google's Advanced Protection Program, Google blocks this
authorization. In that case, do these steps from a different Google account, and share the
Sheet with your main account.

Open the web app URL in a browser. You should see text that starts with `{"ok":true,"phase":1`.
The Sheet now has `Settings`, `Songs`, `Checks` and `Votes` tabs, because the script creates
them on the first request.

### 2. Connect the site to the backend

Paste the web app URL into `docs/config.js`:

```js
window.CONTEST_CONFIG = {
  API_URL: "https://script.google.com/macros/s/AKfy.../exec",
};
```

### 3. Publish the site on GitHub Pages

```bash
gh repo create steinbrennerlab/holiday-song-contest --public --source . --push
```

Then, on GitHub, open **Settings → Pages → Build and deployment**. Choose *Deploy from a
branch*, choose the branch `main` and the folder **`/docs`**, and click Save. After a minute or
two, the site is at **https://steinbrennerlab.org/holiday-song-contest/**. (The steinbrennerlab
organization has its own domain, so GitHub publishes there, and the github.io address redirects
to it.) Share that link with the players.

The web app URL is then visible in the public repository. That is fine, because the URL only
allows the same actions that the site allows.

### 4. Check the settings

The `Settings` tab in the Sheet has these settings:

| Setting | Default | What it does |
|---|---|---|
| `phase` | `1` | The current phase: a number from 1 to 5, or `submit`, `familiarity`, `swap`, `vote` or `reveal` |
| `reveal_step` | `0` | During phase 5: `0` = voting closed (waiting), `1` = best guessers, `2` = most divisive, `3` = player totals, `4` (or `yes`) = full reveal |
| `contest_title` | 2026 Song Contest | The title at the top of the page, which is also the name of the playlists |
| `notice` | (blank) | An optional line under the title, for example "Submissions close Sunday Dec 14" |
| `songs_per_person` | 2 | How many songs each player submits (from 1 to 10) |
| `points_budget` | 25 | How many points each voter can give out |
| `max_per_song` | 5 | The most points that one voter can give to one song |
| `spotify_url` | (blank) | The link to the Spotify playlist (see "Spotify playlist" below) |
| `shuffle_seed` | random | Sets the shuffled order of the songs. Change it to shuffle the songs again for everyone |
| `host_key` | random | A secret that `tools/playlists.py` uses to save the playlist link in this tab. Don't share it |

A change takes effect the next time that someone loads the page. If someone already has the
page open, the page checks for a new phase when they come back to the tab.

## Running the contest

1. **Phase 1.** Share the site. Each player enters their songs under their name, all at once or
   a few at a time. Until you start phase 2, players can add, change or remove songs, and fix
   the spelling of their name, under *Change your 2 songs*. The page lists the players who have
   submitted, and it shows "1 of 2" next to a player who hasn't entered all of their songs.
2. **Phase 2.** Set `phase` to `2`. Then make the playlists (see the next section). Each player
   ticks the songs that they already know. Until the Spotify playlist exists, the page shows
   "Spotify playlist coming soon".
3. **Phase 3.** Set `phase` to `3`. Everyone sees how many players knew each song. Swapping is
   optional. A player enters their name at the top of the page, and the page highlights their
   songs in the list, with a swap button on each one (and a way to go back to the original
   song). When the swaps are done, run `tools/playlists.py` again.
4. **Phase 4.** Set `phase` to `4`. Players give out their points, and they can guess who picked
   each song. If a player votes again, the new votes and guesses replace the old ones.
5. **Phase 5.** Set `phase` to `5` to close voting (everyone sees a "Waiting for the live reveal"
   screen until you unlock awards). During the live reveal, step `reveal_step` from `1` (Best
   guessers) → `2` (Most divisive) → `3` (Player totals) → `4` (Full reveal & winning song), or
   set `reveal_step` straight to `4` / `yes` to reveal everything at once. After the podium, a heat
   map shows who liked whose songs. On the podium, tied
   songs share a place and are revealed together, so a tie can put more than five songs on it. Use **Download CSV** on
   the page to keep a copy.

Each player chooses a nickname that nobody else uses, such as "David S" when there are two
Davids. Ask everyone to use the same nickname in every round, because the site uses it to
connect a player's songs, their list of known songs and their votes. Capital letters, spaces
and punctuation don't matter. If someone types a nickname that is already taken, the submit
form warns them right away, and the backend refuses a second set of songs under it. Each device
remembers the nickname.

### Spotify playlist

`tools/playlists.py` uses the `music_tools` package in the `../ytmusic` folder and its Spotify
login (`.env`). The script reads the list of songs from the backend. The backend only sends that
list in phases 2 to 4, and the list never includes names.

```bash
micromamba run -n myenv python tools/playlists.py --dry-run   # show the tracks without changing anything
micromamba run -n myenv python tools/playlists.py             # create the Spotify playlist, or refill it
```

- **Exact tracks:** each song already carries the exact Spotify track ID chosen on the site, so
  the playlist matches what players picked. To override any track manually, add it to
  `tools/spotify_overrides.json` keyed by the song's number (or ID) on the site and run the script
  again:

  ```json
  { "4": "https://open.spotify.com/track/...", "7": "https://open.spotify.com/track/..." }
  ```

- The script saves the playlist link in the Settings tab by itself, so that the site shows it.
  For that, it needs the `host_key` from the Settings tab. Copy it once into
  `tools/host.local.json`, which git never commits:

  ```json
  { "host_key": "ABCD..." }
  ```

  Without the key, the script prints the link, and you paste it into `spotify_url` yourself.
- The script saves the playlist ID in `tools/playlists.local.json`. Later runs refill the same
  playlist, so the link in the Settings tab keeps working after swaps.

## Next year

In the Apps Script editor, run **`resetContest`**. It adds the date to the names of this
year's `Songs`, `Checks` and `Votes` tabs so that you keep them, and it creates empty tabs. It
also sets the phase to 1, chooses a new shuffle seed and clears the playlist links. The site and
the web app URL stay the same. Delete `tools/playlists.local.json` so that the script makes
new playlists.

To run a second contest at the same time (for another group), make a copy of the Sheet with
**File → Make a copy**, which also copies the script. Deploy the copy, and connect a copy of
the site to it.

## Previous years

The page `docs/past.html` (linked at the bottom of the main page) shows the results of earlier
contests, including who voted for each song and, for 2025, everyone's guesses of who picked it
(Music League didn't record guesses in 2024). Because the results are only for the family, the page asks "What is Thea's birthday?"
and uses the answer as the password to open them.

- The results are in `docs/past.data.json`, encrypted with AES-GCM. The key comes from the
  answer through PBKDF2 (600,000 rounds). The browser decrypts the file, and each device
  remembers the answer after the first time.
- `tools/build_past.py` makes the file from the old results files: `2024_results.txt` (the
  Music League results page, copied as text), the 2025 Google Form responses (`.xlsx`), and any
  year photos placed in `tools/past_photos/<year>.jpg`. Those files and the readable results stay
  on the host's computer and are not in git; the photos are stripped of EXIF metadata, resized, and
  encrypted inside `docs/past.data.json`.
- The script reads the answer from `past_password` in `tools/host.local.json` (not in git). Any
  way of writing the date works, such as `Jan 5 2020` or `1/5/2020`.
- To show the same person under one name in every year, add the name to `ALIASES` in the
  script.
- `tools/past_playlists.py` makes a Spotify playlist for each year, with the songs in ranked
  order. It takes the tracks from that year's original playlist in the host's account. The
  playlists aren't shown on the host's profile, but anyone with the link can open them. Their
  ids are saved in `tools/past_playlists.local.json` (not in git), and `build_past.py` puts the
  links inside the encrypted data, so only people who answer the question see them.

```bash
micromamba run -n myenv python tools/past_playlists.py   # only when the songs change
micromamba run -n myenv python tools/build_past.py
```

This keeps the results away from search engines and from anyone who finds the link. It is not
strong protection: someone who copies the encrypted file could try every date until one works.

## Changing the backend code

After you edit `Code.gs` in the Apps Script editor, choose **Deploy → Manage deployments**,
click the pencil icon, choose **Version: New version**, and click **Deploy**. This keeps the
same URL. If you create a new deployment instead, it gets a new URL, and you have to put that
URL in `config.js`.

## Local preview and tests

The tests and the local preview both run the real `Code.gs` against a fake Sheet that is kept
in memory (`tools/fake-gas.js`). They need Node 18 or later and nothing else.

```bash
node --test tests/*.test.js           # tests: a whole contest through the backend, and the heat map
node tools/dev-server.js --demo       # a preview at http://localhost:8787 with demo songs
```

In the preview, Spotify searches go through `tools/spotify_search.py`, which reads credentials
from the environment or `../ytmusic/.env`. If that doesn't work, the preview makes up track IDs
instead.

To control the preview, open these addresses in the browser:

- `/dev/phase/3` moves to a phase (1 to 5).
- `/dev/reveal/2` moves to phase 5 at `reveal_step` `0`–`4` (`0` = waiting, `4` = full reveal).
- `/dev/demo` starts again with demo data. The players are Ana, Ben, Cleo, Dev and Elle with
  2 songs each, and Finn with 1.
- `/dev/reset` starts again with an empty contest.
- `/dev/sheet` shows the raw data in the fake Sheet, as the host would see it.

## Files

| Path | What it is |
|---|---|
| `apps-script/Code.gs` | The backend: phases, checks on what players send, Spotify search/migration, encoding, shuffling and the final count |
| `docs/index.html`, `docs/style.css`, `docs/app.js` | The site |
| `tools/midnight.py` and `tools/midnight.js` | Build the phase 5 film *The Midnight Shift* (v4). Run Python first for Kokoro narration, the score and captions, then Node for the animation and poster. Both scripts use the same system temp directory. Preview v4 with `?revealIntro=1`. The previous cut is preserved at [v3](docs/reveal-intro_v3.mp4), with its original poster and captions. |
| `tools/render_reveal.js` and `tools/make_reveal_video.py` | Legacy v2 and v1 renderers. The original MP4s are preserved as `docs/reveal-intro_v2.mp4` and `docs/reveal-intro_v1.mp4`. To run the v2 renderer, first copy v2 to its working filename `docs/reveal-intro.mp4`. |
| `docs/heatmap.js` | The "Who liked whose songs" heat map, used by the reveal and the "Previous years" page |
| `docs/config.js` | The web app URL |
| `docs/past.html`, `docs/past.js`, `docs/past.data.json` | The "Previous years" page and its encrypted data |
| `tools/build_past.py` | Makes `docs/past.data.json` from the old results files |
| `tools/past_playlists.py` | Makes the ranked Spotify playlists for the earlier years |
| `tools/playlists.py` | Makes the Spotify playlist |
| `tools/dev-server.js`, `tools/fake-gas.js`, `tools/spotify_search.py` | The local preview, the fake Apps Script services, and the Spotify search for the preview |
| `tests/backend.test.js`, `tests/heatmap.test.js` | The tests for the backend and the heat map |

## Troubleshooting

- **"Could not reach the contest":** open the web app URL directly. If Google asks you to sign
  in, the deployment's *Who has access* setting is not **Anyone**.
- **Changes to Code.gs have no effect:** deploy a new version (see "Changing the backend code").
- **"Finding songs on Spotify is not set up yet":** add `SPOTIFY_CLIENT_ID` and
  `SPOTIFY_CLIENT_SECRET` in Apps Script **Project Settings → Script Properties**, then run
  `checkSpotify` from the editor.
- **"The Spotify search did not work right now":** check that your Spotify Developer app owner
  has an active Spotify Premium subscription and that `checkSpotify` succeeds in the Apps Script
  editor. Players can always paste a Spotify song link directly as a fallback.
- **A song title looks wrong in the Sheet:** the script writes every row as plain text on
  purpose, so that a title such as `1999` doesn't become a number.
- **"No songs are entered under …":** the player is spelling their name differently from when
  they submitted. The page lists the players, so they can check the spelling.
