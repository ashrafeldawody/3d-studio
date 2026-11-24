import { useRef } from 'react'
import { ParameterStyle, findParameters, parameterStyle, setParameter } from '@shared/scad'
import type { ModelParameter } from '@shared/types'

interface Props {
  code: string
  onChange(code: string): void
}

const humanize = (name: string): string => name.replace(/_/g, ' ').replace(/^\w/, (letter) => letter.toUpperCase())

type Range = ParameterStyle

function ParameterRow({ parameter, range, apply }: { parameter: ModelParameter; range: Range; apply(value: number | boolean | string): void }) {
  if (parameter.kind === 'boolean') {
    return (
      <label className="param-row checkbox">
        <input type="checkbox" checked={parameter.value as boolean} onChange={(event) => apply(event.target.checked)} />
        <span title={parameter.name}>{humanize(parameter.name)}</span>
      </label>
    )
  }
  if (parameter.kind === 'string') {
    return (
      <label className="param-row">
        <span title={parameter.name}>{humanize(parameter.name)}</span>
        <input value={parameter.value as string} onChange={(event) => apply(event.target.value)} />
      </label>
    )
  }
  const value = parameter.value as number
  return (
    <label className="param-row">
      <span title={`${parameter.name} (line ${parameter.line})`}>{humanize(parameter.name)}</span>
      <input type="range" min={range.min} max={range.max} step={range.step} value={value} onChange={(event) => apply(Number(event.target.value))} />
      <span className="param-value">
        <input
          type="number"
          className="param-number"
          step={range.step}
          value={value}
          onChange={(event) => {
            if (event.target.value === '' || Number.isNaN(Number(event.target.value))) return
            apply(Number(event.target.value))
          }}
        />
        <span className="param-unit">{range.unit}</span>
      </span>
    </label>
  )
}

export function ParamsPanel({ code, onChange }: Props) {
  const ranges = useRef(new Map<string, Range>())
  const rangeOf = (parameter: ModelParameter): Range => {
    const value = typeof parameter.value === 'number' ? parameter.value : 0
    const known = ranges.current.get(parameter.name)
    if (known && value >= known.min && value <= known.max) return known
    const fresh = parameterStyle(parameter.name, value)
    ranges.current.set(parameter.name, fresh)
    return fresh
  }
  const parameters = findParameters(code).filter((parameter) => parameter.name !== 'part')
  if (!parameters.length) {
    return (
      <p className="empty">
        No adjustable values found. Values written at the top level of the code, like <code>width = 40;</code>, show up here as sliders.
      </p>
    )
  }
  return (
    <div className="params-panel">
      <p className="hint">Change a value and the preview updates. Values are written straight into the code.</p>
      {parameters.map((parameter) => (
        <ParameterRow key={parameter.name} parameter={parameter} range={rangeOf(parameter)} apply={(value) => onChange(setParameter(code, parameter, value))} />
      ))}
    </div>
  )
}
