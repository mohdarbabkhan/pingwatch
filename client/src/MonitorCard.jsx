import { useEffect, useRef, useState } from 'react'

function formatInterval(seconds) {
  if (seconds >= 86400 && seconds % 86400 === 0) {
    const days = seconds / 86400
    return `${days} ${days === 1 ? 'day' : 'days'}`
  }

  if (seconds >= 3600 && seconds % 3600 === 0) {
    const hours = seconds / 3600
    return `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  }

  if (seconds >= 60 && seconds % 60 === 0) {
    const minutes = seconds / 60
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  }

  return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`
}

function formatDate(value) {
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return 'an unknown date'
  }

  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date)
}

function formatDuration(milliseconds) {
  if (milliseconds === null || milliseconds === undefined) {
    return '—'
  }

  if (milliseconds < 1000) {
    return `${milliseconds} ms`
  }

  return `${(milliseconds / 1000).toFixed(2)} s`
}

function formatTimeAgo(value) {
  const date = new Date(value)
  const seconds = Math.round((Date.now() - date.getTime()) / 1000)

  if (!Number.isFinite(seconds)) {
    return 'unknown'
  }

  if (seconds < 5) {
    return 'just now'
  }

  if (seconds < 60) {
    return `${seconds}s ago`
  }

  const minutes = Math.round(seconds / 60)
  if (minutes < 60) {
    return `${minutes}m ago`
  }

  const hours = Math.round(minutes / 60)
  if (hours < 24) {
    return `${hours}h ago`
  }

  return formatDate(value)
}

function formatTimestamp(value) {
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return 'Unknown time'
  }

  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(date)
}

function getBadge(monitor) {
  if (!monitor.isActive) {
    return { tone: 'paused', label: 'Paused' }
  }

  if (!monitor.latestCheck) {
    return { tone: 'pending', label: 'Pending' }
  }

  return monitor.latestCheck.status === 'up'
    ? { tone: 'up', label: 'Up' }
    : { tone: 'down', label: 'Down' }
}

