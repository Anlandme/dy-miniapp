'use strict'

const { isMissingCollectionError } = require('./databaseCollections')

const COMMUNITY_GROUP_COLLECTION = 'yunhai_app_config'
const COMMUNITY_GROUP_CONFIG_ID = 'community_group'
const MAX_QR_CODE_URL_LENGTH = 2048

const normalizeExpiry = value => {
  if (value === undefined) return 0
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

const isCloudFileId = value => (
  value.startsWith('cloud://') &&
  value.length > 'cloud://'.length &&
  value.length <= MAX_QR_CODE_URL_LENGTH &&
  !/\s/.test(value)
)

const isSafeHttpsUrl = value => {
  if (!value.startsWith('https://') || value.length > MAX_QR_CODE_URL_LENGTH || /[\s\\]/.test(value)) return false

  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      Boolean(url.hostname) &&
      !url.username &&
      !url.password
    )
  } catch (error) {
    return false
  }
}

const isValidQrCodeUrl = value => {
  const qrCodeUrl = typeof value === 'string' ? value.trim() : ''
  if (!qrCodeUrl) return false
  return isCloudFileId(qrCodeUrl) || isSafeHttpsUrl(qrCodeUrl)
}

const unavailable = () => ({
  success: true,
  data: {
    available: false,
    qrCodeUrl: '',
    expiresAt: 0
  }
})

const toCommunityGroupResponse = (config, now = Date.now()) => {
  if (!config || config.enabled !== true) return unavailable()

  const qrCodeUrl = typeof config.qrCodeUrl === 'string' ? config.qrCodeUrl.trim() : ''
  const expiresAt = normalizeExpiry(config.expiresAt)
  if (!isValidQrCodeUrl(qrCodeUrl) || expiresAt == null) return unavailable()
  if (expiresAt > 0 && expiresAt <= now) return unavailable()

  return {
    success: true,
    data: {
      available: true,
      qrCodeUrl,
      expiresAt
    }
  }
}

const createCommunityGroupService = (getDatabase, options = {}) => {
  if (typeof getDatabase !== 'function') throw new Error('getDatabase is required')
  const now = typeof options.now === 'function' ? options.now : Date.now

  const getCommunityGroup = async () => {
    let response
    try {
      const db = getDatabase()
      if (!db?.collection) throw new Error('当前数据库 SDK 不支持交流群配置')
      response = await db
        .collection(COMMUNITY_GROUP_COLLECTION)
        .where({ _id: COMMUNITY_GROUP_CONFIG_ID })
        .limit(1)
        .get()
    } catch (error) {
      if (isMissingCollectionError(error)) return unavailable()
      return {
        success: false,
        errMsg: '交流群配置读取失败，请稍后重试',
        retryable: true
      }
    }

    const config = Array.isArray(response?.data) ? response.data[0] : null
    return toCommunityGroupResponse(config, now())
  }

  return { getCommunityGroup }
}

module.exports = {
  COMMUNITY_GROUP_COLLECTION,
  COMMUNITY_GROUP_CONFIG_ID,
  MAX_QR_CODE_URL_LENGTH,
  createCommunityGroupService,
  isMissingCollectionError,
  isValidQrCodeUrl,
  normalizeExpiry,
  toCommunityGroupResponse
}
