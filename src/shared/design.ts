import { formatNumber } from './scad'

export type DesignValue = number | string | boolean
export type DesignFace = 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right' | 'inside'
export type DesignSide = 'left' | 'right' | 'front' | 'back'

export interface DesignRepeat {
  columns?: DesignValue
  rows?: DesignValue
  spacing?: DesignValue | DesignValue[]
  around?: DesignValue
  radius?: DesignValue
}

export interface DesignPart {
  id?: string
  shape: string
  color?: string
  piece?: string
  cut?: boolean
  on?: string
  face?: DesignFace
  offset?: DesignValue[]
  position?: DesignValue[]
  rotate?: DesignValue | DesignValue[]
  beside?: string
  side?: DesignSide
  gap?: DesignValue
  repeat?: DesignRepeat
  mirror?: boolean
  [arg: string]: unknown
}

export interface DesignSpec {
  name?: string
  parameters?: Record<string, DesignValue>
  parts: DesignPart[]
}

export interface CompiledDesign {
  code: string
  pieces: string[]
}

export class DesignError extends Error {}

type Vec3 = [string, string, string]

interface ShapeArg {
  name: string
  fallback?: DesignValue
  text?: boolean
  vector?: number
}

interface ShapeDefinition {
  args: ShapeArg[]
  module: string
  call?: (values: Record<string, string>) => string
  size: (values: Record<string, string>) => Vec3
  cutter?: boolean
  floor?: string
  wall?: (values: Record<string, string>) => string
  pointsBack?: boolean
  mounted?: { call: (values: Record<string, string>, call: string) => string; size: (values: Record<string, string>) => Vec3 }
  summary: string
}

const sizeOf = (values: Record<string, string>): Vec3 => [values.size_0, values.size_1, values.size_2]
const round = (diameter: string, height: string): Vec3 => [diameter, diameter, height]

