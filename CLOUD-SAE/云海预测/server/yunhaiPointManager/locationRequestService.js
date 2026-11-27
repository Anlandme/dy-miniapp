'use strict'

const crypto = require('crypto')
const { createCollectionGuard } = require('./databaseCollections')

const LOCATION_REQUEST_COLLECTION = 'yunhai_point_requests'
const MAX_PROVINCE_CITY_LENGTH = 40
const MAX_PLACE_NAME_LENGTH = 60

const errorText = error => String(error?.errMsg || error?.message || error || '')

const isDuplicateDocumentError = error => (
  Number(error?.errCode) === -502001 ||
  /duplicate|already[\s_-]*exist|DOCUMENT_ALREADY_EXIST|主键.*存在/i.test(errorText(error))
)

const normalizeText = value => String(value || '').trim()
const normalizeForKey = value => normalizeText(value).replace(/\s+/g, '').toLowerCase()

const validateLocationRequest = ({ provinceCity, placeName }) => {
  const normalizedProvinceCity = normalizeText(provinceCity)
  const normalizedPlaceName = normalizeText(placeName)

  if (!normalizedProvinceCity || !normalizedPlaceName) {
    return { valid: false, errMsg: '请填写省市和地点/景区名' }
  }
  if (normalizedProvinceCity.length > MAX_PROVINCE_CITY_LENGTH) {
    return { valid: false, errMsg: `省市不能超过 ${MAX_PROVINCE_CITY_LENGTH} 个字符` }
  }
  if (normalizedPlaceName.length > MAX_PLACE_NAME_LENGTH) {
    return { valid: false, errMsg: `地点/景区名不能超过 ${MAX_PLACE_NAME_LENGTH} 个字符` }
  }

  return {
    valid: true,
    provinceCity: normalizedProvinceCity,
    placeName: normalizedPlaceName,
    normalizedProvinceCity: normalizeForKey(normalizedProvinceCity),
    normalizedPlaceName: normalizeForKey(normalizedPlaceName)
  }
}

const buildRequestId = ({ openid, normalizedProvinceCity, normalizedPlaceName }) => {
  const digest = crypto
    .createHash('sha1')
    .update(`${openid}|${normalizedProvinceCity}|${normalizedPlaceName}`)
    .digest('hex')
  return `locreq_${digest}`
}

const createLocationRequestService = db => {
  if (!db?.collection) throw new Error('当前数据库 SDK 不支持地点申请')
  const { runWithCollection } = createCollectionGuard(db)
  const timestamp = () => typeof db.serverDate === 'function' ? db.serverDate() : new Date()

  const submit = async ({ provinceCity, placeName, source }, wxContext = {}) => {
    const openid = String(wxContext.OPENID || '').trim()
    if (!openid) return { success: false, errMsg: '缺少用户身份，请重新进入小程序后再试' }

    const validation = validateLocationRequest({ provinceCity, placeName })
    if (!validation.valid) return { success: false, errMsg: validation.errMsg }

    const requestId = buildRequestId({ openid, ...validation })
    const record = {
      _id: requestId,
      requestId,
      openid,
      provinceCity: validation.provinceCity,
      placeName: validation.placeName,
      normalizedProvinceCity: validation.normalizedProvinceCity,
      normalizedPlaceName: validation.normalizedPlaceName,
      source: normalizeText(source).slice(0, 32) || 'unknown',
      status: 'pending',
      createdAt: timestamp()
    }

    try {
      await runWithCollection(LOCATION_REQUEST_COLLECTION, collection => collection.add({ data: record }))
      return {
        success: true,
        data: { requestId, status: 'created', duplicate: false }
      }
    } catch (error) {
      if (!isDuplicateDocumentError(error)) throw error
      return {
        success: true,
        data: { requestId, status: 'duplicate', duplicate: true }
      }
    }
  }

  return { submit }
}

module.exports = {
  LOCATION_REQUEST_COLLECTION,
  MAX_PLACE_NAME_LENGTH,
  MAX_PROVINCE_CITY_LENGTH,
  buildRequestId,
  createLocationRequestService,
  isDuplicateDocumentError,
  normalizeForKey,
  validateLocationRequest
}
