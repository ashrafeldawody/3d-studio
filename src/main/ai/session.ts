import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { basename, extname, join, relative as relativePath } from 'path'
import type { ChatAttachments, ChatEvent, ChatFile, ChatImage, ChatMessage, ChatPin, Operation, RenderResult, ViewName } from '@shared/types'
import { imageFileName, outlineRequest } from '@shared/chat'
import { cachedPreviewColors, describePreviewColors, describePreviewPrintCheck, renderModel, summariseRender } from '../openscad'
import { OUTLINE_MODEL_MB, traceOutline } from '../outline'
import { importArtwork, importMeshFile, loadChat, readCode, saveChat, snapshot, studioDir, writeCode } from '../project'
import { loadSettings } from '../settings'
import { whenOpenscadSettles } from '../openscadInstall'
import { AiRunContext } from './context'
import { runClaudeCode } from './claudeCode'
import { runCliAgent } from './cliAgents'
import { ApiMessage, runApiAgent } from './apiAgent'
import { openRouterEndpoint } from './openrouter'
import { localEndpoint } from './local'

export interface ChatHost {
  emit(event: ChatEvent): void
  codeChanged(code: string): void
  captureView(view: ViewName, result?: RenderResult): Promise<string | null>
}

const MAX_AUTO_FIX_ROUNDS = 2

let controller: AbortController | null = null
let activeDir: string | null = null

export function stopChat(): void {
  controller?.abort()
}

export function stopChatIn(dir: string): void {
  if (activeDir === dir) stopChat()
}

export function chatMessages(dir: string): ChatMessage[] {
  return loadChat(dir).messages
}

export function clearChat(dir: string): void {
  saveChat(dir, { messages: [] })
}

export async function sendChat(
  host: ChatHost,
  request: { dir: string; prompt: string; ops: Operation[]; part: string; attachments: ChatAttachments }
): Promise<void> {
  if (controller) throw new Error('The assistant is still working on the previous message.')
  const settings = loadSettings()
  const store = loadChat(request.dir)
  const turn = new AbortController()
  const signal = turn.signal
  const stopped = new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
  const startCode = readCode(request.dir)
  snapshot(request.dir, 'Before AI change', 'save')
  let roundTexts: string[] = []
  const addMessage = (role: ChatMessage['role'], text: string, thumbnails?: string[]): ChatMessage => {
    const message: ChatMessage = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, role, text, createdAt: Date.now(), thumbnails }
    if (role === 'assistant') roundTexts.push(text)
    store.messages.push(message)
    saveChat(request.dir, store)
    host.emit({ type: 'message', message })
    return message
  }
  const context: AiRunContext = {
    dir: request.dir,
    ops: request.ops,
    part: request.part,
    signal,
    readCode: () => readCode(request.dir),
    writeCode: (code) => {
      writeCode(request.dir, code)
      host.codeChanged(code)
    },
    render: async () => {
      await Promise.race([whenOpenscadSettles(), stopped])
      return renderModel({ dir: request.dir, code: readCode(request.dir), ops: request.ops, part: request.part, channel: `${request.dir}:ai` })
    },
    captureView: (view, result) => host.captureView(view, result),
    emit: host.emit,
    addMessage
  }
  const { images, pins } = request.attachments
  const pinText = describePins(pins)
  const fullPrompt = pinText ? `${request.prompt}\n\n${pinText}` : request.prompt
  const attachedNames = (request.attachments.files ?? []).map((file) => `📎 ${file.name}`).join('\n')
  addMessage('user', attachedNames ? `${fullPrompt}\n\n${attachedNames}` : fullPrompt, images.map((image) => image.thumbnail))
  controller = turn
  activeDir = request.dir
  host.emit({ type: 'busy', busy: true })
  try {
    const artworkNotes = importAttachedArtwork(request.dir, images, context.writeCode, addMessage)
    const fileNotes = shareAttachedFiles(request.dir, request.attachments.files ?? [], settings.aiProvider === 'openrouter' || settings.aiProvider === 'local', addMessage)
    const labelled = images.map((image, index) => ({ label: `Image ${index + 1}: ${image.name}`, dataUrl: image.dataUrl }))
    if (settings.attachViewToAi && !images.some((image) => image.name.startsWith('Annotated'))) {
      const view = await host.captureView('iso')
      if (view) labelled.push({ label: 'Current preview (3D view)', dataUrl: view })
    }
    const preview = { dir: request.dir, code: startCode, ops: request.ops, part: request.part }
    const previewColors = describePreviewColors(cachedPreviewColors(preview))
    let prompt = [fullPrompt, ...artworkNotes, fileNotes, previewColors, describePreviewPrintCheck(preview)].filter(Boolean).join('\n\n')
    const outlined = new Set<string>()
    let first = true
    let fixes = 0
    while (true) {
      roundTexts = []
      const provider = settings.aiProvider
      if (provider === 'claude-code') {
        const imagePaths = first ? saveAttachmentImages(request.dir, labelled) : []
        const result = await runClaudeCode(context, prompt, store.claudeSessionId, imagePaths)
        store.claudeSessionId = result.sessionId
        saveChat(request.dir, store)
        if (result.isError) break
      } else if (provider === 'codex' || provider === 'grok' || provider === 'agy') {
        const imagePaths = first ? saveAttachmentImages(request.dir, labelled) : []
        const result = await runCliAgent(provider, context, prompt, store.agentSessions?.[provider], imagePaths)
        store.agentSessions = { ...store.agentSessions, [provider]: result.sessionId }
        saveChat(request.dir, store)
        if (result.isError) break
      } else {
        const transcript = (store.openrouterTranscript ?? []) as ApiMessage[]
        const endpoint = provider === 'local' ? await localEndpoint(settings) : await openRouterEndpoint(settings)
        store.openrouterTranscript = await runApiAgent(context, endpoint, prompt, transcript, first ? labelled : [])
        saveChat(request.dir, store)
      }
      first = false
      if (signal.aborted) break
      const outlineNote = await traceRequestedImage(request.dir, images, roundTexts, outlined, context.writeCode, addMessage)
      if (outlineNote) {
        prompt = outlineNote
        continue
      }
      if (!settings.autoFixRenderErrors) break
      if (readCode(request.dir) === startCode) break
      const check = await context.render()
      if (check.ok || check.missingOpenscad) break
      if (fixes === MAX_AUTO_FIX_ROUNDS) {
        addMessage('error', `The model still does not render:\n${summariseRender(check)}`)
        break
      }
      fixes++
      addMessage('info', 'The model does not render yet; asking the assistant to fix it.')
      prompt = `The model fails to render. Fix it.\n\n${summariseRender(check)}`
    }
  } catch (error) {
    if (!signal.aborted) addMessage('error', (error as Error).message)
  } finally {
    controller = null
    activeDir = null
    try {
      if (signal.aborted) addMessage('info', 'Stopped.')
      const endCode = readCode(request.dir)
      if (endCode !== startCode) {
        host.codeChanged(endCode)
        const label = request.prompt.length > 60 ? `${request.prompt.slice(0, 57)}...` : request.prompt
        snapshot(request.dir, `AI: ${label}`, 'ai')
      }
    } finally {
      host.emit({ type: 'busy', busy: false })
    }
  }
}

