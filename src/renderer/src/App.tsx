import { useCallback, useEffect, useRef, useState } from 'react'
import {
  appendStatement,
  aroundPoint,
  bakeOperations,
  duplicateStatement,
  findParameters,
  findParts,
  formatNumber,
  isolateStatement,
  moveStatement,
  paintStatement,
  prefixStatement,
  removeStatement,
  replaceColorLiteral,
  rotateStatement,
  scaleStatement,
  sceneObjects
} from '@shared/scad'
import { plateFitProblem } from '@shared/printers'
import { printFixRequest } from '@shared/printability'
import { parseReply, withExtraImage } from '@shared/chat'
import type { OpenscadStatus } from '@shared/openscad'
import { OpenscadNotice } from './components/OpenscadNotice'
import { PaintRule, PaintedTriangle, paintColors } from '@shared/paint'
import type { ChatAttachments, ChatMessage, ColorPart, RenderedObject, Vector3, HistoryEntry, MenuCommand, MeshStats, Operation, PlateSize, PrintCheck, PrintIssue, ProjectState, RenderMessage, Settings, ViewName } from '@shared/types'
import { useAiActivity } from './components/AiActivity'
import { ChatPanel } from './components/ChatPanel'
import { CodeEditor } from './components/CodeEditor'
import { HistoryPanel } from './components/HistoryPanel'
import { OpsPanel } from './components/OpsPanel'
import { ParamsPanel } from './components/ParamsPanel'
import { prepareImage } from './lib/images'
import { SettingsDialog } from './components/SettingsDialog'
import { PrintDialog } from './components/PrintDialog'
import { ProjectPanel } from './components/ProjectPanel'
import { PrintCheckBadge } from './components/PrintCheck'
import { PartAction, Viewer } from './components/Viewer'
import { ShapeKind } from './lib/shapes'
import { Welcome } from './components/Welcome'
import type { ModelViewer, ViewerMode } from './lib/viewer'
import { useFileDrop } from './lib/fileDrop'
import { convertSvg } from './lib/svgArtwork'

type LeftTab = 'project' | 'params' | 'code' | 'ops' | 'history'

const EMPTY_ATTACHMENTS: ChatAttachments = { images: [], pins: [] }
const VIEW_HOLD_MS = 5000

const STALE_PREVIEW_LABEL = 'Showing the last version that worked'
const STALE_EXPORT_REASON = 'Fix the model first; the picture shows an older version.'

