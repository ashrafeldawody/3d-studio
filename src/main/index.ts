import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { basename, dirname, extname, join } from 'path'
import type { ChatAttachments, CliAgent, Operation, PrintRequest, PrintSetup, ProjectMeta, ProjectState, RenderResult, SlicerApp, SlicerObject, VectorArtwork, ViewName } from '@shared/types'
import { analyseMesh, readStl } from './mesh'
import type { PaintedTriangle } from '@shared/paint'
import { buildAppMenu } from './menu'
import { cancelObjectRenders, cancelRender, renderModel, renderObjects } from './openscad'
import { traceOutline } from './outline'
import { listSlicerPresets, profileConfig } from './orca'
import { decidePrint, savePlain3mf, savePrintProject } from './meshJobs'
import type { PrintObjectInput, PrintPaint } from './printProject'
import {
  appendImportedMeshes,
  codeForImportedMeshes,
  copyProject,
  createDraft,
  createProject,
  discardDraft,
  draftHasContent,
  historyCode,
  importArtwork,
  importMeshFile,
  isDraft,
  isProject,
  listHistory,
  loadProject,
  MODEL_FILE,
  moveProject,
  projectName,
  readCode,
  recentProjects,
  removeEmptyDrafts,
  saveMeta,
  readPaint,
  readPaintRules,
  savePaint,
  snapshot,
  stopWatching,
  undoTarget,
  uniqueProjectFolder,
  watchModel,
  writeCode
} from './project'
import { loadSettings, rememberProject, saveSettings } from './settings'
import { downloadOpenscadAgain, ensureOpenscad, watchOpenscad } from './openscadInstall'
import { programExists } from './programs'
import { aiReadiness } from '@shared/aiReadiness'
import { chatEventReachesProject } from '@shared/chat'
import { chatMessages, clearChat, sendChat, stopChat, stopChatIn } from './ai/session'
import { listOpenRouterModels } from './ai/openrouter'
import { listLocalModels } from './ai/local'
import { listAgentModels } from './ai/cliAgents'

let window: BrowserWindow | null = null
let currentDir: string | null = null
let closeApproved = false
const pendingCaptures = new Map<string, (dataUrl: string | null) => void>()

const draftsRoot = (): string => join(app.getPath('userData'), 'drafts')
const projectsHome = (): string => join(app.getPath('documents'), '3D Studio')
const exportFolder = (dir: string): string => (isDraft(dir) ? app.getPath('documents') : dir)
const sessionFile = (): string => join(app.getPath('userData'), 'session.json')

function markSession(dir: string | null): void {
  try {
    if (dir) writeFileSync(sessionFile(), JSON.stringify({ dir }))
    else rmSync(sessionFile(), { force: true })
  } catch {
    return
  }
}

function interruptedProject(): string | null {
  try {
    const { dir } = JSON.parse(readFileSync(sessionFile(), 'utf8')) as { dir?: string }
    if (!dir || !isProject(dir)) return null
    if (isDraft(dir) && !draftHasContent(dir)) return null
    return dir
  } catch {
    return null
  }
}

