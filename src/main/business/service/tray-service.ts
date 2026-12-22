import { Menu, type MenuItemConstructorOptions, type NativeImage, Tray, app, nativeImage, nativeTheme } from 'electron'

import { type SettingsRepo } from '#src/main/business/repo/settings-repo'
import { type ControlModeService } from '#src/main/business/service/control-mode-service'
import { type PowerStateService } from '#src/main/business/service/power-state-service'
import { type PtyService } from '#src/main/business/service/pty-service'
import { type TmuxService } from '#src/main/business/service/tmux-service'
import { type ITrayIconColor, trayIconUtil } from '#src/main/business/service/tray-icon-util'
import { trayRefreshUtil } from '#src/main/business/service/tray-refresh-util'
import { type IInstance } from '#src/shared/instance-model'
import { type IPowerState } from '#src/shared/power-state-model'
import { type ISessionInfo } from '#src/shared/session-model'

const TRAY_ICON_DARK_THEME_COLOR_RGB: ITrayIconColor = [255, 255, 255]

const TRAY_ICON_DEV_COLOR_RGB: ITrayIconColor = [34, 197, 94]

const TRAY_ICON_PNG_16_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHElEQVR4nGNgGHbg/6gh1DeEIgOGmeb/WPBwAQC1rw7yUlwt0AAAAABJRU5ErkJggg=='

const TRAY_ICON_PNG_32_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAQklEQVR4nO3PsQ0AIAzEwOy/dGj4EonOoPikr+NUSTrrvbkBgYfgAYGH4AGBh+ABgYcYgAX4OcbPnz/cl/snQJphAT92O8XjOuTQAAAAAElFTkSuQmCC'

const TRAY_REFRESH_DEBOUNCE_MS = 250

const TRAY_SAFETY_INTERVAL_BATTERY_MS = 60000

const TRAY_SAFETY_INTERVAL_MS = 30000

export type ITrayActivateSessionCallback = (params: { instanceId: string }) => void

export type ITrayFocusWindowCallback = () => void

export type ITraySessionSwitchedCallback = (params: { instanceId: string }) => void

interface ITrayInstanceSessions {
  instance: IInstance
  sessions: ISessionInfo[] | null
}

interface ITrayCachedSessions {
  connectionKey: string
  sessions: ISessionInfo[] | null
}

interface ITrayPendingRefresh {
  instanceIds: Set<string>
  isSafetyRefresh: boolean
}

export class TrayService {
  protected readonly _appTitle: string

  protected readonly _controlModeService: ControlModeService

  protected readonly _isDev: boolean

  protected readonly _onActivateSession: ITrayActivateSessionCallback

  protected readonly _onFocusWindow: ITrayFocusWindowCallback

  protected readonly _onSessionSwitched: ITraySessionSwitchedCallback

  protected readonly _powerStateService: PowerStateService

  protected readonly _ptyService: PtyService

  protected readonly _settingsRepo: SettingsRepo

  protected readonly _tmuxService: TmuxService

  protected _cachedSessions = new Map<string, ITrayCachedSessions>()

  protected _isPaused = false

  protected _isRefreshing = false

  protected _isStopped = true

  protected _menuSignature: string | undefined

  protected _pendingRefresh: ITrayPendingRefresh = { instanceIds: new Set(), isSafetyRefresh: false }

  protected _pollIntervalId: ReturnType<typeof setInterval> | null = null

  protected _refreshTimeoutId: ReturnType<typeof setTimeout> | null = null

  protected _tray: Tray | null = null

  protected _unsubscribeInstancesChange: (() => void) | undefined

  protected _unsubscribePowerChange: (() => void) | undefined

  protected _unsubscribeRefresh: (() => void) | null = null

  protected _unsubscribeThemeChange: (() => void) | null = null

  constructor(params: {
    appTitle: string
    controlModeService: ControlModeService
    isDev: boolean
    onActivateSession: ITrayActivateSessionCallback
    onFocusWindow: ITrayFocusWindowCallback
    onSessionSwitched: ITraySessionSwitchedCallback
    powerStateService: PowerStateService
    ptyService: PtyService
    settingsRepo: SettingsRepo
    tmuxService: TmuxService
  }) {
    this._appTitle = params.appTitle
    this._controlModeService = params.controlModeService
    this._isDev = params.isDev
    this._onActivateSession = params.onActivateSession
    this._onFocusWindow = params.onFocusWindow
    this._onSessionSwitched = params.onSessionSwitched
    this._powerStateService = params.powerStateService
    this._ptyService = params.ptyService
    this._settingsRepo = params.settingsRepo
    this._tmuxService = params.tmuxService
  }

