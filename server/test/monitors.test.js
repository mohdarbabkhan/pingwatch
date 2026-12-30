import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  apiRequest,
  login,
  queryTestDb,
  startTestServer,
} from './helpers.js'

let server
let auth

before(async () => {
  server = await startTestServer()
  auth = await login(server.baseUrl)
})

after(async () => {
  await server.stop()
})

function authed(path, options = {}) {
  return apiRequest(server.baseUrl, path, {
    ...options,
    cookie: options.cookie ?? auth.cookie,
    csrf: options.csrf ?? auth.csrfToken,
  })
}

test('creates monitors, trims fields, applies defaults, and lists newest first', async () => {
  const first = await authed('/api/monitors', {
    method: 'POST',
    body: { name: '  Example  ', url: ' https://example.com ' },
  })

  assert.equal(first.status, 201)
  assert.equal(first.body.monitor.id, 1)
  assert.equal(first.body.monitor.name, 'Example')
  assert.equal(first.body.monitor.url, 'https://example.com')
  assert.equal(first.body.monitor.checkIntervalSeconds, 60)
  assert.equal(first.body.monitor.isActive, true)
  assert.equal(first.body.monitor.latestCheck, null)
  assert.equal(first.body.monitor.uptime24h, null)
  assert.equal(first.body.monitor.checksLast24h, 0)
  assert.ok(first.body.monitor.createdAt)

  const second = await authed('/api/monitors', {
    method: 'POST',
    body: {
      name: 'Second site',
      url: 'https://example.org/health',
      checkIntervalSeconds: 30,
    },
  })

  assert.equal(second.status, 201)
  assert.equal(second.body.monitor.id, 2)
  assert.equal(second.body.monitor.checkIntervalSeconds, 30)

  const list = await authed('/api/monitors')
  assert.equal(list.status, 200)
  assert.deepEqual(
    list.body.monitors.map((monitor) => monitor.id),
    [2, 1],
  )
})

test('rejects invalid fields and unsafe SSRF URLs without inserting rows', async () => {
  const invalidBodies = [
    [{}, 'name'],
    [{ name: '   ', url: 'https://example.com' }, 'name'],
    [{ name: 'x', url: 'ftp://example.com' }, 'url'],
    [{ name: 'x', url: 'https://example.com', checkIntervalSeconds: 0 }, 'checkIntervalSeconds'],
    [{ name: 'x', url: 'https://example.com', checkIntervalSeconds: 1.5 }, 'checkIntervalSeconds'],
    [{ name: 'x', url: 'https://example.com', checkIntervalSeconds: 2147483648 }, 'checkIntervalSeconds'],
  ]

  for (const [body, field] of invalidBodies) {
    const result = await authed('/api/monitors', { method: 'POST', body })
    assert.equal(result.status, 400)
    assert.ok(result.body.errors[field], `expected errors.${field}`)
  }

  const arrayBody = await authed('/api/monitors', {
    method: 'POST',
    body: ['not', 'an', 'object'],
  })
  assert.equal(arrayBody.status, 400)
  assert.ok(arrayBody.body.errors.body)

  const unsafeUrls = [
    'http://localhost:4100/ok',
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:45999/',
    'http://10.0.0.5/',
    'http://172.16.0.1/',
    'http://192.168.1.10/',
    'http://[::1]/',
    'http://[fe80::1]/',
    'https://example.com:8443/',
    'http://example.com:22/',
    'http://user:pass@example.com/',
    'http://printer.local/',
    'http://intranet/',
  ]

  for (const url of unsafeUrls) {
    const result = await authed('/api/monitors', {
      method: 'POST',
      body: { name: 'Unsafe', url },
    })
    assert.equal(result.status, 400, `${url} should be rejected`)
    assert.ok(result.body.errors.url, `${url} should explain the URL error`)
  }

  const list = await authed('/api/monitors')
  assert.equal(list.body.monitors.length, 2)
})

test('returns latest-check stats and paginated history ordered newest first', async () => {
  await queryTestDb(
    `INSERT INTO check_results
       (monitor_id, status, http_status, response_time_ms, error_message, checked_at)
     VALUES
       ($1, 'up', 200, 120, NULL, NOW() - INTERVAL '3 minutes'),
       ($1, 'down', 503, 30, 'HTTP 503', NOW() - INTERVAL '2 minutes'),
       ($1, 'up', 200, 80, NULL, NOW() - INTERVAL '1 minute')`,
    [1],
  )

  const list = await authed('/api/monitors')
  const monitored = list.body.monitors.find((monitor) => monitor.id === 1)

  assert.equal(monitored.latestCheck.status, 'up')
  assert.equal(monitored.latestCheck.httpStatus, 200)
  assert.equal(monitored.latestCheck.responseTimeMs, 80)
  assert.equal(monitored.latestCheck.errorMessage, null)
  assert.equal(monitored.uptime24h, 66.7)
  assert.equal(monitored.checksLast24h, 3)

  const limited = await authed('/api/monitors/1/checks?limit=2')
  assert.equal(limited.status, 200)
  assert.equal(limited.body.monitorId, 1)
  assert.equal(limited.body.checks.length, 2)
  assert.equal(limited.body.checks[0].httpStatus, 200)
  assert.equal(limited.body.checks[0].responseTimeMs, 80)
  assert.equal(limited.body.checks[1].httpStatus, 503)
  assert.equal(limited.body.checks[1].errorMessage, 'HTTP 503')

  const all = await authed('/api/monitors/1/checks')
  assert.deepEqual(
    all.body.checks.map((check) => check.status),
    ['up', 'down', 'up'],
  )

  for (const query of ['limit=0', 'limit=101', 'limit=abc']) {
    const result = await authed(`/api/monitors/1/checks?${query}`)
    assert.equal(result.status, 400)
  }

  for (const badId of ['abc', '0', '1.5']) {
    const result = await authed(`/api/monitors/${badId}/checks`)
    assert.equal(result.status, 400)
  }

  const missing = await authed('/api/monitors/999999999/checks')
  assert.equal(missing.status, 404)
  assert.deepEqual(missing.body, { error: 'Monitor not found.' })
})

