'use strict'

const HEIGHT = 220
const COLUMN_WIDTH = 40
const BINS = 110
const CHUNK_COLUMNS = 8
const finite = value => typeof value === 'number' && Number.isFinite(value)

// forecast.cloud_layers describes the observation point's weather grid, not surrounding samples.
function cloudRecordFromForecast(hour, elevation) {
  const cloud = hour.lowCloud
  const amount = cloud?.low_cloud_percent
  const record = { time: hour.time, elevation: finite(elevation) ? elevation : null,
    sampleCount: 0, missingHeight: 0, ranges: [], amount: finite(amount) && amount >= 0 && amount <= 100 ? amount : null }
  if (record.amount == null) return { ...record, status: 'missing' }
  if (record.amount === 0) return { ...record, status: 'clear' }
  const base = cloud.cloud_base_m
  const top = cloud.cloud_top_m
  if (!finite(base) || !finite(top) || top <= base) return { ...record, status: 'uncertain', missingHeight: 1 }
  return { ...record, status: 'cloud', ranges: [{ base, top, amount: record.amount, uncertain: false }] }
}

// The API can return hundreds of spatial samples for one time; collapse identical ranges.
function compressCloudLayer(result) {
  const groups = new Map()
  let missingHeight = 0
  for (const sample of result.observable.samples) {
    const base = sample.cloud_base_m
    const top = sample.cloud_top_m
    if (!finite(base) || !finite(top) || top <= base || !finite(sample.low_cloud_percent)) {
      missingHeight++
      continue
    }
    const uncertain = sample.status !== 'visible'
    const key = `${base}:${top}:${uncertain}`
    const amount = Math.max(0, Math.min(100, sample.low_cloud_percent))
    if (amount === 0) continue
    const old = groups.get(key)
    if (!old || amount > old.amount) groups.set(key, { base, top, amount, uncertain })
  }
  return { time: result.time, status: result.observable.status,
    elevation: finite(result.elevation_m) ? result.elevation_m : null,
    sampleCount: result.observable.samples.length, missingHeight, ranges: Array.from(groups.values()) }
}

function formatAltitude(value) {
  return Math.abs(value) >= 1000 ? `${Number((value / 1000).toFixed(1))}km` : `${Math.round(value)}m`
}

