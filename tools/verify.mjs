import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bundle = path.join(root, 'dsh-plugin')
const pkg = JSON.parse(fs.readFileSync(path.join(bundle, 'package.json'), 'utf8'))
assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
const entry = pkg.exports['.']
assert.ok(fs.readFileSync(path.join(bundle, 'cordis.patch.yml'), 'utf8').includes(`name: ${entry}`))
for (const file of [entry, 'widget.js', 'calendar-v1.js', 'update-checker-v1.js']) {
  const result = spawnSync(process.execPath, ['--check', path.join(bundle, file)], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
}
for (const file of pkg.files) assert.ok(fs.existsSync(path.join(bundle, file)), file)
const provenance = JSON.parse(fs.readFileSync(path.join(bundle, 'asset-sources.json'), 'utf8'))
assert.equal(provenance.assets.length, 27)
assert.deepEqual(provenance.assets.map(a => a.file).sort(), fs.readdirSync(path.join(bundle, 'assets')).sort())
for (const asset of provenance.assets) {
  const bytes = fs.readFileSync(path.join(bundle, 'assets', asset.file))
  const checksum = crypto.createHash('sha256').update(bytes).digest('hex')
  assert.equal(checksum, asset.sha256, `asset checksum: ${asset.file}`)
  assert.equal(checksum, asset.sourceSha256, `must distribute original upstream bytes: ${asset.file}`)
  if (asset.file.endsWith('.png')) {
    assert.equal(bytes.readUInt32BE(16), asset.width)
    assert.equal(bytes.readUInt32BE(20), asset.height)
  }
}
for (const n of ['11', '12', '21', '22']) assert.equal(provenance.assets.find(a => a.file === `expression_${n}.png`).width, 1024)
// Isolate storage and block external network during host lifecycle checks.
const liveFetch = globalThis.fetch
const originalHome = process.env.DSH_HOME
fs.mkdirSync(path.join(root, 'Temp'), { recursive: true })
const testHome = fs.mkdtempSync(path.join(root, 'Temp', 'check-'))
process.env.DSH_HOME = testHome
globalThis.fetch = async () => { throw new Error('offline fixture') }
const plugin = await import(pathToFileURL(path.join(bundle, entry)))
assert.equal(plugin.name, pkg.name)
const routes = new Map()
let cleanup
let disposed = 0
plugin.apply({
  webServer: {
    register(route) { routes.set(route.path, route); return () => { disposed++ } },
    tapIndex(transform) {
      const html = transform('<body></body>')
      assert.ok(html.includes('/dsh-vk1/widget.js'))
      assert.equal(transform(html), html, 'script injection must be idempotent')
      assert.ok(transform('<body>Example path: /dsh-vk1/widget.js</body>').includes('<script defer'), 'a path in page text must not suppress script injection')
      return () => { disposed++ }
    },
  },
  credentials: {},
  effect(factory) { cleanup = factory() },
})
for (const { file } of provenance.assets) assert.ok(routes.has('/dsh-vk1/' + file), file)
for (const [url, route] of routes) {
  if (url.endsWith('/balance.json')) continue // No live credentials or paid API calls.
  let status, payload
  await route.handler({}, {
    writeHead(code) { status = code },
    end(body) { payload = body },
  })
  assert.equal(status, 200, url)
  assert.ok(payload.length > 0, url)
}
cleanup()
assert.equal(disposed, routes.size + 1)
// Exercise the balance route only against a local stub; never resolve real credentials.
{
  const originalFetch = globalThis.fetch, originalNow = Date.now
  let requests = 0, elapsed = 0, disposeMock, balanceHandler
  const initialNow = originalNow()
  try {
    Date.now = () => initialNow + elapsed
    globalThis.fetch = async () => {
      requests++
      return { ok: true, headers: new Headers({ date: new Date(initialNow).toUTCString() }), json: async () => ({ balance_infos: [{ currency: 'CNY', total_balance: '42.00' }] }) }
    }
    plugin.apply({
      webServer: { register(route) { if (route.path.endsWith('/balance.json')) balanceHandler = route.handler; return () => {} }, tapIndex() { return () => {} } },
      credentials: { resolve: async () => ({ value: 'offline-test-placeholder' }) }, effect(fn) { disposeMock = fn() },
    })
    const read = async () => { let payload; await balanceHandler({}, { writeHead() {}, end(body) { payload = JSON.parse(body) } }); return payload }
    const first = await read()
    elapsed = 3000
    const cached = await read()
    assert.equal(first.totalBalance, 42)
    assert.equal(requests, 1, 'cached balance does not send another request')
    assert.ok(Math.abs(Date.parse(cached.serverTime) - Date.parse(first.serverTime) - 3000) < 100, 'server time advances across cached responses')
  } finally { globalThis.fetch = originalFetch; Date.now = originalNow; disposeMock?.() }
}
globalThis.fetch = liveFetch
if (originalHome === undefined) delete process.env.DSH_HOME
else process.env.DSH_HOME = originalHome
fs.rmSync(testHome, { recursive: true, force: true })
for (const file of ['README.md', 'dsh-plugin/README.md', 'CHANGELOG.md']) {
  assert.ok(fs.readFileSync(path.join(root, file), 'utf8').includes(pkg.version), `${file}: version mismatch`)
}
const release = path.join(root, 'Release', `v${pkg.version}`)
if (fs.existsSync(release)) {
  const manifest = JSON.parse(fs.readFileSync(path.join(release, 'manifest.json'), 'utf8'))
  assert.equal(manifest.version, pkg.version)
  const allowed = new Set(['package.json', 'README.md', 'LICENSE', ...pkg.files.filter(file => file !== 'assets'), ...fs.readdirSync(path.join(bundle, 'assets')).map(file => `assets/${file}`)])
  assert.equal(Object.keys(manifest.sha256).length, allowed.size)
  for (const [file, checksum] of Object.entries(manifest.sha256)) {
    assert.ok(file.startsWith('dsh-plugin/') && allowed.has(file.slice('dsh-plugin/'.length)), `unexpected release path: ${file}`)
    const data = fs.readFileSync(path.join(release, file))
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'), checksum, `release checksum: ${file}`)
  }
}
console.log(`Verified plugin ${pkg.version}: syntax, entry, assets, routes, injection, cleanup and current release checksums.`)
await import('./behavior.mjs')
await import('./update-checker.test.mjs')
await import('./calendar.test.mjs')
