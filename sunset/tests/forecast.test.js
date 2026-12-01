const test = require('node:test');
const assert = require('node:assert/strict');
const { formatForecast, blueDescription } = require('../pages/index/forecast-format');
const combined = require('../cloudfunctions/quickstart/forecast_core/combinedForecast');
const entry = require('../cloudfunctions/quickstart/forecast');

test('预报表保留零分、按日期和朝晚排序，蓝天与 AOD 取 IFS', () => {
  const result = formatForecast({
    algorithm: { forecasts: [{ date: '2026-11-13', predictions: { sunrise: { score: 0, glowLevel: 0, glowDesc: '无火烧云', forecastSource: 'external' }, sunset: { status: 'EXPIRED', forecastSource: 'external' } } }] },
    professional: { forecasts: [{ date: '2026-11-13', sunrise: { forecastSource: 'external', glowLevel: 2, glowDesc: '小烧', clear_sky_score: 90, aod550: 0 }, sunset: { status: 'EXPIRED', forecastSource: 'external', clear_sky_score: 99, aod550: 0.1 } }] }
  }, Date.parse('2026-11-13T12:00:00Z'));
  assert.equal(result.length, 2);
  assert.equal(result[0].dateLabel, '11.13 朝霞');
  assert.equal(result[0].algorithmLevel, 0);
  assert.equal(result[0].blueDesc, '顶级蓝天');
  assert.equal(result[0].aodText, '0.000');
  assert.equal(result[1].algorithmDesc, '已结束');
  assert.equal(result[1].blueDesc, '—');
  assert.equal(result[1].aodText, '—');
  assert.equal(blueDescription(null), '—');
});

test('本地预报按几何窗口结束，外部预报只采用上游状态', () => {
  const past = '2026-11-13T09:00:00Z';
  const data = { algorithm: { forecasts: [{ date: '2026-11-13', predictions: {
    sunrise: { score: 60, glowLevel: 3, glowDesc: '中烧', geometryWindow: { end: past } },
    sunset: { score: 60, glowLevel: 3, glowDesc: '中烧', geometryWindow: { end: past }, forecastSource: 'external' }
  } }] } };
  const rows = formatForecast(data, Date.parse('2026-11-13T10:00:00Z'));
  assert.equal(rows[0].algorithmDesc, '已结束');
  assert.equal(rows[1].algorithmDesc, '中烧');
});

test('综合接口复用原外部预报适配器并允许 3 天', async () => {
  const oldKey = process.env.MYSUNSET_API_KEY;
  process.env.MYSUNSET_API_KEY = 'test-key';
  let request;
  try {
    const result = await combined.main({ lat: 30.3, lon: 120.1, coordinateSystem: 'WGS84', days: 3 }, {
      externalFetchJson: async (url, options) => {
        request = { url: new URL(url), options };
        const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
        const days = Array.from({ length: 3 }, (_, i) => new Date(Date.parse(today + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
        const event = { status: 'OK', score: 0, glowLevel: 0, glowDesc: '无火烧云', blueSkyScore: 90, aod550: 0 };
        return { timezone: 'Asia/Shanghai', forecasts: days.map(date => ({ date, sources: { gfs: { sunrise: event, sunset: event }, ifs: { sunrise: event, sunset: event } } })) };
      }
    });
    assert.equal(result.success, true);
    assert.equal(request.url.searchParams.get('days'), '3');
    assert.equal(request.options.headers.Authorization, 'Bearer test-key');
    assert.equal(result.data.algorithm.forecasts.length, 3);
    assert.equal(result.data.professional.forecasts[0].sunrise.clear_sky_score, 90);
    assert.equal(formatForecast(result.data).length, 6);
  } finally { if (oldKey === undefined) delete process.env.MYSUNSET_API_KEY; else process.env.MYSUNSET_API_KEY = oldKey; }
});

test('云入口拒绝未知类型与空地点', async () => {
  assert.equal((await entry({ type: 'other' })).success, false);
  assert.match((await entry({ type: 'geocode', address: '  ' })).errMsg, /输入/);
  assert.equal((await entry({ type: 'combinedForecast', lat: 'not-a-coordinate', lon: 120 })).success, false);
});
