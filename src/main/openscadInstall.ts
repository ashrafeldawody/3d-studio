import { app, net } from 'electron'
import type { OpenscadStatus } from '@shared/openscad'
import { installFailureReason, installOpenscad } from './openscadFiles'
import { programExists } from './programs'
import { loadSettings, saveSettings } from './settings'

type StatusListener = (status: OpenscadStatus) => void

let listener: StatusListener = () => undefined
let running: Promise<void> | null = null
let percentDone = 0
let failureReason: string | null = null

export const canDownloadOpenscad = (): boolean => process.platform === 'win32'

export function watchOpenscad(onStatus: StatusListener): void {
  listener = onStatus
}

export const whenOpenscadSettles = (): Promise<void> => running ?? Promise.resolve()

function installedStatus(): OpenscadStatus | null {
  const path = loadSettings().openscadPath
  return programExists(path) ? { state: 'ready', path } : null
}

export function openscadStatus(): OpenscadStatus {
  if (running) return { state: 'downloading', percent: percentDone }
  const installed = installedStatus()
  if (installed) return installed
  return failureReason === null ? { state: 'manual' } : { state: 'failed', reason: failureReason }
}

function reportProgress(percent: number): void {
  if (percent === percentDone) return
  percentDone = percent
  listener({ state: 'downloading', percent })
}

async function install(): Promise<void> {
  try {
    const installed = await installOpenscad({
      userData: app.getPath('userData'),
      fetcher: (url) => net.fetch(url),
      onProgress: reportProgress
    })
    saveSettings({ openscadPath: installed.program })
  } catch (error) {
    failureReason = installFailureReason(error)
  }
}

export function ensureOpenscad(force = false): OpenscadStatus {
  if (running || !canDownloadOpenscad()) return openscadStatus()
  if (!force && (installedStatus() || failureReason !== null)) return openscadStatus()
  failureReason = null
  percentDone = 0
  running = install().finally(() => {
    running = null
    listener(openscadStatus())
  })
  listener(openscadStatus())
  return openscadStatus()
}

export async function downloadOpenscadAgain(): Promise<string | null> {
  ensureOpenscad(true)
  await whenOpenscadSettles()
  return failureReason
}
