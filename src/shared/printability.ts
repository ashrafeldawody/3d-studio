import type { TrianglePoints } from './paint'
import type { PrintCheck, PrintIssue, Vector3 } from './types'

export interface PrintabilityOptions {
  nozzleMm?: number
  wallSamples?: number
}

export const PRINT_LIMITS = {
  nozzleMm: 0.4,
  wallLines: 2,
  overhangNoteMm2: 5,
  overhangWarningMm2: 25,
  shortOverhangReachMm: 5,
  bridgeReachMm: 10,
  bridgeHeldShare: 0.6,
  bedContactMm2: 60,
  bedContactShare: 0.03,
  bedContactAboveHeightMm: 20,
  heightToBaseRatio: 6
} as const

const BED_GAP_MM = 0.05
const BED_FACE_NORMAL_Z = -0.99
const OVERHANG_NORMAL_Z = -(Math.SQRT1_2 + 0.005)
const OVERHANG_CLEARANCE_MM = 0.3
const NEAR_HIT_MM = 0.02
const SAME_HIT_MM = 1e-6
const TOUCH_GAP_MM = 0.05
const FACING_EACH_OTHER = -0.9
const OPPOSITE_WALL = 0.87
const WALL_SAMPLES = 1500
const WALL_PERCENTILE = 0.02
const WELD_STEPS_PER_MM = 10000
const MAX_CELLS_PER_AXIS = 192
const CELLS_PER_TRIANGLE = 2
const MAX_ENTRIES_PER_TRIANGLE = 16
const MAX_SHELLS_CHECKED = 4000
const EDGE_SLACK = 1e-7
const HELD_DROP_MM = 0.01
const SLIVER_WIDTH_MM = 0.05
const FACES_THE_OVERHANG = 0.1
const SLIVERS_LOOKED_PAST = 64

interface Surface {
  count: number
  points: Float64Array
  normals: Float64Array
  areas: Float64Array
  centers: Float64Array
  min: Vector3
  max: Vector3
}

function readSurface(triangles: TrianglePoints[]): Surface {
  const count = triangles.length
  const points = new Float64Array(count * 9)
  const normals = new Float64Array(count * 3)
  const areas = new Float64Array(count)
  const centers = new Float64Array(count * 3)
  const min: Vector3 = [Infinity, Infinity, Infinity]
  const max: Vector3 = [-Infinity, -Infinity, -Infinity]
  for (let triangle = 0; triangle < count; triangle++) {
    const corners = triangles[triangle]
    const base = triangle * 9
    for (let corner = 0; corner < 3; corner++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = corners[corner][axis]
        points[base + corner * 3 + axis] = value
        if (value < min[axis]) min[axis] = value
        if (value > max[axis]) max[axis] = value
      }
    }
    const ux = points[base + 3] - points[base]
    const uy = points[base + 4] - points[base + 1]
    const uz = points[base + 5] - points[base + 2]
    const wx = points[base + 6] - points[base]
    const wy = points[base + 7] - points[base + 1]
    const wz = points[base + 8] - points[base + 2]
    const nx = uy * wz - uz * wy
    const ny = uz * wx - ux * wz
    const nz = ux * wy - uy * wx
    const length = Math.hypot(nx, ny, nz)
    areas[triangle] = length / 2
    if (length > 1e-12) {
      normals[triangle * 3] = nx / length
      normals[triangle * 3 + 1] = ny / length
      normals[triangle * 3 + 2] = nz / length
    }
    for (let axis = 0; axis < 3; axis++) {
      centers[triangle * 3 + axis] = (points[base + axis] + points[base + 3 + axis] + points[base + 6 + axis]) / 3
    }
  }
  return { count, points, normals, areas, centers, min, max }
}

const centerOf = (surface: Surface, triangle: number): Vector3 => [
  surface.centers[triangle * 3],
  surface.centers[triangle * 3 + 1],
  surface.centers[triangle * 3 + 2]
]

interface Welded {
  vertexOf: Int32Array
  vertexCount: number
}

function weldCorners(points: Float64Array): Welded {
  const corners = points.length / 3
  const vertexOf = new Int32Array(corners)
  let capacity = 16
  while (capacity < corners * 2) capacity *= 2
  const slots = new Int32Array(capacity).fill(-1)
  const keys = new Int32Array(corners * 3)
  let vertexCount = 0
  for (let corner = 0; corner < corners; corner++) {
    const x = Math.round(points[corner * 3] * WELD_STEPS_PER_MM) | 0
    const y = Math.round(points[corner * 3 + 1] * WELD_STEPS_PER_MM) | 0
    const z = Math.round(points[corner * 3 + 2] * WELD_STEPS_PER_MM) | 0
    let slot = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (capacity - 1)
    while (true) {
      const known = slots[slot]
      if (known === -1) {
        slots[slot] = vertexCount
        keys[vertexCount * 3] = x
        keys[vertexCount * 3 + 1] = y
        keys[vertexCount * 3 + 2] = z
        vertexOf[corner] = vertexCount++
        break
      }
      if (keys[known * 3] === x && keys[known * 3 + 1] === y && keys[known * 3 + 2] === z) {
        vertexOf[corner] = known
        break
      }
      slot = (slot + 1) & (capacity - 1)
    }
  }
  return { vertexOf, vertexCount }
}

