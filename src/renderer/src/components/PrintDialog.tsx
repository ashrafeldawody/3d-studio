import { useEffect, useMemo, useRef, useState } from 'react'
import type { PrintObjectDecision, PrintPreferences, PrintProfile, SlicerApp, SlicerFilament, SlicerObject, SlicerPreferences, SlicerPresetList } from '@shared/types'
import { SLICER_APP_LABEL } from '@shared/types'
import { AutoChoice, PRINT_PURPOSES, PrintSetup, parseExtraSettings, withDefaults } from '@shared/printSetup'
import { parseScadColor } from '../lib/viewer'

const toHex = (color: string): string => `#${parseScadColor(color).getHexString()}`

const SLICER_APPS: SlicerApp[] = ['bambu', 'orca', 'snapmaker']

const CHOICE_LABEL: Record<AutoChoice, string> = { auto: 'Auto', on: 'On', off: 'Off' }

export interface PrintSaveChoice {
  objects: SlicerObject[]
  colorMap: Record<string, number>
  setup: PrintSetup
  profile?: PrintProfile
  openAfterSave: boolean
}

interface Props {
  projectName: string
  parts: string[]
  currentPart: string
  modelColors: string[]
  preferences: PrintPreferences | null
  slicerPreferences: Partial<Record<SlicerApp, SlicerPreferences>>
  onSavePreferences(preferences: PrintPreferences): void
  onSaveSlicerPreferences(app: SlicerApp, preferences: SlicerPreferences): void
  onAnalyse(objects: SlicerObject[], setup: PrintSetup): Promise<PrintObjectDecision[]>
  onSave(choice: PrintSaveChoice): Promise<void>
  onSaveStl(): void
  onClose(): void
}

function preferredPrinter(app: SlicerApp, printers: string[]): string {
  const pattern: Record<SlicerApp, RegExp> = {
    bambu: /H2D|X1 Carbon|X1C|P1S|A1 mini|\bA1\b|Bambu/i,
    snapmaker: /U1|Artisan|Snapmaker/i,
    orca: /./
  }
  return printers.find((name) => pattern[app].test(name)) ?? printers[0] ?? ''
}

function printerModel(printer: string): string | null {
  return printer.match(/\b(A1 mini|A1|P1S|P1P|X1 Carbon|X1C|X1E|X1|H2D|H2S|H2C|U1|J1s|J1|Artisan)\b/i)?.[1] ?? null
}

function matchingProcesses(printer: string, processes: string[]): string[] {
  const nozzle = printer.match(/(\d+\.\d+)\s*nozzle/i)?.[1]
  const model = printerModel(printer)
  const matched = processes.filter((name) => (!nozzle || name.includes(nozzle)) && (!model || name.toLowerCase().includes(model.toLowerCase())))
  return matched.length ? matched : processes
}

function matchingFilaments(printer: string, filaments: string[]): string[] {
  const model = printerModel(printer)
  const brand = printer.split(' ')[0]
  if (model) {
    const exact = filaments.filter((name) => name.includes(`@${model}`) || name.includes(`@${brand} ${model}`))
    if (exact.length) return exact
  }
  const branded = filaments.filter((name) => name.includes(`@${brand}`))
  return branded.length ? branded : filaments
}

function PresetSelect({ value, options, onChange }: { value: string; options: string[]; onChange(value: string): void }) {
  return (
    <select value={value} onChange={(event) => onChange(event.target.value)}>
      {!options.includes(value) && <option value={value}>{value || 'Choose...'}</option>}
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  )
}

function ChoiceButtons({ value, onChange }: { value: AutoChoice; onChange(value: AutoChoice): void }) {
  return (
    <div className="choice-buttons">
      {(['auto', 'on', 'off'] as AutoChoice[]).map((choice) => (
        <button key={choice} className={value === choice ? 'active' : ''} onClick={() => onChange(choice)}>
          {CHOICE_LABEL[choice]}
        </button>
      ))}
    </div>
  )
}

