import { shell, systemPreferences } from 'electron'
import type { PermissionState } from '@shared/types'

type MediaStatus = PermissionState['screen']

function mediaStatus(kind: 'screen' | 'microphone' | 'camera'): MediaStatus {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return 'granted'
  try {
    return systemPreferences.getMediaAccessStatus(kind) as MediaStatus
  } catch {
    return 'unknown'
  }
}

export function getPermissions(): PermissionState {
  return {
    platform: process.platform,
    screen: process.platform === 'darwin' ? mediaStatus('screen') : 'granted',
    microphone: mediaStatus('microphone'),
    camera: mediaStatus('camera'),
    accessibility:
      process.platform === 'darwin' ? systemPreferences.isTrustedAccessibilityClient(false) : true
  }
}

const MAC_PANES: Record<string, string> = {
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera'
}

/** Triggers the OS prompt when possible, otherwise opens the right settings pane. */
export async function requestPermission(
  kind: 'screen' | 'microphone' | 'camera' | 'accessibility'
): Promise<PermissionState> {
  if (process.platform === 'darwin') {
    if (kind === 'microphone' || kind === 'camera') {
      const status = mediaStatus(kind)
      if (status === 'not-determined') await systemPreferences.askForMediaAccess(kind)
      else if (status !== 'granted') await shell.openExternal(MAC_PANES[kind])
    } else if (kind === 'accessibility') {
      // Shows the system prompt the first time; afterwards open the pane directly.
      if (!systemPreferences.isTrustedAccessibilityClient(true)) {
        await shell.openExternal(MAC_PANES.accessibility)
      }
    } else if (kind === 'screen') {
      await shell.openExternal(MAC_PANES.screen)
    }
  } else if (process.platform === 'win32' && (kind === 'microphone' || kind === 'camera')) {
    await shell.openExternal(kind === 'microphone' ? 'ms-settings:privacy-microphone' : 'ms-settings:privacy-webcam')
  }
  return getPermissions()
}
