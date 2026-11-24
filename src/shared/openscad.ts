export const OPENSCAD_DOWNLOAD_PAGE = 'https://openscad.org/downloads.html'

export type OpenscadStatus =
  | { state: 'ready'; path: string }
  | { state: 'downloading'; percent: number }
  | { state: 'failed'; reason: string }
  | { state: 'manual' }

const WHAT_IT_IS = 'the free program that draws your design'

export function openscadStatusText(status: OpenscadStatus): string {
  if (status.state === 'downloading') return `Getting OpenSCAD, ${WHAT_IT_IS}… ${Math.round(status.percent)}%`
  if (status.state === 'failed') return `Could not get OpenSCAD, ${WHAT_IT_IS}. ${status.reason}`
  if (status.state === 'manual') return `OpenSCAD, ${WHAT_IT_IS}, is not on this computer yet. Install it from the download page and the preview starts working.`
  return ''
}

export const DOWNLOAD_SHARE = 90

export function installPercent(phase: 'download' | 'unpack', fraction: number): number {
  const done = Math.min(1, Math.max(0, fraction))
  const percent = phase === 'download' ? done * DOWNLOAD_SHARE : DOWNLOAD_SHARE + done * (99 - DOWNLOAD_SHARE)
  return Math.floor(percent)
}
