"use client";
import { useEffect,useRef,useState } from "react";
import Link from "next/link";
import { Play,RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card,CardHeader,CardTitle,CardDescription,CardContent } from "@/components/ui/card";
import { Table,TableHeader,TableBody,TableRow,TableHead,TableCell } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import type { Metric,Report,Priority,PriorityResult,WindowResult } from "@/lib/daily-skill/types";
import { keys,change,fmtMoney,fmtPct,overviewPriorities } from "@/lib/daily-skill/analysis";

const num=new Intl.NumberFormat("pt-BR",{maximumFractionDigits:0});
const date=(d:string)=>d.slice(0,10).split("-").reverse().join("/");
const displayTime=(v:string)=>new Date(v).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"});
const metrics:Array<{key:keyof Metric;title:string;format:"money"|"percent"|"number"|"ratio"}>=[
 {key:"revenue",title:"Faturamento bruto",format:"money"},{key:"orders",title:"Vendas",format:"number"},{key:"units",title:"Unidades vendidas",format:"number"},{key:"visits",title:"Visitas",format:"number"},{key:"conversion",title:"Conversão",format:"percent"},{key:"ticket",title:"Ticket médio",format:"money"},{key:"investment",title:"Investimento Ads",format:"money"},{key:"tacos",title:"TACOS",format:"percent"},{key:"adsRevenue",title:"Receita atribuída Ads",format:"money"},{key:"impressions",title:"Impressões Ads",format:"number"},{key:"clicks",title:"Cliques Ads",format:"number"},{key:"cpc",title:"CPC",format:"money"},{key:"ctr",title:"CTR",format:"percent"},{key:"direct",title:"Atribuições diretas Ads",format:"number"},{key:"indirect",title:"Atribuições indiretas Ads",format:"number"},{key:"roas",title:"ROAS",format:"ratio"},{key:"acos",title:"ACOS",format:"percent"},{key:"profit",title:"Lucro operacional após Ads",format:"money"},{key:"margin",title:"Margem após Ads",format:"percent"},{key:"cancelled",title:"Vendas canceladas",format:"number"},{key:"cancelledRevenue",title:"Valor de vendas canceladas",format:"money"}
];
function formatted(n:number|null,type:string){return n===null?"—":type==="money"?fmtMoney(n):type==="percent"?fmtPct(n):type==="ratio"?n.toFixed(2).replace(".",",")+"×":num.format(n);}
const labels={critical:"Resolver",warning:"Acompanhar",opportunity:"Oportunidade"} as const;
const severityOrder={critical:0,warning:1,opportunity:2};
export function DailySkill({accountId,accountName}:{accountId:string;accountName:string}){
 const [report,setReport]=useState<Report|null>(null),[running,setRunning]=useState(false),[progress,setProgress]=useState(0),[stage,setStage]=useState(""),[filter,setFilter]=useState("all"),[category,setCategory]=useState("all"),[search,setSearch]=useState(""),[page,setPage]=useState(0);
 const mounted=useRef(true);const abort=useRef<AbortController|null>(null);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;abort.current?.abort();};},[]);
 async function run(){
  if(running)return;
  const controller=new AbortController();abort.current=controller;
  setRunning(true);setProgress(0);setReport(null);setFilter("all");setCategory("all");setSearch("");setPage(0);
  const next:Report={accountId,reference:"",generatedAt:new Date().toISOString(),windows:[],priorities:null,errors:[]};
  const steps=[...keys,"priorities"] as const;
  try{
   for(const [index,step] of steps.entries()){
    if(controller.signal.aborted)return;
    setStage(step==="priorities"?"Prioridades dos anúncios, estoque e campanhas":({yesterday:"Ontem","7d":"Últimos 7 dias","30d":"Últimos 30 dias",month:"Mês atual"}[step]));
    try{
     const res=await fetch("/api/gestao-diaria",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accountId,step,reference:next.reference||undefined}),signal:controller.signal,cache:"no-store"});
     const json=await res.json();
     if(res.status===401||res.status===409)throw new Error("CONTA:"+String(json.message??"A conta ativa mudou."));
     if(!res.ok)throw new Error(String(json.message??"Etapa indisponível."));
     if(json.accountId!==accountId||next.reference&&json.reference!==next.reference)throw new Error("CONTA:Conta ou referência divergente. Atualize a página.");
     next.reference=json.reference;
     if(step==="priorities")next.priorities=json.result as PriorityResult;else next.windows.push(json.result as WindowResult);
    }catch(e){
     if(controller.signal.aborted)return;
     const message=e instanceof Error?e.message:"Falha ao consultar etapa.";
     if(message.startsWith("CONTA:")){setReport({...next,windows:[],priorities:null,errors:[message.slice(6)]});return;}
     next.errors.push(step+": "+message);
    }
    if(mounted.current){setProgress(index+1);setReport({...next,windows:[...next.windows],errors:[...next.errors]});}
   }
   if(mounted.current)setReport({...next,generatedAt:new Date().toISOString(),windows:[...next.windows],errors:[...next.errors]});
  }finally{if(mounted.current){setRunning(false);setStage("");}}
 }
 const seven=report?.windows.find(w=>w.key==="7d");
 const all=[...(seven?[...overviewPriorities(seven),...seven.skuPriorities]:[]),...(report?.priorities?.items??[])].sort((a,b)=>severityOrder[a.level]-severityOrder[b.level]||b.score-a.score||a.id.localeCompare(b.id));
 const categories=[...new Set(all.map(x=>x.category))];
 const filtered=all.filter(x=>(filter==="all"||x.level===filter)&&(category==="all"||category===x.category)&&(!search||[x.title,x.sku,x.mlb,x.detail].some(v=>v?.toLowerCase().includes(search.toLowerCase()))));
 const pages=Math.max(1,Math.ceil(filtered.length/20)),index=Math.min(page,pages-1);
 const ready=report&&!running;
 const partial=!!report&&(report.errors.length>0||report.windows.some(w=>[w.coverage,w.previousCoverage].some(c=>c.sales!==c.expected||c.performance!==c.expected||c.ads!==c.expected||!c.finance))||!report.priorities);
 return <main className="flex flex-col gap-5">
 <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-3xl font-semibold tracking-tight">Gestão Diária</h1><p className="text-sm text-muted-foreground">{accountName} · Análise manual dos dados já sincronizados.</p></div><Button onClick={()=>void run()} disabled={running}>{running?<RefreshCw className="mr-2 h-4 w-4 animate-spin"/>:<Play className="mr-2 h-4 w-4"/>}{running?"Rodando SKILL…":"Rodar SKILL"}</Button></div>
 <Card><CardContent className="space-y-2 p-4"><p className="text-sm">Primeiro, sincronize os dados da conta na <Link className="underline" href="/dashboard/integracao-mercadolivre">Integração Mercado Livre</Link>. Depois, clique em Rodar SKILL. A análise não consulta novamente o Mercado Livre, não altera anúncios e não preenche dados ausentes com zero.</p>{running&&<div role="status" className="space-y-1"><p className="text-sm font-medium">{progress}/5 etapas concluídas · {stage}</p><progress className="h-2 w-full" max={5} value={progress}/></div>}{ready&&<p className="text-sm text-muted-foreground">Análise realizada em {displayTime(report.generatedAt)}{report.reference?" · Até "+date(report.reference):""} · {partial?"Com pendências de dados":"Períodos financeiros e de desempenho completos"}</p>}</CardContent></Card>
 {report&&report.errors.length>0&&<Card><CardHeader><CardTitle className="text-destructive">Etapas indisponíveis</CardTitle></CardHeader><CardContent className="space-y-1 text-sm">{report.errors.map((e,i)=><p key={i}>{e}</p>)}</CardContent></Card>}
 {report&&report.windows.length>0&&<Card><CardHeader><CardTitle>Visão geral do negócio</CardTitle><CardDescription>Períodos encerrados até {report.reference?date(report.reference):"—"}. Cada janela é comparada aos dias imediatamente anteriores de mesma duração. — indica dado não confirmado; variações exigem cobertura completa.</CardDescription></CardHeader><CardContent className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>Indicador</TableHead>{report.windows.map(w=><TableHead key={w.key} className="min-w-36 text-right"><div>{w.label}</div><div className="text-xs font-normal text-muted-foreground">{date(w.start)} a {date(w.end)}</div></TableHead>)}</TableRow></TableHeader><TableBody>{metrics.map(m=><TableRow key={m.key}><TableCell className="font-medium">{m.title}</TableCell>{report.windows.map(w=>{const value=w.current[m.key],old=w.previous[m.key],v=change(value,old);return <TableCell key={w.key} className="text-right tabular-nums"><div>{formatted(value,m.format)}</div><div className="text-xs text-muted-foreground">{v===null?"Sem comparação":(v>=0?"+":"")+fmtPct(v)+" vs. anterior"}</div></TableCell>;})}</TableRow>)}</TableBody></Table><div className="mt-4 grid gap-2 md:grid-cols-2">{report.windows.map(w=><div key={w.key} className="rounded-md border p-3 text-xs"><p className="font-medium">{w.label} · cobertura atual / anterior</p><p className="text-muted-foreground">Vendas: {w.coverage.sales??"—"}/{w.coverage.expected} · {w.previousCoverage.sales??"—"}/{w.previousCoverage.expected}</p><p className="text-muted-foreground">Performance: {w.coverage.performance??"—"}/{w.coverage.expected} · {w.previousCoverage.performance??"—"}/{w.previousCoverage.expected}</p><p className="text-muted-foreground">Publicidade: {w.coverage.ads??"—"}/{w.coverage.expected} · {w.previousCoverage.ads??"—"}/{w.previousCoverage.expected}</p><p className="text-muted-foreground">Lucro integral: {w.coverage.finance?"Confirmado":"Pendente"} · {w.previousCoverage.finance?"Confirmado":"Pendente"}</p><p className="text-muted-foreground">Anterior: {date(w.previousStart)} a {date(w.previousEnd)}</p>{w.notes.length>0&&<details className="mt-1"><summary>Ressalvas ({w.notes.length})</summary>{w.notes.map((n,i)=><p key={i}>{n}</p>)}</details>}</div>)}</div></CardContent></Card>}
 {report?.priorities&&<div className="grid gap-3 md:grid-cols-2"><Card><CardHeader><CardTitle>Estoque FULL</CardTitle><CardDescription>{report.priorities.full?"Última coleta: "+displayTime(report.priorities.full.asOf):"Sem coleta disponível"}</CardDescription></CardHeader><CardContent className="grid grid-cols-3 gap-2">{([["Físico",report.priorities.full?.physical],["Aptas",report.priorities.full?.available],["Indisponíveis",report.priorities.full?.unavailable]] as const).map(([l,n])=><div key={l}><p className="text-xs text-muted-foreground">{l}</p><p className="text-xl font-semibold">{n==null?"—":num.format(n)}</p></div>)}<p className="col-span-3 text-xs text-muted-foreground">Pontuação oficial e capacidade: ainda não integradas.{report.priorities.full?" Cobertura física: "+report.priorities.full.physicalCount+"/"+report.priorities.full.inventories+".":""}</p><Link href="/dashboard/estoque-full" className="col-span-3 text-sm underline">Abrir Estoque FULL</Link></CardContent></Card><Card><CardHeader><CardTitle>Promoções</CardTitle><CardDescription>{report.priorities.promotions?"Última coleta: "+displayTime(report.priorities.promotions.asOf):"Coleta não confirmada para o catálogo atual"}</CardDescription></CardHeader><CardContent className="grid grid-cols-3 gap-2">{([["Com promoção",report.priorities.promotions?.active],["Elegíveis",report.priorities.promotions?.eligible],["Não confirmados",report.priorities.promotions?.unknown]] as const).map(([l,n])=><div key={l}><p className="text-xs text-muted-foreground">{l}</p><p className="text-xl font-semibold">{n==null?"—":num.format(n)}</p></div>)}<p className="col-span-3 text-xs text-muted-foreground">Elegíveis podem participar de outra campanha. Cupons não entram nos indicadores.</p><Link href="/dashboard/produtos?tab=promocoes" className="col-span-3 text-sm underline">Abrir Promoções</Link></CardContent></Card></div>}
 {(seven||report?.priorities)&&<Card><CardHeader><CardTitle>Prioridades do dia</CardTitle><CardDescription>Diagnóstico de 7 dias para publicidade e performance; estoque considera demanda dos últimos 30 dias. Recomendações são para conferência humana.</CardDescription></CardHeader><CardContent className="space-y-4">
 <div className="grid grid-cols-3 gap-2">{(["critical","warning","opportunity"] as const).map(level=><button key={level} onClick={()=>{setFilter(filter===level?"all":level);setPage(0);}} className={"rounded-md border p-3 text-left "+(filter===level?"bg-muted ring-1 ring-primary":"")}><p className="text-sm text-muted-foreground">{labels[level]}</p><p className={"text-2xl font-semibold "+(level==="critical"?"text-destructive":level==="opportunity"?"text-emerald-600":"")}>{all.filter(x=>x.level===level).length}</p></button>)}</div>
 {all.length>0&&<div className="rounded-md border p-3"><p className="font-medium">Ações prioritárias (até 4)</p>{all.slice(0,4).map(x=><div className="mt-2 text-sm" key={x.id}><Link className="font-medium underline" href={x.href}>{x.title}</Link><p className="text-muted-foreground">{x.detail} · {x.action}</p></div>)}</div>}
 <div className="flex flex-wrap gap-2"><Input className="max-w-xs" placeholder="Buscar SKU, MLB ou produto" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}/><select className="rounded-md border bg-background px-3 text-sm" aria-label="Prioridade" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}><option value="all">Todas as prioridades</option>{Object.entries(labels).map(([v,l])=><option value={v} key={v}>{l}</option>)}</select><select className="rounded-md border bg-background px-3 text-sm" aria-label="Categoria" value={category} onChange={e=>{setCategory(e.target.value);setPage(0);}}><option value="all">Todas as categorias</option>{categories.map(c=><option key={c}>{c}</option>)}</select></div>
 {filtered.slice(index*20,index*20+20).map(x=><div className="rounded-md border p-3 space-y-1" key={x.id}><div className="flex flex-wrap items-center gap-2"><Badge variant={x.level==="critical"?"destructive":"outline"}>{labels[x.level]}</Badge><span className="text-xs text-muted-foreground">{x.category}</span><Link href={x.href} className="font-medium underline">{x.title}</Link></div><p className="text-sm">{x.detail}</p><p className="text-sm text-muted-foreground">{x.action}</p>{(x.sku||x.mlb)&&<p className="text-xs text-muted-foreground">{x.sku&&"SKU "+x.sku} {x.mlb}</p>}</div>)}
 {!filtered.length&&<p className="text-sm text-muted-foreground">Nenhuma prioridade identificada neste filtro entre dados confirmados. Confira as ressalvas antes de concluir que não há problemas.</p>}
 <div className="flex items-center justify-between text-sm"><span>{filtered.length} resultados · Página {index+1}/{pages}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={index===0} onClick={()=>setPage(index-1)}>Anterior</Button><Button variant="outline" size="sm" disabled={index+1>=pages} onClick={()=>setPage(index+1)}>Próxima</Button></div></div>
 {report?.priorities?.notes.length? <div className="rounded-md border p-3 text-sm"><p className="font-medium">Cobertura e limitações</p>{report.priorities.notes.map((n,i)=><p className="text-muted-foreground text-xs mt-1" key={i}>{n}</p>)}</div>:null}
 <p className="text-xs text-muted-foreground">Esta execução não cria tarefas duplicadas nem altera as existentes. Para registrar e acompanhar ações, utilize <Link href="/dashboard/tarefas" className="underline">Tarefas</Link> e <Link href="/dashboard/alertas" className="underline">Alertas</Link>.</p>
 </CardContent></Card>}
 </main>;
}
