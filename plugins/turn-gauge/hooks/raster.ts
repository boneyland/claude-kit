// The band's icons and context bar as pixels, for terminals that show images
// (kitty, Ghostty). The desktop draws the same shapes from SVG; the terminal
// cannot, and the mod runtime has no canvas, so each shape is a distance
// function and a pixel's coverage is how far its centre lies inside the edge.

type Vec = readonly [number, number]
// Distance from a point to the shape's edge, negative inside, in view units.
type Shape = (x: number, y: number) => number
export type Layer = { shape: Shape; color: string; opacity?: number }

const len = (x: number, y: number) => Math.hypot(x, y)

/** A stroked circle. */
export const ring = (cx: number, cy: number, r: number, width: number): Shape => (x, y) =>
  Math.abs(len(x - cx, y - cy) - r) - width / 2

/** A stroked arc with round caps, clockwise from 12 o'clock over `fraction` of the turn. */
export const arc = (cx: number, cy: number, r: number, width: number, fraction: number): Shape => {
  const f = Math.min(1, Math.max(0, fraction))
  const end = f * 2 * Math.PI
  const cap = (a: number): Vec => [cx + r * Math.sin(a), cy - r * Math.cos(a)]
  const [x0, y0] = cap(0)
  const [x1, y1] = cap(end)
  return (x, y) => {
    if (f <= 0) return Infinity
    let a = Math.atan2(x - cx, -(y - cy))
    if (a < 0) a += 2 * Math.PI
    if (f >= 1 || a <= end) return Math.abs(len(x - cx, y - cy) - r) - width / 2
    return Math.min(len(x - x0, y - y0), len(x - x1, y - y1)) - width / 2
  }
}

const segmentDistance = (x: number, y: number, a: Vec, b: Vec) => {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l2 = dx * dx + dy * dy
  const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / l2))
  return len(x - a[0] - t * dx, y - a[1] - t * dy)
}

/** Stroked polylines with round caps and joins. */
export const strokes = (lines: Vec[][], width: number): Shape => {
  const segs: [Vec, Vec][] = lines.flatMap(l => l.slice(1).map((p, i) => [l[i]!, p] as [Vec, Vec]))
  return (x, y) => {
    let d = Infinity
    for (const [a, b] of segs) d = Math.min(d, segmentDistance(x, y, a, b))
    return d - width / 2
  }
}

/** A cubic Bézier as points along it, for `strokes`. */
export const cubic = (p0: Vec, p1: Vec, p2: Vec, p3: Vec, steps = 12): Vec[] =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps
    const u = 1 - t
    return [
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ] as Vec
  })

/** Points along a circle from angle `a0` to `a1` (radians, screen axes), for `strokes`. */
export const circleArc = (cx: number, cy: number, r: number, a0: number, a1: number, steps = 24): Vec[] =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / steps
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as Vec
  })

/** Joins cubics that each start where the last ended. */
export const path = (...curves: Vec[][]): Vec[] => curves.flatMap((c, i) => (i === 0 ? c : c.slice(1)))

/** A filled rectangle with rounded corners. */
export const roundRect = (x0: number, y0: number, w: number, h: number, r: number): Shape => {
  const cx = x0 + w / 2
  const cy = y0 + h / 2
  const hx = w / 2 - r
  const hy = h / 2 - r
  return (x, y) => {
    const qx = Math.abs(x - cx) - hx
    const qy = Math.abs(y - cy) - hy
    return len(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
  }
}

const rgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? [...h].map(c => c + c).join('') : h
  const n = parseInt(full, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/**
 * Paints the layers, in order, over a transparent `width` × `height` picture.
 * `view` is the drawing's own size in units, placed centred at `scale` pixels a unit.
 */
export const paint = (width: number, height: number, view: Vec, scale: number, layers: Layer[]): Uint8Array => {
  const out = new Uint8Array(width * height * 4)
  const ox = (width - view[0] * scale) / 2
  const oy = (height - view[1] * scale) / 2
  const colors = layers.map(l => rgb(l.color))
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const ux = (px + 0.5 - ox) / scale
      const uy = (py + 0.5 - oy) / scale
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      layers.forEach((l, i) => {
        const cover = Math.min(1, Math.max(0, 0.5 - l.shape(ux, uy) * scale)) * (l.opacity ?? 1)
        if (cover <= 0) return
        const [cr, cg, cb] = colors[i]!
        // Source over, premultiplied.
        r = cr * cover + r * (1 - cover)
        g = cg * cover + g * (1 - cover)
        b = cb * cover + b * (1 - cover)
        a = cover + a * (1 - cover)
      })
      const o = (py * width + px) * 4
      if (a > 0) {
        out[o] = Math.round(r / a)
        out[o + 1] = Math.round(g / a)
        out[o + 2] = Math.round(b / a)
        out[o + 3] = Math.round(a * 255)
      }
    }
  }
  return out
}

