function callCloud(cloud, body) {
  return new Promise((resolve, reject) => {
    if (!cloud) return reject(new Error('云服务尚未初始化'));
    cloud.callContainer({
      path: '/forecast',
      init: { method: 'POST', header: { 'content-type': 'application/json' }, body, timeout: 15000 },
      success({ statusCode, data }) {
        try {
          if (statusCode !== 200) throw new Error('云服务暂不可用');
          const result = typeof data === 'string' ? JSON.parse(data) : data;
          if (!result || !result.success) throw new Error(result && result.errMsg || '云服务暂不可用');
          resolve(result.data);
        } catch (error) { reject(error); }
      },
      fail() { reject(new Error('连接云服务失败，请稍后重试')); }
    });
  });
}

// Each foreground session shares one in-flight request. A failure is retryable.
function createKeySession(cloud) {
  let pending;
  return function getKey() {
    if (!pending) {
      pending = callCloud(cloud, { type: 'getForecastKey' }).then(result => {
        if (!result || typeof result.key !== 'string' || !result.key.trim()) throw new Error('预报密钥暂不可用');
        return result.key.trim();
      }).catch(error => { pending = null; throw error; });
    }
    return pending;
  };
}

module.exports = { callCloud, createKeySession };
