/*
 * TukTuk Cinema (tuktukcinemas.com: films, series and anime, Arabic subs and some dubs).
 *
 * TMDB titles (anime: the Kitsu entry's) → /?s= → the film's page, or the show's page → its season's
 * → the episode. A page has one player, MegaTukTuk: a MegaMax list of mirrors, every quality on
 * several hosts → hosts.js.
 */
(function (global) {
  "use strict";

  var BASE = "https://tuktukcinemas.com";
  var DEADLINE_MS = 25000; // the app stops a plugin after 30 s
  var MAX_LINKS = 14;

  var NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ii: 2, iii: 3, iv: 4 };

  async function get(url) {
    var res = await Glue.fetchT(url, { headers: { "user-agent": Glue.UA, referer: BASE + "/" } }, 12000);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return res.text();
  }

  /** "Dune: Part Two" and "Dune Part 2" compare equal. */
  function key(title) {
    return Glue.norm(String(title || "").toLowerCase().replace(/[a-z]+/g, function (w) { return NUMBERS[w] || w; }).replace(/&/g, " and "));
  }

  /** The links of a page to its titles, seasons and episodes: { url, path, title }. */
  function links(html) {
    var out = [], seen = {}, re = /<a\s[^>]*?href="https:\/\/tuktukcinemas\.com\/([^"?#]+)"[^>]*>([\s\S]*?)<\/a>/g, m;
    while ((m = re.exec(html))) {
      if (seen[m[1]]) continue;
      seen[m[1]] = true;
      var title = (m[0].match(/^<a\s[^>]*?title="([^"]*)"/) || [])[1] || m[2].replace(/<[^>]+>/g, " ");
      out.push({ url: BASE + "/" + m[1], path: m[1], title: Glue.decodeHtml(title).replace(/&#8217;|&#8216;/g, "'").replace(/&#8211;/g, "-").replace(/\s+/g, " ").trim() });
    }
    return out;
  }

  /** Search results, with what their names say. */
  async function search(title) {
    return links(await get(BASE + "/?s=" + encodeURIComponent(title))).map(function (l) {
      var kind = (l.title.match(/(?:^|\s)(فيلم|مسلسل|انمي|أنمي)\s/) || [])[1];
      if (!kind) return null;
      var latin = l.title.replace(/[\u0600-\u06ff]+/g, " ").replace(/\s+/g, " ").trim();
      var year = (latin.match(/^.+?\s\(?((?:19|20)\d\d)\)?$/) || [])[1];
      return {
        url: l.url, title: l.title, show: /^series\//.test(l.path), film: kind === "فيلم", anime: /^[اأ]نمي$/.test(kind), dub: /مدبلج/.test(l.title),
        name: key(year ? latin.replace(/\s\(?\d{4}\)?$/, "") : latin), full: key(latin), year: year ? Number(year) : null
      };
    }).filter(Boolean);
  }

  /** Searches for each title until [fits] accepts some of the results named like it. */
  async function find(titles, fits) {
    var wanted = titles.map(key).filter(Boolean), done = {};
    for (var i = 0; i < titles.length && i < 5; i++) {
      if (done[key(titles[i])]) continue;
      done[key(titles[i])] = true;
      var cards = (await search(titles[i])).filter(function (c) { return wanted.indexOf(c.name) >= 0 || wanted.indexOf(c.full) >= 0; });
      var hits = fits(cards);
      Glue.log("search", JSON.stringify(titles[i]), "→", cards.length, "match(es),", hits.length, "fitting");
      if (hits.length) return hits;
    }
    return [];
  }

  /** The page of an episode. A show's page lists its latest season's episodes and links the others. */
  async function episodeUrl(show, season, episode, absolute) {
    var html = await get(show.url), page = links(html), seasons = {};
    page.forEach(function (l) {
      var m = l.path.match(/^series\/.*-s(\d+)[^\/]*\/$/), n = l.title.match(/^الموسم\s+0*(\d+)$/);
      if (m && n && Number(m[1]) === Number(n[1])) seasons[Number(n[1])] = l.url;
    });
    if (seasons[season]) page = links(await get(seasons[season]));
    var list = page.map(function (l) {
      // "breaking-bad-s05-e16-last/"; specials are "…-special-e01".
      var m = l.path.match(/-s(\d+)-e(\d+)(?:-|\/)/);
      return m && { url: l.url, season: Number(m[1]), episode: Number(m[2]) };
    }).filter(function (l) { return l && l.season === season; });
    // Long anime keep counting: One Piece's season 23 starts at 1156.
    var hit = list.filter(function (l) { return l.episode === episode; })[0] || absolute && list.filter(function (l) { return l.episode === absolute; })[0];
    return hit ? hit.url : null;
  }

  /** Addresses of the players on a page. */
  function players(html) {
    var out = [];
    function add(code) {
      try {
        var url = atob(code + "===".slice((code.length + 3) % 4));
        if (/^https?:\/\//.test(url) && out.indexOf(url) < 0) out.push(url);
      } catch (e) {}
    }
    html.replace(/data-crypt="([^"]+)"/g, function (_, c) { add(c.replace(/=+$/, "")); return _; });
    // The server list has them backwards, followed by a mark and a random word.
    html.replace(/<li[^>]*\sdata-link="([^"]+)"/g, function (_, c) { add(c.split("0REL0Y")[0].split("").reverse().join("").replace(/=+$/, "")); return _; });
    // Newer pages: "/e/<token>", which redirects to the player.
    html.replace(/\sdata-src="(\/e\/[^"]+)"/g, function (_, p) { if (out.indexOf(BASE + p) < 0) out.push(BASE + p); return _; });
    return out;
  }

  async function getStreams(id, mediaType, season, episode) {
    var isMovie = mediaType === "movie", found = [], seen = {}, started = Date.now();

    async function open(url, label, dub) {
      var lists = await Glue.mapLimit(players(await get(url)), 3, async function (p) {
        if (p.indexOf(BASE + "/e/") === 0) p = (await Glue.fetchT(p, { headers: { "user-agent": Glue.UA, referer: url } }, 12000)).url;
        return /\/iframe\//.test(p) ? Hosts.megamax(p) : [{ url: p, name: "", quality: null }];
      });
      var rank = { "4K": 0, "1080p": 1, "720p": 2, "480p": 3, "360p": 4 }, taken = {};
      // Best quality first, as only so many are opened. Byse wants a captcha.
      var servers = [].concat.apply([], lists.filter(Boolean)).filter(function (s) {
        return !/byse/i.test(s.name + s.url) && !taken[s.url] && (taken[s.url] = true);
      }).map(function (s, i) { return { s: s, i: i, r: s.quality in rank ? rank[s.quality] : 1 }; })
        .sort(function (a, b) { return a.r - b.r || a.i - b.i; }).slice(0, MAX_LINKS).map(function (x) { return x.s; });
      Glue.log(url, "→", servers.map(function (s) { return s.name + " " + s.quality; }).join(", ") || "no servers");
      await Glue.mapLimit(servers, 7, async function (server) {
        (await Hosts.resolve(server.url, server.name)).forEach(function (l) {
          if (l.dead || seen[l.url]) return;
          seen[l.url] = true;
          // The list has each file's real size; Streamtape's page says 1080p for all of them.
          var stream = {
            name: "TukTuk " + l.host + (dub ? " (Arabic dub)" : ""), title: label, url: l.url, quality: server.quality || l.quality,
            provider: l.host, language: "ar", headers: l.headers
          };
          found.push(stream);
          Glue.emit(stream);
        });
      });
    }

    async function run() {
      var titles, year = null, anime = false, s = season || 1, e = episode || 1, absolute = null;
      if (global.KITSU_ID) {
        var info = await Glue.kitsuInfo(global.KITSU_ID);
        titles = info.titles;
        anime = true;
        isMovie = isMovie || info.subtype === "movie";
        s = info.season;
        try {
          var ep = (await Glue.aniZip(global.KITSU_ID)).episodes[String(e)];
          if (ep && ep.season && ep.episode) { s = ep.season; e = ep.episode; absolute = ep.absolute || null; }
        } catch (x) { Glue.log("ani.zip:", x && x.message || x); }
      } else {
        var t = await Glue.tmdbInfo(id, isMovie ? "movie" : "tv");
        anime = t.titles.some(function (x) { return /[\u3040-\u30ff]/.test(x); });
        titles = t.titles.filter(function (x) { return /[a-z0-9]/i.test(x); });
        year = Number(t.year) || null;
      }

      if (isMovie) {
        var films = await find(titles, function (cards) {
          return cards.filter(function (c) { return c.film && !c.show && (!year || !c.year || Math.abs(c.year - year) <= 1); });
        });
        await Promise.all(films.slice(0, 2).map(function (f) { return open(f.url, f.title, f.dub); }));
        return;
      }
      var shows = await find(titles, function (cards) {
        cards = cards.filter(function (c) { return c.show; });
        // "One Piece" is both an anime and a live-action series here.
        var same = cards.filter(function (c) { return c.anime === anime; });
        return same.length ? same : global.KITSU_ID ? [] : cards;
      });
      await Promise.all(shows.slice(0, 2).map(async function (show) {
        var url = await episodeUrl(show, s, e, absolute);
        if (url) await open(url, titles[0] + " · S" + s + "E" + e, show.dub);
        else Glue.log(show.title, "has no episode", s + "x" + e);
      }));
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
