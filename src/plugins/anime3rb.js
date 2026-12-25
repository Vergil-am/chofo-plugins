/*
 * Anime3rb (anime3rb.com, Arabic subs), ported from ani-cli-arabic's AnimeAPI.
 * Kitsu id (global KITSU_ID) → Livewire search → slug → /episode/{slug}/{n} → vid3rb player →
 * MP4 sources (1080p / 720p / 480p), each resolved to its CDN file.
 */
(function (global) {
  "use strict";

  var BASE = "https://anime3rb.com";
  var UA = Glue.UA;
  var PAGE = { "user-agent": UA, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "accept-language": "ar,en;q=0.9" };

  async function page(url, jar, extra) {
    var headers = Object.assign({}, PAGE, extra || {});
    if (jar) headers.cookie = Glue.cookieHeader(jar);
    var res = await fetch(url, { headers: headers });
    if (jar) Glue.absorbCookies(res, jar);
    return { status: res.status, text: await res.text() };
  }

  /** The search component's snapshot, CSRF token and update URL, from the home page. */
  async function livewire(jar) {
    var home = await page(BASE + "/", jar);
    if (home.status !== 200) throw new Error("home HTTP " + home.status);
    var csrf = (home.text.match(/data-csrf="([^"]+)"/) || home.text.match(/csrf-token"[^>]*content="([^"]+)"/) || [])[1];
    var snapshot = null, re = /wire:snapshot="([^"]+)"/g, m;
    while ((m = re.exec(home.text))) {
      var d = Glue.decodeHtml(m[1]);
      if (d.indexOf('"name":"search"') >= 0) { snapshot = d; break; }
    }
    var uri = (home.text.match(/data-update-uri="([^"]+)"/) || [])[1] || BASE + "/livewire/update";
    if (!csrf || !snapshot) throw new Error("no search component on the home page");
    return { csrf: csrf, snapshot: snapshot, uri: uri };
  }

  async function search(lw, jar, query) {
    var res = await fetch(lw.uri, {
      method: "POST",
      headers: {
        "user-agent": UA, accept: "application/json", "content-type": "application/json",
        "x-livewire": "true", "x-csrf-token": lw.csrf, referer: BASE + "/", origin: BASE,
        cookie: Glue.cookieHeader(jar)
      },
      body: JSON.stringify({ _token: lw.csrf, components: [{ snapshot: lw.snapshot, updates: { query: query, deep: false }, calls: [] }] })
    });
    Glue.absorbCookies(res, jar);
    if (!res.ok) throw new Error("search HTTP " + res.status);
    var comp = ((await res.json()).components || [])[0] || {};
    if (comp.snapshot) lw.snapshot = comp.snapshot;
    var html = (comp.effects || {}).html || "", out = [], m, re = /\/titles\/([a-z0-9-]+)["'?\\]/g;
    while ((m = re.exec(html))) {
      var slug = m[1];
      if (["list", "tv", "movie", "ova", "ona", "special"].indexOf(slug) < 0 && out.indexOf(slug) < 0) out.push(slug);
    }
    return out;
  }

  /** The vid3rb player URL on an episode page (Livewire snapshot first, then any player link). */
  function playerUrl(html) {
    var m = html.match(/video_url&quot;:&quot;(.+?)&quot;/) || html.match(/"video_url"\s*:\s*"(https?:[^"]+)"/);
    if (m) return Glue.decodeHtml(m[1]).replace(/\\\//g, "/");
    m = html.match(/https?:\/\/[a-z0-9.-]*vid3rb\.com\/player\/[a-zA-Z0-9_-]+(?:\?[^"'<>\s]+)?/);
    return m ? Glue.decodeHtml(m[0]) : null;
  }

  function playerSources(html) {
    var re = /video_sources\s*=\s*(\[[\s\S]*?\]);/g, m, best = [];
    while ((m = re.exec(html))) {
      try {
        var list = JSON.parse(m[1]);
        if (list.length > best.length) best = list;
      } catch (e) {}
    }
    return best.filter(function (s) { return s && s.src && !s.premium; });
  }

  /** The CDN file a vid3rb /video/ link redirects to (the link itself if it doesn't). */
  async function cdnUrl(src, player) {
    try {
      var res = await fetch(src, { redirect: "manual", headers: { "user-agent": UA, referer: player } });
      var loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) return loc;
    } catch (e) {}
    return src;
  }

  async function getStreams(id, mediaType, season, episode) {
    if (!global.KITSU_ID) { Glue.log("not anime from Kitsu (no KITSU_ID): skipped"); return []; }
    var info = await Glue.kitsuInfo(global.KITSU_ID);
    var isMovie = mediaType === "movie" || info.subtype === "movie";
    var jar = {};
    var lw = await livewire(jar);

    var slug = null;
    for (var i = 0; i < info.titles.length && !slug; i++) {
      var found = await search(lw, jar, info.titles[i]);
      slug = Glue.pickSlug(found, info.titles, isMovie ? null : info.season);
      Glue.log("search", JSON.stringify(info.titles[i]), "→", found.length, "results, picked", slug);
    }
    if (!slug) return [];

    var n = isMovie ? 1 : (episode || 1);
    var ep = await page(BASE + "/episode/" + slug + "/" + n, jar);
    if (ep.status !== 200 && n === 1) ep = await page(BASE + "/titles/" + slug, jar);
    if (ep.status !== 200) { Glue.log("episode", n, "HTTP", ep.status); return []; }
    var player = playerUrl(ep.text);
    if (!player) { Glue.log("no player on the episode page"); return []; }

    var pl = await page(player, null, { referer: BASE + "/" });
    var sources = playerSources(pl.text);
    Glue.log(sources.length, "sources");
    return Promise.all(sources.map(async function (s) {
      var quality = Glue.resolution(String(s.res || "") + " " + (s.label || "")) || "Auto";
      return Glue.emit({
        name: "Anime3rb " + quality,
        title: slug + (isMovie ? "" : " · " + n),
        url: await cdnUrl(s.src, player),
        quality: quality,
        provider: "vid3rb",
        headers: { "User-Agent": UA, Referer: "https://video.vid3rb.com/" }
      });
    }));
  }

  module.exports = { getStreams: getStreams };
})(globalThis);
