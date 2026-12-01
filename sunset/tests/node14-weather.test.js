const test = require('node:test');
const assert = require('node:assert/strict');
const { createSharedWeather } = require('../cloudfunctions/sunset-forecast/forecast_core/sharedWeather');

test('天气请求在没有原生 AbortController 的运行时也能取消', async () => {
  const nativeController = globalThis.AbortController;
  try {
    globalThis.AbortController = undefined;
    const weather = createSharedWeather({
      transport: (url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'PREDICTION_TIMEOUT' })), { once: true });
      })
    });
    const pending = weather.getJson('https://api.open-meteo.com/v1/forecast?latitude=30&longitude=120');
    weather.close();
    await assert.rejects(pending, { code: 'PREDICTION_TIMEOUT' });
  } finally {
    globalThis.AbortController = nativeController;
  }
});
