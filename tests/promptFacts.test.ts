import { describe, expect, it } from 'vitest'
import type { SlicerPreferences } from '@shared/types'
import { clampFitClearance, fitClearanceSentence, materialsInName, nozzleInName, printerFactsSentence } from '@shared/promptFacts'

const preferences = (printer: string, process: string, filaments: string[]): SlicerPreferences => ({
  printer,
  process,
  filaments: filaments.map((preset) => ({ preset, colour: '#ffffff' })),
  colorMap: {},
  infill: '15%',
  brim: false
})

describe('clampFitClearance', () => {
  it('keeps a sensible gap and rounds it to hundredths', () => {
    expect(clampFitClearance(0.25)).toBe(0.25)
    expect(clampFitClearance(0.333)).toBe(0.33)
    expect(clampFitClearance('0.3')).toBe(0.3)
  })

  it('limits the gap to between 0 and 1 mm', () => {
    expect(clampFitClearance(3)).toBe(1)
    expect(clampFitClearance(-0.2)).toBe(0)
    expect(clampFitClearance(0)).toBe(0)
  })

  it('treats anything that is not a number as "let the assistant choose"', () => {
    expect(clampFitClearance(undefined)).toBe(0)
    expect(clampFitClearance(null)).toBe(0)
    expect(clampFitClearance('tight')).toBe(0)
    expect(clampFitClearance(Number.NaN)).toBe(0)
  })
})

describe('fitClearanceSentence', () => {
  it('says nothing when the assistant may choose', () => {
    expect(fitClearanceSentence(0)).toBe('')
    expect(fitClearanceSentence(undefined)).toBe('')
  })

  it('tells the assistant the measured gap', () => {
    expect(fitClearanceSentence(0.25)).toBe(
      'The user measured the fit on this printer: use 0.25 mm of clearance between parts that slide or press together, instead of the usual 0.2 to 0.4 mm.'
    )
  })
})

describe('nozzleInName', () => {
  it('reads the nozzle size from a preset name', () => {
    expect(nozzleInName('Snapmaker U1 (0.4 nozzle)')).toBe(0.4)
    expect(nozzleInName('Bambu Lab A1 0.6 nozzle')).toBe(0.6)
    expect(nozzleInName('0.20mm Standard @BBL X1C 0.4mm nozzle')).toBe(0.4)
    expect(nozzleInName('Voron 2.4 350 0.8 mm Nozzle')).toBe(0.8)
  })

  it('finds nothing when the name has no nozzle size', () => {
    expect(nozzleInName('Prusa MK4')).toBeNull()
    expect(nozzleInName('0.20mm Standard @Snapmaker U1')).toBeNull()
    expect(nozzleInName('Nozzle not set')).toBeNull()
    expect(nozzleInName('270 nozzle')).toBeNull()
    expect(nozzleInName('')).toBeNull()
  })
})

describe('materialsInName', () => {
  it('reads the material from a filament preset name', () => {
    expect(materialsInName('Bambu PLA Basic @BBL A1')).toEqual(['PLA'])
    expect(materialsInName('Generic PETG')).toEqual(['PETG'])
    expect(materialsInName('Snapmaker PLA-CF @U1')).toEqual(['PLA-CF'])
    expect(materialsInName('Polymaker PA6-GF')).toEqual(['PA6-GF'])
    expect(materialsInName('Generic TPU 95A')).toEqual(['TPU'])
    expect(materialsInName('eSUN PLA+')).toEqual(['PLA'])
  })

  it('does not mistake other words for a material', () => {
    expect(materialsInName('My favourite spool')).toEqual([])
    expect(materialsInName('Bambu Lab P1P 0.4 nozzle')).toEqual([])
    expect(materialsInName('Display copy')).toEqual([])
    expect(materialsInName('')).toEqual([])
  })
})

describe('printerFactsSentence', () => {
  it('names the nozzle and the materials found in the remembered presets', () => {
    const remembered = { snapmaker: preferences('Snapmaker U1 (0.4 nozzle)', '0.20mm Standard @Snapmaker U1 (0.4 nozzle)', ['Snapmaker PLA @U1', 'Generic PETG', 'Snapmaker PLA @U1']) }
    expect(printerFactsSentence(remembered)).toBe("The user's slicer is set up with a 0.4 mm nozzle and PLA and PETG filament, so size walls, text and small details to suit.")
  })

  it('mentions only what the names contain', () => {
    expect(printerFactsSentence({ orca: preferences('My printer', 'Fine', ['Generic ABS']) })).toBe(
      "The user's slicer is set up with ABS filament, so size walls, text and small details to suit."
    )
    expect(printerFactsSentence({ orca: preferences('Voron 0.6 nozzle', 'Fine', ['House brand']) })).toBe(
      "The user's slicer is set up with a 0.6 mm nozzle, so size walls, text and small details to suit."
    )
  })

  it('leaves the nozzle out when the remembered slicers disagree', () => {
    const remembered = { bambu: preferences('Bambu Lab A1 0.4 nozzle', '', ['Bambu PLA Basic']), orca: preferences('Voron 0.6 nozzle', '', ['Generic PLA']) }
    expect(printerFactsSentence(remembered)).toBe("The user's slicer is set up with PLA filament, so size walls, text and small details to suit.")
  })

  it('adds nothing when the names say nothing or nothing is remembered', () => {
    expect(printerFactsSentence({ orca: preferences('My printer', 'Fine', ['House brand']) })).toBe('')
    expect(printerFactsSentence({})).toBe('')
    expect(printerFactsSentence(undefined)).toBe('')
  })
})
