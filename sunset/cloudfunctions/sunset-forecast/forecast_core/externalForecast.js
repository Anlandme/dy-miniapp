const http = require('http');
const https = require('https');
const zlib = require('zlib');
const { addDate } = require('./intelligent/time');
const { authHeaders, httpError } = require('./tiandiAuth');

const FORECAST_URL = 'https://api.mysunset.cn/api/sunset/forecast';
const TIMEOUT_MS = 6000;
const MAX_BYTES = 2 * 1024 * 1024;
const SCENES = ['sunrise', 'sunset'];
const validScore = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

function configuredTimeoutMs() {
  const configured = Number(process.env.TIANDI_FORECAST_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? Math.min(10000, Math.max(500, configured)) : TIMEOUT_MS;
}

function requestJson(url, { timeoutMs = TIMEOUT_MS, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    let request;
    let settled = false;
    const startedAt = Date.now();
    let stage = 'dns';
    let statusCode = null;
    let bytes = 0;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        error.forecastRequest = { stage, elapsedMs: Date.now() - startedAt, timeoutMs, statusCode, bytes };
        reject(error);
      } else resolve(value);
    };
    // A wall-clock timeout also bounds DNS/connection stalls.
    const timer = setTimeout(() => {
      const error = new Error('外部预报请求超时');
      error.code = 'FORECAST_REQUEST_TIMEOUT';
      finish(error);
      if (request) request.destroy();
    }, timeoutMs);
    try {
      request = (new URL(url).protocol === 'https:' ? https : http).get(url, {
        headers: { ...headers, Accept: 'application/json', 'Accept-Encoding': 'gzip, deflate, br' }
      }, response => {
        stage = 'body';
        statusCode = response.statusCode;
        if (response.statusCode !== 200) {
          const error = httpError(response.statusCode, '外部预报', 'FORECAST_HTTP_ERROR');
          finish(error);
          response.resume();
          request.destroy();
          return;
        }
        const chunks = [];
        response.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > MAX_BYTES) {
            finish(new Error('外部预报响应过大'));
            request.destroy();
          } else chunks.push(chunk);
        });
        response.on('error', error => finish(error));
        response.on('aborted', () => finish(new Error('外部预报响应中断')));
        response.on('end', () => {
          if (settled) return;
          try {
            stage = 'decode';
            let body = Buffer.concat(chunks);
            const encoding = String(response.headers['content-encoding'] || '').toLowerCase();
            const options = { maxOutputLength: MAX_BYTES };
            if (encoding === 'gzip') body = zlib.gunzipSync(body, options);
            else if (encoding === 'deflate') body = zlib.inflateSync(body, options);
            else if (encoding === 'br') body = zlib.brotliDecompressSync(body, options);
            finish(null, JSON.parse(body.toString('utf8')));
          } catch (error) { finish(error); }
        });
      });
      request.on('socket', socket => {
        if (!socket.connecting) { stage = 'headers'; return; }
        socket.once('lookup', error => { if (!error) stage = 'connect'; });
        socket.once('connect', () => { stage = new URL(url).protocol === 'https:' ? 'tls' : 'headers'; });
        socket.once('secureConnect', () => { stage = 'headers'; });
      });
      request.on('error', error => finish(error));
    } catch (error) { finish(error); }
  });
}

function usableEvent(event, mode) {
  if (!event || typeof event !== 'object') return false;
  if (['EXPIRED', 'NO_SUNRISE', 'NO_SUNSET'].includes(event.status)) return true;
  return ['OK', 'PARTIAL'].includes(event.status)
    && validScore(mode === 'algorithm' ? event.score : event.cloud_glow_score)
    && Number.isInteger(event.glowLevel) && event.glowLevel >= 0 && event.glowLevel <= 4
    && typeof event.glowDesc === 'string' && event.glowDesc.trim().length > 0;
}

function normalizeEvent(event, mode) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  // Preserve remote grades and lifecycle status; do not re-score cached results.
  const normalized = { ...event, forecastSource: 'external',
    quality_flags: Array.isArray(event.quality_flags) ? event.quality_flags : [] };
  if (mode === 'professional') Object.assign(normalized, {
    cloud_glow_score: event.score,
    clear_sky_score: validScore(event.blueSkyScore) ? event.blueSkyScore : null,
    event_time_utc: event.eventTime
  });
  return normalized;
}

async function fetchForecast(payload, { fetchJson = requestJson, timeoutMs = TIMEOUT_MS } = {}) {
  const url = new URL(FORECAST_URL);
  for (const key of ['lat', 'lon', 'days']) url.searchParams.set(key, String(payload[key]));
  url.searchParams.set('source', 'both');
  const response = await fetchJson(url.toString(), { timeoutMs, headers: authHeaders() });
  if (!response || response.timezone !== 'Asia/Shanghai' || !Array.isArray(response.forecasts)) {
    throw new Error('外部预报数据格式无效');
  }
  const dates = Array.from({ length: payload.days }, (_, i) => addDate(payload.date, i));
  const byDate = new Map();
  for (const day of response.forecasts) {
    if (!dates.includes(day.date)) continue;
    if (byDate.has(day.date)) throw new Error('外部预报日期重复');
    byDate.set(day.date, day);
  }
  return Object.fromEntries([['algorithm', 'gfs'], ['professional', 'ifs']].map(([mode, source]) => {
    const forecasts = dates.map(date => {
      const predictions = Object.fromEntries(SCENES.map(scene => [scene,
        normalizeEvent(byDate.get(date)?.sources?.[source]?.[scene], mode)]).filter(([, value]) => value));
      return mode === 'algorithm' ? { date, predictions } : { date, ...predictions };
    });
    return [mode, { startDate: payload.date, start_date: payload.date, days: payload.days, forecasts,
      source: { provider: 'mysunset', model: source, generated_at: response.generated_at } }];
  }));
}

function scenesFor(day, mode) {
  return mode === 'algorithm' ? day?.predictions : day;
}

function completeCoverage(data, mode) {
  return !!data && data.forecasts.every(day => SCENES.every(scene => usableEvent(scenesFor(day, mode)?.[scene], mode)));
}

function mergeResult(external, fallback, mode) {
  if (!external) return fallback;
  const localByDate = new Map((fallback?.data?.forecasts || []).map(day => [day.date, day]));
  const forecasts = external.forecasts.map(day => {
    const externalScenes = scenesFor(day, mode);
    const localScenes = scenesFor(localByDate.get(day.date), mode);
    const predictions = Object.fromEntries(SCENES.map(scene => [scene,
      usableEvent(externalScenes?.[scene], mode) ? externalScenes[scene] : localScenes?.[scene] || externalScenes?.[scene]
    ]).filter(([, value]) => value));
    return mode === 'algorithm' ? { date: day.date, predictions } : { date: day.date, ...predictions };
  });
  const hasExternal = external.forecasts.some(day => SCENES.some(scene => usableEvent(scenesFor(day, mode)?.[scene], mode)));
  if (!hasExternal) return fallback;
  return { success: true, data: { ...(fallback?.success ? fallback.data : external), forecasts,
    ...(mode === 'algorithm' ? { predictions: forecasts[0].predictions } : {}) } };
}

module.exports = { fetchForecast, completeCoverage, mergeResult, validScore, requestJson, configuredTimeoutMs, FORECAST_URL, TIMEOUT_MS };