async function offerRecovery(dir: string): Promise<void> {
  if (!window) return
  const { response } = await dialog.showMessageBox(window, {
    type: 'question',
    buttons: ['Recover', 'Discard'],
    defaultId: 0,
    cancelId: 1,
    title: 'Recover project',
    message: `3D Studio did not close properly. Recover "${projectName(dir)}"?`,
    detail: isDraft(dir) ? 'This project was never saved. Discarding deletes it.' : 'It reopens where you left off.'
  })
  if (response === 0) {
    send('project:replaced', openProject(dir))
    return
  }
  markSession(null)
  if (isDraft(dir)) await discardDraft(dir)
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#15171a',
    title: '3D Studio',
    icon: join(__dirname, '../../resources/icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  refreshMenu()
  closeApproved = false
  window.on('close', (event) => {
    if (closeApproved || !currentDir) return
    event.preventDefault()
    liveCode()
      .then((code) => confirmLeave(code))
      .then((leave) => {
        if (!leave) return
        closeApproved = true
        window?.close()
      })
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return
    const dir = currentDir
    if (dir) releaseProject(dir)
    currentDir = null
    window?.webContents.once('did-finish-load', () => {
      if (dir && isProject(dir)) offerRecovery(dir)
    })
    window?.webContents.reload()
  })
  window.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') window?.webContents.toggleDevTools()
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else window.loadFile(join(__dirname, '../renderer/index.html'))
}

function refreshMenu(): void {
  if (window) buildAppMenu(window, currentDir)
}

const send = (channel: string, payload?: unknown): void => {
  window?.webContents.send(channel, payload)
}

const sendToProject = (dir: string, channel: string, payload?: unknown): void => {
  if (dir === currentDir) send(channel, payload)
}

const watchCurrent = (dir: string): void => watchModel(dir, (code) => sendToProject(dir, 'project:codeChanged', code))

const pendingCodeRequests = new Map<string, (code: string | null) => void>()
const LIVE_CODE_TIMEOUT_MS = 1500

function liveCode(): Promise<string | null> {
  if (!window) return Promise.resolve(null)
  const id = `${Date.now()}-${Math.random()}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingCodeRequests.delete(id)
      resolve(null)
    }, LIVE_CODE_TIMEOUT_MS)
    pendingCodeRequests.set(id, (code) => {
      clearTimeout(timer)
      resolve(code)
    })
    send('project:liveCodeRequest', id)
  })
}

function projectPaint(dir: string): PrintPaint | null {
  const manual = readPaint(dir)
  const rules = readPaintRules(dir)
  return manual.length || rules.length ? { manual, rules } : null
}

function openProject(dir: string): ProjectState {
  const state = loadProject(dir)
  if (currentDir && currentDir !== dir) stopChatIn(currentDir)
  currentDir = dir
  markSession(dir)
  if (!state.draft) rememberProject(dir)
  watchCurrent(dir)
  window?.setTitle(`${state.name} - 3D Studio`)
  refreshMenu()
  return state
}

function releaseProject(dir: string): void {
  stopChatIn(dir)
  stopWatching()
  cancelRender(dir)
  cancelObjectRenders(dir)
}

async function closeDraft(dir: string): Promise<void> {
  releaseProject(dir)
  currentDir = null
  markSession(null)
  window?.setTitle('3D Studio')
  refreshMenu()
  send('project:replaced', null)
  await discardDraft(dir)
}

async function saveProjectAs(): Promise<ProjectState | null> {
  const dir = requireProject()
  mkdirSync(projectsHome(), { recursive: true })
  const choice = await dialog.showSaveDialog(window!, {
    title: 'Save project',
    buttonLabel: 'Save',
    defaultPath: uniqueProjectFolder(projectsHome(), projectName(dir)),
    properties: ['createDirectory']
  })
  if (choice.canceled || !choice.filePath) return null
  const target = choice.filePath
  if (target === dir) return loadProject(dir)
  if (existsSync(target)) throw new Error(`"${basename(target)}" already exists. Choose a different name.`)
  releaseProject(dir)
  try {
    if (isDraft(dir)) await moveProject(dir, target)
    else copyProject(dir, target)
  } catch (error) {
    watchCurrent(dir)
    throw error
  }
  const state = openProject(target)
  send('project:replaced', state)
  return state
}

async function leaveDraft(dir: string, currentCode: string | null): Promise<boolean> {
  const code = currentCode ?? readCode(dir)
  if (!draftHasContent(dir, code)) {
    await closeDraft(dir)
    return true
  }
  const answer = await dialog.showMessageBox(window!, {
    type: 'question',
    buttons: ['Save project...', 'Discard draft', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    message: `Save "${projectName(dir)}" before leaving?`,
    detail: 'This draft has not been saved anywhere yet. Discarding it deletes it for good.'
  })
  if (answer.response === 2) return false
  if (answer.response === 1) {
    await closeDraft(dir)
    return true
  }
  if (currentCode !== null && currentCode !== readCode(dir)) writeCode(dir, currentCode)
  return (await saveProjectAs()) !== null
}

function requireProject(): string {
  if (!currentDir) throw new Error('Open or create a project first.')
  return currentDir
}

function captureView(view: ViewName, result?: RenderResult): Promise<string | null> {
  if (!window) return Promise.resolve(null)
  const id = `${Date.now()}-${Math.random()}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingCaptures.delete(id)
      resolve(null)
    }, 15000)
    pendingCaptures.set(id, (dataUrl) => {
      clearTimeout(timer)
      resolve(dataUrl)
    })
    send('capture:request', { id, view, parts: result?.parts })
  })
}


