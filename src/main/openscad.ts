import { ChildProcess, spawn, spawnSync } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { COLOR_ECHO_PREFIX, GeneratedSource, generateColorPass, generateWithOperations, geometryStatements, isolateStatement, sceneObjects } from '@shared/scad'
import { describePrintCheck } from '@shared/printability'
import type { ColorPart, MeshStats, Operation, PrintCheck, RenderMessage, RenderResult, RenderedObject } from '@shared/types'
import { fileStamps } from './fileStamps'
import { finalizeMesh, mergeStls } from './meshJobs'
import { loadSettings } from './settings'

export const RENDER_SOURCE_NAME = '.studio-render.scad'
const LIBRARY_FOLDER = 'lib'

const running = new Map<string, Set<ChildProcess>>()

export interface RenderRequest {
  dir: string
  code: string
  ops: Operation[]
  part: string
  outputName?: string
  channel?: string
  quiet?: boolean
}

interface PassResult {
  log: string
  errors: RenderMessage[]
  warnings: RenderMessage[]
  stlPath: string | null
  empty: boolean
  cancelled: boolean
  startError?: string
  missingProgram?: boolean
}

function parseMessages(log: string, mapLine: (line: number) => number): { errors: RenderMessage[]; warnings: RenderMessage[] } {
  const errors: RenderMessage[] = []
  const warnings: RenderMessage[] = []
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.trim()
    const match = line.match(/^(ERROR|WARNING|TRACE):\s*(.*)$/)
    if (!match) continue
    const lineMatch = line.match(/line (\d+)/)
    const fileMatch = line.match(/in file ([^,]+),/)
    const inRenderFile = !fileMatch || fileMatch[1].includes('.studio-')
    const sourceLine = lineMatch && inRenderFile ? mapLine(Number(lineMatch[1])) : undefined
    const text = match[2].replace(/in file [^,]*\.studio-[^,]*\.scad, line \d+/, sourceLine ? `on line ${sourceLine}` : '')
    const message: RenderMessage = { text: text.trim(), line: sourceLine }
    if (match[1] === 'WARNING') warnings.push(message)
    else errors.push(message)
  }
  return { errors, warnings }
}

function cancelChannel(channel: string): void {
  running.get(channel)?.forEach((child) => child.kill())
  running.delete(channel)
}

const engineArgsCache = new Map<string, string[]>()

