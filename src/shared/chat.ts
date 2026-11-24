import type { ChatAttachments, ChatEvent, ChatImage } from './types'

const OUTLINE_PATTERN = /\[\[outline:\s*([^\]]+?)\s*\]\]/gi

export function outlineRequest(text: string): string | null {
  const match = new RegExp(OUTLINE_PATTERN.source, 'i').exec(text)
  return match ? match[1] : null
}

export const stripOutlineRequests = (text: string): string => text.replace(OUTLINE_PATTERN, '')

export const imageFileName = (imageName: string): string => /\(([^()]+)\)\s*$/.exec(imageName)?.[1] ?? 'photo'

export function chatEventReachesProject(event: ChatEvent, turnDir: string, openDir: string | null): boolean {
  return event.type === 'busy' || turnDir === openDir
}

export function withExtraImage(attachments: ChatAttachments, image: ChatImage | null): ChatAttachments {
  return image ? { ...attachments, images: [...attachments.images, image] } : attachments
}

export const FIT_TEST_REQUEST = 'Make a fit-test piece for the part that has to fit, so I can print it quickly before printing the whole thing.'

export const splitToFitRequest = (fitProblem: string): string =>
  `The model does not fit my printer: ${fitProblem}. Split it into pieces that each fit on the build plate and join together after printing, and tell me how they join.`

export const shrinkToFitRequest = (fitProblem: string): string =>
  `The model does not fit my printer: ${fitProblem}. Make it smaller so the whole thing fits on the build plate in one piece, keeping its proportions, and tell me the new size.`
