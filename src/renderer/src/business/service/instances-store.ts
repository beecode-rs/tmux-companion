import { useSyncExternalStore } from 'react'

import { type ActivityStore, activityStore } from '#src/renderer/src/business/service/activity-store'
import { ApiClient } from '#src/renderer/src/business/service/api-client'
import { type BlinkCapStore, blinkCapStore } from '#src/renderer/src/business/service/blink-cap-store'
import { instancesPollService } from '#src/renderer/src/business/service/instances-poll-service'
import { type SessionEventsMode } from '#src/shared/api-model'
import { type IInstance } from '#src/shared/instance-model'
import { type ISessionStatus } from '#src/shared/session-model'
import { type IAppSettings } from '#src/shared/settings-model'
import { type TerminalMode } from '#src/shared/terminal-mode-model'
import { terminalModeUtil } from '#src/shared/terminal-mode-util'

const INSTANCES_POLL_INTERVAL_MS = 2000

const SESSIONS_TICK_INTERVAL_MS = 1000

const TICK_TOLERANCE_MS = 100

type IActivitySource = Pick<ActivityStore, 'getState' | 'subscribe'>

type IBlinkCapSink = Pick<BlinkCapStore, 'forget' | 'observe'>

interface IPollRecord {
  appliedSequence: number
  failureCount: number
  lastRefreshedAtMs: number
  pendingCount: number
}

export interface ISessionsSnapshot {
  events: SessionEventsMode
  sessions: ISessionStatus[]
}

export type InstanceTerminalRequest = 'disconnect' | 'dispose'

export type IInstanceTerminalController = (params: { instanceId: string; request: InstanceTerminalRequest }) => void

export interface IInstancesStoreApi {
  connectedInstanceIds: string[]
  instances: IInstance[]
  selectedInstanceId: string | null
  settings: IAppSettings | null
  snapshotsByInstanceId: Record<string, ISessionsSnapshot>
  terminalEpoch: number
  terminalMode: TerminalMode
  connectInstance: (params: { instanceId: string }) => void
  disconnectInstance: (params: { instanceId: string }) => Promise<void>
  reloadInstance: (params: { instanceId: string }) => Promise<void>
  registerTerminalController: (controller: IInstanceTerminalController) => () => void
  selectInstance: (instanceId: string) => void
  selectInstanceMachine: (instanceId: string) => void
  handleTmuxExit: (params: { instanceId: string }) => Promise<void>
  refresh: (params: { instanceId: string }) => Promise<ISessionsSnapshot | null>
  refreshInstances: () => Promise<void>
  refreshSettings: () => Promise<void>
  setExpandedInstanceIds: (instanceIds: string[]) => void
  setInstanceConnected: (params: { instanceId: string; isConnected: boolean }) => void
}

interface IInstancesStoreState {
  connectedInstanceIds: string[]
  instances: IInstance[]
  selectedInstanceId: string | null
  settings: IAppSettings | null
  snapshotsByInstanceId: Record<string, ISessionsSnapshot>
  terminalEpoch: number
  terminalMode: TerminalMode
}

export class InstancesStore {
  protected readonly _listeners = new Set<() => void>()
  protected _expandedInstanceIds: string[] | null = null
  protected _instancesIntervalId: ReturnType<typeof setInterval> | null = null
  protected _isActive = true
  protected _isOnBattery = false
  protected _latestRefreshSequence = 0
  protected readonly _pollRecordsByInstanceId = new Map<string, IPollRecord>()
  protected _polledInstanceIds = new Set<string>()
  protected _sessionsIntervalId: ReturnType<typeof setInterval> | null = null
  protected _state: IInstancesStoreState = {
    connectedInstanceIds: [],
    instances: [],
    selectedInstanceId: null,
    settings: null,
    snapshotsByInstanceId: {},
    terminalEpoch: 0,
    terminalMode: 'tmux',
  }

  protected _terminalController: IInstanceTerminalController | null = null

  protected _unsubscribeActivity: (() => void) | undefined

  protected _unsubscribeSessionsChanged: (() => void) | null = null

  protected _unsubscribeSelectionChanged: (() => void) | null = null

