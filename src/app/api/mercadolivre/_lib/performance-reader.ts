import { SyncError, lastClosedDay, type ManualReader } from "./manual-reader";

export type Sale = {mlb:string; sku:string|null; title:string|null; sales_count:number; units_sold:number; gross_sales:number};
type R=Record<string,unknown>;
const obj=(v:unknown):R=>{if(!v||typeof v!=="object"||Array.isArray(v))throw new SyncError("Resposta de performance inválida.");return v as R;};
const list=(v:unknown):unknown[]=>{if(!Array.isArray(v))throw new SyncError("Lista de performance inválida.");return v;};
const str=(v:unknown)=>typeof v==="string"&&v.trim()?v.trim().slice(0,400):null;
const mlb=(v:unknown)=>{if(typeof v!=="string"||!/^MLB\d+$/.test(v))throw new SyncError("MLB inválido na coleta.");return v;};
export function nextDay(d:string){return new Date(Date.parse(d+"T00:00:00Z")+86400000).toISOString().slice(0,10);}
export function validatePeriod(from:unknown,to:unknown){
  const valid=(d:unknown):d is string=>typeof d==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+"T00:00:00Z"))&&new Date(d+"T00:00:00Z").toISOString().slice(0,10)===d;
  if(!valid(from)||!valid(to)||from>to||to>lastClosedDay()||Date.parse(to)-Date.parse(from)>6*86400000||Date.parse(lastClosedDay())-Date.parse(from)>149*86400000)throw new SyncError("Escolha até 7 dias encerrados, dentro dos últimos 150 dias.");
  return {from,to};
}
export function aggregateOrders(orders:unknown[]):Map<string,Sale>{
 const map=new Map<string,Sale>();
 for(const value of orders){
  const o=obj(value);
  // Business Metrics gross sales include confirmed orders before cancellations
  // and refunds. Keep the source order status in the separate sales snapshot.
  if(o.status!=="paid"&&o.status!=="partially_refunded"&&o.status!=="cancelled")throw new SyncError("Status de venda ainda não confirmado: resultado incompleto não aceito.");
  const seen=new Set<string>();
  for(const raw of list(o.order_items)){
   const line=obj(raw),item=obj(line.item),key=mlb(item.id);
   const quantity=line.quantity,price=line.unit_price;
   if(typeof quantity!=="number"||!Number.isSafeInteger(quantity)||quantity<=0||typeof price!=="number"||!Number.isFinite(price)||price<0)throw new SyncError("Quantidade ou preço inválido em vendas.");
   const s=map.get(key)??{mlb:key,sku:null,title:null,sales_count:0,units_sold:0,gross_sales:0};
   s.sku??=str(item.seller_sku)??str(item.seller_custom_field);s.title??=str(item.title);
   if(!seen.has(key)){s.sales_count++;seen.add(key);}
   s.units_sold+=quantity;s.gross_sales=Math.round((s.gross_sales+quantity*price)*100)/100;map.set(key,s);
  }
 }
 return map;
}
export type SavedSalesDay={data_day:string;record_count:number;snapshot:unknown;revalidation_required:boolean};
const businessDate=(value:unknown)=>{
 if(typeof value!=="string"||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)||!Number.isFinite(Date.parse(value)))throw new SyncError("Data de confirmação inválida nas vendas.");
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(value));
 const part=(k:string)=>parts.find(p=>p.type===k)?.value;
 return part("year")+"-"+part("month")+"-"+part("day");
};
// Reuse only complete, account-scoped raw sales snapshots. Business Metrics
// deliberately retain gross orders (including cancellations/refunds).
export async function performanceOrderSource(reader:Pick<ManualReader,"performanceOrders">,from:string,to:string,saved:SavedSalesDay[]=[]){
 const days=new Map<string,SavedSalesDay>();
 for(const d of saved){
  if(d.data_day<from||d.data_day>to||days.has(d.data_day))throw new SyncError("Datas de vendas salvas divergentes ou duplicadas.");
  if(!d.revalidation_required){
   if(!Array.isArray(d.snapshot)||!Number.isSafeInteger(d.record_count)||d.record_count<0||d.snapshot.length!==d.record_count)throw new SyncError("Vendas salvas incompletas; sincronize vendas antes da performance.");
   days.set(d.data_day,d);
  }
 }
 const rows:unknown[]=[],seen=new Set<string>();
 function append(values:unknown[],start:string,end:string){
  for(const raw of values){
   const o=obj(raw),id=o.id;
   if(typeof id!=="string"||!/^\d{1,20}$/.test(id)||seen.has(id))throw new SyncError("Pedido duplicado ou inválido nas vendas da performance.");
   const day=businessDate(o.date_closed);
   if(day<start||day>end||o.currency_id!=="BRL"||!Array.isArray(o.order_items)||!o.order_items.length)throw new SyncError("Pedido fora da data, moeda ou sem itens na performance.");
   seen.add(id);rows.push(o);
  }
 }
 // Collect contiguous missing spans, not an obligatory daily API harvest.
 // Saved zero-order days are still subject to the existing empty-result confirmation.
 for(let day=from;day<=to;){
  const d=days.get(day);
  if(d){append(d.snapshot as unknown[],day,day);day=nextDay(day);continue;}
  let end=day;
  while(nextDay(end)<=to&&!days.has(nextDay(end)))end=nextDay(end);
  append(await reader.performanceOrders(day,end),day,end);
  day=nextDay(end);
 }
 return rows;
}
export async function initializePerformance(reader:ManualReader,from:string,to:string,saved:SavedSalesDay[]=[]){
 // Performance uses active listings at the start of the manual run, plus
 // every listing with gross sales in the selected period, even if now inactive.
 const ids=await reader.performanceCatalogIds(true);
 const sales=aggregateOrders(await performanceOrderSource(reader,from,to,saved));
 const keys=[...new Set([...ids.map(mlb),...sales.keys()])].sort();
 if(keys.length>3000)throw new SyncError("Mais de 3.000 anúncios. O período não foi aceito.");
 return keys.map(key=>sales.get(key)??{mlb:key,sku:null,title:null,sales_count:0,units_sold:0,gross_sales:0});
}
export function parseVisits(raw:unknown,ids:string[],from:string,to:string){
 const out=new Map<string,number>();
 for(const entry of Array.isArray(raw)?raw:[raw]){
  const v=obj(entry),key=mlb(v.item_id);
  if(!ids.includes(key)||out.has(key)||typeof v.total_visits!=="number"||!Number.isSafeInteger(v.total_visits)||v.total_visits<0||
    typeof v.date_from!=="string"||v.date_from.slice(0,10)!==from||typeof v.date_to!=="string"||v.date_to.slice(0,10)!==to)throw new SyncError("Visitas retornaram período ou anúncio divergente. Nenhum zero foi presumido.");
  out.set(key,v.total_visits);
 }
 if(out.size!==ids.length)throw new SyncError("Visitas incompletas; o lote foi preservado para nova tentativa.");
 return out;
}
// Only listing-quality content; bounded size, no contact/payment/account details.
class QualityUnavailable extends SyncError {}
function qualityData(raw:unknown,key:string){
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new QualityUnavailable("Qualidade não retornada para "+key);
 const q=raw as R;
 // Some API responses serialize a real score as text; never coerce null/empty to zero.
 const score=typeof q.score==="number"?q.score:typeof q.score==="string"&&/^\d+(?:\.\d+)?$/.test(q.score)?Number(q.score):NaN;
 if(q.error!=null||q.entity_id!==key||!Number.isFinite(score)||score<0||score>100||!Array.isArray(q.buckets))
  throw new QualityUnavailable("Qualidade não disponível ou incompleta para "+key);
 const keys=new Set(["key","id","name","title","description","wording","status","score","level","level_wording","calculated_at","state","type","value","label","completed","applicable","objectives","actions","buckets","variables","rules","wordings","mode","tooltip","message","weight","progress","action_type","action_name","action_description","objective","recommendations","completed_actions","pending_actions"]);
 const clean=(v:unknown,depth=0):unknown=>{
  if(depth>9)return null;
  if(typeof v==="string")return v.slice(0,500);
  if(typeof v==="number"||typeof v==="boolean"||v===null)return v;
  if(Array.isArray(v))return v.slice(0,80).map(x=>clean(x,depth+1));
  if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v).filter(([k])=>keys.has(k)).map(([k,x])=>[k,clean(x,depth+1)]));
  return null;
 };
 const quality=clean({...q,score});
 if(JSON.stringify(quality).length>24000)throw new QualityUnavailable("Resposta de qualidade acima do limite por anúncio.");
 return quality;
}
export async function performanceBatch(reader:ManualReader,items:Sale[],from:string,to:string,seller:string){
 const ids=items.map(s=>s.mlb);
 const meta=new Map<string,R>();
 // Request the full envelope: projection can hide the per-item status.
 // Only the validated SKU, title and status are retained; no raw body is saved.
 let raw:unknown[];
 try{raw=list(await reader.performanceGet("/items/bulk",{ids:ids.join(",")}));}
 catch(e){if(e instanceof SyncError)throw new SyncError("Metadados dos anúncios: "+e.message);throw e;}
 for(const v of raw){
  const result=obj(v),code=result.status_code??result.code;
  const rootId=typeof result.id==="string"&&ids.includes(result.id)?result.id:null;
  if(code!=null&&code!==200&&code!=="200"){
   const known=typeof code==="number"||typeof code==="string"&&/^\d{3}$/.test(code)?String(code):"inválido";
   throw new SyncError("Metadados ("+(rootId??"lote")+"): HTTP "+known+". Lote não salvo.");
  }
  const body=obj(result.body);
  const key=mlb(body.id);
  // No successful row is inferred from a missing HTTP status alone.
  // Require the actual listing fields, validated identity and owner, and
  // reject error envelopes even if the HTTP status was omitted.
  if(result.error!=null||body.error!=null||result.status_code==null&&result.code==null&&(!str(body.title)||!str(body.status)))
   throw new SyncError("Metadados ("+key+"): resposta sem status ou dados válidos. Lote não salvo.");
  if(!ids.includes(key)||meta.has(key)||String(body.seller_id)!==seller||result.id!=null&&result.id!==key)
   throw new SyncError("Catálogo retornou anúncio de outra conta, divergente ou duplicado.");
  if(!str(body.title)||!str(body.status))throw new SyncError("Metadados ("+key+"): título ou situação ausente. Lote não salvo.");
  meta.set(key,body);
 }
 if(meta.size!==ids.length)throw new SyncError("Metadados incompletos: "+meta.size+"/"+ids.length+" anúncios. Lote não salvo.");
 // The current Visits API allows only one item in ids for a date range.
 // Both dates are inclusive: the 18/12 real-account diagnostic matched all 10 official report rows.
 // Validate each individual response; a missing item is never treated as zero.
 const visits=new Map<string,number>();
 for(const key of ids){
  try{
   const result=parseVisits(await reader.performanceGet("/items/visits",{ids:key,date_from:from,date_to:to}),[key],from,to);
   visits.set(key,result.get(key)!);
  }catch(e){
   if(e instanceof SyncError)throw new SyncError("Visitas ("+key+"): "+e.message);
   throw e;
  }
 }
 const out=[];
 for(const sale of items){
  const m=meta.get(sale.mlb)!;
  const skuAttr=Array.isArray(m.attributes)?m.attributes.map(obj).find(a=>a.id==="SELLER_SKU"):undefined;
  const sku=str(m.seller_custom_field)??str(skuAttr?.value_name)??sale.sku;
  let quality:unknown=null,quality_status="available";
  try{quality=qualityData(await reader.performanceGet("/item/"+sale.mlb+"/performance"),sale.mlb);}
  catch(e){
   // Listing-specific rejections only affect optional quality for this MLB.
   // Auth, rate limits and service/connection failures still stop the sync.
   if(e instanceof QualityUnavailable||(e instanceof SyncError&&/^Mercado Livre retornou HTTP (400|404|410|422)\./.test(e.message)))quality_status="unavailable";
   else if(e instanceof SyncError)throw new SyncError("Qualidade ("+sale.mlb+"): "+e.message);
   else throw e;
  }
  const v=visits.get(sale.mlb)!;
  out.push({mlb:sale.mlb,sku,title:str(m.title)??sale.title,listing_status:str(m.status),visits:v,sales_count:sale.sales_count,units_sold:sale.units_sold,gross_sales:sale.gross_sales,conversion:v?Math.round(sale.sales_count/v*1000000)/10000:null,quality,quality_status});
 }
 return out;
}
