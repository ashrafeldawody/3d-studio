import type { AiReadiness } from '@shared/aiReadiness'
import type { OpenscadStatus } from '@shared/openscad'
import type { PaintRule, PaintedTriangle } from '@shared/paint'
import type { PrintSetup } from '@shared/printSetup'
import type {
  RenderedObject,
  CliAgent,
  VectorArtwork,
  ChatAttachments,
  ChatEvent,
  ChatMessage,
  ColorPart,
  HistoryEntry,
  MenuCommand,
  Operation,
  OpenRouterModel,
  OutlineProgress,
  OutlineResult,
  ProjectMeta,
  ProjectState,
  RenderResult,
  Settings,
  SlicerApp,
  PrintObjectDecision,
  PrintRequest,
  RecentProject,
  SlicerObject,
  SlicerPresetList,
  ViewName
} from '@shared/types'

export interface CaptureRequest {
  id: string
  view: ViewName
  parts?: ColorPart[]
}

export interface StudioApi {
  settings: {
    get(): Promise<Settings>
    set(update: Partial<Settings>): Promise<Settings>
  }
  project: {
    create(): Promise<ProjectState | null>
    open(): Promise<ProjectState | null>
    openPath(dir: string): Promise<ProjectState>
    recent(): Promise<RecentProject[]>
    startup(): Promise<ProjectState | null>
    quickCreate(name: string): Promise<ProjectState>
    createFromTemplate(payload: { name: string; code: string }): Promise<ProjectState>
    undo(): Promise<{ code: string; label: string; history: HistoryEntry[] } | null>
    importModels(currentCode: string | null): Promise<ProjectState | null>
    openFile(currentCode: string | null): Promise<ProjectState | null>
    openFiles(payload: { paths: string[]; currentCode: string | null }): Promise<ProjectState | null>
    pathForFile(file: File): string
    onOpenRequest(callback: (paths: string[]) => void): () => void
    onConvertSvg(callback: (request: { id: string; text: string; fileName: string }) => void): () => void
    convertedSvg(payload: { id: string; artwork?: VectorArtwork; error?: string }): void
    canLeave(currentCode: string | null): Promise<boolean>
    saveAs(): Promise<ProjectState | null>
    onReplaced(callback: (state: ProjectState | null) => void): () => void
    close(): Promise<void>
    save(payload: ProjectMeta & { code: string; label?: string }): Promise<HistoryEntry[]>
    saveMeta(payload: ProjectMeta): Promise<void>
    savePaint(paint: PaintedTriangle[]): Promise<void>
    paintRules(): Promise<PaintRule[]>
    history(): Promise<HistoryEntry[]>
    restore(id: string): Promise<{ code: string; history: HistoryEntry[] }>
    reveal(): Promise<void>
    onCodeChanged(callback: (code: string) => void): () => void
    onLiveCodeRequest(callback: (id: string) => void): () => void
    liveCode(id: string, code: string | null): void
  }
  openscad: {
    canDownload: boolean
    status(): Promise<OpenscadStatus>
    download(): Promise<string | null>
    onStatus(callback: (status: OpenscadStatus) => void): () => void
  }
  render(payload: { code: string; ops: Operation[]; part: string }): Promise<RenderResult>
  renderObjects(payload: { code: string; ops: Operation[]; part: string }): Promise<RenderedObject[]>
  exportMesh(payload: { code: string; ops: Operation[]; part: string; format: 'stl' | '3mf' }): Promise<string | null>
  slicer: {
    presets(app: SlicerApp): Promise<SlicerPresetList>
    chooseOutput(defaultName: string): Promise<string | null | undefined>
    exportProject(payload: { request: PrintRequest; code: string; ops: Operation[] }): Promise<string>
    analyse(payload: { objects: SlicerObject[]; setup: PrintSetup; code: string; ops: Operation[] }): Promise<PrintObjectDecision[]>
    open(path: string): Promise<string>
  }
  ai: {
    models(force?: boolean): Promise<OpenRouterModel[]>
    localModels(): Promise<{ url: string; models: string[] }>
    agentModels(agent: CliAgent): Promise<{ id: string; label: string }[]>
    messages(): Promise<ChatMessage[]>
    clear(): Promise<void>
    stop(): Promise<void>
    send(payload: { prompt: string; ops: Operation[]; part: string; code: string; attachments: ChatAttachments }): Promise<void>
    readiness(): Promise<AiReadiness>
    onEvent(callback: (event: ChatEvent) => void): () => void
  }
  menu: {
    onCommand(callback: (command: MenuCommand) => void): () => void
  }
  capture: {
    onRequest(callback: (request: CaptureRequest) => void): () => void
    respond(id: string, dataUrl: string | null): void
  }
  outline: {
    trace(payload: { dataUrl: string; fileName: string }): Promise<OutlineResult>
    onProgress(callback: (progress: OutlineProgress) => void): () => void
  }
}

declare global {
  interface Window {
    studio: StudioApi
  }
}