  protected readonly _activitySource: IActivitySource

  protected readonly _blinkCap: IBlinkCapSink

  constructor(
    params: { activitySource: IActivitySource; blinkCap: IBlinkCapSink } = {
      activitySource: activityStore,
      blinkCap: blinkCapStore,
    },
  ) {
    const { activitySource, blinkCap } = params

    this._activitySource = activitySource
    this._blinkCap = blinkCap
  }

  readonly getSnapshot = (): IInstancesStoreState => {
    return this._state
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this._listeners.add(listener)

    if (this._listeners.size === 1) {
      this._startPolling()
    }

    return () => {
      this._listeners.delete(listener)

      if (this._listeners.size === 0) {
        this._stopPolling()
      }
    }
  }

  readonly refresh = async (params: { instanceId: string }): Promise<ISessionsSnapshot | null> => {
    const { instanceId } = params
    const record = this._toPollRecord({ instanceId })
    const sequence = ++this._latestRefreshSequence

    record.lastRefreshedAtMs = Date.now()
    record.pendingCount += 1

    try {
      const response = await new ApiClient().listSessions({
        instanceId,
        openSessionName: this._toOpenSessionName({ instanceId }),
      })
      const snapshot: ISessionsSnapshot = { events: response.events, sessions: response.sessions }

      if (this._pollRecordsByInstanceId.get(instanceId) !== record || sequence < record.appliedSequence) {
        return this._state.snapshotsByInstanceId[instanceId] ?? null
      }

      record.appliedSequence = sequence
      record.failureCount = 0
      this._setSnapshot({ instanceId, snapshot })

      return snapshot
    } catch {
      if (sequence > record.appliedSequence) {
        record.failureCount += 1
      }

      return null
    } finally {
      record.pendingCount -= 1
    }
  }

  readonly refreshInstances = async (): Promise<void> => {
    try {
      const response = await new ApiClient().listInstances()

      if (this._isDeepEqual({ next: response.instances, previous: this._state.instances })) {
        return
      }

      const instances = response.instances
      const instanceIds = instances.map((instance) => {
        return instance.id
      })
      const selectedInstanceId = this._toResolvedSelectedInstanceId({ instances })
      const snapshotsByInstanceId = this._toPrunedSnapshots({ instanceIds })

      this._pruneInstanceBookkeeping({ instanceIds })
      this._setState({
        connectedInstanceIds: this._toPrunedConnectedInstanceIds({ instanceIds }),
        instances,
        selectedInstanceId,
        snapshotsByInstanceId,
      })
      this._rebuildPolledInstanceIds()
    } catch {
      return
    }
  }

  readonly refreshSettings = async (): Promise<void> => {
    try {
      const settings = await new ApiClient().getSettings()

      if (this._isDeepEqual({ next: settings, previous: this._state.settings })) {
        return
      }

      this._setState({ settings })
    } catch {
      return
    }
  }

  readonly connectInstance = (params: { instanceId: string }): void => {
    this._select({ instanceId: params.instanceId, mode: 'tmux' })
  }

  readonly disconnectInstance = async (params: { instanceId: string }): Promise<void> => {
    this._teardownTerminalSessions({ instanceId: params.instanceId, request: 'disconnect' })
    await new ApiClient().disconnectInstance({ id: params.instanceId })
  }

  readonly reloadInstance = async (params: { instanceId: string }): Promise<void> => {
    this._teardownTerminalSessions({ instanceId: params.instanceId, request: 'dispose' })
    await new ApiClient().disconnectInstance({ id: params.instanceId })
    this._select({ instanceId: params.instanceId, mode: 'tmux' })
  }

  readonly registerTerminalController = (controller: IInstanceTerminalController): (() => void) => {
    this._terminalController = controller

    return () => {
      if (this._terminalController === controller) {
        this._terminalController = null
      }
    }
  }

  readonly selectInstance = (instanceId: string): void => {
    this._select({ instanceId, mode: 'tmux' })
  }

  readonly selectInstanceMachine = (instanceId: string): void => {
    this._select({ instanceId, mode: 'machine' })
  }

