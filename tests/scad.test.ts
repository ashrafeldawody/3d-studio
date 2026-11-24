import { describe, expect, it } from 'vitest'
import {
  GEOMETRY_MODULE,
  appendStatement,
  applyOperations,
  bakeOperations,
  duplicateStatement,
  findParameters,
  findParts,
  formatNumber,
  generateColorPass,
  generateWithOperations,
  geometryStatements,
  isolateStatement,
  moveStatement,
  paintStatement,
  parameterStyle,
  prefixStatement,
  removeStatement,
  replaceColorLiteral,
  rotateStatement,
  scaleStatement,
  sceneObjects,
  setParameter,
  splitTopLevel,
  statementLabel,
  wrapWithOperation
} from '@shared/scad'
import type { ModelParameter, Operation } from '@shared/types'

const texts = (source: string): string[] => splitTopLevel(source).map((statement) => statement.text)
const kinds = (source: string): string[] => splitTopLevel(source).map((statement) => statement.kind)
const geometry = (source: string): string[] => geometryStatements(source).map((statement) => statement.text)

const parameterNamed = (source: string, name: string): ModelParameter => {
  const parameter = findParameters(source).find((item) => item.name === name)
  if (!parameter) throw new Error(`no parameter called ${name}`)
  return parameter
}

const lineOf = (code: string, needle: string): number => {
  const index = code.split('\n').findIndex((line) => line.includes(needle))
  if (index < 0) throw new Error(`"${needle}" is not in the code`)
  return index + 1
}

const translate = (x: number, y: number, z: number, enabled = true): Operation => ({ id: `t${x}${y}${z}`, kind: 'translate', enabled, x, y, z })

describe('splitTopLevel', () => {
  it('splits assignments, definitions and shapes and classifies them', () => {
    const source = 'width = 10;\n$fn = 64;\nmodule peg(h) { cylinder(h = h, d = 4); }\nfunction twice(x) = x * 2;\ncube(width);\npeg(5);'
    expect(texts(source)).toEqual(['width = 10;', '$fn = 64;', 'module peg(h) { cylinder(h = h, d = 4); }', 'function twice(x) = x * 2;', 'cube(width);', 'peg(5);'])
    expect(kinds(source)).toEqual(['assignment', 'assignment', 'definition', 'definition', 'geometry', 'geometry'])
  })

  it('records where each statement starts and ends', () => {
    const source = '\n\n  a = 1;\n\ncube(a);\n'
    const [assignment, shape] = splitTopLevel(source)
    expect(assignment.startLine).toBe(3)
    expect(shape.startLine).toBe(5)
    expect(source.slice(assignment.start, assignment.end)).toBe('a = 1;')
    expect(source.slice(shape.start, shape.end)).toBe('cube(a);')
  })

  it('does not split on semicolons or braces inside strings', () => {
    const source = 'text("a;b}{c");\necho("say \\"hi; there\\" {");\ncube(1);'
    expect(texts(source)).toEqual(['text("a;b}{c");', 'echo("say \\"hi; there\\" {");', 'cube(1);'])
  })

  it('ignores comments between and inside statements', () => {
    const source = '// first; not code {\ncube(1); /* block; } */ sphere(2);\ntranslate([1, 0, 0]) // move; it\n  cube(3);\n/* trailing */'
    expect(texts(source)).toEqual(['cube(1);', 'sphere(2);', 'translate([1, 0, 0]) // move; it\n  cube(3);'])
  })

  it('keeps nested blocks together', () => {
    const source = 'for (i = [0 : 2]) { translate([i * 10, 0, 0]) { cube(1); sphere(1); } }\ndifference() { cube(10); cylinder(h = 20, d = 3); }'
    expect(texts(source)).toHaveLength(2)
    expect(kinds(source)).toEqual(['geometry', 'geometry'])
  })

  it('keeps an if / else if / else chain as one statement', () => {
    const chain = 'if (a) { cube(1); } else if (b) { sphere(1); }\n// or\nelse { cylinder(1); }'
    expect(texts(`${chain}\ncube(2);`)).toEqual([chain, 'cube(2);'])
  })

  it('keeps an if / else without braces as one statement', () => {
    expect(texts('if (part == "lid") lid(); else body();\ncube(2);')).toEqual(['if (part == "lid") lid(); else body();', 'cube(2);'])
    expect(texts('if (a) cube(1);\nelse if (b) sphere(1);\nelse { cylinder(1); }\ncube(2);')).toHaveLength(2)
    expect(texts('if (a) { cube(1); } else sphere(1);\ncube(2);')).toEqual(['if (a) { cube(1); } else sphere(1);', 'cube(2);'])
  })

  it('does not mistake a name starting with else for an else branch', () => {
    expect(texts('cube(1);\nelsewhere = 2;')).toEqual(['cube(1);', 'elsewhere = 2;'])
  })

  it('treats include and use lines as directives that end at the closing bracket', () => {
    const source = 'include <lib/shapes.scad>\nuse <MCAD/gears.scad>;\ncube(1);'
    const statements = splitTopLevel(source)
    expect(statements.map((statement) => statement.kind)).toEqual(['directive', 'directive', 'geometry'])
    expect(statements[0].text).toBe('include <lib/shapes.scad>')
    expect(statements[1].text.startsWith('use <MCAD/gears.scad>')).toBe(true)
    expect(statements[2].text).toBe('cube(1);')
  })

  it('accepts a last statement without a semicolon and an empty file', () => {
    expect(texts('a = 1;\ncube(a)')).toEqual(['a = 1;', 'cube(a)'])
    expect(texts('')).toEqual([])
    expect(texts('  // only a comment\n')).toEqual([])
  })

  it('does not treat a comparison as an assignment', () => {
    expect(kinds('a == 1;')).toEqual(['geometry'])
  })
})

