import { describe, expect, it } from 'vitest'
import { PRINTER_PRESETS, plateFitProblem } from '@shared/printers'

describe('plateFitProblem', () => {
  it('has no problem with a model that fits, including an exact fit', () => {
    expect(plateFitProblem([100, 50, 30], [200, 200, 200])).toBeNull()
    expect(plateFitProblem([200, 200, 200], [200, 200, 200])).toBeNull()
    expect(plateFitProblem([0, 0, 0], [200, 200, 200])).toBeNull()
  })

  it('accepts a model that fits once it is turned a quarter turn', () => {
    expect(plateFitProblem([250, 150, 30], [200, 300, 200])).toBeNull()
    expect(plateFitProblem([150, 250, 30], [300, 200, 200])).toBeNull()
  })

  it('says how wide a model is when it does not fit flat', () => {
    expect(plateFitProblem([250.6, 100, 30], [200, 200, 200])).toBe('Too big for the 200 x 200 x 200 mm build plate (251 mm wide)')
    expect(plateFitProblem([100, 320, 30], [300, 200, 200])).toBe('Too big for the 300 x 200 x 200 mm build plate (320 mm wide)')
  })

  it('does not let a long thin model through just because one side fits', () => {
    expect(plateFitProblem([250, 250, 10], [200, 300, 200])).not.toBeNull()
  })

  it('says how tall a model is when it is too high', () => {
    expect(plateFitProblem([100, 100, 200.4], [200, 200, 180])).toBe('Too big for the 200 x 200 x 180 mm build plate (200 mm tall)')
  })

  it('lists both when it is too wide and too tall', () => {
    expect(plateFitProblem([400, 100, 400], [256, 256, 256])).toBe('Too big for the 256 x 256 x 256 mm build plate (400 mm wide, 400 mm tall)')
  })
})

describe('PRINTER_PRESETS', () => {
  it('has unique names and usable sizes', () => {
    const names = PRINTER_PRESETS.map((preset) => preset.name)
    expect(new Set(names).size).toBe(names.length)
    for (const preset of PRINTER_PRESETS) {
      expect(preset.name.trim()).toBe(preset.name)
      expect(preset.size).toHaveLength(3)
      expect(preset.size.every((side) => Number.isInteger(side) && side >= 100 && side <= 1000)).toBe(true)
    }
  })
})