export const DESIGN_SHAPES: Record<string, ShapeDefinition> = {
  box: {
    args: [{ name: 'size', vector: 3 }, { name: 'radius', fallback: 0 }, { name: 'chamfer', fallback: 0 }],
    module: 'rounded_box',
    call: (v) => (v.chamfer !== '0' ? `chamfered_box(${v.size}, ${v.chamfer})` : `rounded_box(${v.size}, ${v.radius})`),
    size: sizeOf,
    summary: 'size [width, depth, height]; optional radius (rounded vertical corners) or chamfer (bevelled edges)'
  },
  cylinder: {
    args: [{ name: 'diameter' }, { name: 'height' }],
    module: 'cylinder',
    call: (v) => `cylinder(d = ${v.diameter}, h = ${v.height}, $fn = 64)`,
    size: (v) => round(v.diameter, v.height),
    summary: 'diameter, height'
  },
  cone: {
    args: [{ name: 'bottom_diameter' }, { name: 'top_diameter', fallback: 0 }, { name: 'height' }],
    module: 'cone',
    size: (v) => [`max(${v.bottom_diameter}, ${v.top_diameter})`, `max(${v.bottom_diameter}, ${v.top_diameter})`, v.height],
    summary: 'bottom_diameter, top_diameter, height'
  },
  tube: {
    args: [{ name: 'outer_diameter' }, { name: 'inner_diameter' }, { name: 'height' }],
    module: 'tube',
    wall: (v) => `(${v.outer_diameter} - ${v.inner_diameter}) / 2`,
    size: (v) => round(v.outer_diameter, v.height),
    summary: 'outer_diameter, inner_diameter, height (a pipe or ring)'
  },
  ball: {
    args: [{ name: 'diameter' }],
    module: 'ball',
    size: (v) => round(v.diameter, v.diameter),
    summary: 'diameter (a full sphere resting on its bottom)'
  },
  dome: {
    args: [{ name: 'diameter' }],
    module: 'dome',
    size: (v) => round(v.diameter, `${v.diameter} / 2`),
    summary: 'diameter (half a sphere, flat side down)'
  },
  prism: {
    args: [{ name: 'sides' }, { name: 'diameter' }, { name: 'height' }],
    module: 'prism',
    size: (v) => round(v.diameter, v.height),
    summary: 'sides (6 = hexagon), diameter, height'
  },
  wedge: {
    args: [{ name: 'size', vector: 3 }],
    module: 'wedge',
    call: (v) => `wedge(${v.size}[0], ${v.size}[1], ${v.size}[2])`,
    size: sizeOf,
    summary: 'size [width, depth, height]; a ramp, tall at the back (+y) and thin at the front, for stands, ramps and sloped faces'
  },
  container: {
    args: [{ name: 'size', vector: 3 }, { name: 'wall', fallback: 2 }, { name: 'floor', fallback: 1.6 }, { name: 'radius', fallback: 3 }],
    module: 'container',
    size: sizeOf,
    floor: 'floor',
    wall: (v) => v.wall,
    summary: 'size [width, depth, height] outside; wall, floor, radius. An open box, cup or bin'
  },
  lid: {
    args: [
      { name: 'size', vector: 3 },
      { name: 'wall', fallback: 2 },
      { name: 'top', fallback: 1.6 },
      { name: 'lip', fallback: 4 },
      { name: 'radius', fallback: 3 },
      { name: 'clearance', fallback: 0.2 }
    ],
    module: 'container_lid',
    size: (v) => [v.size_0, v.size_1, `${v.top} + ${v.lip}`],
    summary: 'the same size, wall and radius as its container; prints upside down with the lip pointing up'
  },
  tray: {
    args: [
      { name: 'size', vector: 3 },
      { name: 'columns', fallback: 2 },
      { name: 'rows', fallback: 1 },
      { name: 'wall', fallback: 1.6 },
      { name: 'floor', fallback: 1.2 },
      { name: 'radius', fallback: 3 }
    ],
    module: 'tray',
    size: sizeOf,
    floor: 'floor',
    wall: (v) => v.wall,
    summary: 'size, columns, rows, wall, floor, radius. An open box split into compartments'
  },
  standoff: {
    args: [{ name: 'height' }, { name: 'outer_diameter', fallback: 7 }, { name: 'hole_diameter', fallback: 2.6 }],
    module: 'standoff',
    size: (v) => round(v.outer_diameter, v.height),
    summary: 'height, outer_diameter, hole_diameter (a post for a screw, e.g. to hold a circuit board)'
  },
  text: {
    args: [{ name: 'text', text: true }, { name: 'size', fallback: 10 }, { name: 'height', fallback: 1 }, { name: 'font', fallback: 'Liberation Sans:style=Bold', text: true }],
    module: 'raised_text',
    size: (v) => [`len(${v.text}) * ${v.size} * 0.72`, v.size, v.height],
    summary: 'text, size (letter height), height (how far it sticks out); with "cut": true it is engraved instead'
  },
  keyring_tab: {
    args: [{ name: 'hole_diameter', fallback: 5 }, { name: 'thickness', fallback: 3 }, { name: 'wall', fallback: 3 }],
    module: 'keyring_tab',
    pointsBack: true,
    size: (v) => [`${v.hole_diameter} + 2 * ${v.wall}`, `(${v.hole_diameter} + 2 * ${v.wall}) * 1.5`, v.thickness],
    summary: 'hole_diameter, thickness, wall (a rounded tab with a hole for a key ring, hole towards +y)'
  },
  hook: {
    args: [{ name: 'width' }, { name: 'reach', fallback: 25 }, { name: 'height', fallback: 40 }, { name: 'thickness', fallback: 4 }, { name: 'lip', fallback: 10 }],
    module: 'hook',
    size: (v) => [v.width, `${v.reach} + ${v.thickness}`, v.height],
    mounted: {
      call: (v, call) => `translate([0, -${wrap(v.height)} / 2, (${v.reach} + ${v.thickness}) / 2]) rotate([-90, 0, 0]) ${call}`,
      size: (v) => [v.width, v.height, `${v.reach} + ${v.thickness}`]
    },
    summary: 'width, reach, height, thickness, lip. A J-shaped hook. On its own it lies on its side for printing; put "on" the front, back, left or right face of a part, its back plate sits on that face with the arm pointing out and the lip up'
  },
  hole: {
    args: [{ name: 'diameter' }, { name: 'depth', fallback: 'through' }],
    module: 'hole',
    size: (v) => round(v.diameter, v.depth),
    cutter: true,
    summary: 'diameter, depth (a number or "through"); always removes material'
  },
  slot: {
    args: [{ name: 'length' }, { name: 'width' }, { name: 'depth', fallback: 'through' }],
    module: 'slot_hole',
    size: (v) => [v.length, v.width, v.depth],
    cutter: true,
    summary: 'length, width, depth (a rounded slot along x); always removes material'
  }
}

