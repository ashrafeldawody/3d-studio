import { useEffect, useMemo, useState } from 'react'
import type { AiProvider, ClaudeEffort, CliAgent, OpenRouterModel, Settings } from '@shared/types'

const CLAUDE_MODELS = [
  { id: '', label: 'Default model' },
  { id: 'fable', label: 'Fable' },
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' }
]

const CLAUDE_EFFORTS: { id: ClaudeEffort; label: string }[] = [
  { id: '', label: 'Default effort' },
  { id: 'low', label: 'Low effort' },
  { id: 'medium', label: 'Medium effort' },
  { id: 'high', label: 'High effort' },
  { id: 'xhigh', label: 'Extra high effort' },
  { id: 'max', label: 'Max effort' }
]

interface Props {
  settings: Settings
  onSettings(update: Partial<Settings>): void
}

export function AiPicker({ settings, onSettings }: Props) {
  const [models, setModels] = useState<OpenRouterModel[]>([])
  const [modelFilter, setModelFilter] = useState('')
  const [freeOnly, setFreeOnly] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [modelError, setModelError] = useState<string | null>(null)

  useEffect(() => {
    if (settings.aiProvider !== 'openrouter' || models.length) return
    window.studio.ai
      .models()
      .then(setModels)
      .catch((error) => setModelError(error.message))
  }, [settings.aiProvider])

  const filtered = useMemo(() => {
    const term = modelFilter.toLowerCase()
    return models
      .filter((model) => (!freeOnly || model.free) && (model.id.toLowerCase().includes(term) || model.name.toLowerCase().includes(term)))
      .sort((a, b) => Number(b.tools) - Number(a.tools))
      .slice(0, 120)
  }, [models, modelFilter, freeOnly])

  const current = models.find((model) => model.id === settings.openrouterModel)

  return (
    <>
      <select value={settings.aiProvider} onChange={(event) => onSettings({ aiProvider: event.target.value as AiProvider })}>
        <option value="openrouter">OpenRouter</option>
        <option value="local">Local model</option>
        <option value="claude-code">Claude Code CLI</option>
        <option value="codex">Codex CLI</option>
        <option value="grok">Grok CLI</option>
        <option value="agy">Antigravity CLI</option>
      </select>
      {settings.aiProvider === 'openrouter' ? (
        <div className="model-picker">
          <button className="model-button" onClick={() => setPickerOpen(!pickerOpen)} title={settings.openrouterModel}>
            {current?.name ?? settings.openrouterModel}
            {current?.vision ? ' 👁' : ''}
          </button>
          {pickerOpen && (
            <div className="model-dropdown">
              <input autoFocus placeholder="Search models" value={modelFilter} onChange={(event) => setModelFilter(event.target.value)} />
              <label className="model-free-toggle">
                <input type="checkbox" checked={freeOnly} onChange={(event) => setFreeOnly(event.target.checked)} />
                Free models only
              </label>
              {modelError && <div className="error-text">{modelError}</div>}
              <div className="model-list">
                {filtered.map((model) => (
                  <button
                    key={model.id}
                    className={model.id === settings.openrouterModel ? 'active' : ''}
                    onClick={() => {
                      onSettings({ openrouterModel: model.id })
                      setPickerOpen(false)
                    }}
                  >
                    <span>
                      {model.name}
                      {model.free && <em className="model-badge">free</em>}
                    </span>
                    <small>
                      {model.id}
                      {model.vision ? ' · sees images' : ''}
                      {model.tools ? '' : ' · no tools, works in text'}
                    </small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : settings.aiProvider === 'local' ? (
        <LocalModelPicker settings={settings} onSettings={onSettings} />
      ) : (
        <>
          {settings.aiProvider === 'claude-code' ? (
            <select title="Claude model" value={settings.claudeModel} onChange={(event) => onSettings({ claudeModel: event.target.value })}>
              {CLAUDE_MODELS.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
          ) : (
            <AgentModelPicker agent={settings.aiProvider} settings={settings} onSettings={onSettings} />
          )}
          <select
            title="How hard the AI thinks. Higher is slower and costs more, but handles tricky parts better."
            value={settings.claudeEffort ?? ''}
            onChange={(event) => onSettings({ claudeEffort: event.target.value as ClaudeEffort })}
          >
            {CLAUDE_EFFORTS.map((effort) => (
              <option key={effort.id} value={effort.id}>
                {effort.label}
              </option>
            ))}
          </select>
    </>
  )}
    </>
  )
}

function LocalModelPicker({ settings, onSettings }: { settings: Settings; onSettings(update: Partial<Settings>): void }) {
  const [found, setFound] = useState<{ url: string; models: string[] } | null>(null)

  useEffect(() => {
    let current = true
    window.studio.ai
      .localModels()
      .then((result) => current && setFound(result))
      .catch(() => current && setFound({ url: '', models: [] }))
    return () => {
      current = false
    }
  }, [settings.localUrl])

  if (found && !found.models.length) {
    return (
      <span className="local-missing" title={`Nothing answered at ${found.url || 'the local model server'}`}>
        No local model server found. Start Ollama or LM Studio.
      </span>
    )
  }
  const value = settings.localModel || found?.models[0] || ''
  return (
    <select title={found ? `Models at ${found.url}` : 'Looking for a local model server'} value={value} onChange={(event) => onSettings({ localModel: event.target.value })}>
      {!found && <option value="">Looking for models...</option>}
      {value && found && !found.models.includes(value) && <option value={value}>{value}</option>}
      {(found?.models ?? []).map((model) => (
        <option key={model} value={model}>
          {model}
        </option>
      ))}
    </select>
  )
}

const MODEL_SETTING: Record<CliAgent, 'codexModel' | 'grokModel' | 'agyModel'> = {
  codex: 'codexModel',
  grok: 'grokModel',
  agy: 'agyModel'
}

function AgentModelPicker({ agent, settings, onSettings }: { agent: CliAgent; settings: Settings; onSettings(update: Partial<Settings>): void }) {
  const [models, setModels] = useState<{ id: string; label: string }[] | null>(null)
  const key = MODEL_SETTING[agent]
  const value = settings[key]

  useEffect(() => {
    setModels(null)
    let current = true
    window.studio.ai
      .agentModels(agent)
      .then((list) => current && setModels(list))
      .catch(() => current && setModels([]))
    return () => {
      current = false
    }
  }, [agent])

  if (models && !models.length) {
    return (
      <input
        className="agent-model"
        title="Model name, or leave empty for the CLI's default"
        placeholder="Default model"
        defaultValue={value}
        key={agent}
        onBlur={(event) => event.target.value.trim() !== value && onSettings({ [key]: event.target.value.trim() })}
        onKeyDown={(event) => event.key === 'Enter' && (event.target as HTMLInputElement).blur()}
      />
    )
  }
  const options = models ?? []
  return (
    <select title="Model" value={value} onChange={(event) => onSettings({ [key]: event.target.value })}>
      <option value="">{models ? 'Default model' : 'Loading models...'}</option>
      {value && !options.some((model) => model.id === value) && <option value={value}>{value}</option>}
      {options.map((model) => (
        <option key={model.id} value={model.id}>
          {model.label}
        </option>
      ))}
    </select>
  )
}
