import { Component, type ReactNode } from 'react'

/**
 * Keeps one broken screen from blanking the whole window: shows what happened and a way back
 * to the home screen, where the recording is safe and can be opened again.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error): void {
    console.error('[recast] screen crashed', error)
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="grid h-full place-items-center p-8">
        <div className="max-w-md rounded-2xl border border-white/10 bg-ink-850 p-6 text-center">
          <div className="mb-2 text-lg font-bold">حدث خطأ في هذه الشاشة</div>
          <p className="mb-4 text-sm leading-relaxed text-ink-300">
            تسجيلك محفوظ ولم يضع منه شيء. ارجع إلى الشاشة الرئيسية وافتحه من جديد.
          </p>
          <p className="mb-5 break-words rounded-lg bg-ink-800 p-2 text-start text-xs text-ink-400" dir="ltr">
            {error.message}
          </p>
          <button
            className="rounded-lg bg-ember-500 px-5 py-2 text-sm font-bold text-white hover:bg-ember-400"
            onClick={() => {
              window.location.hash = '/home'
              window.location.reload()
            }}
          >
            الشاشة الرئيسية
          </button>
        </div>
      </div>
    )
  }
}
