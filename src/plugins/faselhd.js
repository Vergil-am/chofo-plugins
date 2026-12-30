/*
 * FaselHD (faselhd.cc: films, series, anime, Asian series and TV shows, Arabic subs and some dubs).
 *
 * TMDB titles (anime: the Kitsu entry's) → /?s= → the film's page, or the show's → its season's → the
 * episode. The page's player writes one button per quality, each with its playlist, from an obfuscated
 * script: that's decoded as text here, never run.
 *
 * The whole site is behind Cloudflare's check. The app shows it to the user, then sends the cookies
 * with every request. In node it answers 403 without them.
 */
(function (global) {
  "use strict";

  var BASE = "https://www.faselhd.cc";
  var DEADLINE_MS = 28000; // the app stops a plugin after 30 s

  var NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ii: 2, iii: 3, iv: 4 };
  var ORDINALS = ["ال[اأ]ول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع", "العاشر"];

  async function get(url, referer) {
    var res = await Glue.fetchT(url, { headers: { "user-agent": Glue.UA, referer: referer || BASE + "/" } }, 12000);
    if (res.headers.get("cf-mitigated") === "challenge") throw new Error("Cloudflare's check wasn't passed");
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return res.text();
  }

  /** "Shōgun" → "Shogun". */
  function plain(s) {
    s = String(s || "");
    return s.normalize ? s.normalize("NFD").replace(/[\u0300-\u036f]/g, "") : s;
  }

  /** "Dune: Part Two" and "Dune Part 2" compare equal. */
  function key(title) {
    return Glue.norm(plain(title).toLowerCase().replace(/[a-z]+/g, function (w) { return NUMBERS[w] || w; }).replace(/&/g, " and "));
  }

  /** The season a name gives (null when it gives none), and the name without it. */
  function splitSeason(name) {
    var season = null;
    ORDINALS.forEach(function (o, i) {
      name = name.replace(new RegExp("الموسم\\s+" + o + "(?=\\s|$)(?!\\s+(?:عشر|و))"), function () { season = i + 1; return " "; });
    });
    name = name.replace(/الموسم\s+(\d+)|\bseason\s+(\d+)|\b(\d+)(?:st|nd|rd|th)\s+season/i, function (_, a, b, c) { season = Number(a || b || c); return " "; });
    return { name: name.replace(/\s+/g, " ").trim(), season: season };
  }

  /** Search results, with what their addresses and names say. */
  async function search(title) {
    // Words are matched as they're written, so punctuation only gets in the way.
    var words = plain(title).replace(/[^0-9A-Za-z\u00c0-\uffff]+/g, " ").trim();
    var html = await get(BASE + "/?s=" + encodeURIComponent(words)), out = [], m;
    var re = /<div class="postDiv[^"]*">\s*<a href="https?:\/\/[^\/"]+(\/([a-z-]+)\/[^"]+)"[\s\S]*?<div class="h1">([\s\S]*?)<\/div>/g;
    while ((m = re.exec(html))) {
      var name = Glue.decodeHtml(m[3]).replace(/&#821[67];/g, "'").replace(/&#821[12];/g, "-").replace(/\s+/g, " ").trim();
      var split = splitSeason(name), latin = split.name.replace(/[\u0600-\u06ff]+/g, " ").replace(/\s+/g, " ").trim();
      var year = (latin.match(/^.+?\s\(?((?:19|20)\d\d)\)?$/) || [])[1];
      var bare = year ? latin.replace(/\s\(?\d{4}\)?$/, "") : latin;
      // "Shingeki no Kyojin (Attack on Titan)" goes by both names.
      var both = bare.match(/^(.+?)\s*\((.+?)\)$/);
      out.push({
        url: BASE + m[1], title: name, film: /(movies|hindi)$/.test(m[2]), anime: /^anime/.test(m[2]), dub: /مدبلج/.test(name),
        keys: [latin, bare].concat(both ? [both[1], both[2]] : []).map(key), year: year ? Number(year) : null, season: split.season
      });
    }
    return out;
  }

  /** Searches for each title until [fits] accepts some of the results named like one of them. */
  async function find(titles, fits) {
    var wanted = titles.map(key).filter(Boolean), done = {};
    for (var i = 0; i < titles.length && i < 5; i++) {
      if (done[key(titles[i])]) continue;
      done[key(titles[i])] = true;
      var cards = (await search(titles[i])).filter(function (c) { return c.keys.some(function (k) { return wanted.indexOf(k) >= 0; }); });
      var hits = fits(cards);
      Glue.log("search", JSON.stringify(titles[i]), "→", cards.length, "match(es),", hits.length, "fitting");
      if (hits.length) return hits;
    }
    return [];
  }

  /** The address of an episode on a season's page. */
  function episodeOn(html, episode) {
    var at = html.indexOf('id="epAll"'), re = /<a[^>]*href="([^"]+)"[^>]*>\s*الحلقة\s+0*(\d+)(?![\d.])/g, m;
    if (at < 0) return null;
    re.lastIndex = at;
    while ((m = re.exec(html))) if (Number(m[2]) === episode) return new URL(m[1], BASE).href;
    return null;
  }

  /** The page of a show's season: any of its seasons' pages links the others. */
  async function seasonPage(show, season) {
    var html = await get(show.url), re = /<div class="seasonDiv([^"]*)"[^>]*?href\s*=\s*(?:'|&#0?39;)([^'&]+)[\s\S]*?<div class="title">\s*موسم\s+(\d+)\s*</g, m, any = false;
    while ((m = re.exec(html))) {
      any = true;
      if (Number(m[3]) === season) return /active/.test(m[1]) ? html : get(new URL(m[2], BASE).href, show.url);
    }
    return !any && (show.season || 1) === season ? html : null;
  }

  // ---- The player's script ----

  /** The value of "0x17c*0x1+0x25f*0x4+-0x918". */
  function sum(text) {
    var total = 0;
    text.replace(/[\s()]/g, "").replace(/([+-]*)((?:0x[\da-f]+|\d+)(?:\*-?(?:0x[\da-f]+|\d+))*)/gi, function (_, signs, product) {
      var value = product.split("*").reduce(function (v, f) { return v * (f[0] === "-" ? -Number(f.slice(1)) : Number(f)); }, 1);
      total += signs.split("-").length % 2 ? value : -value;
      return _;
    });
    return total;
  }

  function unescape(s) {
    return s.replace(/\\x([\da-f]{2})|\\u([\da-f]{4})|\\(.)/gi, function (_, x, u, c) { return x || u ? String.fromCharCode(parseInt(x || u, 16)) : c; });
  }

  /** Base64 with the lowercase letters first. */
  function decode64(s) {
    var std = s.replace(/[a-z]/gi, function (c) { return c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase(); }).replace(/=+$/, "");
    try { return atob(std + "===".slice((std.length + 3) % 4)); } catch (e) { return ""; }
  }

  /**
   * What the script writes in the page: document[name(0x1,…)](name(0x2,…)+'text'+…). Each name(…) looks a
   * string up in a list, by one of its arguments less some offset. The list is rotated by a number of places
   * the script works out; the right one is where the method called reads "write".
   */
  function written(script) {
    var list = script.match(/function (_0x\w+)\(\)\{var _0x\w+=\[((?:'(?:[^'\\]|\\.)*',?)+)\]/);
    var lookup = list && script.match(new RegExp("function (_0x\\w+)\\(_0x\\w+,_0x\\w+\\)\\{var _0x\\w+=" + list[1] + "\\(\\);[\\s\\S]*?(_0x\\w+)=\\2-\\(([^;]*)\\);"));
    var call = script.match(/document\[(_0x\w+\([^)]*\)|'[^']*')\]\(/);
    if (!lookup || !call) return "";
    var strings = list[2].match(/'(?:[^'\\]|\\.)*'/g).map(function (s) { return decode64(unescape(s.slice(1, -1))); });
    var offset = sum(lookup[3]), helpers = {};
    script.replace(/function (_0x\w+)\(([^)]*)\)\{return (_0x\w+)\(([^{}]*)\);\}/g, function (_, name, params, target, args) {
      helpers[name] = { params: params.split(","), target: target, args: args.split(",") };
      return _;
    });

    /** The place in the list that name(args) reads, before rotation. */
    function place(name, args) {
      for (var hops = 0; name !== lookup[1]; hops++) {
        var h = helpers[name];
        if (!h || hops > 9) return NaN;
        args = h.args.map(function (a) {
          var m = a.match(/^\s*(_0x\w+)([\s\S]*)$/);
          return m ? args[h.params.indexOf(m[1])] + sum(m[2]) : sum(a);
        });
        name = h.target;
      }
      return args[0] - offset;
    }
    function parts(text) {
      var out = [], re = /\s*(?:'((?:[^'\\]|\\.)*)'|(_0x\w+)\(([^()]*)\))\s*(\+?)/g, m, end = 0;
      while ((m = re.exec(text)) && m.index === end) {
        end = re.lastIndex;
        out.push(m[2] ? place(m[2], m[3].split(",").map(sum)) : unescape(m[1]));
        if (!m[4]) break;
      }
      return out;
    }
    function read(pieces, turn) {
      return pieces.map(function (p) { return typeof p === "string" ? p : strings[(p + turn) % strings.length]; }).join("");
    }

    var method = parts(call[1]), body = parts(script.slice(call.index + call[0].length));
    for (var turn = 0; turn < strings.length; turn++) {
      if (read(method, turn) !== "write") continue;
      var text = read(body, turn);
      if (/data-url="https?:\/\//.test(text)) return text;
    }
    return "";
  }

  /** The player's playlists: { url, quality }. */
  function playlists(html) {
    var out = [], text = html.replace(/<!--[\s\S]*?-->/g, "");
    text.replace(/<script[^>]*>([\s\S]*?)<\/script>/g, function (_, s) { if (/document\[/.test(s)) text += written(s); return _; });
    text.replace(/<button[^>]*\sdata-url="(https?:\/\/[^"]+)"[^>]*>([^<]*)</g, function (_, url, label) {
      out.push({ url: url, quality: Glue.resolution(label) });
      return _;
    });
    // "auto" is the same qualities in one playlist.
    var named = out.filter(function (l) { return l.quality; });
    return named.length ? named : out.map(function (l) { return { url: l.url, quality: "Auto" }; });
  }

  async function getStreams(id, mediaType, season, episode) {
    var isMovie = mediaType === "movie", found = [], started = Date.now();

    /** Emits the streams of a film's or an episode's page; whether there were any. */
    async function open(url, label, dub) {
      var html = await get(url);
      var player = (html.match(/https?:\/\/[^"'\s<>]+\/video_player\?player_token=[^"'&\s<>]+/) || [])[0];
      if (!player) { Glue.log(decodeURI(url), "has no player"); return false; }
      var lists = playlists(await get(player, url));
      Glue.log(decodeURI(url), "→", lists.map(function (l) { return l.quality; }).join(", ") || "couldn't read the player");
      lists.forEach(function (l) {
        var stream = {
          name: "FaselHD" + (dub ? " (Arabic dub)" : ""), title: label, url: l.url, quality: l.quality,
          provider: "FaselHD", language: "ar", headers: { "User-Agent": Glue.UA, Referer: BASE + "/" }
        };
        found.push(stream);
        Glue.emit(stream);
      });
      return lists.length > 0;
    }

    async function run() {
      var titles, year = null, anime = false, s = season || 1, e = episode || 1, own = null;
      if (global.KITSU_ID) {
        var info = await Glue.kitsuInfo(global.KITSU_ID);
        titles = info.titles;
        anime = true;
        isMovie = isMovie || info.subtype === "movie";
        // A "part 2" shares its season's page here, and ani.zip says where it starts.
        var part = titles.some(function (t) { return /\b(?:part|cour)\s*\d|\d(?:st|nd|rd|th)?\s+cour\b/i.test(t); });
        if (!part) own = { season: info.season, episode: e };
        s = part ? null : info.season;
        try {
          var ep = (await Glue.aniZip(global.KITSU_ID)).episodes[String(e)];
          if (ep && ep.season && ep.episode) { s = ep.season; e = ep.episode; }
        } catch (x) { Glue.log("ani.zip:", x && x.message || x); }
      } else {
        var t = await Glue.tmdbInfo(id, isMovie ? "movie" : "tv");
        anime = t.titles.some(function (x) { return /[\u3040-\u30ff]/.test(x); });
        titles = t.titles.filter(function (x) { return /[a-z0-9]/i.test(x); });
        year = Number(t.year) || null;
      }

      if (isMovie) {
        var films = await find(titles, function (cards) {
          return cards.filter(function (c) { return c.film && (!year || !c.year || Math.abs(c.year - year) <= 1); });
        });
        // One page with subs and one dubbed. The same dub can be listed twice, and only play on one.
        await Promise.all([false, true].map(async function (dub) {
          var pages = films.filter(function (f) { return f.dub === dub; }).slice(0, 3);
          for (var i = 0; i < pages.length; i++) if (await open(pages[i].url, pages[i].title, dub)) return;
        }));
        return;
      }

      var shows = await find(titles, function (cards) {
        cards = cards.filter(function (c) { return !c.film; });
        // "One Piece" is both an anime and a live-action series here.
        var same = cards.filter(function (c) { return c.anime === anime; });
        return same.length ? same : global.KITSU_ID ? [] : cards;
      });
      if (!shows.length) return;
      // Anime seasons have pages of their own, numbered like the Kitsu entry's.
      var exact = own && shows.filter(function (c) { return (c.season || 1) === own.season; })[0];
      var url = exact ? episodeOn(await get(exact.url), own.episode) : null;
      if (!url && s) {
        var page = await seasonPage(shows[0], s);
        url = page && episodeOn(page, e);
      }
      if (url) await open(url, titles[0] + " · S" + (s || 1) + "E" + e, shows[0].dub);
      else Glue.log(shows[0].title, "has no episode", s + "x" + e);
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
