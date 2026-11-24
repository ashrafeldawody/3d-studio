import { describe, expect, it } from 'vitest'
import {
  PaintRule,
  PaintedTriangle,
  TrianglePoints,
  applyPaintRules,
  buildTriangleNeighbors,
  centroid,
  createPaintIndex,
  paintColors,
  paintKey,
  paintTriangleColors,
  parsePaintRules
} from '@shared/paint'
import { cube } from './helpers/meshes'

const flatTriangle = (x: number, y: number, size: number, z = 0): TrianglePoints => [
  [x, y, z],
  [x + size, y, z],
  [x, y + size, z]
]

const flipped = ([a, b, c]: TrianglePoints): TrianglePoints => [a, c, b]

const facing = (triangle: TrianglePoints, axis: number, value: number): boolean => triangle.every((point) => point[axis] === value)

const paintedIndexes = (colors: (string | null)[]): number[] => colors.flatMap((color, index) => (color === null ? [] : [index]))

const indexesWhere = (triangles: TrianglePoints[], test: (triangle: TrianglePoints) => boolean): number[] =>
  triangles.flatMap((triangle, index) => (test(triangle) ? [index] : []))

describe('centroid and paintKey', () => {
  it('finds the middle of a triangle', () => {
    expect(centroid([[0, 0, 0], [3, 0, 0], [0, 6, 9]])).toEqual([1, 2, 3])
  })

  it('makes the same key whatever order the corners are in', () => {
    const triangle = flatTriangle(1, 2, 5, 3)
    expect(paintKey(triangle)).toBe('2.667,3.667,3.000')
    expect(paintKey(flipped(triangle))).toBe(paintKey(triangle))
  })

  it('makes different keys for triangles a hundredth of a millimetre apart', () => {
    expect(paintKey(flatTriangle(0, 0, 5))).not.toBe(paintKey(flatTriangle(0.01, 0, 5)))
  })
})

describe('createPaintIndex', () => {
  const painted: PaintedTriangle[] = [
    { points: flatTriangle(0, 0, 10), color: '#ff0000' },
    { points: flatTriangle(20, 0, 10), color: '#0000ff' }
  ]

  it('finds the exact triangle that was painted', () => {
    const index = createPaintIndex(painted)
    expect(index.size).toBe(2)
    expect(index.match(flatTriangle(0, 0, 10))).toEqual({ key: paintKey(painted[0].points), color: '#ff0000' })
    expect(index.colorAt(flatTriangle(20, 0, 10))).toBe('#0000ff')
  })

  it('finds paint for a smaller triangle lying inside a painted one, as after a re-render', () => {
    const index = createPaintIndex(painted)
    expect(index.match(flatTriangle(1, 1, 1))).toEqual({ key: paintKey(painted[0].points), color: '#ff0000' })
    expect(index.colorAt(flatTriangle(21, 1, 2))).toBe('#0000ff')
  })

  it('does not match a triangle outside the painted one', () => {
    const index = createPaintIndex(painted)
    expect(index.match(flatTriangle(7, 7, 1))).toBeNull()
    expect(index.match(flatTriangle(12, 1, 1))).toBeNull()
  })

  it('does not match a triangle above the painted surface or facing the other way', () => {
    const index = createPaintIndex(painted)
    expect(index.match(flatTriangle(1, 1, 1, 0.5))).toBeNull()
    expect(index.match(flipped(flatTriangle(1, 1, 1)))).toBeNull()
    expect(index.match(flatTriangle(1, 1, 1, 0.01))).not.toBeNull()
  })

  it('ignores triangles with no area', () => {
    const index = createPaintIndex(painted)
    expect(index.match([[1, 1, 0], [1, 1, 0], [2, 2, 0]])).toBeNull()
  })

  it('lets the last paint on the same triangle win', () => {
    const index = createPaintIndex([...painted, { points: flatTriangle(0, 0, 10), color: '#00ff00' }])
    expect(index.colorAt(flatTriangle(0, 0, 10))).toBe('#00ff00')
  })

  it('matches nothing when nothing is painted', () => {
    const index = createPaintIndex([])
    expect(index.size).toBe(0)
    expect(index.match(flatTriangle(0, 0, 10))).toBeNull()
    expect(index.colorAt(flatTriangle(0, 0, 10))).toBeNull()
  })
})