interface Groups {
  find(index: number): number
  join(a: number, b: number): void
}

function createGroups(size: number): Groups {
  const parent = new Int32Array(size)
  for (let index = 0; index < size; index++) parent[index] = index
  const find = (index: number): number => {
    let current = index
    while (parent[current] !== current) {
      parent[current] = parent[parent[current]]
      current = parent[current]
    }
    return current
  }
  return {
    find,
    join: (a, b) => {
      parent[find(a)] = find(b)
    }
  }
}

function groupByTouchingCorners(welded: Welded, triangles: Iterable<number>): Groups {
  const groups = createGroups(welded.vertexCount)
  for (const triangle of triangles) {
    groups.join(welded.vertexOf[triangle * 3 + 1], welded.vertexOf[triangle * 3])
    groups.join(welded.vertexOf[triangle * 3 + 2], welded.vertexOf[triangle * 3])
  }
  return groups
}

interface GridLayout {
  origin: Vector3
  cells: Vector3
  cellSize: Vector3
}

interface Grid extends GridLayout {
  starts: Int32Array
  items: Int32Array
}

function gridLayout(surface: Surface, coarseness: number): GridLayout {
  const extent = surface.max.map((value, axis) => value - surface.min[axis])
  const longest = Math.max(...extent, 1e-6)
  const padded = extent.map((value) => Math.max(value, longest / 100))
  const ideal = Math.cbrt((padded[0] * padded[1] * padded[2]) / (surface.count * CELLS_PER_TRIANGLE)) * coarseness
  const cells = extent.map((value) => Math.min(MAX_CELLS_PER_AXIS, Math.max(1, Math.ceil(value / ideal)))) as Vector3
  const cellSize = extent.map((value, axis) => Math.max(value / cells[axis], 1e-9)) as Vector3
  return { origin: surface.min, cells, cellSize }
}

const cellAlong = (layout: GridLayout, axis: number, value: number): number =>
  Math.min(layout.cells[axis] - 1, Math.max(0, Math.floor((value - layout.origin[axis]) / layout.cellSize[axis])))

function cellRangeOf(surface: Surface, layout: GridLayout, triangle: number, range: Int32Array): void {
  const base = triangle * 9
  for (let axis = 0; axis < 3; axis++) {
    const a = surface.points[base + axis]
    const b = surface.points[base + 3 + axis]
    const c = surface.points[base + 6 + axis]
    range[axis] = cellAlong(layout, axis, Math.min(a, b, c) - TOUCH_GAP_MM)
    range[axis + 3] = cellAlong(layout, axis, Math.max(a, b, c) + TOUCH_GAP_MM)
  }
}

function fillGrid(surface: Surface, layout: GridLayout, entryBudget: number): Grid | null {
  const [, cellsY, cellsZ] = layout.cells
  const cellCount = layout.cells[0] * cellsY * cellsZ
  const starts = new Int32Array(cellCount + 1)
  const range = new Int32Array(6)
  let entries = 0
  for (let triangle = 0; triangle < surface.count; triangle++) {
    cellRangeOf(surface, layout, triangle, range)
    entries += (range[3] - range[0] + 1) * (range[4] - range[1] + 1) * (range[5] - range[2] + 1)
    if (entries > entryBudget && cellCount > 1) return null
    for (let x = range[0]; x <= range[3]; x++) {
      for (let y = range[1]; y <= range[4]; y++) {
        for (let z = range[2]; z <= range[5]; z++) starts[(x * cellsY + y) * cellsZ + z + 1]++
      }
    }
  }
  for (let cell = 0; cell < cellCount; cell++) starts[cell + 1] += starts[cell]
  const next = starts.slice(0, cellCount)
  const items = new Int32Array(entries)
  for (let triangle = 0; triangle < surface.count; triangle++) {
    cellRangeOf(surface, layout, triangle, range)
    for (let x = range[0]; x <= range[3]; x++) {
      for (let y = range[1]; y <= range[4]; y++) {
        for (let z = range[2]; z <= range[5]; z++) items[next[(x * cellsY + y) * cellsZ + z]++] = triangle
      }
    }
  }
  return { ...layout, starts, items }
}

function buildGrid(surface: Surface): Grid {
  const entryBudget = Math.max(surface.count * MAX_ENTRIES_PER_TRIANGLE, 4096)
  for (let coarseness = 1; ; coarseness *= 1.6) {
    const grid = fillGrid(surface, gridLayout(surface, coarseness), entryBudget)
    if (grid) return grid
  }
}