  readonly handleTmuxExit = async (params: { instanceId: string }): Promise<void> => {
    if (!this._isSelectedTmuxInstance({ instanceId: params.instanceId })) {
      return
    }

    const snapshot = await this.refresh({ instanceId: params.instanceId })

    if (snapshot === null) {
      return
    }

    if (!this._isSelectedTmuxInstance({ instanceId: params.instanceId })) {
      return
    }

    const fallbackMode = terminalModeUtil.toFallbackMode({ mode: 'tmux', sessions: snapshot.sessions })

    if (fallbackMode === null) {
      return
    }

    this._select({ instanceId: params.instanceId, mode: fallbackMode })
  }

  readonly setExpandedInstanceIds = (instanceIds: string[]): void => {
    const nextIds = [...instanceIds].sort()

    if (this._isDeepEqual({ next: nextIds, previous: this._expandedInstanceIds })) {
      return
    }

    const previousIds = this._expandedInstanceIds

    this._expandedInstanceIds = nextIds
    this._rebuildPolledInstanceIds()

    if (previousIds === null) {
      return
    }

    nextIds
      .filter((instanceId) => {
        return !previousIds.includes(instanceId)
      })
      .forEach((instanceId) => {
        void this.refresh({ instanceId })
      })
  }

  readonly setInstanceConnected = (params: { instanceId: string; isConnected: boolean }): void => {
    const isListed = this._state.connectedInstanceIds.includes(params.instanceId)

    if (params.isConnected === isListed) {
      return
    }

    this._setState({ connectedInstanceIds: this._toNextConnectedInstanceIds(params) })
  }

  protected _handleSelectionChanged(params: { instanceId: string }): void {
    this._select({ instanceId: params.instanceId, mode: 'tmux' })
  }

  protected _select(params: { instanceId: string; mode: TerminalMode }): void {
    const nextTerminalEpoch = this._state.terminalEpoch + 1

    if (this._state.selectedInstanceId === params.instanceId && this._state.terminalMode === params.mode) {
      this._setState({ terminalEpoch: nextTerminalEpoch })

      return
    }

    this._setState({
      selectedInstanceId: params.instanceId,
      terminalEpoch: nextTerminalEpoch,
      terminalMode: params.mode,
    })
    window.tmuxCompanion.setSelectedInstance(params.instanceId)
    this._rebuildPolledInstanceIds()
    void this.refresh({ instanceId: params.instanceId })
  }

  protected _handleSessionsChanged(params: { instanceId: string }): void {
    if (!this._polledInstanceIds.has(params.instanceId)) {
      return
    }

    void this.refresh({ instanceId: params.instanceId })
  }

  protected _isDeepEqual(params: { next: unknown; previous: unknown }): boolean {
    return JSON.stringify(params.next) === JSON.stringify(params.previous)
  }

  protected _isSelectedTmuxInstance(params: { instanceId: string }): boolean {
    return this._state.selectedInstanceId === params.instanceId && this._state.terminalMode === 'tmux'
  }

  protected _pollSessions(): void {
    const nowMs = Date.now()

    this._polledInstanceIds.forEach((instanceId) => {
      if (!this._isPollDue({ instanceId, nowMs })) {
        return
      }

      void this.refresh({ instanceId })
    })
  }

  protected _isPollDue(params: { instanceId: string; nowMs: number }): boolean {
    const { instanceId, nowMs } = params
    const record = this._toPollRecord({ instanceId })

    if (record.pendingCount > 0) {
      return false
    }

    const intervalMs = instancesPollService.resolvePollIntervalMs({
      failureCount: record.failureCount,
      isFast: this._isFastPolled({ instanceId }),
      isOnBattery: this._isOnBattery,
    })

    return nowMs - record.lastRefreshedAtMs >= intervalMs - TICK_TOLERANCE_MS
  }

  protected _isFastPolled(params: { instanceId: string }): boolean {
    const { instanceId } = params

    if (this._expandedInstanceIds === null || this._state.selectedInstanceId === instanceId) {
      return true
    }

    return this._expandedInstanceIds.includes(instanceId)
  }