const MESH_EXTENSIONS = ['.stl', '.3mf']
const PHOTO_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']
const OPENABLE_EXTENSIONS = [...MESH_EXTENSIONS, '.svg', '.scad', ...PHOTO_EXTENSIONS]
const extensionOf = (file: string): string => extname(file).toLowerCase()
const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

type OpenIntent = 'ask' | 'add' | 'new'

async function chooseModelFiles(title: string): Promise<string[] | null> {
  const choice = await dialog.showOpenDialog(window!, {
    title,
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '3D models, artwork and photos (STL, 3MF, SVG, OpenSCAD, PNG, JPG)', extensions: ['stl', '3mf', 'svg', 'scad', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] },
      { name: 'All files', extensions: ['*'] }
    ]
  })
  return choice.canceled || !choice.filePaths.length ? null : choice.filePaths
}

function launchPaths(argv: string[]): string[] {
  return argv
    .slice(app.isPackaged ? 1 : 2)
    .filter((value) => !value.startsWith('-') && existsSync(value))
    .filter((value) => (isFolder(value) ? isProject(value) : OPENABLE_EXTENSIONS.includes(extensionOf(value))))
}

async function confirmLeave(currentCode: string | null): Promise<boolean> {
  if (!currentDir) return true
  if (isDraft(currentDir)) return leaveDraft(currentDir, currentCode)
  if (currentCode === null || currentCode === readCode(currentDir)) return true
  const answer = await dialog.showMessageBox(window!, {
    type: 'warning',
    buttons: ['Save and continue', 'Discard changes', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: `Save your changes to ${basename(currentDir)} first?`
  })
  if (answer.response === 2) return false
  if (answer.response === 0) {
    writeCode(currentDir, currentCode)
    snapshot(currentDir, 'Saved before opening another file', 'save')
  }
  return true
}

const fileTitle = (file: string): string => basename(file, extname(file))

function projectFromScad(file: string): ProjectState {
  const parent = dirname(file)
  if (basename(file).toLowerCase() === MODEL_FILE && isProject(parent)) return openProject(parent)
  return openProject(createDraft(draftsRoot(), fileTitle(file), readFileSync(file, 'utf8')))
}

const importLabel = (files: string[]): string => `Imported ${files.map((file) => basename(file)).join(', ')}`

const pendingConversions = new Map<string, (result: { artwork?: VectorArtwork; error?: string }) => void>()

function convertSvgFile(file: string): Promise<VectorArtwork> {
  if (!window) return Promise.reject(new Error('The window is not ready yet.'))
  const id = `${Date.now()}-${Math.random()}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingConversions.delete(id)
      reject(new Error(`Converting ${basename(file)} took too long.`))
    }, 60000)
    pendingConversions.set(id, (result) => {
      clearTimeout(timer)
      if (result.artwork) resolve(result.artwork)
      else reject(new Error(result.error ?? `Could not convert ${basename(file)}.`))
    })
    send('svg:convert', { id, text: readFileSync(file, 'utf8'), fileName: basename(file) })
  })
}

async function prepareFiles(files: string[], adding: boolean): Promise<(dir: string) => string> {
  const artworks = await Promise.all(files.filter((file) => extensionOf(file) === '.svg').map(convertSvgFile))
  for (const file of files.filter((file) => PHOTO_EXTENSIONS.includes(extensionOf(file)))) {
    const traced = await traceOutline(readFileSync(file), basename(file), (progress) => send('outline:progress', progress))
    artworks.push(traced.artwork)
  }
  const meshFiles = files.filter((file) => MESH_EXTENSIONS.includes(extensionOf(file)))
  return (dir) => {
    const meshes = meshFiles.flatMap((file) => importMeshFile(dir, file))
    const meshCode = !meshes.length ? '' : adding ? appendImportedMeshes('', meshes).trim() : codeForImportedMeshes(meshes)
    return [meshCode, ...artworks.map((artwork) => importArtwork(dir, artwork).code)].filter(Boolean).join('\n')
  }
}

async function projectFromFiles(files: string[]): Promise<ProjectState> {
  const build = await prepareFiles(files, false)
  const dir = createDraft(draftsRoot(), fileTitle(files[0]), '')
  try {
    writeCode(dir, build(dir))
  } catch (error) {
    await discardDraft(dir)
    throw error
  }
  snapshot(dir, importLabel(files), 'import')
  return openProject(dir)
}

async function addFilesToProject(dir: string, files: string[], currentCode: string | null): Promise<ProjectState> {
  const build = await prepareFiles(files, true)
  const existing = (currentCode ?? readCode(dir)).trimEnd()
  const added = build(dir)
  writeCode(dir, existing ? `${existing}\n\n${added}` : added)
  snapshot(dir, importLabel(files), 'import')
  return loadProject(dir)
}

async function openPaths(paths: string[], currentCode: string | null, intent: OpenIntent): Promise<ProjectState | null> {
  const folder = paths.find(isFolder)
  if (folder) {
    if (!isProject(folder)) throw new Error(`"${basename(folder)}" is not a 3D Studio project folder (it has no model.scad). Drop the model files themselves instead.`)
    if (folder === currentDir) return null
    return (await confirmLeave(currentCode)) ? openProject(folder) : null
  }
  const files = paths.filter((path) => OPENABLE_EXTENSIONS.includes(extensionOf(path)))
  if (!files.length) {
    const names = paths.map((path) => basename(path)).join(', ')
    throw new Error(`Can't open ${names}. 3D Studio opens STL, 3MF, SVG and OpenSCAD (.scad) files and project folders.`)
  }
  const scad = files.find((file) => extensionOf(file) === '.scad')
  if (scad) {
    if (currentDir && dirname(scad) === currentDir && basename(scad).toLowerCase() === MODEL_FILE) return null
    return (await confirmLeave(currentCode)) ? projectFromScad(scad) : null
  }
  if (!currentDir || intent === 'new') return projectFromFiles(files)
  if (intent === 'add') return addFilesToProject(currentDir, files, currentCode)
  const names = files.map((file) => basename(file)).join(', ')
  const answer = await dialog.showMessageBox(window!, {
    type: 'question',
    buttons: ['Open as a new project', `Add to "${basename(currentDir)}"`, 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    message: `Open ${names}`,
    detail: 'Open it on its own as a new project, or add it to the project that is open now.'
  })
  if (answer.response === 2) return null
  if (answer.response === 1) return addFilesToProject(currentDir, files, currentCode)
  return (await confirmLeave(currentCode)) ? projectFromFiles(files) : null
}

function registerIpc(): void {
  ipcMain.handle('settings:get', () => loadSettings())
  ipcMain.handle('settings:set', (_event, update) => {
    const saved = saveSettings(update)
    refreshMenu()
    send('openscad:status', ensureOpenscad())
    return saved
  })

  ipcMain.handle('project:new', () => openProject(createDraft(draftsRoot(), '')))

  ipcMain.handle('project:canLeave', (_event, currentCode: string | null) => confirmLeave(currentCode))

  ipcMain.handle('project:saveAs', () => saveProjectAs())

  ipcMain.handle('project:open', async () => {
    const choice = await dialog.showOpenDialog(window!, {
      title: 'Open a project folder',
      properties: ['openDirectory']
    })
    if (choice.canceled || !choice.filePaths[0]) return null
    const dir = choice.filePaths[0]
    if (!isProject(dir)) {
      const answer = await dialog.showMessageBox(window!, {
        type: 'question',
        buttons: ['Create project here', 'Cancel'],
        message: 'This folder has no model.scad. Create a new project in it?'
      })
      if (answer.response !== 0) return null
      createProject(dir)
    }
    return openProject(dir)
  })

  ipcMain.handle('project:recent', () => recentProjects(loadSettings().recentProjects))

  ipcMain.handle('project:openPath', (_event, dir: string) => {
    if (!isProject(dir)) throw new Error(`No project found at ${dir}`)
    return openProject(dir)
  })

  ipcMain.handle('project:import', async (_event, currentCode: string | null) => {
    const files = await chooseModelFiles('Import a model')
    return files ? openPaths(files, currentCode, 'add') : null
  })

  ipcMain.handle('project:openFile', async (_event, currentCode: string | null) => {
    const files = await chooseModelFiles('Open a file')
    return files ? openPaths(files, currentCode, 'ask') : null
  })

  ipcMain.handle('project:openFiles', (_event, payload: { paths: string[]; currentCode: string | null }) =>
    openPaths(payload.paths, payload.currentCode, 'ask')
  )

  ipcMain.handle('project:quickCreate', (_event, name: string) => openProject(createDraft(draftsRoot(), name, '')))

  ipcMain.handle('project:createFromTemplate', (_event, payload: { name: string; code: string }) =>
    openProject(createDraft(draftsRoot(), payload.name, payload.code))
  )

  ipcMain.handle('project:undo', () => {
    const dir = requireProject()
    const target = undoTarget(dir)
    if (!target) return null
    const code = historyCode(dir, target.id)
    writeCode(dir, code)
    return { code, label: target.label, history: snapshot(dir, `Undo to: ${target.label}`, 'restore') }
  })

  ipcMain.handle('project:startup', () => {
    const paths = launchPaths(process.argv)
    return paths.length ? openPaths(paths, null, 'new') : null
  })

  ipcMain.handle('project:close', () => {
    if (currentDir) releaseProject(currentDir)
    currentDir = null
    window?.setTitle('3D Studio')
    refreshMenu()
  })

  ipcMain.handle('project:save', (_event, payload: ProjectMeta & { code: string; label?: string }) => {
    const dir = requireProject()
    writeCode(dir, payload.code)
    saveMeta(dir, { ops: payload.ops, part: payload.part, plate: payload.plate })
    return snapshot(dir, payload.label ?? 'Saved', payload.label?.startsWith('Baked') ? 'bake' : 'save')
  })

  ipcMain.handle('project:saveMeta', (_event, payload: ProjectMeta) => {
    saveMeta(requireProject(), { ops: payload.ops, part: payload.part, plate: payload.plate })
  })

  ipcMain.handle('project:savePaint', (_event, paint: PaintedTriangle[]) => savePaint(requireProject(), paint))
  ipcMain.handle('project:paintRules', () => (currentDir ? readPaintRules(currentDir) : []))

  ipcMain.handle('project:history', () => listHistory(requireProject()))

  ipcMain.handle('project:restore', (_event, id: string) => {
    const dir = requireProject()
    const code = historyCode(dir, id)
    writeCode(dir, code)
    return { code, history: snapshot(dir, 'Restored an earlier version', 'restore') }
  })

  ipcMain.handle('project:reveal', () => {
    if (currentDir) shell.openPath(currentDir)
  })

  ipcMain.handle('render', async (_event, payload: { code: string; ops: Operation[]; part: string }) => {
    const result = await renderModel({ dir: requireProject(), ...payload })
    if (result.missingOpenscad) ensureOpenscad()
    return result
  })

  ipcMain.handle('openscad:status', () => ensureOpenscad())
  ipcMain.handle('openscad:download', () => downloadOpenscadAgain())
  ipcMain.handle('render:objects', (_event, payload: { code: string; ops: Operation[]; part: string }) =>
    renderObjects({ dir: requireProject(), ...payload })
  )

  ipcMain.handle('export:mesh', async (_event, payload: { code: string; ops: Operation[]; part: string; format: 'stl' | '3mf' }) => {
    const dir = requireProject()
    const name = `${projectName(dir)}${payload.part ? `-${payload.part}` : ''}`
    const choice = await dialog.showSaveDialog(window!, {
      title: `Export ${payload.format.toUpperCase()}`,
      defaultPath: join(exportFolder(dir), `${name}.${payload.format}`),
      filters: [{ name: payload.format.toUpperCase(), extensions: [payload.format] }]
    })
    if (choice.canceled || !choice.filePath) return null
    const result = await renderModel({ dir, code: payload.code, ops: payload.ops, part: payload.part, outputName: 'export-mesh.stl', channel: `${dir}:export` })
    if (!result.ok || !result.stl) throw new Error(result.errors.map((error) => error.text).join('\n') || 'Render failed')
    if (payload.format === 'stl') writeFileSync(choice.filePath, result.stl)
    else await savePlain3mf(result.parts ?? [{ color: '', stl: result.stl }], name, projectPaint(dir), choice.filePath)
    return choice.filePath
  })

  ipcMain.handle('slicer:presets', (_event, target: SlicerApp) => listSlicerPresets(target))

  ipcMain.handle('slicer:chooseOutput', async (_event, defaultName: string) => {
    const dir = requireProject()
    const choice = await dialog.showSaveDialog(window!, {
      title: 'Save slicer project',
      defaultPath: join(exportFolder(dir), `${defaultName}.3mf`),
      filters: [{ name: '3MF project', extensions: ['3mf'] }]
    })
    return choice.canceled ? null : choice.filePath
  })

  const printObjects = async (dir: string, objects: SlicerObject[], code: string, ops: Operation[], channel: string): Promise<PrintObjectInput[]> => {
    const rendered = new Map<string, PrintObjectInput['parts']>()
    const inputs: PrintObjectInput[] = []
    for (const object of objects) {
      let parts = rendered.get(object.part)
      if (!parts) {
        const result = await renderModel({ dir, code, ops, part: object.part, outputName: `${channel}-${rendered.size}.stl`, channel: `${dir}:${channel}` })
        if (!result.ok || !result.stl) throw new Error(`"${object.name}" did not render: ${result.errors.map((error) => error.text).join('; ')}`)
        parts = result.parts ?? [{ color: '', stl: result.stl }]
        rendered.set(object.part, parts)
      }
      inputs.push({ name: object.name, filament: object.filament, copies: object.copies, parts })
    }
    return inputs
  }

  ipcMain.handle('slicer:analyse', async (_event, payload: { objects: SlicerObject[]; setup: PrintSetup; code: string; ops: Operation[] }) => {
    const dir = requireProject()
    return decidePrint(await printObjects(dir, payload.objects, payload.code, payload.ops, 'analyse'), payload.setup)
  })

  ipcMain.handle('slicer:export', async (_event, payload: { request: PrintRequest; code: string; ops: Operation[] }) => {
    const dir = requireProject()
    const { request } = payload
    const chosen = request.profile ? profileConfig(request.profile) : null
    const objects = await printObjects(dir, request.objects, payload.code, payload.ops, 'export')
    const { summary } = await savePrintProject(
      {
        objects,
        setup: request.setup,
        colorMap: request.colorMap,
        title: request.title,
        bed: chosen?.bed ?? [0, 0, request.plate.x, request.plate.y],
        paint: projectPaint(dir),
        profile: chosen?.profile ?? null
      },
      request.outputPath
    )
    return `Saved ${request.outputPath}. ${summary}`
  })

  ipcMain.handle('slicer:open', (_event, path: string) => shell.openPath(path))

  ipcMain.handle('ai:models', (_event, force: boolean) => listOpenRouterModels(force))
  ipcMain.handle('ai:localModels', () => listLocalModels(loadSettings()))
  ipcMain.handle('ai:agentModels', (_event, agent: CliAgent) => listAgentModels(agent))
  ipcMain.handle('ai:messages', () => (currentDir ? chatMessages(currentDir) : []))
  ipcMain.handle('ai:clear', () => {
    if (currentDir) clearChat(currentDir)
  })
  ipcMain.handle('ai:stop', () => stopChat())
  ipcMain.handle('ai:send', (_event, payload: { prompt: string; ops: Operation[]; part: string; code: string; attachments?: ChatAttachments }) => {
    const dir = requireProject()
    if (payload.code !== readCode(dir)) {
      writeCode(dir, payload.code)
      snapshot(dir, 'Saved before AI change', 'save')
    }
    sendChat(
      {
        emit: (event) => {
          if (chatEventReachesProject(event, dir, currentDir)) send('ai:event', event)
        },
        codeChanged: (code) => sendToProject(dir, 'project:codeChanged', code),
        captureView: (view, result) => (dir === currentDir ? captureView(view, result) : Promise.resolve(null))
      },
      { dir, prompt: payload.prompt, ops: payload.ops, part: payload.part, attachments: payload.attachments ?? { images: [], pins: [] } }
    ).catch((error) => sendToProject(dir, 'ai:event', { type: 'message', message: { id: `${Date.now()}`, role: 'error', text: error.message, createdAt: Date.now() } }))
  })
  ipcMain.handle('ai:readiness', () => aiReadiness(loadSettings(), programExists))

  ipcMain.handle('outline:trace', (_event, payload: { dataUrl: string; fileName: string }) =>
    traceOutline(Buffer.from(payload.dataUrl.split(',')[1], 'base64'), payload.fileName, (progress) => send('outline:progress', progress))
  )

  ipcMain.on('svg:converted', (_event, payload: { id: string; artwork?: VectorArtwork; error?: string }) => {
    pendingConversions.get(payload.id)?.(payload)
    pendingConversions.delete(payload.id)
  })

  ipcMain.on('project:liveCode', (_event, payload: { id: string; code: string | null }) => {
    pendingCodeRequests.get(payload.id)?.(payload.code)
    pendingCodeRequests.delete(payload.id)
  })

  ipcMain.on('capture:response', (_event, payload: { id: string; dataUrl: string | null }) => {
    pendingCaptures.get(payload.id)?.(payload.dataUrl)
    pendingCaptures.delete(payload.id)
  })

  ipcMain.handle('mesh:stats', (_event, stl: Uint8Array) => analyseMesh(readStl(stl)))
}

if (!app.requestSingleInstanceLock()) app.quit()

app.on('second-instance', (_event, argv) => {
  if (!window) return
  if (window.isMinimized()) window.restore()
  window.focus()
  const paths = launchPaths(argv)
  if (paths.length) send('project:openRequest', paths)
})

app.whenReady().then(() => {
  const interrupted = interruptedProject()
  removeEmptyDrafts(draftsRoot())
  registerIpc()
  createWindow()
  watchOpenscad((status) => send('openscad:status', status))
  ensureOpenscad()
  if (interrupted) window?.webContents.once('did-finish-load', () => offerRecovery(interrupted))
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('will-quit', () => markSession(null))

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