const FACES: Record<DesignFace, { rotate: string; center: (at: string, size: string, floor: string) => Vec3 }> = {
  top: { rotate: '[0, 0, 0]', center: (a, s) => [`${a}[0]`, `${a}[1]`, `${a}[2] + ${s}[2]`] },
  inside: { rotate: '[0, 0, 0]', center: (a, _s, f) => [`${a}[0]`, `${a}[1]`, `${a}[2] + ${f}`] },
  bottom: { rotate: '[180, 0, 0]', center: (a) => [`${a}[0]`, `${a}[1]`, `${a}[2]`] },
  front: { rotate: '[90, 0, 0]', center: (a, s) => [`${a}[0]`, `${a}[1] - ${s}[1] / 2`, `${a}[2] + ${s}[2] / 2`] },
  back: { rotate: '[90, 0, 180]', center: (a, s) => [`${a}[0]`, `${a}[1] + ${s}[1] / 2`, `${a}[2] + ${s}[2] / 2`] },
  left: { rotate: '[90, 0, -90]', center: (a, s) => [`${a}[0] - ${s}[0] / 2`, `${a}[1]`, `${a}[2] + ${s}[2] / 2`] },
  right: { rotate: '[90, 0, 90]', center: (a, s) => [`${a}[0] + ${s}[0] / 2`, `${a}[1]`, `${a}[2] + ${s}[2] / 2`] }
}

const EMBED_MM = 0.05

const THROUGH_AXIS: Record<DesignFace, number> = { top: 2, inside: 2, bottom: 2, front: 1, back: 1, left: 0, right: 0 }

const FUNCTIONS = new Set(['min', 'max', 'abs', 'sqrt', 'sin', 'cos', 'tan', 'round', 'floor', 'ceil', 'len', 'pow', 'PI'])
const MEASURES: Record<string, string> = { width: '_size[0]', depth: '_size[1]', height: '_size[2]', x: '_at[0]', y: '_at[1]', z: '_at[2]' }
const RESERVED = new Set(['part', 'true', 'false', 'undef', ...FUNCTIONS])

const isName = (value: string): boolean => /^[A-Za-z_]\w*$/.test(value)

interface PlacedPart {
  id: string
  index: number
  part: DesignPart
  shape: ShapeDefinition
  values: Record<string, string>
  floor: string
  piece: string
  transform: string
  local: string
  call: string
  cuts: string[]
}

class Compiler {
  private parameters: Record<string, DesignValue>
  private placed = new Map<string, PlacedPart>()
  private order: PlacedPart[] = []
  private everything: PlacedPart[] = []
  private looseCuts: { piece: string; text: string }[] = []
  private lines: string[] = []

  constructor(private spec: DesignSpec) {
    this.parameters = spec.parameters ?? {}
  }

  compile(): CompiledDesign {
    if (!Array.isArray(this.spec.parts) || !this.spec.parts.length) throw new DesignError('The design needs a "parts" list with at least one part.')
    for (const name of Object.keys(this.parameters)) {
      if (!isName(name) || RESERVED.has(name)) throw new DesignError(`Parameter "${name}" is not a usable name. Use letters, digits and underscores, like box_width.`)
    }
    this.spec.parts.forEach((part, index) => this.place(part, index))
    const pieces = [...new Set(this.order.map((entry) => entry.piece).concat(this.looseCuts.map((cut) => cut.piece)))]
    const header = ['use <lib/shapes.scad>', '']
    if (pieces.length > 1) header.push(`part = "all";`, '')
    const parameterLines = Object.entries(this.parameters).map(([name, value]) => `${name} = ${this.literal(value, name)};`)
    const body: string[] = []
    for (const entry of this.order) {
      const geometry = `${entry.transform}${entry.local}${entry.call};`
      const coloured = entry.part.color ? `color(${JSON.stringify(entry.part.color)}) ` : ''
      body.push(`module part_${entry.id}() {`)
      if (entry.cuts.length) {
        body.push(`  ${coloured}difference() {`, `    ${geometry}`, ...entry.cuts.map((cut) => `    ${cut}`), '  }')
      } else body.push(`  ${coloured}${geometry}`)
      body.push('}', '')
    }
    for (const piece of pieces) {
      const solids = this.order.filter((entry) => entry.piece === piece && !this.isCut(entry))
      const cuts = this.looseCuts.filter((cut) => cut.piece === piece)
      const calls = solids.map((entry) => `part_${entry.id}();`)
      const geometry = cuts.length ? [`difference() {`, `  union() { ${calls.join(' ')} }`, ...cuts.map((cut) => `  ${cut.text}`), '}'] : calls
      if (pieces.length > 1) body.push(`if (part == "all" || part == ${JSON.stringify(piece)}) {`, ...geometry.map((line) => `  ${line}`), '}')
      else body.push(...geometry)
    }
    const sizes = this.everything.flatMap((entry) => [`${entry.id}_size = ${entry.values.__size};`, `${entry.id}_at = ${entry.values.__at};`])
    const code = [...header, ...parameterLines, '', ...sizes, '', ...body].join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
    return { code, pieces: pieces.length > 1 ? pieces : [] }
  }