const cellAt = (grid: Grid, point: Vector3): number =>
  (cellAlong(grid, 0, point[0]) * grid.cells[1] + cellAlong(grid, 1, point[1])) * grid.cells[2] + cellAlong(grid, 2, point[2])

function holdsPoint(surface: Surface, triangle: number, point: Vector3): boolean {
  const base = triangle * 9
  const points = surface.points
  const ax = points[base]
  const ay = points[base + 1]
  const az = points[base + 2]
  const ux = points[base + 6] - ax
  const uy = points[base + 7] - ay
  const uz = points[base + 8] - az
  const wx = points[base + 3] - ax
  const wy = points[base + 4] - ay
  const wz = points[base + 5] - az
  const px = point[0] - ax
  const py = point[1] - ay
  const pz = point[2] - az
  const uu = ux * ux + uy * uy + uz * uz
  const uw = ux * wx + uy * wy + uz * wz
  const up = ux * px + uy * py + uz * pz
  const ww = wx * wx + wy * wy + wz * wz
  const wp = wx * px + wy * py + wz * pz
  const scale = uu * ww - uw * uw
  if (Math.abs(scale) < 1e-18) return false
  const alongU = (ww * up - uw * wp) / scale
  const alongW = (uu * wp - uw * up) / scale
  return alongU >= -EDGE_SLACK && alongW >= -EDGE_SLACK && alongU + alongW <= 1 + EDGE_SLACK
}

function distanceFromPlane(surface: Surface, triangle: number, point: Vector3): number {
  const base = triangle * 9
  const normal = triangle * 3
  return (
    (point[0] - surface.points[base]) * surface.normals[normal] +
    (point[1] - surface.points[base + 1]) * surface.normals[normal + 1] +
    (point[2] - surface.points[base + 2]) * surface.normals[normal + 2]
  )
}

const normalsDot = (surface: Surface, a: number, b: number): number =>
  surface.normals[a * 3] * surface.normals[b * 3] +
  surface.normals[a * 3 + 1] * surface.normals[b * 3 + 1] +
  surface.normals[a * 3 + 2] * surface.normals[b * 3 + 2]

function restsAgainstAnotherFace(surface: Surface, grid: Grid, triangle: number, point: Vector3): boolean {
  const cell = cellAt(grid, point)
  for (let entry = grid.starts[cell]; entry < grid.starts[cell + 1]; entry++) {
    const other = grid.items[entry]
    if (other === triangle || surface.areas[other] === 0) continue
    if (normalsDot(surface, triangle, other) > FACING_EACH_OTHER) continue
    if (Math.abs(distanceFromPlane(surface, other, point)) > TOUCH_GAP_MM) continue
    if (holdsPoint(surface, other, point)) return true
  }
  return false
}

interface RayHit {
  distance: number
  facing: number
}

function distanceAlongRay(surface: Surface, triangle: number, origin: Vector3, direction: Vector3): number {
  const base = triangle * 9
  const points = surface.points
  const ax = points[base]
  const ay = points[base + 1]
  const az = points[base + 2]
  const ux = points[base + 3] - ax
  const uy = points[base + 4] - ay
  const uz = points[base + 5] - az
  const wx = points[base + 6] - ax
  const wy = points[base + 7] - ay
  const wz = points[base + 8] - az
  const px = direction[1] * wz - direction[2] * wy
  const py = direction[2] * wx - direction[0] * wz
  const pz = direction[0] * wy - direction[1] * wx
  const scale = ux * px + uy * py + uz * pz
  if (Math.abs(scale) < 1e-14) return NaN
  const sx = origin[0] - ax
  const sy = origin[1] - ay
  const sz = origin[2] - az
  const alongU = (sx * px + sy * py + sz * pz) / scale
  if (alongU < -EDGE_SLACK || alongU > 1 + EDGE_SLACK) return NaN
  const qx = sy * uz - sz * uy
  const qy = sz * ux - sx * uz
  const qz = sx * uy - sy * ux
  const alongW = (direction[0] * qx + direction[1] * qy + direction[2] * qz) / scale
  if (alongW < -EDGE_SLACK || alongU + alongW > 1 + EDGE_SLACK) return NaN
  return (wx * qx + wy * qy + wz * qz) / scale
}

