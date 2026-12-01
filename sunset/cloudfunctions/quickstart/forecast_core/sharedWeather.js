const https = require('https');
const zlib = require('zlib');
const { beijingDate, addDate, midnight, validDate } = require('./intelligent/time');
const { setAirDateRange, providerError } = require('./openMeteo');

function timeoutError() {
  return Object.assign(new Error('天气请求超时'), { code: 'PREDICTION_TIMEOUT', retryable: true });
}

// Douyin Cloud currently offers Node.js 14, where AbortController may not be global.
function createAbortController() {
  if (typeof globalThis.AbortController === 'function') return new globalThis.AbortController();
  const listeners = new Set();
  const signal = {
    aborted: false,
    addEventListener(type, listener) { if (type === 'abort') listeners.add(listener); },
    removeEventListener(type, listener) { if (type === 'abort') listeners.delete(listener); }
  };
  return {
    signal,
    abort() {
      if (signal.aborted) return;
      signal.aborted = true;
      const callbacks = Array.from(listeners);
      listeners.clear();
      callbacks.forEach(callback => callback());
    }
  };
}

// An absolute timer includes DNS, TLS and the entire body, unlike socket inactivity timeout.
function requestJson(url, { signal, deadline, attemptMs = 8000, httpsGet = https.get } = {}) {
  return new Promise((resolve, reject) => {
    const remaining = Math.min(attemptMs, deadline - Date.now());
    if (signal?.aborted || remaining <= 0) return reject(timeoutError());
    let request;
    let response;
    let timer;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) { response?.destroy(); request?.destroy(); reject(error); }
      else resolve(value);
    };
    const abort = () => finish(timeoutError());
    timer = setTimeout(abort, remaining);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      request = httpsGet(url, { headers: { Accept: 'application/json', 'Accept-Encoding': 'gzip' } }, incoming => {
        response = incoming;
        const chunks = [];
        let bytes = 0;
        incoming.on('error', error => finish(Object.assign(error, { retryable: true })));
        incoming.on('aborted', () => finish(Object.assign(new Error('天气响应中断'), { retryable: true })));
        incoming.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > 8 * 1024 * 1024) finish(new Error('天气响应过大'));
          else chunks.push(chunk);
        });
        incoming.on('end', () => {
          if (settled) return;
          try {
            let body = Buffer.concat(chunks);
            if (String(incoming.headers['content-encoding']).includes('gzip')) {
              body = zlib.gunzipSync(body, { maxOutputLength: 16 * 1024 * 1024 });
            }
            let data;
            try { data = JSON.parse(body.toString('utf8')); }
            catch (error) {
              if (incoming.statusCode !== 200) throw providerError(incoming.statusCode, null, url);
              throw error;
            }
            if (incoming.statusCode !== 200 || data.error) throw providerError(incoming.statusCode, data, url);
            finish(null, data);
          } catch (error) { finish(error); }
        });
      });
      request.on('error', error => finish(Object.assign(error, { retryable: true })));
    } catch (error) { finish(error); }
  });
}

function sortedKey(url) {
  const copy = new URL(url);
  copy.searchParams.sort();
  return copy.toString();
}

function airPlan(input, now) {
  const url = new URL(input);
  const p = url.searchParams;
  // Only combine these identical native AOD requests. Forecast models, grid
  // selection, fields, units, credentials and all other parameters stay in the key.
  if (url.pathname !== '/v1/air-quality' || p.get('hourly') !== 'aerosol_optical_depth'
    || p.get('timezone') !== 'Asia/Shanghai' || p.get('timeformat') !== 'unixtime') return null;
  const lat = Number(p.get('latitude')), lon = Number(p.get('longitude'));
  // This rectangle is wholly outside CAMS Europe. Here auto and cams_global
  // select the same global product; elsewhere preserve the original domain.
  if (lat >= 18 && lat <= 54 && lon >= 73 && lon <= 136
    && ['auto', 'cams_global'].includes(p.get('domains') || 'auto')) p.set('domains', 'cams_global');
  let start = p.get('start_date'), end = p.get('end_date');
  if (!start && !end && !p.has('past_days') && !p.has('forecast_hours') && !p.has('past_hours')) {
    const days = Number(p.get('forecast_days') || 5);
    if (!Number.isInteger(days) || days < 1 || days > 7) return null;
    start = beijingDate(now);
    end = addDate(start, days - 1);
  }
  if (!validDate(start) || !validDate(end) || end < start) return null;
  for (const name of ['start_date', 'end_date', 'forecast_days']) p.delete(name);
  return { key: sortedKey(url), url, start, end };
}

