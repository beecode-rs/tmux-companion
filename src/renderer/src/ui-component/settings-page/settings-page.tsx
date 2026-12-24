import { type ReactElement, useEffect, useState } from 'react'

import { ApiClient } from '#src/renderer/src/business/service/api-client'
import { useInstances } from '#src/renderer/src/business/service/instances-store'
import { useUpdateStore } from '#src/renderer/src/business/service/update-store'
import { LocalNetworkPermissionSection } from '#src/renderer/src/ui-component/settings-page/local-network-permission-section'
import { errorMessageUtil } from '#src/renderer/src/util/error-message-util'
import { type ITerminalInfo, type IUpdateSettingsRequest } from '#src/shared/api-model'
import { appTitleUtil } from '#src/shared/app-title-util'
import { type IAppSettings } from '#src/shared/settings-model'
import { updateCheckErrorUtil } from '#src/shared/update-check-error-util'
import { updateUtil } from '#src/shared/update-util'

import '#src/renderer/src/ui-component/settings-page/settings-page.css'

interface ISettingsPageProps {
  onOpenAbout: () => void
}

const APP_TITLE = appTitleUtil.resolve({ isDev: import.meta.env.DEV })

const HOTKEY_DEFAULT_HINT = 'default: Ctrl/Cmd+Alt+T'

const MS_PER_MINUTE = 60 * 1000

const MS_PER_SECOND = 1000

type SettingsDurationField = 'sessionBellPulseMs' | 'sessionIdleMs' | 'sessionWorkingMs'

const resolveVersionStatusText = (params: { isUpdateAvailable: boolean; latestVersion: string }): string => {
  if (params.isUpdateAvailable) {
    return `New version v${params.latestVersion} available`
  }

  return `Up to date (latest v${params.latestVersion})`
}

const toTemplateEntries = (params: {
  launchTemplates: Record<string, string>
  terminalId: string
  value: string
}): [string, string][] => {
  const otherEntries = Object.entries(params.launchTemplates).filter(([terminalId]) => {
    return terminalId !== params.terminalId
  })

  if (params.value === '') {
    return otherEntries
  }

  return [...otherEntries, [params.terminalId, params.value]]
}

const toUnitValueFromMs = (params: { ms: number; unitMs: number }): string => {
  return String(params.ms / params.unitMs)
}

