/*
 * MyCima (mycima.fly: Arabic, Turkish, Asian and Western films and series, some anime; subs and dubs).
 *
 * TMDB titles → /?s= for the film or for that very episode → its page, which lists its servers. Some
 * go through the site's own player page (mycima-my.com), which holds the video's address; the others
 * → hosts.js.
 */
(function (global) {
  "use strict";

  var BASE = "https://mycima.fly";
  var DEADLINE_MS = 25000; // the app stops a plugin after 30 s

  async function get(url, referer) {
    var res = await Glue.fetchT(url, { headers: { "user-agent": Glue.UA, referer: referer || BASE + "/" } }, 12000);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return res.text();
  }

  async function search(words) {
    var html = await get(BASE + "/?s=" + encodeURIComponent(words)), out = [], seen = {}, m;
    var re = /class="Thumb--GridItem">\s*<a\s+href="([^"]+)"\s+title="([^"]+)"/g;
    while ((m = re.exec(html))) {
      if (seen[m[1]]) continue;
      seen[m[1]] = true;
      out.push(Arabic.parse(m[1], Glue.decodeHtml(m[2]).trim()));
    }
    return out;
  }

  /** The site's player page: its own copy of the video, or another host's. */
  async function ownPlayer(url) {
    var link = ((await get(url)).match(/videoUrl\s*=\s*("(?:[^"\\]|\\.)*")/) || [])[1];
    link = link && JSON.parse(link);
    if (!/^https?:\/\//.test(link || "")) return [];
    var links = await Hosts.resolve(link, /vidoneplayer/.test(url) ? "OkStream" : "MyCima");
    return links.map(function (l) {
      return Object.assign({}, l, {
        host: /vidoneplayer/.test(url) ? "OkStream" : "MyCima",
        quality: l.quality === "Auto" && !/vidoneplayer/.test(url) ? "720p" : l.quality, // its own copies are, whatever the page says
        headers: { "User-Agent": Glue.UA, Referer: "https://mycima-my.com/" }
      });
    });
  }

  async function getStreams(id, mediaType, season, episode) {
    var found = [], seen = {}, started = Date.now();

    async function open(hit, label) {
      var html = await get(hit.id), servers = [], count = 0, re = /data-watch="([^"]+)"/g, m;
      while ((m = re.exec(html))) {
        var url = Glue.decodeHtml(m[1]).trim(), wrapped = url.match(/[?&]mycimafsd=([\w+\/=]+)/);
        if (wrapped) { try { url = atob(wrapped[1]); } catch (e) {} } // FastVip, mostly listed itself too
        if (servers.indexOf(url) < 0 && (/mycima-my\.com/.test(url) || Hosts.knows(url))) servers.push(url);
      }
      Glue.log(hit.title, "→", servers.map(function (s) { return s.split("/")[2]; }).join(", ") || "no servers");
      await Glue.mapLimit(servers, 8, async function (server) {
        (await (/mycima-my\.com/.test(server) ? ownPlayer(server) : Hosts.resolve(server))).forEach(function (l) {
          if (l.dead || seen[l.url]) return;
          seen[l.url] = true;
          var stream = {
            name: "MyCima" + (l.host !== "MyCima" ? " " + l.host : "") + (hit.dub ? " (Arabic dub)" : ""), title: label, url: l.url, quality: l.quality,
            provider: l.host, language: "ar", headers: l.headers
          };
          found.push(stream);
          count++;
          Glue.emit(stream);
        });
      });
      return count;
    }

    var cancel, deadline = new Promise(function (r) { cancel = Glue.after(DEADLINE_MS, r); });
    try {
      await Promise.race([Arabic.play({
        id: id, mediaType: mediaType, season: season, episode: episode, search: search, open: open,
        // Seasons are written out ("الموسم الثاني"), and "حلقة" also finds "الحلقة".
        queries: function (t, s, e) { return [t + (s > 1 ? " الموسم " + (Arabic.ORDINALS[s - 1] || s) : "") + " حلقة " + e]; }
      }), deadline]);
    } finally {
      cancel();
    }
    Glue.log(found.length, "streams in", Date.now() - started, "ms");
    return found;
  }

  module.exports = { getStreams: getStreams };
})(globalThis);
