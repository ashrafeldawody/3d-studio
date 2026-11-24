import { createHash } from 'crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, relative } from 'path'
import { strToU8, zipSync } from 'fflate'
import { afterAll, describe, expect, it } from 'vitest'
import {
  BusyProblem,
  InstallProblem,
  OPENSCAD_PROGRAM,
  SNAPSHOT_LISTING_URL,
  STABLE_OPENSCAD,
  compareVersions,
  downloadFile,
  entrySegments,
  entryTarget,
  findDownloadedOpenscad,
  installDownload,
  installFailureReason,
  installOpenscad,
  newestFirst,
  openscadStagingDir,
  openscadToolsDir,
  openscadVersionDir,
  parseChecksum,
  parseSnapshotListing,
  programCandidates,
  unpackedProgramFolder,
  unzipToFolder
} from '../src/main/openscadFiles'

const LISTING = `/**/
setSnapshotFileInfo('MAC_SNAPSHOT', 'OpenSCAD-2026.11.23', '71 MB', 'https://files.openscad.org/snapshots/OpenSCAD-2026.11.23.dmg');
setSnapshotFileInfo('WIN64_INSTALLER_SNAPSHOT', 'OpenSCAD-2026.11.23', '46 MB', 'https://files.openscad.org/snapshots/OpenSCAD-2026.11.23-x86-64-Installer.exe');
setSnapshotFileInfo('WIN64_ZIP_SNAPSHOT', 'OpenSCAD-2026.11.23', '68 MB', 'https://files.openscad.org/snapshots/OpenSCAD-2026.11.23-x86-64.zip');
setSnapshotFileInfo('LIN64_SNAPSHOT', 'OpenSCAD-2026.11.23', '81 MB', 'https://files.openscad.org/snapshots/OpenSCAD-2026.11.23-x86_64.AppImage');
`

const SNAPSHOT_URL = 'https://files.openscad.org/snapshots/OpenSCAD-2026.11.23-x86-64.zip'

const scratch = mkdtempSync(join(tmpdir(), 'studio-openscad-test-'))
let scratchCount = 0
const freshFolder = (): string => {
  const folder = join(scratch, `case-${scratchCount++}`)
  mkdirSync(folder, { recursive: true })
  return folder
}

afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')

const programZip = (topFolder: string): Uint8Array =>
  zipSync({
    [`${topFolder}/${OPENSCAD_PROGRAM}`]: strToU8('program'),
    [`${topFolder}/openscad.exe`]: [strToU8('x'.repeat(200000)), { level: 6 }],
    [`${topFolder}/libraries/MCAD/gears.scad`]: [strToU8('module gear() {}'), { level: 0 }]
  })

const answer = (body: Uint8Array | string, status = 200, length?: number): Response => {
  const bytes = typeof body === 'string' ? strToU8(body) : body
  return new Response(bytes as Uint8Array<ArrayBuffer>, { status, headers: { 'content-length': String(length ?? bytes.length) } })
}

function fakeSite(files: Record<string, Uint8Array | string>): { fetcher: (url: string) => Promise<Response>; asked: string[] } {
  const asked: string[] = []
  const fetcher = async (url: string): Promise<Response> => {
    asked.push(url)
    return url in files ? answer(files[url]) : answer('missing', 404)
  }
  return { fetcher, asked }
}

