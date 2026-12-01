'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  LOCATION_REQUEST_COLLECTION,
  createLocationRequestService,
  normalizeForKey,
  validateLocationRequest
} = require('../server/yunhaiPointManager/locationRequestService')

const createMemoryDatabase = () => {
  let collectionExists = false
  let createCollectionCalls = 0
  const documents = new Map()
  const missingCollectionError = () => Object.assign(new Error('database collection not exists'), { errCode: -502005 })
  const duplicateDocumentError = () => Object.assign(new Error('document already exists'), { errCode: -502001 })
  const assertCollection = name => {
    assert.equal(name, LOCATION_REQUEST_COLLECTION)
    if (!collectionExists) throw missingCollectionError()
  }

  const db = {
    serverDate: () => new Date('2026-10-02T00:00:00.000Z'),
    createCollection: async name => {
      assert.equal(name, LOCATION_REQUEST_COLLECTION)
      createCollectionCalls += 1
      collectionExists = true
    },
    collection: name => ({
      add: async ({ data }) => {
        assertCollection(name)
        if (documents.has(data._id)) throw duplicateDocumentError()
        documents.set(data._id, data)
        return { _id: data._id }
      }
    })
  }

  return {
    db,
    documents,
    getCreateCollectionCalls: () => createCollectionCalls
  }
}

test('地点申请会 trim 入参并校验必填与长度', async () => {
  assert.equal(normalizeForKey(' 浙江省 杭州市 '), '浙江省杭州市')
  assert.deepEqual(validateLocationRequest({ provinceCity: '', placeName: '大明山' }), {
    valid: false,
    errMsg: '请填写省市和地点/景区名'
  })
  assert.equal(validateLocationRequest({
    provinceCity: '浙江省杭州市'.repeat(8),
    placeName: '大明山'
  }).valid, false)
  assert.equal(validateLocationRequest({
    provinceCity: '浙江省杭州市',
    placeName: '大明山'.repeat(25)
  }).valid, false)

  const memory = createMemoryDatabase()
  const service = createLocationRequestService(memory.db)
  const response = await service.submit({ provinceCity: ' 浙江省杭州市 ', placeName: ' 临安大明山 ' }, {})

  assert.equal(response.success, false)
  assert.match(response.errMsg, /用户身份/)
  assert.equal(memory.documents.size, 0)
})

test('首次提交地点申请会自动建表并写入 pending 记录', async () => {
  const memory = createMemoryDatabase()
  const service = createLocationRequestService(memory.db)
  const response = await service.submit({
    provinceCity: ' 浙江省杭州市 ',
    placeName: ' 临安大明山 ',
    source: 'search'
  }, { OPENID: 'openid_user_1' })

  assert.equal(response.success, true)
  assert.equal(response.data.status, 'created')
  assert.equal(response.data.duplicate, false)
  assert.equal(memory.getCreateCollectionCalls(), 1)
  assert.equal(memory.documents.size, 1)

  const record = memory.documents.get(response.data.requestId)
  assert.equal(record.openid, 'openid_user_1')
  assert.equal(record.provinceCity, '浙江省杭州市')
  assert.equal(record.placeName, '临安大明山')
  assert.equal(record.normalizedProvinceCity, '浙江省杭州市')
  assert.equal(record.normalizedPlaceName, '临安大明山')
  assert.equal(record.status, 'pending')
  assert.equal(record.source, 'search')
  assert.ok(record.createdAt instanceof Date)
})

test('同一用户同一归一化地点重复提交幂等，不新增记录', async () => {
  const memory = createMemoryDatabase()
  const service = createLocationRequestService(memory.db)

  const first = await service.submit({
    provinceCity: '浙江省 杭州市',
    placeName: '临安 大明山'
  }, { OPENID: 'openid_user_1' })
  const second = await service.submit({
    provinceCity: ' 浙江省杭州市 ',
    placeName: ' 临安大明山 '
  }, { OPENID: 'openid_user_1' })

  assert.equal(first.success, true)
  assert.equal(second.success, true)
  assert.equal(first.data.requestId, second.data.requestId)
  assert.equal(second.data.status, 'duplicate')
  assert.equal(second.data.duplicate, true)
  assert.equal(memory.documents.size, 1)
})

test('不同用户提交同一地点会分别记录', async () => {
  const memory = createMemoryDatabase()
  const service = createLocationRequestService(memory.db)

  const first = await service.submit({
    provinceCity: '四川省雅安市',
    placeName: '牛背山北坡'
  }, { OPENID: 'openid_user_1' })
  const second = await service.submit({
    provinceCity: '四川省雅安市',
    placeName: '牛背山北坡'
  }, { OPENID: 'openid_user_2' })

  assert.equal(first.success, true)
  assert.equal(second.success, true)
  assert.notEqual(first.data.requestId, second.data.requestId)
  assert.equal(memory.documents.size, 2)
})
