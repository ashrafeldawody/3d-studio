import { readdirSync, statSync } from 'fs'
import { join } from 'path'

export function fileStamps(folder: string, label = ''): string[] {
  let names: string[]
  try {
    names = readdirSync(folder).sort()
  } catch {
    return []
  }
  return names.flatMap((name) => {
    const path = join(folder, name)
    const labelled = label ? `${label}/${name}` : name
    try {
      const stats = statSync(path)
      return stats.isDirectory() ? fileStamps(path, labelled) : [`${labelled}:${stats.mtimeMs}`]
    } catch {
      return []
    }
  })
}