describe('findParts', () => {
  it('lists the default part first, then every part the code checks for, once', () => {
    const source = 'part = "lid";\nif (part == "body") body();\nif (part == "lid") lid();\nif ("all" == part) { body(); lid(); }\nif (part == "body") extra();'
    expect(findParts(source)).toEqual({ parts: ['lid', 'body', 'all'], defaultPart: 'lid' })
  })

  it('has no default when the code never assigns part', () => {
    expect(findParts('if (part == "a") cube(1);')).toEqual({ parts: ['a'], defaultPart: '' })
    expect(findParts('cube(1);')).toEqual({ parts: [], defaultPart: '' })
  })

  it('ignores other variables that merely end in part', () => {
    expect(findParts('subpart = "x";\nif (subpart == "x") cube(1);').parts).toEqual([])
  })
})

describe('findParameters and setParameter', () => {
  const source = [
    'width = 40;',
    'depth = -2.5;',
    'ratio = .5;',
    'big = 1e3;',
    'rounded = true;',
    'label = "Hi; there";',
    '$fn = 64;',
    'wall = width / 10;',
    'sizes = [1, 2];',
    'module box() { inner = 3; cube(inner); }',
    'box();'
  ].join('\n')

  it('finds plain numbers, booleans and strings at the top level only', () => {
    expect(findParameters(source).map(({ name, kind, value }) => ({ name, kind, value }))).toEqual([
      { name: 'width', kind: 'number', value: 40 },
      { name: 'depth', kind: 'number', value: -2.5 },
      { name: 'ratio', kind: 'number', value: 0.5 },
      { name: 'big', kind: 'number', value: 1000 },
      { name: 'rounded', kind: 'boolean', value: true },
      { name: 'label', kind: 'string', value: 'Hi; there' }
    ])
  })

  it('skips special variables such as $fn', () => {
    expect(findParameters('$fn = 64;\n$fa = 1;\nsize = 3;').map((parameter) => parameter.name)).toEqual(['size'])
  })

  it('points at the exact text of each value', () => {
    for (const parameter of findParameters(source)) {
      const raw = source.slice(parameter.start, parameter.end)
      expect(parameter.kind === 'string' ? raw : String(parameter.value)).toBe(parameter.kind === 'string' ? '"Hi; there"' : parameter.kind === 'boolean' ? raw : String(Number(raw)))
    }
    expect(source.slice(parameterNamed(source, 'depth').start, parameterNamed(source, 'depth').end)).toBe('-2.5')
    expect(parameterNamed(source, 'label').line).toBe(6)
  })

  it('writes a number back and reads the same number again', () => {
    const changed = setParameter(source, parameterNamed(source, 'width'), 12.5)
    expect(changed.split('\n')[0]).toBe('width = 12.5;')
    expect(parameterNamed(changed, 'width').value).toBe(12.5)
    expect(changed.split('\n').slice(1)).toEqual(source.split('\n').slice(1))
  })

  it('round trips negatives in both directions', () => {
    const negative = setParameter(source, parameterNamed(source, 'width'), -3)
    expect(parameterNamed(negative, 'width').value).toBe(-3)
    const positive = setParameter(source, parameterNamed(source, 'depth'), 7)
    expect(positive.split('\n')[1]).toBe('depth = 7;')
    expect(parameterNamed(positive, 'depth').value).toBe(7)
  })

  it('rounds numbers to four decimals when writing', () => {
    const changed = setParameter(source, parameterNamed(source, 'ratio'), 0.1 + 0.2)
    expect(changed.split('\n')[2]).toBe('ratio = 0.3;')
  })

  it('round trips booleans', () => {
    const changed = setParameter(source, parameterNamed(source, 'rounded'), false)
    expect(changed.split('\n')[4]).toBe('rounded = false;')
    expect(parameterNamed(changed, 'rounded').value).toBe(false)
    expect(parameterNamed(changed, 'rounded').kind).toBe('boolean')
  })

  it('round trips strings, including quotes and backslashes', () => {
    const plain = setParameter(source, parameterNamed(source, 'label'), 'Anna')
    expect(plain.split('\n')[5]).toBe('label = "Anna";')
    expect(parameterNamed(plain, 'label').value).toBe('Anna')
    const tricky = 'a "quoted" name \\ with; a slash'
    const quoted = setParameter(source, parameterNamed(source, 'label'), tricky)
    expect(parameterNamed(quoted, 'label').value).toBe(tricky)
    const again = setParameter(quoted, parameterNamed(quoted, 'label'), `${tricky}!`)
    expect(parameterNamed(again, 'label').value).toBe(`${tricky}!`)
    expect(findParameters(again).map((parameter) => parameter.name)).toEqual(findParameters(source).map((parameter) => parameter.name))
  })

  it('keeps several edits in a row consistent', () => {
    let code = source
    code = setParameter(code, parameterNamed(code, 'width'), 123.456)
    code = setParameter(code, parameterNamed(code, 'label'), 'longer label than before')
    code = setParameter(code, parameterNamed(code, 'depth'), -0.25)
    code = setParameter(code, parameterNamed(code, 'rounded'), false)
    expect(Object.fromEntries(findParameters(code).map((parameter) => [parameter.name, parameter.value]))).toEqual({
      width: 123.456,
      depth: -0.25,
      ratio: 0.5,
      big: 1000,
      rounded: false,
      label: 'longer label than before'
    })
  })

  it('uses the last definition when a name is assigned twice, because that is the one OpenSCAD uses', () => {
    const twice = 'size = 10;\nother = 1;\nsize = 20;\ncube(size);'
    const parameters = findParameters(twice)
    expect(parameters.map((parameter) => parameter.name)).toEqual(['size', 'other'])
    expect(parameters[0].value).toBe(20)
    expect(parameters[0].line).toBe(3)
    expect(setParameter(twice, parameters[0], 30)).toBe('size = 10;\nother = 1;\nsize = 30;\ncube(size);')
  })
})

