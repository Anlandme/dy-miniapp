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

module.exports = { wgsToGcj, gcjToWgs };
