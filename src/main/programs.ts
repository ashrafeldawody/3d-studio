import { statSync } from 'fs'
import { delimiter, join } from 'path'

export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

export function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const WINDOWS_PROGRAM_ENDINGS = ['', '.com', '.exe']

export const isBareCommand = (program: string): boolean => !/[\\/]/.test(program)

export function findOnPath(command: string, folders: string[], endings: string[], exists: (path: string) => boolean = isFile): string | null {
  for (const folder of folders.filter(Boolean)) {
    for (const ending of endings) {
      const candidate = join(folder, `${command}${ending}`)
      if (exists(candidate)) return candidate
    }
  }
  return null
}

export function programExists(program: string): boolean {
  if (typeof program !== 'string' || !program.trim()) return false
  if (!isBareCommand(program)) return isFile(program)
  const endings = process.platform === 'win32' ? WINDOWS_PROGRAM_ENDINGS : ['']
  return findOnPath(program, (process.env.PATH ?? '').split(delimiter), endings) !== null
}