const TEXT_EXTENSIONS = /\.(txt|md|csv|json|scad|svg|xml|yaml|yml|ini|cfg|conf|log|gcode|py|js|ts|html|css|dxf|obj)$/i
const INLINE_LIMIT = 150_000

function shareAttachedFiles(dir: string, files: ChatFile[], inlineText: boolean, addMessage: (role: ChatMessage['role'], text: string) => ChatMessage): string {
  if (!files.length) return ''
  const folder = join(studioDir(dir), 'attachments', 'files')
  mkdirSync(folder, { recursive: true })
  const lines: string[] = []
  const inlined: string[] = []
  for (const file of files) {
    try {
      const extension = extname(file.name).toLowerCase()
      if ((extension === '.stl' || extension === '.3mf') && file.path) {
        const meshes = importMeshFile(dir, file.path)
        lines.push(`- ${file.name}: a 3D model, copied into the project as ${meshes.map((mesh) => mesh.file).join(', ')}. Use it with import("${meshes[0].file}") if it should become part of the design.`)
        continue
      }
      const target = join(folder, uniqueFileName(folder, basename(file.name)))
      if (file.path) copyFileSync(file.path, target)
      else if (file.data) writeFileSync(target, Buffer.from(file.data))
      else continue
      const relative = relativePath(dir, target).replace(/\\/g, '/')
      lines.push(`- ${file.name} (${formatSize(file.size)}): ${relative}`)
      if (inlineText && TEXT_EXTENSIONS.test(file.name) && file.size <= INLINE_LIMIT) inlined.push(`<file name="${file.name}">\n${readFileSync(target, 'utf8')}\n</file>`)
    } catch (error) {
      addMessage('error', `Could not attach ${file.name}: ${(error as Error).message}`)
    }
  }
  if (!lines.length) return ''
  const intro = inlineText
    ? 'The user shared these files (saved in the project folder; text files are included below):'
    : 'The user shared these files. They are saved in the project folder; open them with your file tools when they are relevant:'
  return [intro, ...lines, ...inlined].join('\n')
}

function uniqueFileName(folder: string, name: string): string {
  const extension = extname(name)
  const stem = name.slice(0, name.length - extension.length) || 'file'
  let candidate = name
  let suffix = 2
  while (existsSync(join(folder, candidate))) candidate = `${stem}-${suffix++}${extension}`
  return candidate
}

