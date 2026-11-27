'use strict'

/**
 * @file coordinateSystems 坐标系互转
 * @module yunhaiPointManager/coordinateSystems
 * @description
 * 提供 WGS84（GPS 原始坐标）与 GCJ-02（火星坐标系，高德/腾讯地图使用）互转。
 * 被 yunhaiPointManager/index.js 调用：输入坐标统一转成两套坐标后保存，
 * 前端地图展示使用 GCJ-02，Haversine 直线距离使用 WGS84。
 *
 * 算法来自公开的 GCJ-02 偏移公式，仅适用于中国境内；境外坐标不做偏移直接返回。
 * 注意：参数顺序统一为 (longitude, latitude)，与高德 API 习惯一致。
 */

// 克拉索夫斯基椭球体长半轴（米），GCJ-02 公式使用。
const A = 6378245.0
// 椭球体第一偏心率的平方，GCJ-02 公式使用。
const EE = 0.00669342162296594323

/**
 * 判断坐标是否在中国境外。境外不做 GCJ-02 偏移（高德等国测局坐标系只在国内生效）。
 * @param {number} longitude - 经度
 * @param {number} latitude - 纬度
 * @returns {boolean} 境外返回 true
 */
const outOfChina = (longitude, latitude) => !(
  longitude >= 72.004 && longitude <= 137.8347 && latitude >= 0.8293 && latitude <= 55.8271
)

/**
 * GCJ-02 偏移公式的纬度方向偏移量计算（原始公式，不要直接对外调用）。
 * @param {number} longitude - 经度
 * @param {number} latitude - 纬度
 * @returns {number} 纬度偏移量
 */
const transformLatitude = (longitude, latitude) => {
  let value = -100 + 2 * longitude + 3 * latitude + 0.2 * latitude * latitude +
    0.1 * longitude * latitude + 0.2 * Math.sqrt(Math.abs(longitude))
  value += (20 * Math.sin(6 * longitude * Math.PI) + 20 * Math.sin(2 * longitude * Math.PI)) * 2 / 3
  value += (20 * Math.sin(latitude * Math.PI) + 40 * Math.sin(latitude / 3 * Math.PI)) * 2 / 3
  value += (160 * Math.sin(latitude / 12 * Math.PI) + 320 * Math.sin(latitude * Math.PI / 30)) * 2 / 3
  return value
}

/**
 * GCJ-02 偏移公式的经度方向偏移量计算（原始公式，不要直接对外调用）。
 * @param {number} longitude - 经度
 * @param {number} latitude - 纬度
 * @returns {number} 经度偏移量
 */
const transformLongitude = (longitude, latitude) => {
  let value = 300 + longitude + 2 * latitude + 0.1 * longitude * longitude +
    0.1 * longitude * latitude + 0.1 * Math.sqrt(Math.abs(longitude))
  value += (20 * Math.sin(6 * longitude * Math.PI) + 20 * Math.sin(2 * longitude * Math.PI)) * 2 / 3
  value += (20 * Math.sin(longitude * Math.PI) + 40 * Math.sin(longitude / 3 * Math.PI)) * 2 / 3
  value += (150 * Math.sin(longitude / 12 * Math.PI) + 300 * Math.sin(longitude / 30 * Math.PI)) * 2 / 3
  return value
}

/**
 * 计算 GCJ-02 与 WGS84 在该坐标处的偏移量（度）。
 * @param {number} longitude - 经度
 * @param {number} latitude - 纬度
 * @returns {{longitude: number, latitude: number}} 偏移量
 */
const delta = (longitude, latitude) => {
  const rawLatitude = transformLatitude(longitude - 105, latitude - 35)
  const rawLongitude = transformLongitude(longitude - 105, latitude - 35)
  const radians = latitude / 180 * Math.PI
  let magic = Math.sin(radians)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  return {
    latitude: rawLatitude * 180 / ((A * (1 - EE)) / (magic * sqrtMagic) * Math.PI),
    longitude: rawLongitude * 180 / (A / sqrtMagic * Math.cos(radians) * Math.PI)
  }
}

/**
 * GCJ-02 转 WGS84。境外坐标直接返回原值。
 * 注意：这是单步减偏移的近似算法，误差通常在米级，足够用于直线距离与展示；
 * 若用于高精度场景需用迭代法。
 * @param {number} longitude - GCJ-02 经度
 * @param {number} latitude - GCJ-02 纬度
 * @returns {{longitude: number, latitude: number}} WGS84 坐标
 */
const gcj02ToWgs84 = (longitude, latitude) => {
  if (outOfChina(longitude, latitude)) return { longitude, latitude }
  const offset = delta(longitude, latitude)
  return { longitude: longitude - offset.longitude, latitude: latitude - offset.latitude }
}

/**
 * WGS84 转 GCJ-02。境外坐标直接返回原值。
 * @param {number} longitude - WGS84 经度
 * @param {number} latitude - WGS84 纬度
 * @returns {{longitude: number, latitude: number}} GCJ-02 坐标
 */
const wgs84ToGcj02 = (longitude, latitude) => {
  if (outOfChina(longitude, latitude)) return { longitude, latitude }
  const offset = delta(longitude, latitude)
  return { longitude: longitude + offset.longitude, latitude: latitude + offset.latitude }
}

module.exports = { gcj02ToWgs84, wgs84ToGcj02 }
