import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@library': resolve('library') } },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts']
  }
})