function hitsAlongRay(surface: Surface, grid: Grid, seen: Uint8Array, from: number, origin: Vector3, direction: Vector3): RayHit[] {
  const hits: RayHit[] = []
  const touched: number[] = []
  const cell = [0, 1, 2].map((axis) => cellAlong(grid, axis, origin[axis]))
  const step = direction.map((value) => (value > 0 ? 1 : value < 0 ? -1 : 0))
  const stride = direction.map((value, axis) => (value === 0 ? Infinity : grid.cellSize[axis] / Math.abs(value)))
  const nextWall = direction.map((value, axis) => {
    if (value === 0) return Infinity
    const wall = grid.origin[axis] + (cell[axis] + (value > 0 ? 1 : 0)) * grid.cellSize[axis]
    return (wall - origin[axis]) / value
  })
  while (true) {
    const index = (cell[0] * grid.cells[1] + cell[1]) * grid.cells[2] + cell[2]
    for (let entry = grid.starts[index]; entry < grid.starts[index + 1]; entry++) {
      const triangle = grid.items[entry]
      if (triangle === from || seen[triangle]) continue
      seen[triangle] = 1
      touched.push(triangle)
      if (surface.areas[triangle] === 0) continue
      const distance = distanceAlongRay(surface, triangle, origin, direction)
      if (!(distance > NEAR_HIT_MM)) continue
      const facing =
        surface.normals[triangle * 3] * direction[0] + surface.normals[triangle * 3 + 1] * direction[1] + surface.normals[triangle * 3 + 2] * direction[2]
      hits.push({ distance, facing })
    }
    const axis = nextWall[0] <= nextWall[1] && nextWall[0] <= nextWall[2] ? 0 : nextWall[1] <= nextWall[2] ? 1 : 2
    if (nextWall[axis] === Infinity) break
    cell[axis] += step[axis]
    if (cell[axis] < 0 || cell[axis] >= grid.cells[axis]) break
    nextWall[axis] += stride[axis]
  }
  for (const triangle of touched) seen[triangle] = 0
  return hits.sort((a, b) => a.distance - b.distance)
}

function wallThicknessAt(surface: Surface, grid: Grid, seen: Uint8Array, triangle: number, point: Vector3): number | null {
  const inward: Vector3 = [-surface.normals[triangle * 3], -surface.normals[triangle * 3 + 1], -surface.normals[triangle * 3 + 2]]
  const hits = hitsAlongRay(surface, grid, seen, triangle, point, inward)
  let solidsAround = 1
  let index = 0
  while (index < hits.length) {
    const first = hits[index]
    let change = 0
    let exitFacing = -1
    let previous: RayHit | null = null
    while (index < hits.length && hits[index].distance - first.distance <= NEAR_HIT_MM) {
      const hit = hits[index++]
      const leaving = hit.facing > 0
      const repeated = previous !== null && previous.facing > 0 === leaving && hit.distance - previous.distance < SAME_HIT_MM
      previous = hit
      if (repeated) continue
      change += leaving ? -1 : 1
      if (leaving) exitFacing = Math.max(exitFacing, hit.facing)
    }
    solidsAround += change
    if (solidsAround <= 0) return exitFacing >= OPPOSITE_WALL ? first.distance : null
  }
  return null
}

function lowDiscrepancy(index: number, base: number): number {
  let result = 0
  let fraction = 1 / base
  let remaining = index
  while (remaining > 0) {
    result += (remaining % base) * fraction
    remaining = Math.floor(remaining / base)
    fraction /= base
  }
  return result
}

function pointOnTriangle(surface: Surface, triangle: number, visit: number): Vector3 {
  if (visit === 0) return centerOf(surface, triangle)
  const first = lowDiscrepancy(visit, 2)
  const second = lowDiscrepancy(visit, 3)
  const outside = first + second > 1
  const alongU = outside ? 1 - first : first
  const alongW = outside ? 1 - second : second
  const base = triangle * 9
  const points = surface.points
  return [0, 1, 2].map(
    (axis) => points[base + axis] + alongU * (points[base + 3 + axis] - points[base + axis]) + alongW * (points[base + 6 + axis] - points[base + axis])
  ) as Vector3
}

interface WallSample {
  triangle: number
  point: Vector3
}

function spreadSamples(surface: Surface, wanted: number): WallSample[] {
  let total = 0
  for (let triangle = 0; triangle < surface.count; triangle++) total += surface.areas[triangle]
  const samples: WallSample[] = []
  if (!(total > 0) || wanted < 1) return samples
  const spacing = total / wanted
  let covered = 0
  let next = spacing / 2
  for (let triangle = 0; triangle < surface.count; triangle++) {
    covered += surface.areas[triangle]
    for (let visit = 0; next <= covered; visit++) {
      samples.push({ triangle, point: pointOnTriangle(surface, triangle, visit) })
      next += spacing
    }
  }
  return samples
}

interface Wall {
  thickness: number
  at: Vector3
}

function thinnestWall(surface: Surface, grid: Grid, wanted: number): Wall | null {
  const seen = new Uint8Array(surface.count)
  const walls: Wall[] = []
  for (const sample of spreadSamples(surface, wanted)) {
    if (restsAgainstAnotherFace(surface, grid, sample.triangle, sample.point)) continue
    const thickness = wallThicknessAt(surface, grid, seen, sample.triangle, sample.point)
    if (thickness !== null) walls.push({ thickness, at: sample.point })
  }
  if (!walls.length) return null
  walls.sort((a, b) => a.thickness - b.thickness)
  return walls[Math.floor((walls.length - 1) * WALL_PERCENTILE)]
}

