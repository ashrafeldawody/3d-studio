import { strFromU8, strToU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  MeshPiece,
  Painter,
  Triangle,
  analyseMesh,
  colorToHex,
  decodePaintState,
  encodePaintState,
  escapeXml,
  meshXml,
  paintStatesFor,
  read3mf,
  readStl,
  safeName,
  splitIntoPieces,
  splitShells,
  write3mf,
  writeBinaryStl
} from '../src/main/mesh'
import { asciiStl, box, cube } from './helpers/meshes'

const sortedKeys = (triangles: Triangle[]): string[] => triangles.map((triangle) => JSON.stringify(triangle)).sort()

const expectSameTriangles = (actual: Triangle[], expected: Triangle[]): void => expect(sortedKeys(actual)).toEqual(sortedKeys(expected))

const isOnTop = (triangle: Triangle, height: number): boolean => triangle.every((point) => point[2] === height)

const modelXml = (archive: Uint8Array): string => strFromU8(unzipSync(archive)['3D/3dmodel.model'])

describe('writeBinaryStl and readStl', () => {
  it('round trips a mesh exactly when the numbers fit a 32 bit float', () => {
    const triangles = [...box([-3.25, 0, 0.5], [10, 2.75, 8]), ...cube(1, [100, 100, 100])]
    const bytes = writeBinaryStl(triangles)
    expect(bytes.byteLength).toBe(84 + triangles.length * 50)
    expect(readStl(bytes)).toEqual(triangles)
  })

  it('writes the triangle count and a unit normal for each face', () => {
    const view = new DataView(writeBinaryStl(cube(10)).buffer)
    expect(view.getUint32(80, true)).toBe(12)
    expect([view.getFloat32(84, true), view.getFloat32(88, true), view.getFloat32(92, true)]).toEqual([0, 0, -1])
  })

  it('writes an empty mesh as a valid file with no triangles', () => {
    const bytes = writeBinaryStl([])
    expect(bytes.byteLength).toBe(84)
    expect(readStl(bytes)).toEqual([])
  })

  it('reads a file that sits in the middle of a larger buffer', () => {
    const bytes = writeBinaryStl(cube(4))
    const padded = new Uint8Array(bytes.byteLength + 20)
    padded.set(bytes, 7)
    expect(readStl(padded.subarray(7, 7 + bytes.byteLength))).toEqual(cube(4))
  })

  it('reads the triangles that are there when the file is cut short', () => {
    const bytes = writeBinaryStl(cube(4))
    expect(readStl(bytes.subarray(0, bytes.byteLength - 50))).toEqual(cube(4).slice(0, 11))
  })

  it('reads a binary file whose header starts with the word solid', () => {
    const bytes = writeBinaryStl(cube(4))
    bytes.set(strToU8('solid exported by some program'), 0)
    expect(readStl(bytes)).toEqual(cube(4))
  })

  it('reads ASCII files', () => {
    const triangles = box([-1.5, 0, 0], [2, 3, 4.25])
    expect(readStl(strToU8(asciiStl(triangles)))).toEqual(triangles)
  })

  it('reads ASCII numbers written in scientific notation', () => {
    const text = 'solid s\nfacet normal 0 0 1\nouter loop\nvertex 1.0e+1 0 0\nvertex 0 2.5E0 0\nvertex -1e-1 0 3\nendloop\nendfacet\nendsolid s'
    expect(readStl(strToU8(text))).toEqual([
      [
        [10, 0, 0],
        [0, 2.5, 0],
        [-0.1, 0, 3]
      ]
    ])
  })
})