describe('paintColors', () => {
  it('lists each colour once, in the order it was first used', () => {
    const paint: PaintedTriangle[] = [
      { points: flatTriangle(0, 0, 1), color: 'b' },
      { points: flatTriangle(1, 0, 1), color: 'a' },
      { points: flatTriangle(2, 0, 1), color: 'b' }
    ]
    expect(paintColors(paint)).toEqual(['b', 'a'])
    expect(paintColors([])).toEqual([])
  })
})

describe('parsePaintRules', () => {
  it('reads a list of rules', () => {
    const rules: PaintRule[] = [{ color: '#1565c0', box: { min: [10, 0, 20], max: [40, 30, 60] } }, { color: '#fff', facing: { direction: [0, 0, 1] } }]
    expect(parsePaintRules(JSON.stringify(rules))).toEqual(rules)
  })

  it('reads rules wrapped in an object', () => {
    expect(parsePaintRules('{"rules": [{"color": "#000000", "sphere": {"center": [0, 0, 0], "radius": 2}}]}')).toEqual([
      { color: '#000000', sphere: { center: [0, 0, 0], radius: 2 } }
    ])
  })

  it('drops entries without a colour', () => {
    expect(parsePaintRules('[{"box": {"min": [0, 0, 0], "max": [1, 1, 1]}}, null, 5, {"color": 7}, {"color": "red"}]')).toEqual([{ color: 'red' }])
  })

  it('rejects text that is not a list of rules', () => {
    expect(() => parsePaintRules('{"color": "red"}')).toThrow('paint-rules.json must be a list of rules')
    expect(() => parsePaintRules('"red"')).toThrow('paint-rules.json must be a list of rules')
    expect(() => parsePaintRules('not json')).toThrow()
  })
})