describe('parseSnapshotListing', () => {
  it('finds the Windows 64-bit zip and its version', () => {
    expect(parseSnapshotListing(LISTING)).toEqual({ version: '2026.11.23', url: SNAPSHOT_URL })
  })

  it('ignores the installer and other systems', () => {
    const withoutZip = LISTING.split('\n').filter((line) => !line.includes('WIN64_ZIP_SNAPSHOT')).join('\n')
    expect(parseSnapshotListing(withoutZip)).toBeNull()
  })

  it('refuses a link that is not a zip on the official download site', () => {
    const elsewhere = LISTING.replace(SNAPSHOT_URL, 'https://example.com/snapshots/OpenSCAD-2026.11.23-x86-64.zip')
    const installer = LISTING.replace(SNAPSHOT_URL, 'https://files.openscad.org/snapshots/OpenSCAD-2026.11.23-x86-64-Installer.exe')
    const climbing = LISTING.replace(SNAPSHOT_URL, 'https://files.openscad.org/snapshots/../OpenSCAD-2026.11.23-x86-64.zip')
    expect(parseSnapshotListing(elsewhere)).toBeNull()
    expect(parseSnapshotListing(installer)).toBeNull()
    expect(parseSnapshotListing(climbing)).toBeNull()
  })

  it('returns nothing for an empty or unrelated page', () => {
    expect(parseSnapshotListing('')).toBeNull()
    expect(parseSnapshotListing('<html>Not found</html>')).toBeNull()
  })
})

describe('parseChecksum', () => {
  it('reads the checksum in front of the file name', () => {
    const line = '3ba57ae4817f853adfa5c031f0646871448f68aec4897aeb43f75b2e9b813aef  OpenSCAD-2026.11.23-x86-64.zip\n'
    expect(parseChecksum(line)).toBe('3ba57ae4817f853adfa5c031f0646871448f68aec4897aeb43f75b2e9b813aef')
  })

  it('lowercases and accepts a bare checksum', () => {
    expect(parseChecksum('AB'.repeat(32))).toBe('ab'.repeat(32))
  })

  it('refuses anything that is not a SHA-256 checksum', () => {
    expect(parseChecksum('')).toBeNull()
    expect(parseChecksum('<html>404</html>')).toBeNull()
    expect(parseChecksum('abc123  file.zip')).toBeNull()
    expect(parseChecksum('a'.repeat(128))).toBeNull()
  })
})

describe('choosing the newest version', () => {
  it('compares versions by their numbers, not as text', () => {
    expect(compareVersions('2026.11.23', '2026.2.1')).toBeGreaterThan(0)
    expect(compareVersions('2021.01', '2026.11.23')).toBeLessThan(0)
    expect(compareVersions('2021.01', '2021.1')).toBe(0)
    expect(compareVersions('2021.01.1', '2021.01')).toBeGreaterThan(0)
  })

  it('puts the newest version folder first and other folders last', () => {
    expect(newestFirst(['2021.01', 'notes', '2026.11.23', '2026.2.1', 'backup'])).toEqual(['2026.11.23', '2026.2.1', '2021.01', 'notes', 'backup'])
  })
})

describe('where OpenSCAD lives', () => {
  it('keeps the layout the OrcaSlicer panel looks for', () => {
    const userData = join('C:', 'Users', 'me', 'AppData', 'Roaming', '3d-studio')
    expect(openscadToolsDir(userData)).toBe(join(userData, 'tools', 'openscad'))
    expect(openscadVersionDir(userData, '2026.11.23')).toBe(join(userData, 'tools', 'openscad', '2026.11.23'))
    expect(relative(openscadToolsDir(userData), openscadStagingDir(userData)).startsWith('..')).toBe(true)
  })

  it('looks in the version folder first, then one folder deeper', () => {
    const versionDir = join('tools', 'openscad', '2021.01')
    expect(programCandidates(versionDir, ['openscad-2021.01'])).toEqual([join(versionDir, OPENSCAD_PROGRAM), join(versionDir, 'openscad-2021.01', OPENSCAD_PROGRAM)])
  })

  it('finds the newest downloaded copy, directly or one folder deeper', () => {
    const userData = freshFolder()
    expect(findDownloadedOpenscad(userData)).toBeNull()
    const older = openscadVersionDir(userData, '2021.01')
    mkdirSync(join(older, 'openscad-2021.01'), { recursive: true })
    writeFileSync(join(older, 'openscad-2021.01', OPENSCAD_PROGRAM), 'old')
    expect(findDownloadedOpenscad(userData)).toBe(join(older, 'openscad-2021.01', OPENSCAD_PROGRAM))
    const newer = openscadVersionDir(userData, '2026.11.23')
    mkdirSync(newer, { recursive: true })
    writeFileSync(join(newer, OPENSCAD_PROGRAM), 'new')
    expect(findDownloadedOpenscad(userData)).toBe(join(newer, OPENSCAD_PROGRAM))
  })

  it('skips a version folder that has no program in it', () => {
    const userData = freshFolder()
    mkdirSync(openscadVersionDir(userData, '2030.01.01'), { recursive: true })
    const older = openscadVersionDir(userData, '2021.01')
    mkdirSync(older, { recursive: true })
    writeFileSync(join(older, OPENSCAD_PROGRAM), 'old')
    expect(findDownloadedOpenscad(userData)).toBe(join(older, OPENSCAD_PROGRAM))
  })
})

