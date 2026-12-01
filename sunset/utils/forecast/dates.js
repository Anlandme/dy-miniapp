const HOUR = 3600000;
const DAY = 24*HOUR;
const beijingDate = ms => new Date(ms+8*HOUR).toISOString().slice(0,10);
const addDate = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`)+days*DAY).toISOString().slice(0,10);
function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(`${date}T00:00:00Z`)) && addDate(date,0) === date;
}

module.exports = { beijingDate, addDate, validDate };
