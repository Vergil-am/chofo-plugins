// Built by build.sh: edit src/, not this file.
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

/*
 * Anime4up (animee4up.com) episode scraper — QuickJS-friendly (no DOM, no fetch).
 *
 * Same host contract as witanime-scraper.js:
 *   globalThis.__http(requestJson) -> responseJson (string or Promise<string>)
 *
 *   requestJson  = {"url","method","headers","body","redirect"?}
 *   responseJson = {"status","body","final_url","headers":{"location":[...],...}}
 *
 * "redirect" is optional: "follow" (default) or "manual". Manual is only needed
 * for downloads; if your bridge ignores it, `final_url` still points at the file.
 *
 * Usage:
 *   const ep = await Anime4up.scrapeUrl(url);              // links only
 *   const ep = await Anime4up.scrapeUrl(url, { resolveEmbeds: true });
 *   const s  = await Anime4up.resolvePlay(ep.servers[0].play_url);
 *
 * megamax.me is a mirror aggregator; resolveMegamax() (also reached through
 * resolvePlay for megamax URLs) returns per-quality third-party mirrors. Set
 * { resolveMirrors: true } to turn the cheap ones (mp4upload, mixdrop, vidara)
 * into direct MP4/HLS URLs. The result carries `best` (highest-quality direct)
 * and `qualities[].mirrors[]` (the full list).
 *
 * IMPORTANT: mixdrop/mxcontent signs the direct MP4 to the User-Agent used to
 * extract it. Play media with the same UA the scraper sent (see USER_AGENT /
 * `user_agent` in the result), otherwise the CDN answers 403.
 */
