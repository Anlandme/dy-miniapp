'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  MEMBERSHIP_COLLECTION,
  THIRD_DAY_AD_DURATION_MS,
  createMembershipService,
  formatChinaDateTime
} = require('../server/yunhaiMember/membershipService')
const REFERRAL_CODE_COLLECTION = 'yunhai_referral_codes'
const REFERRAL_CLAIM_COLLECTION = 'yunhai_referral_claims'

const cloneRecord = record => record && { ...record }

const createMemoryDb = (initialCollections = {}) => {
  const collections = new Map()
  const writes = []

  Object.entries(initialCollections).forEach(([collectionName, records]) => {
    collections.set(collectionName, new Map(
      Object.entries(records).map(([id, record]) => [id, cloneRecord(record)])
    ))
  })

  const getCollectionRecords = name => {
    if (!collections.has(name)) collections.set(name, new Map())
    return collections.get(name)
  }

  const collection = name => ({
    doc: id => ({
      get: async () => {
        const record = getCollectionRecords(name).get(id)
        if (!record) throw new Error('document not found')
        return { data: cloneRecord(record) }
      },
      set: async ({ data }) => {
        getCollectionRecords(name).set(id, cloneRecord(data))
        writes.push({ collection: name, id, type: 'set', data: cloneRecord(data) })
        return { updated: 1 }
      },
      update: async ({ data }) => {
        const records = getCollectionRecords(name)
        const record = records.get(id)
        if (!record) throw new Error('document not found')
        records.set(id, { ...record, ...data })
        writes.push({ collection: name, id, type: 'update', data: cloneRecord(data) })
        return { updated: 1 }
      }
    })
  })

  const db = { collection, runTransaction: work => work({ collection }) }

  return {
    db,
    writes,
    getRecord: (collectionName, id) => cloneRecord(getCollectionRecords(collectionName).get(id))
  }
}

test('新版激励视频按 openid 写入24小时第三天权益且不创建分享码', async () => {
  const now = Date.UTC(2026, 7, 18, 12)
  const fake = createMemoryDb()
  const service = createMembershipService(fake.db, () => now)

  const status = await service.unlockThirdDay('openid_test_user')
  const member = fake.getRecord(MEMBERSHIP_COLLECTION, 'openid_test_user')

  assert.deepEqual(status, {
    openid: 'openid_test_user',
    isMember: false,
    thirdDayAdExpireAt: now + THIRD_DAY_AD_DURATION_MS,
    memberExpireAt: 0,
    memberExpireAtText: ''
  })
  assert.equal(member.isMember, false)
  assert.equal(member.thirdDayAdExpireAt.getTime(), now + THIRD_DAY_AD_DURATION_MS)
  assert.equal(member.memberExpireAt, null)
  assert.equal(member.memberSource, undefined)
  assert.equal(member.referralCode, undefined)
  assert.equal(fake.writes.some(write => write.collection === REFERRAL_CODE_COLLECTION), false)
  assert.equal(fake.writes.some(write => write.collection === REFERRAL_CLAIM_COLLECTION), false)
})

test('新版激励视频开通不会清理已有邀请和支付元数据', async () => {
  const now = Date.UTC(2026, 7, 18, 12)
  const referralCode = 'historical-referral-code'
  const oldRewardDate = new Date(now - 60_000)
  const fake = createMemoryDb({
    [MEMBERSHIP_COLLECTION]: {
      openid_with_history: {
        openid: 'openid_with_history',
        isMember: false,
        memberExpireAt: new Date(now - 1),
        referralCode,
        referralRewardCount: 2,
        lastReferralRewardAt: oldRewardDate,
        lastPaidOrderNo: 'paid-order-existing'
      }
    }
  })
  const service = createMembershipService(fake.db, () => now)

  await service.unlockThirdDay('openid_with_history')
  const member = fake.getRecord(MEMBERSHIP_COLLECTION, 'openid_with_history')

  assert.equal(member.isMember, false)
  assert.equal(member.thirdDayAdExpireAt.getTime(), now + THIRD_DAY_AD_DURATION_MS)
  assert.equal(member.memberSource, undefined)
  assert.equal(member.referralCode, referralCode)
  assert.equal(member.referralRewardCount, 2)
  assert.equal(member.lastReferralRewardAt, oldRewardDate)
  assert.equal(member.lastPaidOrderNo, 'paid-order-existing')
})

test('新版查询只把未过期记录识别为有效权益并保留历史邀请元数据', async () => {
  const now = Date.UTC(2026, 7, 18, 12)
  const referralCode = 'historical-referral-code'
  const oldRewardDate = new Date(now - 60_000)
  const fake = createMemoryDb({
    [MEMBERSHIP_COLLECTION]: {
      openid_active: {
        openid: 'openid_active',
        isMember: true,
        memberExpireAt: new Date(now + 60_000),
        referralCode,
        referralRewardCount: 3,
        lastReferralRewardAt: oldRewardDate,
        lastPaidOrderNo: 'paid-order-existing'
      }
    }
  })
  const service = createMembershipService(fake.db, () => now)

  const status = await service.getMembershipStatus('openid_active')
  const member = fake.getRecord(MEMBERSHIP_COLLECTION, 'openid_active')

  assert.deepEqual(status, {
    openid: 'openid_active',
    isMember: true,
    memberExpireAt: now + 60_000,
    memberExpireAtText: '2026-08-18 20:01:00',
    thirdDayAdExpireAt: 0
  })
  assert.equal(member.memberExpireAtText, '2026-08-18 20:01:00')
  assert.equal(member.referralCode, referralCode)
  assert.equal(member.referralRewardCount, 3)
  assert.equal(member.lastReferralRewardAt, oldRewardDate)
  assert.equal(member.lastPaidOrderNo, 'paid-order-existing')
  assert.equal(fake.writes.some(write => write.collection === REFERRAL_CODE_COLLECTION), false)
})

