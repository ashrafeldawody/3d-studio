import { describe, expect, it } from 'vitest'
import { PRINT_LIMITS, analysePrintability, describePrintCheck, printFixRequest } from '@shared/printability'
import type { PrintIssue, PrintIssueKind } from '@shared/types'
import type { TrianglePoints } from '@shared/paint'
import { box, cube, facingOutward, prism, signedVolume, sphere } from './helpers/meshes'

const kinds = (issues: PrintIssue[]): PrintIssueKind[] => issues.map((issue) => issue.kind)

const issueOf = (issues: PrintIssue[], kind: PrintIssueKind): PrintIssue => {
  const issue = issues.find((item) => item.kind === kind)
  if (!issue) throw new Error(`expected a ${kind} issue, got: ${kinds(issues).join(', ') || 'none'}`)
  return issue
}

const tShape = (): TrianglePoints[] => [
  ...box([0, 0, 0], [10, 10, 20]),
  ...box([-15, 0, 20], [0, 10, 25]),
  ...box([0, 0, 20], [10, 10, 25]),
  ...box([10, 0, 20], [25, 10, 25])
]

const mushroom = (): TrianglePoints[] => {
  const cap: TrianglePoints[] = []
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 3; row++) cap.push(...box([column * 10, row * 10, 20], [column * 10 + 10, row * 10 + 10, 24]))
  }
  return [...box([10, 10, 0], [20, 20, 20]), ...cap]
}

describe('test mesh helpers', () => {
  it('build closed shapes with outward normals', () => {
    expect(signedVolume(cube(10))).toBeCloseTo(1000, 6)
    expect(signedVolume(box([1, 2, 3], [4, 6, 8]))).toBeCloseTo(60, 6)
    expect(signedVolume(prism([[0, 0], [20, 0], [10, 10]], 0, 30))).toBeCloseTo(3000, 6)
    expect(signedVolume(sphere([0, 0, 0], 10, 96, 48))).toBeGreaterThan(4150)
    expect(signedVolume(sphere([0, 0, 0], 10, 96, 48))).toBeLessThan((4 / 3) * Math.PI * 1000)
  })
})

