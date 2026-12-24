import { useEffect, useState } from 'react'
import { Home } from './screens/Home'
import { Editor } from './screens/Editor'
import { ControlBar } from './screens/ControlBar'
import { CameraBubble } from './screens/CameraBubble'
import { Prompter } from './screens/Prompter'
import { SelfTest } from './screens/SelfTest'
import { SegTest } from './screens/SegTest'
import { SilTest } from './screens/SilTest'
import { ErrorBoundary } from './components/ErrorBoundary'

function useHashRoute(): string {
  const [hash, setHash] = useState(() => window.location.hash.replace(/^#\/?/, ''))
  useEffect(() => {
    const on = (): void => setHash(window.location.hash.replace(/^#\/?/, ''))
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return hash
}

export function navigate(route: string): void {
  window.location.hash = `/${route}`
}

export function App(): React.JSX.Element {
  const route = useHashRoute()
  if (route === 'control') return <ControlBar />
  if (route === 'bubble') return <CameraBubble />
  if (route === 'prompter') return <Prompter />
  if (route === 'selftest') return <SelfTest />
  if (route.startsWith('segtest/')) return <SegTest sessionId={decodeURIComponent(route.slice(8))} />
  if (route.startsWith('siltest/')) return <SilTest sessionId={decodeURIComponent(route.slice(8))} />
  if (route.startsWith('editor/'))
    return (
      <ErrorBoundary key={route}>
        <Editor sessionId={decodeURIComponent(route.slice(7))} />
      </ErrorBoundary>
    )
  return (
    <ErrorBoundary>
      <Home />
    </ErrorBoundary>
  )
}
