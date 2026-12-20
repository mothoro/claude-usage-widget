// Run: TZ=America/Los_Angeles node --test extension/test/
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  HOUR, DAY, WEEK, parseLimits, parseExtra, pickWeek, pickModels, pickSession, planName,
  forecast, status, fmtWhen, fmtReset, fmtIn, fmtRange, addSample, deltas, hourProfile, dayTotals, mostActive, wavePath,
} from "../lib/usage.js"

// Shape of Mo's /usage answer as recorded for the iPhone widget (2026-11-08), numbers changed.
const RESET = Date.parse("2026-12-21T09:00:00Z") // Mon 1:00 AM Pacific
const fixture = {
  limits: [
    { kind: "weekly_all", percent: 31, resets_at: "2026-12-21T09:00:00Z", severity: "normal" },
    { kind: "weekly_scoped", percent: 63, resets_at: "2026-12-21T09:00:00Z", severity: "warning", scope: { model: { display_name: "Fable" } } },
    { kind: "session_5h", percent: 12.6, resets_at: "2026-12-17T08:00:00Z", is_active: true },
  ],
  extra_usage: { is_enabled: true, utilization: 24, amount_used: 12, limit: 50 },
}
const WED_1030PM = Date.parse("2026-12-17T06:30:00Z") // Wed Dec 16, 10:30 PM Pacific

test("parses limits in API order with labels and periods", () => {
  const rows = parseLimits(fixture)
  assert.deepEqual(rows.map(r => r.label), ["Week", "Fable", "5-hour session"])
  assert.equal(pickWeek(rows).pct, 31)
  assert.deepEqual(pickModels(rows).map(r => r.key), ["model:Fable"])
  assert.equal(pickSession(rows).periodMs, 5 * HOUR)
  assert.equal(rows[0].resetsAt, RESET)
  assert.deepEqual(parseExtra(fixture), { pct: 24, used: 12, limit: 50 })
})

test("falls back to five_hour / seven_day and survives junk", () => {
  const rows = parseLimits({ limits: [], five_hour: { utilization: 40, resets_at: null }, seven_day: { utilization: 150, resets_at: "x" } })
  assert.deepEqual(rows.map(r => [r.label, r.pct, r.resetsAt]), [["5-hour session", 40, null], ["Week", 100, null]])
  assert.deepEqual(parseLimits(null), [])
  assert.deepEqual(parseLimits({}), [])
  assert.equal(parseExtra({ extra_usage: { is_enabled: false } }), null)
  assert.equal(pickWeek([]), null)
})

test("plan name from rate_limit_tier", () => {
  assert.equal(planName("default_claude_max_20x"), "Ultra")
  assert.equal(planName("default_claude_max_5x"), "Max")
  assert.equal(planName("claude_pro"), "Pro")
  assert.equal(planName("default_claude_ultra"), "Ultra")
  assert.equal(planName("default_claude"), null)
  assert.equal(planName(null), null)
})

test("pace: Fable at 63% on Wednesday night runs out Friday afternoon", () => {
  const fable = pickModels(parseLimits(fixture))[0]
  const f = forecast(fable, WED_1030PM)
  assert.ok(Math.abs(f.elapsed - 0.414) < 0.01)
  assert.equal(f.beforeReset, true)
  assert.equal(fmtWhen(f.runsOutAt, WED_1030PM), "Fri ~3 PM")
  assert.deepEqual(status(fable, WED_1030PM).msg, "Runs out Fri ~3 PM at this pace")
  assert.equal(status(fable, WED_1030PM).level, 1)
})

test("pace: week at 31% is on pace", () => {
  const week = pickWeek(parseLimits(fixture))
  const st = status(week, WED_1030PM)
  assert.equal(st.level, 0)
  assert.equal(st.msg, "On pace · ~75% at reset")
})

