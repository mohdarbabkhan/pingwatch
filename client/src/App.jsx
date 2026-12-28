import { useEffect, useState } from 'react'
import Dashboard from './Dashboard.jsx'
import LoginPage from './LoginPage.jsx'

function App() {
  const [authStatus, setAuthStatus] = useState('checking')
  const [admin, setAdmin] = useState(null)
  const [csrfToken, setCsrfToken] = useState('')

  useEffect(() => {
    let cancelled = false

    async function checkSession() {
      try {
        const response = await fetch('/api/auth/me')
        const data = await response.json().catch(() => null)

        if (
          response.ok &&
          data?.admin?.email &&
          typeof data.csrfToken === 'string'
        ) {
          if (!cancelled) {
            setAdmin(data.admin)
            setCsrfToken(data.csrfToken)
            setAuthStatus('authenticated')
          }
          return
        }
      } catch {
        // Fall through to the login screen if the API is unreachable.
      }

      if (!cancelled) {
        setAuthStatus('unauthenticated')
      }
    }

    checkSession()

    return () => {
      cancelled = true
    }
  }, [])

  function handleLoggedIn(session) {
    setAdmin(session.admin)
    setCsrfToken(session.csrfToken)
    setAuthStatus('authenticated')
  }

  function handleLoggedOut() {
    setAdmin(null)
    setCsrfToken('')
    setAuthStatus('unauthenticated')
  }

  if (authStatus === 'checking') {
    return (
      <main className="page auth-page">
        <p className="auth-checking" role="status">
          Checking your session…
        </p>
      </main>
    )
  }

  if (authStatus === 'unauthenticated') {
    return <LoginPage onLoggedIn={handleLoggedIn} />
  }

  return (
    <Dashboard
      admin={admin}
      csrfToken={csrfToken}
      onLoggedOut={handleLoggedOut}
    />
  )
}

export default App
