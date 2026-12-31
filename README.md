# Chofo plugins

Stream plugins for Chofo, in Nuvio's plugin format.

## Install

1. In Chofo, open **Settings → Plugins**.
2. Paste this link and press **Add**:

   ```
   https://raw.githubusercontent.com/Vergil-am/chofo-plugins/main/dist/manifest.json
   ```

To get newer versions later, press **Refresh** next to the repository.

## Plugins

| Plugin | Finds | Language |
|---|---|---|
| Anime4up, WitAnime, Anime3rb, Anime Slayer, Animeify | anime | Arabic subs |
| Kawaii Anime | anime series and films | Arabic and English subs |
| Shahiid Anime | anime series and films | Arabic subs, many dubs |
| AnimeWitcher | anime series and films | Arabic subs |
| RistoAnime | anime series and films | Arabic subs |
| AnimeBlkom (asks to pass a Cloudflare check) | anime series and films | Arabic subs |
| EgyDead (asks to pass a Cloudflare check) | films, series and anime | Arabic subs and dubs |
| MySeed | films, series and anime | Arabic subs and dubs |
| TukTuk Cinema | films, series and anime | Arabic subs and dubs |
| MyCima | films, series and anime | Arabic subs and dubs |
| FaselHD (asks to pass a Cloudflare check) | films, series, anime and TV shows | Arabic subs, some dubs |
| FilmCity12 | films and series | Arabic subs |
| EgyBest | films and series | Arabic subs and dubs |
| Ahwak TV | Arabic and Turkish series, films | Arabic, subs and dubs |
| Kirmalk | Arabic and Turkish series and films | Arabic, dubs and subs |
| Laroza | Arabic, Turkish, Indian and Western series and films | Arabic, subs and dubs |
| Stardima | anime, cartoons and films | Arabic subs and dubs |
| HiAnime | anime | English subs and dubs |

## Folders

- `src/plugins/`: one file per site
- `src/lib/`: shared code: `common.js` (helpers), `hosts.js` (video hosts), `anime4up-scraper.js`
- `src/manifest.json`: the list the app reads; its order is the plugins' order
- `dist/`: built files the app downloads. Commit them, but don't edit them
- `tools/`: runs a plugin in Node
- `docs/`: notes on the Anime4up scraper
- `archive/`: the first WitAnime scraper and its Kotlin bridge, no longer used

## Working on it

```bash
npm install         # once, for tools/run.mjs
./build.sh          # rebuild dist/
./build.sh serve    # rebuild and serve on http://localhost:8787/manifest.json
KITSU_ID=46474 node tools/run.mjs dist/hianime.js 46474 tv 1 2
```

To add a site, create `src/plugins/<name>.js`, list it in `src/manifest.json` and rebuild. A plugin
exports `getStreams(tmdbId, type, season, episode)`, and calls `Glue.emit(stream)` for each stream so
it shows up straight away. If a video's server can seek but doesn't send `Accept-Ranges`, set
`hidesSeeking: true` on the stream.

Mega's files are encrypted, so its links (`https://mega.nz/file/…#key`) only play in app versions that
decrypt them. Those set the global `APP_FEATURES = ["mega"]`; without it, `Hosts.resolve` returns none.