describe('analysePrintability', () => {
  it('finds nothing wrong with a cube on the plate', () => {
    const check = analysePrintability(cube(20))
    expect(check.issues).toEqual([])
    expect(check.bedContactMm2).toBe(400)
    expect(check.overhangMm2).toBe(0)
    expect(check.overhangAt).toBeNull()
    expect(check.floatingPieces).toBe(0)
    expect(check.thinnestWallMm).toBe(20)
    expect(check.heightToBaseRatio).toBe(1)
  })

  it('uses the lowest point of the mesh as the plate', () => {
    const check = analysePrintability(cube(20, [5, 5, 7]))
    expect(check.issues).toEqual([])
    expect(check.bedContactMm2).toBe(400)
  })

  it('returns an empty check for an empty mesh', () => {
    expect(analysePrintability([])).toEqual({
      bedContactMm2: 0,
      overhangMm2: 0,
      overhangAt: null,
      floatingPieces: 0,
      thinnestWallMm: null,
      thinWallAt: null,
      heightToBaseRatio: 0,
      issues: []
    })
  })

  it('measures the arms of a T as overhang and points at one of them', () => {
    const check = analysePrintability(tShape())
    expect(check.overhangMm2).toBe(300)
    expect(check.bedContactMm2).toBe(100)
    expect(check.floatingPieces).toBe(0)
    expect(check.heightToBaseRatio).toBe(2.5)
    const [x, y, z] = check.overhangAt!
    expect(z).toBe(20)
    expect(y).toBeGreaterThan(0)
    expect(y).toBeLessThan(10)
    expect(x < 0 || x > 10).toBe(true)
    expect(x).toBeGreaterThan(-15)
    expect(x).toBeLessThan(25)
    expect(kinds(check.issues)).toEqual(['overhang'])
    const issue = issueOf(check.issues, 'overhang')
    expect(issue.severity).toBe('warning')
    expect(issue.text).toBe('About 3 cm² hangs in the air with nothing under it. The slicer adds supports there by itself, so it prints as it is.')
    expect(issue.at).toEqual(check.overhangAt)
  })

  it('measures the underside of a mushroom cap and marks a spot on the cap, not on the stem', () => {
    const check = analysePrintability(mushroom())
    expect(check.overhangMm2).toBe(800)
    const [x, y, z] = check.overhangAt!
    expect(z).toBe(20)
    expect(x).toBeGreaterThan(0)
    expect(x).toBeLessThan(30)
    expect(y).toBeGreaterThan(0)
    expect(y).toBeLessThan(30)
    expect(x > 10 && x < 20 && y > 10 && y < 20).toBe(false)
    expect(issueOf(check.issues, 'overhang').text).toContain('About 8 cm²')
  })

  it('does not count slopes of exactly 45 degrees as overhang, but does count flatter ones', () => {
    const slopeOf45 = prism([[10, 0], [20, 0], [30, 10], [0, 10]], 0, 20)
    expect(analysePrintability(slopeOf45).overhangMm2).toBe(0)
    const reach = 10 * Math.tan((60 * Math.PI) / 180)
    const slopeOf60 = prism([[10, 0], [20, 0], [20 + reach, 10], [10 - reach, 10]], 0, 20)
    const check = analysePrintability(slopeOf60)
    expect(check.overhangMm2).toBeCloseTo(800, 0)
    expect(issueOf(check.issues, 'overhang').severity).toBe('warning')
  })

  it('ignores the strip of overhang just above the plate', () => {
    const lifted = [...box([0, 0, 0], [10, 10, 10]), ...box([10, 0, 0.2], [20, 10, 10])]
    expect(analysePrintability(lifted).overhangMm2).toBe(0)
  })

  it('reports a small overhang as a note and a tiny one not at all', () => {
    const withLedge = (reach: number): TrianglePoints[] => [...box([0, 0, 0], [20, 20, 20]), ...box([20, 8, 10], [20 + reach, 12, 14])]
    const small = analysePrintability(withLedge(4))
    expect(small.overhangMm2).toBe(16)
    expect(kinds(small.issues)).toEqual(['overhang'])
    expect(small.issues[0].severity).toBe('note')
    expect(small.issues[0].text).toContain('About 16 mm²')
    const tiny = analysePrintability(withLedge(1))
    expect(tiny.overhangMm2).toBe(4)
    expect(tiny.issues).toEqual([])
    const large = analysePrintability(withLedge(7))
    expect(large.overhangMm2).toBe(28)
    expect(large.issues[0].severity).toBe('warning')
  })

  it('warns about a 0.4 mm plate standing on its edge', () => {
    const plate = box([0, 0, 0], [0.4, 20, 30])
    const check = analysePrintability(plate)
    expect(check.thinnestWallMm).toBe(0.4)
    const [x, y, z] = check.thinWallAt!
    expect(x === 0 || x === 0.4).toBe(true)
    expect(y).toBeGreaterThan(0)
    expect(y).toBeLessThan(20)
    expect(z).toBeGreaterThan(0)
    expect(z).toBeLessThan(30)
    const issue = issueOf(check.issues, 'thinWall')
    expect(issue.severity).toBe('warning')
    expect(issue.text).toBe('Some walls are only 0.4 mm thick, thinner than two printed lines (0.8 mm). They may not print or will be fragile.')
    expect(issue.at).toEqual(check.thinWallAt)
  })

  it('uses twice the nozzle size as the thin wall limit', () => {
    const plate = box([0, 0, 0], [30, 30, 0.7])
    expect(kinds(analysePrintability(plate).issues)).toContain('thinWall')
    expect(kinds(analysePrintability(plate, { nozzleMm: 0.3 }).issues)).not.toContain('thinWall')
    const wide = issueOf(analysePrintability(plate, { nozzleMm: 0.6 }).issues, 'thinWall')
    expect(wide.text).toContain('(1.2 mm)')
  })

  it('does not mistake a thin feature for a thin wall when it covers under 2 percent of the surface', () => {
    const withFin = [...box([0, 0, 0], [40, 40, 40]), ...box([40, 19, 10], [41, 19.3, 13])]
    const check = analysePrintability(withFin, { wallSamples: 4000 })
    expect(check.thinnestWallMm).toBeGreaterThan(1)
    expect(kinds(check.issues)).not.toContain('thinWall')
  })

  it('does not report sharp 45 degree edges as thin walls', () => {
    const roof = prism([[0, 0], [20, 0], [10, 10]], 0, 30)
    const check = analysePrintability(roof)
    expect(kinds(check.issues)).not.toContain('thinWall')
    expect(check.thinnestWallMm).toBe(30)
  })

  it('counts a box hanging 5 mm above another one as floating', () => {
    const check = analysePrintability([...cube(20), ...cube(10, [5, 5, 25])])
    expect(check.floatingPieces).toBe(1)
    const issue = issueOf(check.issues, 'floating')
    expect(issue.severity).toBe('warning')
    expect(issue.text).toBe('1 piece floats above the plate with nothing under it and would print in mid-air.')
    expect(issue.at![2]).toBe(25)
    expect(check.overhangMm2).toBe(100)
    expect(check.issues[0].kind).toBe('floating')
  })

  it('does not count a small box sitting exactly on a bigger box as floating', () => {
    const check = analysePrintability([...cube(20), ...cube(10, [5, 5, 20])])
    expect(check.floatingPieces).toBe(0)
    expect(check.overhangMm2).toBe(0)
    expect(check.issues).toEqual([])
  })

  it('grounds a whole stack through the pieces below it', () => {
    const stack = [...cube(30), ...cube(20, [5, 5, 30]), ...cube(10, [10, 10, 50])]
    expect(analysePrintability(stack).floatingPieces).toBe(0)
    const gapInTheMiddle = [...cube(30), ...cube(20, [5, 5, 31]), ...cube(10, [10, 10, 51])]
    const check = analysePrintability(gapInTheMiddle)
    expect(check.floatingPieces).toBe(2)
    expect(issueOf(check.issues, 'floating').text).toBe('2 pieces float above the plate with nothing under them and would print in mid-air.')
    expect(issueOf(check.issues, 'floating').at![2]).toBe(31)
  })

  it('counts a piece hanging beside the model, with nothing below it, as floating', () => {
    const check = analysePrintability([...cube(20), ...cube(5, [30, 0, 5])])
    expect(check.floatingPieces).toBe(1)
  })

  it('treats a second colour laid on top of a part as printable', () => {
    const nameTag = [...box([0, 0, 0], [40, 20, 3]), ...box([5, 5, 3], [15, 15, 3.6]), ...box([22, 6, 3], [34, 14, 3.6])]
    const check = analysePrintability(nameTag)
    expect(check.issues).toEqual([])
    expect(check.floatingPieces).toBe(0)
    expect(check.overhangMm2).toBe(0)
    expect(check.thinnestWallMm).toBeGreaterThanOrEqual(3)
  })

  it('warns that a tall thin pillar is narrow and barely touches the plate', () => {
    const check = analysePrintability(box([0, 0, 0], [4, 4, 60]))
    expect(check.bedContactMm2).toBe(16)
    expect(check.heightToBaseRatio).toBe(15)
    expect(kinds(check.issues)).toEqual(['bedContact', 'tallNarrow'])
    expect(issueOf(check.issues, 'bedContact').text).toBe('Only 16 mm² touches the plate, so it may come loose while printing. Add a brim or a wider flat base.')
    expect(issueOf(check.issues, 'tallNarrow').text).toBe('Tall and narrow (15 times taller than its base). It may wobble; add a brim.')
    expect(check.issues.every((issue) => issue.severity === 'warning')).toBe(true)
  })

  it('uses the shorter side of the base for the height ratio', () => {
    const wall = box([0, 0, 0], [50, 5, 31])
    const check = analysePrintability(wall)
    expect(check.heightToBaseRatio).toBe(6.2)
    expect(kinds(check.issues)).toEqual(['tallNarrow'])
    expect(kinds(analysePrintability(box([0, 0, 0], [50, 5, 30])).issues)).toEqual([])
  })

  it('warns when a ball rests on a single point', () => {
    const check = analysePrintability(sphere([0, 0, 15], 15, 48, 24))
    expect(check.bedContactMm2).toBe(0)
    expect(check.heightToBaseRatio).toBe(0)
    expect(kinds(check.issues)).toEqual(['bedContact', 'overhang'])
    expect(issueOf(check.issues, 'bedContact').text).toContain('Nothing flat touches the plate')
    const cap = 2 * Math.PI * 15 * 15 * (1 - Math.SQRT1_2)
    expect(check.overhangMm2).toBeGreaterThan(cap * 0.85)
    expect(check.overhangMm2).toBeLessThan(cap * 1.05)
    expect(check.overhangAt![2]).toBeLessThan(5)
    expect(check.thinnestWallMm).toBeGreaterThan(25)
  })

  it('warns when the base is small compared with the footprint of a tall part', () => {
    const table = (stemHeight: number): TrianglePoints[] => [...box([45, 45, 0], [55, 55, stemHeight]), ...box([0, 0, stemHeight], [100, 100, stemHeight + 4])]
    const tall = analysePrintability(table(30))
    expect(tall.bedContactMm2).toBe(100)
    expect(kinds(tall.issues)).toContain('bedContact')
    const short = analysePrintability(table(10))
    expect(short.bedContactMm2).toBe(100)
    expect(kinds(short.issues)).not.toContain('bedContact')
  })

  it('leaves small low parts alone even though little touches the plate', () => {
    expect(analysePrintability(cube(5)).issues).toEqual([])
    expect(kinds(analysePrintability(box([0, 0, 0], [7, 7, 21])).issues)).toEqual(['bedContact'])
    expect(kinds(analysePrintability(box([0, 0, 0], [8, 8, 21])).issues)).toEqual([])
  })

  it('lists warnings before notes', () => {
    const pillarWithLedge = [...box([0, 0, 0], [4, 4, 60]), ...box([4, 0, 30], [8, 4, 34])]
    const check = analysePrintability(pillarWithLedge)
    expect(check.issues.map((issue) => issue.severity)).toEqual(['warning', 'warning', 'note'])
    expect(kinds(check.issues)).toEqual(['bedContact', 'tallNarrow', 'overhang'])
  })

  it('exposes the limits it applies', () => {
    expect(PRINT_LIMITS).toEqual({
      nozzleMm: 0.4,
      wallLines: 2,
      overhangNoteMm2: 5,
      overhangWarningMm2: 25,
      shortOverhangReachMm: 5,
      bridgeReachMm: 10,
      bridgeHeldShare: 0.6,
      bedContactMm2: 60,
      bedContactShare: 0.03,
      bedContactAboveHeightMm: 20,
      heightToBaseRatio: 6
    })
  })

  it('checks a 500 000 triangle mesh quickly', () => {
    const big = sphere([0, 0, 50], 50, 500, 501)
    expect(big.length).toBe(500000)
    const started = performance.now()
    const check = analysePrintability(big)
    const elapsed = performance.now() - started
    expect(elapsed).toBeLessThan(2500)
    expect(check.thinnestWallMm).toBeGreaterThan(95)
    expect(check.floatingPieces).toBe(0)
    const cap = 2 * Math.PI * 50 * 50 * (1 - Math.SQRT1_2)
    expect(check.overhangMm2).toBeGreaterThan(cap * 0.95)
    expect(check.overhangMm2).toBeLessThan(cap * 1.01)
  })
})