describe('parameterStyle', () => {
  it('treats angle names as degrees', () => {
    expect(parameterStyle('tilt_angle', 30)).toEqual({ unit: '°', min: 0, max: 90, step: 1 })
    expect(parameterStyle('angle', 0)).toEqual({ unit: '°', min: 0, max: 90, step: 1 })
    expect(parameterStyle('lid_deg', 90)).toEqual({ unit: '°', min: 0, max: 90, step: 1 })
    expect(parameterStyle('twist_degrees', 120)).toEqual({ unit: '°', min: 0, max: 180, step: 1 })
    expect(parameterStyle('sweep_angle', 180)).toEqual({ unit: '°', min: 0, max: 180, step: 1 })
    expect(parameterStyle('sweep_angle', 270)).toEqual({ unit: '°', min: 0, max: 360, step: 1 })
    expect(parameterStyle('tilt_angle', -30)).toEqual({ unit: '°', min: -180, max: 180, step: 1 })
    expect(parameterStyle('tilt_angle', -200)).toEqual({ unit: '°', min: -180, max: 360, step: 1 })
  })

  it('treats count names as whole numbers without a unit', () => {
    expect(parameterStyle('hole_count', 4)).toEqual({ unit: '', min: 1, max: 12, step: 1 })
    expect(parameterStyle('count', 2)).toEqual({ unit: '', min: 1, max: 10, step: 1 })
    expect(parameterStyle('slot_number', 0)).toEqual({ unit: '', min: 0, max: 10, step: 1 })
    expect(parameterStyle('gear_teeth', 24)).toEqual({ unit: '', min: 1, max: 72, step: 1 })
    for (const name of ['grid_rows', 'grid_columns', 'grid_cols', 'polygon_sides', 'ring_segments', 'part_copies']) {
      expect(parameterStyle(name, 1)).toEqual({ unit: '', min: 1, max: 10, step: 1 })
    }
    expect(parameterStyle('hole_count', 0.5).min).toBe(0)
    expect(parameterStyle('hole_count', -3)).toEqual({ unit: '', min: 0, max: 10, step: 1 })
  })

  it('treats percent names as 0 to 100', () => {
    expect(parameterStyle('infill_percent', 15)).toEqual({ unit: '%', min: 0, max: 100, step: 1 })
    expect(parameterStyle('infill_percent', 250)).toEqual({ unit: '%', min: 0, max: 100, step: 1 })
  })

  it('treats everything else as millimetres with a range that follows the value', () => {
    expect(parameterStyle('width', 40)).toEqual({ unit: 'mm', min: 0, max: 120, step: 1 })
    expect(parameterStyle('wall', 2)).toEqual({ unit: 'mm', min: 0, max: 6, step: 0.5 })
    expect(parameterStyle('gap', 0)).toEqual({ unit: 'mm', min: -10, max: 10, step: 0.1 })
    expect(parameterStyle('offset', -5)).toEqual({ unit: 'mm', min: -15, max: 15, step: 0.5 })
    const fine = parameterStyle('clearance', 0.25)
    expect(fine.unit).toBe('mm')
    expect(fine.step).toBeCloseTo(0.01, 10)
    expect(fine.min).toBe(0)
    expect(fine.max).toBeCloseTo(1.25, 10)
    const small = parameterStyle('lip', 0.2)
    expect(small.step).toBeCloseTo(0.1, 10)
    expect(small.max).toBeCloseTo(1.2, 10)
  })

  it('only matches the listed endings, and the whole word for angle and count', () => {
    expect(parameterStyle('triangle', 30).unit).toBe('mm')
    expect(parameterStyle('angle_offset', 30).unit).toBe('mm')
    expect(parameterStyle('account', 3).unit).toBe('mm')
    expect(parameterStyle('percent', 3).unit).toBe('mm')
    expect(parameterStyle('Tilt_Angle', 30).unit).toBe('mm')
  })
})

