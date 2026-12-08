import type { AiBuildMode } from '@shared/types'

const SMALL_NAME = /\b(nano|mini|tiny|small|lite|micro)\b/i
const MAX_SMALL_BILLIONS = 35

export function looksSmall(modelId: string): boolean {
  if (SMALL_NAME.test(modelId.replace(/[-_:/.]/g, ' '))) return true
  const sizes = [...modelId.matchAll(/(\d+(?:\.\d+)?)b\b/gi)].map((match) => Number(match[1]))
  return sizes.length > 0 && Math.max(...sizes) <= MAX_SMALL_BILLIONS
}

export const useBuildingBlocks = (mode: AiBuildMode, smallModel: boolean): boolean => (mode === 'auto' ? smallModel : mode === 'blocks')
