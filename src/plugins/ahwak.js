/*
 * Ahwak TV (ahwaktv1.best: Arabic and Turkish series, Arabic films, newer foreign ones; dubs and subs).
 *
 * TMDB titles, the Arabic ones first → search.php for the film or for that very episode → its play
 * page, which lists its servers → hosts.js.
 */
(function (global) {
  "use strict";

  var BASE = "https://ahwaktv1.best";
  var UA = Glue.UA;
  var DEADLINE_MS = 25000; // the app stops a plugin after 30 s

  async function get(path) {
    var res = await Glue.fetchT(BASE + path, { headers: { "user-agent": UA, referer: BASE + "/" } }, 12000);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + path);
    return res.text();
  }

  /** Arabic the way the site mostly spells it: no hamza on alef, no vowel marks, Western digits. */
  function plain(text) {
    return String(text || "").replace(/[\u064b-\u065f\u0670\u0640]/g, "").replace(/[أإآٱ]/g, "ا")
      .replace(/[٠-٩]/g, function (d) { return String.fromCharCode(d.charCodeAt(0) - 0x0660 + 48); });
  }

  /** Spellings that differ only in final letters ("المرسى" / "المرسي", "القاضية" / "القاضيه") compare equal. */
  function key(title) {
    return Glue.norm(plain(title).replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/^\s*(فيلم|مسلسل)\s+/, "").replace(/\s+(مدبلج|مترجم)\s*$/, ""));
  }

  /** TMDB's titles (Arabic ones first), year, seasons' lengths and the episode's length in minutes. */
  async function tmdb(id, kind, season, episode) {
    if (!global.TMDB_API_KEY) throw new Error("no TMDB_API_KEY");
    var root = "https://api.themoviedb.org/3/" + kind + "/" + encodeURIComponent(id), auth = "?api_key=" + global.TMDB_API_KEY;
    var answers = await Promise.all([
      Glue.fetchT(root + auth + "&append_to_response=translations,alternative_titles"),
      kind === "tv" ? Glue.fetchT(root + "/season/" + season + "/episode/" + episode + auth).catch(function () { return null; }) : null
    ]);
    if (!answers[0].ok) throw new Error("TMDB HTTP " + answers[0].status);
    var d = await answers[0].json(), ep = answers[1] && answers[1].ok ? await answers[1].json() : {};
    var others = d.alternative_titles || {}, arabic = [], latin = [], seen = {};
    function add(t) {
      // The site's search wants its exact words: "احتمال حب!" finds nothing, "احتمال حب" does.
      t = plain(t).replace(/[!?؟,،:;"“”«»]+/g, " ").replace(/^\s*(فيلم|مسلسل)\s+/, "").replace(/\s+(مدبلج|مترجم)\s*$/, "").replace(/\s+/g, " ").trim();
      var k = key(t);
      if (!k || seen[k]) return;
      seen[k] = true;
      if (/[\u0600-\u06ff]/.test(t)) arabic.push(t); else if (/[a-z0-9]/i.test(t)) latin.push(t);
    }
    [d.original_title, d.original_name].forEach(add);
    ((d.translations || {}).translations || []).forEach(function (t) { if (t.iso_639_1 === "ar") add(t.data.title || t.data.name); });
    (others.titles || others.results || []).forEach(function (t) { if (/[\u0600-\u06ff]/.test(t.title) && !/[پچژگکی]/.test(t.title)) add(t.title); });
    [d.title, d.name].forEach(add);
    return {
      titles: arabic.slice(0, 3).concat(latin.slice(0, 2)), year: Number(String(d.release_date || d.first_air_date || "").slice(0, 4)) || null,
      before: (d.seasons || []).reduce(function (n, s) { return s.season_number > 0 && s.season_number < season ? n + s.episode_count : n; }, 0),
      minutes: ep.runtime || null
    };
  }

  /** What a result's name says: its title's possible forms, year, season and episode. */
  function parse(vid, title) {
    var t = plain(title).replace(/\s+/g, " ").trim(), dub = /مدبلج/.test(t);
    var episode = (t.match(/الحلقة\s+(\d+)/) || [])[1];
    t = t.replace(/^مشاهدة\s+/, "");
    var kind = (t.match(/^(فيلم|مسلسل|برنامج|انمي)\s/) || [])[1];
    t = t.replace(/^(فيلم|مسلسل|برنامج|انمي)\s+/, "").replace(/\s*الحلقة[\s\S]*$/, "").replace(/\s+(HD|اون لاين|مترجمة?|مدبلجة?|كامل)(?=\s|$)/g, "").trim();
    var season = null, m = t.match(/\s+الموسم\s+(\S+)[\s\S]*$/);
    if (m) {
      season = /^\d+$/.test(m[1]) ? Number(m[1]) : ORDINALS[m[1]] || null;
      t = t.slice(0, m.index);
    }
    var year = (t.match(/\s\(?((?:19|20)\d\d)\)?(?=\s|$)/) || [])[1], names = [t];
    if (year) names.push(t.replace(/\s\(?(?:19|20)\d\d\)?(?=\s|$)/, ""), t.slice(0, t.search(/\s\(?(?:19|20)\d\d\)?(?=\s|$)/)));
    var last = names[names.length - 1];
    if ((last.match(/[a-z]/gi) || []).length > 2 && /[\u0600-\u06ff]/.test(last)) names.push(last.replace(/[\u0600-\u06ff]+/g, " "), last.replace(/\([^)]*\)|[a-z]+/gi, " "));
    // "الاسيرة 2" is the second season of "الاسيرة".
    var numbered = episode && !season && t.match(/^(.+)\s(\d{1,2})$/);
    return {
      vid: vid, title: title, film: kind === "فيلم", names: names.map(key).filter(Boolean), year: year ? Number(year) : null,
      season: season, episode: episode ? Number(episode) : null, dub: dub,
      numbered: numbered ? { name: key(numbered[1]), season: Number(numbered[2]) } : null
    };
  }

  var UNITS = ["", "الاولي", "الثانية", "الثالثة", "الرابعة", "الخامسة", "السادسة", "السابعة", "الثامنة", "التاسعة", "العاشرة"];
  var TENS = ["", "", "العشرون", "الثلاثون", "الاربعون", "الخمسون", "الستون", "السبعون", "الثمانون", "التسعون"];

  /** 46 → "السادسة والاربعون", as the site writes it. Its search ignores numbers, but not these. */
  function inWords(n) {
    if (n <= 10) return UNITS[n];
    var unit = n % 10 === 1 ? "الحادية" : UNITS[n % 10];
    return n < 20 ? unit + " عشر" : unit ? unit + " و" + TENS[Math.floor(n / 10)] : TENS[n / 10];
  }

  async function search(words) {
    var html = await get("/search.php?keywords=" + encodeURIComponent(words)), out = [], seen = {}, m;
    var re = /<a\s[^>]*?href="[^"]*watch\.php\?vid=([\w-]+)"[^>]*?title="([^"]+)"/g;
    while ((m = re.exec(html))) {
      if (seen[m[1]]) continue;
      seen[m[1]] = true;
      out.push(Arabic.parse(m[1], Glue.decodeHtml(m[2]).trim()));
    }
    return out;
  }

  /**
   * Searches for each title, in the ways [queries] gives for it, and hands the results [fits] accepts
   * to [use], until that finds streams: a dub and a subtitled version can have different names.
   */
  async function find(titles, queries, fits, use) {
    for (var i = 0; i < titles.length; i++) {
      var seen = {}, list = queries(titles[i]);
      var hits = [].concat.apply([], (await Glue.mapLimit(list, 2, search)).filter(Boolean)).filter(function (r) {
        return !seen[r.vid] && fits(r) && (seen[r.vid] = true);
      });
      Glue.log("search", JSON.stringify(list), "→", hits.map(function (h) { return h.title; }).join(", ") || "nothing");
      if (hits.length && await use(hits)) return true;
    }
    return false;
  }

  async function getStreams(id, mediaType, season, episode) {
    var found = [], seen = {}, started = Date.now();

    async function open(hit, label, minutes) {
      // Some Turkish dubs are cut into shorter episodes, whose numbers then mean something else. Only the
      // watch page says how long the video is.
      var pages = await Promise.all([
        get("/play.php?vid=" + hit.id),
        minutes >= 30 ? get("/watch.php?vid=" + hit.id).catch(function () { return ""; }) : ""
      ]);
      var html = pages[0], servers = [], count = 0, re = /data-embed="([^"]+)"/g, m;
      var length = Number((pages[1].match(/pm_video_data\s*=\s*\{[\s\S]*?\bduration:\s*(\d+)/) || [])[1]) / 60;
      if (length > 5 && length < minutes * 0.6) {
        Glue.log(hit.title, "lasts", Math.round(length), "min, not", minutes, "- numbered differently");
        return 0;
      }
      while ((m = re.exec(html))) {
        var url = Glue.decodeHtml(m[1]);
        url = (url.match(/src=["']([^"']+)/) || [0, url])[1].trim(); // whole <iframe> tags
        if (url.indexOf("//") === 0) url = "https:" + url;
        if (servers.indexOf(url) < 0 && Hosts.knows(url)) servers.push(url);
      }
      Glue.log(hit.title, "→", servers.map(function (s) { return s.split("/")[2]; }).join(", ") || "no servers");
      await Glue.mapLimit(servers, 8, async function (server) {
        (await Hosts.resolve(server)).forEach(function (l) {
          if (l.dead || seen[l.url]) return;
          seen[l.url] = true;
          var stream = {
            name: "Ahwak " + l.host + (hit.dub ? " (Arabic dub)" : ""), title: label, url: l.url, quality: l.quality,
            provider: l.host, language: "ar", headers: l.headers
          };
          found.push(stream);
          count++;
          Glue.emit(stream);
        });
      });
      return count;
    }

    function run() {
      return Arabic.play({
        id: id, mediaType: mediaType, season: season, episode: episode, search: search, open: open,
        queries: function (t, s, e) {
          if (s > 1) t += " الموسم " + (Arabic.ORDINALS[s - 1] || s);
          return [t + " الحلقة " + e].concat(e < 100 ? [t + " الحلقة " + e + " " + inWords(e)] : []);
        }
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
