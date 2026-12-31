import {SyncError,type ManualReader} from "./manual-reader";
type Obj=Record<string,unknown>;
export type Metrics={impressions:number;clicks:number;cost:number;revenue:number;direct:number;indirect:number;units:number;directItems:number;indirectItems:number;items:number};
export type Group={id:string;advertiser:string;campaign:string;type:string;external:string;zeroConfirmed?:boolean;verifyZero?:boolean;summary?:Metrics};
export type AdRow={mlb:string;campaign:string;group:string;metrics:Metrics};
const keys=["impressions","clicks","cost","revenue","direct","indirect","units","directItems","indirectItems","items"] as const;
const fields="clicks,prints,cost,total_amount,direct_units_quantity,indirect_units_quantity,units_quantity,direct_items_quantity,indirect_items_quantity,advertising_items_quantity";
function obj(v:unknown):Obj {if(!v||typeof v!=="object"||Array.isArray(v))throw new SyncError("Resposta de publicidade não é um objeto.");return v as Obj;}
function list(v:unknown):unknown[]{if(!Array.isArray(v))throw new SyncError("Lista de publicidade ausente.");return v;}
function id(v:unknown){const s=String(v);if(!/^\d{1,20}$/.test(s))throw new SyncError("Identificador de publicidade inválido.");return s;}
function num(v:unknown,money=false){if((typeof v!=="number"&&typeof v!=="string")||(typeof v==="string"&&!v.trim())||!Number.isFinite(Number(v))||Number(v)<0||(!money&&!Number.isSafeInteger(Number(v))))throw new SyncError("Métrica ausente ou inválida; não presumida como zero.");return money?Math.round(Number(v)*100):Number(v);}
export function metrics(v:unknown):Metrics {const m=obj(v);return {impressions:num(m.prints),clicks:num(m.clicks),cost:num(m.cost,true),revenue:num(m.total_amount,true),direct:num(m.direct_units_quantity),indirect:num(m.indirect_units_quantity),units:num(m.units_quantity),directItems:num(m.direct_items_quantity),indirectItems:num(m.indirect_items_quantity),items:num(m.advertising_items_quantity)};}
function zero():Metrics{return {impressions:0,clicks:0,cost:0,revenue:0,direct:0,indirect:0,units:0,directItems:0,indirectItems:0,items:0};}
function add(a:Metrics,b:Metrics){for(const k of keys)a[k]+=b[k];return a;}
async function pages(reader:ManualReader,path:string,params:Record<string,string>){const out:Obj[]=[];let total:null|number=null;for(let offset=0;;){const data=obj(await reader.diagnosticAdsGet(path,{...params,offset:String(offset),limit:"50"}));const p=obj(data.paging),rows=list(data.results).map(obj);if(typeof p.total!=="number"||!Number.isSafeInteger(p.total)||p.total<0||p.total>3000||p.offset!==offset||typeof p.limit!=="number"||p.limit<=0||rows.length>p.limit||(total!==null&&p.total!==total)||offset+rows.length>p.total||(!rows.length&&offset<p.total))throw new SyncError("Paginação de publicidade inconsistente: "+path.split("/").pop()+" offset "+offset+".");total=p.total;out.push(...rows);offset+=rows.length;if(offset===total)return out;}}
// Never infer zero from an absent or malformed metric. Use only explicit complete zeros.
export function groupSummary(v:unknown):{zeroConfirmed:boolean;summary?:Metrics}{
 try{
  const raw=obj(v);const summary=metrics(raw);
  const rawZero=fields.split(",").every(k=>Number(raw[k])===0);
  return {zeroConfirmed:rawZero&&keys.every(k=>summary[k]===0),summary};
 }catch{return {zeroConfirmed:false};}
}
export async function discover(reader:ManualReader,day:string){const a=list(obj(await reader.diagnosticAdsGet("/advertising/advertisers")).advertisers).map(obj).filter(x=>x.site_id==="MLB");if(!a.length)throw new SyncError("Nenhum anunciante brasileiro retornado.");const result:Group[]=[];const seen=new Set<string>();for(const adv of a){const advertiser=id(adv.advertiser_id);const rows=await pages(reader,"/advertising/MLB/advertisers/"+advertiser+"/product_ads/ad_groups/search",{date_from:day,date_to:day,metrics:fields.toUpperCase(),"filters[channel]":"marketplace"});for(const x of rows){const g=id(x.id);if(seen.has(g)||id(x.advertiser_id)!==advertiser)throw new SyncError("Grupo duplicado ou anunciante divergente.");seen.add(g);result.push({id:g,advertiser,campaign:id(x.campaign_id),type:String(x.ad_group_type??""),external:String(x.ad_group_external_id??""),...groupSummary(x.metrics)});}if(result.length>3000)throw new SyncError("Limite de 3.000 grupos excedido.");}return result;}
export async function groupRows(reader:ManualReader,g:Group,day:string){const raw=await pages(reader,"/advertising/MLB/product_ads/ad_groups/"+g.id+"/ads",{date_from:day,date_to:day,metrics:fields});const seen=new Set<string>();const result=raw.map(x=>{const mlb=String(x.item_id??""),campaign=id(x.campaign_id);if(!/^MLB\d+$/.test(mlb)||id(x.ad_group_id)!==g.id||seen.has(mlb+":"+campaign))throw new SyncError("MLB/grupo/campanha inválido ou duplicado.");seen.add(mlb+":"+campaign);return {mlb,campaign,group:g.id,metrics:metrics(x.metrics)};});return result;}
const compared=["impressions","clicks","cost","revenue","direct","indirect","units"] as const;
function diff(a:Metrics,b:Metrics){return Object.fromEntries(compared.map(k=>[k,a[k]-b[k]]));}
function changed(a:Metrics,b:Metrics){return compared.some(k=>a[k]!==b[k]);}
function sheetMetrics(r:Obj):Metrics{const direct=num(r.direct_sales),indirect=num(r.indirect_sales);return {impressions:num(r.impressions),clicks:num(r.clicks),cost:num(r.investment,true),revenue:num(r.revenue,true),direct,indirect,units:direct+indirect,directItems:0,indirectItems:0,items:0};}
export function compare(rows:AdRow[],sheet:Obj[],campaigns:Obj[]|null,issues:unknown[]){
 const api=new Map<string,Metrics>(),old=new Map<string,Metrics>(),apiTotal=zero(),sheetTotal=zero();const dup:string[]=[];const seen=new Set<string>();let unlinked=0;const apiByCampaign=new Map<string,Metrics>();
 for(const r of rows){const k=r.mlb+":"+r.campaign;if(seen.has(k))dup.push(k);seen.add(k);add(apiTotal,r.metrics);add(api.get(r.mlb)??(api.set(r.mlb,zero()),api.get(r.mlb)!),r.metrics);add(apiByCampaign.get(r.campaign)??(apiByCampaign.set(r.campaign,zero()),apiByCampaign.get(r.campaign)!),r.metrics);}
 for(const r of sheet){const m=sheetMetrics(r);add(sheetTotal,m);const mlb=String(r.mlb_raw??"").trim().toUpperCase().replace(/-/g,"");if(!/^MLB\d+$/.test(mlb)){unlinked++;continue;}add(old.get(mlb)??(old.set(mlb,zero()),old.get(mlb)!),m);}
 const differences=[...new Set([...api.keys(),...old.keys()])].sort().flatMap(mlb=>{const a=api.get(mlb),b=old.get(mlb);return !a||!b||changed(a,b)?[{mlb,api:a??null,planilha:b??null,difference:a&&b?diff(a,b):null}]:[];});
 const campaignDifferences=[];const campaignTotal={impressions:0,clicks:0,cost:0,revenue:0,units:0};const campaignKeys=["impressions","clicks","cost","revenue","units"] as const;const campaignIds=new Set<string>();
 if(campaigns)for(const c of campaigns){const k=id(c.id),m=obj(c.metrics),v={impressions:num(m.prints),clicks:num(m.clicks),cost:num(m.cost,true),revenue:num(m.total_amount,true),units:num(m.units_quantity)};if(campaignIds.has(k))dup.push("campanha:"+k);campaignIds.add(k);for(const f of campaignKeys)campaignTotal[f]+=v[f];const a=apiByCampaign.get(k);if(campaignKeys.some(f=>(a?.[f]??0)!==v[f]))campaignDifferences.push({id:k,name:c.name,api:a??null,saved:v});}
 if(campaigns)for(const [k,a] of apiByCampaign)if(!campaignIds.has(k)&&campaignKeys.some(f=>a[f]!==0))campaignDifferences.push({id:k,api:a,saved:null});
 const activeDifferences=differences.filter(r=>r.api&&r.planilha?changed(r.api,r.planilha):compared.some(k=>(r.api??r.planilha)?.[k]!==0));
 return {metricsMatch:sheet.length>0&&!!campaigns&&rows.length>0&&!dup.length&&!unlinked&&!changed(apiTotal,sheetTotal)&&!activeDifferences.length&&!campaignDifferences.length,validated:sheet.length>0&&!!campaigns&&rows.length>0&&!issues.length&&!dup.length&&!unlinked&&!changed(apiTotal,sheetTotal)&&!activeDifferences.length&&!campaignDifferences.length,apiRows:rows.length,sheetRows:sheet.length,apiMLBs:api.size,sheetMLBs:old.size,apiTotal,sheetTotal:sheet.length?sheetTotal:null,difference:sheet.length?diff(apiTotal,sheetTotal):null,campaignTotal:campaigns?campaignTotal:null,campaignDifferences,differences,activeDifferences:activeDifferences.length,duplicateKeys:dup,unlinkedSheetRows:unlinked,issues,moneyUnit:"centavos",note:"Diretas/indiretas comparam unidades; itens atribuídos também são retornados separadamente. Ausências não são zero."};
}

// A group-level explicit zero is not enough to skip a group belonging to a
// campaign whose daily totals show activity. Retain the original summary.
export function verifyActiveCampaignZeros(groups:Group[],campaigns:Obj[]):Group[]{
 const active=new Set(compare([],[],campaigns,[]).campaignDifferences.map(c=>c.id));
 return groups.map(g=>g.zeroConfirmed===true&&active.has(g.campaign)?{...g,verifyZero:true}:g);
}
