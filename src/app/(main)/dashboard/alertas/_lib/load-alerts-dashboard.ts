import { loadFullInboundsDashboard } from "@/app/(main)/dashboard/envios-full/_lib/load-full-inbounds-dashboard";
import { loadProductsDashboard } from "@/app/(main)/dashboard/produtos/_lib/load-products-dashboard";
import { loadPerformanceDashboard } from "@/app/(main)/dashboard/performance/_lib/load-performance-dashboard";
import type { FullApiOverview } from "@/lib/mercadolivre/full-overview";
import { createClient } from "@/lib/supabase/server";

export type OperationalAlertSeverity = "critical" | "warning" | "info";
export interface OperationalAlert { id: string; severity: OperationalAlertSeverity; category: "Vendas" | "Estoque FULL" | "Envios FULL" | "Publicidade"; title: string; description: string; href: string; value?: string }
export interface AlertsDashboardData { summary: { critical: number; warning: number; info: number; total: number }; alerts: OperationalAlert[]; resolved: { alertKey: string; resolvedAt: string }[] }

export async function loadAlertsDashboard(): Promise<AlertsDashboardData> {
  const supabase = await createClient();
  const { data: authData } = await supabase.auth.getUser();
  if (!authData.user) throw new Error("Usuário não autenticado.");
  const [products, performance, inbounds, conflictsResult, campaignsResult, listingsResult, latestListingsImportResult, latestAdsImportResult, visitsWithoutAdsResult, fullResult, adsResult] = await Promise.all([
    loadProductsDashboard(), loadPerformanceDashboard(), loadFullInboundsDashboard(),
    supabase.from("sales_import_conflicts").select("id, conflict_type, sale_number, sku_raw, mlb_raw, created_at").is("resolved_at", null).order("created_at", { ascending: false }).limit(20),
    supabase.rpc("get_campaign_history_data"),
    supabase.from("listings").select("mlb,title,status,current_price,promotional_price,updated_at").order("updated_at", { ascending: false }),
    supabase.from("imports").select("created_at").eq("import_type", "listings").in("status", ["completed", "completed_with_errors"]).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("imports").select("id").eq("import_type", "ad_metrics").in("status", ["completed", "completed_with_errors"]).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.rpc("get_listings_with_visits_without_ads"),
    supabase.rpc("get_full_api_overview"),
    supabase.rpc("get_ads_dashboard_data",{p_start:null,p_end:null}),
  ]);
  for (const result of [conflictsResult, campaignsResult, listingsResult, latestListingsImportResult, latestAdsImportResult]) {
    if (result.error) throw new Error(`Não foi possível concluir a varredura de alertas: ${result.error.message}`);
  }
  const alerts: OperationalAlert[] = [];
  for (const conflict of conflictsResult.data ?? []) alerts.push({ id: `sales-conflict-${conflict.id}`, severity: "critical", category: "Vendas", title: "Conflito de importação de venda", description: [conflict.sale_number ? `Venda ${conflict.sale_number}` : null, conflict.sku_raw ? `SKU ${conflict.sku_raw}` : null, conflict.conflict_type].filter(Boolean).join(" · "), href: "/importar-dados" });
  const fullApi=fullResult.data as FullApiOverview|null;
  if(fullResult.error||adsResult.error) throw new Error("Não foi possível consultar os dados de integração dos alertas.");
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
    alerts.push({ id: `campaign-stale-${campaign.campaignName}`, severity: "warning", category: "Publicidade", title: "Campanha sem alteração há 14+ dias", description: campaign.campaignName, value: `${campaign.daysWithoutChange} dias`, href: "/dashboard/publicidade" });
  }
  const adsData=adsResult.data as {period?:{start:string;end:string};campaigns?:Array<{campaignName:string;acos:number|null}>}|null;
  for (const campaign of (adsData?.campaigns ?? []).filter((row) => row.acos !== null && row.acos >= 0.35).slice(0, 15)) {
    alerts.push({ id: `campaign-acos-${campaign.campaignName}`, severity: "warning", category: "Publicidade", title: "ACOS alto: revisar campanha", description: `${campaign.campaignName} · ${adsData?.period?.start??""} a ${adsData?.period?.end??""}`, value: `${((campaign.acos ?? 0) * 100).toFixed(1).replace(".", ",")}%`, href: "/dashboard/publicidade" });
  }
  const latestAdsImport = latestAdsImportResult.data;
  const latestAdsRowsResult = latestAdsImport
    ? await supabase.from("ad_metrics").select("mlb_raw,ad_title,status,impressions,clicks,period_start,period_end").eq("import_id", latestAdsImport.id)
    : { data: [], error: null };
  if (latestAdsRowsResult.error) throw new Error(`Não foi possível carregar o último relatório de publicidade: ${latestAdsRowsResult.error.message}`);

  type AdsAlertRow = { mlb: string | null; title: string | null; impressions: number; clicks: number; periodStart: string | null; periodEnd: string | null };
  const latestAdsMlbs = [...new Set((latestAdsRowsResult.data ?? [])
    .map((metric) => String(metric.mlb_raw ?? "").trim().toUpperCase())
    .filter(Boolean))];
  const activeListingMlbs = new Set<string>();
  for (let index = 0; index < latestAdsMlbs.length; index += 100) {
    const { data: listingStatuses, error: listingStatusesError } = await supabase
      .from("listings")
      .select("mlb,status")
      .in("mlb", latestAdsMlbs.slice(index, index + 100));
    if (listingStatusesError) throw new Error(`Não foi possível conferir o status dos anúncios de Ads: ${listingStatusesError.message}`);
    for (const listing of listingStatuses ?? []) {
      const status = String(listing.status ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim()
        .toLocaleLowerCase("pt-BR");
      if (status === "ativo" || status === "active") {
        activeListingMlbs.add(String(listing.mlb ?? "").trim().toUpperCase());
      }
    }
  }
  const adsByMlb = new Map<string, AdsAlertRow>();
  for (const metric of latestAdsRowsResult.data ?? []) {
    const normalizedMlb = String(metric.mlb_raw ?? "").trim().toUpperCase();
    const adsStatus = String(metric.status ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLocaleLowerCase("pt-BR");
    if (!normalizedMlb || !activeListingMlbs.has(normalizedMlb)) continue;
    if (adsStatus !== "ativo" && adsStatus !== "active") continue;
    const key = normalizedMlb;
    const current = adsByMlb.get(key);
    if (current) {
      current.impressions += Number(metric.impressions ?? 0);
      current.clicks += Number(metric.clicks ?? 0);
    } else {
      adsByMlb.set(key, {
        mlb: metric.mlb_raw ?? null,
        title: metric.ad_title ?? null,
        impressions: Number(metric.impressions ?? 0),
        clicks: Number(metric.clicks ?? 0),
        periodStart: metric.period_start ?? null,
        periodEnd: metric.period_end ?? null,
      });
    }
  }
  const adsListings = [...adsByMlb.values()].sort((left, right) => right.impressions - left.impressions);
  const adImpressions = (row: AdsAlertRow) => row.impressions;
  const adClicks = (row: AdsAlertRow) => row.clicks;
  const adCtr = (row: AdsAlertRow) => row.impressions > 0 ? row.clicks / row.impressions : 0;
  const adsPeriodStart = adsListings.map((row) => row.periodStart).filter((value): value is string => Boolean(value)).sort()[0];
  const adsPeriodEnd = adsListings.map((row) => row.periodEnd).filter((value): value is string => Boolean(value)).sort().at(-1);
  const adsPeriod = adsPeriodStart && adsPeriodEnd
    ? `${adsPeriodStart.split("-").reverse().join("/")}–${adsPeriodEnd.split("-").reverse().join("/")}`
    : "último relatório";

  for (const row of adsListings.filter((row) => adImpressions(row) === 0)) {
    alerts.push({ id: `ads-no-impressions-${row.mlb ?? row.title ?? "unknown"}`, severity: "warning", category: "Publicidade", title: "Anúncio sem impressões (planilha)", description: `${row.mlb ?? "Anúncio sem MLB"} · ${row.title ?? "Sem título"} · ${adsPeriod}`, value: "0 impressões", href: "/dashboard/publicidade" });
  }
  for (const row of adsListings.filter((row) => adImpressions(row) >= 1000 && adCtr(row) < 0.003)) {
    const ctr = (adCtr(row) * 100).toFixed(2).replace(".", ",");
    alerts.push({ id: `ads-low-ctr-${row.mlb ?? row.title ?? "unknown"}`, severity: "warning", category: "Publicidade", title: "Muitas impressões e CTR baixo (planilha)", description: `${row.mlb ?? "Anúncio sem MLB"} · ${row.title ?? "Sem título"} · ${adsPeriod}`, value: `${adImpressions(row).toLocaleString("pt-BR")} imp. · CTR ${ctr}%`, href: "/dashboard/publicidade" });
  }

  const latestListingsImportAt = latestListingsImportResult.data?.created_at;
  const activeWithoutPromotion = (listingsResult.data ?? []).filter((listing) => {
    if (!latestListingsImportAt || new Date(listing.updated_at).getTime() < new Date(latestListingsImportAt).getTime()) return false;
    const status = String(listing.status ?? "").trim().toLocaleLowerCase("pt-BR");
    const currentPrice = Number(listing.current_price ?? 0);
    const promotionalPrice = listing.promotional_price === null ? null : Number(listing.promotional_price);
    return status === "ativo" && currentPrice > 0 && (promotionalPrice === null || promotionalPrice <= 0 || promotionalPrice >= currentPrice);
  });
  for (const listing of activeWithoutPromotion) {
    alerts.push({ id: `listing-no-promotion-${listing.mlb}`, severity: "info", category: "Publicidade", title: "Anúncio ativo sem promoção", description: `${listing.mlb} · ${listing.title}`, value: `R$ ${Number(listing.current_price).toFixed(2).replace(".", ",")}`, href: "/dashboard/produtos" });
  }
  for (const row of (performance?.visitsWithoutSales ?? []).filter((row) => row.visits >= 20)) {
    alerts.push({ id: `visits-no-sales-${row.mlb ?? row.sku ?? "unknown"}`, severity: "warning", category: "Publicidade", title: "Visitas sem vendas", description: `${row.mlb ?? row.sku ?? "Anúncio não vinculado"} · ${row.visits} visitas no período`, value: "0 vendas", href: "/dashboard/performance" });
  }

  if (visitsWithoutAdsResult.error) throw new Error(`Não foi possível identificar anúncios com visitas sem Ads: ${visitsWithoutAdsResult.error.message}`);
  for (const row of visitsWithoutAdsResult.data ?? []) {
    const period = row.period_start && row.period_end
      ? `${row.period_start.split("-").reverse().join("/")}–${row.period_end.split("-").reverse().join("/")}`
      : "período atual";
    alerts.push({ id: `ads-visits-no-ads-${row.mlb ?? "unknown"}`, severity: "info", category: "Publicidade", title: "Anúncio com visitas e sem Ads no relatório importado", description: `${row.mlb ?? "Anúncio sem MLB"} · ${row.title ?? "Sem título"} · ${period}`, value: `${Number(row.visits ?? 0).toLocaleString("pt-BR")} visitas`, href: "/dashboard/performance" });
  }

  if (alerts.length > 0) {
    const { error } = await supabase.from("operational_tasks").upsert(alerts.map((alert) => ({ alert_key: alert.id, created_by: authData.user.id, title: alert.title, description: alert.description, category: alert.category, priority: alert.severity === "critical" ? "critical" : alert.severity === "warning" ? "high" : "medium", status: "pending" })), { onConflict: "alert_key", ignoreDuplicates: true });
    if (error) throw new Error(`Não foi possível sincronizar os alertas com as tarefas: ${error.message}`);
  }
  const { data: resolved, error: resolvedError } = await supabase.from("alert_resolutions").select("alert_key, resolved_at").order("resolved_at", { ascending: false });
  if (resolvedError) throw new Error(`Não foi possível conferir os alertas resolvidos: ${resolvedError.message}`);
  const resolvedItems = (resolved ?? []).map((row) => ({ alertKey: row.alert_key, resolvedAt: row.resolved_at }));
  // Para anúncios sem promoção, uma resolução vale somente até a próxima importação.
  // Se a planilha nova continuar indicando ausência de promoção, o aviso volta automaticamente.
  const resolvedKeys = new Set(resolvedItems
    .filter((row) => {
      if (!row.alertKey.startsWith("listing-no-promotion-") || !latestListingsImportAt) return true;
      return new Date(row.resolvedAt).getTime() >= new Date(latestListingsImportAt).getTime();
    })
    .map((row) => row.alertKey));
  const visibleAlerts = alerts.filter((alert) => !resolvedKeys.has(alert.id));
  const summary = { critical: visibleAlerts.filter((alert) => alert.severity === "critical").length, warning: visibleAlerts.filter((alert) => alert.severity === "warning").length, info: visibleAlerts.filter((alert) => alert.severity === "info").length, total: visibleAlerts.length };
  return { summary, alerts: visibleAlerts, resolved: resolvedItems };
}