function MonitorCard({
  monitor,
  csrfToken,
  onMonitorUpdated,
  onMonitorDeleted,
}) {
  const [isHistoryOpen, setIsHistoryOpen] = useState(false)
  const [checks, setChecks] = useState([])
  const [historyStatus, setHistoryStatus] = useState('idle')
  const [historyError, setHistoryError] = useState('')
  const [historyReloadKey, setHistoryReloadKey] = useState(0)

  const [isEditing, setIsEditing] = useState(false)
  const [editForm, setEditForm] = useState({
    name: '',
    url: '',
    checkIntervalSeconds: '60',
  })
  const [editFieldErrors, setEditFieldErrors] = useState({})
  const [editError, setEditError] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  const [isTogglingActive, setIsTogglingActive] = useState(false)
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [actionError, setActionError] = useState('')
  const editNameInputRef = useRef(null)

  const latestCheck = monitor.latestCheck
  const badge = getBadge(monitor)

  useEffect(() => {
    if (!isHistoryOpen) {
      return undefined
    }

    const controller = new AbortController()

    async function loadHistory() {
      setHistoryStatus('loading')
      setHistoryError('')

      try {
        const response = await fetch(
          `/api/monitors/${monitor.id}/checks?limit=10`,
          { signal: controller.signal },
        )
        const data = await response.json().catch(() => null)

        if (!response.ok) {
          throw new Error(data?.error || 'Could not load check history.')
        }

        setChecks(data.checks)
        setHistoryStatus('ready')
      } catch (error) {
        if (error.name === 'AbortError') {
          return
        }

        setHistoryError(
          error.message === 'Failed to fetch'
            ? 'Could not reach the API.'
            : error.message,
        )
        setHistoryStatus('error')
      }
    }

    loadHistory()

    return () => controller.abort()
  }, [
    isHistoryOpen,
    monitor.id,
    latestCheck?.id,
    historyReloadKey,
  ])

  useEffect(() => {
    if (isEditing) {
      editNameInputRef.current?.focus()
    }
  }, [isEditing])

  function startEditing() {
    setEditForm({
      name: monitor.name,
      url: monitor.url,
      checkIntervalSeconds: String(monitor.checkIntervalSeconds),
    })
    setEditFieldErrors({})
    setEditError('')
    setActionError('')
    setIsConfirmingDelete(false)
    setIsEditing(true)
  }

  function cancelEditing() {
    if (isSaving) {
      return
    }

    setIsEditing(false)
    setEditFieldErrors({})
    setEditError('')
  }

  function handleEditChange(event) {
    const { name, value } = event.target

    setEditForm((current) => ({ ...current, [name]: value }))

    if (editFieldErrors[name]) {
      setEditFieldErrors((current) => {
        const next = { ...current }
        delete next[name]
        return next
      })
    }

    if (editError) {
      setEditError('')
    }
  }

  async function handleEditSubmit(event) {
    event.preventDefault()

    if (isSaving) {
      return
    }

    setIsSaving(true)
    setEditFieldErrors({})
    setEditError('')

    try {
      const response = await fetch(`/api/monitors/${monitor.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({
          name: editForm.name,
          url: editForm.url,
          checkIntervalSeconds: Number(editForm.checkIntervalSeconds),
        }),
      })

      const data = await response.json().catch(() => null)

      if (!response.ok) {
        if (data?.errors) {
          const { body, ...fieldMessages } = data.errors
          setEditFieldErrors(fieldMessages)
          if (body) {
            setEditError(body)
          }
        } else {
          setEditError(data?.error || 'Could not update monitor.')
        }
        return
      }

      if (!data?.monitor) {
        setEditError('The API returned an unexpected response.')
        return
      }

      onMonitorUpdated(data.monitor)
      setIsEditing(false)
    } catch {
      setEditError('Could not reach the API. Make sure the backend is running.')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleToggleActive() {
    if (isTogglingActive) {
      return
    }

    setIsTogglingActive(true)
    setActionError('')

    try {
      const response = await fetch(`/api/monitors/${monitor.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ isActive: !monitor.isActive }),
      })

      const data = await response.json().catch(() => null)

      if (!response.ok) {
        throw new Error(data?.error || 'Could not update monitor.')
      }

      if (!data?.monitor) {
        throw new Error('The API returned an unexpected response.')
      }

      onMonitorUpdated(data.monitor)
    } catch (error) {
      setActionError(
        error.message === 'Failed to fetch'
          ? 'Could not reach the API. Make sure the backend is running.'
          : error.message,
      )
    } finally {
      setIsTogglingActive(false)
    }
  }

  async function handleDelete() {
    if (isDeleting) {
      return
    }

    setIsDeleting(true)
    setActionError('')

    try {
      const response = await fetch(`/api/monitors/${monitor.id}`, {
        method: 'DELETE',
        headers: { 'X-CSRF-Token': csrfToken },
      })

      if (response.status === 404) {
        onMonitorDeleted(monitor.id)
        return
      }

      if (!response.ok) {
        const data = await response.json().catch(() => null)
        throw new Error(data?.error || 'Could not delete monitor.')
      }

      onMonitorDeleted(monitor.id)
    } catch (error) {
      setActionError(
        error.message === 'Failed to fetch'
          ? 'Could not reach the API. Make sure the backend is running.'
          : error.message,
      )
      setIsDeleting(false)
    }
  }

  if (isEditing) {
    return (
      <li className={`monitor-item monitor-item--${badge.tone} monitor-item--editing`}>
        <form className="edit-form" onSubmit={handleEditSubmit} noValidate>
          <div className="edit-form-header">
            <div>
              <p className="section-kicker">Edit monitor</p>
              <h3 className="monitor-name">{monitor.name}</h3>
            </div>
            <span className={`monitor-badge monitor-badge--${badge.tone}`}>
              {badge.label}
            </span>
          </div>

          {editError && (
            <p className="form-error" role="alert">
              {editError}
            </p>
          )}

          <div className="field">
            <label htmlFor={`edit-name-${monitor.id}`}>Name</label>
            <input
              ref={editNameInputRef}
              id={`edit-name-${monitor.id}`}
              name="name"
              type="text"
              value={editForm.name}
              onChange={handleEditChange}
              autoComplete="off"
              maxLength={100}
              aria-invalid={Boolean(editFieldErrors.name)}
              aria-describedby={
                editFieldErrors.name
                  ? `edit-name-error-${monitor.id}`
                  : undefined
              }
            />
            {editFieldErrors.name && (
              <p
                id={`edit-name-error-${monitor.id}`}
                className="field-error"
              >
                {editFieldErrors.name}
              </p>
            )}
          </div>

          <div className="field">
            <label htmlFor={`edit-url-${monitor.id}`}>URL</label>
            <input
              id={`edit-url-${monitor.id}`}
              name="url"
              type="url"
              value={editForm.url}
              onChange={handleEditChange}
              autoComplete="url"
              spellCheck="false"
              aria-invalid={Boolean(editFieldErrors.url)}
              aria-describedby={
                editFieldErrors.url
                  ? `edit-url-error-${monitor.id}`
                  : undefined
              }
            />
            {editFieldErrors.url && (
              <p id={`edit-url-error-${monitor.id}`} className="field-error">
                {editFieldErrors.url}
              </p>
            )}
          </div>

          <div className="field">
            <label htmlFor={`edit-interval-${monitor.id}`}>
              Check interval (seconds)
            </label>
            <input
              id={`edit-interval-${monitor.id}`}
              name="checkIntervalSeconds"
              type="number"
              inputMode="numeric"
              min="1"
              step="1"
              value={editForm.checkIntervalSeconds}
              onChange={handleEditChange}
              aria-invalid={Boolean(editFieldErrors.checkIntervalSeconds)}
              aria-describedby={
                editFieldErrors.checkIntervalSeconds
                  ? `edit-interval-error-${monitor.id}`
                  : undefined
              }
            />
            {editFieldErrors.checkIntervalSeconds && (
              <p
                id={`edit-interval-error-${monitor.id}`}
                className="field-error"
              >
                {editFieldErrors.checkIntervalSeconds}
              </p>
            )}
          </div>

          <div className="edit-form-actions">
            <button
              className="submit-button submit-button--compact"
              type="submit"
              disabled={isSaving}
            >
              {isSaving ? 'Saving…' : 'Save changes'}
            </button>
            <button
              type="button"
              className="action-button"
              onClick={cancelEditing}
              disabled={isSaving}
            >
              Cancel
            </button>
          </div>
        </form>
      </li>
    )
  }

  return (
    <li className={`monitor-item monitor-item--${badge.tone}`}>
      <div className="monitor-top">
        <div className="monitor-identity">
          <h3 className="monitor-name">{monitor.name}</h3>
          <a
            className="monitor-url"
            href={monitor.url}
            target="_blank"
            rel="noreferrer"
          >
            {monitor.url}
          </a>
        </div>
        <span className={`monitor-badge monitor-badge--${badge.tone}`}>
          {badge.label}
        </span>
      </div>

      <dl className="monitor-stats">
        <div className="stat">
          <dt>Last check</dt>
          <dd>{latestCheck ? formatTimeAgo(latestCheck.checkedAt) : 'Waiting'}</dd>
        </div>
        <div className="stat">
          <dt>Response</dt>
          <dd>
            {latestCheck ? formatDuration(latestCheck.responseTimeMs) : '—'}
            {latestCheck?.httpStatus !== null &&
              latestCheck?.httpStatus !== undefined && (
                <span className="stat-detail">HTTP {latestCheck.httpStatus}</span>
              )}
          </dd>
        </div>
        <div className="stat">
          <dt>24h uptime</dt>
          <dd>
            {monitor.uptime24h !== null ? `${monitor.uptime24h}%` : '—'}
            <span className="stat-detail">
              {monitor.checksLast24h}{' '}
              {monitor.checksLast24h === 1 ? 'check' : 'checks'}
            </span>
          </dd>
        </div>
      </dl>

      {latestCheck?.status === 'down' && latestCheck.errorMessage && (
        <p className="monitor-error">
          <span className="monitor-error-label">Last error</span>
          {latestCheck.errorMessage}
        </p>
      )}

      {actionError && (
        <p className="monitor-error" role="alert">
          <span className="monitor-error-label">Action failed</span>
          {actionError}
        </p>
      )}

      <div className="monitor-footer">
        <p className="monitor-meta">
          Every {formatInterval(monitor.checkIntervalSeconds)} · Added{' '}
          {formatDate(monitor.createdAt)}
        </p>
        <div className="monitor-toolbar">
          <button
            type="button"
            className="history-toggle"
            aria-expanded={isHistoryOpen}
            aria-controls={`history-${monitor.id}`}
            onClick={() => setIsHistoryOpen((open) => !open)}
          >
            {isHistoryOpen ? 'Hide history' : 'View history'}
          </button>
          <button
            type="button"
            className="action-button"
            onClick={handleToggleActive}
            disabled={isTogglingActive}
          >
            {isTogglingActive
              ? monitor.isActive
                ? 'Pausing…'
                : 'Resuming…'
              : monitor.isActive
                ? 'Pause'
                : 'Resume'}
          </button>
          <button
            type="button"
            className="action-button"
            onClick={startEditing}
          >
            Edit
          </button>
          <button
            type="button"
            className="action-button action-button--danger"
            onClick={() => {
              setActionError('')
              setIsConfirmingDelete(true)
            }}
          >
            Delete
          </button>
        </div>
      </div>

      {isConfirmingDelete && (
        <div
          className="delete-confirm"
          role="group"
          aria-label={`Confirm deleting ${monitor.name}`}
        >
          <div className="delete-confirm-copy">
            <strong>Delete this monitor?</strong>
            <span>This also removes all of its check history.</span>
          </div>
          <div className="delete-confirm-actions">
            <button
              type="button"
              className="action-button action-button--danger-solid"
              onClick={handleDelete}
              disabled={isDeleting}
            >
              {isDeleting ? 'Deleting…' : 'Delete permanently'}
            </button>
            <button
              type="button"
              className="action-button"
              onClick={() => setIsConfirmingDelete(false)}
              disabled={isDeleting}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {isHistoryOpen && (
        <div id={`history-${monitor.id}`} className="history-panel">
          <div className="history-heading">
            <span>Recent checks</span>
            <span className="history-limit">Latest 10</span>
          </div>

          {(historyStatus === 'idle' || historyStatus === 'loading') && (
            <p className="history-message">Loading check history…</p>
          )}

          {historyStatus === 'error' && (
            <div className="history-error" role="alert">
              <span>{historyError}</span>
              <button
                type="button"
                className="retry-button"
                onClick={() => setHistoryReloadKey((key) => key + 1)}
              >
                Try again
              </button>
            </div>
          )}

          {historyStatus === 'ready' && checks.length === 0 && (
            <p className="history-message">
              No checks recorded yet. The worker will add one when this monitor
              is due.
            </p>
          )}

          {historyStatus === 'ready' && checks.length > 0 && (
            <ol className="history-list">
              {checks.map((check) => {
                const detailParts = []

                if (check.httpStatus !== null) {
                  detailParts.push(`HTTP ${check.httpStatus}`)
                } else if (check.errorMessage) {
                  detailParts.push(check.errorMessage)
                }

                if (check.responseTimeMs !== null) {
                  detailParts.push(formatDuration(check.responseTimeMs))
                }

                return (
                  <li key={check.id} className="history-row">
                    <span
                      className={`history-dot history-dot--${check.status}`}
                      aria-hidden="true"
                    />
                    <span
                      className={`history-status history-status--${check.status}`}
                    >
                      {check.status === 'up' ? 'Up' : 'Down'}
                    </span>
                    <span className="history-detail">
                      {detailParts.join(' · ') || 'No response'}
                    </span>
                    <time className="history-time" dateTime={check.checkedAt}>
                      {formatTimestamp(check.checkedAt)}
                    </time>
                  </li>
                )
              })}
            </ol>
          )}
        </div>
      )}
    </li>
  )
}

export default MonitorCard
