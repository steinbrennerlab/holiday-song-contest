# Notes for next year's contest

Written 2026-12-24, after the 2026 reveal. The first item is the priority. Nothing here is built yet.

## 1. Priority: the way people typed song names gave them away

**What happened.** The site shows titles and artists exactly as each player typed them. Some players
used normal capitals, some only capitalized the first word, and some used no capitals at all. Because
each player enters two songs, a habit shows up twice and links the songs to each other and to a person.

I compared this year's titles with Spotify's (21 of 22; one lookup failed):

- 10 of the 21 were typed differently from the official title. Four differed only in capitals. The rest
  also differed in accents, apostrophes, a missing "feat.", or a different name for the track.
- One player's two songs were both entirely in lowercase, including the artists.
- Another player's two songs had the same title, typed the same unusual way.

The guesses don't prove that this changed the results: songs that differed only in capitals were not
guessed right more often than the others. But the clue was there for anyone who noticed it, and it is
easy to remove.

**Why.** The site already finds the exact track on Spotify and the player confirms it. Then
`songFields_` in `apps-script/Code.gs` saves the typed text anyway and only keeps the track ID and
cover image from Spotify.

**Suggestion: always show Spotify's title and artist, and use what players type only to search.**

1. In `songFields_`, once the track is known, call `getTrack_(track)` and save its `title` and `artist`
   instead of the typed ones. This covers all three ways of entering a song (confirmed match, pasted
   link, automatic search), and swaps too, because they use the same function.
2. If Spotify can't be reached, still save the song, but mark it and look the names up again later.
   Don't fall back to the typed text without telling the host, or the clue comes back.
3. On the form, show the player what everyone will see: "This will appear as **Title** by **Artist**".
   They can choose another version of the track if they don't like it. Don't add a way to edit the
   name, because that brings the problem back.
4. Before phase 2 opens, run a one-time check from the script editor that every song matches Spotify.
   It should log only counts, so that the host doesn't see any spoilers. `migrateToSpotify` is a good model.
5. Add backend tests: the same song typed in lowercase, in capitals and through a link is saved
   identically, and so is a swap.

**Decide first:** official titles can be long or surprising. This year one would have changed from
"Carol of the bells" to "Christmas Eve / Sarajevo 12/24 - Instrumental". Removing endings such as
"- Remastered 2017" or "(feat. ...)" is fine if the same rule applies to every song.

**Not recommended:** fixing the capitals automatically (title case). It gets names such as "CHVRCHES"
and non-English titles wrong, and it leaves accents, punctuation and misspellings as clues.

**If there's no time to change the code:** ask everyone to copy the title and artist exactly as Spotify
shows them, and have someone who isn't playing correct the Songs tab before phase 2.

## 2. Other things to consider

- **Few people did the "which songs do you know?" round.** 7 players did it, and 11 voted. No song was
  known by more than 3 people, and nobody swapped. Either remind people more, or drop phases 2 and 3.
- **Guessing was uneven.** Nine players guessed all 20 of the other players' songs, and two guessed only
  one or two. The best-guesser prize counts correct guesses, so skipping hurts. Remind people before voting closes.
- **Ties are common.** 3rd and 5th place were both ties this year. The podium handles that now, but
  decide in advance what happens to a prize if first place is a tie. Most total points was a tie this
  year.
- **Nicknames.** At least one person used a different nickname from earlier years. Ask people to keep
  the same one, or add it to `ALIASES` in `tools/build_past.py`.

## 3. Before starting the next contest

Do these in order. The first two protect this year's results.

- [x] Download the results. Done on 2026-12-24: `2026_Song_Contest_results.csv` is in the project folder on
      the host's computer, next to the older years' files, and is not in git.
- [ ] Add 2026 to the Previous years page. `tools/build_past.py` can only read the 2024 and 2025 files,
      so it needs a 2026 reader for that CSV. The CSV has the votes, guesses, familiarity and swaps.
- [ ] Make the change in section 1, run the tests, and deploy a **new version** of the Apps Script.
- [ ] Run `resetContest` in the script editor. It keeps this year's tabs under new names.
- [ ] Change `contest_title` in the Settings tab, because `resetContest` doesn't. Also update "2026" in
      `docs/index.html`, `docs/app.js` (the video caption) and the defaults in `Code.gs`.
- [ ] Update the reveal video or its text. The page says "Eleven players, 22 mystery songs".
- [ ] Delete `tools/playlists.local.json` so that new playlists are made.
- [ ] Try the whole contest once with `node tools/dev-server.js --demo`.
