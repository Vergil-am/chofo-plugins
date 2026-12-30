/*
 * Laroza (laroza-tv.space: Arabic, Turkish, Indian and Western series and films; subs and dubs).
 *
 * TMDB titles, the Arabic ones first → search.php for the film or for that very episode → its play
 * page, which lists its servers → hosts.js.
 */
(function (global) {
  "use strict";

  var BASE = "https://laroza-tv.space";
  var DEADLINE_MS = 25000; // the app stops a plugin after 30 s

  async function get(path) {
    var res = await Glue.fetchT(BASE + path, { headers: { "user-agent": Glue.UA, referer: BASE + "/" } }, 12000);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + path);
    return res.text();
  }

  async function search(words) {
    var html = await get("/search.php?keywords=" + encodeURIComponent(words)), out = [], seen = {}, m;
    var re = /<a\s[^>]*?href="[^"]*video\.php\?vid=([\w-]+)"[^>]*?title="([^"]+)"/g;
    while ((m = re.exec(html))) {
      if (seen[m[1]]) continue;
      seen[m[1]] = true;
      out.push(Arabic.parse(m[1], Glue.decodeHtml(m[2]).trim()));
    }
    return out;
  }

  /** The video's length in minutes, from its "PT44M27S"; 0 when the page doesn't say. */
  function minutesOf(html) {
    var m = html.match(/itemprop="duration" content="PT(?:(\d+)H)?(?:(\d+)M)?/);
    return m ? Number(m[1] || 0) * 60 + Number(m[2] || 0) : 0;
  }

  async function getStreams(id, mediaType, season, episode) {
    var found = [], seen = {}, started = Date.now();

    async function open(hit, label, minutes) {
      var html = await get("/play.php?vid=" + hit.id), servers = [], count = 0, re = /data-embed-url="([^"]+)"/g, m;
      // Some Turkish dubs are cut into shorter episodes, whose numbers then mean something else.
      var length = minutesOf(html);
      if (minutes >= 30 && length > 5 && length < minutes * 0.6) {
        Glue.log(hit.title, "lasts", length, "min, not", minutes, "- numbered differently");
        return 0;
      }
      while ((m = re.exec(html))) {
        var url = Glue.decodeHtml(m[1]).trim();
        if (url.indexOf("//") === 0) url = "https:" + url;
        if (servers.indexOf(url) < 0 && Hosts.knows(url)) servers.push(url);
      }
      Glue.log(hit.title, "→", servers.map(function (s) { return s.split("/")[2]; }).join(", ") || "no servers");
      await Glue.mapLimit(servers, 8, async function (server) {
        (await Hosts.resolve(server)).forEach(function (l) {
          if (l.dead || seen[l.url]) return;
          seen[l.url] = true;
          var stream = {
            name: "Laroza " + l.host + (hit.dub ? " (Arabic dub)" : ""), title: label, url: l.url, quality: l.quality,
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
          // The search ignores short numbers, but not the words the names have after them.
          var number = " الحلقة " + e + (e < 100 ? " " + Arabic.inWords(e) : "");
          // Western series say "الموسم الثاني", Arabic and Turkish ones only "2".
          return s > 1 ? [t + " الموسم " + (Arabic.ORDINALS[s - 1] || s) + number, t + " " + s + number] : [t + number];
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
