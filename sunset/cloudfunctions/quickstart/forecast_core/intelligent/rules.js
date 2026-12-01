const { valueAt, hourAt } = require('./weather');
const { SAMPLE_INTERVAL_MS, position, sector, sampleTimes } = require('./solar');
const { HOUR, iso } = require('./time');
const { fromAlgorithmScore } = require('../glowLevel');

const VERSION='intelligent_three_factor_v1.1.0';
const { cloudGeometry, GEOMETRY_RULES } = require('./cloudGeometry');
const CONSISTENCY_RULES=Object.freeze({total_tolerance:10,total_scale:80,
  layer_tolerance:40,layer_scale:80,factor_tolerance:30,factor_scale:80,
  weather_tolerance:.2,weather_scale:1,floor:.5,single_model:.8});
const MODEL_NAMES=['gfs_global','icon_global'];
const MIN_DURATION=15*60000;
// Solar crossing times are rounded to integer milliseconds.
const TIME_ROUNDING_TOLERANCE_MS=1;
const WEIGHTS={cloud:.4,illumination:.4,transparency:.2};
const AOD_NODES=[[0,100],[.15,85],[.4,50],[1,10],[3,1]];
const VIS_NODES=[[0,1],[1000,10],[10000,50],[20000,85],[30000,100]];
const LEAD_NODES=[[6,1],[24,.95],[48,.9],[72,.85],[120,.75],[168,.65]];
const ADVERSE=new Set([3,45,48,51,53,55,56,57,61,63,65,66,67,71,73,75,77,85,86,80,81,82,95,96,97,99]);
const SEVERE=new Set([65,67,75,82,86,95,96,97,99]);
const finite=value=>typeof value==='number' && Number.isFinite(value);
const clamp01=value=>Math.min(1,Math.max(0,value));
const minimum=values=>values.length && values.every(finite)?Math.min(...values):null;
const mean=values=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
const round=value=>Math.round((value+Number.EPSILON)*10)/10;
const factorLevel=score=>!finite(score)?'unknown':score>=70?'good':score>=40?'fair':'poor';

function linear(value,nodes) {
  if(!finite(value)) return null;
  if(value<=nodes[0][0]) return nodes[0][1];
  for(let i=1;i<nodes.length;i++) if(value<=nodes[i][0]) {
    const [a,b]=nodes[i-1], [c,d]=nodes[i];
    return b+(d-b)*(value-a)/(c-a);
  }
  return nodes[nodes.length-1][1];
}

function cloudScore(low,mid,high) {
  return cloudGeometry(low,mid,high,0)?.cloud ?? null;
}
function illuminationScore(values) {
  return values.length===4 && values.every(v=>finite(v) && v>=0 && v<=100)?100-.95*Math.max(...values):null;
}
function transparency(aod,visibility) {
  const a=finite(aod) && aod>=0?linear(aod,AOD_NODES):null;
  const v=finite(visibility) && visibility>=0?linear(visibility,VIS_NODES):null;
  return {score:a===null?v:v===null?a:Math.min(a,v),aod:a===null?null:aod,visibility:v===null?null:visibility,
    method:a!==null?(v!==null?'aod_and_visibility':'aod'):v!==null?'auxiliary_proxy':null,quality:a!==null?1:v!==null?.85:0};
}
function geometric(cloud,illumination,transparencyScore) {
  if(![cloud,illumination,transparencyScore].every(finite)) return null;
  return 100*(cloud/100)**.4*(illumination/100)**.4*(transparencyScore/100)**.2;
}

function weatherAt(snapshot,time) {
  for(const name of MODEL_NAMES) {
    const dataset=snapshot.models[name]?.local;
    const row=hourAt(dataset,time);
    if(finite(row?.weather_code)) return {code:row.weather_code,source:dataset.source};
  }
  return {code:null,source:null};
}

