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
  warn: ["M12 3 2 21h20L12 3z", "M12 10v5", "M12 18h.01"],
}
const LEVEL_COLOR = ["var(--clay)", "var(--warn)", "var(--bad)"]
const BAR_COLOR = ["var(--sky)", "var(--warn)", "var(--bad)"]
const HEAT = ["#3D3D3A", "#6B3A2B", "#A85A40", "#D97757", "#EE9677"]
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
        s("circle", { cx: 10, cy: 10, r: 7, fill: "none", stroke: "#3D3D3A", "stroke-width": 3 }),
        s("circle", { cx: 10, cy: 10, r: 7, fill: "none", stroke: "#D97757", "stroke-width": 3, "stroke-linecap": "round",
          "stroke-dasharray": "28 44", transform: "rotate(-90 10 10)" })),
      h("span", { class: "title" }, "Claude usage"),
      plan && h("span", { class: "pill" }, plan)),
    h("button", { class: "icon-btn" + (ui.busy ? " spin" : ""), "aria-label": "Refresh usage", title: "Refresh", onclick: refresh },
      icon(ICON.refresh, 18)))
}

function mainView(now) {
  const { latest } = data
  const out = [header()]
  if (!latest || !latest.rows) {
    if (latest && latest.signedOut) out.push(signedOutCard())
    else out.push(h("div", { class: "card empty" },
      h("div", {}, latest && latest.error ? "Can't reach claude.ai right now." : "Checking claude.ai…"),
      latest && latest.error && h("a", { href: "https://claude.ai/settings/usage", target: "_blank" }, "Open the usage page")))
    return out
  }
  if (latest.signedOut) out.push(signedOutCard())

  const warnAt = (data.settings && data.settings.warnAt) || 80
  const rows = latest.rows
  const week = pickWeek(rows)
  if (week) out.push(heroCard(week, now, warnAt))
  if (now - latest.ts > 20 * 60e3 || latest.error) {
    out.push(h("div", { class: "stale" }, `${latest.error ? "Can't reach claude.ai · " : ""}Last updated ${fmtAgo(latest.ts, now)}`))
  }
  // The 5-hour session sits in details unless it needs attention, to keep the popup short.
  const session = pickSession(rows)
  const sessionHot = session && status(session, now, warnAt).level > 0
  const others = [...pickModels(rows).map(r => limitRow(r, now, warnAt, week, "var(--sky)")),
    sessionHot && limitRow(session, now, warnAt, week, "var(--oat)")].filter(Boolean)
  if (others.length) out.push(h("section", { class: "card limits" }, others))
  // Several bars: smaller ring and tighter rows; with a warning among them, no sparkline either. Keeps it under 600px.
  const anyWarn = [week, ...pickModels(rows), session].some(r => r && status(r, now, warnAt).level > 0)
  app.classList.toggle("compact", others.length >= 2)
  app.classList.toggle("tight", others.length >= 2 && anyWarn)
  out.push(activityCard(week, now))
  out.push(h("button", { class: "more", "aria-expanded": String(ui.open), "aria-controls": "details",
    onclick: () => { ui.open = !ui.open; render() } }, ui.open ? "Fewer details" : "More details", icon(ICON.chevronDown, 14)))
  if (ui.open) out.push(detailsCard(week, session, now, warnAt))
  return out
}

function signedOutCard() {
  return h("div", { class: "card empty" },
    h("div", {}, "Sign in to claude.ai in this Chrome to see your usage."),
    h("a", { class: "btn", href: "https://claude.ai/login", target: "_blank" }, "Sign in"))
}

function heroCard(week, now, warnAt) {
  const st = status(week, now, warnAt)
  const R = 57, M = 70, C = 2 * Math.PI * R
  const ring = s("svg", { width: 140, height: 140, viewBox: "0 0 140 140", role: "img", "aria-label": `This week ${Math.round(week.pct)} percent used` },
    s("circle", { cx: M, cy: M, r: R, fill: "none", stroke: "#3D3D3A", "stroke-width": 12 }),
    week.pct > 0 && s("circle", { cx: M, cy: M, r: R, fill: "none", stroke: LEVEL_COLOR[st.level], "stroke-width": 12,
      "stroke-linecap": "round", "stroke-dasharray": `${(week.pct / 100) * C} ${C}`, transform: `rotate(-90 ${M} ${M})` }))
  if (st.f.elapsed != null) {
    const a = st.f.elapsed * 2 * Math.PI - Math.PI / 2
    const pace = s("circle", { cx: (M + Math.cos(a) * R).toFixed(1), cy: (M + Math.sin(a) * R).toFixed(1), r: 4, fill: "#FAF9F5" })
    pace.append(s("title", {}, "Where an even pace would be"))
    ring.append(pace)
  }
  return h("section", { class: "card hero" },
    h("div", { class: "ring" }, ring,
      h("div", { class: "ring-num" },
        h("div", { class: "big" }, String(Math.round(week.pct)), h("small", {}, "%")),
        h("div", { class: "cap" }, "This week"))),
    week.resetsAt && h("div", { class: "resets" }, "Resets ", h("b", {}, fmtReset(week.resetsAt)), ` · in ${fmtIn(week.resetsAt, now)}`),
    h("div", { class: `chip l${st.level}` }, st.msg))
}

