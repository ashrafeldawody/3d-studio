import type { AiProvider, Settings } from './types'

export interface AiReadiness {
  ready: boolean
  problem: string
}

type CliProvider = Exclude<AiProvider, 'openrouter' | 'local'>

const CLI_PROGRAMS: Record<CliProvider, { name: string; path: 'claudePath' | 'codexPath' | 'grokPath' | 'agyPath' }> = {
  'claude-code': { name: 'Claude Code', path: 'claudePath' },
  codex: { name: 'Codex', path: 'codexPath' },
  grok: { name: 'Grok', path: 'grokPath' },
  agy: { name: 'Antigravity', path: 'agyPath' }
}

const READY: AiReadiness = { ready: true, problem: '' }

export function aiReadiness(settings: Settings, programFound: (program: string) => boolean): AiReadiness {
  if (settings.aiProvider === 'openrouter') {
    if (settings.openrouterApiKey.trim()) return READY
    return { ready: false, problem: 'The assistant needs an OpenRouter key before it can design for you.' }
  }
  if (settings.aiProvider === 'local') return READY
  const program = CLI_PROGRAMS[settings.aiProvider]
  if (!program || programFound(settings[program.path])) return READY
  return { ready: false, problem: `The assistant is set to ${program.name}, but that program was not found on this computer.` }
}

export const AI_OPTIONAL_REMINDER = 'Ready-made designs and a blank plate work without AI.'
