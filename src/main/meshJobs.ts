import type { Worker } from 'worker_threads'
import createMeshWorker from './meshWorker?nodeWorker'
import type { FinalizedMesh, MeshJob } from './meshWorker'
import type { PrintObjectDecision, PrintSetup } from '@shared/types'
import type { PrintObjectInput, PrintPaint, PrintProjectJob } from './printProject'

let worker: Worker | null = null
let nextId = 0
const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()

function failAll(error: Error): void {
  for (const job of pending.values()) job.reject(error)
  pending.clear()
  worker = null
}

function meshWorker(): Worker {
  if (worker) return worker
  const created = createMeshWorker({})
  created.on('message', ({ id, result, error }: { id: number; result?: unknown; error?: string }) => {
    const job = pending.get(id)
    if (!job) return
    pending.delete(id)
    if (error !== undefined) job.reject(new Error(error))
    else job.resolve(result)
  })
  created.on('error', failAll)
  created.on('exit', () => failAll(new Error('Mesh worker stopped')))
  created.unref()
  worker = created
  return created
}

function run<T>(job: MeshJob): Promise<T> {
  const id = nextId++
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
    meshWorker().postMessage({ id, job })
  })
}

export const finalizeMesh = (passes: { color: string; path: string }[], checkPrint: boolean): Promise<FinalizedMesh | null> =>
  run({ kind: 'finalize', passes, checkPrint })

export const mergeStls = (stls: Uint8Array[]): Promise<Uint8Array> => run({ kind: 'merge', stls })

export const decidePrint = (objects: PrintObjectInput[], setup: PrintSetup): Promise<PrintObjectDecision[]> => run({ kind: 'printDecisions', objects, setup })

export const savePrintProject = (job: PrintProjectJob, outputPath: string): Promise<{ summary: string; decisions: PrintObjectDecision[] }> =>
  run({ kind: 'printProject', job, outputPath })

export const savePlain3mf = (parts: { color: string; stl: Uint8Array }[], name: string, paint: PrintPaint | null, outputPath: string): Promise<null> =>
  run({ kind: 'plain3mf', parts, name, paint, outputPath })
