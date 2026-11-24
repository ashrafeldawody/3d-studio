import type { MeshStats } from '@shared/types'

export function combineStats(all: MeshStats[]): MeshStats {
  const axes = [0, 1, 2]
  const min = axes.map((axis) => Math.min(...all.map((stats) => stats.min[axis]))) as [number, number, number]
  const max = axes.map((axis) => Math.max(...all.map((stats) => stats.max[axis]))) as [number, number, number]
  const sum = (pick: (stats: MeshStats) => number): number => all.reduce((total, stats) => total + pick(stats), 0)
  return {
    triangles: sum((stats) => stats.triangles),
    min,
    max,
    size: axes.map((axis) => Math.round((max[axis] - min[axis]) * 1000) / 1000) as [number, number, number],
    volumeCm3: Math.round(sum((stats) => stats.volumeCm3) * 100) / 100,
    shells: sum((stats) => stats.shells),
    nonManifoldEdges: sum((stats) => stats.nonManifoldEdges)
  }
}
