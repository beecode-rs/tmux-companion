import { type SettingsRepo } from '#src/main/business/repo/settings-repo'
import { type ProcessService } from '#src/main/business/service/process-service'
import { type TmuxService } from '#src/main/business/service/tmux-service'
import { type IInstance } from '#src/shared/instance-model'
import { type ISessionInfo, type ISessionStatus } from '#src/shared/session-model'

const MIN_WORKING_MS = 2000

const PROCESS_TREE_TTL_MS = 10 * 1000

interface IParentPidSample {
  fetchedAtMs: number
  parentPids: Set<number>
}

interface ISessionActivity {
  bellAtMs: number | undefined
  hasBell: boolean
  hasRecentOutput: boolean
  isFinished: boolean
  isOpen: boolean
  isRunning: boolean
  outputChangedAtMs: number
  outputReportedAtMs: number
  workingSinceAtMs: number | undefined
}

interface ISessionState {
  activity: ISessionActivity
  status: ISessionStatus
}

export class SessionStatusService {
  protected readonly _activitiesByInstanceId = new Map<string, Map<string, ISessionActivity>>()

  protected readonly _parentPidsByInstanceId = new Map<string, IParentPidSample>()

  protected readonly _processService: ProcessService

  protected readonly _settingsRepo: SettingsRepo

  protected readonly _tmuxService: TmuxService

  constructor(params: { processService: ProcessService; settingsRepo: SettingsRepo; tmuxService: TmuxService }) {
    this._processService = params.processService
    this._settingsRepo = params.settingsRepo
    this._tmuxService = params.tmuxService
  }

  async listSessions(params: {
    clientTty: string | null
    instance: IInstance
    openSessionName?: string
  }): Promise<ISessionStatus[]> {
    const { clientTty, instance, openSessionName } = params
    const sessions = await this._tmuxService.listSessions({ clientTty, instance })
    const parentPids = await this._toParentPids({ instance })
    const settings = this._settingsRepo.getSettings()
    const nowAtMs = Date.now()
    const previousActivities = this._activitiesByInstanceId.get(instance.id)
    const states = sessions.map((session) => {
      return this._toState({
        idleMs: settings.sessionIdleMs,
        isOpen: session.name === openSessionName,
        isRunning: this._isRunning({ parentPids, session }),
        nowAtMs,
        previousActivity: previousActivities?.get(session.name),
        pulseMs: settings.sessionBellPulseMs,
        session,
        workingMs: settings.sessionWorkingMs,
      })
    })

    this._activitiesByInstanceId.set(
      instance.id,
      new Map(
        states.map((state) => {
          return [state.status.name, state.activity]
        }),
      ),
    )

    return states.map((state) => {
      return state.status
    })
  }

  removeInstance(params: { instanceId: string }): void {
    this._activitiesByInstanceId.delete(params.instanceId)
    this._parentPidsByInstanceId.delete(params.instanceId)
  }

  protected _isBellActive(params: { activity: ISessionActivity; nowAtMs: number; pulseMs: number }): boolean {
    if (params.activity.bellAtMs === undefined) {
      return false
    }

    return params.nowAtMs - params.activity.bellAtMs < params.pulseMs
  }

  protected _hasUnwatchedOutput(params: {
    previousActivity: ISessionActivity | undefined
    session: ISessionInfo
  }): boolean {
    const { previousActivity, session } = params

    if (previousActivity === undefined || previousActivity.isOpen) {
      return false
    }

    return session.lastOutputAtMs > previousActivity.outputReportedAtMs
  }

  protected _isRunning(params: { parentPids: Set<number>; session: ISessionInfo }): boolean {
    const { parentPids, session } = params

    if (session.hasForegroundCommand) {
      return true
    }

    return session.panePids.some((panePid) => {
      return parentPids.has(panePid)
    })
  }

  protected _toActivity(params: {
    isOpen: boolean
    isRunning: boolean
    nowAtMs: number
    previousActivity: ISessionActivity | undefined
    session: ISessionInfo
    workingMs: number
  }): ISessionActivity {
    const { isOpen, isRunning, nowAtMs, previousActivity, session, workingMs } = params
    const outputChangedAtMs = this._toOutputChangedAtMs({ nowAtMs, previousActivity, session })
    const hasRecentOutput = nowAtMs - outputChangedAtMs < workingMs
    const workingSinceAtMs = this._toWorkingSinceAtMs({ hasRecentOutput, outputChangedAtMs, previousActivity })

    return {
      bellAtMs: this._toBellAtMs({ nowAtMs, previousActivity, session }),
      hasBell: session.hasBell,
      hasRecentOutput,
      isFinished: this._toIsFinished({
        hasRecentOutput,
        isOpen,
        isRunning,
        outputChangedAtMs,
        previousActivity,
        session,
      }),
      isOpen,
      isRunning,
      outputChangedAtMs,
      outputReportedAtMs: session.lastOutputAtMs,
      workingSinceAtMs,
    }
  }