  private isCut(entry: PlacedPart): boolean {
    return Boolean(entry.part.cut) || Boolean(entry.shape.cutter)
  }

  private fail(index: number, message: string): never {
    throw new DesignError(`parts[${index}]${this.spec.parts[index]?.id ? ` ("${this.spec.parts[index].id}")` : ''}: ${message}`)
  }

  private literal(value: DesignValue, name: string): string {
    if (typeof value === 'boolean') return String(value)
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new DesignError(`Parameter "${name}" is not a number.`)
      return formatNumber(value)
    }
    const numeric = Number(String(value).replace(/\s*mm$/i, ''))
    if (String(value).trim() !== '' && Number.isFinite(numeric)) return formatNumber(numeric)
    return JSON.stringify(value)
  }

  private expression(value: unknown, where: string, index: number): string {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) this.fail(index, `${where} is not a number.`)
      return formatNumber(value)
    }
    if (typeof value === 'boolean') return String(value)
    if (typeof value !== 'string' || !value.trim()) this.fail(index, `${where} needs a number or a formula like "box_width - 4".`)
    const text = value.trim().replace(/(\d)\s*mm\b/gi, '$1')
    if (/[^\w\s.+\-*/%()<>=!?:,&|]/.test(text)) this.fail(index, `${where} "${value}" has characters a formula cannot use.`)
    return text.replace(/\b([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?/g, (match, name: string, member?: string) => {
      if (member) {
        const target = this.placed.get(name)
        if (!target) this.fail(index, `${where} uses "${match}", but there is no earlier part with id "${name}".`)
        const measure = MEASURES[member]
        if (!measure) this.fail(index, `${where} uses "${match}"; a part only has .width, .depth, .height, .x, .y and .z.`)
        return `${name}${measure}`
      }
      if (name in this.parameters || FUNCTIONS.has(name)) return name
      if (/^\d/.test(name)) return name
      const known = Object.keys(this.parameters)
      this.fail(index, `${where} uses "${name}", which is not a parameter.${known.length ? ` Parameters: ${known.join(', ')}.` : ' Add it to "parameters" first.'}`)
    })
  }

  private vector(value: unknown, length: number, where: string, index: number): string[] {
    if (!Array.isArray(value) || value.length !== length) this.fail(index, `${where} must be a list of ${length} values, like [${length === 3 ? '40, 30, 20' : '0, 0'}].`)
    return value.map((item, position) => this.expression(item, `${where}[${position}]`, index))
  }

  private argument(part: DesignPart, arg: ShapeArg, index: number, throughDepth: string | null, vectorParts: Record<string, string>): string {
    const raw = part[arg.name] ?? arg.fallback
    if (raw === undefined || raw === null) this.fail(index, `the ${part.shape} shape needs "${arg.name}" (${DESIGN_SHAPES[part.shape].summary}).`)
    if (arg.text) {
      const text = String(raw)
      const parameter = this.parameters[text]
      return typeof parameter === 'string' ? text : JSON.stringify(text)
    }
    if (arg.vector) {
      const items = this.vector(raw, arg.vector, `"${arg.name}"`, index)
      items.forEach((item, position) => (vectorParts[`${arg.name}_${position}`] = item))
      return `[${items.join(', ')}]`
    }
    if (raw === 'through') {
      if (!throughDepth) this.fail(index, `"${arg.name}": "through" only works on a part that is "on" another part.`)
      return throughDepth
    }
    return this.expression(raw, `"${arg.name}"`, index)
  }

  private place(part: DesignPart, index: number): void {
    if (!part || typeof part !== 'object') this.fail(index, 'each part must be an object like {"shape": "box", "size": [40, 30, 10]}.')
    const shape = DESIGN_SHAPES[part.shape]
    if (!shape) this.fail(index, `unknown shape "${part.shape}". Shapes: ${Object.keys(DESIGN_SHAPES).join(', ')}.`)
    const id = part.id ?? `${part.shape}_${index + 1}`
    if (!isName(id) || RESERVED.has(id)) this.fail(index, `id "${id}" must use letters, digits and underscores, like front_label.`)
    if (this.placed.has(id) || id in this.parameters) this.fail(index, `id "${id}" is used twice.`)
    const target = part.on ? this.placed.get(part.on) : undefined
    if (part.on && !target) this.fail(index, `"on": "${part.on}" does not match an earlier part. Earlier ids: ${[...this.placed.keys()].join(', ') || 'none'}.`)
    const face: DesignFace = part.face ?? 'top'
    if (!FACES[face]) this.fail(index, `"face" must be one of ${Object.keys(FACES).join(', ')}.`)
    if (face === 'inside' && target && !target.shape.floor) this.fail(index, `"face": "inside" only works on a container or tray.`)
    const cutting = Boolean(part.cut) || Boolean(shape.cutter)
    const through = target ? `${throughLength(target, face)} + 0.02` : null
    const values: Record<string, string> = {}
    const vectorParts: Record<string, string> = {}
    for (const arg of shape.args) values[arg.name] = this.argument(part, arg, index, through, vectorParts)
    Object.assign(values, vectorParts)
    const plainCall = shape.call ? shape.call(values) : `${shape.module}(${shape.args.map((arg) => values[arg.name]).join(', ')})`
    const mounted = target && face !== 'top' && face !== 'inside' && !cutting ? shape.mounted : undefined
    const call = mounted ? mounted.call(values, plainCall) : plainCall
    const local = mounted ? mounted.size(values) : shape.size(values)
    const neighbour = part.beside ? this.placed.get(part.beside) : undefined
    const piece = String(part.piece ?? target?.piece ?? neighbour?.piece ?? 'main')
    let transform = ''
    let localShift = ''
    let at: Vec3
    let size: Vec3 = local
    const [u, v] = part.offset ? this.vector(part.offset, 2, '"offset"', index) : ['0', '0']
    if (target) {
      const center = FACES[face].center(`${target.id}_at`, `${target.id}_size`, target.floor)
      transform = `translate([${center.join(', ')}]) rotate(${FACES[face].rotate}) `
      const sink = cutting && !shape.cutter ? `-${wrap(local[2])}` : shape.cutter && part.depth === 'through' ? '0.01' : cutting ? '0' : `-${EMBED_MM}`
      localShift = `translate([${u}, ${v}, ${sink}]) `
      ;({ at, size } = faceBox(face, center, local, u, v))
    } else if (part.beside) {
      const other = this.placed.get(part.beside)
      if (!other) this.fail(index, `"beside": "${part.beside}" does not match an earlier part.`)
      const side: DesignSide = part.side ?? 'right'
      const gap = part.gap === undefined ? '10' : this.expression(part.gap, '"gap"', index)
      const a = `${other.id}_at`
      const s = `${other.id}_size`
      const turned = shape.pointsBack && (side === 'left' || side === 'right')
      if (turned) size = [local[1], local[0], local[2]]
      const across = wrap(size[0])
      const spots: Record<DesignSide, Vec3> = {
        right: [`${a}[0] + ${s}[0] / 2 + ${gap} + ${across} / 2`, `${a}[1]`, '0'],
        left: [`${a}[0] - ${s}[0] / 2 - ${gap} - ${across} / 2`, `${a}[1]`, '0'],
        back: [`${a}[0]`, `${a}[1] + ${s}[1] / 2 + ${gap} + ${wrap(local[1])} / 2`, '0'],
        front: [`${a}[0]`, `${a}[1] - ${s}[1] / 2 - ${gap} - ${wrap(local[1])} / 2`, '0']
      }
      if (!spots[side]) this.fail(index, '"side" must be left, right, front or back.')
      at = spots[side]
      transform = `translate([${at.join(', ')}]) `
      if (shape.pointsBack) localShift = `rotate([0, 0, ${{ back: 0, left: 90, front: 180, right: -90 }[side]}]) `
    } else {
      at = (part.position ? this.vector(part.position, 3, '"position"', index) : ['0', '0', '0']) as Vec3
      transform = `translate([${at.join(', ')}]) `
      if (cutting && !shape.cutter) localShift = `translate([0, 0, -${wrap(local[2])}]) `
    }
    if (part.rotate !== undefined) {
      const turn = Array.isArray(part.rotate) ? `[${this.vector(part.rotate, 3, '"rotate"', index).join(', ')}]` : `[0, 0, ${this.expression(part.rotate, '"rotate"', index)}]`
      localShift = `${localShift}rotate(${turn}) `
    }
    let repeat = ''
    if (part.repeat) {
      const r = part.repeat
      if (r.around !== undefined) {
        repeat = `place_circle(${this.expression(r.around, '"repeat.around"', index)}, ${this.expression(r.radius ?? 20, '"repeat.radius"', index)}) `
      } else {
        const spacing = Array.isArray(r.spacing)
          ? `[${this.vector(r.spacing, 2, '"repeat.spacing"', index).join(', ')}]`
          : this.expression(r.spacing ?? 20, '"repeat.spacing"', index)
        repeat = `place_grid(${this.expression(r.columns ?? 1, '"repeat.columns"', index)}, ${this.expression(r.rows ?? 1, '"repeat.rows"', index)}, ${spacing}) `
      }
    }
    const mirror = part.mirror ? 'mirror_copy() ' : ''
    const entry: PlacedPart = {
      id,
      index,
      part,
      shape,
      values: { ...values, __size: `[${size.join(', ')}]`, __at: `[${at.join(', ')}]` },
      floor: shape.floor ? values[shape.floor] : '0',
      piece,
      transform: `${transform}${mirror}${repeat}`,
      local: localShift,
      call,
      cuts: []
    }
    this.placed.set(id, entry)
    this.everything.push(entry)
    if (cutting) {
      const text = `${entry.transform}${entry.local}${entry.call};`
      if (target) target.cuts.push(text)
      else this.looseCuts.push({ piece, text })
      return
    }
    this.order.push(entry)
  }
}

