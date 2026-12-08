import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { ViewName } from '@shared/types'
import { DesignError, compileDesign, parseDesign } from '@shared/design'
import { extractTextActions, findLoosely } from '@shared/aiText'
import { findParameters, setParameter } from '@shared/scad'
import { TEMPLATES } from '@shared/templates'
import { questionMarkers } from '@shared/chat'
import { parsePaintRules } from '@shared/paint'
import { analyseMesh, readStl } from '../mesh'
import { PAINT_RULES_FILE, listAssets, readPaintRules, studioDir } from '../project'
import { summariseRender } from '../openscad'
import { AiRunContext, describeOperations, numberedCode } from './context'
import { blocksPrompt, systemPrompt } from './prompt'

const MAX_STEPS = 30
const KEPT_TRANSCRIPT = 60
const DESIGN_FILE = 'design.json'

type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export interface ApiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | ContentPart[] | null
  tool_calls?: ToolCall[]
  tool_call_id?: string
}

interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface ApiEndpoint {
  name: string
  url: string
  headers: Record<string, string>
  model: string
  vision: boolean
  tools: boolean
  blocks: boolean
}

const VIEWS: ViewName[] = ['iso', 'top', 'front', 'right', 'back', 'left', 'bottom']

const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } }
})

const TOOL_DEFINITIONS = {
  build_design: tool(
    'build_design',
    'Build the whole model from a building-block design (JSON with "parameters" and "parts", as described in the instructions). Replaces the current model and returns the render result and print check.',
    { design: { type: 'object', description: 'The complete design: {"parameters": {...}, "parts": [...]}' } },
    ['design']
  ),
  read_design: tool('read_design', 'Show the building-block design of the current model and its current parameter values.'),
  set_parameters: tool(
    'set_parameters',
    'Change named parameters (the sliders) of the current model, for example {"values": {"box_width": 90, "with_lid": true}}. Returns the render result.',
    { values: { type: 'object', description: 'Parameter names and their new values' } },
    ['values']
  ),
  use_template: tool(
    'use_template',
    'Start from a ready-made design. Replaces the current model and returns its parameters.',
    { id: { type: 'string', enum: TEMPLATES.map((template) => template.id) } },
    ['id']
  ),
  read_model: tool('read_model', 'Read model.scad with line numbers, plus the part list, imported assets and extra operations.'),
  write_model: tool(
    'write_model',
    'Replace the whole content of model.scad. Returns the render result.',
    { code: { type: 'string', description: 'Complete new OpenSCAD source' } },
    ['code']
  ),
  edit_model: tool(
    'edit_model',
    'Replace one snippet of model.scad. old_text must appear once (without line-number prefixes). Returns the render result.',
    { old_text: { type: 'string' }, new_text: { type: 'string' } },
    ['old_text', 'new_text']
  ),
  render_model: tool('render_model', 'Render the current model with OpenSCAD. Returns errors, warnings, ECHO output, bounding box, volume and the print check.'),
  view_model: tool('view_model', 'Render the model and look at it from a named view. Returns an image.', { view: { type: 'string', enum: VIEWS } }, ['view']),
  inspect_asset: tool(
    'inspect_asset',
    'Report size, bounding box and volume of an imported mesh in assets/.',
    { file: { type: 'string', description: 'File name inside assets/, e.g. bracket.stl' } },
    ['file']
  ),
  write_paint_rules: tool(
    'write_paint_rules',
    `Replace ${PAINT_RULES_FILE}, the colour painting rules applied to the rendered mesh. Pass "[]" to remove all rule painting.`,
    { rules_json: { type: 'string', description: 'JSON list of paint rules, as described in the instructions' } },
    ['rules_json']
  ),
  ask_user: tool(
    'ask_user',
    'Ask the user one to four questions as clickable multiple-choice cards and end your turn. Use it instead of asking in text. Their answers arrive as the next user message.',
    {
      intro: { type: 'string', description: 'One short sentence shown above the questions' },
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            choices: { type: 'array', items: { type: 'string' }, description: '2 to 5 short choices; add " (recommended)" to your best guess. Leave empty for a text box.' },
            multiple: { type: 'boolean', description: 'true when several choices can be picked together' }
          },
          required: ['question']
        }
      }
    },
    ['questions']
  )
}