interface Toast {
  id: number
  text: string
  kind: 'info' | 'error'
}

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [project, setProject] = useState<ProjectState | null>(null)
  const [code, setCode] = useState('')
  const [savedCode, setSavedCode] = useState('')
  const [ops, setOps] = useState<Operation[]>([])
  const [part, setPart] = useState('')
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [model, setModel] = useState<ColorPart[] | null>(null)
  const [stats, setStats] = useState<MeshStats | null>(null)
  const [check, setCheck] = useState<PrintCheck | null>(null)
  const [errors, setErrors] = useState<RenderMessage[]>([])
  const [warnings, setWarnings] = useState<RenderMessage[]>([])
  const [renderInfo, setRenderInfo] = useState('')
  const [rendering, setRendering] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<LeftTab>('project')
  const [selectedOpId, setSelectedOpId] = useState<string | null>(null)
  const [attachments, setAttachments] = useState<ChatAttachments>(EMPTY_ATTACHMENTS)
  const [showSettings, setShowSettings] = useState(false)
  const [printOpen, setPrintOpen] = useState(false)
  const [exportMenu, setExportMenu] = useState(false)
  const [plate, setPlate] = useState<PlateSize | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [moveMode, setMoveMode] = useState(false)
  const [objects, setObjects] = useState<RenderedObject[] | null>(null)
  const [objectsError, setObjectsError] = useState<string | null>(null)
  const [paint, setPaint] = useState<PaintedTriangle[]>([])
  const [paintRules, setPaintRules] = useState<PaintRule[]>([])
  const [openscad, setOpenscad] = useState<OpenscadStatus | null>(null)
  const [aiProblem, setAiProblem] = useState<string | null>(null)
  const [renderFailed, setRenderFailed] = useState(false)
  const projectOpen = useRef(false)
  projectOpen.current = project !== null
  const objectsToken = useRef(0)
  const movedCode = useRef<string | null>(null)
  const activity = useAiActivity(messages, busy)
  const viewer = useRef<ModelViewer | null>(null)
  const requestedView = useRef<ViewName | null>(null)
  const requestedPart = useRef<string | null>(null)
  const renderToken = useRef(0)
  const latest = useRef({ code, ops, part, plate })
  latest.current = { code, ops, part, plate }

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((current) => [...current, { id, text, kind }])
    setTimeout(() => setToasts((current) => current.filter((item) => item.id !== id)), kind === 'error' ? 8000 : 4000)
  }, [])

  useEffect(() => {
    window.studio.settings.get().then(setSettings)
    window.studio.project.startup().then((opened) => opened && openProject(opened))
  }, [])

  const updateSettings = useCallback(async (update: Partial<Settings>) => {
    setSettings(await window.studio.settings.set(update))
  }, [])

  const render = useCallback(async () => {
    if (!project) return
    const token = ++renderToken.current
    setRendering(true)
    const { code: currentCode, ops: currentOps, part: currentPart } = latest.current
    const result = await window.studio.render({ code: currentCode, ops: currentOps, part: currentPart })
    if (token !== renderToken.current) return
    setRendering(false)
    if (result.missingOpenscad) {
      setErrors([])
      setWarnings([])
      setRenderInfo('')
      return
    }
    setErrors(result.errors)
    setWarnings(result.warnings)
    if (result.ok && result.stl) {
      setPaintRules(await window.studio.project.paintRules())
      setModel(result.parts ?? [{ color: '', stl: result.stl }])
      setStats(result.stats ?? null)
      setCheck(result.check ?? null)
      setRenderFailed(false)
      setRenderInfo(`Rendered in ${(result.durationMs / 1000).toFixed(1)} s`)
    } else if (result.ok || result.errors.every((error) => /model is empty|nothing is drawn/i.test(error.text))) {
      setModel(null)
      setStats(null)
      setCheck(null)
      setErrors([])
      setRenderFailed(false)
      setRenderInfo('')
    } else {
      const cancelled = result.errors[0]?.text === 'Render cancelled'
      if (!cancelled) setRenderFailed(true)
      setRenderInfo(cancelled ? '' : 'Render failed')
    }
  }, [project])

  const renderLatest = useRef(render)
  renderLatest.current = render

  useEffect(() => {
    window.studio.openscad.status().then(setOpenscad)
    return window.studio.openscad.onStatus(setOpenscad)
  }, [])

  const openscadPath = openscad?.state === 'ready' ? openscad.path : null

  useEffect(() => {
    if (!openscadPath) return
    window.studio.settings.get().then(setSettings)
    renderLatest.current()
  }, [openscadPath])

  useEffect(() => window.studio.project.onLiveCodeRequest((id) => window.studio.project.liveCode(id, projectOpen.current ? latest.current.code : null)), [])

  useEffect(() => {
    if (project) return
    window.studio.ai
      .readiness()
      .then((readiness) => setAiProblem(readiness.ready ? null : readiness.problem))
      .catch(() => setAiProblem(null))
  }, [settings, project])

  const openProject = useCallback(
    async (opened: ProjectState | null) => {
      if (!opened) return
      setProject(opened)
      setCode(opened.code)
      setSavedCode(opened.code)
      setOps(opened.ops)
      setPart(opened.part)
      setPlate(opened.plate)
      setPaint(opened.paint ?? [])
      setPaintRules(await window.studio.project.paintRules())
      setHistory(opened.history)
      setSelectedOpId(null)
      setAttachments(EMPTY_ATTACHMENTS)
      setModel(null)
      setStats(null)
      setCheck(null)
      setErrors([])
      setWarnings([])
      setRenderFailed(false)
      setMessages(await window.studio.ai.messages())
      setSettings(await window.studio.settings.get())
    },
    []
  )

  const parts = findParts(code).parts

  useEffect(() => {
    const wanted = requestedPart.current
    if (busy || !wanted) return
    const match = parts.find((name) => name.toLowerCase() === wanted.toLowerCase())
    if (!match) return
    requestedPart.current = null
    setPart(match)
  }, [busy, parts])

  useEffect(() => {
    if (!busy && requestedView.current) viewer.current?.setView(requestedView.current)
  }, [model, busy])

  useEffect(() => {
    if (!project) {
      setObjects(null)
      return
    }
    const keepCurrent = movedCode.current === code
    movedCode.current = null
    if (!keepCurrent) setObjects(null)
    setObjectsError(null)
    const token = ++objectsToken.current
    const timer = setTimeout(async () => {
      try {
        const found = await window.studio.renderObjects({ code, ops, part })
        if (token !== objectsToken.current) return
        setObjects(found)
        if (!found.length && sceneObjects(code).length) setObjectsError('Nothing to select: fix the model so it renders first.')
      } catch (error) {
        if (token === objectsToken.current) setObjectsError((error as Error).message)
      }
    }, keepCurrent ? 300 : moveMode ? 0 : 1200)
    return () => clearTimeout(timer)
  }, [project, moveMode, code, ops, part, openscadPath])

  const editObjects = (nextCode: string, label: string, keepObjects: boolean): void => {
    if (nextCode === latest.current.code) return
    movedCode.current = keepObjects ? nextCode : null
    setCode(nextCode)
    save(label, nextCode)
  }

  const runPartAction = async (action: PartAction): Promise<void> => {
    const current = latest.current.code
    const instance = viewer.current
    if (action.type === 'paint') {
      editObjects(paintStatement(current, action.index, action.color), action.color ? `Coloured ${objectLabel(action.index)}` : `Removed colour from ${objectLabel(action.index)}`, false)
      return
    }
    if (action.type === 'recolor') {
      const { code: recoloured, count } = replaceColorLiteral(current, action.from, action.to)
      if (!count) {
        toast('That colour is calculated inside the code, so it cannot be swapped directly. Use "Colour of this part" or ask the AI.', 'error')
        return
      }
      editObjects(recoloured, `Changed ${action.from} to ${action.to}`, false)
      return
    }
    if (action.type === 'addShape') {
      editObjects(appendStatement(current, shapeCode(action.shape, action.at)), `Added a ${action.shape}`, false)
      return
    }
    if (action.type === 'export') {
      const isolated = isolateStatement(current, action.index)
      if (!isolated) return
      try {
        const path = await window.studio.exportMesh({ code: isolated, ops, part, format: 'stl' })
        if (path) toast(`Saved ${path}`)
      } catch (error) {
        toast((error as Error).message, 'error')
      }
      return
    }
    const bounds = instance?.objectBounds(action.index)
    if (!bounds) return
    const center: Vector3 = [bounds.min.x + bounds.max.x, bounds.min.y + bounds.max.y, bounds.min.z + bounds.max.z].map((value) => Math.round(value * 500) / 1000) as Vector3
    const label = objectLabel(action.index)
    if (action.type === 'drop') {
      if (Math.abs(bounds.min.z) < 0.001) return
      editObjects(moveStatement(current, action.index, [0, 0, -Math.round(bounds.min.z * 1000) / 1000]), `Dropped ${label} onto the plate`, false)
    }
    if (action.type === 'rotate') {
      const axis: Vector3 = [0, 0, 0]
      axis['xyz'.indexOf(action.axis)] = 1
      const lowest = instance?.lowestAfterRotation(action.index, action.axis, action.degrees) ?? bounds.min.z
      const lift = Math.round((bounds.min.z - lowest) * 1000) / 1000
      editObjects(rotateStatement(current, action.index, axis, action.degrees, center, [0, 0, lift]), `Rotated ${label}`, true)
    }
    if (action.type === 'mirror') {
      const normal = [0, 0, 0]
      normal['xyz'.indexOf(action.axis)] = 1
      editObjects(prefixStatement(current, action.index, aroundPoint(center, `mirror([${normal.join(', ')}])`)), `Mirrored ${label}`, false)
    }
  }

  const objectLabel = (index: number): string => objects?.find((object) => object.index === index)?.label ?? partLabelsLabel(code, index)

  useEffect(() => {
    const drawable = sceneObjects(code).length > 0 || ops.some((operation) => operation.enabled && operation.kind === 'addBox')
    if (drawable) return
    setModel(null)
    setStats(null)
    setCheck(null)
    setErrors([])
    setWarnings([])
    setRenderFailed(false)
    setRenderInfo('')
    setObjectsError(null)
  }, [code, ops])

  useEffect(() => {
    if (!project || !settings?.autoRender) return
    const timer = setTimeout(render, 600)
    return () => clearTimeout(timer)
  }, [code, ops, part, project, settings?.autoRender, render])

  useEffect(() => {
    if (!project) return
    const timer = setTimeout(() => window.studio.project.saveMeta({ ops, part, plate }), 400)
    return () => clearTimeout(timer)
  }, [ops, part, plate, project])

  useEffect(() => {
    return window.studio.project.onCodeChanged((nextCode) => {
      setCode(nextCode)
      setSavedCode(nextCode)
      window.studio.project.history().then(setHistory).catch(() => undefined)
    })
  }, [])

  useEffect(() => {
    return window.studio.ai.onEvent((event) => {
      if (event.type === 'message') {
        setMessages((current) => [...current, event.message])
        if (event.message.role === 'assistant') {
          const reply = parseReply(event.message.text)
          if (reply.view) {
            requestedView.current = reply.view
            viewer.current?.setView(reply.view)
          }
          if (reply.part) requestedPart.current = reply.part
        }
      }
      if (event.type === 'busy') {
        setBusy(event.busy)
        if (event.busy) requestedView.current = null
        else {
          const view = requestedView.current
          if (view) {
            viewer.current?.setView(view)
            setTimeout(() => {
              if (requestedView.current === view) requestedView.current = null
            }, VIEW_HOLD_MS)
          }
          window.studio.project.history().then(setHistory).catch(() => undefined)
          window.studio.project.paintRules().then(setPaintRules).catch(() => undefined)
        }
      }
    })
  }, [])

  useEffect(() => {
    return window.studio.capture.onRequest(async (request) => {
      const instance = viewer.current
      if (!instance) {
        window.studio.capture.respond(request.id, null)
        return
      }
      const rules = await window.studio.project.paintRules()
      setPaintRules(rules)
      instance.setPaintRules(rules)
      if (request.parts) {
        setRenderFailed(false)
        setModel(request.parts)
        instance.showModel(request.parts, true)
      }
      requestAnimationFrame(() => window.studio.capture.respond(request.id, instance.capture(request.view)))
    })
  }, [])

  const save = useCallback(
    async (label?: string, nextCode?: string, nextOps?: Operation[]) => {
      if (!project) return
      const codeToSave = nextCode ?? latest.current.code
      const entries = await window.studio.project.save({
        code: codeToSave,
        ops: nextOps ?? latest.current.ops,
        part: latest.current.part,
        plate: latest.current.plate,
        label
      })
      setSavedCode(codeToSave)
      setHistory(entries)
    },
    [project]
  )

  const bake = async (): Promise<void> => {
    const baked = bakeOperations(code, ops)
    setCode(baked)
    setOps([])
    await save('Baked operations into code', baked, [])
    toast('Operations written into the code')
  }

  const restore = async (id: string): Promise<void> => {
    const result = await window.studio.project.restore(id)
    setCode(result.code)
    setSavedCode(result.code)
    setHistory(result.history)
    toast('Earlier version restored')
  }

  const stalePreview = renderFailed && model !== null

  const refuseStaleExport = (): boolean => {
    if (stalePreview) toast(STALE_EXPORT_REASON, 'error')
    return stalePreview
  }

  const exportMesh = async (format: 'stl' | '3mf'): Promise<void> => {
    setExportMenu(false)
    if (refuseStaleExport()) return
    try {
      const path = await window.studio.exportMesh({ code, ops, part, format })
      if (path) toast(`Exported ${path}`)
    } catch (error) {
      toast((error as Error).message, 'error')
    }
  }

  const loadFiles = async (load: (currentCode: string | null) => Promise<ProjectState | null>): Promise<void> => {
    try {
      const imported = await load(project ? latest.current.code : null)
      if (!imported) return
      if (project && imported.dir === project.dir) {
        setCode(imported.code)
        setSavedCode(imported.code)
        setHistory(imported.history)
        setProject(imported)
        setPaint(imported.paint ?? [])
        toast('Model added')
      } else {
        await openProject(imported)
      }
    } catch (error) {
      toast((error as Error).message, 'error')
    }
  }

  const importModels = (): Promise<void> => loadFiles((currentCode) => window.studio.project.importModels(currentCode))
  const openFile = (): Promise<void> => loadFiles((currentCode) => window.studio.project.openFile(currentCode))
  const openFiles = (paths: string[]): Promise<void> => loadFiles((currentCode) => window.studio.project.openFiles({ paths, currentCode }))

  const openFilesRef = useRef(openFiles)
  openFilesRef.current = openFiles

  useEffect(() => window.studio.project.onOpenRequest((paths) => openFilesRef.current(paths)), [])

  useEffect(
    () =>
      window.studio.project.onConvertSvg((request) => {
        try {
          window.studio.project.convertedSvg({ id: request.id, artwork: convertSvg(request.text, request.fileName) })
        } catch (error) {
          window.studio.project.convertedSvg({ id: request.id, error: (error as Error).message })
        }
      }),
    []
  )

  const sendChat = async (prompt: string, extra?: ChatAttachments, keepComposer = false): Promise<void> => {
    if (busy) {
      toast('The AI is still working on the last request. Wait for it or press Stop.')
      return
    }
    const payload = extra ?? attachments
    try {
      await window.studio.ai.send({ prompt, ops, part, code, attachments: payload })
      setSavedCode(code)
      if (!keepComposer) setAttachments(EMPTY_ATTACHMENTS)
    } catch (error) {
      toast((error as Error).message, 'error')
    }
  }

  const annotatedView = async (): Promise<ChatAttachments['images'][number] | null> => {
    const instance = viewer.current
    if (!instance) return null
    return prepareImage('Annotated view from the user (numbered pins and red marks show what they mean)', instance.snapshot())
  }

  const askAi = (request: string): Promise<void> => sendChat(request)

  const fixPrintIssues = (issues: PrintIssue[]): Promise<void> => askAi(printFixRequest(issues))

  const showSpot = (at: Vector3): void => viewer.current?.markSpot(at)

  const quickAction = async (prompt: string): Promise<void> => {
    const view = await annotatedView()
    await sendChat(prompt, withExtraImage(attachments, view))
  }

  const undo = async (): Promise<void> => {
    if (busy) return
    if (code !== savedCode) {
      setCode(savedCode)
      toast('Undone: back to the last saved version')
      return
    }
    const result = await window.studio.project.undo()
    if (!result) {
      toast('Nothing to undo')
      return
    }
    setCode(result.code)
    setSavedCode(result.code)
    setHistory(result.history)
    toast(`Undone: back to "${result.label}"`)
  }

  const undoShortcut = useRef(undo)
  undoShortcut.current = undo

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z') return
      const target = event.target as HTMLElement | null
      if (target && (target.closest('input, textarea, select, [contenteditable="true"], .cm-editor'))) return
      event.preventDefault()
      undoShortcut.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const startFromPrompt = async (name: string, prompt: string, startAttachments: ChatAttachments): Promise<void> => {
    try {
      const opened = await window.studio.project.quickCreate(name)
      await openProject(opened)
      await window.studio.ai.send({ prompt, ops: [], part: '', code: opened.code, attachments: startAttachments })
    } catch (error) {
      toast((error as Error).message, 'error')
    }
  }

  const startFromTemplate = async (name: string, templateCode: string): Promise<void> => {
    try {
      await openProject(await window.studio.project.createFromTemplate({ name, code: templateCode }))
    } catch (error) {
      toast((error as Error).message, 'error')
    }
  }

  const canLeaveProject = (): Promise<boolean> => (project ? window.studio.project.canLeave(latest.current.code) : Promise.resolve(true))

  const showWelcome = useCallback(async () => {
    setProject(null)
    setModel(null)
    setSettings(await window.studio.settings.get())
  }, [])

  const closeProject = async (): Promise<void> => {
    await window.studio.project.close()
    await showWelcome()
  }

  useEffect(
    () =>
      window.studio.project.onReplaced((state) => {
        if (!state) {
          showWelcome()
          return
        }
        if (!projectOpen.current || state.code !== latest.current.code) {
          openProject(state)
          return
        }
        setProject(state)
        setHistory(state.history)
      }),
    [showWelcome, openProject]
  )

  const saveAs = async (): Promise<void> => {
    if (!project) return
    if (busy) {
      toast('Wait for the AI to finish before saving the project somewhere.')
      return
    }
    try {
      await save()
      const saved = await window.studio.project.saveAs()
      if (!saved) return
      setProject(saved)
      setHistory(saved.history)
      toast(`Saved to ${saved.dir}`)
    } catch (error) {
      toast((error as Error).message, 'error')
    }
  }

  const saveExplicit = (): Promise<void> => (project?.draft ? saveAs() : save())

  const guardedOpen = async (load: () => Promise<ProjectState | null>): Promise<void> => {
    if (!(await canLeaveProject())) return
    try {
      await openProject(await load())
    } catch (error) {
      toast((error as Error).message, 'error')
    }
  }

  const runMenuCommand = (command: MenuCommand): void => {
    if (command.type === 'newProject') guardedOpen(() => window.studio.project.create())
    if (command.type === 'openProject') guardedOpen(() => window.studio.project.open())
    if (command.type === 'openFile') openFile()
    if (command.type === 'openRecent') guardedOpen(() => window.studio.project.openPath(command.dir))
    if (command.type === 'clearRecent') updateSettings({ recentProjects: [] })
    if (command.type === 'importModels') importModels()
    if (command.type === 'settings') setShowSettings(true)
    if (command.type === 'uiMode') updateSettings({ uiMode: command.mode })
    if (!project) return
    if (command.type === 'save') saveExplicit()
    if (command.type === 'saveAs') saveAs()
    if (command.type === 'export') exportMesh(command.format)
    if (command.type === 'print' && !refuseStaleExport()) setPrintOpen(true)
    if (command.type === 'closeProject') {
      canLeaveProject().then((leave) => {
        if (leave) closeProject()
      })
    }
    if (command.type === 'undo') undo()
    if (command.type === 'render') render()
    if (command.type === 'view') viewer.current?.setView(command.view)
  }

  const menuCommand = useRef(runMenuCommand)
  menuCommand.current = runMenuCommand

  useEffect(() => window.studio.menu.onCommand((command) => menuCommand.current(command)), [])

  const dropActive = useFileDrop((paths) => openFilesRef.current(paths), (text) => toast(text))

  const dropOverlay = dropActive && (
    <div className="drop-overlay">
      <div>
        <strong>Drop to open</strong>
        <span>STL, 3MF, SVG, OpenSCAD or photo file, or a project folder</span>
      </div>
    </div>
  )

  if (!settings) return <div className="loading">Loading...</div>

  const downloadOpenscad = (): Promise<string | null> => window.studio.openscad.download().catch((error: Error) => error.message)

  const settingsDialog = showSettings && (
    <SettingsDialog settings={settings} openscad={openscad} onDownloadOpenscad={downloadOpenscad} onSave={updateSettings} onClose={() => setShowSettings(false)} />
  )

  if (!project) {
    return (
      <>
        {dropOverlay}
        <Welcome
          recent={settings.recentProjects}
          onStart={startFromPrompt}
          onStartFromTemplate={startFromTemplate}
          onCreateEmpty={async () => openProject(await window.studio.project.create())}
          onOpen={async () => openProject(await window.studio.project.open())}
          onImport={importModels}
          onOpenRecent={async (dir) => {
            try {
              await openProject(await window.studio.project.openPath(dir))
            } catch (error) {
              toast((error as Error).message, 'error')
            }
          }}
          onSettings={() => setShowSettings(true)}
          aiProblem={aiProblem}
          settings={settings}
          onChangeSettings={updateSettings}
        />
        {settingsDialog}
        <OpenscadNotice status={openscad} onRetry={downloadOpenscad} />
        <Toasts toasts={toasts} />
      </>
    )
  }

  const dirty = code !== savedCode
  const simple = settings.uiMode === 'simple'
  const hasParameters = findParameters(code).some((parameter) => parameter.name !== 'part')
  const showLeft = true
  const defaultPlate: PlateSize = { x: settings.bedX, y: settings.bedY, z: settings.bedZ, printer: settings.printerName }
  const effectivePlate = plate ?? defaultPlate
  const bed: [number, number, number] = [effectivePlate.x, effectivePlate.y, effectivePlate.z]
  const fitProblem = stats ? plateFitProblem(stats.size, bed) : null
  const modelColors = [...new Set([...(model ?? []).map((item) => item.color), ...paintColors(paint), ...paintRules.map((rule) => rule.color)].filter(Boolean))]

  const changePaint = (next: PaintedTriangle[]): void => {
    setPaint(next)
    window.studio.project.savePaint(next).catch((error: Error) => toast(error.message, 'error'))
  }

  const openPrintDialog = (): void => {
    setExportMenu(false)
    if (!refuseStaleExport()) setPrintOpen(true)
  }

  const exportMenuElement = simple ? (
    <button className="primary" disabled={stalePreview} title={stalePreview ? STALE_EXPORT_REASON : undefined} onClick={openPrintDialog}>
      Save for printing
    </button>
  ) : (
    <div className="menu">
      <button onClick={() => setExportMenu(!exportMenu)}>Export ▾</button>
      {exportMenu && (
        <div className="menu-items" onMouseLeave={() => setExportMenu(false)}>
          {stalePreview && <div className="stale-preview-reason">{STALE_EXPORT_REASON}</div>}
          <button disabled={stalePreview} onClick={openPrintDialog}>
            Save for printing...
          </button>
          <button disabled={stalePreview} onClick={() => exportMesh('stl')}>
            STL (shape only)
          </button>
          <button disabled={stalePreview} onClick={() => exportMesh('3mf')}>
            3MF (shape and colours only)
          </button>
        </div>
      )}
    </div>
  )

  const projectPanel = (
    <ProjectPanel
      plate={effectivePlate}
      isDefault={effectivePlate.x === defaultPlate.x && effectivePlate.y === defaultPlate.y && effectivePlate.z === defaultPlate.z}
      onPlateChange={setPlate}
      onMakeDefault={() => updateSettings({ bedX: effectivePlate.x, bedY: effectivePlate.y, bedZ: effectivePlate.z, printerName: effectivePlate.printer })}
      stats={stats}
      check={check}
      onFixPrintIssues={fixPrintIssues}
      onAskAi={askAi}
      onShowSpot={showSpot}
      rendering={rendering}
      fitProblem={fitProblem}
      colors={modelColors}
      onRecolor={(from, to) => runPartAction({ type: 'recolor', from, to })}
    />
  )

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">3D Studio</div>
        <div
          className="project-name"
          title={project.draft ? 'This is a draft. It is not saved anywhere yet. Click to save it.' : project.dir}
          onClick={() => (project.draft ? saveAs() : window.studio.project.reveal())}
        >
          {project.name}
          {project.draft ? <span className="draft-badge">Draft</span> : dirty && !simple ? ' •' : ''}
        </div>
        <button onClick={async () => (await canLeaveProject()) && closeProject()}>{simple ? 'Home' : 'Projects'}</button>
        <button onClick={undo} disabled={busy} title="Go back to how it was before the last change (Ctrl+Z)">
          ↶ Undo
        </button>
        <button onClick={importModels}>{simple ? 'Add a file' : 'Import STL/3MF'}</button>
        {project.draft ? (
          <button onClick={saveAs}>Save project...</button>
        ) : (
          !simple && (
            <button onClick={() => save()} disabled={!dirty}>
              Save
            </button>
          )
        )}
        <span className="spacer" />
        {parts.length > 1 && (
          <label className="part-picker">
            {simple ? 'Show' : 'Part'}
            <select value={part} onChange={(event) => setPart(event.target.value)}>
              {parts.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!simple && (
          <button className="primary" onClick={render} disabled={rendering}>
            {rendering ? 'Rendering...' : 'Render (F5)'}
          </button>
        )}
        {exportMenuElement}
        <div className="mode-switch" title="Simple hides the technical tools">
          <button className={simple ? 'active' : ''} onClick={() => updateSettings({ uiMode: 'simple' })}>
            Simple
          </button>
          <button className={!simple ? 'active' : ''} onClick={() => updateSettings({ uiMode: 'expert' })}>
            Expert
          </button>
        </div>
        <button onClick={() => setShowSettings(true)}>Settings</button>
      </header>
      <main className={`workspace ${showLeft ? '' : 'no-left'} ${simple ? 'simple' : ''}`}>
        {showLeft && (
          <section className="left-pane">
            {simple ? (
              <>
                <div className="tab-body scroll simple-pane">
                  {hasParameters && (
                    <>
                      <div className="pane-title">Sizes</div>
                      <ParamsPanel code={code} onChange={setCode} />
                    </>
                  )}
                  <div className="pane-title">Project</div>
                  {projectPanel}
                </div>
              </>
            ) : (
              <>
                <div className="tabs">
                  <button className={tab === 'project' ? 'active' : ''} onClick={() => setTab('project')}>
                    Project
                  </button>
                  <button className={tab === 'params' ? 'active' : ''} onClick={() => setTab('params')}>
                    Parameters
                  </button>
                  <button className={tab === 'code' ? 'active' : ''} onClick={() => setTab('code')}>
                    Code
                  </button>
                  <button className={tab === 'ops' ? 'active' : ''} onClick={() => setTab('ops')}>
                    Operations{ops.length ? ` (${ops.length})` : ''}
                  </button>
                  <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>
                    History
                  </button>
                </div>
                <div className="tab-body" style={{ display: tab === 'code' ? 'flex' : 'none' }}>
                  <CodeEditor value={code} onChange={setCode} onSave={() => saveExplicit()} onRender={render} errors={errors} warnings={warnings} />
                </div>
                {tab === 'project' && <div className="tab-body scroll">{projectPanel}</div>}
                {tab === 'params' && (
                  <div className="tab-body scroll">
                    <ParamsPanel code={code} onChange={setCode} />
                  </div>
                )}
                {tab === 'ops' && (
                  <div className="tab-body scroll">
                    <OpsPanel
                      ops={ops}
                      stats={stats}
                      bed={[bed[0], bed[1]]}
                      selectedId={selectedOpId}
                      onSelect={setSelectedOpId}
                      onChange={setOps}
                      onBake={bake}
                    />
                  </div>
                )}
                {tab === 'history' && (
                  <div className="tab-body scroll">
                    <HistoryPanel history={history} onRestore={restore} />
                  </div>
                )}
                <div className={`render-log ${errors.length ? 'has-errors' : ''}`}>
                  {errors.map((error, index) => (
                    <div key={`e${index}`} className="error-text">
                      {error.line ? `Line ${error.line}: ` : ''}
                      {error.text}
                    </div>
                  ))}
                  {warnings.slice(0, 5).map((warning, index) => (
                    <div key={`w${index}`} className="warning-text">
                      {warning.line ? `Line ${warning.line}: ` : ''}
                      {warning.text}
                    </div>
                  ))}
                  {!errors.length && !warnings.length && <div className="muted">{renderInfo || 'Ctrl+S save · F5 or Ctrl+Enter render'}</div>}
                </div>
              </>
            )}
          </section>
        )}
        <section className="center-pane">
          <Viewer
            model={model}
            ops={ops}
            selectedOpId={!simple && tab === 'ops' ? selectedOpId : null}
            pins={attachments.pins}
            stats={simple ? null : stats}
            rendering={rendering}
            bed={bed}
            fitProblem={fitProblem}
            simple={simple}
            busy={busy}
            activity={activity}
            onViewer={(instance) => (viewer.current = instance)}
            onEditOperation={(operation) => setOps((current) => current.map((op) => (op.id === operation.id ? operation : op)))}
            onDeselect={() => setSelectedOpId(null)}
            objects={objects}
            objectsError={objectsError}
            onModeChange={(mode: ViewerMode) => setMoveMode(mode === 'move')}
            paint={paint}
            paintRules={paintRules}
            onPaintChange={changePaint}
            onObjectMove={(index, delta) => editObjects(moveStatement(latest.current.code, index, delta), `Moved ${objectLabel(index)}`, true)}
            onObjectRotate={(index, axis, degrees, center) => editObjects(rotateStatement(latest.current.code, index, axis, degrees, center), `Rotated ${objectLabel(index)}`, true)}
            onObjectScale={(index, factor, center) => editObjects(scaleStatement(latest.current.code, index, factor, center), `Scaled ${objectLabel(index)}`, true)}
            onObjectDelete={(index) => editObjects(removeStatement(latest.current.code, index), `Deleted ${objectLabel(index)}`, false)}
            onPartAction={runPartAction}
            onObjectDuplicate={(index, offset) => editObjects(duplicateStatement(latest.current.code, index, offset), `Duplicated ${objectLabel(index)}`, false)}
            onAddShape={(shape) => editObjects(appendStatement(latest.current.code, shapeCode(shape, [bed[0] / 2, bed[1] / 2, 0])), `Added a ${shape}`, false)}
            onPin={(hit) => {
              const id = attachments.pins.reduce((max, pin) => Math.max(max, pin.id), 0) + 1
              setAttachments((current) => ({ ...current, pins: [...current.pins, { id, point: hit.point, normal: hit.normal, note: '' }] }))
              return id
            }}
            onRemovePin={(id) => setAttachments((current) => ({ ...current, pins: current.pins.filter((pin) => pin.id !== id) }))}
            onQuickAction={quickAction}
            onDescribePin={() => (document.querySelector('.chat-input textarea') as HTMLTextAreaElement | null)?.focus()}
            onSnapshot={async (dataUrl, annotated) => {
              const image = await prepareImage(annotated ? 'Annotated view from the user (red marks and numbered pins show what they mean)' : 'View from the user', dataUrl)
              setAttachments((current) => ({ ...current, images: [...current.images, image] }))
              toast('View attached to the chat')
            }}
          />
          {stalePreview && (
            <div className="stale-preview" title={STALE_EXPORT_REASON}>
              {STALE_PREVIEW_LABEL}
            </div>
          )}
          {simple && model && check && !busy && !stalePreview && <PrintCheckBadge check={check} onFix={fixPrintIssues} onShow={showSpot} />}
          {simple && errors.length > 0 && !busy && code.trim() !== '' && (
            <div className="viewer-problem">
              The model has a problem: {errors[0].text}
              <button onClick={() => updateSettings({ uiMode: 'expert' })}>Edit the code</button>
              <button onClick={() => sendChat(`The model does not render. Please fix it. Errors: ${errors.map((error) => error.text).join('; ')}`)}>Ask AI to fix it</button>
            </div>
          )}
        </section>
        <section className="right-pane">
          <ChatPanel
            messages={messages}
            busy={busy}
            activity={activity}
            attachments={attachments}
            onAttachmentsChange={setAttachments}
            settings={settings}
            key={project.dir}
            onSend={(prompt, queued) => sendChat(prompt, queued, Boolean(queued))}
            onStop={() => window.studio.ai.stop()}
            onClear={async () => {
              await window.studio.ai.clear()
              setMessages([])
            }}
            onSettings={updateSettings}
            onOpenSettings={() => setShowSettings(true)}
          />
        </section>
      </main>
      {settingsDialog}
      <OpenscadNotice status={openscad} onRetry={downloadOpenscad} />
      {printOpen && (
        <PrintDialog
          projectName={project.name}
          parts={parts}
          currentPart={part}
          modelColors={modelColors}
          preferences={settings.printPreferences}
          slicerPreferences={settings.slicerPreferences ?? {}}
          onSavePreferences={(printPreferences) => updateSettings({ printPreferences })}
          onSaveSlicerPreferences={(app, preferences) => updateSettings({ slicerPreferences: { ...settings.slicerPreferences, [app]: preferences } })}
          onClose={() => setPrintOpen(false)}
          onAnalyse={(objects, setup) => window.studio.slicer.analyse({ objects, setup, code, ops })}
          onSaveStl={() => {
            setPrintOpen(false)
            exportMesh('stl')
          }}
          onSave={async ({ openAfterSave, ...choice }) => {
            const partNames = [...new Set(choice.objects.map((object) => object.part).filter(Boolean))]
            const fileName = [project.name, ...partNames].join(' - ')
            const outputPath = await window.studio.slicer.chooseOutput(fileName)
            if (!outputPath) throw new Error('Save cancelled')
            const summary = await window.studio.slicer.exportProject({
              request: { ...choice, outputPath, title: project.name, plate: { x: effectivePlate.x, y: effectivePlate.y } },
              code,
              ops
            })
            toast(summary)
            if (openAfterSave) window.studio.slicer.open(outputPath)
          }}
        />
      )}
      <Toasts toasts={toasts} />
      {dropOverlay}
    </div>
  )
}

