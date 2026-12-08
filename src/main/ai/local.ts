import type { Settings } from '@shared/types'
import { ApiEndpoint } from './apiAgent'
import { useBuildingBlocks } from './buildMode'

export const LOCAL_SERVERS = ['http://127.0.0.1:8080/v1', 'http://127.0.0.1:11434/v1', 'http://127.0.0.1:1234/v1']

const VISION_MODEL = /llava|vision|[-_.]vl\b|vl[-_:]|gemma-?3|gemma-?4|minicpm-v|moondream|pixtral|llama-?4|mistral-small-3|bakllava|granite.*vision/i

export interface LocalModels {
  url: string
  models: string[]
}

const trimUrl = (url: string): string => url.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '')

async function modelsAt(url: string): Promise<string[] | null> {
  try {
    const response = await fetch(`${url}/models`, { signal: AbortSignal.timeout(2500) })
    if (!response.ok) return null
    const body = (await response.json()) as { data?: { id: string }[] }
    return (body.data ?? []).map((model) => model.id).filter((id) => !/embed/i.test(id))
  } catch {
    return null
  }
}

export async function listLocalModels(settings: Settings): Promise<LocalModels> {
  const candidates = settings.localUrl.trim() ? [trimUrl(settings.localUrl)] : LOCAL_SERVERS
  for (const url of candidates) {
    const models = await modelsAt(url)
    if (models) return { url, models }
  }
  return { url: candidates[0], models: [] }
}

async function reportsVision(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url.replace(/\/v1$/, '')}/props`, { signal: AbortSignal.timeout(2500) })
    if (!response.ok) return false
    const props = (await response.json()) as { modalities?: { vision?: boolean } }
    return props.modalities?.vision === true
  } catch {
    return false
  }
}

export async function localEndpoint(settings: Settings): Promise<ApiEndpoint> {
  const { url, models } = await listLocalModels(settings)
  const model = settings.localModel || models[0]
  if (!model) {
    throw new Error(
      settings.localUrl.trim()
        ? `No model server answered at ${url}. Start it, or check the address in Settings.`
        : 'No local model server was found. Start Ollama or LM Studio (with its server on), or set the server address in Settings.'
    )
  }
  return {
    name: 'The local model',
    url,
    headers: {},
    model,
    vision: VISION_MODEL.test(model) || (await reportsVision(url)),
    tools: true,
    blocks: useBuildingBlocks(settings.aiBuildMode, true)
  }
}
