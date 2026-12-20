// Toolbar icon with no number on it: a ring filled to this week's percent, plus a small dot when
// another limit (a model or the 5-hour session) needs attention. Gray empty ring when signed out.
export const ICON_COLORS = { 0: "#D97757", 1: "#E3B65B", 2: "#EF6F5E", track: "rgba(140,138,130,0.45)", off: "#8C8A82" }

// ctx: a 2D canvas context of size x size. pct: 0-100 or null (signed out / no data).
export function drawIcon(ctx, size, { pct = null, ringLevel = 0, dotLevel = 0 } = {}) {
  const m = size / 2, lw = size * 0.2, r = m - lw / 2 - size * 0.04
  ctx.clearRect(0, 0, size, size)
  ctx.lineWidth = lw
  ctx.lineCap = "round"
  ctx.strokeStyle = pct == null ? ICON_COLORS.off : ICON_COLORS.track
  ctx.beginPath(); ctx.arc(m, m, r, 0, 2 * Math.PI); ctx.stroke()
  if (pct != null && pct > 0) {
    const end = -Math.PI / 2 + (Math.min(100, Math.max(2, pct)) / 100) * 2 * Math.PI
    ctx.strokeStyle = ICON_COLORS[ringLevel] || ICON_COLORS[0]
    ctx.beginPath(); ctx.arc(m, m, r, -Math.PI / 2, end); ctx.stroke()
  }
  if (dotLevel > 0) {
    const d = size * 0.2
    ctx.fillStyle = ICON_COLORS[dotLevel]
    ctx.beginPath(); ctx.arc(size - d, d, d, 0, 2 * Math.PI); ctx.fill()
  }
}
