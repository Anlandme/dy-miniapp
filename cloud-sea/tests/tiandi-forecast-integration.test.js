'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { buildTiandiForecastView, refreshTodayForecast, buildForecastTrend } = require('../miniprogram/utils/tiandiForecastView')
let definition
global.Page = value => { definition = value }
require('../miniprogram/pages/prediction/index')

test.beforeEach(t => t.mock.method(Date, 'now', () => Date.parse('2099-01-01T16:00:00Z')))

function page() {
  const p = { ...definition, data: { ...definition.data } }
  p.setData = (values, callback) => { Object.assign(p.data, values); if (callback) callback() }
  return p
}
function forecast(id, source = 'gfs') {
  const date = '2099-01-02'
  return { point: { id }, source, status: 'available', updated_at: '2099-01-01T00:00:00', forecast: {
    days: [{ date, sunrise_time: `${date}T06:20:00`, sunrise_window_peak: { time: `${date}T06:00`, cloudsea_probability: 0 } }],
    hours: [{ time: `${date}T06:00`, cloud_layers: { low_cloud_percent: 75, cloud_base_m: 500, cloud_top_m: 1200 }, cloudsea: { probability: 0 }, sunrise: { probability: null }, weather: { temperature_c: 0, wind_speed_ms: 2.5, visibility_m: 12000, precipitation_mm: 0 } }]
  } }
}
function mockRuntime() {
  const requests = []
  global.tt = { request: opts => requests.push(opts), pageScrollTo() {} }
  global.getApp = () => ({ tiandiTokenStore: { get: async () => 'test-token' } })
  return requests
}

test('新接口的日期、分数和天气字段直接显示，零值与缺失值不同', () => {
  const view = buildTiandiForecastView(forecast('p'), Date.parse('2099-01-01T20:00:00Z'))
  assert.equal(view.days[0].peak, 0)
  assert.equal(view.headline.peakTime, '06:00')
  assert.equal(view.headline.sunrise, '06:20')
  assert.deepEqual([view.hours[0].cloudsea, view.hours[0].sunrise, view.hours[0].temperature, view.hours[0].precipitation, view.hours[0].wind, view.hours[0].visibility], [0, null, '0℃', '0mm', '2.5m/s', '12km'])
})

test('主卡片始终显示今天的日出窗口峰值，缺少今天数据时不使用其他日期', () => {
  const data = forecast('p')
  data.forecast.days.push({ date: '2099-01-03', sunrise_time: '2099-01-03T06:20:00', sunrise_window_peak: { time: '2099-01-03T06:00', cloudsea_probability: 80 } })
  for (const now of ['2099-01-01T20:00:00Z', '2099-01-02T04:00:00Z', '2099-01-02T15:59:00Z']) {
    const headline = buildTiandiForecastView(data, Date.parse(now)).headline
    assert.deepEqual([headline.date, headline.dateLabel, headline.peak, headline.peakTime], ['2099-01-02', '今天', 0, '06:00'])
  }
  const missing = buildTiandiForecastView(data, Date.parse('2099-01-01T15:00:00Z')).headline
  assert.deepEqual([missing.date, missing.dateLabel, missing.peak, missing.peakTime], ['2099-01-01', '今天', null, ''])
  const nextDay = buildTiandiForecastView(data, Date.parse('2099-01-02T16:00:00Z')).headline
  assert.deepEqual([nextDay.date, nextDay.peak], ['2099-01-03', 80])
  const beforeMidnight = buildTiandiForecastView(data, Date.parse('2099-01-02T15:59:00Z'))
  const afterMidnight = refreshTodayForecast(beforeMidnight, Date.parse('2099-01-02T16:00:00Z'))
  assert.deepEqual([afterMidnight.headline.date, afterMidnight.headline.peak, afterMidnight.days[0].dateLabel, afterMidnight.days[1].dateLabel], ['2099-01-03', 80, '1月2日', '今天'])
})

