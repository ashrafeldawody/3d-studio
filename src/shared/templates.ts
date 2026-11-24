import templateIndexSource from '../../library/templates/index.json?raw'

export interface DesignTemplate {
  id: string
  title: string
  summary: string
  code: string
  image: string
}

interface TemplateIndexEntry {
  id: string
  title: string
  summary: string
  file: string
  image: string
}

const templateSources = import.meta.glob<string>('../../library/templates/*.scad', { eager: true, query: '?raw', import: 'default' })
const templateImages = import.meta.glob<string>('../../library/templates/*.png', { eager: true, query: '?url', import: 'default' })

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

const byFileName = (modules: Record<string, string>): Map<string, string> =>
  new Map(Object.entries(modules).map(([path, value]) => [fileName(path), value]))

const sourceByFile = byFileName(templateSources)
const imageByFile = byFileName(templateImages)

export const TEMPLATES: DesignTemplate[] = (JSON.parse(templateIndexSource) as TemplateIndexEntry[])
  .filter((entry) => sourceByFile.has(entry.file))
  .map((entry) => ({
    id: entry.id,
    title: entry.title,
    summary: entry.summary,
    code: sourceByFile.get(entry.file) ?? '',
    image: imageByFile.get(entry.image) ?? ''
  }))
