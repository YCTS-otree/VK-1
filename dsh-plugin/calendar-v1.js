// Calendar dates and refresh boundaries use Beijing time, independent of the host zone.
function validDays(year, dates) {
  return Array.isArray(dates) && dates.length >= 7 && dates.length <= 60 &&
    new Set(dates).size === dates.length && dates.every(date =>
      typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && date.startsWith(year + '-') &&
      Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date)) &&
    dates.includes(year + '-01-01') && dates.includes(year + '-10-01')
}

export function createCalendar({ read, save, request, now = Date.now, timers = globalThis }) {
  let checkedOn, years = {}, timer, controller
  try {
    const stored = read()
    checkedOn = stored.checkedOn
    for (const [year, dates] of Object.entries(stored.years)) {
      if (validDays(year, dates)) years[year] = dates
    }
  } catch {}
  function persist() {
    try { save({ checkedOn, years }) } catch {} // A read-only profile still works in memory.
  }
  async function refresh() {
    const day = new Date(now() + 8 * 3600000).toISOString().slice(0, 10)
    if (checkedOn === day || controller?.signal.aborted) return
    checkedOn = day
    const year = Number(day.slice(0, 4))
    years = Object.fromEntries(Object.entries(years).filter(([y]) => +y === year || +y === year + 1))
    persist()
    // In Q4 also check next year for countdowns crossing New Year.
    const signal = controller.signal
    await Promise.all((day.slice(5, 7) >= '10' ? [year, year + 1] : [year]).map(async y => {
      try {
        const data = await request(y, signal)
        if (signal.aborted || day !== checkedOn || data.year !== y || !Array.isArray(data.days)) return
        const dates = data.days.filter(d => d.isOffDay === true).map(d => d.date)
        if (!validDays(y, dates)) return
        years = { ...years, [y]: dates }
        persist()
      } catch {} // Preserve the last valid year on timeout, missing data or malformed responses.
    }))
  }
  return {
    snapshot: () => years,
    start() {
      if (timer) return
      controller = new AbortController()
      timer = timers.setInterval(refresh, 60000)
      timer?.unref?.()
      return refresh()
    },
    stop() { controller?.abort(); timers.clearInterval(timer); timer = null },
  }
}
