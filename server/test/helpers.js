import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const testDirectory = path.dirname(fileURLToPath(import.meta.url))
export const serverRoot = path.resolve(testDirectory, '..')

export const TEST_ADMIN_EMAIL = 'admin@pingwatch.test'
export const TEST_ADMIN_PASSWORD = 'Test-admin-password-12345'

export function getTestDatabaseUrl() {
  const value = process.env.TEST_DATABASE_URL

  if (!value) {
    throw new Error(
      'TEST_DATABASE_URL is required. Use a dedicated test database whose name contains "test".',
    )
  }

  let url

  try {
    url = new URL(value)
  } catch {
    throw new Error('TEST_DATABASE_URL is not a valid PostgreSQL URL.')
  }

  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ''))

  if (!/test/i.test(databaseName)) {
    throw new Error(
      `Refusing to run tests against database "${databaseName}": the database name must contain "test".`,
    )
  }

  return value
}

function runNodeScript(script, env = {}) {
  const result = spawnSync(process.execPath, [script], {
    cwd: serverRoot,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  })

  if (result.status !== 0) {
    throw new Error(
      `node ${script} failed with status ${result.status}\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
    )
  }

  return result
}

export async function resetTestDatabase() {
  const databaseUrl = getTestDatabaseUrl()

  runNodeScript('src/migrate.js', { DATABASE_URL: databaseUrl })

  const client = new pg.Client({ connectionString: databaseUrl })
  await client.connect()

  try {
    await client.query(
      'TRUNCATE TABLE check_results, monitors, admin_sessions, admin_users RESTART IDENTITY CASCADE',
    )
  } finally {
    await client.end()
  }

  runNodeScript('src/create-admin.js', {
    DATABASE_URL: databaseUrl,
    ADMIN_EMAIL: TEST_ADMIN_EMAIL,
    ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
  })
}

export async function queryTestDb(text, params = []) {
  const client = new pg.Client({ connectionString: getTestDatabaseUrl() })
  await client.connect()

  try {
    return await client.query(text, params)
  } finally {
    await client.end()
  }
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()

    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForHealth(baseUrl, child, getLogs) {
  const deadline = Date.now() + 15000

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Test API exited early with code ${child.exitCode}.\n${getLogs()}`,
      )
    }

    try {
      const response = await fetch(`${baseUrl}/api/healthz`)
      if (response.ok) {
        return
      }
    } catch {
      // API is still starting.
    }

    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  throw new Error(`Timed out waiting for the test API.\n${getLogs()}`)
}

export async function startTestServer(envOverrides = {}) {
  const databaseUrl = getTestDatabaseUrl()
  await resetTestDatabase()

  const port = await getFreePort()
  let stdout = ''
  let stderr = ''

  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: serverRoot,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      PORT: String(port),
      TRUST_PROXY_HOPS: '1',
      RATE_LIMIT_API_MAX: '1000',
      RATE_LIMIT_API_WINDOW_MINUTES: '15',
      RATE_LIMIT_LOGIN_MAX: '100',
      RATE_LIMIT_LOGIN_WINDOW_MINUTES: '15',
      RATE_LIMIT_CREATE_MAX: '100',
      RATE_LIMIT_CREATE_WINDOW_MINUTES: '60',
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString()
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })

  const getLogs = () => `STDOUT:\n${stdout}\nSTDERR:\n${stderr}`
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    await waitForHealth(baseUrl, child, getLogs)
  } catch (error) {
    child.kill()
    throw error
  }

  return {
    baseUrl,
    port,
    getLogs,
    async stop() {
      if (child.exitCode !== null) {
        return
      }

      child.kill()
      await Promise.race([
        once(child, 'exit'),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ])

      if (child.exitCode === null) {
        child.kill('SIGKILL')
      }
    },
  }
}

export async function apiRequest(baseUrl, pathname, options = {}) {
  const {
    method = 'GET',
    body,
    rawBody,
    cookie,
    csrf,
    headers = {},
  } = options
  const finalHeaders = { ...headers }

  if (cookie) {
    finalHeaders.Cookie = cookie
  }

  if (csrf) {
    finalHeaders['X-CSRF-Token'] = csrf
  }

  let payload

  if (rawBody !== undefined) {
    payload = rawBody
    finalHeaders['Content-Type'] ??= 'application/json'
  } else if (body !== undefined) {
    payload = JSON.stringify(body)
    finalHeaders['Content-Type'] = 'application/json'
  }

  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: finalHeaders,
    body: payload,
  })
  const text = await response.text()
  let parsed = null

  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = text
    }
  }

  const setCookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : []

  return {
    status: response.status,
    body: parsed,
    headers: response.headers,
    setCookies,
  }
}

export async function login(
  baseUrl,
  { email = TEST_ADMIN_EMAIL, password = TEST_ADMIN_PASSWORD, ip } = {},
) {
  const headers = ip ? { 'X-Forwarded-For': ip } : {}
  const result = await apiRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email, password },
    headers,
  })
  const rawSetCookie = result.setCookies.find((cookie) =>
    cookie.startsWith('pingwatch_session='),
  )

  return {
    ...result,
    cookie: rawSetCookie ? rawSetCookie.split(';')[0] : null,
    rawSetCookie: rawSetCookie ?? null,
    csrfToken: result.body?.csrfToken ?? null,
  }
}
