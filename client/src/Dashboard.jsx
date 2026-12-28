import { useEffect, useRef, useState } from 'react'
import MonitorCard from './MonitorCard.jsx'

const API_STATUS_MESSAGES = {
  checking: 'Checking API…',
  healthy: 'API is healthy',
  unavailable: 'API is unavailable',
}

const EMPTY_FORM = {
  name: '',
  url: '',
  checkIntervalSeconds: '60',
}

const REFRESH_INTERVAL_MS = 5000

function Dashboard({ admin, csrfToken, onLoggedOut }) {
  const [apiStatus, setApiStatus] = useState('checking')
  const [monitors, setMonitors] = useState([])
  const [listStatus, setListStatus] = useState('loading')
  const [listError, setListError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [form, setForm] = useState(EMPTY_FORM)
  const [fieldErrors, setFieldErrors] = useState({})
  const [formError, setFormError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isLoggingOut, setIsLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const nameInputRef = useRef(null)

  useEffect(() => {
    let cancelled = false

    async function checkHealth() {
      try {
        const response = await fetch('/api/healthz')

        if (!response.ok) {
          throw new Error(`Health check returned ${response.status}`)
        }

        const data = await response.json()
        if (!cancelled) {
          setApiStatus(data.status === 'ok' ? 'healthy' : 'unavailable')
        }
      } catch {
        if (!cancelled) {
          setApiStatus('unavailable')
        }
      }
    }

    checkHealth()
    const intervalId = setInterval(checkHealth, REFRESH_INTERVAL_MS)

    return () => {
      cancelled = true
      clearInterval(intervalId)
    }
  }, [])

  useEffect(() => {
    let cancelled = false

    async function loadMonitors() {
      setListStatus('loading')
      setListError('')

      try {
        const response = await fetch('/api/monitors')
        const data = await response.json().catch(() => null)

        if (response.status === 401) {
          onLoggedOut()
          return
        }

        if (!response.ok) {
          throw new Error(data?.error || 'Could not load monitors.')
        }

        if (!cancelled) {
          setMonitors(data.monitors)
          setListStatus('ready')
        }
      } catch (error) {
        if (!cancelled) {
          setListError(
            error.message === 'Failed to fetch'
              ? 'Could not reach the API. Make sure the backend is running.'
              : error.message,
          )
          setListStatus('error')
        }
      }
    }

    loadMonitors()

    return () => {
      cancelled = true
    }
  }, [reloadKey])

  useEffect(() => {
    let cancelled = false

    async function refreshMonitors() {
      try {
        const response = await fetch('/api/monitors')

        if (response.status === 401) {
          if (!cancelled) {
            onLoggedOut()
          }
          return
        }

        const data = await response.json().catch(() => null)

        if (!response.ok || !Array.isArray(data?.monitors)) {
          return
        }

        if (!cancelled) {
          setMonitors(data.monitors)
          setListStatus('ready')
          setListError('')
        }
      } catch {
        // Keep showing the last known results while the API is unreachable.
      }
    }

    const intervalId = setInterval(refreshMonitors, REFRESH_INTERVAL_MS)

    return () => {
      cancelled = true
      clearInterval(intervalId)
    }
  }, [])

  function handleChange(event) {
    const { name, value } = event.target

    setForm((current) => ({ ...current, [name]: value }))

    if (fieldErrors[name]) {
      setFieldErrors((current) => {
        const next = { ...current }
        delete next[name]
        return next
      })
    }

    if (formError) {
      setFormError('')
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()

    if (isSubmitting) {
      return
    }

    setIsSubmitting(true)
    setFieldErrors({})
    setFormError('')

    try {
      const response = await fetch('/api/monitors', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({
          name: form.name,
          url: form.url,
          checkIntervalSeconds: Number(form.checkIntervalSeconds),
        }),
      })

      if (response.status === 401) {
        onLoggedOut()
        return
      }

      const data = await response.json().catch(() => null)

      if (!response.ok) {
        if (data?.errors) {
          const { body, ...fieldMessages } = data.errors
          setFieldErrors(fieldMessages)
          if (body) {
            setFormError(body)
          }
        } else {
          setFormError(data?.error || 'Could not add monitor.')
        }
        return
      }

      if (!data?.monitor) {
        setFormError('The API returned an unexpected response.')
        return
      }

      setMonitors((current) => [data.monitor, ...current])
      setListStatus('ready')
      setListError('')
      setForm(EMPTY_FORM)
      nameInputRef.current?.focus()
    } catch {
      setFormError('Could not reach the API. Make sure the backend is running.')
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleLogout() {
    if (isLoggingOut) {
      return
    }

    setIsLoggingOut(true)
    setLogoutError('')

    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrfToken },
      })

      if (response.ok || response.status === 401) {
        onLoggedOut()
        return
      }

      const data = await response.json().catch(() => null)
      setLogoutError(data?.error || 'Could not log out.')
    } catch {
      setLogoutError('Could not reach the API to log out.')
    }

    setIsLoggingOut(false)
  }

  function handleMonitorUpdated(updatedMonitor) {
    setMonitors((current) =>
      current.map((monitor) =>
        monitor.id === updatedMonitor.id ? updatedMonitor : monitor,
      ),
    )
  }

  function handleMonitorDeleted(monitorId) {
    setMonitors((current) =>
      current.filter((monitor) => monitor.id !== monitorId),
    )
  }

  return (
    <main className="page">
      <div className="session-bar">
        <span className="session-email">
          Signed in as <strong>{admin.email}</strong>
        </span>
        <button
          type="button"
          className="action-button"
          onClick={handleLogout}
          disabled={isLoggingOut}
        >
          {isLoggingOut ? 'Signing out…' : 'Log out'}
        </button>
      </div>

      {logoutError && (
        <p className="form-error" role="alert">
          {logoutError}
        </p>
      )}

      <section className="hero">
        <p className="eyebrow">PingWatch</p>
        <h1>Know when your sites go down.</h1>
        <p className="intro">
          Add the sites you want to keep an eye on. The background worker checks
          them on schedule and records every result in PostgreSQL.
        </p>
      </section>

      <section
        className={`status-card status-card--${apiStatus}`}
        role="status"
        aria-live="polite"
      >
        <span className="status-dot" aria-hidden="true" />
        <div>
          <p className="status-label">Backend connection</p>
          <p className="status-message">{API_STATUS_MESSAGES[apiStatus]}</p>
        </div>
        <code>/api/healthz</code>
      </section>

      <div className="workspace">
        <section className="panel" aria-labelledby="add-monitor-heading">
          <div className="panel-header">
            <p className="section-kicker">New monitor</p>
            <h2 id="add-monitor-heading">Add a site</h2>
            <p className="panel-note">
              Give it a name, paste the URL, and choose how often it should be
              checked.
            </p>
          </div>

          <form className="monitor-form" onSubmit={handleSubmit} noValidate>
            {formError && (
              <p className="form-error" role="alert">
                {formError}
              </p>
            )}

            <div className="field">
              <label htmlFor="monitor-name">Name</label>
              <input
                ref={nameInputRef}
                id="monitor-name"
                name="name"
                type="text"
                value={form.name}
                onChange={handleChange}
                placeholder="My website"
                autoComplete="off"
                maxLength={100}
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={
                  fieldErrors.name ? 'monitor-name-error' : undefined
                }
              />
              {fieldErrors.name && (
                <p id="monitor-name-error" className="field-error">
                  {fieldErrors.name}
                </p>
              )}
            </div>

            <div className="field">
              <label htmlFor="monitor-url">URL</label>
              <input
                id="monitor-url"
                name="url"
                type="url"
                value={form.url}
                onChange={handleChange}
                placeholder="https://example.com"
                autoComplete="url"
                spellCheck="false"
                aria-invalid={Boolean(fieldErrors.url)}
                aria-describedby={
                  fieldErrors.url ? 'monitor-url-error' : 'monitor-url-hint'
                }
              />
              {fieldErrors.url ? (
                <p id="monitor-url-error" className="field-error">
                  {fieldErrors.url}
                </p>
              ) : (
                <p id="monitor-url-hint" className="field-hint">
                  Public http:// or https:// addresses on port 80 or 443
                </p>
              )}
            </div>

            <div className="field">
              <label htmlFor="monitor-interval">
                Check interval (seconds)
              </label>
              <input
                id="monitor-interval"
                name="checkIntervalSeconds"
                type="number"
                inputMode="numeric"
                min="1"
                step="1"
                value={form.checkIntervalSeconds}
                onChange={handleChange}
                aria-invalid={Boolean(fieldErrors.checkIntervalSeconds)}
                aria-describedby={
                  fieldErrors.checkIntervalSeconds
                    ? 'monitor-interval-error'
                    : 'monitor-interval-hint'
                }
              />
              {fieldErrors.checkIntervalSeconds ? (
                <p id="monitor-interval-error" className="field-error">
                  {fieldErrors.checkIntervalSeconds}
                </p>
              ) : (
                <p id="monitor-interval-hint" className="field-hint">
                  Defaults to 60 seconds.
                </p>
              )}
            </div>

            <button
              className="submit-button"
              type="submit"
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Adding monitor…' : 'Add monitor'}
            </button>
          </form>
        </section>

        <section className="panel" aria-labelledby="monitors-heading">
          <div className="panel-header list-header">
            <div>
              <p className="section-kicker">Watch list</p>
              <h2 id="monitors-heading">Monitors</h2>
            </div>
            <span className="count-badge">{monitors.length}</span>
          </div>
          <p className="panel-note list-note">
            Status and 24-hour uptime refresh automatically while the worker is
            running.
          </p>

          {listStatus === 'loading' && (
            <p className="list-message" role="status">
              Loading monitors…
            </p>
          )}

          {listStatus === 'error' && (
            <div className="list-error" role="alert">
              <span>{listError}</span>
              <button
                type="button"
                className="retry-button"
                onClick={() => setReloadKey((key) => key + 1)}
              >
                Try again
              </button>
            </div>
          )}

          {listStatus === 'ready' && monitors.length === 0 && (
            <div className="empty-state">
              <strong>No monitors yet</strong>
              <span>
                Add your first site using the form. It will show up here right
                away.
              </span>
            </div>
          )}

          {listStatus === 'ready' && monitors.length > 0 && (
            <ul className="monitor-list">
              {monitors.map((monitor) => (
                <MonitorCard
                  key={monitor.id}
                  monitor={monitor}
                  csrfToken={csrfToken}
                  onMonitorUpdated={handleMonitorUpdated}
                  onMonitorDeleted={handleMonitorDeleted}
                />
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  )
}

export default Dashboard
