/*
 * Kawaii Anime (kawaiianime.cc: anime series and films, one 1080p MP4 with separate Arabic and English subs).
 *
 * The site goes by AniList ids, numbering episodes as they do: Kitsu entry → AniList id (ani.zip) →
 * /api/miruro, which gives the episode's file and subtitles. Its "dub" is the same file, so only "sub" is
 * asked for. An episode it doesn't have is a 502.
 */
(function (global) {
  "use strict";

  var BASE = "https://kawaiianime.cc";
  var LANGS = { arabic: "ar", english: "en", french: "fr", spanish: "es", portuguese: "pt", german: "de", italian: "it", russian: "ru", indonesian: "id", turkish: "tr" };

  /** The episode's { sources, subtitles, headers }, or null when the site doesn't have it. */
  async function episodeData(anilistId, number) {
    var url = BASE + "/api/miruro?anilistId=" + encodeURIComponent(anilistId) + "&ep=" + number + "&category=sub", res;
    for (var tries = 0; tries < 3; tries++) {
      if (tries) await new Promise(function (r) { setTimeout(r, 2000 * tries); });
      res = await Glue.fetchT(url, { headers: { "user-agent": Glue.UA, referer: BASE + "/" } }, 8000);
      if (res.status !== 429) break; // too many requests: it's asked again a little later
    }
    if (res.status === 404 || res.status === 502) return null;
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return (await res.json()).data || null;
  }

  async function getStreams(id, mediaType, season, episode) {
    if (!global.KITSU_ID) { Glue.log("not anime from Kitsu (no KITSU_ID): skipped"); return []; }
    var ids = await Glue.aniZip(global.KITSU_ID), number = mediaType === "movie" ? 1 : episode || 1;
    if (!ids.anilistId) { Glue.log("no AniList id for Kitsu", global.KITSU_ID); return []; }
    var data = await episodeData(ids.anilistId, number);
    var sources = (data && data.sources || []).filter(function (s) { return s && /^https?:\/\//.test(s.url); });
    Glue.log("AniList", ids.anilistId, "episode", number, "→", sources.length, "source(s)");

    var headers = Object.assign({ "User-Agent": Glue.UA, Referer: BASE + "/" }, data && data.headers);
    var subtitles = (data && data.subtitles || []).filter(function (s) { return s && s.url && s.lang !== "Thumbnails"; }).map(function (s) {
      var label = String(s.lang || "");
      return { url: s.url, language: LANGS[label.toLowerCase().split(/[\s(]/)[0]] || label, name: label, headers: headers };
    });
    var arabic = subtitles.some(function (s) { return s.language === "ar"; });
    return sources.map(function (s) {
      return Glue.emit({
        name: "Kawaii Anime", title: mediaType === "movie" ? "Film" : "Episode " + number, url: s.url, quality: Glue.resolution(s.quality) || "Auto",
        provider: "Kawaii Anime", language: arabic ? "ar" : "en", headers: headers, subtitles: subtitles
      });
    });
  }

  module.exports = { getStreams: getStreams };
})(globalThis);