describe('generateWithOperations', () => {
  const source = 'width = 10;\n\ncube(width);\n// note\ntranslate([20, 0, 0])\n  sphere(5);\n'

  it('returns the source untouched when no operation is enabled', () => {
    const generated = generateWithOperations(source, [translate(1, 2, 3, false)])
    expect(generated.code).toBe(source)
    expect(generated.mapLine(4)).toBe(4)
  })

  it('moves the shapes into one module and applies the operations to it', () => {
    const generated = generateWithOperations(source, [translate(1, 2, 3), translate(9, 9, 9, false)])
    const statements = splitTopLevel(generated.code)
    expect(statements.map((statement) => statement.kind)).toEqual(['assignment', 'definition', 'geometry'])
    expect(statements[2].text).toBe(`translate([1, 2, 3]) ${GEOMETRY_MODULE}();`)
    expect(statements[1].text).toContain('cube(width);')
    expect(statements[1].text).toContain('sphere(5);')
  })

  it('keeps every original line in place and maps module lines back to the source', () => {
    const generated = generateWithOperations(source, [translate(1, 2, 3)])
    const lines = generated.code.split('\n')
    expect(lines[0]).toBe('width = 10;')
    expect(lines[2].trim()).toBe('')
    expect(lines[3]).toBe('// note')
    expect(generated.mapLine(1)).toBe(1)
    expect(generated.mapLine(4)).toBe(4)
    expect(generated.mapLine(lineOf(generated.code, 'cube(width);'))).toBe(3)
    expect(generated.mapLine(lineOf(generated.code, 'translate([20, 0, 0])'))).toBe(5)
    expect(generated.mapLine(lineOf(generated.code, 'sphere(5);'))).toBe(6)
  })

  it('maps lines of a statement that spans several lines', () => {
    const tall = 'difference() {\n  cube(10);\n  sphere(\n    7\n  );\n}\ncube(1);'
    const generated = generateWithOperations(tall, [translate(0, 0, 1)])
    expect(generated.mapLine(lineOf(generated.code, 'difference() {'))).toBe(1)
    expect(generated.mapLine(lineOf(generated.code, '    7'))).toBe(4)
    expect(generated.mapLine(lineOf(generated.code, 'cube(1);'))).toBe(7)
  })

  it('picks a module name the source does not use yet', () => {
    const taken = `module ${GEOMETRY_MODULE}() { cube(1); }\n${GEOMETRY_MODULE}();`
    const generated = generateWithOperations(taken, [translate(1, 0, 0)])
    expect(generated.code).toContain(`module ${GEOMETRY_MODULE}_2() {`)
    expect(generated.code.trimEnd().endsWith(`translate([1, 0, 0]) ${GEOMETRY_MODULE}_2();`)).toBe(true)
  })
})

