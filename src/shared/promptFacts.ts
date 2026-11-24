import type { SlicerPreferences } from './types'

export const MAX_FIT_CLEARANCE = 1

export function clampFitClearance(value: unknown): number {
  const clearance = Number(value)
  if (!Number.isFinite(clearance) || clearance <= 0) return 0
  return Math.round(Math.min(clearance, MAX_FIT_CLEARANCE) * 100) / 100
}

export function fitClearanceSentence(value: unknown): string {
  const clearance = clampFitClearance(value)
  if (!clearance) return ''
  return `The user measured the fit on this printer: use ${clearance} mm of clearance between parts that slide or press together, instead of the usual 0.2 to 0.4 mm.`
}

const NOZZLE_IN_NAME = /(\d+(?:\.\d+)?)\s*(?:mm)?\s*nozzle/i
const MATERIAL_IN_NAME = /(?<![A-Za-z0-9])(PLA|PETG|PCTG|PET|ABS|ASA|TPU|TPE|PVA|HIPS|PC|PA\d{0,2}|PP)(?:-(CF|GF))?(?![A-Za-z0-9])/g

export function nozzleInName(name: string): number | null {
  const size = Number(NOZZLE_IN_NAME.exec(name)?.[1])
  return size >= 0.1 && size <= 2 ? size : null
}

export function materialsInName(name: string): string[] {
  return [...name.matchAll(MATERIAL_IN_NAME)].map((match) => match[0])
}

const unique = <T>(values: T[]): T[] => [...new Set(values)]

const listInWords = (items: string[]): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)

export function printerFactsSentence(preferences: Partial<Record<string, SlicerPreferences | null>> | undefined): string {
  const remembered = Object.values(preferences ?? {}).filter((item): item is SlicerPreferences => Boolean(item))
  const nozzles = unique(
    remembered.flatMap((item) => [item.printer, item.process]).map((name) => nozzleInName(name ?? '')).filter((size): size is number => size !== null)
  )
  const materials = unique(remembered.flatMap((item) => item.filaments ?? []).flatMap((filament) => materialsInName(filament.preset ?? '')))
  const facts = [nozzles.length === 1 ? `a ${nozzles[0]} mm nozzle` : '', materials.length ? `${listInWords(materials)} filament` : ''].filter(Boolean)
  if (!facts.length) return ''
  return `The user's slicer is set up with ${facts.join(' and ')}, so size walls, text and small details to suit.`
}
