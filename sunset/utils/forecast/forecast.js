const { addDate } = require('./dates');
const SCENES = ['sunrise', 'sunset'];
const validScore = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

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

function parseForecast(response, payload) {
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

module.exports = { parseForecast };