interface BedContact {
  area: number
  shortSide: number
}

function measureBedContact(surface: Surface): BedContact {
  const ceiling = surface.min[2] + BED_GAP_MM
  const low = [Infinity, Infinity]
  const high = [-Infinity, -Infinity]
  let area = 0
  for (let triangle = 0; triangle < surface.count; triangle++) {
    if (surface.areas[triangle] === 0 || surface.normals[triangle * 3 + 2] >= BED_FACE_NORMAL_Z) continue
    const base = triangle * 9
    if (Math.max(surface.points[base + 2], surface.points[base + 5], surface.points[base + 8]) > ceiling) continue
    area += surface.areas[triangle]
    for (let corner = 0; corner < 3; corner++) {
      for (let axis = 0; axis < 2; axis++) {
        const value = surface.points[base + corner * 3 + axis]
        if (value < low[axis]) low[axis] = value
        if (value > high[axis]) high[axis] = value
      }
    }
  }
  return { area, shortSide: area > 0 ? Math.min(high[0] - low[0], high[1] - low[1]) : 0 }
}

interface Overhang {
  area: number
  farReachingArea: number
  at: Vector3 | null
}

const sideKeyOf = (welded: Welded, a: number, b: number): number => (a < b ? a * welded.vertexCount + b : b * welded.vertexCount + a)

interface OutlineSide {
  uses: number
  length: number
  lowest: number
  inward: [number, number]
  region: number
  from: number
  to: number
}

function towardsThirdCorner(surface: Surface, triangle: number, side: number): [number, number] {
  const from = (triangle * 3 + side) * 3
  const to = (triangle * 3 + ((side + 1) % 3)) * 3
  const third = (triangle * 3 + ((side + 2) % 3)) * 3
  const along = [surface.points[to] - surface.points[from], surface.points[to + 1] - surface.points[from + 1], surface.points[to + 2] - surface.points[from + 2]]
  const across = [surface.points[third] - surface.points[from], surface.points[third + 1] - surface.points[from + 1], surface.points[third + 2] - surface.points[from + 2]]
  const share = (across[0] * along[0] + across[1] * along[1] + across[2] * along[2]) / (along[0] ** 2 + along[1] ** 2 + along[2] ** 2 || 1)
  const x = across[0] - along[0] * share
  const y = across[1] - along[1] * share
  const size = Math.hypot(x, y) || 1
  return [x / size, y / size]
}

function outlineSides(surface: Surface, welded: Welded, hanging: number[], regionOf: (triangle: number) => number): Map<number, OutlineSide> {
  const sides = new Map<number, OutlineSide>()
  for (const triangle of hanging) {
    for (let side = 0; side < 3; side++) {
      const from = triangle * 3 + side
      const to = triangle * 3 + ((side + 1) % 3)
      const key = sideKeyOf(welded, welded.vertexOf[from], welded.vertexOf[to])
      const known = sides.get(key)
      if (known) {
        known.uses++
        continue
      }
      const length = Math.hypot(
        surface.points[from * 3] - surface.points[to * 3],
        surface.points[from * 3 + 1] - surface.points[to * 3 + 1],
        surface.points[from * 3 + 2] - surface.points[to * 3 + 2]
      )
      const lowest = Math.min(surface.points[from * 3 + 2], surface.points[to * 3 + 2])
      sides.set(key, {
        uses: 1,
        length,
        lowest,
        inward: towardsThirdCorner(surface, triangle, side),
        region: regionOf(triangle),
        from: welded.vertexOf[from],
        to: welded.vertexOf[to]
      })
    }
  }
  sides.forEach((side, key) => {
    if (side.uses !== 1) sides.delete(key)
  })
  return sides
}

function facesAroundOutline(surface: Surface, welded: Welded, hanging: number[], sides: Map<number, OutlineSide>): Map<number, number[]> {
  const onOutline = new Uint8Array(welded.vertexCount)
  sides.forEach((side) => {
    onOutline[side.from] = 1
    onOutline[side.to] = 1
  })
  const isHanging = new Uint8Array(surface.count)
  for (const triangle of hanging) isHanging[triangle] = 1
  const faces = new Map<number, number[]>()
  for (let triangle = 0; triangle < surface.count; triangle++) {
    if (isHanging[triangle]) continue
    const corners = [welded.vertexOf[triangle * 3], welded.vertexOf[triangle * 3 + 1], welded.vertexOf[triangle * 3 + 2]]
    if (!onOutline[corners[0]] && !onOutline[corners[1]] && !onOutline[corners[2]]) continue
    for (let side = 0; side < 3; side++) {
      const key = sideKeyOf(welded, corners[side], corners[(side + 1) % 3])
      const known = faces.get(key)
      if (known) known.push(triangle)
      else faces.set(key, [triangle])
    }
  }
  return faces
}

