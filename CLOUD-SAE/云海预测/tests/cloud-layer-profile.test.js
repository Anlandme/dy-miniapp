'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { buildCloudLayerProfile, selectCloudLayerHour, drawCloudLayerChunk, COLUMN_WIDTH_PX } = require('../miniprogram/utils/cloudLayerProfile')
const allLayers = { selectedLayers: ['low', 'mid', 'high'] }
const levels = [1000, 925, 850, 700, 500]
const heights = [100, 1000, 2000, 4000, 6000]
const row = (hour = 0, clouds = [0, 80, 0, 70, 0]) => ({
  dataTime: `2026-11-01T${String(hour).padStart(2, '0')}:00`, dataDate: '2026-11-01', hour,
  dateLabel: '11月1日', hourLabel: `${hour}:00`, cloudCoverLow: 0,
  pressureProfile: { levelsHpa: levels, levels: levels.map((pressureHpa, index) => ({
    pressureHpa, heightMAsl: heights[index], cloudCoverPct: clouds[index]
  })) }
})

test('按实际气压层高度分出两层云，不填平中间晴空，云底云顶为20%边界插值', () => {
  const model = buildCloudLayerProfile([row()], { ...allLayers, viewpointElevationM: 750 })
  assert.equal(model.hasData, true)
  assert.equal(model.profiles[0].bands.length, 2)
  const [low, high] = model.profiles[0].bands
  assert.equal(low.baseM, 325)
  assert.equal(low.topM, 1750)
  assert.ok(high.baseM > 2500 && high.baseM < 2600)
  assert.ok(high.topM > 5400 && high.topM < 5500)
  assert.equal(low.baseOpen, false)
  assert.equal(high.topOpen, false)
  assert.equal(model.viewerTop, (6000 - 750) / 6000 * 220)
  assert.equal(model.ticks[0].label, '6km')
  assert.equal(selectCloudLayerHour(model, 0).layerCount, 2)
})

test('原生层覆盖边界仍有云时显示上下界，不外推云底云顶', () => {
  const model = buildCloudLayerProfile([row(0, [80, 80, 80, 80, 80])], allLayers)
  const selected = selectCloudLayerHour(model, 0)
  assert.equal(selected.baseLabel, '≤100m')
  assert.equal(selected.topLabel, '≥6km')
  assert.equal(model.profiles[0].samples.at(-1), null, '低于100米没有云量资料')
})

test('缺测层阻断插值，IFS原生五层与GFS八层之间不伪造额外高度样本', () => {
  const missing = row(0, [80, null, 80, 80, 0])
  const model = buildCloudLayerProfile([missing], { ...allLayers, weatherMode: 'ifs' })
  assert.ok(model.profiles[0].segments.every(segment => segment.low >= 2000))
  assert.equal(model.profiles[0].segments.length, 2)
  const nativeIfs = row()
  delete nativeIfs.pressureProfile.levelsHpa
  assert.equal(buildCloudLayerProfile([nativeIfs], { ...allLayers, weatherMode: 'ifs' }).profiles[0].segments.length, 4)
  assert.equal(buildCloudLayerProfile([nativeIfs], { ...allLayers, weatherMode: 'gfs' }).profiles[0].segments.length, 2)
})

test('真实零云量和零海拔保留，缺测与只有低云百分比不能冒充云层高度', () => {
  const clear = row(0, [0, 0, 0, 0, 0])
  clear.pressureProfile.levels[0].heightMAsl = 0
  const model = buildCloudLayerProfile([clear], { viewpointElevationM: 0 })
  assert.equal(model.hasData, true)
  assert.equal(model.view.selection.status, 'clear')
  assert.equal(model.viewerTop, model.height)
  assert.ok(model.profiles[0].samples.some(value => value === 0))
  const missing = buildCloudLayerProfile([{ cloudCoverLow: 100 }])
  assert.equal(missing.hasData, false)
  assert.deepEqual(missing.chunks, [])
  assert.equal(missing.view.selection.status, 'missing')
  const negative = buildCloudLayerProfile([clear], { viewpointElevationM: -100 })
  assert.ok(negative.minM <= -100)
  assert.ok(negative.viewerTop >= 0 && negative.viewerTop <= negative.height)
})

