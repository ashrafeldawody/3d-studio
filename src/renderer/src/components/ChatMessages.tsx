import { Fragment, ReactNode, useEffect, useMemo, useState } from 'react'
import type { ChatMessage } from '@shared/types'
import { ANSWER_ARROW, ChatQuestion, answerText, parseAnswers, parseReply } from '@shared/chat'

const BEST_GUESS_REQUEST = 'Skip the questions and go with your best guesses.'

function inlineNodes(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((piece, index) => {
    if (piece.startsWith('**') && piece.endsWith('**') && piece.length > 4) return <b key={index}>{piece.slice(2, -2)}</b>
    if (piece.startsWith('`') && piece.endsWith('`') && piece.length > 2) return <code key={index}>{piece.slice(1, -1)}</code>
    return <Fragment key={index}>{piece}</Fragment>
  })
}

type Block = { kind: 'text'; lines: string[] } | { kind: 'list'; ordered: boolean; items: string[] }

function blocksOf(text: string): Block[] {
  const blocks: Block[] = []
  for (const line of text.split('\n')) {
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line)
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    const item = bullet ?? numbered
    const last = blocks[blocks.length - 1]
    if (item) {
      const ordered = Boolean(numbered)
      if (last?.kind === 'list' && last.ordered === ordered) last.items.push(item[1])
      else blocks.push({ kind: 'list', ordered, items: [item[1]] })
    } else if (last?.kind === 'text' && line.trim()) last.lines.push(line)
    else if (line.trim()) blocks.push({ kind: 'text', lines: [line] })
  }
  return blocks
}

export function RichText({ text }: { text: string }) {
  return (
    <div className="rich-text">
      {blocksOf(text).map((block, index) => {
        if (block.kind === 'list') {
          const items = block.items.map((item, itemIndex) => <li key={itemIndex}>{inlineNodes(item)}</li>)
          return block.ordered ? <ol key={index}>{items}</ol> : <ul key={index}>{items}</ul>
        }
        return (
          <p key={index}>
            {block.lines.map((line, lineIndex) => (
              <Fragment key={lineIndex}>
                {lineIndex > 0 && <br />}
                {inlineNodes(line)}
              </Fragment>
            ))}
          </p>
        )
      })}
    </div>
  )
}

function AnswerList({ text }: { text: string }) {
  const answers = [...parseAnswers(text)]
  return (
    <div className="answer-list">
      {answers.map(([question, picked]) => (
        <div key={question}>
          <small>{question}</small>
          <b>{picked.join(', ')}</b>
        </div>
      ))}
    </div>
  )
}

const isAnswerMessage = (text: string): boolean => {
  const lines = text.split('\n').filter((line) => line.trim())
  return lines.length > 0 && lines.every((line) => line.indexOf(ANSWER_ARROW) > 0)
}

interface CardProps {
  questions: ChatQuestion[]
  answered?: Map<string, string[]>
  interactive: boolean
  onAnswer(text: string): void
}

const isTextField = (target: EventTarget | null): boolean => target instanceof HTMLElement && Boolean(target.closest('input, textarea, select, [contenteditable="true"], .cm-editor'))

