const { fromProfessionalPrediction } = require('../glowLevel');
const VERSION = 'professional_v1.1.0';
const LOW_CLOUD_RULES = Object.freeze({weight: .35, height_min_km: .5, height_max_km: 3});
const DAY_MS = 86400000;
const STEP_MS = 5 * 60000;
const DEG = Math.PI / 180;
const EARTH_RADIUS_KM = 6371;
const EVENT_ALTITUDE = -0.833;
const EVENT_HALF_SPAN_MS = 12 * 3600000;
const INSTANT_FIELDS = [
  'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'cloud_cover',
  'visibility', 'aerosol_optical_depth'
];
const PRECIPITATION_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67,
  71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 97, 99]);
const FOG_CODES = new Set([45, 48]);
const HOUR_MS = 3600000;
const clamp01 = value => Math.max(0, Math.min(1, value));
const ramp = (value, start, end) => clamp01((value - start) / (end - start));

function inputError(message) {
  const error = new Error(message);
  error.code = 'INVALID_INPUT';
  return error;
}

function checkNumber(value, name, min, max = Infinity) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw inputError(`${name} 必须是 ${min}～${max === Infinity ? '正无穷' : max} 的有限数值`);
  }
  return value;
}

function localDate(timestamp, formatter) {
  const parts = Object.fromEntries(formatter.formatToParts(new Date(timestamp)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function dateFormatter(timezone) {
  if (typeof timezone !== 'string' || !timezone) throw inputError('无效的时区');
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit'
    });
  } catch (_) {
    throw inputError('无效的时区');
  }
}

// NOAA low-precision solar equations. The result is the geometric angle; the
// -0.833 degree correction is applied only when finding sunrise/sunset events.
function solarAltitude(lat, lon, timestamp) {
  const jd = timestamp / DAY_MS + 2440587.5;
  const t = (jd - 2451545) / 36525;
  const meanLongitude = (280.46646 + t * (36000.76983 + 0.0003032 * t)) % 360;
  const meanAnomaly = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const equationOfCenter = Math.sin(meanAnomaly * DEG) * (1.914602 - t * (0.004817 + 0.000014 * t))
    + Math.sin(2 * meanAnomaly * DEG) * (0.019993 - 0.000101 * t)
    + Math.sin(3 * meanAnomaly * DEG) * 0.000289;
  const trueLongitude = meanLongitude + equationOfCenter;
  const omega = 125.04 - 1934.136 * t;
  const apparentLongitude = trueLongitude - 0.00569 - 0.00478 * Math.sin(omega * DEG);
  const obliquity0 = 23 + (26 + ((21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60)) / 60;
  const obliquity = obliquity0 + 0.00256 * Math.cos(omega * DEG);
  const declination = Math.asin(Math.sin(obliquity * DEG) * Math.sin(apparentLongitude * DEG));
  const y = Math.tan(obliquity * DEG / 2) ** 2;
  const eqTime = 4 / DEG * (
    y * Math.sin(2 * meanLongitude * DEG)
    - 2 * eccentricity * Math.sin(meanAnomaly * DEG)
    + 4 * eccentricity * y * Math.sin(meanAnomaly * DEG) * Math.cos(2 * meanLongitude * DEG)
    - 0.5 * y * y * Math.sin(4 * meanLongitude * DEG)
    - 1.25 * eccentricity * eccentricity * Math.sin(2 * meanAnomaly * DEG)
  );
  const utcMinutes = ((timestamp % DAY_MS) + DAY_MS) % DAY_MS / 60000;
  const hourAngle = ((utcMinutes + eqTime + 4 * lon) % 1440 + 1440) % 1440 / 4 - 180;
  const cosine = Math.sin(lat * DEG) * Math.sin(declination)
    + Math.cos(lat * DEG) * Math.cos(declination) * Math.cos(hourAngle * DEG);
  return Math.asin(Math.max(-1, Math.min(1, cosine))) / DEG;
}

function cloudHorizonDip(heightKm) {
  return Math.acos(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + heightKm)) / DEG;
}