test('普通用户和会员均只看到北京时间今天至后天，所有逐小时图表使用相同范围', () => {
  mockRuntime()
  const dates = Array.from({ length: 7 }, (_, i) => '2099-01-' + String(i + 1).padStart(2, '0'))
  const data = forecast('p')
  data.forecast.days = dates.map(date => ({ date }))
  data.forecast.hours = dates.flatMap(date => Array.from({ length: 24 }, (_, hour) => ({
    time: date + 'T' + String(hour).padStart(2, '0') + ':00', cloudsea: { probability: 40 }
  })))
  for (const isMember of [false, true]) {
    const p = page()
    p.applyForecastMembershipStatus({ isMember, memberExpireAt: Date.now() + 60_000 })
    try {
      p._pointForecast = data
      p.renderPointForecast()
      assert.deepEqual(p.data.tiandiView.days.map(day => day.date), dates.slice(1, 4))
      assert.equal(p.data.tiandiView.hours.length, 72)
      assert.equal(p.data.tiandiView.hours[0].time, '2099-01-02T00:00')
      assert.equal(p.data.tiandiCloudChart.columns.at(-1).time, '2099-01-04T23:00')
      p.data.showPointPrediction = true
      p.drawTrendSheet = () => {}
      p.openCloudseaTrend()
      assert.equal(p.data.trendSheet.columns.length, 72)
      assert.equal(p.data.trendSheet.columns.at(-1).dataDate, '2099-01-04')
    } finally { p.clearForecastUnlockTimer() }
  }
})

test('缺日不以第四天补位，北京时间跨年零点后窗口向前滚动', () => {
  const dates = ['2098-12-31', '2099-01-02', '2099-01-03', '2099-01-04']
  const data = forecast('p')
  data.forecast.days = dates.map(date => ({ date }))
  data.forecast.hours = dates.flatMap(date => ['00:00', '22:00', '23:00'].map(hour => ({ time: date + 'T' + hour })))
  const before = buildTiandiForecastView(data, Date.parse('2098-12-31T15:59:00Z'))
  assert.deepEqual(before.days.map(day => day.date), dates.slice(0, 2))
  assert.equal(before.hours[0].time, '2098-12-31T23:00')
  assert.equal(before.hours.at(-1).time, '2099-01-02T23:00')
  const after = buildTiandiForecastView(data, Date.parse('2098-12-31T16:00:00Z'))
  assert.deepEqual(after.days.map(day => day.date), dates.slice(1, 3))
  assert.equal(after.headline.peak, null)
  assert.equal(after.hours.at(-1).time, '2099-01-03T23:00')
})

test('趋势详情的最高分只取当前小时至后天的点', () => {
  const chart = buildForecastTrend([
    { dataDate: '2099-01-02', hour: 17, probability: 99 },
    { dataDate: '2099-01-02', hour: 18, probability: 0 },
    { dataDate: '2099-01-04', hour: 23, probability: 63 },
    { dataDate: '2099-01-05', hour: 0, probability: 100 }
  ], Date.parse('2099-01-02T10:30:00Z'))
  assert.equal(chart.trendData.length, 2)
  assert.deepEqual(chart.summary, { currentProbability: 0, bestProbability: 63, bestHour: '1/4 23:00' })
})

test('查看地点时只请求预报，直接用逐小时低云绘图', async () => {
  const requests = mockRuntime()
  const p = page(); p.data.weatherMode = 'ifs'
  const result = p.fetchRealtimePredictionByCoords(0, 0, null, '地点', null, 'WGS84', 'point/1')
  await Promise.resolve()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://api.mysunset.cn/api/cloud/points/point%2F1/forecast')
  assert.equal(requests[0].data.source, 'ifs')
  assert.equal(requests[0].header.Authorization, 'Bearer test-token')
  requests[0].success({ statusCode: 200, data: forecast('point/1', 'ifs') })
  await result
  assert.equal(p.data.loading, false)
  assert.equal(p.data.tiandiView.source, 'IFS')
  assert.equal(p.data.tiandiView.days[0].peak, 0)
  assert.equal(p.data.hourlyPredictionData[0].probability, 0)
  assert.equal(requests.length, 1)
  assert.equal(p.data.tiandiCloudChart.selection.status, '低云量 75%')
  assert.equal(p.data.tiandiCloudChart.selection.base, '500m')
  assert.equal(p.data.tiandiCloudChart.selection.top, '1.2km')
})

