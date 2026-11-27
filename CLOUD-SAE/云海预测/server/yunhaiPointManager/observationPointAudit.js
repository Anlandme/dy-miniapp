'use strict'

// 2026-10-18 坐标审计：以下点的原始坐标已被高德 POI 核验为错位，
// 或同名点与登记区县冲突。尚未锁定观景位点前，不参与公开搜索和附近推荐。
// 修复某点时先核对观景位、海拔和行政区，再从此表移除；保留其原 pointId。
// 2026-10-22 按地点核验表修正九华山为十王峰主峰点，保留原 ID 并恢复公开。
// 2026-10-29 按地点核验表修正老王山为六枝特区山体 POI，保留原 ID 并恢复公开。
const unverifiedPoints = Object.freeze([
  ['obs_de5b2827d530a9bb', '茨竹坝村'],
  ['obs_5d3b84092fbc9325', '大山包'],
  ['obs_f61023b06d431db1', '勒布沟'],
  ['obs_c529ebee5daff0e0', '板山'],
  ['obs_bb97255d2521acd1', '狮子山'],
  ['obs_e04e0856fa66cc46', '神顶峰'],
  ['obs_df1eede5c01c061e', '罗汉林（泸州之巅）'],
  ['obs_651bad22b613f5b8', '摩天崖'],
  ['obs_968ed86cf21713d3', '郭家湾村'],
  ['obs_3170adbd77f51558', '白竹山'],
  ['obs_f716ad957ec80835', '花台景区'],
  ['obs_d5cd9de0a2894d16', '陇黎屯云海观景点'],
  ['obs_fd0d9f8d2e714263', '坡雄堡'],
  ['obs_ee5db6a062e38728', '五朵山'],
  ['obs_a7f848e1d4ad42ea', '壶瓶山国家级自然保护区'],
  ['obs_fef3924961b05e76', '二峨山'],
  ['obs_b6968a8ce306e8b4', '老姆登景区'],
  ['obs_9217b240ce27393c', '野鸡坪'],
  ['obs_9dc3492326ba2a0c', '乌蒙大草原']
])

const unverifiedPointIds = new Set(unverifiedPoints.map(([id]) => id))

// 受限点不进入附近推荐和列表。提供开放提示的点仍可通过搜索查看预报。
// 石谷解禁止游客进入；太子尖有临时封闭通告，复开尚待官方确认。
// 信宜石镬坳未开发且涉及保护区，尚未取得开放许可；两条历史记录均保留并暂停公开。
const restrictedPoints = Object.freeze([
  ['obs_c7755c7552ff485a', '石谷解'],
  ['obs_517627edac0216f0', '石镬坳'],
  ['obs_dd6184d03f475bed', '信宜石镬坳'],
  ['obs_bc3e8c1534470cd2', '太子尖', '开放状态待确认，请以「游临安」公告为准']
])
const restrictedPointIds = new Set(restrictedPoints.map(([id]) => id))
const excludedPointIds = new Set([...unverifiedPointIds, ...restrictedPointIds])
const forecastOnlyPointNotices = new Map(restrictedPoints.flatMap(([id, , notice]) => notice ? [[id, notice]] : []))

module.exports = { unverifiedPoints, unverifiedPointIds, restrictedPoints, restrictedPointIds, excludedPointIds, forecastOnlyPointNotices }