  protected _toBellAtMs(params: {
    nowAtMs: number
    previousActivity: ISessionActivity | undefined
    session: ISessionInfo
  }): number | undefined {
    const { nowAtMs, previousActivity, session } = params

    if (!session.hasBell || previousActivity === undefined) {
      return undefined
    }

    if (previousActivity.hasBell) {
      return previousActivity.bellAtMs
    }

    return nowAtMs
  }

  protected _toIsFinished(params: {
    hasRecentOutput: boolean
    isOpen: boolean
    isRunning: boolean
    outputChangedAtMs: number
    previousActivity: ISessionActivity | undefined
    session: ISessionInfo
  }): boolean {
    const { hasRecentOutput, isOpen, isRunning, outputChangedAtMs, previousActivity, session } = params

    if (isOpen || (isRunning && hasRecentOutput)) {
      return false
    }

    const isOutputWithoutProcess = !isRunning && previousActivity?.isRunning !== true

    if (isOutputWithoutProcess && (hasRecentOutput || previousActivity?.hasRecentOutput === true)) {
      return previousActivity?.isFinished ?? false
    }

    if (previousActivity?.hasRecentOutput !== true) {
      return this._hasUnwatchedOutput({ previousActivity, session }) || (previousActivity?.isFinished ?? false)
    }

    return outputChangedAtMs - (previousActivity.workingSinceAtMs ?? outputChangedAtMs) >= MIN_WORKING_MS
  }

  protected _toOutputChangedAtMs(params: {
    nowAtMs: number
    previousActivity: ISessionActivity | undefined
    session: ISessionInfo
  }): number {
    const { nowAtMs, previousActivity, session } = params

    if (previousActivity?.outputReportedAtMs === session.lastOutputAtMs) {
      return previousActivity.outputChangedAtMs
    }

    return Math.min(nowAtMs, session.lastOutputAtMs)
  }

  protected async _toParentPids(params: { instance: IInstance }): Promise<Set<number>> {
    const sample = this._parentPidsByInstanceId.get(params.instance.id)

    if (sample !== undefined && Date.now() - sample.fetchedAtMs < PROCESS_TREE_TTL_MS) {
      return sample.parentPids
    }

    const parentPids = await this._toFreshParentPids({ instance: params.instance })

    this._parentPidsByInstanceId.set(params.instance.id, { fetchedAtMs: Date.now(), parentPids })

    return parentPids
  }

  protected async _toFreshParentPids(params: { instance: IInstance }): Promise<Set<number>> {
    try {
      return new Set(await this._processService.listParentPids({ instance: params.instance }))
    } catch {
      return new Set()
    }
  }

  protected _toState(params: {
    idleMs: number
    isOpen: boolean
    isRunning: boolean
    nowAtMs: number
    previousActivity: ISessionActivity | undefined
    pulseMs: number
    session: ISessionInfo
    workingMs: number
  }): ISessionState {
    const { idleMs, isOpen, isRunning, nowAtMs, previousActivity, pulseMs, session, workingMs } = params
    const activity = this._toActivity({ isOpen, isRunning, nowAtMs, previousActivity, session, workingMs })
    const isIdle = !isRunning && nowAtMs - activity.outputChangedAtMs >= idleMs

    return {
      activity,
      status: {
        ...session,
        isBellActive: this._isBellActive({ activity, nowAtMs, pulseMs }),
        isFinished: activity.isFinished,
        isIdle,
        isRunning,
        isWorking: isRunning && activity.hasRecentOutput,
      },
    }
  }

  protected _toWorkingSinceAtMs(params: {
    hasRecentOutput: boolean
    outputChangedAtMs: number
    previousActivity: ISessionActivity | undefined
  }): number | undefined {
    const { hasRecentOutput, outputChangedAtMs, previousActivity } = params

    if (!hasRecentOutput) {
      return undefined
    }

    if (previousActivity?.hasRecentOutput === true && previousActivity.workingSinceAtMs !== undefined) {
      return previousActivity.workingSinceAtMs
    }

    return outputChangedAtMs
  }
}
