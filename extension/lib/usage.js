// Pure helpers shared by the background worker and the popup. No chrome.* calls here,
// so the tests in ../test can run them under plain Node.
// Source of the data: GET https://claude.ai/api/organizations/{orgId}/usage (unofficial; can change).

export const HOUR = 60 * 60e3
export const DAY = 24 * HOUR
export const WEEK = 7 * DAY
const SESSION_PERIOD = 5 * HOUR
const KEEP_MS = 35 * DAY // history kept on this computer
const MAX_GAP = 30 * 60e3 // two checks further apart than this are not counted as one stretch of work

// ---- parse ----

const isSession = kind => /^(session|five_hour)/.test(kind || "")

export function label(l) {
  const model = l.scope && l.scope.model && l.scope.model.display_name
  if (model) return model
  const k = l.kind || ""
  if (k === "weekly_all") return "Week"
  if (isSession(k)) return "5-hour session"
  return k.replace(/_/g, " ").replace(/^\w/, c => c.toUpperCase())
}

const toMs = iso => {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? t : null
}

// One row per limit, in API order. Falls back to five_hour / seven_day when `limits` is missing or empty.
export function parseLimits(u) {
  if (!u || typeof u !== "object") return []
  if (Array.isArray(u.limits) && u.limits.length) {
    return u.limits.map((l, i) => {
      const kind = l.kind || ""
      const scoped = !!(l.scope && l.scope.model && l.scope.model.display_name)
      return {
        key: scoped ? `model:${l.scope.model.display_name}` : kind || `limit${i}`,
        label: label(l), kind, scoped,
        pct: clampPct(l.percent),
        resetsAt: toMs(l.resets_at),
        periodMs: isSession(kind) ? SESSION_PERIOD : WEEK,
        active: l.is_active !== false,
      }
    })
  }
  return [["5-hour session", "five_hour", u.five_hour, SESSION_PERIOD], ["Week", "weekly_all", u.seven_day, WEEK]]
    .filter(([, , b]) => b && b.utilization != null)
    .map(([lbl, kind, b, periodMs]) => ({ key: kind, label: lbl, kind, scoped: false, pct: clampPct(b.utilization),
      resetsAt: toMs(b.resets_at), periodMs, active: true }))
}

function clampPct(v) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0
}

export function parseExtra(u) {
  const e = u && u.extra_usage
  if (!e || !e.is_enabled) return null
  return { pct: clampPct(e.utilization), used: e.amount_used ?? null, limit: e.limit ?? null }
}

export const pickWeek = rows => rows.find(r => r.kind === "weekly_all") || rows.find(r => !r.scoped && !isSession(r.kind)) || null
export const pickModels = rows => rows.filter(r => r.scoped)
export const pickSession = rows => rows.find(r => isSession(r.kind) && r.active) || null

// Plan name from the org's rate_limit_tier, e.g. "default_claude_max_20x" -> "Max 20x". Guess at the format:
// returns null when there is nothing readable, and the popup then hides the pill.
export function planName(tier) {
  if (!tier || typeof tier !== "string") return null
  const t = tier.toLowerCase()
  // Renamed 2026-10-30: Max 20x is now Ultra, Max 5x is now Max. claude.ai may still send the old tier names.
  if (/max[_\s-]*20x|ultra/.test(t)) return "Ultra"
  if (/max[_\s-]*5x/.test(t)) return "Max"
  const words = t.split(/[_\s-]+/).filter(w => w && !["default", "claude", "tier", "plan"].includes(w))
  if (!words.length) return null
  return words.map((w, i) => (i === 0 ? w[0].toUpperCase() + w.slice(1) : w)).join(" ")
}

// ---- pace and warnings ----

