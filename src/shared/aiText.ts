export interface TextAction {
  name: string
  args: Record<string, unknown>
}

export interface TextActions {
  actions: TextAction[]
  text: string
}

const FENCE = /```([\w-]*)[^\S\n]*\n([\s\S]*?)```/g
const TOOL_TAG = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    try {
      return JSON.parse(text.replace(/,\s*([}\]])/g, '$1'))
    } catch {
      return undefined
    }
  }
}

function toolFromJson(value: unknown): TextAction | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const name = record.name ?? record.tool ?? (record.function as Record<string, unknown> | undefined)?.name
  if (typeof name !== 'string') return null
  let args = record.arguments ?? record.parameters ?? record.args ?? (record.function as Record<string, unknown> | undefined)?.arguments ?? {}
  if (typeof args === 'string') args = parseJson(args) ?? {}
  return { name, args: (args && typeof args === 'object' ? args : {}) as Record<string, unknown> }
}

function looksLikeDesign(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => item && typeof item === 'object' && 'shape' in item)
  return Boolean(value && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).parts))
}

export function extractTextActions(content: string): TextActions {
  const actions: TextAction[] = []
  let text = content.replace(TOOL_TAG, (_match, body: string) => {
    const action = toolFromJson(parseJson(body))
    if (action) actions.push(action)
    return ''
  })
  text = text.replace(FENCE, (match, language: string, body: string) => {
    const kind = language.toLowerCase()
    if (kind === 'openscad' || kind === 'scad') {
      actions.push({ name: 'write_model', args: { code: body } })
      return ''
    }
    if (kind === 'json' || kind === '') {
      const value = parseJson(body.trim())
      const tool = toolFromJson(value)
      if (tool) {
        actions.push(tool)
        return ''
      }
      if (looksLikeDesign(value)) {
        actions.push({ name: 'build_design', args: { design: value } })
        return ''
      }
    }
    return match
  })
  if (!actions.length) {
    const whole = parseJson(text.trim())
    const tool = toolFromJson(whole)
    if (tool) return { actions: [tool], text: '' }
    if (looksLikeDesign(whole)) return { actions: [{ name: 'build_design', args: { design: whole } }], text: '' }
  }
  return { actions, text: text.replace(/\n{3,}/g, '\n\n').trim() }
}

export function findLoosely(code: string, snippet: string): { start: number; end: number } | null {
  const characters = [...snippet.replace(/\s+/g, '')]
  if (!characters.length) return null
  const pattern = new RegExp(characters.map((character) => character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'), 'g')
  const matches = [...code.matchAll(pattern)]
  if (matches.length !== 1) return null
  const start = matches[0].index ?? 0
  return { start, end: start + matches[0][0].length }
}
