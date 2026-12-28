import { useState } from 'react'

function LoginPage({ onLoggedIn }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()

    if (isSubmitting) {
      return
    }

    setIsSubmitting(true)
    setError('')

    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      const data = await response.json().catch(() => null)

      if (
        !response.ok ||
        !data?.admin?.email ||
        typeof data.csrfToken !== 'string'
      ) {
        setError(data?.error || 'Could not sign in.')
        return
      }

      onLoggedIn({ admin: data.admin, csrfToken: data.csrfToken })
    } catch {
      setError('Could not reach the API. Make sure the backend is running.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="page auth-page">
      <section className="panel login-panel" aria-labelledby="login-heading">
        <p className="eyebrow">PingWatch</p>
        <h1 id="login-heading" className="login-title">
          Sign in to your watch list.
        </h1>
        <p className="intro login-intro">
          This is the private admin area for PingWatch. Enter the admin
          credentials configured on the server.
        </p>

        <form className="monitor-form login-form" onSubmit={handleSubmit} noValidate>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <div className="field">
            <label htmlFor="login-email">Email</label>
            <input
              id="login-email"
              name="email"
              type="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value)
                if (error) {
                  setError('')
                }
              }}
              autoComplete="username"
              autoFocus
            />
          </div>

          <div className="field">
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              name="password"
              type="password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value)
                if (error) {
                  setError('')
                }
              }}
              autoComplete="current-password"
            />
          </div>

          <button
            className="submit-button login-submit"
            type="submit"
            disabled={isSubmitting}
          >
            {isSubmitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </section>
    </main>
  )
}

export default LoginPage
