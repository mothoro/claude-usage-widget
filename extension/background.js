// Checks claude.ai usage every 5 minutes with your normal signed-in Chrome session, keeps a small
// history on this computer, and draws the toolbar icon. Nothing is sent anywhere except the request to claude.ai.
import { drawIcon, iconState } from "./lib/icon.js"
import { HOUR, parseLimits, parseExtra, pickWeek, pickModels, pickSession, addSample, status } from "./lib/usage.js"

const API = "https://claude.ai/api/organizations"
const POLL_MINUTES = 5

function schedule() {
  chrome.alarms.create("poll", { periodInMinutes: POLL_MINUTES, delayInMinutes: 0.1 })
}
// Draw the icon from stored numbers right away; Chrome does not keep a drawn icon across restarts.
const redraw = () => updateIcon().catch(e => console.warn("icon", e))
chrome.runtime.onInstalled.addListener(() => { schedule(); redraw() })
chrome.runtime.onStartup.addListener(() => { schedule(); redraw() })
redraw()
// Also after the extension is turned off and on again, when neither event fires.
chrome.alarms.get("poll").then(a => { if (!a) schedule() })
chrome.alarms.onAlarm.addListener(a => { if (a.name === "poll") poll().catch(e => console.warn("poll", e)) })
chrome.runtime.onMessage.addListener((m, _sender, reply) => {
  if (m && m.type === "refresh") { poll().then(reply, () => reply(null)); return true }
  if (m && m.type === "settings") { updateIcon().then(reply, () => reply(null)); return true }
})

// {status, cf, json}; status 0 = no answer. cf = Cloudflare challenge, which is not a sign-out.
async function getJson(url) {
  try {
    const r = await fetch(url, { credentials: "include", headers: { Accept: "application/json" }, cache: "no-store",
      signal: AbortSignal.timeout(15000) })
    let json = null
    try { json = await r.json() } catch (e) {}
    return { status: r.status, cf: r.headers.has("cf-mitigated"), json }
  } catch (e) {
    return { status: 0, cf: false, json: null }
  }
}
const signedOut = r => (r.status === 401 || r.status === 403) && !r.cf

let running = null
function poll() {
  if (!running) running = check().finally(() => { running = null })
  return running
}

async function check() {
  const now = Date.now()
  const s = await chrome.storage.local.get(["org", "latest", "samples"])
  let org = s.org || null
  const latest = s.latest || null

  if (!org) {
    const r = await getJson(API)
    if (signedOut(r)) return save({ latest: { ...(latest || {}), signedOut: true, checkedAt: now } })
    const orgs = Array.isArray(r.json) ? r.json : []
    const o = orgs.find(x => (x.capabilities || []).includes("chat"))
    if (!o) return save({ latest: { ...(latest || {}), error: r.status || "offline", checkedAt: now } })
    org = { uuid: o.uuid, tier: o.rate_limit_tier || null }
    await chrome.storage.local.set({ org })
  }

  const r = await getJson(`${API}/${org.uuid}/usage`)
  if (signedOut(r)) {
    await chrome.storage.local.remove("org") // look the org up again after sign-in
    return save({ latest: { ...(latest || {}), signedOut: true, checkedAt: now } })
  }
  if (r.status === 404) await chrome.storage.local.remove("org")
  const rows = r.status === 200 ? parseLimits(r.json) : []
  if (!rows.length) return save({ latest: { ...(latest || {}), error: r.status || "offline", checkedAt: now } })

  const fresh = { rows, extra: parseExtra(r.json), ts: now, checkedAt: now, signedOut: false, error: null }
  const week = pickWeek(rows)
  const update = { latest: fresh }
  if (week) update.samples = addSample(s.samples, now, week.pct, week.resetsAt)
  return save(update)
}

async function save(update) {
  await chrome.storage.local.set(update)
  await updateIcon()
  return update.latest
}

// Toolbar icon: no number. The ring shows this week's percent (yellow or red when the week needs attention);
// a small dot appears when a model or the 5-hour session needs attention. Gray ring when signed out.
async function setIcon(state) {
  try {
    const imageData = {}
    for (const size of [16, 32, 48]) {
      const ctx = new OffscreenCanvas(size, size).getContext("2d")
      drawIcon(ctx, size, state)
      imageData[size] = ctx.getImageData(0, 0, size, size)
    }
    await chrome.action.setIcon({ imageData })
    await chrome.action.setBadgeText({ text: "" }) // clears the number older versions showed
  } catch (e) {
    console.warn("icon", e) // a drawing problem must not stop the alerts below
  }
}

async function updateIcon() {
  const { latest, settings, notified } = await chrome.storage.local.get(["latest", "settings", "notified"])
  const warnAt = (settings && settings.warnAt) || 80
  const notifyOn = !settings || settings.notify !== false
  const now = Date.now()
  const { state, checked } = iconState(latest, now, warnAt)
  await setIcon(state)
  if (!checked.length) return

  // One notification per bar per reset period, when its warning first turns on.
  // seen[key] = {at: reset time, level}. Same period = a reset within an hour of the stored one, in case
  // resets_at moves by seconds between checks. A second alert only when a bar goes from heads-up to nearly out.
  const seen = { ...(notified || {}) }
  let changed = false
  for (const { row, st } of checked) {
    if (st.level === 0 || !row.resetsAt) continue
    const prev = seen[row.key]
    const samePeriod = prev && typeof prev === "object" && Math.abs(prev.at - row.resetsAt) < HOUR
    if (samePeriod && prev.level >= st.level) continue
    seen[row.key] = { at: row.resetsAt, level: st.level }
    changed = true
    if (notifyOn) {
      chrome.notifications.create(`usage-${row.key}-${row.resetsAt}-${st.level}`, {
        type: "basic", iconUrl: "icons/128.png", title: `${row.label} · ${Math.round(row.pct)}% used`,
        message: st.msg, priority: 0,
      })
    }
  }
  if (changed) await chrome.storage.local.set({ notified: seen })
}

chrome.notifications.onClicked.addListener(id => {
  chrome.tabs.create({ url: "https://claude.ai/settings/usage" })
  chrome.notifications.clear(id)
})