function project(raw, plan) {
  // Each adapter owns its copy and continues to validate units, interpolate and
  // choose windows itself. Never expose the cached object for mutation.
  const copy = JSON.parse(JSON.stringify(raw));
  if (!plan) return copy;
  const crop = data => {
    const hourly = data?.hourly;
    const times = hourly?.time;
    if (data?.hourly_units?.time !== 'unixtime' || !Array.isArray(times)
      || times.some(t => !Number.isInteger(t))) return data;
    const start = midnight(plan.start) / 1000, end = midnight(addDate(plan.end, 1)) / 1000;
    const indices = times.flatMap((time, i) => time >= start && time < end ? [i] : []);
    for (const [field, values] of Object.entries(hourly)) {
      // Preserve malformed lengths for the adapter's existing quality checks.
      if (Array.isArray(values) && values.length === times.length) hourly[field] = indices.map(i => values[i]);
    }
    return data;
  };
  return Array.isArray(copy) ? copy.map(crop) : crop(copy);
}

function createSharedWeather({ now = Date.now(), deadline = now + 18000, transport = requestJson } = {}) {
  const controller = createAbortController();
  const pendingAir = new Map();
  const cache = new Map();
  const stats = { requests: 0, shared: 0, retries: 0, failures: 0, timeouts: 0 };
  let flushScheduled = false;
  let closed = false;
  async function load(url) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (controller.signal.aborted || Date.now() >= deadline) throw timeoutError();
      stats.requests++;
      try { return await transport(url, { signal: controller.signal, deadline }); }
      catch (error) {
        if (attempt === 0 && error.retryable && !controller.signal.aborted && deadline - Date.now() >= 1000) {
          stats.retries++;
          continue;
        }
        stats.failures++;
        if (error.code === 'PREDICTION_TIMEOUT') stats.timeouts++;
        throw error;
      }
    }
  }
  function flushAir() {
    flushScheduled = false;
    for (const [key, group] of pendingAir) {
      pendingAir.delete(key);
      const start = group.reduce((value, item) => item.plan.start < value ? item.plan.start : value, group[0].plan.start);
      const end = group.reduce((value, item) => item.plan.end > value ? item.plan.end : value, group[0].plan.end);
      const url = new URL(group[0].plan.url);
      setAirDateRange(url, start, end, now);
      const cacheKey = sortedKey(url);
      let promise = cache.get(cacheKey);
      if (!promise) { promise = load(url.toString()); cache.set(cacheKey, promise); }
      else stats.shared++;
      stats.shared += group.length - 1;
      for (const item of group) promise.then(raw => item.resolve(project(raw, item.plan)), item.reject).catch(item.reject);
    }
  }
  function getJson(input) {
    if (closed) return Promise.reject(timeoutError());
    const plan = airPlan(input, now);
    if (plan) {
      const promise = new Promise((resolve, reject) => {
        const group = pendingAir.get(plan.key) || [];
        group.push({ plan, resolve, reject });
        pendingAir.set(plan.key, group);
      });
      // Both algorithms synchronously enqueue their own requests before I/O starts.
      if (!flushScheduled) { flushScheduled = true; queueMicrotask(flushAir); }
      return promise;
    }
    const key = sortedKey(input);
    if (!cache.has(key)) cache.set(key, load(String(input)));
    else stats.shared++;
    return cache.get(key).then(raw => project(raw));
  }
  return {
    getJson,
    stats,
    close() { closed = true; controller.abort(); }
  };
}

module.exports = { createSharedWeather, requestJson, timeoutError };
