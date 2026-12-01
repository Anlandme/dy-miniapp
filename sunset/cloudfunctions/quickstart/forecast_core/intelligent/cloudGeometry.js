// Frozen engineering priors, not retrieved cloud bases or a calibrated model.
const GEOMETRY_RULES=Object.freeze({
  earth_radius_km:6371,
  low_candidate_weight:.35,
  candidate_saturation_percent:40,
  low_obscuration:.9,
  height_bands_km:Object.freeze({low:Object.freeze([.5,3]),mid:Object.freeze([3,8]),high:Object.freeze([8,12])})
});

function litFraction(altitude,band) {
  if(!Number.isFinite(altitude)) return null;
  const shadowHeight=altitude>=0?0:GEOMETRY_RULES.earth_radius_km*(1/Math.cos(altitude*Math.PI/180)-1);
  // Uniform height prior gives a smooth sensitivity proxy, not a lit probability.
  return Math.max(0,Math.min(1,(band[1]-shadowHeight)/(band[1]-band[0])));
}

function cloudGeometry(low,mid,high,altitude) {
  if(![low,mid,high].every(v=>typeof v==='number' && Number.isFinite(v) && v>=0 && v<=100)
    || !Number.isFinite(altitude)) return null;
  const r=GEOMETRY_RULES;
  const candidate={low:r.low_candidate_weight*Math.min(low/r.candidate_saturation_percent,1),
    mid:Math.min(mid/r.candidate_saturation_percent,1)*(1-r.low_obscuration*low/100),
    high:Math.min(high/r.candidate_saturation_percent,1)*(1-r.low_obscuration*low/100)};
  const layers=Object.keys(candidate);
  const lit=Object.fromEntries(layers.map(layer=>[layer,litFraction(altitude,r.height_bands_km[layer])]));
  const total=Object.values(candidate).reduce((a,b)=>a+b,0);
  const average=fn=>total?layers.reduce((sum,layer)=>sum+candidate[layer]*fn(layer),0)/total:1;
  const litAt=(height)=>altitude>=-Math.acos(r.earth_radius_km/(r.earth_radius_km+height))*180/Math.PI?1:0;
  return {cloud:100*Math.max(...Object.values(candidate)),candidate_weights:candidate,lit_fraction:lit,
    lighting:average(layer=>lit[layer]),lighting_range:{
      min:average(layer=>litAt(r.height_bands_km[layer][0])),
      max:average(layer=>litAt(r.height_bands_km[layer][1]))},
    method:'local_earth_shadow_uniform_height_prior'};
}

module.exports={GEOMETRY_RULES,cloudGeometry,litFraction};
