/*
 * WitAnime (witanime.site, Arabic subs), ported from yuzono/anime-extensions' ar/witanime.
 * Kitsu id (global KITSU_ID) → search → slug → /watch/{slug}/{ep} (CSRF token) → POST …/sources →
 * server tokens → POST {kind}-source/{token}, then {kind}-gate/{token} redirects to the host → hosts.js.
 *
 * What the site insists on:
 * - `sec-ch-ua` naming the same Chrome version as the User-Agent, else /sources answers 404
 * - no Referer on the gate
 * - `X-Watch-Page` when unlocking a server: a checksum of the server list's `page` and the token, else 404
 * - about 15 requests a minute, not in bursts. A server takes two, so requests go one a second,
 *   servers are opened best first until the minute's requests are used, and the first 429 ends
 *   the run with what was found.
 */
(function (global) {
  "use strict";

  var BASE = "https://witanime.site";
  var UA = Glue.UA;
  var CHROME = UA.match(/Chrome\/(\d+)/)[1];
  var BROWSER = {
    "user-agent": UA,
    "sec-ch-ua": '"Google Chrome";v="' + CHROME + '", "Not/A)Brand";v="24", "Chromium";v="' + CHROME + '"'
  };
  var TIERS = { "4K": "4K", FHD: "1080p", HD: "720p", SD: "480p" };
  var RANK = { FHD: 0, HD: 1, "4K": 2, SD: 3 };

  // Best first: hosts that give several qualities or a fast file. Last: Mega limits how much one
  // can watch (and is skipped by app versions that can't decrypt it), Workupload can't seek, and the
  // site's MediaFire files are ZIPs.
  var SERVERS = ["yonaplay", "videa", "hgcloud", "ok", "google", "mp4upload", "videas", "pixeldrain", "hexload", "gofile", "4shared", "mega", "workupload", "mediafire"];
  // Asking for wahmi ("fake") always got a 429, which would end the run.
  var SKIP = ["linkbox", "transfer", "wahmi"].concat(Hosts.playsMega() ? [] : ["mega"]);
  var MAX_REQUESTS = 15; // the 16th in a minute was refused
  var GAP_MS = 1100;
  var DEADLINE_MS = 28000; // the app stops a plugin after 30 s

  function limited() { var e = new Error("the site asks to slow down (429)"); e.limited = true; return e; }

  function createSession() {
    var jar = {}, nextAt = 0;
    async function request(path, options) {
      request.count++;
      var now = Date.now(), wait = nextAt - now;
      nextAt = Math.max(now, nextAt) + GAP_MS;
      if (wait > 0) await new Promise(function (r) { setTimeout(r, wait); });
      options = options || {};
      var headers = Object.assign({}, BROWSER, options.headers || {});
      if (Object.keys(jar).length) headers.cookie = Glue.cookieHeader(jar);
      var res = await Glue.fetchT(/^https?:/.test(path) ? path : BASE + path, Object.assign({}, options, { headers: headers }));
      Glue.absorbCookies(res, jar);
      if (res.status === 429) throw limited();
      return res;
    }
    request.count = 0;
    return request;
  }

  function slugs(html, kind) {
    var out = [], re = new RegExp("href=[\"'](?:https?://(?:www\\.)?witanime\\.site)?/" + kind + "/([^/\"'?#]+)[\"']", "gi"), m;
    while ((m = re.exec(html))) {
      var slug = decodeURIComponent(m[1]);
      if (out.indexOf(slug) < 0) out.push(slug);
    }
    return out;
  }

  /** The /watch/ path of the anime's episode, or of the movie. */
  async function findWatchPath(request, info, isMovie, episode) {
    // Each search counts against the rate limit, so only the likeliest titles are tried.
    for (var i = 0; i < Math.min(info.titles.length, 3); i++) {
      var res = await request("/search?q=" + encodeURIComponent(info.titles[i]), { headers: { referer: BASE + "/" } });
      if (!res.ok) { Glue.log("search HTTP", res.status); continue; }
      var html = await res.text();
      var slug = Glue.pickSlug(slugs(html, isMovie ? "movie" : "anime"), info.titles, isMovie ? null : info.season);
      Glue.log("search", JSON.stringify(info.titles[i]), "→", slug);
      if (slug) return isMovie ? "/watch/movie/" + slug : "/watch/" + slug + "/" + episode;
    }
    return null;
  }

  async function loadServers(request, path) {
    var page = await request(path, { headers: { referer: BASE + "/" } });
    if (!page.ok) throw new Error("episode page HTTP " + page.status);
    var html = await page.text();
    var csrf = (html.match(/<meta[^>]+name=["']csrf-token["'][^>]+content=["']([^"']+)/i) || [])[1];
    if (!csrf) throw new Error("the episode page has no CSRF token");
    var sources = (html.match(/sourcesUrl:\s*'([^']+)'/) || [])[1];
    var ajax = { accept: "application/json", referer: BASE + path, origin: BASE, "x-csrf-token": csrf };
    var res = await request(sources ? sources.replace(/\\\//g, "/") : path + "/sources", { method: "POST", headers: ajax });
    if (!res.ok) throw new Error("server list HTTP " + res.status);
    var data = await res.json(), servers = [];
    [["stream", data.players], ["download", data.downloads]].forEach(function (group) {
      // An empty group comes as [] instead of {}.
      Object.keys(group[1] || {}).forEach(function (tier) {
        [].concat(group[1][tier]).forEach(function (s) {
          if (!s || !/^[a-f0-9]{64}$/.test(s.token || "")) return;
          servers.push({ kind: group[0], tier: tier, token: s.token, label: String(s.label || "").toLowerCase(), version: s.version || "sub", lang: s.lang || "jp" });
        });
      });
    });
    return { servers: servers, ajax: ajax, page: typeof data.page === "string" ? data.page : "" };
  }

  /** The servers in the order to open them: originals before dubs, each host once before a host's second quality. */
  function pick(servers) {
    var seen = {};
    return servers.filter(function (s) { return SKIP.indexOf(s.label) < 0; })
      .map(function (s, i) {
        var known = SERVERS.indexOf(s.label);
        return { s: s, i: i, foreign: (s.version === "dub" ? 2 : 0) + (s.lang !== "jp" ? 1 : 0), host: known < 0 ? SERVERS.length : known, tier: s.tier in RANK ? RANK[s.tier] : 4 };
      })
      .sort(function (a, b) { return a.foreign - b.foreign || a.tier - b.tier || a.host - b.host || a.i - b.i; })
      .map(function (x) {
        var key = x.s.label + x.s.version + x.s.lang;
        x.again = seen[key] || 0;
        seen[key] = x.again + 1;
        return x;
      })
      .sort(function (a, b) { return a.foreign - b.foreign || a.again - b.again || a.host - b.host || a.tier - b.tier || a.i - b.i; })
      .map(function (x) { return x.s; });
  }

  /** The site's checksum (its app.js): FNV-1a with two seeds, over the list's [page] around the server's token. */
  function watchPage(page, token) {
    // The empty part is where its player says why nobody is watching (a hidden tab).
    var text = [page, token, "", page].join("|");
    return [0x811c9dc5, 0x9747b28c].map(function (h) {
      for (var i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
      return ("0000000" + (h >>> 0).toString(16)).slice(-8);
    }).join("");
  }

  /** Unlocks the server's token for this session, then reads where its gate redirects to. */
  async function hostUrl(request, server, list) {
    var headers = list.page ? Object.assign({ "x-watch-page": watchPage(list.page, server.token) }, list.ajax) : list.ajax;
    var unlocked = await request("/watch/" + server.kind + "-source/" + server.token, { method: "POST", headers: headers });
    if (!unlocked.ok) throw new Error("source HTTP " + unlocked.status);
    var gate = "/watch/" + server.kind + "-gate/" + server.token;
    var res = await request(gate, { redirect: "manual" });
    var to = res.headers.get("location");
    if (to) return new URL(to, BASE + gate).href;
    if (!res.ok) throw new Error("gate HTTP " + res.status);
    var m = (await res.text()).match(/<(?:iframe|video|source)[^>]+src=["']([^"']+)["']/i);
    if (!m) throw new Error("the gate has no host link");
    return new URL(Glue.decodeHtml(m[1]), BASE + gate).href;
  }

  async function hostStreams(url, server, title) {
    var links = Hosts.isArchive(url) && !/mediafire/i.test(url) ? [] : await Hosts.resolve(url);
    if (!links.length && !Hosts.knows(url)) links = await Hosts.anyPage(url);
    Glue.log(server.label, server.tier, "→", url.split("/")[2], links.length + " link(s)");
    return links.filter(function (l) { return !l.dead && !Hosts.isArchive(l.url); }).map(function (l) {
      var host = l.host || server.label;
      return {
        name: "WitAnime " + host + (server.version === "dub" ? " (dub)" : "") + (server.lang !== "jp" ? " [" + server.lang.toUpperCase() + "]" : ""),
        title: title,
        url: l.url,
        quality: l.quality && l.quality !== "Auto" ? l.quality : TIERS[server.tier] || "Auto",
        provider: host,
        headers: l.headers,
        hidesSeeking: !!l.hidesSeeking
      };
    });
  }

  async function getStreams(id, mediaType, season, episode) {
    if (!global.KITSU_ID) { Glue.log("not anime from Kitsu (no KITSU_ID): skipped"); return []; }
    var started = Date.now(), request = createSession(), found = [], seen = {};

    async function run() {
      var info = await Glue.kitsuInfo(global.KITSU_ID);
      var isMovie = mediaType === "movie" || info.subtype === "movie";
      // A Kitsu entry is one season, numbered from 1, like the site's pages.
      var path = await findWatchPath(request, info, isMovie, episode || 1);
      if (!path) return;
      var list = await loadServers(request, path);
      var chosen = pick(list.servers), title = path.replace(/^\/watch\/(movie\/)?/, "").replace("/", " · ");
      Glue.log(list.servers.length, "servers, in order:", chosen.map(function (s) { return s.label + " " + s.tier; }).join(", "));

      var pending = [];
      for (var i = 0; i < chosen.length && request.count + 2 <= MAX_REQUESTS; i++) {
        try {
          var url = await hostUrl(request, chosen[i], list);
          // The host is read while the next gate opens.
          pending.push(hostStreams(url, chosen[i], title).then(function (streams) {
            streams.forEach(function (s) {
              if (seen[s.url]) return;
              seen[s.url] = true;
              found.push(s);
              Glue.emit(s);
            });
          }, function (e) { Glue.log("host failed:", e && e.message || e); }));
        } catch (e) {
          Glue.log(chosen[i].label, "failed:", e && e.message || e);
          if (e.limited) break;
        }
      }
      Glue.log("opened", i, "of", chosen.length, "with", request.count, "requests");
      await Promise.all(pending);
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
