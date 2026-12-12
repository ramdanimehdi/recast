import '@fontsource/tajawal/400.css'
import '@fontsource/tajawal/500.css'
import '@fontsource/tajawal/700.css'
import '@fontsource/tajawal/800.css'
// caption fonts (bundled so exports look the same everywhere)
import '@fontsource/cairo/600.css'
import '@fontsource/cairo/900.css'
import '@fontsource/almarai/400.css'
import '@fontsource/almarai/800.css'
import '@fontsource/changa/500.css'
import '@fontsource/changa/800.css'
import '@fontsource/readex-pro/400.css'
import '@fontsource/readex-pro/700.css'
import '@fontsource/lalezar/400.css'
import '@fontsource/el-messiri/700.css'
import '@fontsource/reem-kufi/700.css'
import '@fontsource/lemonada/700.css'
import '@fontsource/marhey/700.css'
import '@fontsource/rakkas/400.css'
import '@fontsource/amiri/700.css'
import '@fontsource/aref-ruqaa/700.css'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
