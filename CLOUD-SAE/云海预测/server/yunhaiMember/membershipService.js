'use strict'

const { createCollectionGuard, isMissingCollectionError } = require('./databaseCollections')

const MEMBERSHIP_COLLECTION = 'yunhai_memberships'
const THIRD_DAY_AD_DURATION_MS = 24 * 60 * 60 * 1000
const CHINA_TIME_OFFSET_MS = 8 * 60 * 60 * 1000

/**
 * 把 Date / 时间戳 / 时间字符串统一规整为毫秒时间戳。
 * 用于兼容数据库里可能存放为 Date、数字或字符串的会员到期时间字段。
 * @param {*} value - 待转换的时间值
 * @returns {number} 毫秒时间戳；无法识别时返回 0
 */
const toTimestamp = value => {
  if (value instanceof Date) return value.getTime()
  const timestamp = Number(value)
  if (Number.isFinite(timestamp)) return timestamp
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

const isMissingDocumentError = error => /not found|not exist|不存在/i.test(String(error?.message || error || ''))

/**
 * 把时间戳格式化为东八区（中国时区）"YYYY-MM-DD HH:mm:ss" 字符串。
 * 因为云函数运行环境时区为 UTC，前端展示会员到期时间需要北京时间。
 * @param {number} timestamp - 毫秒时间戳
 * @returns {string} 格式化后的北京时间字符串；输入无效时返回空串
 */
const formatChinaDateTime = timestamp => {
  if (!Number.isFinite(Number(timestamp)) || Number(timestamp) <= 0) return ''
  const date = new Date(Number(timestamp) + CHINA_TIME_OFFSET_MS)
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  const hour = String(date.getUTCHours()).padStart(2, '0')
  const minute = String(date.getUTCMinutes()).padStart(2, '0')
  const second = String(date.getUTCSeconds()).padStart(2, '0')
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`
}

// 旧广告记录的剩余时间用于第三天。其他既有会员继续沿用原有效期。
function membershipStatus(openid, record, time) {
  const legacyAd = record.memberSource === 'rewarded_video'
  const expiry = toTimestamp(record.memberExpireAt)
  const memberExpireAt = legacyAd ? 0 : expiry
  const thirdDayAdExpireAt = Math.max(toTimestamp(record.thirdDayAdExpireAt),
    legacyAd && record.isMember ? expiry : 0)
  return {
    openid,
    isMember: record.isMember === true && memberExpireAt > time,
    memberExpireAt,
    memberExpireAtText: formatChinaDateTime(memberExpireAt),
    thirdDayAdExpireAt: thirdDayAdExpireAt > time ? thirdDayAdExpireAt : 0
  }
}

const createMembershipService = (db, now = () => Date.now()) => {
  const { runWithCollection } = createCollectionGuard(db)

  // 与支付发货共用记录，事务避免首次建档、广告解锁或到期修正覆盖同时到账的会员。
  async function syncStatus(openid, grantThirdDay) {
    if (!openid) throw new Error('无法识别当前用户')
    const result = await runWithCollection(MEMBERSHIP_COLLECTION, () => db.runTransaction(async tx => {
      const ref = tx.collection(MEMBERSHIP_COLLECTION).doc(openid)
      let record
      try {
        record = (await ref.get()).data
      } catch (error) {
        if (isMissingCollectionError(error) || !isMissingDocumentError(error)) throw error
      }
      const time = now()
      const changes = {}
      if (!record) {
        Object.assign(changes, { openid, isMember: false, memberExpireAt: null, memberExpireAtText: '' })
      } else {
        const expiry = toTimestamp(record.memberExpireAt)
        if (record.isMember && expiry <= time) changes.isMember = false
        const expiryText = formatChinaDateTime(expiry)
        if (record.memberExpireAtText !== expiryText) changes.memberExpireAtText = expiryText
      }
      const status = membershipStatus(openid, record || {}, time)
      if (grantThirdDay && !status.isMember && !status.thirdDayAdExpireAt) {
        status.thirdDayAdExpireAt = time + THIRD_DAY_AD_DURATION_MS
        changes.thirdDayAdExpireAt = new Date(status.thirdDayAdExpireAt)
      }
      if (Object.keys(changes).length) {
        changes.memberUpdatedAt = new Date(time)
        if (record) await ref.update({ data: changes })
        else await ref.set({ data: changes })
      }
      return status
    }))
    return result.result || result
  }

  return {
    getMembershipStatus: openid => syncStatus(openid, false),
    unlockThirdDay: openid => syncStatus(openid, true)
  }
}

module.exports = {
  MEMBERSHIP_COLLECTION,
  THIRD_DAY_AD_DURATION_MS,
  createMembershipService,
  formatChinaDateTime,
  toTimestamp
}
