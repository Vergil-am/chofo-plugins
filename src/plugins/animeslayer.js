/*
 * Anime Slayer (anslayer.com, Arabic subs), ported from ani-cli-arabic's AnimeSlayerProvider.
 * Kitsu id (global KITSU_ID) → the app API's search → episode list → servers:
 *  - "cdn": the first-party CDN. google.php hands out a seed (the caller's IP), an AES-ECB token
 *    made from it unlocks v-qs.php, whose answer is an RNCryptor v3 envelope (PBKDF2-SHA1 +
 *    AES-CBC) listing MP4s: h / hh = 1080p, s = 720p, m = 480p.
 *  - "muilt": a list of third-party hosts; the ones a player can open are resolved (hosts.js).
 */
(function (global) {
  "use strict";

  var API = "https://anslayer.com/anime/public/";
  var HEADERS = {
    "Client-Id": "android-app2",
    "Client-Secret": "7befba6263cc14c90d2f1d6da2c5cf9b251bfbbd",
    Accept: "application/json",
    "User-Agent": Glue.UA
  };
  var CERT_SHA1 = "44D8B79265DDBB9C887320F64521A76D72F6D7D4";
  var RNC_PASSWORD = "android-app9>E>VBa=X%;[5BX~=Q~K";
  var C = global.CryptoJS || require("crypto-js");

  async function api(path, params) {
    var qs = Object.keys(params || {}).map(function (k) { return k + "=" + encodeURIComponent(params[k]); }).join("&");
    var res = await fetch(API + path + (qs ? "?" + qs : ""), { headers: HEADERS });
    if (!res.ok) throw new Error(path + " HTTP " + res.status);
    return res.json();
  }

  async function search(name) {
    var d = await api("animes/get-published-animes", { json: JSON.stringify({ list_type: "anime_list", anime_name: name, limit: 30 }) });
    return ((d.response || {}).data || []);
  }

  /** The best entry for the Kitsu titles: same name first, then the slug matcher with the season. */
  function pick(entries, info, isMovie) {
    var wanted = info.titles.map(Glue.norm);
    var exact = entries.filter(function (e) { return wanted.indexOf(Glue.norm(e.anime_name)) >= 0 || wanted.indexOf(Glue.norm(e.anime_english_title)) >= 0; });
    if (exact.length) return exact[0];
    var bySlug = {};
    entries.forEach(function (e) { bySlug[Glue.slugify(e.anime_name)] = e; });
    var slug = Glue.pickSlug(Object.keys(bySlug), info.titles, isMovie ? null : info.season);
    return slug ? bySlug[slug] : null;
  }

  function hexOf(wordArray) { return C.enc.Hex.stringify(wordArray); }

  async function cdnStreams(cdnUrl) {
    var f = (cdnUrl.match(/[?&]f=([^&]+)/) || [])[1], e = (cdnUrl.match(/[?&]e=([^&]+)/) || [])[1];
    if (!f || !e) return [];
    var seedRes = await fetch(API + "google.php", { headers: HEADERS });
    if (!seedRes.ok) throw new Error("google.php HTTP " + seedRes.status);
    var seed = (await seedRes.text()).trim();

    var key = C.enc.Utf8.parse((seed.slice(0, 10) + CERT_SHA1.slice(0, 22)).slice(0, 16));
    var native = JSON.stringify({ uhy: "com.anslayer", dma: 47, mvd: "1.5.10", vko: CERT_SHA1 });
    var token = C.enc.Base64.stringify(C.AES.encrypt(C.enc.Utf8.parse(native), key, { mode: C.mode.ECB, padding: C.pad.Pkcs7 }).ciphertext);

    var body = "f=" + encodeURIComponent(decodeURIComponent(f)) + "&e=" + encodeURIComponent(decodeURIComponent(e)) +
      "&inf=" + encodeURIComponent(JSON.stringify({ a: token, b: seed }));
    var res = await fetch(API + "v-qs.php", { method: "POST", headers: Object.assign({}, HEADERS, { "Content-Type": "application/x-www-form-urlencoded" }), body: body });
    var raw = (await res.text()).trim();
    if (!res.ok || !raw) throw new Error("v-qs.php HTTP " + res.status);

    // RNCryptor v3: version(1) options(1) encSalt(8) hmacSalt(8) iv(16) ciphertext hmac(32)
    var env = hexOf(C.enc.Base64.parse(raw));
    if (env.length <= 66 * 2) throw new Error("short CDN envelope");
    var encKey = C.PBKDF2(C.enc.Utf8.parse(RNC_PASSWORD), C.enc.Hex.parse(env.slice(4, 20)), { keySize: 8, iterations: 10000, hasher: C.algo.SHA1 });
    var plain = C.AES.decrypt({ ciphertext: C.enc.Hex.parse(env.slice(68, env.length - 64)) }, encKey,
      { iv: C.enc.Hex.parse(env.slice(36, 68)), mode: C.mode.CBC, padding: C.pad.Pkcs7 });
    var list = JSON.parse(C.enc.Utf8.stringify(plain));

    return list.filter(function (x) { return x && x.file; }).map(function (x) {
      var file = x.file;
      var quality = /hh\.mp4|[^a-z]h\.mp4/.test(file) ? "1080p" : /m\.mp4/.test(file) ? "480p" : "720p";
      return { url: file, headers: { "User-Agent": Glue.UA }, quality: quality, host: "CDN" + (/hh\.mp4/.test(file) ? " HQ" : ""),
        // The CDN answers range requests but never sends Accept-Ranges.
        hidesSeeking: true };
    });
  }

  // Hosts hosts.js can turn into a file; the rest (dood, filemoon, vidmoly…) only offer a web player.
  var PLAYABLE = /mediafire|mp4upload|ok\.ru|goodstream|drive\.google|pixeldrain|streamtape|mixdrop|mxdrop|lulustream|uqload/i;

  async function multiStreams(urls, show) {
    var names = [];
    urls.forEach(function (u) {
      var n = (u.match(/[?&]n=([^&]+)/) || [])[1];
      if (n && names.indexOf(n) < 0) names.push(n);
    });
    var links = [];
    for (var i = 0; i < names.length; i++) {
      var n = names[i];
      // a-reslayer.com, the app's old mirror, no longer answers.
      var ends = ["https://anslayer.com/la/public/api/f2?n=", "https://anslayer.com/la/public/api/f?n="];
      var lists = await Glue.mapLimit(ends, 4, async function (base) {
        var res = await Glue.fetchT(base + n, { headers: { "User-Agent": "Mozilla/5.0" } }, 6000);
        return res.ok ? res.json() : [];
      });
      lists.forEach(function (l) {
        (Array.isArray(l) ? l : []).forEach(function (u) { if (typeof u === "string" && PLAYABLE.test(u) && links.indexOf(u) < 0) links.push(u); });
      });
    }
    Glue.log(links.length, "playable host links");
    await Glue.mapLimit(links, 4, async function (u) { (await Hosts.resolve(u)).forEach(show); });
  }

  async function getStreams(id, mediaType, season, episode) {
    if (!global.KITSU_ID) { Glue.log("not anime from Kitsu (no KITSU_ID): skipped"); return []; }
    var info = await Glue.kitsuInfo(global.KITSU_ID);
    var isMovie = mediaType === "movie" || info.subtype === "movie";

    var entry = null;
    for (var i = 0; i < info.titles.length && !entry; i++) {
      var found = await search(info.titles[i]);
      entry = pick(found, info, isMovie);
      Glue.log("search", JSON.stringify(info.titles[i]), "→", found.length, "results, picked", entry && entry.anime_name);
    }
    if (!entry) return [];

    var d = (await api("anime/get-anime-details", { anime_id: entry.anime_id, fetch_episodes: "Yes", more_info: "Yes" })).response || {};
    var eps = d.episodes && d.episodes.data ? d.episodes.data : (d.episodes || []);
    var n = isMovie ? 1 : (episode || 1);
    var ep = eps.filter(function (e) { return Number(e.episode_number) === n; })[0] || (isMovie ? eps[0] : null);
    if (!ep) { Glue.log("episode", n, "not listed (", eps.length, "episodes )"); return []; }

    var servers = ep.episode_urls || [], cdn = [], multi = [];
    servers.forEach(function (s) {
      var name = String(s.episode_server_name || "").toLowerCase(), url = s.episode_url || "";
      if (!url) return;
      if (name === "cdn" || /vq\.php|v-qs\.php/.test(url)) {
        cdn.push(url);
        var f = (url.match(/[?&]f=([^&]+)/) || [])[1], e = (url.match(/[?&]e=([^&|]+)/) || [])[1];
        if (f && e) multi.push("https://anslayer.com/la/public/api/f2?n=" + f + "\\" + e);
      } else if (name === "muilt" || /\/api\/f/.test(url)) {
        multi.push(url);
      }
    });

    var streams = [];
    function show(s) {
      streams.push(Glue.emit({
        name: "Anime Slayer " + s.host + " " + s.quality,
        title: (entry.anime_name || "") + (isMovie ? "" : " · " + n),
        url: s.url,
        quality: s.quality,
        provider: s.host,
        headers: s.headers,
        hidesSeeking: !!s.hidesSeeking
      }));
    }

    // The CDN and the third-party hosts are asked at the same time: some mirrors hang until their timeout.
    await Promise.all(cdn.map(function (u) {
      return cdnStreams(u).then(function (list) { list.forEach(show); }).catch(function (err) { Glue.log("CDN failed:", err && err.message || err); });
    }).concat([multiStreams(multi, show).catch(function (err) { Glue.log("hosts failed:", err && err.message || err); })]));
    // Where links show one by one they keep that order; elsewhere the best quality goes first.
    if (typeof global.onStream !== "function") {
      var order = { "1080p": 0, "720p": 1, "480p": 2, "360p": 3 };
      streams.sort(function (a, b) { return (order[a.quality] == null ? 9 : order[a.quality]) - (order[b.quality] == null ? 9 : order[b.quality]); });
    }
    return streams;
  }

  module.exports = { getStreams: getStreams };
})(globalThis);
