const test = require('node:test');
const assert = require('node:assert/strict');

test('切换地点后旧请求不能覆盖新地点，摄影时间不阻塞预报', async () => {
  const calls = [];
  global.getApp = () => ({ getForecastKey: async () => 'session-key' });
  global.tt = { request: options => calls.push(options), showToast() {}, getStorageSync() {}, getFileSystemManager() {} };
  let definition;
  global.Page = page => { definition = page; };
  delete require.cache[require.resolve('../pages/index/index')];
  require('../pages/index/index');
  const page = { ...definition, data: { ...definition.data }, setData(next) { Object.assign(this.data, next); } };
  const date = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
  const result = name => ({ timezone: 'Asia/Shanghai', forecasts: [{ date, sources: {
    gfs: { sunrise: { status: 'OK', score: 60, glowLevel: 3, glowDesc: name } }
  } }] });
  const sunTimes = hour => ({ timezone: 'Asia/Shanghai', utc_offset: '+08:00', results: [{
    status: 'OK', date, sunrise: date + 'T' + hour + ':00:00+08:00', sunset: date + 'T18:00:00+08:00'
  }] });
  page._requestId = 1;
  const oldTask = page.loadPoint({ lat: 30, lon: 120, name: '旧地点', coordinateSystem: 'GCJ02' }, 1);
  page._requestId = 2;
  const newTask = page.loadPoint({ lat: 31, lon: 121, name: '新地点', coordinateSystem: 'GCJ02' }, 2);
  await Promise.resolve();
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.header.Authorization === 'Bearer session-key'));
  const url = new URL(calls[3].url);
  assert.equal(url.origin + url.pathname, 'https://api.mysunset.cn/api/sunset/forecast');
  assert.equal(url.searchParams.get('days'), '2');
  assert.equal(url.searchParams.get('source'), 'both');
  assert.notEqual(Number(url.searchParams.get('lon')), 121);
  calls[3].success({ statusCode: 200, data: result('新结果') });
  await newTask;
  assert.equal(page.data.locationName, '新地点');
  assert.equal(page.data.rows[0].algorithmDesc, '新结果');
  assert.equal(page.data.sunTimes, null);
  calls[1].success({ statusCode: 200, data: result('旧结果') });
  calls[0].success({ statusCode: 200, data: sunTimes('05') });
  await oldTask;
  await Promise.resolve();
  assert.equal(page.data.rows[0].algorithmDesc, '新结果');
  assert.equal(page.data.sunTimes, null);
  calls[2].success({ statusCode: 200, data: sunTimes('06') });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.sunTimes.sunrise, '06:00');
});

test('页面滚动时忽略地图点选，停止滚动后恢复，隐藏页面会清理状态', async () => {
  const calls = [];
  global.getApp = () => ({ getForecastKey: async () => 'session-key' });
  global.tt = { request: options => calls.push(options) };
  let definition;
  global.Page = page => { definition = page; };
  delete require.cache[require.resolve('../pages/index/index')];
  require('../pages/index/index');
  const page = { ...definition, data: { ...definition.data, mapDates: [{ value: '2026-11-14' }] },
    setData(next) { Object.assign(this.data, next); } };
  const tap = { detail: { latitude: 30, longitude: 120 } };
  page.onPageScroll();
  assert.equal(page.data.mapPageScrolling, true);
  await page.onMapTap(tap);
  assert.equal(calls.length, 0);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(page.data.mapPageScrolling, false);
  const query = page.onMapTap(tap);
  await Promise.resolve();
  assert.equal(calls.length, 1);
  calls[0].success({ statusCode: 200, data: { timezone: 'Asia/Shanghai', forecasts: [] } });
  await query;
  page.onPageScroll();
  page.onHide();
  assert.equal(page.data.mapPageScrolling, false);
  assert.equal(page._mapScrollTimer, null);
});

test('三处说明分别打开对应内容并可关闭', () => {
  let definition;
  global.Page = page => { definition = page; };
  delete require.cache[require.resolve('../pages/index/index')];
  require('../pages/index/index');
  const page = { ...definition, data: { ...definition.data }, setData(next) { Object.assign(this.data, next); } };
  page.showHelp();
  assert.equal(page.data.helpContent.title, '朝霞晚霞说明');
  assert.equal(page.data.helpContent.sections[1].items.length, 5);
  page.showBlueHelp();
  assert.equal(page.data.helpContent.title, '蓝天等级');
  assert.equal(page.data.helpContent.sections[0].items.length, 7);
  page.showAodHelp();
  assert.equal(page.data.helpContent.title, 'AOD 说明');
  assert.equal(page.data.helpContent.sections[0].items.length, 5);
  page.closeHelp();
  assert.equal(page.data.helpContent, null);
});

test('重查当前位置复用坐标，字符串经纬度与数值坐标得到相同的点预报请求', async () => {
  const calls = [];
  global.getApp = () => ({ getForecastKey: async () => 'session' });
  global.tt = { request(options) {
    calls.push(new URL(options.url));
    options.success({ statusCode: 200, data: { timezone: 'Asia/Shanghai', forecasts: [] } });
  } };
  let page;
  global.Page = definition => { page = { ...definition, data: { ...definition.data },
    setData(next) { Object.assign(this.data, next); } }; };
  delete require.cache[require.resolve('../pages/index/index')];
  require('../pages/index/index');
  const point = { lat: '36.78', lon: '119.95', coordinateSystem: 'GCJ02', name: '当前位置' };
  page.setData({ point, locationInput: point.name });
  await page.searchLocation();
  assert.equal(calls.length, 2);
  const { gcjToWgs } = require('../utils/forecast/coordinates');
  const expected = gcjToWgs(36.78, 119.95);
  for (const url of calls) {
    assert.equal(Number(url.searchParams.get('lat')), expected.lat);
    assert.equal(Number(url.searchParams.get('lon')), expected.lon);
  }
});

test('点预报在 503 后重试一次，对无效坐标和越界响应给出具体原因', async () => {
  const { callForecast } = require('../utils/forecast/client');
  const query = { type: 'combinedForecast', coordinateSystem: 'WGS84', lat: 36.78, lon: 119.95, days: 2 };
  const replies = [{ statusCode: 503, data: 'Service Unavailable' },
    { statusCode: 200, data: { timezone: 'Asia/Shanghai', forecasts: [] } },
    { statusCode: 422, data: { detail: { message: '坐标超出已配置的预报区域', bounds: { west: 70 } } } }];
  global.getApp = () => ({ getForecastKey: async () => 'session' });
  global.tt = { request(options) { options.success(replies.shift()); } };
  await callForecast(query);
  await assert.rejects(callForecast({ ...query, lat: ' ' }), /地点坐标无效/);
  await assert.rejects(callForecast({ ...query, lat: 0, lon: 0 }), /覆盖范围.*422/);
  assert.equal(replies.length, 0);
});