  start(): void {
    if (!this._isStopped) {
      return
    }

    this._isStopped = false

    const tray = new Tray(this._toTrayImage())

    tray.setToolTip(this._appTitle)
    tray.setContextMenu(Menu.buildFromTemplate([]))
    this._tray = tray

    const onThemeUpdated = (): void => {
      this._refreshImage()
    }

    nativeTheme.on('updated', onThemeUpdated)

    this._unsubscribeThemeChange = () => {
      nativeTheme.off('updated', onThemeUpdated)
    }

    this._unsubscribeRefresh = this._controlModeService.onRefresh({
      callback: (instanceId) => {
        this._requestInstanceRefresh({ instanceId })
      },
    })

    this._unsubscribeInstancesChange = this._settingsRepo.onInstancesChange({
      callback: () => {
        this._requestSafetyRefresh()
      },
    })

    this._unsubscribePowerChange = this._powerStateService.onChange({
      callback: (powerState) => {
        this._handlePowerStateChange({ powerState })
      },
    })

    const powerState = this._powerStateService.getState()

    this._isPaused = powerState.isPaused
    this._restartPollInterval({ powerState })

    void this._refresh()
  }

  stop(): void {
    if (this._isStopped) {
      return
    }

    this._isStopped = true

    this._clearPollInterval()
    this._unsubscribeInstancesChange?.()
    this._unsubscribePowerChange?.()
    this._cachedSessions = new Map()
    this._menuSignature = undefined
    this._pendingRefresh = { instanceIds: new Set(), isSafetyRefresh: false }

    if (this._refreshTimeoutId !== null) {
      clearTimeout(this._refreshTimeoutId)
      this._refreshTimeoutId = null
    }

    if (this._unsubscribeRefresh !== null) {
      this._unsubscribeRefresh()
      this._unsubscribeRefresh = null
    }

    if (this._unsubscribeThemeChange !== null) {
      this._unsubscribeThemeChange()
      this._unsubscribeThemeChange = null
    }

    if (this._tray !== null) {
      this._tray.destroy()
      this._tray = null
    }
  }

  async listMenuLabelsForSmoke(): Promise<string[]> {
    const instanceSessions = await Promise.all(
      this._settingsRepo.getInstances().map(async (instance) => {
        return await this._toInstanceSessions({ instance })
      }),
    )

    return instanceSessions.reduce<string[]>(
      (labels, entry) => {
        return [
          ...labels,
          entry.instance.label,
          ...(entry.sessions?.map((session) => {
            return session.name
          }) ?? ['No sessions']),
          'New Session',
        ]
      },
      ['Focus Window', 'Quit'],
    )
  }

  async activateSession(params: { instanceId: string; name: string }): Promise<void> {
    try {
      await this._handleActivateSession({ instanceId: params.instanceId, name: params.name })
    } catch {
      return
    }
  }

  protected async _handleActivateSession(params: { instanceId: string; name: string }): Promise<void> {
    const instance = this._toInstance({ instanceId: params.instanceId })

    this._onActivateSession({ instanceId: params.instanceId })

    const isSwitched = await this._ptyService.attachSession({
      instance,
      name: params.name,
    })

    if (isSwitched) {
      this._settingsRepo.setLastSession({ fullSessionName: params.name, instanceId: params.instanceId })
    }

    this._onSessionSwitched({ instanceId: params.instanceId })
    this._requestInstanceRefresh({ instanceId: params.instanceId })
  }

  protected async _handleCreateSession(params: { instance: IInstance }): Promise<void> {
    try {
      const name = await this._tmuxService.createSession({ instance: params.instance })
      const isSwitched = await this._ptyService.attachSession({ instance: params.instance, name })

      if (isSwitched) {
        this._settingsRepo.setLastSession({ fullSessionName: name, instanceId: params.instance.id })
        this._onSessionSwitched({ instanceId: params.instance.id })
      }
    } catch {
      return
    } finally {
      this._requestInstanceRefresh({ instanceId: params.instance.id })
    }
  }

