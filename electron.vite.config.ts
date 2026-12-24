import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

const here = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin(),
{
        // The plugin runner is CommonJS on purpose: it is spawned by path into a
        // `utilityProcess`, not bundled, so it must land next to index.js.
        name: 'copy-plugin-runner',
        closeBundle() {
          const target = resolve(here, 'out/main/plugins')
          mkdirSync(target, { recursive: true })
          copyFileSync(resolve(here, 'src/main/plugins/runner.cjs'), resolve(target, 'runner.cjs'))
        }
      },
      {
        /*
         * The browser pane's start page.
         *
         * Copied rather than imported because it must be a real file the guest can
         * load through the `pano:` scheme, and it must not be processed by the
         * bundler: it is self-contained on purpose (inline CSS, no build step) so it
         * paints on the first frame and cannot be the reason a pane is slow to
         * appear. Keeping it outside `src/renderer` also stops Vite treating it as
         * an entry point and pulling the whole React app into a browser pane.
         *
         * Lands at `out/dashboard/index.html`, which is where
         * `browserDashboard.dashboardTemplatePath` looks — `__dirname/../dashboard`
         * in both dev and packaged builds, the latter inside the asar.
         */
        name: 'copy-dashboard',
        closeBundle() {
          const target = resolve(here, 'out/dashboard')
          mkdirSync(target, { recursive: true })
          copyFileSync(resolve(here, 'resources/dashboard/index.html'), resolve(target, 'index.html'))
        }
      },
      {
        // Copy compiled N-API Win32 helper addon into out/native/win_sys.node.
        name: 'copy-win-sys',
        closeBundle() {
          const src = resolve(here, 'native/win-sys/build/Release/win_sys.node')
          if (!existsSync(src)) return
          const target = resolve(here, 'out/native')
          mkdirSync(target, { recursive: true })
          copyFileSync(src, resolve(target, 'win_sys.node'))
        }
      }
    ],
    resolve: {
      alias: { '@shared': resolve('src/shared') }
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/main/index.ts') }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { '@shared': resolve('src/shared') }
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts') }
      }
    }
  },
  renderer: {
    root: resolve('src/renderer'),
    plugins: [react()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@renderer': resolve('src/renderer')
      }
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/renderer/index.html') }
      }
    },
    server: {
      host: '127.0.0.1',
      port: Number(process.env.PANO_DEV_PORT) || 5179
    }
  }
})