function partLabelsLabel(source: string, index: number): string {
  return sceneObjects(source).find((object) => object.index === index)?.label ?? 'part'
}


function shapeCode(shape: ShapeKind, at: Vector3): string {
  const x = formatNumber(at[0])
  const y = formatNumber(at[1])
  switch (shape) {
    case 'box':
      return `translate([${x} - 10, ${y} - 10, 0]) cube([20, 20, 20]);`
    case 'cylinder':
      return `translate([${x}, ${y}, 0]) cylinder(d = 20, h = 20, $fn = 96);`
    case 'sphere':
      return `translate([${x}, ${y}, 10]) sphere(d = 20, $fn = 96);`
    case 'cone':
      return `translate([${x}, ${y}, 0]) cylinder(d1 = 20, d2 = 0, h = 20, $fn = 96);`
    case 'tube':
      return `translate([${x}, ${y}, 0]) difference() { cylinder(d = 20, h = 10, $fn = 96); translate([0, 0, -1]) cylinder(d = 14, h = 12, $fn = 96); }`
    case 'text':
      return `translate([${x}, ${y}, 0]) linear_extrude(3) text("Text", size = 10, halign = "center", valign = "center");`
  }
}

function Toasts({ toasts }: { toasts: Toast[] }) {
  return (
    <div className="toasts">
      {toasts.map((item) => (
        <div key={item.id} className={`toast ${item.kind}`}>
          {item.text}
        </div>
      ))}
    </div>
  )
}
