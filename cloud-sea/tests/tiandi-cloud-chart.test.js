'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { compressCloudLayer, cloudRecordFromForecast, buildTiandiCloudChart, drawTiandiCloudChunk } = require('../miniprogram/utils/tiandiCloudChart')
const { drawCloudLayerChunk } = require('../miniprogram/utils/cloudLayerProfile')
const sample = (base, top, amount, status = 'visible') => ({ cloud_base_m: base, cloud_top_m: top, low_cloud_percent: amount, status })
const result = samples => ({ time: '2099-01-01T06:00', elevation_m: 1000, observable: { status: 'visible', samples } })
const hours = [{ time: '2099-01-01T06:00', hour: '06:00', dateLabel: '1月1日' }, { time: '2099-01-01T07:00', hour: '07:00', dateLabel: '1月1日' }]
function render(model) {
  let data
  const ctx = { createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: image => { data = image.data }, scale() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} }
  const canvas = { getContext: () => ctx }
  drawCloudLayerChunk(canvas, model, model.chunks[0], 1)
  return (x, altitude) => {
    const y = Math.floor((model.maxM - altitude) / (model.maxM - model.minM) * canvas.height)
    return [...data.slice((y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 3)]
  }
}

test('周边点按云底云顶合并，缺失高度不虚构，沿用原版云层渐变图', () => {
  const record = compressCloudLayer(result([sample(500, 1000, 35), sample(800, 1200, 80), sample(null, 2000, 100), sample(500, 1000, 35)]))
  assert.equal(record.ranges.length, 2)
  assert.equal(record.missingHeight, 1)
  const model = buildTiandiCloudChart(hours, [record])
  assert.equal(model.view.columns[1].state, 'loading')
  assert.equal(model.view.viewerLabel, '观景海拔 1km')
  const pixel = render(model)
  assert.deepEqual(pixel(20, 1800), [255, 255, 255], '已知无云高度留白')
  assert.ok(pixel(20, 900)[0] < pixel(20, 600)[0], '重叠区域使用更大的已确认云量，颜色更深')
  assert.notDeepEqual(pixel(60, 1800), [255, 255, 255], '未知小时用斜纹区分空白')
  assert.equal(model.view.selection.base, '500m')
  assert.equal(model.view.selection.top, '1.2km')
})

test('缺测、待确认、无云和网络错误保留不同状态', () => {
  const uncertain = compressCloudLayer({ ...result([]), observable: { status: 'uncertain', samples: [sample(200, 700, 40, 'uncertain')] } })
  const model = buildTiandiCloudChart(hours, [uncertain, { failed: true }], 1)
  assert.equal(model.view.columns[0].state, 'ready')
  assert.ok(model.profiles[0].segments.some(segment => segment.lowCloud === 40))
  assert.equal(model.view.columns[1].state, 'failed')
  assert.equal(model.view.selection.status, '该时刻获取失败')
  const invisible = compressCloudLayer({ ...result([]), observable: { status: 'no_visibility', samples: [] } })
  assert.equal(buildTiandiCloudChart(hours, [invisible]).view.columns[0].state, 'no_visibility')
  const clear = compressCloudLayer({ ...result([]), observable: { status: 'no_visible_low_cloud', samples: [] } })
  const clearModel = buildTiandiCloudChart(hours, [clear])
  assert.equal(clearModel.view.columns[0].state, 'ready')
  assert.equal(clearModel.view.selection.status, '周边暂无可见低云')
  assert.deepEqual(render(clearModel)(20, 800), [255, 255, 255])
})

test('已确认样本优先于同高度的待确认样本', () => {
  const record = compressCloudLayer(result([sample(500, 1000, 30), sample(500, 1000, 90, 'uncertain')]))
  const model = buildTiandiCloudChart(hours, [record])
  assert.ok(model.profiles[0].segments.some(segment => segment.lowCloud === 30))
  assert.ok(!model.profiles[0].segments.some(segment => segment.lowCloud === 90))
})