describe('buildTriangleNeighbors', () => {
  it('gives every triangle of a closed cube three neighbours', () => {
    const triangles = cube(10)
    const neighbors = buildTriangleNeighbors(triangles)
    expect(neighbors).toHaveLength(36)
    expect([...neighbors].every((neighbor) => neighbor >= 0 && neighbor < 12)).toBe(true)
    triangles.forEach((_, triangle) => {
      const own = [...neighbors.slice(triangle * 3, triangle * 3 + 3)]
      expect(new Set(own).size).toBe(3)
      expect(own).not.toContain(triangle)
      for (const other of own) expect([...neighbors.slice(other * 3, other * 3 + 3)]).toContain(triangle)
    })
  })

  it('links two triangles that share an edge and leaves open edges empty', () => {
    const pair: TrianglePoints[] = [
      [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
      [[1, 0, 0], [1, 1, 0], [0, 1, 0]]
    ]
    expect([...buildTriangleNeighbors(pair)]).toEqual([1, -1, -1, 0, -1, -1])
    expect([...buildTriangleNeighbors([pair[0]])]).toEqual([-1, -1, -1])
    expect([...buildTriangleNeighbors([pair[0], flatTriangle(5, 5, 1)])]).toEqual([-1, -1, -1, -1, -1, -1])
  })
})

describe('applyPaintRules', () => {
  const triangles = cube(10)
  const top = indexesWhere(triangles, (triangle) => facing(triangle, 2, 10))
  const bottom = indexesWhere(triangles, (triangle) => facing(triangle, 2, 0))
  const right = indexesWhere(triangles, (triangle) => facing(triangle, 0, 10))

  it('paints nothing without rules or triangles', () => {
    expect(applyPaintRules(triangles, [])).toEqual(new Array(12).fill(null))
    expect(applyPaintRules([], [{ color: 'red' }])).toEqual([])
  })

  it('paints everything for a rule with only a colour', () => {
    expect(applyPaintRules(triangles, [{ color: 'red' }])).toEqual(new Array(12).fill('red'))
  })

  it('paints triangles whose centre is inside a box, whichever way round the box is given', () => {
    const colors = applyPaintRules(triangles, [{ color: 'red', box: { min: [-1, -1, 9], max: [11, 11, 11] } }])
    expect(paintedIndexes(colors)).toEqual(top)
    const reversed = applyPaintRules(triangles, [{ color: 'red', box: { min: [11, 11, 11], max: [-1, -1, 9] } }])
    expect(paintedIndexes(reversed)).toEqual(top)
  })

  it('paints triangles whose centre is inside a sphere', () => {
    const colors = applyPaintRules(triangles, [{ color: 'red', sphere: { center: [5, 5, 0], radius: 3 } }])
    expect(paintedIndexes(colors)).toEqual(bottom)
  })

  it('paints the surfaces facing a direction, within the given angle', () => {
    expect(paintedIndexes(applyPaintRules(triangles, [{ color: 'red', facing: { direction: [0, 0, 5] } }]))).toEqual(top)
    expect(paintedIndexes(applyPaintRules(triangles, [{ color: 'red', facing: { direction: [1, 0, 1], angle: 50 } }]))).toEqual([...top, ...right].sort((a, b) => a - b))
    expect(paintedIndexes(applyPaintRules(triangles, [{ color: 'red', facing: { direction: [1, 0, 1], angle: 40 } }]))).toEqual([])
  })

  it('spreads a fill across a flat face and stops at sharp edges', () => {
    const colors = applyPaintRules(triangles, [{ color: 'red', fill: { from: [5, 5, 10] } }])
    expect(paintedIndexes(colors)).toEqual(top)
  })

  it('spreads a fill over the edges when the angle allows it', () => {
    const colors = applyPaintRules(triangles, [{ color: 'red', fill: { from: [5, 5, 10], angle: 95 } }])
    expect(paintedIndexes(colors)).toHaveLength(12)
  })

  it('needs a triangle to match every region of a rule', () => {
    const colors = applyPaintRules(triangles, [{ color: 'red', facing: { direction: [0, 0, 1] }, box: { min: [0, 0, 0], max: [10, 10, 5] } }])
    expect(paintedIndexes(colors)).toEqual([])
    const limited = applyPaintRules(triangles, [{ color: 'red', fill: { from: [5, 5, 10], angle: 95 }, box: { min: [-1, -1, 9], max: [11, 11, 11] } }])
    expect(paintedIndexes(limited)).toEqual(top)
  })

  it('lets later rules paint over earlier ones', () => {
    const colors = applyPaintRules(triangles, [{ color: 'red' }, { color: 'blue', facing: { direction: [0, 0, 1] } }])
    triangles.forEach((_, index) => expect(colors[index]).toBe(top.includes(index) ? 'blue' : 'red'))
  })
})

describe('paintTriangleColors', () => {
  const triangles = cube(10)
  const rules: PaintRule[] = [{ color: 'red', facing: { direction: [0, 0, 1] } }]

  it('uses the rules alone when nothing was painted by hand', () => {
    expect(paintTriangleColors(triangles, rules, null)).toEqual(applyPaintRules(triangles, rules))
    expect(paintTriangleColors(triangles, rules, createPaintIndex([]))).toEqual(applyPaintRules(triangles, rules))
  })

  it('lets hand painting override the rules', () => {
    const topIndex = triangles.findIndex((triangle) => facing(triangle, 2, 10))
    const sideIndex = triangles.findIndex((triangle) => facing(triangle, 0, 0))
    const manual = createPaintIndex([
      { points: triangles[topIndex], color: 'green' },
      { points: triangles[sideIndex], color: 'yellow' }
    ])
    const colors = paintTriangleColors(triangles, rules, manual)
    expect(colors[topIndex]).toBe('green')
    expect(colors[sideIndex]).toBe('yellow')
    expect(colors.filter((color) => color === 'red')).toHaveLength(1)
    expect(colors.filter((color) => color === null)).toHaveLength(9)
  })
})
