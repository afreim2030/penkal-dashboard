import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { createClient } from "@/lib/supabase/server";
import { importUnitCosts, saveUnitCost } from "./_actions/cost-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Link from "next/link";
import { ProfitResultsTable } from "./_components/profit-results-table";

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const integer = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat("pt-BR", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
const businessDate = (instant = new Date()) => {
  const values = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => values.find((value) => value.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const shiftDate = (date: string, days: number) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

export default async function Page({ searchParams }: { searchParams: Promise<{ period?: string; start?: string; end?: string; costFilter?: string }> }) {
  const { period = "7d", start: requestedStart, end: requestedEnd, costFilter } = await searchParams;
  const isDate = (value: string | undefined) => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));
  const hasCustomRange = isDate(requestedStart) && isDate(requestedEnd) && requestedStart! <= requestedEnd! && requestedStart! < businessDate();
  const supabase = await createClient();
  const { data: account, error: accountError } = await supabase.rpc("get_active_marketplace_account_id");
  if (accountError || !account) throw new Error("Não foi possível identificar a conta ativa.");
  
  const today = businessDate();
  
  const yesterday = shiftDate(today, -1);
  const end = hasCustomRange ? (requestedEnd! > yesterday ? yesterday : requestedEnd!) : period === "yesterday" ? today : yesterday;
  const monthStart = `${end.slice(0, 8)}01`;
  const days = hasCustomRange ? Math.max(1, Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${requestedStart}T12:00:00Z`)) / 86_400_000) + 1) : period === "yesterday" ? 1 : period === "7d" ? 7 : period === "30d" ? 30 : period === "month" ? Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${monthStart}T12:00:00Z`)) / 86_400_000) + 1 : 1;
  const selectedEnd = !hasCustomRange && period === "yesterday" ? shiftDate(end, -1) : end;
  const start = hasCustomRange ? requestedStart! : shiftDate(selectedEnd, -days + 1);
  const previousEnd = shiftDate(start, -1);
  const previousStart = shiftDate(previousEnd, -days + 1);
  const [{ data: products }, { data: costs }] = await Promise.all([
    supabase.from("products").select("id,sku,name").eq("account_id", account ?? "").is("excluded_at", null).order("sku"),
    supabase.from("product_costs").select("product_id,unit_cost").eq("account_id", account ?? ""),
  ]);
  const costByProduct = new Map((costs ?? []).map((cost) => [cost.product_id, Number(cost.unit_cost)]));
  const [{ data: current, error: currentError }, { data: previous, error: previousError }, { data: byProduct, error: byProductError }, apiResult, prevApiResult, adsResult, prevAdsResult, financialResult, prevFinancialResult] = await Promise.all([
    supabase.rpc("get_profit_dashboard_data", { p_start: start, p_end: selectedEnd }),
    supabase.rpc("get_profit_dashboard_data", { p_start: previousStart, p_end: previousEnd }),
    supabase.rpc("get_profit_by_product", { p_start: start, p_end: selectedEnd }),
    supabase.rpc("get_profit_api_context", {p_start:start,p_end:selectedEnd}),
    supabase.rpc("get_profit_api_context", {p_start:previousStart,p_end:previousEnd}),
    supabase.rpc("get_ads_dashboard_data", {p_start:start,p_end:selectedEnd}),
    supabase.rpc("get_ads_dashboard_data", {p_start:previousStart,p_end:previousEnd}),
    supabase.rpc("get_profit_operational_context", {p_start:start,p_end:selectedEnd}),
    supabase.rpc("get_profit_operational_context", {p_start:previousStart,p_end:previousEnd}),
  ]);
  if (currentError || previousError || byProductError || apiResult.error || prevApiResult.error || adsResult.error || prevAdsResult.error || financialResult.error || prevFinancialResult.error) throw new Error("Não foi possível carregar os cálculos de lucro.");
  const metrics = (current ?? {}) as { revenue?: number; contribution?: number; adsInvestment?: number; afterAds?: number };
  const before = (previous ?? {}) as typeof metrics;
  type ApiContext={apiDays:number;completeDays:number;revenue:number;units:number;orders:number;rows:Array<{sku:string;name:string;units:number;revenue:number;costs:number|null;adsInvestment:number|null}>};
  type AdsContext={summary:{investment:number};coverage?:{apiDays:number;sheetDays:number;detailDays?:number;requestedDays:number}};
  const api=apiResult.data as ApiContext, prevApi=prevApiResult.data as ApiContext;
  type OperationalRow={sku:string;name:string;units:number;revenue:number;costs:number|null;fees:number|null;freight:number|null;coupons:number|null;contribution:number|null;pending:number;adsInvestment:number|null};
  type Operational={financialDays:number;pendingLines:number;missingCosts:number;contribution:number|null;rows:OperationalRow[]};
  const financial=financialResult.data as Operational, prevFinancial=prevFinancialResult.data as Operational;
  const ads=adsResult.data as AdsContext, prevAds=prevAdsResult.data as AdsContext;
  const revenue=(metrics.revenue??0)+api.revenue, previousRevenue=(before.revenue??0)+prevApi.revenue;
  const investment=ads.summary.investment, previousInvestment=prevAds.summary.investment;
  const adsComplete=Boolean(ads.coverage && ads.coverage.apiDays+ads.coverage.sheetDays+(ads.coverage.detailDays??0)===days);
  const previousAdsComplete=Boolean(prevAds.coverage && prevAds.coverage.apiDays+prevAds.coverage.sheetDays+(prevAds.coverage.detailDays??0)===days);
  const financialComplete=api.apiDays===financial.financialDays && api.completeDays===days && financial.contribution!==null;
  const previousFinancialComplete=prevApi.apiDays===prevFinancial.financialDays && prevApi.completeDays===days && prevFinancial.contribution!==null;
  const contribution=financialComplete ? (metrics.contribution??0)+(financial.contribution??0) : null;
  const previousContribution=previousFinancialComplete ? (before.contribution??0)+(prevFinancial.contribution??0) : null;
  const afterAds=contribution!==null && adsComplete ? contribution-investment : null;
  const beforeAfterAds=previousContribution!==null && previousAdsComplete ? previousContribution-previousInvestment : null;
  const cards=[["Faturamento",revenue,previousRevenue],["Margem de contribuição",contribution,previousContribution],["Despesas com publicidade",investment,previousInvestment],[api.apiDays>0?"Lucro operacional após Ads":"Lucro após Ads",afterAds,beforeAfterAds]] as const;
  const netMargin=afterAds!==null && revenue>0 ? afterAds/revenue : null;
  const productMargins = (byProduct ?? []) as Array<{sku:string;name:string;units:number;revenue:number;productCosts:number;operationalCosts:number;fees:number;shippingCosts:number;adjustments:number;couponCosts:number;adsInvestment:number;afterAds:number}>;
  const completeDays = api.completeDays;
  const missingCostRows = productMargins.filter((row) => row.units > 0 && row.productCosts <= 0);
  const adsOutsideRows = Math.max(0, investment - productMargins.reduce((sum, row) => sum + row.adsInvestment, 0)-api.rows.reduce((sum,row)=>sum+(row.adsInvestment??0),0));
  const formatDate = (date: string) => date.split("-").reverse().join("/");
  const allProducts = products ?? [];
  const productsWithoutCost = allProducts.filter((product) => (costByProduct.get(product.id) ?? 0) <= 0);
  const displayedCostProducts = costFilter === "missing" ? productsWithoutCost : allProducts;
  if (period === "costs") return <main className="flex flex-col gap-5"><div><Link href="/dashboard/lucro" className="text-sm text-primary hover:underline">← Voltar para lucratividade</Link><h1 className="mt-2 text-3xl font-semibold tracking-tight">Custos por SKU</h1></div><div className="flex flex-wrap gap-2"><Link href="/dashboard/lucro?period=costs" className={`rounded-md px-3 py-2 text-sm font-medium ${costFilter !== "missing" ? "bg-primary text-primary-foreground" : "bg-muted"}`}>Todos ({integer.format(allProducts.length)})</Link><Link href="/dashboard/lucro?period=costs&costFilter=missing" className={`rounded-md px-3 py-2 text-sm font-medium ${costFilter === "missing" ? "bg-primary text-primary-foreground" : "bg-muted"}`}>Sem custo ({integer.format(productsWithoutCost.length)})</Link></div><Card><CardContent className="overflow-x-auto pt-6"><Table><TableHeader><TableRow><TableHead>SKU</TableHead><TableHead>Produto</TableHead><TableHead className="text-right">Custo unitário</TableHead></TableRow></TableHeader><TableBody>{displayedCostProducts.length === 0 ? <TableRow><TableCell colSpan={3} className="py-8 text-center text-muted-foreground">Não há produtos sem custo.</TableCell></TableRow> : displayedCostProducts.map((product) => <TableRow key={product.id}><TableCell className="font-medium">{product.sku}</TableCell><TableCell className="max-w-[420px] truncate" title={product.name}>{product.name}</TableCell><TableCell><form action={saveUnitCost} className="flex justify-end gap-2"><input name="productId" type="hidden" value={product.id}/><Input name="unitCost" defaultValue={costByProduct.get(product.id) ?? ""} inputMode="decimal" placeholder="0,00" className="w-28 text-right"/><Button size="sm">Salvar</Button></form></TableCell></TableRow>)}</TableBody></Table></CardContent></Card></main>;
  return <main className="flex flex-col gap-5">
    <div><h1 className="text-3xl font-semibold tracking-tight">Lucro por SKU</h1><p className="text-muted-foreground text-sm">Resultado da conta ativa: valores importados e lucro operacional calculado a partir dos pedidos do Mercado Livre, sem duplicar períodos.</p></div>
    <Card><CardContent className="flex flex-col gap-3 p-3"><div className="flex flex-wrap gap-2">{[["yesterday","Ontem"],["7d","Últimos 7 dias"],["30d","Últimos 30 dias"],["month","Este mês"]].map(([value,label]) => <Link key={value} href={`/dashboard/lucro?period=${value}`} className={`rounded-md px-3 py-2 text-sm font-medium ${!hasCustomRange && period === value ? "bg-primary text-primary-foreground" : "bg-muted"}`}>{label}</Link>)}</div><form className="flex flex-wrap items-end gap-2" action="/dashboard/lucro"><label className="grid gap-1 text-sm font-medium">De<Input name="start" type="date" defaultValue={hasCustomRange ? requestedStart : start} className="w-40"/></label><label className="grid gap-1 text-sm font-medium">Até<Input name="end" type="date" defaultValue={hasCustomRange ? requestedEnd : selectedEnd} className="w-40"/></label><Button type="submit">Aplicar período</Button></form></CardContent></Card>
    <p className="text-sm text-muted-foreground">Período: {formatDate(start)} até {formatDate(selectedEnd)} · Vendas: {completeDays} de {days} dias com cobertura completa. Comparação: {formatDate(previousStart)} até {formatDate(previousEnd)}. Ads: {ads.coverage?.sheetDays??0} dias de planilha, {ads.coverage?.detailDays??0} dias da API por MLB e {ads.coverage?.apiDays??0} dias somente por campanha.</p>
    {api.apiDays>0 ? <Alert><AlertTitle>{financial.financialDays===api.apiDays?"Financeiro operacional Mercado Livre":"Financeiro operacional com pendências"}</AlertTitle><AlertDescription>{financial.financialDays} de {api.apiDays} dia(s) da API com tarifas, fretes e descontos confirmados; {financial.pendingLines} item(ns) com pendência financeira e {financial.missingCosts} item(ns) sem custo cadastrado. O lucro operacional utiliza o preço efetivo da venda, tarifa por unidade, frete do vendedor (rateado pela quantidade no pacote), cupons a cargo do vendedor, custo e publicidade. Não representa a conciliação definitiva de repasses, parcelamentos, estornos e ajustes posteriores. Campos não confirmados não são considerados zero. <Link href="/dashboard/integracao-mercadolivre" className="underline">Sincronizar vendas e financeiro</Link>.</AlertDescription></Alert>:null}
    {!adsComplete?<Alert><AlertTitle>Publicidade com cobertura incompleta</AlertTitle><AlertDescription>O gasto exibido considera somente períodos validados. O lucro após Ads não será calculado como se os dias ausentes fossem gratuitos.</AlertDescription></Alert>:null}
    {completeDays < days ? <Alert><AlertTitle>Período com vendas incompletas</AlertTitle><AlertDescription>Há datas sem cobertura completa de vendas. A comparação e a margem podem mudar após novas importações.</AlertDescription></Alert> : null}
    {missingCostRows.length > 0 ? <Alert><AlertTitle>Lucro incompleto: produtos sem custo</AlertTitle><AlertDescription>{integer.format(missingCostRows.length)} produtos vendidos estão com custo zerado ou ausente. O lucro exibido está acima do resultado que incluiria esses custos. <Link href="/dashboard/lucro?period=costs&costFilter=missing">Preencher custos por SKU</Link></AlertDescription></Alert> : null}
    {adsOutsideRows > 0.01 ? <p className="text-sm text-muted-foreground">O total inclui {money.format(adsOutsideRows)} de Ads que não aparecem nas linhas financeiras por SKU, inclusive campanhas sem detalhamento por anúncio.</p> : null}
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">{cards.map(([label,value,old]) => { const change = value!==null && old && api.completeDays===days && prevApi.completeDays===days ? ((value - old) / Math.abs(old)) * 100 : null; return <Card key={label}><CardHeader className="pb-2"><CardDescription>{label}</CardDescription><CardTitle className="text-2xl tabular-nums">{value===null?"—":money.format(value)}</CardTitle></CardHeader><CardContent className="text-muted-foreground text-xs">{change === null ? "Sem comparação anterior" : `${change >= 0 ? "+" : ""}${change.toFixed(1).replace(".", ",")}% vs. período anterior`}</CardContent></Card>; })}<Card><CardHeader className="pb-2"><CardDescription>Margem total que sobra</CardDescription><CardTitle className="text-2xl tabular-nums">{netMargin === null ? "—" : percent.format(netMargin)}</CardTitle></CardHeader><CardContent className="text-muted-foreground text-xs">Lucro após Ads ÷ faturamento</CardContent></Card></div>
    <Card><CardHeader><CardTitle>Resultado financeiro por produto — planilhas</CardTitle><CardDescription>Somente dados financeiros importados; gastos por MLB sem detalhamento disponível não são atribuídos a produtos.</CardDescription></CardHeader><CardContent className="overflow-x-auto"><ProfitResultsTable rows={productMargins} /></CardContent></Card>
    {api.apiDays>0?<Card><CardHeader><CardTitle>Lucro operacional por SKU — API Mercado Livre</CardTitle><CardDescription>Somente datas sem planilha. Os valores de lucro são exibidos quando os campos operacionais e o custo cadastrado foram confirmados; após Ads exige publicidade vinculada ao SKU.</CardDescription></CardHeader><CardContent className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>SKU</TableHead><TableHead>Produto</TableHead>{["Unidades","Faturamento","Custo","Tarifas","Fretes","Cupons","Ads","Lucro operacional","Margem"].map(label=><TableHead key={label} className="text-right whitespace-nowrap">{label}</TableHead>)}</TableRow></TableHeader><TableBody>{financial.rows.map((row,i)=>{
      const adsValue=adsComplete&&ads.coverage?.apiDays===0?row.adsInvestment:null;
      const profit=row.contribution!==null&&adsValue!==null?row.contribution-adsValue:null;
      const numbers=[row.revenue,row.costs,row.fees,row.freight,row.coupons,adsValue,profit];
      return <TableRow key={row.sku+"-"+i}><TableCell>{row.sku}</TableCell><TableCell className="max-w-64 truncate" title={row.name}>{row.name}</TableCell><TableCell className="text-right">{integer.format(row.units)}</TableCell>{numbers.map((value,index)=><TableCell key={index} className="text-right whitespace-nowrap">{value===null?"—":money.format(value)}</TableCell>)}<TableCell className="text-right">{profit===null||row.revenue<=0?"—":percent.format(profit/row.revenue)}</TableCell></TableRow>;
    })}</TableBody></Table></CardContent></Card>:null}
    <Card><CardHeader><CardTitle>Importar custos por planilha</CardTitle><CardDescription>Envie XLSX com as colunas SKU e CUSTO UNITÁRIO.</CardDescription></CardHeader><CardContent><form action={importUnitCosts} className="flex flex-wrap gap-3"><Input name="file" type="file" accept=".xlsx" className="max-w-sm" required/><Button>Importar custos</Button></form></CardContent></Card>
    <Card><CardHeader><CardTitle>Custos por SKU</CardTitle><CardDescription>Para preencher manualmente, use a tabela abaixo nesta mesma página.</CardDescription></CardHeader><CardContent><Link className="text-sm font-medium text-primary hover:underline" href="/dashboard/lucro?period=costs">Abrir edição de custos por SKU</Link></CardContent></Card>
  </main>;
}
