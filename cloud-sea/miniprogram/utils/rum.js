const token = (value, fallback = 'unknown') => {
  const normalized = String(value === undefined || value === null ? '' : value)
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return normalized || fallback;
};

const errorCode = (error) => {
  const code = error && (error.errCode ?? error.code);
  if (code !== undefined && code !== null && code !== '') return token(code);
  const message = String(error && (error.errMsg || error.message) || '').toLowerCase();
  if (/cancel|取消/.test(message)) return 'user_cancel';
  if (/timeout|超时/.test(message)) return 'timeout';
  if (/network|request:fail|网络/.test(message)) return 'network';
  return 'unknown_error';
};

function reportEvent(name, state = 'success') {
  if (typeof tt.reportAnalytics !== 'function') return
  try { tt.reportAnalytics(name, { state }) } catch (_) {}
}
function reportError(name, error) { reportEvent(name, errorCode(error)) }
module.exports = { reportEvent, reportError }
