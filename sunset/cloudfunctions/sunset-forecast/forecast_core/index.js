const cloud = require('./cloudAdapter');
const { normalizeCoordinates, canonicalPayload } = require('./intelligent/coordinates');
const { beijingDate, validDate } = require('./intelligent/time');
const { requestJson } = require('./externalForecast');
const { authHeaders } = require('./tiandiAuth');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const SUN_TIMES_URL = 'https://api.mysunset.cn/api/sunset/sun-times';
const OPEN_METEO_URL = 'https://api.open-meteo.com/v1/forecast';
const REQUEST_TIMEOUT_MS = 6500;

exports.main = async (event = {}) => {
  const payload = event.data || event;
  const type = event.type || payload.type || 'getSunTimes';
  if (type === 'intelligentAlgorithm') {
    return require('./intelligentAlgorithm').main(payload);
  }
  if (type === 'professional') {
    try { return require('./professional').main(canonicalPayload(payload)); }
    catch (error) { return { success: false, errMsg: error.message }; }
  }
  if (type === 'combinedForecast') {
    return require('./combinedForecast').main(payload);
  }
  if (type === 'getForecastMap') {
    return require('./forecastMap').main(payload);
  }
  if (type !== 'getSunTimes') {
    return { success: false, errMsg: '不支持的接口类型' };
  }
  let coordinates;
  try { coordinates = normalizeCoordinates(payload); } catch (error) {
    return { success: false, errMsg: '无效的经纬度' };
  }

  try {
    const data = await getSunTimes(coordinates.lat, coordinates.lon);
    return { success: true, data };
  } catch (error) {
    console.error('统一日出日落接口失败:', error.message);
    return { success: false, errMsg: '暂时无法获取日出日落时间' };
  }
};

async function getSunTimes(lat, lon, fetch = requestJson, now = Date.now) {
  const date = beijingDate(now());
  try {
    const url = new URL(SUN_TIMES_URL);
    url.searchParams.set('lat', String(lat));
    url.searchParams.set('lon', String(lon));
    url.searchParams.set('days', '1');
    url.searchParams.set('date', date);
    const response = await fetch(url.toString(), { timeoutMs: REQUEST_TIMEOUT_MS, headers: authHeaders() });
    return parseExternalSunTimes(response, date);
  } catch (error) {
    console.warn('外部日出日落不可用，改用 Open-Meteo:', error.message);
  }

  const url = new URL(OPEN_METEO_URL);
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lon));
  url.searchParams.set('daily', 'sunrise,sunset');
  url.searchParams.set('timezone', 'Asia/Shanghai');
  url.searchParams.set('start_date', date);
  url.searchParams.set('end_date', date);
  return parseOpenMeteoSunTimes(await fetch(url.toString(), { timeoutMs: REQUEST_TIMEOUT_MS }), date);
}

function parseExternalSunTimes(response, date) {
  if (!validDate(date) || response?.timezone !== 'Asia/Shanghai' || response.utc_offset !== '+08:00'
    || !Array.isArray(response.results)) throw new Error('外部日出日落数据格式无效');
  const matches = response.results.filter(day => day?.date === date);
  const today = matches[0];
  if (matches.length !== 1 || today.status !== 'OK') throw new Error('外部日出日落暂时无完整结果');
  const timestamp = value => typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(value);
  if (!timestamp(today.sunrise) || !timestamp(today.sunset)) throw new Error('外部日出日落缺少带时区的事件时间');
  return { ...buildSunTimes(date, today.sunrise, today.sunset, 'glow-api', 'Asia/Shanghai'), utcOffsetSeconds: 28800 };
}

function parseOpenMeteoSunTimes(response, expectedDate) {
  const daily = response && response.daily;
  const date = daily && daily.time && daily.time[0];
  if (!validDate(date) || (expectedDate && date !== expectedDate)) throw new Error('Open-Meteo 缺少对应日期');
  const normalize = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
    const explicit = /(Z|[+-]\d{2}:?\d{2})$/.test(value);
    let ms;
    if (explicit) ms = Date.parse(value);
    else if (Number.isFinite(response.utc_offset_seconds)) ms = Date.parse(`${value}Z`) - response.utc_offset_seconds * 1000;
    else if (response.timezone === 'Asia/Shanghai') ms = Date.parse(`${value}+08:00`);
    else return null;
    if (!Number.isFinite(ms)) return null;
    return new Date(ms + 28800000).toISOString().slice(0,16);
  };
  const result = buildSunTimes(date, normalize(daily.sunrise?.[0]), normalize(daily.sunset?.[0]), 'open-meteo', 'Asia/Shanghai');
  result.utcOffsetSeconds = 28800;
  return result;
}

function buildSunTimes(date, sunriseValue, sunsetValue, source, timezone = '') {
  const sunrise = extractClock(sunriseValue, date);
  const sunset = extractClock(sunsetValue, date);
  if (!sunrise || !sunset) throw new Error(`${source} 缺少有效日出日落时间`);
  const morning = toMinutes(sunrise);
  const evening = toMinutes(sunset);
  return {
    date,
    source,
    ...(timezone ? { timezone } : {}),
    sunrise,
    sunset,
    morningBlueHour: { start: clock(morning - 30), end: sunrise },
    morningGoldenHour: { start: sunrise, end: clock(morning + 60) },
    eveningGoldenHour: { start: clock(evening - 60), end: sunset },
    eveningBlueHour: { start: sunset, end: clock(evening + 30) }
  };
}

function extractClock(value, date) {
  const text = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const ms = Date.parse(text);
    if (!Number.isFinite(ms)) return '';
    const local = new Date(ms + 28800000).toISOString();
    return local.slice(0,10) === date ? local.slice(11,16) : '';
  }
  const match = text.match(/^(?:(\d{4}-\d{2}-\d{2})[T ])?(\d{1,2}):(\d{2})(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?$/);
  if (!match || match[1] && match[1] !== date) return '';
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  return hour < 24 && minute < 60 ? `${String(hour).padStart(2, '0')}:${match[3]}` : '';
}

function toMinutes(clockValue) {
  const [hours, minutes] = clockValue.split(':').map(Number);
  return hours * 60 + minutes;
}

function clock(minutes) {
  const value = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

module.exports._private = { getSunTimes, parseExternalSunTimes, parseOpenMeteoSunTimes, buildSunTimes };
