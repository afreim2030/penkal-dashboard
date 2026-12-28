"use client";
import Link from "next/link";
import { useEffect,useMemo,useRef,useState } from "react";
import { useRouter } from "next/navigation";
import { Card,CardContent,CardHeader,CardTitle,CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table,TableBody,TableCell,TableHead,TableHeader,TableRow } from "@/components/ui/table";
import { syncPromotions,type PromotionProgress } from "@/lib/mercadolivre/sync-promotions";
import { isCouponPromotion,type PromotionState,type PromotionOffer } from "@/lib/mercadolivre/promotions";
import type { Curve } from "../../curva-abcde/_lib/load-abcde-dashboard";
export type PromotionPriority={start:string|null;end:string|null;coverage:{currentDays:number;expectedDays:number}|null;rows:Array<{mlb:string;curve:Curve;sales:number;units:number;revenue:number}>};
const curveRank:Record<Curve,number>={A:1,B:2,C:3,D:4,E:5,"Sem vendas":6};
const integer=new Intl.NumberFormat("pt-BR");
const day=(v:string|null)=>v?v.slice(0,10).split("-").reverse().join("/"):"—";
const currency=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"});
const date=(v:string|null)=>v?new Date(v).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}):"—";
const labels:Record<string,string>={started:"Participando",candidate:"Elegível",pending:"Programada",finished:"Encerrada"};
const types:Record<string,string>={PRICE_DISCOUNT:"Desconto individual",DEAL:"Campanha tradicional",MARKETPLACE_CAMPAIGN:"Campanha Mercado Livre",SELLER_CAMPAIGN:"Campanha do vendedor",SMART:"Campanha automatizada",SMART_LIGHTNING:"Relâmpago cofinanciada",PRICE_MATCHING:"Preço competitivo",DOD:"Oferta do dia",LIGHTNING:"Oferta relâmpago",VOLUME:"Desconto por quantidade",SELLER_COUPON_CAMPAIGN:"Cupom do vendedor",UNHEALTHY_STOCK:"Liquidação Full",PRE_NEGOTIATED:"Desconto pré-acordado"};
const name=(p:{name:string|null;type:string;id:string})=>p.name||types[p.type]||p.type;
const key=(p:{id:string;type:string})=>p.type+":"+p.id;
const price=(p:number|null)=>p!==null&&p>0?currency.format(p):"—";
// A candidate is actionable only if the same campaign has no participation, scheduling or unconfirmed status.
function nonParticipatingOffers(offers:PromotionOffer[]|null){
 if(!offers)return [];
 return offers.filter(p=>p.status==="candidate"&&offers.every(other=>key(other)!==key(p)||["candidate","finished"].includes(other.status)));
}
function statusOf(offers:PromotionOffer[]|null|undefined,coupon:boolean){
 if(!offers)return "unknown";
 if(offers.some(p=>p.status==="started"))return "started";
 if(coupon&&offers.some(p=>p.status==="participating"))return "participating";
 if(offers.some(p=>!Object.hasOwn(labels,p.status)))return "unknown";
 if(offers.some(p=>p.status==="pending"))return "pending";
 if(offers.some(p=>p.status==="candidate"))return "candidate";
 return "none";
}
export function PromotionsDashboard({slot,state,kind,priority}:{slot:"penkal"|"saopaulo";state:PromotionState|null;kind:"promotion"|"coupon";priority:PromotionPriority|null}){
 const router=useRouter(),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
 const [busy,setBusy]=useState(false),[progress,setProgress]=useState<PromotionProgress|null>(null),[error,setError]=useState(""),[query,setQuery]=useState(""),[filter,setFilter]=useState("all"),[campaignFilter,setCampaignFilter]=useState("all"),[page,setPage]=useState(0),[curveFilter,setCurveFilter]=useState("all"),[sort,setSort]=useState("sales");
 const coupon=kind==="coupon";
 const subject=coupon?"Cupons":"Promoções";
 const hasPriority=Boolean(priority?.start&&priority?.end&&priority.coverage&&priority.coverage.currentDays>0&&priority.rows.length);
 const curveConfirmed=Boolean(hasPriority&&priority?.coverage?.currentDays===priority?.coverage?.expectedDays);
 const priorityByMlb=useMemo(()=>new Map((priority?.rows??[]).map(p=>[p.mlb,p])),[priority]);
 const activeLabel=coupon?"Com cupom iniciado":"Com promoção";
 const noneLabel=coupon?"Sem cupom ativo confirmado":"Sem promoção ativa";
 const statusLabel=(status:string)=>status==="participating"&&coupon?"Participação informada":labels[status]??status;
 const campaigns=useMemo(()=>(state?.campaigns??[]).filter(p=>isCouponPromotion(p.type)===coupon),[state,coupon]);
 const rows=useMemo(()=>{
  const byId=new Map((state?.rows??[]).map(r=>[r.mlb,r]));
  return (state?.targets??[]).map(t=>{const row=byId.get(t.mlb);const offers=Array.isArray(row?.offers)?row.offers.filter(p=>isCouponPromotion(p.type)===coupon):null;return {...t,offers,checkedAt:row?.checkedAt??null,error:row?.error,status:statusOf(offers,coupon)};});
 },[state,coupon]);
 const counts={active:rows.filter(r=>r.status==="started").length,eligible:rows.filter(r=>r.offers?.some(p=>p.status==="candidate")).length,pending:rows.filter(r=>r.offers?.some(p=>p.status==="pending")).length,participating:rows.filter(r=>r.status==="participating").length,none:rows.filter(r=>!["started","unknown","participating"].includes(r.status)).length,unknown:rows.filter(r=>r.status==="unknown").length};
 const allCampaigns=useMemo(()=>{const map=new Map(campaigns.map(p=>[key(p),p]));for(const r of rows)for(const p of r.offers??[])if(!map.has(key(p)))map.set(key(p),p);return [...map.values()].sort((a,b)=>name(a).localeCompare(name(b),"pt-BR"));},[campaigns,rows]);
 const filtered=rows.flatMap(r=>{
  const metrics=hasPriority?priorityByMlb.get(r.mlb)??null:null;
  const curve=curveConfirmed?metrics?.curve??null:null;
  if(!coupon&&curveFilter!=="all"&&(curveFilter==="unknown"?curve!==null:curve!==curveFilter))return [];
  if(query&&![r.mlb,r.sku,r.title].some(v=>v?.toLowerCase().includes(query.toLowerCase())))return [];
  const scoped=campaignFilter==="all"?r.offers:r.offers?.filter(p=>key(p)===campaignFilter)??null;
  if(campaignFilter!=="all"&&!scoped?.length)return [];
  if(filter==="not-participating"){
   const eligible=nonParticipatingOffers(scoped);
   return eligible.length?[{...r,offers:eligible,status:"candidate",metrics,curve}]:[];
  }
  const status=statusOf(scoped,coupon);
  const matches=filter==="all"||filter==="none"&&!["started","unknown","participating"].includes(status)||filter==="unknown"&&status==="unknown"||filter==="participating"&&status==="participating"||!["none","unknown","participating"].includes(filter)&&scoped?.some(p=>p.status===filter);
  return matches?[{...r,offers:scoped,status,metrics,curve}]:[];
 }).sort((a,b)=>{
  if(coupon||sort==="original")return 0;
  if(sort==="curve")return (a.curve?curveRank[a.curve]:99)-(b.curve?curveRank[b.curve]:99)||(b.metrics?.sales??-1)-(a.metrics?.sales??-1)||a.mlb.localeCompare(b.mlb);
  const metric=sort==="units"?"units":sort==="revenue"?"revenue":"sales";
  return (b.metrics?.[metric]??-1)-(a.metrics?.[metric]??-1)||a.mlb.localeCompare(b.mlb);
 });
 const pages=Math.max(1,Math.ceil(filtered.length/30)),index=Math.min(page,pages-1);
 const failedCount=state?.rows.filter(r=>r.offers===null).length??0;
 async function sync(retryUnknown=false){if(busy)return;setBusy(true);setError("");setProgress(null);try{
  if(retryUnknown){
   const response=await fetch("/api/mercadolivre/promotions-sync",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({slot,retryUnknown:true})});
   const data=await response.json();if(typeof data.done==="number")setProgress(data as PromotionProgress);
   if(!response.ok||!data.ok)throw new Error(data.error??"Falha ao consultar pendências.");
  }else await syncPromotions(slot,setProgress,()=>mounted.current,true);
 }catch(e){if(mounted.current)setError(e instanceof Error?e.message:"Falha ao consultar promoções.");}finally{if(mounted.current){setBusy(false);router.refresh();}}}
 return <div className="space-y-5">
 <div className="flex flex-wrap justify-between gap-3"><div><h1 className="text-2xl font-semibold">{subject}</h1><p className="text-sm text-muted-foreground">{coupon?"Cupons por anúncio ativo, separados dos descontos no preço. Participação informada não confirma vigência.":"Campanhas e descontos no preço por anúncio ativo. Cupons não entram nos indicadores."} Somente leitura.</p></div>{coupon?<Link className="inline-flex h-9 items-center rounded-md border px-3 text-sm font-medium hover:bg-accent" href="/dashboard/produtos?tab=promocoes">Sincronizar na aba Promoções</Link>:<Button disabled={busy} onClick={()=>void sync()}>{busy?"Consultando…":state&&!state.completed_at?"Continuar sincronização":"Sincronizar promoções e cupons"}</Button>}{!coupon&&state?.completed_at&&failedCount>0&&<Button variant="outline" disabled={busy} onClick={()=>void sync(true)}>Reconsultar não confirmados ({failedCount})</Button>}</div>
 <Card><CardHeader><CardTitle>Sincronização</CardTitle><CardDescription>{state?"Catálogo de "+date(state.catalog_at)+" · Última coleta concluída: "+date(state.completed_at):"Nenhuma coleta ainda. Sincronize o catálogo em Produtos na integração e depois utilize o botão de sincronização da aba Promoções."}</CardDescription></CardHeader><CardContent className="space-y-2">
 <p className="text-sm">{progress?.done??state?.rows.length??0} / {progress?.total??state?.targets.length??0} anúncios consultados · {progress?.requests??state?.requests??0} consultas</p>
 <progress className="h-2 w-full" max={Math.max(1,progress?.total??state?.targets.length??0)} value={progress?.done??state?.rows.length??0}/>
 {(error||state?.error_message)&&<p className="text-sm text-destructive">{error||state?.error_message}</p>}
 {state?.completed_at&&failedCount>0&&<p className="text-sm text-amber-600">Coleta concluída com ressalvas: {failedCount} anúncio(s) sem resposta confirmada. Não são classificados como sem promoção. Reconsulte apenas as pendências.</p>}
 {state&&!state.completed_at&&<p className="text-sm text-muted-foreground">Coleta parcial. Anúncios não confirmados não são classificados como ausência de ofertas. O último resultado completo continua preservado.</p>}
 <Link className="text-sm underline" href="/dashboard/integracao-mercadolivre">Integração Mercado Livre</Link></CardContent></Card>
 <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">{[[activeLabel,counts.active],...(coupon?[["Participação informada",counts.participating]]:[]),["Elegíveis",counts.eligible],["Programadas",counts.pending],[noneLabel,counts.none],["Não confirmados",counts.unknown]].map(([label,n])=><Card key={label}><CardHeader className="pb-2"><CardDescription>{label}</CardDescription><CardTitle className="text-2xl tabular-nums">{n}</CardTitle></CardHeader></Card>)}</div>
 <Card><CardHeader><CardTitle>{coupon?"Campanhas de cupons":"Campanhas disponíveis"}</CardTitle><CardDescription>Campanhas retornadas pela conta; os totais por anúncio refletem somente a coleta realizada.</CardDescription></CardHeader><CardContent className="max-h-72 overflow-auto"><Table><TableHeader><TableRow><TableHead>Campanha</TableHead><TableHead>Situação</TableHead><TableHead>Fim</TableHead><TableHead>{coupon?"Iniciados":"Participando"}</TableHead>{coupon&&<TableHead>Participação informada</TableHead>}<TableHead>Elegíveis</TableHead></TableRow></TableHeader><TableBody>{allCampaigns.map(c=><TableRow key={key(c)}><TableCell><button className="text-left underline" onClick={()=>{setCampaignFilter(key(c));setPage(0);}}>{name(c)}</button><p className="text-xs text-muted-foreground">{c.id}</p></TableCell><TableCell>{statusLabel(c.status)}</TableCell><TableCell>{c.end?c.end.slice(0,10).split("-").reverse().join("/"):"—"}</TableCell><TableCell>{rows.filter(r=>r.offers?.some(p=>key(p)===key(c)&&p.status==="started")).length}</TableCell>{coupon&&<TableCell>{rows.filter(r=>r.offers?.some(p=>key(p)===key(c)&&p.status==="participating")).length}</TableCell>}<TableCell>{rows.filter(r=>r.offers?.some(p=>key(p)===key(c)&&p.status==="candidate")).length}</TableCell></TableRow>)}{!allCampaigns.length&&<TableRow><TableCell colSpan={coupon?6:5}>Nenhuma campanha confirmada.</TableCell></TableRow>}</TableBody></Table></CardContent></Card>
 <Card><CardHeader><CardTitle>{coupon?"Anúncios e cupons":"Anúncios e promoções"}</CardTitle><CardDescription>{coupon?"Cupons são benefícios aplicados no checkout; não representam alteração do preço do anúncio. A coleta atual não informa o valor do cupom.":"Valores de cada oferta, não necessariamente o preço final no checkout. Cupons excluídos."}</CardDescription></CardHeader><CardContent className="space-y-3">
 <div className="flex flex-wrap gap-2"><Input className="max-w-xs" placeholder="Buscar SKU, MLB ou produto" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/><select aria-label="Situação" className="rounded-md border bg-background px-3 text-sm" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>{[["all","Todas as situações"],["started",activeLabel],...(!coupon?[["not-participating","Não participando"]]:[]),...(coupon?[["participating","Participação informada"]]:[]),["none",noneLabel],["candidate","Elegíveis"],["pending","Programadas"],["finished","Encerradas"],["unknown","Não confirmados"]].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select><select aria-label="Campanha" className="max-w-xs rounded-md border bg-background px-3 text-sm" value={campaignFilter} onChange={e=>{setCampaignFilter(e.target.value);setPage(0);}}><option value="all">Todas as campanhas</option>{allCampaigns.map(c=><option key={key(c)} value={key(c)}>{name(c)} {c.id}</option>)}</select></div>
 {!coupon&&<><div className="flex flex-wrap items-end gap-2"><label className="grid gap-1 text-xs text-muted-foreground">Curva ABCDE<select aria-label="Curva ABCDE" className="h-9 rounded-md border bg-background px-3 text-sm text-foreground" value={curveFilter} onChange={e=>{setCurveFilter(e.target.value);setPage(0);}}><option value="all">Todas as curvas</option>{(["A","B","C","D","E","Sem vendas"] as Curve[]).map(c=><option key={c} value={c} disabled={!curveConfirmed}>{c==="Sem vendas"?c:"Curva "+c}</option>)}<option value="unknown">Sem classificação confirmada</option></select></label><label className="grid gap-1 text-xs text-muted-foreground">Ordenar por<select aria-label="Prioridade" className="h-9 rounded-md border bg-background px-3 text-sm text-foreground" value={sort} onChange={e=>{setSort(e.target.value);setPage(0);}}><option value="sales">Mais vendidos (vendas)</option><option value="units">Mais unidades vendidas</option><option value="revenue">Maior faturamento</option><option value="curve" disabled={!curveConfirmed}>Curva A → E</option><option value="original">Ordem original</option></select></label></div><p className="text-xs text-muted-foreground">{hasPriority?`Prioridade por anúncio (MLB) · Período da Curva ABCDE: ${day(priority!.start)} a ${day(priority!.end)} · ${priority!.coverage!.currentDays}/${priority!.coverage!.expectedDays} dias cobertos.${curveConfirmed?"":" Vendas parciais; classificação de curva indisponível."}`:"Dados de desempenho indisponíveis. A seleção de campanhas continua funcionando normalmente."}</p></>}
 {filter==="not-participating"&&<p className="text-xs text-muted-foreground">Somente anúncios elegíveis que não estão participando nem programados na campanha selecionada. Em Todas as campanhas, são exibidas apenas as oportunidades elegíveis.</p>}
 <div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>SKU / MLB</TableHead><TableHead>Produto</TableHead>{!coupon&&<><TableHead>Curva</TableHead><TableHead className="text-right">Vendas{hasPriority&&!curveConfirmed?" (parcial)":""}</TableHead><TableHead className="text-right">Unidades</TableHead><TableHead className="text-right">Faturamento</TableHead></>}<TableHead>Campanhas e ofertas</TableHead><TableHead>Situação</TableHead></TableRow></TableHeader><TableBody>{filtered.slice(index*30,index*30+30).map(r=><TableRow key={r.mlb}><TableCell>{r.sku??"—"}<p className="text-xs text-muted-foreground">{r.mlb}</p></TableCell><TableCell className="min-w-40 max-w-xs">{r.title}</TableCell>{!coupon&&<><TableCell>{r.curve?<Badge variant="outline">{r.curve}</Badge>:<span className="text-muted-foreground">—</span>}</TableCell><TableCell className="text-right tabular-nums">{r.metrics?integer.format(r.metrics.sales):"—"}</TableCell><TableCell className="text-right tabular-nums">{r.metrics?integer.format(r.metrics.units):"—"}</TableCell><TableCell className="text-right tabular-nums">{r.metrics?currency.format(r.metrics.revenue):"—"}</TableCell></>}<TableCell className="min-w-72">{r.offers?.length?r.offers.map((p,i)=><div key={key(p)+":"+i} className="mb-1 border-b pb-1 last:border-0"><p className="font-medium">{name(p)} <Badge variant="outline">{statusLabel(p.status)}</Badge></p><p className="text-xs text-muted-foreground">{!coupon&&<>{p.status==="candidate"?"Sugerido: "+price(p.suggested):"Oferta: "+price(p.price)} · Original: {price(p.original)}</>}{p.end?(coupon?"Até ":" · Até ")+p.end.slice(0,10).split("-").reverse().join("/"):""}</p></div>):r.offers?"Nenhuma oferta retornada":r.error??"Não consultado"}</TableCell><TableCell><Badge variant={r.status==="started"?"default":"outline"}>{filter==="not-participating"?"Não participando":r.status==="started"?activeLabel:r.status==="unknown"?"Não confirmado":r.status==="participating"?"Participação informada":campaignFilter!=="all"&&r.status==="pending"?"Programada":campaignFilter!=="all"&&r.status==="candidate"?"Elegível":noneLabel}</Badge></TableCell></TableRow>)}{!filtered.length&&<TableRow><TableCell colSpan={coupon?4:8}>Nenhum anúncio encontrado.</TableCell></TableRow>}</TableBody></Table></div>
 <div className="flex items-center justify-between text-sm"><span>{filtered.length} anúncios · Página {index+1}/{pages}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={index===0} onClick={()=>setPage(index-1)}>Anterior</Button><Button variant="outline" size="sm" disabled={index+1>=pages} onClick={()=>setPage(index+1)}>Próxima</Button></div></div>
 </CardContent></Card></div>;
}
