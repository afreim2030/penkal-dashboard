import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { consolidateProfit,type HistoricalRow,type OperationalRow,type AdsSku } from "@/app/(main)/dashboard/lucro/_lib/consolidate-profit";
import type { SalesDashboardData } from "@/app/(main)/dashboard/vendas/_lib/load-sales-dashboard";
import type { PerformanceDashboardData } from "@/app/(main)/dashboard/performance/_lib/load-performance-dashboard";
import type { AbcdeDashboardData } from "@/app/(main)/dashboard/curva-abcde/_lib/load-abcde-dashboard";
import type { AdsDashboardData } from "@/app/(main)/dashboard/publicidade/_lib/load-ads-dashboard";
import { isCouponPromotion,type PromotionState } from "@/lib/mercadolivre/promotions";
import type { FullApiOverview } from "@/lib/mercadolivre/full-overview";
import type { Metric,Coverage,WindowResult,WindowKey,PriorityResult,Priority } from "@/lib/daily-skill/types";
import { blankMetric,windowFor,keys,yesterday,shift,fmtMoney,fmtPct,change } from "@/lib/daily-skill/analysis";

export const maxDuration=60;
type Client=Awaited<ReturnType<typeof createClient>>;
type AdsContext={summary:AdsDashboardData["summary"];coverage?:AdsDashboardData["coverage"];skuRows:AdsSku[];unattributed:number};
type Finance={financialDays:number;rows:OperationalRow[]};
type ApiContext={apiDays:number;completeDays:number};
type Range={start:string;end:string};
async function activeListings(s:Client,accountId:string){const ids=new Set<string>();for(let from=0;;from+=500){const {data,error}=await s.from("listings").select("mlb,status").eq("account_id",accountId).order("id").range(from,from+499);if(error||!data)return null;for(const r of data)if(["ATIVO","ATIVA","ACTIVE"].includes(normalize(r.status))&&r.mlb)ids.add(normalize(r.mlb));if(data.length<500)return ids;}}
type Replenishment={asOf:string|null;coverage?:Record<string,number>;rows:Array<{sku:string;name:string;sales7:number;sales30:number}>};
const finite=(n:unknown):n is number=>typeof n==="number"&&Number.isFinite(n);
const clean=(n:unknown)=>finite(n)?n:null;
const normalize=(v:string|null|undefined)=>v?.trim().toUpperCase()??"";
async function rpc<T>(s:Client,name:string,args?:Record<string,unknown>):Promise<T|null>{
 try{const {data,error}=await s.rpc(name,args);return error||data===null?null:data as T;}catch{return null;}
}
function salesMetric(sales:SalesDashboardData|null,r:Range,expected:number){
 const rows=(sales?.daily??[]).filter(rw=>rw.date&&rw.date>=r.start&&rw.date<=r.end&&rw.coverageStatus==="complete");
 const days=new Set(rows.map(rw=>rw.date)).size,m=blankMetric();
 if(days===expected&&rows.every(rw=>[rw.revenue,rw.orders,rw.units,rw.cancelledOrders].every(finite))){
  m.revenue=rows.reduce((a,x)=>a+x.revenue,0);m.orders=rows.reduce((a,x)=>a+x.orders,0);m.units=rows.reduce((a,x)=>a+x.units,0);m.ticket=m.orders>0?m.revenue/m.orders:null;
  m.cancelled=rows.reduce((a,x)=>a+x.cancelledOrders,0);m.cancelledRevenue=rows.every(x=>finite(x.cancelledRevenue))?rows.reduce((a,x)=>a+(x.cancelledRevenue??0),0):null;
 }
 return {metric:m,days:sales?days:null};
}
async function financeRange(s:Client,r:Range,expected:number,metric:Metric,notes:string[],label:string){
 const args={p_start:r.start,p_end:r.end};
 const [ads,api]=await Promise.all([rpc<AdsContext>(s,"get_profit_ads_context",args),rpc<ApiContext>(s,"get_profit_api_context",args)]);
 const ac=ads?.coverage,adsDays=ac?ac.apiDays+ac.sheetDays+(ac.detailDays??0):null,adsComplete=adsDays===expected;
 if(adsComplete&&ads){metric.investment=clean(ads.summary.investment);metric.roas=clean(ads.summary.roas);metric.acos=clean(ads.summary.acos);metric.adsRevenue=clean(ads.summary.revenue);metric.impressions=clean(ads.summary.impressions);metric.clicks=clean(ads.summary.clicks);metric.cpc=ads.summary.clicks>0?clean(ads.summary.cpc):null;metric.ctr=ads.summary.impressions>0?clean(ads.summary.ctr):null;if(ads.summary.salesComplete===true){metric.direct=clean(ads.summary.directSales);metric.indirect=clean(ads.summary.indirectSales);}if(metric.revenue!==null&&metric.revenue>0&&metric.investment!==null)metric.tacos=metric.investment/metric.revenue;}
 else notes.push(label+": cobertura de publicidade incompleta.");
 let finance=false;const skuPriorities:Priority[]=[];
 if(api?.completeDays===expected&&adsComplete&&ads){
  const [history,operational]=await Promise.all([rpc<HistoricalRow[]>(s,"get_profit_by_product",args),rpc<Finance>(s,"get_profit_operational_context",args)]);
  if(Array.isArray(history)&&operational&&Array.isArray(operational.rows)&&Array.isArray(ads.skuRows)){
   const adsBySku=ac?.apiDays===0&&finite(ads.unattributed)&&Math.abs(ads.unattributed)<.01;
   const calculated=consolidateProfit(history,operational.rows,ads.skuRows,true,adsBySku);
   for(const row of calculated.rows){if(row.sku&&row.sku!=="Sem SKU"&&row.afterAds!==null&&row.afterAds<0&&row.adsInvestment!==null&&row.adsInvestment>0)skuPriorities.push({id:"profit-negative:"+row.sku,level:"critical",category:"Lucro e publicidade",title:"Prejuízo após Ads: "+row.name,detail:"Lucro operacional "+fmtMoney(row.afterAds)+" · Ads "+fmtMoney(row.adsInvestment),action:"Revisar custo, encargos e publicidade do SKU antes de decidir ajustes.",href:"/dashboard/lucro",sku:row.sku,score:90});}
   finance=api.apiDays===operational.financialDays&&calculated.unknownContribution===0&&calculated.confirmedContribution!==null&&metric.investment!==null;
   if(finance){metric.profit=calculated.confirmedContribution!-metric.investment!;const total=calculated.rows.reduce((sum,row)=>sum+row.revenue,0);metric.margin=total>0?metric.profit/total:null;}
  }
 }
 if(!finance)notes.push(label+": lucro integral não confirmado (vendas, custos, financeiro ou publicidade).");
 return {adsDays,finance,skuPriorities};
}
async function buildWindow(s:Client,key:WindowKey,end:string):Promise<WindowResult>{
 const w=windowFor(key,end),args={p_start:w.start,p_end:w.end},notes:string[]=[];
 const [sales,perf]=await Promise.all([rpc<SalesDashboardData>(s,"get_sales_dashboard_data"),rpc<PerformanceDashboardData>(s,"get_performance_dashboard_data",args)]);
 const cur=salesMetric(sales,w,w.days),prev=salesMetric(sales,{start:w.previousStart,end:w.previousEnd},w.days);
 if(cur.days!==w.days||prev.days!==w.days)notes.push("Vendas: comparação somente com todos os dias confirmados.");
 const current=cur.metric,previous=prev.metric;
 const cp=perf?.coverage.selectedDays??null,pp=perf?.coverage.previousDays??null;
 if(cp===w.days&&perf?.periods.last7){current.visits=clean(perf.periods.last7.visits);current.conversion=perf.periods.last7.visits>0?clean(perf.periods.last7.conversion):null;}
 if(pp===w.days&&perf?.periods.previous7){previous.visits=clean(perf.periods.previous7.visits);previous.conversion=perf.periods.previous7.visits>0?clean(perf.periods.previous7.conversion):null;}
 if(cp!==w.days||pp!==w.days)notes.push("Performance: cobertura incompleta; visitas/conversão indisponíveis no intervalo afetado.");
 const fa=await financeRange(s,w,w.days,current,notes,"Atual");
 const fb=await financeRange(s,{start:w.previousStart,end:w.previousEnd},w.days,previous,notes,"Anterior");
 const coverage:Coverage={sales:cur.days,performance:cp,ads:fa.adsDays,finance:fa.finance,expected:w.days};
 const previousCoverage:Coverage={sales:prev.days,performance:pp,ads:fb.adsDays,finance:fb.finance,expected:w.days};
 return {...w,current,previous,coverage,previousCoverage,notes,skuPriorities:key==="7d"?fa.skuPriorities:[]};
}
async function priorities(s:Client,accountId:string,end:string):Promise<PriorityResult>{
 const w=windowFor("7d",end),args={p_start:w.start,p_end:w.end},items:Priority[]=[],notes:string[]=[];
 const [curve,ads,full,replenishment]=await Promise.all([rpc<AbcdeDashboardData>(s,"get_abc_curve_dashboard_data",args),rpc<AdsDashboardData>(s,"get_ads_dashboard_data",args),rpc<FullApiOverview>(s,"get_full_api_overview"),rpc<Replenishment>(s,"get_full_replenishment_data")]);
 const [catalog,promoResult,listingResult]=await Promise.all([rpc<{catalogApiAt:string|null}>(s,"get_operational_alert_context"),s.from("mercado_livre_promotion_syncs").select("catalog_at,completed_at,rows,targets").eq("account_id",accountId).maybeSingle(),activeListings(s,accountId)]);
 const active=listingResult;
 const isActive=(mlb:string|null)=>!!mlb&&!!active&&active.has(normalize(mlb));
 const complete=curve?.coverage?.currentDays===7,compare=complete&&curve?.coverage?.previousDays===7;
 const rank=new Map((complete?curve?.rows??[]:[]).filter(r=>r.mlb).map(r=>[normalize(r.mlb),r]));
 const add=(p:Priority)=>items.push(p);
 if(compare&&curve){
  for(const r of curve.rows){
   if(!isActive(r.mlb))continue;
   const important=["A","B"].includes(r.currentCurve)||["A","B"].includes(r.previousCurve??"");
   const drop=change(r.currentSales,r.previousSales);
   if(important&&drop!==null&&drop<-.15)add({id:"sales-drop:"+r.mlb,level:drop<=-.25?"critical":"warning",category:"Performance",title:"Queda de vendas: "+r.productName,detail:fmtPct(drop)+" · "+r.previousSales+" → "+r.currentSales+" vendas em 7 dias · Curva "+r.currentCurve,action:"Investigar visitas, conversão, estoque e promoções.",href:"/dashboard/performance",sku:r.sku,mlb:r.mlb,score:drop<=-.25?90:78});
  }
 }else notes.push("Performance: queda por anúncio exige dois períodos completos de 7 dias.");
 if(complete&&curve){
  const totals=curve.rows.reduce((a,r)=>({visits:a.visits+r.currentVisits,sales:a.sales+r.currentSales}),{visits:0,sales:0});
  const mean=totals.visits>0?totals.sales/totals.visits:null;
  if(mean!==null&&mean>0)for(const r of curve.rows){
   if(!isActive(r.mlb))continue;
   if(r.currentVisits>=100&&r.currentConversion<mean*.5)add({id:"low-conversion:"+r.mlb,level:"warning",category:"Performance",title:"Visitas com baixa conversão: "+r.productName,detail:r.currentVisits+" visitas · "+fmtPct(r.currentConversion)+" de conversão vs. "+fmtPct(mean)+" no conjunto analisado",action:"Revisar oferta, preço e disponibilidade.",href:"/dashboard/performance",sku:r.sku,mlb:r.mlb,score:62});
   if(r.currentVisits>=30&&r.currentVisits<100&&r.currentSales>=3&&r.currentConversion>mean*1.5)add({id:"conversion-opportunity:"+r.mlb,level:"opportunity",category:"Performance",title:"Potencial de tráfego: "+r.productName,detail:r.currentVisits+" visitas · "+fmtPct(r.currentConversion)+" de conversão",action:"Avaliar formas de aumentar a exposição.",href:"/dashboard/performance",sku:r.sku,mlb:r.mlb,score:48});
  }
 }
 const fullSummary=full?{asOf:full.asOf,physical:full.summary.physical,available:full.summary.available,unavailable:full.summary.unavailable,inventories:full.summary.inventories,physicalCount:full.summary.physical_count}:null;
 if(full&&replenishment?.coverage?.["30"]===30&&replenishment.asOf===end){
  const demand=new Map(replenishment.rows.map(r=>[r.sku,r]));
  for(const r of full.rows){
   if(!r.sku||r.available===null||!finite(r.available))continue;
   const d=demand.get(r.sku);if(!d)continue;
   const velocity=d.sales30/30;
   if(velocity>0&&r.available/velocity<=7){const cover=r.available/velocity;add({id:"full-rupture:"+r.sku,level:"critical",category:"Estoque FULL",title:"Risco de ruptura: "+r.name,detail:r.available+" un. aptas · "+cover.toFixed(1).replace(".",",")+" dias de cobertura estimada (vendas 30 dias)",action:"Conferir entradas pendentes e priorizar reposição.",href:"/dashboard/reposicao-full",sku:r.sku,score:cover===0?100:93});}
   if(r.physical!==null&&r.physical>0&&d.sales30===0)add({id:"full-stopped:"+r.sku,level:"warning",category:"Estoque FULL",title:"Estoque sem vendas em 30 dias: "+r.name,detail:r.physical+" un. físicas confirmadas",action:"Avaliar promoção rentável, recuperação ou retirada.",href:"/dashboard/estoque-full",sku:r.sku,score:68});
  }
 }else notes.push("Full: risco de ruptura por SKU requer estoque informado e 30 dias de vendas completos até a data de referência.");
 if(full&&full.summary.physical_count<full.summary.inventories)notes.push("Full: quantidade física disponível em "+full.summary.physical_count+"/"+full.summary.inventories+" inventários. Campos ausentes não são zero.");
 notes.push("Nota oficial e capacidade Full: ainda não integradas; nenhuma pontuação estimada.");
 const promo=promoResult.data as Pick<PromotionState,"catalog_at"|"completed_at"|"rows"|"targets">|null;
 const promoValid=!promoResult.error&&!!promo?.completed_at&&!!catalog?.catalogApiAt&&Date.parse(promo.catalog_at)===Date.parse(catalog.catalogApiAt)&&promo.rows.length===promo.targets.length;
 let promoSummary:PriorityResult["promotions"]=null;
 if(promoValid&&promo){
  let activeCount=0,eligibleCount=0,unknown=0;
  for(const r of promo.rows){
   if(!Array.isArray(r.offers)){unknown++;continue;}
   const offers=r.offers.filter(p=>!isCouponPromotion(p.type));
   const started=offers.some(p=>p.status==="started");
   if(started)activeCount++;
   const candidates=offers.filter(p=>p.status==="candidate"&&offers.every(o=>o.type!==p.type||o.id!==p.id||["candidate","finished"].includes(o.status)));
   if(!started&&offers.some(p=>!["candidate","pending","finished","started"].includes(p.status)))unknown++;
   if(candidates.length)eligibleCount++;
   const row=rank.get(normalize(r.mlb));
   if(candidates.length&&row&&["A","B"].includes(row.currentCurve)&&isActive(r.mlb))add({id:"promotion-opportunity:"+r.mlb,level:"opportunity",category:"Promoções",title:"Campanha elegível: "+r.title,detail:"Curva "+row.currentCurve+" · "+candidates.length+" campanha(s) elegível(is) sem participação/programação na mesma campanha",action:"Conferir oportunidades na página Promoções.",href:"/dashboard/produtos?tab=promocoes",mlb:r.mlb,sku:r.sku,score:row.currentCurve==="A"?62:55});
  }
  promoSummary={asOf:promo.completed_at!,active:activeCount,eligible:eligibleCount,unknown};
 }else notes.push("Promoções: coleta completa correspondente ao catálogo atual não confirmada.");
 const adsCoverage=ads?.coverage;
 if(adsCoverage&&adsCoverage.sheetDays+(adsCoverage.detailDays??0)===7&&ads){
  for(const a of ads.listings){
   if(!a.mlb||!isActive(a.mlb)||!finite(a.investment)||a.investment<=0||!finite(a.revenue))continue;
   if(a.revenue===0)add({id:"ads-no-return:"+a.mlb,level:"warning",category:"Publicidade",title:"Ads sem receita atribuída: "+(a.title??a.mlb),detail:fmtMoney(a.investment)+" investidos em 7 dias · receita atribuída R$ 0,00",action:"Revisar desempenho e margem antes de ajustar anúncios.",href:"/dashboard/publicidade",mlb:a.mlb,score:Math.min(85,60+a.investment/10)});
  }
 }else notes.push("Publicidade: diagnóstico por MLB requer 7 dias de detalhamento completo.");
 if(!listingResult)notes.push("Status dos anúncios não confirmado; oportunidades por MLB não foram classificadas.");
 return {items:items.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)),notes,full:fullSummary,promotions:promoSummary};
}
export async function POST(req:Request){
 try{
  const body=await req.json() as {accountId?:string;step?:string;reference?:string};
  const s=await createClient(),{data:auth}=await s.auth.getUser();
  if(!auth.user)return NextResponse.json({message:"Usuário não autenticado."},{status:401});
  const {data:accountId,error}=await s.rpc("get_active_marketplace_account_id");
  if(error||!accountId||accountId!==body.accountId)return NextResponse.json({message:"A conta ativa mudou. Atualize a página antes de rodar novamente."},{status:409});
  const current=yesterday(),end=body.reference??current;
  if(end!==current&&end!==shift(current,-1))return NextResponse.json({message:"Data de referência inválida. Rode a análise novamente."},{status:400});
  const result=body.step==="priorities"?await priorities(s,accountId,end):keys.includes(body.step as WindowKey)?await buildWindow(s,body.step as WindowKey,end):null;
  if(!result)return NextResponse.json({message:"Etapa desconhecida."},{status:400});
  const {data:confirmed,error:checkError}=await s.rpc("get_active_marketplace_account_id");
  if(checkError||confirmed!==accountId)return NextResponse.json({message:"A conta ativa mudou durante a análise. Rode novamente."},{status:409});
  return NextResponse.json({accountId,reference:end,result},{headers:{"Cache-Control":"no-store"}});
 }catch{return NextResponse.json({message:"Não foi possível concluir esta etapa da análise."},{status:500});}
}
