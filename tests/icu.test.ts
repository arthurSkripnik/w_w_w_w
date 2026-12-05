import { describe, it, expect } from "vitest";
import { fastest, lapsFrom, corosLoadEst, weatherAt, startPoint, condOf, toStravaStream, byType, weatherOfIcu } from "../src/sync/icu";
import { planSync, type Source } from "../src/sync/plan";
import type { Docs } from "../src/domain/days";

// a made-up 6 km run at 4 m/s, 1 Hz, heart rate rising from 130 to 160
const N = 1500;
const time = Array.from({ length: N + 1 }, (_, i) => i);
const distance = time.map(t => t * 4);
const hr = time.map(t => 130 + Math.round((30 * t) / N));
const watts = time.map(() => 250);
const streams = [
  { type: "time", data: time }, { type: "distance", data: distance }, { type: "velocity_smooth", data: time.map(() => 4) },
  { type: "heartrate", data: hr }, { type: "watts", data: watts },
  { type: "latlng", data: [null, ...time.slice(1).map(() => 39.47)], data2: [null, ...time.slice(1).map(() => -0.37)] },
];

describe("Intervals.icu → пробіжка", () => {
  it("найкращий відрізок з потоку відстані", () => {
    expect(fastest(distance, time, 5000)).toBe(1250);
    expect(fastest(distance, time, 10000)).toBeNull();
  });
  it("кола з інтервалів, потужність з потоку", () => {
    const laps = lapsFrom([{ start_index: 0, end_index: 249, distance: 1000, moving_time: 250, average_heartrate: 134.6 }], byType(streams as any));
    expect(laps).toEqual([[250, 1000, 135, 250]]);
  });
  it("навантаження росте з пульсом", () => {
    const S = byType(streams as any), low = { ...S, heartrate: S.heartrate.map(() => 120) }, high = { ...S, heartrate: S.heartrate.map(() => 170) };
    expect(corosLoadEst(low, 50, 190)!).toBeLessThan(corosLoadEst(high, 50, 190)!);
    expect(corosLoadEst({ time: [0, 1] }, 50, 190)).toBeNull();
  });
  it("потік у формі, яку читає аналіз (moving з темпу)", () => {
    const st = toStravaStream({ time: [0, 1, 2], velocity_smooth: [null, 0.2, 3], heartrate: [null, 120, 121] })!;
    expect(st.moving).toEqual([false, false, true]);
    expect(st.heart_rate).toEqual([0, 120, 121]);
  });
  it("погода: година середини пробіжки, коди WMO", () => {
    const hourly = { time: ["2026-12-02T19:00", "2026-12-02T20:00"], temperature_2m: [16.04, 15.0], apparent_temperature: [14, 13],
      relative_humidity_2m: [70, 72], wind_speed_10m: [2.3, 2.0], weather_code: [2, 61] };
    expect(weatherAt(hourly, "2026-12-02T19:38:40", 4200)).toEqual({ t: 15, feels: 13, rh: 72, wind: 2, cond: "Rain" });
    expect(weatherAt(hourly, "2026-12-02T19:00:00", 600)!.cond).toBe("PartlyCloudy");
    expect(condOf(0)).toBe("Clear");
    expect(startPoint(streams as any)).toEqual([39.47, -0.37]);
  });
  it("погода Intervals.icu, коли вона є", () => {
    expect(weatherOfIcu({ id: "i1", type: "Run", start_date_local: "", has_weather: false })).toBeNull();
    expect(weatherOfIcu({ id: "i1", type: "Run", start_date_local: "", has_weather: true, average_weather_temp: 17.26, average_clouds: 10 }))
      .toEqual({ t: 17.3, feels: null, rh: null, wind: null, cond: "Clear" });
  });
});

describe("Синхронізація плану", () => {
  const D: Docs = {
    athlete: null,
    goals: { g: { name: "10K", date: "2027-01-10", km: 10, targetSec: 2100, role: "main" } },
    thresholds: { t: { date: "2026-10-01", paceSec: 220, hr: 171, source: "coros" } },
    workouts: { "base-L3": { sport: "run", type: "base", name: "Легкий", level: 3, zone: "z1", analysis: "steady", blocks: [{ kind: "steady", min: 40, zone: "z1" }] } },
    plan: {
      "2026-12-01": { date: "2026-12-01", workout: "base-L3", phase: "base", week: 1, goal: "g", changes: [] },
      "2026-12-02": { date: "2026-12-02", workout: "base-L3", phase: "base", week: 1, goal: "g", changes: [] },
    },
    // the same run as synced from Strava before: replaced, its «не враховувати» kept
    runs: { "999": { stravaId: "999", date: "2026-12-01", km: 6.0, movingSec: 1500, planDate: "2026-12-01", source: "plan", exclude: true } },
    journal: {},
  };
  const src: Source = {
    activities: async () => [{ id: "i1", type: "Run", name: "Ранок", start_date_local: "2026-12-01T08:00:00", distance: 6000, moving_time: 1500,
      average_heartrate: 145, icu_resting_hr: 45, athlete_max_hr: 190 }],
    detail: async () => ({ intervals: [{ start_index: 0, end_index: 1499, distance: 6000, moving_time: 1500, average_heartrate: 145 }], streams: streams as any }),
    weather: async () => null,
  };
  it("пробіжка з Intervals.icu замінює копію зі Strava; порожній день позначено", async () => {
    const r = await planSync({ ...D, runs: {} }, "2026-12-03", "redo", src);
    expect(r.writes.find(w => w.op === "set" && w.col === "journal")?.id).toBe("2026-12-02");
    const r2 = await planSync(D, "2026-12-03", "redo", src);
    expect(r2.writes.filter(w => w.op === "delete").map(w => w.id)).toEqual(["999"]);
    const run = r2.writes.find(w => w.op === "set" && w.col === "runs") as any;
    expect(run.id).toBe("i1");
    expect(run.data).toMatchObject({ icuId: "i1", planDate: "2026-12-01", km: 6, exclude: true, corosEst: true, best: { k5: 1250 } });
    expect(run.data.laps).toHaveLength(1);
    expect(run.data.stream.hrz).toHaveLength(5);
  });
  it("без redo вже записаний день не чіпає", async () => {
    const r = await planSync(D, "2026-12-03", "plan", src);
    expect(r.writes.some(w => w.op === "delete")).toBe(false);
  });
});
