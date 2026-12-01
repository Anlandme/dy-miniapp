'use strict';

const COLUMN_WIDTH_PX = 40;
const PLOT_HEIGHT_PX = 220;
const CHUNK_COLUMNS = 8;
const CLOUD_EDGE_PERCENT = 20;
const DEFAULT_LEVELS = [1000, 975, 950, 925, 900, 850, 700, 500, 400, 300, 250, 200];
const IFS_LEVELS = [1000, 925, 850, 700, 500, 400, 300, 250, 200];
// 按天气源定义的海拔区间和实际位势高度裁切，不以固定气压层代替高度。
const CLOUD_TYPES = [
  { key: 'low', label: '低云', min: -Infinity, max: 3000, color: '#418cca', rgb: [65, 140, 202], tint: '#edf5fc' },
  { key: 'mid', label: '中云', min: 3000, max: 8000, color: '#8870c9', rgb: [136, 112, 201], tint: '#f3effb' },
  { key: 'high', label: '高云', min: 8000, max: Infinity, color: '#c66d9b', rgb: [198, 109, 155], tint: '#fbedf4' }
];
const finite = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);

function formatAltitude(value) {
  return Math.abs(value) >= 1000 ? `${Number((value / 1000).toFixed(1))}km` : `${Math.round(value)}m`;
}

function cloudSegments(row, mode, types) {
  const profile = row.cloudLayerProfile || row.pressureProfile || {};
  const expected = profile.levelsHpa?.length ? profile.levelsHpa : mode === 'ifs' ? IFS_LEVELS : DEFAULT_LEVELS;
  const levels = new Map((profile.levels || []).map(level => [Number(level.pressureHpa), level]));
  const ranges = [];
  types.forEach(type => {
    const previous = ranges[ranges.length - 1];
    if (previous && previous.max === type.min) previous.max = type.max;
    else ranges.push({ min: type.min, max: type.max });
  });
  const segments = [];
  for (let index = 0; index < expected.length - 1; index += 1) {
    const a = levels.get(Number(expected[index]));
    const b = levels.get(Number(expected[index + 1]));
    const low = finite(a?.heightMAsl);
    const high = finite(b?.heightMAsl);
    const lowCloud = finite(a?.cloudCoverPct);
    const highCloud = finite(b?.cloudCoverPct);
    // 缺测的原生层之间不连接，也不以分类云量百分比虚构高度。
    if ([low, high, lowCloud, highCloud].some(value => value == null) || high <= low) continue;
    const cloudA = Math.max(0, Math.min(100, lowCloud));
    const cloudB = Math.max(0, Math.min(100, highCloud));
    ranges.forEach(type => {
      const from = Math.max(low, type.min);
      const to = Math.min(high, type.max);
      if (to <= from) return;
      const at = height => cloudA + (cloudB - cloudA) * (height - low) / (high - low);
      segments.push({ low: from, high: to, lowCloud: at(from), highCloud: at(to) });
    });
  }
  return segments;
}

function cloudBands(segments) {
  const bands = [];
  segments.forEach(({ low, high, lowCloud, highCloud }) => {
    if (lowCloud < CLOUD_EDGE_PERCENT && highCloud < CLOUD_EDGE_PERCENT) return;
    const crossing = lowCloud === highCloud ? low : low + (high - low) * (CLOUD_EDGE_PERCENT - lowCloud) / (highCloud - lowCloud);
    const band = {
      baseM: lowCloud >= CLOUD_EDGE_PERCENT ? low : crossing,
      topM: highCloud >= CLOUD_EDGE_PERCENT ? high : crossing,
      baseOpen: lowCloud >= CLOUD_EDGE_PERCENT,
      topOpen: highCloud >= CLOUD_EDGE_PERCENT
    };
    if (band.topM <= band.baseM) return;
    const previous = bands[bands.length - 1];
    if (previous && Math.abs(previous.topM - band.baseM) < 0.01) {
      previous.topM = band.topM;
      previous.topOpen = band.topOpen;
    } else bands.push(band);
  });
  return bands;
}

function cloudAtHeight(segments, height) {
  const segment = segments.find(item => height >= item.low && height <= item.high);
  if (!segment) return null;
  return segment.lowCloud + (segment.highCloud - segment.lowCloud) * (height - segment.low) / (segment.high - segment.low);
}