describe('describePrintCheck', () => {
  it('says so when nothing is wrong', () => {
    expect(describePrintCheck(analysePrintability(cube(20)))).toBe('Print check: no problems found.')
  })

  it('lists each issue with its severity and where it is', () => {
    const text = describePrintCheck(analysePrintability(tShape()))
    const lines = text.split('\n')
    expect(lines[0]).toBe('Print check:')
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatch(/^- warning: About 3 cm² hangs in the air .* \(near x=-?[\d.]+, y=[\d.]+, z=20 mm\)$/)
  })
})

describe('printFixRequest', () => {
  it('asks for one fix in the singular and quotes the issue', () => {
    const issues = analysePrintability(tShape()).issues
    const request = printFixRequest(issues)
    expect(request.split('\n')[0]).toBe('The print check found a problem with the model. Please fix it and keep everything else the same:')
    expect(request).toContain(`- ${issues[0].text} (near x=`)
  })

  it('asks for an overhang to be reshaped, never propped up with support parts', () => {
    const request = printFixRequest(analysePrintability(tShape()).issues)
    expect(request.split('\n').at(-1)).toMatch(/^For the overhang, change the shape .* Do not add support parts/)
  })

  it('lists every issue when there are several', () => {
    const issues = analysePrintability(box([0, 0, 0], [4, 4, 60])).issues
    const lines = printFixRequest(issues).split('\n')
    expect(lines[0]).toBe('The print check found these problems with the model. Please fix them and keep everything else the same:')
    expect(lines.slice(1)).toEqual(issues.map((issue) => `- ${issue.text}`))
  })
})

