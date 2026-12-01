const { allowedForecastDays } = require('./professional/access');
const { canonicalPayload, normalizeCoordinates } = require('./intelligent/coordinates');
const { createSharedWeather, timeoutError } = require('./sharedWeather');
const { beijingDate, validDate } = require('./intelligent/time');
const externalForecast = require('./externalForecast');
const { isAuthError } = require('./tiandiAuth');


function beforeDeadline(promise, deadline) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(timeoutError()), Math.max(0, deadline - Date.now())); })
  ]).then(value => {
    if (Date.now() > deadline) throw timeoutError();
    return value;
  }).finally(() => clearTimeout(timer));
}

function modeStatus(result) {
  if (!result.success) return { status: result.errCode === 'PREDICTION_TIMEOUT' ? 'timeout' : 'unavailable',
    reason: result.errCode === 'PREDICTION_TIMEOUT' ? '请求超时' : '暂不可用' };
  const scenes = (result.data?.forecasts || []).flatMap(day => day.predictions
    ? Object.values(day.predictions) : [day.sunrise, day.sunset].filter(Boolean));
  const incomplete = scenes.some(scene => ['PARTIAL', 'UNAVAILABLE', 'PENDING', 'OUTSIDE_GRID', 'UNSUPPORTED',
    'WINDOW_GEOMETRY_UNSUPPORTED', 'INSUFFICIENT_DATA', 'INSUFFICIENT_WINDOW'].includes(scene.status)
    || (scene.status !== 'EXPIRED' && scene.status === 'OK'
      && (scene.score ?? scene.cloud_glow_score) == null));
  const partial = incomplete || !!result.data?.source?.quality_flags?.length;
  return { status: partial ? 'partial' : 'ok', reason: partial ? '部分时段数据不足' : '' };
}

