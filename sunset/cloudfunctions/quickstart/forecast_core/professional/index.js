const cloud = require('../cloudAdapter');
const https = require('https');
const { VERSION, predictDate, inputError } = require('./rules');
const { createPredictionAccess, allowedForecastDays } = require('./access');
const { setAirDateRange, providerError, validateGrid } = require('../openMeteo');
const { beijingDate } = require('../intelligent/time');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const { resolveEntitlement } = createPredictionAccess(cloud);

const FREE_WEATHER_URL = 'https://api.open-meteo.com/v1/forecast';
const FREE_AIR_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const CUSTOMER_WEATHER_URL = 'https://customer-api.open-meteo.com/v1/forecast';
const CUSTOMER_AIR_URL = 'https://customer-air-quality-api.open-meteo.com/v1/air-quality';
const WEATHER_FIELDS = 'cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,precipitation,snowfall,weather_code,visibility';

function apiEndpoints(apiKey) {
  return apiKey
    ? { weather: CUSTOMER_WEATHER_URL, air: CUSTOMER_AIR_URL }
    : { weather: FREE_WEATHER_URL, air: FREE_AIR_URL };
}

function coordinate(value, name, min, max) {
  if (value === null || value === undefined || value === '') throw inputError(`缺少${name}`);
  if (typeof value !== 'number' && typeof value !== 'string') throw inputError(`${name}必须是数值`);
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw inputError(`${name}超出范围`);
  return number;
}

function parseRequest(event) {
  const payload = event && (event.data || event) || {};
  const lat = coordinate(payload.lat ?? payload.latitude, '纬度', -90, 90);
  const lon = coordinate(payload.lon ?? payload.lng ?? payload.longitude, '经度', -180, 180);
  if (payload.days !== undefined && typeof payload.days !== 'number' && typeof payload.days !== 'string') {
    throw inputError('days 必须是 1～7 的整数');
  }
  const days = payload.days === undefined ? 3 : Number(payload.days);
  if (!Number.isInteger(days) || days < 1 || days > 7) throw inputError('days 必须是 1～7 的整数');
  const date = payload.date;
  if (date !== undefined && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))
    || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)) {
    throw inputError('date 必须是有效的 YYYY-MM-DD 日期');
  }
  return { lat, lon, days, date };
}

function requestUrl(base, { lat, lon, days, date }, hourly, apiKey = '', now = Date.now()) {
  const url = new URL(base);
  // Events close to local midnight need hourly weather on both adjacent days.
  const isWeather = url.pathname === '/v1/forecast';
  const fetchedDays = isWeather ? days + 1 : days;
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lon));
  url.searchParams.set('hourly', hourly);
  url.searchParams.set('timezone', 'Asia/Shanghai');
  url.searchParams.set('timeformat', 'unixtime');
  if (date) {
    url.searchParams.set('start_date', isWeather ? addDate(date, -1) : date);
    url.searchParams.set('end_date', new Date(Date.parse(`${date}T00:00:00Z`) + (fetchedDays - 1) * 86400000).toISOString().slice(0, 10));
    if (!isWeather) setAirDateRange(url, date, url.searchParams.get('end_date'), now);
  } else {
    url.searchParams.set('forecast_days', String(fetchedDays));
    if (isWeather) url.searchParams.set('past_days', '1');
  }
  if (isWeather) url.searchParams.set('precipitation_unit', 'mm');
  if (apiKey) url.searchParams.set('apikey', apiKey);
  return url;
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { timeout: 8000 }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        body += chunk;
        if (body.length > 4 * 1024 * 1024) request.destroy(new Error('天气响应过大'));
      });
      response.on('end', () => {
        try {
          const data = JSON.parse(body);
          if (response.statusCode !== 200 || data.error) {
            reject(providerError(response.statusCode, data, url));
          } else resolve(data);
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error('天气服务超时')));
    request.on('error', reject);
  });
}

const FIELD_UNITS = {
  cloud_cover: ['%'], cloud_cover_low: ['%'], cloud_cover_mid: ['%'], cloud_cover_high: ['%'],
  precipitation: ['mm'], snowfall: ['cm'], weather_code: ['wmo code'], visibility: ['m'],
  aerosol_optical_depth: ['', '1', 'dimensionless', 'Dimensionless']
};

function sourceTimes(data) {
  const times = data?.hourly?.time;
  if (data?.hourly_units?.time !== 'unixtime' || !Array.isArray(times)
    || times.some((time, i) => !Number.isInteger(time) || time < 0 || time > 10000000000
      || (i > 0 && time <= times[i - 1]))) throw new Error('天气有效时间必须为递增的 UTC Unix 秒，单位 unixtime');
  return times;
}

function sourceValues(data, field, length, flags) {
  if (!FIELD_UNITS[field].includes(data?.hourly_units?.[field])) {
    flags.push(`invalid_unit:${field}:${data?.hourly_units?.[field] ?? 'missing'}`);
    return Array(length).fill(null);
  }
  const values = data?.hourly?.[field];
  if (!Array.isArray(values) || values.length !== length) {
    flags.push(`missing_or_misaligned:${field}`);
    return Array(length).fill(null);
  }
  let invalid = false;
  const normalized = values.map(value => {
    if (value === null) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0
      || (field.startsWith('cloud_cover') && value > 100)
      || (field === 'weather_code' && (!Number.isInteger(value) || value > 99))) {
      invalid = true;
      return null;
    }
    return value;
  });
  if (invalid) flags.push(`invalid_value:${field}`);
  return normalized;
}

