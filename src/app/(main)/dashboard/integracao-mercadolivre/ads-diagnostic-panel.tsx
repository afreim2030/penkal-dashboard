"use client";
import {useRef,useState} from "react";
type Props={slot:"penkal"|"saopaulo";connected:boolean;disabled:boolean;onBusy:(busy:boolean)=>void};
type Result={id:string;day:string;cursor:number;total:number;requests:number;status:string;skipped?:number;planned?:number;issueCount?:number;report?:{validated:boolean;metricsMatch?:boolean;apiRows:number;sheetRows:number;apiMLBs:number;sheetMLBs:number;apiTotal:Record<string,number>;sheetTotal:Record<string,number>|null;difference:Record<string,number>|null;campaignTotal:Record<string,number>|null;activeDifferences:number;unlinkedSheetRows:number;issues:unknown[];duplicateKeys:string[];campaignDifferences:unknown[]}};
function yesterday(){return new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(Date.now()-86400000));}
const metrics=[["impressions","Impressões"],["clicks","Cliques"],["cost","Investimento"],["revenue","Receita atribuída"],["direct","Unidades diretas"],["indirect","Unidades indiretas"],["units","Unidades totais"]] as const;
function fmt(k:string,n:number|undefined){if(n===undefined)return "—";return k==="cost"||k==="revenue"?(n/100).toLocaleString("pt-BR",{style:"currency",currency:"BRL"}):n.toLocaleString("pt-BR");}
export default function AdsDiagnosticPanel({slot,connected,disabled,onBusy}:Props){
 const [day,setDay]=useState(()=>yesterday()>="2026-12-20"&&yesterday()<="2027-03-18"?"2026-12-20":yesterday());
 const [result,setResult]=useState<Result|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const pause=useRef(false),running=useRef(false);
 async function run(mode:"start"|"resume"|"saved"){
  if(running.current||disabled||!connected)return;
  running.current=true;pause.current=false;setBusy(true);onBusy(true);setError("");
  let current=mode==="resume"?result:null;if(mode!=="resume")setResult(null);
  try{
   do{
    const response=await fetch("/api/mercadolivre/ads-diagnostic",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({slot,day,action:mode==="saved"?"saved":current?"step":"start",id:current?.id})});
    const data=await response.json();if(!response.ok||!data.ok)throw new Error(data.error??"Falha no diagnóstico.");
    current=data as Result;setResult(current);
    if(current.status==="complete"||pause.current||mode==="saved")break;
   }while(true);
  }catch(e){setError(e instanceof Error?e.message:"Falha no diagnóstico.");}
  finally{running.current=false;setBusy(false);onBusy(false);}
 }
 const report=result?.report;
 return <div className="space-y-3 border-t p-5">
  <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-medium">Diagnóstico de publicidade por MLB</p><p className="text-xs text-muted-foreground">Compara anúncios Product Ads, planilha importada e campanhas salvas. Não altera relatórios.</p></div>
  <div className="flex flex-wrap gap-2">
  {busy?<button className="rounded-md border px-3 py-2 text-sm" onClick={()=>{pause.current=true;}}>Pausar após lote</button>:<><button className="rounded-md border px-3 py-2 text-sm disabled:opacity-50" disabled={disabled||!connected||!day||day>yesterday()} onClick={()=>void run("start")}>Validar publicidade</button><button className="rounded-md border px-3 py-2 text-sm disabled:opacity-50" disabled={disabled||!connected||!day||day>yesterday()} onClick={()=>void run("saved")}>Consultar diagnóstico salvo</button>{result?.status==="pending"&&<button className="rounded-md border px-3 py-2 text-sm disabled:opacity-50" disabled={disabled||!connected} onClick={()=>void run("resume")}>Continuar diagnóstico</button>}</>}
  </div></div>
  <label className="grid max-w-48 gap-1 text-xs">Dia encerrado<input type="date" className="rounded-md border bg-background p-2 text-sm" value={day} max={yesterday()} disabled={busy||disabled} onChange={e=>{setDay(e.target.value);setResult(null);setError("");}}/></label>
  {busy&&<p className="text-xs text-muted-foreground">Consultando somente nesta execução manual. Mantenha esta página aberta.</p>}
  {result&&<p className="text-xs text-muted-foreground">{result.cursor}/{result.total} grupos · {result.requests} consultas · {result.skipped??0} grupos com zero confirmado ignorados · {result.issueCount??report?.issues.length??0} pendências</p>}
  {error&&<p role="alert" className="text-xs text-destructive">{error}</p>}
  {report&&<div className="space-y-2">
   <p className={"text-sm font-medium "+(report.validated?"text-emerald-600":"text-amber-700")}>{report.validated?"Comparação sem divergências":report.metricsMatch?"Valores conferem, mas existem ausências a verificar.":"Resultado não validado — verifique diferenças e ausências."}</p>
   <p className="text-xs text-muted-foreground">{report.apiRows} linhas API / {report.sheetRows} linhas planilha · {report.apiMLBs} / {report.sheetMLBs} MLBs · {report.activeDifferences} divergências com atividade ou valores · {report.unlinkedSheetRows} linhas sem MLB identificável · {report.campaignDifferences.length} divergências por campanha.</p>
   <div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="border-b text-left"><th className="p-2">Indicador</th><th>API por MLB</th><th>Planilha</th><th>Campanhas salvas</th><th>Diferença vs planilha</th></tr></thead><tbody>{metrics.map(([k,label])=><tr key={k} className="border-b"><td className="p-2">{label}</td><td>{fmt(k,report.apiTotal[k])}</td><td>{fmt(k,report.sheetTotal?.[k])}</td><td>{fmt(k,report.campaignTotal?.[k])}</td><td>{fmt(k,report.difference?.[k])}</td></tr>)}</tbody></table></div>
   <details><summary className="cursor-pointer text-xs font-medium">Ver JSON completo para conferência</summary><textarea readOnly className="mt-2 h-48 w-full rounded-md border bg-background p-2 font-mono text-xs" value={JSON.stringify(result,null,2)}/><button className="mt-2 rounded-md border px-3 py-2 text-xs" onClick={()=>void navigator.clipboard.writeText(JSON.stringify(result,null,2))}>Copiar diagnóstico</button></details>
  </div>}
 </div>;
}
