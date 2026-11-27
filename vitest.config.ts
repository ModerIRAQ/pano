import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  test: {
    // These tests cover pure logic (layout geometry, the fuzzy matcher, the
    // destructive-command policy, Spotlight ranking, VT capability replies and
    // the SQLite store). Nothing here needs a DOM or an Electron runtime.
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    reporters: ['default']
  },
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@renderer': resolve('src/renderer')
    }
  }
})
