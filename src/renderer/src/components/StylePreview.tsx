import type { BrandStyle } from '@shared/types'

export function backgroundCss(style: BrandStyle): string {
  const bg = style.background
  if (bg.kind === 'color' || bg.colors.length < 2) return bg.colors[0] ?? '#000'
  return `linear-gradient(${bg.angle}deg, ${bg.colors.join(', ')})`
}

/** Tiny visual of a brand template: background, padding, rounded frame, click ring colour. */
export function StylePreview({ style }: { style: BrandStyle }): React.JSX.Element {
  const pad = `${Math.max(style.padding * 100 * 1.3, 0)}%`
  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-lg" style={{ background: backgroundCss(style) }}>
      <div
        className="absolute bg-ink-200"
        style={{
          inset: pad,
          borderRadius: style.radius * 220,
          boxShadow: style.shadow ? `0 6px 18px rgba(0,0,0,${0.5 * style.shadow})` : undefined
        }}
      >
        <div className="flex gap-1 p-1.5">
          <span className="h-1 w-6 rounded bg-ink-400" />
          <span className="h-1 w-3 rounded bg-ink-300" />
        </div>
        <span
          className="absolute left-[60%] top-[55%] size-3 rounded-full border-2"
          style={{ borderColor: style.clickRingColor }}
        />
      </div>
    </div>
  )
}
