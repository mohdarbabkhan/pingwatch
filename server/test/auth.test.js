import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  apiRequest,
  login,
  startTestServer,
  TEST_ADMIN_EMAIL,
} from './helpers.js'

let server

before(async () => {
  server = await startTestServer()
})

after(async () => {
  await server.stop()
})

test('monitor endpoints and /api/auth/me require a valid session', async () => {
  for (const path of ['/api/monitors', '/api/monitors/1/checks', '/api/auth/me']) {
    const result = await apiRequest(server.baseUrl, path)

    assert.equal(result.status, 401, `${path} should require auth`)
    assert.deepEqual(result.body, { error: 'Authentication required.' })
  }

  const create = await apiRequest(server.baseUrl, '/api/monitors', {
    method: 'POST',
    body: { name: 'Anonymous', url: 'https://example.com' },
  })

  assert.equal(create.status, 401)
})

test('login rejects missing fields, malformed input, and wrong credentials', async () => {
  const empty = await apiRequest(server.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: {},
  })
  assert.equal(empty.status, 400)
  assert.deepEqual(empty.body, { error: 'Email and password are required.' })

  const arrayBody = await apiRequest(server.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: ['not', 'an', 'object'],
  })
  assert.equal(arrayBody.status, 400)

  const wrongPassword = await login(server.baseUrl, {
    password: 'definitely-wrong-password',
  })
  assert.equal(wrongPassword.status, 401)
  assert.deepEqual(wrongPassword.body, {
    error: 'Invalid email or password.',
  })
  assert.equal(wrongPassword.cookie, null)

  const wrongEmail = await login(server.baseUrl, {
    email: 'nobody@pingwatch.test',
  })
  assert.equal(wrongEmail.status, 401)
  assert.deepEqual(wrongEmail.body, {
    error: 'Invalid email or password.',
  })
  assert.equal(wrongEmail.cookie, null)
})

test('valid login sets a hardened session cookie and /api/auth/me returns the admin', async () => {
  const session = await login(server.baseUrl)

  assert.equal(session.status, 200)
  assert.equal(session.body.admin.email, TEST_ADMIN_EMAIL)
  assert.ok(session.cookie)
  assert.match(session.rawSetCookie, /HttpOnly/i)
  assert.match(session.rawSetCookie, /SameSite=Lax/i)
  assert.match(session.rawSetCookie, /Path=\//i)
  assert.ok(session.csrfToken)

  const me = await apiRequest(server.baseUrl, '/api/auth/me', {
    cookie: session.cookie,
  })

  assert.equal(me.status, 200)
  assert.equal(me.body.admin.email, TEST_ADMIN_EMAIL)
  assert.equal(me.body.csrfToken, session.csrfToken)
})

test('state-changing requests require the matching CSRF token', async () => {
  const session = await login(server.baseUrl)

  const noCsrfCreate = await apiRequest(server.baseUrl, '/api/monitors', {
    method: 'POST',
    cookie: session.cookie,
    body: { name: 'No CSRF', url: 'https://example.com' },
  })
  assert.equal(noCsrfCreate.status, 403)
  assert.deepEqual(noCsrfCreate.body, { error: 'Invalid CSRF token.' })

  const wrongCsrfCreate = await apiRequest(server.baseUrl, '/api/monitors', {
    method: 'POST',
    cookie: session.cookie,
    csrf: 'not-the-token',
    body: { name: 'Wrong CSRF', url: 'https://example.com' },
  })
  assert.equal(wrongCsrfCreate.status, 403)

  const noCsrfPatch = await apiRequest(server.baseUrl, '/api/monitors/1', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { name: 'No CSRF' },
  })
  assert.equal(noCsrfPatch.status, 403)

  const noCsrfDelete = await apiRequest(server.baseUrl, '/api/monitors/1', {
    method: 'DELETE',
    cookie: session.cookie,
  })
  assert.equal(noCsrfDelete.status, 403)

  const noCsrfLogout = await apiRequest(server.baseUrl, '/api/auth/logout', {
    method: 'POST',
    cookie: session.cookie,
  })
  assert.equal(noCsrfLogout.status, 403)

  const list = await apiRequest(server.baseUrl, '/api/monitors', {
    cookie: session.cookie,
  })
  assert.equal(list.status, 200)
  assert.deepEqual(list.body.monitors, [])
})

test('logout deletes the server-side session so the old cookie stops working', async () => {
  const session = await login(server.baseUrl)

  const logout = await apiRequest(server.baseUrl, '/api/auth/logout', {
    method: 'POST',
    cookie: session.cookie,
    csrf: session.csrfToken,
  })
  assert.equal(logout.status, 204)

  const meAfter = await apiRequest(server.baseUrl, '/api/auth/me', {
    cookie: session.cookie,
  })
  assert.equal(meAfter.status, 401)

  const monitorsAfter = await apiRequest(server.baseUrl, '/api/monitors', {
    cookie: session.cookie,
  })
  assert.equal(monitorsAfter.status, 401)

  const logoutAgain = await apiRequest(server.baseUrl, '/api/auth/logout', {
    method: 'POST',
    cookie: session.cookie,
    csrf: session.csrfToken,
  })
  assert.equal(logoutAgain.status, 401)
})

test('malformed JSON returns a clean JSON 400 response', async () => {
  const result = await apiRequest(server.baseUrl, '/api/auth/login', {
    method: 'POST',
    rawBody: '{ "email":',
  })

  assert.equal(result.status, 400)
  assert.deepEqual(result.body, {
    error: 'Request body must be valid JSON.',
  })
})
