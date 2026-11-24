import { useEffect, useState } from 'react'
import type { MeshStats, PlateSize, PrintCheck, PrintIssue, Vector3 } from '@shared/types'
import { PRINTER_PRESETS } from '@shared/printers'
import { shrinkToFitRequest, splitToFitRequest } from '@shared/chat'
import { ColorPalette, FILAMENT_COLORS } from './ContextMenu'
import { PrintCheckSummary } from './PrintCheck'

interface Props {
  plate: PlateSize
  isDefault: boolean
  onPlateChange(plate: PlateSize): void
  onMakeDefault(): void
  stats: MeshStats | null
  check: PrintCheck | null
  onFixPrintIssues(issues: PrintIssue[]): void
  onAskAi(request: string): void
  onShowSpot(at: Vector3): void
  rendering: boolean
  fitProblem: string | null
  colors: string[]
  onRecolor(from: string, to: string): void
}

type PlateAxis = 'x' | 'y' | 'z'

const AXES: { key: PlateAxis; label: string }[] = [
  { key: 'x', label: 'Width X' },
  { key: 'y', label: 'Depth Y' },
  { key: 'z', label: 'Height Z' }
]

const clampSize = (value: number, fallback: number): number => (Number.isFinite(value) && value >= 10 ? Math.min(value, 2000) : fallback)

const formatMm = (value: number): string => String(Math.round(value * 10) / 10)

const colorName = (color: string): string => FILAMENT_COLORS.find((item) => item.hex === color.toLowerCase())?.name ?? color

const swatchColor = (color: string): string => (color.startsWith('[') ? '#888' : color)

function SizeField({ label, value, onCommit }: { label: string; value: number; onCommit(value: number): void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = (): void => {
    const next = clampSize(Number(text), value)
    setText(String(next))
    if (next !== value) onCommit(next)
  }
  return (
    <label className="number-field">
      <span>{label}</span>
      <input
        type="number"
        min={10}
        max={2000}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
        }}
      />
    </label>
  )
}

export function ProjectPanel({ plate, isDefault, onPlateChange, onMakeDefault, stats, check, onFixPrintIssues, onAskAi, onShowSpot, rendering, fitProblem, colors, onRecolor }: Props) {
  const [editingColor, setEditingColor] = useState<string | null>(null)
  const presetValue = PRINTER_PRESETS.some((preset) => preset.name === plate.printer) ? plate.printer : ''

  const choosePreset = (name: string): void => {
    const preset = PRINTER_PRESETS.find((item) => item.name === name)
    if (!preset) {
      onPlateChange({ ...plate, printer: '' })
      return
    }
    const [x, y, z] = preset.size
    onPlateChange({ x, y, z, printer: preset.name })
  }

  const setSize = (key: PlateAxis, value: number): void => {
    const next = { ...plate, [key]: value }
    const preset = PRINTER_PRESETS.find((item) => item.name === plate.printer)
    const stillMatches = preset && preset.size[0] === next.x && preset.size[1] === next.y && preset.size[2] === next.z
    onPlateChange({ ...next, printer: stillMatches ? plate.printer : '' })
  }

  const size = stats?.size

  return (
    <div className="project-panel">
      <section>
        <h3>Build plate</h3>
        <select value={presetValue} onChange={(event) => choosePreset(event.target.value)}>
          <option value="">Custom size</option>
          {PRINTER_PRESETS.map((preset) => (
            <option key={preset.name} value={preset.name}>
              {preset.name} ({preset.size.join(' x ')} mm)
            </option>
          ))}
        </select>
        <div className="plate-fields">
          {AXES.map(({ key, label }) => (
            <SizeField key={key} label={label} value={plate[key]} onCommit={(value) => setSize(key, value)} />
          ))}
        </div>
        <p className="hint">
          Saved with this project. The view shows this plate and the AI designs for it.{' '}
          {!isDefault && (
            <button className="link" onClick={onMakeDefault}>
              Use it for new projects too
            </button>
          )}
        </p>
      </section>
      <section>
        <h3>Model</h3>
        {!stats || !size ? (
          <p className="empty">{rendering ? 'Rendering…' : 'Nothing on the plate yet. Add a shape, or describe what you want in the chat.'}</p>
        ) : (
          <dl className="facts">
            <dt>Size</dt>
            <dd>
              {formatMm(size[0])} × {formatMm(size[1])} × {formatMm(size[2])} mm
            </dd>
            <dt>Volume</dt>
            <dd>{stats.volumeCm3.toFixed(1)} cm³</dd>
            <dt>Separate pieces</dt>
            <dd>{stats.shells}</dd>
            <dt>Plate</dt>
            <dd className={fitProblem ? 'bad' : 'ok'}>{fitProblem ?? 'Fits'}</dd>
          </dl>
        )}
        {stats && fitProblem && (
          <div className="fit-actions">
            <button onClick={() => onAskAi(splitToFitRequest(fitProblem))}>Split it into pieces that fit</button>
            <button onClick={() => onAskAi(shrinkToFitRequest(fitProblem))}>Make it smaller so it fits</button>
          </div>
        )}
      </section>
      {stats && check && (
        <section>
          <h3>Print check</h3>
          <PrintCheckSummary check={check} onFix={onFixPrintIssues} onShow={onShowSpot} onAsk={onAskAi} />
        </section>
      )}
      <section>
        <h3>Colours</h3>
        {colors.length === 0 ? (
          <p className="empty">One colour. Right-click a piece in the view to give it a colour.</p>
        ) : (
          colors.map((color) => (
            <div key={color} className="color-row">
              <span className="ctx-dot" style={{ background: swatchColor(color) }} />
              <span className="color-name">{colorName(color)}</span>
              <button onClick={() => setEditingColor(editingColor === color ? null : color)}>{editingColor === color ? 'Close' : 'Change'}</button>
              {editingColor === color && (
                <div className="color-picker">
                  <ColorPalette
                    current={color}
                    onPick={(hex) => {
                      onRecolor(color, hex)
                      setEditingColor(null)
                    }}
                  />
                </div>
              )}
            </div>
          ))
        )}
        {colors.length > 0 && <p className="hint">Each colour becomes its own part when you export for a multi-colour printer.</p>}
      </section>
    </div>
  )
}