function fastEngineArgs(executable: string): string[] {
  const cached = engineArgsCache.get(executable)
  if (cached) return cached
  let help = ''
  try {
    const probe = spawnSync(executable, ['--help'], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
    help = `${probe.stdout ?? ''}${probe.stderr ?? ''}`
  } catch {
    help = ''
  }
  const args = /--backend/.test(help) ? ['--backend=manifold'] : /manifold/i.test(help) ? ['--enable=manifold'] : []
  engineArgsCache.set(executable, args)
  return args
}

function runPass(request: RenderRequest, channel: string, generated: GeneratedSource, sourcePath: string, outputPath: string): Promise<PassResult> {
  const settings = loadSettings()
  writeFileSync(sourcePath, generated.code)
  try {
    rmSync(outputPath, { force: true })
  } catch {
    return Promise.resolve(passFailure('The previous render is still finishing. Try again in a moment.'))
  }
  const args = ['-o', outputPath, ...fastEngineArgs(settings.openscadPath || 'openscad')]
  if (request.part) args.push('-D', `part="${request.part.replace(/"/g, '\\"')}"`)
  args.push(sourcePath)
  return new Promise((resolve) => {
    let log = ''
    let child: ChildProcess
    try {
      child = spawn(settings.openscadPath || 'openscad', args, { cwd: request.dir, windowsHide: true })
    } catch (error) {
      resolve(passFailure(`Could not start OpenSCAD: ${(error as Error).message}`))
      return
    }
    const children = running.get(channel) ?? new Set<ChildProcess>()
    children.add(child)
    running.set(channel, children)
    child.stdout?.on('data', (chunk) => (log += chunk.toString()))
    child.stderr?.on('data', (chunk) => (log += chunk.toString()))
    child.on('error', (error) => {
      running.get(channel)?.delete(child)
      const failure = passFailure(`Could not start OpenSCAD at "${settings.openscadPath}". Install OpenSCAD or set its path in Settings. (${error.message})`)
      resolve({ ...failure, missingProgram: (error as NodeJS.ErrnoException).code === 'ENOENT' })
    })
    child.on('close', (code, signal) => {
      running.get(channel)?.delete(child)
      rmSync(sourcePath, { force: true })
      const { errors, warnings } = parseMessages(log, generated.mapLine)
      const produced = code === 0 && !signal && existsSync(outputPath)
      const empty = /top level object is empty|no top level geometry/i.test(log)
      resolve({ log, errors, warnings, stlPath: produced ? outputPath : null, empty, cancelled: Boolean(signal) })
    })
  })
}

function passFailure(text: string): PassResult {
  return { log: text, errors: [{ text }], warnings: [], stlPath: null, empty: false, cancelled: false, startError: text }
}

const passFailed = (pass: PassResult): boolean => !pass.cancelled && !pass.stlPath && (!pass.empty || pass.errors.length > 0)

const failureErrors = (pass: PassResult): RenderMessage[] => (pass.errors.length ? pass.errors : [{ text: 'OpenSCAD could not render the model' }])

function findColors(log: string): string[] {
  const colors: string[] = []
  for (const match of log.matchAll(new RegExp(`^ECHO: "${COLOR_ECHO_PREFIX}(.*)"\\s*$`, 'gm'))) {
    if (!colors.includes(match[1])) colors.push(match[1])
  }
  return colors
}

const withoutColorEchoes = (log: string): string =>
  log
    .split(/\r?\n/)
    .filter((line) => !line.includes(COLOR_ECHO_PREFIX))
    .join('\n')

interface CacheManifest {
  key: string
  colors: string[]
  stats: MeshStats
  check?: PrintCheck
  warnings: RenderMessage[]
  log: string
}

function cacheKey(request: RenderRequest): string {
  const hash = createHash('sha256')
  hash.update(JSON.stringify([request.code, request.ops, request.part, loadSettings().openscadPath]))
  const assets = join(request.dir, 'assets')
  if (existsSync(assets)) {
    for (const name of readdirSync(assets).sort()) hash.update(`${name}:${statSync(join(assets, name)).mtimeMs}`)
  }
  for (const stamp of fileStamps(join(request.dir, LIBRARY_FOLDER), LIBRARY_FOLDER)) hash.update(stamp)
  return hash.digest('hex')
}

const cacheDir = (dir: string): string => join(dir, '.studio', 'render-cache')

async function readCache(request: RenderRequest, key: string): Promise<RenderResult | null> {
  const manifestPath = join(cacheDir(request.dir), 'manifest.json')
  if (!existsSync(manifestPath)) return null
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as CacheManifest
    if (manifest.key !== key || !manifest.check) return null
    const parts: ColorPart[] = manifest.colors.map((color, index) => ({
      color,
      stl: new Uint8Array(readFileSync(join(cacheDir(request.dir), `part-${index}.stl`)))
    }))
    const stl = parts.length === 1 ? parts[0].stl : await mergeStls(parts.map((part) => part.stl))
    return { ok: true, stl, parts, stats: manifest.stats, check: manifest.check, log: manifest.log, errors: [], warnings: manifest.warnings, durationMs: 0 }
  } catch {
    return null
  }
}

function writeCache(request: RenderRequest, key: string, result: RenderResult): void {
  if (!result.ok || !result.parts || !result.stats) return
  try {
    const dir = cacheDir(request.dir)
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    result.parts.forEach((part, index) => writeFileSync(join(dir, `part-${index}.stl`), part.stl))
    const manifest: CacheManifest = {
      key,
      colors: result.parts.map((part) => part.color),
      stats: result.stats,
      check: result.check,
      warnings: result.warnings,
      log: result.log
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  } catch {
    return
  }
}

function cachedPreview(request: RenderRequest): CacheManifest | null {
  const manifestPath = join(cacheDir(request.dir), 'manifest.json')
  if (!existsSync(manifestPath)) return null
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as CacheManifest
    return manifest.key === cacheKey(request) ? manifest : null
  } catch {
    return null
  }
}

