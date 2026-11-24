import type { VectorArtwork } from './types'

export type Point = [number, number]

export interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface Paint {
  color: string
  code: string
  bounds: Bounds
}

export const ARTWORK_PREFIX = '__ART__'

const NAMED_COLORS: [string, number[]][] = [
  ['black', [0, 0, 0]],
  ['white', [255, 255, 255]],
  ['grey', [128, 128, 128]],
  ['silver', [192, 192, 192]],
  ['red', [220, 20, 30]],
  ['crimson', [165, 0, 68]],
  ['maroon', [110, 0, 0]],
  ['orange', [255, 128, 0]],
  ['yellow', [255, 230, 0]],
  ['gold', [215, 170, 0]],
  ['green', [0, 160, 60]],
  ['dark_green', [0, 80, 30]],
  ['lime', [140, 220, 40]],
  ['cyan', [0, 190, 230]],
  ['blue', [0, 80, 180]],
  ['navy', [0, 30, 90]],
  ['purple', [120, 40, 150]],
  ['pink', [255, 120, 180]],
  ['brown', [130, 70, 20]],
  ['beige', [240, 220, 180]]
]

export const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1])

export const rgb = (hex: string): number[] => [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16))
export const colorDistance = (a: number[], b: number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

export const format = (value: number): string => {
  const rounded = Math.round(value * 1000) / 1000
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

export const pointList = (points: Point[]): string => `[${points.map(([px, py]) => `[${format(px)},${format(py)}]`).join(',')}]`

export function signedArea(points: Point[]): number {
  let area = 0
  for (let index = 0; index < points.length; index++) {
    const [ax, ay] = points[index]
    const [bx, by] = points[(index + 1) % points.length]
    area += ax * by - bx * ay
  }
  return area / 2
}

export function dedupe(points: Point[]): Point[] {
  const result: Point[] = []
  for (const point of points) {
    if (!result.length || distance(result[result.length - 1], point) > 1e-6) result.push(point)
  }
  if (result.length > 2 && distance(result[0], result[result.length - 1]) < 1e-6) result.pop()
  return result
}

export function polygonCode(rings: Point[][]): string {
  if (rings.length === 1) return `polygon(${pointList(rings[0])});`
  const points: Point[] = []
  const paths = rings.map((ring) => {
    const indices = ring.map((_, index) => points.length + index)
    points.push(...ring)
    return `[${indices.join(',')}]`
  })
  return `polygon(points=${pointList(points)}, paths=[${paths.join(',')}]);`
}

export function boundsOf(points: Point[], margin: number): Bounds {
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const [px, py] of points) {
    bounds.minX = Math.min(bounds.minX, px - margin)
    bounds.minY = Math.min(bounds.minY, py - margin)
    bounds.maxX = Math.max(bounds.maxX, px + margin)
    bounds.maxY = Math.max(bounds.maxY, py + margin)
  }
  return bounds
}

function nameColors(colors: string[]): Map<string, string> {
  const names = new Map<string, string>()
  const used = new Map<string, number>()
  for (const color of colors) {
    const value = rgb(color)
    const [base] = NAMED_COLORS.reduce((best, entry) => (colorDistance(entry[1], value) < colorDistance(best[1], value) ? entry : best))
    const count = (used.get(base) ?? 0) + 1
    used.set(base, count)
    names.set(color, count === 1 ? base : `${base}_${count}`)
  }
  return names
}

export function artworkFromPaints(paints: Paint[], fileName: string, warnings: string[]): VectorArtwork {
  const bounds = paints.reduce(
    (total, paint) => ({
      minX: Math.min(total.minX, paint.bounds.minX),
      minY: Math.min(total.minY, paint.bounds.minY),
      maxX: Math.max(total.maxX, paint.bounds.maxX),
      maxY: Math.max(total.maxY, paint.bounds.maxY)
    }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  )
  const layers: { color: string; codes: string[] }[] = []
  for (const paint of paints) {
    const last = layers[layers.length - 1]
    if (last && last.color === paint.color) last.codes.push(paint.code)
    else layers.push({ color: paint.color, codes: [paint.code] })
  }
  const colors = [...new Set(layers.map((layer) => layer.color))]
  const names = nameColors(colors)
  const P = ARTWORK_PREFIX
  const lines: string[] = [
    `module ${P}_line(points, width) {`,
    `    for (i = [0 : len(points) - 2]) hull() {`,
    `        translate(points[i]) circle(d = width, $fn = 12);`,
    `        translate(points[i + 1]) circle(d = width, $fn = 12);`,
    `    }`,
    `}`,
    '',
    `module ${P}_placed() {`,
    `    mirror([0, 1, 0]) translate([${format(-bounds.minX)}, ${format(-bounds.maxY)}]) children();`,
    `}`,
    ''
  ]
  layers.forEach((layer, index) => {
    lines.push(`module ${P}_layer_${index}() {`, `    ${layer.codes.join('\n    ')}`, `}`, '')
  })
  layers.forEach((_, index) => {
    const next = index + 1 < layers.length ? `${P}_layer_${index + 1}(); ${P}_above_${index + 1}();` : ''
    lines.push(`module ${P}_above_${index}() { ${next} }`)
  })
  lines.push('')
  for (const color of colors) {
    const visible = layers
      .map((layer, index) => (layer.color === color ? `difference() { ${P}_layer_${index}(); ${P}_above_${index}(); }` : ''))
      .filter(Boolean)
    lines.push(`module ${P}_${names.get(color)}() {`, `    ${P}_placed() {`, ...visible.map((code) => `        ${code}`), `    }`, `}`, '')
  }
  lines.push(`module ${P}_outline() {`, `    ${P}_placed() {`, ...layers.map((_, index) => `        ${P}_layer_${index}();`), `    }`, `}`, '')
  return {
    fileName,
    library: lines.join('\n'),
    colors: colors.map((color) => ({ color, module: names.get(color)! })),
    width: bounds.maxX - bounds.minX,
    height: bounds.maxY - bounds.minY,
    warnings
  }
}