function validateRows(rows) {
  if (!Array.isArray(rows) || rows.length < 2) throw inputError('逐小时天气至少需要两个有效时间点');
  let lastTime = -Infinity;
  return rows.map(row => {
    const time = row && row.time;
    if (typeof time !== 'number' || !Number.isInteger(time)
      || !Number.isFinite(new Date(time).getTime()) || time <= lastTime) {
      throw inputError('天气有效时间必须是严格递增的 UTC 毫秒时间戳');
    }
    lastTime = time;
    const checked = { time };
    for (const field of INSTANT_FIELDS) {
      const max = field.startsWith('cloud_cover') ? 100 : Infinity;
      checked[field] = checkNumber(row[field], field, 0, max);
    }
    checked.precipitation = checkNumber(row.precipitation, 'precipitation', 0);
    checked.snowfall = checkNumber(row.snowfall, 'snowfall', 0);
    checked.weather_code = checkNumber(row.weather_code, 'weather_code', 0, 99);
    if (checked.weather_code !== null && !Number.isInteger(checked.weather_code)) {
      throw inputError('weather_code 必须是整数');
    }
    checked.precipitation_interval_hours = checkNumber(row.precipitation_interval_hours,
      'precipitation_interval_hours', 0);
    if (checked.precipitation_interval_hours !== 1) {
      throw inputError('逐小时累计降水和降雪的覆盖时段必须明确为 1 小时');
    }
    return checked;
  });
}

