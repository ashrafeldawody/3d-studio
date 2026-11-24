import { app, nativeImage, net } from 'electron'
import type { NativeImage } from 'electron'
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'fs'
import { join } from 'path'
import * as ort from 'onnxruntime-node'
import type { OutlineProgress, OutlineResult, VectorArtwork } from '@shared/types'
import { artworkFromPaints, boundsOf, dedupe, polygonCode, signedArea, type Point } from '@shared/artworkLibrary'

export type OutlineProgressCallback = (progress: OutlineProgress) => void

const MODEL = {
  file: 'isnet-general-use.onnx',
  url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx',
  bytes: 178648008,
  size: 1024,
  mean: [0.485, 0.456, 0.406]
}

export const OUTLINE_MODEL_MB = Math.round(MODEL.bytes / 1048576)

const SOURCE_LIMIT = 1024
const TRACE_LIMIT = 800
const PREVIEW_LIMIT = 220
const SIMPLIFY_TOLERANCE = 0.7
const RED_PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='

interface Size {
  width: number
  height: number
}

interface Raster extends Size {
  rgba: Uint8Array
}

let queue: Promise<unknown> = Promise.resolve()

export function traceOutline(source: Buffer, fileName: string, onProgress?: OutlineProgressCallback): Promise<OutlineResult> {
  const run = queue.then(() => trace(source, fileName, onProgress))
  queue = run.catch(() => undefined)
  return run
}

async function trace(source: Buffer, fileName: string, onProgress?: OutlineProgressCallback): Promise<OutlineResult> {
  const image = nativeImage.createFromBuffer(source)
  if (image.isEmpty()) throw new Error(`${fileName} is not a picture the app can read.`)
  const original = image.getSize()
  const working = image.resize({ ...fit(original, SOURCE_LIMIT), quality: 'best' })
  const raster = rasterOf(working)
  const traceSize = fit(raster, TRACE_LIMIT)
  const direct = alphaMask(raster) ?? plainBackgroundMask(raster)
  const probabilities = direct
    ? resample(direct, raster.width, raster.height, traceSize)
    : resample(await modelMask(working, onProgress), MODEL.size, MODEL.size, traceSize)
  const cleaned = cleanMask(threshold(probabilities), traceSize.width, traceSize.height)
  if (!cleaned.pieces) throw new Error(`No clear subject was found in ${fileName}.`)
  const rings = traceRings(cleaned.mask, traceSize.width, traceSize.height)
  if (!rings.length) throw new Error(`No clear subject was found in ${fileName}.`)
  const warnings = cleaned.pieces > 1 ? [`The outline is made of ${cleaned.pieces} separate pieces.`] : []
  return { artwork: artworkFromRings(rings, fileName, warnings), preview: previewOf(working, cleaned.mask, traceSize), pieces: cleaned.pieces }
}

const fit = (size: Size, limit: number): Size => {
  const scale = Math.min(1, limit / Math.max(size.width, size.height, 1))
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }
}

let bitmapSwapsChannels: boolean | null = null

function swapsChannels(): boolean {
  if (bitmapSwapsChannels === null) bitmapSwapsChannels = nativeImage.createFromDataURL(RED_PIXEL_PNG).toBitmap()[0] !== 255
  return bitmapSwapsChannels
}

function rasterOf(image: NativeImage): Raster {
  const { width, height } = image.getSize()
  const rgba = new Uint8Array(image.toBitmap())
  if (swapsChannels()) {
    for (let index = 0; index < rgba.length; index += 4) {
      const blue = rgba[index]
      rgba[index] = rgba[index + 2]
      rgba[index + 2] = blue
    }
  }
  return { width, height, rgba }
}

function alphaMask(raster: Raster): Float32Array | null {
  const total = raster.width * raster.height
  let clear = 0
  let solid = 0
  for (let index = 3; index < raster.rgba.length; index += 4) {
    const alpha = raster.rgba[index]
    if (alpha < 16) clear++
    else if (alpha > 240) solid++
  }
  if (clear < total * 0.02 || solid < total * 0.01) return null
  const mask = new Float32Array(total)
  for (let index = 0; index < total; index++) mask[index] = raster.rgba[index * 4 + 3] / 255
  return mask
}