// Straight-line pace since the limit's period began. Null fields when it is too early to say:
// the first day of a week (or 90 minutes of a session) is too short to judge, so no forecast then.
// A run-out warning also needs the projection to clear 100% by a margin, so a busy morning does not cry wolf.
export const RUN_OUT_MARGIN = 110
export function forecast(row, now) {
  const none = { elapsed: null, projectedPct: null, runsOutAt: null, beforeReset: false }
  if (!row || !row.resetsAt || now >= row.resetsAt) return none
  const start = row.resetsAt - row.periodMs
  const elapsed = Math.max(0, Math.min(1, (now - start) / row.periodMs))
  const minSpan = row.periodMs === WEEK ? DAY : 90 * 60e3
  if (now - start < minSpan || row.pct <= 0) return { ...none, elapsed }
  const rate = row.pct / (now - start) // percent per ms
  const left = row.resetsAt - now
  const projectedPct = row.pct + rate * left
  const runsOutAt = row.pct >= 100 ? now : now + (100 - row.pct) / rate
  return { elapsed, projectedPct, runsOutAt, beforeReset: runsOutAt < row.resetsAt && projectedPct >= RUN_OUT_MARGIN }
}

// level 0 = fine, 1 = heads up, 2 = nearly out. One short, plain line for the popup: facts, no alarm words.
// close = projected near 100% at reset without a warning yet.
export function status(row, now, warnAt = 80) {
  const f = forecast(row, now)
  const pct = Math.round(row.pct)
  const out = (level, msg, close = false) => ({ level, msg, close, f })
  if (row.resetsAt && now >= row.resetsAt) return out(0, "Reset · updating")
  if (row.pct >= 100) return out(2, row.resetsAt ? `Limit reached · back ${fmtReset(row.resetsAt)}` : "Limit reached")
  if (row.pct >= 90) return out(2, row.pct > 99 ? "Under 1% left" : `${100 - pct}% left`)
  if (f.beforeReset) return out(1, `Runs out ${fmtWhen(f.runsOutAt, now)} at this pace`)
  if (row.pct >= warnAt) return out(1, `Past ${warnAt}%`)
  if (f.projectedPct != null && f.projectedPct >= 95) return out(0, `~${Math.min(100, Math.round(f.projectedPct))}% at reset`, true)
  if (f.projectedPct != null) return out(0, `On pace · ~${Math.round(f.projectedPct)}% at reset`)
  return out(0, "On pace")
}

// ---- formatting (local time) ----

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
export const hourLabel = h => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`

// "Fri ~3 PM", "today ~9 PM", "tomorrow ~8 AM". Rounded to the nearest hour.
export function fmtWhen(t, now) {
  const d = new Date(t + 30 * 60e3)
  d.setMinutes(0, 0, 0)
  const n = new Date(now)
  const dayDiff = Math.round((startOfDay(d) - startOfDay(n)) / DAY)
  const day = dayDiff === 0 ? "today" : dayDiff === 1 ? "tomorrow" : DAYS[d.getDay()]
  return `${day} ~${hourLabel(d.getHours())}`
}

// "Mon 1:00 AM"
export function fmtReset(t) {
  const d = new Date(t)
  const h = d.getHours(), m = d.getMinutes()
  return `${DAYS[d.getDay()]} ${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`
}

// "4d 2h", "3h 10m", "12m", "now"
export function fmtIn(t, now) {
  const m = Math.floor((t - now) / 60e3)
  if (!(m >= 1)) return "now"
  if (m < 60) return `${m}m`
  if (m < 24 * 60) return `${Math.floor(m / 60)}h ${m % 60}m`
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`
}

// "2 min ago", "3 h ago"
export function fmtAgo(t, now) {
  const m = Math.floor((now - t) / 60e3)
  if (m < 1) return "just now"
  if (m < 60) return `${m} min ago`
  if (m < 48 * 60) return `${Math.floor(m / 60)} h ago`
  return `${Math.floor(m / 1440)} days ago`
}

