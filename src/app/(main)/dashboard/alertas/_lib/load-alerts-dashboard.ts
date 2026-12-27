import { isCouponPromotion,type PromotionState } from "@/lib/mercadolivre/promotions";
import { loadFullInboundsDashboard } from "@/app/(main)/dashboard/envios-full/_lib/load-full-inbounds-dashboard";
import { loadProductsDashboard } from "@/app/(main)/dashboard/produtos/_lib/load-products-dashboard";
import type { FullApiOverview } from "@/lib/mercadolivre/full-overview";
import { createClient } from "@/lib/supabase/server";

export type OperationalAlertSeverity = "critical" | "warning" | "info";
export interface OperationalAlert { id: string; severity: OperationalAlertSeverity; category: "Vendas" | "Estoque FULL" | "Envios FULL" | "Publicidade"; title: string; description: string; href: string; value?: string }
export interface AlertsDashboardData { summary: { critical: number; warning: number; info: number; total: number }; alerts: OperationalAlert[]; resolved: { alertKey: string; resolvedAt: string }[] }

export async function loadAlertsDashboard(): Promise<AlertsDashboardData> {
  const supabase = await createClient();
  const { data: authData } = await supabase.auth.getUser();
  if (!authData.user) throw new Error("Usuário não autenticado.");
  const { data: accountId, error: accountError } = await supabase.rpc("get_active_marketplace_account_id");
  if(accountError||!accountId)throw new Error("Não foi possível identificar a conta ativa.");
  const [products, inbounds, conflictsResult, campaignsResult, listingsResult, latestListingsImportResult, fullResult, contextResult] = await Promise.all([
    loadProductsDashboard(), loadFullInboundsDashboard(),
    supabase.from("sales_import_conflicts").select("id, conflict_type, sale_number, sku_raw, mlb_raw, created_at").eq("account_id",accountId).is("resolved_at", null).order("created_at", { ascending: false }).limit(20),
    supabase.rpc("get_campaign_history_data"),
    supabase.from("listings").select("mlb,title,status,current_price,promotional_price,updated_at").eq("account_id",accountId).order("updated_at", { ascending: false }),
    supabase.from("imports").select("created_at").eq("account_id",accountId).eq("import_type", "listings").in("status", ["completed", "completed_with_errors"]).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.rpc("get_full_api_overview"),
    supabase.rpc("get_operational_alert_context"),
  ]);
  for (const result of [conflictsResult, campaignsResult, listingsResult, latestListingsImportResult]) {
    if (result.error) throw new Error(`Não foi possível concluir a varredura de alertas: ${result.error.message}`);
  }
  const alerts: OperationalAlert[] = [];
  for (const conflict of conflictsResult.data ?? []) alerts.push({ id: `sales-conflict-${conflict.id}`, severity: "critical", category: "Vendas", title: "Conflito de importação de venda", description: [conflict.sale_number ? `Venda ${conflict.sale_number}` : null, conflict.sku_raw ? `SKU ${conflict.sku_raw}` : null, conflict.conflict_type].filter(Boolean).join(" · "), href: "/importar-dados" });
  const fullApi=fullResult.data as FullApiOverview|null;
  if(fullResult.error||contextResult.error) throw new Error("Não foi possível consultar os dados de integração dos alertas.");
  if(fullApi){
    const bySku=new Map((products?.products??[]).map(p=>[p.sku,p]));
    const days=products?.asOf.salesDaysAvailable??0;
    const eligible=fullApi.rows.flatMap(r=>{const p=r.sku?bySku.get(r.sku):undefined;if(!p||r.available===null||days!==30||p.unitsPeriod<=0)return [];return [{row:r,product:p,days:r.available/(p.unitsPeriod/30)}];});
    for(const x of eligible.filter(x=>x.days<=14).sort((a,b)=>a.days-b.days).slice(0,20)) alerts.push({id:`full-rupture-${x.product.sku}`,severity:x.days<=7?"critical":"warning",category:"Estoque FULL",title:`Risco de ruptura: ${x.product.sku}`,description:`${x.product.name} · ${x.row.available} un. disponíveis confirmadas na API`,value:`${Math.floor(x.days)} dias estimados`,href:"/dashboard/reposicao-full"});
    for(const r of fullApi.rows.filter(r=>r.physical!==null&&r.physical>0&&r.sku&& (bySku.get(r.sku)?.daysSinceSale??0)>=30).slice(0,15)) alerts.push({id:`full-stopped-${r.sku}`,severity:"warning",category:"Estoque FULL",title:`Produto parado com estoque FULL: ${r.sku}`,description:`${r.name} · ${r.physical} un. físicas confirmadas`,value:`${bySku.get(r.sku!)?.daysSinceSale} dias sem vender`,href:"/dashboard/produtos"});
    if(fullApi.summary.physical_count<fullApi.summary.inventories||fullApi.unresolved>0) alerts.push({id:"full-api-coverage",severity:"info",category:"Estoque FULL",title:"Cobertura física parcial da API",description:`${fullApi.summary.physical_count}/${fullApi.summary.inventories} inventários com quantidade física informada. Não foi presumido estoque zero nos demais.`,href:"/dashboard/estoque-full"});
  } else {
  const lowStock = (products?.products ?? []).filter((product) => product.fullStock > 0 && product.stockDays !== null && product.stockDays <= 14).sort((left, right) => (left.stockDays ?? 99) - (right.stockDays ?? 99)).slice(0, 20);
  for (const product of lowStock) alerts.push({ id: `full-rupture-${product.sku}`, severity: (product.stockDays ?? 99) <= 7 ? "critical" : "warning", category: "Estoque FULL", title: `Risco de ruptura: ${product.sku}`, description: `${product.name} · ${product.fullStock} un. na planilha FULL`, value: `${product.stockDays} dias`, href: "/dashboard/reposicao-full" });
  const stopped = (products?.products ?? []).filter((product) => product.fullStock > 0 && (product.daysSinceSale ?? 0) >= 30).sort((a,b)=>(b.daysSinceSale??0)-(a.daysSinceSale??0)).slice(0, 15);
  for (const product of stopped) alerts.push({ id: `full-stopped-${product.sku}`, severity: "warning", category: "Estoque FULL", title: `Produto parado com estoque FULL: ${product.sku}`, description: `${product.name} · ${product.fullStock} un. na planilha histórica`, value: `${product.daysSinceSale} dias sem vender`, href: "/dashboard/produtos" });
  }
  for (const inbound of (inbounds?.inbounds ?? []).filter((row) => row.hasDifference).slice(0, 20)) alerts.push({ id: `inbound-difference-${inbound.inboundId}`, severity: "info", category: "Envios FULL", title: `Diferença no envio ${inbound.inboundId}`, description: `${inbound.declared} declaradas · ${inbound.processed} processadas`, value: `${inbound.difference > 0 ? "+" : ""}${inbound.difference} un.`, href: "/dashboard/envios-full" });

  const campaignData = campaignsResult.data as { campaigns?: Array<{ campaignName: string; daysWithoutChange: number; acos: number | null; roas: number | null }> } | null;
  for (const campaign of (campaignData?.campaigns ?? []).filter((row) => row.daysWithoutChange >= 14).slice(0, 20)) {
    alerts.push({ id: `campaign-stale-${campaign.campaignName}`, severity: "warning", category: "Publicidade", title: "Campanha sem alteração registrada há 14+ dias", description: campaign.campaignName, value: `${campaign.daysWithoutChange} dias`, href: "/dashboard/publicidade" });
  }
  type AlertContext = {
    period:{start:string|null;end:string|null};
    coverage:{performanceDays:number;adsDays:number};
    catalogApiAt:string|null;
    campaigns:Array<{campaignName:string;acos:number|null}>;
    ads:Array<{mlb:string;title:string|null;impressions:number;clicks:number}>;
    noSales:Array<{mlb:string;title:string;visits:number;sales:number}>;
    noAds:Array<{mlb:string;title:string;visits:number}>;
  };
  const ctx=contextResult.data as AlertContext|null;
  if(!ctx)throw new Error("Não foi possível conferir a cobertura integrada dos alertas.");
  const fmt=(d:string|null)=>d?d.split("-").reverse().join("/"):"—";
  const period=`${fmt(ctx.period.start)} a ${fmt(ctx.period.end)}`;
  if(ctx.coverage.adsDays!==7||ctx.coverage.performanceDays!==7){
    alerts.push({id:"alert-coverage-partial",severity:"info",category:"Publicidade",title:"Cobertura parcial de publicidade ou performance",description:`${period} · Ads por MLB: ${ctx.coverage.adsDays}/7 · Performance: ${ctx.coverage.performanceDays}/7. Alertas que dependem de dados incompletos não foram calculados.`,href:"/dashboard/integracao-mercadolivre"});
  }
  for(const campaign of ctx.campaigns.filter(row=>row.acos!==null&&row.acos>=0.35).slice(0,15)){
    alerts.push({id:`campaign-acos-${campaign.campaignName}`,severity:"warning",category:"Publicidade",title:"ACOS alto: revisar campanha",description:`${campaign.campaignName} · ${period}`,value:`${((campaign.acos??0)*100).toFixed(1).replace(".",",")}%`,href:"/dashboard/publicidade"});
  }
  for(const row of ctx.ads.filter(row=>row.impressions===0)){
    alerts.push({id:`ads-no-impressions-${row.mlb}`,severity:"warning",category:"Publicidade",title:"Anúncio sem impressões",description:`${row.mlb} · ${row.title??"Sem título"} · ${period}`,value:"0 impressões",href:"/dashboard/publicidade"});
  }
  for(const row of ctx.ads.filter(row=>row.impressions>=1000&&row.clicks/row.impressions<0.003)){
    alerts.push({id:`ads-low-ctr-${row.mlb}`,severity:"warning",category:"Publicidade",title:"Muitas impressões e CTR baixo",description:`${row.mlb} · ${row.title??"Sem título"} · ${period}`,value:`${row.impressions.toLocaleString("pt-BR")} imp. · CTR ${(row.clicks/row.impressions*100).toFixed(2).replace(".",",")}%`,href:"/dashboard/publicidade"});
  }
  const latestListingsImportAt = latestListingsImportResult.data?.created_at;
  const {data:promotionSnapshot,error:promotionError}=await supabase.from("mercado_livre_promotion_syncs").select("catalog_at,completed_at,rows,targets").eq("account_id",accountId).maybeSingle();
  const promo=promotionSnapshot as Pick<PromotionState,"catalog_at"|"completed_at"|"rows"|"targets">|null;
  const apiCurrent=Boolean(!promotionError&&promo?.completed_at&&ctx.catalogApiAt&&Date.parse(promo.catalog_at)===Date.parse(ctx.catalogApiAt)&&promo.rows.length===promo.targets.length);
  const promotionsCurrent=!apiCurrent&&Boolean(latestListingsImportAt&&(!ctx.catalogApiAt||Date.parse(latestListingsImportAt)>=Date.parse(ctx.catalogApiAt)));
  const latestPromotionAt=apiCurrent?promo?.completed_at:latestListingsImportAt;
  if(apiCurrent&&promo){
    const unknown=promo.rows.filter(r=>!Array.isArray(r.offers)||r.offers.filter(p=>!isCouponPromotion(p.type)).some(p=>!["started","pending","candidate","finished"].includes(p.status)));
    for(const r of promo.rows.filter(r=>Array.isArray(r.offers)&&r.offers.filter(p=>!isCouponPromotion(p.type)).every(p=>["candidate","pending","finished"].includes(p.status)))){
      alerts.push({id:`listing-no-promotion-${r.mlb}`,severity:"info",category:"Publicidade",title:"Anúncio ativo sem promoção (API)",description:`${r.mlb} · ${r.title}`,href:"/dashboard/produtos?tab=promocoes"});
    }
    if(unknown.length)alerts.push({id:"listing-promotion-coverage",severity:"info",category:"Publicidade",title:"Promoções parcialmente confirmadas",description:`${unknown.length} anúncio(s) sem situação confirmada na API. Não foram classificados como sem promoção.`,href:"/dashboard/produtos?tab=promocoes"});
  }else{
  const activeWithoutPromotion = (promotionsCurrent?listingsResult.data??[]:[]).filter((listing) => {
    if (!latestListingsImportAt || new Date(listing.updated_at).getTime() < new Date(latestListingsImportAt).getTime()) return false;
    const status = String(listing.status ?? "").trim().toLocaleLowerCase("pt-BR");
    const currentPrice = Number(listing.current_price ?? 0);
    const promotionalPrice = listing.promotional_price === null ? null : Number(listing.promotional_price);
    return status === "ativo" && currentPrice > 0 && (promotionalPrice === null || promotionalPrice <= 0 || promotionalPrice >= currentPrice);
  });
  for (const listing of activeWithoutPromotion) {
    alerts.push({ id: `listing-no-promotion-${listing.mlb}`, severity: "info", category: "Publicidade", title: "Anúncio ativo sem promoção (planilha)", description: `${listing.mlb} · ${listing.title}`, value: `R$ ${Number(listing.current_price).toFixed(2).replace(".", ",")}`, href: "/dashboard/produtos" });
  }
  if(!promotionsCurrent)alerts.push({id:"listing-promotion-coverage",severity:"info",category:"Publicidade",title:"Dados de promoção não confirmados",description:"Sincronize as promoções dos anúncios ativos na aba Produtos. Dados antigos ou incompletos não geram alertas de ausência de promoção.",href:"/dashboard/produtos?tab=promocoes"});
  }
  for(const row of ctx.noSales)alerts.push({id:`visits-no-sales-${row.mlb}`,severity:"warning",category:"Publicidade",title:"Visitas sem vendas",description:`${row.mlb} · ${row.title} · ${period}`,value:`${row.visits.toLocaleString("pt-BR")} visitas · 0 vendas`,href:"/dashboard/performance"});
  for(const row of ctx.noAds)alerts.push({id:`ads-visits-no-ads-${row.mlb}`,severity:"info",category:"Publicidade",title:"Visitas sem atividade de Ads registrada",description:`${row.mlb} · ${row.title} · ${period}`,value:`${row.visits.toLocaleString("pt-BR")} visitas`,href:"/dashboard/performance"});
  if (alerts.length > 0) {
    const { error } = await supabase.from("operational_tasks").upsert(alerts.map((alert) => ({ account_id: accountId, alert_key: alert.id, created_by: authData.user.id, title: alert.title, description: alert.description, category: alert.category, priority: alert.severity === "critical" ? "critical" : alert.severity === "warning" ? "high" : "medium", status: "pending" })), { onConflict: "account_id,alert_key", ignoreDuplicates: true });
    if (error) throw new Error(`Não foi possível sincronizar os alertas com as tarefas: ${error.message}`);
  }
  const { data: resolved, error: resolvedError } = await supabase.from("alert_resolutions").select("alert_key, resolved_at").eq("account_id",accountId).order("resolved_at", { ascending: false });
  if (resolvedError) throw new Error(`Não foi possível conferir os alertas resolvidos: ${resolvedError.message}`);
  const resolvedItems = (resolved ?? []).map((row) => ({ alertKey: row.alert_key, resolvedAt: row.resolved_at }));
  // Para anúncios sem promoção, uma resolução vale somente até a próxima importação.
  // Se a planilha nova continuar indicando ausência de promoção, o aviso volta automaticamente.
  const resolvedKeys = new Set(resolvedItems
    .filter((row) => {
      if (!row.alertKey.startsWith("listing-no-promotion-") || !latestPromotionAt) return true;
      return new Date(row.resolvedAt).getTime() >= new Date(latestPromotionAt).getTime();
    })
    .map((row) => row.alertKey));
  const visibleAlerts = alerts.filter((alert) => !resolvedKeys.has(alert.id));
  const summary = { critical: visibleAlerts.filter((alert) => alert.severity === "critical").length, warning: visibleAlerts.filter((alert) => alert.severity === "warning").length, info: visibleAlerts.filter((alert) => alert.severity === "info").length, total: visibleAlerts.length };
  return { summary, alerts: visibleAlerts, resolved: resolvedItems };
}
