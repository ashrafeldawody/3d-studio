import { app } from 'electron'
import { existsSync, readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import type { PrintProfile, SlicerApp, SlicerPresetList } from '@shared/types'
import { SLICER_APP_LABEL } from '@shared/types'
import type { ProfileConfig } from './printProject'

const META_KEYS = new Set(['name', 'inherits', 'from', 'instantiation', 'setting_id', 'type', 'description', 'renamed_from', 'is_custom_defined'])
const SKIPPED_FILAMENT_KEYS = new Set(['compatible_printers', 'compatible_prints', 'compatible_printers_condition', 'compatible_prints_condition'])
const APP_ORDER: SlicerApp[] = ['bambu', 'snapmaker', 'orca']
const FALLBACK: Record<SlicerApp, SlicerApp[]> = {
  bambu: ['bambu', 'orca', 'snapmaker'],
  snapmaker: ['snapmaker', 'orca', 'bambu'],
  orca: ['orca', 'snapmaker', 'bambu']
}
const ROAMING: Record<SlicerApp, string> = {
  bambu: 'BambuStudio',
  snapmaker: 'Snapmaker_Orca',
  orca: 'OrcaSlicer'
}
const INSTALL_NAMES: Record<SlicerApp, string[]> = {
  bambu: ['Bambu Studio'],
  snapmaker: ['Snapmaker Orca', 'SnapmakerOrca'],
  orca: ['OrcaSlicer']
}

type Preset = Record<string, unknown>

interface LoadedPresets {
  source: SlicerApp | null
  presets: Map<string, Preset>
}

const presetCache = new Map<SlicerApp, { signature: string; presets: Map<string, Preset> }>()
let session: { app: SlicerApp; source: SlicerApp | null; presets: Map<string, Preset> } | null = null

function walkJson(dir: string, output: string[]): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    let info: ReturnType<typeof statSync>
    try {
      info = statSync(path)
    } catch {
      continue
    }
    if (info.isDirectory()) walkJson(path, output)
    else if (name.endsWith('.json')) output.push(path)
  }
}

function rootSignature(roots: string[]): string {
  return roots.map((root) => `${root}:${existsSync(root) ? statSync(root).mtimeMs : 0}`).join('|')
}

function presetRoots(source: SlicerApp): { base: string[]; user: string[] } {
  const appData = app.getPath('appData')
  const local = process.env.LOCALAPPDATA ?? ''
  const programFiles = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter((path): path is string => Boolean(path))
  const roaming = join(appData, ROAMING[source])
  const system = [join(roaming, 'system')].filter((path) => existsSync(path))
  const user = [join(roaming, 'user')].filter((path) => existsSync(path))
  const bundled = INSTALL_NAMES[source].flatMap((name) => [
    ...programFiles.map((root) => join(root, name, 'resources', 'profiles')),
    local ? join(local, 'Programs', name, 'resources', 'profiles') : ''
  ]).filter((path) => path && existsSync(path))
  return { base: system.length ? system : bundled, user }
}

function appInstalled(source: SlicerApp): boolean {
  const roots = presetRoots(source)
  return roots.base.length + roots.user.length > 0
}

function instantiated(data: Preset): boolean {
  const value = data.instantiation
  return value === undefined || value === true || value === 'true'
}

function presetKind(file: string, data: Preset): string | null {
  if (typeof data.type === 'string') return data.type
  const path = file.replace(/\\/g, '/').toLowerCase()
  if (path.includes('/machine/')) return 'machine'
  if (path.includes('/process/')) return 'process'
  if (path.includes('/filament/')) return 'filament'
  return null
}

function readPresets(source: SlicerApp): Map<string, Preset> {
  const roots = presetRoots(source)
  const ordered = [...roots.base, ...roots.user]
  const signature = rootSignature(ordered)
  const cached = presetCache.get(source)
  if (cached && cached.signature === signature) return cached.presets
  const presets = new Map<string, Preset>()
  for (const root of ordered) {
    const files: string[] = []
    walkJson(root, files)
    for (const file of files) {
      try {
        const data = JSON.parse(readFileSync(file, 'utf8')) as Preset
        if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.name !== 'string') continue
        data.type = presetKind(file, data)
        presets.set(data.name, data)
      } catch {
        continue
      }
    }
  }
  presetCache.set(source, { signature, presets })
  return presets
}

function loadFor(app: SlicerApp): LoadedPresets {
  for (const source of FALLBACK[app]) {
    const presets = readPresets(source)
    if (presets.size) return { source, presets }
  }
  return { source: null, presets: new Map() }
}