describe('generateColorPass', () => {
  it('adds the colour filter after the model when nothing has to be subtracted', () => {
    const pass = generateColorPass('color("red") cube(1);', [], 'red', false)
    expect(pass.code.startsWith('color("red") cube(1);')).toBe(true)
    expect(pass.code).toContain('$studio_color_target = "red";')
    expect(pass.code).toContain('module color(c, alpha = 1)')
    expect(pass.mapLine(1)).toBe(1)
  })

  it('subtracts the uncoloured shape from the coloured one when asked', () => {
    const pass = generateColorPass('color("red") cube(1);', [], 'red', true)
    expect(pass.code).toContain('difference() {')
    expect(pass.code).toContain(`union() { $studio_color_target = "red"; ${GEOMETRY_MODULE}(); }`)
    expect(pass.code).toContain(`union() { $studio_color_target = ""; ${GEOMETRY_MODULE}(); }`)
  })
})

describe('wrapWithOperation and applyOperations', () => {
  it('formats numbers without float noise', () => {
    expect(formatNumber(0.1 + 0.2)).toBe('0.3')
    expect(formatNumber(2)).toBe('2')
    expect(formatNumber(-1.23456789)).toBe('-1.2346')
    expect(formatNumber(Number.NaN)).toBe('0')
    expect(formatNumber(Infinity)).toBe('0')
  })

  it('rotates, scales and mirrors around a centre when one is given', () => {
    expect(wrapWithOperation({ id: 'r', kind: 'rotate', enabled: true, x: 0, y: 0, z: 90 }, 'm()')).toBe('rotate([0, 0, 90]) m()')
    expect(wrapWithOperation({ id: 'r', kind: 'rotate', enabled: true, x: 0, y: 0, z: 90, center: [5, 0, 2] }, 'm()')).toBe(
      'translate([5, 0, 2]) rotate([0, 0, 90]) translate([-5, 0, -2]) m()'
    )
    expect(wrapWithOperation({ id: 's', kind: 'scale', enabled: true, x: 2, y: 1, z: 1, center: [0, 0, 0] }, 'm()')).toBe('scale([2, 1, 1]) m()')
    expect(wrapWithOperation({ id: 'm', kind: 'mirror', enabled: true, axis: 'y' }, 'm()')).toBe('mirror([0, 1, 0]) m()')
  })

  it('cuts with a box on the side that is kept', () => {
    const below = wrapWithOperation({ id: 'c', kind: 'cut', enabled: true, axis: 'z', position: 5, keep: 'below' }, 'm()')
    expect(below).toBe('intersection() {\n  m();\n  translate([-2000, -2000, -2000]) cube([4000, 4000, 2005]);\n}')
    const above = wrapWithOperation({ id: 'c', kind: 'cut', enabled: true, axis: 'x', position: 5, keep: 'above' }, 'm()')
    expect(above).toContain('translate([5, -2000, -2000]) cube([1995, 4000, 4000]);')
  })

  it('adds and removes boxes whichever way round their corners are given', () => {
    const removed = wrapWithOperation({ id: 'b', kind: 'removeBox', enabled: true, min: [10, 0, 0], max: [0, 5, 2] }, 'm()')
    expect(removed).toBe('difference() {\n  m();\n  translate([0, 0, 0]) cube([10, 5, 2]);\n}')
    const added = wrapWithOperation({ id: 'b', kind: 'addBox', enabled: true, min: [0, 0, 0], max: [1, 2, 3] }, 'm()')
    expect(added).toBe('union() {\n  m();\n  translate([0, 0, 0]) cube([1, 2, 3]);\n}')
  })

  it('applies enabled operations in order, the first one innermost', () => {
    const ops: Operation[] = [translate(1, 2, 3), translate(7, 7, 7, false), { id: 'r', kind: 'rotate', enabled: true, x: 0, y: 0, z: 90 }]
    expect(applyOperations(ops, 'm()')).toBe('rotate([0, 0, 90]) translate([1, 2, 3]) m()')
  })
})