describe('analyseMesh', () => {
  it('measures a unit cube', () => {
    expect(analyseMesh(cube(1))).toEqual({
      triangles: 12,
      min: [0, 0, 0],
      max: [1, 1, 1],
      size: [1, 1, 1],
      volumeCm3: 0,
      shells: 1,
      nonManifoldEdges: 0
    })
  })

  it('reports volume in cubic centimetres', () => {
    expect(analyseMesh(cube(10)).volumeCm3).toBe(1)
    expect(analyseMesh(box([0, 0, 0], [10, 20, 12.5])).volumeCm3).toBe(2.5)
    expect(analyseMesh(cube(10, [-40, 7, 3])).volumeCm3).toBe(1)
  })

  it('reports a positive volume for a mesh that is inside out', () => {
    const insideOut = cube(10).map(([a, b, c]): Triangle => [a, c, b])
    expect(analyseMesh(insideOut).volumeCm3).toBe(1)
  })

  it('counts two separate cubes as two shells and spans both in the size', () => {
    const stats = analyseMesh([...cube(10), ...cube(10, [30, 5, 0])])
    expect(stats.triangles).toBe(24)
    expect(stats.shells).toBe(2)
    expect(stats.nonManifoldEdges).toBe(0)
    expect(stats.volumeCm3).toBe(2)
    expect(stats.min).toEqual([0, 0, 0])
    expect(stats.max).toEqual([40, 15, 10])
    expect(stats.size).toEqual([40, 15, 10])
  })

  it('counts the open edges of a mesh with a missing face', () => {
    const open = cube(10).filter((triangle) => !isOnTop(triangle, 10))
    const stats = analyseMesh(open)
    expect(stats.triangles).toBe(10)
    expect(stats.shells).toBe(1)
    expect(stats.nonManifoldEdges).toBe(4)
  })

  it('counts every edge of a single triangle as open', () => {
    const stats = analyseMesh([
      [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0]
      ]
    ])
    expect(stats.nonManifoldEdges).toBe(3)
    expect(stats.shells).toBe(1)
  })

  it('returns zeros for an empty mesh', () => {
    expect(analyseMesh([])).toEqual({ triangles: 0, min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0], volumeCm3: 0, shells: 0, nonManifoldEdges: 0 })
  })

  it('rounds sizes to a thousandth of a millimetre', () => {
    expect(analyseMesh(box([0, 0, 0], [1.00004, 2.0006, 3])).size).toEqual([1, 2.001, 3])
  })
})

describe('splitShells', () => {
  it('separates meshes that do not touch', () => {
    const first = cube(10)
    const second = cube(5, [20, 0, 0])
    const shells = splitShells([...first, ...second])
    expect(shells).toHaveLength(2)
    expectSameTriangles(shells[0], first)
    expectSameTriangles(shells[1], second)
  })

  it('keeps triangles together when they are listed out of order', () => {
    const first = cube(10)
    const second = cube(5, [20, 0, 0])
    const mixed = first.flatMap((triangle, index) => [triangle, second[index]])
    const shells = splitShells(mixed)
    expect(shells.map((shell) => shell.length)).toEqual([12, 12])
  })

  it('treats meshes that share a corner as one shell', () => {
    expect(splitShells([...cube(10), ...cube(10, [10, 10, 10])])).toHaveLength(1)
  })

  it('returns nothing for an empty mesh', () => {
    expect(splitShells([])).toEqual([])
  })
})

describe('splitIntoPieces', () => {
  it('keeps touching colours in one piece and separates the rest', () => {
    const base = cube(10)
    const far = cube(10, [50, 0, 0])
    const badge = box([2, 2, 10], [8, 8, 11])
    const pieces = splitIntoPieces(
      [
        { color: 'red', triangles: [...base, ...far] },
        { color: 'blue', triangles: badge }
      ],
      'tag'
    )
    expect(pieces.map((piece) => piece.name)).toEqual(['tag 1', 'tag 2'])
    expect(pieces[0].parts.map((part) => part.color)).toEqual(['red', 'blue'])
    expectSameTriangles(pieces[0].parts[0].triangles, base)
    expectSameTriangles(pieces[0].parts[1].triangles, badge)
    expect(pieces[1].parts.map((part) => part.color)).toEqual(['red'])
    expectSameTriangles(pieces[1].parts[0].triangles, far)
  })

  it('does not number a single piece', () => {
    const pieces = splitIntoPieces([{ color: '', triangles: cube(10) }], 'bracket')
    expect(pieces).toHaveLength(1)
    expect(pieces[0].name).toBe('bracket')
    expect(pieces[0].parts).toEqual([{ color: '', triangles: cube(10) }])
  })

  it('orders pieces from the front of the plate to the back, then left to right', () => {
    const pieces = splitIntoPieces([{ color: '', triangles: [...cube(5, [40, 30, 0]), ...cube(5, [20, 0, 0]), ...cube(5, [0, 0, 0])] }], 'p')
    const corners = pieces.map((piece) => analyseMesh(piece.parts[0].triangles).min)
    expect(corners).toEqual([
      [0, 0, 0],
      [20, 0, 0],
      [40, 30, 0]
    ])
  })

  it('joins pieces whose boxes are closer than 0.05 mm and separates them beyond that', () => {
    const near = splitIntoPieces([{ color: '', triangles: [...cube(10), ...cube(10, [10.04, 0, 0])] }], 'p')
    expect(near).toHaveLength(1)
    const apart = splitIntoPieces([{ color: '', triangles: [...cube(10), ...cube(10, [10.2, 0, 0])] }], 'p')
    expect(apart).toHaveLength(2)
  })
})

