'use strict'

const { gcj02ToWgs84, wgs84ToGcj02 } = require('./coordinateSystems')
const { excludedPointIds, forecastOnlyPointNotices } = require('./observationPointAudit')

function displayPoint(point) {
  const map = wgs84ToGcj02(point.lng, point.lat)
  const region = [point.province, point.city, point.district].filter((value, i, all) => value && all.indexOf(value) === i).join(' ')
  const accessNotice = forecastOnlyPointNotices.get(point.id)
  return {
    pointId: point.id, name: point.name, province: point.province, region,
    latitude: point.lat, longitude: point.lng, coordSys: 'WGS84',
    mapLatitude: map.latitude, mapLongitude: map.longitude, mapCoordSys: 'GCJ-02',
    altitude: point.catalog_elevation_m, description: point.description,
    ...(accessNotice ? { accessNotice } : {})
  }
}

function searchPoints(points, query, limit = 20) {
  const normalized = String(query || '').trim().toLowerCase()
  const terms = normalized.split(/\s+/).filter(Boolean)
  if (!terms.length) return { points: [], total: 0 }
  const matches = points.map((point, index) => {
    if (excludedPointIds.has(point.id) && !forecastOnlyPointNotices.has(point.id)) return null
    const name = point.name.toLowerCase()
    const fields = [name, point.province, point.city, point.district].map(value => String(value || '').toLowerCase())
    if (!terms.every(term => fields.some(field => field.includes(term)))) return null
    const rank = name === normalized ? 0 : name.startsWith(normalized) ? 1 : terms.every(term => name.includes(term)) ? 2 : 3
    return { point, index, rank }
  }).filter(Boolean).sort((a, b) => a.rank - b.rank || a.index - b.index)
  return { points: matches.slice(0, limit).map(item => displayPoint(item.point)), total: matches.length }
}

function nearbyPoints(points, lat, lon, coordSys, limit = 50) {
  const wgsInput = String(coordSys).toUpperCase().includes('WGS')
  const wgs = wgsInput ? { latitude: lat, longitude: lon } : gcj02ToWgs84(lon, lat)
  const gcj = wgsInput ? wgs84ToGcj02(lon, lat) : { latitude: lat, longitude: lon }
  const radians = value => value * Math.PI / 180
  const nearby = points.filter(point => !excludedPointIds.has(point.id)).map(point => {
    const dLat = radians(point.lat - wgs.latitude)
    const dLon = radians(point.lng - wgs.longitude)
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(wgs.latitude)) * Math.cos(radians(point.lat)) * Math.sin(dLon / 2) ** 2
    const distance = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
    return { ...displayPoint(point), distance, straightDistance: distance, distanceSource: 'straight',
      distanceText: `直线${distance < 100 ? distance.toFixed(1) : Math.round(distance)}km` }
  }).sort((a, b) => a.distance - b.distance).slice(0, limit)
  return { nearby, origin: { ...gcj, coordSys: 'GCJ-02' } }
}

module.exports = { searchPoints, nearbyPoints }
