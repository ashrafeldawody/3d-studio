import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { fileStamps } from '../src/main/fileStamps'
import { findOnPath, isBareCommand, isFile, isFolder, programExists } from '../src/main/programs'

const scratch = mkdtempSync(join(tmpdir(), 'studio-programs-test-'))

afterAll(() => rmSync(scratch, { recursive: true, force: true }))

describe('isBareCommand', () => {
  it('tells a command name from a path', () => {
    expect(isBareCommand('openscad')).toBe(true)
    expect(isBareCommand('claude.exe')).toBe(true)
    expect(isBareCommand('C:\\Program Files\\OpenSCAD\\openscad.com')).toBe(false)
    expect(isBareCommand('/usr/bin/openscad')).toBe(false)
    expect(isBareCommand('./openscad')).toBe(false)
  })
})

describe('findOnPath', () => {
  const present = new Set([join('bin-b', 'openscad.com'), join('bin-c', 'openscad')])
  const exists = (path: string): boolean => present.has(path)

  it('returns the first match, trying each ending in every folder', () => {
    expect(findOnPath('openscad', ['bin-a', 'bin-b', 'bin-c'], ['', '.com', '.exe'], exists)).toBe(join('bin-b', 'openscad.com'))
    expect(findOnPath('openscad', ['bin-a', 'bin-c'], [''], exists)).toBe(join('bin-c', 'openscad'))
  })

  it('finds nothing when the command is not there', () => {
    expect(findOnPath('claude', ['bin-a', 'bin-b'], ['', '.exe'], exists)).toBeNull()
    expect(findOnPath('openscad', [], [''], exists)).toBeNull()
    expect(findOnPath('openscad', ['', 'bin-a'], [''], exists)).toBeNull()
  })
})

describe('programExists', () => {
  it('accepts a real file and refuses a folder, a missing path and an empty one', () => {
    const file = join(scratch, 'tool.exe')
    writeFileSync(file, '')
    expect(isFile(file)).toBe(true)
    expect(isFolder(scratch)).toBe(true)
    expect(isFile(scratch)).toBe(false)
    expect(programExists(file)).toBe(true)
    expect(programExists(scratch)).toBe(false)
    expect(programExists(join(scratch, 'missing.exe'))).toBe(false)
    expect(programExists('')).toBe(false)
    expect(programExists('   ')).toBe(false)
  })

  it('looks for a bare command on the PATH', () => {
    expect(programExists('node')).toBe(true)
    expect(programExists('surely-not-a-real-program-3d-studio')).toBe(false)
  })
})

describe('fileStamps', () => {
  it('lists every file under a folder with its modified time, in a steady order', () => {
    const lib = join(scratch, 'project', 'lib')
    mkdirSync(join(lib, 'extra'), { recursive: true })
    writeFileSync(join(lib, 'hardware.scad'), 'a')
    writeFileSync(join(lib, 'extra', 'gears.scad'), 'b')
    const when = new Date('2026-01-02T03:04:05Z')
    utimesSync(join(lib, 'hardware.scad'), when, when)
    utimesSync(join(lib, 'extra', 'gears.scad'), when, when)
    expect(fileStamps(lib, 'lib')).toEqual([`lib/extra/gears.scad:${when.getTime()}`, `lib/hardware.scad:${when.getTime()}`])
  })

  it('changes when a library file is rewritten', () => {
    const lib = join(scratch, 'changing', 'lib')
    mkdirSync(lib, { recursive: true })
    writeFileSync(join(lib, 'hardware.scad'), 'old')
    const before = new Date('2026-01-02T03:04:05Z')
    utimesSync(join(lib, 'hardware.scad'), before, before)
    const first = fileStamps(lib, 'lib')
    const after = new Date('2026-06-07T08:09:10Z')
    utimesSync(join(lib, 'hardware.scad'), after, after)
    expect(fileStamps(lib, 'lib')).not.toEqual(first)
  })

  it('is empty for a folder that does not exist', () => {
    expect(fileStamps(join(scratch, 'nowhere'), 'lib')).toEqual([])
  })
})
