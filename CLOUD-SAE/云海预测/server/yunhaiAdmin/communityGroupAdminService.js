'use strict'

const crypto = require('crypto')

const { AdminError } = require('./adminOrderService')

const COMMUNITY_GROUP_COLLECTION = 'yunhai_app_config'
const COMMUNITY_GROUP_CONFIG_ID = 'community_group'
const MAX_IMAGE_BYTES = 512 * 1024
const MAX_BASE64_LENGTH = Math.ceil(MAX_IMAGE_BYTES / 3) * 4
const MAX_QR_CODE_URL_LENGTH = 2048

const errorText = error => String(error?.errMsg || error?.message || error || '')

const isMissingCollectionError = error => {
  const code = Number(error?.errCode ?? error?.code)
  return code === -502005 || /collection.*(not exist|does not exist|不存在)|Db or Table not exist|DATABASE_COLLECTION_NOT_EXIST/i.test(errorText(error))
}

const isExistingCollectionError = error => (
  /already[\s_-]*exist|existed|ResourceExist|Table exist|COLLECTION_ALREADY_EXIST|DATABASE_COLLECTION_ALREADY_EXIST|已存在/i.test(errorText(error))
)

const isDuplicateDocumentError = error => {
  const code = Number(error?.errCode ?? error?.code)
  return code === -501001 || /duplicate|already[\s_-]*exist|E11000|DOCUMENT.*EXIST|文档.*已存在/i.test(errorText(error))
}

const isMissingDocumentError = error => {
  const code = Number(error?.errCode ?? error?.code)
  return code === -502004 || /document.*(not exist|does not exist|不存在)|DOCUMENT_NOT_EXIST/i.test(errorText(error))
}

const createCollectionGuard = db => {
  const creationPromises = new Map()
  const ensuredCollections = new Set()

  const ensureCollection = async collectionName => {
    if (ensuredCollections.has(collectionName)) return
    if (creationPromises.has(collectionName)) return creationPromises.get(collectionName)
    if (typeof db?.createCollection !== 'function') throw new Error(`数据库集合 ${collectionName} 不存在，且当前 SDK 不支持自动创建`)

    const creationPromise = db.createCollection(collectionName)
      .catch(error => {
        if (!isExistingCollectionError(error)) throw error
      })
      .then(() => ensuredCollections.add(collectionName))
      .finally(() => creationPromises.delete(collectionName))
    creationPromises.set(collectionName, creationPromise)
    return creationPromise
  }

  const runWithCollection = async (collectionName, operation) => {
    try {
      return await operation(db.collection(collectionName))
    } catch (error) {
      if (!isMissingCollectionError(error)) throw error
      ensuredCollections.delete(collectionName)
      await ensureCollection(collectionName)
      return operation(db.collection(collectionName))
    }
  }

  return { ensureCollection, runWithCollection }
}

const normalizeTimestamp = value => {
  const numeric = Number(value)
  return Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : 0
}

const toPublicConfig = config => ({
  enabled: config?.enabled === true,
  qrCodeUrl: typeof config?.qrCodeUrl === 'string' ? config.qrCodeUrl : '',
  expiresAt: normalizeTimestamp(config?.expiresAt),
  updatedAt: normalizeTimestamp(config?.updatedAt)
})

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

const normalizeExpiryForEnable = value => {
  if (value === undefined) return 0
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

const isConfigUsableForEnable = (config, now) => {
  const qrCodeUrl = typeof config?.qrCodeUrl === 'string' ? config.qrCodeUrl.trim() : ''
  const expiresAt = normalizeExpiryForEnable(config?.expiresAt)
  if (!isValidQrCodeUrl(qrCodeUrl) || expiresAt == null) return false
  return expiresAt === 0 || expiresAt > now
}

const parseImageBase64 = imageBase64 => {
  if (typeof imageBase64 !== 'string') throw new AdminError('INVALID_ARGUMENT', '二维码图片数据无效')
  const text = imageBase64.trim()
  if (!text) throw new AdminError('INVALID_ARGUMENT', '二维码图片数据无效')
  if (/^https?:\/\//i.test(text) || /^cloud:\/\//i.test(text)) {
    throw new AdminError('INVALID_ARGUMENT', '二维码图片必须由管理员上传原始图片')
  }

  const dataUrlMatch = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(text)
  const rawBase64 = dataUrlMatch ? dataUrlMatch[2] : text
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(rawBase64) || rawBase64.length % 4 === 1) {
    throw new AdminError('INVALID_ARGUMENT', '二维码图片数据无效')
  }
  if (rawBase64.length > MAX_BASE64_LENGTH) {
    throw new AdminError('INVALID_ARGUMENT', '二维码图片大小不能超过512KB')
  }

  let fileContent
  try {
    fileContent = Buffer.from(rawBase64, 'base64')
  } catch (error) {
    throw new AdminError('INVALID_ARGUMENT', '二维码图片数据无效')
  }
  if (!fileContent.length || fileContent.length > MAX_IMAGE_BYTES) {
    throw new AdminError('INVALID_ARGUMENT', '二维码图片大小不能超过512KB')
  }
  if (fileContent.toString('base64').replace(/=+$/g, '') !== rawBase64.replace(/=+$/g, '')) {
    throw new AdminError('INVALID_ARGUMENT', '二维码图片数据无效')
  }

  const ext = detectImageExtension(fileContent)
  if (!ext) throw new AdminError('INVALID_ARGUMENT', '二维码图片仅支持 PNG、JPEG 或 WEBP')
  if (dataUrlMatch) {
    const declared = dataUrlMatch[1].toLowerCase() === 'jpg' ? 'jpeg' : dataUrlMatch[1].toLowerCase()
    const detected = ext === 'jpg' ? 'jpeg' : ext
    if (declared !== detected) throw new AdminError('INVALID_ARGUMENT', '二维码图片类型与内容不一致')
  }
  return { fileContent, ext }
}