export const cachedPreviewColors = (request: RenderRequest): string[] | null => cachedPreview(request)?.colors ?? null

export function describePreviewPrintCheck(request: RenderRequest): string {
  const check = cachedPreview(request)?.check
  if (!check?.issues.length) return ''
  return describePrintCheck(check).replace('Print check:', 'Print check of the model as it is now, before any change:')
}

export function describePreviewColors(colors: string[] | null): string {
  if (!colors) return ''
  const named = colors.filter(Boolean)
  if (!named.length) return 'Colours in the current preview: none. Every piece shows in the app default orange because the code has no color() calls.'
  const uncoloured = colors.length > named.length ? ' Pieces without color() show in the app default orange.' : ''
  return `Colours in the current preview: ${named.join(', ')}.${uncoloured} These come straight from the color() calls in the code.`
}

export async function renderModel(request: RenderRequest): Promise<RenderResult> {
  const channel = request.channel ?? `${request.dir}:preview`
  if (request.outputName || channel !== `${request.dir}:preview`) return renderFresh(request)
  const key = cacheKey(request)
  const cached = await readCache(request, key)
  if (cached) {
    cancelChannel(channel)
    return cached
  }
  const result = await renderFresh(request)
  writeCache(request, key, result)
  return result
}

async function renderFresh(request: RenderRequest): Promise<RenderResult> {
  const started = Date.now()
  const channel = request.channel ?? `${request.dir}:preview`
  const channelName = channel.slice(request.dir.length + 1) || 'preview'
  const outputBase = (request.outputName ?? `${channelName}.stl`).replace(/\.stl$/i, '')
  const finish = (result: Omit<RenderResult, 'durationMs'>): RenderResult => ({
    ...result,
    log: withoutColorEchoes(result.log),
    durationMs: Date.now() - started
  })
  cancelChannel(channel)
  const drawsSomething = geometryStatements(request.code).length > 0 || request.ops.some((operation) => operation.enabled && operation.kind === 'addBox')
  if (!drawsSomething) return finish({ ok: true, log: '', errors: [], warnings: [] })
  if (!request.quiet) {
    writeFileSync(
      join(request.dir, channelName === 'preview' ? RENDER_SOURCE_NAME : `.studio-render-${channelName}.scad`),
      generateWithOperations(request.code, request.ops).code
    )
  }
  const passSource = (index: number): string => join(request.dir, `.studio-pass-${channelName}-${index}.scad`)
  const passOutput = (index: number): string => join(request.dir, '.studio', `${outputBase}-pass-${index}.stl`)
  const base = await runPass(request, channel, generateColorPass(request.code, request.ops, '', false), passSource(0), passOutput(0))
  if (base.cancelled) return finish({ ok: false, log: base.log, errors: [{ text: 'Render cancelled' }], warnings: base.warnings })
  if (passFailed(base)) return finish({ ok: false, log: base.log, errors: failureErrors(base), warnings: base.warnings, missingOpenscad: base.missingProgram })
  const colors = findColors(base.log)
  const warnings = colors.length ? base.warnings.filter((warning) => !/top level/i.test(warning.text)) : base.warnings
  const blankPlate = (): RenderResult =>
    finish({
      ok: true,
      log: base.log,
      errors: [],
      warnings: warnings.filter((warning) => !/top level object is empty|no top level geometry/i.test(warning.text))
    })
  if (!colors.length && !base.stlPath) return base.errors.length ? finish({ ok: false, log: base.log, errors: base.errors, warnings }) : blankPlate()
  const passes = await Promise.all(
    colors.map((color, index) =>
      runPass(request, channel, generateColorPass(request.code, request.ops, color, base.stlPath !== null), passSource(index + 1), passOutput(index + 1))
    )
  )
  if (passes.some((pass) => pass.cancelled)) return finish({ ok: false, log: base.log, errors: [{ text: 'Render cancelled' }], warnings })
  const failed = passes.find(passFailed)
  if (failed) return finish({ ok: false, log: failed.log, errors: failureErrors(failed), warnings })
  const outputs = [{ color: '', path: base.stlPath }, ...passes.map((pass, index) => ({ color: colors[index], path: pass.stlPath }))]
  const produced = outputs.filter((output): output is { color: string; path: string } => output.path !== null)
  const mesh = await finalizeMesh(produced, !request.quiet && !request.outputName)
  if (!mesh) return blankPlate()
  const { stl, parts, stats, check } = mesh
  if (request.outputName) writeFileSync(join(request.dir, '.studio', request.outputName), stl)
  return finish({ ok: true, stl, parts, stats, check, log: base.log, errors: base.errors, warnings })
}

