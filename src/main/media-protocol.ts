import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { protocol } from 'electron'
import { modelFile } from './models'
import { sessionDir } from './sessions'

export const MEDIA_SCHEME = 'recast'

/** Must run before app 'ready'. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MEDIA_SCHEME,
      privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true }
    }
  ])
}

const MIME: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  json: 'application/json',
  mov: 'video/quicktime',
  js: 'text/javascript',
  mjs: 'text/javascript',
  wasm: 'application/wasm',
  tflite: 'application/octet-stream',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  srt: 'text/plain; charset=utf-8'
}

/**
 * Serves session files as recast://media/<sessionId>/<file> with HTTP Range support,
 * which both <video> seeking and mediabunny's UrlSource rely on.
 * Only files inside the recordings folder are reachable.
 */
export function handleMediaProtocol(): void {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname === 'app') {
        const rel = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
        if (rel.some((p) => p === '..' || p.includes('\\'))) return new Response('not found', { status: 404 })
        const file = join(__dirname, '../renderer', ...rel)
        const body = await readFile(file)
        return new Response(body, {
          headers: {
            'Content-Type': MIME[file.split('.').pop() ?? ''] ?? 'application/octet-stream',
            'Access-Control-Allow-Origin': '*'
          }
        })
      }
      if (url.hostname === 'models') {
        // speech-to-text model files, downloaded once (see models.ts)
        const file = modelFile(url.pathname.split('/').filter(Boolean).map(decodeURIComponent).join('/'))
        if (!file) return new Response('not found', { status: 404 })
        const { size } = await stat(file)
        const body = Readable.toWeb(createReadStream(file)) as ReadableStream
        return new Response(body, {
          headers: {
            'Content-Type': file.endsWith('.json') ? 'application/json' : 'application/octet-stream',
            'Content-Length': String(size),
            'Access-Control-Allow-Origin': '*'
          }
        })
      }
      const [sessionId, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
      if (url.hostname !== 'media' || !sessionId || rest.length !== 1 || rest[0].includes('..')) {
        return new Response('not found', { status: 404 })
      }
      const file = join(sessionDir(sessionId), rest[0])
      const { size } = await stat(file)
      const type = MIME[file.split('.').pop() ?? ''] ?? 'application/octet-stream'
      const range = request.headers.get('range')
      // CORS so the editor may read the camera frames it draws (background isolation needs the pixels)
      const baseHeaders = {
        'Content-Type': type,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
        'Access-Control-Allow-Origin': '*'
      }

      if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { ...baseHeaders, 'Content-Length': String(size) } })
      }

      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range)
        let start = m && m[1] ? Number(m[1]) : 0
        let end = m && m[2] ? Number(m[2]) : size - 1
        if (m && !m[1] && m[2]) {
          // suffix range: last N bytes
          start = Math.max(0, size - Number(m[2]))
          end = size - 1
        }
        end = Math.min(end, size - 1)
        if (start > end || start >= size) {
          return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
        }
        const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream
        return new Response(body, {
          status: 206,
          headers: {
            ...baseHeaders,
            'Content-Length': String(end - start + 1),
            'Content-Range': `bytes ${start}-${end}/${size}`
          }
        })
      }

      const body = Readable.toWeb(createReadStream(file)) as ReadableStream
      return new Response(body, { status: 200, headers: { ...baseHeaders, 'Content-Length': String(size) } })
    } catch (err) {
      console.warn('[recast] media request failed', request.url, err)
      return new Response('not found', { status: 404 })
    }
  })
}