  protected async _refresh(): Promise<void> {
    const tray = this._toLiveTray()

    if (tray === null) {
      return
    }

    const pendingRefresh = this._pendingRefresh

    this._pendingRefresh = { instanceIds: new Set(), isSafetyRefresh: false }
    this._isRefreshing = true

    try {
      const instanceSessions = await Promise.all(
        this._settingsRepo.getInstances().map(async (instance) => {
          return await this._resolveInstanceSessions({ instance, pendingRefresh })
        }),
      )

      if (this._tray !== tray) {
        return
      }

      this._cacheSessions({ instanceSessions })
      this._applyMenu({ instanceSessions, tray })
    } catch {
      return
    } finally {
      this._isRefreshing = false
      this._scheduleRefresh()
    }
  }

  protected async _resolveInstanceSessions(params: {
    instance: IInstance
    pendingRefresh: ITrayPendingRefresh
  }): Promise<ITrayInstanceSessions> {
    const { instance, pendingRefresh } = params
    const cachedSessions = this._toCachedSessions({ instance })
    const isQueryNeeded = trayRefreshUtil.isSessionQueryNeeded({
      cachedSessions,
      isHealthy: this._controlModeService.isHealthy({ instanceId: instance.id }),
      isQueryRequested: pendingRefresh.instanceIds.has(instance.id),
      isSafetyRefresh: pendingRefresh.isSafetyRefresh,
    })

    if (isQueryNeeded || cachedSessions === undefined) {
      return await this._toInstanceSessions({ instance })
    }

    return { instance, sessions: cachedSessions }
  }

  protected _toCachedSessions(params: { instance: IInstance }): ISessionInfo[] | null | undefined {
    const { instance } = params
    const cached = this._cachedSessions.get(instance.id)

    if (cached?.connectionKey !== trayRefreshUtil.toConnectionKey({ instance })) {
      return undefined
    }

    return cached.sessions
  }

  protected _cacheSessions(params: { instanceSessions: ITrayInstanceSessions[] }): void {
    const { instanceSessions } = params

    this._cachedSessions = new Map(
      instanceSessions.map(({ instance, sessions }) => {
        return [instance.id, { connectionKey: trayRefreshUtil.toConnectionKey({ instance }), sessions }]
      }),
    )
  }

  protected _applyMenu(params: { instanceSessions: ITrayInstanceSessions[]; tray: Tray }): void {
    const { instanceSessions, tray } = params
    const menuSignature = trayRefreshUtil.toMenuSignature({ instanceSessions })

    if (menuSignature === this._menuSignature) {
      return
    }

    tray.setContextMenu(Menu.buildFromTemplate(this._toMenuTemplate({ instanceSessions })))
    this._menuSignature = menuSignature
  }

  protected _requestInstanceRefresh(params: { instanceId: string }): void {
    const { instanceId } = params

    if (this._isStopped) {
      return
    }

    this._pendingRefresh.instanceIds.add(instanceId)
    this._scheduleRefresh()
  }

  protected _requestSafetyRefresh(): void {
    if (this._isStopped) {
      return
    }

    this._pendingRefresh = { ...this._pendingRefresh, isSafetyRefresh: true }
    this._scheduleRefresh()
  }

  protected _requestFullRefresh(): void {
    this._settingsRepo.getInstances().forEach((instance) => {
      this._requestInstanceRefresh({ instanceId: instance.id })
    })
  }

  protected _scheduleRefresh(): void {
    const { instanceIds, isSafetyRefresh } = this._pendingRefresh
    const hasPendingRefresh = isSafetyRefresh || instanceIds.size > 0

    if (this._isStopped || this._isRefreshing || this._refreshTimeoutId !== null || !hasPendingRefresh) {
      return
    }

    this._refreshTimeoutId = setTimeout(() => {
      this._refreshTimeoutId = null
      void this._refresh()
    }, TRAY_REFRESH_DEBOUNCE_MS)
  }

  protected _handlePowerStateChange(params: { powerState: IPowerState }): void {
    const { powerState } = params
    const isResumed = this._isPaused && !powerState.isPaused

    this._isPaused = powerState.isPaused
    this._restartPollInterval({ powerState })

    if (isResumed) {
      this._requestFullRefresh()
    }
  }

  protected _clearPollInterval(): void {
    if (this._pollIntervalId !== null) {
      clearInterval(this._pollIntervalId)
      this._pollIntervalId = null
    }
  }

  protected _restartPollInterval(params: { powerState: IPowerState }): void {
    const { powerState } = params

    this._clearPollInterval()

    if (powerState.isPaused) {
      return
    }

    this._pollIntervalId = setInterval(() => {
      this._requestSafetyRefresh()
    }, this._toSafetyIntervalMs({ powerState }))
  }