const formatSize = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} bytes`

type MessageWriter = (role: ChatMessage['role'], text: string, thumbnails?: string[]) => ChatMessage

function importAttachedArtwork(dir: string, images: ChatImage[], writeModel: (code: string) => void, addMessage: MessageWriter): string[] {
  const notes: string[] = []
  for (const image of images) {
    if (!image.artwork) continue
    try {
      const imported = importArtwork(dir, image.artwork)
      const current = readCode(dir).trimEnd()
      writeModel(current ? `${current}\n\n${imported.code}` : imported.code)
      notes.push(imported.summary)
      const warnings = image.artwork.warnings.length ? `\n${image.artwork.warnings.join('\n')}` : ''
      const added = image.artwork.traced
        ? `Added the shape cut out of ${image.artwork.fileName} as a flat piece.`
        : `Added ${image.artwork.fileName} exactly as drawn, in ${image.artwork.colors.length} colour${image.artwork.colors.length === 1 ? '' : 's'}.`
      addMessage('info', `${added}${warnings}`, image.outline ? [image.outline] : undefined)
    } catch (error) {
      addMessage('error', `Could not convert ${image.artwork.fileName}: ${(error as Error).message}`)
    }
  }
  return notes
}

interface ImageSource {
  buffer: Buffer
  fileName: string
  traced: boolean
}

function attachedImageSource(dir: string, images: ChatImage[], reference: string): ImageSource | null {
  const numbered = /^(?:image|photo)?\s*(\d+)$/i.exec(reference)
  if (numbered) {
    const image = images[Number(numbered[1]) - 1]
    if (!image) return null
    return { buffer: Buffer.from(image.dataUrl.split(',')[1], 'base64'), fileName: imageFileName(image.name), traced: Boolean(image.artwork) }
  }
  const file = join(studioDir(dir), 'attachments', basename(reference))
  if (!existsSync(file)) return null
  return { buffer: readFileSync(file), fileName: basename(file), traced: false }
}

async function traceRequestedImage(
  dir: string,
  images: ChatImage[],
  texts: string[],
  outlined: Set<string>,
  writeModel: (code: string) => void,
  addMessage: MessageWriter
): Promise<string | null> {
  const reference = texts.map(outlineRequest).find((value): value is string => value !== null)
  if (reference === undefined) return null
  if (outlined.has(reference)) return `Image ${reference} is already traced and its modules were described above. Continue with the user's request using them.`
  outlined.add(reference)
  const source = attachedImageSource(dir, images, reference)
  if (!source) {
    return `There is no image "${reference}" to trace. Use the number of an image in the current request (the user attached ${images.length}) or the file name of a photo from an earlier message, or ask the user to attach the photo again.`
  }
  if (source.traced) return `Image ${reference} is already traced and its modules were described above. Continue with the user's request using them.`
  const { fileName } = source
  addMessage('tool', `Cutting the shape out of ${fileName}`)
  let lastStep = -1
  try {
    const result = await traceOutline(source.buffer, fileName, (progress) => {
      if (progress.phase !== 'download') return
      const step = Math.floor(progress.percent / 25) * 25
      if (step <= lastStep) return
      lastStep = step
      addMessage('tool', step === 0 ? `Downloading the cut-out model (${OUTLINE_MODEL_MB} MB, one time only)` : `Downloading the cut-out model: ${step}%`)
    })
    const imported = importArtwork(dir, result.artwork)
    const current = readCode(dir).trimEnd()
    writeModel(current ? `${current}\n\n${imported.code}` : imported.code)
    addMessage('info', `Cut the shape out of ${fileName}: ${result.pieces === 1 ? 'one piece' : `${result.pieces} pieces`}.`, [result.preview])
    return `${imported.summary}\n\nNow continue with the user's request using these modules.`
  } catch (error) {
    const reason = (error as Error).message
    addMessage('error', `Could not cut the shape out of ${fileName}: ${reason}`)
    return `The app could not trace image ${reference}: ${reason}. Tell the user in one sentence and suggest what would help (a photo with a clearer subject, or an SVG).`
  }
}

function describePins(pins: ChatPin[]): string {
  if (!pins.length) return ''
  const format = (values: number[]): string => values.map((value) => value.toFixed(2)).join(', ')
  const lines = pins.map(
    (pin) => `- Pin ${pin.id} at (${format(pin.point)}) mm, surface facing (${format(pin.normal)})${pin.note.trim() ? `: ${pin.note.trim()}` : ''}`
  )
  return `Points the user pinned on the model (numbered markers in the images):\n${lines.join('\n')}`
}

function saveAttachmentImages(dir: string, images: { label: string; dataUrl: string }[]): { label: string; path: string }[] {
  const folder = join(studioDir(dir), 'attachments')
  mkdirSync(folder, { recursive: true })
  const stamp = Date.now()
  return images.map((image, index) => {
    const extension = image.dataUrl.startsWith('data:image/jpeg') ? 'jpg' : 'png'
    const name = `${stamp}-${index + 1}.${extension}`
    writeFileSync(join(folder, name), Buffer.from(image.dataUrl.split(',')[1], 'base64'))
    return { label: image.label, path: `.studio/attachments/${name}` }
  })
}