type ToolName = keyof typeof TOOL_DEFINITIONS

const BLOCK_TOOLS: ToolName[] = ['build_design', 'read_design', 'set_parameters', 'use_template', 'view_model', 'ask_user']
const CODE_TOOLS: ToolName[] = ['read_model', 'write_model', 'edit_model', 'set_parameters', 'use_template', 'render_model', 'view_model', 'inspect_asset', 'write_paint_rules', 'ask_user']

interface ToolOutcome {
  text: string
  image?: string
  asked?: boolean
}

interface SavedDesign {
  design: unknown
  code: string
}

const designPath = (dir: string): string => join(studioDir(dir), DESIGN_FILE)

function readSavedDesign(dir: string): SavedDesign | null {
  try {
    return JSON.parse(readFileSync(designPath(dir), 'utf8')) as SavedDesign
  } catch {
    return null
  }
}

function describeParameters(code: string): string {
  const parameters = findParameters(code)
  if (!parameters.length) return 'The model has no parameters.'
  return `Parameters: ${parameters.map((parameter) => `${parameter.name} = ${JSON.stringify(parameter.value)}`).join(', ')}.`
}

async function renderReport(context: AiRunContext, vision: boolean): Promise<string> {
  const result = await context.render()
  const report = summariseRender(result)
  if (!result.ok) return `${report}\nThe model does not render. Fix the problem and try again.`
  const warnings = result.check?.issues.filter((issue) => issue.severity === 'warning' && issue.kind !== 'overhang') ?? []
  const fix = warnings.length ? '\nThe print check found warnings. Fix them now by changing the design and building again, unless the user asked for exactly this shape; do not reply to the user until they are fixed. Overhangs are fine: the slicer supports them, so never add support parts.' : ''
  return vision ? `${report}${fix}\nCall view_model to look at it if the shape matters.` : `${report}${fix}`
}

function parseArguments(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    return JSON.parse(raw)
  } catch {
    try {
      return JSON.parse(raw.replace(/,\s*([}\]])/g, '$1'))
    } catch {
      return null
    }
  }
}

