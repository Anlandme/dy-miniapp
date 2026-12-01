// Public/API coordinates are WGS84. Map locations must declare their datum.
const DEG = Math.PI / 180;
const outsideChina = (lat, lon) => lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;

function wgsToGcj(lat, lon) {
  if (outsideChina(lat, lon)) return { lat, lon };
  const x = lon - 105, y = lat - 35;
  let dy = -100 + 2*x + 3*y + .2*y*y + .1*x*y + .2*Math.sqrt(Math.abs(x));
  dy += (20*Math.sin(6*x*Math.PI) + 20*Math.sin(2*x*Math.PI))*2/3;
  dy += (20*Math.sin(y*Math.PI) + 40*Math.sin(y*Math.PI/3))*2/3;
  dy += (160*Math.sin(y*Math.PI/12) + 320*Math.sin(y*Math.PI/30))*2/3;
  let dx = 300 + x + 2*y + .1*x*x + .1*x*y + .1*Math.sqrt(Math.abs(x));
  dx += (20*Math.sin(6*x*Math.PI) + 20*Math.sin(2*x*Math.PI))*2/3;
  dx += (20*Math.sin(x*Math.PI) + 40*Math.sin(x*Math.PI/3))*2/3;
  dx += (150*Math.sin(x*Math.PI/12) + 300*Math.sin(x*Math.PI/30))*2/3;
  const sin = Math.sin(lat*DEG), magic = 1 - .006693421622965943*sin*sin;
  dy = dy*180 / ((6378245*(1-.006693421622965943))/(magic*Math.sqrt(magic))*Math.PI);
  dx = dx*180 / (6378245/Math.sqrt(magic)*Math.cos(lat*DEG)*Math.PI);
  return { lat: lat+dy, lon: lon+dx };
}

function gcjToWgs(lat, lon) {
  if (outsideChina(lat, lon)) return { lat, lon };
  let result = { lat, lon };
  for (let i=0; i<6; i++) {
    const mapped = wgsToGcj(result.lat, result.lon);
    result = { lat: result.lat + lat - mapped.lat, lon: result.lon + lon - mapped.lon };
  }
  return result;
}

function number(value, min, max) {
  if (!['number','string'].includes(typeof value) || String(value).trim() === '') throw new Error('无效的经纬度');
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error('无效的经纬度');
  return n;
}

function normalizeCoordinates(payload) {
  const lat = number(payload.lat ?? payload.latitude, -90, 90);
  const lon = number(payload.lon ?? payload.lng ?? payload.longitude, -180, 180);
  for (const key of ['lat','latitude']) if (payload[key] !== undefined && number(payload[key],-90,90) !== lat) throw new Error('纬度字段不一致');
  for (const key of ['lon','lng','longitude']) if (payload[key] !== undefined && number(payload[key],-180,180) !== lon) throw new Error('经度字段不一致');
  const system = String(payload.coordinateSystem || payload.coordinate_system || 'WGS84').toUpperCase().replace(/-/g,'');
  if (payload.coordinateSystem && payload.coordinate_system
    && String(payload.coordinate_system).toUpperCase().replace(/-/g,'') !== system) throw new Error('坐标系字段不一致');
  let coordinates;
  if (system === 'WGS84') coordinates = { lat, lon };
  else if (system === 'GCJ02') coordinates = gcjToWgs(lat, lon);
  else if (system === 'BD09') {
    const x=lon-.0065, y=lat-.006;
    const z=Math.hypot(x,y)-.00002*Math.sin(y*Math.PI*3000/180);
    const theta=Math.atan2(y,x)-.000003*Math.cos(x*Math.PI*3000/180);
    coordinates=gcjToWgs(z*Math.sin(theta),z*Math.cos(theta));
  } else throw new Error('不支持的坐标系');
  return { ...coordinates, coordinateSystem: 'WGS84', input: { lat, lon, coordinateSystem: system },
    conversion: system === 'WGS84' ? 'identity' : `${system}_to_WGS84_approximate` };
}

function canonicalPayload(payload) {
  const c = normalizeCoordinates(payload);
  const canonical = { ...payload, lat: c.lat, lon: c.lon, coordinateSystem: 'WGS84', coordinate_system: 'WGS84' };
  delete canonical.latitude; delete canonical.longitude; delete canonical.lng;
  return canonical;
}

function samplePoints(lat, lon) {
  const points = [{ id: 'local', lat, lon, distanceKm: 0, bearing: null }];
  for (const distanceKm of [50,150]) for(let bearing=0; bearing<360; bearing+=45) {
    const d=distanceKm/6371, a=lat*DEG, b=lon*DEG, heading=bearing*DEG;
    const p=Math.asin(Math.sin(a)*Math.cos(d)+Math.cos(a)*Math.sin(d)*Math.cos(heading));
    const q=b+Math.atan2(Math.sin(heading)*Math.sin(d)*Math.cos(a),Math.cos(d)-Math.sin(a)*Math.sin(p));
    points.push({ id: `${distanceKm}_${bearing}`, lat:p/DEG, lon:((q/DEG+540)%360)-180, distanceKm, bearing });
  }
  return points;
}
module.exports = { normalizeCoordinates, canonicalPayload, wgsToGcj, gcjToWgs, samplePoints };
