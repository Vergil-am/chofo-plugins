/*
 * RistoAnime (ristoanime.cc: anime series and films with Arabic subs).
 *
 * The Kitsu entry's titles → /?s= → the show's page → its season's episodes → the episode's /watch/ page,
 * which lists its servers → hosts.js. Search only knows shows; a film's page is reached by its name.
 */
(function (global) {
  "use strict";

  var BASE = "https://ristoanime.cc";
  var AJAX = BASE + "/wp-content/themes/TopAnime/Ajaxt/Single/Episodes.php";
  var DEADLINE_MS = 25000; // the app stops a plugin after 30 s
  var ORDINALS = { "الاول": 1, "الثاني": 2, "التاني": 2, "الثالث": 3, "الرابع": 4, "الخامس": 5, "السادس": 6, "السابع": 7, "الثامن": 8, "التاسع": 9, "العاشر": 10 };

  async function page(url, init) {
    var res = await Glue.fetchT(url, Object.assign({ headers: { "user-agent": Glue.UA, referer: BASE + "/" } }, init), 12000);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return { url: res.url || url, html: await res.text() };
  }

  /** The Latin part of a name: "جميع حلقات انمي ناروتو Naruto مترجمة اون لاين" → "naruto". */
  function key(name) {
    return Glue.norm(Glue.decodeHtml(name).replace(/[\u0600-\u06ff]+/g, " "));
  }

  async function search(title) {
    var html = (await page(BASE + "/?s=" + encodeURIComponent(title))).html, out = [], m;
    var re = /<div class="MovieItem"><a href="([^"]+\/series\/[^"]+)">[\s\S]*?<h4>([^<]*)<\/h4>/g;
    while ((m = re.exec(html))) out.push({ url: m[1], name: m[2].trim(), key: key(m[2]) });
    return out;
  }

  /** The entry's show. A season with a name of its own ("Jujutsu Kaisen: Shimetsu Kaiyuu") is under the show's. */
  async function findShow(titles, laterSeason) {
    var queries = titles.slice(0, 4), wanted = titles.map(key).filter(Boolean), done = {};
    if (laterSeason) titles.forEach(function (t) {
      var base = t.split(/:| - /)[0].trim();
      if (base !== t && queries.indexOf(base) < 0 && queries.length < 7) queries.push(base);
    });
    queries = queries.filter(function (q) { return !done[key(q)] && (done[key(q)] = true); });
    var partial = null;
    for (var i = 0; i < queries.length; i += 3) {
      var some = queries.slice(i, i + 3), results = await Glue.mapLimit(some, 3, search);
      for (var j = 0; j < some.length; j++) {
        var cards = results[j] || [], exact = cards.filter(function (c) { return wanted.indexOf(c.key) >= 0; })[0];
        Glue.log("search", JSON.stringify(some[j]), "→", cards.length, "show(s)", exact ? "· " + exact.name : "");
        if (exact) return exact;
        if (laterSeason && !partial) {
          partial = cards.filter(function (c) {
            return c.key.length > 3 && titles.some(function (t) { return key(t.split(/:| - /)[0]) === c.key; });
          })[0];
          if (partial) partial.partial = true;
        }
      }
    }
    return partial;
  }

  /** Episode number → address, from the show's page or a season's list. */
  function episodes(html) {
    var out = {}, re = /<a\s[^>]*?href="([^"]+)"[^>]*>\s*الحلقة\s*<em>\s*(\d+)/g, m;
    while ((m = re.exec(html))) if (!out[Number(m[2])]) out[Number(m[2])] = m[1];
    return out;
  }

  /** [at]: { number: the entry's own, season / episode: TVDB's, absolute: counted from the show's start }. */
  async function episodeUrl(show, at, entrySeason) {
    var html = (await page(show.url)).html, post = (html.match(/post_id:\s*'(\d+)'/) || [])[1], seasons = {}, m;
    var re = /data-season="(\d+)"[^>]*>([^<]*)/g;
    while ((m = re.exec(html))) {
      var n = (m[2].match(/الموسم\s+(\S+)/) || [])[1];
      n = Number(n) || ORDINALS[n];
      if (n && !seasons[n]) seasons[n] = m[1];
    }
    async function list(n) {
      return episodes((await page(AJAX, {
        method: "POST", body: "season=" + seasons[n] + "&post_id=" + post,
        headers: { "user-agent": Glue.UA, referer: show.url, "content-type": "application/x-www-form-urlencoded", "x-requested-with": "XMLHttpRequest" }
      })).html);
    }

    var numbers = Object.keys(seasons).map(Number).sort(function (a, b) { return a - b; });
    if (!numbers.length || !post) {
      // One list. With a name of its own it's the entry's; otherwise only a running number says which episode is meant.
      var all = episodes(html);
      if (show.partial) return null;
      return entrySeason > 1 || at.season > 1 && at.absolute !== at.number ? all[at.absolute] || null : all[at.number] || null;
    }
    var season = at.season || entrySeason;
    if (seasons[season]) {
      var own = await list(season), hit = own[at.episode || at.number];
      if (hit) return hit;
    }
    // TVDB's seasons can be longer than the site's: go by the running number.
    var running = at.absolute || (season === 1 ? at.number : null);
    for (var i = 0; running && i < numbers.length; i++) {
      if (numbers[i] !== i + 1) return null; // one is missing, so the count would be off
      var some = await list(numbers[i]), keys = Object.keys(some).map(Number), last = Math.max.apply(null, keys.concat(0));
      if (running <= last) return some[running] || null;
      running -= last;
    }
    return null;
  }

  /** A film's page, by the ways the site spells their addresses. An unknown one leads to the home page. */
  async function filmUrl(titles) {
    // "Chainsaw Man: Reze-hen" is "Chainsaw Man Movie: Reze-hen" here.
    var names = titles.slice();
    titles.slice(0, 2).forEach(function (t, i) { if (t.indexOf(":") > 0 && !/movie/i.test(t)) names.splice(2 * i + 1, 0, t.replace(":", " Movie:")); });
    var slugs = names.map(Glue.slugify).filter(function (s, i, a) { return s.length > 2 && a.indexOf(s) === i; }).slice(0, 4);
    for (var i = 0; i < slugs.length; i++) {
      var slug = slugs[i];
      var tries = await Glue.mapLimit([
        "/original-name/" + slug + "/", "/original-name/" + slug + "-مترجم/", "/فيلم-" + slug + "-مترجم-اون-لاين/", "/فيلم-" + slug + "-مترجم-اونلاين/"
      ], 4, async function (path) {
        var p = await page(BASE + encodeURI(path)), links = [], m, re = /<div class="MovieItem"><a href="([^"]+)"/g;
        if (/\/original-name\//.test(p.url)) while ((m = re.exec(p.html))) links.push(m[1]);
        else links.push(p.url);
        return links.filter(function (l) {
          l = decodeURIComponent(l);
          // The same name can also be a show's: its pages are episodes.
          return l.indexOf(BASE + "/") === 0 && !/الحلقة|\/series\//.test(l) && l.indexOf(slug + "-مترجم") >= 0;
        })[0];
      });
      var hit = tries.filter(Boolean)[0];
      Glue.log("film", slug, "→", hit ? decodeURIComponent(hit) : "nothing");
      if (hit) return hit;
    }
    return null;
  }

  async function servers(url) {
    var html = (await page(url.replace(/\/?$/, "/watch/"))).html, out = [], re = /data-watch="([^"]+)"/g, m;
    while ((m = re.exec(html))) {
      // The site adds ".html" to every address: right for ".../embed-code.html", wrong for the others.
      var link = Glue.decodeHtml(m[1]).trim();
      if (!/\/embed-[\w-]+\.html$/.test(link)) link = link.replace(/\.html$/, "");
      if (/uqload/.test(link)) link = link.split("?")[0];
      if (out.indexOf(link) < 0 && Hosts.knows(link)) out.push(link);
    }
    return out;
  }

  async function getStreams(id, mediaType, season, episode) {
    if (!global.KITSU_ID) { Glue.log("not anime from Kitsu (no KITSU_ID): skipped"); return []; }
    var found = [], seen = {}, started = Date.now();

    async function run() {
      var both = await Promise.all([Glue.kitsuInfo(global.KITSU_ID), Glue.aniZip(global.KITSU_ID).catch(function () { return { episodes: {} }; })]);
      var info = both[0], number = episode || 1, url, label;
      if (mediaType === "movie" || info.subtype === "movie") {
        url = await filmUrl(info.titles);
        label = info.titles[0];
      } else {
        var ep = both[1].episodes[String(number)] || {};
        var show = await findShow(info.titles, info.season > 1 || ep.season > 1);
        url = show && await episodeUrl(show, { number: number, season: ep.season, episode: ep.episode, absolute: ep.absolute }, info.season);
        label = info.titles[0] + " · " + number;
      }
      if (!url) return;
      var list = await servers(url);
      Glue.log(decodeURIComponent(url), "→", list.map(function (s) { return s.split("/")[2]; }).join(", ") || "no servers");
      await Glue.mapLimit(list, 8, async function (server) {
        (await Hosts.resolve(server)).forEach(function (l) {
          if (l.dead || seen[l.url]) return;
          seen[l.url] = true;
          var stream = { name: "RistoAnime " + l.host, title: label, url: l.url, quality: l.quality, provider: l.host, language: "ar", headers: l.headers };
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
