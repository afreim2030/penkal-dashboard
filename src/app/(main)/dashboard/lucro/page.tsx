import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { createClient } from "@/lib/supabase/server";
import { importUnitCosts, saveUnitCost } from "./_actions/cost-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Link from "next/link";
import UnifiedProfitTable from "./_components/unified-profit-table";
import { consolidateProfit, type HistoricalRow, type OperationalRow, type AdsSku } from "./_lib/consolidate-profit";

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
  if (period === "costs") {
    type Product={id:string;sku:string;name:string};
    type Cost={product_id:string;unit_cost:number};
    const allProducts:Product[]=[],costs:Cost[]=[];
    for(let offset=0;;offset+=500){
      const {data,error}=await supabase.from("products").select("id,sku,name").eq("account_id",account).is("excluded_at",null).order("sku").order("id").range(offset,offset+499);
      if(error)throw new Error("Não foi possível carregar os produtos.");
      allProducts.push(...(data??[]));if(!data||data.length<500)break;
    }
    for(let offset=0;;offset+=500){
      const {data,error}=await supabase.from("product_costs").select("product_id,unit_cost").eq("account_id",account).order("product_id").range(offset,offset+499);
      if(error)throw new Error("Não foi possível carregar os custos.");
      costs.push(...(data??[]));if(!data||data.length<500)break;
    }
    const costByProduct=new Map(costs.map(cost=>[cost.product_id,Number(cost.unit_cost)]));
    const productsWithoutCost=allProducts.filter(product=>(costByProduct.get(product.id)??0)<=0);
    const displayedCostProducts=costFilter==="missing"?productsWithoutCost:allProducts;
    return <main className="flex flex-col gap-5"><div><Link href="/dashboard/lucro" className="text-sm text-primary hover:underline">← Voltar para lucratividade</Link><h1 className="mt-2 text-3xl font-semibold tracking-tight">Custos por SKU</h1></div><div className="flex flex-wrap gap-2"><Link href="/dashboard/lucro?period=costs" className={`rounded-md px-3 py-2 text-sm font-medium ${costFilter !== "missing" ? "bg-primary text-primary-foreground" : "bg-muted"}`}>Todos ({integer.format(allProducts.length)})</Link><Link href="/dashboard/lucro?period=costs&costFilter=missing" className={`rounded-md px-3 py-2 text-sm font-medium ${costFilter === "missing" ? "bg-primary text-primary-foreground" : "bg-muted"}`}>Sem custo ({integer.format(productsWithoutCost.length)})</Link></div><Card><CardContent className="overflow-x-auto pt-6"><Table><TableHeader><TableRow><TableHead>SKU</TableHead><TableHead>Produto</TableHead><TableHead className="text-right">Custo unitário</TableHead></TableRow></TableHeader><TableBody>{displayedCostProducts.length === 0 ? <TableRow><TableCell colSpan={3} className="py-8 text-center text-muted-foreground">Não há produtos sem custo.</TableCell></TableRow> : displayedCostProducts.map((product) => <TableRow key={product.id}><TableCell className="font-medium">{product.sku}</TableCell><TableCell className="max-w-[420px] truncate" title={product.name}>{product.name}</TableCell><TableCell><form action={saveUnitCost} className="flex justify-end gap-2"><input name="productId" type="hidden" value={product.id}/><Input name="unitCost" defaultValue={costByProduct.get(product.id) ?? ""} inputMode="decimal" placeholder="0,00" className="w-28 text-right"/><Button size="sm">Salvar</Button></form></TableCell></TableRow>)}</TableBody></Table></CardContent></Card></main>;

  }
  type ApiContext={apiDays:number;completeDays:number;revenue:number;units:number;orders:number};
  type AdsContext={summary:{investment:number};coverage?:{apiDays:number;sheetDays:number;detailDays?:number;requestedDays:number};skuRows:AdsSku[];unattributed:number};
  type Operational={financialDays:number;pendingLines:number;missingCosts:number;contribution:number|null;rows:OperationalRow[]};
  const [sheet,prevSheet,apiResult,prevApiResult,adsResult,prevAdsResult,financialResult,prevFinancialResult]=await Promise.all([
    supabase.rpc("get_profit_by_product",{p_start:start,p_end:selectedEnd}),
    supabase.rpc("get_profit_by_product",{p_start:previousStart,p_end:previousEnd}),
    supabase.rpc("get_profit_api_context",{p_start:start,p_end:selectedEnd}),
    supabase.rpc("get_profit_api_context",{p_start:previousStart,p_end:previousEnd}),
    supabase.rpc("get_profit_ads_context",{p_start:start,p_end:selectedEnd}),
    supabase.rpc("get_profit_ads_context",{p_start:previousStart,p_end:previousEnd}),
    supabase.rpc("get_profit_operational_context",{p_start:start,p_end:selectedEnd}),
    supabase.rpc("get_profit_operational_context",{p_start:previousStart,p_end:previousEnd}),
  ]);
  if([sheet,prevSheet,apiResult,prevApiResult,adsResult,prevAdsResult,financialResult,prevFinancialResult].some(r=>r.error||r.data===null))throw new Error("Não foi possível carregar os cálculos de lucro.");
  const api=apiResult.data as ApiContext,prevApi=prevApiResult.data as ApiContext;
  const financial=financialResult.data as Operational,prevFinancial=prevFinancialResult.data as Operational;
  const ads=adsResult.data as AdsContext,prevAds=prevAdsResult.data as AdsContext;
  const calculate=(history:HistoricalRow[],apiData:ApiContext,finance:Operational,adsData:AdsContext)=>{
    const salesComplete=apiData.completeDays===days;
    const coverage=adsData.coverage;
    const adsComplete=!!coverage&&coverage.apiDays+coverage.sheetDays+(coverage.detailDays??0)===days;
    const adsBySkuComplete=adsComplete&&coverage?.apiDays===0&&Math.abs(adsData.unattributed)<0.01;
    const consolidated=consolidateProfit(history,finance.rows,adsData.skuRows,salesComplete,adsBySkuComplete);
    const revenue=consolidated.rows.reduce((n,r)=>n+r.revenue,0);
    const investment=adsData.summary.investment;
    const allCostsAndFinance=salesComplete&&apiData.apiDays===finance.financialDays&&consolidated.unknownContribution===0;
    const contribution=consolidated.confirmedContribution;
    const fullProfit=allCostsAndFinance&&adsComplete&&contribution!==null;
    const profit=fullProfit?contribution-investment:consolidated.confirmedProfit;
    const marginBase=fullProfit?revenue:consolidated.confirmedRevenue;
    return {...consolidated,revenue,investment,salesComplete,adsComplete,adsBySkuComplete,allCostsAndFinance,fullProfit,contribution,profit,margin:profit!==null&&marginBase>0?profit/marginBase:null};
  };
  const result=calculate((sheet.data??[]) as HistoricalRow[],api,financial,ads);
  const prior=calculate((prevSheet.data??[]) as HistoricalRow[],prevApi,prevFinancial,prevAds);
  const {revenue,investment,salesComplete,adsComplete,adsBySkuComplete}=result;
  const completeDays=api.completeDays;
  const cards=[
    {label:"Faturamento",value:revenue,old:salesComplete&&prior.salesComplete?prior.revenue:null,detail:salesComplete?"Vendas do período":"Vendas sincronizadas até agora"},
    {label:result.allCostsAndFinance?"Margem de contribuição":"Contribuição parcial confirmada",value:result.contribution,old:result.allCostsAndFinance&&prior.allCostsAndFinance?prior.contribution:null,detail:result.allCostsAndFinance?"Receita após encargos e custo (sem reembolsos parciais)":"Somente SKUs com financeiro e custo confirmados"},
    {label:"Despesas com publicidade",value:investment,old:adsComplete&&prior.adsComplete?prior.investment:null,detail:adsComplete?"Investimento total do período":"Investimento sincronizado"},
    {label:result.fullProfit?"Lucro operacional após Ads":"Lucro parcial após Ads",value:result.profit,old:result.fullProfit&&prior.fullProfit?prior.profit:null,detail:result.fullProfit?"Resultado de todo o período":"Somente SKUs calculáveis, incluindo Ads sem venda"},
  ];
  const formatDate=(date:string)=>date.split("-").reverse().join("/");
  return <main className="flex flex-col gap-5">
    <div><h1 className="text-3xl font-semibold tracking-tight">Lucro por SKU</h1><p className="text-muted-foreground text-sm">Resultado consolidado por SKU a partir das sincronizações manuais do Mercado Livre e do histórico já salvo, sem duplicidade.</p></div>
    <Card><CardContent className="flex flex-col gap-3 p-3"><div className="flex flex-wrap gap-2">{[["yesterday","Ontem"],["7d","Últimos 7 dias"],["30d","Últimos 30 dias"],["month","Este mês"]].map(([value,label]) => <Link key={value} href={`/dashboard/lucro?period=${value}`} className={`rounded-md px-3 py-2 text-sm font-medium ${!hasCustomRange && period === value ? "bg-primary text-primary-foreground" : "bg-muted"}`}>{label}</Link>)}</div><form className="flex flex-wrap items-end gap-2" action="/dashboard/lucro"><label className="grid gap-1 text-sm font-medium">De<Input name="start" type="date" defaultValue={hasCustomRange ? requestedStart : start} className="w-40"/></label><label className="grid gap-1 text-sm font-medium">Até<Input name="end" type="date" defaultValue={hasCustomRange ? requestedEnd : selectedEnd} className="w-40"/></label><Button type="submit">Aplicar período</Button></form></CardContent></Card>
    <p className="text-sm text-muted-foreground">Período: {formatDate(start)} até {formatDate(selectedEnd)} · Vendas: {completeDays} de {days} dias com cobertura completa. Comparação: {formatDate(previousStart)} até {formatDate(previousEnd)}. Ads: {ads.coverage?.sheetDays??0} dias de planilha, {ads.coverage?.detailDays??0} dias da API por MLB e {ads.coverage?.apiDays??0} dias somente por campanha.</p>
    {api.apiDays>0&&<p className="text-xs text-muted-foreground">Financeiro ML: {financial.financialDays}/{api.apiDays} dias confirmados. Os resultados da API são operacionais. Por escolha operacional, o lucro considera a venda original e não desconta reembolsos parciais. O valor conhecido do reembolso aparece somente para conferência. Reembolsos totais confirmados são tratados como vendas canceladas: faturamento, unidades e lucro dessas vendas são excluídos. Despesas de devolução não conciliadas ficam fora desse resultado operacional; não se trata do valor líquido efetivamente recebido.</p>}
    {result.missingCosts>0&&<Alert><AlertTitle>{result.missingCosts} SKU(s) sem custo cadastrado</AlertTitle><AlertDescription>O lucro parcial exclui o resultado desses SKUs, sem considerar seu custo como zero. <Link className="underline" href="/dashboard/lucro?period=costs&costFilter=missing">Cadastrar custos por SKU</Link>.</AlertDescription></Alert>}
    {result.pendingFinancial>0&&<Alert><AlertTitle>Financeiro pendente</AlertTitle><AlertDescription>{result.pendingFinancial} SKU(s) com informações financeiras ou vendas ainda não confirmadas. <Link href="/dashboard/integracao-mercadolivre" className="underline">Sincronizar vendas e financeiro</Link>.</AlertDescription></Alert>}
    {!salesComplete&&<Alert><AlertTitle>Período com vendas incompletas</AlertTitle><AlertDescription>Há datas ainda não sincronizadas ou sem cobertura completa. O resultado após Ads permanece pendente para evitar atribuir despesas a dias sem vendas confirmadas.</AlertDescription></Alert>}
    {!adsBySkuComplete&&<Alert><AlertTitle>Publicidade com cobertura por SKU incompleta</AlertTitle><AlertDescription>O gasto conhecido aparece na tabela, mas o lucro individual após Ads aguarda a cobertura completa por SKU.{Math.abs(ads.unattributed)>=0.01?" Valor não atribuído: "+money.format(ads.unattributed)+".":""} <Link href="/dashboard/integracao-mercadolivre" className="underline">Sincronizar publicidade</Link>.</AlertDescription></Alert>}
    {result.adsOnlyCount>0&&<p className="text-sm text-muted-foreground">{result.adsOnlyCount} SKU(s) com publicidade e sem venda {salesComplete?"no período":"registrada"} · {money.format(result.adsOnlySpend)} de investimento incluído na tabela.</p>}
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">{cards.map(({label,value,old,detail})=>{const change=value!==null&&old!==null&&old!==0?((value-old)/Math.abs(old))*100:null;return <Card key={label}><CardHeader className="pb-2"><CardDescription>{label}</CardDescription><CardTitle className="text-2xl tabular-nums">{value===null?"—":money.format(value)}</CardTitle></CardHeader><CardContent className="text-xs text-muted-foreground">{detail}{change!==null&&<p>{change>=0?"+":""}{change.toFixed(1).replace(".",",")}% vs. período anterior</p>}</CardContent></Card>})}<Card><CardHeader className="pb-2"><CardDescription>{result.fullProfit?"Margem total":"Margem parcial dos SKUs calculados"}</CardDescription><CardTitle className="text-2xl tabular-nums">{result.margin===null?"—":percent.format(result.margin)}</CardTitle></CardHeader><CardContent className="text-xs text-muted-foreground">{result.fullProfit?"Lucro após Ads ÷ faturamento":"Lucro parcial ÷ faturamento dos SKUs calculados"}</CardContent></Card></div>
    <Card><CardHeader><CardTitle>Resultado por SKU</CardTitle><CardDescription>Vendas e financeiro sincronizados, histórico importado e publicidade consolidados em uma única tabela. O custo é cadastrado no Dashboard. “—” indica informação não confirmada ou não aplicável.</CardDescription></CardHeader><CardContent><UnifiedProfitTable rows={result.rows} adsBySkuComplete={adsBySkuComplete} salesComplete={salesComplete}/></CardContent></Card>
    <Card><CardHeader><CardTitle>Importação opcional de custos</CardTitle><CardDescription>Opcional: importar custos unitários do cadastro. Não é necessário enviar planilhas de vendas ou publicidade.</CardDescription></CardHeader><CardContent><form action={importUnitCosts} className="flex flex-wrap gap-3"><Input name="file" type="file" accept=".xlsx" className="max-w-sm" required/><Button>Importar custos</Button></form></CardContent></Card>
    <Card><CardHeader><CardTitle>Custos por SKU</CardTitle><CardDescription>Os custos unitários precisam ser cadastrados uma vez por produto e podem ser atualizados manualmente.</CardDescription></CardHeader><CardContent><Link className="text-sm font-medium text-primary hover:underline" href="/dashboard/lucro?period=costs">Abrir edição de custos por SKU</Link></CardContent></Card>
  </main>;
}
