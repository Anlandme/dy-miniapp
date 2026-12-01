const { wgsToGcj } = require('../coordinates');
const { clipPngToChina } = require('./chinaMask');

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

async function fetchMap({ source, scene, date }, request, origin) {
  const path = '/api/sunset/map';
  const query = { source, scene, date };
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = await request(path, query);
    if (!raw || raw.date !== date || raw.scene !== scene || raw.source !== source
      || !['READY', 'UPDATING'].includes(raw.status) || !raw.image_url) throw new Error('热力图正在生成');
    if (raw.projection !== 'EPSG:3857' || raw.coordinate_crs !== 'EPSG:4326'
      || !/^[0-9a-f]{24}$/.test(raw.version) || ![raw.width, raw.height].every(n => Number.isInteger(n) && n > 0 && n <= 4096)
      || raw.width * raw.height > 4 * 1024 * 1024) throw new Error('热力图元数据无效');
    const overlayBounds = mapBounds(raw.bounds);
    const valid = () => !raw.valid_until || Date.parse(raw.valid_until) > Date.now();
    if (!valid()) continue;
    const layers = [['layer', raw.image_url]];
    if (raw.partial_url) layers.push(['partial', raw.partial_url]);
    try {
      const images = await Promise.all(layers.map(async ([name, url]) => {
        const expected = path + '/images/' + [source, date, scene, raw.version, name + '.png'].join('/');
        if (url !== expected && url !== origin + expected) throw new Error('热力图图片地址无效');
        const bytes = await request(expected, {}, true);
        if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > 320 * 1024) throw new Error('热力图图片无效');
        return { name, bytes: clipPngToChina(bytes, raw) };
      }));
      if (!valid()) continue;
      const legend = (Array.isArray(raw.legend) ? raw.legend : []).filter(item => item && Number.isInteger(item.level)
        && item.level >= 0 && item.level <= 4 && typeof item.name === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(item.color))
        .slice(0, 5).map(item => ({ level: item.level, name: item.name, color: item.level === 0 ? 'transparent' : item.color }));
      return { images, overlayBounds, legend };
    } catch (error) {
      if (attempt || error.statusCode !== 410) throw error;
    }
  }
  throw new Error('热力图正在更新');
}
module.exports = { fetchMap };
