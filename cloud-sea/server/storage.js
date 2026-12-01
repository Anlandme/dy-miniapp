async function uploadFile({ cloudPath, fileContent }) {
  const { TosClient } = require('@volcengine/tos-sdk')
  const { TOS_ACCESS_KEY_ID, TOS_SECRET_ACCESS_KEY, TOS_REGION, TOS_ENDPOINT, TOS_BUCKET } = process.env
  if (!TOS_BUCKET || !TOS_ACCESS_KEY_ID || !TOS_SECRET_ACCESS_KEY || !TOS_ENDPOINT || !TOS_REGION) {
    throw new Error('尚未配置抖音云对象存储')
  }
  const storage = new TosClient({ accessKeyId: TOS_ACCESS_KEY_ID, accessKeySecret: TOS_SECRET_ACCESS_KEY,
    region: TOS_REGION, endpoint: TOS_ENDPOINT })
  await storage.putObject({ bucket: TOS_BUCKET, key: cloudPath, body: fileContent })
  return { fileID: 'cloud://' + cloudPath }
}
module.exports = { uploadFile }
