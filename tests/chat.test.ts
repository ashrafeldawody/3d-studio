import { describe, expect, it } from 'vitest'
import type { ChatAttachments, ChatEvent, ChatImage, Settings } from '@shared/types'
import { AI_OPTIONAL_REMINDER, aiReadiness } from '@shared/aiReadiness'
import { FIT_TEST_REQUEST, answerText, chatEventReachesProject, parseAnswers, parseReply, questionMarkers, recallPrompt, shrinkToFitRequest, splitToFitRequest, withExtraImage } from '@shared/chat'
import type { ChatQuestion } from '@shared/chat'
import { OPENSCAD_DOWNLOAD_PAGE, installPercent, openscadStatusText } from '@shared/openscad'

const message: ChatEvent = { type: 'message', message: { id: '1', role: 'assistant', text: 'Done', createdAt: 1 } }

describe('chatEventReachesProject', () => {
  it('shows chat events of the project that is open', () => {
    expect(chatEventReachesProject(message, 'C:/projects/hook', 'C:/projects/hook')).toBe(true)
    expect(chatEventReachesProject({ type: 'append', id: '1', text: 'more' }, 'C:/projects/hook', 'C:/projects/hook')).toBe(true)
  })

  it('keeps events of a project the user has left out of the one now open', () => {
    expect(chatEventReachesProject(message, 'C:/projects/hook', 'C:/projects/box')).toBe(false)
    expect(chatEventReachesProject({ type: 'codeChanged' }, 'C:/projects/hook', 'C:/projects/box')).toBe(false)
    expect(chatEventReachesProject(message, 'C:/projects/hook', null)).toBe(false)
  })

  it('always passes on whether the assistant is busy, so the chat never stays stuck', () => {
    expect(chatEventReachesProject({ type: 'busy', busy: false }, 'C:/projects/hook', 'C:/projects/box')).toBe(true)
    expect(chatEventReachesProject({ type: 'busy', busy: true }, 'C:/projects/hook', null)).toBe(true)
  })
})

describe('withExtraImage', () => {
  const photo: ChatImage = { name: 'Photo', dataUrl: 'data:image/png;base64,AA', thumbnail: 'data:image/png;base64,AA' }
  const view: ChatImage = { name: 'Annotated view', dataUrl: 'data:image/png;base64,BB', thumbnail: 'data:image/png;base64,BB' }
  const attachments: ChatAttachments = {
    images: [photo],
    pins: [{ id: 1, point: [1, 2, 3], normal: [0, 0, 1], note: 'here' }],
    files: [{ name: 'drawing.pdf', size: 1200, path: 'C:/drawing.pdf' }]
  }

  it('adds the view and keeps the photos, pins and attached files', () => {
    const sent = withExtraImage(attachments, view)
    expect(sent.images).toEqual([photo, view])
    expect(sent.pins).toEqual(attachments.pins)
    expect(sent.files).toEqual(attachments.files)
    expect(attachments.images).toEqual([photo])
  })

  it('sends everything unchanged when there is no view to add', () => {
    expect(withExtraImage(attachments, null)).toEqual(attachments)
  })
})

describe('requests the buttons send', () => {
  const problem = 'Too big for the 270 x 270 x 270 mm build plate (320 mm wide)'

  it('asks for a fit-test piece in the agreed words', () => {
    expect(FIT_TEST_REQUEST).toBe('Make a fit-test piece for the part that has to fit, so I can print it quickly before printing the whole thing.')
  })

  it('says why the model does not fit and what to do about it', () => {
    expect(splitToFitRequest(problem)).toContain(problem)
    expect(splitToFitRequest(problem)).toMatch(/Split it into pieces/)
    expect(shrinkToFitRequest(problem)).toContain(problem)
    expect(shrinkToFitRequest(problem)).toMatch(/Make it smaller/)
    expect(splitToFitRequest(problem)).not.toBe(shrinkToFitRequest(problem))
  })
})

describe('aiReadiness', () => {
  const settings = (update: Partial<Settings>): Settings =>
    ({ aiProvider: 'openrouter', openrouterApiKey: '', claudePath: 'claude', codexPath: 'codex', grokPath: 'grok', agyPath: 'agy', ...update }) as Settings
  const found = (): boolean => true
  const missing = (): boolean => false

  it('needs a key for OpenRouter and no program', () => {
    expect(aiReadiness(settings({}), found)).toEqual({ ready: false, problem: 'The assistant needs an OpenRouter key before it can design for you.' })
    expect(aiReadiness(settings({ openrouterApiKey: '   ' }), found).ready).toBe(false)
    expect(aiReadiness(settings({ openrouterApiKey: 'sk-or-123' }), missing)).toEqual({ ready: true, problem: '' })
  })

  it('needs the program of the chosen command-line assistant', () => {
    expect(aiReadiness(settings({ aiProvider: 'claude-code' }), missing)).toEqual({
      ready: false,
      problem: 'The assistant is set to Claude Code, but that program was not found on this computer.'
    })
    expect(aiReadiness(settings({ aiProvider: 'codex' }), missing).problem).toContain('Codex')
    expect(aiReadiness(settings({ aiProvider: 'grok' }), missing).problem).toContain('Grok')
    expect(aiReadiness(settings({ aiProvider: 'agy' }), missing).problem).toContain('Antigravity')
    expect(aiReadiness(settings({ aiProvider: 'claude-code' }), found)).toEqual({ ready: true, problem: '' })
  })

  it('checks the path of the chosen assistant only', () => {
    const onlyCodex = (program: string): boolean => program === 'C:/tools/codex.exe'
    expect(aiReadiness(settings({ aiProvider: 'codex', codexPath: 'C:/tools/codex.exe' }), onlyCodex).ready).toBe(true)
    expect(aiReadiness(settings({ aiProvider: 'grok', codexPath: 'C:/tools/codex.exe' }), onlyCodex).ready).toBe(false)
  })

  it('reminds people that the app works without AI', () => {
    expect(AI_OPTIONAL_REMINDER).toBe('Ready-made designs and a blank plate work without AI.')
  })
})

