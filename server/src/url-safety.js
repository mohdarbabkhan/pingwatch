import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'

const DEFAULT_ALLOWED_PORTS = '80,443'
const parsedPorts = (process.env.ALLOWED_URL_PORTS || DEFAULT_ALLOWED_PORTS)
  .split(',')
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isInteger(value) && value > 0 && value <= 65535)
const ALLOWED_PORTS = new Set(
  parsedPorts.length > 0 ? parsedPorts : [80, 443],
)
const TEST_ALLOWLIST = new Set(
  (process.env.SSRF_TEST_ALLOWLIST || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean),
)

const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export class UnsafeUrlError extends Error {
  constructor(message) {
    super(message)
    this.name = 'UnsafeUrlError'
  }
}

function normalizeHostname(hostname) {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1)
  }

  return hostname
}

function getEffectivePort(url) {
  if (url.port) {
    return Number(url.port)
  }

  return url.protocol === 'https:' ? 443 : 80
}

function isAllowlisted(url) {
  const entry = `${normalizeHostname(url.hostname).toLowerCase()}:${getEffectivePort(url)}`
  return TEST_ALLOWLIST.has(entry)
}

function parseIpv4(address) {
  const parts = address.split('.')

  if (parts.length !== 4) {
    return null
  }

  const octets = parts.map((part) =>
    /^\d{1,3}$/.test(part) ? Number(part) : Number.NaN,
  )

  if (octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
    return null
  }

  return octets
}

function isPrivateIpv4Octets([first, second, third]) {
  if (first === 0) return true
  if (first === 10) return true
  if (first === 100 && second >= 64 && second <= 127) return true
  if (first === 127) return true
  if (first === 169 && second === 254) return true
  if (first === 172 && second >= 16 && second <= 31) return true
  if (first === 192 && second === 0 && third === 0) return true
  if (first === 192 && second === 0 && third === 2) return true
  if (first === 192 && second === 88 && third === 99) return true
  if (first === 192 && second === 168) return true
  if (first === 198 && (second === 18 || second === 19)) return true
  if (first === 198 && second === 51 && third === 100) return true
  if (first === 203 && second === 0 && third === 113) return true
  if (first >= 224) return true

  return false
}

function parseIpv6(address) {
  let input = address.toLowerCase().split('%')[0]

  if (!input.includes(':')) {
    return null
  }

  const lastColon = input.lastIndexOf(':')
  const tail = input.slice(lastColon + 1)

  if (tail.includes('.')) {
    const octets = parseIpv4(tail)

    if (!octets) {
      return null
    }

    const high = ((octets[0] << 8) | octets[1]).toString(16)
    const low = ((octets[2] << 8) | octets[3]).toString(16)
    input = `${input.slice(0, lastColon + 1)}${high}:${low}`
  }

  const sections = input.split('::')

  if (sections.length > 2) {
    return null
  }

  const left = sections[0] === '' ? [] : sections[0].split(':')
  const right = sections.length === 2 && sections[1] !== '' ? sections[1].split(':') : []
  const missing = 8 - (left.length + right.length)

  if (sections.length === 1 && missing !== 0) {
    return null
  }

  if (sections.length === 2 && missing < 1) {
    return null
  }

  const groups = [...left, ...Array(missing).fill('0'), ...right]

  if (
    groups.length !== 8 ||
    groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))
  ) {
    return null
  }

  return groups.map((group) => Number.parseInt(group, 16))
}

function isPrivateIpv6Groups(groups) {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups

  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0) {
    if (g5 === 0xffff) {
      return isPrivateIpv4Octets([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff])
    }

    return true
  }

  if (g0 === 0x2002) {
    return isPrivateIpv4Octets([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff])
  }

  if (g0 === 0x2001 && (g1 === 0x0000 || g1 === 0x0db8)) {
    return true
  }

  if (g0 === 0x2001 && g1 === 0x0002 && g2 === 0) {
    return true
  }

  if (g0 === 0x3ffe) {
    return true
  }

  if ((g0 & 0xfe00) === 0xfc00) {
    return true
  }

  if ((g0 & 0xffc0) === 0xfe80) {
    return true
  }

  if ((g0 & 0xff00) === 0xff00) {
    return true
  }

  if ((g0 & 0xe000) !== 0x2000) {
    return true
  }

  return false
}

export function isPrivateAddress(address) {
  const cleaned = normalizeHostname(String(address)).split('%')[0]
  const version = net.isIP(cleaned)

  if (version === 4) {
    const octets = parseIpv4(cleaned)
    return octets ? isPrivateIpv4Octets(octets) : true
  }

  if (version === 6) {
    const groups = parseIpv6(cleaned)
    return groups ? isPrivateIpv6Groups(groups) : true
  }

  return true
}

