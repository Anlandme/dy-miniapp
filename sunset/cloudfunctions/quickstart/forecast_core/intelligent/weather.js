const https = require('https');
const zlib = require('zlib');
const { HOUR, epochMilliseconds, beijingDate, addDate } = require('./time');
const { samplePoints } = require('./coordinates');
const { setAirDateRange, providerError, validateGrid } = require('../openMeteo');

const CLOUDS = ['cloud_cover_low','cloud_cover_mid','cloud_cover_high'];
const FIELDS = [...CLOUDS,'cloud_cover','visibility','weather_code'];
const UNITS = { cloud_cover_low:['%'], cloud_cover_mid:['%'], cloud_cover_high:['%'], cloud_cover:['%'],
  visibility:['m'], weather_code:['wmo code'], aerosol_optical_depth:['','1','dimensionless','Dimensionless'] };

function getJson(url) {
  return new Promise((resolve,reject)=>{
    const request=https.get(url,{ timeout:12000,headers:{Accept:'application/json','Accept-Encoding':'gzip'} },response=>{
      const chunks=[]; let bytes=0;
      response.on('error',reject);
      response.on('data',chunk=>{ bytes+=chunk.length; if(bytes>8*1024*1024) request.destroy(new Error('天气响应过大')); else chunks.push(chunk); });
      response.on('end',()=>{
        try {
          let body=Buffer.concat(chunks);
          if(String(response.headers['content-encoding']).includes('gzip')) body=zlib.gunzipSync(body,{maxOutputLength:16*1024*1024});
          let data;
          try { data=JSON.parse(body.toString('utf8')); }
          catch(error) {
            if(response.statusCode!==200) throw providerError(response.statusCode,null,url);
            throw error;
          }
          if(response.statusCode!==200 || data.error) throw providerError(response.statusCode,data,url);
          resolve(data);
        } catch(error) { reject(error); }
      });
    });
    request.on('timeout',()=>request.destroy(new Error('Open-Meteo 请求超时')));
    request.on('error',reject);
  });
}

function requestUrl(kind, points, startDate, endDate, apiKey='', now=Date.now()) {
  const air=kind==='cams_global';
  const host=air ? (apiKey?'customer-air-quality-api.open-meteo.com':'air-quality-api.open-meteo.com')
    : (apiKey?'customer-api.open-meteo.com':'api.open-meteo.com');
  const url=new URL(`https://${host}/v1/${air?'air-quality':'forecast'}`);
  url.searchParams.set('latitude',points.map(p=>p.lat).join(','));
  url.searchParams.set('longitude',points.map(p=>p.lon).join(','));
  url.searchParams.set('hourly',air?'aerosol_optical_depth':(kind==='gfs_global'?FIELDS:[...CLOUDS,'weather_code']).join(','));
  url.searchParams.set(air?'domains':'models',kind);
  url.searchParams.set('timezone','Asia/Shanghai');
  url.searchParams.set('timeformat','unixtime');
  url.searchParams.set('start_date',startDate);
  url.searchParams.set('end_date',endDate);
  if(air) setAirDateRange(url,startDate,endDate,now);
  if(!air) url.searchParams.set('cell_selection','nearest');
  if(apiKey) url.searchParams.set('apikey',apiKey);
  return url;
}

function validValue(field,value) {
  if(typeof value!=='number' || !Number.isFinite(value) || value<0) return null;
  if(field.startsWith('cloud_cover') && value>100) return null;
  if(field==='weather_code' && (!Number.isInteger(value) || value>99)) return null;
  return value;
}

function normalizeDataset(data,point,model,fields) {
  const flags=[];
  if(!data || !data.hourly || !Array.isArray(data.hourly.time)) throw new Error(`${model}/${point.id}: 缺少逐小时数据`);
  try { validateGrid(data, point); }
  catch(error) { throw new Error(`${model}/${point.id}: ${error.message}`); }
  if(data.hourly_units?.time!=='unixtime') throw new Error(`${model}/${point.id}: 时间单位必须是 unixtime`);
  const times=data.hourly.time.map(epochMilliseconds);
  if(times.some((t,i)=>i && t<=times[i-1])) throw new Error(`${model}/${point.id}: 时间不递增`);
  const rows=times.map(time=>({time}));
  for(const field of fields) {
    const compatible=UNITS[field].includes(data.hourly_units?.[field]);
    const values=data.hourly[field];
    if(!compatible) flags.push(`invalid_unit:${field}:${data.hourly_units?.[field] ?? 'missing'}`);
    if(!Array.isArray(values) || values.length!==times.length) flags.push(`missing_or_misaligned:${field}`);
    rows.forEach((row,i)=>{ row[field]=compatible && Array.isArray(values) && values.length===times.length ? validValue(field,values[i]) : null; });
    if(compatible && Array.isArray(values) && values.length===times.length
      && values.some((value,i)=>value!==null && rows[i][field]===null)) flags.push(`invalid_value:${field}`);
  }
  // No adapter currently provides independently verified publication timestamps.
  // Neither generationtime_ms, retrieval time nor model init time proves publication.
  return { rows, flags, maxGapMs:HOUR, source:{ id:`${model}:${point.id}`, provider:'Open-Meteo', model,
    requested:{latitude:point.lat,longitude:point.lon,coordinateSystem:'WGS84'},
    grid:{latitude:data.latitude ?? null,longitude:data.longitude ?? null},
    timezone:data.timezone ?? null, utc_offset_seconds:data.utc_offset_seconds ?? null,
    units:data.hourly_units, retrieved_at:new Date().toISOString(), verified_publication_time:null } };
}