function plainBackgroundMask(raster: Raster): Float32Array | null {
  const { width, height, rgba } = raster
  const total = width * height
  const border: number[] = []
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x < 2 || y < 2 || x >= width - 2 || y >= height - 2) border.push(y * width + x)
    }
  }
  const mean = [0, 0, 0]
  for (const index of border) for (let channel = 0; channel < 3; channel++) mean[channel] += rgba[index * 4 + channel]
  for (let channel = 0; channel < 3; channel++) mean[channel] /= border.length
  const distanceToMean = (index: number): number =>
    Math.hypot(rgba[index * 4] - mean[0], rgba[index * 4 + 1] - mean[1], rgba[index * 4 + 2] - mean[2])
  let variance = 0
  for (const index of border) variance += distanceToMean(index) ** 2
  if (Math.sqrt(variance / border.length) > 10) return null
  const background = new Uint8Array(total)
  const stack: number[] = []
  const visit = (index: number): void => {
    if (background[index] || distanceToMean(index) > 30) return
    background[index] = 1
    stack.push(index)
  }
  for (const index of border) visit(index)
  while (stack.length) {
    const index = stack.pop()!
    const x = index % width
    if (x > 0) visit(index - 1)
    if (x < width - 1) visit(index + 1)
    if (index >= width) visit(index - width)
    if (index < total - width) visit(index + width)
  }
  let subject = 0
  for (let index = 0; index < total; index++) if (!background[index]) subject++
  const ratio = subject / total
  if (ratio < 0.005 || ratio > 0.9) return null
  const mask = new Float32Array(total)
  for (let index = 0; index < total; index++) mask[index] = background[index] ? 0 : 1
  return mask
}

let sessionPromise: Promise<ort.InferenceSession> | null = null

function loadSession(onProgress?: OutlineProgressCallback): Promise<ort.InferenceSession> {
  if (!sessionPromise) {
    sessionPromise = ensureModel(onProgress)
      .then((file) => ort.InferenceSession.create(file, { executionProviders: ['cpu'], graphOptimizationLevel: 'all' }))
      .catch((error) => {
        sessionPromise = null
        throw error
      })
  }
  return sessionPromise
}

export function outlineModelReady(): boolean {
  const file = join(app.getPath('userData'), 'models', MODEL.file)
  return existsSync(file) && statSync(file).size === MODEL.bytes
}

async function ensureModel(onProgress?: OutlineProgressCallback): Promise<string> {
  const folder = join(app.getPath('userData'), 'models')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, MODEL.file)
  if (existsSync(file) && statSync(file).size === MODEL.bytes) return file
  onProgress?.({ phase: 'download', percent: 0 })
  const response = await net.fetch(MODEL.url)
  if (!response.ok || !response.body) {
    throw new Error(`Could not download the outline model (HTTP ${response.status}). Check the internet connection and try again.`)
  }
  const total = Number(response.headers.get('content-length')) || MODEL.bytes
  const partial = `${file}.part`
  const output = createWriteStream(partial)
  const reader = response.body.getReader()
  let received = 0
  let lastPercent = -1
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.length
      if (!output.write(Buffer.from(value))) await new Promise<void>((resolve) => output.once('drain', resolve))
      const percent = Math.min(99, Math.floor((received / total) * 100))
      if (percent !== lastPercent) {
        lastPercent = percent
        onProgress?.({ phase: 'download', percent })
      }
    }
    await new Promise<void>((resolve, reject) => {
      output.on('error', reject)
      output.end(resolve)
    })
  } catch (error) {
    output.destroy()
    removeQuietly(partial)
    throw error
  }
  if (received !== MODEL.bytes) {
    removeQuietly(partial)
    throw new Error('The outline model download was incomplete. Try again.')
  }
  renameSync(partial, file)
  onProgress?.({ phase: 'download', percent: 100 })
  return file
}

