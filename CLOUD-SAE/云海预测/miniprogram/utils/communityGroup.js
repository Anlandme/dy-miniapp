const cloud = require('./cloud')
/** 公开群二维码统一下载为本地路径，供页面展示与抖音原生预览复用。 */
function downloadCommunityQrCode(source, ttClient) {
  return new Promise((resolve, reject) => {
    if (typeof source !== 'string' || !/^(cloud:\/\/|https:\/\/).+/.test(source)) {
      reject(Object.assign(new Error('二维码地址无效'), { code: 'INVALID_QR_SOURCE' }));
      return;
    }
    const isCloudFile = source.startsWith('cloud://');
    const options = {
      success: result => {
        if ((!isCloudFile && result.statusCode !== 200) ||
            (isCloudFile && result.statusCode != null && result.statusCode !== 200) || !result.tempFilePath) {
          reject(Object.assign(new Error('二维码下载失败'), { code: result.statusCode || 'EMPTY_DOWNLOAD' }));
          return;
        }
        if (typeof ttClient?.getImageInfo !== 'function') {
          resolve(result.tempFilePath);
          return;
        }
        ttClient.getImageInfo({
          src: result.tempFilePath,
          success: () => resolve(result.tempFilePath),
          fail: () => reject(Object.assign(new Error('二维码文件无法识别为图片'), { code: 'INVALID_QR_IMAGE' }))
        });
      },
      fail: reject
    };
    if (isCloudFile) {
      if (typeof cloud?.downloadFile !== 'function') {
        reject(Object.assign(new Error('云文件下载不可用'), { code: 'DOWNLOAD_API_UNAVAILABLE' }));
        return;
      }
      cloud.downloadFile({ fileID: source, ...options });
    } else {
      if (typeof ttClient?.downloadFile !== 'function') {
        reject(Object.assign(new Error('图片下载不可用'), { code: 'DOWNLOAD_API_UNAVAILABLE' }));
        return;
      }
      ttClient.downloadFile({ url: source, ...options });
    }
  });
}

/** 诊断只记录原因分类与错误码，不输出二维码地址、签名或用户身份。 */
function communityGroupFailureDetails(stage, error = {}) {
  const code = String(error?.errCode ?? error?.code ?? '').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 40);
  const message = String(error?.errMsg || error?.message || '');
  let reason = 'unknown';
  if (/permission|access.?denied|unauthori[sz]ed|权限|无权/i.test(message) || code === '403') reason = 'permission_denied';
  else if (/合法域名|domain|not.in.domain/i.test(message)) reason = 'download_domain';
  else if (/not.?found|not.?exist|不存在|已删除/i.test(message) || code === '404') reason = 'file_not_found';
  else if (/timeout|超时/i.test(message)) reason = 'timeout';
  else if (code === 'DOWNLOAD_API_UNAVAILABLE') reason = 'api_unavailable';
  else if (code === 'INVALID_QR_SOURCE' || code === 'INVALID_GROUP_CONFIG') reason = 'invalid_config';
  else if (code === 'CONFIG_READ_FAILED') reason = 'config_read_failed';
  else if (code === 'INVALID_QR_IMAGE') reason = 'image_decode_failed';
  else if (stage === 'image') reason = 'image_decode_failed';
  return { stage, reason, code };
}

module.exports = { downloadCommunityQrCode, communityGroupFailureDetails };