function buildRows(weather, air, flags = [], point) {
  if (point) validateGrid(weather, point);
  const hourly = weather && weather.hourly;
  if (!hourly || !Array.isArray(hourly.time)) throw new Error('天气服务未返回逐小时有效时间');
  const times = sourceTimes(weather);
  const fields = Object.fromEntries(WEATHER_FIELDS.split(',').map(field =>
    [field, sourceValues(weather, field, times.length, flags)]));
  const aodByTime = new Map();
  if (air) {
    let airTimes;
    try { airTimes = sourceTimes(air); }
    catch (_) { flags.push('invalid_time:air'); }
    if (point && airTimes) {
      try { validateGrid(air, point); }
      catch (_) { flags.push('invalid_grid:air'); airTimes = null; }
    }
    if (airTimes) {
      const values = sourceValues(air, 'aerosol_optical_depth', airTimes.length, flags);
      airTimes.forEach((time, index) => aodByTime.set(time, values[index] ?? null));
    }
  }
  return times.map((seconds, index) => {
    return {
      time: seconds * 1000,
      cloud_cover: fields.cloud_cover[index] ?? null,
      cloud_cover_low: fields.cloud_cover_low[index] ?? null,
      cloud_cover_mid: fields.cloud_cover_mid[index] ?? null,
      cloud_cover_high: fields.cloud_cover_high[index] ?? null,
      // Open-Meteo precipitation is the preceding one-hour sum in mm.
      precipitation: fields.precipitation[index] ?? null,
      snowfall: fields.snowfall[index] ?? null,
      weather_code: fields.weather_code[index] ?? null,
      precipitation_interval_hours: 1,
      // Open-Meteo visibility is in metres; the rule uses kilometres.
      visibility: fields.visibility[index] == null ? null : fields.visibility[index] / 1000,
      aerosol_optical_depth: aodByTime.get(seconds) ?? null
    };
  });
}

function addDate(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

function localClock(isoTime, timezone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(isoTime));
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.hour}:${values.minute}`;
}

function firstDaySunTimes(forecast, timezone) {
  if (!forecast || !forecast.sunrise.event_time_utc || !forecast.sunset.event_time_utc) return null;
  return {
    sunrise: localClock(forecast.sunrise.event_time_utc, timezone),
    sunset: localClock(forecast.sunset.event_time_utc, timezone)
  };
}

exports.main = async (event = {}, internalOptions = {}) => {
  try {
    const now = internalOptions.nowMs ?? Date.now();
    const request = parseRequest(event);
    const { OPENID } = typeof cloud.getWXContext === 'function' ? cloud.getWXContext() : {};
    const entitlement = internalOptions.entitlement || await resolveEntitlement(OPENID);
    const firstDate = request.date || beijingDate(now);
    const days = allowedForecastDays(request.days, entitlement.source, firstDate, now);
    const forecastRequest = { ...request, days, date: firstDate };
    const apiKey = (process.env.OPEN_METEO_API_KEY || '').trim();
    const endpoints = apiEndpoints(apiKey);
    const fetch = internalOptions.fetchJson || getJson;
    const weatherPromise = fetch(requestUrl(endpoints.weather, forecastRequest, WEATHER_FIELDS, apiKey));
    const airPromise = fetch(requestUrl(endpoints.air, forecastRequest, 'aerosol_optical_depth', apiKey, now));
    const [weather, airResult] = await Promise.all([weatherPromise, airPromise.then(value => ({ value }), error => ({ error }))]);
    // Unix seconds represent absolute instants regardless of provider metadata.
    // Product dates and solar geometry always use the Beijing calendar.
    const timezone = 'Asia/Shanghai';
    const qualityFlags = [];
    const rows = buildRows(weather, airResult.value, qualityFlags, request);
    if (qualityFlags.length) console.warn('专业算法上游数据异常:', { flags: qualityFlags });
    const forecasts = Array.from({ length: days }, (_, index) => predictDate({
      lat: request.lat, lon: request.lon, date: addDate(firstDate, index), timezone, rows
    }));
    return {
      success: true,
      data: {
        algorithm_version: VERSION,
        validation_status: 'heuristic_unvalidated',
        location: { lat: request.lat, lon: request.lon, coordinateSystem: 'WGS84', timezone },
        start_date: firstDate,
        days,
        forecasts,
        sun_times: firstDaySunTimes(forecasts[0], timezone),
        accessSource: entitlement.source,
        source: {
          weather: 'Open-Meteo Forecast hourly',
          air: airResult.error ? 'visibility fallback' : 'Open-Meteo Air Quality AOD, visibility fallback',
          method: 'point-only pure rules',
          quality_flags: qualityFlags,
          weather_grid: { latitude: weather.latitude, longitude: weather.longitude },
          weather_timezone: weather.timezone,
          weather_utc_offset_seconds: weather.utc_offset_seconds,
          air_warning: airResult.error ? airResult.error.message : undefined
        },
        score_note: '朝霞与晚霞各自的条件分，不是发生概率；尚未检查远处太阳光路'
      }
    };
  } catch (error) {
    console.error('pure rule sunrise/sunset prediction failed:', error);
    return {
      success: false,
      errCode: ['INVALID_INPUT', 'PREDICTION_TIMEOUT'].includes(error.code) ? error.code : 'PREDICTION_UNAVAILABLE',
      errMsg: error.message
    };
  }
};

exports._private = { parseRequest, requestUrl, buildRows, apiEndpoints };
