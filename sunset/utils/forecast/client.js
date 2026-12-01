const { callCloud } = require('./cloud');
const { gcjToWgs } = require('./coordinates');
const { beijingDate } = require('./dates');
const { parseForecast } = require('./forecast');
const { parseExternalSunTimes } = require('./sun-times');

const ORIGIN = 'https://api.mysunset.cn';

function httpError(path, statusCode, body) {
  const detail = body && body.detail;
  let message = '预报服务请求失败';
  if (statusCode === 401 || statusCode === 403) message = '预报服务鉴权失败';
  if (statusCode === 422) {
    if (detail && detail.bounds) message = '该地点超出预报覆盖范围，请重新选点';
    else {
      const fields = Array.isArray(detail) ? detail.map(item => item && item.loc && item.loc[1])
        .filter(name => ['lat', 'lon', 'date', 'days', 'source', 'scene'].includes(name)) : [];
      message = '预报参数无效' + (fields.length ? '（' + fields.join('、') + '）' : '');
    }
  }
  if (statusCode === 429) message = '查询过于频繁，请稍后重试';
  if (statusCode >= 500) message = '预报接口暂时异常，请稍后重试';
  console.warn('预报接口请求失败', { path, statusCode, message });
  const error = new Error(message + '（HTTP ' + statusCode + '）');
  error.statusCode = statusCode;
  return error;
}

function request(path, data, key, binary = false) {
  const query = Object.keys(data).map(name => encodeURIComponent(name) + '=' + encodeURIComponent(data[name])).join('&');
  return new Promise((resolve, reject) => tt.request({
    url: ORIGIN + path + (query ? '?' + query : ''), method: 'GET',
    header: { Authorization: 'Bearer ' + key, Accept: binary ? 'image/png' : 'application/json' },
    dataType: binary ? 'string' : 'json', responseType: binary ? 'arraybuffer' : 'text', timeout: 15000,
    success({ statusCode, data: body }) {
      statusCode = Number(statusCode);
      if (statusCode !== 200) return reject(httpError(path, statusCode, body));
      try { resolve(typeof body === 'string' && !binary ? JSON.parse(body) : body); }
      catch (_) { reject(new Error('预报服务返回了无效数据')); }
    },
    fail() { reject(new Error('连接预报服务失败，请稍后重试')); }
  }));
}

async function requestPoint(path, query, key) {
  try { return await request(path, query, key); }
  catch (error) {
    if (![502, 503, 504].includes(error.statusCode)) throw error;
    await new Promise(resolve => setTimeout(resolve, 600));
    return request(path, query, key);
  }
}

function coordinate(value, limit) {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!Number.isFinite(n) || Math.abs(n) > limit) throw new Error('地点坐标无效，请重新定位或地图选点');
  return n;
}

async function callForecast(input) {
  const app = getApp();
  if (input.type === 'geocode') return callCloud(app.globalData.cloud, input);
  const key = await app.getForecastKey();
  if (input.type === 'getChinaForecastImage') {
    const { date, scene, source } = input;
    const name = [date, scene, source, 'china.png'].join('_');
    const bytes = await request('/api/sunset/map/china/' + encodeURIComponent(name), {}, key, true);
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    const header = bytes instanceof ArrayBuffer && bytes.byteLength >= 24 ? new Uint8Array(bytes, 0, 8) : null;
    if (!header || !signature.every((value, i) => header[i] === value)) throw new Error('全国预报图返回了无效的 PNG 图片');
    return bytes;
  }
  if (input.type === 'getForecastMap') {
    return require('./map/client').fetchMap(input, (path, query, binary) => request(path, query, key, binary), ORIGIN);
  }
  const latitude = coordinate(input.lat, 90);
  const longitude = coordinate(input.lon, 180);
  const { lat, lon } = input.coordinateSystem === 'WGS84'
    ? { lat: latitude, lon: longitude } : gcjToWgs(latitude, longitude);
  const date = beijingDate(Date.now());
  if (input.type === 'getSunTimes') {
    const data = await requestPoint('/api/sunset/sun-times', { lat, lon, date, days: 1 }, key);
    return parseExternalSunTimes(data, date);
  }
  const data = await requestPoint('/api/sunset/forecast', { lat, lon, source: 'both', days: input.days }, key);
  return parseForecast(data, { date, days: input.days });
}
module.exports = { callForecast };