const detectImageExtension = buffer => {
  if (buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a) return 'png'
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg'
  if (buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  return ''
}

const createInitialConfig = updatedAt => ({
  _id: COMMUNITY_GROUP_CONFIG_ID,
  enabled: false,
  qrCodeUrl: '',
  expiresAt: 0,
  updatedAt
})

const createCommunityGroupAdminService = ({ db, cloud, now = () => Date.now() }) => {
  if (!db?.collection) throw new Error('db is required')
  if (!cloud?.uploadFile) throw new Error('cloud.uploadFile is required')

  const { ensureCollection, runWithCollection } = createCollectionGuard(db)

  const readConfig = async () => {
    try {
      return await runWithCollection(COMMUNITY_GROUP_COLLECTION, async collection => {
        const result = await collection.doc(COMMUNITY_GROUP_CONFIG_ID).get()
        return result?.data || null
      })
    } catch (error) {
      if (isMissingCollectionError(error) || isMissingDocumentError(error)) return null
      throw error
    }
  }

  const ensureConfigDocument = async (updatedAt, ensureCollectionFirst = false) => {
    if (ensureCollectionFirst) await ensureCollection(COMMUNITY_GROUP_COLLECTION)
    try {
      await db.collection(COMMUNITY_GROUP_COLLECTION).add({
        data: createInitialConfig(updatedAt)
      })
    } catch (error) {
      if (!isDuplicateDocumentError(error)) throw error
    }
  }

  const patchConfig = async data => {
    const updateConfig = async () => runWithCollection(COMMUNITY_GROUP_COLLECTION, collection => (
      collection.doc(COMMUNITY_GROUP_CONFIG_ID).update({ data })
    ))

    try {
      const result = await updateConfig()
      if (result?.stats && Number(result.stats.updated) === 0) {
        await ensureConfigDocument(data.updatedAt || now())
        await updateConfig()
      }
    } catch (error) {
      if (!isMissingCollectionError(error) && !isMissingDocumentError(error)) throw error
      await ensureConfigDocument(data.updatedAt || now(), isMissingCollectionError(error))
      const result = await updateConfig()
      if (result?.stats && Number(result.stats.updated) === 0) {
        throw new AdminError('INTERNAL_ERROR', '运营配置保存失败')
      }
    }
    const config = await readConfig()
    if (!config) throw new AdminError('INTERNAL_ERROR', '运营配置保存失败')
    return toPublicConfig(config)
  }

  const getCommunityGroupConfig = async () => toPublicConfig(await readConfig())

  const uploadCommunityGroupQr = async (data = {}) => {
    const { fileContent, ext } = parseImageBase64(data?.imageBase64)
    const hash = crypto.createHash('sha256').update(fileContent).digest('hex')
    const cloudPath = `community/qr/${hash}.${ext}`
    const uploadResult = await cloud.uploadFile({ cloudPath, fileContent })
    const qrCodeUrl = typeof uploadResult?.fileID === 'string' ? uploadResult.fileID : ''
    if (!qrCodeUrl) throw new AdminError('INTERNAL_ERROR', '二维码图片上传失败')
    return patchConfig({
      qrCodeUrl,
      expiresAt: 0,
      updatedAt: now()
    })
  }

  const setCommunityGroupEnabled = async (data = {}) => {
    if (typeof data?.enabled !== 'boolean') throw new AdminError('INVALID_ARGUMENT', '启停参数无效')
    if (data.enabled) {
      const config = await readConfig()
      if (!isConfigUsableForEnable(config, now())) {
        throw new AdminError('INVALID_ARGUMENT', '启用前请先上传有效群二维码')
      }
    }
    return patchConfig({
      enabled: data.enabled,
      updatedAt: now()
    })
  }

  return {
    getCommunityGroupConfig,
    uploadCommunityGroupQr,
    setCommunityGroupEnabled
  }
}

module.exports = {
  COMMUNITY_GROUP_COLLECTION,
  COMMUNITY_GROUP_CONFIG_ID,
  MAX_BASE64_LENGTH,
  MAX_IMAGE_BYTES,
  createCommunityGroupAdminService,
  detectImageExtension,
  isConfigUsableForEnable,
  isValidQrCodeUrl,
  isMissingCollectionError,
  isMissingDocumentError,
  parseImageBase64,
  toPublicConfig
}
