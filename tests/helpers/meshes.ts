import type { TrianglePoints } from '@shared/paint'
import type { Vector3 } from '@shared/types'

const BOX_FACES: [number, number, number, number][] = [
  [0, 2, 3, 1],
  [4, 5, 7, 6],
  [0, 1, 5, 4],
  [2, 6, 7, 3],
  [0, 4, 6, 2],
  [1, 3, 7, 5]
]

export function box(min: Vector3, max: Vector3): TrianglePoints[] {
  const corner = (index: number): Vector3 => [index & 1 ? max[0] : min[0], index & 2 ? max[1] : min[1], index & 4 ? max[2] : min[2]]
  return BOX_FACES.flatMap(([a, b, c, d]): TrianglePoints[] => [
    [corner(a), corner(b), corner(c)],
    [corner(a), corner(c), corner(d)]
  ])
}

export const cube = (size: number, origin: Vector3 = [0, 0, 0]): TrianglePoints[] =>
  box(origin, [origin[0] + size, origin[1] + size, origin[2] + size])

export function signedVolume(triangles: TrianglePoints[]): number {
  let volume = 0
  for (const [a, b, c] of triangles) {
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
  }
  return volume
}

export const facingOutward = (triangles: TrianglePoints[]): TrianglePoints[] =>
  signedVolume(triangles) >= 0 ? triangles : triangles.map(([a, b, c]): TrianglePoints => [a, c, b])

export function prism(profile: [number, number][], fromY: number, toY: number): TrianglePoints[] {
  const front = profile.map(([x, z]): Vector3 => [x, fromY, z])
  const back = profile.map(([x, z]): Vector3 => [x, toY, z])
  const triangles: TrianglePoints[] = []
  for (let index = 1; index + 1 < profile.length; index++) {
    triangles.push([front[0], front[index], front[index + 1]])
    triangles.push([back[0], back[index + 1], back[index]])
  }
  profile.forEach((_, index) => {
    const next = (index + 1) % profile.length
    triangles.push([front[index], back[index], back[next]])
    triangles.push([front[index], back[next], front[next]])
  })
  return facingOutward(triangles)
}

export function sphere(center: Vector3, radius: number, around: number, rings: number): TrianglePoints[] {
  const point = (ring: number, step: number): Vector3 => {
    const tilt = (Math.PI * ring) / rings
    const turn = (2 * Math.PI * (step % around)) / around
    return [
      center[0] + radius * Math.sin(tilt) * Math.cos(turn),
      center[1] + radius * Math.sin(tilt) * Math.sin(turn),
      ring === 0 ? center[2] + radius : ring === rings ? center[2] - radius : center[2] + radius * Math.cos(tilt)
    ]
  }
  const top: Vector3 = [center[0], center[1], center[2] + radius]
  const bottom: Vector3 = [center[0], center[1], center[2] - radius]
  const triangles: TrianglePoints[] = []
  for (let step = 0; step < around; step++) {
    triangles.push([top, point(1, step), point(1, step + 1)])
    triangles.push([bottom, point(rings - 1, step + 1), point(rings - 1, step)])
    for (let ring = 1; ring + 1 < rings; ring++) {
      triangles.push([point(ring, step), point(ring + 1, step), point(ring + 1, step + 1)])
      triangles.push([point(ring, step), point(ring + 1, step + 1), point(ring, step + 1)])
    }
  }
  return facingOutward(triangles)
}

export function asciiStl(triangles: TrianglePoints[], name = 'part'): string {
  const facets = triangles.map(
    (triangle) => `facet normal 0 0 0\n outer loop\n${triangle.map((point) => `  vertex ${point.join(' ')}`).join('\n')}\n endloop\nendfacet`
  )
  return `solid ${name}\n${facets.join('\n')}\nendsolid ${name}\n`
}