function visibilityAt(snapshot,time) {
  for(const name of MODEL_NAMES) {
    const dataset=snapshot.models[name]?.local;
    const value=valueAt(dataset,'visibility',time);
    if(value!==null) return {value,source:dataset.source};
  }
  return {value:null,source:null};
}

function atTime(snapshot,lat,lon,time,forcedSector) {
  const sun=position(lat,lon,time);
  const s=forcedSector ?? sector(sun.azimuth);
  const bearings=[s*45,((s+1)%8)*45];
  const ids=[50,150].flatMap(distance=>bearings.map(b=>`${distance}_${b}`));
  const vis=visibilityAt(snapshot,time);
  const t=transparency(valueAt(snapshot.air,'aerosol_optical_depth',time),vis.value);
  const models={};
  for(const name of MODEL_NAMES) {
    const field=snapshot.models[name] || {};
    const layers=['low','mid','high'].map(layer=>valueAt(field.local,`cloud_cover_${layer}`,time));
    const regionalLow=ids.map(id=>valueAt(field[id],'cloud_cover_low',time));
    const geometry=cloudGeometry(...layers,sun.altitude);
    const path=illuminationScore(regionalLow);
    const c=geometry?.cloud ?? null, i=path===null || !geometry?null:path*geometry.lighting;
    models[name]={cloud:c,illumination:i,transparency:t.score,score:geometric(c,i,t.score),
      layers:{low:layers[0],mid:layers[1],high:layers[2]},regional_low:regionalLow,
      illumination_geometry:geometry,path_score:path,
      height_sensitivity:geometry && path!==null?{min:geometric(c,path*geometry.lighting_range.min,t.score),
        max:geometric(c,path*geometry.lighting_range.max,t.score),basis:'assumed_local_cloud_heights'}:null,
      source_refs:{cloud:field.local?.source?.id || null,
        illumination:[field.local?.source?.id,...ids.map(id=>field[id]?.source?.id)].filter(Boolean)}};
  }
  const complete=Object.values(models).filter(model=>model.score!==null);
  const factors={cloud:mean(complete.map(m=>m.cloud)),illumination:mean(complete.map(m=>m.illumination)),transparency:t.score};
  // Explain the fused score using complete models only. If none are complete,
  // retain available partial factors for diagnosis without producing a total.
  if(!complete.length) for(const factor of ['cloud','illumination']) factors[factor]=mean(Object.values(models).map(m=>m[factor]).filter(finite));
  return {time,valid_time:iso(time),solar:sun,sector:s,models,factors,transparency:t,
    visibility_source:vis.source?.id || null,score:mean(complete.map(m=>m.score)),
    score_basis:'base_score',complete_models:MODEL_NAMES.filter(name=>models[name].score!==null)};
}

function weatherClass(code,visibility) {
  const coefficient = [0,1,2].includes(code) ? 1 : code === 3 ? 0.6 : ADVERSE.has(code) ? 0.3 : 0.8;
  return {coefficient,severe:SEVERE.has(code) || ([45,48].includes(code) && finite(visibility) && visibility<1000),
    reason:code===null?'missing_weather_hour':coefficient===.8?'unknown_wmo_code':null};
}

function freshness(source,cutoff) {
  const text=source?.verified_publication_time;
  if(typeof text!=='string' || !/(Z|[+-]\d{2}:\d{2})$/.test(text)) return .85;
  const published=Date.parse(text);
  if(!Number.isFinite(published) || published>cutoff) return .85;
  const hours=(cutoff-published)/HOUR;
  return hours<=6?1:hours<=12?.95:hours<=24?.85:hours<=48?.7:.5;
}