async function runTool(context: AiRunContext, name: string, rawArgs: unknown, vision: boolean): Promise<ToolOutcome> {
  const args = parseArguments(rawArgs)
  if (!args) return { text: 'Error: the tool arguments were not valid JSON. Send them again as plain JSON.' }
  switch (name) {
    case 'ask_user':
      return askUser(context, args)
    case 'build_design': {
      let compiled
      try {
        const design = parseDesign(args.design ?? args)
        compiled = compileDesign(design)
        context.writeCode(compiled.code)
        writeFileSync(designPath(context.dir), JSON.stringify({ design, code: compiled.code }, null, 2))
      } catch (error) {
        if (error instanceof DesignError) return { text: `The design was not built: ${error.message}\nFix the design and call build_design again with the complete design.` }
        throw error
      }
      const pieces = compiled.pieces.length ? `\nSeparate pieces: ${compiled.pieces.join(', ')}.` : ''
      return { text: `Built the model.${pieces}\n${await renderReport(context, vision)}` }
    }
    case 'read_design': {
      const saved = readSavedDesign(context.dir)
      const code = context.readCode()
      if (!saved) return { text: `The current model was not made from a design (it is a ready-made design or code). Use set_parameters to change it, or build_design to replace it.\n${describeParameters(code)}` }
      const note = saved.code === code ? '' : '\nThe model changed after this design was built (sliders or edits). build_design replaces those changes.'
      return { text: `${JSON.stringify(saved.design, null, 2)}${note}\nCurrent values. ${describeParameters(code)}` }
    }
    case 'set_parameters': {
      const values = (args.values && typeof args.values === 'object' ? args.values : args) as Record<string, unknown>
      let code = context.readCode()
      const problems: string[] = []
      const changed: string[] = []
      for (const [key, value] of Object.entries(values)) {
        const parameter = findParameters(code).find((item) => item.name === key)
        if (!parameter) {
          problems.push(`"${key}" is not a parameter`)
          continue
        }
        const next = parameter.kind === 'number' ? Number(value) : parameter.kind === 'boolean' ? value === true || value === 'true' : String(value)
        if (parameter.kind === 'number' && !Number.isFinite(next)) {
          problems.push(`"${key}" needs a number`)
          continue
        }
        code = setParameter(code, parameter, next as number | boolean | string)
        changed.push(`${key} = ${JSON.stringify(next)}`)
      }
      if (!changed.length) return { text: `Nothing changed: ${problems.join('; ')}.\n${describeParameters(code)}` }
      const saved = readSavedDesign(context.dir)
      const before = context.readCode()
      context.writeCode(code)
      if (saved && saved.code === before) writeFileSync(designPath(context.dir), JSON.stringify({ ...saved, code }, null, 2))
      const skipped = problems.length ? `\nNot changed: ${problems.join('; ')}.` : ''
      return { text: `Changed ${changed.join(', ')}.${skipped}\n${await renderReport(context, vision)}` }
    }
    case 'use_template': {
      const template = TEMPLATES.find((item) => item.id === args.id)
      if (!template) return { text: `Error: there is no ready-made design "${String(args.id)}". Choose one of: ${TEMPLATES.map((item) => item.id).join(', ')}.` }
      context.writeCode(template.code)
      rmSync(designPath(context.dir), { force: true })
      return { text: `Started from "${template.title}". ${describeParameters(template.code)}\nUse set_parameters to fit it to the request.\n${await renderReport(context, vision)}` }
    }
    case 'read_model': {
      const assets = listAssets(context.dir)
      return {
        text: [
          `model.scad:\n${numberedCode(context.readCode())}`,
          `Current part: ${context.part || '(none)'}`,
          `Assets: ${assets.length ? assets.join(', ') : '(none)'}`,
          `${PAINT_RULES_FILE}: ${JSON.stringify(readPaintRules(context.dir))}`,
          describeOperations(context.ops)
        ].join('\n\n')
      }
    }
    case 'write_model': {
      const code = String(args.code ?? '').replace(/^```(?:openscad|scad)?\s*\n/i, '').replace(/\n?```\s*$/, '')
      if (!code.trim()) return { text: 'Error: code is empty.' }
      context.writeCode(code)
      rmSync(designPath(context.dir), { force: true })
      return { text: `Saved model.scad (${code.split('\n').length} lines).\n${await renderReport(context, vision)}` }
    }
    case 'edit_model': {
      const code = context.readCode()
      const oldText = String(args.old_text ?? '')
      const newText = String(args.new_text ?? '')
      if (!oldText) return { text: 'Error: old_text is empty.' }
      const count = code.split(oldText).length - 1
      if (count > 1) return { text: `Error: old_text appears ${count} times. Include more surrounding text so it is unique.` }
      let next: string
      if (count === 1) next = code.replace(oldText, () => newText)
      else {
        const loose = findLoosely(code, oldText)
        if (!loose) return { text: 'Error: old_text was not found. Call read_model and copy the text exactly, or use write_model.' }
        next = code.slice(0, loose.start) + newText + code.slice(loose.end)
      }
      context.writeCode(next)
      return { text: `Edited model.scad.\n${await renderReport(context, vision)}` }
    }
    case 'render_model':
      return { text: summariseRender(await context.render()) }
    case 'write_paint_rules': {
      try {
        const rules = parsePaintRules(String(args.rules_json ?? ''))
        const file = join(context.dir, PAINT_RULES_FILE)
        if (rules.length) writeFileSync(file, JSON.stringify(rules, null, 2))
        else rmSync(file, { force: true })
        return { text: `Saved ${rules.length} paint rule(s). Look at the model to check the painting.` }
      } catch (error) {
        return { text: `Error: ${(error as Error).message}` }
      }
    }
    case 'view_model': {
      const view = (VIEWS.includes(args.view as ViewName) ? args.view : 'iso') as ViewName
      const result = await context.render()
      if (!result.ok) return { text: summariseRender(result) }
      if (!vision) return { text: `${summariseRender(result)}\n(This model cannot see images, so only the numbers are returned.)` }
      const image = await context.captureView(view, result)
      if (!image) return { text: 'The preview could not be captured.' }
      return { text: `${summariseRender(result)}\nThe ${view} view is attached in the next message.`, image }
    }
    case 'inspect_asset': {
      const file = String(args.file ?? '').replace(/^assets[\\/]/, '')
      const path = join(context.dir, 'assets', file)
      if (!file || !existsSync(path) || !file.toLowerCase().endsWith('.stl')) return { text: `Error: assets/${file} is not an STL in this project.` }
      const stats = analyseMesh(readStl(new Uint8Array(readFileSync(path))))
      return {
        text: `assets/${file}: size ${stats.size.join(' x ')} mm, x ${stats.min[0]}..${stats.max[0]}, y ${stats.min[1]}..${stats.max[1]}, z ${stats.min[2]}..${stats.max[2]}, volume ${stats.volumeCm3} cm3, ${stats.shells} piece(s).`
      }
    }
    default:
      return { text: `Error: there is no tool called ${name}.` }
  }
}

