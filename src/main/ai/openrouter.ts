import type { OpenRouterModel, Settings } from '@shared/types'
import { ApiEndpoint } from './apiAgent'
import { looksSmall, useBuildingBlocks } from './buildMode'

const API = 'https://openrouter.ai/api/v1'

let modelCache: OpenRouterModel[] | null = null

const isFree = (id: string, pricing?: { prompt?: string; completion?: string }): boolean =>
  id.endsWith(':free') || (pricing?.prompt === '0' && pricing?.completion === '0')

export async function listOpenRouterModels(force = false): Promise<OpenRouterModel[]> {
  if (modelCache && !force) return modelCache
  const response = await fetch(`${API}/models`)
  if (!response.ok) throw new Error(`OpenRouter returned ${response.status}`)
  const body = (await response.json()) as {
    data: {
      id: string
      name: string
      context_length: number
      architecture?: { input_modalities?: string[] }
      supported_parameters?: string[]
      pricing?: { prompt?: string; completion?: string }
    }[]
  }
  modelCache = body.data
    .map((model) => ({
      id: model.id,
      name: model.name,
      contextLength: model.context_length,
      vision: model.architecture?.input_modalities?.includes('image') ?? false,
      tools: model.supported_parameters?.includes('tools') ?? false,
      free: isFree(model.id, model.pricing)
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return modelCache
}

async function modelInfo(id: string): Promise<OpenRouterModel | undefined> {
  try {
    return (await listOpenRouterModels()).find((model) => model.id === id)
  } catch {
    return undefined
  }
}

export async function openRouterEndpoint(settings: Settings): Promise<ApiEndpoint> {
  if (!settings.openrouterApiKey) throw new Error('Add your OpenRouter API key in Settings first.')
  const info = await modelInfo(settings.openrouterModel)
  const free = info?.free ?? settings.openrouterModel.endsWith(':free')
  return {
    name: 'OpenRouter',
    url: API,
    headers: {
      Authorization: `Bearer ${settings.openrouterApiKey}`,
      'HTTP-Referer': 'https://github.com/3d-studio/3d-studio',
      'X-Title': '3D Studio'
    },
    model: settings.openrouterModel,
    vision: info?.vision ?? false,
    tools: info?.tools ?? true,
    blocks: useBuildingBlocks(settings.aiBuildMode, free || looksSmall(settings.openrouterModel))
  }
}
