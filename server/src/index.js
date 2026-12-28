import express from 'express'
import { pool } from './db.js'
import { apiLimiter } from './rate-limit.js'
import authRouter from './routes/auth.js'
import monitorsRouter from './routes/monitors.js'

const app = express()
const PORT = Number(process.env.PORT) || 3001
const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS)

if (Number.isInteger(trustProxyHops) && trustProxyHops > 0) {
  app.set('trust proxy', trustProxyHops)
}

app.get('/api/healthz', (_request, response) => {
  response.json({ status: 'ok' })
})

app.get('/api/readyz', async (_request, response) => {
  try {
    await pool.query('SELECT 1')
    response.json({ status: 'ready', database: 'connected' })
  } catch (error) {
    console.error('Readiness check failed:', error.message)
    response.status(503).json({
      status: 'unavailable',
      database: 'disconnected',
    })
  }
})

app.use('/api', apiLimiter)
app.use(express.json())
app.use('/api/auth', authRouter)
app.use('/api/monitors', monitorsRouter)

app.use((error, _request, response, _next) => {
  if (error.type === 'entity.parse.failed') {
    return response
      .status(400)
      .json({ error: 'Request body must be valid JSON.' })
  }

  console.error('Unhandled request error:', error.message)

  if (response.headersSent) {
    return undefined
  }

  return response.status(500).json({ error: 'Internal server error.' })
})

app.listen(PORT, () => {
  console.log(`PingWatch API listening on http://localhost:${PORT}`)
})
