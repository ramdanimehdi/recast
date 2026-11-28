export function mediaUrl(sessionId: string, file: string): string {
  return `recast://media/${encodeURIComponent(sessionId)}/${encodeURIComponent(file)}`
}

export function formatTime(s: number, withFraction = false): string {
  if (!Number.isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  const base = `${m}:${String(sec).padStart(2, '0')}`
  return withFraction ? `${base}.${Math.floor((s % 1) * 10)}` : base
}