describe('paint states', () => {
  it('round trips every state from 0 to 18', () => {
    for (let state = 0; state <= 18; state++) expect(decodePaintState(encodePaintState(state))).toBe(state)
  })

  it('writes the codes slicers expect', () => {
    expect(encodePaintState(0)).toBe('')
    expect(encodePaintState(-2)).toBe('')
    expect(encodePaintState(1)).toBe('4')
    expect(encodePaintState(2)).toBe('8')
    expect(encodePaintState(3)).toBe('0C')
    expect(encodePaintState(4)).toBe('1C')
    expect(encodePaintState(13)).toBe('AC')
    expect(encodePaintState(18)).toBe('FC')
  })

  it('picks the colour that covers most of a triangle a slicer has split up', () => {
    expect(decodePaintState('441')).toBe(1)
    expect(decodePaintState('4882')).toBe(2)
    expect(decodePaintState('0C0C42')).toBe(3)
  })

  it('reads lower case codes too', () => {
    expect(decodePaintState('fc')).toBe(18)
  })

  it('turns painted colours into filament numbers and skips the part colour', () => {
    const triangles = cube(10)
    const numbers = new Map([
      ['#00ff00', 2],
      ['#0000ff', 3]
    ])
    const painter: Painter = (all) => all.map((triangle, index) => (index === 0 ? '#00ff00' : index === 1 ? '#0000ff' : index === 2 ? 'red' : null))
    const states = paintStatesFor(triangles, 'red', painter, (color) => numbers.get(color) ?? 9)
    expect(states).toEqual([2, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(paintStatesFor(triangles, 'red', null, () => 1)).toBeUndefined()
    expect(paintStatesFor(triangles, 'red', (all) => all.map(() => null), () => 1)).toBeUndefined()
    expect(paintStatesFor(triangles, 'red', (all) => all.map(() => 'red'), () => 1)).toBeUndefined()
  })
})

describe('colorToHex', () => {
  it('reads names, hex codes and OpenSCAD vectors', () => {
    expect(colorToHex('red')).toBe('#ff0000')
    expect(colorToHex('  SkyBlue ')).toBe('#87ceeb')
    expect(colorToHex('grey')).toBe(colorToHex('gray'))
    expect(colorToHex('#1A2b3C')).toBe('#1a2b3c')
    expect(colorToHex('#abc')).toBe('#aabbcc')
    expect(colorToHex('#abcd')).toBe('#aabbcc')
    expect(colorToHex('#11223344')).toBe('#112233')
    expect(colorToHex('[1, 0.5, 0]')).toBe('#ff8000')
    expect(colorToHex('[1, 0, 0, 0.3]')).toBe('#ff0000')
    expect(colorToHex('[2, -1, 0]')).toBe('#ff0000')
  })

  it('returns null for anything it does not know', () => {
    expect(colorToHex(undefined)).toBeNull()
    expect(colorToHex('')).toBeNull()
    expect(colorToHex('not-a-colour')).toBeNull()
    expect(colorToHex('#12')).toBeNull()
    expect(colorToHex('#ggg')).toBeNull()
    expect(colorToHex('[1, 0]')).toBeNull()
    expect(colorToHex('[a, b, c]')).toBeNull()
  })
})

describe('safeName', () => {
  it('makes a lower case file name and drops mesh extensions', () => {
    expect(safeName('My Part (v2).STL')).toBe('my-part-v2')
    expect(safeName('model.3mf')).toBe('model')
    expect(safeName('  spaced   name  ')).toBe('spaced-name')
    expect(safeName('snake_case-name')).toBe('snake_case-name')
    expect(safeName('a/b\\c:d')).toBe('a-b-c-d')
  })

  it('falls back to part when nothing usable is left', () => {
    expect(safeName('')).toBe('part')
    expect(safeName('***')).toBe('part')
    expect(safeName('.stl')).toBe('part')
  })
})

describe('escapeXml', () => {
  it('escapes the characters that would break an attribute', () => {
    expect(escapeXml('<a & "b">')).toBe('&lt;a &amp; &quot;b&quot;&gt;')
    expect(escapeXml('&lt;')).toBe('&amp;lt;')
    expect(escapeXml('plain text 1.5')).toBe('plain text 1.5')
  })
})

describe('meshXml', () => {
  it('shares vertices between triangles and skips triangles with no area', () => {
    const flat: Triangle = [
      [0, 0, 0],
      [0, 0, 0],
      [10, 0, 0]
    ]
    const xml = meshXml([...cube(10), flat])
    expect(xml.match(/<vertex /g)).toHaveLength(8)
    expect(xml.match(/<triangle /g)).toHaveLength(12)
  })

  it('moves the mesh by the offset and marks painted triangles', () => {
    const xml = meshXml(cube(1), [1, 1, 1], [1, 0, 3])
    expect(xml).toContain('<vertex x="-1.00000" y="-1.00000" z="-1.00000"/>')
    expect(xml.match(/paint_color="4"/g)).toHaveLength(1)
    expect(xml.match(/paint_color="0C"/g)).toHaveLength(1)
    expect(xml.match(/paint_color=/g)).toHaveLength(2)
  })
})

describe('write3mf and read3mf', () => {
  it('round trips a single part', () => {
    const triangles = box([0.5, -2, 0], [10.25, 3, 7.125])
    const archive = write3mf([{ name: 'Bracket', parts: [{ color: '', triangles }] }], 'My bracket')
    const files = unzipSync(archive)
    expect(Object.keys(files).sort()).toEqual(['3D/3dmodel.model', '[Content_Types].xml', '_rels/.rels'])
    const meshes = read3mf(archive)
    expect(meshes).toHaveLength(1)
    expect(meshes[0].name).toBe('bracket')
    expect(meshes[0].color).toBeUndefined()
    expect(meshes[0].paint).toBeUndefined()
    expectSameTriangles(meshes[0].triangles, triangles)
    expect(analyseMesh(meshes[0].triangles)).toEqual(analyseMesh(triangles))
  })

  it('escapes the title and the part name, and reads the name back', () => {
    const archive = write3mf([{ name: 'Nut & "Bolt" <M3>', parts: [{ color: '', triangles: cube(5) }] }], 'Tom & Jerry <3')
    expect(modelXml(archive)).toContain('<metadata name="Title">Tom &amp; Jerry &lt;3</metadata>')
    expect(modelXml(archive)).toContain('name="Nut &amp; &quot;Bolt&quot; &lt;M3&gt;"')
    expect(read3mf(archive)[0].name).toBe('nut-bolt-m3')
  })

  it('round trips the colours of a multi-colour part', () => {
    const base = cube(10)
    const badge = box([2, 2, 10], [8, 8, 11])
    const pieces: MeshPiece[] = [
      {
        name: 'tag',
        parts: [
          { color: 'red', triangles: base },
          { color: '#0000FF', triangles: badge }
        ]
      }
    ]
    const archive = write3mf(pieces, 'Tag')
    expect(Object.keys(unzipSync(archive))).toContain('Metadata/model_settings.config')
    const meshes = read3mf(archive)
    expect(meshes.map((mesh) => mesh.color)).toEqual(['#ff0000', '#0000ff'])
    expect(meshes.map((mesh) => mesh.name)).toEqual(['tag', 'tag-2'])
    expectSameTriangles(meshes[0].triangles, base)
    expectSameTriangles(meshes[1].triangles, badge)
    expect(meshes.every((mesh) => mesh.paint === undefined)).toBe(true)
  })

  it('keeps separate pieces as separate objects', () => {
    const pieces: MeshPiece[] = [
      { name: 'hook', parts: [{ color: 'green', triangles: cube(10) }] },
      { name: 'stand', parts: [{ color: 'green', triangles: cube(6, [30, 0, 0]) }] }
    ]
    const archive = write3mf(pieces, 'Set')
    expect(modelXml(archive).match(/<item /g)).toHaveLength(2)
    const meshes = read3mf(archive)
    expect(meshes.map((mesh) => mesh.name)).toEqual(['hook', 'stand'])
    expect(meshes.map((mesh) => mesh.color)).toEqual(['#008000', '#008000'])
    expectSameTriangles(meshes[1].triangles, cube(6, [30, 0, 0]))
  })

  it('round trips painted triangles and their colour', () => {
    const triangles = cube(10)
    const top = triangles.filter((triangle) => isOnTop(triangle, 10))
    const painter: Painter = (all) => all.map((triangle) => (isOnTop(triangle, 10) ? '#00ff00' : null))
    const archive = write3mf([{ name: 'cube', parts: [{ color: '#ff0000', triangles }] }], 'Painted', painter)
    expect(modelXml(archive).match(/paint_color="8"/g)).toHaveLength(2)
    expect(modelXml(archive).match(/paint_color=/g)).toHaveLength(2)
    const meshes = read3mf(archive)
    expect(meshes).toHaveLength(1)
    expect(meshes[0].color).toBe('#ff0000')
    expectSameTriangles(meshes[0].triangles, triangles)
    expect(meshes[0].paint).toHaveLength(2)
    expect(meshes[0].paint!.map((painted) => painted.color)).toEqual(['#00ff00', '#00ff00'])
    expectSameTriangles(
      meshes[0].paint!.map((painted) => painted.points),
      top
    )
  })

  it('writes no paint when the painter leaves everything in the part colour', () => {
    const painter: Painter = (all) => all.map(() => null)
    const archive = write3mf([{ name: 'cube', parts: [{ color: '#ff0000', triangles: cube(10) }] }], 'Plain', painter)
    expect(modelXml(archive)).not.toContain('paint_color')
    expect(read3mf(archive)[0].paint).toBeUndefined()
  })

  it('returns nothing for an archive without a model', () => {
    expect(read3mf(write3mf([], 'Empty'))).toEqual([])
  })
})
