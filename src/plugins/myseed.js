/*
 * MySeed (myseed.sbs, ArabSeed's catalogue: films, series and anime, Arabic subs and some dubs).
 *
 * TMDB titles (anime: the Kitsu entry's) → /find/ → the film's page, or the season's page (/selary/)
 * → its episode → /watch/ → the servers of 1080p, 720p and 480p. The site's own server has plain
 * MP4 files; the others go through hosts.js.
 */
(function (global) {
  "use strict";

  var BASE = "https://myseed.sbs";
  var PLAYER = "https://d.myseed.tv/"; // the site's own server; files are refused without it as referer
  var UA = Glue.UA;
  var DEADLINE_MS = 25000; // the app stops a plugin after 30 s
  var PER_PAGE = 40; // episodes on one page of a season

  var NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ii: 2, iii: 3, iv: 4 };
  var ORDINALS = { "الاول": 1, "الاولي": 1, "الحادي": 1, "الثاني": 2, "الثالث": 3, "الرابع": 4, "الخامس": 5, "السادس": 6, "السابع": 7, "الثامن": 8, "التاسع": 9, "العاشر": 10 };

  async function get(url, referer) {
    var res = await Glue.fetchT(url, { headers: { "user-agent": UA, referer: referer || BASE + "/" } }, 12000);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return res.text();
  }

  async function post(path, form, referer) {
    var res = await Glue.fetchT(BASE + path, {
      method: "POST", body: new URLSearchParams(form).toString(),
      headers: { "user-agent": UA, referer: referer, "content-type": "application/x-www-form-urlencoded; charset=UTF-8", "x-requested-with": "XMLHttpRequest" }
    }, 12000);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + path);
    return res.json();
  }

  function decodeUrl(url) {
    try { return decodeURIComponent(url); } catch (e) { return url; }
  }

  /** "Dune: Part Two" and "Dune Part 2" compare equal, and so do "X 0" and "X 0: The Movie". */
  function key(title) {
    return Glue.norm(String(title || "").toLowerCase().replace(/[a-z]+/g, function (w) { return NUMBERS[w] || w; }).replace(/&/g, " and ").replace(/\s(?:the\s)?movie\s*$/, ""));
  }

  /** What to search for: each title, and without its punctuation, as the site leaves some of it out. */
  function queries(titles) {
    var out = [];
    titles.slice(0, 4).forEach(function (t) {
      [t, t.replace(/[’'`]/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()].forEach(function (q) {
        if (q && !out.some(function (o) { return o.toLowerCase() === q.toLowerCase(); })) out.push(q);
      });
    });
    return out.slice(0, 6);
  }

  /** "الموسم الثاني عشر": how the site writes a season. */
  function seasonName(n) {
    var unit = Object.keys(ORDINALS).filter(function (k) { return ORDINALS[k] === (n > 10 ? n - 10 : n) && k !== "الاولي" && (k !== "الحادي" || n === 11) && (k !== "الاول" || n === 1); })[0];
    return n > 19 || !unit ? "الموسم " + n : "الموسم " + unit + (n > 10 ? " عشر" : "");
  }

  /** The season a name or a link says ("الموسم الثاني عشر", "الموسم 3", "-s2-eps1"), or null. */
  function seasonOf(text) {
    var t = text.replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/-/g, " ");
    var m = t.match(/الموسم\s+(\S+)(\s+عشر(?!\S))?/);
    if (m && /^\d+$/.test(m[1])) return Number(m[1]);
    if (m && ORDINALS[m[1]]) return ORDINALS[m[1]] + (m[2] ? 10 : 0);
    m = t.match(/\ss(\d{1,2})\s+eps?\d/);
    return m ? Number(m[1]) : null;
  }

  /** Written exactly as the site does it: it redirects any other spelling, which the app can't follow. */
  function encodeWord(text) {
    return encodeURIComponent(text).replace(/[!'()*]/g, function (c) { return "%" + c.charCodeAt(0).toString(16).toUpperCase(); });
  }

  /** Every link of a page that has a title, as { url, title }. */
  function links(html) {
    var out = [], seen = {}, re = /<a\s[^>]*?href="(https:\/\/myseed\.sbs\/[^"]+)"[^>]*?title="([^"]+)"/g, m;
    while ((m = re.exec(html))) {
      if (seen[m[1]]) continue;
      seen[m[1]] = true;
      out.push({ url: Glue.decodeHtml(m[1]), title: Glue.decodeHtml(m[2]).trim() });
    }
    return out;
  }

  /** The value of data-[name] in [tag]. */
  function attr(tag, name) {
    return Glue.decodeHtml((tag.match(new RegExp("data-" + name + '="([^"]*)"')) || [])[1]);
  }

  /** Search results of [type] ("movies", "series" or "episodes"), with what their names say. */
  async function search(title, type) {
    return links(await get(BASE + "/find/?word=" + encodeWord(title) + "&type=" + type)).map(function (l) {
      var kind = (l.title.match(/^(فيلم|مسلسل|انمي|أنمي|كرتون)\s/) || [])[1];
      var latin = l.title.replace(/(الموسم|الجزء|الحلقة)[\s\S]*$/, "").replace(/[\u0600-\u06ff]+/g, " ").replace(/\s+/g, " ").trim();
      var year = (latin.match(/^.+?\s\(?((?:19|20)\d\d)\)?$/) || [])[1];
      return {
        url: l.url, title: l.title, kind: kind, anime: /^[اأ]نمي$/.test(kind || ""), name: key(year ? latin.replace(/\s\(?\d{4}\)?$/, "") : latin), full: key(latin),
        year: year ? Number(year) : null, season: seasonOf(l.title), episode: Number((l.title.match(/الحلقة\s+(\d+)/) || [])[1]) || null, part: /الجزء/.test(l.title), dub: /مدبلج/.test(l.title)
      };
    }).filter(function (c) { return c.kind; });
  }

  /**
   * Searches for each title until [fits] accepts some of the results named like it. [results] keeps them;
   * [suffix] is added to what is searched for.
   */
  async function find(titles, type, fits, results, suffix) {
    var wanted = titles.map(key).filter(Boolean);
    var list = queries(titles);
    for (var i = 0; i < list.length; i++) {
      results[list[i]] = results[list[i]] || await search(list[i] + (suffix || ""), type);
      var cards = results[list[i]].filter(function (c) { return wanted.indexOf(c.name) >= 0 || wanted.indexOf(c.full) >= 0; });
      var hits = fits(cards);
      Glue.log("search", JSON.stringify(list[i]), "→", cards.length, "match(es),", hits.length, "fitting");
      if (hits.length) return hits;
    }
    return [];
  }

  /** The link of [episode] on the page of a season, which can run over several pages. */
  async function episodeUrl(card, season, episode) {
    var base = card.url.replace(/\/+$/, ""), html = await get(base + "/"), last = 1, page = 1, tried = {};
    html.replace(/\/page\/(\d+)\//g, function (_, n) { last = Math.max(last, Number(n)); return _; });
    for (var i = 0; i < 4; i++) {
      tried[page] = true;
      var list = links(html).map(function (l) {
        var n = l.title.match(/الحلقة\s+(\d+)\s*$/);
        return n && { url: l.url, number: Number(n[1]), season: seasonOf(decodeUrl(l.url)) };
      }).filter(Boolean);
      if (!list.length) return null;
      var first = list[0].number, end = list[list.length - 1].number;
      // A season's second part that starts again at 1 doesn't count like TMDB or Kitsu.
      if (page === 1 && card.part && first === 1 && !card.partWanted) return null;
      var hit = list.filter(function (l) { return l.number === episode && (l.season == null || l.season === season || card.season == null && card.absolute); })[0];
      if (hit) return hit.url;
      if (episode >= first && episode <= end) return null;
      page = page + (episode > end ? Math.max(1, Math.floor((episode - first) / PER_PAGE)) : -Math.max(1, Math.ceil((first - episode) / PER_PAGE)));
      page = Math.min(last, Math.max(1, page));
      if (tried[page]) return null;
      html = await get(base + "/page/" + page + "/");
    }
    return null;
  }

  async function getStreams(id, mediaType, season, episode) {
    var isMovie = mediaType === "movie", found = [], seen = {}, started = Date.now();

    function add(link, label, dub) {
      if (link.dead || seen[link.url]) return;
      seen[link.url] = true;
      var stream = {
        name: "MySeed " + link.host + (dub ? " (Arabic dub)" : ""), title: label, url: link.url, quality: link.quality,
        size: link.size || undefined, provider: link.host, language: "ar", headers: link.headers
      };
      found.push(stream);
      Glue.emit(stream);
    }

    /** The MP4 behind a link to the site's own server. */
    async function own(path, quality, size) {
      var frame = (await get(BASE + path)).match(/<iframe[^>]+src="([^"]+)"/);
      if (!frame) return [];
      var file = (await get(Glue.decodeHtml(frame[1]))).match(/<source[^>]+src="([^"]+)"/);
      if (!file) Glue.log("own server:", quality + "p file is gone");
      return file ? [{ url: Glue.decodeHtml(file[1]), headers: { "User-Agent": UA, Referer: PLAYER }, quality: quality + "p", size: size, host: "Direct" }] : [];
    }

    async function open(url, label, dub) {
      var watch = url.replace(/\/+$/, "") + "/watch/", html = await get(watch, url);
      var token = (html.match(/csrf__token'\s*:\s*"([^"]+)"/) || [])[1], postId = (html.match(/psot_id'\s*:\s*'(\d+)'/) || [])[1];
      var qualities = [];
      html.replace(/data-quality="(\d+)"/g, function (_, q) { if (qualities.indexOf(q) < 0) qualities.push(q); return _; });
      qualities.sort(function (a, b) { return b - a; });
      Glue.log(decodeUrl(url), "→", qualities.map(function (q) { return q + "p"; }).join(", ") || "no servers");
      if (!token || !postId) return;

      async function server(link, quality, size) {
        if (!link) return;
        if (link.indexOf("//") === 0) link = "https:" + link;
        if (link.charAt(0) === "/") return (await own(link, quality, size)).forEach(function (l) { add(l, label, dub); });
        if (!Hosts.knows(link)) return;
        (await Hosts.resolve(link)).forEach(function (l) { add(l.quality === "Auto" ? Object.assign({}, l, { quality: quality + "p" }) : l, label, dub); });
      }

      // The servers the page itself lists: of one quality, or all there are on old pages. Some films
      // have the site's own server only here.
      var onPage = (html.match(/<li[^>]*data-server="\d+"[^>]*>/g) || []).map(function (li) {
        return { quality: attr(li, "qu"), link: attr(li, "link"), size: attr(li, "file-size") };
      });
      var ownOnPage = onPage.filter(function (x) { return /^\/[^/]/.test(x.link); })[0];
      if (!qualities.length) return Glue.mapLimit(onPage, 5, function (x) { return server(x.link, x.quality, x.size); });
      // Each quality's first server is the site's own; its backups follow once those are in.
      var backups = [];
      await Glue.mapLimit(qualities, 3, async function (q) {
        var d = await post("/get__quality__servers/", { post_id: postId, quality: q, csrf_token: token }, watch);
        var items = String(d.html || "").match(/<li[^>]*data-server="\d+"[^>]*>/g) || [];
        items.slice(1).forEach(function (li) { backups.push({ q: q, n: attr(li, "server") }); });
        // The page's own link can have expired (pages are cached), so it's only used when there's no other.
        var useOnPage = ownOnPage && ownOnPage.quality === q && !/^\/[^/]/.test(d.server || "");
        if (useOnPage) await server(ownOnPage.link, q, ownOnPage.size);
        else await server(d.server, q, items[0] && attr(items[0], "file-size"));
      });
      await Glue.mapLimit(backups, 5, async function (b) {
        var d = await post("/get__watch__server/", { post_id: postId, quality: b.q, server: b.n, csrf_token: token }, watch);
        await server(d.server, b.q);
      });
    }

    async function run() {
      var titles, year = null, anime = false, partWanted = false, wanted = [{ s: season || 1, e: episode || 1 }];
      if (global.KITSU_ID) {
        var info = await Glue.kitsuInfo(global.KITSU_ID);
        titles = info.titles;
        anime = true;
        partWanted = titles.some(function (t) { return /\bpart\s*\d/i.test(t); });
        isMovie = isMovie || info.subtype === "movie";
        wanted = [{ s: info.season, e: episode || 1, kitsu: true }];
        // The site can also number as TVDB does, or count a long show's episodes in one go.
        try {
          var ep = (await Glue.aniZip(global.KITSU_ID)).episodes[String(episode || 1)];
          if (ep && ep.season && ep.episode && (ep.season !== wanted[0].s || ep.episode !== wanted[0].e)) wanted.unshift({ s: ep.season, e: ep.episode });
          if (ep && ep.absolute && ep.absolute !== wanted[0].e) wanted.push({ s: 1, e: ep.absolute, absolute: true });
        } catch (e) { Glue.log("ani.zip:", e && e.message || e); }
      } else {
        var t = await Glue.tmdbInfo(id, isMovie ? "movie" : "tv");
        anime = t.titles.some(function (x) { return /[\u3040-\u30ff]/.test(x); });
        titles = t.titles.filter(function (x) { return /[a-z0-9]/i.test(x) || /[\u0600-\u06ff]/.test(x); });
        year = Number(t.year) || null;
      }

      if (isMovie) {
        var films = await find(titles, "movies", function (cards) {
          return cards.filter(function (c) { return !year || !c.year || Math.abs(c.year - year) <= 1; })
            .sort(function (a, b) { return Math.abs((a.year || year) - year) - Math.abs((b.year || year) - year); });
        }, {});
        await Promise.all(films.slice(0, 2).map(function (f) { return open(f.url, f.title, f.dub); }));
        return;
      }
      // "One Piece" is both an anime and a live-action series here.
      function ofKind(cards) {
        var same = cards.filter(function (c) { return c.anime === anime; });
        return same.length ? same : global.KITSU_ID ? [] : cards;
      }

      var results = {}, opened = {};
      for (var i = 0; i < wanted.length && !found.length; i++) {
        var w = wanted[i], label = titles[0] + (w.absolute ? " · E" + w.e : " · S" + w.s + "E" + w.e), pages = [];
        var seasons = await find(titles, "series", function (cards) {
          return ofKind(cards.filter(function (c) { return w.absolute ? c.season == null : (c.season || 1) === w.s; }));
        }, results);
        await Promise.all(seasons.slice(0, 3).map(async function (s) {
          var url = await episodeUrl(Object.assign({ absolute: w.absolute, partWanted: partWanted && w.kitsu }, s), w.s, w.e);
          if (url) pages.push({ url: url, dub: s.dub });
          else Glue.log(s.title, "has no episode", w.e);
        }));
        // Some shows have one page for every season; their episodes still name theirs.
        if (!pages.length && !w.absolute) {
          pages = (await find(titles, "episodes", function (cards) {
            return ofKind(cards.filter(function (c) { return c.season === w.s && c.episode === w.e && !c.part; }));
          }, {}, " " + seasonName(w.s) + " الحلقة " + w.e)).slice(0, 2);
        }
        await Promise.all(pages.filter(function (p) { return !opened[p.url] && (opened[p.url] = true); }).map(function (p) { return open(p.url, label, p.dub); }));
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
