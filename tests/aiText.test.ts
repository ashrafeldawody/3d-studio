import { describe, expect, it } from 'vitest'
import { extractTextActions, findLoosely } from '@shared/aiText'

describe('extractTextActions', () => {
  it('reads a design from a json block and keeps the words around it', () => {
    const reply = 'Here is the box.\n```json\n{"parameters": {"w": 40}, "parts": [{"shape": "box", "size": ["w", 30, 10]}]}\n```\nDone.'
    const { actions, text } = extractTextActions(reply)
    expect(actions).toEqual([{ name: 'build_design', args: { design: { parameters: { w: 40 }, parts: [{ shape: 'box', size: ['w', 30, 10] }] } } }])
    expect(text).toBe('Here is the box.\n\nDone.')
  })

  it('reads tool calls written as text', () => {
    expect(extractTextActions('<tool_call>\n{"name": "set_parameters", "arguments": {"values": {"w": 50}}}\n</tool_call>').actions).toEqual([
      { name: 'set_parameters', args: { values: { w: 50 } } }
    ])
    expect(extractTextActions('```json\n{"name": "use_template", "arguments": "{\\"id\\": \\"knob\\"}"}\n```').actions).toEqual([{ name: 'use_template', args: { id: 'knob' } }])
    expect(extractTextActions('{"name": "read_design", "arguments": {}}').actions).toEqual([{ name: 'read_design', args: {} }])
  })

  it('reads OpenSCAD code blocks as a new model', () => {
    expect(extractTextActions('```openscad\ncube(10);\n```').actions).toEqual([{ name: 'write_model', args: { code: 'cube(10);\n' } }])
  })

  it('leaves ordinary replies alone', () => {
    const reply = 'All done. The box is 40 mm wide.\n[[option: Make it taller]]'
    expect(extractTextActions(reply)).toEqual({ actions: [], text: reply })
  })
})

describe('findLoosely', () => {
  it('finds a snippet whose spacing differs', () => {
    const code = 'module a() {\n  cube([10, 20, 30]);\n}\n'
    const found = findLoosely(code, 'cube([10,20,30]);')
    expect(found && code.slice(found.start, found.end)).toBe('cube([10, 20, 30]);')
  })

  it('refuses when the snippet is missing or appears twice', () => {
    expect(findLoosely('cube(1); cube(1);', 'cube(1);')).toBeNull()
    expect(findLoosely('cube(1);', 'sphere(1);')).toBeNull()
  })
})
