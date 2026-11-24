import hardwareSource from '../../library/hardware.scad?raw'
import skadisSource from '../../library/skadis.scad?raw'

export const HARDWARE_LIBRARY: string = hardwareSource
export const HARDWARE_LIBRARY_PATH = 'lib/hardware.scad'

export interface LibraryFile {
  path: string
  source: string
}

export const LIBRARY_FILES: LibraryFile[] = [
  { path: HARDWARE_LIBRARY_PATH, source: hardwareSource },
  { path: 'lib/skadis.scad', source: skadisSource }
]
