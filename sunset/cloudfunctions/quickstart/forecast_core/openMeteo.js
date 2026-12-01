const { DAY, beijingDate, addDate } = require('./intelligent/time');

function validateGrid(data, point) {
  if (typeof data?.latitude !== 'number' || typeof data?.longitude !== 'number'
    || !Number.isFinite(data.latitude) || !Number.isFinite(data.longitude)
    || Math.abs(data.latitude) > 90 || Math.abs(data.longitude) > 180) throw new Error('无效的实际网格坐标');
  const deg = Math.PI / 180;
  const h = Math.sin((data.latitude - point.lat) * deg / 2) ** 2
    + Math.cos(data.latitude * deg) * Math.cos(point.lat * deg) * Math.sin((data.longitude - point.lon) * deg / 2) ** 2;
  if (2 * 6371 * Math.asin(Math.sqrt(Math.min(1, h))) > 100) throw new Error('网格偏离请求坐标超过100公里');
}

function setAirDateRange(url, start, end, now = Date.now()) {
  const p = url.searchParams;
  const today = beijingDate(now);
  for (const name of ['start_date', 'end_date', 'forecast_days']) p.delete(name);
  if (start >= today && end <= addDate(today, 6)) {
    // Explicit-date bounds are checked against UTC midnight + 7 days before
    // applying timezone (Open-Meteo ForecastapiController/getTimerange2).
    // At 00:00–08:00 Beijing, the seventh local date fails that check.
    // forecast_days uses the requested timezone's day boundary instead. Fetch
    // from today; each algorithm still assesses only its own event windows.
    p.set('forecast_days', String((Date.parse(end) - Date.parse(today)) / DAY + 1));
  } else {
    // Preserve explicitly requested historical/out-of-forecast ranges.
    p.set('start_date', start);
    p.set('end_date', end);
  }
  return url;
}

function providerError(status, data, input) {
  let reason = typeof data?.reason === 'string' ? data.reason : '';
  // Provider errors can echo query values. Keep the cause, never the API key.
  const key = new URL(input).searchParams.get('apikey');
  if (key) for (const value of [key, encodeURIComponent(key)]) reason = reason.split(value).join('[redacted]');
  reason = reason.replace(/apikey\s*[=:]\s*[^\s&"']+/gi, 'apikey=[redacted]').replace(/\s+/g, ' ').slice(0, 500);
  return Object.assign(new Error(`Open-Meteo HTTP ${status}${reason ? `: ${reason}` : ''}`), {
    statusCode: status, retryable: status >= 500 || status === 429
  });
}

module.exports = { setAirDateRange, providerError, validateGrid };
