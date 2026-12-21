import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app, net, shell } from 'electron'
import type { UpdateState } from '@shared/types'

/**
 * Updates from the GitHub releases page: no update server and no Apple Developer ID needed.
 *  - Asks GitHub for the latest release and compares it with this version.
 *  - Downloads the installer for this computer (with progress).
 *  - macOS: once Recast has quit, a small script mounts the DMG, checks that the new app is signed
 *    with Recast's own certificate, swaps it in place (the old one is put back if anything fails)
 *    and opens it. Anything unexpected → the DMG is simply opened for a manual drag.
 *  - Windows: the installer is started and Recast quits.
 */

const REPO = 'ramdanimehdi/recast'
/** Recast's fixed release certificate (see scripts/after-sign.cjs). */
const CERT_ROOT = '78a27c68e7a4d9b7711f150057ffe7cd01291c1d'

let state: UpdateState = { status: 'idle' }
let listener: ((s: UpdateState) => void) | null = null
let downloadUrl: string | null = null
let file: string | null = null
let busy = false

function set(s: UpdateState): void {
  state = s
  listener?.(s)
}

export function onUpdateState(cb: (s: UpdateState) => void): void {
  listener = cb
}

export function updateState(): UpdateState {
  return state
}

/** 0.10.0 > 0.9.3; a trailing "-beta" counts as older than the plain version. */
export function newerThan(a: string, b: string): boolean {
  const parse = (v: string): number[] => v.replace(/^v/, '').split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : -1))
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x > y
  }
  return false
}

function assetName(): string | null {
  if (process.platform === 'darwin') return `Recast-mac-${process.arch === 'arm64' ? 'arm64' : 'x64'}.dmg`
  if (process.platform === 'win32') return 'Recast-Setup-win-x64.exe'
  return null
}

/** Quietly asks GitHub whether a newer version is out. */
export async function checkForUpdate(): Promise<UpdateState> {
  if (busy || state.status === 'downloading' || state.status === 'ready') return state
  const name = assetName()
  if (!name) return state
  try {
    const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Recast-Updater' }
    })
    if (!res.ok) throw new Error(`GitHub ${res.status}`)
    const rel = (await res.json()) as {
      tag_name: string
      body?: string
      draft?: boolean
      prerelease?: boolean
      assets: { name: string; size: number; browser_download_url: string }[]
    }
    const asset = rel.assets.find((a) => a.name === name)
    const version = rel.tag_name.replace(/^v/, '')
    if (rel.draft || rel.prerelease || !asset || !newerThan(version, app.getVersion())) {
      set({ status: 'none', current: app.getVersion() })
      return state
    }
    downloadUrl = asset.browser_download_url
    set({ status: 'available', version, size: asset.size, notes: (rel.body ?? '').slice(0, 1500) })
  } catch (err) {
    console.warn('[recast] update check failed', err)
    // offline or rate-limited: say nothing, try again later
    if (state.status !== 'available') set({ status: 'idle' })
  }
  return state
}

/** Downloads the installer next to the user's other downloads. */
export async function downloadUpdate(): Promise<UpdateState> {
  if (state.status !== 'available' && state.status !== 'error') return state
  if (!downloadUrl) return state
  const version = state.status === 'available' ? state.version : (state.version ?? '')
  const name = assetName()!
  busy = true
  const dest = join(app.getPath('downloads'), name.replace(/(\.\w+)$/, `-${version}$1`))
  const part = `${dest}.part`
  try {
    set({ status: 'downloading', version, progress: 0 })
    const res = await net.fetch(downloadUrl, { headers: { 'User-Agent': 'Recast-Updater' } })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    const total = Number(res.headers.get('content-length') ?? 0)
    await mkdir(dirname(dest), { recursive: true })
    const out = createWriteStream(part)
    const reader = res.body.getReader()
    let got = 0
    let last = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      got += value.byteLength
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
      const now = Date.now()
      if (total > 0 && now - last > 200) {
        last = now
        set({ status: 'downloading', version, progress: got / total })
      }
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())))
    if (total > 0 && got !== total) throw new Error('التحميل لم يكتمل')
    await rm(dest, { force: true })
    await rename(part, dest)
    file = dest
    set({ status: 'ready', version })
  } catch (err) {
    await rm(part, { force: true }).catch(() => undefined)
    set({ status: 'error', version, message: err instanceof Error ? err.message : String(err) })
  } finally {
    busy = false
  }
  return state
}

/** The installed Recast.app (…/Recast.app/Contents/MacOS/Recast → …/Recast.app). */
function bundlePath(): string {
  return dirname(dirname(dirname(app.getPath('exe'))))
}

const MAC_SCRIPT = `#!/bin/sh
# Recast updater: runs after Recast quits. $1 pid, $2 dmg, $3 app bundle, $4 cert root
PID="$1"; DMG="$2"; APP="$3"; ROOT="$4"
while kill -0 "$PID" 2>/dev/null; do sleep 0.3; done
MNT=$(mktemp -d /tmp/recast-update.XXXXXX)
manual() { hdiutil detach "$MNT" -quiet 2>/dev/null; open "$DMG"; exit 1; }
hdiutil attach "$DMG" -nobrowse -noautoopen -mountpoint "$MNT" -quiet || { open "$DMG"; exit 1; }
NEW="$MNT/Recast.app"
[ -d "$NEW" ] || manual
# only an app signed with Recast's own certificate replaces this one
codesign --verify --deep --strict -R="certificate root = H\\"$ROOT\\"" "$NEW" || manual
OLD="$APP.previous"
rm -rf "$OLD"
mv "$APP" "$OLD" || manual
if ditto "$NEW" "$APP"; then
  rm -rf "$OLD"
else
  rm -rf "$APP"; mv "$OLD" "$APP"; manual
fi
xattr -dr com.apple.quarantine "$APP" 2>/dev/null
hdiutil detach "$MNT" -quiet
rmdir "$MNT" 2>/dev/null
rm -f "$DMG"
open "$APP"
`

/** Quits Recast and installs what was downloaded. */
export async function installUpdate(): Promise<void> {
  if (state.status !== 'ready' || !file) return
  if (process.platform === 'darwin') {
    const script = join(app.getPath('temp'), `recast-update-${Date.now()}.sh`)
    await writeFile(script, MAC_SCRIPT, { mode: 0o755 })
    const log = join(app.getPath('logs'), 'update.log')
    await mkdir(dirname(log), { recursive: true })
    const { openSync } = await import('node:fs')
    const fd = openSync(log, 'a')
    spawn('/bin/sh', [script, String(process.pid), file, bundlePath(), CERT_ROOT], {
      detached: true,
      stdio: ['ignore', fd, fd]
    }).unref()
  } else {
    const err = await shell.openPath(file)
    if (err) {
      set({ status: 'error', version: state.version, message: err })
      return
    }
  }
  setTimeout(() => app.quit(), 300)
}
