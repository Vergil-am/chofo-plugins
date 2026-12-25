/*
 * HiAnime (English sub & dub), ported from ani-cli-arabic's HiAnimeProvider.
 * HiAnime's "ZokoAnime" server is zokoanime.video/stream/mal/{MAL id}/{episode}/{sub|dub}, so the
 * plugin goes there directly with the Kitsu entry's MAL id (ani.zip). The player page carries
 * its config in window.__P: base64, XOR "otaku-embed-v1" → JSON with the HLS master and subtitles.
 */
(function (global) {
  "use strict";

  var EMBED = "https://zokoanime.video";
  var KEY = "otaku-embed-v1";
  var LANGS = { arabic: "ar", english: "en", french: "fr", spanish: "es", portuguese: "pt", german: "de", italian: "it", russian: "ru", indonesian: "id", turkish: "tr" };

  function decodeConfig(b64) {
    var bin = atob(b64), out = "";
    for (var i = 0; i < bin.length; i++) out += String.fromCharCode(bin.charCodeAt(i) ^ KEY.charCodeAt(i % KEY.length));
    // The XOR gives UTF-8 bytes; turn them back into text.
    return JSON.parse(decodeURIComponent(escape(out)));
  }

  async function variant(malId, n, kind) {
    var url = EMBED + "/stream/mal/" + malId + "/" + n + "/" + kind;
    var res = await fetch(url, { headers: { "user-agent": Glue.UA, referer: "https://hianime.fm/" } });
    if (!res.ok) { Glue.log(kind, "HTTP", res.status); return null; }
    var m = (await res.text()).match(/window\.__P="([^"]+)"/);
    if (!m) { Glue.log(kind, "no player config"); return null; }
    var cfg = decodeConfig(m[1]);
    if (!cfg.src) return null;
    var headers = { "User-Agent": Glue.UA, Referer: EMBED + "/" };

    // The master playlist says the top resolution.
    var quality = "Auto";
    try {
      var pl = await fetch(cfg.src, { headers: { "user-agent": Glue.UA, referer: EMBED + "/" } });
      if (pl.ok) quality = Glue.resolution(await pl.text()) || "Auto";
    } catch (e) {}

    return Glue.emit({
      name: "HiAnime " + (kind === "dub" ? "Dub" : "Sub") + " " + quality,
      title: "MAL " + malId + " · " + n + " (" + kind + ")",
      url: cfg.src,
      quality: quality,
      provider: "ZokoAnime",
      language: "en", // the dub, or English subs: what to show on the link
      headers: headers,
      subtitles: (cfg.subtitles || []).filter(function (s) { return s && s.src; }).map(function (s) {
        var label = String(s.label || s.lang || "");
        // Labels are "Arabic", "Portuguese (- Portuguese(Brazil))"…; the site's own `lang` is often wrong.
        var first = label.toLowerCase().split(/[\s(]/)[0];
        return { url: s.src, language: LANGS[first] || s.lang || label, name: label, headers: headers };
      })
    });
  }

  async function getStreams(id, mediaType, season, episode) {
    if (!global.KITSU_ID) { Glue.log("not anime from Kitsu (no KITSU_ID): skipped"); return []; }
    var ids = await Glue.aniZip(global.KITSU_ID);
    if (!ids.malId) { Glue.log("no MAL id for Kitsu", global.KITSU_ID); return []; }
    var n = mediaType === "movie" ? 1 : (episode || 1);
    var found = await Promise.all([variant(ids.malId, n, "sub"), variant(ids.malId, n, "dub")].map(function (p) {
      return p.catch(function (e) { Glue.log("failed:", e && e.message || e); return null; });
    }));
    return found.filter(Boolean);
  }

  module.exports = { getStreams: getStreams };
})(globalThis);
