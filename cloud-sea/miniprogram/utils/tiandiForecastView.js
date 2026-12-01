'use strict'

const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null
const score = value => { const n = number(value); return n != null && n >= 0 && n <= 100 ? Math.round(n) : null }
const timeLabel = value => typeof value === 'string' && value.length >= 16 ? value.slice(11, 16) : ''
const display = (value, suffix, digits = 1) => {
  const n = number(value)
  return n == null ? '--' : `${Number(n.toFixed(digits))}${suffix}`
}

const FORECAST_DAYS = 3
const DAY_MS = 24 * 60 * 60 * 1000
const beijingTime = timestamp => new Date(timestamp + 8 * 60 * 60 * 1000).toISOString()

function getForecastWindow(now = Date.now()) {
  const currentHour = beijingTime(now).slice(0, 13) + ':00'
  return { currentHour, today: currentHour.slice(0, 10), endDate: beijingTime(now + FORECAST_DAYS * DAY_MS).slice(0, 10) }
}

function refreshTodayForecast(view, now = Date.now()) {
  const today = beijingTime(now).slice(0, 10)
  const days = view.days.map(day => ({ ...day, dateLabel: day.date === today ? '今天' : `${Number(day.date.slice(5, 7))}月${Number(day.date.slice(8, 10))}日` }))
  const headline = days.find(day => day.date === today) || {
    date: today, dateLabel: '今天', sunrise: '', peakTime: '', peak: null, peakDateTime: ''
  }
  return { ...view, days, headline }
}

function buildTiandiForecastView(result, now = Date.now()) {
  const { today, currentHour, endDate } = getForecastWindow(now)
  const days = result.forecast.days.filter(day => day.date >= today && day.date < endDate).map(day => ({
    date: day.date,
    dateLabel: day.date === today ? '今天' : `${Number(day.date.slice(5, 7))}月${Number(day.date.slice(8, 10))}日`,
    sunrise: timeLabel(day.sunrise_time),
    peakTime: timeLabel(day.sunrise_window_peak?.time),
    peak: score(day.sunrise_window_peak?.cloudsea_probability),
    peakDateTime: day.sunrise_window_peak?.time || ''
  }))
  const hours = result.forecast.hours.filter(hour => typeof hour.time === 'string' && hour.time >= currentHour && hour.time.slice(0, 10) < endDate).slice(0, 72).map(hour => {
    const weather = hour.weather || {}
    return {
      time: hour.time, date: hour.time.slice(0, 10), hour: hour.time.slice(11, 16),
      dateLabel: `${Number(hour.time.slice(5, 7))}月${Number(hour.time.slice(8, 10))}日`,
      cloudsea: score(hour.cloudsea?.probability), sunrise: score(hour.sunrise?.probability),
      lowCloud: hour.cloud_layers || null,
      temperature: display(weather.temperature_c, '℃'), precipitation: display(weather.precipitation_mm, 'mm'),
      wind: display(weather.wind_speed_ms, 'm/s'), visibility: number(weather.visibility_m) == null ? '--' : display(weather.visibility_m / 1000, 'km')
    }
  })
  return refreshTodayForecast({
    source: result.source.toUpperCase(), stale: result.status === 'stale',
    updatedAt: String(result.updated_at || '').replace('T', ' ').slice(0, 16), days, hours,
    layerTimes: hours.map(hour => hour.time), layerLabels: hours.map(hour => `${hour.dateLabel} ${hour.hour}`)
  }, now)
}

function buildForecastTrend(rows, now = Date.now()) {
  const { currentHour, today, endDate } = getForecastWindow(now)
  const firstHour = Number(currentHour.slice(11, 13))
  const upcoming = rows.filter(row => row.dataDate >= today && row.dataDate < endDate &&
    (row.dataDate !== today || Number(row.hour) >= firstHour))
    .sort((a, b) => a.dataDate.localeCompare(b.dataDate) || a.hour - b.hour)
  const trendData = upcoming.map((row, index) => {
    const month = Number(row.dataDate.slice(5, 7))
    const day = Number(row.dataDate.slice(8, 10))
    return {
      dataDate: row.dataDate, hour: Number(row.hour), hourLabel: String(row.hour).padStart(2, '0') + ':00',
      dateLabel: month + '月' + day + '日', shortDateLabel: month + '/' + day,
      showDateLabel: !index || row.dataDate !== upcoming[index - 1].dataDate, probability: score(row.probability)
    }
  })
  const best = trendData.reduce((peak, row) =>
    row.probability != null && (!peak || row.probability > peak.probability) ? row : peak, null)
  return {
    trendData, chartWidth: Math.max(600, 88 + (trendData.length - 1) * 54),
    summary: best && { currentProbability: trendData[0].probability, bestProbability: best.probability,
      bestHour: best.shortDateLabel + ' ' + best.hourLabel }
  }
}

function buildTiandiLayerView(result) {
  const labels = { visible: '周边存在可见低云', no_visible_low_cloud: '周边暂无可见低云', no_visibility: '能见度不足，暂不可判断', uncertain: '云层资料不足，结果待确认' }
  return {
    time: result.time.replace('T', ' '), status: labels[result.observable.status] || '云层资料待确认',
    elevation: display(result.elevation_m, 'm', 0), visibility: number(result.visibility_m) == null ? '--' : display(result.visibility_m / 1000, 'km'),
    samples: result.observable.samples.map((sample, index) => ({
      id: index, status: sample.status === 'visible' ? '可见' : '待确认',
      azimuth: display(sample.azimuth_deg, '°', 0), distance: display(sample.distance_km, 'km'),
      cloud: display(sample.low_cloud_percent, '%', 0), base: display(sample.cloud_base_m, 'm', 0), top: display(sample.cloud_top_m, 'm', 0)
    }))
  }
}

module.exports = { buildTiandiForecastView, buildTiandiLayerView, refreshTodayForecast, buildForecastTrend }