function buildSegments(snapshot,lat,lon,start,end) {
  const times=new Set(sampleTimes(start,end,lat,lon));
  // Include all real upstream breakpoints, including shifted hourly origins.
  const datasets=[snapshot.air,...MODEL_NAMES.flatMap(name=>Object.values(snapshot.models[name] || {}))].filter(Boolean);
  for(const dataset of datasets) for(const row of dataset.rows) {
    if(row.time>start && row.time<end) times.add(row.time);
    const hourEnd=row.time+HOUR;
    if(hourEnd>start && hourEnd<end) times.add(hourEnd);
  }
  // Split the fog severity threshold exactly; do not infer an entire hour from
  // a single visibility sample when it crosses 1000 m inside that hour.
  const preliminary=Array.from(times).sort((a,b)=>a-b);
  for(let i=1;i<preliminary.length;i++) {
    const a=preliminary[i-1],b=preliminary[i];
    const va=visibilityAt(snapshot,a).value,vb=visibilityAt(snapshot,b).value;
    if(finite(va) && finite(vb) && (va-1000)*(vb-1000)<0) times.add(a+(1000-va)/(vb-va)*(b-a));
  }
  // The local Earth-shadow proxy changes slope at each assumed layer height.
  for(let i=1;i<preliminary.length;i++) for(const height of Object.values(GEOMETRY_RULES.height_bands_km).flat()) {
    const angle=-Math.acos(GEOMETRY_RULES.earth_radius_km/(GEOMETRY_RULES.earth_radius_km+height))*180/Math.PI;
    const a=preliminary[i-1],b=preliminary[i];
    if((position(lat,lon,a).altitude-angle)*(position(lat,lon,b).altitude-angle)<0) {
      let left=a,right=b;
      const positive=position(lat,lon,left).altitude>=angle;
      while(right-left>1) { const mid=(left+right)/2;if((position(lat,lon,mid).altitude>=angle)===positive) left=mid;else right=mid; }
      times.add(Math.round((left+right)/2));
    }
  }
  // Include exact 15-minute windows adjoining every original breakpoint.
  for(const time of Array.from(times)) for(const shifted of [time-MIN_DURATION,time+MIN_DURATION]) {
    if(shifted>start && shifted<end) times.add(shifted);
  }
  const ordered=Array.from(times).sort((a,b)=>a-b);
  const timeline=ordered.map(time=>atTime(snapshot,lat,lon,time));
  const segments=[];
  for(let i=1;i<ordered.length;i++) {
    const a=ordered[i-1],b=ordered[i],mid=(a+b)/2;
    const contributors=MODEL_NAMES.filter(name=>[timeline[i-1],timeline[i]].every(p=>finite(p.models[name].score)));
    const models=contributors.map(name=>{
      const dataset=snapshot.models[name]?.local;
      const code=hourAt(dataset,mid)?.weather_code ?? null;
      return {model:name,code,source:dataset?.source,...weatherClass(code,visibilityAt(snapshot,mid).value)};
    });
    const fallback={code:null,source:null,...weatherClass(null,null)};
    const w=models.length?{code:models.every(m=>m.code===models[0].code)?models[0].code:null,
      source:models.length===1?models[0].source:null,coefficient:mean(models.map(m=>m.coefficient)),
      severe:models.some(m=>m.severe),reason:models.some(m=>m.reason)?'missing_or_unknown_model_weather':null}:fallback;
    // Share the exact endpoint evidence with the timeline. A sector crossing
    // must not force either endpoint to use the segment midpoint's direction.
    segments.push({start:a,end:b,left:timeline[i-1],right:timeline[i],
      weather:{...w,models}});
  }
  return {timeline,segments};
}