// --- the band's pictures, in the desktop icons' 24-unit view.

const ICON_VIEW: Vec = [24, 24]

const ringLayer = (color: string): Layer => ({ shape: ring(12, 12, 10, 2), color })

export const speedIcon = (color: string): Layer[] => [
  ringLayer(color),
  // The dial: the desktop's `M6.5 15a6 6 0 0 1 11 0`, over the top of a circle centred at (12, 12.6).
  { shape: strokes([circleArc(12, 12 + 0.6, 6, Math.atan2(2.4, -5.5), Math.atan2(2.4, 5.5) + 2 * Math.PI)], 1.8), color },
  { shape: strokes([[[12, 15], [15, 11]]], 1.8), color },
]

// The desktop draws "$" in a font; here it is a stroked S with its bar.
export const moneyIcon = (color: string): Layer[] => [
  ringLayer(color),
  {
    shape: strokes(
      [
        path(
          cubic([15, 8.8], [14.3, 7.9], [13.3, 7.5], [12, 7.5]),
          cubic([12, 7.5], [10.3, 7.5], [9.2, 8.4], [9.2, 9.7]),
          cubic([9.2, 9.7], [9.2, 12.7], [14.8, 11.3], [14.8, 14.3]),
          cubic([14.8, 14.3], [14.8, 15.6], [13.6, 16.5], [12, 16.5]),
          cubic([12, 16.5], [10.6, 16.5], [9.6, 16], [8.9, 15.1]),
        ),
        [[12, 5.8], [12, 7.5]],
        [[12, 16.5], [12, 18.2]],
      ],
      1.7,
    ),
    color,
  },
]

export const cacheIcon = (color: string): Layer[] => [
  ringLayer(color),
  {
    shape: strokes(
      [
        [[8.5, 6.5], [15.5, 6.5]],
        [[8.5, 17.5], [15.5, 17.5]],
        path(cubic([9.5, 6.5], [9.5, 9.5], [14.5, 10], [14.5, 12]), cubic([14.5, 12], [14.5, 14], [9.5, 14.5], [9.5, 17.5])),
        path(cubic([14.5, 6.5], [14.5, 9.5], [9.5, 10], [9.5, 12]), cubic([9.5, 12], [9.5, 14], [14.5, 14.5], [14.5, 17.5])),
      ],
      1.6,
    ),
    color,
  },
]

export const contextIcon = (percent: number, color: string, muted: string): Layer[] => [
  { shape: ring(12, 12, 10, 2), color: muted, opacity: 0.35 },
  { shape: arc(12, 12, 10, 2, percent / 100), color },
  { shape: strokes([[[8.5, 9], [15.5, 9]], [[8.5, 12], [15.5, 12]], [[8.5, 15], [13, 15]]], 1.6), color },
]

/** An icon filling the height of a `width` × `height` box, centred across it. */
export const iconPixels = (layers: Layer[], width: number, height: number): Uint8Array =>
  paint(width, height, ICON_VIEW, Math.min(width, height) / ICON_VIEW[1], layers)

/** The context bar across a `width` × `height` box: a rounded track, filled to `percent`. */
export const barPixels = (percent: number, color: string, muted: string, width: number, height: number): Uint8Array => {
  const h = Math.max(3, Math.round(height * 0.32))
  const y = (height - h) / 2
  const w = (Math.min(100, Math.max(0, percent)) / 100) * width
  const layers: Layer[] = [{ shape: roundRect(0, y, width, h, h / 2), color: muted, opacity: 0.3 }]
  if (w > 0) layers.push({ shape: roundRect(0, y, Math.max(w, h), h, h / 2), color })
  return paint(width, height, [width, height], 1, layers)
}
