import crypto from 'node:crypto'
import { pool } from './db.js'

export const SESSION_COOKIE_NAME = 'pingwatch_session'
const SESSION_TTL_DAYS = Math.max(1, Number(process.env.SESSION_TTL_DAYS) || 7)
const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000
export const COOKIE_SECURE =
  process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production'

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function parseCookies(header = '') {
  const cookies = {}

  for (const part of header.split(';')) {
    const separator = part.indexOf('=')

    if (separator === -1) {
      continue
    }

    const key = part.slice(0, separator).trim()
    const rawValue = part.slice(separator + 1).trim()

    if (!key) {
      continue
    }

    try {
      cookies[key] = decodeURIComponent(rawValue)
    } catch {
      cookies[key] = rawValue
    }
  }

  return cookies
}

function tokensMatch(left, right) {
  const leftBuffer = Buffer.from(String(left))
  const rightBuffer = Buffer.from(String(right))

  return (
    leftBuffer.length === rightBuffer.length &&
    crypto.timingSafeEqual(leftBuffer, rightBuffer)
  )
}

export async function createSession(adminId) {
  const sessionToken = crypto.randomBytes(32).toString('base64url')
  const csrfToken = crypto.randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS)

  await pool.query('DELETE FROM admin_sessions WHERE expires_at <= NOW()')
  await pool.query(
    `INSERT INTO admin_sessions (token_hash, admin_id, csrf_token, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [hashToken(sessionToken), adminId, csrfToken, expiresAt],
  )

  return { sessionToken, csrfToken, expiresAt }
}

export function setSessionCookie(response, session) {
  response.cookie(SESSION_COOKIE_NAME, session.sessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: COOKIE_SECURE,
    path: '/',
    expires: session.expiresAt,
  })
}

export function clearSessionCookie(response) {
  response.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: COOKIE_SECURE,
    path: '/',
  })
}

export async function getSessionFromRequest(request) {
  const cookies = parseCookies(request.headers.cookie)
  const sessionToken = cookies[SESSION_COOKIE_NAME]

  if (!sessionToken) {
    return null
  }

  const tokenHash = hashToken(sessionToken)
  const result = await pool.query(
    `SELECT
       s.token_hash,
       s.csrf_token,
       s.expires_at,
       a.id AS admin_id,
       a.email
     FROM admin_sessions s
     JOIN admin_users a ON a.id = s.admin_id
     WHERE s.token_hash = $1
       AND s.expires_at > NOW()`,
    [tokenHash],
  )

  const row = result.rows[0]

  if (!row) {
    return null
  }

  return {
    tokenHash: row.token_hash,
    csrfToken: row.csrf_token,
    expiresAt: row.expires_at,
    adminId: row.admin_id,
    email: row.email,
  }
}

export async function destroySession(tokenHash) {
  await pool.query('DELETE FROM admin_sessions WHERE token_hash = $1', [
    tokenHash,
  ])
}

export async function requireAuth(request, response, next) {
  try {
    const session = await getSessionFromRequest(request)

    if (!session) {
      return response.status(401).json({ error: 'Authentication required.' })
    }

    request.auth = session
    return next()
  } catch (error) {
    return next(error)
  }
}

export function requireCsrf(request, response, next) {
  const headerToken = request.get('x-csrf-token')

  if (
    !request.auth ||
    !headerToken ||
    !tokensMatch(headerToken, request.auth.csrfToken)
  ) {
    return response.status(403).json({ error: 'Invalid CSRF token.' })
  }

  return next()
}