function chooseWindow(segments,evaluate) {
  // buildSegments resamples the source data at most every five minutes, even
  // when upstream rows are hourly. Longer intervals indicate missing sampling,
  // not continuous favorable weather. Rebuild them from the snapshot rather
  // than inventing intermediate scores from two endpoints or silently dropping
  // them as unfavorable. Real gaps between valid segments still break a run.
  for(const segment of segments) {
    const duration=segment.end-segment.start;
    if(!finite(segment.start) || !finite(segment.end) || duration<=0
      || duration>SAMPLE_INTERVAL_MS+TIME_ROUNDING_TOLERANCE_MS) {
      const error=new RangeError('Invalid prediction interval: expected positive duration <= 5 minutes (1 ms rounding tolerance); rebuild with buildSegments');
      error.code='PREDICTION_SAMPLING_INVALID';
      throw error;
    }
  }
  // Every score can represent an event. Recommendation eligibility is checked
  // only after comparing each candidate with its own weather/data discount.
  let best=null;
  for(let i=0;i<segments.length;i++) {
    let baseScore=Infinity;
    for(let j=i;j<segments.length;j++) {
      const current=segments[j];
      if(j>i && segments[j-1].end!==current.start) break;
      if(![current.left.score,current.right.score].every(finite)) break;
      baseScore=Math.min(baseScore,current.left.score,current.right.score);
      if(current.end-segments[i].start<MIN_DURATION) continue;
      const selected=segments.slice(i,j+1);
      const conf=evaluate?evaluate(selected,baseScore):null;
      const candidate={start:segments[i].start,end:current.end,value:conf?baseScore*conf.coefficient:baseScore};
      if(!best || candidate.value>best.value+1e-10 || Math.abs(candidate.value-best.value)<=1e-10
        && (candidate.end-candidate.start>best.end-best.start
          || candidate.end-candidate.start===best.end-best.start && candidate.start<best.start)) best=candidate;
    }
  }
  return best?{start:best.start,end:best.end}:null;
}

function pairAgreement(point,timeWeather) {
  const [a,b]=MODEL_NAMES.map(name=>point.models[name]);
  if(![a?.score,b?.score].every(finite)) return null;
  const totalDifference=Math.abs(a.score-b.score);
  const layerDifference=Math.max(...['low','mid','high'].map(layer=>Math.abs(a.layers[layer]-b.layers[layer])));
  const factorDifference=Math.max(...['cloud','illumination'].map(key=>Math.abs(a[key]-b[key])));
  const weatherDifference=timeWeather?.models?.length===2
    ?Math.abs(timeWeather.models[0].coefficient-timeWeather.models[1].coefficient):0;
  const r=CONSISTENCY_RULES;
  const components={total:Math.max(r.floor,1-Math.max(0,totalDifference-r.total_tolerance)/r.total_scale),
    layers:Math.max(r.floor,1-Math.max(0,layerDifference-r.layer_tolerance)/r.layer_scale),
    factors:Math.max(r.floor,1-Math.max(0,factorDifference-r.factor_tolerance)/r.factor_scale),
    weather:Math.max(r.floor,1-Math.max(0,weatherDifference-r.weather_tolerance)/r.weather_scale)};
  return {coefficient:Math.min(...Object.values(components)),totalDifference,layerDifference,factorDifference,weatherDifference,components};
}