interface AskedQuestion {
  question: string
  choices?: string[]
  multiple?: boolean
}

function askUser(context: AiRunContext, args: Record<string, unknown>): ToolOutcome {
  const raw = Array.isArray(args.questions) ? (args.questions as AskedQuestion[]) : []
  const questions = raw.filter((question) => typeof question?.question === 'string').slice(0, 4)
  if (!questions.length) return { text: 'Error: add at least one question.' }
  const markers = questionMarkers(questions.map((question) => ({ ...question, choices: Array.isArray(question.choices) ? question.choices.map(String) : [] })))
  const intro = typeof args.intro === 'string' ? args.intro.trim() : ''
  context.addMessage('assistant', [intro, markers].filter(Boolean).join('\n\n'))
  return { text: 'The questions are on screen. End your turn now; the answers come in the next user message.', asked: true }
}

function toolLabel(name: string, args: unknown): string {
  const parsed = (parseArguments(args) ?? {}) as Record<string, unknown>
  switch (name) {
    case 'build_design':
      return 'Building the model'
    case 'read_design':
      return 'Reading the design'
    case 'set_parameters': {
      const values = (parsed.values && typeof parsed.values === 'object' ? parsed.values : parsed) as Record<string, unknown>
      const names = Object.keys(values)
      return names.length ? `Setting ${names.slice(0, 4).join(', ')}` : 'Setting sizes'
    }
    case 'use_template':
      return `Starting from ${TEMPLATES.find((template) => template.id === parsed.id)?.title ?? 'a ready-made design'}`
    case 'read_model':
      return 'Reading the model'
    case 'write_model':
      return 'Rewriting model.scad'
    case 'edit_model':
      return 'Editing model.scad'
    case 'render_model':
      return 'Rendering'
    case 'view_model':
      return `Looking at the ${String(parsed.view ?? 'iso')} view`
    case 'inspect_asset':
      return `Inspecting ${String(parsed.file ?? 'asset')}`
    case 'write_paint_rules':
      return 'Painting colours'
    default:
      return name
  }
}

function stripOldImages(messages: ApiMessage[]): ApiMessage[] {
  const lastImageIndex = messages.reduce(
    (found, message, index) => (Array.isArray(message.content) && message.content.some((part) => part.type === 'image_url') ? index : found),
    -1
  )
  return messages.map((message, index) => {
    if (!Array.isArray(message.content) || index === lastImageIndex) return message
    return { ...message, content: message.content.map((part) => (part.type === 'image_url' ? { type: 'text' as const, text: '(earlier image removed)' } : part)) }
  })
}

function trimTranscript(messages: ApiMessage[]): ApiMessage[] {
  if (messages.length <= KEPT_TRANSCRIPT) return messages
  let start = messages.length - KEPT_TRANSCRIPT
  while (start < messages.length && messages[start].role !== 'user') start++
  return messages.slice(start)
}

function withoutToolMessages(messages: ApiMessage[]): ApiMessage[] {
  return messages
    .filter((message) => message.role !== 'tool')
    .map((message) => (message.tool_calls ? { role: message.role, content: message.content || '(used tools)' } : message))
}

interface CompletionMessage {
  content: string | null
  tool_calls?: ToolCall[]
}

interface StreamDelta {
  content?: string | null
  reasoning_content?: string | null
  reasoning?: string | null
  tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[]
}

function reachProblem(endpoint: ApiEndpoint, error: Error & { cause?: { code?: string } }): string {
  const code = error.cause?.code ?? ''
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') return `Could not reach ${endpoint.name} at ${endpoint.url}. Check that it is running.`
  if (code.includes('TIMEOUT')) return `${endpoint.name} took too long to answer. A smaller model or a shorter context length in the model server makes it faster.`
  return `The connection to ${endpoint.name} broke off (${error.cause?.code ?? error.message}). If it runs on this computer, it may have run out of memory; try a smaller model or a shorter context length.`
}

