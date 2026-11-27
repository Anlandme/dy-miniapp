const cloud = require('./cloud')
const ADMIN_FUNCTION_NAME = 'yunhaiAdmin'
const REQUEST_TIMEOUT_MS = 10000
const MAX_QR_IMAGE_BYTES = 512 * 1024
const SUPPORTED_QR_IMAGE_TYPES = ['png', 'jpeg', 'jpg', 'webp']

function getErrorCode(error) {
  return error && (error.code || error.errCode || error.errMsgCode)
}

function normalizeAdminResponse(response) {
  const result = response && response.result
  if (result && result.success === true) return result.data || {}
  const error = new Error(result && result.errMsg ? result.errMsg : '运营管理服务暂不可用')
  error.code = result && result.code
  throw error
}

function callAdminOperations(type, data = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  if (typeof tt === 'undefined' || !cloud || typeof cloud.callFunction !== 'function') {
    return Promise.reject(new Error('运营管理服务暂不可用'))
  }
  let timeoutId
  return Promise.race([
    Promise.resolve().then(() => cloud.callFunction({
      name: ADMIN_FUNCTION_NAME,
      data: { type, data }
    })).then(normalizeAdminResponse),
    new Promise((resolve, reject) => {
      timeoutId = setTimeout(() => reject(new Error('运营管理请求超时')), timeoutMs)
    })
  ]).finally(() => clearTimeout(timeoutId))
}

function toNumber(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function normalizeCommunityGroupConfig(config = {}) {
  return {
    enabled: config.enabled === true,
    qrCodeUrl: typeof config.qrCodeUrl === 'string' ? config.qrCodeUrl.trim() : '',
    expiresAt: toNumber(config.expiresAt, 0),
    updatedAt: toNumber(config.updatedAt, 0)
  }
}

function formatBjtTime(value) {
  const timestamp = toNumber(value, 0)
  if (timestamp <= 0) return ''
  const date = new Date(timestamp + 8 * 3600000)
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString().slice(0, 16).replace('T', ' ')
}

function getImageFileSize(file) {
  return Number(file && (file.size || file.fileSize)) || 0
}

function getImageExtension(path = '', type = '') {
  const rawType = String(type || '').toLowerCase()
  if (rawType.includes('png')) return 'png'
  if (rawType.includes('jpeg') || rawType.includes('jpg')) return 'jpeg'
  if (rawType.includes('webp')) return 'webp'
  const match = String(path || '').toLowerCase().match(/\.([a-z0-9]+)(?:\?|#|$)/)
  return match ? match[1] : ''
}

function isSupportedQrImage(file, imageInfo = {}) {
  const extension = getImageExtension(file && file.tempFilePath, imageInfo.type || file && file.type)
  return SUPPORTED_QR_IMAGE_TYPES.includes(extension)
}

function formatFileSize(bytes) {
  const size = Number(bytes) || 0
  if (size <= 0) return ''
  if (size < 1024) return `${size}B`
  return `${(size / 1024).toFixed(size < 1024 * 100 ? 1 : 0)}KB`
}

module.exports = {
  ADMIN_FUNCTION_NAME,
  REQUEST_TIMEOUT_MS,
  MAX_QR_IMAGE_BYTES,
  SUPPORTED_QR_IMAGE_TYPES,
  callAdminOperations,
  formatBjtTime,
  formatFileSize,
  getErrorCode,
  getImageFileSize,
  isSupportedQrImage,
  normalizeAdminResponse,
  normalizeCommunityGroupConfig
}
