const DEFAULT_API_KEY = 'abcd1234@@';

function authHeaders() {
  const raw = process.env.MYSUNSET_API_KEY !== undefined ? process.env.MYSUNSET_API_KEY : DEFAULT_API_KEY;
  const key = String(raw || '').trim();
  if (!key) {
    const error = new Error('外部天气服务未配置鉴权密钥');
    error.code = 'TIANDI_API_KEY_MISSING';
    throw error;
  }
  return { Authorization: `Bearer ${key}` };
}

function httpError(statusCode, description, code) {
  const unauthorized = statusCode === 401 || statusCode === 403;
  const error = new Error(unauthorized ? '外部天气接口鉴权失败，请检查服务端密钥配置' : `${description} HTTP ${statusCode}`);
  error.code = unauthorized ? 'TIANDI_AUTH_FAILED' : code;
  error.statusCode = statusCode;
  return error;
}

function isAuthError(error) {
  return ['TIANDI_API_KEY_MISSING', 'TIANDI_AUTH_FAILED'].includes(error?.code);
}

module.exports = { DEFAULT_API_KEY, authHeaders, httpError, isAuthError };
