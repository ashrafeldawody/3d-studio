import { useEffect, useState } from 'react'
import type { ChatAttachments, RecentProject, Settings } from '@shared/types'
import { TEMPLATES } from '@shared/templates'
import type { DesignTemplate } from '@shared/templates'
import { AI_OPTIONAL_REMINDER } from '@shared/aiReadiness'
import { formatFileSize, readChatFiles } from '../lib/chatFiles'
import { AiPicker } from './AiPicker'

interface Props {
  recent: string[]
  onStart(name: string, prompt: string, attachments: ChatAttachments): void
  onStartFromTemplate(name: string, templateCode: string): Promise<void>
  onCreateEmpty(): void
  onOpen(): void
  onImport(): void
  onOpenRecent(dir: string): void
  onSettings(): void
  aiProblem: string | null
  settings: Settings
  onChangeSettings(update: Partial<Settings>): void
}

const IDEAS = [
  'A box with a sliding lid, 80 x 50 x 30 mm inside',
  'A wall hook that holds a 25 mm broom handle, with two screw holes',
  'A phone stand at 60 degrees for a phone 9 mm thick',
  'A replacement knob for a 6 mm D-shaped shaft, 30 mm wide',
  'A case for an Arduino Uno with holes for USB and power',
  'A cable organiser clip for 5 cables, 6 mm thick each'
]

