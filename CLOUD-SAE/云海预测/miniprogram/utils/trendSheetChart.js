'use strict'

const COLUMN_WIDTH = 36
const HEIGHT = 160
const TOP = 12
const BOTTOM = 12
const CHUNK_COLUMNS = 12
const valid = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100

function buildTrendSheetChart(points, selectedIndex = 0) {
  const data = points.slice(0, 72)
  const selected = Math.max(0, Math.min(data.length - 1, selectedIndex))
  const chunks = []
  for (let start = 0; start < data.length; start += CHUNK_COLUMNS) {
    chunks.push({ key: start, start, width: Math.min(CHUNK_COLUMNS, data.length - start) * COLUMN_WIDTH })
  }
  const columns = data.map((point, i) => ({ ...point, index: i,
    showDateLabel: point.showDateLabel && !(i === 0 && data[1]?.showDateLabel),
    showHour: i === 0 || point.hour % 4 === 0 || point.showDateLabel }))
  const current = data[selected] || null
  const best = data.reduce((bestPoint, point) => valid(point.probability) && (!bestPoint || point.probability > bestPoint.probability) ? point : bestPoint, null)
  return { data, chunks, width: data.length * COLUMN_WIDTH, height: HEIGHT, selectedIndex: selected,
    view: { columns, chunks, width: data.length * COLUMN_WIDTH, height: HEIGHT, selectedIndex: selected,
      selectedTime: current ? `${current.dateLabel} ${current.hourLabel}` : '',
      selectedProbability: valid(current?.probability) ? current.probability : null,
      bestTime: best ? `${best.shortDateLabel} ${best.hourLabel}` : '',
      bestProbability: best ? best.probability : null } }
}

// Each small canvas is drawn at device resolution; the curve is clipped naturally
// at chunk edges. Missing scores and missing hours break the line and fill.
function drawTrendSheetChunk(canvas, model, chunk, pixelRatio) {
  const dpr = Math.max(1, Math.min(2, Number(pixelRatio) || 1))
  canvas.width = Math.ceil(chunk.width * dpr)
  canvas.height = Math.ceil(HEIGHT * dpr)
  const ctx = canvas.getContext('2d')
  ctx.scale(canvas.width / chunk.width, canvas.height / HEIGHT)
  ctx.clearRect(0, 0, chunk.width, HEIGHT)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, chunk.width, HEIGHT)
  ctx.lineWidth = 0.7
  ctx.strokeStyle = '#e5efea'
  for (let i = 0; i <= 4; i++) {
    const y = TOP + (HEIGHT - TOP - BOTTOM) * i / 4
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(chunk.width, y); ctx.stroke()
  }
  const offset = chunk.start * COLUMN_WIDTH
  const points = model.data.map((item, index) => ({
    x: (index + 0.5) * COLUMN_WIDTH - offset,
    y: TOP + (100 - item.probability) / 100 * (HEIGHT - TOP - BOTTOM),
    value: item.probability,
    time: `${item.dataDate}T${String(item.hour).padStart(2, '0')}:00`
  }))
  const runs = []
  for (const point of points) {
    if (!valid(point.value)) { runs.push([]); continue }
    let run = runs[runs.length - 1]
    if (!run || !run.length || Date.parse(point.time) - Date.parse(run[run.length - 1].time) !== 3600000) {
      run = []; runs.push(run)
    }
    run.push(point)
  }
  const trace = run => {
    ctx.moveTo(run[0].x, run[0].y)
    for (let i = 1; i < run.length; i++) {
      const a = run[i - 1], b = run[i], mid = (a.x + b.x) / 2
      // Horizontal tangents keep the curve between its two hourly values.
      ctx.bezierCurveTo(mid, a.y, mid, b.y, b.x, b.y)
    }
  }
  for (const run of runs) {
    if (run.length < 2) continue
    ctx.beginPath(); trace(run)
    ctx.lineTo(run[run.length - 1].x, HEIGHT - BOTTOM)
    ctx.lineTo(run[0].x, HEIGHT - BOTTOM); ctx.closePath()
    if (typeof ctx.createLinearGradient === 'function') {
      const gradient = ctx.createLinearGradient(0, TOP, 0, HEIGHT - BOTTOM)
      gradient.addColorStop(0, 'rgba(47,151,113,0.22)')
      gradient.addColorStop(1, 'rgba(47,151,113,0.02)')
      ctx.fillStyle = gradient
    } else ctx.fillStyle = 'rgba(47,151,113,0.10)'
    ctx.fill()
    ctx.beginPath(); trace(run)
    ctx.strokeStyle = '#168365'; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke()
  }
  const selectedX = (model.selectedIndex + 0.5) * COLUMN_WIDTH - offset
  if (selectedX >= 0 && selectedX <= chunk.width) {
    ctx.beginPath(); ctx.strokeStyle = '#8fb6a6'; ctx.lineWidth = 1
    if (ctx.setLineDash) ctx.setLineDash([3, 3])
    ctx.moveTo(selectedX, TOP); ctx.lineTo(selectedX, HEIGHT - BOTTOM); ctx.stroke()
    if (ctx.setLineDash) ctx.setLineDash([])
  }
  points.forEach((point, index) => {
    if (!valid(point.value) || point.x < -4 || point.x > chunk.width + 4) return
    const before = points[index - 1], after = points[index + 1]
    const connectedBefore = before && valid(before.value) && Date.parse(point.time) - Date.parse(before.time) === 3600000
    const connectedAfter = after && valid(after.value) && Date.parse(after.time) - Date.parse(point.time) === 3600000
    if (index !== model.selectedIndex && index % 4 !== 0 && (connectedBefore || connectedAfter)) return
    ctx.beginPath(); ctx.arc(point.x, point.y, index === model.selectedIndex ? 4 : 2, 0, Math.PI * 2)
    ctx.fillStyle = '#168365'; ctx.fill()
    if (index === model.selectedIndex) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke() }
  })
}

module.exports = { COLUMN_WIDTH, HEIGHT, TOP, BOTTOM, buildTrendSheetChart, drawTrendSheetChunk }