function removeQuietly(file: string): void {
  try {
    unlinkSync(file)
  } catch {
    return
  }
}

async function modelMask(image: NativeImage, onProgress?: OutlineProgressCallback): Promise<Float32Array> {
  const session = await loadSession(onProgress)
  onProgress?.({ phase: 'trace', percent: 0 })
  const square = rasterOf(image.resize({ width: MODEL.size, height: MODEL.size, quality: 'best' }))
  const area = MODEL.size * MODEL.size
  const input = new Float32Array(3 * area)
  for (let index = 0; index < area; index++) {
    for (let channel = 0; channel < 3; channel++) input[channel * area + index] = square.rgba[index * 4 + channel] / 255 - MODEL.mean[channel]
  }
  const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, MODEL.size, MODEL.size]) }
  const results = await session.run(feeds)
  const data = results[session.outputNames[0]].data as Float32Array
  let min = Infinity
  let max = -Infinity
  for (let index = 0; index < area; index++) {
    min = Math.min(min, data[index])
    max = Math.max(max, data[index])
  }
  const range = max - min || 1
  const mask = new Float32Array(area)
  for (let index = 0; index < area; index++) mask[index] = (data[index] - min) / range
  onProgress?.({ phase: 'trace', percent: 100 })
  return mask
}

function resample(source: Float32Array, sourceWidth: number, sourceHeight: number, target: Size): Float32Array {
  const { width, height } = target
  const result = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    const sy = Math.min(sourceHeight - 1, Math.max(0, ((y + 0.5) * sourceHeight) / height - 0.5))
    const y0 = Math.floor(sy)
    const y1 = Math.min(sourceHeight - 1, y0 + 1)
    const fy = sy - y0
    for (let x = 0; x < width; x++) {
      const sx = Math.min(sourceWidth - 1, Math.max(0, ((x + 0.5) * sourceWidth) / width - 0.5))
      const x0 = Math.floor(sx)
      const x1 = Math.min(sourceWidth - 1, x0 + 1)
      const fx = sx - x0
      const top = source[y0 * sourceWidth + x0] * (1 - fx) + source[y0 * sourceWidth + x1] * fx
      const bottom = source[y1 * sourceWidth + x0] * (1 - fx) + source[y1 * sourceWidth + x1] * fx
      result[y * width + x] = top * (1 - fy) + bottom * fy
    }
  }
  return result
}

function threshold(probabilities: Float32Array): Uint8Array {
  const mask = new Uint8Array(probabilities.length)
  for (let index = 0; index < probabilities.length; index++) mask[index] = probabilities[index] >= 0.5 ? 1 : 0
  return mask
}

function dilate(mask: Uint8Array, width: number, height: number): Uint8Array {
  const result = new Uint8Array(mask)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= height) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx >= 0 && nx < width) result[ny * width + nx] = 1
        }
      }
    }
  }
  return result
}

function erode(mask: Uint8Array, width: number, height: number): Uint8Array {
  const inverted = new Uint8Array(mask.length)
  for (let index = 0; index < mask.length; index++) inverted[index] = mask[index] ? 0 : 1
  const grown = dilate(inverted, width, height)
  const result = new Uint8Array(mask.length)
  for (let index = 0; index < mask.length; index++) result[index] = grown[index] ? 0 : 1
  for (let x = 0; x < width; x++) {
    result[x] = 0
    result[(height - 1) * width + x] = 0
  }
  for (let y = 0; y < height; y++) {
    result[y * width] = 0
    result[y * width + width - 1] = 0
  }
  return result
}

interface Components {
  labels: Int32Array
  areas: number[]
  touchesBorder: boolean[]
}