test("warning levels", () => {
  const base = { label: "Week", pct: 85, resetsAt: RESET, periodMs: WEEK }
  const early = RESET - WEEK + 2 * HOUR // too early to forecast
  assert.equal(status(base, early).msg, "Past 80%")
  assert.equal(status({ ...base, pct: 50 }, early, 80).msg, "On pace")
  assert.equal(status({ ...base, pct: 93 }, early).msg, "7% left")
  assert.equal(status({ ...base, pct: 100 }, WED_1030PM).level, 2)
  assert.match(status({ ...base, pct: 100 }, WED_1030PM).msg, /^Limit reached · back /)
  assert.equal(status({ ...base, pct: 0 }, WED_1030PM).msg, "On pace")
  assert.equal(forecast({ ...base, resetsAt: null }, WED_1030PM).runsOutAt, null)
})

test("no false alarm early in the week or a session", () => {
  const start = RESET - WEEK // Mon 1 AM
  const week = { label: "Week", pct: 10, resetsAt: RESET, periodMs: WEEK }
  assert.equal(status(week, start + 16 * HOUR).level, 0) // 10% by Mon 5 PM: too early to judge
  assert.equal(status({ ...week, pct: 20 }, start + 30 * HOUR).level, 1) // 20% by Tue 7 AM projects 112%: a real warning
  const session = { label: "5-hour session", pct: 12, resetsAt: start + 5 * HOUR, periodMs: 5 * HOUR }
  assert.equal(status(session, start + 31 * 60e3).level, 0)
  // Just over 100% projected is not a warning; well over is.
  assert.equal(status({ ...week, pct: 15 }, start + DAY).level, 0) // projects 105%
  assert.equal(status({ ...week, pct: 40 }, start + 2 * DAY).level, 1) // projects 140%
  // Past the reset with stale numbers: no warning.
  assert.equal(status({ ...week, pct: 95 }, RESET + HOUR).msg, "Reset · updating")
  assert.equal(status({ ...week, pct: 99.6 }, start + 2 * DAY).msg, "Under 1% left")
})

test("formatting", () => {
  assert.equal(fmtReset(RESET), "Mon 1:00 AM")
  assert.equal(fmtIn(RESET, WED_1030PM), "4d 2h")
  assert.equal(fmtIn(WED_1030PM + 70 * 60e3, WED_1030PM), "1h 10m")
  assert.equal(fmtIn(WED_1030PM - 1, WED_1030PM), "now")
  assert.equal(fmtWhen(WED_1030PM + 20 * 60e3, WED_1030PM), "today ~11 PM")
  assert.equal(fmtWhen(WED_1030PM + 65 * 60e3, WED_1030PM), "tomorrow ~12 AM")
  assert.equal(fmtWhen(WED_1030PM - 2 * HOUR, WED_1030PM), "today ~9 PM")
  assert.equal(fmtRange(14, 17), "2–5 PM")
  assert.equal(fmtRange(11, 14), "11 AM–2 PM")
  assert.equal(fmtRange(22, 25), "10 PM–1 AM")
  assert.equal(fmtRange(9, 12), "9 AM–12 PM")
})

// A synthetic week: polls every 5 minutes, usage rises 0.5% per poll from 2 to 5 PM local, a little at 9 AM.
function makeSamples(days, from) {
  const out = []
  let pct = 0
  let samples = []
  for (let t = from; t < from + days * DAY; t += 5 * 60e3) {
    const h = new Date(t).getHours()
    if (h >= 14 && h < 17) pct += 0.5
    else if (h === 9) pct += 0.1
    samples = addSample(samples, t, Math.min(100, pct), RESET)
  }
  return samples
}

test("history: most active window is 2–5 PM", () => {
  const weekStart = RESET - WEEK
  const samples = makeSamples(3, weekStart)
  const prof = hourProfile(samples, weekStart, weekStart + 3 * DAY)
  assert.equal(prof.days, 4) // Mon 1 AM to Thu 1 AM touches 4 calendar days
  const ma = mostActive(prof.values)
  assert.equal(ma.label, "2–5 PM")
  assert.ok(ma.share > 0.9)
  const days = dayTotals(samples, weekStart, weekStart + 2.5 * DAY)
  assert.equal(days.length, 7)
  assert.deepEqual(days.map(d => d.future), [false, false, false, true, true, true, true])
  assert.ok(days[0].total > 0 && days[3].total === 0)
})

