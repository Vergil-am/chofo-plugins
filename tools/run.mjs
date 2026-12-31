// Runs a built plugin in node, the way the app's engine calls it. Run ./build.sh first after edits.
//   KITSU_ID=46474 node tools/run.mjs dist/hianime.js 46474 tv 1 2      (anime, by its Kitsu id)
//   APP_FEATURES=mega KITSU_ID=…                                         (as an app that plays Mega links)
//   TMDB_API_KEY=… node tools/run.mjs dist/egydead.js <tmdbId> movie    (films and series, by TMDB id)
import fs from "node:fs";
import { createRequire } from "node:module";
import { plainFetch } from "./plain-fetch.mjs";
const [file, tmdbId, type, season, episode] = process.argv.slice(2);
if (!file || !tmdbId || !type) {
  console.error("usage: node tools/run.mjs dist/<plugin>.js <tmdbId> tv|movie [season] [episode]");
  process.exit(1);
}
// Node's own fetch adds sec-fetch-mode, which the app doesn't send and witanime.site refuses.
globalThis.fetch = plainFetch;
globalThis.TMDB_API_KEY = process.env.TMDB_API_KEY;
globalThis.SCRAPER_ID = file.split("/").pop();
globalThis.KITSU_ID = process.env.KITSU_ID || null;
if (process.env.APP_FEATURES) globalThis.APP_FEATURES = process.env.APP_FEATURES.split(",");
const require = createRequire(import.meta.url);
globalThis.CryptoJS = require("crypto-js");
const module = { exports: {} };
new Function("module", "exports", "require", fs.readFileSync(file, "utf8"))(module, module.exports, require);
const t = Date.now();
const r = await module.exports.getStreams(tmdbId, type, season ? +season : undefined, episode ? +episode : undefined);
console.log(`--- ${r.length} streams in ${Date.now() - t} ms`);
for (const s of r) {
  console.log(String(s.quality).padEnd(6), s.name, "\n      ", s.url, "\n      ", JSON.stringify(s.headers));
  for (const sub of s.subtitles || []) console.log("       sub", sub.language, sub.name, sub.url);
}
process.exit(0);
