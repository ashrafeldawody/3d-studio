import { parentPort } from 'worker_threads'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { analysePrintability } from '@shared/printability'
import type { ColorPart, MeshStats, PrintCheck, PrintObjectDecision, PrintSetup } from '@shared/types'
import { Triangle, analyseMesh, readStl, splitIntoPieces, write3mf, writeBinaryStl } from './mesh'
import { combineStats } from './meshStats'
import { PrintObjectInput, PrintPaint, PrintProjectJob, buildPrintProject, painterFrom, printDecisions } from './printProject'

export type MeshJob =
  | { kind: 'finalize'; passes: { color: string; path: string }[]; checkPrint: boolean }
  | { kind: 'merge'; stls: Uint8Array[] }
  | { kind: 'printDecisions'; objects: PrintObjectInput[]; setup: PrintSetup }
  | { kind: 'printProject'; job: PrintProjectJob; outputPath: string }
  | { kind: 'plain3mf'; parts: { color: string; stl: Uint8Array }[]; name: string; paint: PrintPaint | null; outputPath: string }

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

function savePrintProject(job: PrintProjectJob, outputPath: string): { summary: string; decisions: PrintObjectDecision[] } {
  const { archive, summary, decisions } = buildPrintProject(job)
  writeFileSync(outputPath, archive)
  return { summary, decisions }
}

function savePlain3mf(parts: { color: string; stl: Uint8Array }[], name: string, paint: PrintPaint | null, outputPath: string): null {
  const pieces = splitIntoPieces(parts.map((part) => ({ color: part.color, triangles: readStl(part.stl) })), name)
  writeFileSync(outputPath, write3mf(pieces, name, painterFrom(paint)))
  return null
}

function runJob(job: MeshJob): unknown {
  if (job.kind === 'finalize') return finalize(job.passes, job.checkPrint)
  if (job.kind === 'merge') return merge(job.stls)
  if (job.kind === 'printDecisions') return printDecisions(job.objects, job.setup)
  if (job.kind === 'printProject') return savePrintProject(job.job, job.outputPath)
  return savePlain3mf(job.parts, job.name, job.paint, job.outputPath)
}

parentPort?.on('message', ({ id, job }: { id: number; job: MeshJob }) => {
  try {
    const result = runJob(job)
    parentPort?.postMessage({ id, result })
  } catch (error) {
    parentPort?.postMessage({ id, error: (error as Error).message })
  }
})