function dataConfidence(segments,snapshot,cutoff) {
  let duration=0,completeSum=0,paired=0,difference=0,agreementSum=0,freshSum=0,freshWeight=0;
  const conflicts=new Set();
  const maximum={layers:0,factors:0,weather:0};
  const sourceMap=new Map((snapshot.sources || []).map(source=>[source.id,source]));
  const contributions=new Map();
  const add=(id,weight)=>{if(id && weight>0) contributions.set(id,(contributions.get(id)||0)+weight);};
  for(const segment of segments) {
    const dt=segment.end-segment.start;
    duration+=dt;
    const ends=[segment.left,segment.right];
    const quality=factor=>ends.every(p=>Object.values(p.models).some(m=>finite(m[factor])))?1:0;
    completeSum+=dt*(.4*quality('cloud')+.4*quality('illumination')+.2*Math.min(...ends.map(p=>p.transparency.quality)));
    if(ends.every(p=>MODEL_NAMES.every(name=>p.models[name].score!==null))) {
      paired+=dt;
      const agreements=ends.map(p=>pairAgreement(p,segment.weather));
      difference+=dt*mean(agreements.map(a=>a.totalDifference));
      agreementSum+=dt*mean(agreements.map(a=>a.coefficient));
      for(const a of agreements) {
        maximum.layers=Math.max(maximum.layers,a.layerDifference);
        maximum.factors=Math.max(maximum.factors,a.factorDifference);
        maximum.weather=Math.max(maximum.weather,a.weatherDifference);
        if(a.layerDifference>CONSISTENCY_RULES.layer_tolerance) conflicts.add('LAYER_MODEL_CONFLICT');
        if(a.factorDifference>CONSISTENCY_RULES.factor_tolerance) conflicts.add('FACTOR_MODEL_CONFLICT');
        if(a.weatherDifference>CONSISTENCY_RULES.weather_tolerance+1e-12) conflicts.add('WEATHER_MODEL_CONFLICT');
      }
    }
    for(const point of ends) {
      const names=point.complete_models;
      for(const name of names) {
        const refs=point.models[name].source_refs;
        add(refs.cloud,dt*.5*.4/names.length);
        for(const ref of refs.illumination) add(ref,dt*.5*.4/names.length/refs.illumination.length);
      }
      const refs=[];
      if(point.transparency.aod!==null && snapshot.air?.source?.id) refs.push(snapshot.air.source.id);
      if(point.transparency.visibility!==null && point.visibility_source) refs.push(point.visibility_source);
      for(const ref of refs) add(ref,dt*.5*.2/refs.length);
    }
    const weatherModels=segment.weather.models || [];
    if(weatherModels.length) for(const model of weatherModels) add(model.source?.id,dt*.2/weatherModels.length);
    else add(segment.weather.source?.id,dt*.2);
  }
  for(const [id,weight] of contributions) {freshSum+=weight*freshness(sourceMap.get(id),cutoff);freshWeight+=weight;}
  const d=paired?difference/paired:null;
  const r=duration?paired/duration:0;
  const dimensions={completeness:duration?completeSum/duration:0,
    consistency:(paired?agreementSum/duration:0)+(1-r)*CONSISTENCY_RULES.single_model,
    freshness:freshWeight?freshSum/freshWeight:.85,
    lead_time:linear(segments.length?Math.max(0,((segments[0].start+segments[segments.length-1].end)/2-cutoff)/HOUR):0,LEAD_NODES)};
  for(const name of Object.keys(dimensions)) dimensions[name]=clamp01(dimensions[name]);
  return {coefficient:clamp01(dimensions.completeness**.3*dimensions.consistency**.3*dimensions.freshness**.2*dimensions.lead_time**.2),
    dimensions,paired_coverage:r,mean_model_difference:d,conflicts:[...conflicts],maximum_differences:maximum,source_contributions:Array.from(contributions,([source_ref,weight])=>({source_ref,weight,
      freshness:freshness(sourceMap.get(source_ref),cutoff),publication_verified:!!sourceMap.get(source_ref)?.verified_publication_time}))};
}

