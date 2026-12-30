import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

let targetServer
let targetBase
let safety

before(async () => {
  targetServer = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname

    if (pathname === '/ok') {
      response.writeHead(200, { 'Content-Type': 'text/plain' })
      response.end('ok')
      return
    }

    if (pathname === '/fail') {
      response.writeHead(503, { 'Content-Type': 'text/plain' })
      response.end('unavailable')
      return
    }

    if (pathname === '/slow') {
      setTimeout(() => {
        if (!response.writableEnded && !response.destroyed) {
          response.writeHead(200, { 'Content-Type': 'text/plain' })
          response.end('slow')
        }
      }, 500).unref()
      return
    }

    if (pathname === '/redirect-ok') {
      response.writeHead(302, { Location: '/ok' })
      response.end()
      return
    }

    if (pathname === '/redirect-private') {
      response.writeHead(302, { Location: 'http://127.0.0.1:45999/secret' })
      response.end()
      return
    }

    if (pathname === '/redirect-loop') {
      response.writeHead(302, { Location: '/redirect-loop' })
      response.end()
      return
    }

    response.writeHead(404, { 'Content-Type': 'text/plain' })
    response.end('not found')
  })

  await new Promise((resolve) => targetServer.listen(0, '127.0.0.1', resolve))
  const { port } = targetServer.address()
  targetBase = `http://127.0.0.1:${port}`
  process.env.SSRF_TEST_ALLOWLIST = `127.0.0.1:${port}`
  safety = await import('../src/url-safety.js')
})

after(async () => {
  targetServer.closeAllConnections?.()
  await new Promise((resolve) => targetServer.close(resolve))
})

test('classifies private, loopback, metadata, and reserved IP addresses', () => {
  const privateAddresses = [
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '2001:db8::1',
    '2002:7f00:1::1',
  ]
  const publicAddresses = [
    '8.8.8.8',
    '1.1.1.1',
    '93.184.216.34',
    '172.15.255.255',
    '172.32.0.1',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
    '::ffff:8.8.8.8',
  ]

  for (const address of privateAddresses) {
    assert.equal(safety.isPrivateAddress(address), true, address)
  }

  for (const address of publicAddresses) {
    assert.equal(safety.isPrivateAddress(address), false, address)
  }
})

test('validates URL syntax, ports, credentials, and hostnames', () => {
  for (const url of [
    'https://example.com',
    'http://example.com/path?x=1',
    'https://example.com:443/',
    'http://example.com:80/',
    `${targetBase}/ok`,
  ]) {
    assert.ok(safety.validateUrlSyntax(url), url)
  }

  const blocked = [
    ['ftp://example.com', /valid http:\/\/ or https:\/\//],
    ['http://localhost:4100/', /hostname is not allowed/],
    ['http://localhost.:4100/', /hostname is not allowed/],
    ['http://127.0.0.1:45999/', /private, loopback, link-local, or reserved/],
    ['http://169.254.169.254/latest/meta-data/', /private, loopback, link-local, or reserved/],
    ['http://10.0.0.5/', /private, loopback, link-local, or reserved/],
    ['http://[::1]/', /private, loopback, link-local, or reserved/],
    ['http://example.com:22/', /port is not allowed/],
    ['https://example.com:8443/', /port is not allowed/],
    ['http://user:pass@example.com/', /username or password/],
    ['http://printer.local/', /hostname is not allowed/],
    ['http://intranet/', /hostname is not allowed/],
  ]

  for (const [url, pattern] of blocked) {
    assert.throws(
      () => safety.validateUrlSyntax(url),
      (error) =>
        error instanceof safety.UnsafeUrlError && pattern.test(error.message),
      url,
    )
  }
})

test('fetches safe URLs and classifies non-2xx/3xx responses by status code', async () => {
  const ok = await safety.requestSafeUrl(`${targetBase}/ok`, 2000)
  assert.equal(ok.statusCode, 200)

  const fail = await safety.requestSafeUrl(`${targetBase}/fail`, 2000)
  assert.equal(fail.statusCode, 503)
})

test('follows a safe redirect, blocks a private redirect, and stops redirect loops', async () => {
  const redirected = await safety.requestSafeUrl(`${targetBase}/redirect-ok`, 2000)
  assert.equal(redirected.statusCode, 200)

  await assert.rejects(
    () => safety.requestSafeUrl(`${targetBase}/redirect-private`, 2000),
    (error) =>
      error instanceof safety.UnsafeUrlError &&
      /private, loopback, link-local, or reserved/.test(error.message),
  )

  await assert.rejects(
    () => safety.requestSafeUrl(`${targetBase}/redirect-loop`, 2000),
    (error) =>
      error instanceof safety.UnsafeUrlError &&
      /Too many redirects/.test(error.message),
  )
})

test('times out slow requests', async () => {
  await assert.rejects(
    () => safety.requestSafeUrl(`${targetBase}/slow`, 100),
    (error) =>
      error.name === 'TimeoutError' &&
      /timed out after 100 ms/.test(error.message),
  )
})