describe('OpenSCAD status', () => {
  it('says what is being fetched and how far it is', () => {
    expect(openscadStatusText({ state: 'downloading', percent: 42 })).toBe('Getting OpenSCAD, the free program that draws your design… 42%')
  })

  it('says nothing once OpenSCAD is ready', () => {
    expect(openscadStatusText({ state: 'ready', path: 'C:/tools/openscad.com' })).toBe('')
  })

  it('gives one plain message when it could not be fetched', () => {
    expect(openscadStatusText({ state: 'failed', reason: 'Check the internet connection.' })).toBe(
      'Could not get OpenSCAD, the free program that draws your design. Check the internet connection.'
    )
  })

  it('points to the download page where the app cannot fetch it', () => {
    expect(openscadStatusText({ state: 'manual' })).toContain('download page')
    expect(OPENSCAD_DOWNLOAD_PAGE).toBe('https://openscad.org/downloads.html')
  })

  it('spends most of the bar on the download and never shows 100% before it is ready', () => {
    expect(installPercent('download', 0)).toBe(0)
    expect(installPercent('download', 0.5)).toBe(45)
    expect(installPercent('download', 1)).toBe(90)
    expect(installPercent('unpack', 0.5)).toBe(94)
    expect(installPercent('unpack', 1)).toBe(99)
    expect(installPercent('download', 7)).toBe(90)
    expect(installPercent('unpack', -1)).toBe(90)
  })
})

describe('parseReply', () => {
  it('turns question markers into cards with their choices', () => {
    const reply = parseReply(
      'I need two details.\n\n[[question: Which side goes against the wall?]]\n[[choice: The flat back (recommended)]]\n[[choice: The rounded side]]\n[[question many: Which extras do you want?]]\n[[choice: Cable slot]]\n[[choice: Label area]]\n[[question: How wide is your phone, in mm?]]'
    )
    expect(reply.text).toBe('I need two details.')
    expect(reply.questions).toEqual([
      { question: 'Which side goes against the wall?', multiple: false, choices: [{ label: 'The flat back', recommended: true }, { label: 'The rounded side', recommended: false }] },
      { question: 'Which extras do you want?', multiple: true, choices: [{ label: 'Cable slot', recommended: false }, { label: 'Label area', recommended: false }] },
      { question: 'How wide is your phone, in mm?', multiple: false, choices: [] }
    ])
  })

  it('keeps suggestions, the view to show and the part to show apart from the text', () => {
    const reply = parseReply('Made it 2 mm longer.\n[[view: top]]\n[[part: lid]]\n[[option: Round the tip]]\n[[option: Add a screw hole]]')
    expect(reply).toEqual({ text: 'Made it 2 mm longer.', options: ['Round the tip', 'Add a screw hole'], questions: [], view: 'top', part: 'lid' })
  })

  it('ignores a view it does not know and treats 3d as the angled view', () => {
    expect(parseReply('[[view: sideways]]').view).toBeNull()
    expect(parseReply('[[view: 3D]]').view).toBe('iso')
  })

  it('shows loose choices as suggestions', () => {
    expect(parseReply('Pick one\n[[choice: Red]]\n[[choice: Blue]]').options).toEqual(['Red', 'Blue'])
  })

  it('still says what happens when the reply only asks for a photo to be traced', () => {
    expect(parseReply('[[outline: 1]]').text).toBe('Cutting the shape out of image 1…')
  })
})

describe('answers', () => {
  const questions: ChatQuestion[] = [
    { question: 'Which side?', multiple: false, choices: [] },
    { question: 'Which extras?', multiple: true, choices: [] }
  ]

  it('writes one line per question and reads it back', () => {
    const text = answerText(questions, [['Flat back'], ['Cable slot', 'Label area']])
    expect(text).toBe('Which side? → Flat back\nWhich extras? → Cable slot, Label area')
    expect(parseAnswers(text)).toEqual(new Map([['Which side?', ['Flat back']], ['Which extras?', ['Cable slot', 'Label area']]]))
  })

  it('says when the user picked nothing', () => {
    expect(answerText(questions, [['Flat back'], []])).toBe('Which side? → Flat back\nWhich extras? → no preference')
  })

  it('builds markers from structured questions that parse back the same', () => {
    const markers = questionMarkers([{ question: 'Which side?', choices: ['Flat back (recommended)', 'Round side'] }, { question: 'Extras?', choices: ['Slot'], multiple: true }])
    expect(parseReply(markers).questions).toEqual([
      { question: 'Which side?', multiple: false, choices: [{ label: 'Flat back', recommended: true }, { label: 'Round side', recommended: false }] },
      { question: 'Extras?', multiple: true, choices: [{ label: 'Slot', recommended: false }] }
    ])
  })
})

describe('recallPrompt', () => {
  const history = ['first', 'second', 'third']

  it('walks back through earlier messages and forward to the draft again', () => {
    expect(recallPrompt(history, -1, -1)).toBe(2)
    expect(recallPrompt(history, 2, -1)).toBe(1)
    expect(recallPrompt(history, 0, -1)).toBe(0)
    expect(recallPrompt(history, 1, 1)).toBe(2)
    expect(recallPrompt(history, 2, 1)).toBe(-1)
    expect(recallPrompt(history, -1, 1)).toBe(-1)
  })

  it('does nothing without history', () => {
    expect(recallPrompt([], -1, -1)).toBe(-1)
  })
})
