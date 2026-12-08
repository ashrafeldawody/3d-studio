import { strToU8, zipSync } from 'fflate'
import type { PrintCheck, PrintObjectDecision, PrintSetup } from '@shared/types'
import { analysePrintability } from '@shared/printability'
import { ObjectDecision, decideObject, describeDecision, objectSettings } from '@shared/printSetup'
import { PaintRule, PaintedTriangle, createPaintIndex, paintTriangleColors } from '@shared/paint'
import { CONTENT_TYPES_XML, Painter, RELS_XML, Triangle, Vec3, colorToHex, escapeXml, meshXml, paintStatesFor, readStl, splitIntoPieces } from './mesh'

const PLATE_GAP = 10
const FALLBACK_SLOT_COLOUR = '#909090'

export interface PrintObjectInput {
  name: string
  filament: number
  copies: number
  parts: { color: string; stl: Uint8Array }[]
}

export interface PrintPaint {
  manual: PaintedTriangle[]
  rules: PaintRule[]
}

export interface ProfileConfig {
  config: Record<string, unknown>
  filamentColours: string[]
}

export interface PrintProjectJob {
  objects: PrintObjectInput[]
  setup: PrintSetup
  colorMap: Record<string, number>
  title: string
  bed: [number, number, number, number]
  paint: PrintPaint | null
  profile: ProfileConfig | null
}

export interface PrintProjectResult {
  archive: Uint8Array
  summary: string
  decisions: PrintObjectDecision[]
}

interface PrintMesh {
  name: string
  filament: number
  copies: number
  parts: { color: string; triangles: Triangle[] }[]
}

export function painterFrom(paint: PrintPaint | null): Painter | null {
  if (!paint || (!paint.manual.length && !paint.rules.length)) return null
  const manual = createPaintIndex(paint.manual)
  return (triangles) => paintTriangleColors(triangles, paint.rules, manual)
}

export function preparePrintMeshes(objects: PrintObjectInput[]): PrintMesh[] {
  return objects.flatMap((object) => {
    const parts = object.parts.map((part) => ({ color: part.color, triangles: readStl(part.stl) }))
    return splitIntoPieces(parts, object.name).map((piece) => ({ name: piece.name, filament: object.filament, copies: object.copies, parts: piece.parts }))
  })
}

export function checkMesh(mesh: PrintMesh): PrintCheck | undefined {
  try {
    const triangles = mesh.parts.flatMap((part) => part.triangles)
    const lowest = triangles.reduce((low, triangle) => Math.min(low, triangle[0][2], triangle[1][2], triangle[2][2]), Infinity)
    return analysePrintability(triangles.map((triangle) => triangle.map((point) => [point[0], point[1], point[2] - lowest]) as Triangle))
  } catch {
    return undefined
  }
}

export function decideMeshes(meshes: PrintMesh[], setup: PrintSetup): ObjectDecision[] {
  const needsCheck = setup.supports === 'auto' || setup.brim === 'auto'
  return meshes.map((mesh) => decideObject(needsCheck ? checkMesh(mesh) : undefined, setup))
}

export function printDecisions(objects: PrintObjectInput[], setup: PrintSetup): PrintObjectDecision[] {
  const meshes = preparePrintMeshes(objects)
  return decideMeshes(meshes, setup).map((decision, index) => ({ name: meshes[index].name, ...decision }))
}

function arrange(footprints: [number, number][], bed: [number, number, number, number]): { positions: [number, number][]; overflow: boolean } {
  const [x0, y0, x1, y1] = bed
  const positions: [number, number][] = []
  let cursorX = x0 + PLATE_GAP
  let cursorY = y0 + PLATE_GAP
  let rowHeight = 0
  for (const [width, depth] of footprints) {
    if (cursorX + width > x1 - PLATE_GAP && cursorX > x0 + PLATE_GAP) {
      cursorX = x0 + PLATE_GAP
      cursorY += rowHeight + PLATE_GAP
      rowHeight = 0
    }
    positions.push([cursorX + width / 2, cursorY + depth / 2])
    cursorX += width + PLATE_GAP
    rowHeight = Math.max(rowHeight, depth)
  }
  if (footprints.length === 1) positions[0] = [(x0 + x1) / 2, (y0 + y1) / 2]
  return { positions, overflow: cursorY + rowHeight > y1 - PLATE_GAP + 0.01 }
}

function bounds(mesh: PrintMesh): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const part of mesh.parts) {
    for (const triangle of part.triangles) {
      for (const point of triangle) {
        for (let axis = 0; axis < 3; axis++) {
          min[axis] = Math.min(min[axis], point[axis])
          max[axis] = Math.max(max[axis], point[axis])
        }
      }
    }
  }
  return { min, max }
}

function filamentSlots(job: PrintProjectJob): { slotOf(color: string, fallback: number): number; colours(): string[] } {
  const fixedCount = job.profile ? Math.max(1, job.profile.filamentColours.length) : 0
  const assigned = new Map<string, number>(Object.entries(job.colorMap).filter(([, slot]) => slot >= 1))
  const slotColours = new Map<number, string>()
  for (const [color, slot] of assigned) if (!slotColours.has(slot)) slotColours.set(slot, colorToHex(color) ?? FALLBACK_SLOT_COLOUR)
  const slotOf = (color: string, fallback: number): number => {
    const known = color ? assigned.get(color) : undefined
    if (known) return fixedCount ? Math.min(known, fixedCount) : known
    if (fixedCount || !color) return Math.min(Math.max(1, fallback), fixedCount || Infinity)
    const next = Math.max(0, ...assigned.values()) + 1
    assigned.set(color, next)
    slotColours.set(next, colorToHex(color) ?? FALLBACK_SLOT_COLOUR)
    return next
  }
  const colours = (): string[] => {
    if (job.profile) return job.profile.filamentColours
    const count = Math.max(1, ...slotColours.keys())
    return Array.from({ length: count }, (_, index) => slotColours.get(index + 1) ?? FALLBACK_SLOT_COLOUR)
  }
  return { slotOf, colours }
}

