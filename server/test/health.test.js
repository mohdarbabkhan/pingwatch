import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { apiRequest, startTestServer } from './helpers.js'

let server

before(async () => {
  server = await startTestServer()
})

after(async () => {
  await server.stop()
})

test('GET /api/healthz reports the API process is alive without authentication', async () => {
  const result = await apiRequest(server.baseUrl, '/api/healthz')

  assert.equal(result.status, 200)
  assert.deepEqual(result.body, { status: 'ok' })
})

test('GET /api/readyz reports PostgreSQL is connected', async () => {
  const result = await apiRequest(server.baseUrl, '/api/readyz')

  assert.equal(result.status, 200)
  assert.deepEqual(result.body, { status: 'ready', database: 'connected' })
})
