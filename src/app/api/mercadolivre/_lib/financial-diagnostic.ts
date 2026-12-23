// Isolated, read-only financial diagnosis. Monetary values are integer cents.
type Row=Record<string,unknown>;
export function object(v:unknown):Row {return v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Row:{};}
export function identifier(v:unknown):string|null {return typeof v==="number"&&Number.isSafeInteger(v)&&v>0?String(v):typeof v==="string"&&/^\d{1,20}$/.test(v)?v:null;}
function cents(v:unknown):number|null {if(v===null||v===undefined||v==="")return null;const n=typeof v==="number"||typeof v==="string"?Number(v):NaN;return Number.isFinite(n)&&Math.abs(n)<1e10?Math.round(n*100):null;}
function list(v:unknown):unknown[]{return Array.isArray(v)?v:[];}
const money=(v:unknown)=>cents(v)??0;
type Fee={gross:number|null;net:number|null;rebate:number|null;discount:number|null};
type Charge={id:string;subtype:string;type:string;amount:number;debited:string;currency:string|null;orders:string[]};
export type Bill={id:string;fee:Fee;charges:Charge[];payments:number|null;issues:string[]};
export function parseBilling(payload:unknown,requested:string[]):Bill[] {
 const p=object(payload);if(!Array.isArray(p.results)||p.offset!==0||typeof p.total!=="number"||p.total!==p.results.length||(typeof p.limit==="number"&&p.results.length>p.limit))throw new Error("Paginação financeira incompleta ou formato diferente do documentado.");
 const seen=new Set<string>();
 return p.results.map(raw=>{
  const row=object(raw),id=identifier(row.order_id);
  if(!id||!requested.includes(id)||seen.has(id))throw new Error("Pedido não solicitado ou duplicado no retorno financeiro.");
  seen.add(id);const f=object(row.sale_fee),issues:string[]=[],charges:Charge[]=[];
  if(!Array.isArray(row.details)||row.details.length===0)issues.push("Detalhes de cobrança ausentes.");
  for(const value of list(row.details)){
   const detail=object(value),c=object(detail.charge_info),currency=object(detail.currency_info).currency_id,
    key=identifier(c.detail_id),amount=cents(c.detail_amount),type=c.detail_type,subtype=c.detail_sub_type;
   if(!key||amount===null||typeof subtype!=="string"||!/^[-A-Z0-9_]{1,30}$/.test(subtype)||typeof type!=="string"||!["CHARGE","BONUS"].includes(type)||currency!=="BRL"){
    issues.push("Cobrança com identificação, moeda, tipo ou valor não confirmado.");continue;
   }
   const orders=[...new Set([id,...list(detail.sales_info).map(x=>identifier(object(x).order_id)).filter((x):x is string=>x!==null)])].sort();
   charges.push({id:key,subtype,type,amount,debited:typeof c.debited_from_operation==="string"&&["YES","NO","INAPPLICABLE"].includes(c.debited_from_operation)?c.debited_from_operation:"UNKNOWN",currency:"BRL",orders});
  }
  const fee={gross:cents(f.gross),net:cents(f.net),rebate:cents(f.rebate),discount:cents(f.discount)};
  if(fee.net===null)issues.push("Tarifa líquida não informada.");
  return {id,fee,charges,payments:Array.isArray(row.payment_info)?row.payment_info.length:null,issues};
 });
}
function sheetValues(row:Row){
 const fee=cents(row.sale_fee_tax)??cents(row.fees);
 return {fee:fee===null?null:-fee,freightGross:-money(row.shipping_fee),freightRevenue:money(row.shipping_revenue),freightOther:-(money(row.exchange_shipping_cost)+money(row.declared_dimensions_shipping_cost)+money(row.dimensions_difference_cost)),freight:-(money(row.shipping_fee)+money(row.shipping_revenue)+money(row.exchange_shipping_cost)+money(row.declared_dimensions_shipping_cost)+money(row.dimensions_difference_cost)),installments:-money(row.installment_fee),adjustments:money(row.discounts_bonuses),refunds:money(row.cancellations_refunds),net:cents(row.net_amount)};
}
export function compareFinancial(snapshot:unknown[],bills:Bill[],sheet:Row[]|null,freightPageComplete=true){
 const orderMap=new Map<string,{group:string;sku:string[];gross:number;fee:number|null}>();
 for(const raw of snapshot){
  const o=object(raw),id=identifier(o.id);if(!id||orderMap.has(id))throw new Error("Pedidos salvos com identificação inconsistente.");
  const lines=list(o.order_items).map(object),sku=lines.map(l=>{const i=object(l.item);return [i.seller_sku??i.seller_custom_field,i.id].filter(v=>typeof v==="string").join(" / ");}).filter(Boolean);
  let gross=0,fee:number|null=0;
  for(const l of lines){const q=Number(l.quantity),price=cents(l.unit_price),f=cents(l.sale_fee);if(!Number.isSafeInteger(q)||q<1||price===null)throw new Error("Item salvo inválido.");gross+=q*price;fee=fee===null||f===null?null:fee+q*f;}
  orderMap.set(id,{group:identifier(o.pack_id)??id,sku,gross,fee});
 }
 const groups=new Map<string,{id:string;skus:Set<string>;orders:number;received:number;apiFee:number|null;originalFee:number|null;sheetFee:number|null;sheetRows:number;orderIds:string[];sheetFreight:number|null;sheetFreightGross:number;sheetFreightRevenue:number;sheetFreightOther:number;sheetFreightRows:number;sheetFreightGrossRows:number;apiFreightGross:number|null;apiFreightBonus:number|null;freightCharges:Charge[];freightAmbiguous:boolean}>();
 for(const [orderId,o] of orderMap){
  const g:NonNullable<ReturnType<typeof groups.get>>=groups.get(o.group)??{id:o.group,skus:new Set<string>(),orders:0,received:0,apiFee:0,originalFee:0,sheetFee:null,sheetRows:0,orderIds:[],sheetFreight:null,sheetFreightGross:0,sheetFreightRevenue:0,sheetFreightOther:0,sheetFreightRows:0,sheetFreightGrossRows:0,apiFreightGross:null,apiFreightBonus:null,freightCharges:[],freightAmbiguous:false};
  g.orderIds.push(orderId);g.orders++;o.sku.forEach(s=>g.skus.add(s));g.originalFee=g.originalFee===null||o.fee===null?null:g.originalFee+o.fee;groups.set(o.group,g);
 }
 let feesGross=0,feesNet=0,feesRebate=0,netCount=0,grossCount=0,rebateCount=0;const issues:string[]=[],unique=new Map<string,Charge>();
 const billIds=new Set<string>(),conflictingCharges=new Set<string>();
 for(const b of bills){
  const o=orderMap.get(b.id);if(!o||billIds.has(b.id))throw new Error("Pedido financeiro duplicado ou não pertence ao dia.");
  billIds.add(b.id);const g=groups.get(o.group)!;g.received++;g.apiFee=g.apiFee===null||b.fee.net===null?null:g.apiFee+b.fee.net;
  if(b.fee.net!==null){netCount++;feesNet+=b.fee.net;}if(b.fee.gross!==null){grossCount++;feesGross+=b.fee.gross;}if(b.fee.rebate!==null){rebateCount++;feesRebate+=b.fee.rebate;}
  for(const issue of b.issues)issues.push(b.id+": "+issue);
  for(const c of b.charges){
   const prev=unique.get(c.id);
   if(!prev)unique.set(c.id,c);
   else if(prev.amount!==c.amount||prev.subtype!==c.subtype||prev.type!==c.type||prev.debited!==c.debited){conflictingCharges.add(c.id);prev.orders=[...new Set([...prev.orders,...c.orders])].sort();issues.push("Cobrança "+c.id+" retornou com valores conflitantes.");}
   else prev.orders=[...new Set([...prev.orders,...c.orders])].sort();
  }
 }
 const missing=[...orderMap.keys()].filter(id=>!billIds.has(id));
 for(const g of groups.values())if(g.received!==g.orders)g.apiFee=null;
 const subtypes:Record<string,{count:number;amount:number;debited:string}>={};
 let freight=0,freightCount=0;const unallocatedFreight:Charge[]=[];
 const shippingChargeCodes=new Set(["CXD","CXDE","CFFE","CFF"]);
 const shippingBonusCodes=new Set(["BXD"]); // Only documented legacy bonus; other codes stay in raw code totals.
 for(const c of unique.values()){
  const key=c.subtype+" / "+c.type+" / "+c.debited;
  const v=subtypes[key]??{count:0,amount:0,debited:c.debited};v.count++;v.amount+=c.amount;subtypes[key]=v;
  const isFreightCharge=c.type==="CHARGE"&&shippingChargeCodes.has(c.subtype),isFreightBonus=c.type==="BONUS"&&shippingBonusCodes.has(c.subtype);
  if(isFreightCharge||isFreightBonus){
   const mapped=c.orders.map(id=>orderMap.get(id)?.group??null),distinct=new Set(mapped);
   if(conflictingCharges.has(c.id)||distinct.size!==1||mapped[0]===null){unallocatedFreight.push(c);for(const id of mapped){if(id){const g=groups.get(id);if(g)g.freightAmbiguous=true;}}continue;}
   const g=groups.get(mapped[0]!)!;
   g.freightCharges.push(c);if(isFreightCharge)g.apiFreightGross=(g.apiFreightGross??0)+Math.abs(c.amount);else g.apiFreightBonus=(g.apiFreightBonus??0)+Math.abs(c.amount);
   freightCount++;freight+=(isFreightCharge?1:-1)*Math.abs(c.amount);
  }
 }
 let sheetTotals:null|{fee:number|null;freight:number;installments:number;adjustments:number;refunds:number;net:number|null}=null,unmatchedSheet=0,unmatchedGroups=0,selectedSheetRows=0;
 if(sheet!==null){
  const parents=new Set(sheet.filter(r=>r.record_type==="package_summary").map(r=>identifier(r.sale_number)).filter((v):v is string=>!!v));
  const selected=sheet.filter(r=>r.record_type==="package_summary"||r.record_type==="sale_item"&&!parents.has(identifier(r.package_parent_sale_number)??""));
  selectedSheetRows=selected.length;sheetTotals={fee:0,freight:0,installments:0,adjustments:0,refunds:0,net:0};
  for(const r of selected){
   const v=sheetValues(r);sheetTotals.fee=sheetTotals.fee===null||v.fee===null?null:sheetTotals.fee+v.fee;sheetTotals.net=sheetTotals.net===null||v.net===null?null:sheetTotals.net+v.net;
   sheetTotals.freight+=v.freight;sheetTotals.installments+=v.installments;sheetTotals.adjustments+=v.adjustments;sheetTotals.refunds+=v.refunds;
   const number=identifier(r.sale_number),parent=identifier(r.package_parent_sale_number);
   const key=(parent&&groups.has(parent)?parent:null)??(number?orderMap.get(number)?.group??number:null);
   const g=key?groups.get(key):null;
   if(!g){unmatchedSheet++;continue;}
   g.sheetFee=g.sheetRows===0?v.fee:g.sheetFee===null||v.fee===null?null:g.sheetFee+v.fee;g.sheetRows++;
   if(["shipping_fee","shipping_revenue","exchange_shipping_cost","declared_dimensions_shipping_cost","dimensions_difference_cost"].some(k=>cents(r[k])!==null)){g.sheetFreightRows++;if(cents(r.shipping_fee)!==null)g.sheetFreightGrossRows++;g.sheetFreight=(g.sheetFreight??0)+v.freight;g.sheetFreightGross+=v.freightGross;g.sheetFreightRevenue+=v.freightRevenue;g.sheetFreightOther+=v.freightOther;}
  }
  unmatchedGroups=[...groups.values()].filter(g=>g.sheetRows===0).length;
 }
 const compareGroups=[...groups.values()].map(g=>{
  const apiFreight=g.apiFreightGross===null?null:g.apiFreightGross-(g.apiFreightBonus??0);
  const sheetFreight=g.sheetRows>0&&g.sheetRows===g.sheetFreightRows?g.sheetFreight:null;
  return {...g,skus:[...g.skus],sheetFreight,difference:g.apiFee===null||g.sheetFee===null?null:g.apiFee-g.sheetFee,apiFreight,freightDifference:!freightPageComplete||g.received!==g.orders||g.freightAmbiguous||g.apiFreightGross===null||sheetFreight===null||g.sheetFreightGrossRows!==g.sheetRows?null:g.apiFreightGross-g.sheetFreightGross};
 });
 const sampled=compareGroups.filter(g=>g.received>0);const comparable=sampled.filter(g=>g.freightDifference!==null);const freightComparison={pageComplete:freightPageComplete,sampleGroups:sampled.length,comparableGroups:comparable.length,divergentGroups:comparable.filter(g=>g.freightDifference!==0).length,apiTotal:comparable.length?comparable.reduce((s,g)=>s+g.apiFreightGross!,0):null,sheetTotal:comparable.length?comparable.reduce((s,g)=>s+g.sheetFreightGross,0):null,unallocated:unallocatedFreight};
 return {orders:orderMap.size,returned:bills.length,missing,issues,feeCoverage:{net:netCount,gross:grossCount,rebate:rebateCount},api:{fee:netCount?feesNet:null,feeGross:grossCount?feesGross:null,rebates:rebateCount?feesRebate:null,freight:freightCount?freight:null},sheet:sheetTotals,sheetRows:sheet?.length??0,selectedSheetRows,unmatchedSheet,unmatchedGroups,chargeTypes:subtypes,uniqueCharges:unique.size,groups:compareGroups,freightComparison,financialValidated:false};
}

