import type { Vector3 } from './types'

export type TrianglePoints = [Vector3, Vector3, Vector3]

export interface PaintedTriangle {
  points: TrianglePoints
  color: string
}

export interface PaintMatch {
  key: string
  color: string
}

export interface PaintIndex {
  size: number
  match(points: TrianglePoints): PaintMatch | null
  colorAt(points: TrianglePoints): string | null
}

const PLANE_TOLERANCE = 0.02
const INSIDE_TOLERANCE = 1e-3
const MAX_CELLS_PER_TRIANGLE = 512

export function centroid(points: TrianglePoints): Vector3 {
  return [
    (points[0][0] + points[1][0] + points[2][0]) / 3,
    (points[0][1] + points[1][1] + points[2][1]) / 3,
    (points[0][2] + points[1][2] + points[2][2]) / 3
  ]
}

export const paintKey = (points: TrianglePoints): string => centroid(points).map((value) => value.toFixed(3)).join(',')

const subtract = (a: Vector3, b: Vector3): Vector3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vector3, b: Vector3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vector3, b: Vector3): Vector3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

function unitNormal(points: TrianglePoints): Vector3 | null {
  const normal = cross(subtract(points[1], points[0]), subtract(points[2], points[0]))
  const length = Math.hypot(...normal)
  return length > 1e-12 ? [normal[0] / length, normal[1] / length, normal[2] / length] : null
}

interface Candidate {
  key: string
  points: TrianglePoints
  normal: Vector3
  color: string
}

function contains(candidate: Candidate, point: Vector3): boolean {
  const [a, b, c] = candidate.points
  if (Math.abs(dot(subtract(point, a), candidate.normal)) > PLANE_TOLERANCE) return false
  const v0 = subtract(c, a)
  const v1 = subtract(b, a)
  const v2 = subtract(point, a)
  const d00 = dot(v0, v0)
  const d01 = dot(v0, v1)
  const d02 = dot(v0, v2)
  const d11 = dot(v1, v1)
  const d12 = dot(v1, v2)
  const denominator = d00 * d11 - d01 * d01
  if (Math.abs(denominator) < 1e-18) return false
  const u = (d11 * d02 - d01 * d12) / denominator
  const v = (d00 * d12 - d01 * d02) / denominator
  return u >= -INSIDE_TOLERANCE && v >= -INSIDE_TOLERANCE && u + v <= 1 + INSIDE_TOLERANCE
}

export function createPaintIndex(paint: PaintedTriangle[]): PaintIndex {
  const exact = new Map<string, PaintMatch>()
  const candidates: Candidate[] = []
  let edgeTotal = 0
  for (const triangle of paint) {
    const key = paintKey(triangle.points)
    exact.set(key, { key, color: triangle.color })
    const normal = unitNormal(triangle.points)
    if (!normal) continue
    candidates.push({ key, points: triangle.points, normal, color: triangle.color })
    edgeTotal += Math.hypot(...subtract(triangle.points[1], triangle.points[0]))
  }
  const cellSize = Math.max(candidates.length ? (edgeTotal / candidates.length) * 2 : 1, 0.25)
  const cell = (value: number): number => Math.floor(value / cellSize)
  const grid = new Map<string, Candidate[]>()
  for (const candidate of candidates) {
    const low = [0, 1, 2].map((axis) => cell(Math.min(...candidate.points.map((point) => point[axis]))))
    const high = [0, 1, 2].map((axis) => cell(Math.max(...candidate.points.map((point) => point[axis]))))
    const cells = (high[0] - low[0] + 1) * (high[1] - low[1] + 1) * (high[2] - low[2] + 1)
    if (cells > MAX_CELLS_PER_TRIANGLE) continue
    for (let x = low[0]; x <= high[0]; x++) {
      for (let y = low[1]; y <= high[1]; y++) {
        for (let z = low[2]; z <= high[2]; z++) {
          const key = `${x},${y},${z}`
          const bucket = grid.get(key)
          if (bucket) bucket.push(candidate)
          else grid.set(key, [candidate])
        }
      }
    }
  }
  const match = (points: TrianglePoints): PaintMatch | null => {
    if (!paint.length) return null
    const direct = exact.get(paintKey(points))
    if (direct) return direct
    const normal = unitNormal(points)
    if (!normal) return null
    const center = centroid(points)
    const bucket = grid.get(`${cell(center[0])},${cell(center[1])},${cell(center[2])}`)
    const found = bucket?.find((candidate) => dot(candidate.normal, normal) > 0.5 && contains(candidate, center))
    return found ? { key: found.key, color: found.color } : null
  }
  return { size: paint.length, match, colorAt: (points) => match(points)?.color ?? null }
}

export const paintColors = (paint: PaintedTriangle[]): string[] => [...new Set(paint.map((triangle) => triangle.color))]

export interface PaintRule {
  color: string
  box?: { min: Vector3; max: Vector3 }
  sphere?: { center: Vector3; radius: number }
  facing?: { direction: Vector3; angle?: number }
  fill?: { from: Vector3; angle?: number }
}

