import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { close, createReadStream, mkdirSync, openSync, readdirSync, statSync, writeSync } from 'fs'
import { cp, open, rename, rm } from 'fs/promises'
import { dirname, join } from 'path'
import { Unzip, UnzipInflate } from 'fflate'
import { installPercent } from '@shared/openscad'
import { isFile, isFolder } from './programs'

export const SNAPSHOT_LISTING_URL = 'https://files.openscad.org/snapshots/.snapshots.js'
export const OPENSCAD_PROGRAM = 'openscad.com'

export interface OpenscadDownload {
  version: string
  url: string
  sha256?: string
  bytes?: number
}

export const STABLE_OPENSCAD: OpenscadDownload = {
  version: '2021.01',
  url: 'https://files.openscad.org/OpenSCAD-2021.01-x86-64.zip',
  sha256: 'fb0caabf5bbc89f8f2f80c10b79ae64d697aaff6efd58b2756f5d6270edb7ba7',
  bytes: 21884613
}

export type Fetcher = (url: string) => Promise<Response>

export class InstallProblem extends Error {}

export class BusyProblem extends InstallProblem {}

export const installFailureReason = (error: unknown): string =>
  error instanceof InstallProblem ? error.message : 'Check the internet connection.'

const LISTING_ENTRY = /setSnapshotFileInfo\(\s*'([^']*)'\s*,\s*'[^']*'\s*,\s*'[^']*'\s*,\s*'([^']*)'\s*\)/g
const SNAPSHOT_ZIP_URL = /^https:\/\/files\.openscad\.org\/snapshots\/OpenSCAD-(\d{4}\.\d{2}\.\d{2})-x86-64\.zip$/

export function parseSnapshotListing(text: string): OpenscadDownload | null {
  for (const [, key, url] of text.matchAll(LISTING_ENTRY)) {
    if (key !== 'WIN64_ZIP_SNAPSHOT') continue
    const version = SNAPSHOT_ZIP_URL.exec(url)?.[1]
    return version ? { version, url } : null
  }
  return null
}

export function parseChecksum(text: string): string | null {
  const match = /^\s*([0-9a-f]{64})(?:\s|$)/i.exec(text)
  return match ? match[1].toLowerCase() : null
}

const VERSION_NAME = /^\d+(\.\d+)*$/

export function compareVersions(first: string, second: string): number {
  const a = first.split('.').map(Number)
  const b = second.split('.').map(Number)
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference) return difference
  }
  return 0
}

export function newestFirst(names: string[]): string[] {
  const versions = names.filter((name) => VERSION_NAME.test(name)).sort((a, b) => compareVersions(b, a))
  const others = names.filter((name) => !VERSION_NAME.test(name)).sort().reverse()
  return [...versions, ...others]
}

export const openscadToolsDir = (userData: string): string => join(userData, 'tools', 'openscad')
export const openscadVersionDir = (userData: string, version: string): string => join(openscadToolsDir(userData), version)
export const openscadStagingDir = (userData: string): string => join(userData, 'tools', 'openscad-download')

export function programCandidates(versionDir: string, subfolders: string[]): string[] {
  return [join(versionDir, OPENSCAD_PROGRAM), ...subfolders.map((subfolder) => join(versionDir, subfolder, OPENSCAD_PROGRAM))]
}

function folderNames(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => isFolder(join(dir, name)))
  } catch {
    return []
  }
}

export function findDownloadedOpenscad(userData: string): string | null {
  const root = openscadToolsDir(userData)
  for (const version of newestFirst(folderNames(root))) {
    const versionDir = join(root, version)
    const found = programCandidates(versionDir, folderNames(versionDir).sort().reverse()).find(isFile)
    if (found) return found
  }
  return null
}

export function unpackedProgramFolder(unpacked: string): string | null {
  const found = programCandidates(unpacked, folderNames(unpacked).sort()).find(isFile)
  return found ? dirname(found) : null
}

export function entrySegments(name: string): string[] | null {
  if (/^[\\/]/.test(name)) return null
  const segments = name.split(/[\\/]/).filter(Boolean)
  if (!segments.length) return null
  if (segments.some((segment) => segment === '.' || segment === '..' || segment.includes(':'))) return null
  return segments
}

export function entryTarget(folder: string, name: string): string | null {
  const segments = entrySegments(name)
  return segments ? join(folder, ...segments) : null
}

async function fetchText(fetcher: Fetcher, url: string): Promise<string> {
  const response = await fetcher(url)
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
  return response.text()
}

export async function latestSnapshot(fetcher: Fetcher): Promise<OpenscadDownload | null> {
  return parseSnapshotListing(await fetchText(fetcher, SNAPSHOT_LISTING_URL))
}

export interface DownloadedFile {
  bytes: number
  sha256: string
}

