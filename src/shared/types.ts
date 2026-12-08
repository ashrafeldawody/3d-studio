import type { PrintSetup } from './printSetup'
export type { PrintSetup }
import type { PaintedTriangle } from './paint'

export type Axis = 'x' | 'y' | 'z'

export type Vector3 = [number, number, number]

export type Operation =
  | { id: string; kind: 'translate'; enabled: boolean; x: number; y: number; z: number }
  | { id: string; kind: 'rotate'; enabled: boolean; x: number; y: number; z: number; center?: Vector3 }
  | { id: string; kind: 'scale'; enabled: boolean; x: number; y: number; z: number; center?: Vector3 }
  | { id: string; kind: 'mirror'; enabled: boolean; axis: Axis; center?: Vector3 }
  | { id: string; kind: 'cut'; enabled: boolean; axis: Axis; position: number; keep: 'below' | 'above' }
  | { id: string; kind: 'removeBox'; enabled: boolean; min: [number, number, number]; max: [number, number, number] }
  | { id: string; kind: 'addBox'; enabled: boolean; min: [number, number, number]; max: [number, number, number] }

export type OperationKind = Operation['kind']

export interface MeshStats {
  triangles: number
  size: [number, number, number]
  min: [number, number, number]
  max: [number, number, number]
  volumeCm3: number
  shells: number
  nonManifoldEdges: number
}

export type PrintIssueKind = 'floating' | 'bedContact' | 'overhang' | 'thinWall' | 'tallNarrow'

export interface PrintIssue {
  kind: PrintIssueKind
  severity: 'warning' | 'note'
  text: string
  at?: Vector3
}

export interface PrintCheck {
  bedContactMm2: number
  overhangMm2: number
  overhangAt: Vector3 | null
  floatingPieces: number
  thinnestWallMm: number | null
  thinWallAt: Vector3 | null
  heightToBaseRatio: number
  issues: PrintIssue[]
}

export interface ColorPart {
  color: string
  stl: Uint8Array
}

export interface RenderResult {
  ok: boolean
  stl?: Uint8Array
  parts?: ColorPart[]
  stats?: MeshStats
  check?: PrintCheck
  log: string
  errors: RenderMessage[]
  warnings: RenderMessage[]
  durationMs: number
  missingOpenscad?: boolean
}

export interface RenderMessage {
  text: string
  line?: number
}

export interface HistoryEntry {
  id: string
  label: string
  createdAt: number
  source: 'save' | 'ai' | 'import' | 'restore' | 'bake'
}

export interface PlateSize {
  x: number
  y: number
  z: number
  printer: string
}

export interface ProjectMeta {
  ops: Operation[]
  part: string
  plate: PlateSize | null
}

export interface ProjectState extends ProjectMeta {
  dir: string
  name: string
  draft: boolean
  code: string
  parts: string[]
  assets: string[]
  history: HistoryEntry[]
  paint: PaintedTriangle[]
}

export type CliAgent = 'codex' | 'grok' | 'agy'

export type AiProvider = 'openrouter' | 'local' | 'claude-code' | CliAgent

export type AiBuildMode = 'auto' | 'blocks' | 'code'

export type ClaudeEffort = '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface Settings {
  openscadPath: string
  claudePath: string
  claudeModel: string
  claudeEffort: ClaudeEffort
  claudeAllowBash: boolean
  codexPath: string
  codexModel: string
  grokPath: string
  grokModel: string
  agyPath: string
  agyModel: string
  openrouterApiKey: string
  openrouterModel: string
  localUrl: string
  localModel: string
  aiBuildMode: AiBuildMode
  aiProvider: AiProvider
  autoRender: boolean
  autoFixRenderErrors: boolean
  attachViewToAi: boolean
  aiInstructions: string
  uiMode: 'simple' | 'expert'
  bedX: number
  bedY: number
  bedZ: number
  printerName: string
  recentProjects: string[]
  slicerPreferences: Partial<Record<SlicerApp, SlicerPreferences>>
  printPreferences: PrintPreferences | null
  fitClearance: number
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'tool' | 'error' | 'info'
  text: string
  createdAt: number
  thumbnails?: string[]
}