function selectCloudLayerHour(model, index) {
  const profile = model?.profiles?.[index];
  if (!profile) return null;
  const first = profile.bands[0];
  const last = profile.bands[profile.bands.length - 1];
  return {
    timeLabel: profile.timeLabel,
    status: !profile.segments.length ? 'missing' : first ? 'cloud' : 'clear',
    layerCount: profile.bands.length,
    // 资料或所选高度区间的边缘仍有云时，只显示上下界。
    baseLabel: first ? `${first.baseOpen ? '≤' : '约'}${formatAltitude((first.baseOpen ? Math.ceil(first.baseM / 50) : Math.round(first.baseM / 50)) * 50)}` : '--',
    topLabel: last ? `${last.topOpen ? '≥' : '约'}${formatAltitude((last.topOpen ? Math.floor(last.topM / 50) : Math.round(last.topM / 50)) * 50)}` : '--'
  };
}

function buildCloudLayerProfile(rows = [], options = {}) {
  const types = CLOUD_TYPES.filter(type => (options.selectedLayers || ['low']).includes(type.key));
  if (!types.length) types.push(CLOUD_TYPES[0]);
  const profiles = rows.map(row => {
    const segments = cloudSegments(row, options.weatherMode, types);
    return { time: row.dataTime || row.cloudLayerProfile?.time || row.pressureProfile?.time || '',
      timeLabel: `${row.dateLabel || row.dataDate || ''} ${row.hourLabel || `${row.hour}:00`}`.trim(),
      segments, bands: cloudBands(segments) };
  });
  const hasData = profiles.some(profile => profile.segments.length > 0);
  const viewerM = finite(options.viewpointElevationM);
  const heights = profiles.flatMap(profile => profile.segments.flatMap(segment => [segment.low, segment.high]));
  const minM = Math.min(0, Math.floor(Math.min(viewerM ?? 0, ...heights) / 500) * 500);
  const defaultMax = types.length > 1 ? 3000 : types[0].key === 'high' ? 12000 : types[0].key === 'mid' ? 8000 : 3000;
  const observedMax = Math.max(defaultMax, viewerM == null ? 0 : viewerM + 500, ...heights);
  const stepM = Math.max(500, Math.ceil((observedMax - minM) / 6 / 500) * 500);
  const maxM = Math.ceil(observedMax / stepM) * stepM;
  const bins = PLOT_HEIGHT_PX;
  profiles.forEach(profile => {
    profile.samples = Array.from({ length: bins }, (_, index) => cloudAtHeight(profile.segments,
      maxM - (index + 0.5) * (maxM - minM) / bins));
  });
  const ticks = [];
  for (let altitude = maxM; altitude > minM; altitude -= stepM) ticks.push({
    label: formatAltitude(altitude), top: (maxM - altitude) / (maxM - minM) * PLOT_HEIGHT_PX
  });
  ticks.push({ label: formatAltitude(minM), top: PLOT_HEIGHT_PX });
  const chunks = [];
  if (hasData) for (let start = 0; start < profiles.length; start += CHUNK_COLUMNS) {
    const count = Math.min(CHUNK_COLUMNS, profiles.length - start);
    chunks.push({ key: `${start}-${start + count - 1}`, start, width: count * COLUMN_WIDTH_PX });
  }
  const now = options.now || new Date();
  const todayHour = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}T${String(now.getHours()).padStart(2, '0')}:00`;
  const kept = profiles.findIndex(profile => profile.time === options.selectedTime);
  const next = profiles.findIndex(profile => profile.time >= todayHour);
  const selectedIndex = kept >= 0 ? kept : next >= 0 ? next : Math.max(0, profiles.length - 1);
  const model = { profiles, types, hasData, minM, maxM, bins, chunks, ticks, viewpointElevationM: viewerM,
    width: profiles.length * COLUMN_WIDTH_PX, height: PLOT_HEIGHT_PX,
    viewerTop: viewerM == null ? null : (maxM - viewerM) / (maxM - minM) * PLOT_HEIGHT_PX,
    viewerLabel: viewerM == null ? '' : `观景海拔 ${formatAltitude(viewerM)}`,
    selectedIndex };
  model.view = { hasData, chunks, ticks, height: model.height, viewerTop: model.viewerTop, viewerLabel: model.viewerLabel,
    title: types.length === 1 ? `${types[0].label}趋势` : '云层趋势',
    layerOptions: CLOUD_TYPES.map(type => ({ key: type.key, label: type.label, color: type.color,
      tint: type.tint, selected: types.includes(type) })),
    densityGradient: `linear-gradient(90deg,#fff,${types[0].color})`,
    selectedIndex, cursorLeft: (selectedIndex + 0.5) * COLUMN_WIDTH_PX,
    scrollLeft: Math.max(0, (selectedIndex - 1) * COLUMN_WIDTH_PX), selection: selectCloudLayerHour(model, selectedIndex) };
  return model;
}