test('快速切换地点时旧请求不能覆盖新地点', async () => {
  const requests = mockRuntime(); const p = page()
  const old = p.fetchRealtimePredictionByCoords(0, 0, null, '旧', null, null, 'old')
  const fresh = p.fetchRealtimePredictionByCoords(0, 0, null, '新', null, null, 'new')
  await Promise.resolve()
  requests[1].success({ statusCode: 200, data: forecast('new') }); await fresh
  requests[0].success({ statusCode: 200, data: forecast('old') }); await old
  assert.equal(p.data.tiandiView.days[0].peak, 0)
  assert.equal(p.data.errorMessage, '')
  assert.equal(p._realtimePredictionRequestSerial, 2)
})

test('离开结果页后迟到的预报不会重新显示或报错', async () => {
  const requests = mockRuntime(); const p = page(); p.data.showPointPrediction = true
  const pending = p.fetchRealtimePredictionByCoords(0, 0, null, '地点', null, null, 'p')
  await Promise.resolve(); p.returnToNearby()
  requests[0].fail({ errMsg: 'request:fail' }); await pending
  assert.equal(p.data.showPointPrediction, false)
  assert.equal(p.data.prediction, null)
  assert.equal(p.data.errorMessage, '')
})

test('无观测点 ID 时直接提示选择已收录地点', async () => {
  const requests = mockRuntime(); const p = page()
  await p.fetchRealtimePredictionByCoords(0, 0)
  assert.match(p.data.errorMessage, /仅支持已收录/)
  assert.equal(requests.length, 0)
})

test('手机端分别提示域名校验、证书、接口状态和异常返回', async () => {
  const cases = [
    [{ errMsg: 'request:fail url not in domain list' }, '域名未通过抖音校验'],
    [{ errMsg: 'request:fail ssl certificate error' }, 'HTTPS 证书校验失败'],
    [{ statusCode: 503 }, 'HTTP 503'],
    [{ statusCode: 200, data: {} }, '返回格式异常']
  ]
  for (const [response, expected] of cases) {
    const requests = mockRuntime(); const p = page()
    const pending = p.fetchRealtimePredictionByCoords(0, 0, null, '地点', null, null, 'p')
    await Promise.resolve()
    if (response.errMsg) requests[0].fail(response)
    else requests[0].success(response)
    await pending
    assert.ok(p.data.errorMessage.includes(expected), p.data.errorMessage)
  }
})

test('预报中的多小时低云直接绘制，选中时刻不发额外请求', async () => {
  const requests = mockRuntime(); const p = page()
  const data = forecast('p')
  data.forecast.hours = Array.from({ length: 30 }, (_, i) => ({
    time: `2099-01-${String(2 + Math.floor(i / 24)).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00`,
    cloudsea: { probability: 20 }, weather: {},
    cloud_layers: i === 1 ? { low_cloud_percent: 0, cloud_base_m: null, cloud_top_m: null }
      : { low_cloud_percent: 80, cloud_base_m: 500, cloud_top_m: 1200 }
  }))
  const pending = p.fetchRealtimePredictionByCoords(0, 0, 726, '地点', null, null, 'p')
  await Promise.resolve(); requests[0].success({ statusCode: 200, data }); await pending
  assert.equal(requests.length, 1)
  assert.equal(p.data.tiandiCloudChart.columns.length, 30)
  assert.equal(p.data.tiandiCloudChart.viewerLabel, '观景海拔 726m')
  p.onTiandiCloudHourTap({ currentTarget: { dataset: { index: 1 } } })
  assert.equal(p.data.tiandiCloudChart.selection.status, '低云量 0%')
  assert.equal(requests.length, 1)
})