describe('zip entry paths', () => {
  it('splits an ordinary path into its parts', () => {
    expect(entrySegments('OpenSCAD-2026.11.23-x86-64/libraries/MCAD/gears.scad')).toEqual(['OpenSCAD-2026.11.23-x86-64', 'libraries', 'MCAD', 'gears.scad'])
    expect(entrySegments('folder/')).toEqual(['folder'])
    expect(entrySegments('folder\\file.txt')).toEqual(['folder', 'file.txt'])
  })

  it('refuses paths that would land outside the target folder', () => {
    expect(entrySegments('../evil.exe')).toBeNull()
    expect(entrySegments('folder/../../evil.exe')).toBeNull()
    expect(entrySegments('folder\\..\\evil.exe')).toBeNull()
    expect(entrySegments('/etc/passwd')).toBeNull()
    expect(entrySegments('\\\\server\\share\\evil.exe')).toBeNull()
    expect(entrySegments('C:/Windows/evil.exe')).toBeNull()
    expect(entrySegments('file.txt:hidden')).toBeNull()
    expect(entrySegments('')).toBeNull()
  })

  it('builds the target inside the folder', () => {
    expect(entryTarget(join('tools', 'x'), 'a/b.txt')).toBe(join('tools', 'x', 'a', 'b.txt'))
    expect(entryTarget(join('tools', 'x'), '../b.txt')).toBeNull()
  })
})

describe('unzipToFolder', () => {
  it('writes every file, compressed or stored, and reports progress', async () => {
    const folder = freshFolder()
    const zip = join(folder, 'download.zip')
    writeFileSync(zip, programZip('OpenSCAD-2026.11.23-x86-64'))
    const fractions: number[] = []
    const count = await unzipToFolder(zip, join(folder, 'out'), (fraction) => fractions.push(fraction))
    const root = join(folder, 'out', 'OpenSCAD-2026.11.23-x86-64')
    expect(count).toBe(3)
    expect(readFileSync(join(root, OPENSCAD_PROGRAM), 'utf8')).toBe('program')
    expect(readFileSync(join(root, 'openscad.exe'), 'utf8')).toBe('x'.repeat(200000))
    expect(readFileSync(join(root, 'libraries', 'MCAD', 'gears.scad'), 'utf8')).toBe('module gear() {}')
    expect(fractions[fractions.length - 1]).toBe(1)
  })

  it('stops at a path that tries to leave the folder', async () => {
    const folder = freshFolder()
    const zip = join(folder, 'download.zip')
    writeFileSync(zip, zipSync({ 'good.txt': strToU8('fine'), '../escaped.txt': strToU8('bad') }))
    await expect(unzipToFolder(zip, join(folder, 'out', 'deep'))).rejects.toBeInstanceOf(InstallProblem)
    expect(existsSync(join(folder, 'out', 'escaped.txt'))).toBe(false)
  })

  it('finds the folder that holds the program after unzipping', async () => {
    const folder = freshFolder()
    const zip = join(folder, 'download.zip')
    writeFileSync(zip, programZip('openscad-2021.01'))
    await unzipToFolder(zip, join(folder, 'out'))
    expect(unpackedProgramFolder(join(folder, 'out'))).toBe(join(folder, 'out', 'openscad-2021.01'))
    expect(unpackedProgramFolder(join(folder, 'nothing-here'))).toBeNull()
  })
})

