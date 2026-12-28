import express from 'express'
import { pool } from '../db.js'
import { requireAuth, requireCsrf } from '../auth.js'
import { createMonitorLimiter } from '../rate-limit.js'
import { UnsafeUrlError, validateUrlSyntax } from '../url-safety.js'

const router = express.Router()
const MAX_HISTORY_LIMIT = 100

const MONITOR_RETURNING_COLUMNS = `
  id,
  name,
  url,
  check_interval_seconds,
  is_active,
  created_at
`

const MONITOR_SELECT = `
  SELECT
    m.id,
    m.name,
    m.url,
    m.check_interval_seconds,
    m.is_active,
    m.created_at,
    latest.id AS latest_check_id,
    latest.status AS latest_check_status,
    latest.http_status AS latest_check_http_status,
    latest.response_time_ms AS latest_check_response_time_ms,
    latest.error_message AS latest_check_error_message,
    latest.checked_at AS latest_checked_at,
    summary.total AS checks_last_24h,
    summary.up AS up_checks_last_24h
  FROM monitors m
  LEFT JOIN LATERAL (
    SELECT id, status, http_status, response_time_ms, error_message, checked_at
    FROM check_results
    WHERE monitor_id = m.id
    ORDER BY checked_at DESC, id DESC
    LIMIT 1
  ) latest ON TRUE
  LEFT JOIN LATERAL (
    SELECT
      CAST(COUNT(*) AS INTEGER) AS total,
      CAST(COUNT(*) FILTER (WHERE status = 'up') AS INTEGER) AS up
    FROM check_results
    WHERE monitor_id = m.id
      AND checked_at >= NOW() - INTERVAL '24 hours'
  ) summary ON TRUE
`

const UPDATE_COLUMNS = {
  name: 'name',
  url: 'url',
  checkIntervalSeconds: 'check_interval_seconds',
  isActive: 'is_active',
}

function parseMonitorId(rawId) {
  if (!/^[1-9]\d*$/.test(rawId)) {
    return null
  }

  const monitorId = Number(rawId)
  return Number.isSafeInteger(monitorId) ? monitorId : null
}

function toCheck(row) {
  return {
    id: Number(row.id),
    status: row.status,
    httpStatus: row.http_status,
    responseTimeMs: row.response_time_ms,
    errorMessage: row.error_message,
    checkedAt: row.checked_at,
  }
}

function toMonitor(row) {
  const checksLast24h = row.checks_last_24h ?? 0
  const upChecksLast24h = row.up_checks_last_24h ?? 0
  const hasLatestCheck =
    row.latest_check_id !== null && row.latest_check_id !== undefined

  return {
    id: Number(row.id),
    name: row.name,
    url: row.url,
    checkIntervalSeconds: row.check_interval_seconds,
    isActive: row.is_active,
    createdAt: row.created_at,
    latestCheck: hasLatestCheck
      ? {
          id: Number(row.latest_check_id),
          status: row.latest_check_status,
          httpStatus: row.latest_check_http_status,
          responseTimeMs: row.latest_check_response_time_ms,
          errorMessage: row.latest_check_error_message,
          checkedAt: row.latest_checked_at,
        }
      : null,
    uptime24h:
      checksLast24h > 0
        ? Math.round((upChecksLast24h / checksLast24h) * 1000) / 10
        : null,
    checksLast24h,
  }
}

function validateName(value, errors) {
  const name = typeof value === 'string' ? value.trim() : ''

  if (!name) {
    errors.name = 'Name is required.'
    return undefined
  }

  if (name.length > 100) {
    errors.name = 'Name must be 100 characters or fewer.'
    return undefined
  }

  return name
}

function validateUrl(value, errors) {
  const url = typeof value === 'string' ? value.trim() : ''

  if (!url) {
    errors.url = 'URL is required.'
    return undefined
  }

  if (url.length > 2048) {
    errors.url = 'URL must be 2048 characters or fewer.'
    return undefined
  }

  try {
    validateUrlSyntax(url)
  } catch (error) {
    errors.url =
      error instanceof UnsafeUrlError
        ? error.message
        : 'URL must be a valid http:// or https:// address.'
    return undefined
  }

  return url
}

function validateCheckIntervalSeconds(value, errors) {
  if (
    !Number.isInteger(value) ||
    value < 1 ||
    value > 2147483647
  ) {
    errors.checkIntervalSeconds =
      'Check interval must be a whole number of seconds between 1 and 2147483647.'
    return undefined
  }

  return value
}

function isJsonObject(body) {
  return body !== null && typeof body === 'object' && !Array.isArray(body)
}

function validateMonitorInput(body) {
  if (!isJsonObject(body)) {
    return { errors: { body: 'Request body must be a JSON object.' } }
  }

  const errors = {}
  const name = validateName(body.name, errors)
  const url = validateUrl(body.url, errors)
  const checkIntervalSeconds = validateCheckIntervalSeconds(
    body.checkIntervalSeconds === undefined ? 60 : body.checkIntervalSeconds,
    errors,
  )

  return { errors, values: { name, url, checkIntervalSeconds } }
}

