const forecast = {
  title: '朝霞晚霞说明',
  sections: [
    { title: '预报说明', intro: 'GFS 与 IFS 双算法预报，结合两者结果和临近天气一起参考。', items: [
      { number: '1', name: '算法特点', desc: 'IFS 更稳定，GFS 更敏感。' },
      { number: '2', name: '交叉参考', desc: '两者都提示有霞光，出现机会相对更高；都提示无，机会较低；结论不一致时仍有可能出现。' },
      { number: '3', name: '出发前复查', desc: '建议提前 1–2 小时再看一次预报，临近时段的数据通常更有参考价值。' }
    ] },
    { title: '火烧云等级', intro: '火烧云等级表示预报天气条件，不代表实际出现概率。', items: [
      { number: '0', name: '无火烧云', desc: '火烧云形成条件不足' },
      { number: '1', name: '微微烧', desc: '可能出现轻微霞光' },
      { number: '2', name: '小烧', desc: '有一定的云霞受光条件' },
      { number: '3', name: '中烧', desc: '云霞受光条件较好' },
      { number: '4', name: '大烧', desc: '云霞受光条件很好' }
    ] }
  ],
  note: '预报仅供参考，请结合现场实况安排出行。'
};
const blue = {
  title: '蓝天等级', sections: [{ intro: '蓝天等级用于参考天空的通透度与颜色表现，与火烧云等级分别展示。', items: [
    { number: '1', name: '无蓝天', desc: '天空通透度差，颜色表现弱。' },
    { number: '2', name: '天空黯淡', desc: '低空灰度明显，观赏效果受影响。' },
    { number: '3', name: '天空微黯', desc: '蓝色较弱，低空略灰。' },
    { number: '4', name: '普通天空', desc: '通透度正常，云色更容易显现。' },
    { number: '5', name: '普通蓝天', desc: '蓝天条件较好，适合观赏和拍摄。' },
    { number: '6', name: '高级蓝天', desc: '通透度优秀，色彩层次更明显。' },
    { number: '7', name: '顶级蓝天', desc: '空气透明度极佳，拍摄条件优秀。' }
  ] }], note: '预报仅供参考，请结合现场实况安排出行。'
};
const aod = {
  title: 'AOD 说明', sections: [{ intro: 'AOD 表示空气中悬浮颗粒对阳光的削弱程度。通常越低，霞光越通透；越高，霞光越容易暗淡、发灰。', items: [
    { number: '1', name: '很低（0 ≤ AOD ＜ 0.10）', desc: '光线削弱较少，霞光更容易清晰、通透。' },
    { number: '2', name: '较低（0.10 ≤ AOD ＜ 0.20）', desc: '对霞光影响较小，通常有利于颜色呈现。' },
    { number: '3', name: '中等（0.20 ≤ AOD ＜ 0.40）', desc: '霞光可能偏淡、略显灰白，仍可能有晚霞。' },
    { number: '4', name: '偏高（0.40 ≤ AOD ＜ 1.00）', desc: '阳光和霞光更易减弱，颜色、层次受到影响。' },
    { number: '5', name: '很高（AOD ≥ 1.00）', desc: '霞光易暗淡或被灰霾遮掩，观赏效果受限。' }
  ] }], note: '有霞还需合适的云和通畅的光路，不能仅凭 AOD 判断。“—”表示缺测。'
};
module.exports = { forecast, blue, aod };
