import { describe, expect, it } from 'vitest'
import { DesignError, compileDesign, parseDesign } from '@shared/design'
import { findParameters, findParts } from '@shared/scad'

const penHolder = {
  parameters: { box_width: 80, box_depth: 50, box_height: 40, label_text: 'PENS', with_label: true },
  parts: [
    { id: 'body', shape: 'container', size: ['box_width', 'box_depth', 'box_height'], wall: 2, color: 'teal' },
    { id: 'label', shape: 'text', text: 'label_text', size: 9, height: 0.8, on: 'body', face: 'front', color: 'white' },
    { shape: 'hole', diameter: 4, on: 'body', face: 'back', offset: [0, 10] }
  ]
}

describe('compileDesign', () => {
  it('turns parameters into sliders and uses the shape library', () => {
    const { code, pieces } = compileDesign(penHolder)
    expect(code.startsWith('use <lib/shapes.scad>')).toBe(true)
    expect(findParameters(code).map((parameter) => parameter.name)).toEqual(['box_width', 'box_depth', 'box_height', 'label_text', 'with_label'])
    expect(code).toContain('container([box_width, box_depth, box_height], 2, 1.6, 3)')
    expect(code).toContain('color("teal") difference()')
    expect(code).toContain('raised_text(label_text, 9, 0.8')
    expect(pieces).toEqual([])
  })

  it('cuts a hole through the wall of a container, not the whole box', () => {
    const { code } = compileDesign(penHolder)
    expect(code).toContain('hole(4, 2 + 0.02)')
  })

  it('cuts through the whole part when it is solid', () => {
    const { code } = compileDesign({
      parts: [
        { id: 'plate', shape: 'box', size: [60, 40, 5] },
        { shape: 'hole', diameter: 3, on: 'plate', repeat: { columns: 2, rows: 2, spacing: [40, 20] } }
      ]
    })
    expect(code).toContain('place_grid(2, 2, [40, 20])')
    expect(code).toContain('hole(3, plate_size[2] + 0.02)')
  })

  it('engraves solids marked as cuts into the face they sit on', () => {
    const { code } = compileDesign({
      parts: [
        { id: 'tag', shape: 'box', size: [50, 20, 3] },
        { shape: 'text', text: 'Hi', size: 8, height: 0.6, cut: true, on: 'tag' }
      ]
    })
    expect(code).toContain('translate([0, 0, -0.6]) raised_text("Hi", 8, 0.6')
  })

  it('makes a part picker for separate pieces', () => {
    const { code, pieces } = compileDesign({
      parts: [
        { id: 'box', shape: 'container', size: [60, 40, 30] },
        { id: 'cover', shape: 'lid', size: [60, 40, 30], piece: 'lid', beside: 'box' }
      ]
    })
    expect(pieces).toEqual(['main', 'lid'])
    expect(findParts(code).parts).toEqual(['all', 'main', 'lid'])
  })

  it('lets formulas use parameters and the size of earlier parts', () => {
    const { code } = compileDesign({
      parameters: { width: 40 },
      parts: [
        { id: 'base', shape: 'box', size: ['width', 'width / 2', '5 mm'] },
        { shape: 'cylinder', diameter: 'base.depth - 4', height: 10, on: 'base' }
      ]
    })
    expect(code).toContain('rounded_box([width, width / 2, 5], 0)')
    expect(code).toContain('cylinder(d = base_size[1] - 4, h = 10, $fn = 64)')
  })

  it('explains mistakes in words a model can act on', () => {
    expect(() => compileDesign({ parts: [{ shape: 'blob' }] })).toThrow(/unknown shape "blob"\. Shapes: box, cylinder/)
    expect(() => compileDesign({ parts: [{ shape: 'box', size: ['wide', 2, 3] }] })).toThrow(/"wide", which is not a parameter/)
    expect(() => compileDesign({ parts: [{ shape: 'box', size: [1, 2, 3] }, { shape: 'hole', diameter: 3, on: 'plate' }] })).toThrow(
      /"on": "plate" does not match an earlier part\. Earlier ids: box_1/
    )
    expect(() => compileDesign({ parts: [{ shape: 'cylinder', diameter: 5 }] })).toThrow(/needs "height"/)
    expect(() => compileDesign({ parts: [] })).toThrow(DesignError)
  })

  it('accepts the usual ways weak models wrap JSON', () => {
    expect(parseDesign('```json\n{"parts": [{"shape": "box", "size": [1, 2, 3]},]}\n```').parts).toHaveLength(1)
    expect(parseDesign({ design: { parts: [{ shape: 'ball', diameter: 5 }] } }).parts[0].shape).toBe('ball')
    expect(parseDesign([{ shape: 'ball', diameter: 5 }]).parts).toHaveLength(1)
  })
})