function isSliver(surface: Surface, triangle: number): boolean {
  let longest = 0
  for (let side = 0; side < 3; side++) {
    const from = (triangle * 3 + side) * 3
    const to = (triangle * 3 + ((side + 1) % 3)) * 3
    longest = Math.max(longest, Math.hypot(surface.points[from] - surface.points[to], surface.points[from + 1] - surface.points[to + 1], surface.points[from + 2] - surface.points[to + 2]))
  }
  return longest === 0 || (2 * surface.areas[triangle]) / longest < SLIVER_WIDTH_MM
}

function heldFromBelow(surface: Surface, welded: Welded, faces: Map<number, number[]>, startKey: number, side: OutlineSide): boolean {
  const seen = new Set<number>()
  const waiting = [startKey]
  while (waiting.length && seen.size < SLIVERS_LOOKED_PAST) {
    for (const triangle of faces.get(waiting.pop()!) ?? []) {
      if (seen.has(triangle)) continue
      seen.add(triangle)
      if (isSliver(surface, triangle)) {
        for (let corner = 0; corner < 3; corner++) {
          waiting.push(sideKeyOf(welded, welded.vertexOf[triangle * 3 + corner], welded.vertexOf[triangle * 3 + ((corner + 1) % 3)]))
        }
        continue
      }
      const lowest = Math.min(surface.points[triangle * 9 + 2], surface.points[triangle * 9 + 5], surface.points[triangle * 9 + 8])
      const facesTheOverhang = surface.normals[triangle * 3] * side.inward[0] + surface.normals[triangle * 3 + 1] * side.inward[1] > FACES_THE_OVERHANG
      if (lowest < side.lowest - HELD_DROP_MM && facesTheOverhang) return true
    }
  }
  return false
}

interface Outline {
  length: number
  held: number
}

function regionOutlines(surface: Surface, welded: Welded, hanging: number[], regionOf: (triangle: number) => number): Map<number, Outline> {
  const sides = outlineSides(surface, welded, hanging, regionOf)
  const faces = facesAroundOutline(surface, welded, hanging, sides)
  const outlines = new Map<number, Outline>()
  sides.forEach((side, key) => {
    const outline = outlines.get(side.region) ?? { length: 0, held: 0 }
    outline.length += side.length
    if (heldFromBelow(surface, welded, faces, key, side)) outline.held += side.length
    outlines.set(side.region, outline)
  })
  return outlines
}

function reachesFar(area: number, outline: Outline | undefined): boolean {
  if (!outline || outline.held <= 0) return true
  const heldMostWayRound = outline.held >= outline.length * PRINT_LIMITS.bridgeHeldShare
  return area / outline.held > (heldMostWayRound ? PRINT_LIMITS.bridgeReachMm : PRINT_LIMITS.shortOverhangReachMm)
}

function hangingTriangles(surface: Surface, grid: Grid): number[] {
  const clearance = surface.min[2] + OVERHANG_CLEARANCE_MM
  const hanging: number[] = []
  for (let triangle = 0; triangle < surface.count; triangle++) {
    if (surface.areas[triangle] === 0 || surface.normals[triangle * 3 + 2] >= OVERHANG_NORMAL_Z) continue
    if (surface.centers[triangle * 3 + 2] <= clearance) continue
    if (restsAgainstAnotherFace(surface, grid, triangle, centerOf(surface, triangle))) continue
    hanging.push(triangle)
  }
  return hanging
}

function measureOverhang(surface: Surface, grid: Grid, welded: Welded): Overhang {
  const hanging = hangingTriangles(surface, grid)
  if (!hanging.length) return { area: 0, farReachingArea: 0, at: null }
  const regions = groupByTouchingCorners(welded, hanging)
  const regionOf = (triangle: number): number => regions.find(welded.vertexOf[triangle * 3])
  const totals = new Map<number, { area: number; weighted: Vector3 }>()
  let area = 0
  for (const triangle of hanging) {
    const region = regionOf(triangle)
    const total = totals.get(region) ?? { area: 0, weighted: [0, 0, 0] }
    total.area += surface.areas[triangle]
    for (let axis = 0; axis < 3; axis++) total.weighted[axis] += surface.centers[triangle * 3 + axis] * surface.areas[triangle]
    totals.set(region, total)
    area += surface.areas[triangle]
  }
  let largest = -1
  let largestArea = 0
  totals.forEach((total, region) => {
    if (total.area > largestArea) {
      largest = region
      largestArea = total.area
    }
  })
  const outlines = regionOutlines(surface, welded, hanging, regionOf)
  let farReachingArea = 0
  totals.forEach((total, region) => {
    if (reachesFar(total.area, outlines.get(region))) farReachingArea += total.area
  })
  const middle = totals.get(largest)!.weighted.map((value) => value / largestArea)
  let nearest = hanging[0]
  let nearestDistance = Infinity
  for (const triangle of hanging) {
    if (regionOf(triangle) !== largest) continue
    const distance =
      (surface.centers[triangle * 3] - middle[0]) ** 2 + (surface.centers[triangle * 3 + 1] - middle[1]) ** 2 + (surface.centers[triangle * 3 + 2] - middle[2]) ** 2
    if (distance < nearestDistance) {
      nearest = triangle
      nearestDistance = distance
    }
  }
  return { area, farReachingArea, at: centerOf(surface, nearest) }
}

