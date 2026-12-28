import argon2 from 'argon2'
import { pool } from './db.js'

async function main() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase()
  const password = process.env.ADMIN_PASSWORD || ''

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Set ADMIN_EMAIL to a valid email address.')
  }

  if (password.length < 12) {
    throw new Error('Set ADMIN_PASSWORD to at least 12 characters.')
  }

  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id,
  })
  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    await client.query(
      `INSERT INTO admin_users (id, email, password_hash)
       VALUES (1, $1, $2)
       ON CONFLICT (id) DO UPDATE
       SET email = EXCLUDED.email,
           password_hash = EXCLUDED.password_hash,
           created_at = NOW()`,
      [email, passwordHash],
    )
    await client.query('DELETE FROM admin_sessions')
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }

  console.log(`Admin account saved for ${email}. Existing sessions were cleared.`)
}

main()
  .catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
  .finally(() => pool.end())
