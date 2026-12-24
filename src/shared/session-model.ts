export interface ISessionInfo {
  active: boolean
  hasBell: boolean
  hasForegroundCommand: boolean
  isAttachedByApp: boolean
  isAttachedElsewhere: boolean
  lastOutputAtMs: number
  name: string
  panePids: number[]
  windows: number
}

export interface ISessionStatus extends ISessionInfo {
  isBellActive: boolean
  isFinished: boolean
  isIdle: boolean
  isRunning: boolean
  isWorking: boolean
}
