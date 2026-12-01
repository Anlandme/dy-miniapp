const HOUR = 3600000;
const DAY = 24*HOUR;
const beijingDate = ms => new Date(ms+8*HOUR).toISOString().slice(0,10);
const addDate = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`)+days*DAY).toISOString().slice(0,10);
const midnight = date => Date.parse(`${date}T00:00:00+08:00`);
const iso = ms => ms == null ? null : new Date(ms).toISOString();
function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(`${date}T00:00:00Z`)) && addDate(date,0) === date;
}
// Unix API times are already UTC. utc_offset_seconds MUST NOT be added again.
function epochMilliseconds(seconds) {
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 10000000000) throw new Error('上游必须返回 UTC Unix 秒');
  return seconds*1000;
}
module.exports = { HOUR, DAY, beijingDate, addDate, midnight, iso, validDate, epochMilliseconds };
