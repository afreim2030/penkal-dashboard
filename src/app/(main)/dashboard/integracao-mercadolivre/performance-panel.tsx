"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {RefreshCw,PauseCircle} from "lucide-react";

const API="/api/mercadolivre/performance";
type Run={id:string;period_start:string;period_end:string;status:string;cursor:number;total:number;requests:number;error_message:string|null;completed_at:string|null};
type VisitMethod={visits:number|null;from:string|null;to:string|null;error:string|null};
type VisitTest={day:string;requests:number;rows:{mlb:string;sku:string|null;saved:number;inclusive:VisitMethod}[]};
type Row={mlb:string;sku:string|null;title:string|null;listing_status:string|null;visits:number;sales_count:number;units_sold:number;gross_sales:number;conversion:number|null;quality:{score?:number;level_wording?:string;buckets?:unknown[]}|null;quality_status:string};
function yesterday(){
 const p=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
 return shift(p.find(x=>x.type==="year")!.value+"-"+p.find(x=>x.type==="month")!.value+"-"+p.find(x=>x.type==="day")!.value,-1);
}
function shift(s:string,n:number){return new Date(Date.parse(s+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);}
function format(s:string){return s.split("-").reverse().join("/");}
const money=(n:number)=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(n);
const num=(v:number)=>v.toLocaleString("pt-BR");
function recommendations(v:unknown):string[]{
 const out=new Set<string>();
 const walk=(x:unknown,level=0)=>{
  if(level>8||out.size>=60)return;
  if(Array.isArray(x)){x.forEach(y=>walk(y,level+1));return;}
  if(!x||typeof x!=="object")return;
  const r=x as Record<string,unknown>;
  const name=[r.title,r.name,r.wording,r.description,r.message,r.label].find(y=>typeof y==="string"&&y.trim());
  const detail=[r.status,r.state].find(y=>typeof y==="string");
  if(typeof name==="string")out.add(name+(typeof detail==="string"?" — "+detail:""));
  for(const k of ["buckets","objectives","actions","recommendations","pending_actions","completed_actions","variables","rules","wordings"])walk(r[k],level+1);
 };
 walk(v);return [...out];
}
export default function PerformancePanel({slot,connected,disabled,onBusy}:{slot:"penkal"|"saopaulo";connected:boolean;disabled:boolean;onBusy:(v:boolean)=>void}){
 const [choice,setChoice]=useState("1"),[from,setFrom]=useState(yesterday),[to,setTo]=useState(yesterday);
 const [run,setRun]=useState<Run|null>(null),[history,setHistory]=useState<Run[]>([]),[rows,setRows]=useState<Row[]>([]),[page,setPage]=useState(0),[count,setCount]=useState(0);
 const [working,setWorking]=useState(false),[error,setError]=useState(""),[loading,setLoading]=useState(false),[expanded,setExpanded]=useState(false);
 const [validating,setValidating]=useState(false),[diagnostic,setDiagnostic]=useState<VisitTest|null>(null),[diagnosticError,setDiagnosticError]=useState("");
 const stop=useRef(false),mounted=useRef(true),inFlight=useRef(false),requestId=useRef(0);
 const max=yesterday(),min=shift(max,-149);
 const valid=from>=min&&from<=to&&to<=max&&Date.parse(to)-Date.parse(from)<=6*86400000;
 const load=useCallback(async()=>{
  if(!connected||!valid)return;
  const current=++requestId.current;setLoading(true);
  try{
   const r=await fetch(API+"?"+new URLSearchParams({slot,from,to,page:String(page)}),{cache:"no-store"});
   const data=await r.json();if(!r.ok)throw new Error(data.error??"Falha ao consultar histórico.");
   if(current!==requestId.current||!mounted.current)return;
   setRun(data.run);setHistory(data.history??[]);setRows(data.rows??[]);setCount(data.count??0);
  }catch(e){if(current===requestId.current&&mounted.current)setError(e instanceof Error?e.message:"Falha no histórico.");}
  finally{if(current===requestId.current&&mounted.current)setLoading(false);}
 },[slot,from,to,page,connected,valid]);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;stop.current=true;};},[]);
 useEffect(()=>{setError("");setRun(null);setRows([]);void load();},[load]);
 useEffect(()=>{setDiagnostic(null);setDiagnosticError("");},[from,to,slot]);
 function select(v:string){
  setChoice(v);setPage(0);
  if(v!=="custom"){const end=yesterday();setFrom(shift(end,1-Number(v)));setTo(end);}
 }
 async function sync(action:"step"|"confirm_empty"|"retry_empty"="step"){
  if(inFlight.current||!connected||!valid||disabled)return;
  inFlight.current=true;stop.current=false;setWorking(true);onBusy(true);setError("");
  try{
   let nextAction=action;
   do{
    const r=await fetch(API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({slot,from,to,action:nextAction})});
    const data=await r.json();
    if(!r.ok||!data.ok)throw new Error(data.error??"Falha na coleta.");
    if(!mounted.current)break;
    setRun(prev=>({id:prev?.id??"",period_start:from,period_end:to,status:data.status,cursor:data.cursor,total:data.total,requests:data.requests,error_message:null,completed_at:null}));
    if(data.status==="complete"||data.status==="awaiting_confirmation"||action!=="step")break;
    nextAction="step";
    await new Promise<void>(resolve=>setTimeout(resolve,300));
   }while(!stop.current&&mounted.current);
  }catch(e){if(mounted.current)setError(e instanceof Error?e.message:"Falha na coleta; você pode retomar.");
  }finally{inFlight.current=false;onBusy(false);if(mounted.current){setWorking(false);await load();}}
 }
 async function validateVisits(){
  if(inFlight.current||disabled||!connected||!valid||from!==to||run?.status!=="complete")return;
  inFlight.current=true;setValidating(true);onBusy(true);setDiagnostic(null);setDiagnosticError("");
  try{
   const r=await fetch(API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({slot,from,to,action:"validate_visits"})});
   const data=await r.json();
   if(!r.ok||!data.ok)throw new Error(data.error??"Falha ao validar visitas.");
   if(mounted.current)setDiagnostic(data);
  }catch(e){if(mounted.current)setDiagnosticError(e instanceof Error?e.message:"Falha ao validar visitas.");}
  finally{inFlight.current=false;onBusy(false);if(mounted.current)setValidating(false);}
 }
 const button="inline-flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm font-medium hover:bg-accent disabled:opacity-50";
 const blocked=disabled||working||validating||!connected||!valid||loading;
 return <div className="space-y-3 border-t p-5">
  <div className="flex flex-wrap items-start justify-between gap-3">
   <div><p className="font-medium">Performance dos anúncios</p><p className="mt-1 text-xs text-muted-foreground">Visitas, vendas, unidades, receita bruta dos produtos, conversão e qualidade atual por MLB. Histórico independente por período.</p></div>
   {working?<button type="button" className={button} onClick={()=>{stop.current=true;}}><PauseCircle className="size-4"/> Pausar após o lote</button>:<button type="button" className={button} disabled={blocked||run?.status==="complete"||run?.status==="awaiting_confirmation"} onClick={()=>void sync()}><RefreshCw className="size-4"/>{run?.cursor||run?.status==="error"?"Continuar sincronização":"Sincronizar performance"}</button>}
  </div>
  <div className="flex flex-wrap items-end gap-3">
   <label className="grid gap-1 text-xs">Período<select className="rounded-md border bg-background p-2 text-sm" value={choice} disabled={working||validating} onChange={e=>select(e.target.value)}><option value="1">Ontem</option><option value="2">Últimos 2 dias</option><option value="3">Últimos 3 dias</option><option value="7">Últimos 7 dias</option><option value="custom">Personalizado</option></select></label>
   {choice==="custom"&&<><label className="grid gap-1 text-xs">Início<input type="date" className="rounded-md border bg-background p-2 text-sm" min={min} max={max} value={from} disabled={working||validating} onChange={e=>{setFrom(e.target.value);setPage(0);}}/></label><label className="grid gap-1 text-xs">Fim<input type="date" className="rounded-md border bg-background p-2 text-sm" min={from} max={max} value={to} disabled={working||validating} onChange={e=>{setTo(e.target.value);setPage(0);}}/></label></>}
   <span className="pb-2 text-xs text-muted-foreground">{from&&to?format(from)+" a "+format(to):"Selecione datas"} · Hoje excluído</span>
   {history.length>0&&<label className="grid gap-1 text-xs">Períodos salvos<select disabled={working||validating} className="max-w-64 rounded-md border bg-background p-2 text-sm" value="" onChange={e=>{const h=history.find(x=>x.id===e.target.value);if(h){setChoice("custom");setFrom(h.period_start);setTo(h.period_end);setPage(0);}}}><option value="">Consultar histórico</option>{history.map(h=><option key={h.id} value={h.id}>{format(h.period_start)} a {format(h.period_end)} · {h.status==="complete"?"Concluído":"Pendente"}</option>)}</select></label>}
  </div>
  {!valid&&<p role="alert" className="text-xs text-destructive">Escolha até 7 dias encerrados dentro dos últimos 150 dias.</p>}
  {run&&<div className="space-y-1 text-xs"><p className="text-muted-foreground">{run.status==="complete"?"Concluído":run.status==="awaiting_confirmation"?"Aguardando sua confirmação":working?"Coletando em lotes":"Pendente de continuação"} · {num(run.cursor)} / {num(run.total)} anúncios · {num(run.requests)} consultas concluídas</p><progress className="h-2 w-full" value={run.cursor} max={run.total||1}/></div>}
  {(error||run?.error_message)&&<p role="alert" className="text-xs text-destructive">{error||run?.error_message}</p>}
  {run?.status==="awaiting_confirmation"&&<div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs"><p>Não houve vendas no período. Confira antes de aceitar. Nenhum dado é considerado concluído sem confirmação.</p><button type="button" className={button} disabled={blocked} onClick={()=>{if(window.confirm("Confirma que realmente não houve vendas neste período?"))void sync("confirm_empty");}}>Confirmar ausência de vendas</button> <button type="button" className={button} disabled={blocked} onClick={()=>void sync("retry_empty")}>Liberar nova tentativa</button></div>}
  {run?.status==="complete"&&run.completed_at&&Date.parse(run.completed_at)<Date.parse("2026-12-22T11:40:15Z")&&<p role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs">Histórico anterior à correção das visitas de 22/12/2026: visitas e conversão podem estar incorretas. Vendas, unidades e receita foram preservadas. Não use as visitas deste período sem revalidação.</p>}
  {run?.status==="complete"&&from===to&&<div className="space-y-2 rounded-md border p-3 text-xs">
   <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">Diagnóstico de visitas</p><button type="button" className={button} disabled={blocked} onClick={()=>void validateVisits()}>{validating?"Validando visitas...":"Validar visitas"}</button></div>
   <p className="text-muted-foreground">Até 10 anúncios com mais visitas salvas. Compara o valor salvo com a consulta usando a mesma data inicial e final, sem acrescentar um dia. Nenhum relatório será alterado.</p>
   {diagnosticError&&<p role="alert" className="text-destructive">{diagnosticError}</p>}
   {diagnostic&&diagnostic.day===from&&<><p aria-live="polite">{diagnostic.rows.length} anúncios testados · {diagnostic.requests} consultas · {format(diagnostic.day)}</p>
    <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr className="border-b">{["MLB / SKU","Salvo","Teste sem dia adicional"].map(h=><th key={h} className="p-2">{h}</th>)}</tr></thead><tbody>{diagnostic.rows.map(r=><tr key={r.mlb} className="border-b"><td className="p-2">{r.mlb} · {r.sku??"—"}</td><td className="p-2">{num(r.saved)}</td>{[r.inclusive].map((m,i)=><td key={i} className="p-2">{m.visits===null?<span className="text-destructive">{m.error}</span>:<>{num(m.visits)}<p className="text-muted-foreground">{m.from} → {m.to}</p></>}</td>)}</tr>)}</tbody></table></div>
    <label className="grid gap-1">Resultado para copiar e enviar<textarea readOnly rows={5} className="w-full rounded-md border bg-background p-2 font-mono" value={JSON.stringify(diagnostic,null,2)} onFocus={e=>e.target.select()}/></label>
   </>}
  </div>}
  {run?.status==="complete"&&<><button type="button" className={button} onClick={()=>setExpanded(x=>!x)}>{expanded?"Ocultar resultados":"Ver resultados"} ({num(count)})</button>
  {expanded&&<><p className="text-xs text-muted-foreground">Conversão = quantidade de vendas ÷ visitas. Receita dos itens, sem tarifas ou fretes. Qualidade é uma fotografia da coleta; períodos sobrepostos nunca são somados.</p><div className="overflow-x-auto"><table className="w-full min-w-[900px] text-xs"><thead><tr className="border-b text-left">{["Anúncio / SKU","Visitas","Vendas","Unidades","Receita","Conversão","Qualidade"].map(h=><th className="p-2" key={h}>{h}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.mlb} className="border-b align-top"><td className="max-w-64 p-2"><p className="font-medium">{r.title??r.mlb}</p><span className="text-muted-foreground">{r.mlb} · SKU {r.sku??"—"} · {r.listing_status??"—"}</span></td><td className="p-2">{num(r.visits)}</td><td className="p-2">{num(r.sales_count)}</td><td className="p-2">{num(r.units_sold)}</td><td className="p-2">{money(Number(r.gross_sales))}</td><td className="p-2">{r.conversion===null?"—":Number(r.conversion).toLocaleString("pt-BR",{maximumFractionDigits:2})+"%"}</td><td className="p-2">{r.quality?<details><summary className="cursor-pointer">{r.quality.level_wording??"Qualidade"} · {r.quality.score??"—"}</summary><ul className="mt-1 max-w-64 list-disc pl-3">{recommendations(r.quality).map(t=><li key={t}>{t}</li>)}</ul></details>:"Indisponível"}</td></tr>)}</tbody></table></div><div className="flex items-center justify-end gap-2 text-xs"><button type="button" className={button} disabled={page===0||loading} onClick={()=>setPage(p=>p-1)}>Anterior</button><span>Página {page+1} / {Math.max(1,Math.ceil(count/50))}</span><button type="button" className={button} disabled={(page+1)*50>=count||loading} onClick={()=>setPage(p=>p+1)}>Próxima</button></div></>}
  </>}
 </div>;
}