describe('bakeOperations', () => {
  const source = 'width = 10;\n\n\n\ncube(width);\nmodule peg() { cylinder(h = 5, d = 2); }\ntranslate([20, 0, 0])\n  peg();\n'

  it('leaves the source alone when there is nothing to bake', () => {
    expect(bakeOperations(source, [])).toBe(source)
    expect(bakeOperations(source, [translate(1, 2, 3, false)])).toBe(source)
  })

  it('writes the operations into the code around one module holding every shape', () => {
    const baked = bakeOperations(source, [translate(1, 2, 3), { id: 'r', kind: 'rotate', enabled: true, x: 0, y: 0, z: 90 }])
    const statements = splitTopLevel(baked)
    expect(statements.map((statement) => statement.kind)).toEqual(['assignment', 'definition', 'definition', 'geometry'])
    expect(statements[3].text).toBe(`rotate([0, 0, 90]) translate([1, 2, 3]) ${GEOMETRY_MODULE}();`)
    expect(statements[2].text).toBe(`module ${GEOMETRY_MODULE}() {\n  cube(width);\n  translate([20, 0, 0])\n    peg();\n}`)
    expect(baked).not.toMatch(/\n{3,}/)
    expect(baked.endsWith('\n')).toBe(true)
  })

  it('keeps the parameters adjustable after baking', () => {
    const baked = bakeOperations(source, [translate(1, 2, 3)])
    expect(findParameters(baked).map((parameter) => [parameter.name, parameter.value])).toEqual([['width', 10]])
  })

  it('does not add a semicolon after a block operation', () => {
    const baked = bakeOperations('cube(10);', [{ id: 'c', kind: 'cut', enabled: true, axis: 'z', position: 5, keep: 'below' }])
    expect(baked.trimEnd().endsWith('}')).toBe(true)
    expect(geometry(baked)).toHaveLength(1)
    expect(geometry(baked)[0].startsWith('intersection() {')).toBe(true)
  })

  it('can be baked twice without the module names clashing', () => {
    const once = bakeOperations('cube(10);', [translate(1, 0, 0)])
    const twice = bakeOperations(once, [translate(0, 1, 0)])
    expect(twice).toContain(`module ${GEOMETRY_MODULE}() {`)
    expect(twice).toContain(`module ${GEOMETRY_MODULE}_2() {`)
    expect(geometry(twice)).toEqual([`translate([0, 1, 0]) ${GEOMETRY_MODULE}_2();`])
  })
})

describe('scene objects', () => {
  it('labels a statement by the first call that is not a wrapper', () => {
    expect(statementLabel('translate([1, 0, 0]) color("red") rounded_box(10);')).toBe('rounded box')
    expect(statementLabel('difference() { cube(10); sphere(4); }')).toBe('cube')
    expect(statementLabel('translate([1, 0, 0]) union() {}')).toBe('translate')
  })

  it('lists one object per shape statement', () => {
    expect(sceneObjects('a = 1;\ncube(a);\nmodule m() { sphere(1); }\nm();')).toEqual([
      { index: 0, label: 'cube' },
      { index: 1, label: 'm' }
    ])
  })

  it('isolates one shape and keeps everything it depends on', () => {
    const source = 'a = 1;\ncube(a);\nmodule m() { sphere(a); }\nm();\n'
    expect(isolateStatement(source, 1)).toBe('a = 1;\n\nmodule m() { sphere(a); }\n\nm();\n')
    expect(isolateStatement(source, 5)).toBeNull()
  })

  it('appends and prefixes statements', () => {
    expect(appendStatement('cube(1);\n\n\n', 'sphere(2);')).toBe('cube(1);\n\nsphere(2);\n')
    expect(prefixStatement('a = 1;\ncube(a);', 0, 'mirror([1, 0, 0])')).toBe('a = 1;\nmirror([1, 0, 0]) cube(a);')
    expect(prefixStatement('cube(1);', 3, 'mirror([1, 0, 0])')).toBe('cube(1);')
  })
})

describe('moveStatement', () => {
  it('adds a translate in front of a shape that has none', () => {
    expect(moveStatement('a = 1;\ncube(5);\nsphere(2);', 0, [1, 0, -2.5])).toBe('a = 1;\ntranslate([1, 0, -2.5]) cube(5);\nsphere(2);')
  })

  it('merges into a leading translate instead of stacking a second one', () => {
    expect(moveStatement('translate([1, 2, 3]) cube(5);', 0, [1, 1, 1])).toBe('translate([2, 3, 4]) cube(5);')
    expect(moveStatement('translate(v = [1, 2, 3]) cube(5);', 0, [0, 0, 1])).toBe('translate([1, 2, 4]) cube(5);')
    expect(moveStatement('translate([-1.5, .5, 1e1])\n  cube(5);', 0, [0.5, 0.5, 0])).toBe('translate([-1, 1, 10]) cube(5);')
    expect(moveStatement('translate([0.1, 0, 0]) cube(5);', 0, [0.2, 0, 0])).toBe('translate([0.3, 0, 0]) cube(5);')
  })

  it('drops the translate when the shape is moved back to where it started', () => {
    expect(moveStatement('translate([1, 2, 3]) cube(5);', 0, [-1, -2, -3])).toBe('cube(5);')
  })

  it('does not merge into a translate written with variables', () => {
    expect(moveStatement('translate([w, 0, 0]) cube(5);', 0, [1, 0, 0])).toBe('translate([1, 0, 0]) translate([w, 0, 0]) cube(5);')
  })

  it('changes only the chosen shape and ignores no-ops', () => {
    const source = 'translate([1, 0, 0]) cube(5);\ntranslate([2, 0, 0]) sphere(1);'
    expect(moveStatement(source, 1, [0, 5, 0])).toBe('translate([1, 0, 0]) cube(5);\ntranslate([2, 5, 0]) sphere(1);')
    expect(moveStatement('cube(5);', 0, [0, 0, 0])).toBe('cube(5);')
    expect(moveStatement('cube(5);', 4, [1, 1, 1])).toBe('cube(5);')
  })
})

