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
import type { PromotionState,PromotionOffer } from "@/lib/mercadolivre/promotions";
const currency=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"});
const date=(v:string|null)=>v?new Date(v).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}):"—";
const labels:Record<string,string>={started:"Participando",candidate:"Elegível",pending:"Programada",finished:"Encerrada"};
const types:Record<string,string>={PRICE_DISCOUNT:"Desconto individual",DEAL:"Campanha tradicional",MARKETPLACE_CAMPAIGN:"Campanha Mercado Livre",SELLER_CAMPAIGN:"Campanha do vendedor",SMART:"Campanha automatizada",SMART_LIGHTNING:"Relâmpago cofinanciada",PRICE_MATCHING:"Preço competitivo",DOD:"Oferta do dia",LIGHTNING:"Oferta relâmpago",VOLUME:"Desconto por quantidade",SELLER_COUPON_CAMPAIGN:"Cupom do vendedor",UNHEALTHY_STOCK:"Liquidação Full",PRE_NEGOTIATED:"Desconto pré-acordado"};
const name=(p:{name:string|null;type:string;id:string})=>p.name||types[p.type]||p.type;
const key=(p:{id:string;type:string})=>p.type+":"+p.id;
const price=(p:number|null)=>p!==null&&p>0?currency.format(p):"—";
function statusOf(offers:PromotionOffer[]|null|undefined){
 if(!offers)return "unknown";
 if(offers.some(p=>p.status==="started"))return "started";
 if(offers.some(p=>!Object.hasOwn(labels,p.status)))return "unknown";
 if(offers.some(p=>p.status==="pending"))return "pending";
 if(offers.some(p=>p.status==="candidate"))return "candidate";
 return "none";
}
export function PromotionsDashboard({slot,state}:{slot:"penkal"|"saopaulo";state:PromotionState|null}){
 const router=useRouter(),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
 const [busy,setBusy]=useState(false),[progress,setProgress]=useState<PromotionProgress|null>(null),[error,setError]=useState(""),[query,setQuery]=useState(""),[filter,setFilter]=useState("all"),[campaignFilter,setCampaignFilter]=useState("all"),[page,setPage]=useState(0);
 const campaigns=state?.campaigns??[];
 const rows=useMemo(()=>{
  const byId=new Map((state?.rows??[]).map(r=>[r.mlb,r]));
  return (state?.targets??[]).map(t=>({...t,offers:byId.get(t.mlb)?.offers??null,checkedAt:byId.get(t.mlb)?.checkedAt??null,error:byId.get(t.mlb)?.error,status:statusOf(byId.get(t.mlb)?.offers)}));
 },[state]);
 const counts={active:rows.filter(r=>r.status==="started").length,eligible:rows.filter(r=>r.offers?.some(p=>p.status==="candidate")).length,pending:rows.filter(r=>r.offers?.some(p=>p.status==="pending")).length,none:rows.filter(r=>!["started","unknown"].includes(r.status)).length,unknown:rows.filter(r=>r.status==="unknown").length};
 const allCampaigns=useMemo(()=>{const map=new Map(campaigns.map(p=>[key(p),p]));for(const r of rows)for(const p of r.offers??[])if(!map.has(key(p)))map.set(key(p),p);return [...map.values()].sort((a,b)=>name(a).localeCompare(name(b),"pt-BR"));},[campaigns,rows]);
 const filtered=rows.filter(r=>(!query||[r.mlb,r.sku,r.title].some(v=>v?.toLowerCase().includes(query.toLowerCase())))&&(filter==="all"||filter==="none"&&r.status!=="started"&&r.status!=="unknown"||filter==="unknown"&&r.status==="unknown"||r.offers?.some(p=>p.status===filter))&&(campaignFilter==="all"||r.offers?.some(p=>key(p)===campaignFilter)));
 const pages=Math.max(1,Math.ceil(filtered.length/30)),index=Math.min(page,pages-1);
 async function sync(){if(busy)return;setBusy(true);setError("");setProgress(null);try{await syncPromotions(slot,setProgress,()=>mounted.current,true);}catch(e){if(mounted.current)setError(e instanceof Error?e.message:"Falha ao consultar promoções.");}finally{if(mounted.current){setBusy(false);router.refresh();}}}
 return <div className="space-y-5">
 <div className="flex flex-wrap justify-between gap-3"><div><h1 className="text-2xl font-semibold">Promoções</h1><p className="text-sm text-muted-foreground">Campanhas por anúncio ativo do Mercado Livre. Somente leitura.</p></div><Button disabled={busy} onClick={()=>void sync()}>{busy?"Consultando…":state&&!state.completed_at?"Continuar sincronização":"Sincronizar promoções"}</Button></div>
 <Card><CardHeader><CardTitle>Sincronização</CardTitle><CardDescription>{state?"Catálogo de "+date(state.catalog_at)+" · Última coleta concluída: "+date(state.completed_at):"Nenhuma coleta ainda. Sincronize Produtos na integração ou consulte as promoções do último catálogo salvo."}</CardDescription></CardHeader><CardContent className="space-y-2">
 <p className="text-sm">{progress?.done??state?.rows.length??0} / {progress?.total??state?.targets.length??0} anúncios consultados · {progress?.requests??state?.requests??0} consultas</p>
 <progress className="h-2 w-full" max={Math.max(1,progress?.total??state?.targets.length??0)} value={progress?.done??state?.rows.length??0}/>
 {(error||state?.error_message)&&<p className="text-sm text-destructive">{error||state?.error_message}</p>}
 {state&&!state.completed_at&&<p className="text-sm text-muted-foreground">Coleta parcial. Anúncios não confirmados não são considerados sem promoção. O último resultado completo continua preservado.</p>}
 <Link className="text-sm underline" href="/dashboard/integracao-mercadolivre">Integração Mercado Livre</Link></CardContent></Card>
 <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">{[["Com promoção",counts.active],["Elegíveis",counts.eligible],["Programadas",counts.pending],["Sem promoção ativa",counts.none],["Não confirmados",counts.unknown]].map(([label,n])=><Card key={label}><CardHeader className="pb-2"><CardDescription>{label}</CardDescription><CardTitle className="text-2xl tabular-nums">{n}</CardTitle></CardHeader></Card>)}</div>
 <Card><CardHeader><CardTitle>Campanhas disponíveis</CardTitle><CardDescription>Campanhas retornadas pela conta; os totais por anúncio refletem somente a coleta realizada.</CardDescription></CardHeader><CardContent className="max-h-72 overflow-auto"><Table><TableHeader><TableRow><TableHead>Campanha</TableHead><TableHead>Situação</TableHead><TableHead>Fim</TableHead><TableHead>Participando</TableHead><TableHead>Elegíveis</TableHead></TableRow></TableHeader><TableBody>{allCampaigns.map(c=><TableRow key={key(c)}><TableCell><button className="text-left underline" onClick={()=>{setCampaignFilter(key(c));setPage(0);}}>{name(c)}</button><p className="text-xs text-muted-foreground">{c.id}</p></TableCell><TableCell>{labels[c.status]??c.status}</TableCell><TableCell>{c.end?c.end.slice(0,10).split("-").reverse().join("/"):"—"}</TableCell><TableCell>{rows.filter(r=>r.offers?.some(p=>key(p)===key(c)&&p.status==="started")).length}</TableCell><TableCell>{rows.filter(r=>r.offers?.some(p=>key(p)===key(c)&&p.status==="candidate")).length}</TableCell></TableRow>)}{!allCampaigns.length&&<TableRow><TableCell colSpan={5}>Nenhuma campanha confirmada.</TableCell></TableRow>}</TableBody></Table></CardContent></Card>
 <Card><CardHeader><CardTitle>Anúncios e promoções</CardTitle><CardDescription>Valores de cada oferta, não necessariamente o preço final no checkout. Cupons podem não informar preço.</CardDescription></CardHeader><CardContent className="space-y-3">
 <div className="flex flex-wrap gap-2"><Input className="max-w-xs" placeholder="Buscar SKU, MLB ou produto" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/><select aria-label="Situação" className="rounded-md border bg-background px-3 text-sm" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>{[["all","Todas as situações"],["started","Com promoção"],["none","Sem promoção ativa"],["candidate","Elegíveis"],["pending","Programadas"],["finished","Encerradas"],["unknown","Não confirmados"]].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select><select aria-label="Campanha" className="max-w-xs rounded-md border bg-background px-3 text-sm" value={campaignFilter} onChange={e=>{setCampaignFilter(e.target.value);setPage(0);}}><option value="all">Todas as campanhas</option>{allCampaigns.map(c=><option key={key(c)} value={key(c)}>{name(c)} {c.id}</option>)}</select></div>
 <div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>SKU / MLB</TableHead><TableHead>Produto</TableHead><TableHead>Campanhas e ofertas</TableHead><TableHead>Situação</TableHead></TableRow></TableHeader><TableBody>{filtered.slice(index*30,index*30+30).map(r=><TableRow key={r.mlb}><TableCell>{r.sku??"—"}<p className="text-xs text-muted-foreground">{r.mlb}</p></TableCell><TableCell className="min-w-40 max-w-xs">{r.title}</TableCell><TableCell className="min-w-72">{r.offers?.length?r.offers.map((p,i)=><div key={key(p)+":"+i} className="mb-1 border-b pb-1 last:border-0"><p className="font-medium">{name(p)} <Badge variant="outline">{labels[p.status]??p.status}</Badge></p><p className="text-xs text-muted-foreground">{p.status==="candidate"?"Sugerido: "+price(p.suggested):"Oferta: "+price(p.price)} · Original: {price(p.original)}{p.end?" · Até "+p.end.slice(0,10).split("-").reverse().join("/"):""}</p></div>):r.offers?"Nenhuma oferta retornada":r.error??"Não consultado"}</TableCell><TableCell><Badge variant={r.status==="started"?"default":"outline"}>{r.status==="started"?"Com promoção":r.status==="unknown"?"Não confirmado":"Sem promoção ativa"}</Badge></TableCell></TableRow>)}{!filtered.length&&<TableRow><TableCell colSpan={4}>Nenhum anúncio encontrado.</TableCell></TableRow>}</TableBody></Table></div>
 <div className="flex items-center justify-between text-sm"><span>{filtered.length} anúncios · Página {index+1}/{pages}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={index===0} onClick={()=>setPage(index-1)}>Anterior</Button><Button variant="outline" size="sm" disabled={index+1>=pages} onClick={()=>setPage(index+1)}>Próxima</Button></div></div>
 </CardContent></Card></div>;
}