export function buildPrintProject(job: PrintProjectJob): PrintProjectResult {
  const meshes = preparePrintMeshes(job.objects)
  if (!meshes.length) throw new Error('There is nothing to print: the model is empty.')
  const decisions = decideMeshes(meshes, job.setup)
  const painter = painterFrom(job.paint)
  const slots = filamentSlots(job)
  const placed = meshes.flatMap((mesh, meshIndex) => {
    const { min, max } = bounds(mesh)
    const offset: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]]
    return Array.from({ length: Math.max(1, mesh.copies) }, () => ({ mesh, meshIndex, offset, footprint: [max[0] - min[0], max[1] - min[1]] as [number, number] }))
  })
  const { positions, overflow } = arrange(
    placed.map((item) => item.footprint),
    job.bed
  )
  const resources: string[] = []
  const buildItems: string[] = []
  const settingsXml: string[] = []
  const plateXml: string[] = []
  let nextId = 2
  placed.forEach((item, index) => {
    const name = escapeXml(item.mesh.name)
    const parts = item.mesh.parts.filter((part) => part.triangles.length)
    const components: string[] = []
    const partXml: string[] = []
    for (const part of parts) {
      const partId = nextId++
      const slot = slots.slotOf(part.color, item.mesh.filament)
      const partName = parts.length > 1 && part.color ? escapeXml(`${item.mesh.name} (${part.color})`) : name
      const paintStates = paintStatesFor(part.triangles, part.color, painter, (color) => slots.slotOf(color, slot))
      resources.push(`<object id="${partId}" name="${partName}" type="model" pid="1" pindex="${slot - 1}">${meshXml(part.triangles, item.offset, paintStates)}</object>`)
      components.push(`<component objectid="${partId}"/>`)
      partXml.push(
        [`    <part id="${partId}" subtype="normal_part">`, `      <metadata key="name" value="${partName}"/>`, `      <metadata key="extruder" value="${slot}"/>`, '    </part>'].join('\n')
      )
    }
    const objectId = nextId++
    resources.push(`<object id="${objectId}" name="${name}" type="model"><components>${components.join('')}</components></object>`)
    const [x, y] = positions[index]
    buildItems.push(`<item objectid="${objectId}" transform="1 0 0 0 1 0 0 0 1 ${x.toFixed(3)} ${y.toFixed(3)} 0" printable="1"/>`)
    const settings = objectSettings(decisions[item.meshIndex], job.setup)
    settingsXml.push(
      [
        `  <object id="${objectId}">`,
        `    <metadata key="name" value="${name}"/>`,
        `    <metadata key="extruder" value="${slots.slotOf(parts[0]?.color ?? '', item.mesh.filament)}"/>`,
        ...Object.entries(settings).map(([key, value]) => `    <metadata key="${escapeXml(key)}" value="${escapeXml(value)}"/>`),
        ...partXml,
        '  </object>'
      ].join('\n')
    )
    plateXml.push(`    <model_instance>\n      <metadata key="object_id" value="${objectId}"/>\n      <metadata key="instance_id" value="0"/>\n    </model_instance>`)
  })
  const materials = `<basematerials id="1">${slots
    .colours()
    .map((colour, index) => `<base name="Filament ${index + 1}" displaycolor="${(colorToHex(colour) ?? FALLBACK_SLOT_COLOUR).toUpperCase()}FF"/>`)
    .join('')}</basematerials>`
  const model =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" ' +
    'xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">\n' +
    '<metadata name="Application">BambuStudio-01.10.00.00</metadata>\n' +
    '<metadata name="BambuStudio:3mfVersion">1</metadata>\n' +
    `<metadata name="Title">${escapeXml(job.title)}</metadata>\n` +
    `<resources>\n${materials}\n${resources.join('\n')}\n</resources>\n<build>\n${buildItems.join('\n')}\n</build>\n</model>\n`
  const modelSettings =
    '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n' +
    settingsXml.join('\n') +
    '\n  <plate>\n    <metadata key="plater_id" value="1"/>\n    <metadata key="locked" value="false"/>\n' +
    plateXml.join('\n') +
    '\n  </plate>\n</config>\n'
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(CONTENT_TYPES_XML),
    '_rels/.rels': strToU8(RELS_XML),
    '3D/3dmodel.model': strToU8(model),
    'Metadata/model_settings.config': strToU8(modelSettings)
  }
  if (job.profile) files['Metadata/project_settings.config'] = strToU8(JSON.stringify(job.profile.config, null, 4))
  const plate = `${(job.bed[2] - job.bed[0]).toFixed(0)} x ${(job.bed[3] - job.bed[1]).toFixed(0)} mm`
  const notes = meshes.map((mesh, index) => describeDecision(mesh.name, decisions[index]))
  const summary = `${placed.length} object(s) on a ${plate} plate${overflow ? ' (they may not all fit on one plate)' : ''}. ${notes.join('; ')}.`
  return {
    archive: zipSync(files),
    summary,
    decisions: meshes.map((mesh, index) => ({ name: mesh.name, ...decisions[index] }))
  }
}
