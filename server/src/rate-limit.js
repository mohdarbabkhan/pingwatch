import { rateLimit } from 'express-rate-limit'

const MINUTE_MS = 60 * 1000

function positiveIntegerFromEnv(name, fallback) {
  const value = Number(process.env[name])
  return Number.isInteger(value) && value > 0 ? value : fallback
}

function limiter({ windowMinutesEnv, windowFallbackMinutes, maxEnv, maxFallback, identifier, error }) {
  return rateLimit({
    windowMs:
      positiveIntegerFromEnv(windowMinutesEnv, windowFallbackMinutes) * MINUTE_MS,
    limit: positiveIntegerFromEnv(maxEnv, maxFallback),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    identifier,
    handler: (_request, response, _next, options) => {
      response.status(options.statusCode).json({ error })
    },
  })
}

export const apiLimiter = limiter({
  windowMinutesEnv: 'RATE_LIMIT_API_WINDOW_MINUTES',
  windowFallbackMinutes: 15,
  maxEnv: 'RATE_LIMIT_API_MAX',
  maxFallback: 1000,
  identifier: 'pingwatch-api',
  error: 'Too many requests. Please try again later.',
})

export const loginLimiter = rateLimit({
  windowMs:
    positiveIntegerFromEnv('RATE_LIMIT_LOGIN_WINDOW_MINUTES', 15) * MINUTE_MS,
  limit: positiveIntegerFromEnv('RATE_LIMIT_LOGIN_MAX', 10),
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  identifier: 'pingwatch-login',
  handler: (_request, response, _next, options) => {
    response.status(options.statusCode).json({
      error: 'Too many login attempts. Please try again later.',
    })
  },
})

export const createMonitorLimiter = limiter({
  windowMinutesEnv: 'RATE_LIMIT_CREATE_WINDOW_MINUTES',
  windowFallbackMinutes: 60,
  maxEnv: 'RATE_LIMIT_CREATE_MAX',
  maxFallback: 30,
  identifier: 'pingwatch-create-monitor',
  error: 'Too many monitor creation attempts. Please try again later.',
})