interface Shell {
  min: Vector3
  max: Vector3
  lowestTriangle: number
  grounded: boolean
}

function findShells(surface: Surface, welded: Welded): Shell[] {
  const groups = groupByTouchingCorners(welded, Array.from({ length: surface.count }, (_, triangle) => triangle))
  const shells = new Map<number, Shell>()
  for (let triangle = 0; triangle < surface.count; triangle++) {
    const key = groups.find(welded.vertexOf[triangle * 3])
    let shell = shells.get(key)
    if (!shell) {
      shell = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], lowestTriangle: triangle, grounded: false }
      shells.set(key, shell)
    }
    if (surface.centers[triangle * 3 + 2] < surface.centers[shell.lowestTriangle * 3 + 2]) shell.lowestTriangle = triangle
    for (let corner = 0; corner < 3; corner++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = surface.points[triangle * 9 + corner * 3 + axis]
        if (value < shell.min[axis]) shell.min[axis] = value
        if (value > shell.max[axis]) shell.max[axis] = value
      }
    }
  }
  return [...shells.values()]
}

const standsOn = (shell: Shell, support: Shell): boolean =>
  shell.min[2] <= support.max[2] + BED_GAP_MM &&
  [0, 1].every((axis) => shell.min[axis] <= support.max[axis] + BED_GAP_MM && support.min[axis] <= shell.max[axis] + BED_GAP_MM)

function floatingShells(surface: Surface, welded: Welded): Shell[] {
  const shells = findShells(surface, welded)
  if (shells.length < 2 || shells.length > MAX_SHELLS_CHECKED) return []
  const justGrounded: Shell[] = []
  let waiting: Shell[] = []
  for (const shell of shells) {
    shell.grounded = shell.min[2] <= surface.min[2] + BED_GAP_MM
    if (shell.grounded) justGrounded.push(shell)
    else waiting.push(shell)
  }
  while (justGrounded.length && waiting.length) {
    const support = justGrounded.pop()!
    const stillWaiting: Shell[] = []
    for (const shell of waiting) {
      if (standsOn(shell, support)) justGrounded.push(shell)
      else stillWaiting.push(shell)
    }
    waiting = stillWaiting
  }
  return waiting.sort((a, b) => a.min[2] - b.min[2])
}

const roundTo = (value: number, digits: number): number => Math.round(value * 10 ** digits) / 10 ** digits

const roundPoint = (point: Vector3): Vector3 => [roundTo(point[0], 2), roundTo(point[1], 2), roundTo(point[2], 2)]

const describeArea = (mm2: number): string => (mm2 >= 100 ? `${roundTo(mm2 / 100, 1)} cm²` : `${roundTo(mm2, mm2 < 10 ? 1 : 0)} mm²`)

interface Findings {
  check: Omit<PrintCheck, 'issues'>
  farReachingOverhang: number
  floatingAt: Vector3 | null
  height: number
  footprint: number
  nozzle: number
}

function floatingIssue({ check, floatingAt }: Findings): PrintIssue | null {
  const count = check.floatingPieces
  if (!count) return null
  const text =
    count === 1
      ? '1 piece floats above the plate with nothing under it and would print in mid-air.'
      : `${count} pieces float above the plate with nothing under them and would print in mid-air.`
  return { kind: 'floating', severity: 'warning', text, ...(floatingAt ? { at: floatingAt } : {}) }
}

function bedContactIssue({ check, height, footprint }: Findings): PrintIssue | null {
  const contact = check.bedContactMm2
  if (contact < 1) {
    return {
      kind: 'bedContact',
      severity: 'warning',
      text: 'Nothing flat touches the plate, so the print has nothing to stick to. Give it a flat base, or turn it so a flat side faces down.'
    }
  }
  if (height <= PRINT_LIMITS.bedContactAboveHeightMm) return null
  if (contact >= PRINT_LIMITS.bedContactMm2 && contact >= footprint * PRINT_LIMITS.bedContactShare) return null
  return {
    kind: 'bedContact',
    severity: 'warning',
    text: `Only ${describeArea(contact)} touches the plate, so it may come loose while printing. Add a brim or a wider flat base.`
  }
}