  protected _toPollRecord(params: { instanceId: string }): IPollRecord {
    const { instanceId } = params
    const existingRecord = this._pollRecordsByInstanceId.get(instanceId)

    if (existingRecord !== undefined) {
      return existingRecord
    }

    const record: IPollRecord = { appliedSequence: 0, failureCount: 0, lastRefreshedAtMs: 0, pendingCount: 0 }

    this._pollRecordsByInstanceId.set(instanceId, record)

    return record
  }

  protected _pruneInstanceBookkeeping(params: { instanceIds: string[] }): void {
    const { instanceIds } = params
    const knownInstanceIds = new Set([
      ...this._pollRecordsByInstanceId.keys(),
      ...Object.keys(this._state.snapshotsByInstanceId),
    ])

    knownInstanceIds.forEach((instanceId) => {
      if (instanceIds.includes(instanceId)) {
        return
      }

      this._pollRecordsByInstanceId.delete(instanceId)
      this._blinkCap.forget({ instanceId })
    })
  }

  protected async _loadSessions(): Promise<void> {
    await this.refreshInstances()
    await Promise.all(
      [...this._polledInstanceIds].map((instanceId) => {
        return this.refresh({ instanceId })
      }),
    )
  }

  protected readonly _handleActivityChange = (): void => {
    const { isActive, isOnBattery } = this._activitySource.getState()
    const isPreviouslyActive = this._isActive
    const isPreviouslyOnBattery = this._isOnBattery

    this._isActive = isActive
    this._isOnBattery = isOnBattery

    if (!isActive) {
      this._clearIntervals()

      return
    }

    if (!isPreviouslyActive) {
      this._resetFailureCounts()
      void this._loadSessions()
      this._startIntervals()

      return
    }

    if (isPreviouslyOnBattery !== isOnBattery) {
      this._clearIntervals()
      this._startIntervals()
    }
  }

  protected _resetFailureCounts(): void {
    this._pollRecordsByInstanceId.forEach((record) => {
      record.failureCount = 0
    })
  }

  protected _startIntervals(): void {
    const factor = instancesPollService.resolveBatteryFactor({ isOnBattery: this._isOnBattery })

    this._instancesIntervalId = setInterval(() => {
      void this.refreshInstances()
    }, INSTANCES_POLL_INTERVAL_MS * factor)

    this._sessionsIntervalId = setInterval(() => {
      this._pollSessions()
    }, SESSIONS_TICK_INTERVAL_MS * factor)
  }

  protected _clearIntervals(): void {
    if (this._instancesIntervalId !== null) {
      clearInterval(this._instancesIntervalId)
      this._instancesIntervalId = null
    }

    if (this._sessionsIntervalId !== null) {
      clearInterval(this._sessionsIntervalId)
      this._sessionsIntervalId = null
    }
  }

  protected _rebuildPolledInstanceIds(): void {
    this._polledInstanceIds = new Set(
      this._state.instances.map((instance) => {
        return instance.id
      }),
    )
  }

  protected _setSnapshot(params: { instanceId: string; snapshot: ISessionsSnapshot }): void {
    const { instanceId, snapshot } = params
    const previous = this._state.snapshotsByInstanceId[instanceId]

    if (previous !== undefined && this._isDeepEqual({ next: snapshot, previous })) {
      return
    }

    this._blinkCap.observe({ instanceId, sessions: snapshot.sessions })
    this._setState({
      snapshotsByInstanceId: { ...this._state.snapshotsByInstanceId, [instanceId]: snapshot },
    })
  }

  protected _setState(update: Partial<IInstancesStoreState>): void {
    this._state = { ...this._state, ...update }

    this._listeners.forEach((listener) => {
      listener()
    })
  }

  protected _teardownTerminalSessions(params: { instanceId: string; request: InstanceTerminalRequest }): void {
    this._terminalController?.({ instanceId: params.instanceId, request: params.request })
    this.setInstanceConnected({ instanceId: params.instanceId, isConnected: false })
  }

