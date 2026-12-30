/*
 * Shahiid Anime (shahiid-anime.net: anime series, films and specials, Arabic subs and many dubs).
 *
 * The Kitsu entry's titles → /?s= → the season's page, subbed and dubbed, or the film's → the episode,
 * from the season's list of 20 a page → its servers, each from admin-ajax.php (a film's are in its page)
 * → hosts.js. "Megamax" is a list of mirrors. The site has a page per season, like Kitsu.
 */
(function (global) {
  "use strict";

  var BASE = "https://shahiid-anime.net";
  var DEADLINE_MS = 27000; // the app stops a plugin after 30 s
  var PER_PAGE = 20, MAX_LINKS = 14;
  var WORDS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6 };
  var ROMAN = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };
  var ORDINALS = ["ال[اأ]ول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع", "العاشر"];

  async function get(url) {
    var res = await Glue.fetchT(url, { headers: { "user-agent": Glue.UA, referer: BASE + "/" } }, 12000);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return res.text();
  }

  function text(html) {
    return Glue.decodeHtml(html.replace(/<[^>]+>/g, " ")).replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(Number(n)); }).replace(/\s+/g, " ").trim();
  }

  /**
   * What a name says: { base, words: the base to search for, season, part, arabic: the season its Arabic
   * gives }. "انمي Jujutsu Kaisen 2nd Season الموسم الثاني مترجم" and "Jujutsu Kaisen Season 2" compare equal.
   */
  function parse(name) {
    var season = 0, part = 0, arabic = 0, s = String(name || "").toLowerCase().replace(/×/g, "x");
    ORDINALS.forEach(function (o, i) { if (new RegExp("الموسم\\s+" + o + "(?=\\s|$)").test(s)) arabic = i + 1; });
    // "ناروتو Naruto الجزء 2 مدبلج": a part with a number is one as well.
    arabic = arabic || Number((s.match(/الموسم\s+(\d+)/) || s.match(/الجزء\s+(\d+)/) || [])[1]) || 0;
    s = s.replace(/(?:الموسم|الجزء)\s+\d+/g, " ").replace(/[\u0600-\u06ff]+/g, " ");
    if (s.normalize) s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    s = s.replace(/\(tv\)/g, " ")
      .replace(/\b(?:part|cour)\s+(\d+)\b|\b(\d+)(?:st|nd|rd|th)\s+(?:part|cour)\b/, function (_, a, b) { part = Number(a || b); return " "; })
      .replace(/\bseason\s+(\d+)\b|\b(\d+)(?:st|nd|rd|th)\s+season\b|\b(first|second|third|fourth|fifth|sixth)\s+season\b/, function (_, a, b, c) { season = Number(a || b) || WORDS[c]; return " "; });
    if (!season) s = s.replace(/\s(ii|iii|iv|v|vi)(?=\s*(?::|$))/, function (_, r) { season = ROMAN[r]; return " "; });
    // "Kaiyū" and "Kaiyuu", "Kōhen" and "Kouhen" compare equal.
    return { base: Glue.norm(s).replace(/uu/g, "u").replace(/o[ou]/g, "o"), words: s.replace(/[^a-z0-9]+/g, " ").trim(), season: season, part: part || 1, arabic: arabic };
  }

  /** A film's names: "One Piece Movie 14: Stampede" is also "One Piece Stampede". */
  function filmKeys(name) {
    var bare = parse(String(name).replace(/\b(?:the\s+)?movie\b/ig, " ")).base;
    var unnumbered = parse(String(name).replace(/\b(?:the\s+)?movie\s+\d+(?=\W+\w)/ig, " ").replace(/\b(?:the\s+)?movie\b/ig, " ")).base;
    return [bare, unnumbered].filter(Boolean);
  }

  /** Search results: { kind: "seasons", "seasonsDubbed" or "anime" (films), url, name, dub, is }. */
  async function search(words) {
    var html = await get(BASE + "/?s=" + encodeURIComponent(words)), out = [], m;
    var re = /<h2>\s*<a href="(https?:\/\/[^"\/]+\/(seasons|seasonsDubbed|anime)\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
    while ((m = re.exec(html))) {
      var name = text(m[3]);
      out.push({ url: m[1], kind: m[2], name: name, dub: m[2] === "seasonsDubbed" || /مدبلج/.test(name), is: parse(name) });
    }
    return out;
  }

  /** The entry's pages: the subbed one and the dubbed one, or a film's versions. */
  async function find(info, isMovie) {
    var parsed = info.titles.map(parse), films = [].concat.apply([], info.titles.map(filmKeys));
    // Some of the titles leave the season out, so it's the highest that any of them gives.
    var season = Math.max.apply(null, parsed.map(function (p) { return p.season || 1; }));
    var part = Math.max.apply(null, parsed.map(function (p) { return p.part; }));
    var bases = parsed.map(function (p) { return p.base; }).filter(Boolean);

    function fitting(cards) {
      if (isMovie) return cards.filter(function (c) { return c.kind === "anime" && filmKeys(c.name).some(function (k) { return films.indexOf(k) >= 0; }); });
      var named = cards.filter(function (c) {
        // "جميع حلقات ون بيس One Piece الخاصة+الأوفات" are the specials, numbered from 1 as well.
        if (c.kind === "anime" || info.subtype === "TV" && /خاصة|[أا]وفا/.test(c.name)) return false;
        return c.is.part === part && bases.indexOf(c.is.base) >= 0;
      });
      function exact(c) { return (c.is.season || c.is.arabic || 1) === season; }
      return named.filter(function (c) {
        if (exact(c)) return true;
        // "Steins;Gate 0 الموسم الثاني": a sequel with a name of its own is the second season in Arabic only.
        // It's told from a plain "X الموسم الثاني" by the show it follows being there too.
        return season === 1 && !c.is.season && !named.some(function (o) { return o.kind === c.kind && exact(o); }) &&
          cards.some(function (o) { return o.is.base.length > 3 && o.is.base !== c.is.base && c.is.base.indexOf(o.is.base) === 0; });
      });
    }

    var done = {}, queries = [];
    parsed.forEach(function (p) {
      var q = isMovie ? p.words.replace(/\b(?:the )?movie\b/g, " ").replace(/\s+/g, " ").trim() : p.words;
      if (q.length > 1 && !done[q]) { done[q] = true; queries.push(q); }
    });
    for (var i = 0; i < queries.length && i < 5; i++) {
      var cards = await search(queries[i]), hits = fitting(cards);
      Glue.log("search", JSON.stringify(queries[i]), "→", cards.length, "result(s)", hits.length ? "· " + hits.map(function (h) { return h.name; }).join(", ") : "");
      if (hits.length) return hits.slice(0, 3);
    }
    return [];
  }

  /** The address of an episode, from the season's list. */
  async function episodeUrl(show, number) {
    var tried = {}, at = Math.max(1, Math.ceil(number / PER_PAGE));
    // An "episode 0" or a missing one moves the others along, so the page beside it is tried too.
    for (var tries = 0; tries < 3 && at > 0 && !tried[at]; tries++) {
      tried[at] = true;
      var html = await get(show.url + (at > 1 ? "?epp=" + at : "")), low = Infinity, high = 0, m;
      var re = /<a href="([^"]+\/episodes(?:Dubbed)?\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
      while ((m = re.exec(html))) {
        var n = (text(m[2]).match(/الحلقة\s+0*(\d+)(?![\d.])/) || [])[1];
        if (n == null) continue;
        if (Number(n) === number) return m[1];
        low = Math.min(low, Number(n));
        high = Math.max(high, Number(n));
      }
      if (!high) return null;
      at += number < low ? -1 : number > high ? 1 : 0;
    }
    return null;
  }

  /** The page's servers: { url, name, quality }, MegaMax opened into its mirrors. */
  async function servers(html) {
    var tabs = [], m, re = /<a class="buttosn"([^>]*)>([\s\S]*?)<\/a>/g;
    function attr(tag, name) { return (tag.match(new RegExp("\\s" + name + "=(?:\"([^\"]*)\"|'([^']*)')")) || []).slice(1).filter(Boolean)[0] || ""; }
    while ((m = re.exec(html))) tabs.push({ name: text(m[2]), frame: attr(m[1], "data-frameserver"), post: attr(m[1], "data-post"), id: attr(m[1], "data-server-id"), serv: attr(m[1], "data-serv") });
    // "Leech" is Megamax's video on a player of its own, and SendVid's are clips saying it's gone.
    tabs = tabs.filter(function (t) { return !/leech|sendvid|tunepk/i.test(t.name); });

    var lists = await Glue.mapLimit(tabs, 4, async function (t) {
      var frame = t.frame ? Glue.decodeHtml(t.frame) : await get(BASE + "/wp-admin/admin-ajax.php?action=codecanal_ajax_request&post=" + t.post + "&server_id=" + t.id + "&serv=" + encodeURIComponent(t.serv));
      var url = Glue.decodeHtml((frame.match(/src=["']([^"']+)/i) || [])[1] || "").trim();
      if (url.indexOf("//") === 0) url = "https:" + url;
      if (/(?:megamax|share4max)\.\w+\/iframe\//.test(url)) return Hosts.megamax(url.replace(/^https?:\/\/[^\/]+/, "https://share4max.com"));
      return [{ url: url, name: t.name, quality: null }];
    });
    var seen = {};
    return [].concat.apply([], lists.filter(Boolean)).filter(function (s) {
      return Hosts.knows(s.url) && !seen[s.url] && (seen[s.url] = true);
    }).slice(0, MAX_LINKS);
  }

  async function getStreams(id, mediaType, season, episode) {
    if (!global.KITSU_ID) { Glue.log("not anime from Kitsu (no KITSU_ID): skipped"); return []; }
    var found = [], seen = {}, started = Date.now();

    async function open(show, info, isMovie, number) {
      var url = isMovie ? show.url : await episodeUrl(show, number);
      if (!url) { Glue.log(show.name, "has no episode", number); return; }
      var html = await get(url), year = Number((text(html).match(/سنة الإنتاج\s*:\s*(\d{4})/) || [])[1]);
      if (isMovie && year && info.year && Math.abs(year - info.year) > 1) { Glue.log(show.name, "is from", year, "not", info.year); return; }
      var list = await servers(html), label = info.titles[0] + (isMovie ? "" : " · " + number);
      Glue.log(show.name, isMovie ? "" : number, "→", list.map(function (s) { return s.url.split("/")[2]; }).join(", ") || "no servers");
      await Glue.mapLimit(list, 7, async function (server) {
        (await Hosts.resolve(server.url)).forEach(function (l) {
          if (l.dead || seen[l.url] || !/^https?:\/\//.test(l.url)) return;
          seen[l.url] = true;
          var stream = {
            name: "Shahiid " + l.host + (show.dub ? " (Arabic dub)" : ""), title: label, url: l.url, quality: l.quality !== "Auto" ? l.quality : server.quality || "Auto",
            provider: l.host, language: "ar", headers: l.headers
          };
          found.push(stream);
          Glue.emit(stream);
        });
      });
    }

    async function run() {
      var info = await Glue.kitsuInfo(global.KITSU_ID), isMovie = mediaType === "movie" || info.subtype === "movie";
      var shows = await find(info, isMovie);
      await Glue.mapLimit(shows, 3, function (show) { return open(show, info, isMovie, episode || 1); });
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
