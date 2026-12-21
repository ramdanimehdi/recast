import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/**
 * The ONNX runtime (WebAssembly) that runs the on-device speech-to-text model: served from the app
 * itself under /ort/, never from a CDN, so captions work offline once the model is downloaded.
 */
const ORT_FILES = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']
const ortDir = resolve('node_modules/onnxruntime-web/dist')
function onnxRuntimeFiles(): Plugin {
  return {
    name: 'recast-onnx-runtime',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = req.url?.match(/^\/ort\/([^?]+)/)?.[1]
        if (!name || !ORT_FILES.includes(name)) return next()
        res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
        res.end(readFileSync(resolve(ortDir, name)))
      })
    },
    generateBundle(_options, bundle) {
      // transformers.js also pulls in a hashed copy of the same wasm; Recast always loads the one
      // above (env.backends.onnx.wasm.wasmPaths), so the copy would only add 27 MB to the installer
      for (const key of Object.keys(bundle)) {
        if (/^assets\/ort-wasm-simd-threaded\.[^/]*\.wasm$/.test(key)) delete bundle[key]
      }
      for (const name of ORT_FILES) {
        this.emitFile({ type: 'asset', fileName: `ort/${name}`, source: readFileSync(resolve(ortDir, name)) })
      }
    }
  }
}

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  preload: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@': resolve('src/renderer/src')
      }
    },
    plugins: [react(), tailwindcss(), onnxRuntimeFiles()]
  }
})
