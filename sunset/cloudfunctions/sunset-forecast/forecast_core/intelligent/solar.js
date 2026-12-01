const { DAY, midnight, beijingDate } = require('./time');
const DEG = Math.PI/180;
const SAMPLE_INTERVAL_MS = 5*60000;

// NOAA solar equations, geometric centre altitude; azimuth clockwise from north.
function position(lat, lon, timestamp) {
  const t=(timestamp/DAY+2440587.5-2451545)/36525;
  const l=(280.46646+t*(36000.76983+.0003032*t))%360;
  const m=357.52911+t*(35999.05029-.0001537*t);
  const e=.016708634-t*(.000042037+.0000001267*t);
  const centre=Math.sin(m*DEG)*(1.914602-t*(.004817+.000014*t))
    +Math.sin(2*m*DEG)*(.019993-.000101*t)+Math.sin(3*m*DEG)*.000289;
  const omega=125.04-1934.136*t;
  const longitude=l+centre-.00569-.00478*Math.sin(omega*DEG);
  const obliquity=23+(26+(21.448-t*(46.815+t*(.00059-t*.001813)))/60)/60+.00256*Math.cos(omega*DEG);
  const declination=Math.asin(Math.sin(obliquity*DEG)*Math.sin(longitude*DEG));
  const y=Math.tan(obliquity*DEG/2)**2;
  const eq=4/DEG*(y*Math.sin(2*l*DEG)-2*e*Math.sin(m*DEG)+4*e*y*Math.sin(m*DEG)*Math.cos(2*l*DEG)
    -.5*y*y*Math.sin(4*l*DEG)-1.25*e*e*Math.sin(2*m*DEG));
  const utcMinutes=((timestamp%DAY)+DAY)%DAY/60000;
  const h=(((utcMinutes+eq+4*lon)%1440+1440)%1440/4-180)*DEG;
  const p=lat*DEG;
  const sine=Math.sin(p)*Math.sin(declination)+Math.cos(p)*Math.cos(declination)*Math.cos(h);
  return { altitude: Math.asin(Math.max(-1,Math.min(1,sine)))/DEG,
    azimuth: (Math.atan2(Math.sin(h),Math.cos(h)*Math.sin(p)-Math.tan(declination)*Math.cos(p))/DEG+540)%360 };
}

function root(fn, a, b) {
  const sign=fn(a)>=0;
  while(b-a>1) { const mid=(a+b)/2; if ((fn(mid)>=0)===sign) a=mid; else b=mid; }
  return Math.round((a+b)/2);
}

function eventGeometry(lat, lon, date, scene) {
  const start=midnight(date)-DAY, end=start+3*DAY;
  const rising=scene==='sunrise';
  const crossings=new Map([-6,-.833,10].map(angle=>[angle,[]]));
  let previous=position(lat,lon,start).altitude;
  for(let t=start+SAMPLE_INTERVAL_MS;t<=end;t+=SAMPLE_INTERVAL_MS) {
    const current=position(lat,lon,t).altitude;
    for(const [angle,values] of crossings) {
      if(rising ? previous<angle && current>=angle : previous>=angle && current<angle) {
        values.push(root(x=>position(lat,lon,x).altitude-angle,t-SAMPLE_INTERVAL_MS,t));
      }
    }
    previous=current;
  }
  const anchor=crossings.get(-.833).find(t=>beijingDate(t)===date);
  if(anchor===undefined) return { status: scene==='sunrise' ? 'NO_SUNRISE' : 'NO_SUNSET' };
  const starts=crossings.get(rising?-6:10).filter(t=>t<=anchor && anchor-t<DAY/2);
  const finish=crossings.get(rising?10:-6).find(t=>t>=anchor && t-anchor<DAY/2);
  if(!starts.length || finish===undefined) return { status:'WINDOW_GEOMETRY_UNSUPPORTED', anchor };
  return { status:'OK', anchor, start:starts[starts.length-1], end:finish };
}

function sector(azimuth) { return Math.floor(((azimuth%360)+360)%360/45); }
function sampleTimes(start,end,lat,lon) {
  const times=new Set([start,end]);
  for(let t=start+SAMPLE_INTERVAL_MS;t<end;t+=SAMPLE_INTERVAL_MS) times.add(t);
  for(let t=(Math.floor(start/3600000)+1)*3600000;t<end;t+=3600000) times.add(t);
  const base=Array.from(times).sort((a,b)=>a-b);
  for(let i=1;i<base.length;i++) {
    let a=base[i-1], b=base[i];
    const first=sector(position(lat,lon,a).azimuth);
    if(first!==sector(position(lat,lon,b).azimuth)) {
      while(b-a>1) { const m=(a+b)/2; if(sector(position(lat,lon,m).azimuth)===first) a=m; else b=m; }
      times.add(Math.round(b));
    }
  }
  return Array.from(times).sort((a,b)=>a-b);
}
module.exports = { SAMPLE_INTERVAL_MS, position, root, eventGeometry, sampleTimes, sector };