function limitRow(row, now, warnAt, week, dot) {
  const st = status(row, now, warnAt)
  const ownReset = row.resetsAt && (!week || Math.abs(row.resetsAt - (week.resetsAt || 0)) > 30 * 60e3)
  const when = row.periodMs < DAY ? `resets in ${fmtIn(row.resetsAt, now)}` : `resets ${fmtReset(row.resetsAt)}`
  const msg = st.level === 0 && ownReset ? `${st.msg} · ${when}` : st.msg
  return h("div", { class: `limit l${st.level}${/^Cutting/.test(st.msg) ? " close" : ""}` },
    h("div", { class: "limit-top" },
      h("div", { class: "limit-name" }, h("span", { class: "dot", style: `background:${dot}` }), row.label),
      h("div", { class: "limit-pct" }, `${Math.round(row.pct)}%`)),
    h("div", { class: "bar", role: "img", "aria-label": `${row.label} ${Math.round(row.pct)} percent used` },
      h("div", { class: "bar-fill", style: `width:${row.pct}%;background:${st.level ? BAR_COLOR[st.level] : dot}` }),
      st.f.elapsed != null && h("div", { class: "bar-pace", style: `left:calc(${(st.f.elapsed * 100).toFixed(1)}% - 1px)`, title: "Where an even pace would be" })),
    h("div", { class: `limit-msg l${st.level}` }, st.level > 0 && icon(ICON.warn, 14), msg))
}

function activityCard(week, now) {
  const samples = data.samples || []
  const from = week && week.resetsAt ? week.resetsAt - WEEK : now - WEEK
  let prof = hourProfile(samples, from, now)
  if (!(prof.total > 0)) prof = hourProfile(samples, now - 30 * DAY, now)
  const ma = mostActive(prof.values)
  const max = Math.max(...prof.values, 1e-9)
  return h("button", { class: "card activity", "aria-label": "Open activity", onclick: () => { ui.view = "activity"; ui.day = -1; render() } },
    h("div", { class: "activity-body" },
      h("div", { class: "activity-top" }, "Activity", h("span", {}, ma ? `Most active ${ma.label}` : "Learning your rhythm")),
      h("div", { class: "spark", "aria-hidden": "true" },
        prof.values.map(v => h("div", { style: `height:${Math.max(3, Math.round((v / max) * 26))}px;background:${heat(v / max)}` })))),
    icon(ICON.chevronRight, 16))
}