function ProfileSection({
  app,
  slots,
  saved,
  onChange
}: {
  app: SlicerApp
  slots: string[]
  saved: SlicerPreferences | undefined
  onChange(profile: PrintProfile | null, preferences: SlicerPreferences | null): void
}) {
  const [presets, setPresets] = useState<SlicerPresetList | null>(null)
  const [printer, setPrinter] = useState(saved?.printer ?? '')
  const [process, setProcess] = useState(saved?.process ?? '')
  const [filamentPresets, setFilamentPresets] = useState<string[]>(slots.map((_, index) => saved?.filaments?.[index]?.preset ?? saved?.filaments?.[0]?.preset ?? ''))

  useEffect(() => {
    let current = true
    setPresets(null)
    window.studio.slicer.presets(app).then((list) => {
      if (!current) return
      setPresets(list)
      setPrinter((value) => (value && list.printers.includes(value) ? value : preferredPrinter(app, list.printers)))
    })
    return () => {
      current = false
    }
  }, [app])

  const processes = useMemo(() => (presets ? matchingProcesses(printer, presets.processes) : []), [presets, printer])
  const filamentOptions = useMemo(() => (presets ? matchingFilaments(printer, presets.filaments) : []), [presets, printer])

  useEffect(() => {
    if (processes.length && !processes.includes(process)) setProcess(processes.find((name) => name.includes('0.20mm Standard')) ?? processes[0])
  }, [processes])

  useEffect(() => {
    if (!filamentOptions.length) return
    const fallback = filamentOptions.find((name) => /PLA/.test(name)) ?? filamentOptions[0]
    setFilamentPresets((current) => current.map((preset) => (filamentOptions.includes(preset) ? preset : fallback)))
  }, [filamentOptions])

  useEffect(() => {
    if (!presets?.found || !printer || !process || filamentPresets.some((preset) => !preset)) {
      onChange(null, null)
      return
    }
    const filaments: SlicerFilament[] = slots.map((colour, index) => ({ preset: filamentPresets[index], colour }))
    onChange({ app, printer, process, filaments }, { printer, process, filaments, colorMap: {} })
  }, [presets, printer, process, filamentPresets])

  if (!presets) return <p className="hint">Loading {SLICER_APP_LABEL[app]} presets...</p>
  if (!presets.found) {
    return <p className="hint">No {SLICER_APP_LABEL[app]} presets were found on this computer. Open {SLICER_APP_LABEL[app]} once, or save without a profile.</p>
  }
  return (
    <>
      {presets.source && presets.source !== app && <p className="hint">These presets come from {SLICER_APP_LABEL[presets.source]}.</p>}
      <div className="setup-grid">
        <label className="field">
          <span>Printer</span>
          <PresetSelect value={printer} options={presets.printers} onChange={setPrinter} />
        </label>
        <label className="field">
          <span>Print settings</span>
          <PresetSelect value={process} options={processes} onChange={setProcess} />
        </label>
      </div>
      {slots.map((colour, index) => (
        <div key={index} className="row filament-row">
          <span className="filament-index">{index + 1}</span>
          <span className="color-chip" style={{ background: colour }} />
          <PresetSelect
            value={filamentPresets[index] ?? ''}
            options={filamentOptions}
            onChange={(preset) => setFilamentPresets(filamentPresets.map((item, i) => (i === index ? preset : item)))}
          />
        </div>
      ))}
    </>
  )
}