describe('how far an overhang reaches', () => {
  const DEPTH = 20

  const solid = (profile: [number, number][], caps: [number, number, number][]): TrianglePoints[] => {
    const front = profile.map(([x, z]): [number, number, number] => [x, 0, z])
    const back = profile.map(([x, z]): [number, number, number] => [x, DEPTH, z])
    const triangles: TrianglePoints[] = []
    for (const [a, b, c] of caps) {
      triangles.push([front[a], front[b], front[c]])
      triangles.push([back[a], back[c], back[b]])
    }
    profile.forEach((_, index) => {
      const next = (index + 1) % profile.length
      triangles.push([front[index], back[index], back[next]])
      triangles.push([front[index], back[next], front[next]])
    })
    return facingOutward(triangles)
  }

  const wallWithShelf = (reach: number): TrianglePoints[] =>
    solid(
      [[0, 0], [4, 0], [4, 16], [4 + reach, 16], [4 + reach, 20], [0, 20]],
      [[0, 1, 2], [0, 2, 5], [2, 3, 4], [2, 4, 5]]
    )

  const bridge = (span: number): TrianglePoints[] =>
    solid(
      [[0, 0], [4, 0], [4, 16], [4 + span, 16], [4 + span, 0], [8 + span, 0], [8 + span, 20], [0, 20]],
      [[0, 1, 2], [0, 2, 7], [2, 3, 6], [2, 6, 7], [3, 4, 5], [3, 5, 6]]
    )

  const overhangOf = (triangles: TrianglePoints[]): { area: number; severity: PrintIssue['severity'] } => {
    const check = analysePrintability(triangles)
    return { area: check.overhangMm2, severity: issueOf(check.issues, 'overhang').severity }
  }

  it('treats a short bridge between two walls as a note', () => {
    expect(overhangOf(bridge(12))).toEqual({ area: 240, severity: 'note' })
  })

  it('warns about a bridge that is too long', () => {
    expect(overhangOf(bridge(40))).toEqual({ area: 800, severity: 'warning' })
  })

  it('warns about a shelf that sticks out from one wall', () => {
    expect(overhangOf(wallWithShelf(20))).toEqual({ area: 400, severity: 'warning' })
  })

  it('treats a narrow lip as a note', () => {
    expect(overhangOf(wallWithShelf(3))).toEqual({ area: 60, severity: 'note' })
  })
})
