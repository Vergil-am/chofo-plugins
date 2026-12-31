/*
 * AnimeWitcher (animewitcher.com, Arabic subs), ported from Abodabodd/re-3arabi's CloudStream extension.
 *
 * It's an app, not a site: Algolia finds the anime, Firestore holds its episodes and their links.
 * Kitsu id (global KITSU_ID) → its MAL id (ani.zip) and titles → Algolia's "series" index →
 * episodes_summery (the app's spelling) → servers2/all_servers → MediaFire / Pixeldrain / Mega (hosts.js).
 */
(function (global) {
  "use strict";

  var DOCS = "https://firestore.googleapis.com/v1/projects/animewitcher-1c66d/databases/(default)/documents/";
  var FIREBASE_KEY = "AIzaSyAcbWRwfFNnCpoydDXlEALWnM_TYVcJOMU";

  /** A Firestore value ({ stringValue: … }, { mapValue: … }) as the plain one. */
  function plain(value) {
    if (!value) return null;
    if (value.mapValue) return fields(value.mapValue);
    if (value.arrayValue) return (value.arrayValue.values || []).map(plain);
    return value[Object.keys(value)[0]];
  }

  function fields(doc) {
    var out = {}, f = doc && doc.fields || {};
    Object.keys(f).forEach(function (k) { out[k] = plain(f[k]); });
    return out;
  }

  /** The document (or collection) at [path], a list of its unencoded parts; null when there's none. */
  async function firestore(path) {
    var res = await Glue.fetchT(DOCS + path.map(encodeURIComponent).join("/") + "?key=" + FIREBASE_KEY);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(path.join("/") + " HTTP " + res.status);
    return res.json();
  }

  /** The search on Algolia. Its key changes now and then, so it's read from the app's settings. */
  async function searcher() {
    var s = fields(await firestore(["Settings", "constants"])).search_settings || {};
    var app = s.app_id_v3 || s.app_id;
    if (!app || !s.api_key) throw new Error("no search key in the app's settings");
    return async function (query) {
      var res = await Glue.fetchT("https://" + app + "-dsn.algolia.net/1/indexes/series/query", {
        method: "POST",
        headers: { "X-Algolia-Application-Id": app, "X-Algolia-API-Key": s.api_key, "content-type": "application/json; charset=UTF-8" },
        body: JSON.stringify({ params: "hitsPerPage=50&page=0&query=" + encodeURIComponent(query) })
      });
      if (!res.ok) throw new Error("search HTTP " + res.status);
      return (await res.json()).hits || [];
    };
  }

  /** The entry with the same MAL id; else, among those without one, the same title, then the slug matcher. */
  function pick(entries, info, malId, isMovie) {
    if (malId) {
      var byMal = entries.filter(function (e) { return String(e.mal_id) === malId; })[0];
      if (byMal) return byMal;
      entries = entries.filter(function (e) { return !e.mal_id; });
    }
    // "فيلم" is a film; the rest are series, specials and ONAs.
    entries = entries.filter(function (e) { return (e.type === "فيلم") === isMovie; });
    var wanted = info.titles.map(Glue.norm), bySlug = {};
    var exact = entries.filter(function (e) {
      return [e.name, e.objectID, e.details && e.details.english_title].some(function (t) { return t && wanted.indexOf(Glue.norm(t)) >= 0; });
    })[0];
    if (exact) return exact;
    entries.forEach(function (e) { bySlug[Glue.slugify(e.name)] = e; });
    var slug = Glue.pickSlug(Object.keys(bySlug), info.titles, isMovie ? null : info.season);
    return slug ? bySlug[slug] : null;
  }

  /** The episode's links: one document with them all, or (older) a collection with one each. */
  async function servers(anime, episodeId) {
    var path = ["anime_list", anime, "episodes", episodeId];
    var list = fields(await firestore(path.concat("servers2", "all_servers")).catch(function (e) { Glue.log(e.message); return null; })).servers || [];
    if (!list.length) list = ((await firestore(path.concat("servers")) || {}).documents || []).map(fields);
    // Left out: AR (pages of anime3rb.com, which has its own plugin), KF (KrakenFiles: mostly
    // deleted, and its file servers don't answer) and XS (its domain is gone).
    return list.filter(function (s) { return s.link && s.visible !== false && !/^(AR|KF|XS)$/i.test(s.name); });
  }

  async function getStreams(id, mediaType, season, episode) {
    if (!global.KITSU_ID) { Glue.log("not anime from Kitsu (no KITSU_ID): skipped"); return []; }
    var got = await Promise.all([Glue.kitsuInfo(global.KITSU_ID), Glue.aniZip(global.KITSU_ID).catch(function () { return {}; }), searcher()]);
    var info = got[0], malId = got[1].malId, search = got[2];
    var isMovie = mediaType === "movie" || info.subtype === "movie";

    var entry = null;
    for (var i = 0; i < info.titles.length && !entry; i++) {
      var found = await search(info.titles[i]);
      entry = pick(found, info, malId, isMovie);
      Glue.log("search", JSON.stringify(info.titles[i]), "→", found.length, "results, picked", entry && entry.objectID);
    }
    if (!entry) return [];

    // Episodes go by their id ("001"), not their place: some lists start at 0 or have a "1150.5".
    var anime = String(entry.doc_ref || entry.path || entry.objectID).replace(/^\/?anime_list\//, "");
    var eps = fields(await firestore(["anime_list", anime, "episodes_summery", "summery"])).episodes || [];
    var n = isMovie ? 1 : episode || 1;
    var ep = eps.filter(function (e) { return Number(e.doc_id) === n; })[0] || (isMovie ? eps[0] : null);
    if (!ep) { Glue.log("episode", n, "not listed (", eps.length, "episodes )"); return []; }

    var list = await servers(anime, ep.doc_id), order = ["4K", "1080p", "720p", "480p", "360p", "240p"];
    function rank(quality) { var r = order.indexOf(quality); return r < 0 ? order.length : r; }
    list.sort(function (a, b) { return rank(Glue.resolution(a.quality)) - rank(Glue.resolution(b.quality)); });
    Glue.log(list.length, "links");

    var streams = await Glue.mapLimit(list, 6, async function (s) {
      return (await Hosts.resolve(s.link)).filter(function (l) { return !l.dead; }).map(function (l) {
        var quality = Glue.resolution(s.quality) || l.quality;
        return Glue.emit({
          name: "AnimeWitcher " + l.host + " " + quality,
          title: entry.name + (isMovie ? "" : " · " + n),
          url: l.url,
          quality: quality,
          provider: l.host,
          headers: l.headers
        });
      });
    });
    return [].concat.apply([], streams.filter(Boolean));
  }

  module.exports = { getStreams: getStreams };
})(globalThis);
