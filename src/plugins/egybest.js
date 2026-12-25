/*
 * EgyBest (egybest.la: films and series, Arabic subs and some dubs).
 *
 * The site runs MTDb, whose JSON API is open and whose titles carry their TMDB id:
 * TMDB titles → /search → the entry with that id → /titles/{id} (a film's videos) or
 * /titles/{id}/seasons/{s}/episodes/{e} → hosts.js.
 */
(function (global) {
  "use strict";

  var API = "https://egybest.la/api/v1/";
  var DEADLINE_MS = 25000; // the app stops a plugin after 30 s

  /** The API's answer, or null when it has no such page (an episode it doesn't list). */
  async function api(path) {
    var res = await Glue.fetchT(API + path, { headers: { "user-agent": Glue.UA, accept: "application/json", referer: "https://egybest.la/" } }, 12000);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + path);
    return res.json();
  }

  /**
   * What to search for [title]. The site looks for the exact text in its own names ("HD - مترجم
   * Venom The Last Dance 2024 فيلم") and original titles, and returns 20 unranked results, so
   * "It" is only found together with its year.
   */
  function queries(title, year) {
    var plain = title.replace(/[’'`]/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
    return [title.replace(/\//g, " "), plain, year ? plain + " " + year : "", title.split(":")[0]]
      .map(function (q) { return q.trim(); })
      .filter(function (q, i, all) { return q && all.indexOf(q) === i; });
  }

  /** A site name without its quality, Arabic words and year. */
  function key(name) {
    return Glue.norm(String(name || "").replace(/^\s*\w+\s*-\s*/, "").replace(/[\u0600-\u06ff]+/g, " ").trim().replace(/\s\(?(?:19|20)\d\d\)?$/, ""));
  }

  /** The site's entries for the title: by TMDB id, else by the same name and year. */
  async function find(titles, tmdbId, year, isMovie) {
    var wanted = titles.map(Glue.norm).filter(Boolean), sameName = {};
    for (var i = 0; i < titles.length && i < 4; i++) {
      var lists = await Glue.mapLimit(queries(titles[i], year), 4, async function (q) {
        return ((await api("search/" + encodeURIComponent(q))) || {}).results || [];
      });
      var byId = {};
      [].concat.apply([], lists.filter(Boolean)).forEach(function (r) {
        if (r.model_type !== "title" || !!r.is_series === isMovie) return;
        if (tmdbId && String(r.tmdb_id) === String(tmdbId)) byId[r.id] = r;
        // A few entries carry another title's TMDB id.
        else if (year && Math.abs(Number(String(r.release_date || "").slice(0, 4)) - year) <= 1 && wanted.indexOf(key(r.name)) >= 0) sameName[r.id] = r;
      });
      var hits = Object.keys(byId).map(function (k) { return byId[k]; });
      Glue.log("search", JSON.stringify(titles[i]), "→", hits.length, "match(es)");
      if (hits.length) return hits;
    }
    return Object.keys(sameName).map(function (k) { return sameName[k]; });
  }

  async function getStreams(id, mediaType, season, episode) {
    var isMovie = mediaType === "movie", found = [], seen = {}, started = Date.now();

    async function open(entry, label, videos) {
      var dub = /مدبلج/.test(entry.name);
      videos = (videos || []).filter(function (v) { return v.src && v.category !== "trailer"; });
      Glue.log(entry.name, "→", videos.map(function (v) { return v.src; }).join(", ") || "no videos");
      await Glue.mapLimit(videos, 6, async function (v) {
        (await Hosts.resolve(v.src)).forEach(function (l) {
          if (l.dead || seen[l.url]) return;
          seen[l.url] = true;
          var stream = {
            name: "EgyBest " + l.host + (dub ? " (Arabic dub)" : ""), title: label, url: l.url, quality: l.quality,
            provider: l.host, language: "ar", headers: l.headers
          };
          found.push(stream);
          Glue.emit(stream);
        });
      });
    }

    async function run() {
      var titles, tmdbId = id, year = null, s = season || 1, e = episode || 1;
      if (global.KITSU_ID) {
        var info = await Glue.kitsuInfo(global.KITSU_ID);
        titles = info.titles;
        isMovie = isMovie || info.subtype === "movie";
        s = info.season;
        // The site numbers episodes as TMDB does, which can differ from Kitsu's entries.
        var map = await Glue.aniZip(global.KITSU_ID), ep = map.episodes[String(e)];
        tmdbId = map.tmdbId;
        if (ep && ep.season && ep.episode) { s = ep.season; e = ep.episode; }
        if (!tmdbId) return; // a name alone can't tell an anime from its live-action version
      } else {
        var t = await Glue.tmdbInfo(id, isMovie ? "movie" : "tv");
        titles = t.titles;
        year = Number(t.year) || null;
      }
      var entries = (await find(titles, tmdbId, year, isMovie)).slice(0, 3);
      await Glue.mapLimit(entries, 3, async function (entry) {
        if (isMovie) {
          var film = await api("titles/" + entry.id);
          return open(entry, titles[0], film && film.title.videos);
        }
        var page = await api("titles/" + entry.id + "/seasons/" + s + "/episodes/" + e);
        return open(entry, titles[0] + " · S" + s + "E" + e, page && page.episode && page.episode.videos);
      });
    }

    var cancel, deadline = new Promise(function (r) { cancel = Glue.after(DEADLINE_MS, r); });
    try {
      await Promise.race([run(), deadline]);
    } finally {
      cancel();
    }
    Glue.log(found.length, "streams in", Date.now() - started, "ms");
    return found;
  }

  module.exports = { getStreams: getStreams };
})(globalThis);