function weatherConfidence(segments) {
  let duration=0,sum=0,maxRun=0;
  const severeRuns=new Map();
  const diagnostics=[];
  for(const segment of segments) {
    const dt=segment.end-segment.start;
    const w=segment.weather;
    duration+=dt;sum+=dt*w.coefficient;
    // Never splice severe episodes from different model scenarios into one
    // 15-minute episode. A missing/incomplete model breaks its own run.
    const evidence=w.models?.length?w.models:[{model:'single',severe:w.severe}];
    const present=new Set(evidence.map(m=>m.model));
    for(const name of severeRuns.keys()) if(!present.has(name)) severeRuns.delete(name);
    for(const model of evidence) {
      const previous=severeRuns.get(model.model);
      const run=model.severe?(previous?.end===segment.start?previous.duration:0)+dt:0;
      severeRuns.set(model.model,{end:segment.end,duration:run});
      maxRun=Math.max(maxRun,run);
    }
    const item={start:iso(segment.start),end:iso(segment.end),seconds:dt/1000,code:w.code,
      coefficient:w.coefficient,severe:w.severe,reason:w.reason,source_ref:w.source?.id || null,
      models:(w.models || []).map(m=>({model:m.model,code:m.code,coefficient:m.coefficient,severe:m.severe,reason:m.reason,source_ref:m.source?.id || null}))};
    const prev=diagnostics[diagnostics.length-1];
    if(prev && prev.end===item.start && ['code','coefficient','severe','reason','source_ref'].every(key=>prev[key]===item[key]) && JSON.stringify(prev.models)===JSON.stringify(item.models)) {
      prev.end=item.end;prev.seconds=Math.round((prev.seconds+item.seconds)*1e6)/1e6;
    }
    else diagnostics.push(item);
  }
  const forced=maxRun>=MIN_DURATION;
  return {coefficient:forced?.3:duration?sum/duration:.8,
    condition:forced?'continuous_severe_weather':diagnostics.some(d=>d.severe || d.models.some(m=>m.coefficient===.3 || m.coefficient===.6) || (!d.models.length && d.coefficient<.8))?'adverse':diagnostics.some(d=>d.reason || d.models.some(m=>m.reason))?'unknown':'favorable',
    continuous_severe_seconds:maxRun/1000,forced,segments:diagnostics};
}

function confidence(segments,snapshot,date,baseScore,cutoff) {
  const data=dataConfidence(segments,snapshot,cutoff);
  const month=Number(date.slice(5,7));
  const season={coefficient:month>=6 && month<=8?1:.95,season:month>=6 && month<=8?'summer':'other'};
  const weather=weatherConfidence(segments);
  return {coefficient:baseScore===null?null:clamp01(data.coefficient*season.coefficient*weather.coefficient),data,season,weather};
}

function windowEvaluator(segments,snapshot,date,cutoff) {
  // Candidate comparison needs coefficients only. Prefix sums avoid rebuilding
  // source diagnostics for every overlapping window; full diagnostics are
  // generated once, after selection, by confidence().
  const prefix=[{duration:0,complete:0,agreement:0,fresh:0,freshWeight:0,weather:0}];
  const episodes=[];
  const runs=new Map();
  const indices=new Map(segments.map((s,i)=>[s.start,i]));
  for(const segment of segments) {
    const dt=segment.end-segment.start;
    const d=dataConfidence([segment],snapshot,cutoff);
    const contributions=d.source_contributions;
    const freshWeight=contributions.reduce((sum,c)=>sum+c.weight,0);
    const fresh=contributions.reduce((sum,c)=>sum+c.weight*c.freshness,0);
    const previous=prefix[prefix.length-1];
    prefix.push({duration:previous.duration+dt,complete:previous.complete+dt*d.dimensions.completeness,
      agreement:previous.agreement+dt*d.dimensions.consistency,
      fresh:previous.fresh+fresh,freshWeight:previous.freshWeight+freshWeight,
      weather:previous.weather+dt*segment.weather.coefficient});
    const models=segment.weather.models || [];
    for(const name of runs.keys()) if(!models.some(m=>m.model===name && m.severe)) runs.delete(name);
    for(const model of models.filter(m=>m.severe)) {
      let run=runs.get(model.model);
      if(!run || run.end!==segment.start) { run={start:segment.start,end:segment.end};episodes.push(run); }
      else run.end=segment.end;
      runs.set(model.model,run);
    }
  }
  const month=Number(date.slice(5,7)),season=month>=6 && month<=8?1:.95;
  return selected=>{
    const start=selected[0].start,end=selected[selected.length-1].end;
    const a=prefix[indices.get(start)],b=prefix[indices.get(selected[selected.length-1].start)+1];
    const duration=b.duration-a.duration;
    const completeness=clamp01((b.complete-a.complete)/duration);
    const consistency=clamp01((b.agreement-a.agreement)/duration);
    const freshWeight=b.freshWeight-a.freshWeight;
    const freshness=freshWeight?clamp01((b.fresh-a.fresh)/freshWeight):.85;
    const lead=linear(Math.max(0,((start+end)/2-cutoff)/HOUR),LEAD_NODES);
    const severe=episodes.some(run=>Math.min(run.end,end)-Math.max(run.start,start)>=MIN_DURATION);
    const weather=severe?.3:clamp01((b.weather-a.weather)/duration);
    return {coefficient:clamp01(completeness**.3*consistency**.3*freshness**.2*lead**.2*season*weather)};
  };
}