export function PrintDialog(props: Props) {
  const { projectName, parts, currentPart, modelColors, preferences, slicerPreferences, onSavePreferences, onSaveSlicerPreferences, onAnalyse, onSave, onSaveStl, onClose } = props
  const [setup, setSetup] = useState<PrintSetup>(() => withDefaults(preferences?.setup))
  const [openAfterSave, setOpenAfterSave] = useState(preferences?.openAfterSave ?? true)
  const [profileApp, setProfileApp] = useState<SlicerApp | ''>(preferences?.profileApp ?? '')
  const [profile, setProfile] = useState<PrintProfile | null>(null)
  const pendingSlicerPreferences = useRef<SlicerPreferences | null>(null)
  const selectable = parts.length ? parts : ['']
  const [objects, setObjects] = useState<SlicerObject[]>(
    (currentPart ? [currentPart] : selectable.slice(0, 1)).map((part) => ({ name: part || projectName, part, filament: 1, copies: 1 }))
  )
  const [decisions, setDecisions] = useState<PrintObjectDecision[] | null>(null)
  const [analysing, setAnalysing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const change = (update: Partial<PrintSetup>): void => setSetup((current) => ({ ...current, ...update }))
  const extraProblems = useMemo(() => parseExtraSettings(setup.extra).problems, [setup.extra])
  const slots = useMemo(() => (modelColors.length ? modelColors.map(toHex) : ['#f5f5f5']), [modelColors])
  const colorMap = useMemo(() => Object.fromEntries(modelColors.map((color, index) => [color, index + 1])), [modelColors])
  const savePreferences = useRef(onSavePreferences)
  savePreferences.current = onSavePreferences

  useEffect(() => {
    const timer = setTimeout(() => savePreferences.current({ setup, openAfterSave, profileApp }), 300)
    return () => clearTimeout(timer)
  }, [setup, openAfterSave, profileApp])

  const analyseKey = JSON.stringify([objects.map((object) => object.part), setup.supports, setup.brim])
  useEffect(() => {
    let current = true
    setAnalysing(true)
    const timer = setTimeout(() => {
      onAnalyse(objects, setup)
        .then((result) => current && setDecisions(result))
        .catch(() => current && setDecisions(null))
        .finally(() => current && setAnalysing(false))
    }, 400)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [analyseKey])

  const updateObject = (index: number, update: Partial<SlicerObject>): void => setObjects(objects.map((item, i) => (i === index ? { ...item, ...update } : item)))

  const save = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    if (profileApp && pendingSlicerPreferences.current) onSaveSlicerPreferences(profileApp, pendingSlicerPreferences.current)
    try {
      await onSave({ objects, colorMap, setup, profile: profileApp && profile ? profile : undefined, openAfterSave })
      onClose()
    } catch (saveError) {
      setError((saveError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const waitingForProfile = Boolean(profileApp) && !profile

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide print-dialog" onMouseDown={(event) => event.stopPropagation()}>
        <h2>Save for printing</h2>
        <p className="hint">
          Saves one 3MF file that opens in Bambu Studio, OrcaSlicer and Snapmaker Orca with the colours, supports and brim already set. Your slicer keeps its own printer and filament.
        </p>

        <h3>What is it for?</h3>
        <div className="purpose-grid">
          {PRINT_PURPOSES.map((purpose) => (
            <button key={purpose.id} className={`purpose ${setup.purpose === purpose.id ? 'active' : ''}`} onClick={() => change({ purpose: purpose.id })}>
              <strong>{purpose.label}</strong>
              <span>{purpose.hint}</span>
            </button>
          ))}
        </div>

        <h3>{objects.length > 1 || parts.length > 1 ? 'Objects' : 'Copies'}</h3>
        {objects.map((object, index) => (
          <div key={index} className="row object-row">
            {parts.length > 1 && <input value={object.name} onChange={(event) => updateObject(index, { name: event.target.value })} />}
            {parts.length > 1 && (
              <select value={object.part} onChange={(event) => updateObject(index, { part: event.target.value, name: event.target.value })}>
                {parts.map((part) => (
                  <option key={part} value={part}>
                    {part}
                  </option>
                ))}
              </select>
            )}
            <label className="number-field">
              <span>×</span>
              <input type="number" min={1} value={object.copies} onChange={(event) => updateObject(index, { copies: Math.max(1, Number(event.target.value) || 1) })} />
            </label>
            {objects.length > 1 && <button onClick={() => setObjects(objects.filter((_, i) => i !== index))}>✕</button>}
          </div>
        ))}
        {parts.length > 1 && (
          <button
            onClick={() => {
              const part = selectable.find((candidate) => !objects.some((object) => object.part === candidate)) ?? selectable[0]
              setObjects([...objects, { name: part || projectName, part, filament: 1, copies: 1 }])
            }}
          >
            + Another part
          </button>
        )}

        {modelColors.length > 1 && (
          <>
            <h3>Colours</h3>
            <div className="color-slots">
              {modelColors.map((color, index) => (
                <span key={color} className="color-slot">
                  <span className="color-chip" style={{ background: toHex(color) }} />
                  Filament {index + 1}
                </span>
              ))}
            </div>
          </>
        )}

        <h3>Supports and brim</h3>
        <div className="choice-grid">
          <span>Supports</span>
          <ChoiceButtons value={setup.supports} onChange={(supports) => change({ supports })} />
          <span>Brim</span>
          <ChoiceButtons value={setup.brim} onChange={(brim) => change({ brim })} />
        </div>
        <div className="setup-decisions">
          {analysing && !decisions && <p className="hint">Checking each object...</p>}
          {decisions?.map((decision, index) => (
            <div key={index} className="setup-decision">
              <strong>{decision.name}</strong>
              <span className={decision.support ? 'on' : 'off'}>{decision.support ? 'Supports' : 'No supports'}</span>
              <span className="muted">{decision.supportReason}</span>
              <span className={decision.brim ? 'on' : 'off'}>{decision.brim ? `${decision.brimWidth} mm brim` : 'No brim'}</span>
              <span className="muted">{decision.brimReason}</span>
            </div>
          ))}
        </div>

        <details className="setup-extra" open={Boolean(profileApp) || undefined}>
          <summary>Advanced</summary>
          <label className="field">
            <span>Slicer profile</span>
            <select value={profileApp} onChange={(event) => setProfileApp(event.target.value as SlicerApp | '')}>
              <option value="">None, use whatever printer the slicer has (works everywhere)</option>
              {SLICER_APPS.map((app) => (
                <option key={app} value={app}>
                  Include a {SLICER_APP_LABEL[app]} printer profile
                </option>
              ))}
            </select>
          </label>
          {profileApp && (
            <ProfileSection
              key={profileApp}
              app={profileApp}
              slots={slots}
              saved={slicerPreferences[profileApp]}
              onChange={(next, nextPreferences) => {
                setProfile(next)
                pendingSlicerPreferences.current = nextPreferences
              }}
            />
          )}
          <label className="field">
            <span>Extra slicer settings, one per line as the slicer names them (they win over everything above)</span>
            <textarea rows={3} value={setup.extra} placeholder="layer_height = 0.16" onChange={(event) => change({ extra: event.target.value })} />
          </label>
          {extraProblems.length > 0 && <div className="error-text">{extraProblems.join(' ')}</div>}
        </details>

        {error && <div className="error-text">{error}</div>}
        <div className="modal-actions">
          <label className="checkbox open-after-save">
            <input type="checkbox" checked={openAfterSave} onChange={(event) => setOpenAfterSave(event.target.checked)} />
            Open in my slicer after saving
          </label>
          <button onClick={onSaveStl}>Save STL instead</button>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || waitingForProfile} onClick={save}>
            {busy ? 'Saving...' : 'Save 3MF'}
          </button>
        </div>
      </div>
    </div>
  )
}
