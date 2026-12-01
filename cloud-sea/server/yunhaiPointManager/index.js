/**
 * 云海观测点位置管理云函数
 *
 * 数据源：presetObservationPoints.js 内置静态列表
 *
 * action/type:
 * - syncFromMarkdown: 兼容旧维护调用，只返回内置数据状态
 * - getNearbyObservationPoints: 根据经纬度返回附近观测点
 * - searchObservationPoints: 只搜索内置观测点
 * - listObservationPoints: 分页返回观测点列表
 * - incrementObservationPointView: 原子累计观测点查看次数
 * - submitLocationRequest: 用户申请补充未收录地点
 * - getCommunityGroup: 读取全用户可加入的云海交流群二维码配置
 */
const { db } = require('../database')
const { toObservationPoint } = require('./observationPointParser')
const { gcj02ToWgs84, wgs84ToGcj02 } = require('./coordinateSystems')
const { createPointViewCounter } = require('./pointViewCounter')
const { createLocationRequestService } = require('./locationRequestService')
const { createCommunityGroupService } = require('./communityGroupService')
const { list: presetObservationPoints } = require('./presetObservationPoints')
const { excludedPointIds, forecastOnlyPointNotices } = require('./observationPointAudit')


const DATA_SOURCE = 'bundled'
const publicObservationPoints = Object.freeze(presetObservationPoints.filter(point => !excludedPointIds.has(point._id)))
const searchableObservationPoints = Object.freeze(presetObservationPoints
  .filter(point => !excludedPointIds.has(point._id) || forecastOnlyPointNotices.has(point._id))
  .map(toObservationPoint)
  .filter(Boolean))
const nearbyObservationPoints = Object.freeze(searchableObservationPoints.filter(point => !excludedPointIds.has(point.pointId)))
const observationPointsById = new Map(searchableObservationPoints.map(point => [point.pointId, point]))

/**
 * 把搜索文本规整为小写无前后空格形式，用于大小写不敏感匹配。
 * @param {*} value - 原始输入
 * @returns {string}
 */
const normalizeSearchText = (value) => String(value || '').trim().toLowerCase()

/**
 * 拆分搜索词：按空白字符切分并丢弃空段，支持"峨眉 山"这种多词查询。
 * @param {string} query - 用户输入
 * @returns {string[]} 词条数组
 */
const parseSearchTerms = (query) => normalizeSearchText(query).split(/\s+/).filter(Boolean)

/**
 * 把 limit 参数解析为 1~50 之间的整数；非整数或缺省时返回默认 20。
 * @param {*} limit - 用户传入的 limit
 * @returns {number}
 */
const parseSearchLimit = (limit) => {
  const parsed = Number(limit)
  if (!Number.isInteger(parsed)) return 20
  return Math.max(1, Math.min(parsed, 50))
}

/**
 * 把内部观测点结构裁剪为对外搜索结果，标注坐标系及适用的开放提示。
 * @param {Object} point - 内部观测点
 * @returns {Object} 对外搜索结果项
 */
const toSearchObservationPoint = (point) => {
  const accessNotice = forecastOnlyPointNotices.get(point.pointId)
  return {
    pointId: point.pointId,
    name: point.name,
    province: point.province,
    region: point.region,
    latitude: point.latitude,
    longitude: point.longitude,
    coordSys: 'WGS84',
    mapLatitude: point.mapLatitude,
    mapLongitude: point.mapLongitude,
    mapCoordSys: 'GCJ-02',
    altitude: point.altitude,
    description: point.description,
    ...(accessNotice ? { accessNotice } : {})
  }
}

/**
 * 计算观测点在当前查询下的匹配排名（越小越优先）。
 * 所有词条必须能在 名称/省/市/区/region 任一字段命中，否则返回 null 表示不匹配。
 * 排名规则：名称完全相等=0；名称以查询词开头=1；所有词条都被名称包含=2；其余=3。
 * @param {Object} point - 观测点
 * @param {string} normalizedQuery - 规整后的查询词
 * @param {string[]} terms - 拆分后的词条
 * @returns {number|null}
 */
const getSearchRank = (point, normalizedQuery, terms) => {
  const name = normalizeSearchText(point.name)
  const fields = [
    name,
    normalizeSearchText(point.province),
    normalizeSearchText(point.city),
    normalizeSearchText(point.district),
    normalizeSearchText(point.region)
  ]

  if (!terms.every(term => fields.some(field => field.includes(term)))) return null
  if (name === normalizedQuery) return 0
  if (name.startsWith(normalizedQuery)) return 1
  if (terms.every(term => name.includes(term))) return 2
  return 3
}

/**
 * 兼容旧维护接口 syncFromMarkdown：当前观测点已随云函数代码打包部署，
 * 无需再从 Markdown 同步数据库，直接返回完成态。
 * @returns {Promise<{success: boolean, data: Object}>}
 */
