/*
 * Animeify (animeify.net, Arabic subs), ported from ani-cli-arabic's AnimeifyProvider.
 * Kitsu id (global KITSU_ID) → its MAL id (ani.zip) and titles → the v4 API's search →
 * load_servers.php → MediaFire keys for 1080p / 720p / 480p → MediaFire's direct file.
 */
(function (global) {
  "use strict";

  var API = "https://animeify.net/animeify/apis_v4/";
  var TOKEN = "8cnY80AZSbUCmR26Vku1VUUY4";

  async function post(path, fields) {
    fields = Object.assign({ Token: TOKEN }, fields);
    var body = Object.keys(fields).map(function (k) { return k + "=" + encodeURIComponent(fields[k]); }).join("&");
    var res = await fetch(API + path, {
      method: "POST",
      headers: { "user-agent": Glue.UA, accept: "*/*", "content-type": "application/x-www-form-urlencoded" },
      body: body
    });
    if (!res.ok) throw new Error(path + " HTTP " + res.status);
    // Some endpoints print PHP notices before the JSON.
    var text = await res.text(), start = text.search(/[\[{]/);
    return JSON.parse(start > 0 ? text.slice(start) : text);
  }

  async function search(query, type) {
    var list = await post("anime/load_anime_list_v2.php", {
      UserId: "0", Language: "English", FilterType: "SEARCH", FilterData: query, Type: type, From: "0"
    });
    return Array.isArray(list) ? list : [];
  }

  /** The entry with the same MAL id; else the same title; else the slug matcher with the season. */
  function pick(entries, info, malId, isMovie) {
    if (malId) {
      var byMal = entries.filter(function (e) { return String(e.MalId) === malId; })[0];
      if (byMal) return byMal;
    }
    var wanted = info.titles.map(Glue.norm);
    var exact = entries.filter(function (e) {
      return [e.EN_Title, e.Synonyms].some(function (t) { return t && wanted.indexOf(Glue.norm(t)) >= 0; }) && (!malId || !/^\d+$/.test(String(e.MalId)));
    })[0];
    if (exact) return exact;
    var bySlug = {};
    entries.forEach(function (e) { if (!malId || !/^\d+$/.test(String(e.MalId))) bySlug[Glue.slugify(e.EN_Title)] = e; });
    var slug = Glue.pickSlug(Object.keys(bySlug), info.titles, isMovie ? null : info.season);
    return slug ? bySlug[slug] : null;
  }

  async function getStreams(id, mediaType, season, episode) {
    if (!global.KITSU_ID) { Glue.log("not anime from Kitsu (no KITSU_ID): skipped"); return []; }
    var info = await Glue.kitsuInfo(global.KITSU_ID);
    var ids = await Glue.aniZip(global.KITSU_ID).catch(function () { return {}; });
    var isMovie = mediaType === "movie" || info.subtype === "movie";
    var type = isMovie ? "MOVIE" : "SERIES";

    var entry = null;
    for (var i = 0; i < info.titles.length && !entry; i++) {
      var found = await search(info.titles[i], type);
      entry = pick(found, info, ids.malId, isMovie);
      Glue.log("search", JSON.stringify(info.titles[i]), "→", found.length, "results, picked", entry && entry.AnimeId);
    }
    if (!entry) return [];

    // The episode list carries each episode's MediaFire keys (a movie is one entry, numbered 0).
    var n = isMovie ? 1 : (episode || 1);
    var eps = await post("episodes/load_episodes.php", { AnimeID: entry.AnimeId });
    eps = Array.isArray(eps) ? eps : [];
    var cur = eps.filter(function (e) { return Number(e.Episode) === n; })[0] || (isMovie || eps.length === 1 ? eps[0] : null);
    if (!cur) { Glue.log("episode", n, "not listed (", eps.length, "episodes )"); return []; }
    var keys = [["FRFhdQ", "1080p"], ["FRLink", "720p"], ["FRLowQ", "480p"]].filter(function (k) { return cur[k[0]]; });
    // Some episodes reuse one file for two qualities.
    keys = keys.filter(function (k, i) { return keys.findIndex(function (o) { return cur[o[0]] === cur[k[0]]; }) === i; });
    Glue.log(keys.length, "MediaFire links");

    var found2 = await Glue.mapLimit(keys, 3, async function (k) {
      var links = await Hosts.mediafire(cur[k[0]]);
      return links.map(function (l) {
        return Glue.emit({
          name: "Animeify MediaFire " + k[1],
          title: entry.EN_Title + (isMovie ? "" : " · " + n),
          url: l.url,
          quality: k[1],
          provider: "MediaFire",
          headers: l.headers
        });
      });
    });
    return [].concat.apply([], found2.filter(Boolean));
  }

  module.exports = { getStreams: getStreams };
})(globalThis);