export function QuestionCard({ questions, answered, interactive, onAnswer }: CardProps) {
  const [picked, setPicked] = useState<string[][]>(() => questions.map(() => []))
  const [typed, setTyped] = useState<string[]>(() => questions.map(() => ''))

  const answers = questions.map((_, index) => (typed[index].trim() ? [...picked[index], typed[index].trim()] : picked[index]))
  const complete = questions.every((question, index) => question.multiple || answers[index].length > 0)
  const active = questions.findIndex((question, index) => !question.multiple && answers[index].length === 0)
  const instant = questions.length === 1 && !questions[0].multiple && questions[0].choices.length > 0

  const choose = (questionIndex: number, label: string): void => {
    const question = questions[questionIndex]
    if (instant) {
      onAnswer(answerText(questions, [[label]]))
      return
    }
    setPicked((current) =>
      current.map((list, index) => {
        if (index !== questionIndex) return list
        if (question.multiple) return list.includes(label) ? list.filter((item) => item !== label) : [...list, label]
        return list[0] === label ? [] : [label]
      })
    )
    if (!question.multiple) setTyped((current) => current.map((value, index) => (index === questionIndex ? '' : value)))
  }

  const submit = (): void => {
    if (complete) onAnswer(answerText(questions, answers))
  }

  useEffect(() => {
    if (!interactive) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTextField(event.target)) return
      const target = active === -1 ? questions.findIndex((question) => question.multiple) : active
      const question = questions[target]
      const number = Number(event.key)
      if (question && number >= 1 && number <= question.choices.length) {
        event.preventDefault()
        choose(target, question.choices[number - 1].label)
      } else if (event.key === 'Enter' && complete && !instant) {
        event.preventDefault()
        submit()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <div className={`question-card${interactive ? '' : ' answered'}`}>
      {questions.map((question, questionIndex) => {
        const given = answered?.get(question.question) ?? []
        const own = given.filter((answer) => !question.choices.some((choice) => choice.label === answer))
        return (
          <div key={questionIndex} className={`question${interactive && questionIndex === active ? ' current' : ''}`}>
            <div className="question-head">
              {questions.length > 1 && (
                <span className="question-step">
                  {questionIndex + 1}/{questions.length}
                </span>
              )}
              <span className="question-text">{question.question}</span>
              {question.multiple && <span className="question-hint">pick any</span>}
            </div>
            {question.choices.length > 0 && (
              <div className={`question-choices${question.multiple ? ' many' : ''}`}>
                {question.choices.map((choice, choiceIndex) => {
                  const selected = interactive ? picked[questionIndex].includes(choice.label) : given.includes(choice.label)
                  return (
                    <button
                      key={choice.label}
                      className={`question-choice${selected ? ' selected' : ''}`}
                      disabled={!interactive}
                      onClick={() => choose(questionIndex, choice.label)}
                    >
                      <span className="choice-key">{question.multiple ? (selected ? '✓' : '') : choiceIndex + 1}</span>
                      <span className="choice-label">{choice.label}</span>
                      {choice.recommended && <span className="choice-badge">Recommended</span>}
                    </button>
                  )
                })}
              </div>
            )}
            {interactive ? (
              <input
                className="question-own"
                placeholder={question.choices.length ? 'Or type your own answer' : 'Type your answer'}
                value={typed[questionIndex]}
                onChange={(event) => {
                  const value = event.target.value
                  setTyped((current) => current.map((item, index) => (index === questionIndex ? value : item)))
                  if (!question.multiple && value.trim()) setPicked((current) => current.map((list, index) => (index === questionIndex ? [] : list)))
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  if (instant && typed[questionIndex].trim()) onAnswer(answerText(questions, [[typed[questionIndex].trim()]]))
                  else submit()
                }}
              />
            ) : (
              own.length > 0 && <div className="question-own-answer">{own.join(', ')}</div>
            )}
          </div>
        )
      })}
      {interactive && (
        <div className="question-actions">
          <button className="link" onClick={() => onAnswer(BEST_GUESS_REQUEST)}>
            Use your best guess
          </button>
          {!instant && (
            <button className="primary" disabled={!complete} onClick={submit}>
              Send answers
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function AskedSummary({ questions, answered }: { questions: ChatQuestion[]; answered?: Map<string, string[]> }) {
  const [open, setOpen] = useState(false)
  const more = questions.length > 1 ? ` +${questions.length - 1} more` : ''
  return (
    <>
      <button className={`asked-summary${open ? ' open' : ''}`} onClick={() => setOpen(!open)}>
        <span className="chat-steps-arrow">{open ? '▾' : '▸'}</span>
        <span className="asked-summary-text">
          Asked: {questions[0].question}
          {more}
        </span>
      </button>
      {open && <QuestionCard questions={questions} answered={answered} interactive={false} onAnswer={() => undefined} />}
    </>
  )
}

type Item ={ kind: 'message'; message: ChatMessage; index: number } | { kind: 'steps'; messages: ChatMessage[]; key: string }

function groupSteps(messages: ChatMessage[]): Item[] {
  const items: Item[] = []
  messages.forEach((message, index) => {
    const last = items[items.length - 1]
    if (message.role === 'tool') {
      if (last?.kind === 'steps') last.messages.push(message)
      else items.push({ kind: 'steps', messages: [message], key: message.id })
    } else items.push({ kind: 'message', message, index })
  })
  return items
}

function StepGroup({ messages, live }: { messages: ChatMessage[]; live: boolean }) {
  const [open, setOpen] = useState(false)
  const latest = messages[messages.length - 1]
  if (messages.length === 1 && !live) return <div className="chat-message tool">{latest.text}</div>
  return (
    <div className={`chat-steps${open ? ' open' : ''}`}>
      <button className="chat-steps-head" onClick={() => setOpen(!open)}>
        <span className="chat-steps-arrow">{open ? '▾' : '▸'}</span>
        {open ? `${messages.length} steps` : `${messages.length} step${messages.length === 1 ? '' : 's'} · ${latest.text}`}
      </button>
      {open && (
        <ol>
          {messages.map((message) => (
            <li key={message.id}>{message.text}</li>
          ))}
        </ol>
      )}
    </div>
  )
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="message-copy"
      title="Copy"
      onClick={() =>
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1200)
        })
      }
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

const timeOf = (createdAt: number): string => new Date(createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

interface ListProps {
  messages: ChatMessage[]
  busy: boolean
  onSend(prompt: string): void
}

export function ChatMessageList({ messages, busy, onSend }: ListProps) {
  const items = useMemo(() => groupSteps(messages), [messages])
  const latestAssistant = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index--) {
      if (messages[index].role === 'user') return -1
      if (messages[index].role === 'assistant') return index
    }
    return -1
  }, [messages])

  return (
    <>
      {items.map((item, itemIndex) => {
        if (item.kind === 'steps') return <StepGroup key={item.key} messages={item.messages} live={busy && itemIndex === items.length - 1} />
        const { message, index } = item
        if (message.role === 'user') {
          return (
            <div key={message.id} className="chat-message user" title={timeOf(message.createdAt)}>
              {message.thumbnails && message.thumbnails.length > 0 && (
                <div className="message-thumbs">
                  {message.thumbnails.map((thumbnail, thumbIndex) => (
                    <img key={thumbIndex} src={thumbnail} alt="" />
                  ))}
                </div>
              )}
              {isAnswerMessage(message.text) ? <AnswerList text={message.text} /> : message.text}
            </div>
          )
        }
        if (message.role !== 'assistant') {
          return (
            <div key={message.id} className={`chat-message ${message.role}`}>
              {message.thumbnails && message.thumbnails.length > 0 && (
                <div className="message-thumbs">
                  {message.thumbnails.map((thumbnail, thumbIndex) => (
                    <img key={thumbIndex} src={thumbnail} alt="" />
                  ))}
                </div>
              )}
              {message.text}
            </div>
          )
        }
        const reply = parseReply(message.text)
        const latest = index === latestAssistant
        const nextUser = messages.slice(index + 1).find((later) => later.role === 'user')
        return (
          <Fragment key={message.id}>
            {reply.text && (
              <div className="chat-message assistant" title={timeOf(message.createdAt)}>
                <RichText text={reply.text} />
                <CopyButton text={reply.text} />
              </div>
            )}
            {reply.questions.length > 0 &&
              (latest ? (
                <QuestionCard questions={reply.questions} interactive onAnswer={onSend} />
              ) : (
                <AskedSummary questions={reply.questions} answered={nextUser ? parseAnswers(nextUser.text) : undefined} />
              ))}
            {reply.options.length > 0 && latest && !busy && (
              <div className="chat-options">
                {reply.options.map((option) => (
                  <button key={option} onClick={() => onSend(option)}>
                    {option}
                  </button>
                ))}
              </div>
            )}
          </Fragment>
        )
      })}
    </>
  )
}
