// Which documents a sync writes. Ported from the Strava sync (v52 07-strava.js, 10a-load.js): plan days take their
// longest run as the session (laps, best efforts, stream facts); other runs that day are extra volume; runs on days
// without a session are extras too; the archive is summary-only runs before the plan. Pure apart from `src`, which
// fetches from Intervals.icu and Open-Meteo, so the tests can feed it recorded answers.
import { buildDays, zonesOn, type Docs } from "../domain/days";
import { buildReport, prepStream, factsOf } from "../domain/report";
import { hrCeil } from "../domain/zones";
import { addDays } from "../domain/util";
import { COLLECTIONS, type Run, type Journal } from "../data/schema";
import { isRun, dayOf, startHour, byType, toStravaStream, lapsFrom, bestEfforts, corosLoadEst, startPoint, weatherAt, weatherOfIcu,
  type IcuActivity, type IcuInterval, type IcuStreams, type Weather } from "./icu";

export const ARCH_FROM = "2024-12-18";
export type Mode = "plan" | "redo" | "archive" | `day:${string}`;
export type Write = { op: "set"; col: "runs" | "journal"; id: string; data: Run | Journal } | { op: "delete"; col: "runs"; id: string };
export interface Detail { intervals: IcuInterval[]; streams: IcuStreams }
export interface Source {
  activities(from: string, to: string): Promise<IcuActivity[]>;
  detail(id: string): Promise<Detail>;
  weather(lat: number, lng: number, date: string): Promise<any | null>;   // Open-Meteo hourly block, local time
}
export interface Result { writes: Write[]; text: string; ok: boolean }

const km = (a: IcuActivity) => (a.distance || 0) / 1000;
const check = (col: "runs" | "journal", doc: unknown) => {
  const r = COLLECTIONS[col].safeParse(doc);
  if (!r.success) throw new Error(`${col}: ${r.error.issues[0]?.path.join(".")} ${r.error.issues[0]?.message}`);
  return JSON.parse(JSON.stringify(r.data));
};

/** An existing run that is the same activity: the same id, or (for runs that came from Strava) the same day and distance. */
function sameRun(D: Docs, a: IcuActivity): Run | null {
  const byId = D.runs[a.id]; if (byId) return byId;
  return Object.values(D.runs).find(r => r.date === dayOf(a) && Math.abs(r.km - km(a)) < 0.3 && !r.icuId) ?? null;
}

