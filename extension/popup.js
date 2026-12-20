// Popup: summary first (this week, per-model bars, one warning line), activity and details one click away.
import {
  WEEK, DAY, pickWeek, pickModels, pickSession, planName, status, forecast,
  fmtReset, fmtIn, fmtAgo, hourProfile, dayTotals, mostActive, wavePath, startOfDay,
} from "./lib/usage.js"

const app = document.getElementById("app")
const ui = { view: "main", open: false, range: "week", day: -1, busy: false }
let data = {}

// ---- tiny DOM helpers (text always goes in as text, never as HTML) ----

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag)
  setAttrs(el, attrs)
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c))
  return el
}
function s(tag, attrs, ...kids) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag)
  setAttrs(el, attrs)
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c))
  return el
}
function setAttrs(el, attrs) {
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue
    if (k === "class") el.setAttribute("class", v)
    else if (k === "style") el.style.cssText = v
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v)
    // Theme colors: SVG paint attributes can't read CSS variables, but inline style can.
    else if (typeof v === "string" && v.startsWith("var(") && ["fill", "stroke", "stop-color"].includes(k)) el.style.setProperty(k, v)
    else el.setAttribute(k, v === true ? "" : v)
  }
}
const icon = (d, size = 16, extra = {}) => s("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none",
  stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", ...extra },
  ...[].concat(d).map(p => s("path", { d: p })))
const ICON = {
  refresh: ["M21 12a9 9 0 1 1-3-6.7L21 8", "M21 3v5h-5"],
  chevronDown: "m6 9 6 6 6-6",
  chevronRight: "m9 6 6 6-6 6",
  back: "m15 6-6 6 6 6",
}
const LEVEL_COLOR = ["var(--clay)", "var(--warn-fill)", "var(--bad-fill)"]
const BAR_COLOR = ["var(--sky)", "var(--warn-fill)", "var(--bad-fill)"]
const HEAT = [0, 1, 2, 3, 4].map(i => `var(--heat${i})`)
const heat = f => HEAT[f < 0.08 ? 0 : f < 0.3 ? 1 : f < 0.55 ? 2 : f < 0.8 ? 3 : 4]
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

// ---- data ----

async function load() {
  data = await chrome.storage.local.get(["latest", "samples", "settings", "org"])
  render()
}
async function refresh() {
  ui.busy = true
  render()
  try { await chrome.runtime.sendMessage({ type: "refresh" }) } catch (e) {}
  ui.busy = false
  await load()
}
async function saveSettings(patch) {
  const settings = { ...(data.settings || {}), ...patch }
  await chrome.storage.local.set({ settings })
  try { await chrome.runtime.sendMessage({ type: "settings" }) } catch (e) {}
}
chrome.storage.onChanged.addListener((_c, area) => { if (area === "local" && !ui.busy) load() })
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && ui.view !== "main") { e.preventDefault(); ui.view = "main"; render() }
})

// ---- render ----

function render() {
  const now = Date.now()
  app.classList.remove("compact", "tight")
  app.replaceChildren(...(ui.view === "activity" ? activityView(now) : mainView(now)))
}

function header() {
  const plan = data.org && planName(data.org.tier)
  return h("div", { class: "head" },
    h("div", { class: "brand" },
      s("svg", { width: 20, height: 20, viewBox: "0 0 20 20", "aria-hidden": "true" },
        s("circle", { cx: 10, cy: 10, r: 7, fill: "none", stroke: "var(--track)", "stroke-width": 3 }),
        s("circle", { cx: 10, cy: 10, r: 7, fill: "none", stroke: "var(--clay)", "stroke-width": 3, "stroke-linecap": "round",
          "stroke-dasharray": "28 44", transform: "rotate(-90 10 10)" })),
      h("span", { class: "title" }, "Claude usage"),
      plan && h("span", { class: "pill" }, plan)),
    h("button", { class: "icon-btn" + (ui.busy ? " spin" : ""), "aria-label": "Refresh", title: "Refresh", onclick: refresh },
      icon(ICON.refresh, 16)))
}