// One page of monthly BILL provisions: convert the documented flat details to
// the existing sanitized per-order comparison without summing repeated fee fields.
export function parseMonthlyBilling(payload:unknown,requested:string[]){
 const p=object(payload);
 if(!Array.isArray(p.results))throw new Error("O relatório mensal não retornou a lista results documentada.");
 if(p.results.length>150)throw new Error("Relatório mensal excedeu o limite de página solicitado.");
 const hits=new Map<string,{fee:Row|null;conflict:boolean;details:Row[]}>();
 let unmatched=0;
 const detailIds:string[]=[];
 for(const value of p.results){
  const detail=object(value);
  const detailId=identifier(object(detail.charge_info).detail_id);
  if(!detailId||detailIds.includes(detailId))throw new Error("Identificação de cobrança ausente ou duplicada na página.");
  detailIds.push(detailId);
  const sales=list(detail.sales_info).map(object);
  const matched=sales.filter(s=>requested.includes(identifier(s.order_id)??""));
  if(!matched.length){unmatched++;continue;}
  for(const sale of matched){
   const id=identifier(sale.order_id)!;
   const g=hits.get(id)??{fee:null,conflict:false,details:[]};
   const fee=object(sale.sale_fee);
   if(cents(fee.net)!==null){
    const current={net:fee.net,gross:fee.gross??null,rebate:fee.rebate??null,discount:fee.discount??null};
    if(g.fee&&JSON.stringify(g.fee)!==JSON.stringify(current))g.conflict=true;
    else g.fee=current;
   }
   g.details.push(detail);hits.set(id,g);
  }
 }
 const rows=[...hits.entries()].map(([order_id,g])=>({order_id,sale_fee:g.conflict?null:g.fee,details:g.details}));
 const bills=parseBilling({offset:0,total:rows.length,limit:150,results:rows},requested);
 const total=typeof p.total==="number"&&Number.isSafeInteger(p.total)&&p.total>=0?p.total:null;
 const issues:string[]=[];

 if(bills.some(b=>b.issues.some(i=>i.startsWith("Cobrança com identificação"))))issues.push("Pelo menos uma cobrança não pôde ser validada.");
 if(unmatched)issues.push(unmatched+" detalhe(s) sem vínculo com a amostra, ignorado(s).");
 if([...hits.values()].some(g=>g.conflict))issues.push("Valores de tarifa conflitantes para pelo menos um pedido; tarifa correspondente omitida.");
 return {bills,issues,received:p.results.length,total,detailIds,lastId:identifier(p.last_id)};
}