// internalOptions is server-only; neither deadlines nor the transport come from payload.
exports.main = async (payload = {}, internalOptions = {}) => {
  const startedAt = Date.now();
  const deadline = startedAt + Math.min(internalOptions.budgetMs ?? 20000, 20000);
  const shared = createSharedWeather({ now: startedAt, deadline: Math.min(startedAt + 18000, deadline),
    ...(internalOptions.transport ? { transport: internalOptions.transport } : {}) });
  try {
    const coordinateAudit = normalizeCoordinates(payload);
    payload = canonicalPayload(payload);
    const snapshotTime = startedAt;
    // Freeze the request's calendar day once, even if downloads cross midnight.
    // Each adapter still builds its own (different) source and event windows.
    if (payload.date === undefined) payload = { ...payload, date: beijingDate(snapshotTime) };
    const requestedDays = payload.days === undefined ? 2 : Number(payload.days);
    if ((payload.days !== undefined && !['number', 'string'].includes(typeof payload.days))
      || !Number.isInteger(requestedDays) || requestedDays < 1 || requestedDays > 7 || !validDate(payload.date)) {
      throw new Error('无效的预报天数或日期');
    }
    // Only today's public two-day range bypasses entitlement reads.
    const entitlement = { source: 'PUBLIC' }; // 抖音端开放 7 天预报，不依赖微信会员。
    const entitlementMs = Date.now() - startedAt;
    payload = { ...payload, days: allowedForecastDays(requestedDays, entitlement.source, payload.date, snapshotTime) };

    let external = null;
    let externalStatus = 'skipped';
    let externalTimeoutMs = 0;
    const externalStartedAt = Date.now();
    // The cache API always starts today. Historical/explicit future dates use the local calculation.
    if (payload.date === beijingDate(Date.now())) {
      const timeoutMs = Math.max(1, Math.min(externalForecast.configuredTimeoutMs(), Math.floor((deadline - Date.now()) / 2)));
      externalTimeoutMs = timeoutMs;
      const externalDeadline = Math.min(deadline, Date.now() + timeoutMs);
      try {
        external = await beforeDeadline(externalForecast.fetchForecast(payload, {
          timeoutMs, ...(internalOptions.externalFetchJson ? { fetchJson: internalOptions.externalFetchJson } : {})
        }), externalDeadline);
        externalStatus = externalForecast.completeCoverage(external.algorithm, 'algorithm')
          && externalForecast.completeCoverage(external.professional, 'professional') ? 'available' : 'partial';
      } catch (error) {
        externalStatus = isAuthError(error) ? 'unauthorized'
          : ['FORECAST_REQUEST_TIMEOUT', 'PREDICTION_TIMEOUT'].includes(error.code) ? 'timeout' : 'unavailable';
        console.warn('外部预报不可用，降级为本地计算:', {
          message: error.message, code: error.code || '',
          ...(error.forecastRequest || { elapsedMs: Date.now() - externalStartedAt, timeoutMs })
        });
      }
    }
    const externalMs = Date.now() - externalStartedAt;

    // Share the server-resolved membership entitlement between both algorithms.
    // The individual functions keep their original authorization path for direct callers.
    const options = { entitlement, fetchJson: shared.getJson, nowMs: snapshotTime };
    let algorithmMs = null;
    let professionalMs = null;
    const [algorithmOutcome, professionalOutcome] = await Promise.allSettled([
      beforeDeadline(Promise.resolve().then(() => externalForecast.completeCoverage(external?.algorithm, 'algorithm')
        ? { success: false } : require('./intelligentAlgorithm').main(payload, options)), deadline).finally(() => {
        algorithmMs = Date.now() - startedAt - entitlementMs - externalMs;
      }),
      beforeDeadline(Promise.resolve().then(() => externalForecast.completeCoverage(external?.professional, 'professional')
        ? { success: false } : require('./professional').main(payload, options)), deadline).finally(() => {
        professionalMs = Date.now() - startedAt - entitlementMs - externalMs;
      })
    ]);
    console.info('综合预测云函数耗时:', {
      entitlementMs,
      externalMs,
      externalStatus,
      externalTimeoutMs,
      algorithmMs,
      professionalMs,
      parallelMs: Date.now() - startedAt - entitlementMs,
      weatherRequests: { ...shared.stats }
    });
    shared.close();
    const algorithm = externalForecast.mergeResult(external?.algorithm,
      algorithmOutcome.status === 'fulfilled' ? algorithmOutcome.value : { success: false, errCode: algorithmOutcome.reason?.code }, 'algorithm');
    const professional = externalForecast.mergeResult(external?.professional,
      professionalOutcome.status === 'fulfilled' ? professionalOutcome.value : { success: false, errCode: professionalOutcome.reason?.code }, 'professional');
    const mode_status = { algorithm: modeStatus(algorithm), professional: modeStatus(professional) };
    if (!algorithm.success && !professional.success) {
      return { success: false, errMsg: '综合模式暂不可用，请稍后重试', data: { mode_status } };
    }

    return {
      success: true,
      data: {
        algorithm: algorithm.success ? { ...algorithm.data,
          ...(algorithm.data.location ? { location: { ...algorithm.data.location, input: coordinateAudit.input, conversion: coordinateAudit.conversion } } : {}) } : null,
        professional: professional.success ? professional.data : null,
        mode_status,
        accessSource: entitlement.source,
        forecastAdUnlockExpiresAt: entitlement.forecastAdUnlockExpiresAt || 0,
        warnings: [
          !algorithm.success ? `智能算法${mode_status.algorithm.reason}` : algorithm.data.warning || '',
          !professional.success ? `专业模式${mode_status.professional.reason}`
            : professional.data.source?.air_warning || professional.data.source?.quality_flags?.length
              ? '专业模式部分上游数据缺失或质量不合格；已按原规则使用可用数据。' : ''
        ].filter(Boolean)
      }
    };
  } catch (error) {
    console.error('combined forecast failed:', error);
    return { success: false, errCode: error.code, errMsg: error.code === 'PREDICTION_TIMEOUT'
      ? '预测请求超时，请稍后重试' : '综合模式暂不可用，请稍后重试' };
  } finally {
    shared.close();
  }
};

exports._private = { beforeDeadline, modeStatus };