function overhangIssue({ check, farReachingOverhang }: Findings): PrintIssue | null {
  const area = check.overhangMm2
  if (area < PRINT_LIMITS.overhangNoteMm2) return null
  const at = check.overhangAt ? { at: check.overhangAt } : {}
  if (farReachingOverhang > PRINT_LIMITS.overhangWarningMm2) {
    return {
      kind: 'overhang',
      severity: 'warning',
      text: `About ${describeArea(area)} hangs in the air with nothing under it. The slicer adds supports there by itself, so it prints as it is.`,
      ...at
    }
  }
  return {
    kind: 'overhang',
    severity: 'note',
    text: `About ${describeArea(area)} hangs in the air with nothing under it. It only reaches out a little, so it usually prints fine, but its underside may look rough.`,
    ...at
  }
}

function thinWallIssue({ check, nozzle }: Findings): PrintIssue | null {
  const limit = nozzle * PRINT_LIMITS.wallLines
  if (check.thinnestWallMm === null || check.thinnestWallMm >= limit) return null
  return {
    kind: 'thinWall',
    severity: 'warning',
    text: `Some walls are only ${check.thinnestWallMm} mm thick, thinner than two printed lines (${roundTo(limit, 2)} mm). They may not print or will be fragile.`,
    ...(check.thinWallAt ? { at: check.thinWallAt } : {})
  }
}

function tallNarrowIssue({ check }: Findings): PrintIssue | null {
  if (check.heightToBaseRatio <= PRINT_LIMITS.heightToBaseRatio) return null
  return {
    kind: 'tallNarrow',
    severity: 'warning',
    text: `Tall and narrow (${Math.round(check.heightToBaseRatio)} times taller than its base). It may wobble; add a brim.`
  }
}

function listIssues(findings: Findings): PrintIssue[] {
  const found = [floatingIssue, bedContactIssue, overhangIssue, thinWallIssue, tallNarrowIssue]
    .map((describe) => describe(findings))
    .filter((issue): issue is PrintIssue => issue !== null)
  return [...found.filter((issue) => issue.severity === 'warning'), ...found.filter((issue) => issue.severity === 'note')]
}

const NOTHING_TO_CHECK: PrintCheck = {
  bedContactMm2: 0,
  overhangMm2: 0,
  overhangAt: null,
  floatingPieces: 0,
  thinnestWallMm: null,
  thinWallAt: null,
  heightToBaseRatio: 0,
  issues: []
}

export function analysePrintability(triangles: TrianglePoints[], options: PrintabilityOptions = {}): PrintCheck {
  if (!triangles.length) return { ...NOTHING_TO_CHECK, issues: [] }
  const surface = readSurface(triangles)
  const welded = weldCorners(surface.points)
  const grid = buildGrid(surface)
  const contact = measureBedContact(surface)
  const overhang = measureOverhang(surface, grid, welded)
  const floating = floatingShells(surface, welded)
  const wall = thinnestWall(surface, grid, options.wallSamples ?? WALL_SAMPLES)
  const height = surface.max[2] - surface.min[2]
  const check: Omit<PrintCheck, 'issues'> = {
    bedContactMm2: roundTo(contact.area, 1),
    overhangMm2: roundTo(overhang.area, 1),
    overhangAt: overhang.at ? roundPoint(overhang.at) : null,
    floatingPieces: floating.length,
    thinnestWallMm: wall ? roundTo(wall.thickness, 2) : null,
    thinWallAt: wall ? roundPoint(wall.at) : null,
    heightToBaseRatio: contact.shortSide > 0 ? roundTo(height / contact.shortSide, 1) : 0
  }
  const findings: Findings = {
    check,
    farReachingOverhang: overhang.farReachingArea,
    floatingAt: floating.length ? roundPoint(centerOf(surface, floating[0].lowestTriangle)) : null,
    height,
    footprint: (surface.max[0] - surface.min[0]) * (surface.max[1] - surface.min[1]),
    nozzle: options.nozzleMm ?? PRINT_LIMITS.nozzleMm
  }
  return { ...check, issues: listIssues(findings) }
}

const describeSpot = (at: Vector3 | undefined): string => (at ? ` (near x=${at[0]}, y=${at[1]}, z=${at[2]} mm)` : '')

const issueLine = (issue: PrintIssue): string => `- ${issue.severity}: ${issue.text}${describeSpot(issue.at)}`

export function describePrintCheck(check: PrintCheck): string {
  if (!check.issues.length) return 'Print check: no problems found.'
  return ['Print check:', ...check.issues.map(issueLine)].join('\n')
}

const OVERHANG_FIX =
  'For the overhang, change the shape so it prints without supports, for example a 45° slope or chamfer under it, or turn the part over. Do not add support parts; the slicer makes supports when they are needed.'

export function printFixRequest(issues: PrintIssue[]): string {
  const single = issues.length === 1
  const intro = `The print check found ${single ? 'a problem' : 'these problems'} with the model. Please fix ${single ? 'it' : 'them'} and keep everything else the same:`
  const lines = [intro, ...issues.map((issue) => `- ${issue.text}${describeSpot(issue.at)}`)]
  if (issues.some((issue) => issue.kind === 'overhang')) lines.push(OVERHANG_FIX)
  return lines.join('\n')
}
