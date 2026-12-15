import assert from 'node:assert/strict'
import { createCalendar } from '../dsh-plugin/calendar-v1.js'

let stored, tick, calls = [], now = Date.parse('2026-12-31T15:59:59Z')
const dates = y => Array.from({ length: 7 }, (_, i) => y + '-10-0' + (i + 1)).concat(y + '-01-01')
const options = {
  read: () => stored, save: data => { stored = structuredClone(data) },
  timers: { setInterval(fn) { tick = fn; return 1 }, clearInterval() { tick = null } },
  now: () => now,
  request: async year => {
    calls.push(year)
    return { year, days: dates(year).map(date => ({ date, isOffDay: true })).concat({ date: year + '-01-04', isOffDay: false }) }
  },
}
let service = createCalendar(options)
await service.start()
await tick()
assert.deepEqual(calls, [2026, 2027])
assert.deepEqual(service.snapshot()[2027], dates(2027))
service.stop()
service = createCalendar({ ...options, request: async year => { calls.push(year); throw Error('offline') } })
await service.start()
assert.deepEqual(calls, [2026, 2027], 'persisted daily check')
now += 1000
await tick()
assert.deepEqual(calls, [2026, 2027, 2027])
assert.deepEqual(service.snapshot(), { 2027: dates(2027) })
service.stop()
now += 86400000
service = createCalendar({ ...options, request: async year => ({ year, days: [{ date: '2027-02-30', isOffDay: true }] }) })
await service.start()
assert.deepEqual(service.snapshot()[2027], dates(2027))
service.stop()
let signal
now += 86400000
service = createCalendar({ ...options, request: (year, s) => { signal = s; return options.request(year) } })
const running = service.start()
service.stop()
await running
assert.equal(signal.aborted, true)
assert.equal(tick, null)
console.log('Verified daily calendar caching, offline fallback, invalid response, cancellation and year rollover.')
