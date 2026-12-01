const crypto = require('crypto');
const { beijingDate } = require('../intelligent/time');
const USER_BENEFITS_TABLE = 'user_benefits';
const LIFETIME_EXPIRE_TIMESTAMP = new Date('2099-12-31T23:59:59+08:00').getTime();

function activeMembership(benefit = {}, now = Date.now()) {
  const value = benefit.expireTimestamp || benefit.expireTime;
  const expires = typeof value === 'number' ? value
    : value && typeof value.getTime === 'function' ? value.getTime()
      : value ? new Date(value).getTime() : 0;
  return !!benefit.isMember && (
    benefit.memberType === 'lifetime' || expires >= LIFETIME_EXPIRE_TIMESTAMP || expires > now
  );
}

function allowedForecastDays(requestedDays, source, startDate, nowMs = Date.now()) {
  if (source === 'MEMBER' || source === 'PUBLIC') return requestedDays;
  const limit = source === 'AD_UNLOCK' ? 3 : 2;
  const offset = startDate === undefined ? 0
    : (Date.parse(`${startDate}T00:00:00Z`) - Date.parse(`${beijingDate(nowMs)}T00:00:00Z`)) / 86400000;
  if (!Number.isInteger(offset) || offset < 0 || offset >= limit) throw new Error('该日期需要开通会员后查看');
  return Math.min(requestedDays, limit - offset);
}

function createPredictionAccess(cloud) {
  const db = typeof cloud.database === 'function' ? cloud.database() : null;

  async function resolveEntitlement(openid, includeAdUnlock = true) {
    if (!db) return { source: 'MEMBER', fallback: true };
    if (openid) {
      try {
        const result = await db.collection(USER_BENEFITS_TABLE).where({ _openid: openid }).limit(1).get();
        if (result.data && activeMembership(result.data[0])) return { source: 'MEMBER' };
      } catch (error) {
        console.warn('read rule prediction membership failed:', error && (error.errMsg || error.message || error));
        return { source: 'MEMBER', fallback: true };
      }
      if (includeAdUnlock) {
        try {
          const id = crypto.createHash('sha256').update(openid).digest('hex');
          const row = (await db.collection('forecast_ad_unlocks').doc(id).get()).data;
          const expiresAt = Number(row && row.unlockExpiresAt || 0);
          if (row && row._openid === openid && Number.isSafeInteger(expiresAt) && expiresAt > Date.now()) {
            return { source: 'AD_UNLOCK', forecastAdUnlockExpiresAt: expiresAt };
          }
        } catch (error) {
          // Missing/unavailable ad records grant no access and never imply membership.
        }
      }
    }
    return { source: 'BASIC' };
  }

  return { resolveEntitlement };
}

module.exports = { createPredictionAccess, activeMembership, allowedForecastDays };