function mainView(now) {
  const { latest } = data
  const out = [header()]
  if (!latest || !latest.rows) {
    if (latest && latest.signedOut) out.push(signedOutCard())
    else out.push(h("div", { class: "card empty" },
      h("div", {}, latest && latest.error ? "claude.ai unreachable" : "Loading…"),
      latest && latest.error && h("a", { class: "btn", href: "https://claude.ai/settings/usage", target: "_blank" }, "Open usage page")))
    return out
  }
  if (latest.signedOut) out.push(signedOutCard())

  const warnAt = (data.settings && data.settings.warnAt) || 80
  const rows = latest.rows
  const week = pickWeek(rows)
  if (week) out.push(heroCard(week, now, warnAt))
  if (now - latest.ts > 20 * 60e3 || latest.error) {
    out.push(h("div", { class: "stale" }, `${latest.error ? "Offline · " : ""}Updated ${fmtAgo(latest.ts, now)}`))
  }
  // The 5-hour session sits in details unless it needs attention, to keep the popup short.
  const session = pickSession(rows)
  const sessionHot = session && status(session, now, warnAt).level > 0
  const others = [...pickModels(rows).map(r => limitRow(r, now, warnAt, week, "var(--sky)")),
    sessionHot && limitRow(session, now, warnAt, week, "var(--oat)")].filter(Boolean)
  if (others.length) out.push(h("section", { class: "card limits" }, others))
  // Several bars: smaller ring and tighter rows; with a warning among them, no hour bars either. Keeps it under 600px.
  const anyWarn = [week, ...pickModels(rows), session].some(r => r && status(r, now, warnAt).level > 0)
  app.classList.toggle("compact", others.length >= 2)
  app.classList.toggle("tight", others.length >= 2 && anyWarn)
  out.push(activityCard(week, now))
  out.push(h("button", { class: "more", "aria-expanded": String(ui.open), "aria-controls": "details",
    onclick: () => { ui.open = !ui.open; render() } }, ui.open ? "Hide details" : "Details", icon(ICON.chevronDown, 14)))
  if (ui.open) out.push(detailsCard(week, session, now, warnAt))
  return out
}

function signedOutCard() {
  return h("div", { class: "card empty" },
    h("div", {}, "Signed out of claude.ai"),
    h("a", { class: "btn", href: "https://claude.ai/login", target: "_blank" }, "Sign in"))
}

function heroCard(week, now, warnAt) {
  const st = status(week, now, warnAt)
  const R = 60, M = 72, C = 2 * Math.PI * R
  const ring = s("svg", { width: 144, height: 144, viewBox: "0 0 144 144", role: "img", "aria-label": `This week ${Math.round(week.pct)} percent used` },
    s("circle", { cx: M, cy: M, r: R, fill: "none", stroke: "var(--ring-track)", "stroke-width": 14 }),
    week.pct > 0 && s("circle", { cx: M, cy: M, r: R, fill: "none", stroke: LEVEL_COLOR[st.level], "stroke-width": 14,
      "stroke-linecap": "round", "stroke-dasharray": `${(Math.min(100, week.pct) / 100) * C} ${C}`, transform: `rotate(-90 ${M} ${M})` }))
  if (st.f.elapsed != null) {
    const a = st.f.elapsed * 2 * Math.PI - Math.PI / 2
    const pace = s("circle", { cx: (M + Math.cos(a) * R).toFixed(1), cy: (M + Math.sin(a) * R).toFixed(1), r: 4, fill: "var(--text)" })
    pace.append(s("title", {}, "Even pace"))
    ring.append(pace)
  }
  return h("section", { class: "card hero" },
    h("div", { class: "card-top" },
      h("span", { class: "card-title" }, "This week"),
      week.resetsAt && h("span", { class: "card-side resets" },
        h("span", {}, "Resets"), h("b", {}, fmtReset(week.resetsAt)), h("span", { class: "sep", "aria-hidden": "true" }, "·"), h("span", {}, `in ${fmtIn(week.resetsAt, now)}`))),
    h("div", { class: "hero-body" },
      h("div", { class: "ring" }, ring,
        h("div", { class: "ring-num" },
          h("div", { class: "big num" }, String(Math.round(week.pct)), h("small", {}, "%")),
          h("div", { class: "cap" }, "used")))),
    h("div", { class: `insight l${st.level}` }, h("span", { class: "lamp" }), h("span", {}, st.msg)))
}

