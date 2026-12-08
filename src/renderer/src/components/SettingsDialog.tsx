import { useEffect, useState } from 'react'
import type { Settings } from '@shared/types'
import { PRINTER_PRESETS } from '@shared/printers'
import { MAX_FIT_CLEARANCE, clampFitClearance } from '@shared/promptFacts'
import { openscadStatusText } from '@shared/openscad'
import type { OpenscadStatus } from '@shared/openscad'
import { openOpenscadDownloadPage } from './OpenscadNotice'

interface Props {
  settings: Settings
  openscad: OpenscadStatus | null
  onDownloadOpenscad(): Promise<string | null>
  onSave(update: Partial<Settings>): void
  onClose(): void
}

const validSize = (value: number, fallback: number): number => (Number.isFinite(value) && value >= 10 ? Math.min(value, 2000) : fallback)

function openscadHint(status: OpenscadStatus | null): string {
  if (!status) return ''
  if (status.state === 'ready') return `OpenSCAD is the free program that draws your design. The app is using the copy at ${status.path}.`
  return openscadStatusText(status)
}

export function SettingsDialog({ settings, openscad, onDownloadOpenscad, onSave, onClose }: Props) {
  const [draft, setDraft] = useState<Settings>(settings)
  const [downloadProblem, setDownloadProblem] = useState<string | null>(null)
  const downloading = openscad?.state === 'downloading'
  const openscadPath = openscad?.state === 'ready' ? openscad.path : null

  useEffect(() => {
    if (openscadPath) setDraft((current) => ({ ...current, openscadPath }))
  }, [openscadPath])

  const downloadAgain = async (): Promise<void> => {
    setDownloadProblem(null)
    setDownloadProblem(await onDownloadOpenscad())
  }
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void => setDraft({ ...draft, [key]: value })
  const presetValue = PRINTER_PRESETS.some((preset) => preset.name === draft.printerName) ? draft.printerName : ''

  const choosePreset = (name: string): void => {
    const preset = PRINTER_PRESETS.find((item) => item.name === name)
    if (!preset) {
      setDraft({ ...draft, printerName: '' })
      return
    }
    const [bedX, bedY, bedZ] = preset.size
    setDraft({ ...draft, printerName: preset.name, bedX, bedY, bedZ })
  }

  const setSize = (key: 'bedX' | 'bedY' | 'bedZ', raw: string): void => {
    const next = { ...draft, [key]: Number(raw) }
    const preset = PRINTER_PRESETS.find((item) => item.name === draft.printerName)
    const stillMatches = preset && preset.size[0] === next.bedX && preset.size[1] === next.bedY && preset.size[2] === next.bedZ
    setDraft({ ...next, printerName: stillMatches ? draft.printerName : '' })
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(event) => event.stopPropagation()}>
        <h2>Settings</h2>
        <section>
          <h3>Printer and build plate</h3>
          <label className="field">
            <span>Printer</span>
            <select value={presetValue} onChange={(event) => choosePreset(event.target.value)}>
              <option value="">Custom size</option>
              {PRINTER_PRESETS.map((preset) => (
                <option key={preset.name} value={preset.name}>
                  {preset.name} ({preset.size.join(' x ')} mm)
                </option>
              ))}
            </select>
          </label>
          <div className="row">
            <label className="field">
              <span>Width X (mm)</span>
              <input type="number" min={10} value={draft.bedX} onChange={(event) => setSize('bedX', event.target.value)} />
            </label>
            <label className="field">
              <span>Depth Y (mm)</span>
              <input type="number" min={10} value={draft.bedY} onChange={(event) => setSize('bedY', event.target.value)} />
            </label>
            <label className="field">
              <span>Height Z (mm)</span>
              <input type="number" min={10} value={draft.bedZ} onChange={(event) => setSize('bedZ', event.target.value)} />
            </label>
          </div>
          <p className="hint">The default plate for new projects. Each project can use a different plate: change it in the Project panel on the left.</p>
          <label className="field">
            <span>Gap between parts that fit together (mm)</span>
            <input
              type="number"
              min={0}
              max={MAX_FIT_CLEARANCE}
              step={0.05}
              value={draft.fitClearance}
              onChange={(event) => set('fitClearance', Number(event.target.value))}
            />
          </label>
          <p className="hint">0 lets the assistant choose (0.2 to 0.4 mm). If parts come out too tight on your printer, raise it; too loose, lower it.</p>
        </section>
        <section>
          <h3>OpenSCAD</h3>
          <label className="field">
            <span>OpenSCAD program</span>
            <input value={draft.openscadPath} onChange={(event) => set('openscadPath', event.target.value)} />
          </label>
          <p className="hint">
            {openscadHint(openscad)}{' '}
            {window.studio.openscad.canDownload ? (
              <button className="link" disabled={downloading} onClick={downloadAgain}>
                Download it again
              </button>
            ) : (
              <button className="link" onClick={openOpenscadDownloadPage}>
                Open the download page
              </button>
            )}
            {downloadProblem && <span className="error-text"> Could not download it again. {downloadProblem}</span>}
          </p>
          <label className="checkbox">
            <input type="checkbox" checked={draft.autoRender} onChange={(event) => set('autoRender', event.target.checked)} />
            Render automatically while typing
          </label>
        </section>
        <section>
          <h3>OpenRouter</h3>
          <label className="field">
            <span>API key</span>
            <input type="password" value={draft.openrouterApiKey} placeholder="sk-or-..." onChange={(event) => set('openrouterApiKey', event.target.value)} />
          </label>
          <p className="hint">Stored encrypted on this computer. Get a key at openrouter.ai/keys. Models marked free cost nothing.</p>
        </section>
        <section>
          <h3>Local models</h3>
          <label className="field">
            <span>Model server address</span>
            <input value={draft.localUrl} placeholder="Found automatically (Ollama or LM Studio)" onChange={(event) => set('localUrl', event.target.value)} />
          </label>
          <p className="hint">
            Runs a model on this computer for free. Leave empty to find llama.cpp (port 8080), Ollama (port 11434) or LM Studio (port 1234) on its own, or enter any OpenAI-compatible
            address such as http://localhost:8080/v1. Models of 7B and up work best; give Ollama a context of at least 16k (OLLAMA_CONTEXT_LENGTH=16384).
          </p>
        </section>
        <section>
          <h3>Command-line AI agents</h3>
          <label className="field">
            <span>Claude Code program</span>
            <input value={draft.claudePath} onChange={(event) => set('claudePath', event.target.value)} />
          </label>
          <label className="field">
            <span>Codex program</span>
            <input value={draft.codexPath} onChange={(event) => set('codexPath', event.target.value)} />
          </label>
          <label className="field">
            <span>Grok program</span>
            <input value={draft.grokPath} onChange={(event) => set('grokPath', event.target.value)} />
          </label>
          <label className="field">
            <span>Antigravity (agy) program</span>
            <input value={draft.agyPath} onChange={(event) => set('agyPath', event.target.value)} />
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={draft.claudeAllowBash} onChange={(event) => set('claudeAllowBash', event.target.checked)} />
            Let the agents run commands without asking (so they can render and check their own work)
          </label>
          <p className="hint">Each agent uses its own sign-in. Codex always works inside the project folder only.</p>
        </section>
        <section>
          <h3>Assistant</h3>
          <label className="checkbox">
            <input type="checkbox" checked={draft.autoFixRenderErrors} onChange={(event) => set('autoFixRenderErrors', event.target.checked)} />
            If the AI leaves the model broken, send it the errors automatically
          </label>
          <label className="field">
            <span>How the AI builds models</span>
            <select value={draft.aiBuildMode} onChange={(event) => set('aiBuildMode', event.target.value as Settings['aiBuildMode'])}>
              <option value="auto">Automatic: building blocks for free and local models, code for the others</option>
              <option value="blocks">Building blocks (simple and reliable, best for small models)</option>
              <option value="code">OpenSCAD code (most freedom, needs a strong model)</option>
            </select>
          </label>
          <p className="hint">With building blocks the AI picks shapes and places them, and the app does the 3D maths. Command-line agents always write code.</p>
          <label className="field">
            <span>Extra instructions for every AI request</span>
            <textarea
              rows={4}
              value={draft.aiInstructions}
              placeholder="e.g. Never write comments in code. My printer is a Snapmaker U1."
              onChange={(event) => set('aiInstructions', event.target.value)}
            />
          </label>
        </section>
        <div className="modal-actions">
          <button onClick={onClose}>Cancel</button>
          <button
            className="primary"
            onClick={() => {
              onSave({
                ...draft,
                bedX: validSize(draft.bedX, settings.bedX),
                bedY: validSize(draft.bedY, settings.bedY),
                bedZ: validSize(draft.bedZ, settings.bedZ),
                fitClearance: clampFitClearance(draft.fitClearance)
              })
              onClose()
            }}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  )
}
