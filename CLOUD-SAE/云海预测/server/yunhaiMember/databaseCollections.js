'use strict'

/**
 * @file databaseCollections 集合守卫
 * @module yunhaiMember/databaseCollections
 * @description
 * 给 yunhaiMember 的 membershipService 提供集合自动创建与缺失守卫能力，
 * 让云函数在首次部署后访问未建好的集合时不会直接报错。
 *
 * 主要导出：
 * - isMissingCollectionError / isExistingCollectionError：识别微信云开发 SDK
 *   返回的集合不存在 / 已存在错误（覆盖 errCode 与多语言错误文案）。
 * - createCollectionGuard(db)：返回 { ensureCollection, runWithCollection }。
 *   ensureCollection 用 Map 缓存进行中的创建 Promise，避免并发触发重复创建。
 *   runWithCollection 在缺失错误时自动建表后重试一次操作。
 */

const errorText = error => String(error?.errMsg || error?.message || error || '')

/**
 * 判断错误是否为"集合不存在"。覆盖 errCode=-502005 与多语言错误文案。
 * @param {*} error - 数据库 SDK 抛出的错误
 * @returns {boolean}
 */
const isMissingCollectionError = error => (
  Number(error?.errCode) === -502005 ||
  /collection not exists|Db or Table not exist|DATABASE_COLLECTION_NOT_EXIST|database collection not exists/i.test(errorText(error))
)

/**
 * 判断错误是否为"集合已存在"（并发创建时可能命中），用于忽略无害错误。
 * @param {*} error - 数据库 SDK 抛出的错误
 * @returns {boolean}
 */
const isExistingCollectionError = error => (
  /already[\s_-]*exist|existed|ResourceExist|Table exist|COLLECTION_ALREADY_EXIST|DATABASE_COLLECTION_ALREADY_EXIST|已存在/i.test(errorText(error))
)

/**
 * 创建集合守卫工厂。
 * @param {Object} db - wx-server-sdk database 实例
 * @returns {{ensureCollection: Function, runWithCollection: Function}}
 */
const createCollectionGuard = db => {
  // 并发场景下同一个集合可能被多次请求建表：用 Map 缓存进行中的 Promise 做去重，
  // 避免并发创建触发"集合已存在"错误。Set 记录已成功创建的集合做快速短路。
  const creationPromises = new Map()
  const ensuredCollections = new Set()

  /**
   * 确保集合存在；若 SDK 不支持自动建表则抛错，由调用方决定降级策略。
   * @param {string} collectionName - 集合名
   * @returns {Promise<void>}
   */
  const ensureCollection = async collectionName => {
    if (ensuredCollections.has(collectionName)) return
    if (creationPromises.has(collectionName)) return creationPromises.get(collectionName)
    if (typeof db?.createCollection !== 'function') {
      throw new Error(`数据库集合 ${collectionName} 不存在，且当前 SDK 不支持自动创建`)
    }

    const creationPromise = db.createCollection(collectionName)
      .catch(error => {
        // 并发创建可能命中"已存在"错误，这是无害的，吞掉即可。
        if (!isExistingCollectionError(error)) throw error
      })
      .then(() => ensuredCollections.add(collectionName))
      .finally(() => creationPromises.delete(collectionName))
    creationPromises.set(collectionName, creationPromise)
    return creationPromise
  }

  /**
   * 在指定集合上执行操作；遇到"集合不存在"错误时自动建表后重试一次。
   * @param {string} collectionName - 集合名
   * @param {(collection: Object) => Promise<*>} operation - 接收 collection 引用的异步操作
   * @returns {Promise<*>} 操作返回值
   */
  const runWithCollection = async (collectionName, operation) => {
    try {
      return await operation(db.collection(collectionName))
    } catch (error) {
      if (!isMissingCollectionError(error)) throw error
      // 集合缺失：清掉缓存，建表后再跑一次原操作。
      ensuredCollections.delete(collectionName)
      await ensureCollection(collectionName)
      return operation(db.collection(collectionName))
    }
  }

  return { ensureCollection, runWithCollection }
}

module.exports = {
  createCollectionGuard,
  isExistingCollectionError,
  isMissingCollectionError
}
