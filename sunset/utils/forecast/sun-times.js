const { validDate } = require('./dates');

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

module.exports = { parseExternalSunTimes };
