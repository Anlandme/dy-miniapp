const blueLabels = ['无蓝天', '天空黯淡', '天空微黯', '普通天空', '普通蓝天', '高级蓝天', '顶级蓝天'];
function blueDescription(score) {
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) return '—';
  return blueLabels[score >= 90 ? 6 : score >= 75 ? 5 : score >= 60 ? 4 : score >= 45 ? 3 : score >= 30 ? 2 : score >= 15 ? 1 : 0];
}
function eventView(event, mode, now) {
  if (!event) return { level: null, desc: '—', ended: false };
  let ended = event.status === 'EXPIRED';
  if (event.forecastSource !== 'external') {
    if (mode === 'algorithm') {
      const end = Date.parse(event.geometryWindow && event.geometryWindow.end);
      ended = ended || (event.quality_flags || []).includes('WINDOW_SHORTER_THAN_MIN_DURATION') || (Number.isFinite(end) && now > end - 15 * 60000);
    } else {
      const time = Date.parse(event.event_time_utc);
      ended = ended || (Number.isFinite(time) && now >= time + 30 * 60000);
    }
  }
  const labels = { NO_SUNRISE: '无日出', NO_SUNSET: '无日落', INSUFFICIENT_WINDOW: '天气不足' };
  return { level: ended ? null : event.glowLevel == null ? null : event.glowLevel,
    desc: ended ? '已结束' : event.glowDesc || labels[event.status] || '数据不足', ended };
}
function formatForecast(data, now = Date.now()) {
  const rows = {};
  const ensure = (date, scene) => {
    const id = `${date}-${scene}`;
    if (!rows[id]) {
      const parts = date.split('-');
      rows[id] = { id, dateLabel: `${Number(parts[1])}.${Number(parts[2])} ${scene === 'sunrise' ? '朝霞' : '晚霞'}`,
        algorithmLevel: null, algorithmDesc: '—', professionalLevel: null, professionalDesc: '—', blueDesc: '—', aodText: '—' };
    }
    return rows[id];
  };
  ((data.algorithm || {}).forecasts || []).forEach(day => ['sunrise', 'sunset'].forEach(scene => {
    const event = (day.predictions || {})[scene];
    if (!event) return;
    const row = ensure(day.date, scene), view = eventView(event, 'algorithm', now);
    row.algorithmLevel = view.level; row.algorithmDesc = view.desc;
  }));
  ((data.professional || {}).forecasts || []).forEach(day => ['sunrise', 'sunset'].forEach(scene => {
    const event = day[scene];
    if (!event) return;
    const row = ensure(day.date, scene), view = eventView(event, 'professional', now);
    row.professionalLevel = view.level; row.professionalDesc = view.desc;
    if (!view.ended) {
      row.blueDesc = blueDescription(event.clear_sky_score);
      if (typeof event.aod550 === 'number' && Number.isFinite(event.aod550) && event.aod550 >= 0) row.aodText = event.aod550.toFixed(3);
    }
  }));
  return Object.keys(rows).sort().map(key => rows[key]);
}
module.exports = { formatForecast, blueDescription, eventView };