function weatherAt(rows, time) {
  let lo = 0;
  let hi = rows.length - 1;
  if (time < rows[lo].time || time > rows[hi].time) return null;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (rows[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  const right = rows[lo];
  const left = right.time === time ? right : rows[lo - 1];
  // Native hourly points must be adjacent; a missing hour breaks coverage.
  if (!left || right.time - left.time > HOUR_MS) return null;
  const ratio = right.time === left.time ? 0 : (time - left.time) / (right.time - left.time);
  const result = {};
  for (const field of INSTANT_FIELDS) {
    result[field] = left[field] === null || right[field] === null
      ? null : left[field] + (right[field] - left[field]) * ratio;
  }
  // An hourly sum at T covers (T - 1 hour, T]. Never interpolate it.
  const interval = right.time === time ? right : right.time - HOUR_MS < time ? right : null;
  if (!interval) return null;
  result.precipitation = interval.precipitation;
  result.snowfall = interval.snowfall;
  // WMO code is categorical and instant: choose the nearest effective hour.
  result.weather_code = time - left.time <= right.time - time ? left.weather_code : right.weather_code;
  return result;
}

function scoreAt(alpha, weather) {
  const flags = [];
  const precipitation = weather.precipitation;
  const snowfall = weather.snowfall;
  const code = weather.weather_code;
  const codePrecipitating = PRECIPITATION_CODES.has(code);
  const fogCode = FOG_CODES.has(code);
  const overcastCode = code === 3;
  const snowing = snowfall != null && snowfall > 0;
  const measuredPrecipitating = precipitation != null && precipitation >= 0.1;
  const precipitating = measuredPrecipitating || snowing || codePrecipitating;
  if (precipitation != null && precipitation > 0 && precipitation < 0.1
    && !snowing && !codePrecipitating) flags.push('TRACE_PRECIP_UNCERTAIN');
  if (precipitation == null) flags.push('MISSING_PRECIP');
  if (precipitation == null && code != null && !codePrecipitating && !snowing) {
    flags.push('PRECIP_FROM_CODE');
  }
  if (precipitation != null && ((snowing && !measuredPrecipitating)
    || (code != null && codePrecipitating && precipitation === 0)
    || (code != null && !codePrecipitating && measuredPrecipitating))) {
    flags.push('PRECIP_CONFLICT');
  }
  if (weather.aerosol_optical_depth == null) flags.push('MISSING_AOD');
  if (weather.visibility == null) flags.push('MISSING_VISIBILITY');
  if (weather.visibility == null && code != null && !fogCode) flags.push('VIS_FROM_CODE');
  if (fogCode && weather.visibility != null && weather.visibility >= 5) flags.push('FOG_CONFLICT');
  const middleLit = alpha > -cloudHorizonDip(5) ? 1 : 0;
  const highLit = alpha > -cloudHorizonDip(10) ? 1 : 0;
  const missingIlluminatedCloud = weather.cloud_cover_mid == null || weather.cloud_cover_high == null;
  const missingLowCloud = weather.cloud_cover_low == null;
  if (missingIlluminatedCloud) flags.push('MISSING_ILLUMINATED_CLOUD');
  if (missingLowCloud) flags.push('MISSING_LOW_CLOUD');
  const missingTotal = weather.cloud_cover == null;
  if (missingTotal) flags.push('MISSING_TOTAL_CLOUD');
  const q = missingIlluminatedCloud ? null : 1 - (1 - weather.cloud_cover_mid / 100 * middleLit)
    * (1 - weather.cloud_cover_high / 100 * highLit);
  // Low clouds are a separate candidate; their own coverage is not an
  // obscuration penalty on that same candidate. No cloud thickness is known.
  const shadowHeight = alpha >= 0 ? 0 : EARTH_RADIUS_KM * (1 / Math.cos(alpha * DEG) - 1);
  const lowLit = clamp01((LOW_CLOUD_RULES.height_max_km - shadowHeight)
    / (LOW_CLOUD_RULES.height_max_km - LOW_CLOUD_RULES.height_min_km));
  const lowQ = missingLowCloud ? null : LOW_CLOUD_RULES.weight * weather.cloud_cover_low / 100 * lowLit;
  let candidateBranch = 'middle_high';
  let selectedQ = q;
  let fireBase = q === null ? null : 100 * Math.max(q, lowQ || 0);
  const total = missingTotal ? null : weather.cloud_cover / 100;
  const clearBase = total === null ? null : 100 * (1 - total);
  if (overcastCode && total !== null && total < 0.85) flags.push('CLOUD_CONFLICT');
  const overcast = overcastCode || total !== null && total >= 0.95 ? 20 : 0;
  const vetoReasons = [];
  if (precipitating) vetoReasons.push('PRECIPITATING');
  if (weather.cloud_cover_low != null && weather.cloud_cover_low >= 90) vetoReasons.push('LOW_CLOUD');
  if (weather.cloud_cover_mid != null && weather.cloud_cover_mid >= 90
    && total !== null && total >= 0.90) vetoReasons.push('MID_OVERCAST');
  if (fogCode || weather.visibility != null && weather.visibility < 1) vetoReasons.push('FOG');

  let deductions = null;
  const fireSuppressors = [];
  const clearSuppressors = [];
  let fire;
  let clear;
  if (vetoReasons.length) {
    fire = 0;
    clear = 0;
    fireSuppressors.push(...vetoReasons);
    clearSuppressors.push(...vetoReasons);
  } else {
    const incompleteVetoCheck = precipitation == null && code == null
      || weather.visibility == null && code == null
      || missingTotal && code == null;
    if (incompleteVetoCheck) flags.push('INCOMPLETE_VETO_CHECK');
    const low = missingLowCloud ? null : Math.round(30 * weather.cloud_cover_low / 100);
    const mid = weather.cloud_cover_mid == null ? null : missingTotal ? code == null ? null : 0
      : Math.round(25 * ramp(weather.cloud_cover_mid / 100, 0.65, 0.90)
        * ramp(total, 0.75, 0.95));
    const trace = precipitation == null ? code == null ? null : 0
      : precipitation > 0 && precipitation < 0.1 ? 10 : 0;
    const visibility = weather.visibility == null ? code == null ? null : 0
      : Math.round(25 * (1 - Math.min(1, weather.visibility / 10)));
    const aod = weather.aerosol_optical_depth == null ? 0
      : Math.min(30, Math.round(30 * weather.aerosol_optical_depth));
    const cloudGlowConstraint = low === null || mid === null || trace === null || visibility === null
      ? null : Math.max(low, mid, trace, visibility, aod);
    const clearSkyConstraint = trace === null || visibility === null
      ? null : Math.max(trace, visibility, aod);
    // Keep the original strongest constraint, then subtract the overcast
    // penalty once, even when both the code and total cover indicate overcast.
    const cloudGlowDeduction = cloudGlowConstraint === null ? null : cloudGlowConstraint + overcast;
    const clearSkyDeduction = clearSkyConstraint === null ? null : clearSkyConstraint + overcast;
    const upperFire = incompleteVetoCheck || q === null || cloudGlowDeduction === null
      ? null : Math.max(0, Math.round(100 * q) - cloudGlowDeduction);
    const lowConstraint = [trace,visibility].some(v=>v===null) ? null : Math.max(trace,visibility,aod) + overcast;
    const lowFire = incompleteVetoCheck || q === null || lowQ === null || lowConstraint === null
      ? null : Math.max(0, Math.round(100 * lowQ) - lowConstraint);
    // Missing evidence cannot be repaired by choosing another cloud branch.
    fire = upperFire === null ? null : lowFire !== null && lowFire > upperFire ? lowFire : upperFire;
    if (fire !== null && lowFire !== null && lowFire > upperFire) candidateBranch = 'low';
    selectedQ = candidateBranch === 'low' ? lowQ : q;
    fireBase = selectedQ === null ? null : 100 * selectedQ;
    deductions = { low_cloud: candidateBranch === 'low' ? 0 : low, upper_low_cloud: low,
      mid_overcast: candidateBranch === 'low' ? 0 : mid, trace_precip: trace,
      visibility, aod, overcast, cloud_glow: candidateBranch === 'low' ? lowConstraint : cloudGlowDeduction,
      clear_sky: clearSkyDeduction };
    clear = incompleteVetoCheck || clearBase === null || clearSkyDeduction === null
      ? null : Math.max(0, Math.round(clearBase) - clearSkyDeduction);
    const fireReasons = [['LOW_CLOUD', low], ['MID_OVERCAST', mid],
      ['TRACE_PRECIP', trace], ['LOW_VISIBILITY', visibility], ['AOD', aod]];
    const clearReasons = [['TRACE_PRECIP', trace], ['LOW_VISIBILITY', visibility], ['AOD', aod]];
    const selectedConstraint = candidateBranch === 'low' ? lowConstraint - overcast : cloudGlowConstraint;
    if (fire !== null && deductions.cloud_glow > 0) fireSuppressors.push(...fireReasons
      .filter(([reason, value]) => (candidateBranch !== 'low' || !['LOW_CLOUD','MID_OVERCAST'].includes(reason))
        && value > 0 && value === selectedConstraint).map(([reason]) => reason));
    if (clear !== null && clearSkyDeduction > 0) clearSuppressors.push(...clearReasons
      .filter(([, value]) => value > 0 && value === clearSkyConstraint).map(([reason]) => reason));
    if (overcast > 0) {
      if (fire !== null) fireSuppressors.push('OVERCAST');
      if (clear !== null) clearSuppressors.push('OVERCAST');
    }
  }
  if (vetoReasons.length) { selectedQ = q === null ? null : Math.max(q,lowQ || 0); candidateBranch = lowQ > (q ?? Infinity) ? 'low' : 'middle_high'; }
  return {
    fire,
    clear,
    fireBase: fireBase === null ? null : Number(fireBase.toFixed(6)),
    clearBase: clearBase === null ? null : Number(clearBase.toFixed(6)),
    flags,
    vetoReasons,
    deductions,
    fireSuppressors,
    clearSuppressors,
    fireFactors: { I_m: middleLit, I_h: highLit, I_l: lowLit, Q: selectedQ,
      Q_middle_high: q, Q_low: lowQ, candidate_branch: candidateBranch,
      low_cloud_rules: LOW_CLOUD_RULES, lighting_method: 'assumed_local_cloud_heights' },
    clearFactors: { clear_fraction: total === null ? null : 1 - total }
  };
}

function timeWindow(time, timezone) {
  return {
    start: new Date(time - 30 * 60000).toISOString(),
    end: new Date(time + 30 * 60000).toISOString(),
    timezone,
    weather_resolution_minutes: 60
  };
}

function findEvents(samples, date, formatter) {
  const events = { sunrise: null, sunset: null };
  for (let index = 1; index < samples.length; index++) {
    const previous = samples[index - 1];
    const current = samples[index];
    const rising = current.alpha > previous.alpha;
    const crossed = rising
      ? previous.alpha < EVENT_ALTITUDE && current.alpha >= EVENT_ALTITUDE
      : previous.alpha > EVENT_ALTITUDE && current.alpha <= EVENT_ALTITUDE;
    if (!crossed) continue;
    const scene = rising ? 'sunrise' : 'sunset';
    if (events[scene]) continue;
    const fraction = (EVENT_ALTITUDE - previous.alpha) / (current.alpha - previous.alpha);
    const time = previous.time + fraction * (current.time - previous.time);
    if (localDate(time, formatter) === date) events[scene] = { time };
  }
  return events;
}

function unavailableEvent(status, eventTime = null) {
  return {
    status,
    algorithm_version: VERSION,
    ...fromProfessionalPrediction({ status }),
    event_time_utc: eventTime === null ? null : new Date(eventTime).toISOString(),
    base_cloud_glow_score: null,
    base_cloud_glow_window_utc: null,
    cloud_glow_score: null,
    cloud_glow_window_utc: null,
    base_clear_sky_score: null,
    base_clear_sky_window_utc: null,
    clear_sky_score: null,
    aod550: null,
    clear_sky_window_utc: null,
    cloud_glow_factors: null,
    clear_sky_factors: null,
    deductions: { cloud_glow: null, clear_sky: null },
    veto_reasons: [],
    cloud_glow_veto_reasons: [],
    clear_sky_veto_reasons: [],
    cloud_glow_suppressors: [],
    clear_sky_suppressors: [],
    suppressors: [],
    quality: 'unavailable',
    quality_flags: [status, 'POINT_ONLY']
  };
}

function predictEvent(scene, event, samples, weatherRows, timezone) {
  if (!event) return unavailableEvent(scene === 'sunrise' ? 'NO_SUNRISE' : 'NO_SUNSET');
  const candidates = { cloudGlow: [], clear: [], cloudGlowBase: [], clearBase: [] };
  const flags = new Set(['POINT_ONLY']);
  let missingWindow = false;
  for (let index = 1; index < samples.length - 1; index++) {
    const sample = samples[index];
    if (Math.abs(sample.time - event.time) > EVENT_HALF_SPAN_MS) continue;
    const rising = samples[index + 1].alpha > samples[index - 1].alpha;
    if ((scene === 'sunrise') !== rising) continue;
    const inGlow = sample.alpha >= -4 && sample.alpha <= 2;
    const inClear = sample.alpha >= -6 && sample.alpha <= 0;
    if (!inGlow && !inClear) continue;
    const weather = weatherAt(weatherRows, sample.time);
    if (!weather) {
      missingWindow = true;
      continue;
    }
    const scored = scoreAt(sample.alpha, weather);
    for (const flag of scored.flags) flags.add(flag);
    if (inGlow) {
      if (scored.fireBase !== null) candidates.cloudGlowBase.push({ time: sample.time,
        aod: weather.aerosol_optical_depth,
        base: scored.fireBase, factors: scored.fireFactors, deductions: scored.deductions,
        vetoReasons: scored.vetoReasons });
      if (scored.fire !== null) candidates.cloudGlow.push({ time: sample.time, score: scored.fire,
        aod: weather.aerosol_optical_depth,
        base: scored.fireBase, factors: scored.fireFactors, deductions: scored.deductions,
        vetoReasons: scored.vetoReasons, suppressors: scored.fireSuppressors });
    }
    if (inClear) {
      if (scored.clearBase !== null) candidates.clearBase.push({ time: sample.time,
        base: scored.clearBase, factors: scored.clearFactors, deductions: scored.deductions,
        vetoReasons: scored.vetoReasons });
      if (scored.clear !== null) candidates.clear.push({ time: sample.time, score: scored.clear,
        base: scored.clearBase, factors: scored.clearFactors, deductions: scored.deductions,
        vetoReasons: scored.vetoReasons, suppressors: scored.clearSuppressors });
    }
  }
  if (missingWindow || !candidates.cloudGlow.length && !candidates.clear.length && flags.size === 1) {
    return unavailableEvent('INSUFFICIENT_WINDOW', event.time);
  }
  const best = items => items.reduce((winner, item) => !winner || item.score > winner.score
    || item.score === winner.score && winner.vetoReasons.length > 0 && item.vetoReasons.length === 0
    ? item : winner, null);
  const bestBase = items => items.reduce((winner, item) => !winner || item.base > winner.base ? item : winner, null);
  const cloudGlow = best(candidates.cloudGlow);
  const clear = best(candidates.clear);
  const cloudGlowBase = cloudGlow || bestBase(candidates.cloudGlowBase);
  const clearBase = clear || bestBase(candidates.clearBase);
  return {
    status: 'OK',
    algorithm_version: VERSION,
    validation_status: 'heuristic_unvalidated',
    limitations: ['assumed_cloud_heights','cloud_optical_thickness_unknown','point_only'],
    event_time_utc: new Date(event.time).toISOString(),
    base_cloud_glow_score: cloudGlowBase ? cloudGlowBase.base : null,
    base_cloud_glow_window_utc: cloudGlowBase ? timeWindow(cloudGlowBase.time, timezone) : null,
    cloud_glow_score: cloudGlow ? cloudGlow.score : null,
    aod550: cloudGlowBase ? cloudGlowBase.aod ?? null : null,
    ...fromProfessionalPrediction({ cloud_glow_score: cloudGlow ? cloudGlow.score : null,
      status: 'OK', quality_flags: [...flags] }),
    cloud_glow_window_utc: cloudGlow ? timeWindow(cloudGlow.time, timezone) : null,
    base_clear_sky_score: clearBase ? clearBase.base : null,
    base_clear_sky_window_utc: clearBase ? timeWindow(clearBase.time, timezone) : null,
    clear_sky_score: clear ? clear.score : null,
    clear_sky_window_utc: clear ? timeWindow(clear.time, timezone) : null,
    cloud_glow_factors: cloudGlowBase ? cloudGlowBase.factors : null,
    clear_sky_factors: clearBase ? clearBase.factors : null,
    deductions: {
      cloud_glow: cloudGlowBase ? cloudGlowBase.deductions : null,
      clear_sky: clearBase ? clearBase.deductions : null
    },
    cloud_glow_veto_reasons: cloudGlow ? cloudGlow.vetoReasons : [],
    clear_sky_veto_reasons: clear ? clear.vetoReasons : [],
    veto_reasons: [...new Set([...(cloudGlow ? cloudGlow.vetoReasons : []),
      ...(clear ? clear.vetoReasons : [])])],
    cloud_glow_suppressors: cloudGlow ? cloudGlow.suppressors : [],
    clear_sky_suppressors: clear ? clear.suppressors : [],
    suppressors: [...new Set([...(cloudGlow ? cloudGlow.suppressors : []), ...(clear ? clear.suppressors : [])])],
    quality: [...flags].some(flag => flag !== 'POINT_ONLY') ? 'limited' : 'complete',
    quality_flags: [...flags]
  };
}

function predictDate({ lat, lon, date, timezone, rows }) {
  if (lat === null || lat === undefined || lon === null || lon === undefined) throw inputError('缺少经纬度');
  checkNumber(lat, '纬度', -90, 90);
  checkNumber(lon, '经度', -180, 180);
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))
    || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
    throw inputError('日期必须是 YYYY-MM-DD');
  }
  const formatter = dateFormatter(timezone);
  const weatherRows = validateRows(rows);
  const dayStart = Date.parse(`${date}T00:00:00Z`);
  const samples = [];
  // Scan beyond the local date so dawn/dusk windows can cross UTC/local midnight.
  for (let time = dayStart - 36 * 3600000; time <= dayStart + 60 * 3600000; time += STEP_MS) {
    samples.push({ time, alpha: solarAltitude(lat, lon, time) });
  }
  const events = findEvents(samples, date, formatter);
  return {
    date,
    sunrise: predictEvent('sunrise', events.sunrise, samples, weatherRows, timezone),
    sunset: predictEvent('sunset', events.sunset, samples, weatherRows, timezone)
  };
}

module.exports = { VERSION, LOW_CLOUD_RULES, predictDate, scoreAt, solarAltitude, cloudHorizonDip, validateRows, weatherAt,
  inputError, dateFormatter, localDate };
