const http = require('http');
const https = require('https');
const { requestJson, configuredTimeoutMs } = require('./externalForecast');
const { authHeaders, httpError, isAuthError } = require('./tiandiAuth');
const { beijingDate, addDate, validDate } = require('./intelligent/time');
const { wgsToGcj } = require('./intelligent/coordinates');
const { clipPngToChina, CLIP_VERSION } = require('./map/chinaMask');

const MAP_URL = 'https://api.mysunset.cn/api/sunset/map';
// Keep the two base64 images and metadata below the cloud response size limit.
const MAX_IMAGE_BYTES = 320 * 1024;
const REQUEST_BUDGET_MS = 18000;
const IMAGE_CACHE_MS = 15 * 60000;
const cache = new Map();
const pending = new Map();
const imageCache = new Map();

function queryOptions(payload, now) {
  const source = payload.source || 'gfs';
  const scene = payload.scene || 'sunset';
  const date = payload.date || beijingDate(now);
  if (!['gfs', 'ifs'].includes(source) || !['sunrise', 'sunset'].includes(scene)) throw new Error('无效的地图类型');
  if (!validDate(date) || date < beijingDate(now) || date > addDate(beijingDate(now), 1)) throw new Error('请选择今天或明天');
  return { source, scene, date };
}

function imageUrl(value, query, version, layer) {
  const base = new URL(MAP_URL);
  const url = new URL(value, base.origin);
  const basePath = base.pathname.replace(/\/$/, '');
  const expected = `${basePath}/images/${query.source}/${query.date}/${query.scene}/${version}/${layer}.png`;
  if (url.origin !== base.origin || url.pathname !== expected || url.search || url.hash || url.username || url.password) {
    throw new Error('热力图图片地址无效');
  }
  return url.toString();
}

function mapBounds(bounds) {
  if (!bounds || !['west', 'south', 'east', 'north'].every(key => typeof bounds[key] === 'number' && Number.isFinite(bounds[key]))
    || bounds.west < -180 || bounds.east > 180 || bounds.south < -85.051129 || bounds.north > 85.051129
    || bounds.west >= bounds.east || bounds.south >= bounds.north) throw new Error('热力图边界无效');
  const southwest = wgsToGcj(bounds.south, bounds.west);
  const northeast = wgsToGcj(bounds.north, bounds.east);
  return {
    southwest: { latitude: southwest.lat, longitude: southwest.lon },
    northeast: { latitude: northeast.lat, longitude: northeast.lon }
  };
}

function requestPng(url, { timeoutMs, headers = {} }) {
  return new Promise((resolve, reject) => {
    let request;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => {
      finish(new Error('热力图图片请求超时'));
      if (request) request.destroy();
    }, timeoutMs);
    try {
      request = (new URL(url).protocol === 'https:' ? https : http).get(url, { headers: { ...headers, Accept: 'image/png' } }, response => {
        if (response.statusCode !== 200) {
          const error = httpError(response.statusCode, '热力图图片', 'TIANDI_IMAGE_HTTP_ERROR');
          finish(error);
          response.resume();
          request.destroy();
          return;
        }
        const chunks = [];
        let bytes = 0;
        response.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > MAX_IMAGE_BYTES) {
            finish(new Error('热力图图片超过大小限制'));
            request.destroy();
          } else chunks.push(chunk);
        });
        response.on('error', error => finish(error));
        response.on('aborted', () => finish(new Error('热力图图片响应中断')));
        response.on('end', () => {
          if (settled) return;
          const buffer = Buffer.concat(chunks);
          if (buffer.length < 24 || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
            finish(new Error('热力图不是有效的 PNG 图片'));
          } else finish(null, buffer);
        });
      });
      request.on('error', error => finish(error));
    } catch (error) { finish(error); }
  });
}

function normalizeMetadata(raw, query, now) {
  if (!raw || raw.source !== query.source || raw.scene !== query.scene || raw.date !== query.date
    || !['READY', 'UPDATING', 'PENDING'].includes(raw.status)) throw new Error('热力图数据格式无效');
  const nextRefresh = Date.parse(raw.next_refresh);
  const data = {
    ...query, status: raw.status, dataStatus: raw.data_status || '',
    version: raw.version || '', displayVersion: `${raw.version || ''}:${CLIP_VERSION}`, clipRegion: 'china',
    nextRefresh: Number.isFinite(nextRefresh) ? raw.next_refresh : new Date(now + 60000).toISOString(),
    asOf: raw.as_of || '', renderedAt: raw.rendered_at || '', validUntil: raw.valid_until || null,
    legend: (Array.isArray(raw.legend) ? raw.legend : []).filter(item => item && Number.isInteger(item.level)
      && item.level >= 0 && item.level <= 4 && typeof item.name === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(item.color))
      .slice(0, 5).map(item => ({ level: item.level, name: item.name.slice(0, 20), color: item.level === 0 ? 'transparent' : item.color })),
    statistics: raw.statistics && typeof raw.statistics === 'object'
      ? Object.fromEntries(Object.entries(raw.statistics).filter(([key, value]) => /^[a-z0-9_]{1,40}$/.test(key) && Number.isInteger(value)).slice(0, 24)) : null,
    images: []
  };
  if (raw.status === 'PENDING' || !raw.image_url) return data;
  if (raw.projection !== 'EPSG:3857' || raw.coordinate_crs !== 'EPSG:4326') throw new Error('暂不支持该热力图坐标系');
  if (!/^[0-9a-f]{24}$/.test(raw.version || '')) throw new Error('热力图版本无效');
  if (!Number.isInteger(raw.width) || !Number.isInteger(raw.height) || raw.width < 1 || raw.height < 1
    || raw.width > 4096 || raw.height > 4096 || raw.width * raw.height > 4 * 1024 * 1024) throw new Error('热力图尺寸无效');
  data.bounds = raw.bounds;
  data.overlayBounds = mapBounds(raw.bounds);
  data.width = raw.width;
  data.height = raw.height;
  return data;
}