// Build the data for the original smooth time/altitude renderer. Profiles stay in JS,
// while the much smaller `view` is sent to the mini program rendering layer.
function buildTiandiCloudChart(hours, records, selectedIndex = 0) {
  const valid = records.filter(item => item && item.ranges)
  const observer = valid.find(item => item.elevation != null)?.elevation ?? null
  let lowest = Math.min(0, observer ?? 0)
  let highest = Math.max(3000, (observer ?? 0) + 500)
  for (const item of valid) for (const range of item.ranges) {
    lowest = Math.min(lowest, range.base)
    highest = Math.max(highest, range.top)
  }
  const min = Math.floor(lowest / 500) * 500
  const max = Math.ceil(highest / 500) * 500
  const step = (max - min) / BINS
  const ticks = Array.from({ length: 5 }, (_, i) => ({ label: formatAltitude(max - (max - min) * i / 4), top: i * HEIGHT / 4 }))
  const columns = []
  const profiles = []
  hours.forEach((hour, index) => {
    const record = records[index]
    const bins = Array.from({ length: BINS }, () => null)
    if (record?.ranges) for (const range of record.ranges) {
      const first = Math.max(0, Math.floor((range.base - min) / step))
      const last = Math.min(BINS - 1, Math.ceil((range.top - min) / step) - 1)
      for (let i = first; i <= last; i++) {
        const current = bins[i]
        if (!current || (current.uncertain && !range.uncertain) ||
            (current.uncertain === range.uncertain && range.amount > current.amount)) bins[i] = { amount: range.amount, uncertain: range.uncertain }
      }
    }
    const hasBands = bins.some(Boolean)
    const state = !record ? 'loading' : record.failed ? 'failed' : record.status === 'missing' ? 'uncertain' : record.status === 'no_visibility' ? 'no_visibility'
      : !hasBands && (record.missingHeight || record.status === 'uncertain') ? 'uncertain' : 'ready'
    // Missing hours remain missing; known clear hours have zero cloud at every altitude.
    const segments = state === 'ready' ? bins.map((bin, i) => ({ low: min + i * step, high: min + (i + 1) * step,
      lowCloud: bin?.amount || 0, highCloud: bin?.amount || 0 })) : []
    profiles.push({ time: hour.time, segments })
    columns.push({ time: hour.time, hour: hour.hour, dateLabel: hour.dateLabel, index, state })
  })
  const selected = records[selectedIndex]
  const statusText = !selected ? '正在获取云层资料' : selected.failed ? '该时刻获取失败' :
    selected.status === 'missing' ? '低云资料暂缺' :
    selected.status === 'clear' ? '低云量 0%' :
    selected.status === 'cloud' ? `低云量 ${Number(selected.amount.toFixed(1))}%` :
    selected.status === 'uncertain' && selected.amount != null ? `低云量 ${Number(selected.amount.toFixed(1))}%，云层高度资料不足` :
    selected.status === 'no_visibility' ? '能见度不足，暂不可判断' :
    selected.status === 'no_visible_low_cloud' ? '周边暂无可见低云' :
    selected.status === 'uncertain' ? '云层结果待确认' : '周边存在可见低云'
  const bounds = selected?.ranges?.reduce((acc, range) => ({ min: Math.min(acc.min, range.base), max: Math.max(acc.max, range.top) }), { min: Infinity, max: -Infinity })
  const selection = { time: hours[selectedIndex]?.time?.replace('T', ' ') || '', status: statusText,
    base: bounds && Number.isFinite(bounds.min) ? formatAltitude(bounds.min) : '',
    top: bounds && Number.isFinite(bounds.max) ? formatAltitude(bounds.max) : '',
    sampleCount: selected?.sampleCount || 0, missingHeight: selected?.missingHeight || 0 }
  const chunks = []
  for (let start = 0; start < columns.length; start += CHUNK_COLUMNS) {
    const count = Math.min(CHUNK_COLUMNS, columns.length - start)
    chunks.push({ key: `${start}-${start + count - 1}`, start, width: count * COLUMN_WIDTH })
  }
  const view = { columns, chunks, ticks, height: HEIGHT, width: columns.length * COLUMN_WIDTH, selectedIndex,
    cursorLeft: (selectedIndex + 0.5) * COLUMN_WIDTH,
    viewerTop: observer == null ? null : (max - observer) / (max - min) * HEIGHT,
    viewerLabel: observer == null ? '' : `观景海拔 ${formatAltitude(observer)}`, selection }
  return { view, profiles, bandRecords: records, minM: min, maxM: max, height: HEIGHT, ticks, chunks,
    types: [{ key: 'low', min: -Infinity, max: Infinity, rgb: [65, 140, 202] }] }
}

