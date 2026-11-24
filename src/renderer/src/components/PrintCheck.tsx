import { useState } from 'react'
import type { PrintCheck, PrintIssue, Vector3 } from '@shared/types'
import { FIT_TEST_REQUEST } from '@shared/chat'

interface Actions {
  onFix(issues: PrintIssue[]): void
  onShow(at: Vector3): void
}

const MARKS: Record<PrintIssue['severity'], { symbol: string; label: string }> = {
  warning: { symbol: '⚠', label: 'Warning' },
  note: { symbol: 'i', label: 'Good to know' }
}

const warningsIn = (issues: PrintIssue[]): PrintIssue[] => issues.filter((issue) => issue.severity === 'warning')

function PrintIssueList({ issues, onFix, onShow }: Actions & { issues: PrintIssue[] }) {
  const warnings = warningsIn(issues)
  return (
    <div className="print-check-list">
      {issues.map((issue) => {
        const at = issue.at
        return (
          <div key={issue.kind} className={`print-check-issue ${issue.severity}`}>
            <span className="print-check-mark" title={MARKS[issue.severity].label}>
              {MARKS[issue.severity].symbol}
            </span>
            <div className="print-check-body">
              {at ? (
                <span className="print-check-text can-show" title="Click to see where this is" onClick={() => onShow(at)}>
                  {issue.text}
                </span>
              ) : (
                <span className="print-check-text">{issue.text}</span>
              )}
              <div className="print-check-actions">
                {at && (
                  <button className="link" onClick={() => onShow(at)}>
                    Show where
                  </button>
                )}
                {issue.severity === 'warning' && (
                  <button className="link" onClick={() => onFix([issue])}>
                    Fix with AI
                  </button>
                )}
              </div>
            </div>
          </div>
        )
      })}
      {warnings.length > 1 && <button onClick={() => onFix(warnings)}>Fix all {warnings.length} with AI</button>}
    </div>
  )
}

export function PrintCheckSummary({ check, onFix, onShow, onAsk }: Actions & { check: PrintCheck; onAsk(request: string): void }) {
  return (
    <div className="print-check">
      {check.issues.length ? <PrintIssueList issues={check.issues} onFix={onFix} onShow={onShow} /> : <p className="print-check-ok">✓ Looks printable</p>}
      <button className="fit-test-button" title="A small piece with only the part that has to fit, so you can check the fit in minutes" onClick={() => onAsk(FIT_TEST_REQUEST)}>
        Make a fit-test piece
      </button>
    </div>
  )
}

export function PrintCheckBadge({ check, onFix, onShow }: Actions & { check: PrintCheck }) {
  const [open, setOpen] = useState(false)
  const count = warningsIn(check.issues).length
  if (!count) return null
  return (
    <div className="print-check print-check-badge">
      {open && (
        <div className="print-check-popup">
          <PrintIssueList
            issues={check.issues}
            onShow={onShow}
            onFix={(issues) => {
              setOpen(false)
              onFix(issues)
            }}
          />
        </div>
      )}
      <button className="print-check-toggle" title="Things that could go wrong when printing this" onClick={() => setOpen(!open)}>
        ⚠ {count} print warning{count === 1 ? '' : 's'}
      </button>
    </div>
  )
}
