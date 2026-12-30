/*
 * AnimeBlkom (animeblkom.net: anime series, films, OVAs and specials with Arabic subs).
 *
 * The Kitsu entry's titles → /search?query= → the entry's page name → /watch/<name>/<episode>, which lists
 * its servers. "Blkom" is the site's own player (bkvideo.site), with one MP4 per quality; the others are
 * video hosts, for hosts.js. Like Kitsu, the site has a page per season.
 *
 * animeblkom.net is behind Cloudflare's check (bkvideo.site isn't). The app shows it to the user, then
 * sends the cookies with every request. In node it answers 403 without them.
 */
(function (global) {
  "use strict";

  var BASE = "https://animeblkom.net";
  var DEADLINE_MS = 28000; // the app stops a plugin after 30 s
  var WORDS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6 };
  var ROMAN = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };

  /** The page's HTML, or null when there's no such page. The site answers 503 now and then: it's asked again. */
  async function get(url) {
    var res;
    for (var tries = 0; tries < 3; tries++) {
      if (tries) await new Promise(function (r) { setTimeout(r, 1500 * tries); });
      res = await Glue.fetchT(url, { headers: { "user-agent": Glue.UA, referer: BASE + "/" } }, 12000);
      if (res.status !== 503 || res.headers.get("cf-mitigated")) break;
    }
    if (res.headers.get("cf-mitigated") === "challenge") throw new Error("Cloudflare's check wasn't passed");
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return res.text();
  }

  /** What a name says: { base, season, part }. "Spy x Family Season 2" and "SPY×FAMILY 2nd Season" compare equal. */
  function parse(name) {
    var season = 0, part = 0;
    var s = String(name || "").toLowerCase().replace(/×/g, "x");
    if (s.normalize) s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    s = s.replace(/\(tv\)/g, " ")
      .replace(/\b(?:part|cour)\s+(\d+)\b|\b(\d+)(?:st|nd|rd|th)\s+(?:part|cour)\b/, function (_, a, b) { part = Number(a || b); return " "; })
      .replace(/\bseason\s+(\d+)\b|\b(\d+)(?:st|nd|rd|th)\s+season\b|\b(first|second|third|fourth|fifth|sixth)\s+season\b/, function (_, a, b, c) { season = Number(a || b) || WORDS[c]; return " "; });
    if (!season) s = s.replace(/\s(ii|iii|iv|v|vi)(?=\s*(?::|$))/, function (_, r) { season = ROMAN[r]; return " "; });
    return { base: Glue.norm(s), season: season || 1, part: part || 1 };
  }

  /** "Kimetsu no Yaiba Movie: Mugen Ressha-hen" is "Kimetsu no Yaiba: Mugen Ressha-hen" on Kitsu. */
  function filmKey(name) {
    return parse(String(name).replace(/\b(?:the\s+)?movie\b/ig, " ")).base;
  }

  async function search(title) {
    var html = await get(BASE + "/search?query=" + encodeURIComponent(title)) || "", out = [];
    html.split('<div class="content-inner">').slice(1).forEach(function (card) {
      var m = card.match(/<div class="name">\s*<a href="[^"]*?\/([a-z]+)\/([^"\/]+)">([^<]*)</);
      if (!m) return;
      var name = Glue.decodeHtml(m[3]).trim(), year = card.match(/title="سنة الانتاج">\s*(\d{4})/);
      out.push({ type: m[1], slug: m[2], name: name, is: parse(name), film: filmKey(name), year: year ? Number(year[1]) : null });
    });
    return out;
  }

  /** The search result that is the entry [info], or null. */
  async function find(info, isMovie) {
    var parsed = info.titles.map(parse), type = isMovie ? "movie" : { TV: "anime" }[info.subtype] || String(info.subtype || "").toLowerCase();
    // Some of the titles leave the season out, so it's the highest that any of them gives.
    var season = Math.max.apply(null, parsed.map(function (p) { return p.season; }));
    var part = Math.max.apply(null, parsed.map(function (p) { return p.part; }));
    var bases = parsed.map(function (p) { return p.base; }).filter(Boolean), films = info.titles.map(filmKey).filter(Boolean);
    function apart(c) { return c.year && info.year ? Math.abs(c.year - info.year) : 1; }

    /** Those that fit, best first: of a name's several pages, the one from the entry's year. */
    function fitting(cards) {
      var named = cards.filter(function (c) {
        if ((c.type === "movie") !== isMovie || apart(c) > 1) return false;
        return isMovie ? films.indexOf(c.film) >= 0 : bases.indexOf(c.is.base) >= 0;
      });
      var fits = isMovie ? named : named.filter(function (c) { return c.is.season === season && c.is.part === part; });
      // A second part can be named as a season, or the other way around: then the year says which it is.
      if (!fits.length && (season > 1 || part > 1)) {
        fits = named.filter(function (c) { return apart(c) === 0 && c.year && (c.is.season > 1 || c.is.part > 1); });
        if (fits.length > 1) fits = [];
      }
      return fits.sort(function (a, b) { return apart(a) - apart(b) || (b.type === type) - (a.type === type); });
    }

    var done = {}, queries = info.titles.filter(function (t) { var k = Glue.norm(t); return k && !done[k] && (done[k] = true); }).slice(0, 5);
    for (var i = 0; i < queries.length; i++) {
      var cards = await search(queries[i]), hit = fitting(cards)[0];
      Glue.log("search", JSON.stringify(queries[i]), "→", cards.length, "result(s)", hit ? "· " + hit.name : "");
      if (hit) return hit;
    }
    return null;
  }

  /** The site's own player: an MP4 per quality. */
  async function blkom(url) {
    var html = await get(url) || "", out = [], re = /<source\s+src="([^"]+)"[^>]*?label="([^"]*)"/g, m;
    while ((m = re.exec(html))) {
      // It answers ranges, but doesn't say so with Accept-Ranges.
      out.push({ url: Glue.decodeHtml(m[1]), quality: Glue.resolution(m[2]) || "Auto", host: "Blkom", headers: { "User-Agent": Glue.UA, Referer: "https://bkvideo.site/" }, hidesSeeking: true });
    }
    return out.reverse();
  }

  /** The episode's servers that can be opened, the site's own first: { url, own, group: who subbed it }. */
  function servers(html) {
    var own = [], others = [], seen = {}, re = /<span class="server\s([^"]*)">\s*<a\b[^>]*?data-src="([^"]+)"/g, m;
    while ((m = re.exec(html))) {
      var link = Glue.decodeHtml(m[2]).trim(), isOwn = /^https?:\/\/(?:[\w-]+\.)*bkvideo\.site\//.test(link);
      if (seen[link] || !isOwn && !Hosts.knows(link)) continue;
      seen[link] = true;
      // "fansub" is what it says when it doesn't know.
      var group = m[1].replace(/\bactive\b/, "").trim();
      (isOwn ? own : others).push({ url: link, own: isOwn, group: group === "fansub" ? "" : group });
    }
    return own.concat(others);
  }

  async function getStreams(id, mediaType, season, episode) {
    if (!global.KITSU_ID) { Glue.log("not anime from Kitsu (no KITSU_ID): skipped"); return []; }
    var found = [], seen = {}, started = Date.now();

    async function run() {
      var info = await Glue.kitsuInfo(global.KITSU_ID);
      var isMovie = mediaType === "movie" || info.subtype === "movie", number = isMovie ? 1 : episode || 1;
      var show = await find(info, isMovie);
      if (!show) return;
      var html = await get(BASE + "/watch/" + show.slug + "/" + number);
      if (!html) { Glue.log(show.name, "has no episode", number); return; }
      var list = servers(html), label = show.name + (isMovie ? "" : " · " + number);
      Glue.log(label, "→", list.map(function (s) { return s.url.split("/")[2]; }).join(", ") || "no servers");
      await Glue.mapLimit(list, 6, async function (server) {
        (server.own ? await blkom(server.url) : await Hosts.resolve(server.url)).forEach(function (l) {
          // Some hosts answer "/embed/novideo.mp4" for a deleted video.
          if (l.dead || seen[l.url] || !/^https?:\/\//.test(l.url)) return;
          seen[l.url] = true;
          var stream = { name: "AnimeBlkom " + l.host, title: label + (server.group ? " · " + server.group : ""), url: l.url, quality: l.quality, provider: l.host, language: "ar", headers: l.headers };
          if (l.hidesSeeking) stream.hidesSeeking = true;
          found.push(stream);
          Glue.emit(stream);
        });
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