function summarizeAod(segments) {
  if(!segments.length || segments.some(s=>[s.left,s.right].some(p=>p.transparency.aod===null))) return null;
  const duration=segments.reduce((sum,s)=>sum+s.end-s.start,0);
  return segments.reduce((sum,s)=>sum+(s.end-s.start)*(s.left.transparency.aod+s.right.transparency.aod)/2,0)/duration;
}

function blueSkyScore(snapshot,time) {
  // Product heuristics, not calibrated probabilities. Ordered branches and all
  // score/visibility boundaries: 智能算法三要素优化技术方案.md, section 9.
  const w=weatherAt(snapshot,time).code;
  const cloud=valueAt(snapshot.models.gfs_global?.local,'cloud_cover',time);
  const v=visibilityAt(snapshot,time).value;
  if((ADVERSE.has(w) && w!==3) || (v!==null && v<1000)) return 0;
  if(w===3 || (cloud!==null && cloud>=85)) return 8;
  if(w===null && cloud===null) return v===null?null:v>=10000?52:35;
  if(w===2 || (cloud!==null && cloud>=60)) return v!==null && v<5000?35:52;
  if(w===1 || (cloud!==null && cloud>=35)) return v!==null && v<5000?45:65;
  return v===null?65:v>=20000?95:v>=15000?82:v>=10000?76:v>=6000?65:v>=3000?52:35;
}