test('edits fields, preserves stats, and pauses/resumes through isActive', async () => {
  const beforeEdit = (await authed('/api/monitors')).body.monitors.find(
    (monitor) => monitor.id === 1,
  )
  const latestCheckId = beforeEdit.latestCheck.id

  const edited = await authed('/api/monitors/1', {
    method: 'PATCH',
    body: {
      name: '  Renamed  ',
      url: ' https://example.net/status ',
      checkIntervalSeconds: 15,
    },
  })

  assert.equal(edited.status, 200)
  assert.equal(edited.body.monitor.name, 'Renamed')
  assert.equal(edited.body.monitor.url, 'https://example.net/status')
  assert.equal(edited.body.monitor.checkIntervalSeconds, 15)
  assert.equal(edited.body.monitor.isActive, true)
  assert.equal(edited.body.monitor.createdAt, beforeEdit.createdAt)
  assert.equal(edited.body.monitor.latestCheck.id, latestCheckId)
  assert.equal(edited.body.monitor.checksLast24h, 3)
  assert.equal(edited.body.monitor.uptime24h, 66.7)

  const paused = await authed('/api/monitors/1', {
    method: 'PATCH',
    body: { isActive: false },
  })
  assert.equal(paused.status, 200)
  assert.equal(paused.body.monitor.isActive, false)
  assert.equal(paused.body.monitor.name, 'Renamed')
  assert.equal(paused.body.monitor.url, 'https://example.net/status')
  assert.equal(paused.body.monitor.latestCheck.id, latestCheckId)

  const resumed = await authed('/api/monitors/1', {
    method: 'PATCH',
    body: { isActive: true },
  })
  assert.equal(resumed.status, 200)
  assert.equal(resumed.body.monitor.isActive, true)

  const invalidUpdates = [
    [{}, 'body'],
    [{ name: '   ' }, 'name'],
    [{ url: 'ftp://invalid.example' }, 'url'],
    [{ url: 'http://169.254.169.254/' }, 'url'],
    [{ checkIntervalSeconds: 0 }, 'checkIntervalSeconds'],
    [{ isActive: 'false' }, 'isActive'],
  ]

  for (const [body, field] of invalidUpdates) {
    const result = await authed('/api/monitors/1', { method: 'PATCH', body })
    assert.equal(result.status, 400)
    assert.ok(result.body.errors[field], `expected errors.${field}`)
  }

  const arrayPatch = await authed('/api/monitors/1', {
    method: 'PATCH',
    body: ['not', 'an', 'object'],
  })
  assert.equal(arrayPatch.status, 400)
  assert.ok(arrayPatch.body.errors.body)

  const invalidId = await authed('/api/monitors/abc', {
    method: 'PATCH',
    body: { name: 'x' },
  })
  assert.equal(invalidId.status, 400)

  const missing = await authed('/api/monitors/999999999', {
    method: 'PATCH',
    body: { name: 'x' },
  })
  assert.equal(missing.status, 404)
})

test('deletes a monitor, cascades its check history, and returns 404 afterward', async () => {
  const removed = await authed('/api/monitors/1', { method: 'DELETE' })

  assert.equal(removed.status, 204)
  assert.equal(removed.body, null)

  const historyAfter = await authed('/api/monitors/1/checks')
  assert.equal(historyAfter.status, 404)

  const deleteAgain = await authed('/api/monitors/1', { method: 'DELETE' })
  assert.equal(deleteAgain.status, 404)

  const patchDeleted = await authed('/api/monitors/1', {
    method: 'PATCH',
    body: { name: 'Ghost' },
  })
  assert.equal(patchDeleted.status, 404)

  const list = await authed('/api/monitors')
  assert.deepEqual(
    list.body.monitors.map((monitor) => monitor.id),
    [2],
  )

  const remainingChecks = await queryTestDb(
    'SELECT COUNT(*) AS count FROM check_results WHERE monitor_id = $1',
    [1],
  )
  assert.equal(Number(remainingChecks.rows[0].count), 0)

  const invalidDelete = await authed('/api/monitors/abc', { method: 'DELETE' })
  assert.equal(invalidDelete.status, 400)

  const missingDelete = await authed('/api/monitors/999999999', {
    method: 'DELETE',
  })
  assert.equal(missingDelete.status, 404)
})