const TICKS = 40
function limitRow(row, now, warnAt, week, dot) {
  const st = status(row, now, warnAt)
  const ownReset = row.resetsAt && (!week || Math.abs(row.resetsAt - (week.resetsAt || 0)) > 30 * 60e3)
  const when = row.periodMs < DAY ? `Resets in ${fmtIn(row.resetsAt, now)}` : `Resets ${fmtReset(row.resetsAt)}`
  const on = Math.round((Math.min(100, row.pct) / 100) * TICKS)
  const pace = st.f.elapsed != null ? Math.min(TICKS - 1, Math.floor(st.f.elapsed * TICKS)) : -1
  const ticks = Array.from({ length: TICKS }, (_, i) => h("i", { class: i === pace ? "pace" : i < on ? "on" : null }))
  return h("div", { class: `limit l${st.level}${st.close ? " close" : ""}` },
    h("div", { class: "limit-top" },
      h("div", { class: "limit-name" }, h("span", { class: "dot", style: `background:${dot}` }), row.label),
      h("div", { class: "limit-pct num" }, String(Math.round(row.pct)), h("small", {}, "%"))),
    h("div", { class: "ticks", role: "img", "aria-label": `${row.label} ${Math.round(row.pct)} percent used`,
      style: `--tick:${st.level ? BAR_COLOR[st.level] : dot}` }, ticks),
    h("div", { class: "limit-foot" },
      h("span", { class: `tag l${st.level}`, style: st.level ? null : `--sky:${dot}` }, st.msg),
      ownReset && h("span", {}, when)))
}

function activityCard(week, now) {
  const samples = data.samples || []
  const from = week && week.resetsAt ? week.resetsAt - WEEK : now - WEEK
  let prof = hourProfile(samples, from, now)
  if (!(prof.total > 0)) prof = hourProfile(samples, now - 30 * DAY, now)
  const ma = mostActive(prof.values)
  const max = Math.max(...prof.values, 1e-9)
  const inPeak = hr => ma && (((hr - ma.start + 24) % 24) < ma.end - ma.start)
  return h("button", { class: "card activity", "aria-label": "Open activity", onclick: () => { ui.view = "activity"; ui.day = -1; render() } },
    h("div", { class: "card-top" },
      h("span", { class: "card-title" }, "Activity"),
      h("span", { class: "side" },
        ma ? h("span", { class: "tag" }, `Peak ${ma.label}`) : h("span", { class: "card-side" }, "Collecting data"),
        h("span", { class: "go" }, icon(ICON.chevronRight, 14)))),
    h("div", { class: "spark", "aria-hidden": "true" },
      prof.values.map((v, hr) => h("div", { class: inPeak(hr) && v > 0 ? "hot" : null,
        style: `height:${Math.max(15, Math.round((v / max) * 100))}%` }))))
}