  protected _toSafetyIntervalMs(params: { powerState: IPowerState }): number {
    const { powerState } = params

    if (powerState.isOnBattery) {
      return TRAY_SAFETY_INTERVAL_BATTERY_MS
    }

    return TRAY_SAFETY_INTERVAL_MS
  }

  protected _toInstanceMenuItem(params: { instanceSessions: ITrayInstanceSessions }): MenuItemConstructorOptions {
    return {
      label: params.instanceSessions.instance.label,
      submenu: [
        ...this._toSessionMenuItems({ instanceSessions: params.instanceSessions }),
        { type: 'separator' },
        {
          click: () => {
            void this._handleCreateSession({ instance: params.instanceSessions.instance })
          },
          label: 'New Session',
        },
      ],
    }
  }

  protected _toLiveTray(): Tray | null {
    if (this._isStopped || this._isRefreshing || this._tray === null) {
      return null
    }

    return this._tray
  }

  protected async _toInstanceSessions(params: { instance: IInstance }): Promise<ITrayInstanceSessions> {
    try {
      return {
        instance: params.instance,
        sessions: await this._tmuxService.listSessions({ instance: params.instance }),
      }
    } catch {
      return { instance: params.instance, sessions: null }
    }
  }

  protected _toMenuTemplate(params: { instanceSessions: ITrayInstanceSessions[] }): MenuItemConstructorOptions[] {
    return [
      {
        click: () => {
          this._onFocusWindow()
        },
        label: 'Focus Window',
      },
      { type: 'separator' },
      ...params.instanceSessions.map((entry) => {
        return this._toInstanceMenuItem({ instanceSessions: entry })
      }),
      { type: 'separator' },
      {
        click: () => {
          app.quit()
        },
        label: 'Quit',
      },
    ]
  }

  protected _toSessionMenuItems(params: { instanceSessions: ITrayInstanceSessions }): MenuItemConstructorOptions[] {
    if (params.instanceSessions.sessions === null) {
      return [{ enabled: false, label: 'Sessions unavailable' }]
    }

    if (params.instanceSessions.sessions.length === 0) {
      return [{ enabled: false, label: 'No sessions' }]
    }

    return params.instanceSessions.sessions.map((session) => {
      return {
        click: () => {
          void this.activateSession({ instanceId: params.instanceSessions.instance.id, name: session.name })
        },
        label: session.name,
      }
    })
  }

  protected _toInstance(params: { instanceId: string }): IInstance {
    const knownInstance = this._settingsRepo.getInstances().find((instance) => {
      return instance.id === params.instanceId
    })

    if (knownInstance === undefined) {
      throw new Error(`Unknown instance '${params.instanceId}'`)
    }

    return knownInstance
  }

  protected _toTrayImage(): NativeImage {
    const image = nativeImage.createFromBuffer(Buffer.from(TRAY_ICON_PNG_16_BASE64, 'base64'))

    image.addRepresentation({ buffer: Buffer.from(TRAY_ICON_PNG_32_BASE64, 'base64'), scaleFactor: 2 })

    if (this._isDev) {
      return this._toColoredImage({ color: TRAY_ICON_DEV_COLOR_RGB, image })
    }

    image.setTemplateImage(true)

    if (!nativeTheme.shouldUseDarkColors) {
      return image
    }

    return this._toDarkThemeImage({ image })
  }

  protected _toColoredImage(params: { color: ITrayIconColor; image: NativeImage }): NativeImage {
    const { color, image } = params
    const { width, height } = image.getSize()
    const bitmapScale1 = trayIconUtil.toColoredBitmap({
      bitmap: Array.from(image.toBitmap()),
      color,
    })
    const bitmapScale2 = trayIconUtil.toColoredBitmap({
      bitmap: Array.from(image.toBitmap({ scaleFactor: 2 })),
      color,
    })
    const coloredImage = nativeImage.createFromBuffer(Buffer.from(bitmapScale1), { height, width })

    coloredImage.addRepresentation({
      buffer: Buffer.from(bitmapScale2),
      height: height * 2,
      scaleFactor: 2,
      width: width * 2,
    })

    return coloredImage
  }

  protected _toDarkThemeImage(params: { image: NativeImage }): NativeImage {
    const themedImage = this._toColoredImage({ color: TRAY_ICON_DARK_THEME_COLOR_RGB, image: params.image })

    themedImage.setTemplateImage(true)

    return themedImage
  }

  protected _refreshImage(): void {
    if (this._tray === null) {
      return
    }

    this._tray.setImage(this._toTrayImage())
  }
}