async function readCompletion(response: Response, endpoint: ApiEndpoint, onThinking: () => void): Promise<CompletionMessage> {
  const type = response.headers.get('content-type') ?? ''
  if (!type.includes('text/event-stream')) {
    const body = (await response.json()) as { choices?: { message: CompletionMessage }[]; error?: { message: string } }
    if (body.error) throw new Error(body.error.message)
    const message = body.choices?.[0]?.message
    if (!message) throw new Error(`${endpoint.name} returned no answer.`)
    return message
  }
  let content = ''
  let received = false
  const calls: ToolCall[] = []
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  const handle = (line: string): void => {
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') return
    let event: { choices?: { delta?: StreamDelta }[]; error?: { message?: string } }
    try {
      event = JSON.parse(data)
    } catch {
      return
    }
    if (event.error) throw new Error(event.error.message ?? `${endpoint.name} failed.`)
    const delta = event.choices?.[0]?.delta
    if (!delta) return
    received = true
    if (delta.reasoning_content || delta.reasoning) onThinking()
    if (delta.content) content += delta.content
    for (const part of delta.tool_calls ?? []) {
      const index = part.index ?? calls.length
      calls[index] ??= { id: part.id ?? `call_${index}`, type: 'function', function: { name: '', arguments: '' } }
      if (part.id) calls[index].id = part.id
      if (part.function?.name) calls[index].function.name += part.function.name
      if (part.function?.arguments) calls[index].function.arguments += part.function.arguments
    }
  }
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      handle(buffer.slice(0, newline).trim())
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
    }
  }
  handle(buffer.trim())
  if (!received) throw new Error(`${endpoint.name} returned no answer.`)
  return { content, tool_calls: calls.filter(Boolean) }
}

const modelsWithoutTools = new Set<string>()

const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504])
const RETRY_WAITS_MS = [3000, 8000, 20000, 40000]

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true })
  })

const looksLikeToolRefusal = (status: number, detail: string): boolean => status >= 400 && status < 600 && /tool|function/i.test(detail)

const imageMessage = (label: string, images: string[]): ApiMessage => ({
  role: 'user',
  content: [{ type: 'text', text: label }, ...images.map((url) => ({ type: 'image_url' as const, image_url: { url } }))]
})