  protected _startPolling(): void {
    this._unsubscribeActivity = this._activitySource.subscribe(this._handleActivityChange)

    const { isActive, isOnBattery } = this._activitySource.getState()

    this._isActive = isActive
    this._isOnBattery = isOnBattery

    void this._loadSessions()
    void this.refreshSettings()

    this._unsubscribeSessionsChanged = window.tmuxCompanion.onSessionsChanged((instanceId: string) => {
      this._handleSessionsChanged({ instanceId })
    })

    this._unsubscribeSelectionChanged = window.tmuxCompanion.onSelectionChanged((instanceId: string) => {
      this._handleSelectionChanged({ instanceId })
    })

    if (isActive) {
      this._startIntervals()
    }
  }

  protected _stopPolling(): void {
    this._unsubscribeActivity?.()
    this._unsubscribeActivity = undefined
    this._clearIntervals()

    if (this._unsubscribeSessionsChanged !== null) {
      this._unsubscribeSessionsChanged()
      this._unsubscribeSessionsChanged = null
    }

    if (this._unsubscribeSelectionChanged !== null) {
      this._unsubscribeSelectionChanged()
      this._unsubscribeSelectionChanged = null
    }
  }

  protected _toNextConnectedInstanceIds(params: { instanceId: string; isConnected: boolean }): string[] {
    if (params.isConnected) {
      return [...this._state.connectedInstanceIds, params.instanceId].sort()
    }

    return this._state.connectedInstanceIds.filter((instanceId) => {
      return instanceId !== params.instanceId
    })
  }

  protected _toPrunedConnectedInstanceIds(params: { instanceIds: string[] }): string[] {
    return this._state.connectedInstanceIds.filter((instanceId) => {
      return params.instanceIds.includes(instanceId)
    })
  }

  protected _toPrunedSnapshots(params: { instanceIds: string[] }): Record<string, ISessionsSnapshot> {
    return Object.entries(this._state.snapshotsByInstanceId).reduce<Record<string, ISessionsSnapshot>>(
      (accumulator, [instanceId, snapshot]) => {
        if (!params.instanceIds.includes(instanceId)) {
          return accumulator
        }

        return { ...accumulator, [instanceId]: snapshot }
      },
      {},
    )
  }

  protected _toOpenSessionName(params: { instanceId: string }): string | undefined {
    const isOpenInstance = this._state.selectedInstanceId === params.instanceId && this._state.terminalMode === 'tmux'

    if (!isOpenInstance) {
      return undefined
    }

    const openSession = (this._state.snapshotsByInstanceId[params.instanceId]?.sessions ?? []).find((session) => {
      return session.active
    })

    return openSession?.name
  }

  protected _toResolvedSelectedInstanceId(params: { instances: IInstance[] }): string | null {
    const instanceIds = params.instances.map((instance) => instance.id)

    if (this._state.selectedInstanceId !== null && instanceIds.includes(this._state.selectedInstanceId)) {
      return this._state.selectedInstanceId
    }

    const savedInstanceId = window.tmuxCompanion.selectedInstanceId

    if (savedInstanceId !== null && instanceIds.includes(savedInstanceId)) {
      return savedInstanceId
    }

    return instanceIds[0] ?? null
  }
}

const instancesStore = new InstancesStore()

export const useInstances = (): IInstancesStoreApi => {
  const state = useSyncExternalStore(instancesStore.subscribe, instancesStore.getSnapshot)

  return {
    connectedInstanceIds: state.connectedInstanceIds,
    connectInstance: instancesStore.connectInstance,
    disconnectInstance: instancesStore.disconnectInstance,
    handleTmuxExit: instancesStore.handleTmuxExit,
    instances: state.instances,
    refresh: instancesStore.refresh,
    refreshInstances: instancesStore.refreshInstances,
    refreshSettings: instancesStore.refreshSettings,
    registerTerminalController: instancesStore.registerTerminalController,
    reloadInstance: instancesStore.reloadInstance,
    selectedInstanceId: state.selectedInstanceId,
    selectInstance: instancesStore.selectInstance,
    selectInstanceMachine: instancesStore.selectInstanceMachine,
    setExpandedInstanceIds: instancesStore.setExpandedInstanceIds,
    setInstanceConnected: instancesStore.setInstanceConnected,
    settings: state.settings,
    snapshotsByInstanceId: state.snapshotsByInstanceId,
    terminalEpoch: state.terminalEpoch,
    terminalMode: state.terminalMode,
  }
}
