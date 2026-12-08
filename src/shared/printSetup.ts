import type { PrintCheck } from './types'

export type AutoChoice = 'auto' | 'on' | 'off'

export type PrintPurpose = 'standard' | 'strong' | 'fast' | 'fine'

export interface PrintSetup {
  purpose: PrintPurpose
  supports: AutoChoice
  brim: AutoChoice
  extra: string
}

export const DEFAULT_PRINT_SETUP: PrintSetup = {
  purpose: 'standard',
  supports: 'auto',
  brim: 'auto',
  extra: ''
}

export const PRINT_PURPOSES: { id: PrintPurpose; label: string; hint: string; settings: Record<string, string> }[] = [
  { id: 'standard', label: 'Standard', hint: 'Everyday prints, decorations, gifts', settings: { sparse_infill_density: '15%' } },
  {
    id: 'strong',
    label: 'Strong',
    hint: 'Hooks, brackets, holders, anything that carries weight',
    settings: { wall_loops: '4', sparse_infill_density: '40%', sparse_infill_pattern: 'gyroid', top_shell_layers: '5', bottom_shell_layers: '4' }
  },
  { id: 'fast', label: 'Fast', hint: 'Drafts and test fits', settings: { wall_loops: '2', sparse_infill_density: '10%', layer_height: '0.28' } },
  { id: 'fine', label: 'Fine', hint: 'Small detail, figures, text', settings: { layer_height: '0.12', sparse_infill_density: '15%' } }
]

const SUPPORT_SETTINGS: Record<string, string> = {
  enable_support: '1',
  support_type: 'tree(auto)',
  support_on_build_plate_only: '0'
}

export interface ObjectDecision {
  support: boolean
  supportReason: string
  brim: boolean
  brimWidth: number
  brimReason: string
}

const DEFAULT_BRIM_MM = 5
const WIDE_BRIM_MM = 8
const NARROW_BRIM_MM = 3
const VERY_TALL_RATIO = 10
const TINY_CONTACT_MM2 = 30

const area = (mm2: number): string => (mm2 >= 100 ? `${(mm2 / 100).toFixed(1)} cm²` : `${Math.round(mm2)} mm²`)

const PURPOSE_IDS = new Set(PRINT_PURPOSES.map((purpose) => purpose.id))
const CHOICES = new Set<AutoChoice>(['auto', 'on', 'off'])

export function withDefaults(setup: Partial<PrintSetup> | undefined): PrintSetup {
  const stored = setup ?? {}
  return {
    purpose: stored.purpose && PURPOSE_IDS.has(stored.purpose) ? stored.purpose : DEFAULT_PRINT_SETUP.purpose,
    supports: stored.supports && CHOICES.has(stored.supports) ? stored.supports : DEFAULT_PRINT_SETUP.supports,
    brim: stored.brim && CHOICES.has(stored.brim) ? stored.brim : DEFAULT_PRINT_SETUP.brim,
    extra: typeof stored.extra === 'string' ? stored.extra : ''
  }
}

function autoBrimWidth(check: PrintCheck): number {
  if (check.heightToBaseRatio > VERY_TALL_RATIO) return WIDE_BRIM_MM
  if (check.bedContactMm2 < TINY_CONTACT_MM2) return DEFAULT_BRIM_MM
  return check.issues.some((issue) => issue.kind === 'tallNarrow') ? DEFAULT_BRIM_MM : NARROW_BRIM_MM
}

function decideSupport(check: PrintCheck | undefined, choice: AutoChoice): [boolean, string] {
  if (choice === 'on') return [true, 'turned on']
  if (choice === 'off') return [false, 'turned off']
  if (!check) return [false, 'could not be checked, turn them on in the slicer if needed']
  if (check.floatingPieces > 0) return [true, 'a piece starts in mid-air']
  if (check.overhangMm2 > 0) return [true, `${area(check.overhangMm2)} hangs over; the slicer only adds supports under the parts that need them`]
  return [false, 'nothing hangs in the air']
}

function decideBrim(check: PrintCheck | undefined, choice: AutoChoice): [boolean, string] {
  if (choice === 'on') return [true, 'turned on']
  if (choice === 'off') return [false, 'turned off']
  if (!check) return [false, 'could not be checked']
  if (check.issues.some((issue) => issue.kind === 'tallNarrow')) return [true, `tall and narrow (${Math.round(check.heightToBaseRatio)}× taller than its base)`]
  if (check.issues.some((issue) => issue.kind === 'bedContact') && check.bedContactMm2 >= 1) return [true, `only ${area(check.bedContactMm2)} touches the plate`]
  return [false, `${area(check.bedContactMm2)} sits flat on the plate`]
}

export function decideObject(check: PrintCheck | undefined, setup: PrintSetup): ObjectDecision {
  const [support, supportReason] = decideSupport(check, setup.supports)
  const [brim, brimReason] = decideBrim(check, setup.brim)
  const brimWidth = brim ? (check ? autoBrimWidth(check) : DEFAULT_BRIM_MM) : 0
  return { support, supportReason, brim, brimWidth, brimReason }
}

export function parseExtraSettings(text: string): { settings: Record<string, string>; problems: string[] } {
  const settings: Record<string, string> = {}
  const problems: string[] = []
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    const match = line.match(/^([a-z][a-z0-9_]*)\s*[=:]\s*(.*)$/i)
    if (!match) problems.push(`Line ${index + 1} is not "setting = value".`)
    else settings[match[1]] = match[2].trim()
  })
  return { settings, problems }
}

export function purposeSettings(purpose: PrintPurpose): Record<string, string> {
  return PRINT_PURPOSES.find((item) => item.id === purpose)?.settings ?? {}
}

export function objectSettings(decision: ObjectDecision, setup: PrintSetup): Record<string, string> {
  const settings: Record<string, string> = { ...purposeSettings(setup.purpose) }
  if (decision.support) Object.assign(settings, SUPPORT_SETTINGS)
  if (decision.brim) Object.assign(settings, { brim_type: 'outer_only', brim_width: String(decision.brimWidth), brim_object_gap: '0.1' })
  return { ...settings, ...parseExtraSettings(setup.extra).settings }
}

export function describeDecision(name: string, decision: ObjectDecision): string {
  const support = decision.support ? 'supports on' : 'no supports'
  const brim = decision.brim ? `${decision.brimWidth} mm brim` : 'no brim'
  return `${name}: ${support}, ${brim}`
}
