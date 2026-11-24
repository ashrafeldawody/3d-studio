import { parentPort } from 'worker_threads'
import { existsSync, readFileSync } from 'fs'
import { analysePrintability } from '@shared/printability'
import type { ColorPart, MeshStats, PrintCheck } from '@shared/types'
import { Triangle, analyseMesh, readStl, writeBinaryStl } from './mesh'
import { combineStats } from './meshStats'

export type MeshJob =
  | { kind: 'finalize'; passes: { color: string; path: string }[]; checkPrint: boolean }
  | { kind: 'merge'; stls: Uint8Array[] }

export interface FinalizedMesh {
  parts: ColorPart[]
  stl: Uint8Array
  stats: MeshStats
  check?: PrintCheck
}

function printCheckOf(triangles: Triangle[]): PrintCheck | undefined {
  try {
    return analysePrintability(triangles)
  } catch {
    return undefined
  }
}

function finalize(passes: { color: string; path: string }[], checkPrint: boolean): FinalizedMesh | null {
  const meshes: { color: string; triangles: Triangle[] }[] = []
  for (const pass of passes) {
    if (!existsSync(pass.path)) continue
    const triangles = readStl(new Uint8Array(readFileSync(pass.path)))
    if (triangles.length) meshes.push({ color: pass.color, triangles })
  }
  if (!meshes.length) return null
  const parts = meshes.map((mesh) => ({ color: mesh.color, stl: writeBinaryStl(mesh.triangles) }))
  const combined = meshes.length === 1 ? meshes[0].triangles : meshes.flatMap((mesh) => mesh.triangles)
  const stl = parts.length === 1 ? parts[0].stl : writeBinaryStl(combined)
  const stats = combineStats(meshes.map((mesh) => analyseMesh(mesh.triangles)))
  return { parts, stl, stats, check: checkPrint ? printCheckOf(combined) : undefined }
}

const merge = (stls: Uint8Array[]): Uint8Array => writeBinaryStl(stls.flatMap((stl) => readStl(stl)))

parentPort?.on('message', ({ id, job }: { id: number; job: MeshJob }) => {
  try {
    const result = job.kind === 'finalize' ? finalize(job.passes, job.checkPrint) : merge(job.stls)
    parentPort?.postMessage({ id, result })
  } catch (error) {
    parentPort?.postMessage({ id, error: (error as Error).message })
  }
})