describe('removeStatement', () => {
  it('removes the whole line of a shape', () => {
    expect(removeStatement('a = 1;\ncube(1);\nsphere(2);\n', 0)).toBe('a = 1;\nsphere(2);\n')
    expect(removeStatement('a = 1;\ncube(1);\nsphere(2);\n', 1)).toBe('a = 1;\ncube(1);\n')
    expect(removeStatement('a = 1;\n  cube(1);\nsphere(2);', 0)).toBe('a = 1;\nsphere(2);')
  })

  it('removes a shape that spans several lines', () => {
    expect(removeStatement('difference() {\n  cube(10);\n  sphere(6);\n}\ncube(1);', 0)).toBe('cube(1);')
  })

  it('leaves the neighbours alone when two shapes share a line', () => {
    expect(geometry(removeStatement('cube(1); sphere(2);\n', 1))).toEqual(['cube(1);'])
    expect(removeStatement('cube(1); sphere(2);\n', 0)).toBe('sphere(2);\n')
  })

  it('removes an if / else without braces completely', () => {
    expect(removeStatement('if (a) cube(1); else sphere(1);\ncube(2);', 0)).toBe('cube(2);')
  })

  it('does nothing for an index that does not exist', () => {
    expect(removeStatement('cube(1);', 2)).toBe('cube(1);')
  })
})

describe('duplicateStatement', () => {
  it('puts a moved copy right after the original', () => {
    expect(duplicateStatement('cube(5);\nsphere(1);', 0, [10, 0, 0])).toBe('cube(5);\ntranslate([10, 0, 0]) cube(5);\nsphere(1);')
  })

  it('merges the offset into a translate the original already has', () => {
    expect(duplicateStatement('translate([1, 2, 3]) cube(5);', 0, [10, 0, 0])).toBe('translate([1, 2, 3]) cube(5);\ntranslate([11, 2, 3]) cube(5);')
  })

  it('makes an exact copy for a zero offset and nothing for a missing index', () => {
    expect(geometry(duplicateStatement('cube(5);', 0, [0, 0, 0]))).toEqual(['cube(5);', 'cube(5);'])
    expect(duplicateStatement('cube(5);', 1, [1, 0, 0])).toBe('cube(5);')
  })
})

describe('paintStatement', () => {
  it('adds a colour to a shape that has none', () => {
    expect(paintStatement('a = 1;\ncube(a);', 0, '#ff0000')).toBe('a = 1;\ncolor("#ff0000") cube(a);')
  })

  it('replaces an existing colour, wherever it sits among the leading transforms', () => {
    expect(paintStatement('color("red") cube(5);', 0, '#00ff00')).toBe('color("#00ff00") cube(5);')
    expect(paintStatement('translate([1, 0, 0]) color("red") cube(5);', 0, 'blue')).toBe('translate([1, 0, 0]) color("blue") cube(5);')
    expect(paintStatement('color([1, 0, 0]) cube(5);', 0, '#00ff00')).toBe('color("#00ff00") cube(5);')
    expect(paintStatement('color("red", 0.5) cube(5);', 0, '#00ff00')).toBe('color("#00ff00") cube(5);')
    expect(paintStatement('color("odd ) name") cube(5);', 0, 'red')).toBe('color("red") cube(5);')
  })

  it('removes the colour and nothing else', () => {
    expect(paintStatement('color("red") cube(5);', 0, null)).toBe('cube(5);')
    expect(paintStatement('translate([1, 0, 0]) color("red") rotate([0, 0, 5]) cube(5);', 0, null)).toBe('translate([1, 0, 0]) rotate([0, 0, 5]) cube(5);')
  })

  it('does not touch a colour deeper inside the shape', () => {
    const source = 'difference() { color("red") cube(5); sphere(2); }'
    expect(paintStatement(source, 0, 'blue')).toBe(`color("blue") ${source}`)
    expect(paintStatement(source, 0, null)).toBe(source)
  })

  it('does nothing when there is no colour to remove or no such shape', () => {
    expect(paintStatement('cube(5);', 0, null)).toBe('cube(5);')
    expect(paintStatement('cube(5);', 3, 'red')).toBe('cube(5);')
  })

  it('paints only the chosen shape', () => {
    expect(paintStatement('cube(1);\nsphere(2);', 1, 'red')).toBe('cube(1);\ncolor("red") sphere(2);')
  })
})

