import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build, defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [
    {
      // Generate self-contained scripts for opaque-origin Office frames in dev and production.
      name: 'isolated-office',
      resolveId(id) {
        if (/^virtual:office-(word|slides)$/.test(id)) return '\0' + id
      },
      async load(id) {
        if (!id.startsWith('\0virtual:office-')) return
        const kind = id.split('-').at(-1)
        const entry = fileURLToPath(new URL('./src/viewers/frame-' + kind + '.ts', import.meta.url))
        this.addWatchFile(entry)
        const result = await build({
          configFile: false,
          publicDir: false,
          logLevel: 'error',
          define: { 'process.env.NODE_ENV': JSON.stringify('production') },
          build: {
            write: false,
            minify: true,
            lib: { entry, name: 'OfficeFrame', formats: ['iife'] },
          },
        })
        const script = (Array.isArray(result) ? result[0] : result).output.find(
          (item) => item.type === 'chunk',
        )
        return 'export default ' + JSON.stringify(script.code)
      },
    },
    {
      name: 'offline-assets',
      apply: 'build',
      enforce: 'post',
      generateBundle(_, bundle) {
        this.emitFile({
          type: 'asset',
          fileName: 'offline-assets.json',
          source: JSON.stringify(Object.keys(bundle).filter((name) => name.startsWith('assets/'))),
        })
      },
    },
    {
      name: 'local-archive-wasm',
      apply: 'build',
      generateBundle() {
        // The libarchive worker resolves this file relative to its own URL.
        this.emitFile({
          type: 'asset',
          fileName: 'assets/libarchive.wasm',
          source: readFileSync(
            new URL('./node_modules/libarchive.js/dist/libarchive.wasm', import.meta.url),
          ),
        })
      },
    },
  ],
  build: { rolldownOptions: { input: ['index.html', 'video-frame.html'] } },
  // Vite otherwise discovers this worker-only dependency during the first
  // identification and reloads the page while the file is open.
  optimizeDeps: { include: ['magika'] },
})
