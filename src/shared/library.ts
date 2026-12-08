import hardwareSource from '../../library/hardware.scad?raw'
import skadisSource from '../../library/skadis.scad?raw'
import shapesSource from '../../library/shapes.scad?raw'

export const HARDWARE_LIBRARY: string = hardwareSource
export const HARDWARE_LIBRARY_PATH = 'lib/hardware.scad'

export const SHAPES_LIBRARY_PATH = 'lib/shapes.scad'

export interface LibraryFile {
  path: string
  source: string
}

export const LIBRARY_FILES: LibraryFile[] = [
  { path: HARDWARE_LIBRARY_PATH, source: hardwareSource },
  { path: 'lib/skadis.scad', source: skadisSource },
  { path: SHAPES_LIBRARY_PATH, source: shapesSource }
]
