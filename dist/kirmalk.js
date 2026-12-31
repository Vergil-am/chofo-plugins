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
 * Video hosts shared by the ani-cli-arabic ports: turns a host's page or embed link into a
 * playable file / HLS link, with the headers it must be requested with. Ported from
 * ani-cli-arabic's StardimaExtractor and Anime Slayer's extractors, and yuzono/anime-extensions.
 *
 * Hosts.resolve(url, label) → [{ url, headers, quality, host }] (empty when it can't).
 * Bundled after common.js by build.sh; not a plugin on its own.
 */
var Hosts = (function () {
  "use strict";

  var UA = Glue.UA;

  function origin(url) {
    var m = String(url).match(/^(https?:\/\/[^/]+)/);
    return m ? m[1] : "";
  }

  async function get(url, headers) {
    var res = await Glue.fetchT(url, { headers: Object.assign({ "user-agent": UA, accept: "*/*" }, headers || {}) });
    if (!res.ok) throw new Error(url.split("/")[2] + " HTTP " + res.status);
    return { text: await res.text(), res: res };
  }

  function firstMedia(text) {
    var m = text.match(/sources\s*:\s*\[\s*\{\s*file\s*:\s*["']([^"']+)["']/) ||
      text.match(/(?:file|src|source)\s*:\s*["'](https?:\/\/[^"']+?\.(?:m3u8|mp4|txt)[^"']*)["']/i) ||
      text.match(/https?:\/\/[^\s"'<>\\]+\.(?:m3u8|mp4)[^\s"'<>\\]*/);
    var link = m ? (m[1] || m[0]) : null;
    return link && !/\.html?(\?|$)/i.test(link) ? link : null; // "episode.mp4.html" is the page, not the file
  }

  function one(url, headers, hint, host) {
    if (!url) return [];
    if (url.indexOf("//") === 0) url = "https:" + url;
    return [{ url: url, headers: headers, quality: Glue.resolution(url) || Glue.resolution(hint) || "Auto", host: host }];
  }

  // ---- hosts ----

  async function mediafire(url) {
    if (!/^https?:/.test(url)) url = "https://www.mediafire.com/file/" + url;
    var page = await get(url);
    var m = page.text.match(/href=["'](https?:\/\/download[^"']+)["']/) || page.text.match(/(https:\/\/download[^"'\s>]+)/);
    return one(m && Glue.decodeHtml(m[1]), { "User-Agent": UA }, url, "MediaFire");
  }

  async function mp4upload(url) {
    var m = url.match(/mp4upload\.com\/(?:embed-)?([a-zA-Z0-9]+)/);
    var embed = m ? "https://www.mp4upload.com/embed-" + m[1] + ".html" : url;
    var text = Glue.unpack((await get(embed, { referer: "https://www.mp4upload.com/" })).text);
    var s = text.match(/player\.src\(\s*\{[^}]*src\s*:\s*["'](https?:\/\/[^"']+)["']/) || text.match(/src\s*:\s*["'](https?:\/\/[^"']+\.mp4[^"']*)["']/);
    return one(s && s[1], { "User-Agent": UA, Referer: "https://www.mp4upload.com/" }, text, "Mp4Upload");
  }

  async function okru(url) {
    var m = url.match(/ok\.ru\/(?:video|videoembed)\/(\d+)/);
    if (!m) return [];
    var text = (await get("https://ok.ru/videoembed/" + m[1])).text;
    var o = text.match(/data-options=["'](\{.*?\})["']/);
    if (!o) return [];
    var data = JSON.parse(Glue.decodeHtml(o[1]));
    var meta = data.flashvars && data.flashvars.metadata;
    if (typeof meta === "string") meta = JSON.parse(meta);
    var videos = data.videos || (meta && meta.videos) || [];
    var names = { full: "1080p", hd: "720p", sd: "480p", low: "360p", lowest: "240p", mobile: "144p" };
    return videos.filter(function (v) { return v && v.url; }).map(function (v) {
      return { url: v.url, headers: { "User-Agent": UA, Referer: "https://ok.ru/" }, quality: names[v.name] || Glue.resolution(v.name) || "Auto", host: "OK.ru" };
    });
  }

  async function uqload(url) {
    var m = url.match(/(?:e\/|embed-|embed\/|embed\.php\?id=)?([a-zA-Z0-9]{12})(?:\.html)?/);
    if (!m) return [];
    var host = origin(url) || "https://uqload.vc";
    var headers = { Referer: host + "/", Origin: host };
    var text = (await get(host + "/embed-" + m[1] + ".html", headers)).text;
    var s = text.match(/sources\s*:\s*\[\s*["']([^"']+)["']/);
    return one(s ? s[1] : firstMedia(Glue.unpack(text)), Object.assign({ "User-Agent": UA }, headers), text, "Uqload");
  }

  async function savefiles(url) {
    var m = url.match(/\/(?:e|v|d)\/([a-zA-Z0-9_-]+)/);
    if (!m) return [];
    var host = origin(url) || "https://savefiles.com";
    var res = await Glue.fetchT(host + "/dl", {
      method: "POST",
      headers: { "user-agent": UA, referer: url, origin: host, "content-type": "application/x-www-form-urlencoded" },
      body: "op=embed&file_code=" + encodeURIComponent(m[1]) + "&auto=1&referer=" + encodeURIComponent(url)
    });
    if (!res.ok) throw new Error("savefiles HTTP " + res.status);
    var text = await res.text();
    return one(firstMedia(text), { "User-Agent": UA, Referer: host + "/", Origin: host }, text, "Savefiles");
  }

  async function mixdrop(url) {
    var host = origin(url) || "https://mixdrop.ag";
    var embed = url.replace(/\/f\//, "/e/");
    var page = await get(embed, { referer: host + "/" });
    var jar = Glue.absorbCookies(page.res, {});
    var text = page.text;
    var m = text.match(/MDCore\.wurl\s*=\s*"([^"]+)"/) || Glue.unpack(text).match(/MDCore\.wurl\s*=\s*"([^"]+)"/);
    if (!m) return [];
    var headers = { "User-Agent": UA, Referer: host + "/" };
    var cookie = Glue.cookieHeader(jar);
    if (cookie) headers.Cookie = cookie;
    return one(Glue.decodeHtml(m[1]).replace(/\\\//g, "/"), headers, null, "Mixdrop");
  }

  async function packedPage(url, name, from) {
    var page = (await get(url, { referer: from || url })).text, text = Glue.unpack(page);
    // Vidmoly packs another script and leaves the player's in the open.
    return one(firstMedia(text) || firstMedia(page), { "User-Agent": UA, Referer: url }, text, name);
  }

  async function lulustream(url) {
    // Stardima wraps it: https://iimag.top/embed2/?id=https%3A%2F%2Flulustream.com%2Fe%2Fcode
    var inner = url.match(/[?&]id=([^&]+)/);
    if (inner && /lulu/i.test(decodeURIComponent(inner[1]))) url = decodeURIComponent(inner[1]);
    var m = url.match(/(?:e\/|embed-|embed\/|d\/)([a-zA-Z0-9]{12})/);
    var host = origin(url) || "https://luluvdo.com";
    return packedPage(m ? host + "/e/" + m[1] : url, "Lulustream");
  }

  async function streamhg(url) {
    url = url.replace(/https?:\/\/(?:www\.)?(?:davioad|auvexiug|guxhag)\.com/, "https://haxloppd.com");
    return packedPage(url, "StreamHG");
  }

  async function firestream(url) {
    var text = (await get(url, { referer: url })).text;
    var m = text.match(/<script\s+id=["']video-data["']\s+type=["']application\/json["']>([\s\S]*?)<\/script>/);
    var file = m && JSON.parse(m[1]).file;
    return one(file, { "User-Agent": UA, Referer: url }, text, "Firestream");
  }

  async function goodstream(url) {
    var text = (await get(url)).text;
    var m = text.match(/["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/);
    return one(m && m[1], { "User-Agent": UA, Referer: origin(url) + "/" }, null, "Goodstream");
  }

  /** Google Drive: the download endpoint, confirmed so big files skip the virus-scan page. */
  async function gdrive(url) {
    var m = url.match(/\/file\/d\/([\w-]+)/) || url.match(/[?&]id=([\w-]+)/);
    if (!m) return [];
    var file = "https://drive.usercontent.google.com/download?id=" + m[1] + "&export=download&confirm=t";
    // A ranged probe tells a live file (video bytes) from a removed one (an HTML error page).
    var res = await Glue.fetchT(file, { headers: { "user-agent": UA, range: "bytes=0-1" } });
    var type = String(res.headers.get("content-type") || "");
    if (!(res.status === 200 || res.status === 206) || /text\/html/i.test(type)) throw new Error("drive file unavailable (" + res.status + ")");
    return one(file, { "User-Agent": UA }, url, "Google Drive");
  }

  /** Pixeldrain: /u/{id} pages serve the file at /api/file/{id}. */
  async function pixeldrain(url) {
    var m = url.match(/pixeldrain\.[a-z]+\/(?:u|api\/file)\/([\w-]+)/);
    if (!m) return [];
    var info = await (await Glue.fetchT("https://pixeldrain.com/api/file/" + m[1] + "/info", { headers: { "user-agent": UA } })).json();
    if (!info || info.success === false) throw new Error("pixeldrain: " + (info && info.value || "gone"));
    return one("https://pixeldrain.com/api/file/" + m[1], { "User-Agent": UA }, info.name || url, "Pixeldrain");
  }

  /** Streamtape: the page builds the file link from two string pieces in a script. */
  /** Whether the app can play Mega's links: their files are encrypted, so it has to decrypt them as they play. */
  function playsMega() {
    return typeof APP_FEATURES !== "undefined" && [].concat(APP_FEATURES).indexOf("mega") >= 0;
  }

  /** A Mega link stays as it is ("…/file/id#key"): the app opens it. Here, only its name is read, for the quality. */
  async function mega(url) {
    var m = url.match(/mega\.(?:co\.)?nz\/(?:(?:file|embed)\/([\w-]+)#|#!([\w-]+)!)([\w-]{43})/i);
    if (!m || !playsMega()) return [];
    var id = m[1] || m[2];
    var info = await postJson("https://g.api.mega.co.nz/cs?id=" + Math.floor(Math.random() * 1e9), [{ a: "g", p: id }]);
    info = Array.isArray(info) ? info[0] : info;
    if (!info || !info.s) throw new Error("mega: " + (info === -9 || info === -16 ? "gone" : "error " + JSON.stringify(info)));
    // Not one(): the id and the key are random letters, which say nothing about the quality.
    return [{ url: "https://mega.nz/file/" + id + "#" + m[3], headers: {}, quality: Glue.resolution(megaName(info.at, m[3])) || "Auto", host: "Mega" }];
  }

  /** The file's name, from its encrypted attributes: MEGA{"n":"…"}. */
  function megaName(attributes, key) {
    try {
      var C = cryptoJs(), base64 = function (s) { return C.enc.Base64.parse(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)); };
      var k = base64(key).words;
      var aes = C.lib.WordArray.create([k[0] ^ k[4], k[1] ^ k[5], k[2] ^ k[6], k[3] ^ k[7]], 16);
      var plain = C.AES.decrypt({ ciphertext: base64(attributes) }, aes, { iv: C.lib.WordArray.create([0, 0, 0, 0], 16), mode: C.mode.CBC, padding: C.pad.NoPadding });
      return JSON.parse(C.enc.Utf8.stringify(plain).replace(/^MEGA/, "").replace(/\0+$/, "")).n || "";
    } catch (e) {
      return "";
    }
  }

  /** Asks for the file the way the page's own player does; only its download button has a captcha. */
  async function hexload(url) {
    var id = (url.match(/hexload\.com\/(?:embed-)?([a-z0-9]{12})/i) || [])[1];
    if (!id) return [];
    var info = await json("https://hexload.com/download", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", referer: "https://hexload.com/" + id },
      body: "op=download3&id=" + id + "&ajax=1&method_free=1&dataType=json"
    });
    var file = info.result || {};
    if (info.msg !== "OK" || !file.url) throw new Error("hexload: " + (info.msg || "no file"));
    // The link ends in the file's name, spaces and brackets included. Its server can seek but doesn't say so.
    var link = encodeURI(file.url).replace(/\[/g, "%5B").replace(/\]/g, "%5D").replace(/%25([0-9a-f]{2})/gi, "%$1");
    return one(link, { "User-Agent": UA, Referer: "https://hexload.com/" }, file.file_name, "Hexload")
      .map(function (l) { return Object.assign(l, { quality: Glue.resolution(file.file_name) || "Auto", hidesSeeking: true }); });
  }

  async function streamtape(url) {
    var m = url.match(/\/(?:e|v)\/([\w-]+)/);
    var page = m ? "https://streamtape.com/e/" + m[1] : url;
    var text = (await get(page, { referer: "https://streamtape.com/" })).text;
    var re = /getElementById\('(?:no)?robotlink'\)\.innerHTML\s*=\s*['"]([^'"]+)['"]\s*\+\s*\(?['"]([^'"]+)['"]\)?((?:\.substring\(\d+\))*)/g;
    var hit, last = null;
    while ((hit = re.exec(text))) last = hit;
    if (!last) return [];
    var tail = last[2];
    (last[3].match(/\d+/g) || []).forEach(function (n) { tail = tail.substring(Number(n)); });
    var link = last[1] + tail;
    if (link.indexOf("//") === 0) link = "https:" + link;
    else if (link.indexOf("/") === 0) link = "https://streamtape.com" + link;
    return one(link + "&stream=1", { "User-Agent": UA, Referer: "https://streamtape.com/" }, text, "Streamtape");
  }

  // ---- hosts ported from yuzono/anime-extensions (its witanime extension and shared extractors) ----

  function cryptoJs() {
    if (typeof CryptoJS !== "undefined") return CryptoJS;
    return require("crypto-js");
  }

  /** SHA-256 of an ASCII string as hex; through the app's native hash when there is one (Workupload needs thousands). */
  function sha256(text) {
    if (typeof __host_digest !== "function") return cryptoJs().SHA256(text).toString();
    var hex = "";
    for (var i = 0; i < text.length; i++) hex += (text.charCodeAt(i) + 256).toString(16).slice(1);
    return __host_digest("SHA256", hex);
  }

  /** Only the file part of a link (or a page title) says what it is: "episode.rar - 1080p.mp4" is a video. */
  function isArchive(text) {
    var m = String(text || "").match(/^https?:\/\/[^/?#]+([^?#]*)(?:\?([^#]*))?/);
    function last(t) {
      var all = String(t || "").match(/\.(zip|rar|7z|mp4|mkv|webm|avi|mov|m4v)\b/gi);
      return all ? all[all.length - 1].slice(1).toLowerCase() : null;
    }
    var ext = m ? last(m[1]) || last(m[2]) : last(text);
    return ext === "zip" || ext === "rar" || ext === "7z";
  }

  async function json(url, options) {
    options = options || {};
    var res = await Glue.fetchT(url, Object.assign({}, options, { headers: Object.assign({ "user-agent": UA, accept: "application/json" }, options.headers || {}) }));
    if (!res.ok) throw new Error(url.split("/")[2] + " HTTP " + res.status);
    return res.json();
  }

  function postJson(url, body, headers) {
    return json(url, { method: "POST", headers: Object.assign({ "content-type": "application/json" }, headers), body: JSON.stringify(body) });
  }

  // ---- Videa: its /player/xml endpoint answers with signed links, RC4-encrypted ----

  var VIDEA_SECRET = "xHb0ZvME5q8CBcoQi6AngerDu3FGO9fkUlwPmLVY_RTzj2hJIS4NasXWKy1td7p";

  function rc4(data, key) {
    var s = [], i, j = 0, t, out = new Uint8Array(data.length);
    for (i = 0; i < 256; i++) s[i] = i;
    for (i = 0; i < 256; i++) {
      j = (j + s[i] + key.charCodeAt(i % key.length)) & 255;
      t = s[i]; s[i] = s[j]; s[j] = t;
    }
    i = j = 0;
    for (var k = 0; k < data.length; k++) {
      i = (i + 1) & 255;
      j = (j + s[i]) & 255;
      t = s[i]; s[i] = s[j]; s[j] = t;
      out[k] = data.charCodeAt(k) ^ s[(s[i] + s[j]) & 255];
    }
    return new TextDecoder("utf-8").decode(out);
  }

  function videaToken(nonce) {
    var left = nonce.slice(0, 32), right = nonce.slice(32), out = "";
    for (var i = 0; i < 32; i++) {
      var index = i - (VIDEA_SECRET.indexOf(left[i]) - 31);
      out += right[((index % right.length) + right.length) % right.length];
    }
    return out;
  }

  async function videa(url) {
    for (var hop = 0; hop < 3; hop++) {
      var headers = { referer: url };
      var page = (await get(url, headers)).text, player = url;
      if (url.indexOf("/player") < 0) {
        var frame = page.match(/<iframe[^>]+src="(\/player\?[^"]+)"/);
        if (!frame) return [];
        player = origin(url) + Glue.decodeHtml(frame[1]);
        page = (await get(player, headers)).text;
      }
      var nonce = (page.match(/_xt\s*=\s*"([^"]+)"/) || [])[1];
      var id = player.match(/[?&](v)=([^&#]+)/) || player.match(/[?&](f)=([^&#]+)/);
      if (!nonce || nonce.length < 64 || !id) return [];
      var token = videaToken(nonce), seed = "";
      while (seed.length < 8) seed += Math.random().toString(36).slice(2, 10);
      seed = seed.slice(0, 8);
      var answer = await get("https://videa.hu/player/xml?" + id[1] + "=" + id[2] + "&_s=" + seed + "&_t=" + token.slice(0, 16), headers);
      var xml = answer.text;
      if (xml.trim()[0] !== "<") {
        var xs = answer.res.headers.get("x-videa-xs");
        if (!xs) return [];
        xml = rc4(atob(xml.replace(/\s+/g, "")), token.slice(16) + seed + xs);
      }
      var moved = (xml.match(/<error[^>]*noembed[^>]*>([^<]+)<\/error>/) || [])[1];
      if (moved && /^http/.test(moved) && moved !== url) { url = Glue.decodeHtml(moved); continue; }

      var out = [], re = /<video_source\b([^>]*)>([^<]+)<\/video_source>/g, m;
      while ((m = re.exec(xml))) {
        var name = (m[1].match(/\bname="([^"]+)"/) || [])[1], exp = (m[1].match(/\bexp="([^"]+)"/) || [])[1];
        if (!name) continue;
        var link = Glue.decodeHtml(m[2].trim());
        if (link.indexOf("//") === 0) link = "https:" + link;
        var hash = (xml.match(new RegExp("<hash_value_" + name + ">([^<]+)<")) || [])[1];
        if (hash && exp) link += (link.indexOf("?") < 0 ? "?" : "&") + "md5=" + hash + "&expires=" + exp;
        out.push({ url: link, headers: { "User-Agent": UA, Referer: url }, quality: Glue.resolution(name) || "Auto", host: "Videa" });
      }
      return out;
    }
    return [];
  }

  // ---- Videas: an embed's playback token gives its HLS playlist ----

  async function videas(url) {
    var page = await get(url), at = page.res.url || url, base = origin(at);
    var id = at.split(/[?#]/)[0].split("/").slice(3).filter(function (p) { return p && p !== "media"; }).pop();
    if (!id) return [];
    var headers = { referer: at, origin: base };
    var info = await json(base + "/api/visitor/embed/" + id + "/", { headers: headers });
    var first = (info.items || [])[0];
    var asset = first && first.asset && first.asset.uid || info.uid;
    if (!asset || !info.playback_token) return [];
    var playback = await postJson(base + "/api/visitor/playback/info/", { asset_id: asset, playback_token: info.playback_token, session_id: info.session_id || null }, headers);
    var list = playback.hls_url && playback.hls_url.url;
    return list ? one(new URL(list, base + "/").href, { "User-Agent": UA, Referer: at, Origin: base }, null, "Videas") : [];
  }

  // ---- Yonaplay: a server picker behind a session; the links it hands out are AES-GCM encrypted ----

  function yonaplayDecrypt(payload, key) {
    var C = cryptoJs(), raw = C.enc.Base64.parse(payload).toString(C.enc.Hex);
    if (raw.length <= 56) return null;
    // GCM is CTR from the 12-byte IV with a counter of 2; the tag (next 16 bytes) isn't checked.
    var plain = C.AES.decrypt({ ciphertext: C.enc.Hex.parse(raw.slice(56)) }, C.SHA256(key), {
      iv: C.enc.Hex.parse(raw.slice(0, 24) + "00000002"), mode: C.mode.CTR, padding: C.pad.NoPadding
    }).toString(C.enc.Utf8);
    return /^https?:/.test(plain) ? plain : null;
  }

  async function yonaplay(url) {
    var base = origin(url), headers = { referer: url, origin: base, "x-requested-with": "XMLHttpRequest" };
    var jar = Glue.absorbCookies((await get(url, { referer: url })).res, {});
    if (Object.keys(jar).length) headers.cookie = Glue.cookieHeader(jar);
    var res = await Glue.fetchT(base + "/api/init-session.php", {
      method: "POST", headers: Object.assign({ "user-agent": UA, accept: "application/json", "content-type": "application/json" }, headers), body: "{}"
    });
    if (!res.ok) throw new Error("yonaplay HTTP " + res.status);
    Glue.absorbCookies(res, jar);
    if (Object.keys(jar).length) headers.cookie = Glue.cookieHeader(jar);
    var session = await res.json();
    if (!session.success || !session.c || !session.k) return [];
    var sources = await postJson(base + "/api/sources.php", { code: session.c }, headers);
    var servers = [], tiers = { "4k": "4K", fhd: "1080p", hd: "720p", sd: "480p" };
    Object.keys(sources.success && sources.qualities || {}).forEach(function (q) {
      (sources.qualities[q].servers || []).forEach(function (s) {
        if (s.token) servers.push({ token: s.token, quality: tiers[q.toLowerCase()] || null });
      });
    });
    var lists = await Glue.mapLimit(servers.slice(0, 9), 3, async function (server) {
      var answer = await postJson(base + "/api/api.php", { code: session.c, token: server.token, key: session.k }, headers);
      var embed = answer.success && answer.d && yonaplayDecrypt(answer.d, session.k);
      if (!embed || /yonaplay/i.test(origin(embed))) return [];
      return (await resolve(embed)).map(function (l) {
        return l.quality === "Auto" && server.quality ? Object.assign({}, l, { quality: server.quality }) : l;
      });
    });
    return [].concat.apply([], lists.filter(Boolean));
  }

  async function dotplay(url) {
    var code = url.split(/[?#]/)[0].split("/").slice(3).filter(Boolean).pop();
    if (!code) return [];
    var link = (await json(origin(url) + "/api.php?code=" + code, { headers: { referer: url } })).video_url;
    link = link ? atob(link).split("|")[0] : "";
    return /^http/.test(link) ? one(link, { "User-Agent": UA, Referer: url }, null, "Dotplay") : [];
  }

  // ---- Gofile: public folders through a guest account and the website token ----

  async function gofile(url) {
    var id = url.split(/[?#]/)[0].split("/").filter(Boolean).pop(), lang = "en-US";
    var account = await json("https://api.gofile.io/accounts", { method: "POST" });
    var token = account.data && account.data.token;
    if (!token) return [];
    var headers = {
      "accept-language": lang, authorization: "Bearer " + token, "x-bl": lang,
      "x-website-token": sha256([UA, lang, token, Math.floor(Date.now() / 1000 / 14400), "12af056dacea0b"].join("::"))
    };
    var files = [], seen = {};
    async function collect(folder, depth) {
      if (depth > 3 || seen[folder]) return;
      seen[folder] = true;
      var r = await json("https://api.gofile.io/contents/" + folder + "?page=1&pageSize=100&sortField=name&sortDirection=1", { headers: headers });
      if (r.status !== "ok" || !r.data) return;
      if (r.data.type === "file") { files.push(r.data); return; }
      var children = r.data.children || {};
      for (var k in children) {
        if (children[k].type === "folder") await collect(children[k].id || children[k].code, depth + 1);
        else files.push(children[k]);
      }
    }
    await collect(id, 0);
    return files.filter(function (f) {
      // The player sends the account's cookie along, so only to Gofile itself.
      return /^https:\/\/([\w-]+\.)*gofile\.io\//.test(f.link || "") && (/^video\//.test(f.mimetype || "") || /\.(mp4|mkv|webm|m3u8)$/i.test(f.name || ""));
    }).map(function (f) {
      return { url: f.link, headers: { "User-Agent": UA, Cookie: "accountToken=" + token, Referer: "https://gofile.io/" }, quality: Glue.resolution(f.name) || "Auto", host: "Gofile" };
    });
  }

  // ---- Workupload: file pages sit behind a SHA-256 puzzle ----

  async function workupload(url) {
    var base = "https://workupload.com", path = url.split(/[?#]/)[0].split("/").slice(3).filter(Boolean);
    if (path[0] === "archive" || !path[1]) return []; // an archive downloads as one .zip
    var jar = {};
    function headers(extra) {
      var h = Object.assign({ "user-agent": UA, referer: url }, extra || {});
      if (Object.keys(jar).length) h.cookie = Glue.cookieHeader(jar);
      return h;
    }
    async function call(link, options) {
      options = options || {};
      var res = await Glue.fetchT(link, Object.assign({}, options, { headers: headers(options.headers) }));
      Glue.absorbCookies(res, jar);
      return res;
    }
    function challenged(html) { return html.indexOf("Checking that you are not a robot") >= 0 || html.indexOf('url: "/puzzle"') >= 0; }

    var html = await (await call(url)).text();
    if (challenged(html)) {
      var p = (await (await call(base + "/puzzle")).json()).data;
      if (!p || !p.puzzle || !p.range || p.range > 100000 || !(p.find || []).length) return [];
      var wanted = {}, left = 0, solved = [];
      p.find.forEach(function (h) { if (!wanted[h]) { wanted[h] = true; left++; } });
      for (var i = 0; i < p.range && left; i++) {
        var hash = sha256(p.puzzle + i);
        if (wanted[hash]) { wanted[hash] = false; left--; solved.push(i); }
        if (i % 2000 === 1999) await new Promise(function (r) { setTimeout(r, 0); }); // let other hosts go on
      }
      if (left) return [];
      await call(base + "/captcha", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "captcha=" + encodeURIComponent(solved.join(" ") + " ") });
      html = await (await call(url)).text();
      if (challenged(html)) return [];
    }
    // The download link has no file name, so the page has to tell what it is.
    var title = Glue.decodeHtml((html.match(/<title>([^<]*)/i) || [])[1]);
    if (isArchive(title)) return [];
    var server = await (await call(base + "/api/file/getDownloadServer/" + path[1])).json();
    var link = server.data && server.data.url;
    return /^http/.test(link || "") ? one(link, { "User-Agent": UA, Cookie: Glue.cookieHeader(jar), Referer: url }, title, "Workupload") : [];
  }

  async function fourshared(url) {
    var text = (await get(url)).text, m = text.match(/<source[^>]+src=["']([^"']+)["']/i);
    return one(m && Glue.decodeHtml(m[1]), { "User-Agent": UA }, (text.match(/<title>([^<]*)/i) || [])[1], "4shared");
  }

  async function dood(url) {
    var page = await get(url), at = page.res.url || url, base = origin(at);
    var md5 = (page.text.match(/\/pass_md5\/[^'"]*/) || [])[0];
    if (!md5) return [];
    var start = (await get(base + md5, { referer: at })).text, pad = "";
    while (pad.length < 10) pad += Math.random().toString(36).slice(2);
    var link = start + pad.slice(0, 10) + "?token=" + md5.split("/").pop() + "&expiry=" + Date.now();
    return /^http/.test(start) ? one(link, { "User-Agent": UA, Referer: base + "/" }, (page.text.match(/<title>([^<]*)/i) || [])[1], "Doodstream") : [];
  }

  async function dailymotion(url) {
    var id = (url.match(/[?&]video=([\w]+)/) || url.match(/(?:\/video\/|dai\.ly\/)([\w]+)/) || [])[1];
    if (!id) return [];
    var headers = { Referer: "https://www.dailymotion.com/", Origin: "https://www.dailymotion.com" };
    // The playlist is signed for the visitor its page names.
    var page = await get("https://www.dailymotion.com/embed/video/" + id, headers);
    var data = page.text.split('"dmInternalData":')[1] || "";
    var v1st = (data.match(/"v1st":"([^"]+)"/) || [])[1] || "", ts = (data.match(/"ts":(\d+)/) || [])[1] || "";
    var d = await json("https://www.dailymotion.com/player/metadata/video/" + id + "?locale=en-US&dmV1st=" + v1st + "&dmTs=" + ts + "&is_native_app=0", { headers: headers });
    var auto = d.qualities && d.qualities.auto && d.qualities.auto[0];
    return one(auto && auto.url, Object.assign({ "User-Agent": UA }, headers), null, "Dailymotion");
  }

  async function yourupload(url) {
    var headers = { Referer: "https://www.yourupload.com/" };
    var text = (await get(url, headers)).text, m = text.match(/file\s*:\s*'([^']+)'/);
    return one(m && m[1], Object.assign({ "User-Agent": UA }, headers), text, "YourUpload");
  }

  /** Rakufy / Soraplay: the player page holds the file's link, escaped for HTML and JSON. */
  async function pageFile(url, name) {
    var text = Glue.decodeHtml((await get(url)).text).replace(/\\\//g, "/");
    var m = text.match(/https?:\/\/[^\s"'<>]+\.mp4[^\s"'<>]*/);
    return one(m && m[0], { "User-Agent": UA }, null, name);
  }

  // ---- Hgcloud: a VidHide page (packed script, or the newer player's encrypted API), else StreamWish ----

  function vidhideAes(encrypt, host, data) {
    var C = cryptoJs(), hex = "";
    for (var i = 0; i < host.length; i++) hex += (host.charCodeAt(i) + 256).toString(16).slice(1);
    var iv = ("1f5101f5dd1f5111f6aa1f6e126a1" + hex + "0".repeat(32)).slice(0, 32);
    var key = C.enc.Hex.parse("1d54a1d53c1d56e1d6811d53c1d6831d"), options = { iv: C.enc.Hex.parse(iv), mode: C.mode.CBC, padding: C.pad.Pkcs7 };
    if (encrypt) return C.AES.encrypt(C.enc.Utf8.parse(data), key, options).ciphertext.toString(C.enc.Hex);
    return C.AES.decrypt({ ciphertext: C.enc.Hex.parse(data) }, key, options).toString(C.enc.Utf8);
  }

  async function vidhide(url) {
    var page = await get(url, { referer: url }), at = page.res.url || url, base = origin(at);
    if (page.text.indexOf("eval(function(p,a,c,k,e,d)") >= 0) {
      var m = Glue.unpack(page.text).match(/"((?:https?:\/)?\/[^"]*m3u8[^"]*)"/);
      return one(m && new URL(m[1], at).href, { "User-Agent": UA, Referer: base + "/", Origin: base }, null, "VidHide");
    }
    var slug = at.split(/[?#]/)[0].split("/").slice(3).filter(Boolean).pop(), host = base.split("//")[1].split(":")[0];
    if (!slug) return [];
    var res = await Glue.fetchT(base + "/api/stream/tracking?c=" + vidhideAes(true, host, slug) + "&transport=body", {
      headers: { "user-agent": UA, accept: "application/json, text/plain, */*", referer: at }
    });
    var tracking = res.ok && res.headers.get("x-tracking");
    if (!tracking) return [];
    var stream = JSON.parse(vidhideAes(false, host, tracking)).stream || {};
    // Its `tiktok` playlists hide segments behind images, which players can't read.
    return one(stream.hls || stream.direct, { "User-Agent": UA, Referer: base + "/", Origin: base }, null, "VidHide");
  }

  async function streamwish(url) {
    var id = (url.match(/\/[efd]\/([a-zA-Z0-9]+)/) || [])[1];
    if (!id) return [];
    var hosts = ["haxloppd.com", "niramirus.com", "medixiru.com"];
    for (var i = 0; i < hosts.length; i++) {
      try {
        var page = "https://" + hosts[i] + "/e/" + id;
        var m = Glue.unpack((await get(page, { referer: page })).text).match(/https[^"'\s]*m3u8[^"'\s]*/);
        if (m) return one(m[0], { "User-Agent": UA, Referer: "https://" + hosts[i] + "/" }, null, "StreamWish");
      } catch (e) {}
    }
    return [];
  }

  async function hgcloud(url) {
    var links = [];
    try { links = await vidhide(url); } catch (e) {}
    return links.length ? links : streamwish(url);
  }

  // ---- Voe: its page hides a JSON of links behind rot13, filler, base64 and a character shift ----

  function voeDecode(text) {
    var t = text.replace(/[a-zA-Z]/g, function (c) {
      var base = c <= "Z" ? 65 : 97;
      return String.fromCharCode((c.charCodeAt(0) - base + 13) % 26 + base);
    }).replace(/@\$|\^\^|~@|%\?|\*~|!!|#&|_/g, "");
    var shifted = atob(t).split("").map(function (c) { return String.fromCharCode(c.charCodeAt(0) - 3); });
    return JSON.parse(atob(shifted.reverse().join("")));
  }

  async function voe(url) {
    var page = await get(url), at = url;
    var moved = page.text.match(/window\.location\.href\s*=\s*'([^']+)'/);
    if (moved) { at = moved[1]; page = await get(at); }
    var m = page.text.match(/<script[^>]+type=["']application\/json["'][^>]*>\s*\["([\s\S]*?)"\]\s*<\/script>/);
    if (!m) return [];
    var d = voeDecode(m[1]), headers = { "User-Agent": UA, Referer: at };
    // The MP4 copies come first: the HLS ones can't be sought in by every player.
    var files = (d.fallback || []).filter(function (f) { return f && f.file && /mp4/i.test(f.type || ""); });
    if (files.length) return files.map(function (f) { return { url: f.file, headers: headers, quality: Glue.resolution(String(f.label || "")) || "Auto", host: "Voe" }; });
    return one(d.source || d.direct_access_url, headers, null, "Voe");
  }

  async function vidara(url) {
    var id = (url.match(/\/[ev]\/([\w-]+)/) || [])[1];
    if (!id) return [];
    var bases = [origin(url), "https://vidara.to", "https://vidara.so"];
    for (var i = 0; i < bases.length; i++) {
      try {
        var d = await postJson(bases[i] + "/api/stream", { filecode: id, device: "web" }, { referer: url, origin: bases[i] });
        if (d.streaming_url) return one(d.streaming_url, { "User-Agent": UA, Referer: bases[i] + "/", Origin: bases[i] }, null, "Vidara");
      } catch (e) {}
    }
    return [];
  }

  /** MegaMax: the mirrors of one video, [{ url, name, quality }], every quality on several hosts. */
  async function megamax(url) {
    var page = Glue.decodeHtml((await get(url)).text);
    var version = (page.match(/"version":"([^"]*)"/) || [])[1] || "";
    var d = await json(url, { headers: {
      "x-inertia": "true", "x-inertia-partial-component": "files/mirror/video", "x-inertia-partial-data": "streams", "x-inertia-version": version
    } });
    var out = [];
    (d.props && d.props.streams && d.props.streams.data || []).forEach(function (q) {
      // Wide films are cropped ("1920x800"), so the width says which quality it is.
      var width = Number(String(q.resolution).split("x")[0]);
      // "source" says nothing about it.
      var quality = !width ? null : width >= 3000 ? "4K" : width >= 1700 ? "1080p" : width >= 1100 ? "720p" : width >= 800 ? "480p" : "360p";
      (q.mirrors || []).forEach(function (m) {
        if (m.link) out.push({ url: m.link.indexOf("//") === 0 ? "https:" + m.link : m.link, name: m.driver, quality: quality });
      });
    });
    return out;
  }

  /** Any other host: the first file or playlist its page (or packed script) names. */
  async function anyPage(url) {
    return packedPage(url, url.split("/")[2]);
  }

  /** A link that already is a file or a playlist. */
  function direct(url, name) {
    return one(url, { "User-Agent": UA }, url, name || "Direct");
  }

  var TABLE = [
    [/mega\.(co\.)?nz\//i, mega], // first: its links end in random letters, which could look like another host
    [/mediafire/i, mediafire],
    [/mp4upload/i, mp4upload],
    [/ok\.ru/i, okru],
    [/uqload/i, uqload],
    [/savefiles/i, savefiles],
    [/mixdrop|mxdrop|mdbekjwqa/i, mixdrop],
    [/lulustream|luluvdo|iimag\.top/i, lulustream],
    [/yonaplay/i, yonaplay],
    [/dotplay/i, dotplay],
    [/videas\./i, videas],
    [/videa\.hu|videakid\.hu/i, videa],
    [/4shared/i, fourshared],
    [/workupload/i, workupload],
    [/gofile\.io/i, gofile],
    [/dood|ds2play|d000d|playmogo/i, dood],
    [/dailymotion|dai\.ly/i, dailymotion],
    [/yourupload/i, yourupload],
    [/rakufy/i, function (u) { return pageFile(u.replace("/f/", "/e/"), "Rakufy"); }],
    [/soraplay/i, function (u) { return pageFile(u, "Soraplay"); }],
    [/hgcloud|hglink/i, hgcloud],
    [/streamwish|ajmidyad|alhayabambi|atabknh/i, streamwish],
    [/earnvids|vidhide|morencius/i, vidhide],
    [/(^|\s)voe\b|voe\.sx/i, voe],
    [/vidara/i, vidara],
    [/streamruby|rubyvidhub|rubystm|stmruby/i, function (u) { return packedPage(u, "StreamRuby"); }],
    [/streamhg|haxloppd|davioad|auvexiug|guxhag/i, streamhg],
    [/firestream/i, firestream],
    [/goodstream/i, goodstream],
    [/drive\.google|drive\.usercontent\.google/i, gdrive],
    [/pixeldrain/i, pixeldrain],
    [/hexload/i, hexload],
    [/streamtape|strtape|stape|tapecontent/i, streamtape],
    // EgyBest's hosts. Their links only answer to the user agent that opened the page.
    [/egybestvid/i, function (u) { return packedPage(u, "EgyBestVid"); }],
    [/vidspeeds?\./i, function (u) { return packedPage(u, "VidSpeed"); }],
    [/mp4plus/i, function (u) { return packedPage(u, "Mp4Plus"); }],
    [/lolololu\./i, function (u) { return packedPage(u, "Lolololu"); }], // TukTuk Cinema's older player
    [/vidmoly\./i, function (u) { return packedPage(u, "Vidmoly"); }], // RistoAnime's main one (its SendVid links are "unavailable" clips)
    [/\b1vid\./i, function (u) { return packedPage(u, "1Vid", "https://ahwaktv0.lat/"); }], // Ahwak TV's own: opens only from there
    [/fastvip\./i, function (u) { return packedPage(u, "FastVip"); }], // MyCima's
    // Kirmalk's hosts, besides VidSpeed and Mp4Plus.
    [/hdup\d+\./i, function (u) { return packedPage(u, "HDUP"); }],
    [/hd-vk\./i, function (u) { return packedPage(u, "HD-VK"); }],
    [/film77\./i, function (u) { return packedPage(u, "Film77"); }],
    [/vidoba\./i, function (u) { return packedPage(u, "Vidoba"); }],
    [/anafast\./i, function (u) { return packedPage(u, "Anafast"); }],
    [/okhd\./i, function (u) { return packedPage(u, "OKHD"); }], // Laroza's first one
    [/forafile|vidtube|watchtube/i, function (u) { return packedPage(u, u.split("/")[2]); }]
  ];

  /** For HLS links, the top resolution the master playlist lists (URLs often carry stray numbers). */
  async function withHlsQuality(links) {
    return Promise.all(links.map(async function (l) {
      if (!/\.m3u8(\?|$)/i.test(l.url)) return l;
      try {
        var h = {};
        Object.keys(l.headers || {}).forEach(function (k) { h[k.toLowerCase()] = l.headers[k]; });
        var res = await Glue.fetchT(l.url, { headers: h }, 4000);
        if (res.status === 404 || res.status === 410 || res.status >= 500) return Object.assign({}, l, { dead: true });
        var text = res.ok ? await res.text() : "";
        if (/RESOLUTION=/i.test(text)) return Object.assign({}, l, { quality: Glue.resolution(text) || l.quality });
      } catch (e) {
        return Object.assign({}, l, { dead: true }); // its server didn't answer; the plugin may drop it
      }
      return l;
    }));
  }

  /** The playable links behind [url] (a host page / embed, or a file); [label] can name the host. */
  async function resolve(url, label) {
    if (!/^https?:\/\//i.test(url || "")) return [];
    var key = (label || "") + " " + url;
    for (var i = 0; i < TABLE.length; i++) if (TABLE[i][0].test(key)) return withHlsQuality(await TABLE[i][1](url));
    if (/\.(mp4|m3u8|mkv)(\?|$)/i.test(url)) return withHlsQuality(direct(url, label));
    return [];
  }

  /** Whether [url]'s host has its own extractor above. */
  function knows(url) {
    return TABLE.some(function (t) { return t[0].test(url); });
  }

  return { resolve: resolve, direct: direct, mediafire: mediafire, anyPage: anyPage, megamax: megamax, knows: knows, playsMega: playsMega, isArchive: isArchive };
})();

/*
 * For sites that name everything in Arabic ("مسلسل … الموسم الثاني الحلقة 3 مترجمة"): TMDB's titles, the
 * Arabic ones first, are searched for, and the results' names read to find the film or the episode.
 */
globalThis.Arabic = (function (global) {
  "use strict";

  var ORDINALS = { "الاول": 1, "الثاني": 2, "الثالث": 3, "الرابع": 4, "الخامس": 5, "السادس": 6, "السابع": 7, "الثامن": 8, "التاسع": 9, "العاشر": 10 };

  /** Arabic the way these sites mostly spell it: no hamza on alef, no vowel marks, Western digits. */
  function plain(text) {
    return String(text || "").replace(/[\u064b-\u065f\u0670\u0640]/g, "").replace(/[أإآٱ]/g, "ا")
      .replace(/[٠-٩]/g, function (d) { return String.fromCharCode(d.charCodeAt(0) - 0x0660 + 48); });
  }

  /** Those, and "القسم الثاني" / "الجزء الثاني" (part two): spellings that differ only in final letters ("المرسى" / "المرسي", "القاضية" / "القاضيه") compare equal. */
  function key(title) {
    return Glue.norm(plain(title).replace(/(^|\s)القسم(?=\s)/g, "$1الجزء").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/^\s*(فيلم|مسلسل)\s+/, "").replace(/\s+(مدبلج|مترجم)\s*$/, ""));
  }

  /** TMDB's titles (Arabic ones first), year, seasons' lengths and the episode's length in minutes. */
  async function tmdb(id, kind, season, episode) {
    if (!global.TMDB_API_KEY) throw new Error("no TMDB_API_KEY");
    var root = "https://api.themoviedb.org/3/" + kind + "/" + encodeURIComponent(id), auth = "?api_key=" + global.TMDB_API_KEY;
    var answers = await Promise.all([
      Glue.fetchT(root + auth + "&append_to_response=translations,alternative_titles"),
      kind === "tv" ? Glue.fetchT(root + "/season/" + season + "/episode/" + episode + auth).catch(function () { return null; }) : null
    ]);
    if (!answers[0].ok) throw new Error("TMDB HTTP " + answers[0].status);
    var d = await answers[0].json(), ep = answers[1] && answers[1].ok ? await answers[1].json() : {};
    var others = d.alternative_titles || {}, arabic = [], latin = [], seen = {};
    function add(t) {
      // The sites' searches want their exact words: "احتمال حب!" finds nothing, "احتمال حب" does.
      t = plain(t).replace(/[!?؟,،:;"“”«»]+/g, " ").replace(/^\s*(فيلم|مسلسل)\s+/, "").replace(/\s+(مدبلج|مترجم)\s*$/, "").replace(/\s+/g, " ").trim();
      var k = key(t);
      if (!k || seen[k]) return;
      seen[k] = true;
      if (/[\u0600-\u06ff]/.test(t)) arabic.push(t); else if (/[a-z0-9]/i.test(t)) latin.push(t);
    }
    [d.original_title, d.original_name].forEach(add);
    ((d.translations || {}).translations || []).forEach(function (t) { if (t.iso_639_1 === "ar") add(t.data.title || t.data.name); });
    (others.titles || others.results || []).forEach(function (t) { if (/[\u0600-\u06ff]/.test(t.title) && !/[پچژگکی]/.test(t.title)) add(t.title); });
    [d.title, d.name].forEach(add);
    return {
      titles: arabic.slice(0, 3).concat(latin.slice(0, 2)), year: Number(String(d.release_date || d.first_air_date || "").slice(0, 4)) || null,
      before: (d.seasons || []).reduce(function (n, s) { return s.season_number > 0 && s.season_number < season ? n + s.episode_count : n; }, 0),
      minutes: ep.runtime || null
    };
  }

  var UNITS = ["", "الاولي", "الثانية", "الثالثة", "الرابعة", "الخامسة", "السادسة", "السابعة", "الثامنة", "التاسعة", "العاشرة"];
  var TENS = ["", "", "العشرون", "الثلاثون", "الاربعون", "الخمسون", "الستون", "السبعون", "الثمانون", "التسعون"];

  /** 46 → "السادسة والاربعون", as these sites write it. Some of their searches ignore numbers, but not these. */
  function inWords(n) {
    if (n <= 10) return UNITS[n];
    var unit = n % 10 === 1 ? "الحادية" : UNITS[n % 10];
    return n < 20 ? unit + " عشر" : unit ? unit + " و" + TENS[Math.floor(n / 10)] : TENS[n / 10];
  }

  /** What a result's name says: its title's possible forms, year, season and episode. */
  function parse(id, title) {
    var t = plain(title).replace(/\s+/g, " ").trim(), dub = /مدبلج/.test(t);
    var episode = (t.match(/(?:^|\s)(?:ال)?حلقة\s+(\d+)/) || [])[1];
    t = t.replace(/^مشاهدة\s+/, "");
    var kind = (t.match(/^(فيلم|مسلسل|برنامج|انمي)\s/) || [])[1];
    t = t.replace(/^(فيلم|مسلسل|برنامج|انمي)\s+/, "").replace(/\s+(?:ال)?حلقة(?=\s)[\s\S]*$/, "").replace(/\s+(HD|اون لاين|مترجمة?|مدبلجة?|كامل)(?=\s|$)/g, "").trim();
    var season = null, m = t.match(/\s+الموسم\s+(\S+)[\s\S]*$/);
    if (m) {
      season = /^\d+$/.test(m[1]) ? Number(m[1]) : ORDINALS[m[1]] || null;
      t = t.slice(0, m.index);
    }
    var year = (t.match(/\s\(?((?:19|20)\d\d)\)?(?=\s|$)/) || [])[1], names = [t];
    if (year) names.push(t.replace(/\s\(?(?:19|20)\d\d\)?(?=\s|$)/, ""), t.slice(0, t.search(/\s\(?(?:19|20)\d\d\)?(?=\s|$)/)));
    var last = names[names.length - 1];
    if ((last.match(/[a-z]/gi) || []).length > 2 && /[\u0600-\u06ff]/.test(last)) names.push(last.replace(/[\u0600-\u06ff]+/g, " "), last.replace(/\([^)]*\)|[a-z]+/gi, " "));
    // "الاسيرة 2" is the second season of "الاسيرة".
    var numbered = episode && !season && t.match(/^(.+)\s(\d{1,2})$/);
    return {
      id: id, title: title, film: kind === "فيلم", names: names.map(key).filter(Boolean), year: year ? Number(year) : null,
      season: season, episode: episode ? Number(episode) : null, dub: dub,
      numbered: numbered ? { name: key(numbered[1]), season: Number(numbered[2]) } : null
    };
  }

  /**
   * Searches for each title, in the ways [queries] gives for it, and hands the results [fits] accepts
   * to [use], until that finds streams: a dub and a subtitled version can have different names.
   */
  async function find(search, titles, queries, fits, use) {
    for (var i = 0; i < titles.length; i++) {
      var seen = {}, list = queries(titles[i]);
      var hits = [].concat.apply([], (await Glue.mapLimit(list, 2, search)).filter(Boolean)).filter(function (r) {
        return !seen[r.id] && fits(r) && (seen[r.id] = true);
      });
      Glue.log("search", JSON.stringify(list), "→", hits.map(function (h) { return h.title; }).join(", ") || "nothing");
      if (hits.length && await use(hits)) return true;
    }
    return false;
  }

  /**
   * Finds the title and opens it. site: { id, mediaType, season, episode } as the app asked,
   * search(words) → parse()d results, queries(title, season, episode) → words to search for, and
   * open(hit, label, minutes) → how many streams it gave.
   */
  async function play(site) {
    /** One that can't be opened mustn't stop the others. */
    async function openAll(hits, label, minutes) {
      var counts = await Glue.mapLimit(hits, 4, function (h) { return site.open(h, label(h), minutes); });
      return counts.some(function (n) { return n > 0; });
    }

    var isMovie = site.mediaType === "movie", tmdbId = site.id, s = site.season || 1, e = site.episode || 1, absolute = null;
    if (global.KITSU_ID) {
      var map = await Glue.aniZip(global.KITSU_ID), ep = map.episodes[String(e)];
      if (!map.tmdbId) return;
      tmdbId = map.tmdbId;
      isMovie = isMovie || map.type === "MOVIE";
      if (ep && ep.season && ep.episode) { s = ep.season; e = ep.episode; absolute = ep.absolute || null; }
    }
    var info = await tmdb(tmdbId, isMovie ? "movie" : "tv", s, e), wanted = info.titles.map(key), running = absolute || info.before + e;
    function named(r) { return r.names.some(function (n) { return wanted.indexOf(n) >= 0; }); }

    if (isMovie) {
      await find(site.search, info.titles, function (t) { return info.year && t.length < 5 ? [t, t + " " + info.year] : [t]; }, function (r) {
        return r.film && r.episode == null && named(r) && (!r.year || !info.year || Math.abs(r.year - info.year) <= 1);
      }, async function (films) {
        return openAll(films.slice(0, 3), function (f) { return f.title; });
      });
      return;
    }

    function inSeason(r) {
      if (r.film || r.episode !== e) return false;
      if (r.numbered && r.numbered.season === s && wanted.indexOf(r.numbered.name) >= 0) return true;
      return named(r) && (r.season || 1) === s;
    }
    var label = info.titles[info.titles.length - 1] + " · S" + s + "E" + e, opened = {};
    async function use(hits) {
      hits = hits.filter(function (h) { return !opened[h.id] && (opened[h.id] = true); });
      return openAll(hits.slice(0, 4), function () { return label; }, info.minutes);
    }
    var done = await find(site.search, info.titles, function (t) { return site.queries(t, s, e); }, inSeason, use);
    // Named otherwise ("الموسم الثاني"), or numbered on from the seasons before.
    if (!done && s > 1) {
      await find(site.search, info.titles, function (t) { return [t].concat(site.queries(t, 1, running)); }, function (r) {
        return inSeason(r) || !r.film && r.season == null && r.episode === running && named(r);
      }, use);
    }
  }

  return { plain: plain, key: key, tmdb: tmdb, parse: parse, play: play, inWords: inWords, ORDINALS: Object.keys(ORDINALS) };
})(globalThis);

/*
 * Kirmalk (maz.kirmalk.com: Arabic and Turkish series and films, some Western ones; dubs and subs).
 *
 * TMDB titles, the Arabic ones first → search.php for the film or for that very episode → the watch
 * page, which lists its servers → hosts.js.
 */
(function (global) {
  "use strict";

  var BASE = "https://maz.kirmalk.com";
  var UA = Glue.UA;
  var DEADLINE_MS = 25000; // the app stops a plugin after 30 s

  async function get(path) {
    var res = await Glue.fetchT(BASE + path, { headers: { "user-agent": UA, referer: BASE + "/" } }, 12000);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + path);
    return res.text();
  }

  /** Arabic the way the site mostly spells it: no hamza on alef, no vowel marks, Western digits. */
  function plain(text) {
    return String(text || "").replace(/[\u064b-\u065f\u0670\u0640]/g, "").replace(/[أإآٱ]/g, "ا")
      .replace(/[٠-٩]/g, function (d) { return String.fromCharCode(d.charCodeAt(0) - 0x0660 + 48); });
  }

  /** Spellings that differ only in final letters ("المرسى" / "المرسي", "القاضية" / "القاضيه") compare equal. */
  function key(title) {
    return Glue.norm(plain(title).replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/^\s*(فيلم|مسلسل)\s+/, "").replace(/\s+(مدبلج|مترجم)\s*$/, ""));
  }

  /** TMDB's titles (Arabic ones first), year, seasons' lengths and the episode's length in minutes. */
  async function tmdb(id, kind, season, episode) {
    if (!global.TMDB_API_KEY) throw new Error("no TMDB_API_KEY");
    var root = "https://api.themoviedb.org/3/" + kind + "/" + encodeURIComponent(id), auth = "?api_key=" + global.TMDB_API_KEY;
    var answers = await Promise.all([
      Glue.fetchT(root + auth + "&append_to_response=translations,alternative_titles"),
      kind === "tv" ? Glue.fetchT(root + "/season/" + season + "/episode/" + episode + auth).catch(function () { return null; }) : null
    ]);
    if (!answers[0].ok) throw new Error("TMDB HTTP " + answers[0].status);
    var d = await answers[0].json(), ep = answers[1] && answers[1].ok ? await answers[1].json() : {};
    var others = d.alternative_titles || {}, arabic = [], latin = [], seen = {};
    function add(t) {
      // The site's search wants its exact words: "احتمال حب!" finds nothing, "احتمال حب" does.
      t = plain(t).replace(/[!?؟,،:;"“”«»]+/g, " ").replace(/^\s*(فيلم|مسلسل)\s+/, "").replace(/\s+(مدبلج|مترجم)\s*$/, "").replace(/\s+/g, " ").trim();
      var k = key(t);
      if (!k || seen[k]) return;
      seen[k] = true;
      if (/[\u0600-\u06ff]/.test(t)) arabic.push(t); else if (/[a-z0-9]/i.test(t)) latin.push(t);
    }
    [d.original_title, d.original_name].forEach(add);
    ((d.translations || {}).translations || []).forEach(function (t) { if (t.iso_639_1 === "ar") add(t.data.title || t.data.name); });
    (others.titles || others.results || []).forEach(function (t) { if (/[\u0600-\u06ff]/.test(t.title) && !/[پچژگکی]/.test(t.title)) add(t.title); });
    [d.title, d.name].forEach(add);
    return {
      titles: arabic.slice(0, 3).concat(latin.slice(0, 2)), year: Number(String(d.release_date || d.first_air_date || "").slice(0, 4)) || null,
      before: (d.seasons || []).reduce(function (n, s) { return s.season_number > 0 && s.season_number < season ? n + s.episode_count : n; }, 0),
      minutes: ep.runtime || null
    };
  }

  /** What a result's name says: its title's possible forms, year, season and episode. */
  function parse(vid, title) {
    var t = plain(title).replace(/\s+/g, " ").trim(), dub = /مدبلج/.test(t);
    var episode = (t.match(/الحلقة\s+(\d+)/) || [])[1];
    t = t.replace(/^مشاهدة\s+/, "");
    var kind = (t.match(/^(فيلم|مسلسل|برنامج|انمي)\s/) || [])[1];
    t = t.replace(/^(فيلم|مسلسل|برنامج|انمي)\s+/, "").replace(/\s*الحلقة[\s\S]*$/, "").replace(/\s+(HD|اون لاين|مترجمة?|مدبلجة?|كامل)(?=\s|$)/g, "").trim();
    var season = null, m = t.match(/\s+الموسم\s+(\S+)[\s\S]*$/);
    if (m) {
      season = /^\d+$/.test(m[1]) ? Number(m[1]) : ORDINALS[m[1]] || null;
      t = t.slice(0, m.index);
    }
    var year = (t.match(/\s\(?((?:19|20)\d\d)\)?(?=\s|$)/) || [])[1], names = [t];
    if (year) names.push(t.replace(/\s\(?(?:19|20)\d\d\)?(?=\s|$)/, ""), t.slice(0, t.search(/\s\(?(?:19|20)\d\d\)?(?=\s|$)/)));
    var last = names[names.length - 1];
    if ((last.match(/[a-z]/gi) || []).length > 2 && /[\u0600-\u06ff]/.test(last)) names.push(last.replace(/[\u0600-\u06ff]+/g, " "), last.replace(/\([^)]*\)|[a-z]+/gi, " "));
    // "الاسيرة 2" is the second season of "الاسيرة".
    var numbered = episode && !season && t.match(/^(.+)\s(\d{1,2})$/);
    return {
      vid: vid, title: title, film: kind === "فيلم", names: names.map(key).filter(Boolean), year: year ? Number(year) : null,
      season: season, episode: episode ? Number(episode) : null, dub: dub,
      numbered: numbered ? { name: key(numbered[1]), season: Number(numbered[2]) } : null
    };
  }

  async function search(words) {
    var html = await get("/search.php?keywords=" + encodeURIComponent(words)), out = [], seen = {}, m;
    var re = /<a\s[^>]*?href="[^"]*watch\.php\?vid=([\w-]+)"[^>]*?title="([^"]+)"/g;
    while ((m = re.exec(html))) {
      if (seen[m[1]]) continue;
      seen[m[1]] = true;
      out.push(Arabic.parse(m[1], Glue.decodeHtml(m[2]).trim()));
    }
    return out;
  }

  /**
   * Searches for each title, in the ways [queries] gives for it, and hands the results [fits] accepts
   * to [use], until that finds streams: a dub and a subtitled version can have different names.
   */
  async function find(titles, queries, fits, use) {
    for (var i = 0; i < titles.length; i++) {
      var seen = {}, list = queries(titles[i]);
      var hits = [].concat.apply([], (await Glue.mapLimit(list, 2, search)).filter(Boolean)).filter(function (r) {
        return !seen[r.vid] && fits(r) && (seen[r.vid] = true);
      });
      Glue.log("search", JSON.stringify(list), "→", hits.map(function (h) { return h.title; }).join(", ") || "nothing");
      if (hits.length && await use(hits)) return true;
    }
    return false;
  }

  async function getStreams(id, mediaType, season, episode) {
    var found = [], seen = {}, started = Date.now();

    async function open(hit, label, minutes) {
      var html = await get("/watch.php?vid=" + hit.id), servers = [], count = 0, m;
      var re = /(?:data-embed|<iframe[^>]*?\ssrc)="([^"]+)"/gi; // older pages only have the video's <iframe>
      // Some Turkish dubs are cut into shorter episodes, whose numbers then mean something else.
      var length = Number((html.match(/pm_video_data\s*=\s*\{[\s\S]*?\bduration:\s*(\d+)/) || [])[1]) / 60;
      if (minutes >= 30 && length > 5 && length < minutes * 0.6) {
        Glue.log(hit.title, "lasts", Math.round(length), "min, not", minutes, "- numbered differently");
        return 0;
      }
      while ((m = re.exec(html))) {
        var url = Glue.decodeHtml(m[1]);
        url = (url.match(/src=["']([^"']+)/i) || [0, url])[1].trim(); // a few are whole <iframe> tags
        if (url.indexOf("//") === 0) url = "https:" + url;
        if (servers.indexOf(url) < 0 && Hosts.knows(url)) servers.push(url);
      }
      Glue.log(hit.title, "→", servers.map(function (s) { return s.split("/")[2]; }).join(", ") || "no servers");
      await Glue.mapLimit(servers, 8, async function (server) {
        (await Hosts.resolve(server)).forEach(function (l) {
          if (l.dead || seen[l.url]) return;
          seen[l.url] = true;
          var stream = {
            name: "Kirmalk " + l.host + (hit.dub ? " (Arabic dub)" : ""), title: label, url: l.url, quality: l.quality,
            provider: l.host, language: "ar", headers: l.headers
          };
          found.push(stream);
          count++;
          Glue.emit(stream);
        });
      });
      return count;
    }

    function run() {
      return Arabic.play({
        id: id, mediaType: mediaType, season: season, episode: episode, search: search, open: open,
        queries: function (t, s, e) {
          if (s > 1) return [t + " الموسم " + s + " الحلقة " + e, t + " " + s + " الحلقة " + e];
          // "الحلقة 1" also finds 10 to 19 and 100 to 199, so the first ones are asked for in words too.
          return [t + " الحلقة " + e].concat(e < 10 ? [t + " الحلقة " + e + " " + Arabic.ORDINALS[e - 1]] : []);
        }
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
