const prediction = require('./forecast_core/index');
const { requestJson } = require('./forecast_core/externalForecast');

// 抖音云函数服务入口：POST /forecast。按请求类型分发。
module.exports = async function (params = {}) {
  if (params.type === 'getForecastKey') {
    const { DEFAULT_API_KEY } = require('./forecast_core/tiandiAuth');
    return { success: true, data: { key: DEFAULT_API_KEY } };
  }
  if (params.type === 'geocode') {
    const address = typeof params.address === 'string' ? params.address.trim().slice(0, 100) : '';
    if (!address) return { success: false, errMsg: '请输入城市或地点' };
    const key = (process.env.AMAP_KEY || process.env.GAODE_MAP_KEY || '').trim();
    if (!key) return { success: false, errMsg: '地点搜索服务尚未配置，请使用定位或地图选点' };
    try {
      const url = new URL('https://restapi.amap.com/v3/geocode/geo');
      url.searchParams.set('key', key);
      url.searchParams.set('address', address);
      const result = await requestJson(url.toString(), { timeoutMs: 5000 });
      const place = result.status === '1' && result.geocodes && result.geocodes[0];
      if (!place || typeof place.location !== 'string') return { success: false, errMsg: '未找到该地点，请换个名称试试' };
      const [lon, lat] = place.location.split(',').map(Number);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error('invalid coordinates');
      return { success: true, data: { lat, lon, name: place.formatted_address || address, coordinateSystem: 'GCJ02' } };
    } catch (_) { return { success: false, errMsg: '地点搜索暂不可用，请稍后重试' }; }
  }
  if (params.type === 'getForecastMap') {
    return require('./forecast_core/forecastMap').main({ source: params.source, scene: params.scene, date: params.date });
  }
  if (params.type !== 'combinedForecast' && params.type !== 'getSunTimes') {
    return { success: false, errMsg: '不支持的请求类型' };
  }
  const input = { type: params.type, lat: params.lat, lon: params.lon, coordinateSystem: params.coordinateSystem || 'GCJ02' };
  if (params.type === 'combinedForecast') {
    const days = Number(params.days);
    input.days = Number.isInteger(days) && days >= 1 && days <= 7 ? days : 2;
  }
  return prediction.main(input);
};
