const GLOW_NAMES = ['无火烧云', '微微烧', '小烧', '中烧', '大烧'];

function fromScore(score, thresholds) {
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
    return { glowLevel: null, glowDesc: '数据不足' };
  }
  const glowLevel = thresholds.filter(threshold => score >= threshold).length;
  return { glowLevel, glowDesc: GLOW_NAMES[glowLevel] };
}

function fromAlgorithmScore(score) {
  return fromScore(score, [20, 40, 60, 80]);
}

function fromProfessionalPrediction(prediction) {
  const grade = fromScore(prediction.cloud_glow_score, [20, 40, 60, 80]);
  if (grade.glowLevel !== null) return grade;

  const flags = prediction.quality_flags || [];
  const unavailable = prediction.status === 'NO_SUNRISE' ? '无日出'
    : prediction.status === 'NO_SUNSET' ? '无日落'
      : prediction.status === 'INSUFFICIENT_WINDOW' ? '天气不足' : '数据不足';
  return {
    glowLevel: null,
    glowDesc: flags.includes('INCOMPLETE_VETO_CHECK') ? '天气不足'
      : flags.includes('MISSING_ILLUMINATED_CLOUD') || flags.includes('MISSING_LOW_CLOUD')
        ? '云层缺失' : unavailable
  };
}

module.exports = { fromAlgorithmScore, fromProfessionalPrediction };
