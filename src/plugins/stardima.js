/*
 * Stardima (Arabic dubs and subs: anime and cartoons), ported from ani-cli-arabic's
 * StardimaProvider / StardimaKidsProvider.
 *
 * The API key comes from the app's Firebase Remote Config, the server from /api/app/info.
 * Titles are found by searching their English / original names and keeping the entries whose
 * `tmdbid` is the title's (anime: the Kitsu entry's TMDB id from ani.zip). Each matching entry
 * (often a dub and a sub version) is asked for the episode; its servers are resolved by hosts.js.
 */
(function (global) {
  "use strict";

  var REMOTE_CONFIG = "https://firebaseremoteconfig.googleapis.com/v1/projects/jcartoon2026/namespaces/firebase:fetch?key=AIzaSyD7W_oU5CGLwrFhcFU_-p-pL1f8ayzatDE";
  var APP_ID = "1:823307516616:android:d596b0be539ba5b59083fd";
  var APP_INFO = ["https://www.stardima.com/api/app/info", "https://f5f-efgeg59852-zfz2d-mmltizwwcvb5567r2r63e-zd46.stardima.app/api/app/info"];
  var DEFAULT_SERVER = "https://f5f-efgeg59852-zfz2d-mmltizwwcvb5567r2r63e-zd46.stardima.app";
  var APP_UA = "jcartoonApp/1.0.8 (Android)";

  function uuid() {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      return (c === "x" ? r : (r & 3 | 8)).toString(16);
    });
  }

  async function auth() {
    var res = await fetch(REMOTE_CONFIG, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ app_instance_id: uuid(), app_id: APP_ID, language_code: "ar" })
    });
    if (!res.ok) throw new Error("Remote Config HTTP " + res.status);
    var entries = (await res.json()).entries || {};
    var key = entries.API_KEY || entries.api_key;
    if (!key) throw new Error("Remote Config has no API_KEY");
    for (var i = 0; i < APP_INFO.length; i++) {
      try {
        var r = await fetch(APP_INFO[i], { headers: { "x-api-key": key, accept: "application/json", "user-agent": APP_UA } });
        if (!r.ok) continue;
        var d = await r.json(), p = d.data || d;
        var server = p.server_url || p.api_url;
        if (server) return { key: key, server: String(server).replace(/\/+$/, "") };
      } catch (e) {}
    }
    return { key: key, server: DEFAULT_SERVER };
  }

  function client(a) {
    return async function (path, params) {
      var qs = Object.keys(params || {}).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]); }).join("&");
      var res = await fetch(a.server + path + (qs ? "?" + qs : ""), {
        headers: { "x-api-key": a.key, accept: "application/json", "user-agent": APP_UA, "x-requested-with": "XMLHttpRequest" }
      });
      if (!res.ok) throw new Error(path + " HTTP " + res.status);
      return res.json();
    };
  }

  function listOf(d) {
    if (Array.isArray(d)) return d;
    var keys = ["videos", "data", "results", "items"];
    for (var i = 0; i < keys.length; i++) {
      var v = d && d[keys[i]];
      if (Array.isArray(v)) return v;
      if (v && typeof v === "object") for (var j = 0; j < keys.length; j++) if (Array.isArray(v[keys[j]])) return v[keys[j]];
    }
    return [];
  }

  /** Stardima entries whose TMDB id is [tmdbId] and whose kind (movie / series) fits. */
  async function matches(get, titles, tmdbId, isMovie) {
    var seen = {}, out = [];
    for (var i = 0; i < titles.length && i < 4; i++) {
      var found = listOf(await get("/api/search", { query: titles[i], page: 1, per_page: 20 })).filter(function (v) { return v && v.id && !seen[v.id]; });
      found.forEach(function (v) { seen[v.id] = true; });
      var details = await Glue.mapLimit(found.slice(0, 12), 6, async function (v) {
        var d = await get("/api/video/" + v.id);
        return d && d.data && !Array.isArray(d.data) ? d.data : d;
      });
      details.forEach(function (d) {
        if (!d || String(d.tmdbid || "") !== String(tmdbId)) return;
        var movie = String(d.type || "").toLowerCase() === "movie";
        if (movie === isMovie) out.push(d);
      });
      Glue.log("search", JSON.stringify(titles[i]), "→", found.length, "results,", out.length, "with TMDB", tmdbId);
      if (out.length) break;
    }
    return out;
  }

  /** The episode's servers in entry [d]: season [s] episode [e], else absolute number [abs]. */
  async function episodeServers(get, d, s, e, abs) {
    var seasons = (d.seasons || []).filter(function (x) { return x && x.id != null; });
    var season = seasons.filter(function (x) { return Number(x.season_number) === Number(s); })[0] || (seasons.length === 1 ? seasons[0] : null);
    var tryList = season ? [season] : seasons;
    for (var i = 0; i < tryList.length; i++) {
      var items = [];
      for (var page = 1; page <= 20; page++) {
        var r = await get("/api/episodes/" + tryList[i].id, { page: page, per_page: 100 });
        var batch = listOf(r);
        items = items.concat(batch);
        if (batch.length < 100 || (r && r.total != null && items.length >= Number(r.total))) break;
      }
      var hit = items.filter(function (x) { return Number(x.episode_number) === Number(e); })[0] ||
        (abs != null ? items.filter(function (x) { return Number(x.episode_number) === Number(abs); })[0] : null);
      if (hit) {
        var sv = await get("/api/episodes/" + hit.id + "/servers");
        return listOf(sv && sv.servers ? sv.servers : sv);
      }
    }
    return [];
  }

  function kindOf(d) {
    var q = String(d.video_quality || d.video_parent || "");
    if (/فصحى/.test(q)) return { label: "Arabic dub (Fusha)", lang: "ar" };
    if (/مدبلج/.test(q)) return { label: "Arabic dub", lang: "ar" };
    if (/مترجم/.test(q)) return { label: "Arabic sub", lang: "ar" };
    return { label: q || "Stardima", lang: "ar" };
  }

  async function getStreams(id, mediaType, season, episode) {
    var isMovie = mediaType === "movie";
    var tmdbId = id, titles, s = season || 1, e = episode || 1, abs = null;

    if (global.KITSU_ID) {
      var info = await Glue.kitsuInfo(global.KITSU_ID);
      var ids = await Glue.aniZip(global.KITSU_ID);
      if (!ids.tmdbId) { Glue.log("no TMDB id for Kitsu", global.KITSU_ID); return []; }
      tmdbId = ids.tmdbId;
      isMovie = isMovie || info.subtype === "movie" || ids.type === "MOVIE";
      titles = info.titles;
      var ep = ids.episodes[String(e)];
      if (ep && ep.season != null && ep.episode != null) { s = ep.season; abs = ep.absolute; e = ep.episode; }
      else s = 1;
    } else {
      titles = (await Glue.tmdbInfo(tmdbId, isMovie ? "movie" : "tv")).titles;
    }

    var get = client(await auth());
    var entries = await matches(get, titles, tmdbId, isMovie);
    if (!entries.length) return [];

    var lists = await Glue.mapLimit(entries.slice(0, 3), 3, async function (d) {
      var servers = isMovie ? listOf(d.servers || []) : await episodeServers(get, d, s, e, abs);
      var kind = kindOf(d);
      Glue.log(d.id, kind.label, servers.length, "servers");
      function stream(st) {
        return Glue.emit({
          name: "Stardima " + kind.label + " · " + st.host + (st.quality !== "Auto" ? " " + st.quality : ""),
          title: d.title + (isMovie ? "" : " · S" + s + "E" + e),
          url: st.url,
          quality: st.quality,
          provider: st.host,
          language: kind.lang,
          headers: st.headers
        });
      }
      var resolved = await Glue.mapLimit(servers, 5, async function (sv) {
        var label = String(sv.label || "");
        return (/backup/i.test(label) ? Hosts.direct(sv.url, "Backup") : await Hosts.resolve(sv.url, label)).map(stream);
      });
      return [].concat.apply([], resolved.filter(Boolean));
    });
    return [].concat.apply([], lists.filter(Boolean));
  }

  module.exports = { getStreams: getStreams };
})(globalThis);