function detailsCard(week, session, now, warnAt) {
  const { latest, settings } = data
  const extra = latest.extra
  const f = week ? forecast(week, now) : null
  const notify = !settings || settings.notify !== false
  const warnInput = h("input", { type: "number", min: 50, max: 90, step: 5, value: warnAt, id: "warn-at", "aria-label": "Warning level in percent",
    onchange: e => { const v = Math.max(50, Math.min(90, Math.round(Number(e.target.value) || 80))); saveSettings({ warnAt: v }) } })
  const notifyBox = h("input", { type: "checkbox", id: "notify", checked: notify, onchange: e => saveSettings({ notify: e.target.checked }) })
  return h("section", { class: "card details", id: "details" },
    h("div", { class: "row" }, h("span", {}, "Usage credits"), h("span", {}, extra ? `${Math.round(extra.pct)}% used` : "Off")),
    h("div", { class: "row" }, h("span", {}, "5-hour limit"), h("span", {}, session ? `${Math.round(session.pct)}% · resets in ${fmtIn(session.resetsAt, now)}` : "None right now")),
    f && f.elapsed != null && h("div", { class: "row" }, h("span", {}, "Week gone"), h("span", {}, `${Math.round(f.elapsed * 100)}%`)),
    h("div", { class: "row" }, h("label", { for: "warn-at" }, "Warn me at"), h("label", {}, warnInput, "%")),
    h("div", { class: "row" }, h("label", { for: "notify" }, "Desktop alerts"), notifyBox),
    h("div", { class: "row" }, h("span", {}, "Updated"), h("span", {}, fmtAgo(latest.ts, now))),
    h("div", { class: "row" }, h("a", { href: "https://claude.ai/settings/usage", target: "_blank" }, "Open claude.ai usage page")))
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

  const top = h("div", { class: "head" },
    h("button", { class: "back", onclick: () => { ui.view = "main"; render() } }, icon(ICON.back, 16), "Usage"),
    h("div", { class: "seg", role: "group", "aria-label": "Period" },
      ["week", "month"].map(r => h("button", { "aria-pressed": String(ui.range === r), onclick: () => { ui.range = r; ui.day = -1; render() } },
        r === "week" ? "This week" : "30 days"))))

  const words = h("div", {},
    h("div", { class: "headline" }, ...(ma ? ["You're most active ", h("em", {}, ma.label), "."] : ["Your rhythm shows up here soon."])),
    h("div", { class: "sub" }, ma
      ? `About ${Math.round(ma.share * 100)}% of your usage lands in these hours. Based on ${prof.days} day${prof.days === 1 ? "" : "s"}${heaviest ? `, heaviest on ${DAY_NAMES[new Date(days[heaviest.i].date).getDay()]}` : ""}.`
      : "It fills in after a few hours of use, while Chrome is open."))

  const out = [top, words, h("section", { class: "card chart" }, waveChart(prof.values, overlay, ma, now))]
  if (days.length) {
    const max = Math.max(...days.map(d => d.total), 1e-9)
    out.push(h("div", {},
      h("div", { class: "days-top" }, h("span", {}, "Tap a day to compare"),
        h("span", {}, ui.day >= 0 ? `${DAY_NAMES[new Date(days[ui.day].date).getDay()]} vs your average` : "Showing your average day")),
      h("div", { class: "days" }, days.map((d, i) => {
        const f = d.total / max, size = d.future || !d.total ? 8 : Math.round(8 + f * 14)
        return h("button", { class: "day", disabled: d.future, "aria-pressed": String(ui.day === i),
          "aria-label": `${DAY_NAMES[new Date(d.date).getDay()]}${d.future ? ", not yet" : ""}`,
          onclick: () => { ui.day = ui.day === i ? -1 : i; render() } },
          h("i", { style: `width:${size}px;height:${size}px;background:${d.future || !d.total ? "#3D3D3A" : heat(Math.max(0.3, f))}` }),
          DAY_NAMES[new Date(d.date).getDay()][0])
      }))))
  }
  if (since) out.push(h("div", { class: "note" }, `Tracking on this computer since ${since.toLocaleDateString(undefined, { month: "short", day: "numeric" })}.`))
  return out
}

// Shaded busiest window; split in two when it wraps past midnight.
function band(x, start, end, base) {
  const rect = (a, b) => s("rect", { x: x(a).toFixed(1), y: 12, width: Math.max(4, x(b) - x(a)).toFixed(1), height: base - 12, rx: 8, fill: "#D97757", "fill-opacity": 0.1 })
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
      s("stop", { offset: 0, "stop-color": "#D97757", "stop-opacity": 0.75 }),
      s("stop", { offset: 1, "stop-color": "#D97757", "stop-opacity": 0.03 }))),
    ma && band(x, ma.start, ma.end, base),
    s("line", { x1: L, y1: base, x2: Rt, y2: base, stroke: "#3D3D3A" }),
    s("path", { d: `${line} L${x(23)},${base} L${x(0)},${base} Z`, fill: "url(#wv)" }),
    s("path", { d: line, fill: "none", stroke: "#EE9677", "stroke-width": 2.5, "stroke-linecap": "round" }),
    overlay && s("path", { d: wavePath(overlay, geo), fill: "none", stroke: "#FAF9F5", "stroke-width": 1.8, "stroke-dasharray": "4 4", "stroke-linecap": "round" }),
    s("line", { x1: x(Math.min(23, nowH)).toFixed(1), y1: 16, x2: x(Math.min(23, nowH)).toFixed(1), y2: base, stroke: "#9C9A92", "stroke-dasharray": "2 3" }),
    s("text", { x: Math.min(Rt - 10, Math.max(L + 20, x(nowH))).toFixed(1), y: 11, "text-anchor": "middle", fill: "#9C9A92", "font-size": 10 }, "now"))
  ;[[0, "12a", "start"], [6, "6a", "middle"], [12, "12p", "middle"], [18, "6p", "middle"], [23, "11p", "end"]]
    .forEach(([hr, t, anchor]) => svg.append(s("text", { x: x(hr).toFixed(1), y: 180, "text-anchor": anchor, fill: "#9C9A92", "font-size": 11 }, t)))
  return svg
}

load()
refresh()
