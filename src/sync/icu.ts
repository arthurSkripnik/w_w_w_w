// Intervals.icu → run documents. Pure functions over the API's JSON, shared by the sync script (tools/icu-sync.ts)
// and the tests. COROS uploads to Intervals.icu; Intervals.icu has no weather on free accounts and no COROS
// Training Load, so weather comes from Open-Meteo and the load is estimated from the heart-rate stream.
import type { Lap } from "../domain/report";

/** The fields of an Intervals.icu activity that the sync reads. */
export interface IcuActivity {
  id: string; type: string; name?: string; start_date_local: string;
  distance?: number | null; moving_time?: number | null; average_heartrate?: number | null;
  icu_resting_hr?: number | null; athlete_max_hr?: number | null;
  // weather, filled only for Intervals.icu supporters (has_weather)
  has_weather?: boolean; average_weather_temp?: number | null; average_feels_like?: number | null; average_wind_speed?: number | null;
  average_clouds?: number | null; max_rain?: number | null;
}
export interface IcuInterval { start_index: number; end_index: number; distance: number; moving_time: number; elapsed_time?: number; average_heartrate?: number | null }
/** Streams as /activity/{id}/streams.json returns them: one entry per type. */
export type IcuStreams = { type: string; data: (number | number[] | null)[] | null; data2?: (number | null)[] | null }[];

export const isRun = (a: IcuActivity) => /run/i.test(a.type || "");
export const dayOf = (a: IcuActivity) => String(a.start_date_local || "").slice(0, 10);
export function startHour(iso: string) { const hm = /T(\d\d):(\d\d)/.exec(iso || ""); return hm ? +hm[1] + +hm[2] / 60 : undefined; }

/** Streams by type, with nulls for missing samples. */
export function byType(st: IcuStreams): Record<string, any[]> {
  const o: Record<string, any[]> = {};
  for (const s of st || []) if (Array.isArray(s.data)) o[s.type] = s.data;
  return o;
}

/**
 * The stream in the shape prepStream (domain/report.ts) was written for (Strava's names).
 * Intervals.icu has no "moving" flag: samples slower than 0.5 m/s count as stopped, as Strava's flag did.
 */
export function toStravaStream(S: Record<string, any[]>) {
  const T = S.time, V = S.velocity_smooth;
  if (!Array.isArray(T) || !Array.isArray(V)) return null;
  return { time: T, velocity_smooth: V.map(v => v ?? 0), heart_rate: (S.heartrate ?? []).map(h => h ?? 0),
    moving: V.map(v => (v ?? 0) > 0.5), temp: S.temp ?? [] };
}

/** Laps from the activity's intervals (the watch's laps); watts averaged from the power stream over each lap. */
export function lapsFrom(ivs: IcuInterval[], S: Record<string, any[]>): Lap[] {
  const W = S.watts ?? [];
  return (ivs || []).map(iv => {
    let w = 0, n = 0;
    for (let i = iv.start_index; i <= iv.end_index && i < W.length; i++) if (typeof W[i] === "number" && W[i] > 0) { w += W[i]; n++; }
    return [iv.moving_time || iv.elapsed_time || 0, iv.distance || 0, iv.average_heartrate ? Math.round(iv.average_heartrate) : 0, n ? Math.round(w / n) : 0] as Lap;
  }).filter(l => l[0] > 0);
}

/** Fastest time over a distance from the distance and time streams (two pointers), in seconds; null when the run is shorter. */
export function fastest(dist: (number | null)[], time: number[], metres: number): number | null {
  let best: number | null = null, j = 0;
  for (let i = 0; i < dist.length; i++) {
    const di = dist[i]; if (di == null) continue;
    while (j < i && (dist[j + 1] ?? -1) <= di - metres) j++;
    const dj = dist[j];
    if (dj != null && di - dj >= metres) {
      // interpolate where the window really starts, so 1 Hz samples do not round every effort up
      const over = di - dj - metres, seg = (dist[j + 1] ?? dj) - dj, dt = time[j + 1] - time[j];
      const t = time[i] - time[j] - (seg > 0 ? (over / seg) * dt : 0);
      if (best == null || t < best) best = t;
    }
  }
  return best == null ? null : Math.round(best);
}
export function bestEfforts(S: Record<string, any[]>) {
  const D = S.distance, T = S.time, o: { k5?: number; k10?: number; k21?: number } = {};
  if (!Array.isArray(D) || !Array.isArray(T)) return o;
  const k5 = fastest(D, T, 5000), k10 = fastest(D, T, 10000), k21 = fastest(D, T, 21097.5);
  if (k5) o.k5 = k5; if (k10) o.k10 = k10; if (k21) o.k21 = k21;
  return o;
}