function editedAgo(time: number): string {
  const minutes = Math.round((Date.now() - time) / 60000)
  if (minutes < 1) return 'Edited just now'
  if (minutes < 60) return `Edited ${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `Edited ${hours} h ago`
  const days = Math.round(hours / 24)
  if (days < 30) return `Edited ${days} day${days === 1 ? '' : 's'} ago`
  return `Edited ${new Date(time).toLocaleDateString()}`
}

export function Welcome({ recent, onStart, onStartFromTemplate, onCreateEmpty, onOpen, onImport, onOpenRecent, onSettings, aiProblem, settings, onChangeSettings }: Props) {
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [images, setImages] = useState<ChatAttachments['images']>([])
  const [files, setFiles] = useState<NonNullable<ChatAttachments['files']>>([])
  const [openingTemplateId, setOpeningTemplateId] = useState<string | null>(null)
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([])

  useEffect(() => {
    let current = true
    window.studio.project
      .recent()
      .then((list) => current && setRecentProjects(list))
      .catch(() => current && setRecentProjects([]))
    return () => {
      current = false
    }
  }, [recent])

  const startFromTemplate = async (template: DesignTemplate): Promise<void> => {
    if (openingTemplateId) return
    setOpeningTemplateId(template.id)
    try {
      await onStartFromTemplate(name.trim() || template.title, template.code)
    } finally {
      setOpeningTemplateId(null)
    }
  }

  const addFiles = async (dropped: File[]): Promise<void> => {
    const read = await readChatFiles(dropped)
    setImages((current) => [...current, ...read.images])
    setFiles((current) => [...current, ...read.files])
  }

  const hasInput = Boolean(prompt.trim() || images.length || files.length)

  const start = (): void => {
    if (!hasInput) return
    const fallback = images.length ? 'Make the part shown in the photo.' : 'Make the part described in the attached files.'
    onStart(name.trim(), prompt.trim() || fallback, { images, pins: [], files })
  }

  return (
    <div className="welcome">
      <div className="welcome-card">
        <h1>What do you want to make?</h1>
        <p className="muted">Describe it, or start from a blank plate and build it with shapes, move, rotate and scale. The chat is optional.</p>
        <input
          className="welcome-name"
          value={name}
          placeholder="Project name (optional)"
          maxLength={48}
          onChange={(event) => setName(event.target.value)}
        />
        <textarea
          className="welcome-prompt"
          autoFocus
          value={prompt}
          placeholder="e.g. A holder for my TV remote that sticks to the side of the desk"
          onChange={(event) => setPrompt(event.target.value)}
          data-chat-drop
          onPaste={(event) => {
            const pasted = [...event.clipboardData.files]
            if (pasted.length) {
              event.preventDefault()
              addFiles(pasted)
            }
          }}
          onDrop={(event) => {
            const dropped = [...event.dataTransfer.files]
            if (!dropped.length) return
            event.preventDefault()
            addFiles(dropped)
          }}
          onDragOver={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              start()
            }
          }}
        />
        <div className="welcome-ai-picker">
          <span>AI</span>
          <AiPicker settings={settings} onSettings={onChangeSettings} />
        </div>
        {aiProblem && (
          <p className="welcome-ai-note">
            {aiProblem}{' '}
            <button className="link" onClick={onSettings}>
              Open Settings
            </button>{' '}
            {AI_OPTIONAL_REMINDER}
          </p>
        )}
        {files.length > 0 && (
          <div className="composer-attachments">
            {files.map((item, index) => (
              <div key={`${item.name}-${index}`} className="attachment-file" title={item.path ?? item.name}>
                <span className="attachment-file-icon">📄</span>
                <span className="attachment-file-name">{item.name}</span>
                <small>{formatFileSize(item.size)}</small>
                <button onClick={() => setFiles(files.filter((_, i) => i !== index))}>✕</button>
              </div>
            ))}
          </div>
        )}
        {images.length > 0 && (
          <div className="welcome-images">
            {images.map((image, index) => (
              <div key={index} className="attachment-image">
                <img src={image.thumbnail} alt="" />
                <button onClick={() => setImages(images.filter((_, i) => i !== index))}>✕</button>
              </div>
            ))}
          </div>
        )}
        <div className="welcome-row">
          <label className="attach-button">
            📎 Add photos or files
            <input
              type="file"
              multiple
              hidden
              onChange={(event) => {
                addFiles([...(event.target.files ?? [])])
                event.target.value = ''
              }}
            />
          </label>
          <button onClick={onCreateEmpty}>Blank plate</button>
          <button className="primary big" disabled={!hasInput} onClick={start}>
            Make it →
          </button>
        </div>
        {recentProjects.length > 0 && (
          <section className="recent">
            <h3>Recent projects</h3>
            <div className="recent-grid">
              {recentProjects.slice(0, 8).map((project) => (
                <button key={project.dir} className="recent-item" title={project.dir} onClick={() => onOpenRecent(project.dir)}>
                  <span>{project.name}</span>
                  <small>{editedAgo(project.modifiedAt)}</small>
                </button>
              ))}
            </div>
          </section>
        )}
        <div className="ideas">
          {IDEAS.map((idea) => (
            <button key={idea} className="idea" onClick={() => setPrompt(idea)}>
              {idea}
            </button>
          ))}
        </div>
        {TEMPLATES.length > 0 && (
          <section className="template-gallery">
            <h2 className="template-gallery-title">Start from a ready-made design</h2>
            <p className="template-gallery-hint">Pick one and change its sizes with sliders. It opens straight away, no AI needed.</p>
            <div className="template-grid">
              {TEMPLATES.map((template) => (
                <button
                  key={template.id}
                  className={openingTemplateId === template.id ? 'template-card opening' : 'template-card'}
                  disabled={openingTemplateId !== null}
                  onClick={() => startFromTemplate(template)}
                >
                  <img className="template-card-image" src={template.image} alt="" draggable={false} />
                  <span className="template-card-title">{template.title}</span>
                  <span className="template-card-summary">{template.summary}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        <div className="welcome-secondary">
          <button onClick={onImport} title="Or drag a file anywhere onto this window">
            Open a file (STL / 3MF / SVG / SCAD / photo)
          </button>
          <button onClick={onOpen}>Open a project</button>
          <button onClick={onSettings}>Settings</button>
        </div>
      </div>
    </div>
  )
}