function validateMonitorUpdate(body) {
  if (!isJsonObject(body)) {
    return { errors: { body: 'Request body must be a JSON object.' } }
  }

  const supportedFields = ['name', 'url', 'checkIntervalSeconds', 'isActive']
  const providedFields = supportedFields.filter((field) =>
    Object.prototype.hasOwnProperty.call(body, field),
  )

  if (providedFields.length === 0) {
    return {
      errors: {
        body: 'Provide at least one of: name, url, checkIntervalSeconds, isActive.',
      },
    }
  }

  const errors = {}
  const values = {}

  if (providedFields.includes('name')) {
    values.name = validateName(body.name, errors)
  }

  if (providedFields.includes('url')) {
    values.url = validateUrl(body.url, errors)
  }

  if (providedFields.includes('checkIntervalSeconds')) {
    values.checkIntervalSeconds = validateCheckIntervalSeconds(
      body.checkIntervalSeconds,
      errors,
    )
  }

  if (providedFields.includes('isActive')) {
    if (typeof body.isActive !== 'boolean') {
      errors.isActive = 'isActive must be true or false.'
    } else {
      values.isActive = body.isActive
    }
  }

  return { errors, values }
}

async function findMonitorById(monitorId) {
  const result = await pool.query(`${MONITOR_SELECT} WHERE m.id = $1`, [
    monitorId,
  ])

  return result.rows[0] ? toMonitor(result.rows[0]) : null
}

function invalidIdResponse(response) {
  return response
    .status(400)
    .json({ error: 'Monitor id must be a positive whole number.' })
}

router.use(requireAuth)

router.get('/', async (_request, response) => {
  try {
    const result = await pool.query(
      `${MONITOR_SELECT} ORDER BY m.created_at DESC, m.id DESC`,
    )

    response.json({ monitors: result.rows.map(toMonitor) })
  } catch (error) {
    console.error('Failed to list monitors:', error.message)
    response.status(500).json({ error: 'Could not load monitors.' })
  }
})

router.post('/', createMonitorLimiter, requireCsrf, async (request, response) => {
  const { errors, values } = validateMonitorInput(request.body)

  if (Object.keys(errors).length > 0) {
    return response.status(400).json({ errors })
  }

  try {
    const result = await pool.query(
      `INSERT INTO monitors (name, url, check_interval_seconds)
       VALUES ($1, $2, $3)
       RETURNING ${MONITOR_RETURNING_COLUMNS}`,
      [values.name, values.url, values.checkIntervalSeconds],
    )

    return response.status(201).json({ monitor: toMonitor(result.rows[0]) })
  } catch (error) {
    console.error('Failed to create monitor:', error.message)
    return response.status(500).json({ error: 'Could not create monitor.' })
  }
})

router.patch('/:id', requireCsrf, async (request, response) => {
  const monitorId = parseMonitorId(request.params.id)

  if (monitorId === null) {
    return invalidIdResponse(response)
  }

  const { errors, values } = validateMonitorUpdate(request.body)

  if (Object.keys(errors).length > 0) {
    return response.status(400).json({ errors })
  }

  const entries = Object.entries(values)
  const setClauses = entries.map(
    ([field], index) => `${UPDATE_COLUMNS[field]} = $${index + 1}`,
  )
  const updateValues = entries.map(([, value]) => value)

  try {
    const updateResult = await pool.query(
      `UPDATE monitors
       SET ${setClauses.join(', ')}
       WHERE id = $${entries.length + 1}
       RETURNING id`,
      [...updateValues, monitorId],
    )

    if (updateResult.rowCount === 0) {
      return response.status(404).json({ error: 'Monitor not found.' })
    }

    const monitor = await findMonitorById(monitorId)

    if (!monitor) {
      return response.status(404).json({ error: 'Monitor not found.' })
    }

    return response.json({ monitor })
  } catch (error) {
    console.error('Failed to update monitor:', error.message)
    return response.status(500).json({ error: 'Could not update monitor.' })
  }
})

router.delete('/:id', requireCsrf, async (request, response) => {
  const monitorId = parseMonitorId(request.params.id)

  if (monitorId === null) {
    return invalidIdResponse(response)
  }

  try {
    const result = await pool.query(
      'DELETE FROM monitors WHERE id = $1 RETURNING id',
      [monitorId],
    )

    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'Monitor not found.' })
    }

    return response.status(204).send()
  } catch (error) {
    console.error('Failed to delete monitor:', error.message)
    return response.status(500).json({ error: 'Could not delete monitor.' })
  }
})

router.get('/:id/checks', async (request, response) => {
  const monitorId = parseMonitorId(request.params.id)

  if (monitorId === null) {
    return invalidIdResponse(response)
  }

  let limit = 20
  if (request.query.limit !== undefined) {
    const rawLimit = request.query.limit

    if (
      typeof rawLimit !== 'string' ||
      !/^\d+$/.test(rawLimit) ||
      Number(rawLimit) < 1 ||
      Number(rawLimit) > MAX_HISTORY_LIMIT
    ) {
      return response.status(400).json({
        error: `Limit must be a whole number between 1 and ${MAX_HISTORY_LIMIT}.`,
      })
    }

    limit = Number(rawLimit)
  }

  try {
    const monitorResult = await pool.query(
      'SELECT id FROM monitors WHERE id = $1',
      [monitorId],
    )

    if (monitorResult.rowCount === 0) {
      return response.status(404).json({ error: 'Monitor not found.' })
    }

    const checksResult = await pool.query(
      `SELECT id, status, http_status, response_time_ms, error_message, checked_at
       FROM check_results
       WHERE monitor_id = $1
       ORDER BY checked_at DESC, id DESC
       LIMIT $2`,
      [monitorId, limit],
    )

    return response.json({
      monitorId,
      checks: checksResult.rows.map(toCheck),
    })
  } catch (error) {
    console.error('Failed to load check history:', error.message)
    return response
      .status(500)
      .json({ error: 'Could not load check history.' })
  }
})

export default router