test('72小时画布分块恰好覆盖全部小时，默认定位当前时刻', () => {
  const rows = Array.from({ length: 72 }, (_, index) => {
    const value = row(index % 24)
    value.dataTime = `2026-11-${String(1 + Math.floor(index / 24)).padStart(2, '0')}T${String(index % 24).padStart(2, '0')}:00`
    return value
  })
  const model = buildCloudLayerProfile(rows, { now: new Date(2026, 10, 1, 14) })
  assert.equal(model.chunks.length, 9)
  assert.ok(model.chunks.every(chunk => chunk.width <= 320))
  assert.equal(model.chunks.reduce((sum, chunk) => sum + chunk.width, 0), 72 * COLUMN_WIDTH_PX)
  assert.equal(model.selectedIndex, 14)
  assert.equal(model.view.scrollLeft, 13 * COLUMN_WIDTH_PX)
  assert.equal(model.view.cursorLeft, 14.5 * COLUMN_WIDTH_PX)
})

function render(model, chunk = model.chunks[0], dpr = 1) {
  let output
  const ctx = { createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: image => { output = image.data }, scale() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} }
  const canvas = { getContext: () => ctx }
  drawCloudLayerChunk(canvas, model, chunk, dpr)
  return { canvas, output, pixel(x, altitude) {
    const y = Math.floor((model.maxM - altitude) / (model.maxM - model.minM) * canvas.height)
    return [...output.slice((y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 3)]
  } }
}

test('默认只画低云，高云没有高空气压层时不伪造；三类按实际海拔裁切', () => {
  const source = row()
  const low = buildCloudLayerProfile([source])
  assert.equal(low.view.title, '低云趋势')
  assert.ok(low.profiles[0].segments.every(segment => segment.high <= 3000))
  assert.equal(low.maxM, 3000)
  const mid = buildCloudLayerProfile([source], { selectedLayers: ['mid'] })
  assert.ok(mid.profiles[0].segments.every(segment => segment.low >= 3000 && segment.high <= 8000))
  assert.equal(mid.view.title, '中云趋势')
  const high = buildCloudLayerProfile([source], { selectedLayers: ['high'] })
  assert.equal(high.hasData, false)
  assert.equal(high.view.layerOptions.length, 3, '无资料也保留选项，以便切回低云')
  assert.equal(high.view.layerOptions.find(option => option.key === 'high').selected, true)
})

test('展示独立的高空剖面，低云蓝色、中云紫色、高云粉色，未选择区域不填色', () => {
  const source = row()
  const pressures = [1000, 925, 850, 700, 500, 400, 300, 250, 200]
  const altitude = [100, 900, 1800, 3200, 5500, 7200, 9000, 10300, 11800]
  source.cloudLayerProfile = { levelsHpa: pressures, levels: pressures.map((pressureHpa, index) => ({
    pressureHpa, heightMAsl: altitude[index], cloudCoverPct: 80
  })) }
  const all = render(buildCloudLayerProfile([source], allLayers))
  const blue = all.pixel(20, 1000), purple = all.pixel(20, 5000), pink = all.pixel(20, 10000)
  assert.ok(blue[2] > blue[1] && blue[1] > blue[0])
  assert.ok(purple[2] > purple[0] && purple[0] > purple[1])
  assert.ok(pink[0] > pink[2] && pink[2] > pink[1])
  const mid = render(buildCloudLayerProfile([source], { selectedLayers: ['mid'] }))
  assert.deepEqual(mid.pixel(20, 1000), [255, 255, 255])
  assert.deepEqual(mid.pixel(20, 5000), purple)
  const low = buildCloudLayerProfile([source])
  const drawn = render(low, low.chunks[0], 100)
  assert.equal(drawn.canvas.width, 80)
  assert.equal(drawn.canvas.height, 440)
})

