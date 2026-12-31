/*
 * EgyDead (egydead.live: films, series and anime, Arabic subs and some dubs), ported from
 * yuzono/anime-extensions' ar/egydead.
 *
 * TMDB titles (anime: the Kitsu entry's) → search → the film's page, or /season/{slug}-s05/ → its
 * episode → POST View=1 shows the page's servers → hosts.js. MegaMax is a list of mirrors: every
 * quality on several hosts.
 *
 * The whole site is behind Cloudflare's check. The app shows it to the user, then sends the cookies
 * with every request. In node it answers 403 without them.
 *
 * Byse (Filemoon) is left out: it wants a signed browser attestation and a captcha.
 */
(function (global) {
  "use strict";

  // egydead.live leads to the current numbered domain, so a move to tv13 needs no update.
  var HOME = "https://egydead.live/";
  var DEFAULT_BASE = "https://tv12.egydead.live";
  var UA = Glue.UA;
  var DEADLINE_MS = 25000; // the app stops a plugin after 30 s
  var MAX_LINKS = 14;

  var NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ii: 2, iii: 3, iv: 4 };

  async function get(url, options) {
    options = options || {};
    var res = await Glue.fetchT(url, Object.assign({}, options, { headers: Object.assign({ "user-agent": UA }, options.headers || {}) }), 12000);
    if (res.headers.get("cf-mitigated") === "challenge") throw new Error("Cloudflare's check wasn't passed");
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return { url: res.url || url, text: await res.text() };
  }

  async function currentBase() {
    try {
      var m = (await get(HOME)).url.match(/^https?:\/\/[^/]*egydead\.[^/]+/);
      if (m) return m[0];
    } catch (e) { Glue.log("home:", e && e.message || e); }
    return DEFAULT_BASE;
  }

  /** "Dune: Part Two" and "Dune Part 2" compare equal. */
  function key(title) {
    return Glue.norm(String(title || "").toLowerCase().replace(/[a-z]+/g, function (w) { return NUMBERS[w] || w; }).replace(/&/g, " and "));
  }

  /** A result card: what it links to, its Latin title without year, its year and season. */
  function parseCards(html) {
    var out = [], re = /<li class="movieItem[^"]*">\s*<a href="([^"]+)"(?:\s+title="([^"]*)")?/g, m;
    while ((m = re.exec(html))) {
      var url = Glue.decodeHtml(m[1]), title = Glue.decodeHtml(m[2]);
      var path = url.replace(/^https?:\/\/[^/]+/, "");
      var kind = (path.match(/^\/(season|serie|episode|assembly)\//) || [])[1] || "movie";
      var latin = title.replace(/(الموسم|الحلقة|الحلقه)[\s\S]*$/, "").replace(/[\u0600-\u06ff]+/g, " ").replace(/\s+/g, " ").trim();
      var year = (latin.match(/^.+?\s\(?((?:19|20)\d\d)\)?$/) || [])[1];
      var season = (decodeURIComponent(path).match(/-s(\d{1,2})(?=\D|$)/) || [])[1];
      out.push({
        url: url, kind: kind, title: title, name: key(year ? latin.replace(/\s\(?\d{4}\)?$/, "") : latin), full: key(latin),
        year: year ? Number(year) : null, season: season ? Number(season) : null, dub: /مدبلج/.test(title)
      });
    }
    return out;
  }

  function sameTitle(card, wanted) {
    return wanted.indexOf(card.name) >= 0 || wanted.indexOf(card.full) >= 0;
  }

  async function search(base, title) {
    var html = (await get(base + "/page/1/?s=" + encodeURIComponent(title))).text;
    var at = html.indexOf("catHolder");
    return at < 0 ? [] : parseCards(html.slice(at));
  }

  async function findMovies(base, titles, year) {
    var wanted = titles.map(key).filter(Boolean);
    for (var i = 0; i < titles.length && i < 3; i++) {
      var hits = (await search(base, titles[i])).filter(function (c) {
        return c.kind === "movie" && sameTitle(c, wanted) && (!year || !c.year || Math.abs(c.year - year) <= 1);
      });
      Glue.log("search", JSON.stringify(titles[i]), "→", hits.length, "film(s)");
      if (hits.length) return hits;
    }
    return [];
  }

  async function findSeasons(base, titles, season) {
    var wanted = titles.map(key).filter(Boolean);
    function fits(c) { return c.kind === "season" && (c.season || 1) === season; }
    for (var i = 0; i < titles.length && i < 3; i++) {
      var cards = (await search(base, titles[i])).filter(function (c) { return sameTitle(c, wanted); });
      var hits = cards.filter(fits);
      var show = cards.filter(function (c) { return c.kind === "serie"; })[0];
      // A long show's older seasons can be past the first results; its own page lists them all.
      if (!hits.length && show) hits = parseCards((await get(show.url)).text).filter(function (c) { return fits(c) && sameTitle(c, wanted.concat(show.name)); });
      Glue.log("search", JSON.stringify(titles[i]), "→", cards.length, "match(es),", hits.length, "for season", season);
      if (hits.length) return hits;
    }
    return [];
  }

  /** The year a film's, season's or show's page gives. */
  async function pageYear(url) {
    var m = (await get(url)).text.match(/<a href="[^"]*\/year\/((?:19|20)\d\d)\/?"/);
    return m ? Number(m[1]) : null;
  }

  /**
   * The seasons of a show listed by its short name: "Frieren" for "Frieren: Beyond Journey's End". Another
   * show can have that name ("Fullmetal Alchemist"), so the page's year has to be [year]: the season's own,
   * or with [ofShow] the whole show's.
   */
  async function findShortNamed(base, titles, season, year, ofShow) {
    var short = titles.map(function (t) { return (t.match(/^([^:]+):\s/) || [])[1]; }).filter(function (t, i, all) { return t && all.indexOf(t) === i; });
    for (var i = 0; year && i < short.length && i < 2; i++) {
      var hits = await findSeasons(base, [short[i]], season), right = [];
      for (var j = 0; j < hits.length && j < 2; j++) {
        var page = hits[j].url;
        if (ofShow && season > 1) {
          var first = (await findSeasons(base, [short[i]], 1))[0];
          if (!first) continue;
          page = first.url;
        }
        if (await pageYear(page) === year) right.push(hits[j]);
      }
      if (right.length) return right;
    }
    return [];
  }

  /** The page of [episode] on a season's page. */
  async function episodeUrl(seasonUrl, episode) {
    var html = (await get(seasonUrl)).text, at = html.indexOf("EpsList");
    if (at < 0) return null;
    var list = html.slice(at, html.indexOf("</div>", at)), re = /<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g, m;
    while ((m = re.exec(list))) {
      var n = m[2].match(/\d+/);
      if (n && Number(n[0]) === episode) return Glue.decodeHtml(m[1]);
    }
    return null;
  }

  /** The servers of a film's or an episode's page, MegaMax opened into its mirrors. */
  async function servers(pageUrl) {
    var html = (await get(pageUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", referer: pageUrl }, body: "View=1" })).text;
    var out = [], re = /<li[^>]*\sdata-link="([^"]+)"[^>]*>([\s\S]*?)<\/li>/g, m;
    while ((m = re.exec(html))) {
      var url = Glue.decodeHtml(m[1]);
      if (url.indexOf("//") === 0) url = "https:" + url;
      out.push({ url: url, name: m[2].replace(/<[^>]+>|\s+/g, " ").trim(), quality: null });
    }
    var lists = await Glue.mapLimit(out, 4, async function (s) {
      return /megamax/i.test(s.name) || /\.sbs\/iframe\//.test(s.url) ? Hosts.megamax(s.url) : [s];
    });
    var seen = {};
    out = [].concat.apply([], lists.filter(Boolean)).filter(function (s) {
      return !/byse/i.test(s.name + s.url) && !seen[s.url] && (seen[s.url] = true);
    });
    // Best quality first, as only so many are opened.
    var rank = { "4K": 0, "1080p": 1, "720p": 2, "480p": 3 };
    return out.map(function (s, i) { return { s: s, i: i, r: s.quality in rank ? rank[s.quality] : 1 }; })
      .sort(function (a, b) { return a.r - b.r || a.i - b.i; }).slice(0, MAX_LINKS).map(function (x) { return x.s; });
  }

  async function getStreams(id, mediaType, season, episode) {
    var isMovie = mediaType === "movie", titles, year = null, wanted = [{ s: season || 1, e: episode || 1 }], found = [], seen = {}, started = Date.now();

    async function open(page) {
      var list = await servers(page.url), dub = page.dub;
      Glue.log(page.url, "→", list.map(function (s) { return s.name; }).join(", ") || "no servers");
      await Glue.mapLimit(list, 7, async function (server) {
        var links = (await Hosts.resolve(server.url, server.name)).filter(function (l) { return !l.dead; });
        links.forEach(function (l) {
          if (seen[l.url]) return;
          seen[l.url] = true;
          var quality = l.quality !== "Auto" ? l.quality : server.quality || Glue.resolution(page.url) || "Auto";
          var stream = {
            name: "EgyDead " + l.host + (dub ? " (Arabic dub)" : ""), title: page.label, url: l.url, quality: quality,
            provider: l.host, language: "ar", headers: l.headers
          };
          found.push(stream);
          Glue.emit(stream);
        });
        if (!links.length) Glue.log(server.name, "→ nothing");
      });
    }

    async function run() {
      var home = currentBase();
      if (global.KITSU_ID) {
        var info = await Glue.kitsuInfo(global.KITSU_ID);
        titles = info.titles;
        year = info.year;
        isMovie = isMovie || info.subtype === "movie";
        wanted = [{ s: info.season, e: episode || 1 }];
        // The site numbers seasons as TVDB does, which can differ from Kitsu's entries.
        try {
          var ep = (await Glue.aniZip(global.KITSU_ID)).episodes[String(episode || 1)];
          if (ep && ep.season && ep.episode && (ep.season !== wanted[0].s || ep.episode !== wanted[0].e)) wanted.unshift({ s: ep.season, e: ep.episode });
        } catch (e) { Glue.log("ani.zip:", e && e.message || e); }
      } else {
        var t = await Glue.tmdbInfo(id, isMovie ? "movie" : "tv");
        titles = t.titles.filter(function (x) { return /[a-z0-9]/i.test(x); });
        year = Number(t.year) || null;
      }
      var base = await home;

      if (isMovie) {
        var films = await findMovies(base, titles, global.KITSU_ID ? null : year);
        await Promise.all(films.slice(0, 2).map(function (f) { return open({ url: f.url, label: f.title, dub: f.dub }); }));
        return;
      }
      for (var i = 0; i < wanted.length && !found.length; i++) {
        var w = wanted[i], seasons = await findSeasons(base, titles, w.s);
        if (!seasons.length) seasons = await findShortNamed(base, titles, w.s, year, !global.KITSU_ID);
        await Promise.all(seasons.slice(0, 2).map(async function (s) {
          var url = await episodeUrl(s.url, w.e);
          if (url) await open({ url: url, label: titles[0] + " · S" + w.s + "E" + w.e, dub: s.dub });
          else Glue.log(s.url, "has no episode", w.e);
        }));
      }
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
