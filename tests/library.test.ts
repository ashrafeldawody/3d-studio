import { describe, expect, it } from 'vitest'
import { LIBRARY_FILES } from '@shared/library'
import { findParameters } from '@shared/scad'
import skadisHook from '../library/templates/skadis-hook.scad?raw'
import skadisShelf from '../library/templates/skadis-shelf.scad?raw'
import skadisBin from '../library/templates/skadis-bin.scad?raw'
import skadisBoard from '../library/templates/skadis-board.scad?raw'
import templateIndex from '../library/templates/index.json'

const sourceOf = (path: string): string => LIBRARY_FILES.find((file) => file.path === path)?.source ?? ''

describe('bundled libraries', () => {
  it('puts both libraries in every project', () => {
    expect(LIBRARY_FILES.map((file) => file.path)).toEqual(['lib/hardware.scad', 'lib/skadis.scad'])
  })

  it('carries the measured SKADIS board facts', () => {
    const skadis = sourceOf('lib/skadis.scad')
    expect(skadis).toContain('skadis_slot_width = 5;')
    expect(skadis).toContain('skadis_slot_height = 15;')
    expect(skadis).toContain('skadis_slot_spacing = 40;')
    expect(skadis).toContain('skadis_row_shift = 20;')
    expect(skadis).toContain('skadis_panel_thickness = 5;')
    for (const name of ['skadis_hook', 'skadis_peg', 'skadis_mount', 'skadis_back_plate', 'skadis_slots', 'skadis_board']) {
      expect(skadis).toContain(`module ${name}(`)
    }
  })

  it('has no comments in the libraries', () => {
    for (const file of LIBRARY_FILES) expect(file.source).not.toMatch(/\/\/|\/\*/)
  })

  it('offers SKADIS ready-made designs with sliders', () => {
    const ids = (templateIndex as { id: string }[]).map((entry) => entry.id)
    expect(ids).toEqual(expect.arrayContaining(['skadis-hook', 'skadis-shelf', 'skadis-bin', 'skadis-board']))
    for (const code of [skadisHook, skadisShelf, skadisBin, skadisBoard]) {
      expect(code.startsWith('use <lib/skadis.scad>')).toBe(true)
      expect(findParameters(code).length).toBeGreaterThanOrEqual(6)
    }
  })
})