export async function runApiAgent(
  context: AiRunContext,
  endpoint: ApiEndpoint,
  prompt: string,
  transcript: ApiMessage[],
  images: { label: string; dataUrl: string }[]
): Promise<ApiMessage[]> {
  const { vision, blocks } = endpoint
  let useTools = endpoint.tools && !modelsWithoutTools.has(`${endpoint.url} ${endpoint.model}`)
  const userContent: ContentPart[] = [{ type: 'text', text: prompt }]
  if (vision) {
    for (const image of images) {
      userContent.push({ type: 'text', text: `${image.label}:` })
      userContent.push({ type: 'image_url', image_url: { url: image.dataUrl } })
    }
  } else if (images.length) {
    userContent.push({ type: 'text', text: `(${images.length} image(s) were attached, but this model cannot see images.)` })
  }
  const history: ApiMessage[] = [...trimTranscript(transcript), { role: 'user', content: userContent }]
  const systemFor = (tools: boolean): ApiMessage => ({
    role: 'system',
    content: blocks
      ? blocksPrompt(context.dir, tools, vision ? '' : 'You cannot see images; judge the result from the size and the print check.')
      : systemPrompt(
          tools
            ? 'Use the tools to read, edit, render and look at the model. Always call read_model before your first edit in a conversation turn. Every edit returns the render result; fix any error it reports. To change only sizes, use set_parameters. To ask the user something, call ask_user (or write the question markers below); never ask in plain text.'
            : 'You cannot call tools in this chat. To change the model, reply with the complete new model.scad in one ```openscad block; the app saves it, renders it and replies with the result. When the result is good, reply without a block.',
          context.dir
        )
  })
  const toolList = (blocks ? BLOCK_TOOLS : CODE_TOOLS).filter((name) => vision || name !== 'view_model').map((name) => TOOL_DEFINITIONS[name])
  if (!blocks && !useTools) history.splice(history.length - 1, 0, { role: 'user', content: `Current model.scad:\n${context.readCode()}` }, { role: 'assistant', content: 'Understood.' })
  for (let step = 0; step < MAX_STEPS; step++) {
    if (context.signal.aborted) break
    const messages = [systemFor(useTools), ...stripOldImages(useTools ? history : withoutToolMessages(history))]
    const request = (): Promise<Response> =>
      fetch(`${endpoint.url}/chat/completions`, {
        method: 'POST',
        signal: context.signal,
        headers: { 'Content-Type': 'application/json', ...endpoint.headers },
        body: JSON.stringify({ model: endpoint.model, messages, ...(useTools ? { tools: toolList, tool_choice: 'auto' } : {}), stream: true })
      }).catch((error: Error & { cause?: { code?: string } }) => {
        if (context.signal.aborted) throw error
        throw new Error(reachProblem(endpoint, error))
      })
    let response = await request()
    for (const wait of RETRY_WAITS_MS) {
      if (response.ok || !RETRY_STATUSES.has(response.status) || context.signal.aborted) break
      await response.text()
      if (wait === RETRY_WAITS_MS[0]) context.addMessage('info', `${endpoint.name} is busy right now, so the request will be tried again in a moment.`)
      await pause(wait, context.signal)
      if (context.signal.aborted) break
      response = await request()
    }
    if (!response.ok) {
      const detail = await response.text()
      if (useTools && looksLikeToolRefusal(response.status, detail)) {
        useTools = false
        modelsWithoutTools.add(`${endpoint.url} ${endpoint.model}`)
        context.addMessage('info', 'This model cannot use tools, so it will send its designs as text instead.')
        step--
        continue
      }
      throw new Error(`${endpoint.name} error ${response.status}: ${detail.slice(0, 500)}`)
    }
    let thinking = false
    const message = await readCompletion(response, endpoint, () => {
      if (thinking) return
      thinking = true
      context.addMessage('tool', 'Thinking')
    }).catch((error: Error & { cause?: { code?: string } }) => {
      if (context.signal.aborted) throw error
      throw new Error(error.message === 'terminated' || error.message === 'fetch failed' ? reachProblem(endpoint, error) : error.message)
    })
    const content = (message.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
    const calls = message.tool_calls?.filter((call) => call?.function?.name) ?? []
    if (calls.length) {
      history.push({ role: 'assistant', content, tool_calls: calls })
      if (content) context.addMessage('assistant', content)
      const shots: string[] = []
      let asked = false
      for (const call of calls) {
        if (context.signal.aborted) break
        if (call.function.name !== 'ask_user') context.addMessage('tool', toolLabel(call.function.name, call.function.arguments))
        const outcome = await runTool(context, call.function.name, call.function.arguments, vision)
        history.push({ role: 'tool', tool_call_id: call.id, content: outcome.text })
        if (outcome.image) shots.push(outcome.image)
        if (outcome.asked) asked = true
      }
      if (asked) break
      if (shots.length) history.push(imageMessage('Images returned by view_model:', shots))
      continue
    }
    const { actions, text } = extractTextActions(content)
    history.push({ role: 'assistant', content })
    if (text) context.addMessage('assistant', text)
    if (!actions.length) {
      if (!content && step === 0) throw new Error(`${endpoint.name} returned an empty answer. Try again or pick another model.`)
      break
    }
    const results: string[] = []
    const shots: string[] = []
    let asked = false
    for (const action of actions) {
      if (context.signal.aborted) break
      if (action.name !== 'ask_user') context.addMessage('tool', toolLabel(action.name, action.args))
      const outcome = await runTool(context, action.name, action.args, vision)
      results.push(`Result of ${action.name}:\n${outcome.text}`)
      if (outcome.image) shots.push(outcome.image)
      if (outcome.asked) asked = true
    }
    if (asked) break
    history.push({ role: 'user', content: results.join('\n\n') })
    if (shots.length) history.push(imageMessage('Images returned by view_model:', shots))
  }
  return history.map((message) =>
    Array.isArray(message.content)
      ? { ...message, content: message.content.map((part) => (part.type === 'image_url' ? { type: 'text' as const, text: '(image)' } : part)) }
      : message
  )
}