function throughLength(target: PlacedPart, face: DesignFace): string {
  if (face === 'inside' || (face === 'bottom' && target.shape.floor)) return target.floor
  if (target.shape.wall && face !== 'top') return wrap(target.shape.wall(target.values))
  return `${target.id}_size[${THROUGH_AXIS[face]}]`
}

const wrap = (expression: string): string => (/^[\w.[\]]+$/.test(expression) ? expression : `(${expression})`)

function faceBox(face: DesignFace, center: Vec3, local: Vec3, u: string, v: string): { at: Vec3; size: Vec3 } {
  const [cx, cy, cz] = center
  const [sx, sy, sz] = local.map(wrap)
  const side = (x: string, y: string): Vec3 => [x, y, `${cz} + ${v} - ${sy} / 2`]
  switch (face) {
    case 'top':
    case 'inside':
      return { at: [`${cx} + ${u}`, `${cy} + ${v}`, cz], size: local }
    case 'bottom':
      return { at: [`${cx} + ${u}`, `${cy} - ${v}`, `${cz} - ${sz}`], size: local }
    case 'front':
      return { at: side(`${cx} + ${u}`, `${cy} - ${sz} / 2`), size: [sx, sz, sy] }
    case 'back':
      return { at: side(`${cx} - ${u}`, `${cy} + ${sz} / 2`), size: [sx, sz, sy] }
    case 'left':
      return { at: side(`${cx} - ${sz} / 2`, `${cy} - ${u}`), size: [sz, sx, sy] }
    case 'right':
      return { at: side(`${cx} + ${sz} / 2`, `${cy} + ${u}`), size: [sz, sx, sy] }
  }
}

export function parseDesign(input: unknown): DesignSpec {
  let value = input
  if (typeof value === 'string') {
    const text = value.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '')
    try {
      value = JSON.parse(text)
    } catch {
      try {
        value = JSON.parse(text.replace(/,\s*([}\]])/g, '$1'))
      } catch {
        throw new DesignError('The design is not valid JSON. Check the commas, quotes and brackets.')
      }
    }
  }
  if (value && typeof value === 'object' && 'design' in (value as Record<string, unknown>)) value = (value as { design: unknown }).design
  if (Array.isArray(value)) value = { parts: value }
  if (!value || typeof value !== 'object') throw new DesignError('The design must be an object with "parameters" and "parts".')
  return value as DesignSpec
}

export function compileDesign(input: unknown): CompiledDesign {
  return new Compiler(parseDesign(input)).compile()
}

export function describeDesignShapes(): string {
  return Object.entries(DESIGN_SHAPES)
    .map(([name, shape]) => `- ${name}: ${shape.summary}`)
    .join('\n')
}