test("history: gaps, resets and drops are not counted as usage", () => {
  const t0 = WED_1030PM
  const s = [[t0, 10, RESET], [t0 + 5 * 60e3, 12, RESET], [t0 + 3 * HOUR, 20, RESET], // 3h gap: skipped
    [t0 + 3 * HOUR + 5 * 60e3, 2, RESET + WEEK], // new week: skipped
    [t0 + 3 * HOUR + 10 * 60e3, 1, RESET + WEEK]] // drop: skipped
  assert.deepEqual(deltas(s).map(d => d[1]), [2])
  assert.equal(mostActive(new Array(24).fill(0)), null)
})

test("history: addSample prunes after 35 days and skips repeats inside a minute", () => {
  let s = addSample([], 0, 1, RESET)
  s = addSample(s, 30e3, 2, RESET)
  assert.equal(s.length, 1)
  s = addSample(s, 36 * DAY, 3, RESET)
  assert.deepEqual(s.map(x => x[0]), [36 * DAY])
})

test("wave path stays inside the chart", () => {
  const values = Array.from({ length: 24 }, (_, h) => (h >= 14 && h < 17 ? 5 : 0))
  const d = wavePath(values, { left: 8, right: 316, base: 160, height: 130 })
  const nums = d.match(/-?\d+(\.\d+)?/g).map(Number)
  const ys = nums.filter((_, i) => i % 2 === 1)
  assert.ok(Math.max(...ys) <= 160)
  assert.ok(Math.min(...ys) >= 160 - 130 - 25) // smoothing may overshoot a little above the peak
  assert.ok(d.startsWith("M8.0,160.0"))
})

test("close call: projected 95-110% is flagged calmly, capped at ~100%", () => {
  const base = { label: "Week", resetsAt: RESET, periodMs: WEEK }
  const near = status({ ...base, pct: 40 }, WED_1030PM)
  assert.equal(near.level, 0)
  assert.equal(near.close, true)
  assert.match(near.msg, /^~9\d% at reset$/)
  assert.equal(status({ ...base, pct: 44 }, WED_1030PM).msg, "~100% at reset")
  assert.equal(status({ ...base, pct: 31 }, WED_1030PM).close, false)
  assert.equal(status({ ...base, pct: 93 }, WED_1030PM).close, false)
})

test("plan names: old and new tier strings", () => {
  assert.equal(planName("default_claude_ultra_tier"), "Ultra")
  assert.equal(planName("claude-max-5x"), "Max")
  assert.equal(planName("default_claude_max"), "Max")
})

test("toolbar icon: state from stored usage, and drawing never throws", async () => {
  const { iconState, drawIcon } = await import("../lib/icon.js")
  assert.deepEqual(iconState(null, WED_1030PM).state, {})
  assert.deepEqual(iconState({ signedOut: true, rows: [] }, WED_1030PM).state, {})
  const { state, checked } = iconState({ rows: parseLimits(fixture) }, WED_1030PM)
  assert.equal(state.pct, 31)
  assert.equal(state.ringLevel, 0) // week on pace
  assert.equal(state.dotLevel, 1) // Fable runs out before reset
  assert.ok(checked.length >= 2)
  const calls = []
  const ctx = new Proxy({}, { get: (_t, k) => (typeof k === "string" && /^[a-z]/.test(k) && !["lineWidth", "lineCap", "strokeStyle", "fillStyle"].includes(k) ? (...a) => calls.push(k) : undefined), set: () => true })
  for (const st of [{}, { pct: 0 }, { pct: 100, ringLevel: 2 }, { pct: 50, ringLevel: 9, dotLevel: 2 }]) drawIcon(ctx, 16, st)
  assert.ok(calls.includes("arc"))
})