export function parsePaintRules(text: string): PaintRule[] {
  const parsed = JSON.parse(text) as unknown
  const list = Array.isArray(parsed) ? parsed : (parsed as { rules?: unknown })?.rules
  if (!Array.isArray(list)) throw new Error('paint-rules.json must be a list of rules')
  return list.filter((rule): rule is PaintRule => Boolean(rule) && typeof (rule as PaintRule).color === 'string')
}

export function buildTriangleNeighbors(triangles: TrianglePoints[]): Int32Array {
  const ids = new Map<string, number>()
  const vertexId = (point: Vector3): number => {
    const key = `${point[0].toFixed(4)},${point[1].toFixed(4)},${point[2].toFixed(4)}`
    let id = ids.get(key)
    if (id === undefined) {
      id = ids.size
      ids.set(key, id)
    }
    return id
  }
  const corners = triangles.map((points) => points.map(vertexId))
  const vertexCount = ids.size
  const neighbors = new Int32Array(triangles.length * 3).fill(-1)
  const slots = new Uint8Array(triangles.length)
  const link = (from: number, to: number): void => {
    if (slots[from] < 3) neighbors[from * 3 + slots[from]++] = to
  }
  const open = new Map<number, number>()
  corners.forEach((ids, triangle) => {
    for (let corner = 0; corner < 3; corner++) {
      const a = ids[corner]
      const b = ids[(corner + 1) % 3]
      const edge = a < b ? a * vertexCount + b : b * vertexCount + a
      const other = open.get(edge)
      if (other === undefined) open.set(edge, triangle)
      else {
        link(triangle, other)
        link(other, triangle)
        open.delete(edge)
      }
    }
  })
  return neighbors
}

const normalize = (vector: Vector3): Vector3 => {
  const length = Math.hypot(...vector) || 1
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

function closestTriangle(triangles: TrianglePoints[], point: Vector3): number {
  let best = -1
  let bestDistance = Infinity
  triangles.forEach((points, index) => {
    const center = centroid(points)
    const distance = (center[0] - point[0]) ** 2 + (center[1] - point[1]) ** 2 + (center[2] - point[2]) ** 2
    if (distance < bestDistance) {
      best = index
      bestDistance = distance
    }
  })
  return best
}

function floodFill(triangles: TrianglePoints[], normals: (Vector3 | null)[], neighbors: Int32Array, start: number, angle: number): Set<number> {
  const limit = Math.cos((angle * Math.PI) / 180)
  const reached = new Set<number>([start])
  const queue = [start]
  while (queue.length) {
    const triangle = queue.pop()!
    const own = normals[triangle]
    for (let slot = 0; slot < 3; slot++) {
      const neighbor = neighbors[triangle * 3 + slot]
      if (neighbor < 0 || reached.has(neighbor)) continue
      const other = normals[neighbor]
      if (own && other && dot(own, other) < limit) continue
      reached.add(neighbor)
      queue.push(neighbor)
    }
  }
  return reached
}

export function applyPaintRules(triangles: TrianglePoints[], rules: PaintRule[]): (string | null)[] {
  const colors: (string | null)[] = new Array(triangles.length).fill(null)
  if (!rules.length || !triangles.length) return colors
  const centers = triangles.map(centroid)
  const normals = triangles.map(unitNormal)
  let neighbors: Int32Array | null = null
  for (const rule of rules) {
    let filled: Set<number> | null = null
    if (rule.fill) {
      neighbors ??= buildTriangleNeighbors(triangles)
      const start = closestTriangle(triangles, rule.fill.from)
      if (start < 0) continue
      filled = floodFill(triangles, normals, neighbors, start, rule.fill.angle ?? 30)
    }
    const facing = rule.facing ? { direction: normalize(rule.facing.direction), limit: Math.cos(((rule.facing.angle ?? 45) * Math.PI) / 180) } : null
    centers.forEach((center, index) => {
      if (filled && !filled.has(index)) return
      if (rule.box && [0, 1, 2].some((axis) => center[axis] < Math.min(rule.box!.min[axis], rule.box!.max[axis]) || center[axis] > Math.max(rule.box!.min[axis], rule.box!.max[axis]))) return
      if (rule.sphere && Math.hypot(center[0] - rule.sphere.center[0], center[1] - rule.sphere.center[1], center[2] - rule.sphere.center[2]) > rule.sphere.radius) return
      if (facing && (!normals[index] || dot(normals[index]!, facing.direction) < facing.limit)) return
      colors[index] = rule.color
    })
  }
  return colors
}

export function paintTriangleColors(triangles: TrianglePoints[], rules: PaintRule[], manual: PaintIndex | null): (string | null)[] {
  const colors = applyPaintRules(triangles, rules)
  if (manual?.size) triangles.forEach((points, index) => {
    const color = manual.colorAt(points)
    if (color !== null) colors[index] = color
  })
  return colors
}