(function (global) {
  "use strict";

  var TOKEN_RE = /^[a-f0-9]{64}$/;
  var DEFAULT_UA =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function merge() {
    var out = {}, i, k, src;
    for (i = 0; i < arguments.length; i++) {
      src = arguments[i];
      if (!src) continue;
      for (k in src) if (has(src, k)) out[k] = src[k];
    }
    return out;
  }

  function makeContext(options) {
    options = options || {};
    return {
      userAgent: options.userAgent || DEFAULT_UA,
      cookieHeader: options.cookieHeader || "",
      manageCookies: !!options.manageCookies,
      jar: {},
      referer: options.referer || "https://animee4up.com/"
    };
  }

  function jarHeader(ctx) {
    var parts = [], k;
    for (k in ctx.jar) if (has(ctx.jar, k)) parts.push(k + "=" + ctx.jar[k]);
    return parts.join("; ");
  }

  function absorbCookies(ctx, res) {
    var h = res.headers || {};
    var sc = h["set-cookie"] || h["Set-Cookie"];
    if (!sc) return;
    var list = Array.isArray(sc) ? sc : [sc];
    for (var i = 0; i < list.length; i++) {
      if (typeof list[i] !== "string") continue;
      var first = list[i].split(";")[0];
      var eq = first.indexOf("=");
      if (eq <= 0) continue;
      var name = first.slice(0, eq).trim();
      var value = first.slice(eq + 1).trim();
      if (/max-age=0/i.test(list[i]) || value === "") delete ctx.jar[name];
      else ctx.jar[name] = value;
    }
  }

  async function request(url, opts, ctx) {
    opts = opts || {};
    if (typeof global.__http !== "function") {
      throw new Error("__http bridge is not installed");
    }
    var headers = merge(
      { "user-agent": ctx.userAgent, "accept-language": "ar,en;q=0.9" },
      opts.headers
    );
    if (ctx.cookieHeader) headers["cookie"] = ctx.cookieHeader;
    else {
      var c = jarHeader(ctx);
      if (c) headers["cookie"] = c;
    }
    var payload = {
      url: url,
      method: opts.method || "GET",
      headers: headers,
      body: opts.body == null ? null : opts.body
    };
    if (opts.redirect) payload.redirect = opts.redirect;
    var raw = await global.__http(JSON.stringify(payload));
    var res = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!res || typeof res !== "object") throw new Error("bad __http response");
    res.status = Number(res.status || 0);
    res.body = res.body == null ? "" : String(res.body);
    res.headers = res.headers || {};
    if (ctx.manageCookies) absorbCookies(ctx, res);
    return res;
  }

  function mediaUrl(pageUrl) {
    var u = String(pageUrl || "").split("#")[0];
    return u + (u.indexOf("?") >= 0 ? "&" : "?") + "a4sl_media=1";
  }

  function formBody(obj) {
    var parts = [], k;
    for (k in obj) if (has(obj, k)) {
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(obj[k]));
    }
    return parts.join("&");
  }

  function stripTags(html) {
    return String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&#8211;/g, "-")
      .replace(/\s+/g, " ")
      .trim();
  }

  function headerValue(headers, name) {
    var v = headers && (headers[name] || headers[name.toLowerCase()]);
    if (Array.isArray(v)) return v.join(", ");
    return v == null ? "" : String(v);
  }

  function meta(html, names) {
    for (var i = 0; i < names.length; i++) {
      var re = new RegExp(
        '<meta[^>]+(?:property|name)=["\']' + names[i] + '["\'][^>]*content=["\']([^"\']*)',
        "i"
      );
      var m = html.match(re);
      if (m) return m[1];
    }
    return "";
  }

  function extractEpisodeId(html) {
    var m =
      html.match(/const\s+episodeId\s*=\s*(\d+)/) ||
      html.match(/episodeId\s*[:=]\s*["']?(\d+)/) ||
      html.match(/data-ep=["'](\d+)["']/);
    return m ? m[1] : "";
  }

  function parseServers(html) {
    var out = [];
    var re = /<li[^>]*data-watch=["']([a-f0-9]{64})["'][^>]*>([\s\S]*?)<\/li>/gi;
    var m;
    while ((m = re.exec(html))) {
      var token = m[1];
      var inner = m[2];
      var nameMatch =
        inner.match(/class=["'][^"']*watch-server-name[^"']*["'][^>]*>([^<]+)/i) ||
        inner.match(/aria-label=["']تشغيل سيرفر\s+([^"']+)["']/i);
      var qualityMatch = inner.match(
        /class=["'][^"']*quality[^"']*["'][^>]*>([^<]*)</i
      );
      out.push({
        name: nameMatch ? nameMatch[1].trim() : "",
        quality: qualityMatch ? qualityMatch[1].trim() : "",
        token: token
      });
    }
    return out;
  }

  function parseDownloads(html, pageUrl, episodeId) {
    var out = [];
    var rows = html.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var tm = row.match(/data-a4sl-download=["']([a-f0-9]{64})["']/i);
      if (!tm) continue;
      var text = stripTags(row);
      var host = (text.match(/تحميل\s+([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i) || [])[1] || "";
      var quality =
        (text.match(/\b(4K|FHD|HD|SD|1080p|720p|480p|360p)\b/i) || [])[1] || "";
      out.push({
        host: host,
        quality: quality.toUpperCase(),
        label: text,
        lang: /مدبلج/.test(text) ? "dub" : "sub",
        token: tm[1],
        page_url: pageUrl,
        episode_id: episodeId
      });
    }
    return out;
  }

  async function fetchMedia(pageUrl, episodeId, kind, token, ctx) {
    return request(
      mediaUrl(pageUrl),
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
          referer: pageUrl,
          origin: "https://animee4up.com"
        },
        body: formBody({ ep: episodeId, kind: kind, id: token })
      },
      ctx
    );
  }

  async function scrapeUrl(url, options) {
    options = options || {};
    var ctx = makeContext(options);
    var pageUrl = String(url || "").split("#")[0];
    var result = {
      ok: false,
      page_url: pageUrl,
      page_status: 0,
      episode_id: "",
      title: "",
      servers: [],
      downloads: []
    };

    var page = await request(
      pageUrl,
      { headers: { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" } },
      ctx
    );
    result.page_status = page.status;
    if (page.status !== 200) {
      result.error = "page_http_" + page.status;
      return result;
    }

    var html = page.body;
    var episodeId = extractEpisodeId(html);
    result.episode_id = episodeId;
    result.title =
      meta(html, ["og:title", "twitter:title"]) ||
      (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] ||
      "";
    if (!episodeId) {
      result.error = "episode_id_missing";
      return result;
    }

    var servers = parseServers(html);
    var downloads = parseDownloads(html, pageUrl, episodeId);
    result.downloads = downloads;

    for (var i = 0; i < servers.length; i++) {
      var server = servers[i];
      var item = merge(server, { page_url: pageUrl, episode_id: episodeId });
      if (options.resolveServers === false) {
        result.servers.push(item);
        continue;
      }
      try {
        var r = await fetchMedia(pageUrl, episodeId, "watch", server.token, ctx);
        if (r.status === 200) {
          var data = JSON.parse(r.body);
          item.play_url = data.play || "";
        } else {
          item.play_status = r.status;
        }
      } catch (e) {
        item.play_error = String(e && e.message || e);
      }
      result.servers.push(item);
    }

    if (options.resolveEmbeds) {
      for (var j = 0; j < result.servers.length; j++) {
        var srv = result.servers[j];
        if (!srv.play_url) continue;
        try {
          var resolveOpts = merge(options, { referer: pageUrl });
          // With resolveEmbeds, megamax is worth resolving to a direct mirror
          // by default; pass { resolveMirrors: false } to keep it cheap.
          if (
            options.resolveEmbeds &&
            options.resolveMirrors == null &&
            /megamax\.me/i.test(srv.play_url)
          ) {
            resolveOpts.resolveMirrors = true;
          }
          var resolved = await resolvePlay(srv.play_url, resolveOpts, ctx);
          srv.type = resolved.type;
          srv.final_url = resolved.final_url;
          srv.stream_url = resolved.stream_url || null;
          srv.variants = resolved.variants || [];
          srv.direct_urls = resolved.direct_urls || [];
          if (resolved.qualities) srv.qualities = resolved.qualities;
          if (resolved.token) srv.token = resolved.token;
          if (resolved.user_agent) srv.user_agent = resolved.user_agent;
          if (resolved.best) srv.best = resolved.best;
          if (resolved.error) srv.resolve_error = resolved.error;
        } catch (e2) {
          srv.resolve_error = String(e2 && e2.message || e2);
        }
      }
    }

    result.ok = result.servers.length > 0;
    if (!result.ok) result.error = "no_servers";
    return result;
  }

  function hostOf(url) {
    var m = String(url || "").match(/^https?:\/\/([^\/?#]+)/i);
    return m ? m[1].toLowerCase() : "";
  }

  function absolutize(base, rel) {
    if (!rel) return rel;
    if (/^https?:\/\//i.test(rel)) return rel;
    if (rel.indexOf("//") === 0) return "https:" + rel;
    var origin = (String(base).match(/^https?:\/\/[^\/]+/i) || [""])[0];
    if (rel.charAt(0) === "/") return origin + rel;
    var dir = String(base).replace(/[?#].*$/, "").replace(/[^\/]*$/, "");
    return dir + rel;
  }

  function parseVariants(playlist, baseUrl) {
    var out = [];
    var lines = String(playlist || "").split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (line.indexOf("#EXT-X-STREAM-INF:") !== 0) continue;
      var bw = (line.match(/BANDWIDTH=(\d+)/i) || [])[1];
      var res = (line.match(/RESOLUTION=([0-9x]+)/i) || [])[1];
      var next = "";
      for (var j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() && lines[j].trim().charAt(0) !== "#") {
          next = lines[j].trim();
          break;
        }
      }
      if (next) {
        out.push({
          bandwidth: bw ? Number(bw) : null,
          resolution: res || null,
          url: absolutize(baseUrl, next)
        });
      }
    }
    return out;
  }

  function extractGeneric(html, baseUrl) {
    var out = [];
    var flat = String(html || "").replace(/\\\//g, "/");
    var pats = [
      /["']([^"']+\.m3u8(?:\?[^"']*)?)["']/gi,
      /["']([^"']+\.mp4(?:\?[^"']*)?)["']/gi
    ];
    for (var p = 0; p < pats.length; p++) {
      var m;
      pats[p].lastIndex = 0;
      while ((m = pats[p].exec(flat))) {
        var u = absolutize(baseUrl, m[1]);
        // Skip page titles/markup that merely end in .mp4
        if (/\s|\[|\]/.test(u)) continue;
        if (out.indexOf(u) < 0) out.push(u);
      }
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * megamax.me
   *
   * megamax is a mirror aggregator, not a video host. Its player page is a
   * Vue/Inertia app; the real stream list is in the "streams" prop, which the
   * initial HTML does not ship. A partial Inertia reload returns it as JSON:
   *
   *   GET /iframe/{hashId}
   *   X-Inertia: true
   *   X-Inertia-Version: <version from data-page>
   *   X-Inertia-Partial-Component: files/mirror/video
   *   X-Inertia-Partial-Data: streams
   *
   * -> {props:{streams:{token,data:[{label,resolution,size,mirrors:[...]}]}}}
   *
   * Each quality then points at third-party hosts (mp4upload, mixdrop, voe,
   * vidara, savefiles, ...). We resolve the cheap ones to a direct URL and
   * leave the rest as embed links.
   * ------------------------------------------------------------------ */

  function megamaxHashId(url) {
    var m = String(url || "").match(/\/(?:iframe|e|d|f)\/([A-Za-z0-9]+)/);
    if (m) return m[1];
    var tail = String(url || "").replace(/[?#].*$/, "").split("/").filter(Boolean).pop();
    return /^[A-Za-z0-9]+$/.test(tail || "") ? tail : "";
  }

  function parseInertiaPage(html) {
    var m = String(html || "").match(
      /<script[^>]*data-page=["']app["'][^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/i
    );
    if (!m) {
      m = String(html || "").match(
        /<script[^>]*type=["']application\/json["'][^>]*data-page=["']app["'][^>]*>([\s\S]*?)<\/script>/i
      );
    }
    if (!m) return null;
    try {
      return JSON.parse(m[1]);
    } catch (e) {
      return null;
    }
  }

  function parseSize(n) {
    if (typeof n !== "number" || !isFinite(n)) return null;
    var mb = n / (1024 * 1024);
    return Math.round(mb * 10) / 10;
  }

  // Classic Dean Edwards p,a,c,k,e,d unpacker, used by mixdrop's inline
  // `eval(function(p,a,c,k,e,d){...}('payload',N,N,'dict'.split('|')))`.
  function unpackPacker(js) {
    var m = String(js || "").match(
      /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\)/i
    );
    if (!m) return "";
    var p = m[1];
    var base = Number(m[2]) || 10;
    var count = Number(m[3]) || 0;
    var words = m[4].split("|");
    while (count--) {
      if (words[count]) {
        p = p.replace(
          new RegExp("\\b" + count.toString(base) + "\\b", "g"),
          words[count]
        );
      }
    }
    return p;
  }

  function originOf(url) {
    var m = String(url || "").match(/^https?:\/\/[^\/?#]+/i);
    return m ? m[0] : "";
  }

  async function resolveMegamax(playUrl, options, sharedCtx) {
    options = options || {};
    var ctx = sharedCtx || makeContext(options);
    var referer = options.referer || "https://animee4up.com/";
    var hashId = megamaxHashId(playUrl);

    var out = {
      type: "mirrors",
      url: playUrl,
      final_url: playUrl,
      status: 0,
      host: "megamax.me",
      hash_id: hashId,
      title: "",
      poster: "",
      token: "",
      qualities: [],
      direct_urls: [],
      user_agent: ctx.userAgent
    };
    if (!hashId) {
      out.error = "megamax_hash_missing";
      return out;
    }

    var pageUrl = "https://megamax.me/iframe/" + hashId;
    var page = await request(
      pageUrl,
      {
        headers: {
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          referer: referer
        },
        redirect: "follow"
      },
      ctx
    );
    out.status = page.status;
    out.final_url = page.final_url || pageUrl;
    if (page.status !== 200) {
      out.error = "page_http_" + page.status;
      return out;
    }

    var info = parseInertiaPage(page.body) || {};
    var props = info.props || {};
    var video = props.video || {};
    out.title = video.name || "";
    out.poster = video.poster ? "https://cdn.cdn777-rock.xyz/" + video.poster : "";

    var streams = props.streams;
    if (!streams && info.version && info.component) {
      var partial = await request(
        pageUrl,
        {
          headers: {
            accept: "text/html, application/xhtml+xml",
            "x-inertia": "true",
            "x-inertia-version": info.version,
            "x-inertia-partial-component": info.component,
            "x-inertia-partial-data": "streams",
            referer: referer
          }
        },
        ctx
      );
      if (partial.status === 200) {
        try {
          var parsed = JSON.parse(partial.body);
          streams = (parsed.props || {}).streams;
        } catch (e) {
          out.error = "streams_json_invalid";
        }
      } else {
        out.error = "streams_http_" + partial.status;
      }
    }

    if (!streams) {
      if (!out.error) out.error = "streams_missing";
      return out;
    }
    if (streams.status && streams.status !== "success") {
      out.error = "streams_" + streams.status;
      out.message = streams.msg || "";
      return out;
    }

    out.token = streams.token || "";
    var list = streams.data || [];
    var prefer = options.mirrorDrivers || ["mp4upload", "mixdrop", "vidara"];
    var resolveMirrors = !!options.resolveMirrors;
    var resolveAll = !!options.resolveAllMirrors;

    for (var i = 0; i < list.length; i++) {
      var q = list[i] || {};
      var mirrors = [];
      var srcMirrors = q.mirrors || [];
      for (var j = 0; j < srcMirrors.length; j++) {
        var mm = srcMirrors[j] || {};
        mirrors.push({
          driver: mm.driver || "",
          url: absolutize(pageUrl, mm.link || ""),
          uploaded_at: mm.uploaded_at || null
        });
      }
      var quality = {
        label: q.label || "",
        resolution: q.resolution || "",
        size_mb: parseSize(q.size),
        hash_id: q.hashId || "",
        mirrors: mirrors
      };

      if (resolveMirrors) {
        var order = resolveAll ? mirrors.slice() : orderedMirrors(mirrors, prefer);
        var attempts = resolveAll ? order.length : Math.min(order.length, options.mirrorAttempts || 2);
        for (var k = 0; k < attempts; k++) {
          var mirror = order[k];
          if (!mirror.url) continue;
          try {
            var rr = await resolveMirror(mirror.url, options, ctx);
            mirror.status = rr.status;
            mirror.type = rr.type;
            if (rr.stream_url) mirror.stream_url = rr.stream_url;
            if (rr.error) mirror.error = rr.error;
            if (rr.stream_url) {
              out.direct_urls.push(rr.stream_url);
              if (options.onMirror) options.onMirror(quality, mirror);
              if (!resolveAll) break;
            }
          } catch (e) {
            mirror.error = String((e && e.message) || e);
          }
        }
      }
      out.qualities.push(quality);
    }

    if (out.direct_urls.length) {
      for (var bi = 0; bi < out.qualities.length; bi++) {
        for (var bj = 0; bj < out.qualities[bi].mirrors.length; bj++) {
          var bm = out.qualities[bi].mirrors[bj];
          if (bm.stream_url) {
            out.best = {
              label: out.qualities[bi].label,
              resolution: out.qualities[bi].resolution,
              driver: bm.driver,
              stream_url: bm.stream_url,
              user_agent: ctx.userAgent
            };
            break;
          }
        }
        if (out.best) break;
      }
    }

    return out;
  }

  function orderedMirrors(mirrors, prefer) {
    var out = [];
    for (var p = 0; p < prefer.length; p++) {
      for (var i = 0; i < mirrors.length; i++) {
        if (
          String(mirrors[i].driver || "").toLowerCase() ===
            String(prefer[p] || "").toLowerCase() &&
          out.indexOf(mirrors[i]) < 0
        ) {
          out.push(mirrors[i]);
        }
      }
    }
    for (var j = 0; j < mirrors.length; j++) {
      if (out.indexOf(mirrors[j]) < 0) out.push(mirrors[j]);
    }
    return out;
  }

  async function resolveMirror(mirrorUrl, options, sharedCtx) {
    options = options || {};
    var ctx = sharedCtx || makeContext(options);
    var url = absolutize("https://megamax.me/", mirrorUrl);
    var host = hostOf(url);
    var out = { type: "embed", url: url, status: 0, stream_url: null, direct_urls: [], user_agent: ctx.userAgent };
    var res, body;

    if (/vidara|vidaraa/i.test(host)) {
      var filecode = (url.replace(/[?#].*$/, "").split("/").filter(Boolean).pop() || "");
      var origin = originOf(url) || "https://" + host;
      res = await request(
        origin + "/api/stream",
        {
          method: "POST",
          headers: {
            accept: "application/json, text/plain, */*",
            "content-type": "application/json",
            origin: origin,
            referer: url
          },
          body: JSON.stringify({ filecode: filecode, device: "web", codecs: ["av1", "h265"] })
        },
        ctx
      );
      out.status = res.status;
      if (res.status === 200) {
        try {
          var vj = JSON.parse(res.body);
          if (vj.streaming_url) {
            out.type = /\.m3u8(\?|$)/i.test(vj.streaming_url) ? "hls" : "mp4";
            out.stream_url = vj.streaming_url;
            out.title = vj.title || "";
            out.subtitles = vj.subtitles || [];
            return out;
          }
        } catch (e) {
          out.error = "vidara_json_invalid";
          return out;
        }
      }
      out.error = "vidara_http_" + res.status;
      return out;
    }

    res = await request(
      url,
      {
        headers: {
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          referer: "https://megamax.me/"
        },
        redirect: "follow"
      },
      ctx
    );
    out.status = res.status;
    body = res.body || "";

    if (res.status !== 200) {
      out.error = "http_" + res.status;
      return out;
    }

    var finalUrl = res.final_url || url;

    // mixdrop ships a packed eval that assigns MDCore.wurl to a signed MP4.
    if (/mixdrop|mxdrop/i.test(host) || body.indexOf("MDCore") >= 0) {
      var unpacked = unpackPacker(body);
      var wurl =
        (unpacked.match(/MDCore\.wurl\s*=\s*["']([^"']+)["']/i) || [])[1] ||
        (body.match(/MDCore\.wurl\s*=\s*["']([^"']+)["']/i) || [])[1] ||
        "";
      if (wurl) {
        out.type = /\.m3u8(\?|$)/i.test(wurl) ? "hls" : "mp4";
        out.stream_url = absolutize(finalUrl, wurl);
        return out;
      }
    }

    if (/^#EXTM3U/m.test(body)) {
      out.type = "hls";
      out.stream_url = finalUrl;
      out.variants = parseVariants(body, finalUrl);
      return out;
    }

    var generic = extractGeneric(body, finalUrl);
    if (generic.length) {
      out.type = /\.m3u8(\?|$)/i.test(generic[0]) ? "hls" : "mp4";
      out.stream_url = generic[0];
      out.direct_urls = generic;
      return out;
    }

    out.final_url = finalUrl;
    return out;
  }

  async function resolvePlay(playUrl, options, sharedCtx) {
    options = options || {};
    if (/megamax\.me/i.test(hostOf(playUrl))) {
      return resolveMegamax(playUrl, options, sharedCtx || makeContext(options));
    }
    var ctx = sharedCtx || makeContext(options);
    var referer = options.referer || "https://animee4up.com/";
    var host = hostOf(playUrl);
    var res = await request(
      playUrl,
      {
        headers: {
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          referer: referer
        },
        redirect: "follow"
      },
      ctx
    );
    var body = res.body;
    var finalUrl = res.final_url || playUrl;
    var out = { type: "embed", url: finalUrl, final_url: finalUrl, status: res.status, direct_urls: [] };

    if (res.status !== 200) {
      out.error = "http_" + res.status;
      return out;
    }

    // HLS playlist returned directly.
    if (/^\s*#EXTM3U/i.test(body) || /vnd\.apple\.mpegurl/i.test(headerValue(res.headers, "content-type"))) {
      out.type = "hls";
      out.stream_url = finalUrl;
      out.variants = parseVariants(body, finalUrl);
      return out;
    }

    // VnxPlayer (the site's own anime4up1/2/3 mirrors) embeds the signed
    // playlist in an inline script as `let streamUrl = "..."`.
    var sm =
      body.match(/streamUrl\s*=\s*["']([^"']+)["']/i) ||
      body.match(/diagnosticDirectStreamUrl\s*=\s*["']([^"']+)["']/i);
    if (sm && /^https?:\/\//i.test(sm[1])) {
      var streamUrl = sm[1];
      var pl = await request(
        streamUrl,
        { headers: { accept: "*/*", referer: finalUrl }, redirect: "follow" },
        ctx
      );
      if (pl.status === 200 && /^\s*#EXTM3U/i.test(pl.body)) {
        out.type = "hls";
        out.stream_url = pl.final_url || streamUrl;
        out.variants = parseVariants(pl.body, out.stream_url);
        return out;
      }
      out.type = "hls";
      out.stream_url = streamUrl;
      return out;
    }

    // mp4upload / vk / generic direct media in the embed page.
    var generic = extractGeneric(body, finalUrl);
    if (generic.length) {
      out.direct_urls = generic;
      out.type = /\.m3u8(\?|$)/i.test(generic[0]) ? "hls" : "mp4";
      out.stream_url = generic[0];
      return out;
    }

    // Last resort: an iframe inside the player page (ignore empty/about:blank).
    var iframe = body.match(/<iframe[^>]+src=["']([^"']+)["']/i);
    if (iframe && !/^about:blank/i.test(iframe[1]) && iframe[1].indexOf("about:") !== 0) {
      out.type = "iframe";
      out.iframe_url = absolutize(finalUrl, iframe[1]);
      return out;
    }

    out.host = host;
    return out;
  }

  async function resolveDownload(download, options, sharedCtx) {
    options = options || {};
    var ctx = sharedCtx || makeContext(options);
    var res = await request(
      mediaUrl(download.page_url),
      {
        method: "POST",
        redirect: "manual",
        headers: {
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
          referer: download.page_url
        },
        body: formBody({
          ep: download.episode_id,
          kind: "download",
          id: download.token
        })
      },
      ctx
    );
    var loc = res.headers.location;
    if (Array.isArray(loc)) loc = loc[0];
    return {
      status: res.status,
      url: loc || res.final_url || "",
      host: download.host
    };
  }

  global.Anime4up = {
    HOST: "https://animee4up.com",
    USER_AGENT: DEFAULT_UA,
    scrapeUrl: scrapeUrl,
    resolvePlay: resolvePlay,
    resolveMegamax: resolveMegamax,
    resolveMirror: resolveMirror,
    resolveDownload: resolveDownload,
    extractEpisodeId: extractEpisodeId,
    parseServers: parseServers,
    parseDownloads: parseDownloads
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

/*
 * Nuvio plugin entry for anime4up-scraper.js (bundled before this file).
 * Kitsu id (global KITSU_ID) → animee4up.com anime page → episode page → playable servers.
 */
(function (global) {
  "use strict";

  var HOST = "https://animee4up.com";
  var UA = Anime4up.USER_AGENT;

  async function get(url, referer) {
    var res = await fetch(url, { headers: { "user-agent": UA, "accept-language": "ar,en;q=0.9", referer: referer || HOST + "/" } });
    return { status: res.status, body: await res.text(), url: res.url || url };
  }

  function animeSlugs(html) {
    var out = [];
    var re = /href=["']https?:\/\/(?:www\.)?animee4up\.com\/anime\/([^\/"'?#]+)\/?["']/gi, m;
    while ((m = re.exec(html))) {
      var slug = decodeURIComponent(m[1]).toLowerCase();
      if (out.indexOf(slug) < 0) out.push(slug);
    }
    return out;
  }

  /** {number → episode URL} from an anime page. */
  function episodeLinks(html) {
    var map = {}, first = null;
    var re = /href=["'](https?:\/\/(?:www\.)?animee4up\.com\/episode\/[^"']+)["']/gi, m;
    while ((m = re.exec(html))) {
      var url = m[1];
      var decoded = url;
      try { decoded = decodeURIComponent(url); } catch (e) {}
      if (!first) first = url;
      var n = decoded.match(/الحلقة-(\d+)/);
      if (n && !map[n[1]]) map[n[1]] = url;
    }
    return { byNumber: map, first: first };
  }

  async function findAnime(info, season, isMovie) {
    for (var i = 0; i < info.titles.length; i++) {
      var q = info.titles[i];
      var res = await get(HOST + "/?search_param=animes&s=" + encodeURIComponent(q));
      if (res.status !== 200) { Glue.log("search", q, "→ HTTP", res.status); continue; }
      var slugs = animeSlugs(res.body);
      var slug = Glue.pickSlug(slugs, info.titles, isMovie ? null : season);
      Glue.log("search", JSON.stringify(q), "→", slugs.length, "results, picked", slug);
      if (slug) return slug;
    }
    return null;
  }

  async function episodeUrl(kitsuId, mediaType, episode) {
    var info = await Glue.kitsuInfo(kitsuId);
    var isMovie = mediaType === "movie" || info.subtype === "movie";
    Glue.log("kitsu", kitsuId, "season", info.season, "titles:", info.titles.join(" | "));
    var slug = await findAnime(info, info.season, isMovie);
    if (!slug) return null;
    var page = await get(HOST + "/anime/" + encodeURIComponent(slug) + "/");
    if (page.status !== 200) { Glue.log("anime page HTTP", page.status); return null; }
    var eps = episodeLinks(page.body);
    if (isMovie) return eps.first;

    // A Kitsu entry is one season, numbered from 1, like the site's pages.
    var tries = [episode || 1];
    var maxPages = Number((page.body.match(/data-max-pages=["'](\d+)/) || [])[1]) || 1;
    for (var i = 0; i < tries.length; i++) {
      var found = await findEpisode(slug, eps, maxPages, tries[i]);
      if (found) {
        Glue.log("episode", tries[i], "of", slug);
        return found;
      }
    }
    Glue.log("no episode", tries.join("/"), "on", slug);
    return null;
  }

  /**
   * Long shows are paginated newest first (~40 a page, with gaps), and page 1 also
   * pins episode 1. Guess the page from page 1's numbers, then walk toward [n].
   */
  async function findEpisode(slug, firstPage, maxPages, n) {
    if (firstPage.byNumber[n]) return firstPage.byNumber[n];
    var nums = numbersOf(firstPage);
    if (maxPages < 2 || !nums.length || n > nums[0]) return null;
    var per = nums.length;
    var p = Math.min(maxPages, Math.max(2, 1 + Math.floor((nums[0] - n) / per)));
    var seen = {};
    for (var step = 0; step < 6 && !seen[p]; step++) {
      seen[p] = true;
      var res = await get(HOST + "/anime/" + encodeURIComponent(slug) + "/page/" + p + "/");
      if (res.status !== 200) return null;
      var eps = episodeLinks(res.body);
      if (eps.byNumber[n]) return eps.byNumber[n];
      var pn = numbersOf(eps);
      if (!pn.length) return null;
      if (n > pn[0]) p = Math.max(2, p - Math.max(1, Math.floor((n - pn[0]) / per)));
      else if (n < pn[pn.length - 1]) p = Math.min(maxPages, p + Math.max(1, Math.floor((pn[pn.length - 1] - n) / per)));
      else return null; // inside this page's range but missing
    }
    return null;
  }

  /** Episode numbers on a page, newest first, without the pinned episode 1. */
  function numbersOf(eps) {
    return Object.keys(eps.byNumber).map(Number).filter(function (x) { return x !== 1; })
      .sort(function (a, b) { return b - a; });
  }

  async function playUrl(server, pageUrl, episodeId) {
    var u = pageUrl + (pageUrl.indexOf("?") >= 0 ? "&" : "?") + "a4sl_media=1";
    var res = await fetch(u, {
      method: "POST",
      headers: {
        "user-agent": UA,
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        referer: pageUrl,
        origin: HOST
      },
      body: "ep=" + encodeURIComponent(episodeId) + "&kind=watch&id=" + encodeURIComponent(server.token)
    });
    if (res.status !== 200) throw new Error("media HTTP " + res.status);
    return (await res.json()).play || "";
  }

  function heightOf(resolution) {
    var m = String(resolution || "").match(/x(\d+)/);
    return m ? m[1] + "p" : null;
  }

  /** The server's streams, each shown in the app as it's made; [shown] has the ones that already were. */
  function streamsFor(server, resolved, title, shown) {
    var out = [];
    function push(url, quality, extra, referer) {
      if (!url || !/^https?:/i.test(url)) return;
      var stream = {
        name: "Anime4up " + server.name + (extra ? " · " + extra : ""),
        title: title,
        url: url,
        quality: quality || "Auto",
        provider: server.name,
        headers: { "User-Agent": UA, Referer: referer || resolved.final_url || HOST + "/" }
      };
      out.push(stream);
      if (!shown[url]) { shown[url] = true; Glue.emit(stream); }
    }
    if (resolved.type === "mirrors") {
      (resolved.qualities || []).forEach(function (q) {
        q.mirrors.forEach(function (m) {
          if (m.stream_url) push(m.stream_url, heightOf(q.resolution) || q.label, m.driver, m.url);
        });
      });
      return out;
    }
    if (resolved.type === "hls" || resolved.type === "mp4") {
      var top = (resolved.variants || []).map(function (v) { return heightOf(v.resolution); }).filter(Boolean).pop();
      push(resolved.stream_url, top || (/[a-z0-9]/i.test(server.quality) ? server.quality : null), resolved.type === "hls" ? "HLS" : null);
    }
    return out;
  }

  // The engine stops a plugin after 30 s; servers still resolving by then are dropped.
  var BUDGET_MS = 24000;

  function within(ms, promise, fallback) {
    return Promise.race([promise, new Promise(function (resolve) { setTimeout(function () { resolve(fallback); }, Math.max(0, ms)); })]);
  }

  async function getStreams(id, mediaType, season, episode) {
    var started = Date.now();
    if (!global.KITSU_ID) { Glue.log("not anime from Kitsu (no KITSU_ID): skipped"); return []; }
    var url = await episodeUrl(global.KITSU_ID, mediaType, episode);
    if (!url) return [];
    var page = await Anime4up.scrapeUrl(url, { resolveServers: false });
    if (!page.ok) { Glue.log("scrape failed:", page.error); return []; }
    Glue.log(page.servers.length, "servers on", page.title);

    var lists = await Promise.all(page.servers.map(function (server) {
      return within(BUDGET_MS - (Date.now() - started), resolveServer(server, page), []).then(function (r) {
        if (r.length === 0 && Date.now() - started >= BUDGET_MS) Glue.log(server.name, "dropped: out of time");
        return r;
      });
    }));
    return [].concat.apply([], lists);
  }

  async function resolveServer(server, page) {
    var shown = {};
    try {
      var play = await playUrl(server, page.page_url, page.episode_id);
      if (!play) return [];
      var resolved = await Anime4up.resolvePlay(play, {
        referer: page.page_url,
        resolveMirrors: true,
        onMirror: function (quality, mirror) {
          streamsFor(server, { type: "mirrors", qualities: [{ label: quality.label, resolution: quality.resolution, mirrors: [mirror] }] }, page.title, shown);
        }
      });
      var found = streamsFor(server, resolved, page.title, shown);
      Glue.log(server.name, "→", resolved.type, found.length ? found.length + " stream(s)" : "(not playable" + (resolved.error ? ": " + resolved.error : "") + ")");
      return found;
    } catch (e) {
      Glue.log(server.name, "failed:", e && e.message || e);
      return [];
    }
  }

  module.exports = { getStreams: getStreams };
})(globalThis);