test('逐小时格点低云区分无云、缺测、缺少高度和有效云层', () => {
  const make = lowCloud => cloudRecordFromForecast({ time: hours[0].time, lowCloud }, 726)
  const cloud = make({ low_cloud_percent: 80, cloud_base_m: 500, cloud_top_m: 1200 })
  assert.equal(buildTiandiCloudChart(hours, [cloud]).view.selection.status, '低云量 80%')
  assert.ok(buildTiandiCloudChart(hours, [cloud]).profiles[0].segments.some(segment => segment.lowCloud === 80))
  const clear = make({ low_cloud_percent: 0, cloud_base_m: null, cloud_top_m: null })
  assert.equal(buildTiandiCloudChart(hours, [clear]).view.columns[0].state, 'ready')
  assert.equal(buildTiandiCloudChart(hours, [clear]).view.selection.status, '低云量 0%')
  for (const record of [make(null), make({ low_cloud_percent: null, cloud_base_m: null, cloud_top_m: null }), make({ low_cloud_percent: 80, cloud_base_m: null, cloud_top_m: null })]) {
    const model = buildTiandiCloudChart(hours, [record])
    assert.equal(model.view.columns[0].state, 'uncertain')
    assert.equal(model.profiles[0].segments.length, 0)
  }
})

function renderForecast(model, chunk = model.chunks[0]) {
  let pixels
  const ctx = { createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: image => { pixels = image.data }, scale() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} }
  const canvas = { getContext: () => ctx }
  drawTiandiCloudChunk(canvas, model, chunk, 1)
  return { pixels, width: canvas.width, pixel(x, altitude) {
    const y = Math.floor((model.maxM - altitude) / (model.maxM - model.minM) * canvas.height)
    return [...pixels.slice((y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 3)]
  } }
}

test('有有效高度的低云不受云量阈值限制，零云量保持空白', () => {
  const colorFor = amount => {
    const record = cloudRecordFromForecast({ time: hours[0].time, lowCloud: { low_cloud_percent: amount, cloud_base_m: 500, cloud_top_m: 1200 } }, 726)
    return renderForecast(buildTiandiCloudChart([hours[0]], [record])).pixel(20, 800)
  }
  assert.deepEqual(colorFor(0), [255, 255, 255])
  const low = colorFor(0.1)
  assert.notDeepEqual(low, [255, 255, 255])
  assert.ok(colorFor(19)[0] < low[0])
  assert.ok(colorFor(20)[0] <= colorFor(19)[0])
  assert.ok(colorFor(80)[0] < colorFor(20)[0])
})

test('云底和云顶随时间平滑过渡，小时点保留接口原始高度', () => {
  const records = [
    cloudRecordFromForecast({ time: hours[0].time, lowCloud: { low_cloud_percent: 80, cloud_base_m: 400, cloud_top_m: 800 } }, 726),
    cloudRecordFromForecast({ time: hours[1].time, lowCloud: { low_cloud_percent: 80, cloud_base_m: 800, cloud_top_m: 1200 } }, 726)
  ]
  const drawn = renderForecast(buildTiandiCloudChart(hours, records))
  assert.notDeepEqual(drawn.pixel(20, 500), [255, 255, 255])
  assert.deepEqual(drawn.pixel(20, 1000), [255, 255, 255])
  assert.notDeepEqual(drawn.pixel(40, 900), [255, 255, 255], '半小时处云顶已升高')
  assert.deepEqual(drawn.pixel(40, 500), [255, 255, 255], '半小时处云底已升高')
  assert.notDeepEqual(drawn.pixel(60, 1000), [255, 255, 255])
  assert.deepEqual(drawn.pixel(60, 500), [255, 255, 255])
})

test('晴空时刻无云，缺测不插值，分块绘制无接缝', () => {
  const allHours = Array.from({ length: 10 }, (_, i) => ({ time: `2099-01-01T${String(i).padStart(2, '0')}:00`, hour: `${i}:00`, dateLabel: '1月1日' }))
  const records = allHours.map((hour, i) => cloudRecordFromForecast({ ...hour, lowCloud: i === 2 ? null : i === 1
    ? { low_cloud_percent: 0, cloud_base_m: null, cloud_top_m: null }
    : { low_cloud_percent: 80, cloud_base_m: 400 + i * 20, cloud_top_m: 1000 + i * 20 } }, 726))
  const model = buildTiandiCloudChart(allHours, records)
  const whole = renderForecast(model, { start: 0, width: 400 })
  assert.deepEqual(whole.pixel(60, 600), [255, 255, 255], '真实晴空时刻不绘云')
  assert.ok(whole.pixel(100, 600)[0] >= 219, '缺测小时使用斜纹，而不是连成云')
  for (const chunk of model.chunks) {
    const part = renderForecast(model, chunk)
    for (let y = 0; y < model.height; y++) for (let x = 0; x < chunk.width; x++) {
      const a = (y * chunk.width + x) * 4, b = (y * whole.width + chunk.start * 40 + x) * 4
      assert.deepEqual(part.pixels.subarray(a, a + 4), whole.pixels.subarray(b, b + 4))
    }
  }
})
