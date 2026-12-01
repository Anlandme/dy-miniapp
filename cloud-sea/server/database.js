const { MongoClient } = require('mongodb')
let client
function connection() {
  if (!process.env.MONGODB_URI) throw new Error('尚未配置 MongoDB 连接')
  if (!client) client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 })
  return client
}
function database() { return connection().db(process.env.MONGODB_DB || 'cloudsea') }
async function transaction(fn) {
  return connection().withSession(session => session.withTransaction(() => fn(session)))
}
const increment = Symbol('increment')

// 为地点、会员与管理服务提供统一的 MongoDB 文档接口。
function documents(session) {
  const options = session ? { session } : {}
  return {
    command: { inc: value => ({ [increment]: value }) },
    serverDate: () => new Date(),
    runTransaction: fn => transaction(active => fn(documents(active))),
    createCollection: name => database().createCollection(name),
    collection(name) {
      const records = database().collection(name)
      return {
        add: ({ data }) => records.insertOne(data, options),
        where(filter) {
          return {
            limit(n) { return { get: async () => ({ data: await records.find(filter, options).limit(n).toArray() }) } }
          }
        },
        doc(_id) {
          return {
            get: async () => ({ data: await records.findOne({ _id }, options) }),
            set: ({ data }) => records.replaceOne({ _id }, { ...data, _id }, { ...options, upsert: true }),
            async update({ data }) {
              const fields = {}, counts = {}
              for (const [key, value] of Object.entries(data)) {
                if (value && value[increment] !== undefined) counts[key] = value[increment]
                else fields[key] = value
              }
              const change = {}
              if (Object.keys(fields).length) change.$set = fields
              if (Object.keys(counts).length) change.$inc = counts
              const result = await records.updateOne({ _id }, change, options)
              return { stats: { updated: result.matchedCount } }
            }
          }
        }
      }
    }
  }
}
module.exports = { db: documents(), database, transaction, close: async () => client?.close() }