async function fetchMap(query, { fetchJson = requestJson, fetchPng = requestPng, now = Date.now, imageCache: images = imageCache } = {}) {
  const headers = authHeaders();
  const deadline = now() + REQUEST_BUDGET_MS;
  const timeout = () => {
    const remaining = deadline - now();
    if (remaining <= 0) throw new Error('热力图请求超时，请重试');
    return { timeoutMs: Math.min(configuredTimeoutMs(), remaining), headers };
  };
  const url = new URL(MAP_URL);
  Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, value));
  // An expired immutable image must be paired with refreshed metadata, never new bounds and an old image.
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = await fetchJson(url.toString(), timeout());
    const data = normalizeMetadata(raw, query, now());
    if (!data.bounds) return data;
    if (data.validUntil && (!Number.isFinite(Date.parse(data.validUntil)) || Date.parse(data.validUntil) <= now())) {
      if (attempt === 0) continue;
      throw new Error('热力图正在更新，请稍后重试');
    }
    try {
      const layers = [{ name: 'layer', url: raw.image_url }, ...(raw.partial_url ? [{ name: 'partial', url: raw.partial_url }] : [])]
        .map(layer => ({ ...layer, url: imageUrl(layer.url, query, data.version, layer.name) }));
      // Refresh metadata as before, but reuse the immutable, already clipped PNG pair.
      // Include geometry and both URLs so layers from different metadata cannot mix.
      const authToken = headers.Authorization || headers['X-API-Key'] || '';
      const imageKey = JSON.stringify([query, data.displayVersion, data.width, data.height, data.bounds, layers]);
      const cached = images.get(imageKey);
      if (cached && cached.expires > now() && cached.apiKey === authToken) {
        data.images = cached.images;
        images.delete(imageKey);
        images.set(imageKey, cached);
        return data;
      }
      data.images = await Promise.all(layers.map(async layer => {
        const buffer = await fetchPng(layer.url, timeout());
        if (!Buffer.isBuffer(buffer) || buffer.length > MAX_IMAGE_BYTES || buffer.length < 24
          || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
          || buffer.readUInt32BE(16) !== data.width || buffer.readUInt32BE(20) !== data.height) throw new Error('热力图图片与元数据不一致');
        const clipped = clipPngToChina(buffer, data);
        if (clipped.length > MAX_IMAGE_BYTES) throw new Error('裁剪后的热力图超过大小限制');
        return { name: layer.name, base64: clipped.toString('base64') };
      }));
      if (data.validUntil && Date.parse(data.validUntil) <= now()) {
        if (attempt === 0) continue;
        throw new Error('热力图正在更新，请稍后重试');
      }
      if (images.size >= 12) images.delete(images.keys().next().value);
      images.set(imageKey, { images: data.images, apiKey: authToken,
        expires: Math.min(now() + IMAGE_CACHE_MS, data.validUntil ? Date.parse(data.validUntil) : Infinity) });
      return data;
    } catch (error) {
      if (error.statusCode === 410 && attempt === 0) continue;
      throw error;
    }
  }
}

function mapResponse(data, knownDisplayVersion) {
  // Old clients still receive the complete response. Only a client holding this
  // exact display version opts into a metadata-only refresh.
  return { success: true, data: data.images.length && knownDisplayVersion === data.displayVersion
    ? { ...data, images: [], unchanged: true } : data };
}

async function main(payload = {}, options = {}) {
  const now = options.now || Date.now;
  try {
    const requestTime = now();
    const query = queryOptions(payload, requestTime);
    // 抖音端开放今天至后天，不读取微信会员。
    const key = `${query.source}:${query.scene}:${query.date}`;
    const cached = !options.fetchJson && cache.get(key);
    if (cached && cached.expires > now()) return mapResponse(cached.data, payload.knownDisplayVersion);
    let task = !options.fetchJson && pending.get(key);
    if (!task) {
      task = fetchMap(query, options);
      if (!options.fetchJson) pending.set(key, task);
    }
    try {
      const data = await task;
      if (!options.fetchJson) {
        if (cache.size >= 12) cache.delete(cache.keys().next().value);
        const expires = Math.min(now() + 60000, Date.parse(data.nextRefresh), data.validUntil ? Date.parse(data.validUntil) : Infinity);
        cache.set(key, { data, expires });
      }
      return mapResponse(data, payload.knownDisplayVersion);
    } finally { if (pending.get(key) === task) pending.delete(key); }
  } catch (error) {
    console.warn('朝晚霞热力图请求失败:', error.message);
    if (isAuthError(error)) return { success: false, errCode: error.code, errMsg: '暂时无法获取热力图，请稍后重试' };
    return { success: false, errMsg: error.message || '暂时无法获取热力图，请重试' };
  }
}

module.exports = { main, fetchMap, requestPng, queryOptions, mapBounds, MAP_URL, MAX_IMAGE_BYTES };
