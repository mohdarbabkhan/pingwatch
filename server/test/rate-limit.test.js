import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { apiRequest, login, startTestServer } from './helpers.js'

let server

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

before(async () => {
  server = await startTestServer({
    RATE_LIMIT_API_MAX: '15',
    RATE_LIMIT_LOGIN_MAX: '3',
    RATE_LIMIT_CREATE_MAX: '4',
  })
})

after(async () => {
  await server.stop()
})

test('general API limiter blocks after 15 requests from one IP while health stays exempt', async () => {
  const ip = '203.0.113.10'
  let firstHeaders

  for (let index = 1; index <= 15; index += 1) {
    const result = await apiRequest(server.baseUrl, '/api/auth/me', {
      headers: { 'X-Forwarded-For': ip },
    })
    assert.equal(result.status, 401)
    if (index === 1) {
      firstHeaders = result.headers
    }
  }

  assert.ok(
    Array.from(firstHeaders.keys()).some((name) =>
      name.toLowerCase().includes('ratelimit'),
    ),
  )

  const blocked = await apiRequest(server.baseUrl, '/api/auth/me', {
    headers: { 'X-Forwarded-For': ip },
  })
  assert.equal(blocked.status, 429)
  assert.deepEqual(blocked.body, {
    error: 'Too many requests. Please try again later.',
  })
  assert.ok(blocked.headers.get('retry-after'))

  const health = await apiRequest(server.baseUrl, '/api/healthz', {
    headers: { 'X-Forwarded-For': ip },
  })
  assert.equal(health.status, 200)

  const ready = await apiRequest(server.baseUrl, '/api/readyz', {
    headers: { 'X-Forwarded-For': ip },
  })
  assert.equal(ready.status, 200)
})

test('login limiter blocks the 4th failed attempt for one IP but not others', async () => {
  const blockedIp = '203.0.113.20'

  for (let index = 1; index <= 3; index += 1) {
    const result = await login(server.baseUrl, {
      ip: blockedIp,
      password: 'wrong-password',
    })
    assert.equal(result.status, 401)
  }

  const blocked = await login(server.baseUrl, { ip: blockedIp })
  assert.equal(blocked.status, 429)
  assert.deepEqual(blocked.body, {
    error: 'Too many login attempts. Please try again later.',
  })

  const otherIp = await login(server.baseUrl, { ip: '203.0.113.21' })
  assert.equal(otherIp.status, 200)
  assert.ok(otherIp.cookie)
})

test('successful logins do not exhaust the failed-login quota', async () => {
  const ip = '203.0.113.22'

  for (let index = 1; index <= 4; index += 1) {
    const result = await login(server.baseUrl, { ip })
    assert.equal(result.status, 200)
    await sleep(60)
  }
})

test('monitor creation limiter blocks the 5th POST while list and delete still work', async () => {
  const ip = '203.0.113.30'
  const session = await login(server.baseUrl, { ip })
  assert.equal(session.status, 200)

  for (let index = 1; index <= 4; index += 1) {
    const result = await apiRequest(server.baseUrl, '/api/monitors', {
      method: 'POST',
      headers: { 'X-Forwarded-For': ip },
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: {},
    })
    assert.equal(result.status, 400)
    assert.ok(result.body.errors.name)
  }

  const blocked = await apiRequest(server.baseUrl, '/api/monitors', {
    method: 'POST',
    headers: { 'X-Forwarded-For': ip },
    cookie: session.cookie,
    csrf: session.csrfToken,
    body: {},
  })
  assert.equal(blocked.status, 429)
  assert.deepEqual(blocked.body, {
    error: 'Too many monitor creation attempts. Please try again later.',
  })

  const list = await apiRequest(server.baseUrl, '/api/monitors', {
    headers: { 'X-Forwarded-For': ip },
    cookie: session.cookie,
  })
  assert.equal(list.status, 200)

  const deleteMissing = await apiRequest(
    server.baseUrl,
    '/api/monitors/999999999',
    {
      method: 'DELETE',
      headers: { 'X-Forwarded-For': ip },
      cookie: session.cookie,
      csrf: session.csrfToken,
    },
  )
  assert.equal(deleteMissing.status, 404)
})
