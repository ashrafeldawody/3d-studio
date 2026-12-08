import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatEvent } from '@shared/types'
import type { AiRunContext } from '../src/main/ai/context'

const runApiAgent = vi.hoisted(() => vi.fn())

vi.mock('../src/main/settings', () => ({
  loadSettings: () => ({ aiProvider: 'openrouter', attachViewToAi: false, autoFixRenderErrors: false })
}))
vi.mock('../src/main/openscad', () => ({
  cachedPreviewColors: () => null,
  describePreviewColors: () => '',
  describePreviewPrintCheck: () => '',
  renderModel: vi.fn(),
  summariseRender: () => ''
}))
vi.mock('../src/main/outline', () => ({ OUTLINE_MODEL_MB: 170, traceOutline: vi.fn() }))
vi.mock('../src/main/openscadInstall', () => ({ whenOpenscadSettles: () => Promise.resolve() }))
vi.mock('../src/main/ai/claudeCode', () => ({ runClaudeCode: vi.fn() }))
vi.mock('../src/main/ai/cliAgents', () => ({ runCliAgent: vi.fn() }))
vi.mock('../src/main/ai/apiAgent', () => ({ runApiAgent }))
vi.mock('../src/main/ai/openrouter', () => ({ openRouterEndpoint: async () => ({ name: 'OpenRouter' }) }))
vi.mock('../src/main/ai/local', () => ({ localEndpoint: async () => ({ name: 'Local' }) }))

import { sendChat, stopChatIn } from '../src/main/ai/session'
import { createProject } from '../src/main/project'

const scratch = mkdtempSync(join(tmpdir(), 'studio-session-test-'))
let projectCount = 0

afterAll(() => rmSync(scratch, { recursive: true, force: true }))

function newProject(): string {
  const dir = join(scratch, `project-${projectCount++}`)
  createProject(dir, 'cube(10);')
  return dir
}

function recordingHost(): { events: ChatEvent[]; host: Parameters<typeof sendChat>[0] } {
  const events: ChatEvent[] = []
  return { events, host: { emit: (event) => events.push(event), codeChanged: () => undefined, captureView: async () => null } }
}

const busyStates = (events: ChatEvent[]): boolean[] => events.flatMap((event) => (event.type === 'busy' ? [event.busy] : []))
const texts = (events: ChatEvent[], role: string): string[] => events.flatMap((event) => (event.type === 'message' && event.message.role === role ? [event.message.text] : []))

const request = (dir: string, files: { name: string; size: number; data: Uint8Array }[] = []): Parameters<typeof sendChat>[1] => ({
  dir,
  prompt: 'Make it taller',
  ops: [],
  part: '',
  attachments: { images: [], pins: [], files }
})

beforeEach(() => {
  runApiAgent.mockReset()
  runApiAgent.mockResolvedValue([])
})

describe('sendChat', () => {
  it('is free for the next message after an attached file could not be saved', async () => {
    const dir = newProject()
    writeFileSync(join(dir, '.studio', 'attachments'), 'a file where the attachments folder should be')
    const first = recordingHost()
    await sendChat(first.host, request(dir, [{ name: 'notes.txt', size: 5, data: new Uint8Array([104, 101, 108, 108, 111]) }]))
    expect(busyStates(first.events)).toEqual([true, false])
    expect(texts(first.events, 'error')).toHaveLength(1)
    expect(runApiAgent).not.toHaveBeenCalled()
    const second = recordingHost()
    await sendChat(second.host, request(dir))
    expect(runApiAgent).toHaveBeenCalledTimes(1)
    expect(busyStates(second.events)).toEqual([true, false])
  })

  it('is free for the next message when the project folder is gone before the turn starts', async () => {
    const missing = join(scratch, 'never-created')
    await expect(sendChat(recordingHost().host, request(missing))).rejects.toThrow()
    const dir = newProject()
    await sendChat(recordingHost().host, request(dir))
    expect(runApiAgent).toHaveBeenCalledTimes(1)
  })

  it('still clears the busy state when the project folder disappears during the turn', async () => {
    const dir = newProject()
    runApiAgent.mockImplementation(async () => {
      rmSync(dir, { recursive: true, force: true })
      return []
    })
    const recorded = recordingHost()
    await expect(sendChat(recorded.host, request(dir))).rejects.toThrow()
    expect(busyStates(recorded.events)).toEqual([true, false])
    runApiAgent.mockResolvedValue([])
    await sendChat(recordingHost().host, request(newProject()))
  })

  it('refuses a second message while the first is still running', async () => {
    const dir = newProject()
    let finish: () => void = () => undefined
    runApiAgent.mockImplementation(() => new Promise((resolve) => (finish = () => resolve([]))))
    const running = sendChat(recordingHost().host, request(dir))
    await expect(sendChat(recordingHost().host, request(dir))).rejects.toThrow('still working')
    finish()
    await running
  })
})

describe('stopChatIn', () => {
  it('stops the turn of the project that is left and leaves other projects alone', async () => {
    const dir = newProject()
    const other = newProject()
    mkdirSync(other, { recursive: true })
    runApiAgent.mockImplementation(
      (context: AiRunContext) => new Promise((resolve) => context.signal.addEventListener('abort', () => resolve([]), { once: true }))
    )
    const recorded = recordingHost()
    const running = sendChat(recorded.host, request(dir))
    await vi.waitFor(() => expect(runApiAgent).toHaveBeenCalledTimes(1))
    stopChatIn(other)
    await Promise.resolve()
    expect(busyStates(recorded.events)).toEqual([true])
    stopChatIn(dir)
    await running
    expect(texts(recorded.events, 'info')).toContain('Stopped.')
    expect(busyStates(recorded.events)).toEqual([true, false])
  })
})