export const SettingsPage = (props: ISettingsPageProps): ReactElement => {
  const { onOpenAbout } = props
  const { refreshSettings, settings: storedSettings } = useInstances()
  const {
    downloadPercent,
    downloadUpdate,
    downloadedFilePath,
    error: updateError,
    refreshUpdateCheck,
    restartForUpdate,
    updateCheck,
    updateCheckFailure,
    updateFlowState,
  } = useUpdateStore()
  const [draftSettings, setDraftSettings] = useState<IAppSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [terminals, setTerminals] = useState<ITerminalInfo[]>([])
  const [currentVersion, setCurrentVersion] = useState('')

  useEffect(() => {
    if (draftSettings !== null || storedSettings === null) {
      return
    }

    setDraftSettings(storedSettings)
  }, [draftSettings, storedSettings])

  useEffect(() => {
    void window.tmuxCompanion.getVersion().then((version) => {
      setCurrentVersion(version)
    })
  }, [])

  useEffect(() => {
    void new ApiClient()
      .listTerminals()
      .then((terminalList) => {
        setTerminals(terminalList.detected)
      })
      .catch((loadError: unknown) => {
        setError(errorMessageUtil.toMessage({ error: loadError }))
      })
  }, [])

  const updateSettings = (update: IUpdateSettingsRequest): void => {
    setError(null)
    setDraftSettings((previous) => {
      if (previous === null) {
        return null
      }

      return { ...previous, ...update }
    })

    void new ApiClient()
      .updateSettings(update)
      .then(() => {
        void refreshSettings()
      })
      .catch((saveError: unknown) => {
        setError(errorMessageUtil.toMessage({ error: saveError }))
      })
  }

  const handleToggleConfirmBeforeKill = (): void => {
    if (draftSettings === null) {
      return
    }

    updateSettings({ confirmBeforeKill: !draftSettings.confirmBeforeKill })
  }

  const handleCheckUpdate = (): void => {
    void refreshUpdateCheck()
  }

  const handleToggleGhosttyThemeImport = (): void => {
    if (draftSettings === null) {
      return
    }

    updateSettings({ ghosttyThemeImport: !draftSettings.ghosttyThemeImport })
  }

  const handleToggleHotkeyEnabled = (): void => {
    if (draftSettings === null) {
      return
    }

    updateSettings({ hotkeyEnabled: !draftSettings.hotkeyEnabled })
  }

  const handleHotkeyAcceleratorChange = (params: { value: string }): void => {
    if (params.value.trim() === '') {
      return
    }

    updateSettings({ hotkeyAccelerator: params.value })
  }

  const handleTemplateChange = (params: { terminalId: string; value: string }): void => {
    if (draftSettings === null) {
      return
    }

    const launchTemplates = Object.fromEntries(
      toTemplateEntries({
        launchTemplates: draftSettings.launchTemplates,
        terminalId: params.terminalId,
        value: params.value,
      }),
    )

    updateSettings({ launchTemplates })
  }

  const handleDurationChange = (params: { field: SettingsDurationField; unitMs: number; value: string }): void => {
    const units = Number.parseInt(params.value, 10)

    if (!Number.isInteger(units) || units <= 0) {
      return
    }

    updateSettings({ [params.field]: units * params.unitMs })
  }

  const renderError = (): ReactElement | null => {
    if (error === null) {
      return null
    }

    return <div className="settings-page-error">{error}</div>
  }

  const renderTemplateRow = (terminal: ITerminalInfo): ReactElement => {
    const template = draftSettings?.launchTemplates[terminal.id] ?? ''

    return (
      <div className="settings-page-template-row" key={terminal.id}>
        <span className="settings-page-template-name" title={terminal.id}>
          {terminal.name}
        </span>
        <input
          className="settings-page-template-input"
          onChange={(event) => {
            handleTemplateChange({ terminalId: terminal.id, value: event.target.value })
          }}
          placeholder="default template"
          title={terminal.id}
          value={template}
        />
      </div>
    )
  }

  const renderTemplateRows = (): ReactElement | ReactElement[] | null => {
    if (terminals.length === 0) {
      return <div className="settings-page-hint">No external terminals detected</div>
    }

    return terminals.map((terminal) => {
      return renderTemplateRow(terminal)
    })
  }

  const renderVersionStatus = (): ReactElement | null => {
    if (updateCheck === null) {
      return null
    }

    return (
      <span className="settings-page-version-status">
        {resolveVersionStatusText({
          isUpdateAvailable: updateCheck.isUpdateAvailable,
          latestVersion: updateCheck.latestVersion,
        })}
      </span>
    )
  }

  const renderUpdateDownloadButton = (): ReactElement | null => {
    if (!updateCheck?.isUpdateAvailable) {
      return null
    }

    const isUpdateBusy = updateFlowState === 'downloading' || updateFlowState === 'installing'
    const isUpdateRestart = updateFlowState === 'restart-required'
    const resolveUpdateButtonClassName = (): string => {
      if (isUpdateRestart) {
        return 'settings-page-update-button settings-page-update-button--restart'
      }

      return 'settings-page-update-button'
    }
    const handleUpdateButtonClick = (): void => {
      if (isUpdateRestart) {
        restartForUpdate()

        return
      }

      downloadUpdate()
    }

    return (
      <button
        className={resolveUpdateButtonClassName()}
        disabled={isUpdateBusy}
        onClick={handleUpdateButtonClick}
        title={updateUtil.toUpdateButtonTitle({
          currentVersion: updateCheck.currentVersion,
          downloadedFilePath,
          latestVersion: updateCheck.latestVersion,
          updateFlowState,
        })}
        type="button"
      >
        {updateUtil.toDownloadButtonLabel({
          downloadPercent,
          latestVersion: updateCheck.latestVersion,
          updateFlowState,
        })}
      </button>
    )
  }

  const renderUpdateCheckError = (): ReactElement | null => {
    if (updateCheckFailure === null) {
      return null
    }

    return (
      <div className="settings-page-error">{updateCheckErrorUtil.toUserMessage({ failure: updateCheckFailure })}</div>
    )
  }

  const renderUpdateError = (): ReactElement | null => {
    if (updateError === null) {
      return null
    }

    return <div className="settings-page-error">{updateError}</div>
  }

  if (draftSettings === null) {
    return (
      <div className="settings-page">
        <div className="settings-page-hint">Loading settings…</div>
        {renderError()}
      </div>
    )
  }

  return (
    <div className="settings-page">
      <section className="settings-page-section">
        <h2 className="settings-page-section-title">General</h2>
        <label className="settings-page-toggle">
          <input checked={draftSettings.confirmBeforeKill} onChange={handleToggleConfirmBeforeKill} type="checkbox" />
          <span>Confirm before killing a session</span>
        </label>
      </section>
      <section className="settings-page-section">
        <h2 className="settings-page-section-title">External terminal launch templates</h2>
        <div className="settings-page-hint">
          Command template per terminal; {'{cmd}'} is replaced by the attach command. Empty uses the built-in default.
        </div>
        {renderTemplateRows()}
      </section>
      <section className="settings-page-section">
        <h2 className="settings-page-section-title">Global hotkey</h2>
        <div className="settings-page-hint">
          Keyboard shortcut that shows or hides the app window from anywhere, even when the app is not focused.
        </div>
        <label className="settings-page-toggle">
          <input checked={draftSettings.hotkeyEnabled} onChange={handleToggleHotkeyEnabled} type="checkbox" />
          <span>Show/hide the app window with the global hotkey</span>
        </label>
        <label className="settings-page-field">
          <span className="settings-page-field-label">Key combination ({HOTKEY_DEFAULT_HINT})</span>
          <input
            className="settings-page-input"
            onChange={(event) => {
              handleHotkeyAcceleratorChange({ value: event.target.value })
            }}
            value={draftSettings.hotkeyAccelerator}
          />
        </label>
      </section>
      <section className="settings-page-section">
        <h2 className="settings-page-section-title">Appearance</h2>
        <label className="settings-page-toggle">
          <input checked={draftSettings.ghosttyThemeImport} onChange={handleToggleGhosttyThemeImport} type="checkbox" />
          <span>Import theme from the Ghostty config</span>
        </label>
      </section>
      <section className="settings-page-section">
        <h2 className="settings-page-section-title">Session status dots</h2>
        <div className="settings-page-hint">
          A session is light blue while a command or app runs in it, and pulses while that printed something within the
          working pulse time. The open session turns from green to idle when nothing runs in it and it printed nothing
          for the idle time. The bell pulse starts when a session rings the bell.
        </div>
        <div className="settings-page-duration-row">
          <label className="settings-page-field">
            <span className="settings-page-field-label">Bell pulse (seconds)</span>
            <input
              className="settings-page-input settings-page-input--number"
              min={1}
              onChange={(event) => {
                handleDurationChange({ field: 'sessionBellPulseMs', unitMs: MS_PER_SECOND, value: event.target.value })
              }}
              type="number"
              value={toUnitValueFromMs({ ms: draftSettings.sessionBellPulseMs, unitMs: MS_PER_SECOND })}
            />
          </label>
          <label className="settings-page-field">
            <span className="settings-page-field-label">Idle after (minutes)</span>
            <input
              className="settings-page-input settings-page-input--number"
              min={1}
              onChange={(event) => {
                handleDurationChange({ field: 'sessionIdleMs', unitMs: MS_PER_MINUTE, value: event.target.value })
              }}
              type="number"
              value={toUnitValueFromMs({ ms: draftSettings.sessionIdleMs, unitMs: MS_PER_MINUTE })}
            />
          </label>
          <label className="settings-page-field">
            <span className="settings-page-field-label">Working pulse (seconds)</span>
            <input
              className="settings-page-input settings-page-input--number"
              min={1}
              onChange={(event) => {
                handleDurationChange({ field: 'sessionWorkingMs', unitMs: MS_PER_SECOND, value: event.target.value })
              }}
              type="number"
              value={toUnitValueFromMs({ ms: draftSettings.sessionWorkingMs, unitMs: MS_PER_SECOND })}
            />
          </label>
        </div>
      </section>
      {window.tmuxCompanion.platform === 'darwin' && <LocalNetworkPermissionSection />}
      <section className="settings-page-section">
        <h2 className="settings-page-section-title">Version</h2>
        <div className="settings-page-version-row">
          {currentVersion !== '' && <span className="settings-page-version-value">v{currentVersion}</span>}
          <button className="settings-page-check-button" onClick={handleCheckUpdate} type="button">
            Check for updates
          </button>
          {renderVersionStatus()}
          {renderUpdateDownloadButton()}
        </div>
        {renderUpdateCheckError()}
        {renderUpdateError()}
      </section>
      <section className="settings-page-section">
        <button className="settings-page-about-button" onClick={onOpenAbout} type="button">
          About {APP_TITLE}
        </button>
      </section>
      {renderError()}
    </div>
  )
}
