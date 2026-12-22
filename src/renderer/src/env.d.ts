/// <reference types="vite/client" />

import { type IPowerState } from '#src/shared/power-state-model'

declare global {
  interface Window {
    tmuxCompanion: {
      electronVersion: string
      getPowerState: () => IPowerState
      getVersion: () => Promise<string>
      openExternal: (url: string) => Promise<void>
      onPowerStateChanged: (callback: (powerState: IPowerState) => void) => () => void
      onSelectionChanged: (callback: (instanceId: string) => void) => () => void
      onSessionsChanged: (callback: (instanceId: string) => void) => () => void
      platform: string
      selectedInstanceId: string | null
      serverPort: number
      serverToken: string
      setSelectedInstance: (instanceId: string) => void
    }
  }
}
