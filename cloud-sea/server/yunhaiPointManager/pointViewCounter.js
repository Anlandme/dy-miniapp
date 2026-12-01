'use strict'

/**
 * @file pointViewCounter 观测点查看次数累计
 * @module yunhaiPointManager/pointViewCounter
 * @description
 * 被 yunhaiPointManager/index.js 的 incrementObservationPointView 调用，给指定观测点
 * 原子自增 viewCount。设计上的关键点是并发安全：观测点首次被查看时，数据库里
 * 还没有这条文档，多个并发请求都会判定"文档不存在"并尝试 add，必然会有一个成功
 * 其它撞主键冲突。这里用 "先 update，未命中再 add，add 冲突再回退 update" 的
 * 三段式策略，确保并发场景下 viewCount 不会被覆盖丢失、也不会创建多份文档。
 */

const { createCollectionGuard } = require('./databaseCollections')

const POINT_VIEW_COLLECTION = 'yunhai_point_views'
const errorText = error => String(error?.errMsg || error?.message || error || '')
/**
 * 判断错误是否为"文档不存在"。覆盖 errCode=-502004 与多语言错误文案。
 * 用于判定 update 没有命中任何文档（首次查看场景）。
 */
const isMissingDocumentError = error => (
  Number(error?.errCode) === -502004 ||
  /document.*(?:not found|not exist)|DOCUMENT_NOT_FOUND|不存在/i.test(errorText(error))
)
/**
 * 判断错误是否为"主键冲突 / 文档已存在"。覆盖 errCode=-502001 与多语言文案。
 * 用于并发首次查看时多个请求同时 add 同一 pointId 的场景。
 */
const isDuplicateDocumentError = error => (
  Number(error?.errCode) === -502001 ||
  /duplicate|already[\s_-]*exist|DOCUMENT_ALREADY_EXIST|主键.*存在/i.test(errorText(error))
)
/**
 * 从 update 响应里取实际更新的文档数，用于判断 update 是否命中。
 * 不同 SDK 版本字段位置不同，按优先级回退。
 */
const updatedDocumentCount = response => Number(
  response?.stats?.updated ?? response?.updated ?? response?.stats?.matched ?? 0
)

/**
 * 创建查看计数器实例。
 * @param {Object} db - wx-server-sdk database 实例
 * @returns {{increment: Function}}
 * @throws {Error} 当前 SDK 不支持 collection / command.inc 时抛出
 */
const createPointViewCounter = db => {
  if (!db?.collection || !db?.command?.inc) throw new Error('当前数据库 SDK 不支持地点查看计数')
  const { runWithCollection } = createCollectionGuard(db)

  // 优先使用 db.serverDate()，让数据库自己写服务端时间，避免云函数机器时钟偏差。
  const timestamp = () => typeof db.serverDate === 'function' ? db.serverDate() : new Date()

  /**
   * 用原子操作 command.inc(1) 给已存在的文档自增 viewCount。
   * 同时刷 name/province/region（防止后期改名），返回响应用于判断是否命中。
   */
  const incrementExisting = (collection, point) => collection.doc(point.pointId).update({
    data: {
      name: point.name,
      province: point.province || '',
      region: point.region || '',
      viewCount: db.command.inc(1),
      lastViewedAt: timestamp()
    }
  })

  /**
   * 累计查看次数（并发安全）。
   *
   * 流程：
   * 1. 先尝试 update 已有文档；命中（updated>0）直接返回。
   * 2. 未命中说明文档不存在（首次查看），尝试 add 创建初始文档（viewCount=1）。
   * 3. add 撞主键冲突说明被并发请求抢先创建，回退再 update 一次完成自增。
   *
   * 这样无论多少并发首次查看同一观测点，都不会丢计数或创建重复文档。
   * @param {Object} point - 观测点（必须含 pointId / name / province / region）
   * @returns {Promise<{pointId: string}>}
   */
  const increment = async point => {
    let updateResponse
    try {
      updateResponse = await runWithCollection(
        POINT_VIEW_COLLECTION,
        collection => incrementExisting(collection, point)
      )
    } catch (error) {
      // 文档不存在错误吞掉，下面走 add 分支；其它错误向上抛。
      if (!isMissingDocumentError(error)) throw error
    }

    // 命中已有文档：计数已自增，直接返回。
    if (updatedDocumentCount(updateResponse) > 0) return { pointId: point.pointId }

    try {
      await runWithCollection(POINT_VIEW_COLLECTION, collection => collection.add({
        data: {
          _id: point.pointId,
          pointId: point.pointId,
          name: point.name,
          province: point.province || '',
          region: point.region || '',
          viewCount: 1,
          createdAt: timestamp(),
          lastViewedAt: timestamp()
        }
      }))
    } catch (error) {
      // 并发首次查看：另一个请求抢先 add 了同主键文档，回退再 update 一次完成自增。
      if (!isDuplicateDocumentError(error)) throw error
      await runWithCollection(
        POINT_VIEW_COLLECTION,
        collection => incrementExisting(collection, point)
      )
    }

    return { pointId: point.pointId }
  }

  return { increment }
}

module.exports = {
  POINT_VIEW_COLLECTION,
  createPointViewCounter,
  isDuplicateDocumentError,
  isMissingDocumentError
}
