const test = require('node:test');
const assert = require('node:assert/strict');
const { beijingDate, addDate } = require('../utils/forecast/dates');
const { parseForecast } = require('../utils/forecast/forecast');

function createPage() {
  let definition;
  global.Page = page => { definition = page; };
  delete require.cache[require.resolve('../pages/index/index')];
  require('../pages/index/index');
  return { ...definition, data: { ...definition.data }, setData(next) { Object.assign(this.data, next); } };
}

test('首次进入和返回前台均重新取密钥，同一轮并发共享请求，取钥失败可重试', async () => {
  const calls = [], saved = [];
  global.tt = { createCloud: () => ({ callContainer: options => calls.push(options) }),
    setStorageSync: (...args) => saved.push(args) };
  let app;
  global.App = definition => { app = definition; };
  require('../app');
  app.onLaunch();
  app.onShow();
  const first = app.getForecastKey();
  assert.equal(app.getForecastKey(), first);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].init.body, { type: 'getForecastKey' });
  const reply = (index, key) => calls[index].success({ statusCode: 200, data: { success: true, data: { key } } });
  reply(0, 'first');
  assert.equal(await first, 'first');
  app.onShow();
  const second = app.getForecastKey();
  calls[1].fail();
  await assert.rejects(second);
  const retry = app.getForecastKey();
  reply(2, 'fresh');
  assert.equal(await retry, 'fresh');
  assert.deepEqual(saved, []);
  const entry = require('../cloudfunctions/sunset-forecast/forecast');
  const result = await entry({ type: 'getForecastKey' });
  assert.ok(result.success && result.data.key);
});

test('看完一次解锁两项权益，本地恢复，24 小时到期收回预报和热力图', async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const storage = new Map(), ads = [], mapLoads = [], calls = [];
  global.getApp = () => ({ getForecastKey: async () => 'session' });
  global.tt = {
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value),
    showToast() {}, request: options => calls.push(options),
    createRewardedVideoAd({ adUnitId }) {
      assert.equal(adUnitId, 'xqwr7i5uly2gveccze');
      const ad = { onClose(fn) { this.close = fn; }, onError(fn) { this.error = fn; },
        load: async () => {}, show: async () => {}, offClose() {}, offError() {} };
      ads.push(ad);
      return ad;
    }
  };
  const page = createPage();
  page.syncForecastAccess();
  const today = beijingDate(now);
  const forecasts = [0, 1, 2].map(offset => ({ date: addDate(today, offset), sources: {
    gfs: { sunrise: { glowDesc: '朝霞' }, sunset: { glowDesc: '晚霞' } }
  } }));
  page._rawForecast = parseForecast({ timezone: 'Asia/Shanghai', forecasts }, { days: 3, date: today });
  page._forecastDate = today;
  page._map = {};
  page.loadHeatmap = () => mapLoads.push(page.data.mapDateIndex);
  page.updateForecastRows();
  assert.equal(page.data.rows.length, 4);
  const tomorrow = { currentTarget: { dataset: { index: 1 } } };
  page.changeMapDate(tomorrow);
  page.unlockForecast();
  assert.equal(ads.length, 1);
  ads[0].close({ isEnded: false });
  assert.equal(storage.size, 0);
  assert.deepEqual(mapLoads, []);
  page.changeMapDate(tomorrow);
  ads[1].error();
  assert.equal(page.data.adLoading, false);
  assert.equal(storage.size, 0);
  page.changeMapDate(tomorrow);
  page.data.point = { lat: 30, lon: 120, coordinateSystem: 'WGS84' };
  ads[2].close({ isEnded: true });
  await Promise.resolve();
  assert.equal(new URL(calls[0].url).searchParams.get('days'), '3');
  assert.deepEqual(mapLoads, [1]);
  assert.equal([...storage.values()][0], now + 86400000);
  calls[0].success({ statusCode: 200, data: { timezone: 'Asia/Shanghai', forecasts } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.rows.length, 6);

  const reopened = createPage();
  reopened.syncForecastAccess();
  assert.equal(reopened.data.unlocked, true);
  page.data.mapPointOpen = true;
  t.mock.timers.tick(86400000 - 1);
  assert.equal(page.hasForecastAccess(), true);
  t.mock.timers.tick(1);
  assert.equal(page.data.unlocked, false);
  assert.equal(reopened.data.unlocked, false);
  assert.deepEqual(mapLoads, [1, 0]);
  assert.equal(page.data.mapPointOpen, false);
  assert.equal(page.data.rows.length, 4);
  await Promise.resolve();
  assert.equal(new URL(calls[1].url).searchParams.get('days'), '2');
});

test('前端直取地图元数据和同版本 PNG，带鉴权、裁剪图层并拒绝外域图片', async () => {
  const { callForecast } = require('../utils/forecast/client');
  const { PNG } = require('../utils/forecast/map/vendor/pngjs');
  const bitmap = new PNG({ width: 16, height: 16 });
  bitmap.data.fill(255);
  const encoded = PNG.sync.write(bitmap);
  const png = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  const date = beijingDate(Date.now());
  const origin = 'https://api.mysunset.cn';
  const version = 'abc123'.repeat(4);
  const prefix = '/api/sunset/map/images/gfs/' + date + '/sunset/' + version;
  const metadata = { source: 'gfs', scene: 'sunset', date, version, status: 'READY', width: 16, height: 16,
    projection: 'EPSG:3857', coordinate_crs: 'EPSG:4326', bounds: { south: 14, west: 65, north: 57, east: 140 },
    image_url: prefix + '/layer.png', partial_url: origin + prefix + '/partial.png' };
  const urls = [];
  global.getApp = () => ({ getForecastKey: async () => 'memory-key' });
  global.tt = { request(options) {
    urls.push(options.url);
    assert.equal(options.header.Authorization, 'Bearer memory-key');
    options.success({ statusCode: 200, data: options.responseType === 'arraybuffer' ? png : metadata });
  } };
  const query = { type: 'getForecastMap', source: 'gfs', scene: 'sunset', date };
  const result = await callForecast(query);
  assert.equal(urls.length, 3);
  assert.deepEqual(result.images.map(i => i.name), ['layer', 'partial']);
  const decoded = PNG.sync.read(bitmap.data.constructor.from(result.images[0].bytes));
  const alpha = decoded.data.filter((_, i) => i % 4 === 3);
  assert.ok(alpha.includes(0) && alpha.includes(255));
  metadata.image_url = 'https://example.com/layer.png';
  await assert.rejects(callForecast(query), /图片地址/);
  assert.ok(urls.every(url => new URL(url).origin === origin));
});