/**
 * COROS Training Load is not in Intervals.icu. A Banister TRIMP per second fits it closely: on 42 runs with both
 * numbers (Sep–Nov 2026) the mean error was 5.6 (loads 40–150). x = heart-rate reserve fraction.
 */
export const LOAD_K = 3.5, LOAD_SCALE = 0.227;
export function corosLoadEst(S: Record<string, any[]>, rest: number, max: number): number | null {
  const T = S.time, H = S.heartrate;
  if (!Array.isArray(T) || !Array.isArray(H) || max <= rest) return null;
  let sum = 0, n = 0;
  for (let i = 1; i < T.length; i++) {
    const h = H[i]; if (typeof h !== "number" || h <= 0) continue;
    const dt = Math.min(T[i] - T[i - 1], 15); if (dt <= 0) continue;
    const x = Math.max(0, Math.min(1, (h - rest) / (max - rest)));
    sum += (dt / 60) * x * Math.exp(LOAD_K * x); n++;
  }
  return n > 60 ? Math.round(sum * LOAD_SCALE) : null;
}

/** Start point of the route, for the weather lookup. Intervals.icu sends latlng as [lat…] in data and [lng…] in data2. */
export function startPoint(st: IcuStreams): [number, number] | null {
  const s = (st || []).find(x => x.type === "latlng"); if (!s || !s.data) return null;
  for (let i = 0; i < s.data.length; i++) {
    const a = s.data[i], b = s.data2?.[i];
    if (Array.isArray(a) && a.length === 2) return [a[0], a[1]];
    if (typeof a === "number" && typeof b === "number") return [a, b];
  }
  return null;
}

/** WMO weather code → the condition words Strava used, so old and new runs read the same. */
export function condOf(code: number | null | undefined): string | null {
  if (code == null) return null;
  if (code <= 1) return "Clear";
  if (code === 2) return "PartlyCloudy";
  if (code === 3) return "Cloudy";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 71 && code <= 77 || code === 85 || code === 86) return "Snow";
  if (code >= 95) return "Thunderstorm";
  return "Rain";
}
export type Weather = { t: number; feels: number | null; rh: number | null; wind: number | null; cond: string | null };
/** One hour from an Open-Meteo hourly answer in local time (timezone=auto, wind in m/s): the hour of the run's middle. */
export function weatherAt(hourly: any, localIso: string, durSec: number): Weather | null {
  if (!hourly || !Array.isArray(hourly.time)) return null;
  const mid = new Date(localIso.slice(0, 19) + "Z").getTime() + (durSec / 2) * 1000;
  const key = new Date(mid).toISOString().slice(0, 13) + ":00";
  const i = hourly.time.indexOf(key); if (i < 0) return null;
  const t = hourly.temperature_2m?.[i]; if (typeof t !== "number") return null;
  const r1 = (x: any) => (typeof x === "number" ? Math.round(x * 10) / 10 : null);
  return { t: r1(t)!, feels: r1(hourly.apparent_temperature?.[i]), rh: hourly.relative_humidity_2m?.[i] ?? null,
    wind: r1(hourly.wind_speed_10m?.[i]), cond: condOf(hourly.weather_code?.[i]) };
}

/** Weather Intervals.icu attached to the activity (supporters only). It has no humidity. Wind assumed m/s, as Strava's. */
export function weatherOfIcu(a: IcuActivity): Weather | null {
  if (!a.has_weather || typeof a.average_weather_temp !== "number") return null;
  const r1 = (x: any) => (typeof x === "number" ? Math.round(x * 10) / 10 : null);
  const c = a.average_clouds;
  const cond = (a.max_rain ?? 0) > 0 ? "Rain" : c == null ? null : c < 20 ? "Clear" : c < 60 ? "PartlyCloudy" : "Cloudy";
  return { t: r1(a.average_weather_temp)!, feels: r1(a.average_feels_like), rh: null, wind: r1(a.average_wind_speed), cond };
}
