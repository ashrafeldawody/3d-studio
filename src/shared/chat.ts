const OUTLINE_PATTERN = /\[\[outline:\s*([^\]]+?)\s*\]\]/gi

export function outlineRequest(text: string): string | null {
  const match = new RegExp(OUTLINE_PATTERN.source, 'i').exec(text)
  return match ? match[1] : null
}

export const stripOutlineRequests = (text: string): string => text.replace(OUTLINE_PATTERN, '')

export const imageFileName = (imageName: string): string => /\(([^()]+)\)\s*$/.exec(imageName)?.[1] ?? 'photo'