const syncFromMarkdown = async () => ({
  success: true,
  data: {
    phase: 'complete',
    total: presetObservationPoints.length,
    processed: 0,
    failed: 0,
    done: true,
    source: DATA_SOURCE,
    message: '观测点已随 yunhaiPointManager 代码部署，无需同步数据库'
  }
})

/**
 * 用 Haversine 公式计算两点之间的大圆距离（单位 km），用于直线距离预排。
 * @param {number} lat1 - 起点纬度
 * @param {number} lon1 - 起点经度
 * @param {number} lat2 - 终点纬度
 * @param {number} lon2 - 终点经度
 * @returns {number} 距离 km
 */
const calculateDistanceKm = (lat1, lon1, lat2, lon2) => {
  const toRad = degree => degree * Math.PI / 180
  const earthRadiusKm = 6371
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2)
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

/**
 * 把距离数值格式化为直线距离展示文案：<100km 保留一位小数，否则取整。
 * @param {number} distance - 距离 km
 * @returns {string} 例如 "直线12.3km"
 */
const formatDistance = (distance) => {
  const value = distance < 100 ? distance.toFixed(1) : Math.round(distance)
  return `直线${value}km`
}

/**
 * 查询附近观测点：按 WGS84 直线距离排序返回候选点。
 *
 * 坐标系处理：输入可能是 WGS84 或 GCJ-02，内部统一保存两套坐标；
 * WGS84 用于直线距离，GCJ-02 用于前端地图展示。
 *
 * @param {Object} event - 云函数事件参数
 * @param {Object} [event.data] - 业务入参
 * @param {number} event.data.lat - 起点纬度
 * @param {number} event.data.lon - 起点经度
 * @param {string} [event.data.coordSys='GCJ-02'] - 输入坐标系，含 'WGS' 视为 WGS84
 * @param {number} [event.data.limit=10] - 返回数量，1~50
 * @param {string} [event.data.distanceMode] - 兼容旧参数；当前始终使用直线距离
 * @returns {Promise<{success: boolean, errMsg?: string, data?: Object}>}
 */
const getNearbyObservationPoints = async (event) => {
  const { lat, lon, limit = 10, coordSys = 'GCJ-02' } = event.data || {}
  const latitude = Number(lat)
  const longitude = Number(lon)

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return { success: false, errMsg: '缺少有效经纬度参数' }
  }

  // 输入坐标系可能是 WGS84（GPS / 微信定位原始值）或 GCJ-02（地图展示坐标）。
  // 内部统一保存两套：WGS84 用于直线距离，GCJ-02 用于前端地图展示。
  const inputIsWgs84 = String(coordSys).toUpperCase().includes('WGS')
  const originWgs84 = inputIsWgs84
    ? { latitude, longitude }
    : gcj02ToWgs84(longitude, latitude)
  const originGcj02 = inputIsWgs84
    ? wgs84ToGcj02(longitude, latitude)
    : { latitude, longitude }

  const autoSynced = false

  const allCandidates = nearbyObservationPoints
    .map(point => {
      const straightDistance = calculateDistanceKm(
        originWgs84.latitude,
        originWgs84.longitude,
        Number(point.latitude),
        Number(point.longitude)
      )
      return {
        pointId: point.pointId,
        name: point.name,
        province: point.province,
        region: point.region,
        latitude: Number(point.latitude),
        longitude: Number(point.longitude),
        coordSys: 'WGS84',
        mapCoordSys: 'GCJ-02',
        mapLatitude: Number(point.mapLatitude),
        mapLongitude: Number(point.mapLongitude),
        altitude: point.altitude,
        altitudeText: point.altitudeText,
        description: point.description,
        straightDistance,
        distance: straightDistance,
        distanceSource: 'straight',
        distanceText: formatDistance(straightDistance)
      }
    })

  const requestedLimit = Math.max(1, Math.min(Number(limit) || 10, 50))
  const distanceSource = 'straight'
  const distanceWarning = ''

  const nearby = allCandidates
    .sort((a, b) => a.distance - b.distance)
    .slice(0, requestedLimit)
    .map(point => ({
      pointId: point.pointId,
      name: point.name,
      province: point.province,
      region: point.region,
      latitude: point.latitude,
      longitude: point.longitude,
      coordSys: point.coordSys,
      mapCoordSys: point.mapCoordSys,
      mapLatitude: point.mapLatitude,
      mapLongitude: point.mapLongitude,
      altitude: point.altitude,
      altitudeText: point.altitudeText,
      description: point.description,
      straightDistance: point.straightDistance,
      distance: point.distance,
      duration: point.duration || null,
      distanceSource: point.distanceSource,
      distanceText: point.distanceText
    }))

  return {
    success: true,
    data: {
      source: DATA_SOURCE,
      autoSynced,
      total: nearbyObservationPoints.length,
      distanceSource,
      distanceWarning,
      origin: {
        latitude: originGcj02.latitude,
        longitude: originGcj02.longitude,
        coordSys: 'GCJ-02'
      },
      nearby
    }
  }
}

