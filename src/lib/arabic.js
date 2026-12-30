/*
 * For sites that name everything in Arabic ("مسلسل … الموسم الثاني الحلقة 3 مترجمة"): TMDB's titles, the
 * Arabic ones first, are searched for, and the results' names read to find the film or the episode.
 */
globalThis.Arabic = (function (global) {
  "use strict";

  var ORDINALS = { "الاول": 1, "الثاني": 2, "الثالث": 3, "الرابع": 4, "الخامس": 5, "السادس": 6, "السابع": 7, "الثامن": 8, "التاسع": 9, "العاشر": 10 };

  /** Arabic the way these sites mostly spell it: no hamza on alef, no vowel marks, Western digits. */
  function plain(text) {
    return String(text || "").replace(/[\u064b-\u065f\u0670\u0640]/g, "").replace(/[أإآٱ]/g, "ا")
      .replace(/[٠-٩]/g, function (d) { return String.fromCharCode(d.charCodeAt(0) - 0x0660 + 48); });
  }

  /** Those, and "القسم الثاني" / "الجزء الثاني" (part two): spellings that differ only in final letters ("المرسى" / "المرسي", "القاضية" / "القاضيه") compare equal. */
  function key(title) {
    return Glue.norm(plain(title).replace(/(^|\s)القسم(?=\s)/g, "$1الجزء").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/^\s*(فيلم|مسلسل)\s+/, "").replace(/\s+(مدبلج|مترجم)\s*$/, ""));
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
      // The sites' searches want their exact words: "احتمال حب!" finds nothing, "احتمال حب" does.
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

  var UNITS = ["", "الاولي", "الثانية", "الثالثة", "الرابعة", "الخامسة", "السادسة", "السابعة", "الثامنة", "التاسعة", "العاشرة"];
  var TENS = ["", "", "العشرون", "الثلاثون", "الاربعون", "الخمسون", "الستون", "السبعون", "الثمانون", "التسعون"];

  /** 46 → "السادسة والاربعون", as these sites write it. Some of their searches ignore numbers, but not these. */
  function inWords(n) {
    if (n <= 10) return UNITS[n];
    var unit = n % 10 === 1 ? "الحادية" : UNITS[n % 10];
    return n < 20 ? unit + " عشر" : unit ? unit + " و" + TENS[Math.floor(n / 10)] : TENS[n / 10];
  }

  /** What a result's name says: its title's possible forms, year, season and episode. */
  function parse(id, title) {
    var t = plain(title).replace(/\s+/g, " ").trim(), dub = /مدبلج/.test(t);
    var episode = (t.match(/(?:^|\s)(?:ال)?حلقة\s+(\d+)/) || [])[1];
    t = t.replace(/^مشاهدة\s+/, "");
    var kind = (t.match(/^(فيلم|مسلسل|برنامج|انمي)\s/) || [])[1];
    t = t.replace(/^(فيلم|مسلسل|برنامج|انمي)\s+/, "").replace(/\s+(?:ال)?حلقة(?=\s)[\s\S]*$/, "").replace(/\s+(HD|اون لاين|مترجمة?|مدبلجة?|كامل)(?=\s|$)/g, "").trim();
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
      id: id, title: title, film: kind === "فيلم", names: names.map(key).filter(Boolean), year: year ? Number(year) : null,
      season: season, episode: episode ? Number(episode) : null, dub: dub,
      numbered: numbered ? { name: key(numbered[1]), season: Number(numbered[2]) } : null
    };
  }

  /**
   * Searches for each title, in the ways [queries] gives for it, and hands the results [fits] accepts
   * to [use], until that finds streams: a dub and a subtitled version can have different names.
   */
  async function find(search, titles, queries, fits, use) {
    for (var i = 0; i < titles.length; i++) {
      var seen = {}, list = queries(titles[i]);
      var hits = [].concat.apply([], (await Glue.mapLimit(list, 2, search)).filter(Boolean)).filter(function (r) {
        return !seen[r.id] && fits(r) && (seen[r.id] = true);
      });
      Glue.log("search", JSON.stringify(list), "→", hits.map(function (h) { return h.title; }).join(", ") || "nothing");
      if (hits.length && await use(hits)) return true;
    }
    return false;
  }

  /**
   * Finds the title and opens it. site: { id, mediaType, season, episode } as the app asked,
   * search(words) → parse()d results, queries(title, season, episode) → words to search for, and
   * open(hit, label, minutes) → how many streams it gave.
   */
  async function play(site) {
    /** One that can't be opened mustn't stop the others. */
    async function openAll(hits, label, minutes) {
      var counts = await Glue.mapLimit(hits, 4, function (h) { return site.open(h, label(h), minutes); });
      return counts.some(function (n) { return n > 0; });
    }

    var isMovie = site.mediaType === "movie", tmdbId = site.id, s = site.season || 1, e = site.episode || 1, absolute = null;
    if (global.KITSU_ID) {
      var map = await Glue.aniZip(global.KITSU_ID), ep = map.episodes[String(e)];
      if (!map.tmdbId) return;
      tmdbId = map.tmdbId;
      isMovie = isMovie || map.type === "MOVIE";
      if (ep && ep.season && ep.episode) { s = ep.season; e = ep.episode; absolute = ep.absolute || null; }
    }
    var info = await tmdb(tmdbId, isMovie ? "movie" : "tv", s, e), wanted = info.titles.map(key), running = absolute || info.before + e;
    function named(r) { return r.names.some(function (n) { return wanted.indexOf(n) >= 0; }); }

    if (isMovie) {
      await find(site.search, info.titles, function (t) { return info.year && t.length < 5 ? [t, t + " " + info.year] : [t]; }, function (r) {
        return r.film && r.episode == null && named(r) && (!r.year || !info.year || Math.abs(r.year - info.year) <= 1);
      }, async function (films) {
        return openAll(films.slice(0, 3), function (f) { return f.title; });
      });
      return;
    }

    function inSeason(r) {
      if (r.film || r.episode !== e) return false;
      if (r.numbered && r.numbered.season === s && wanted.indexOf(r.numbered.name) >= 0) return true;
      return named(r) && (r.season || 1) === s;
    }
    var label = info.titles[info.titles.length - 1] + " · S" + s + "E" + e, opened = {};
    async function use(hits) {
      hits = hits.filter(function (h) { return !opened[h.id] && (opened[h.id] = true); });
      return openAll(hits.slice(0, 4), function () { return label; }, info.minutes);
    }
    var done = await find(site.search, info.titles, function (t) { return site.queries(t, s, e); }, inSeason, use);
    // Named otherwise ("الموسم الثاني"), or numbered on from the seasons before.
    if (!done && s > 1) {
      await find(site.search, info.titles, function (t) { return [t].concat(site.queries(t, 1, running)); }, function (r) {
        return inSeason(r) || !r.film && r.season == null && r.episode === running && named(r);
      }, use);
    }
  }

  return { plain: plain, key: key, tmdb: tmdb, parse: parse, play: play, inWords: inWords, ORDINALS: Object.keys(ORDINALS) };
})(globalThis);