function detailsCard(week, session, now, warnAt) {
  const { latest, settings } = data
  const extra = latest.extra
  const f = week ? forecast(week, now) : null
  const notify = !settings || settings.notify !== false
  const warnInput = h("input", { type: "number", min: 50, max: 90, step: 5, value: warnAt, id: "warn-at", "aria-label": "Alert level in percent",
    onchange: e => { const v = Math.max(50, Math.min(90, Math.round(Number(e.target.value) || 80))); saveSettings({ warnAt: v }) } })
  const notifyBox = h("input", { type: "checkbox", class: "switch", id: "notify", checked: notify, onchange: e => saveSettings({ notify: e.target.checked }) })
  return h("section", { class: "card details", id: "details" },
    h("div", { class: "row" }, h("span", {}, "Usage credits"), h("span", {}, extra ? `${Math.round(extra.pct)}% used` : "Off")),
    session && h("div", { class: "row" }, h("span", {}, "5-hour limit"), h("span", {}, `${Math.round(session.pct)}% · resets in ${fmtIn(session.resetsAt, now)}`)),
    f && f.elapsed != null && h("div", { class: "row" }, h("span", {}, "Week elapsed"), h("span", {}, `${Math.round(f.elapsed * 100)}%`)),
    h("div", { class: "row" }, h("label", { for: "warn-at" }, "Alert at"), h("label", {}, warnInput, "%")),
    h("div", { class: "row" }, h("label", { for: "notify" }, "Notifications"), notifyBox),
    h("div", { class: "row" }, h("span", {}, "Updated"), h("span", {}, fmtAgo(latest.ts, now))),
    h("div", { class: "row" }, h("a", { href: "https://claude.ai/settings/usage", target: "_blank" }, "Open usage page ↗")))
}

// ---- activity view: the Rhythm wave ----

function activityView(now) {
  const samples = data.samples || []
  const week = data.latest && data.latest.rows ? pickWeek(data.latest.rows) : null
  const weekStart = week && week.resetsAt ? week.resetsAt - WEEK : startOfDay(now) - 6 * DAY
  const from = ui.range === "week" ? weekStart : now - 30 * DAY
  const prof = hourProfile(samples, from, now)
  const ma = mostActive(prof.values)
  const days = ui.range === "week" ? dayTotals(samples, weekStart, now) : []
  const heaviest = days.reduce((a, d, i) => (d.total > (a ? days[a.i].total : 0) ? { i } : a), null)
  const overlay = ui.day >= 0 && days[ui.day] ? hourProfile(samples, days[ui.day].date, days[ui.day].date + DAY).values : null
  const since = samples.length ? new Date(samples[0][0]) : null
  const short = t => DAY_NAMES[new Date(t).getDay()].slice(0, 3)

  const top = h("div", { class: "head" },
    h("button", { class: "back", "aria-label": "Back to usage", onclick: () => { ui.view = "main"; render() } },
      h("span", { class: "icon-btn" }, icon(ICON.back, 16)), "Activity"),
    h("div", { class: "seg", role: "group", "aria-label": "Period" },
      ["week", "month"].map(r => h("button", { "aria-pressed": String(ui.range === r), onclick: () => { ui.range = r; ui.day = -1; render() } },
        r === "week" ? "Week" : "30 days"))))

  const words = h("div", {},
    h("div", { class: "headline" }, "Peak hours"),
    h("div", { class: "headline-num num" }, ma ? ma.label : "Not enough data"),
    h("div", { class: "sub" }, ma
      ? [h("span", { class: "tag" }, `${Math.round(ma.share * 100)}% of usage`),
        h("span", { class: "tag" }, `${prof.days} day${prof.days === 1 ? "" : "s"}`),
        heaviest && h("span", { class: "tag" }, `Heaviest ${short(days[heaviest.i].date)}`)]
      : h("span", { class: "card-side" }, "Fills in after a few hours of use")))

  const out = [top, words, h("section", { class: "card chart" }, waveChart(prof.values, overlay, ma, now))]
  if (days.length) {
    const max = Math.max(...days.map(d => d.total), 1e-9)
    out.push(h("div", {},
      h("div", { class: "days-top" }, h("span", {}, "Compare a day"),
        ui.day >= 0 ? h("span", {}, h("b", {}, short(days[ui.day].date)), " vs average") : h("span", {}, "Average day")),
      h("div", { class: "days" }, days.map((d, i) => {
        const f = d.total / max, size = d.future || !d.total ? 8 : Math.round(8 + f * 14)
        return h("button", { class: "day", disabled: d.future, "aria-pressed": String(ui.day === i),
          "aria-label": `${DAY_NAMES[new Date(d.date).getDay()]}${d.future ? ", not yet" : ""}`,
          onclick: () => { ui.day = ui.day === i ? -1 : i; render() } },
          h("i", { style: `width:${size}px;height:${size}px;background:${d.future || !d.total ? "var(--track)" : heat(Math.max(0.3, f))}` }),
          DAY_NAMES[new Date(d.date).getDay()][0])
      }))))
  }
  if (since) out.push(h("div", { class: "note" }, `Tracked on this computer since ${since.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`))
  return out
}

