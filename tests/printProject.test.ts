import { describe, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { buildPrintProject, PrintProjectJob } from '../src/main/printProject'
import { Triangle, Vec3, read3mf, writeBinaryStl } from '../src/main/mesh'
import { DEFAULT_PRINT_SETUP } from '@shared/printSetup'

function box(min: Vec3, max: Vec3): Triangle[] {
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3): Triangle[] => [
    [a, b, c],
    [a, c, d]
  ]
  return [
    ...quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]),
    ...quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]),
    ...quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]),
    ...quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]),
    ...quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]),
    ...quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1])
  ]
}

const table = [...box([0, 0, 0], [5, 5, 30]), ...box([0, 0, 30], [60, 60, 33])]
const block = box([0, 0, 0], [40, 40, 10])

function job(overrides: Partial<PrintProjectJob> = {}): PrintProjectJob {
  return {
    objects: [{ name: 'Table', filament: 1, copies: 1, parts: [{ color: 'red', stl: writeBinaryStl(table) }] }],
    setup: DEFAULT_PRINT_SETUP,
    colorMap: { red: 1 },
    title: 'Test',
    bed: [0, 0, 256, 256],
    paint: null,
    profile: null,
    ...overrides
  }
}

const filesOf = (archive: Uint8Array): Record<string, string> =>
  Object.fromEntries(Object.entries(unzipSync(archive)).map(([name, data]) => [name, strFromU8(data)]))

describe('buildPrintProject', () => {
  it('writes a file for any slicer, with supports switched on only on the object that needs them', () => {
    const result = buildPrintProject(
      job({
        objects: [
          { name: 'Table', filament: 1, copies: 1, parts: [{ color: 'red', stl: writeBinaryStl(table) }] },
          { name: 'Block', filament: 1, copies: 2, parts: [{ color: 'blue', stl: writeBinaryStl(block) }] }
        ],
        colorMap: { red: 1, blue: 2 }
      })
    )
    const files = filesOf(result.archive)
    expect(files['Metadata/project_settings.config']).toBeUndefined()
    const settings = files['Metadata/model_settings.config']
    expect(settings.match(/key="enable_support" value="1"/g)).toHaveLength(1)
    expect(settings).not.toContain('value="no_brim"')
    expect(settings).not.toMatch(/key="enable_support" value="0"/)
    expect(settings).toContain('<metadata key="extruder" value="2"/>')
    expect(files['3D/3dmodel.model']).toContain('<basematerials id="1"><base name="Filament 1" displaycolor="#FF0000FF"/><base name="Filament 2" displaycolor="#0000FFFF"/></basematerials>')
    expect(result.decisions.map((decision) => [decision.name, decision.support])).toEqual([
      ['Table', true],
      ['Block', false]
    ])
    expect(read3mf(result.archive)).toHaveLength(3)
  })

  it('applies the purpose to every object', () => {
    const files = filesOf(buildPrintProject(job({ setup: { ...DEFAULT_PRINT_SETUP, purpose: 'strong' } })).archive)
    expect(files['Metadata/model_settings.config']).toContain('<metadata key="wall_loops" value="4"/>')
  })

  it('adds the slicer profile only when one is chosen', () => {
    const profile = { config: { printable_area: ['0x0', '180x0', '180x180', '0x180'], name: 'project_settings' }, filamentColours: ['#ff0000'] }
    const files = filesOf(buildPrintProject(job({ profile, bed: [0, 0, 180, 180] })).archive)
    expect(JSON.parse(files['Metadata/project_settings.config']).name).toBe('project_settings')
  })

  it('refuses an empty model', () => {
    expect(() => buildPrintProject(job({ objects: [] }))).toThrow(/empty/)
  })
})