test('连续显色取代四像素阶梯，时间插值不超出原值，缺测与晴空留空', () => {
  const rows = [row(0, [30, 30, 30, 30, 30]), row(1, [80, 80, 80, 80, 80]), row(2, [30, 30, 30, 30, 30])]
  const drawn = render(buildCloudLayerProfile(rows))
  const values = Array.from({ length: 81 }, (_, index) => drawn.pixel(index + 20, 1000)[0])
  assert.ok(new Set(values.slice(0, 40)).size > 25)
  assert.ok(values.every(value => value >= values[40] && value <= values[0]))
  assert.ok(values.slice(1).every((value, index) => Math.abs(value - values[index]) <= 5))
  assert.ok(Math.abs(values[39] - values[40]) <= 1, '峰值附近连续平滑')
  const missing = row(1, [null, null, null, null, null])
  const gap = render(buildCloudLayerProfile([rows[0], missing, rows[2]]))
  for (let x = 40; x < 80; x++) assert.ok(gap.pixel(x, 1000)[0] >= 219, '缺测小时不涂成云')
  const weak = buildCloudLayerProfile([row(0, [19, 19, 19, 19, 19])])
  assert.deepEqual(render(weak).pixel(20, 1000), [255, 255, 255])
  assert.deepEqual(render(buildCloudLayerProfile([row()], allLayers)).pixel(20, 2400), [255, 255, 255], '两层云之间仍有晴空')
})

test('分块接缝与整张绘图逐像素一致，跨缺失小时不插值', () => {
  const rows = Array.from({ length: 10 }, (_, index) => row(index, Array(5).fill(30 + index * 5)))
  const model = buildCloudLayerProfile(rows)
  const whole = render(model, { start: 0, width: 400 })
  model.chunks.forEach(chunk => {
    const part = render(model, chunk)
    for (let y = 0; y < 220; y++) for (let x = 0; x < chunk.width; x++) {
      const a = (y * chunk.width + x) * 4, b = (y * 400 + chunk.start * 40 + x) * 4
      assert.deepEqual(part.output.subarray(a, a + 4), whole.output.subarray(b, b + 4))
    }
  })
  rows[1].dataTime = '2026-11-01T04:00'
  const separated = render(buildCloudLayerProfile(rows.slice(0, 2)))
  assert.deepEqual(separated.pixel(35, 1000), separated.pixel(20, 1000))
})

let definition
global.Page = page => { definition = page }
require('../miniprogram/pages/prediction/index')
const makePage = () => ({ ...definition, data: { ...definition.data }, setData(patch, callback) {
  Object.assign(this.data, patch); callback?.()
} })

test('当前天地小时数据可以点选云图时刻，切换后保留观景海拔', () => {
  const page = makePage()
  const hours = [{ time: '2026-11-27T08:00', lowCloud: null }, { time: '2026-11-27T09:00', lowCloud: null }]
  page.data.tiandiView = { hours }
  page._tiandiCloudRecords = hours.map(hour => require('../miniprogram/utils/tiandiCloudChart').cloudRecordFromForecast(hour, 1000))
  page._pointForecastElevation = 1000
  page.scheduleTiandiCloudDraw = () => {}
  page.loadTiandiCloudChart()
  page.onTiandiCloudHourTap({ currentTarget: { dataset: { index: 1 } } })
  assert.equal(page.data.tiandiCloudChartCount, 2)
  assert.equal(page._pointForecastElevation, 1000)
  assert.equal(page._tiandiCloudCanvasModel.selectedIndex ?? page.data.tiandiCloudChart.selectedIndex, 1)
})

test('切换点位后的迟到画布查询不会绘制或重试旧云层数据', () => {
  const page = makePage()
  const model = buildCloudLayerProfile([row()])
  page._cloudLayerModel = model
  let result
  global.tt = { createSelectorQuery: () => ({ selectAll() { return this }, fields() { return this }, exec(callback) { result = callback } }) }
  page.drawCloudLayerChart()
  page._cloudLayerModel = null
  result([])
  assert.equal(page._cloudLayerRetryTimer, undefined)
  assert.equal(page.data.cloudLayerRenderError, false)
})