export type BillingProgress={bills:Bill[];detailIds:string[];total:number;issues:string[];cursor:string;pages:number;requests:number;needsEndCheck?:boolean;pageTotals?:{page:number;reported:number|null;received:number}[]};
export function accumulateBilling(previous:BillingProgress|null,page:ReturnType<typeof parseMonthlyBilling>,calls:number):BillingProgress {
 if(!previous&&page.total===0&&page.received===0)throw new Error("O Mercado Livre retornou zero cobranças para pedidos existentes. Resultado não validado. Aguarde antes de testar novamente.");
 const total=previous?.total??page.total;
 if(total===null||total>5000||total<0)throw new Error("Total inicial da amostra ausente ou inválido. Nenhuma cobertura confirmada.");
 const before=previous?.detailIds.length??0;
 const remaining=total-before;
 const pageInfo=" (inicial "+total+", acumulado "+before+", total da página "+(page.total??"ausente")+", recebidos "+page.received+").";
 const detailIds=[...(previous?.detailIds??[]),...page.detailIds];
 if(new Set(detailIds).size!==detailIds.length||detailIds.length>total||page.received!==page.detailIds.length)throw new Error("Cobranças duplicadas ou total inconsistente"+pageInfo);
 // Some cursor responses report the remaining count rather than the initial
 // count. Never replace the original expected count or accept incomplete data.
 const recognized=page.total===total||page.total===remaining;
 let needsEndCheck=Boolean(previous?.needsEndCheck||!recognized);
 if(page.received===0){
  if(before!==total)throw new Error("A API encerrou a paginação antes do total esperado"+pageInfo+" Nenhum resultado validado.");
  needsEndCheck=false;
 }else if(detailIds.length<total||needsEndCheck){
  if(!page.lastId||BigInt(page.lastId)<=BigInt(previous?.cursor??"0"))throw new Error("A API não forneceu um cursor válido para continuar"+pageInfo);
 }
 const pageTotals=[...(previous?.pageTotals??(previous?[{page:previous.pages,reported:previous.total,received:before}]:[])),{page:(previous?.pages??0)+1,reported:page.total,received:page.received}];
 const byId=new Map<string,Bill>((previous?.bills??[]).map(b=>[b.id,b]));
 const issues=[...(previous?.issues??[]),...page.issues];
 for(const b of page.bills){
  const old=byId.get(b.id);
  if(!old){byId.set(b.id,b);continue;}
  const fee={...old.fee};
  for(const key of ["gross","net","rebate","discount"] as const){
   const value=b.fee[key];
   if(value!==null&&fee[key]!==null&&value!==fee[key]){issues.push("Tarifa conflitante entre páginas para "+b.id+".");fee[key]=null;}
   else if(fee[key]===null)fee[key]=value;
  }
  byId.set(b.id,{...old,fee,charges:[...old.charges,...b.charges],issues:[...new Set([...old.issues,...b.issues])].filter(x=>x!=="Tarifa líquida não informada."||fee.net===null)});
 }
 return {bills:[...byId.values()],detailIds,total,issues,needsEndCheck,pageTotals,cursor:page.lastId??previous?.cursor??"0",pages:(previous?.pages??0)+1,requests:(previous?.requests??0)+calls};
}

 // A small sample reduces the size of each billing response. Never split a
 // package: one freight charge can cover more than one order.
export function selectFinancialSample(snapshot:unknown[],limit=10):string[] {
 const groups=new Map<string,string[]>();
 const seen=new Set<string>();
 for(const raw of snapshot){
  const row=object(raw),id=identifier(row.id);
  if(!id||seen.has(id))throw new Error("Identificação dos pedidos salvos inconsistente.");
  seen.add(id);const key=identifier(row.pack_id)??id;
  const list=groups.get(key)??[];list.push(id);groups.set(key,list);
 }
 const selected:string[]=[];
 for(const group of groups.values()){
  if(selected.length+group.length<=limit)selected.push(...group);
  if(selected.length===limit)break;
 }
 if(!selected.length)throw new Error("Nenhum pacote completo cabe na amostra reduzida.");
 return selected;
}
