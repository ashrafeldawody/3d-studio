import type { ChatAttachments, ChatEvent, ChatImage, ViewName } from './types'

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

export interface QuestionChoice {
  label: string
  recommended: boolean
}

export interface ChatQuestion {
  question: string
  multiple: boolean
  choices: QuestionChoice[]
}

export interface ParsedReply {
  text: string
  options: string[]
  questions: ChatQuestion[]
  view: ViewName | null
  part: string | null
}

const VIEW_NAMES: ViewName[] = ['iso', 'top', 'front', 'right', 'back', 'left', 'bottom']
const MARKER_PATTERN = /\[\[\s*(question many|question|choice|option|view|part)\s*:\s*([^\]]*?)\s*\]\]/gi
const RECOMMENDED_PATTERN = /\s*\((recommended|best guess)\)\s*$/i
export const ANSWER_ARROW = ' → '

function choiceOf(label: string): QuestionChoice {
  const recommended = RECOMMENDED_PATTERN.test(label)
  return { label: label.replace(RECOMMENDED_PATTERN, '').trim(), recommended }
}

export function parseReply(raw: string): ParsedReply {
  const options: string[] = []
  const questions: ChatQuestion[] = []
  let view: ViewName | null = null
  let part: string | null = null
  for (const match of raw.matchAll(MARKER_PATTERN)) {
    const kind = match[1].toLowerCase()
    const value = match[2].trim()
    if (!value) continue
    if (kind === 'option') options.push(value)
    else if (kind === 'question' || kind === 'question many') questions.push({ question: value, multiple: kind === 'question many', choices: [] })
    else if (kind === 'choice') {
      const owner = questions[questions.length - 1]
      if (owner) owner.choices.push(choiceOf(value))
      else options.push(choiceOf(value).label)
    } else if (kind === 'view') {
      const name = value.toLowerCase() === '3d' ? 'iso' : (value.toLowerCase() as ViewName)
      if (VIEW_NAMES.includes(name)) view = name
    } else if (kind === 'part') part = value.replace(/^["']|["']$/g, '')
  }
  const stripped = stripOutlineRequests(raw.replace(MARKER_PATTERN, ''))
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const requested = outlineRequest(raw)
  return { text: stripped || (requested ? `Cutting the shape out of image ${requested}…` : ''), options, questions, view, part }
}

export function answerText(questions: ChatQuestion[], answers: string[][]): string {
  return questions
    .map((question, index) => {
      const picked = (answers[index] ?? []).map((answer) => answer.trim()).filter(Boolean)
      return `${question.question}${ANSWER_ARROW}${picked.length ? picked.join(', ') : 'no preference'}`
    })
    .join('\n')
}

export function parseAnswers(text: string): Map<string, string[]> {
  const answers = new Map<string, string[]>()
  for (const line of text.split('\n')) {
    const at = line.indexOf(ANSWER_ARROW)
    if (at <= 0) continue
    answers.set(
      line.slice(0, at).trim(),
      line
        .slice(at + ANSWER_ARROW.length)
        .split(',')
        .map((answer) => answer.trim())
        .filter(Boolean)
    )
  }
  return answers
}

export function questionMarkers(questions: { question: string; choices?: string[]; multiple?: boolean }[]): string {
  return questions
    .filter((question) => question.question?.trim())
    .map((question) =>
      [`[[${question.multiple ? 'question many' : 'question'}: ${question.question.trim()}]]`, ...(question.choices ?? []).filter((choice) => choice.trim()).map((choice) => `[[choice: ${choice.trim()}]]`)].join('\n')
    )
    .join('\n')
}

export function recallPrompt(history: string[], index: number, step: -1 | 1): number {
  if (!history.length || (index === -1 && step === 1)) return -1
  const next = index === -1 ? history.length - 1 : index + step
  if (next < 0) return 0
  if (next >= history.length) return -1
  return next
}
