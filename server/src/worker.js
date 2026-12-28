import { pool } from './db.js'
import { requestSafeUrl } from './url-safety.js'

const POLL_INTERVAL_MS =
  Math.max(1, Number(process.env.WORKER_POLL_SECONDS) || 2) * 1000
const REQUEST_TIMEOUT_MS = Math.max(
  100,
  Number(process.env.WORKER_REQUEST_TIMEOUT_MS) || 10000,
)

const DUE_MONITORS_SQL = `
  SELECT m.id, m.name, m.url
  FROM monitors m
  LEFT JOIN LATERAL (
    SELECT checked_at
    FROM check_results
    WHERE monitor_id = m.id
    ORDER BY checked_at DESC, id DESC
    LIMIT 1
  ) latest ON TRUE
  WHERE m.is_active = TRUE
    AND (
      latest.checked_at IS NULL
      OR latest.checked_at + (m.check_interval_seconds * INTERVAL '1 second') <= NOW()
    )
  ORDER BY m.id
`

async function checkUrl(url) {
  const startedAt = performance.now()

  try {
    const result = await requestSafeUrl(url, REQUEST_TIMEOUT_MS)
    const responseTimeMs = Math.round(performance.now() - startedAt)
    const isUp = result.statusCode >= 200 && result.statusCode < 400

    return {
      status: isUp ? 'up' : 'down',
      httpStatus: result.statusCode,
      responseTimeMs,
      errorMessage: isUp ? null : `HTTP ${result.statusCode}`,
    }
  } catch (error) {
    const responseTimeMs = Math.round(performance.now() - startedAt)
    const isTimeout =
      error.name === 'TimeoutError' || error.name === 'AbortError'
    const rawMessage = isTimeout
      ? error.message
      : error.message || error.code || 'Request failed'

    return {
      status: 'down',
      httpStatus: null,
      responseTimeMs,
      errorMessage: String(rawMessage).slice(0, 500),
    }
  }
}

async function checkDueMonitors() {
  const dueResult = await pool.query(DUE_MONITORS_SQL)

  if (dueResult.rows.length === 0) {
    return
  }

  await Promise.all(
    dueResult.rows.map(async (monitor) => {
      const result = await checkUrl(monitor.url)

      const insertResult = await pool.query(
        `INSERT INTO check_results
          (monitor_id, status, http_status, response_time_ms, error_message)
         SELECT m.id, $2, $3, $4, $5
         FROM monitors m
         WHERE m.id = $1`,
        [
          monitor.id,
          result.status,
          result.httpStatus,
          result.responseTimeMs,
          result.errorMessage,
        ],
      )

      if (insertResult.rowCount === 0) {
        return
      }

      const errorDetail = result.errorMessage ? ` - ${result.errorMessage}` : ''
      console.log(
        `[${result.status.toUpperCase()}] ${monitor.name} (${monitor.url}) in ${result.responseTimeMs} ms${errorDetail}`,
      )
    }),
  )
}

let timer = null
let running = true

async function loop() {
  if (!running) {
    return
  }

  try {
    await checkDueMonitors()
  } catch (error) {
    console.error('Worker cycle failed:', error.message)
  }

  if (running) {
    timer = setTimeout(loop, POLL_INTERVAL_MS)
  }
}

async function shutdown(signal) {
  if (!running) {
    return
  }

  running = false
  if (timer) {
    clearTimeout(timer)
  }

  console.log(`\nReceived ${signal}. Stopping PingWatch worker...`)
  await pool.end()
}

process.on('SIGINT', () => {
  shutdown('SIGINT')
})
process.on('SIGTERM', () => {
  shutdown('SIGTERM')
})

console.log(
  `PingWatch worker started. Polling every ${POLL_INTERVAL_MS / 1000}s, request timeout ${REQUEST_TIMEOUT_MS} ms.`,
)
loop()
