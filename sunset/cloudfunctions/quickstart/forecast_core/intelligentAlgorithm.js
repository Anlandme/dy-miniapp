const cloud = require('./cloudAdapter');
const { createPredictionAccess, allowedForecastDays } = require('./professional/access');
const { normalizeCoordinates } = require('./intelligent/coordinates');
const { HOUR, beijingDate, addDate, validDate, iso } = require('./intelligent/time');
const { eventGeometry } = require('./intelligent/solar');
const { fetchSnapshot } = require('./intelligent/weather');
const { VERSION, assessEvent, WEIGHTS } = require('./intelligent/rules');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const access = createPredictionAccess(cloud);

exports.main = async (event = {}, internalOptions = {}) => {
  const payload = event.data || event;
  try {
    const location = normalizeCoordinates(payload);
    const cutoff = internalOptions.nowMs ?? Date.now();
    const today = beijingDate(cutoff);
    const startDate = payload.date ?? today;
    if (!validDate(startDate)) throw new Error('date 必须是有效的 YYYY-MM-DD 日期');
    const requestedDays = payload.days === undefined ? 3 : Number(payload.days);
    if (payload.days !== undefined && !['number','string'].includes(typeof payload.days)
      || !Number.isInteger(requestedDays) || requestedDays < 1 || requestedDays > 7) {
      throw new Error('days 必须是 1～7 的整数');
    }
    const { OPENID } = typeof cloud.getWXContext === 'function' ? cloud.getWXContext() : {};
    const entitlement = internalOptions.entitlement || await access.resolveEntitlement(OPENID);
    const days = allowedForecastDays(requestedDays, entitlement.source, startDate, cutoff);
    const dates = Array.from({length:days},(_,index)=>addDate(startDate,index));
    const geometry = dates.map(date=>({date,events:Object.fromEntries(['sunrise','sunset'].map(scene=>[scene,
      date>addDate(today,6)?{status:'UNSUPPORTED_DATE'}:eventGeometry(location.lat,location.lon,date,scene)]))}));
    const active = geometry.flatMap(day=>Object.values(day.events)).filter(g=>g.status==='OK' && g.end>cutoff);
    let snapshot = {cutoff,models:{gfs_global:{},icon_global:{}},air:null,sources:[],warnings:[]};
    if (active.length) {
      const first = Math.min(...active.map(g=>Math.max(cutoff,g.start)));
      const last = Math.max(...active.map(g=>g.end));
      snapshot = await (internalOptions.fetchSnapshot || (request => fetchSnapshot(request, internalOptions.fetchJson)))({lat:location.lat,lon:location.lon,
        startDate:beijingDate(first),endDate:beijingDate(last+HOUR),cutoff});
    }
    if (snapshot.warnings.length) {
      console.warn('智能算法上游数据异常:', {warnings:snapshot.warnings});
    }
    const full = payload.view === 'full';
    const forecasts = geometry.map(day=>{
      const predictions = Object.fromEntries(['sunrise','sunset'].map(scene=>{
        const result = assessEvent({snapshot,lat:location.lat,lon:location.lon,date:day.date,scene,geometry:day.events[scene],cutoff});
        if (!full) { delete result.timeline; delete result.intervals; }
        return [scene,result];
      }));
      return { date:day.date,predictions,...(payload.scene && predictions[payload.scene]?{prediction:predictions[payload.scene]}:{}) };
    });
    return {success:true,data:{algorithm_version:VERSION,location:{...location,timezone:'Asia/Shanghai'},
      startDate,endDate:dates[dates.length-1],days,data_cutoff_time:iso(cutoff),forecasts,
      date:forecasts[0].date,predictions:forecasts[0].predictions,
      ...(payload.scene?{prediction:forecasts[0].predictions[payload.scene]}:{}),
      accessSource:entitlement.source,score_weights:WEIGHTS,
      source:{weather:'Open-Meteo GFS Global + ICON Global',air:'Open-Meteo CAMS Global AOD 550nm',
        coordinateSystem:'WGS84',time:'UTC Unix seconds; Asia/Shanghai calendar',
        units:{cloud:'%',visibility:'m',aod:'1',weather:'WMO code'},sources:snapshot.sources,warnings:snapshot.warnings},
      warning:snapshot.warnings.length?'部分上游数据缺失；已按实际覆盖计算，缺失数据未补零。':'',
      validation_status:'heuristic_unvalidated'}};
  } catch(error) {
    console.error('three-factor intelligent forecast failed:',error.message);
    const samplingInvalid=error.code==='PREDICTION_SAMPLING_INVALID';
    return {success:false,errCode:samplingInvalid?error.code:'PREDICTION_UNAVAILABLE',
      errMsg:samplingInvalid?'预测时段数据异常，请稍后重试':error.message};
  }
};

exports._private = { normalizeCoordinates, eventGeometry, assessEvent, fetchSnapshot };