export async function planSync(D: Docs, today: string, mode: Mode, src: Source): Promise<Result> {
  const writes: Write[] = [];
  const days = buildDays(D, today), planned = new Set(days.map(d => d.date));
  const wx = new Map<string, Weather | null>();

  /** Intervals.icu's own weather when the account has it, else Open-Meteo at the start point; null leaves the page's climate normals. */
  async function weatherOf(a: IcuActivity, st: IcuStreams | null): Promise<Weather | null> {
    const own = weatherOfIcu(a); if (own) return own;
    const p = st && startPoint(st); if (!p) return null;
    const k = `${a.id}`; if (wx.has(k)) return wx.get(k)!;
    let w: Weather | null = null;
    try { w = weatherAt(await src.weather(p[0], p[1], dayOf(a)), a.start_date_local, a.moving_time || 0); } catch { w = null; }
    wx.set(k, w); return w;
  }
  /** A summary run (extra, off-plan or archive): no laps, no stream facts; the stream only for load and weather. */
  async function summary(a: IcuActivity, extra: Partial<Run>): Promise<Run> {
    let st: IcuStreams | null = null;
    try { st = (await src.detail(a.id)).streams; } catch { st = null; }
    const S = st ? byType(st) : {}, load = corosLoadEst(S, a.icu_resting_hr ?? 50, a.athlete_max_hr ?? 190);
    return check("runs", { stravaId: a.id, icuId: a.id, date: dayOf(a), name: a.name || undefined, startHour: startHour(a.start_date_local),
      km: km(a), movingSec: a.moving_time || 0, ...(load != null ? { corosLoad: load, corosEst: true } : {}), weather: await weatherOf(a, st), ...extra });
  }

  async function importDay(date: string, acts: IcuActivity[]): Promise<boolean> {
    const day = days.find(d => d.date === date); if (!day) return false;
    const j = D.journal[date];
    if (!acts.length) {
      // today is not over: no run yet is not a missed day
      if (date !== today && !j?.skipped) writes.push({ op: "set", col: "journal", id: date, data: check("journal", { ...(j ?? {}), date, skipped: true }) });
      return false;
    }
    const sorted = [...acts].sort((a, b) => km(b) - km(a)), a = sorted[0];
    const { intervals, streams } = await src.detail(a.id);
    const S = byType(streams), laps = lapsFrom(intervals, S), best = bestEfforts(S), w = await weatherOf(a, streams);
    const load = corosLoadEst(S, a.icu_resting_hr ?? 50, a.athlete_max_hr ?? 190);
    const before = sameRun(D, a);
    const run: Run = {
      stravaId: a.id, icuId: a.id, date: dayOf(a), startHour: startHour(a.start_date_local), name: a.name || "Пробіжка", km: km(a), movingSec: a.moving_time || 0,
      hr: a.average_heartrate ? Math.round(a.average_heartrate) : undefined, ...(load != null ? { corosLoad: load, corosEst: true } : {}),
      laps: laps.map(([sec, m, hr, wt]) => ({ sec, m, hr: hr || null, w: wt || null })), weather: w, planDate: date, source: "plan",
      best: Object.keys(best).length ? best : undefined, ...(before?.exclude ? { exclude: true } : {}),
    };
    const Z = zonesOn(D, run.date), pts = prepStream(toStravaStream(S));
    if (Z && pts) {
      const rep = buildReport(day.act, day.level, { id: a.id, name: run.name, km: run.km, t: run.movingSec, hr: run.hr, coros: run.corosLoad, best, laps,
        temp: w?.t ?? null, h: run.startHour }, Z, pts, undefined, hrCeil(Z));
      if (rep) run.stream = factsOf(rep) as Run["stream"];
    }
    // a run replaces whatever was reported on that day before (the Strava copy of the same run included)
    const keep = new Set(sorted.map(x => x.id));
    for (const old of Object.values(D.runs)) if ((old.planDate ?? old.date) === date && !keep.has(old.stravaId)) writes.push({ op: "delete", col: "runs", id: old.stravaId });
    writes.push({ op: "set", col: "runs", id: a.id, data: check("runs", run) });
    for (const x of sorted.slice(1)) writes.push({ op: "set", col: "runs", id: x.id, data: await summary(x, { planDate: date, extra: true, source: "plan" }) });
    if (j?.skipped) { const { skipped: _s, ...rest } = j; writes.push({ op: "set", col: "journal", id: date, data: check("journal", rest) }); }
    return true;
  }

  const runsBetween = async (from: string, to: string) => (await src.activities(from, to)).filter(a => isRun(a) && km(a) > 0);
  const group = (acts: IcuActivity[]) => { const o: Record<string, IcuActivity[]> = {}; acts.forEach(a => (o[dayOf(a)] ||= []).push(a)); return o; };

  if (mode === "archive") {
    const start = days[0]?.date; if (!start) return { writes, text: "Немає плану", ok: false };
    const acts = await runsBetween(ARCH_FROM, addDays(start, -1));
    let n = 0;
    for (const a of acts) if (!sameRun(D, a)) { writes.push({ op: "set", col: "runs", id: a.id, data: await summary(a, { source: "archive" }) }); n++; }
    return { writes, text: `Архів: ${n} нових пробіжок з Intervals.icu (усього ${acts.length} від ${ARCH_FROM})`, ok: true };
  }

  if (mode.startsWith("day:")) {
    const date = mode.slice(4);
    const found = await importDay(date, (await runsBetween(date, date)));
    return { writes, text: found ? "Пробіжку підтягнуто" : "Пробіжки за цей день в Intervals.icu немає", ok: found };
  }

  /** A day is settled once it has a run, or was found empty (the last 3 days are always checked again). */
  const settled = (d: (typeof days)[number]) => d.run != null || (!!d.journal?.skipped && d.date < addDays(today, -3));
  const redo = mode === "redo", todo = days.filter(d => d.date <= today && (redo || !settled(d)));
  if (!todo.length) return { writes, text: "Усі пройдені дні вже перевірено", ok: true };
  const byDay = group(await runsBetween(todo[0].date, today));
  let added = 0, empty = 0, failed = 0, extra = 0;
  for (const [d, acts] of Object.entries(byDay)) {
    if (planned.has(d)) continue;
    for (const x of acts) if (!sameRun(D, x)) { writes.push({ op: "set", col: "runs", id: x.id, data: await summary(x, { planDate: d, extra: true, source: "plan" }) }); extra++; }
  }
  for (const d of todo) {
    try { if (await importDay(d.date, byDay[d.date] || [])) added++; else empty++; }
    catch { failed++; }
  }
  return { writes, ok: !failed,
    text: `${redo ? "Перераховано" : "Додано"}: ${added} · без пробіжки: ${empty}${extra ? ` · поза планом: ${extra}` : ""}${failed ? ` · помилок: ${failed}` : ""}` };
}
