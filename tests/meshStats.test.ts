import { describe, expect, it } from 'vitest'
import type { MeshStats } from '@shared/types'
import { analyseMesh } from '../src/main/mesh'
import { combineStats } from '../src/main/meshStats'
import { box, cube } from './helpers/meshes'

const stats = (overrides: Partial<MeshStats>): MeshStats => ({
  triangles: 12,
  min: [0, 0, 0],
  max: [10, 10, 10],
  size: [10, 10, 10],
  volumeCm3: 1,
  shells: 1,
  nonManifoldEdges: 0,
  ...overrides
})

describe('combineStats', () => {
  it('returns the same numbers for a single mesh', () => {
    const single = analyseMesh(box([-2, 1, 0], [8, 6, 3.5]))
    expect(combineStats([single])).toEqual(single)
  })

  it('adds counts and volumes and spans the bounds of every mesh', () => {
    const combined = combineStats([
      stats({ triangles: 12, min: [0, 0, 0], max: [10, 10, 10], volumeCm3: 1, shells: 1, nonManifoldEdges: 0 }),
      stats({ triangles: 40, min: [-5, 2, 10], max: [3, 30, 10.6], volumeCm3: 0.25, shells: 3, nonManifoldEdges: 2 })
    ])
    expect(combined).toEqual({
      triangles: 52,
      min: [-5, 0, 0],
      max: [10, 30, 10.6],
      size: [15, 30, 10.6],
      volumeCm3: 1.25,
      shells: 4,
      nonManifoldEdges: 2
    })
  })

  it('rounds away float noise in volume and size', () => {
    const combined = combineStats([stats({ volumeCm3: 0.1, min: [0, 0, 0], max: [0.1, 1, 1] }), stats({ volumeCm3: 0.2, min: [0, 0, 0], max: [0.30000000000000004, 1, 1] })])
    expect(combined.volumeCm3).toBe(0.3)
    expect(combined.size).toEqual([0.3, 1, 1])
  })

  it('matches analysing the colour parts of one model separately', () => {
    const base = cube(10)
    const badge = box([2, 2, 10], [8, 8, 11])
    const combined = combineStats([analyseMesh(base), analyseMesh(badge)])
    expect(combined.triangles).toBe(24)
    expect(combined.size).toEqual([10, 10, 11])
    expect(combined.volumeCm3).toBe(1.04)
    expect(combined.shells).toBe(2)
  })
})