// 单调三次插值让逐小时轮廓连续且不超出相邻数据范围，晴空和缺测不被抹掉。
function interpolateCloud(a, b, before, after, t) {
  const delta = b - a;
  const slope = (left, right) => left * right <= 0 ? 0 : 2 * left * right / (left + right);
  const m0 = before == null ? delta : slope(a - before, delta);
  const m1 = after == null ? delta : slope(delta, after - b);
  const t2 = t * t, t3 = t2 * t;
  return Math.max(Math.min(a, b), Math.min(Math.max(a, b),
    (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * b + (t3 - t2) * m1));
}

function drawCloudLayerChunk(canvas, model, chunk, pixelRatio = 1) {
  const width = chunk.width;
  const height = model.height;
  // 图中无文字，2倍像素已足够；限制单块内存和真机绘制成本。
  const dpr = Math.max(1, Math.min(2, finite(pixelRatio) || 1));
  canvas.width = Math.ceil(width * dpr);
  canvas.height = Math.ceil(height * dpr);
  const ctx = canvas.getContext('2d');
  const offset = chunk.start * COLUMN_WIDTH_PX;
  const count = model.profiles.length;
  const consecutive = index => index >= 0 && index + 1 < count &&
    Date.parse(model.profiles[index + 1].time) - Date.parse(model.profiles[index].time) === 3600000;
  const positions = Array.from({ length: canvas.width }, (_, x) => {
    const globalX = offset + (x + 0.5) * width / canvas.width;
    const position = Math.max(0, Math.min(count - 1, globalX / COLUMN_WIDTH_PX - 0.5));
    const left = Math.floor(position);
    return { globalX, left, right: Math.min(left + 1, count - 1), t: position - left,
      nearest: Math.min(count - 1, Math.floor(globalX / COLUMN_WIDTH_PX)),
      interpolate: consecutive(left), before: consecutive(left - 1), after: consecutive(left + 1) };
  });
  // 微信2D Canvas支持像素缓冲；兼容缺少该能力的环境，降级为1px色块。
  const imageData = typeof ctx.createImageData === 'function' && typeof ctx.putImageData === 'function'
    ? ctx.createImageData(canvas.width, canvas.height) : null;
  const pixels = imageData?.data;
  for (let y = 0; y < canvas.height; y += 1) {
    const altitude = model.maxM - (y + 0.5) / canvas.height * (model.maxM - model.minM);
    const type = model.types.find(item => altitude >= item.min && altitude < item.max);
    const values = type ? model.profiles.map(profile => cloudAtHeight(profile.segments, altitude)) : [];
    positions.forEach((position, x) => {
      let rgb = [255, 255, 255];
      if (type) {
        const { left, right, nearest, t } = position;
        const native = values[nearest];
        if (native == null) {
          // 斜纹只标识所选云层的资料空白，其他高度区间保持空白。
          rgb = ((position.globalX - y * height / canvas.height) % 12 + 12) % 12 < 1.1 ? [219, 227, 232] : [241, 244, 246];
        } else {
          const a = values[left], b = values[right];
          const value = !position.interpolate || a == null || b == null ? native : interpolateCloud(a, b,
            position.before ? values[left - 1] : null, position.after ? values[right + 1] : null, t);
          if (value >= CLOUD_EDGE_PERCENT) {
            // 从20%边界逐渐显色，减轻硬边锯齿；不把低于阈值的区域画成云。
            const edge = Math.min(1, (value - CLOUD_EDGE_PERCENT) / 8);
            const alpha = edge * edge * (3 - 2 * edge) * (0.12 + 0.68 * value / 100);
            rgb = type.rgb.map(channel => Math.round(255 + (channel - 255) * alpha));
          }
        }
      }
      if (pixels) {
        const index = (y * canvas.width + x) * 4;
        pixels[index] = rgb[0]; pixels[index + 1] = rgb[1]; pixels[index + 2] = rgb[2]; pixels[index + 3] = 255;
      } else {
        ctx.fillStyle = `rgb(${rgb.join(',')})`;
        ctx.fillRect(x, y, 1, 1);
      }
    });
  }
  if (pixels) ctx.putImageData(imageData, 0, 0);
  ctx.scale(canvas.width / width, canvas.height / height);
  ctx.strokeStyle = 'rgba(124,148,163,0.25)';
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  model.ticks.forEach(tick => { ctx.moveTo(0, tick.top); ctx.lineTo(width, tick.top); });
  ctx.stroke();
}

module.exports = { COLUMN_WIDTH_PX, PLOT_HEIGHT_PX, CLOUD_EDGE_PERCENT, CLOUD_TYPES,
  buildCloudLayerProfile, selectCloudLayerHour, drawCloudLayerChunk };
