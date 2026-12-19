export interface IAppSettings {
  confirmBeforeKill: boolean
  ghosttyThemeImport: boolean
  hotkeyAccelerator: string
  hotkeyEnabled: boolean
  launchTemplates: Record<string, string>
  selectedTerminal: string | null
  sessionBellPulseMs: number
  sessionIdleMs: number
  sessionWorkingMs: number
}

export interface IWindowState {
  bounds?: IWindowStateBounds
  selectedInstanceId: string | null
}

export interface IWindowStateBounds {
  height: number
  width: number
  x: number
  y: number
}
