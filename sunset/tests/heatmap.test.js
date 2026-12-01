const test = require('node:test');
const assert = require('node:assert/strict');
const { methods } = require('../pages/index/heatmap');

test('切换图层时清除旧图，过期响应不覆盖当前选择', async () => {
  const requests = [], overlays = new Set(), files = new Set();
  const map = {
    addGroundOverlay({ id, success }) { overlays.add(id); success(); },
    removeGroundOverlay({ id, success }) { overlays.delete(id); success(); }
  };
  global.tt = { env: { USER_DATA_PATH: 'ttfile://user' }, createMapContext: () => map,
    base64ToArrayBuffer: () => new ArrayBuffer(1),
    getFileSystemManager: () => ({ writeFileSync: path => files.add(path), unlinkSync: path => files.delete(path) }) };
  const callForecast = args => new Promise((resolve, reject) => requests.push({ args, resolve, reject }));
  const page = { ...methods(callForecast), hasForecastAccess: () => true, data: { mapDateIndex: 0, mapSource: 'gfs', mapScene: 'sunset' },
    setData(next) { Object.assign(this.data, next); } };
  page.initHeatmap();
  const layer = { images: [{ name: 'layer', bytes: new ArrayBuffer(1) }], overlayBounds: {}, legend: [] };
  requests[0].resolve(layer);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(overlays.size, 1);
  page.changeMapSource({ currentTarget: { dataset: { value: 'ifs' } } });
  page.changeMapScene({ currentTarget: { dataset: { value: 'sunrise' } } });
  requests[2].resolve(layer);
  await new Promise(resolve => setImmediate(resolve));
  requests[1].resolve(layer);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...overlays], ['forecast-3-layer']);
  assert.equal(files.size, 1);
  page.changeMapDate({ currentTarget: { dataset: { index: 1 } } });
  requests[3].reject(new Error('offline'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(overlays.size, 0);
  assert.equal(files.size, 0);
  assert.match(page.data.mapError, /暂不可用/);
  page.destroyHeatmap();
});

test('模拟器直接显示当日成品图，切换场次忽略迟到的响应，明天仍需解锁', async () => {
  const files = new Map(), calls = [];
  global.tt = {
    getSystemInfoSync: () => ({ platform: 'devtools' }),
    createMapContext() { assert.fail('模拟器无需创建原生图层'); },
    env: { USER_DATA_PATH: 'ttfile://user' },
    getFileSystemManager: () => ({ writeFileSync: (path, bytes) => files.set(path, bytes), unlinkSync: path => files.delete(path) })
  };
  const call = args => new Promise(resolve => calls.push({ args, resolve }));
  let gated = false;
  const page = { ...methods(call), data: { mapDateIndex: 0, mapSource: 'gfs', mapScene: 'sunset' },
    hasForecastAccess: () => false, watchForecastAd: () => { gated = true; },
    setData(next) { Object.assign(this.data, next); } };
  const first = page.initHeatmap();
  page.changeMapDate({ currentTarget: { dataset: { index: 1 } } });
  assert.equal(gated, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.type, 'getChinaForecastImage');
  assert.equal(calls[0].args.date, page.data.mapDates[0].value);
  page.changeMapScene({ currentTarget: { dataset: { value: 'sunrise' } } });
  const sunrise = new ArrayBuffer(2);
  calls[1].resolve(sunrise);
  calls[0].resolve(new ArrayBuffer(1));
  await first;
  assert.equal(calls[1].args.scene, 'sunrise');
  assert.equal(files.get(page.data.mapImagePath), sunrise);
  assert.equal(files.size, 1);
  page.destroyHeatmap();
  assert.equal(files.size, 0);
});

test('真机添加原生图层失败时自动显示同一选择的全国图', async () => {
  const files = new Set(), requests = [];
  global.tt = { getSystemInfoSync: () => ({ platform: 'android' }),
    createMapContext: () => ({ addGroundOverlay({ fail }) { fail({ errMsg: 'overlay failed' }); } }),
    env: { USER_DATA_PATH: 'ttfile://user' },
    getFileSystemManager: () => ({ writeFileSync: path => files.add(path), unlinkSync: path => files.delete(path) }) };
  const call = async input => {
    requests.push(input);
    return input.type === 'getChinaForecastImage' ? new ArrayBuffer(2) :
      { images: [{ name: 'layer', bytes: new ArrayBuffer(1) }], overlayBounds: {}, legend: [] };
  };
  const page = { ...methods(call), data: { mapDateIndex: 1, mapSource: 'ifs', mapScene: 'sunrise' },
    hasForecastAccess: () => true, setData(next) { Object.assign(this.data, next); } };
  await page.initHeatmap();
  const query = { date: page.data.mapDates[1].value, source: 'ifs', scene: 'sunrise' };
  assert.deepEqual(requests, [{ type: 'getForecastMap', ...query }, { type: 'getChinaForecastImage', ...query }]);
  assert.equal(page.data.useMapImage, true);
  assert.deepEqual([...files], [page.data.mapImagePath]);
  assert.equal(page.data.mapError, '');
  page.destroyHeatmap();
});