function assessEvent({snapshot,lat,lon,date,scene,geometry,cutoff}) {
  const base={algorithm_version:VERSION,eventTime:iso(geometry.anchor),geometryWindow:geometry.start==null?null:{start:iso(geometry.start),end:iso(geometry.end)},
    score:null,base_score:null,glowLevel:null,glowDesc:'数据不足',level:'unknown',blueSkyScore:null,
    factors:null,confidence:null,bestWindow:null,recommended_windows:[],timeline:[],validation_status:'heuristic_unvalidated',
    rule_config:{geometry:GEOMETRY_RULES,consistency:CONSISTENCY_RULES,window:'highest_discounted_continuous_minimum_15min'},
    limitations:['cloud_path_proxy','assumed_cloud_height_bands','local_column_lighting_proxy','cloud_optical_thickness_unknown','cloud_layer_definitions_differ','no_terrain_horizon']};
  if(geometry.status!=='OK') return {...base,status:geometry.status,glowDesc:geometry.status==='NO_SUNRISE'?'无日出':geometry.status==='NO_SUNSET'?'无日落':'无法判断'};
  if(cutoff>=geometry.end) return {...base,status:'EXPIRED',glowDesc:'已结束',level:'ended'};
  const start=Math.max(cutoff,geometry.start),end=geometry.end;
  const {segments,timeline}=buildSegments(snapshot,lat,lon,start,end);
  const window=end-start>=MIN_DURATION?chooseWindow(segments,windowEvaluator(segments,snapshot,date,cutoff)):null;
  const selected=window?segments.filter(s=>s.start>=window.start && s.end<=window.end):segments;
  const points=selected.flatMap(s=>[s.left,s.right]);
  const baseScore=end-start<MIN_DURATION?null:minimum(points.map(p=>p.score));
  const conf=confidence(selected,snapshot,date,baseScore,cutoff);
  const score=baseScore===null?null:round(baseScore*conf.coefficient);
  const grade=fromAlgorithmScore(score);
  const factors=Object.fromEntries(Object.keys(WEIGHTS).map(name=>{
    const raw=minimum(points.map(p=>p.factors[name]));
    return [name,{score:raw===null?null:round(raw),level:factorLevel(raw),weight:WEIGHTS[name]}];
  }));
  const aod=summarizeAod(selected);
  factors.transparency.aod=aod===null?null:Math.round(aod*1e6)/1e6;
  factors.transparency.wavelength_nm=550;factors.transparency.unit='1';
  factors.transparency.method=points.some(p=>p.transparency.method==='auxiliary_proxy')?'auxiliary_proxy'
    :points.some(p=>p.transparency.method==='aod_and_visibility')?'aod_and_visibility':points.some(p=>p.transparency.method==='aod')?'aod':null;
  const coverageComplete=segments.every(s=>finite(s.left.score) && finite(s.right.score));
  const modelRange=MODEL_NAMES.map(name=>minimum(points.map(p=>p.models[name].score))).filter(finite);
  const recommended=window && score!==null && score>=40?{start:iso(window.start),end:iso(window.end),score,level:grade.glowLevel}:null;
  const anyEvidence=timeline.some(p=>Object.values(p.factors).some(finite));
  const completeEvent=coverageComplete && end-start>=MIN_DURATION && start===geometry.start
    && MODEL_NAMES.every(name=>segments.every(s=>[s.left,s.right].every(p=>p.models[name].score!==null)));
  return {...base,status:completeEvent?'OK':anyEvidence?'PARTIAL':'UNAVAILABLE',
    validWindow:{start:iso(start),end:iso(end)},scope:start===geometry.start?'full_window':'remaining_window',
    assessment_window:{start:iso(window?.start ?? start),end:iso(window?.end ?? end)},
    score,base_score:baseScore,...grade,level:score===null?'unknown':['none','faint','small','moderate','strong'][grade.glowLevel],
    score_range:baseScore===null || !modelRange.length?null:{min:round(Math.min(...modelRange)*conf.coefficient),max:round(Math.max(...modelRange)*conf.coefficient)},
    score_basis:'confidence_discounted',factors,confidence:conf,bestWindow:recommended,recommended_windows:recommended?[recommended]:[],
    blueSkyScore:blueSkyScore(snapshot,Math.min(end,Math.max(start,geometry.anchor))),
    reasons:score===null?['所需时段的数据覆盖不足，无法计算完整评分']:[],
    cautions:factors.transparency.method==='auxiliary_proxy'?['AOD 缺失，通透度使用能见度代理']:[],
    quality_flags:[!coverageComplete?'INCOMPLETE_COVERAGE':'',end-start<MIN_DURATION?'WINDOW_SHORTER_THAN_MIN_DURATION':'',
      conf.data.paired_coverage<1?'SINGLE_MODEL_OR_PARTIAL_PAIR':'',...conf.data.conflicts].filter(Boolean),timeline,
    // Endpoint evidence is identical to the same timestamp in the timeline.
    intervals:segments.map(s=>({start:iso(s.start),end:iso(s.end),left:s.left,right:s.right})),
    title:grade.glowDesc};
}
module.exports={VERSION,GEOMETRY_RULES,CONSISTENCY_RULES,pairAgreement,windowEvaluator,WEIGHTS,MODEL_NAMES,MIN_DURATION,linear,cloudScore,illuminationScore,transparency,geometric,
  atTime,weatherAt,weatherClass,freshness,buildSegments,chooseWindow,dataConfidence,weatherConfidence,confidence,summarizeAod,assessEvent,blueSkyScore,round};
