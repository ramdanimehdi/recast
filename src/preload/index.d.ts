import type { RecastApi } from './index'

declare global {
  interface Window {
    recast: RecastApi
  }
}