function isValidHostname(hostname) {
  const normalized = hostname.replace(/\.+$/, '')

  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.internal')
  ) {
    return false
  }

  if (!normalized.includes('.')) {
    return false
  }

  return true
}

export function validateUrlSyntax(input) {
  let url

  try {
    url = new URL(input)
  } catch {
    throw new UnsafeUrlError('URL must be a valid http:// or https:// address.')
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError('URL must be a valid http:// or https:// address.')
  }

  if (url.username || url.password) {
    throw new UnsafeUrlError('URL must not include a username or password.')
  }

  const allowlisted = isAllowlisted(url)
  const hostname = normalizeHostname(url.hostname).toLowerCase()

  if (!hostname) {
    throw new UnsafeUrlError('URL must include a hostname.')
  }

  if (net.isIP(hostname) !== 0) {
    if (!allowlisted && isPrivateAddress(hostname)) {
      throw new UnsafeUrlError(
        'URL must not point to a private, loopback, link-local, or reserved address.',
      )
    }
  } else if (!isValidHostname(hostname)) {
    throw new UnsafeUrlError('URL hostname is not allowed.')
  }

  if (!allowlisted && !ALLOWED_PORTS.has(getEffectivePort(url))) {
    throw new UnsafeUrlError(
      `URL port is not allowed. Allowed ports: ${[...ALLOWED_PORTS].join(', ')}.`,
    )
  }

  return url
}

export async function resolveSafeUrl(input) {
  const url = validateUrlSyntax(input)
  const hostname = normalizeHostname(url.hostname)
  let addresses

  if (net.isIP(hostname) !== 0) {
    addresses = [{ address: hostname, family: net.isIP(hostname) }]
  } else {
    try {
      addresses = await dns.lookup(hostname, { all: true, verbatim: true })
    } catch {
      throw new UnsafeUrlError('URL host could not be resolved.')
    }
  }

  if (!addresses.length) {
    throw new UnsafeUrlError('URL host could not be resolved.')
  }

  if (
    !isAllowlisted(url) &&
    addresses.some((entry) => isPrivateAddress(entry.address))
  ) {
    throw new UnsafeUrlError(
      'URL resolves to a private, loopback, link-local, or reserved address.',
    )
  }

  return { url, addresses }
}

function createPinnedLookup(addresses) {
  return (_hostname, options, callback) => {
    const lookupOptions = typeof options === 'function' ? {} : options || {}
    const done = typeof options === 'function' ? options : callback

    if (lookupOptions.all) {
      done(
        null,
        addresses.map((entry) => ({
          address: entry.address,
          family: entry.family,
        })),
      )
      return
    }

    done(null, addresses[0].address, addresses[0].family)
  }
}

function createTimeoutError(timeoutMs) {
  const error = new Error(`Request timed out after ${timeoutMs} ms`)
  error.name = 'TimeoutError'
  return error
}

function requestOnce({ url, addresses }, timeoutMs, totalTimeoutMs) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http
    let settled = false
    let timer = null

    function finish(callback, value) {
      if (settled) {
        return
      }

      settled = true
      clearTimeout(timer)
      callback(value)
    }

    const request = transport.request(
      url,
      {
        method: 'GET',
        headers: {
          'User-Agent': 'PingWatch/0.1',
          Accept: '*/*',
        },
        lookup: createPinnedLookup(addresses),
        autoSelectFamily: true,
      },
      (response) => {
        const result = {
          statusCode: response.statusCode ?? 0,
          headers: response.headers,
        }

        response.on('error', () => {})
        response.destroy()
        finish(resolve, result)
      },
    )

    timer = setTimeout(() => {
      request.destroy(createTimeoutError(totalTimeoutMs))
    }, timeoutMs)

    request.on('error', (error) => finish(reject, error))
    request.end()
  })
}

export async function requestSafeUrl(
  urlString,
  timeoutMs,
  maxRedirects = MAX_REDIRECTS,
) {
  const deadline = Date.now() + timeoutMs
  let currentUrl = urlString

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
    const resolved = await resolveSafeUrl(currentUrl)
    const remaining = deadline - Date.now()

    if (remaining <= 0) {
      throw createTimeoutError(timeoutMs)
    }

    const response = await requestOnce(resolved, remaining, timeoutMs)
    const location = response.headers.location

    if (REDIRECT_STATUSES.has(response.statusCode) && location) {
      if (redirectCount === maxRedirects) {
        throw new UnsafeUrlError('Too many redirects.')
      }

      try {
        currentUrl = new URL(location, resolved.url).toString()
      } catch {
        throw new UnsafeUrlError('Redirect URL is not valid.')
      }

      continue
    }

    return {
      statusCode: response.statusCode,
      finalUrl: resolved.url.toString(),
    }
  }

  throw new UnsafeUrlError('Too many redirects.')
}