// forecast only supplies one cloud amount for the whole layer. Interpolate the
// boundaries in time instead of quantizing altitude into bins, without inventing
// a vertical cloud-amount profile. Missing hours break the interpolation.
function drawTiandiCloudChunk(canvas, model, chunk, pixelRatio = 1) {
  const dpr = Math.max(1, Math.min(2, finite(pixelRatio) ? pixelRatio : 1))
  canvas.width = Math.ceil(chunk.width * dpr)
  canvas.height = Math.ceil(model.height * dpr)
  const ctx = canvas.getContext('2d')
  const image = typeof ctx.createImageData === 'function' && typeof ctx.putImageData === 'function'
    ? ctx.createImageData(canvas.width, canvas.height) : null
  const records = model.bandRecords
  const xScale = chunk.width / canvas.width
  const yScale = (model.maxM - model.minM) / canvas.height
  const consecutive = (a, b) => Date.parse(b?.time) - Date.parse(a?.time) === 3600000
  const valid = record => record && (record.status === 'cloud' || record.status === 'clear')
  const band = record => record.status === 'cloud' ? record.ranges[0] : null
  const columns = Array.from({ length: canvas.width }, (_, x) => {
    const globalX = chunk.start * COLUMN_WIDTH + (x + 0.5) * xScale
    const position = Math.max(0, Math.min(records.length - 1, globalX / COLUMN_WIDTH - 0.5))
    const left = Math.floor(position), right = Math.min(left + 1, records.length - 1)
    const nearest = Math.min(records.length - 1, Math.floor(globalX / COLUMN_WIDTH))
    const selected = records[nearest]
    if (!valid(selected)) return { missing: true, globalX }
    let chosen = band(selected), amount = selected.amount
    const a = records[left], b = records[right]
    if (left !== right && valid(a) && valid(b) && consecutive(a, b)) {
      const from = band(a), to = band(b)
      if (from || to) {
        const start = from || to, end = to || from
        const t = position - left, smooth = t * t * (3 - 2 * t)
        chosen = { base: start.base + (end.base - start.base) * smooth,
          top: start.top + (end.top - start.top) * smooth }
        amount = a.amount + (b.amount - a.amount) * smooth
      } else chosen = null
    }
    return { globalX, chosen, amount }
  })
  for (let y = 0; y < canvas.height; y++) {
    const high = model.maxM - y * yScale, low = high - yScale
    columns.forEach((column, x) => {
      let rgb = [255, 255, 255]
      if (column.missing) {
        rgb = ((column.globalX - y * model.height / canvas.height) % 12 + 12) % 12 < 1.1 ? [219, 227, 232] : [241, 244, 246]
      } else if (column.chosen && column.amount > 0) {
        const coverage = Math.max(0, Math.min(high, column.chosen.top) - Math.max(low, column.chosen.base)) / yScale
        const alpha = coverage * (0.12 + 0.68 * column.amount / 100)
        rgb = [65, 140, 202].map(channel => Math.round(255 + (channel - 255) * alpha))
      }
      if (image) {
        const index = (y * canvas.width + x) * 4
        image.data[index] = rgb[0]; image.data[index + 1] = rgb[1]; image.data[index + 2] = rgb[2]; image.data[index + 3] = 255
      } else {
        ctx.fillStyle = `rgb(${rgb.join(',')})`
        ctx.fillRect(x, y, 1, 1)
      }
    })
  }
  if (image) ctx.putImageData(image, 0, 0)
  ctx.scale(canvas.width / chunk.width, canvas.height / model.height)
  ctx.strokeStyle = 'rgba(124,148,163,0.25)'
  ctx.lineWidth = 0.5
  ctx.beginPath()
  model.ticks.forEach(tick => { ctx.moveTo(0, tick.top); ctx.lineTo(chunk.width, tick.top) })
  ctx.stroke()
  // Some WeChat renderers paint 2D canvases above ordinary overlay views.
  // Draw the reference and selection lines on the canvas as well.
  if (model.view.viewerTop != null) {
    ctx.beginPath()
    ctx.strokeStyle = '#a77c22'
    ctx.lineWidth = 1
    if (ctx.setLineDash) ctx.setLineDash([4, 3])
    ctx.moveTo(0, model.view.viewerTop)
    ctx.lineTo(chunk.width, model.view.viewerTop)
    ctx.stroke()
    if (ctx.setLineDash) ctx.setLineDash([])
  }
  const cursor = model.view.cursorLeft - chunk.start * COLUMN_WIDTH
  if (cursor >= 0 && cursor <= chunk.width) {
    ctx.beginPath()
    ctx.strokeStyle = '#276e58'
    ctx.lineWidth = 1
    ctx.moveTo(cursor, 0)
    ctx.lineTo(cursor, model.height)
    ctx.stroke()
  }
}

module.exports = { compressCloudLayer, cloudRecordFromForecast, buildTiandiCloudChart, drawTiandiCloudChunk, COLUMN_WIDTH }