const objectCache = new Map<string, ColorPart[] | null>()
const OBJECT_CACHE_LIMIT = 80
const OBJECT_CONCURRENCY = 3

export async function renderObjects(request: RenderRequest): Promise<RenderedObject[]> {
  const objects = sceneObjects(request.code)
  const results: (RenderedObject | null)[] = new Array(objects.length).fill(null)
  let next = 0
  const worker = async (slot: number): Promise<void> => {
    while (next < objects.length) {
      const object = objects[next++]
      const code = isolateStatement(request.code, object.index)
      if (!code) continue
      const isolated: RenderRequest = { ...request, code, channel: `${request.dir}:object-${slot}`, quiet: true }
      const key = cacheKey(isolated)
      let parts = objectCache.get(key)
      if (parts === undefined) {
        const result = await renderFresh(isolated)
        if (result.errors[0]?.text === 'Render cancelled') return
        parts = result.ok && result.parts ? result.parts : null
        objectCache.set(key, parts)
        if (objectCache.size > OBJECT_CACHE_LIMIT) objectCache.delete(objectCache.keys().next().value!)
      }
      if (parts) results[object.index] = { index: object.index, label: object.label, parts }
    }
  }
  await Promise.all(Array.from({ length: OBJECT_CONCURRENCY }, (_, slot) => worker(slot)))
  return results.filter((result): result is RenderedObject => result !== null)
}

export function cancelObjectRenders(dir: string): void {
  for (let slot = 0; slot < OBJECT_CONCURRENCY; slot++) cancelChannel(`${dir}:object-${slot}`)
}

export function cancelRender(dir: string): void {
  cancelChannel(`${dir}:preview`)
}

export function summariseRender(result: RenderResult): string {
  const lines: string[] = []
  if (result.ok && result.stats) {
    const s = result.stats
    lines.push(
      `Render OK in ${(result.durationMs / 1000).toFixed(1)} s.`,
      `Size: ${s.size[0]} x ${s.size[1]} x ${s.size[2]} mm (x from ${s.min[0]} to ${s.max[0]}, y from ${s.min[1]} to ${s.max[1]}, z from ${s.min[2]} to ${s.max[2]}).`,
      `Volume: ${s.volumeCm3} cm3, ${s.triangles} triangles, ${s.shells} separate piece(s), ${s.nonManifoldEdges} non-manifold edges.`
    )
    if (result.parts?.some((part) => part.color)) lines.push(`Colours: ${result.parts.map((part) => part.color || 'default').join(', ')}.`)
    if (Math.abs(s.min[2]) > 0.01) lines.push(`Note: lowest point is z=${s.min[2]}, not on the bed (z=0).`)
  } else {
    lines.push('Render FAILED.')
  }
  for (const error of result.errors) lines.push(`ERROR${error.line ? ` (line ${error.line})` : ''}: ${error.text}`)
  for (const warning of result.warnings.slice(0, 20)) lines.push(`WARNING${warning.line ? ` (line ${warning.line})` : ''}: ${warning.text}`)
  const echoes = result.log.split(/\r?\n/).filter((line) => line.startsWith('ECHO:')).slice(0, 20)
  lines.push(...echoes)
  if (result.ok && result.check) lines.push(describePrintCheck(result.check))
  return lines.join('\n')
}
