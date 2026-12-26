export type HistoricalRow={sku:string;name:string;units:number;revenue:number;productCosts:number;fees:number;shippingCosts:number;adjustments:number;couponCosts:number;adsInvestment:number;afterAds:number};
export type OperationalRow={sku:string;name:string;units:number;revenue:number;costs:number|null;fees:number|null;freight:number|null;coupons:number|null;refunds?:number|null;contribution:number|null;pending:number};
export type AdsSku={sku:string;name:string;investment:number};
export type ProfitRow={key:string;sku:string;name:string;units:number;revenue:number;productCosts:number|null;fees:number|null;shippingCosts:number|null;adjustments:number|null;refunds:number|null;couponCosts:number|null;contribution:number|null;adsInvestment:number|null;afterAds:number|null;missingCost:boolean;pendingFinancial:boolean;adsOnly:boolean};
const plus=(a:number|null,b:number|null)=>a===null||b===null?null:a+b;
const keyFor=(sku:string,name:string)=>sku&&sku!=="Sem SKU"?sku:"sem-sku:"+name;
export function consolidateProfit(history:HistoricalRow[],api:OperationalRow[],ads:AdsSku[],salesComplete:boolean,adsBySkuComplete:boolean){
 const map=new Map<string,ProfitRow>();
 function add(row:ProfitRow){
  const before=map.get(row.key);
  if(!before){map.set(row.key,row);return;}
  map.set(row.key,{...before,name:before.name==="Produto não vinculado"?row.name:before.name,units:before.units+row.units,revenue:before.revenue+row.revenue,productCosts:plus(before.productCosts,row.productCosts),fees:plus(before.fees,row.fees),shippingCosts:plus(before.shippingCosts,row.shippingCosts),adjustments:plus(before.adjustments,row.adjustments),refunds:plus(before.refunds,row.refunds),couponCosts:plus(before.couponCosts,row.couponCosts),contribution:plus(before.contribution,row.contribution),missingCost:before.missingCost||row.missingCost,pendingFinancial:before.pendingFinancial||row.pendingFinancial,adsOnly:false});
 }
 for(const h of history){
  const missing=h.units>0&&!(h.productCosts>0);
  add({key:keyFor(h.sku,h.name),sku:h.sku,name:h.name,units:h.units,revenue:h.revenue,productCosts:missing?null:h.productCosts,fees:h.fees,shippingCosts:h.shippingCosts,adjustments:h.adjustments,refunds:0,couponCosts:h.couponCosts,contribution:missing?null:h.afterAds+h.adsInvestment,adsInvestment:null,afterAds:null,missingCost:missing,pendingFinancial:false,adsOnly:false});
 }
 for(const a of api){
  add({key:keyFor(a.sku,a.name),sku:a.sku,name:a.name,units:a.units,revenue:a.revenue,productCosts:a.costs,fees:a.fees,shippingCosts:a.freight,adjustments:null,refunds:a.refunds??null,couponCosts:a.coupons,contribution:a.contribution,adsInvestment:null,afterAds:null,missingCost:a.units>0&&a.costs===null,pendingFinancial:a.pending>0,adsOnly:false});
 }
 const spendBySku=new Map<string,number>();
 for(const a of ads){
  const key=keyFor(a.sku,a.name);
  spendBySku.set(key,(spendBySku.get(key)??0)+a.investment);
  if(!map.has(key)&&a.investment!==0)map.set(key,{key,sku:a.sku,name:a.name,units:0,revenue:0,productCosts:salesComplete?0:null,fees:salesComplete?0:null,shippingCosts:salesComplete?0:null,adjustments:null,refunds:salesComplete?0:null,couponCosts:salesComplete?0:null,contribution:salesComplete?0:null,adsInvestment:null,afterAds:null,missingCost:false,pendingFinancial:!salesComplete,adsOnly:true});
 }
 const rows=[...map.values()].map(r=>{
  const knownSku=!!r.sku&&r.sku!=="Sem SKU";
  const adsInvestment=knownSku?(spendBySku.get(r.key)??(adsBySkuComplete?0:null)):null;
  return {...r,adsInvestment,afterAds:salesComplete&&adsBySkuComplete&&r.contribution!==null&&adsInvestment!==null?r.contribution-adsInvestment:null};
 });
 const confirmed=rows.filter(r=>r.contribution!==null);
 const after=rows.filter(r=>r.afterAds!==null);
 return {rows,missingCosts:rows.filter(r=>r.missingCost).length,pendingFinancial:rows.filter(r=>r.pendingFinancial).length,
  unknownContribution:rows.filter(r=>r.contribution===null).length,unknownProfit:rows.filter(r=>r.afterAds===null).length,
  confirmedContribution:confirmed.length||salesComplete&&rows.length===0?confirmed.reduce((n,r)=>n+(r.contribution??0),0):null,
  confirmedProfit:after.length||salesComplete&&adsBySkuComplete&&rows.length===0?after.reduce((n,r)=>n+(r.afterAds??0),0):null,
  confirmedRevenue:after.reduce((n,r)=>n+r.revenue,0),
  adsOnlyCount:rows.filter(r=>r.adsOnly).length,adsOnlySpend:rows.filter(r=>r.adsOnly).reduce((n,r)=>n+(r.adsInvestment??0),0)};
}