/**
 * 关键词搜索观测点：所有词条必须命中 名称/省/市/区/region 任一字段才入选，
 * 按名称匹配度排名后截断返回。
 * @param {Object} event - 云函数事件参数
 * @param {Object} [event.data]
 * @param {string} [event.data.query] - 搜索关键词
 * @param {number} [event.data.limit=20] - 1~50
 * @returns {Promise<{success: boolean, data: Object}>}
 */
const searchObservationPoints = async (event) => {
  const { query = '', limit = 20 } = event.data || {}
  const normalizedQuery = normalizeSearchText(query)
  const terms = parseSearchTerms(query)
  const requestedLimit = parseSearchLimit(limit)

  if (terms.length === 0) {
    return {
      success: true,
      data: {
        source: DATA_SOURCE,
        query: normalizedQuery,
        total: 0,
        points: []
      }
    }
  }

  const matches = searchableObservationPoints
    .map((point, index) => ({ point, index, rank: getSearchRank(point, normalizedQuery, terms) }))
    .filter(item => item.rank != null)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)

  return {
    success: true,
    data: {
      source: DATA_SOURCE,
      query: normalizedQuery,
      total: matches.length,
      points: matches.slice(0, requestedLimit).map(item => toSearchObservationPoint(item.point))
    }
  }
}

/**
 * 分页返回已核验观测点列表（未做坐标系裁剪，保留维护源字段）。
 * @param {Object} event - 云函数事件参数
 * @param {Object} [event.data]
 * @param {number} [event.data.page=0] - 页码，从 0 开始
 * @param {number} [event.data.pageSize=50] - 每页 1~100
 * @returns {Promise<{success: boolean, data: Object}>}
 */
const listObservationPoints = async (event) => {
  const { page = 0, pageSize = 50 } = event.data || {}
  const size = Math.max(1, Math.min(Number(pageSize) || 50, 100))
  const skip = Math.max(0, Number(page) || 0) * size
  return {
    success: true,
    data: {
      source: DATA_SOURCE,
      page: Number(page) || 0,
      pageSize: size,
      total: publicObservationPoints.length,
      list: publicObservationPoints.slice(skip, skip + size)
    }
  }
}

/**
 * 累计观测点查看次数（带并发安全）。委托给 pointViewCounter：先尝试 update，
 * 文档不存在时再 add，add 撞主键冲突再回退到 update，避免并发首次查看重复创建。
 * @param {Object} event - 云函数事件参数
 * @param {Object} [event.data]
 * @param {string} event.data.pointId - 观测点主键
 * @returns {Promise<{success: boolean, errMsg?: string, data?: {pointId: string}}>}
 */
const incrementObservationPointView = async (event) => {
  const pointId = String(event.data?.pointId || '').trim()
  const point = observationPointsById.get(pointId)
  if (!point) return { success: false, errMsg: '观测点不存在' }

  const counter = createPointViewCounter(db)
  await counter.increment(point)
  return {
    success: true,
    data: { pointId }
  }
}

const submitLocationRequest = async (event, wxContext) => {
  const service = createLocationRequestService(db)
  return service.submit(event.data || {}, wxContext)
}

const getCommunityGroup = async () => {
  const service = createCommunityGroupService(() => db)
  return service.getCommunityGroup()
}

/**
 * 云函数入口：按 event.action / event.type 分发到对应业务方法。
 * @param {Object} event - 云函数事件参数
 * @param {Object} context - 云函数上下文
 * @returns {Promise<Object>}
 */
exports.main = async (event, context) => {
  const action = event.action || event.type
  console.log('yunhaiPointManager called:', action)

  switch (action) {
    case 'syncFromMarkdown':
      return await syncFromMarkdown(event)
    case 'getNearbyObservationPoints':
      return await getNearbyObservationPoints(event)
    case 'searchObservationPoints':
      return await searchObservationPoints(event)
    case 'listObservationPoints':
      return await listObservationPoints(event)
    case 'incrementObservationPointView':
      return await incrementObservationPointView(event)
    case 'submitLocationRequest':
      return await submitLocationRequest(event, { OPENID: context.openid })
    case 'getCommunityGroup':
      return await getCommunityGroup()
    default:
      return {
        success: false,
        errMsg: '未知的接口类型',
        availableTypes: ['syncFromMarkdown', 'getNearbyObservationPoints', 'searchObservationPoints', 'listObservationPoints', 'incrementObservationPointView', 'submitLocationRequest', 'getCommunityGroup']
      }
  }
}