export type ChatEvent =
  | { type: 'message'; message: ChatMessage }
  | { type: 'append'; id: string; text: string }
  | { type: 'busy'; busy: boolean }
  | { type: 'codeChanged' }

export interface OpenRouterModel {
  id: string
  name: string
  contextLength: number
  vision: boolean
  tools: boolean
  free: boolean
}

export type SlicerApp = 'bambu' | 'snapmaker' | 'orca'

export const SLICER_APP_LABEL: Record<SlicerApp, string> = {
  bambu: 'Bambu Studio',
  snapmaker: 'Snapmaker Orca',
  orca: 'OrcaSlicer'
}

export interface SlicerPresetList {
  app: SlicerApp
  source: SlicerApp | null
  installed: SlicerApp[]
  printers: string[]
  processes: string[]
  filaments: string[]
  found: boolean
}

export interface SlicerFilament {
  preset: string
  colour: string
}

export interface SlicerPreferences {
  printer: string
  process: string
  filaments: SlicerFilament[]
  colorMap: Record<string, number>
}

export interface PrintPreferences {
  setup: PrintSetup
  openAfterSave: boolean
  profileApp: SlicerApp | ''
}

export interface RecentProject {
  dir: string
  name: string
  modifiedAt: number
}

export interface SlicerObject {
  name: string
  part: string
  filament: number
  copies: number
}

export interface PrintProfile {
  app: SlicerApp
  printer: string
  process: string
  filaments: SlicerFilament[]
}

export interface PrintRequest {
  outputPath: string
  title: string
  objects: SlicerObject[]
  colorMap: Record<string, number>
  setup: PrintSetup
  plate: { x: number; y: number }
  profile?: PrintProfile
}

export interface PrintObjectDecision {
  name: string
  support: boolean
  supportReason: string
  brim: boolean
  brimWidth: number
  brimReason: string
}

export type ViewName = 'iso' | 'top' | 'front' | 'right' | 'back' | 'left' | 'bottom'

export type MenuCommand =
  | { type: 'newProject' }
  | { type: 'openProject' }
  | { type: 'openFile' }
  | { type: 'openRecent'; dir: string }
  | { type: 'clearRecent' }
  | { type: 'importModels' }
  | { type: 'save' }
  | { type: 'saveAs' }
  | { type: 'export'; format: 'stl' | '3mf' }
  | { type: 'print' }
  | { type: 'closeProject' }
  | { type: 'settings' }
  | { type: 'undo' }
  | { type: 'render' }
  | { type: 'view'; view: ViewName }
  | { type: 'uiMode'; mode: Settings['uiMode'] }

export interface ChatPin {
  id: number
  point: Vector3
  normal: Vector3
  note: string
}

export interface ChatAttachments {
  images: ChatImage[]
  pins: ChatPin[]
  files?: ChatFile[]
}

export interface ModelParameter {
  name: string
  kind: 'number' | 'boolean' | 'string'
  value: number | boolean | string
  start: number
  end: number
  line: number
}

export interface VectorArtwork {
  fileName: string
  library: string
  colors: { color: string; module: string }[]
  width: number
  height: number
  warnings: string[]
  traced?: boolean
}

export interface ChatImage {
  name: string
  dataUrl: string
  thumbnail: string
  artwork?: VectorArtwork
  outline?: string
}

export interface OutlineProgress {
  phase: 'download' | 'trace'
  percent: number
}

export interface OutlineResult {
  artwork: VectorArtwork
  preview: string
  pieces: number
}

export interface RenderedObject {
  index: number
  label: string
  parts: ColorPart[]
}

export interface ChatFile {
  name: string
  size: number
  path?: string
  data?: Uint8Array
}