// "2–5 PM", "11 AM–2 PM", "10 PM–1 AM". end is exclusive (hour after the window).
export function fmtRange(start, end) {
  const e = end % 24
  const half = h => (h < 12 ? "AM" : "PM")
  const n = h => (h % 12 === 0 ? 12 : h % 12)
  if (half(start) === half(e) && e > start) return `${n(start)}–${n(e)} ${half(e)}`
  return `${n(start)} ${half(start)}–${n(e)} ${half(e)}`
}

export function startOfDay(t) {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

// ---- history ----
// samples: [[t, weekPct, resetsAt], ...], oldest first. One every few minutes while Chrome runs.

export function addSample(samples, t, pct, resetsAt) {
  const out = (samples || []).filter(s => t - s[0] < KEEP_MS)
  const last = out[out.length - 1]
  if (last && t - last[0] < 60e3) return out
  out.push([t, Math.round(pct * 10) / 10, resetsAt || 0])
  return out
}

// Usage added between consecutive checks: [[midTime, percentAdded], ...].
// A pair counts only when both checks are in the same week (same reset time), close together, and the number rose.
export function deltas(samples) {
  const out = []
  for (let i = 1; i < samples.length; i++) {
    const [t0, p0, r0] = samples[i - 1]
    const [t1, p1, r1] = samples[i]
    if (Math.abs(r1 - r0) > 5 * 60e3 || t1 - t0 > MAX_GAP || p1 <= p0) continue
    out.push([(t0 + t1) / 2, p1 - p0])
  }
  return out
}

// Average percent added per local hour of day, over the days Chrome was running in [from, to).
export function hourProfile(samples, from, to) {
  const values = new Array(24).fill(0)
  const days = new Set()
  for (const [t] of samples) if (t >= from && t < to) days.add(startOfDay(t))
  for (const [t, d] of deltas(samples)) if (t >= from && t < to) values[new Date(t).getHours()] += d
  const n = Math.max(1, days.size)
  const total = values.reduce((a, b) => a + b, 0)
  return { values: values.map(v => v / n), total, days: days.size }
}

// Percent added on each of the 7 days from weekStart (local days), plus which exist yet.
export function dayTotals(samples, weekStart, now) {
  const first = startOfDay(weekStart)
  const totals = new Array(7).fill(0)
  for (const [t, d] of deltas(samples)) {
    const i = Math.floor((startOfDay(t) - first) / DAY + 0.5)
    if (i >= 0 && i < 7 && t >= weekStart) totals[i] += d
  }
  const today = Math.floor((startOfDay(now) - first) / DAY + 0.5)
  return totals.map((v, i) => ({ total: v, date: first + i * DAY, future: i > today }))
}

// The busiest `width`-hour window of the day (wraps past midnight). Null with no data.
export function mostActive(values, width = 3) {
  const total = values.reduce((a, b) => a + b, 0)
  if (!(total > 0)) return null
  let best = -1, start = 0
  for (let h = 0; h < 24; h++) {
    let s = 0
    for (let k = 0; k < width; k++) s += values[(h + k) % 24]
    if (s > best + 1e-9) { best = s; start = h }
  }
  return { start, end: start + width, share: best / total, label: fmtRange(start, start + width) }
}

// Smooth SVG path through 24 hourly values. x from left to right, y with 0 at the base line.
export function wavePath(values, { left, right, base, height, max }) {
  const top = max || Math.max(...values, 1e-9)
  const pts = values.map((v, h) => [left + (h * (right - left)) / 23, base - (Math.min(v, top) / top) * height])
  const f = n => n.toFixed(1)
  let d = `M${f(pts[0][0])},${f(pts[0][1])}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, Math.min(base, p1[1] + (p2[1] - p0[1]) / 6)]
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, Math.min(base, p2[1] - (p3[1] - p1[1]) / 6)]
    d += ` C${f(c1[0])},${f(c1[1])} ${f(c2[0])},${f(c2[1])} ${f(p2[0])},${f(p2[1])}`
  }
  return d
}
