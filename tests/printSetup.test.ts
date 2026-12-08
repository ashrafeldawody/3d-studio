import { describe, expect, it } from 'vitest'
import type { PrintCheck, PrintIssue } from '@shared/types'
import { DEFAULT_PRINT_SETUP, decideObject, objectSettings, parseExtraSettings, withDefaults } from '@shared/printSetup'
import { analysePrintability } from '@shared/printability'
import type { TrianglePoints } from '@shared/paint'

const check = (overrides: Partial<PrintCheck> = {}, issues: PrintIssue[] = []): PrintCheck => ({
  bedContactMm2: 2000,
  overhangMm2: 0,
  overhangAt: null,
  floatingPieces: 0,
  thinnestWallMm: 2,
  thinWallAt: null,
  heightToBaseRatio: 1,
  issues,
  ...overrides
})

function box(min: [number, number, number], max: [number, number, number]): TrianglePoints[] {
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  const p = (x: number, y: number, z: number): [number, number, number] => [x, y, z]
  const quad = (a: [number, number, number], b: [number, number, number], c: [number, number, number], d: [number, number, number]): TrianglePoints[] => [
    [a, b, c],
    [a, c, d]
  ]
  return [
    ...quad(p(x0, y0, z0), p(x0, y1, z0), p(x1, y1, z0), p(x1, y0, z0)),
    ...quad(p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1)),
    ...quad(p(x0, y0, z0), p(x1, y0, z0), p(x1, y0, z1), p(x0, y0, z1)),
    ...quad(p(x0, y1, z0), p(x0, y1, z1), p(x1, y1, z1), p(x1, y1, z0)),
    ...quad(p(x0, y0, z0), p(x0, y0, z1), p(x0, y1, z1), p(x0, y1, z0)),
    ...quad(p(x1, y0, z0), p(x1, y1, z0), p(x1, y1, z1), p(x1, y0, z1))
  ]
}

describe('decideObject', () => {
  it('leaves a flat, steady part to the slicer', () => {
    const decision = decideObject(check(), DEFAULT_PRINT_SETUP)
    expect(decision).toMatchObject({ support: false, brim: false, brimWidth: 0 })
    expect(objectSettings(decision, DEFAULT_PRINT_SETUP)).toEqual({ sparse_infill_density: '15%' })
  })

  it('never writes a setting that turns supports or the brim off, so the slicer switch still works', () => {
    for (const supports of ['auto', 'on', 'off'] as const) {
      for (const brim of ['auto', 'on', 'off'] as const) {
        const setup = { ...DEFAULT_PRINT_SETUP, supports, brim }
        const settings = objectSettings(decideObject(check(), setup), setup)
        expect(settings.enable_support).not.toBe('0')
        expect(settings.brim_type).not.toBe('no_brim')
      }
    }
  })

  it('turns supports on for any overhang and lets the slicer place them', () => {
    const hanging = check({ overhangMm2: 400 }, [{ kind: 'overhang', severity: 'warning', text: '' }])
    expect(decideObject(hanging, DEFAULT_PRINT_SETUP).support).toBe(true)
    const small = check({ overhangMm2: 12 }, [{ kind: 'overhang', severity: 'note', text: '' }])
    const decision = decideObject(small, DEFAULT_PRINT_SETUP)
    expect(decision.support).toBe(true)
    expect(objectSettings(decision, DEFAULT_PRINT_SETUP)).toMatchObject({ enable_support: '1', support_type: 'tree(auto)' })
    expect(decideObject(check({ floatingPieces: 1 }), DEFAULT_PRINT_SETUP).support).toBe(true)
  })

  it('adds a brim for tall narrow parts and small footprints, wider when it is riskier', () => {
    const tall = check({ heightToBaseRatio: 12 }, [{ kind: 'tallNarrow', severity: 'warning', text: '' }])
    expect(decideObject(tall, DEFAULT_PRINT_SETUP)).toMatchObject({ brim: true, brimWidth: 8 })
    const loose = check({ bedContactMm2: 20 }, [{ kind: 'bedContact', severity: 'warning', text: '' }])
    expect(decideObject(loose, DEFAULT_PRINT_SETUP)).toMatchObject({ brim: true, brimWidth: 5 })
  })

  it('follows the user when they force a choice', () => {
    const hanging = check({ overhangMm2: 400 }, [{ kind: 'overhang', severity: 'warning', text: '' }])
    expect(decideObject(hanging, { ...DEFAULT_PRINT_SETUP, supports: 'off' }).support).toBe(false)
    expect(decideObject(check(), { ...DEFAULT_PRINT_SETUP, supports: 'on', brim: 'on' })).toMatchObject({ support: true, brim: true })
  })

  it('decides from a real mesh', () => {
    const table = [...box([0, 0, 0], [5, 5, 30]), ...box([0, 0, 30], [60, 60, 33])]
    expect(decideObject(analysePrintability(table), DEFAULT_PRINT_SETUP)).toMatchObject({ support: true })
    expect(decideObject(analysePrintability(box([0, 0, 0], [40, 40, 10])), DEFAULT_PRINT_SETUP)).toMatchObject({ support: false, brim: false })
  })
})

describe('objectSettings', () => {
  it('applies the purpose and lets extra lines win', () => {
    const setup = { ...DEFAULT_PRINT_SETUP, purpose: 'strong' as const, extra: 'wall_loops = 6\nbad line' }
    expect(objectSettings(decideObject(check(), setup), setup)).toMatchObject({ wall_loops: '6', sparse_infill_density: '40%', sparse_infill_pattern: 'gyroid' })
    expect(parseExtraSettings('layer_height = 0.16\nbad line').problems).toEqual(['Line 2 is not "setting = value".'])
  })

  it('reads old saved setups without breaking', () => {
    expect(withDefaults({ supports: 'on', infill: '20%' } as never)).toEqual({ ...DEFAULT_PRINT_SETUP, supports: 'on' })
    expect(withDefaults({ purpose: 'nonsense' } as never).purpose).toBe('standard')
  })
})
