// Sync runs from Intervals.icu (COROS uploads there) into the artifact's database, by way of an inbox document.
// The page cannot reach intervals.icu (its CSP allows only the artifact's own services), so a scheduled cloud
// session runs this script and stores the result as `sync/<time>`; the page applies the writes and deletes the inbox doc.
//
//   npx tsx tools/icu-sync.ts --db <dump dir> --out <dir> [--mode plan|redo|archive|day:YYYY-MM-DD]
//
// <dump dir> holds the collections as the ArtifactData tool saves them (<dir>/<collection>/<id>.json).
// Auth: the environment's network secret for intervals.icu adds the header; ICU_KEY (the API key) works for local tests.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { planSync } from "../src/sync/plan";
import { isoLocal, daysBetween } from "../src/domain/util";

process.env.TZ ||= "Europe/Madrid";   // plan days are Valencia days


const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const dbDir = arg("db"), outDir = arg("out"), mode = (arg("mode", "plan") as any);
if (!dbDir || !outDir) { console.error("usage: --db <dump dir> --out <dir> [--mode …]"); process.exit(2); }

function col(name: string): Record<string, any> {
  const dir = join(dbDir!, name), o: Record<string, any> = {};
  if (!existsSync(dir)) return o;
  for (const f of readdirSync(dir)) if (f.endsWith(".json")) o[f.slice(0, -5)] = JSON.parse(readFileSync(join(dir, f), "utf8"));
  return o;
}
const D = { athlete: col("athlete").me ?? null, goals: col("goals"), thresholds: col("thresholds"), workouts: col("workouts"),
  plan: col("plan"), runs: col("runs"), journal: col("journal") };

const ICU = "https://intervals.icu/api/v1";
const headers: Record<string, string> = process.env.ICU_KEY ? { Authorization: "Basic " + Buffer.from("API_KEY:" + process.env.ICU_KEY).toString("base64") } : {};
async function get(url: string, h: Record<string, string> = {}, tries = 4): Promise<any> {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: h });
      if (r.status === 429 || r.status >= 500) throw Object.assign(new Error(`HTTP ${r.status}`), { retry: true });
      if (!r.ok) throw new Error(`HTTP ${r.status} ${url.replace(/\?.*/, "")}`);
      return await r.json();
    } catch (e: any) {
      if (i >= tries - 1 || (e.message?.startsWith("HTTP 4") && !e.retry)) throw e;
      await new Promise(res => setTimeout(res, 1500 * 2 ** i));
    }
  }
}
const today = isoLocal(new Date());
const hourly = "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code";
const wxCache = new Map<string, any>();
let wxDown = false;   // Open-Meteo shares its free daily quota per address: after one refusal, the rest of the run goes without
const src = {
  activities: (from: string, to: string) => get(`${ICU}/athlete/0/activities?oldest=${from}&newest=${to}`, headers),
  async detail(id: string) {
    const [iv, streams] = await Promise.all([
      get(`${ICU}/activity/${id}/intervals`, headers),
      get(`${ICU}/activity/${id}/streams.json?types=time,distance,velocity_smooth,heartrate,watts,latlng,temp`, headers),
    ]);
    return { intervals: iv?.icu_intervals ?? [], streams };
  },
  async weather(lat: number, lng: number, date: string) {
    // the archive lags a few days behind; recent days come from the forecast service's past hours
    const host = daysBetween(date, today) > 60 ? "https://archive-api.open-meteo.com/v1/archive" : "https://api.open-meteo.com/v1/forecast";
    const k = `${lat.toFixed(2)},${lng.toFixed(2)},${date}`;
    if (wxDown) return null;
    if (!wxCache.has(k)) wxCache.set(k, get(`${host}?latitude=${lat.toFixed(3)}&longitude=${lng.toFixed(3)}&start_date=${date}&end_date=${date}` +
      `&hourly=${hourly}&wind_speed_unit=ms&timezone=auto`, {}, 1).then(r => r?.hourly ?? null).catch(() => { wxDown = true; return null; }));
    return wxCache.get(k);
  },
};

let res;
try { res = await planSync(D as any, today, mode, src); }
catch (e: any) { res = { writes: [], ok: false, text: `Не вдалося отримати дані з Intervals.icu: ${e?.message ?? e}` }; }

// one inbox document per ~400 KB of writes, so a long archive stays under the store's document size
mkdirSync(outDir, { recursive: true });
const at = new Date().toISOString(), parts: any[][] = [[]];
let size = 0;
for (const w of res.writes) { const n = JSON.stringify(w).length; if (size + n > 400_000 && parts.at(-1)!.length) { parts.push([]); size = 0; } parts.at(-1)!.push(w); size += n; }
parts.forEach((writes, i) => {
  const id = `${at.replace(/[:.]/g, "-")}-${i}`;
  writeFileSync(join(outDir, `${id}.json`), JSON.stringify({ at, mode, ok: res.ok, text: res.text, part: i, parts: parts.length, writes }));
  console.log(`${id}.json ${writes.length} writes`);
});
console.log(res.text);