function labelComponents(mask: Uint8Array, width: number, height: number, value: number): Components {
  const labels = new Int32Array(mask.length)
  const areas: number[] = []
  const touchesBorder: boolean[] = []
  const stack: number[] = []
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== value || labels[start]) continue
    const label = areas.length + 1
    let area = 0
    let border = false
    labels[start] = label
    stack.push(start)
    while (stack.length) {
      const index = stack.pop()!
      area++
      const x = index % width
      const y = (index - x) / width
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) border = true
      const neighbours = [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, y > 0 ? index - width : -1, y < height - 1 ? index + width : -1]
      for (const next of neighbours) {
        if (next < 0 || labels[next] || mask[next] !== value) continue
        labels[next] = label
        stack.push(next)
      }
    }
    areas.push(area)
    touchesBorder.push(border)
  }
  return { labels, areas, touchesBorder }
}

function cleanMask(binary: Uint8Array, width: number, height: number): { mask: Uint8Array; pieces: number } {
  const closed = erode(dilate(binary, width, height), width, height)
  const mask = dilate(erode(closed, width, height), width, height)
  const foreground = labelComponents(mask, width, height, 1)
  const largest = foreground.areas.reduce((best, area) => Math.max(best, area), 0)
  if (!largest) return { mask, pieces: 0 }
  const keep = foreground.areas.map((area) => area >= Math.max(40, largest * 0.02))
  let subjectArea = 0
  for (let index = 0; index < mask.length; index++) {
    if (!mask[index]) continue
    if (keep[foreground.labels[index] - 1]) subjectArea++
    else mask[index] = 0
  }
  const background = labelComponents(mask, width, height, 0)
  const fill = background.areas.map((area, index) => !background.touchesBorder[index] && area < Math.max(30, subjectArea * 0.004))
  for (let index = 0; index < mask.length; index++) {
    if (!mask[index] && fill[background.labels[index] - 1]) mask[index] = 1
  }
  return { mask, pieces: keep.filter(Boolean).length }
}

const EDGE_SEGMENTS: [number, number][][] = [
  [],
  [[3, 2]],
  [[2, 1]],
  [[3, 1]],
  [[0, 1]],
  [[0, 1], [3, 2]],
  [[0, 2]],
  [[0, 3]],
  [[0, 3]],
  [[0, 2]],
  [[0, 3], [2, 1]],
  [[0, 1]],
  [[3, 1]],
  [[2, 1]],
  [[3, 2]],
  []
]

function traceRings(mask: Uint8Array, width: number, height: number): Point[][] {
  const stride = 2 * (width + 2)
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= width || y >= height ? 0 : mask[y * width + x])
  const vertexKey = (cellX: number, cellY: number, edge: number): number => {
    const kx = 2 * cellX + 2 + (edge === 0 || edge === 2 ? 1 : edge === 1 ? 2 : 0)
    const ky = 2 * cellY + 2 + (edge === 1 || edge === 3 ? 1 : edge === 2 ? 2 : 0)
    return ky * stride + kx
  }
  const ends: number[] = []
  const adjacency = new Map<number, number[]>()
  const connect = (vertex: number, segment: number): void => {
    const list = adjacency.get(vertex)
    if (list) list.push(segment)
    else adjacency.set(vertex, [segment])
  }
  for (let cellY = -1; cellY < height; cellY++) {
    for (let cellX = -1; cellX < width; cellX++) {
      const code = at(cellX, cellY) * 8 + at(cellX + 1, cellY) * 4 + at(cellX + 1, cellY + 1) * 2 + at(cellX, cellY + 1)
      for (const [from, to] of EDGE_SEGMENTS[code]) {
        const segment = ends.length / 2
        const a = vertexKey(cellX, cellY, from)
        const b = vertexKey(cellX, cellY, to)
        ends.push(a, b)
        connect(a, segment)
        connect(b, segment)
      }
    }
  }
  const pointOf = (vertex: number): Point => [((vertex % stride) - 2) / 2, (Math.floor(vertex / stride) - 2) / 2]
  const used = new Uint8Array(ends.length / 2)
  const rings: Point[][] = []
  for (let start = 0; start < used.length; start++) {
    if (used[start]) continue
    const ring: Point[] = []
    const origin = ends[start * 2]
    let segment = start
    let vertex = origin
    while (true) {
      used[segment] = 1
      vertex = ends[segment * 2] === vertex ? ends[segment * 2 + 1] : ends[segment * 2]
      ring.push(pointOf(vertex))
      if (vertex === origin) break
      const pair = adjacency.get(vertex) ?? []
      const next = pair[0] === segment ? pair[1] : pair[0]
      if (next === undefined || used[next]) break
      segment = next
    }
    const simplified = dedupe(simplifyClosed(smooth(ring), SIMPLIFY_TOLERANCE))
    if (simplified.length >= 3 && Math.abs(signedArea(simplified)) >= 2) rings.push(simplified)
  }
  return rings
}