export async function downloadFile(fetcher: Fetcher, url: string, target: string, onProgress: (fraction: number) => void): Promise<DownloadedFile> {
  const response = await fetcher(url)
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} for ${url}`)
  const expected = Number(response.headers.get('content-length')) || 0
  mkdirSync(dirname(target), { recursive: true })
  const hash = createHash('sha256')
  const reader = response.body.getReader()
  const file = await open(target, 'w')
  let received = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.length
      hash.update(value)
      await file.write(value)
      if (expected) onProgress(received / expected)
    }
  } finally {
    await file.close()
  }
  if (expected && received !== expected) throw new InstallProblem('The download did not finish.')
  return { bytes: received, sha256: hash.digest('hex') }
}

function writeAll(descriptor: number, chunk: Uint8Array): void {
  let offset = 0
  while (offset < chunk.length) offset += writeSync(descriptor, chunk, offset, chunk.length - offset)
}

const closeFile = (descriptor: number): Promise<void> => new Promise((resolve) => close(descriptor, () => resolve()))

export async function unzipToFolder(zipPath: string, folder: string, onProgress: (fraction: number) => void = () => undefined): Promise<number> {
  const total = statSync(zipPath).size || 1
  const openFiles = new Set<number>()
  const closing: Promise<void>[] = []
  let failure: Error | null = null
  let fileCount = 0
  const unzipper = new Unzip((entry) => {
    const target = entryTarget(folder, entry.name)
    if (!target) {
      failure ??= new InstallProblem(`The downloaded file has an unsafe path inside it (${entry.name}).`)
      return
    }
    if (/[\\/]$/.test(entry.name)) {
      mkdirSync(target, { recursive: true })
      return
    }
    mkdirSync(dirname(target), { recursive: true })
    const descriptor = openSync(target, 'w')
    openFiles.add(descriptor)
    fileCount++
    entry.ondata = (error, chunk, final) => {
      if (error) {
        failure ??= error
        return
      }
      writeAll(descriptor, chunk)
      if (!final) return
      openFiles.delete(descriptor)
      closing.push(closeFile(descriptor))
    }
    entry.start()
  })
  unzipper.register(UnzipInflate)
  let read = 0
  try {
    for await (const chunk of createReadStream(zipPath)) {
      unzipper.push(chunk as Uint8Array, false)
      if (failure) throw failure
      read += (chunk as Uint8Array).length
      onProgress(read / total)
    }
    unzipper.push(new Uint8Array(0), true)
    if (failure) throw failure
    if (openFiles.size) throw new InstallProblem('The downloaded file was cut short.')
  } finally {
    await Promise.all([...closing, ...[...openFiles].map(closeFile)])
  }
  return fileCount
}

export function programRuns(program: string, timeoutMs = 60000): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(program, ['--version'], { windowsHide: true, timeout: timeoutMs }, (error) => resolve(!error))
  })
}

const BUSY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])

async function retryWhileBusy(action: () => Promise<void>, attempts = 20): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await action()
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (attempt >= attempts || !BUSY_CODES.has(code)) throw error
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }
}

async function removeQuietly(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true })
  } catch {
    return
  }
}

async function replaceFolder(from: string, to: string): Promise<void> {
  try {
    await retryWhileBusy(() => rm(to, { recursive: true, force: true }))
  } catch {
    throw new BusyProblem('The copy of OpenSCAD on this computer is busy. Try again in a moment.')
  }
  mkdirSync(dirname(to), { recursive: true })
  try {
    await retryWhileBusy(() => rename(from, to))
  } catch {
    await cp(from, to, { recursive: true })
  }
}

export interface InstallOptions {
  userData: string
  fetcher: Fetcher
  onProgress(percent: number): void
  runs?(program: string): Promise<boolean>
}

export interface InstalledOpenscad {
  program: string
  version: string
}

async function publishedChecksum(download: OpenscadDownload, fetcher: Fetcher): Promise<string> {
  const checksum = download.sha256 ?? parseChecksum(await fetchText(fetcher, `${download.url}.sha256`))
  if (!checksum) throw new InstallProblem('The download site did not give a checksum to verify the file.')
  return checksum
}

export async function installDownload(download: OpenscadDownload, options: InstallOptions): Promise<InstalledOpenscad> {
  const { userData, fetcher, onProgress, runs = programRuns } = options
  const checksum = await publishedChecksum(download, fetcher)
  const staging = openscadStagingDir(userData)
  await removeQuietly(staging)
  mkdirSync(staging, { recursive: true })
  try {
    const zip = join(staging, `${download.version}.zip`)
    const received = await downloadFile(fetcher, download.url, zip, (fraction) => onProgress(installPercent('download', fraction)))
    if (download.bytes && received.bytes !== download.bytes) throw new InstallProblem('The download did not finish.')
    if (received.sha256 !== checksum) throw new InstallProblem('The downloaded file was damaged on the way.')
    const unpacked = join(staging, download.version)
    await unzipToFolder(zip, unpacked, (fraction) => onProgress(installPercent('unpack', fraction)))
    await removeQuietly(zip)
    const programFolder = unpackedProgramFolder(unpacked)
    if (!programFolder || !(await runs(join(programFolder, OPENSCAD_PROGRAM)))) {
      throw new InstallProblem('The downloaded OpenSCAD did not start on this computer.')
    }
    const target = openscadVersionDir(userData, download.version)
    await replaceFolder(programFolder, target)
    return { program: join(target, OPENSCAD_PROGRAM), version: download.version }
  } finally {
    await removeQuietly(staging)
  }
}

export async function installOpenscad(options: InstallOptions): Promise<InstalledOpenscad> {
  const snapshot = await latestSnapshot(options.fetcher).catch(() => null)
  const downloads = snapshot ? [snapshot, STABLE_OPENSCAD] : [STABLE_OPENSCAD]
  let failure: unknown = new InstallProblem('No download was found.')
  for (const download of downloads) {
    try {
      return await installDownload(download, options)
    } catch (error) {
      if (error instanceof BusyProblem) throw error
      failure = error
    }
  }
  throw failure
}
