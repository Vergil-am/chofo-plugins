/*
 * FilmCity12 (new.filmcity12.com: films and series, mostly Western, Arabic subs in the picture).
 *
 * TMDB titles → the site's API, whose results carry TMDB ids → a public Yandex Disk link: a film's file, or
 * a folder of episodes, listed by Yandex's own API. A folder is one season ("Silo 3"), or has a folder for
 * each. Many of the older links are dead. Titles only for the site's paying members are left out.
 */
(function (global) {
  "use strict";

  var BASE = "https://new.filmcity12.com/";
  var DISK = "https://cloud-api.yandex.net/v1/disk/public/resources";
  var DEADLINE_MS = 25000; // the app stops a plugin after 30 s

  async function query(name) {
    var res = await Glue.fetchT(BASE + "api/", {
      method: "POST", headers: { "user-agent": Glue.UA, "content-type": "application/json", referer: BASE },
      body: JSON.stringify({ queryType: "search", name: name, page: 1, limit: 40 })
    }, 10000);
    if (!res.ok) throw new Error("HTTP " + res.status + " for the search");
    return (await res.json()).Searchresults || [];
  }

  /** Its search wants a title's exact punctuation ("Daredevil: Born Again"), so failing that, its longest word. */
  async function search(title) {
    var hits = await query(title), word = title.split(/\s+/).sort(function (a, b) { return b.length - a.length; })[0];
    return hits.length || word === title || word.length < 4 ? hits : query(word);
  }

  /** A public link's file or folder, or null when it's gone. */
  async function disk(link, path) {
    var url = DISK + "?limit=300&sort=name&public_key=" + encodeURIComponent(link) + (path ? "&path=" + encodeURIComponent(path) : "");
    var res = await Glue.fetchT(url, { headers: { "user-agent": Glue.UA } }, 10000);
    return res.ok ? res.json() : null;
  }

  function items(folder) {
    return folder && folder._embedded && folder._embedded.items || [];
  }

  function isVideo(f) {
    return f.type === "file" && !!f.file && (f.media_type === "video" || /^video\//.test(f.mime_type || ""));
  }

  /** The season a folder's name gives: "Silo 3 | insta …", "The boys الموسم الرابع", "الجزء الثالث الجديد"; else null. */
  function seasonOf(name, titles) {
    var t = Arabic.plain(name).split(/\s*(?:\||\.\.)\s*/)[0].trim(), m = t.match(/(?:الموسم|الجزء)\s+([^\s:]+)/);
    if (m) return Number(m[1]) || Arabic.ORDINALS.indexOf(m[1]) + 1 || null;
    m = t.match(/\bseason\s*(\d+)|\bS0*(\d{1,2})\b|\s(\d{1,2})$/i);
    // The number can be the title's own: "Room 104".
    if (!m || titles.indexOf(Arabic.key(t)) >= 0) return null;
    return Number(m[1] || m[2] || m[3]);
  }

  /** The episode a file's name gives: "E03.mp4", "E10 الأخيرة.mp4", "3.mp4", "الثالثة .. insta ….mp4". */
  function episodeOf(name) {
    var t = Arabic.plain(name).replace(/\.\w{2,4}$/, "").trim();
    var m = t.match(/(?:^|[^a-z])(?:S\d+\s*)?E(?:P|pisode)?[\s._-]*0*(\d+)/i) || t.match(/حلقة\s*0*(\d+)/) || t.match(/^0*(\d+)(?!\d)/);
    if (m) return Number(m[1]);
    var k = Arabic.key(t.replace(/^(?:ال)?حلقة\s+/, "")), best = null, length = 0;
    for (var n = 1; n <= 40; n++) {
      var word = Arabic.key(Arabic.inWords(n));
      if (k.indexOf(word) === 0 && word.length > length) { best = n; length = word.length; }
    }
    return best;
  }

  async function getStreams(id, mediaType, season, episode) {
    var isMovie = mediaType === "movie", tmdbId = id, s = season || 1, e = episode || 1, found = [], seen = {}, started = Date.now();

    function show(file, label) {
      if (seen[file.md5 || file.file]) return;
      seen[file.md5 || file.file] = true;
      var stream = {
        name: "FilmCity12", title: label, url: file.file, quality: Glue.resolution(file.name) || "Auto",
        provider: "Yandex Disk", language: "ar", headers: { "User-Agent": Glue.UA }
      };
      found.push(stream);
      Glue.emit(stream);
    }

    async function open(entry, titles, label) {
      var root = await disk(entry.mov_url);
      if (!root) { Glue.log("#" + entry.mov_num, entry.mov_Title, "- its link is dead"); return; }
      if (isMovie) {
        // A folder of several is a collection ("Harry Potter All Movies"): nothing says which is which.
        var films = root.type === "file" ? [root] : items(root).filter(isVideo);
        if (films.length === 1 && isVideo(films[0])) show(films[0], label);
        else Glue.log("#" + entry.mov_num, root.name, "has", films.length, "videos");
        return;
      }
      var list = items(root), folders = list.filter(function (f) { return f.type === "dir"; });
      if (folders.length) {
        var own = folders.filter(function (f) { return seasonOf(f.name, titles) === s; })[0];
        list = own ? items(await disk(entry.mov_url, own.path)) : [];
      } else if ((seasonOf(root.name, titles) || 1) !== s) {
        list = [];
      }
      var file = list.filter(function (f) { return isVideo(f) && episodeOf(f.name) === e; })[0];
      Glue.log("#" + entry.mov_num, root.name, "→", file ? file.name : "not this episode");
      if (file) show(file, label);
    }

    async function run() {
      if (global.KITSU_ID) {
        var map = await Glue.aniZip(global.KITSU_ID), ep = map.episodes[String(e)];
        if (!map.tmdbId) return;
        tmdbId = map.tmdbId;
        isMovie = isMovie || map.type === "MOVIE";
        if (ep && ep.season && ep.episode) { s = ep.season; e = ep.episode; }
      }
      var info = await Arabic.tmdb(tmdbId, isMovie ? "movie" : "tv", s, e), titles = info.titles.map(Arabic.key);
      var results = [].concat.apply([], (await Glue.mapLimit(info.titles.slice().reverse().slice(0, 4), 2, search)).filter(Boolean)), used = {};
      var entries = results.filter(function (r) {
        if (used[r.mov_num] || (r.mov_type === "movie") !== isMovie || Number(r.premium_only) === 1) return false;
        if (!/^https?:\/\/(?:disk\.yandex\.\w+|yadi\.sk)\//.test(r.mov_url || "")) return false;
        // A few have no id: their title and year have to do.
        var same = r.mov_id ? String(r.mov_id) === String(tmdbId) :
          titles.indexOf(Arabic.key(r.mov_Title)) >= 0 && (!info.year || Math.abs(parseInt(r.mov_Year, 10) - info.year) <= 1);
        return same && (used[r.mov_num] = true);
      });
      Glue.log("search", JSON.stringify(info.titles), "→", entries.map(function (r) { return "#" + r.mov_num + " " + r.mov_Title; }).join(", ") || "nothing");
      var label = info.titles[info.titles.length - 1] + (isMovie ? "" : " · S" + s + "E" + e);
      await Glue.mapLimit(entries.slice(0, 8), 3, function (r) { return open(r, titles, label); });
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
