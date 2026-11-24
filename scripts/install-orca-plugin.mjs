import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const target = process.argv[2] ?? process.env.ORCA_PLUGIN_DIR

if (!target) {
  console.error('Usage: npm run plugin:install -- "<OrcaSlicer data folder>/orca_plugins/ai_designer"')
  console.error('Or set ORCA_PLUGIN_DIR to that folder.')
  process.exit(1)
}

const destination = resolve(target)
mkdirSync(destination, { recursive: true })
for (const file of ['ai_designer.py', 'panel.html']) cpSync(join(root, 'orca-plugin', file), join(destination, file))

const library = join(root, 'library')
if (existsSync(library)) {
  rmSync(join(destination, 'library'), { recursive: true, force: true })
  cpSync(library, join(destination, 'library'), { recursive: true })
}

console.log(`AI Designer installed to ${destination}. Restart OrcaSlicer or reload the plugin to pick it up.`)