function smooth(ring: Point[]): Point[] {
  const count = ring.length
  if (count < 4) return ring
  return ring.map((point, index) => {
    const previous = ring[(index + count - 1) % count]
    const next = ring[(index + 1) % count]
    return [previous[0] * 0.25 + point[0] * 0.5 + next[0] * 0.25, previous[1] * 0.25 + point[1] * 0.5 + next[1] * 0.25]
  })
}

function simplifyClosed(ring: Point[], tolerance: number): Point[] {
  if (ring.length < 4) return ring
  let far = 0
  let farthest = -1
  for (let index = 1; index < ring.length; index++) {
    const d = Math.hypot(ring[index][0] - ring[0][0], ring[index][1] - ring[0][1])
    if (d > farthest) {
      farthest = d
      far = index
    }
  }
  const first = simplifyOpen(ring.slice(0, far + 1), tolerance)
  const second = simplifyOpen([...ring.slice(far), ring[0]], tolerance)
  return [...first.slice(0, -1), ...second.slice(0, -1)]
}

function simplifyOpen(points: Point[], tolerance: number): Point[] {
  const last = points.length - 1
  if (last < 2) return points
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[last] = 1
  const stack: [number, number][] = [[0, last]]
  while (stack.length) {
    const [from, to] = stack.pop()!
    let maxDistance = 0
    let split = -1
    for (let index = from + 1; index < to; index++) {
      const d = segmentDistance(points[index], points[from], points[to])
      if (d > maxDistance) {
        maxDistance = d
        split = index
      }
    }
    if (split !== -1 && maxDistance > tolerance) {
      keep[split] = 1
      stack.push([from, split], [split, to])
    }
  }
  return points.filter((_, index) => keep[index])
}

function segmentDistance(point: Point, start: Point, end: Point): number {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) return Math.hypot(point[0] - start[0], point[1] - start[1])
  const t = Math.max(0, Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lengthSquared))
  return Math.hypot(point[0] - (start[0] + t * dx), point[1] - (start[1] + t * dy))
}

function artworkFromRings(rings: Point[][], fileName: string, warnings: string[]): VectorArtwork {
  const paint = { color: '#ffffff', code: polygonCode(rings), bounds: boundsOf(rings.flat(), 0) }
  return { ...artworkFromPaints([paint], fileName, warnings), traced: true }
}

function previewOf(image: NativeImage, mask: Uint8Array, size: Size): string {
  const raster = rasterOf(image.resize({ ...size, quality: 'best' }))
  const pixels = Buffer.alloc(size.width * size.height * 4)
  const swap = swapsChannels()
  for (let index = 0; index < mask.length; index++) {
    const offset = index * 4
    const [red, green, blue] = mask[index] ? [raster.rgba[offset], raster.rgba[offset + 1], raster.rgba[offset + 2]] : [27, 30, 34]
    pixels[offset] = swap ? blue : red
    pixels[offset + 1] = green
    pixels[offset + 2] = swap ? red : blue
    pixels[offset + 3] = 255
  }
  return nativeImage.createFromBitmap(pixels, size).resize({ ...fit(size, PREVIEW_LIMIT), quality: 'best' }).toDataURL()
}