// Shaded busiest window; split in two when it wraps past midnight.
function band(x, start, end, base) {
  const rect = (a, b) => s("rect", { x: x(a).toFixed(1), y: 12, width: Math.max(4, x(b) - x(a)).toFixed(1), height: base - 12, rx: 8, fill: "var(--clay)", "fill-opacity": 0.1 })
  const g = s("g", {})
  if (end <= 24) g.append(rect(start, Math.min(23, end)))
  else { g.append(rect(start, 23)); g.append(rect(0, end - 24)) }
  return g
}

function waveChart(values, overlay, ma, now) {
  const W = 324, base = 160, L = 8, Rt = W - 8
  const max = Math.max(...values, ...(overlay || []), 1e-9)
  const geo = { left: L, right: Rt, base, height: 130, max }
  const x = hr => L + (hr * (Rt - L)) / 23
  const line = wavePath(values, geo)
  const d = new Date(now)
  const nowH = d.getHours() + d.getMinutes() / 60
  const svg = s("svg", { width: W, height: 190, viewBox: `0 0 ${W} 190`, role: "img",
    "aria-label": ma ? `Average usage by hour of day, busiest ${ma.label}` : "Average usage by hour of day" },
    s("defs", {}, s("linearGradient", { id: "wv", x1: 0, y1: 0, x2: 0, y2: 1 },
      s("stop", { offset: 0, "stop-color": "var(--clay)", "stop-opacity": 0.75 }),
      s("stop", { offset: 1, "stop-color": "var(--clay)", "stop-opacity": 0.03 }))),
    ma && band(x, ma.start, ma.end, base),
    s("line", { x1: L, y1: base, x2: Rt, y2: base, stroke: "var(--track)" }),
    s("path", { d: `${line} L${x(23)},${base} L${x(0)},${base} Z`, fill: "url(#wv)" }),
    s("path", { d: line, fill: "none", stroke: "var(--wave)", "stroke-width": 2.5, "stroke-linecap": "round" }),
    overlay && s("path", { d: wavePath(overlay, geo), fill: "none", stroke: "var(--text)", "stroke-width": 1.8, "stroke-dasharray": "4 4", "stroke-linecap": "round" }),
    s("line", { x1: x(Math.min(23, nowH)).toFixed(1), y1: 16, x2: x(Math.min(23, nowH)).toFixed(1), y2: base, stroke: "var(--muted)", "stroke-dasharray": "2 3" }),
    s("text", { x: Math.min(Rt - 10, Math.max(L + 20, x(nowH))).toFixed(1), y: 11, "text-anchor": "middle", fill: "var(--muted)", "font-size": 10 }, "now"))
  ;[[0, "12a", "start"], [6, "6a", "middle"], [12, "12p", "middle"], [18, "6p", "middle"], [23, "11p", "end"]]
    .forEach(([hr, t, anchor]) => svg.append(s("text", { x: x(hr).toFixed(1), y: 180, "text-anchor": anchor, fill: "var(--muted)", "font-size": 11 }, t)))
  return svg
}

load()
refresh()
