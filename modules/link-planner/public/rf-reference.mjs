import {radioById} from './radio-profiles.mjs';

// Transcribed from each manufacturer's Wireless Specification table on this date.
// These tables omit channel width, NSS and BER conditions: never infer a
// channel-specific sensitivity curve, achievable MCS or payload throughput.
export const RF_REFERENCE_REVISION='2026-12-02';
const rows=Object.freeze([
 {id:'ofdm6',label:'6 Mbit/s',txDbm:25,rxDbm:-96,protocols:['802.11a']},
 {id:'ofdm54',label:'54 Mbit/s',txDbm:21,rxDbm:-80,protocols:['802.11a']},
 {id:'mcs0',label:'MCS0',txDbm:25,rxDbm:-96,protocols:['802.11n','802.11ac']},
 {id:'mcs7',label:'MCS7',txDbm:20,rxDbm:-75,protocols:['802.11n','802.11ac']},
 {id:'mcs9',label:'MCS9',txDbm:18,rxDbm:-70,protocols:['802.11ac']}
].map(r=>Object.freeze({...r,protocols:Object.freeze(r.protocols)})));
const references=Object.freeze({
 'mt-lhg5ac':{productCode:'RBLHGG-5acD',rows},
 'mt-lhgxl5ac':{productCode:'RBLHGG-5acD-XL',rows}
});

export function rfReferenceChoices(params){
 if(!Object.hasOwn(references,params.radioA)||!Object.hasOwn(references,params.radioB))return [];
 const a=references[params.radioA],b=references[params.radioB],frequency=Number(params.frequencyGHz);
 // International model family range, not a country/channel/EIRP authorization.
 if(!a||!b||!Number.isFinite(frequency)||frequency<5.15||frequency>5.875)return [];
 return a.rows.filter(row=>row.protocols.includes(params.protocol)&&b.rows.some(other=>other.id===row.id&&other.protocols.includes(params.protocol)))
   .map(row=>({id:row.id,label:row.label}));
}
export function rfReferenceSelection(params,mode){
 if(!rfReferenceChoices(params).some(row=>row.id===mode))return null;
 const site=id=>{const profile=radioById(id),spec=references[id],row=spec.rows.find(r=>r.id===mode);return {
   profileId:id,model:profile.model,productCode:spec.productCode,source:profile.source,txDbm:row.txDbm,rxDbm:row.rxDbm
 };};
 return {revision:RF_REFERENCE_REVISION,mode,label:references[params.radioA].rows.find(r=>r.id===mode).label,
   status:'conditional-reference',a:site(params.radioA),b:site(params.radioB),
   conditions:{channelWidthMHz:null,spatialStreams:null,ber:null},
   note:'Manufacturer table omits channel width, spatial streams and BER. Values are provisional manual RF assumptions, not a validated MCS/throughput prediction. Verify firmware, regional variant and EIRP limits.'};
}
export function applyRfReference(params,mode){
 const reference=rfReferenceSelection(params,mode);
 if(!reference)throw new Error('No common RF reference for these models, frequency and protocol.');
 return {...params,txDbm:reference.a.txDbm,txBDbm:reference.b.txDbm,
   sensitivityADbm:reference.a.rxDbm,sensitivityDbm:reference.b.rxDbm,
   rfReferenceMode:mode,rfReferenceRevision:RF_REFERENCE_REVISION};
}
export function appliedRfReference(params){
 if(params.rfReferenceRevision!==RF_REFERENCE_REVISION)return null;
 const reference=rfReferenceSelection(params,params.rfReferenceMode);
 if(!reference)return null;
 // Direct API clients or subsequent manual edits cannot retain a false match.
 if(Number(params.txDbm)!==reference.a.txDbm||Number(params.txBDbm)!==reference.b.txDbm||
    Number(params.sensitivityADbm)!==reference.a.rxDbm||Number(params.sensitivityDbm)!==reference.b.rxDbm)return null;
 return reference;
}
