// Renders build/icon.png (1024×1024) from an SVG using Electron offscreen rendering.
// Run: npx electron scripts/make-icon.cjs
const { app, BrowserWindow } = require('electron')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1A1A2E"/><stop offset="1" stop-color="#1A7A6E"/>
    </linearGradient>
    <linearGradient id="ember" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#F27A2B"/><stop offset="1" stop-color="#C9520A"/>
    </linearGradient>
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#bg)"/>
  <rect x="232" y="292" width="560" height="380" rx="42" fill="#F3F1EC"/>
  <rect x="272" y="336" width="210" height="22" rx="11" fill="#A6A6BD"/>
  <rect x="272" y="382" width="320" height="22" rx="11" fill="#D4D4E2"/>
  <rect x="272" y="428" width="260" height="22" rx="11" fill="#D4D4E2"/>
  <rect x="452" y="672" width="120" height="58" fill="#F3F1EC"/>
  <rect x="372" y="722" width="280" height="34" rx="17" fill="#F3F1EC"/>
  <circle cx="640" cy="560" r="118" fill="url(#ember)"/>
  <circle cx="640" cy="560" r="150" fill="none" stroke="#E8610A" stroke-opacity="0.45" stroke-width="16"/>
  <circle cx="640" cy="560" r="46" fill="#FFFFFF"/>
</svg>`

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true,
    webPreferences: { offscreen: true } })
  await win.loadURL('data:text/html,' + encodeURIComponent(
    `<html><body style="margin:0;background:transparent">${svg}</body></html>`))
  await new Promise((r) => setTimeout(r, 400))
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 })
  const out = join(__dirname, '..', 'build', 'icon.png')
  writeFileSync(out, img.resize({ width: 1024, height: 1024 }).toPNG())
  console.log('wrote', out, img.getSize())
  app.quit()
})