describe('downloadFile', () => {
  it('saves the file and reports its size and checksum', async () => {
    const data = strToU8('zip bytes '.repeat(5000))
    const target = join(freshFolder(), 'nested', 'file.zip')
    const fractions: number[] = []
    const result = await downloadFile(async () => answer(data), 'https://example.com/file.zip', target, (fraction) => fractions.push(fraction))
    expect(result).toEqual({ bytes: data.length, sha256: sha256(data) })
    expect(readFileSync(target).equals(Buffer.from(data))).toBe(true)
    expect(fractions[fractions.length - 1]).toBe(1)
  })

  it('notices a download that stopped early', async () => {
    const data = strToU8('half a file')
    const target = join(freshFolder(), 'file.zip')
    const cutShort = async (): Promise<Response> => answer(data, 200, data.length * 2)
    await expect(downloadFile(cutShort, 'https://example.com/file.zip', target, () => undefined)).rejects.toBeInstanceOf(InstallProblem)
  })

  it('fails when the site refuses', async () => {
    const target = join(freshFolder(), 'file.zip')
    await expect(downloadFile(async () => answer('gone', 404), 'https://example.com/file.zip', target, () => undefined)).rejects.toThrow('HTTP 404')
  })
})

describe('installing a download', () => {
  const zip = programZip('OpenSCAD-2026.11.23-x86-64')
  const download = { version: '2026.11.23', url: SNAPSHOT_URL }
  const runs = async (): Promise<boolean> => true

  it('verifies, unzips and leaves the program at tools/openscad/<version>/openscad.com', async () => {
    const userData = freshFolder()
    const site = fakeSite({ [SNAPSHOT_URL]: zip, [`${SNAPSHOT_URL}.sha256`]: `${sha256(zip)}  OpenSCAD-2026.11.23-x86-64.zip\n` })
    const percents: number[] = []
    const installed = await installDownload(download, { userData, fetcher: site.fetcher, onProgress: (percent) => percents.push(percent), runs })
    expect(installed).toEqual({ program: join(userData, 'tools', 'openscad', '2026.11.23', OPENSCAD_PROGRAM), version: '2026.11.23' })
    expect(readFileSync(installed.program, 'utf8')).toBe('program')
    expect(existsSync(join(userData, 'tools', 'openscad', '2026.11.23', 'libraries', 'MCAD', 'gears.scad'))).toBe(true)
    expect(readdirSync(join(userData, 'tools'))).toEqual(['openscad'])
    expect(findDownloadedOpenscad(userData)).toBe(installed.program)
    expect(Math.max(...percents)).toBeLessThan(100)
    expect([...percents].sort((a, b) => a - b)).toEqual(percents)
  })

  it('replaces a copy that is already there when downloading again', async () => {
    const userData = freshFolder()
    const site = fakeSite({ [SNAPSHOT_URL]: zip, [`${SNAPSHOT_URL}.sha256`]: sha256(zip) })
    const options = { userData, fetcher: site.fetcher, onProgress: () => undefined, runs }
    const first = await installDownload(download, options)
    writeFileSync(first.program, 'broken')
    writeFileSync(join(openscadVersionDir(userData, '2026.11.23'), 'leftover.txt'), 'old')
    const second = await installDownload(download, options)
    expect(readFileSync(second.program, 'utf8')).toBe('program')
    expect(existsSync(join(openscadVersionDir(userData, '2026.11.23'), 'leftover.txt'))).toBe(false)
  })

  it('refuses a file whose checksum does not match and leaves nothing behind', async () => {
    const userData = freshFolder()
    const site = fakeSite({ [SNAPSHOT_URL]: zip, [`${SNAPSHOT_URL}.sha256`]: '0'.repeat(64) })
    await expect(installDownload(download, { userData, fetcher: site.fetcher, onProgress: () => undefined, runs })).rejects.toBeInstanceOf(InstallProblem)
    expect(findDownloadedOpenscad(userData)).toBeNull()
    expect(existsSync(openscadStagingDir(userData))).toBe(false)
  })

  it('refuses to download when the site publishes no checksum', async () => {
    const userData = freshFolder()
    const site = fakeSite({ [SNAPSHOT_URL]: zip, [`${SNAPSHOT_URL}.sha256`]: '<html>oops</html>' })
    await expect(installDownload(download, { userData, fetcher: site.fetcher, onProgress: () => undefined, runs })).rejects.toBeInstanceOf(InstallProblem)
    expect(site.asked).toEqual([`${SNAPSHOT_URL}.sha256`])
  })

  it('refuses a download with the wrong size', async () => {
    const userData = freshFolder()
    const site = fakeSite({ [SNAPSHOT_URL]: zip })
    const sized = { ...download, sha256: sha256(zip), bytes: zip.length + 1 }
    await expect(installDownload(sized, { userData, fetcher: site.fetcher, onProgress: () => undefined, runs })).rejects.toBeInstanceOf(InstallProblem)
  })

  it('refuses a program that does not start', async () => {
    const userData = freshFolder()
    const site = fakeSite({ [SNAPSHOT_URL]: zip, [`${SNAPSHOT_URL}.sha256`]: sha256(zip) })
    const neverRuns = async (): Promise<boolean> => false
    await expect(installDownload(download, { userData, fetcher: site.fetcher, onProgress: () => undefined, runs: neverRuns })).rejects.toBeInstanceOf(InstallProblem)
    expect(findDownloadedOpenscad(userData)).toBeNull()
  })

  it('takes the newest snapshot when the listing is there', async () => {
    const userData = freshFolder()
    const site = fakeSite({ [SNAPSHOT_LISTING_URL]: LISTING, [SNAPSHOT_URL]: zip, [`${SNAPSHOT_URL}.sha256`]: sha256(zip) })
    const installed = await installOpenscad({ userData, fetcher: site.fetcher, onProgress: () => undefined, runs })
    expect(installed.version).toBe('2026.11.23')
    expect(site.asked).not.toContain(STABLE_OPENSCAD.url)
  })

  it('falls back to the stable release when the snapshot cannot be used', async () => {
    const userData = freshFolder()
    const withoutListing = fakeSite({})
    await expect(installOpenscad({ userData, fetcher: withoutListing.fetcher, onProgress: () => undefined, runs })).rejects.toThrow()
    expect(withoutListing.asked).toEqual([SNAPSHOT_LISTING_URL, STABLE_OPENSCAD.url])
    const damagedSnapshot = fakeSite({ [SNAPSHOT_LISTING_URL]: LISTING, [SNAPSHOT_URL]: zip, [`${SNAPSHOT_URL}.sha256`]: '0'.repeat(64) })
    await expect(installOpenscad({ userData, fetcher: damagedSnapshot.fetcher, onProgress: () => undefined, runs })).rejects.toThrow()
    expect(damagedSnapshot.asked).toEqual([SNAPSHOT_LISTING_URL, `${SNAPSHOT_URL}.sha256`, SNAPSHOT_URL, STABLE_OPENSCAD.url])
  })

  it('pins the stable release to the checksum the site publishes', () => {
    expect(STABLE_OPENSCAD).toEqual({
      version: '2021.01',
      url: 'https://files.openscad.org/OpenSCAD-2021.01-x86-64.zip',
      sha256: 'fb0caabf5bbc89f8f2f80c10b79ae64d697aaff6efd58b2756f5d6270edb7ba7',
      bytes: 21884613
    })
  })
})

describe('installFailureReason', () => {
  it('passes on a plain reason and blames the connection for anything else', () => {
    expect(installFailureReason(new InstallProblem('The download did not finish.'))).toBe('The download did not finish.')
    expect(installFailureReason(new BusyProblem('Busy.'))).toBe('Busy.')
    expect(installFailureReason(new TypeError('fetch failed'))).toBe('Check the internet connection.')
  })
})
