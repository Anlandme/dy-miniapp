'use strict';

const theme = require('../../utils/theme');
const { buildForecastTrend } = require('../../utils/tiandiForecastView');
const MAX_CANVAS_BACKING_DIMENSION_PX = 4000;

Page({
  data: {
    loading: true,
    errorMessage: '',
    locationName: '',
    weatherMode: 'gfs',
    trendChartData: [],
    trendChartWidth: 600,
    trendChartSummary: null
  },

  onLoad() {
    this._unloaded = false;
    this._eventChannel = this.getOpenerEventChannel?.();
    if (!this._eventChannel?.on) {
      this.showTransferError();
      return;
    }
    this._transferTimeout = setTimeout(() => this.showTransferError(), 5000);
    this._onTrendData = payload => this.receiveTrendData(payload);
    this._eventChannel.on('cloudseaTrendData', this._onTrendData);
  },

  onReady() {
    this._ready = true;
    this.drawTrendChart();
  },

  receiveTrendData(payload) {
    if (this._unloaded) return;
    clearTimeout(this._transferTimeout);
    const chart = buildForecastTrend(Array.isArray(payload?.trendData) ? payload.trendData : []);
    if (!chart.trendData.length) {
      this.showTransferError();
      return;
    }
    this.setData({
      loading: false,
      errorMessage: '',
      locationName: payload.locationName || '观测点',
      weatherMode: payload.weatherMode === 'ifs' ? 'ifs' : 'gfs',
      trendChartData: chart.trendData,
      trendChartWidth: chart.chartWidth,
      trendChartSummary: chart.summary
    }, () => { if (this._ready && !this._unloaded) this.drawTrendChart(); });
  },

  showTransferError() {
    if (this._unloaded) return;
    this.setData({ loading: false, errorMessage: '暂无可用概率数据，请返回观测点预测页重新打开。' });
  },

  returnToPrediction() {
    tt.navigateBack({ fail: () => tt.reLaunch({ url: '/pages/prediction/index' }) });
  },

  onUnload() {
    this._unloaded = true;
    clearTimeout(this._transferTimeout);
    clearTimeout(this._chartRetryTimer);
    this._eventChannel?.off?.('cloudseaTrendData', this._onTrendData);
  },

  drawTrendChart(retryCount = 0) {
    if (this._unloaded) return;
    const data = this.data.trendChartData;
    if (!data || data.length === 0) return;

    const query = tt.createSelectorQuery();
    query.select('#trendChart')
      .fields({ node: true, size: true })
      .exec((res) => {
        if (this._unloaded) return;
        if (!res[0] || !res[0].node) {
          console.error('TrendChart Canvas not found, retry:', retryCount);
          if (retryCount < 3) {
            this._chartRetryTimer = setTimeout(() => {
              this.drawTrendChart(retryCount + 1);
            }, 100);
          } else {
            this.setData({ errorMessage: '图表暂时无法显示，请返回预测页重试。' });
          }
          return;
        }

        const canvas = res[0].node;
        const ctx = canvas.getContext('2d');
        const info = tt.getWindowInfo?.() || tt.getSystemInfoSync();
        const dpr = Math.max(1, Number(info.pixelRatio) || 1);

        const width = this.data.trendChartWidth || Math.max(600, data.length * 64);
        const height = 210;
        const padding = { left: 44, right: 20, top: 26, bottom: 42 };
        const chartWidth = width - padding.left - padding.right;
        const chartHeight = height - padding.top - padding.bottom;

        // 长时间序列再乘 DPR 会超过小程序 Canvas 2D 的物理尺寸上限，
        // 导致真机整张画布不渲染。限制 backing store，再分别缩放到
        // 逻辑宽高，保留完整的横向滚动内容。
        const backingWidth = Math.min(Math.ceil(width * dpr), MAX_CANVAS_BACKING_DIMENSION_PX);
        const backingHeight = Math.min(Math.ceil(height * dpr), MAX_CANVAS_BACKING_DIMENSION_PX);
        canvas.width = backingWidth;
        canvas.height = backingHeight;
        ctx.scale(backingWidth / width, backingHeight / height);

        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = theme.surface;
        ctx.fillRect(0, 0, width, height);

        ctx.strokeStyle = theme.grid;
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
          const y = padding.top + (chartHeight / 4) * i;
          ctx.beginPath();
          ctx.moveTo(padding.left, y);
          ctx.lineTo(width - padding.right, y);
          ctx.stroke();
        }

        ctx.fillStyle = theme.textMuted;
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let i = 0; i <= 4; i++) {
          const value = 100 - i * 25;
          const y = padding.top + (chartHeight / 4) * i;
          ctx.fillText(`${value}%`, padding.left - 8, y);
        }

        const probabilities = data.map(h => h.probability);
        this.drawTrendLine(ctx, probabilities, data, padding, chartWidth, chartHeight, theme.primary);

        ctx.fillStyle = theme.textSecondary;
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        data.forEach((h, i) => {
          const x = this.getTrendPointX(i, data.length, padding.left, chartWidth);
          ctx.fillText(h.hourLabel, x, height - padding.bottom + 12);
          if (h.showDateLabel) {
            ctx.fillStyle = theme.primary;
            ctx.font = '10px sans-serif';
            ctx.fillText(h.dateLabel, x, height - padding.bottom + 26);
            ctx.fillStyle = theme.textSecondary;
            ctx.font = '11px sans-serif';
          }
        });
      });
  },

  /**
   * 绘制趋势折线
   *
   * 先画半透明填充（globalAlpha=0.10）暗示概率面积，再以粗线 stroke 描出主曲线，
   * 最后在每个数据点画白描边圆点，方便触摸交互时定位。
   * 概率值 clamp 到 [0,100]，避免异常数据导致 y 越界。
   */
  /**
   * 绘制趋势折线
   */
  drawTrendLine(ctx, values, timeData, padding, chartWidth, chartHeight, color) {
    const points = values.map((v, i) => {
      const value = Math.max(0, Math.min(100, Number(v) || 0));
      const x = this.getTrendPointX(i, values.length, padding.left, chartWidth);
      const y = padding.top + chartHeight - (value / 100) * chartHeight;
      return { x, y, value: v, hour: timeData[i]?.hour };
    });

    if (points.length > 1) {
      ctx.beginPath();
      ctx.moveTo(points[0].x, padding.top + chartHeight);
      points.forEach(p => ctx.lineTo(p.x, p.y));
      ctx.lineTo(points[points.length - 1].x, padding.top + chartHeight);
      ctx.closePath();
      ctx.globalAlpha = 0.10;
      ctx.fillStyle = color;
      ctx.fill();
      ctx.globalAlpha = 1;

      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      points.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    }

    points.forEach(p => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = theme.surface;
      ctx.stroke();
    });
  },

  /**
   * 计算趋势图中第 index 个数据点的 x 坐标。
   * total<=1 时居中显示，避免单点数据被压到左边缘。
   */
  getTrendPointX(index, total, startX, chartWidth) {
    if (total <= 1) return startX + chartWidth / 2;
    return startX + (chartWidth / (total - 1)) * index;
  },
});
