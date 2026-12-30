/*
 * Shared glue that turns the URL-based scrapers into Nuvio plugins.
 *
 * - installs globalThis.__http on top of the engine's fetch polyfill
 * - looks the title up on Kitsu (the app sets the global KITSU_ID for anime)
 * - picks the site's slug for those titles + the entry's season
 *
 * Bundled in front of each scraper by build.sh; not a plugin on its own.
 */
var Glue = (function (global) {
  "use strict";

  function log() {
    try { console.log.apply(console, ["[" + (global.SCRAPER_ID || "glue") + "]"].concat([].slice.call(arguments))); } catch (e) {}
  }

  // Set-Cookie values arrive joined with ", " by the polyfill; split them back
  // without breaking "Expires=Thu, 01 Jan …".
  function splitSetCookie(v) {
    if (!v) return [];
    return String(v).split(/,\s*(?=[^;,=\s]+=[^;]*)/);
  }

  global.__http = async function (reqJson) {
    var req = JSON.parse(reqJson);
    var init = { method: req.method || "GET", headers: req.headers || {} };
    if (req.body != null) init.body = req.body;
    if (req.redirect === "manual") init.redirect = "manual";
    var res;
    try {
      res = await fetch(req.url, init);
    } catch (e) {
      return JSON.stringify({ status: 0, body: "", final_url: req.url, headers: {}, error: String(e && e.message || e) });
    }
    var headers = {};
    res.headers.forEach(function (value, name) {
      name = name.toLowerCase();
      headers[name] = name === "set-cookie" ? splitSetCookie(value) : [value];
    });
    var body = await res.text();
    return JSON.stringify({ status: res.status, body: body, final_url: res.url || req.url, headers: headers });
  };

  async function getJson(url) {
    var res = await fetch(url, { headers: { accept: "application/vnd.api+json" } });
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return res.json();
  }

  /**
   * Titles to search the site with, best first, from the Kitsu entry [kitsuId]:
   * romaji (what these sites name their slugs after), canonical, English, then
   * abbreviations, and each again without its season suffix. A Kitsu entry is
   * one season, so [season] is the one its titles name (1 when none do).
   */
  async function kitsuInfo(kitsuId) {
    var a = (await getJson("https://kitsu.app/api/edge/anime/" + encodeURIComponent(kitsuId))).data.attributes;
    var t = a.titles || {};
    var titles = [];
    function add(x) {
      x = String(x || "").trim();
      if (x && /[a-z]/i.test(x) && titles.indexOf(x) < 0) titles.push(x);
    }
    [t.en_jp, a.canonicalTitle, t.en, t.en_us].concat(a.abbreviatedTitles || []).forEach(add);
    var season = 1;
    titles.slice().forEach(function (x) {
      var info = slugSeason(slugify(x));
      if (info.season > season) season = info.season;
      if (info.base !== slugify(x)) add(info.base.replace(/-/g, " "));
    });
    // Kitsu's own slug ("jujutsu-kaisen-tv") as a last resort.
    if (a.slug) add(a.slug.replace(/-(tv|ova|ona|movie)$/, "").replace(/-/g, " "));
    return { titles: titles, season: season, subtype: a.subtype, episodeCount: a.episodeCount, year: Number(String(a.startDate || "").slice(0, 4)) || null };
  }

  function slugify(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/[’'`]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  var SEASON_RE = /-(?:(\d+)(?:st|nd|rd|th)-season|season-(\d+)|s(\d+)|part-(\d+)|(\d+)(?:st|nd|rd|th)?-cour)(?=-|$)/;

  /** A slug's base (season suffix removed) and the season it names (1 when none). */
  function slugSeason(slug) {
    var m = slug.match(SEASON_RE);
    if (!m) return { base: slug, season: 1 };
    var n = Number(m[1] || m[2] || m[3] || m[4] || m[5]) || 1;
    return { base: slug.slice(0, m.index) + slug.slice(m.index + m[0].length), season: n };
  }

  /**
   * Best slug among [candidates] for [titles] and [season], or null.
   * An exact base match beats a prefix match; the right season beats the wrong one.
   */
  function pickSlug(candidates, titles, season) {
    var wanted = titles.map(slugify).filter(Boolean);
    var best = null, bestScore = 0;
    candidates.forEach(function (slug) {
      var info = slugSeason(slug);
      var score = 0;
      wanted.forEach(function (w, i) {
        var s = 0;
        if (info.base === w) s = 100;
        else if (slug === w) s = 95;
        // anime4up adds a short random token to some slugs ("black-clover-fgh").
        else if (/^-[a-z]{2,6}$/.test(info.base.slice(w.length)) && info.base.indexOf(w) === 0) s = 90;
        else if (info.base.indexOf(w + "-") === 0) s = 40;
        else if (w.indexOf(info.base + "-") === 0) s = 30;
        if (s) s -= i; // earlier titles are better
        if (s > score) score = s;
      });
      if (!score) return;
      if (season != null) score += info.season === season ? 20 : -15;
      if (score > bestScore) { bestScore = score; best = slug; }
    });
    return best;
  }

  // ---- Shared by the ani-cli-arabic ports (anime3rb, animeslayer, animeify, hianime, stardima) ----

  var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36";

  /**
   * ani.zip's mappings for the Kitsu entry [kitsuId]: MAL / AniList / TMDB ids, and each
   * episode's TVDB season / episode / absolute number (TMDB usually numbers the same way).
   */
  async function aniZip(kitsuId) {
    var res = await fetch("https://api.ani.zip/mappings?kitsu_id=" + encodeURIComponent(kitsuId));
    if (!res.ok) throw new Error("ani.zip HTTP " + res.status);
    var d = await res.json();
    var m = d.mappings || {};
    var episodes = {};
    Object.keys(d.episodes || {}).forEach(function (k) {
      var e = d.episodes[k] || {};
      if (!/^\d+$/.test(k)) return;
      episodes[k] = { season: e.seasonNumber, episode: e.episodeNumber, absolute: e.absoluteEpisodeNumber };
    });
    return {
      malId: m.mal_id ? String(m.mal_id) : null,
      anilistId: m.anilist_id ? String(m.anilist_id) : null,
      tmdbId: m.themoviedb_id ? String(m.themoviedb_id) : null,
      type: m.type || null,
      episodes: episodes
    };
  }

  /** TMDB's English and original titles and year for a movie / show (needs the TMDB_API_KEY global). */
  async function tmdbInfo(tmdbId, mediaType) {
    if (!global.TMDB_API_KEY) throw new Error("no TMDB_API_KEY");
    var kind = mediaType === "movie" ? "movie" : "tv";
    var res = await fetch("https://api.themoviedb.org/3/" + kind + "/" + encodeURIComponent(tmdbId) + "?api_key=" + global.TMDB_API_KEY);
    if (!res.ok) throw new Error("TMDB HTTP " + res.status);
    var d = await res.json();
    var titles = [];
    [d.title, d.name, d.original_title, d.original_name].forEach(function (t) {
      t = String(t || "").trim();
      if (t && titles.indexOf(t) < 0) titles.push(t);
    });
    return { titles: titles, year: String(d.release_date || d.first_air_date || "").slice(0, 4) };
  }

  /** A comparable form of a title: lowercase letters and digits only. */
  function norm(s) {
    return String(s || "").toLowerCase().replace(/&amp;/g, "&").replace(/[’'`]/g, "").replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
  }

  /** "1080p", "720p", "480p", "360p" from a URL, label or HLS playlist; null when nothing says. */
  function resolution(text) {
    var t = String(text || "").toLowerCase();
    // The width counts too: a wide 1080p film is 1920x800.
    var top = 0;
    t.replace(/resolution=(\d+)x(\d+)/g, function (_, w, h) { top = Math.max(top, Number(h), Math.round(Math.min(w, h * 3) * 9 / 16)); return _; });
    if (top) return top >= 2000 ? "4K" : top >= 1000 ? "1080p" : top >= 700 ? "720p" : top >= 450 ? "480p" : top >= 340 ? "360p" : top + "p";
    var m = t.match(/(?:^|[^0-9])(2160|1080|720|480|360)p?(?:[^0-9]|$)/);
    m = m || t.match(/(?:^|[^0-9])(240|144)p(?:[^0-9]|$)/);
    if (m) return m[1] === "2160" ? "4K" : m[1] + "p";
    if (/\bfhd\b/.test(t)) return "1080p";
    return null;
  }

  function decodeHtml(s) {
    return String(s || "").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  }

  /** The Set-Cookie pairs of [res] as one Cookie header value, merged into [jar] (name → value). */
  function absorbCookies(res, jar) {
    jar = jar || {};
    splitSetCookie(res.headers.get("set-cookie")).forEach(function (c) {
      var pair = c.split(";")[0], i = pair.indexOf("=");
      if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    });
    return jar;
  }

  function cookieHeader(jar) {
    return Object.keys(jar || {}).map(function (k) { return k + "=" + jar[k]; }).join("; ");
  }

  // Dean Edwards' packer: eval(function(p,a,c,k,e,d){…}('payload',62,123,'w|o|r|d|s'.split('|'),0,{}))
  function unpack(source) {
    var start = source.indexOf("eval(function(p,a,c,k,e,d)");
    if (start < 0) return source;
    var m = source.slice(start).match(/\}\s*\(\s*(['"])([\s\S]*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])([\s\S]*?)\5\s*\.split\(\s*['"]\|['"]\s*\)/);
    if (!m) return source;
    var payload = m[2].replace(/\\'/g, "'").replace(/\\"/g, '"'), base = Number(m[3]), count = Number(m[4]);
    var words = m[6].split("|");
    var digits = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    function encode(n) {
      var out = "";
      do { out = digits[n % base] + out; n = Math.floor(n / base); } while (n > 0);
      return out;
    }
    var dict = {};
    for (var i = count - 1; i >= 0; i--) if (words[i]) dict[encode(i)] = words[i];
    return source.slice(0, start) + payload.replace(/\b\w+\b/g, function (w) { return Object.prototype.hasOwnProperty.call(dict, w) ? dict[w] : w; });
  }

  /**
   * Runs [fn] in [ms] unless the returned function is called first. The app's engine waits for every
   * started timer before it returns the streams, cleared or not, so this sleeps in short steps.
   */
  function after(ms, fn) {
    var end = Date.now() + ms, live = true;
    (function tick() {
      if (!live) return;
      var left = end - Date.now();
      if (left <= 0) { live = false; fn(); return; }
      setTimeout(tick, Math.min(left, 250));
    })();
    return function () { live = false; };
  }

  /** fetch with a time limit ([ms], default 8 s), so one slow host can't use up the plugin's 30 s. */
  function fetchT(url, init, ms) {
    var c = new AbortController();
    var cancel = after(ms || 8000, function () { c.abort(); });
    return fetch(url, Object.assign({}, init || {}, { signal: c.signal })).finally(cancel);
  }

  /** Shows [stream] in the app right away, where it can (getStreams still returns the full list). */
  function emit(stream) {
    if (typeof global.onStream === "function") global.onStream(stream);
    return stream;
  }

  /** Runs [fn] over [items] with at most [limit] at once; failures become null. */
  async function mapLimit(items, limit, fn) {
    var out = new Array(items.length), next = 0;
    async function worker() {
      while (next < items.length) {
        var i = next++;
        try { out[i] = await fn(items[i], i); } catch (e) { log("failed:", e && e.message || e); out[i] = null; }
      }
    }
    var workers = [];
    for (var w = 0; w < Math.min(limit, items.length); w++) workers.push(worker());
    await Promise.all(workers);
    return out;
  }

  return {
    log: log,
    kitsuInfo: kitsuInfo,
    slugify: slugify,
    slugSeason: slugSeason,
    pickSlug: pickSlug,
    UA: UA,
    aniZip: aniZip,
    tmdbInfo: tmdbInfo,
    norm: norm,
    resolution: resolution,
    decodeHtml: decodeHtml,
    absorbCookies: absorbCookies,
    cookieHeader: cookieHeader,
    unpack: unpack,
    after: after,
    emit: emit,
    fetchT: fetchT,
    mapLimit: mapLimit
  };
})(globalThis);