describe('replaceColorLiteral', () => {
  it('swaps every use of a colour, whatever its letter case, and counts them', () => {
    const source = 'color("red") cube(1);\ncolor("RED") sphere(1);\nlabel = "redder";\ncolor("blue") cube(2);'
    expect(replaceColorLiteral(source, 'red', '#ff0000')).toEqual({
      code: 'color("#ff0000") cube(1);\ncolor("#ff0000") sphere(1);\nlabel = "redder";\ncolor("blue") cube(2);',
      count: 2
    })
  })

  it('reports zero and leaves the code alone when the colour is not written out', () => {
    expect(replaceColorLiteral('color(main_colour) cube(1);', 'red', 'blue')).toEqual({ code: 'color(main_colour) cube(1);', count: 0 })
  })

  it('matches the colour text literally', () => {
    expect(replaceColorLiteral('color("a.b") cube(1); color("axb") cube(2);', 'a.b', 'red')).toEqual({
      code: 'color("red") cube(1); color("axb") cube(2);',
      count: 1
    })
    expect(replaceColorLiteral('color("#fff") cube(1);', '#FFF', '#000000').code).toBe('color("#000000") cube(1);')
  })
})

describe('rotateStatement', () => {
  it('is a no-op for no rotation or a missing shape', () => {
    expect(rotateStatement('cube(5);', 0, [0, 0, 1], 0, [0, 0, 0])).toBe('cube(5);')
    expect(rotateStatement('cube(5);', 0, [0, 0, 1], 0.00001, [1, 2, 3])).toBe('cube(5);')
    expect(rotateStatement('cube(5);', 2, [0, 0, 1], 90, [0, 0, 0])).toBe('cube(5);')
  })

  it('rotates around the given centre with a unit axis', () => {
    expect(rotateStatement('cube(5);', 0, [0, 0, 2], 90, [0, 0, 0])).toBe('rotate(a = 90, v = [0, 0, 1]) cube(5);')
    expect(rotateStatement('cube(5);', 0, [1, 0, 0], -45, [5, 5, 0])).toBe('translate([5, 5, 0]) rotate(a = -45, v = [1, 0, 0]) translate([-5, -5, 0]) cube(5);')
  })

  it('adds the extra shift on the way back from the centre', () => {
    expect(rotateStatement('cube(5);', 0, [1, 0, 0], 90, [5, 5, 0], [0, 0, 2.5])).toBe(
      'translate([5, 5, 2.5]) rotate(a = 90, v = [1, 0, 0]) translate([-5, -5, 0]) cube(5);'
    )
    expect(rotateStatement('cube(5);', 0, [1, 0, 0], 90, [0, 0, 0], [0, 0, 2.5])).toBe('translate([0, 0, 2.5]) rotate(a = 90, v = [1, 0, 0]) cube(5);')
  })
})

describe('scaleStatement', () => {
  it('is a no-op for a factor of one, a broken factor or a missing shape', () => {
    expect(scaleStatement('cube(5);', 0, [1, 1, 1], [0, 0, 0])).toBe('cube(5);')
    expect(scaleStatement('cube(5);', 0, [1.00001, 1, 1], [3, 3, 3])).toBe('cube(5);')
    expect(scaleStatement('cube(5);', 0, [0, Number.NaN, Infinity], [0, 0, 0])).toBe('cube(5);')
    expect(scaleStatement('cube(5);', 1, [2, 2, 2], [0, 0, 0])).toBe('cube(5);')
  })

  it('scales around the given centre and replaces unusable factors with one', () => {
    expect(scaleStatement('cube(5);', 0, [2, 1, 1], [0, 0, 0])).toBe('scale([2, 1, 1]) cube(5);')
    expect(scaleStatement('cube(5);', 0, [2, 0, 0.5], [1, 2, 3])).toBe('translate([1, 2, 3]) scale([2, 1, 0.5]) translate([-1, -2, -3]) cube(5);')
  })
})