export function listSlicerPresets(app: SlicerApp): SlicerPresetList {
  presetCache.clear()
  const installed = APP_ORDER.filter((candidate) => appInstalled(candidate))
  const loaded = loadFor(app)
  session = { app, source: loaded.source, presets: loaded.presets }
  const result: SlicerPresetList = { app, source: loaded.source, installed, printers: [], processes: [], filaments: [], found: false }
  loaded.presets.forEach((data, name) => {
    if (!instantiated(data)) return
    if (data.type === 'machine') result.printers.push(name)
    else if (data.type === 'process') result.processes.push(name)
    else if (data.type === 'filament') result.filaments.push(name)
  })
  result.printers.sort()
  result.processes.sort()
  result.filaments.sort()
  result.found = result.printers.length > 0 && result.processes.length > 0
  return result
}

function presetsFor(app: SlicerApp): Map<string, Preset> {
  if (session?.app === app && session.presets.size) return session.presets
  const loaded = loadFor(app)
  session = { app, source: loaded.source, presets: loaded.presets }
  return loaded.presets
}

function resolvePreset(presets: Map<string, Preset>, name: string): Preset {
  const chain: Preset[] = []
  const seen = new Set<string>()
  let current: string | undefined = name
  while (current) {
    if (seen.has(current)) break
    seen.add(current)
    const preset = presets.get(current)
    if (!preset) throw new Error(`Slicer preset not found: "${current}"`)
    chain.push(preset)
    current = typeof preset.inherits === 'string' && preset.inherits ? preset.inherits : undefined
  }
  const merged: Preset = {}
  for (const preset of chain.reverse()) {
    for (const [key, value] of Object.entries(preset)) if (!META_KEYS.has(key)) merged[key] = value
  }
  return merged
}

const first = (value: unknown): unknown => (Array.isArray(value) && value.length ? value[0] : value)

const PROFILE_SETTINGS: Record<string, string> = { enable_prime_tower: '0' }

function buildProjectConfig(presets: Map<string, Preset>, profile: PrintProfile): Preset {
  const config: Preset = {}
  Object.assign(config, resolvePreset(presets, profile.printer))
  Object.assign(config, resolvePreset(presets, profile.process))
  const filamentNames = profile.filaments.map((filament) => filament.preset)
  const filamentConfigs = filamentNames.map((name) => resolvePreset(presets, name))
  const keys = new Set<string>()
  filamentConfigs.forEach((filament) => Object.keys(filament).forEach((key) => keys.add(key)))
  for (const key of keys) {
    if (SKIPPED_FILAMENT_KEYS.has(key)) continue
    const baseValue = filamentConfigs[0][key]
    if (!Array.isArray(baseValue) || !baseValue.length) {
      config[key] = baseValue
      continue
    }
    config[key] = filamentConfigs.map((filament) => first(filament[key] ?? baseValue))
  }
  const count = filamentNames.length
  config.filament_colour = profile.filaments.map((filament) => filament.colour || '#161616')
  config.printer_settings_id = profile.printer
  config.print_settings_id = profile.process
  config.filament_settings_id = filamentNames
  config.flush_volumes_matrix = new Array(count * count).fill('0')
  config.flush_volumes_vector = new Array(2 * count).fill('0')
  Object.assign(config, PROFILE_SETTINGS)
  config.different_settings_to_system = [Object.keys(PROFILE_SETTINGS).join(';'), ...new Array(count).fill(''), '']
  if (!config.version) config.version = profile.app === 'bambu' ? '1.9.1' : '2.3.1'
  config.name = 'project_settings'
  config.from = 'project'
  return config
}

export function bedOf(config: Preset): [number, number, number, number] {
  const area = (config.printable_area as string[] | undefined) ?? ['0x0', '250x0', '250x250', '0x250']
  const xs = area.map((point) => Number(point.split('x')[0]))
  const ys = area.map((point) => Number(point.split('x')[1]))
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

export function profileConfig(profile: PrintProfile): { profile: ProfileConfig; bed: [number, number, number, number] } {
  const presets = presetsFor(profile.app)
  if (!presets.size) {
    throw new Error(`No presets for ${SLICER_APP_LABEL[profile.app]} were found. Install it and open it once, or save without a slicer profile.`)
  }
  const config = buildProjectConfig(presets, profile)
  return { profile: { config, filamentColours: profile.filaments.map((filament) => filament.colour || '#161616') }, bed: bedOf(config) }
}
