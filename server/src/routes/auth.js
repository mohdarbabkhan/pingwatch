import express from 'express'
import argon2 from 'argon2'
import { pool } from '../db.js'
import { loginLimiter } from '../rate-limit.js'
import {
  clearSessionCookie,
  createSession,
  destroySession,
  requireAuth,
  requireCsrf,
  setSessionCookie,
} from '../auth.js'

const router = express.Router()

router.post('/login', loginLimiter, async (request, response) => {
  const body = request.body

  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return response
      .status(400)
      .json({ error: 'Email and password are required.' })
  }

  const email =
    typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  const password = typeof body.password === 'string' ? body.password : ''

  if (!email || !password) {
    return response
      .status(400)
      .json({ error: 'Email and password are required.' })
  }

  try {
    const result = await pool.query(
      `SELECT id, email, password_hash
       FROM admin_users
       WHERE id = 1 AND email = $1`,
      [email],
    )
    const admin = result.rows[0]
    let passwordValid = false

    if (admin) {
      try {
        passwordValid = await argon2.verify(admin.password_hash, password)
      } catch {
        passwordValid = false
      }
    }

    if (!admin || !passwordValid) {
      return response
        .status(401)
        .json({ error: 'Invalid email or password.' })
    }

    const session = await createSession(admin.id)
    setSessionCookie(response, session)

    return response.json({
      admin: { email: admin.email },
      csrfToken: session.csrfToken,
    })
  } catch (error) {
    console.error('Login failed:', error.message)
    return response.status(500).json({ error: 'Could not sign in.' })
  }
})

router.get('/me', requireAuth, (request, response) => {
  response.json({
    admin: { email: request.auth.email },
    csrfToken: request.auth.csrfToken,
  })
})

router.post(
  '/logout',
  requireAuth,
  requireCsrf,
  async (request, response) => {
    try {
      await destroySession(request.auth.tokenHash)
      clearSessionCookie(response)
      return response.status(204).send()
    } catch (error) {
      console.error('Logout failed:', error.message)
      return response.status(500).json({ error: 'Could not log out.' })
    }
  },
)

export default router
