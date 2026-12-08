import { KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from 'react'
import type { ChatAttachments, ChatImage, ChatMessage, Settings } from '@shared/types'
import { imageFileName, recallPrompt } from '@shared/chat'
import { formatFileSize, readChatFiles } from '../lib/chatFiles'
import { AiActivityState, AiStatusCard } from './AiActivity'
import { ChatMessageList } from './ChatMessages'
import { AiPicker } from './AiPicker'

interface Props {
  messages: ChatMessage[]
  busy: boolean
  activity: AiActivityState
  settings: Settings
  attachments: ChatAttachments
  onAttachmentsChange(attachments: ChatAttachments): void
  onSend(prompt: string, queued?: ChatAttachments): void
  onStop(): void
  onClear(): void
  onSettings(update: Partial<Settings>): void
  onOpenSettings(): void
}

interface QueuedMessage {
  id: number
  prompt: string
  attachments: ChatAttachments
}

const HISTORY_KEY = 'studio.chatHistory'
const HISTORY_LIMIT = 100
const START_GRACE_MS = 4000
const NO_ATTACHMENTS: ChatAttachments = { images: [], pins: [] }

function loadHistory(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function remember(history: string[], prompt: string): string[] {
  const next = [...history.filter((item) => item !== prompt), prompt].slice(-HISTORY_LIMIT)
  localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
  return next
}

const isEmptyAttachments = (attachments: ChatAttachments): boolean => !attachments.images.length && !attachments.pins.length && !(attachments.files ?? []).length

function mergeAttachments(first: ChatAttachments, second: ChatAttachments): ChatAttachments {
  const pins = [...first.pins]
  for (const pin of second.pins) pins.push({ ...pin, id: pins.reduce((highest, item) => Math.max(highest, item.id), 0) + 1 })
  return { images: [...first.images, ...second.images], pins, files: [...(first.files ?? []), ...(second.files ?? [])] }
}

const caretOnFirstLine = (field: HTMLTextAreaElement): boolean => !field.value.slice(0, field.selectionStart).includes('\n')
const caretOnLastLine = (field: HTMLTextAreaElement): boolean => !field.value.slice(field.selectionEnd).includes('\n')

export function ChatPanel({ messages, busy, activity, settings, attachments, onAttachmentsChange, onSend, onStop, onClear, onSettings, onOpenSettings }: Props) {
  const [draft, setDraft] = useState('')
  const [queue, setQueue] = useState<QueuedMessage[]>([])
  const [recallIndex, setRecallIndex] = useState(-1)
  const [starting, setStarting] = useState(false)
  const history = useRef<string[]>(loadHistory())
  const savedDraft = useRef('')
  const queueRef = useRef(queue)
  queueRef.current = queue
  const wasBusy = useRef(busy)
  const stopped = useRef(false)
  const nextId = useRef(1)
  const composer = useRef<HTMLTextAreaElement>(null)
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }, [messages, busy, activity.step, queue.length])

  const sendNow = (prompt: string, queued?: ChatAttachments): void => {
    setStarting(true)
    onSend(prompt, queued)
  }

  const sendNextQueued = (): void => {
    const [next, ...rest] = queueRef.current
    if (!next) return
    queueRef.current = rest
    setQueue(rest)
    sendNow(next.prompt, next.attachments)
  }

  useEffect(() => {
    const finished = wasBusy.current && !busy
    wasBusy.current = busy
    if (busy) setStarting(false)
    if (!finished) return
    if (stopped.current) {
      stopped.current = false
      return
    }
    sendNextQueued()
  }, [busy])

  useEffect(() => {
    if (!starting) return
    const timer = setTimeout(() => {
      setStarting(false)
      if (!wasBusy.current) sendNextQueued()
    }, START_GRACE_MS)
    return () => clearTimeout(timer)
  }, [starting])

  useEffect(() => {
    const field = composer.current
    if (!field) return
    field.style.height = 'auto'
    field.style.height = `${Math.min(240, field.scrollHeight + 2)}px`
  }, [draft])


  const [dropping, setDropping] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [tracing, setTracing] = useState<string | null>(null)
  const [traceStatus, setTraceStatus] = useState('')
  const attachmentsRef = useRef(attachments)
  attachmentsRef.current = attachments

  useEffect(
    () =>
      window.studio.outline.onProgress((progress) =>
        setTraceStatus(progress.phase === 'download' ? `Getting the cut-out model ${progress.percent}%` : 'Cutting out…')
      ),
    []
  )

  const replaceImage = (image: ChatImage, replacement: ChatImage): void => {
    const current = attachmentsRef.current
    onAttachmentsChange({ ...current, images: current.images.map((item) => (item === image ? replacement : item)) })
  }

  const cutOut = async (image: ChatImage): Promise<void> => {
    setTracing(image.thumbnail)
    setTraceStatus('Cutting out…')
    setFileError(null)
    try {
      const result = await window.studio.outline.trace({ dataUrl: image.dataUrl, fileName: imageFileName(image.name) })
      replaceImage(image, { ...image, artwork: result.artwork, outline: result.preview })
    } catch (error) {
      setFileError(`Could not cut the shape out of the photo: ${(error as Error).message}`)
    } finally {
      setTracing(null)
    }
  }

  const keepPhoto = (image: ChatImage): void => {
    const { artwork, outline, ...plain } = image
    void artwork
    void outline
    replaceImage(image, plain)
  }

  const addFiles = async (files: File[]): Promise<void> => {
    if (!files.length) return
    const read = await readChatFiles(files)
    setFileError(read.errors.length ? read.errors.join(' ') : null)
    if (!read.images.length && !read.files.length) return
    onAttachmentsChange({
      ...attachments,
      images: [...attachments.images, ...read.images],
      files: [...(attachments.files ?? []), ...read.files]
    })
  }

  const attachedFiles = attachments.files ?? []
  const hasAttachments = attachments.images.length > 0 || attachments.pins.length > 0 || attachedFiles.length > 0

  const needsKey = settings.aiProvider === 'openrouter' && !settings.openrouterApiKey
  const working = busy || starting

  const submitText = (text: string, withAttachments: boolean): void => {
    const prompt = text.trim() || (withAttachments && hasAttachments ? 'See the attached files, images and pins.' : '')
    if (!prompt) return
    if (withAttachments) history.current = remember(history.current, prompt)
    setRecallIndex(-1)
    if (working || queueRef.current.length) {
      const item = { id: nextId.current++, prompt, attachments: withAttachments ? attachments : NO_ATTACHMENTS }
      queueRef.current = [...queueRef.current, item]
      setQueue(queueRef.current)
      if (withAttachments && hasAttachments) onAttachmentsChange(NO_ATTACHMENTS)
      return
    }
    sendNow(prompt, withAttachments ? undefined : NO_ATTACHMENTS)
  }

  const submit = (): void => {
    if (needsKey || (!draft.trim() && !hasAttachments)) return
    submitText(draft, true)
    setDraft('')
  }

  const unqueue = (item: QueuedMessage): void => {
    queueRef.current = queueRef.current.filter((queued) => queued.id !== item.id)
    setQueue(queueRef.current)
  }

  const editQueued = (item: QueuedMessage): void => {
    unqueue(item)
    setDraft((current) => (current.trim() ? `${item.prompt}\n\n${current}` : item.prompt))
    if (!isEmptyAttachments(item.attachments)) onAttachmentsChange(mergeAttachments(item.attachments, attachmentsRef.current))
    composer.current?.focus()
  }

  const stop = (): void => {
    if (!working) return
    const waiting = queueRef.current
    stopped.current = busy
    if (waiting.length) {
      queueRef.current = []
      setQueue([])
      setDraft((current) => [...waiting.map((item) => item.prompt), current].filter((text) => text.trim()).join('\n\n'))
      const restored = waiting.reduce((all, item) => mergeAttachments(all, item.attachments), NO_ATTACHMENTS)
      if (!isEmptyAttachments(restored)) onAttachmentsChange(mergeAttachments(restored, attachmentsRef.current))
    }
    setStarting(false)
    onStop()
  }

  const recall = (step: -1 | 1): void => {
    const next = recallPrompt(history.current, recallIndex, step)
    if (next === recallIndex) return
    if (recallIndex === -1) savedDraft.current = draft
    setRecallIndex(next)
    setDraft(next === -1 ? savedDraft.current : history.current[next])
    requestAnimationFrame(() => {
      const field = composer.current
      if (field) field.selectionStart = field.selectionEnd = step === -1 ? 0 : field.value.length
    })
  }

  const onComposerKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    const field = event.currentTarget
    const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submit()
    } else if (event.key === 'Escape') {
      if (working) {
        event.preventDefault()
        stop()
      } else if (recallIndex !== -1) {
        event.preventDefault()
        setRecallIndex(-1)
        setDraft(savedDraft.current)
      }
    } else if (event.key === 'ArrowUp' && plain && field.selectionStart === field.selectionEnd && caretOnFirstLine(field) && (recallIndex !== -1 || !draft.trim())) {
      event.preventDefault()
      recall(-1)
    } else if (event.key === 'ArrowDown' && plain && recallIndex !== -1 && caretOnLastLine(field)) {
      event.preventDefault()
      recall(1)
    }
  }

  useEffect(() => {
    if (!working) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.target === composer.current || document.querySelector('.modal-backdrop')) return
      const focused = document.activeElement
      if (!focused?.closest('.chat-panel')) return
      event.preventDefault()
      stop()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <div
      className={`chat-panel${dropping ? ' dropping' : ''}`}
      data-chat-drop
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        if (!dropping) setDropping(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={(event) => {
        setDropping(false)
        const files = [...event.dataTransfer.files]
        if (!files.length) return
        event.preventDefault()
        addFiles(files)
      }}
    >
      {dropping && <div className="chat-drop-hint">Drop to attach to the chat</div>}
      <div className="chat-header">
        <AiPicker settings={settings} onSettings={onSettings} />
        <button title="Clear conversation" onClick={onClear} disabled={busy}>
          Clear
        </button>
      </div>
      <div className="chat-messages" ref={scroller}>
        {messages.length === 0 && (
          <div className="chat-empty">
            <p>Describe what to make or change. Examples:</p>
            <ul>
              <li>Make a wall bracket for a 25 mm pipe with two 4 mm screw holes</li>
              <li>Make the hook 2 mm longer and round its tip</li>
              <li>Cut this part in half along X so it fits my printer</li>
            </ul>
          </div>
        )}
        <ChatMessageList messages={messages} busy={working} onSend={(prompt) => submitText(prompt, false)} />
        {busy && <AiStatusCard activity={activity} />}
        {queue.length > 0 && (
          <div className="chat-queue">
            <div className="chat-queue-title">Queued · sends when the AI finishes</div>
            {queue.map((item) => (
              <div key={item.id} className="chat-queued">
                <span className="chat-queued-text">{item.prompt}</span>
                {!isEmptyAttachments(item.attachments) && (
                  <span className="chat-queued-clip" title="Has attachments">
                    📎
                  </span>
                )}
                <button title="Edit" onClick={() => editQueued(item)}>
                  ✎
                </button>
                <button title="Remove from the queue" onClick={() => unqueue(item)}>
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      {needsKey && (
        <div className="chat-notice">
          Add an OpenRouter API key in <button className="link" onClick={onOpenSettings}>Settings</button> to chat.
        </div>
      )}
      <div className="chat-input">
        {fileError && <div className="error-text">{fileError}</div>}
        {hasAttachments && (
          <div className="composer-attachments">
            {attachments.images.map((image, index) => {
              const cutOutDone = Boolean(image.artwork?.traced)
              const isPhoto = !image.artwork || cutOutDone
              const working = tracing === image.thumbnail
              return (
                <div key={index} className={`attachment-image${cutOutDone ? ' outlined' : ''}`} title={image.name}>
                  <img src={image.outline ?? image.thumbnail} alt={image.name} />
                  {isPhoto && (
                    <button
                      className={`outline-toggle${cutOutDone ? ' active' : ''}`}
                      disabled={tracing !== null}
                      title={cutOutDone ? 'Send the photo as it is instead of the cut-out shape' : 'Cut the subject out of the photo as a flat shape for the model'}
                      onClick={() => (cutOutDone ? keepPhoto(image) : cutOut(image))}
                    >
                      {working ? traceStatus : cutOutDone ? '✂ Cut-out ✓' : '✂ Cut-out'}
                    </button>
                  )}
                  <button
                    title="Remove"
                    onClick={() => onAttachmentsChange({ ...attachments, images: attachments.images.filter((_, i) => i !== index) })}
                  >
                    ✕
                  </button>
                </div>
              )
            })}
            {attachedFiles.map((item, index) => (
              <div key={`${item.name}-${index}`} className="attachment-file" title={item.path ?? item.name}>
                <span className="attachment-file-icon">📄</span>
                <span className="attachment-file-name">{item.name}</span>
                <small>{formatFileSize(item.size)}</small>
                <button title="Remove" onClick={() => onAttachmentsChange({ ...attachments, files: attachedFiles.filter((_, i) => i !== index) })}>
                  ✕
                </button>
              </div>
            ))}
            {attachments.pins.map((pin) => (
              <div key={pin.id} className="attachment-pin">
                <span className="pin-badge">{pin.id}</span>
                <input
                  placeholder={`Note for pin ${pin.id} (e.g. make this 2 mm thicker)`}
                  value={pin.note}
                  onChange={(event) =>
                    onAttachmentsChange({
                      ...attachments,
                      pins: attachments.pins.map((item) => (item.id === pin.id ? { ...item, note: event.target.value } : item))
                    })
                  }
                />
                <button title="Remove pin" onClick={() => onAttachmentsChange({ ...attachments, pins: attachments.pins.filter((item) => item.id !== pin.id) })}>
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={composer}
          rows={2}
          onPaste={(event) => {
            const files = [...event.clipboardData.files]
            if (files.length) {
              event.preventDefault()
              addFiles(files)
            }
          }}
          value={draft}
          placeholder={working ? 'Type your next message; it waits until the AI finishes' : 'Ask for a change... Drop or paste any file here. Right-click the model for more.'}
          onChange={(event) => {
            setDraft(event.target.value)
            if (recallIndex !== -1) setRecallIndex(-1)
          }}
          onKeyDown={onComposerKey}
        />
        <div className="chat-actions">
          <div className="chat-tools">
            <label className="attach-button" title="Attach any file: photos, sketches, drawings, documents, 3D models (you can also drop or paste)">
              📎 Attach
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
            <label className="checkbox" title="Also send a picture of the current 3D view">
              <input type="checkbox" checked={settings.attachViewToAi} onChange={(event) => onSettings({ attachViewToAi: event.target.checked })} />
              Auto view
            </label>
          </div>
          <div className="chat-send">
            {working && (
              <button className="danger" onClick={stop} title="Stop the AI (Esc)">
                Stop
              </button>
            )}
            {(!working || draft.trim() !== '' || hasAttachments) && (
              <button className="primary" onClick={submit} disabled={(!draft.trim() && !hasAttachments) || needsKey} title={working ? 'Sends when the AI finishes' : 'Send (Enter)'}>
                {working ? 'Queue' : 'Send'}
              </button>
            )}
          </div>
        </div>
        <div className="chat-keys">
          <span>
            <kbd>Enter</kbd> {working ? 'queue' : 'send'}
          </span>
          <span>
            <kbd>Shift</kbd> + <kbd>Enter</kbd> new line
          </span>
          <span>
            <kbd>↑</kbd> earlier messages
          </span>
          {working && (
            <span>
              <kbd>Esc</kbd> stop
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
