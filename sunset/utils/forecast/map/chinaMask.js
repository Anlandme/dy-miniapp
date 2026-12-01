const { PNG } = require('./vendor/pngjs');
const boundary = require('./china-boundary.gcj02.js');
const { gcjToWgs } = require('../coordinates');

// pngjs browser build accepts its bundled Buffer type.
const PngBuffer = new PNG({ width: 1, height: 1 }).data.constructor;
const maskCache = new Map();
const mercatorY = latitude => Math.log(Math.tan(Math.PI / 4 + latitude * Math.PI / 360));
// DataV boundaries are GCJ02; the forecast raster's bounds are WGS84.
const polygons = boundary.features.flatMap(feature => {
  const geometry = feature.geometry;
  const areas = geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates];
  return areas.map(area => area.map(ring => ring.map(([lon, lat]) => {
    const point = gcjToWgs(lat, lon);
    return [point.lon, point.lat];
  })));
});

function chinaMask(width, height, bounds) {
  const key = [width, height, bounds.west, bounds.south, bounds.east, bounds.north].join(':');
  if (maskCache.has(key)) return maskCache.get(key);
  // Rasterize in Web Mercator, matching the PNG, with 2x edge sampling.
  const sampleWidth = width * 2;
  const sampleHeight = height * 2;
  const samples = new Uint8Array(sampleWidth * sampleHeight);
  const top = mercatorY(bounds.north);
  const extentY = top - mercatorY(bounds.south);
  for (const polygon of polygons) {
    const rings = polygon.map(ring => ring.map(([lon, lat]) => [
      (lon - bounds.west) / (bounds.east - bounds.west) * sampleWidth,
      (top - mercatorY(lat)) / extentY * sampleHeight
    ]));
    const edges = [];
    let minY = sampleHeight;
    let maxY = 0;
    for (const ring of rings) for (let index = 0; index < ring.length; index++) {
      const a = ring[index];
      const b = ring[(index + 1) % ring.length];
      if (a[1] === b[1]) continue;
      minY = Math.min(minY, a[1], b[1]);
      maxY = Math.max(maxY, a[1], b[1]);
      edges.push([a, b]);
    }
    for (let y = Math.max(0, Math.ceil(minY - 0.5)); y < Math.min(sampleHeight, Math.ceil(maxY - 0.5)); y++) {
      const centerY = y + 0.5;
      const intersections = [];
      for (const [a, b] of edges) {
        if ((a[1] <= centerY && b[1] > centerY) || (b[1] <= centerY && a[1] > centerY)) {
          intersections.push(a[0] + (centerY - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
        }
      }
      intersections.sort((a, b) => a - b);
      // Even-odd spans preserve holes; separate polygons are unioned.
      for (let index = 0; index + 1 < intersections.length; index += 2) {
        const start = Math.max(0, Math.min(sampleWidth, Math.ceil(intersections[index] - 0.5)));
        const end = Math.max(0, Math.min(sampleWidth, Math.ceil(intersections[index + 1] - 0.5)));
        if (end > start) samples.fill(1, y * sampleWidth + start, y * sampleWidth + end);
      }
    }
  }
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = y * 2 * sampleWidth + x * 2;
    mask[y * width + x] = Math.round((samples[offset] + samples[offset + 1]
      + samples[offset + sampleWidth] + samples[offset + sampleWidth + 1]) * 255 / 4);
  }
  if (maskCache.size >= 2) maskCache.delete(maskCache.keys().next().value);
  maskCache.set(key, mask);
  return mask;
}

function clipPngToChina(buffer, { width, height, bounds }) {
  const bytes = PngBuffer.from(buffer);
  if (bytes.length < 24 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) {
    throw new Error('热力图图片与元数据不一致');
  }
  const image = PNG.sync.read(bytes);
  const mask = chinaMask(width, height, bounds);
  for (let index = 0; index < mask.length; index++) {
    const offset = index * 4;
    image.data[offset + 3] = Math.round(image.data[offset + 3] * mask[index] / 255);
    // Drop invisible RGB data too, keeping the transferred PNG compact.
    if (image.data[offset + 3] === 0) image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = 0;
  }
  const png = PNG.sync.write(image, { colorType: 6, inputColorType: 6 });
  return png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength);
}

module.exports = { clipPngToChina };
