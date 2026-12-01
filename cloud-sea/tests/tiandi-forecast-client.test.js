'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { fetchPointForecast } = require('../miniprogram/utils/tiandiForecastClient')

const result = {
  point: { id: 'obs_123', name: '观景点', lat: 30, lng: 120 },
  source: 'ifs', status: 'stale', updated_at: '2026-11-22T08:00:00+08:00',
  forecast: { days: [], hours: [{ time: '2026-11-22T08:00', cloudsea: { probability: null }, sunrise: null, weather: {} }] }
}

test('按观测点和模式请求预报，保留过期状态与缺测评分', async () => {
  let request
  const wxRequest = options => { request = options; options.success({ statusCode: 200, data: result }) }
  const actual = await fetchPointForecast(wxRequest, { pointId: 'obs_123', source: 'ifs', token: 'test-token' })
  assert.equal(request.url, 'https://api.mysunset.cn/api/cloud/points/obs_123/forecast')
  assert.equal(request.header.Authorization, 'Bearer test-token')
  assert.equal(request.data.source, 'ifs')
  assert.equal(actual.status, 'stale')
  assert.equal(actual.forecast.hours[0].cloudsea.probability, null)
})

test('拒绝地点不匹配、格式错误和不支持的模式', async () => {
  const wxRequest = options => options.success({ statusCode: 200, data: result })
  await assert.rejects(fetchPointForecast(wxRequest, { pointId: 'other', source: 'ifs', token: 'test-token' }), /返回数据异常/)
  await assert.rejects(fetchPointForecast(wxRequest, { pointId: 'obs_123', source: 'invalid' }), /不支持/)
  await assert.rejects(fetchPointForecast(options => options.success({ statusCode: 200, data: {} }), { pointId: 'obs_123', token: 'test-token' }), /返回数据异常/)
  await assert.rejects(fetchPointForecast(options => options.fail({ errMsg: 'request:fail timeout' }), { pointId: 'obs_123', token: 'test-token' }), /timeout/)
  await assert.rejects(fetchPointForecast(options => options.success({ statusCode: 503 }), { pointId: 'obs_123', token: 'test-token' }), /503/)
  await assert.rejects(fetchPointForecast(wxRequest, { pointId: 'obs_123' }), /Token/)
})