test('新版权益到期后查询会把 isMember 更新为 false 且不清历史字段', async () => {
  const now = Date.UTC(2026, 7, 18, 12)
  const referralCode = 'historical-referral-code'
  const fake = createMemoryDb({
    [MEMBERSHIP_COLLECTION]: {
      openid_expired: {
        openid: 'openid_expired',
        isMember: true,
        memberExpireAt: new Date(now - 1),
        referralCode,
        referralRewardCount: 1
      }
    }
  })
  const service = createMembershipService(fake.db, () => now)

  const status = await service.getMembershipStatus('openid_expired')
  const member = fake.getRecord(MEMBERSHIP_COLLECTION, 'openid_expired')

  assert.equal(status.isMember, false)
  assert.equal(member.isMember, false)
  assert.equal(member.referralCode, referralCode)
  assert.equal(member.referralRewardCount, 1)
})

test('新版没有权益记录时只创建基础会员记录', async () => {
  const fake = createMemoryDb()
  const service = createMembershipService(fake.db, () => 1000)

  assert.deepEqual(await service.getMembershipStatus('openid_new'), {
    openid: 'openid_new',
    isMember: false,
    memberExpireAt: 0,
    memberExpireAtText: '',
    thirdDayAdExpireAt: 0
  })
  assert.deepEqual(fake.getRecord(MEMBERSHIP_COLLECTION, 'openid_new'), {
    openid: 'openid_new',
    isMember: false,
    memberExpireAt: null,
    memberExpireAtText: '',
    memberUpdatedAt: new Date(1000)
  })
  assert.equal(fake.writes.some(write => write.collection === REFERRAL_CODE_COLLECTION), false)
})

test('新版集合不存在时只自动创建会员集合', async () => {
  const existingCollections = new Set()
  const createdCollections = []
  const recordsByCollection = new Map()
  const getRecords = collectionName => {
    if (!recordsByCollection.has(collectionName)) recordsByCollection.set(collectionName, new Map())
    return recordsByCollection.get(collectionName)
  }
  const db = {
    runTransaction: work => work(db),
    createCollection: async collectionName => {
      createdCollections.push(collectionName)
      existingCollections.add(collectionName)
    },
    collection: collectionName => ({
      doc: id => ({
        get: async () => {
          if (!existingCollections.has(collectionName)) {
            const error = new Error(`database collection not exists: ${collectionName}`)
            error.errCode = -502005
            throw error
          }
          if (!getRecords(collectionName).has(id)) throw new Error('document not found')
          return { data: cloneRecord(getRecords(collectionName).get(id)) }
        },
        set: async ({ data }) => {
          if (!existingCollections.has(collectionName)) throw new Error('database collection not exists')
          getRecords(collectionName).set(id, cloneRecord(data))
        },
        update: async ({ data }) => {
          getRecords(collectionName).set(id, { ...getRecords(collectionName).get(id), ...data })
        }
      })
    })
  }
  const service = createMembershipService(db, () => 1000)

  assert.deepEqual(await service.getMembershipStatus('openid_first_user'), {
    openid: 'openid_first_user',
    isMember: false,
    memberExpireAt: 0,
    memberExpireAtText: '',
    thirdDayAdExpireAt: 0
  })
  assert.deepEqual(createdCollections, [MEMBERSHIP_COLLECTION])
  assert.equal(getRecords(MEMBERSHIP_COLLECTION).get('openid_first_user').openid, 'openid_first_user')
})

test('新版会员服务不再暴露邀请奖励接口', () => {
  const fake = createMemoryDb()
  const service = createMembershipService(fake.db, () => 1000)

  assert.equal(service.claimReferralReward, undefined)
  assert.equal('REFERRAL_REWARD_DAYS' in require('../server/yunhaiMember/membershipService'), false)
})

test('人类可读过期时间固定使用北京时间年月日时分秒', () => {
  assert.equal(formatChinaDateTime(Date.UTC(2026, 0, 2, 3, 4, 5)), '2026-01-02 11:04:05')
  assert.equal(formatChinaDateTime(0), '')
})

test('旧广告按剩余时间解锁第三天，重复回调不会延期或改写付费会员', async () => {
  let time = 1000
  const fake = createMemoryDb({ [MEMBERSHIP_COLLECTION]: {
    oldAd: { memberSource: 'rewarded_video', isMember: true, memberExpireAt: 5000 },
    paid: { memberSource: 'virtual_payment', isMember: true, memberExpireAt: 90000 }
  } })
  const service = createMembershipService(fake.db, () => time)
  const ad = await service.unlockThirdDay('oldAd')
  assert.deepEqual([ad.isMember, ad.memberExpireAt, ad.thirdDayAdExpireAt], [false, 0, 5000])
  time = 5000
  assert.equal((await service.getMembershipStatus('oldAd')).thirdDayAdExpireAt, 0)
  const fresh = await service.unlockThirdDay('oldAd')
  time++
  assert.deepEqual(await service.unlockThirdDay('oldAd'), fresh)
  const paid = await service.unlockThirdDay('paid')
  assert.deepEqual([paid.isMember, paid.memberExpireAt, paid.thirdDayAdExpireAt], [true, 90000, 0])
  assert.equal(fake.getRecord(MEMBERSHIP_COLLECTION, 'paid').memberSource, 'virtual_payment')
})