async function fetchSnapshot({lat,lon,startDate,endDate,cutoff},fetch=getJson) {
  const points=samplePoints(lat,lon);
  const apiKey=(process.env.OPEN_METEO_API_KEY || '').trim();
  const warnings=[];
  const sources=[];
  const snapshot={cutoff,points,models:{gfs_global:{},icon_global:{}},air:null,warnings,sources};
  await Promise.all(['gfs_global','icon_global','cams_global'].map(async model=>{
    const requested=model==='cams_global'?points.slice(0,1):points;
    try {
      // CAMS accepts at most seven forecast calendar days. A solar window near
      // midnight can request an extra weather endpoint; do not let that reject
      // every earlier AOD day. Uncovered endpoints remain null.
      const lastAirDate=addDate(beijingDate(cutoff),6);
      const requestedEnd=model==='cams_global' && endDate>lastAirDate?lastAirDate:endDate;
      const data=await fetch(requestUrl(model,requested,startDate,requestedEnd,apiKey,cutoff).toString());
      const list=Array.isArray(data)?data:[data];
      const fields=model==='cams_global'?['aerosol_optical_depth']:model==='gfs_global'?FIELDS:[...CLOUDS,'weather_code'];
      const hasLocationIds=list.some(d=>Number.isInteger(d?.location_id));
      // The provider omits location_id when it is zero (JsonWriter.swift).
      // In an ID-bearing response, only that single unlabelled entry is location 0.
      const unlabelled=list.filter(d=>d && d.location_id===undefined);
      // Multi-location responses preserve request order/location_id. A failed point
      // is isolated; its absence must not erase other useful locations.
      requested.forEach((point,index)=>{
        try {
          const entry=hasLocationIds
            ? list.find(d=>d?.location_id===index) || (index===0 && unlabelled.length===1?unlabelled[0]:undefined)
            : list[index];
          const normalized=normalizeDataset(entry,point,model,fields);
          sources.push(normalized.source);
          warnings.push(...normalized.flags.map(flag=>`${model}/${point.id}/${flag}`));
          if(model==='cams_global') snapshot.air=normalized;
          else snapshot.models[model][point.id]=normalized;
        } catch(error) { warnings.push(error.message); }
      });
    } catch(error) { warnings.push(`${model}: ${error.message}`); }
  }));
  return snapshot;
}

function bracket(dataset,time) {
  const rows=dataset?.rows || [];
  let low=0,high=rows.length;
  while(low<high) { const mid=(low+high)>>1; if(rows[mid].time<time) low=mid+1; else high=mid; }
  if(rows[low]?.time===time) return [rows[low],rows[low]];
  if(low===0 || low===rows.length || rows[low].time-rows[low-1].time>(dataset.maxGapMs || HOUR)) return null;
  return [rows[low-1],rows[low]];
}

function valueAt(dataset,field,time) {
  const pair=bracket(dataset,time);
  if(!pair) return null;
  const [a,b]=pair;
  if(a[field]==null || b[field]==null) return null;
  if(a===b) return a[field];
  return a[field]+(b[field]-a[field])*(time-a.time)/(b.time-a.time);
}

function hourAt(dataset,time) {
  const rows=dataset?.rows || [];
  let low=0,high=rows.length;
  while(low<high) { const mid=(low+high)>>1; if(rows[mid].time<=time) low=mid+1; else high=mid; }
  const row=rows[low-1];
  return row && time<row.time+HOUR ? row : null;
}
module.exports={ CLOUDS,FIELDS,getJson,requestUrl,normalizeDataset,fetchSnapshot,valueAt,hourAt,bracket };
