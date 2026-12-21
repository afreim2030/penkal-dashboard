"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, CloudDownload, Database, Link2, Loader2, RefreshCw, ShieldCheck, Store } from "lucide-react";

const CATEGORIES = [
  {key:"vendas",name:"Vendas",detail:"Pedidos de dias encerrados ainda não coletados (sem dados pessoais)."},
  {key:"produtos",name:"Produtos",detail:"Catálogo, preços, status e identificação dos anúncios."},
  {key:"publicidade",name:"Publicidade",detail:"Métricas diárias Product Ads de datas encerradas ainda não coletadas."},
  {key:"full",name:"Estoque Full",detail:"Planejamento de reposição e estoque informado por esse recurso Full."}
] as const;
type Category=(typeof CATEGORIES)[number]["key"];
type Slot="penkal"|"saopaulo";
type History={category:Category;status:"running"|"success"|"error";last_attempt_at:string;last_success_at:string|null;error_message:string|null;record_count:number;request_count:number;period_from:string|null;period_to:string|null;coverage_start:string|null;completed_days:number;pending_days:number|null};
type Account={id:string;name:string;slot:Slot;connected:boolean;nickname:string|null;busy:boolean;history:History[]};
type Result={category:Category;message:string;ok:boolean};
const ENDPOINT="/api/mercadolivre/sincronizar";
const formatDate=(value:string|null|undefined)=>value?new Date(value).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}):"Nunca";
const btn="inline-flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm font-medium hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

export default function IntegrationPage(){
  const [accounts,setAccounts]=useState<Account[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [running,setRunning]=useState<{slot:Slot;category:Category;step:number;total:number}|null>(null);
  const [results,setResults]=useState<Record<string,Result[]>>({});
  const inFlight=useRef(false);
  const mounted=useRef(false);
  const load=useCallback(async()=>{
    setLoading(true);
    try{
      const res=await fetch(ENDPOINT,{cache:"no-store"});
      const data=await res.json();
      if(!res.ok||!Array.isArray(data.accounts)) throw new Error(data.error??"Falha ao consultar status.");
      setAccounts(data.accounts);setError("");
    }catch(e){setError(e instanceof Error?e.message:"Não foi possível consultar os registros locais.");}
    finally{setLoading(false);}
  },[]);
  // Status is read from the local database only. This never calls Mercado Livre.
  useEffect(()=>{mounted.current=true;void load();return()=>{mounted.current=false;};},[load]);
  async function sync(slot:Slot,categories:Category[]){
    if(inFlight.current)return;
    inFlight.current=true;
    setResults(p=>({...p,[slot]:[]}));
    const output:Result[]=[];
    try{
      for(let i=0;i<categories.length;i++){
        if(!mounted.current)break;
        const category=categories[i];
        setRunning({slot,category,step:i+1,total:categories.length});
        try{
          const r=await fetch(ENDPOINT,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({slot,category})});
          const data=await r.json();
          if(!r.ok||!data.ok) {
            output.push({category,ok:false,message:(data.error??"Não foi possível sincronizar.")+(data.daysProcessed>0?" · "+data.daysProcessed+" dias concluídos e preservados.":"")});
            setResults(p=>({...p,[slot]:[...output]}));
            // Stop on concurrency, credentials, or upstream rate limits to prevent repeated work.
            if(r.status===409||r.status===401||String(data.error??"").includes("429")||String(data.error??"").includes("(401)"))break;
          }else{
            const message=data.incremental?
              (data.daysProcessed===0?"Dias encerrados já sincronizados · 0 consultas":
                data.daysProcessed+" dia(s) concluído(s) · "+data.count+" registros · "+data.requests+" consultas"+
                (data.pendingDays>0?" · "+data.pendingDays+" dia(s) pendente(s). Clique novamente para continuar.":" · Atualizado até ontem.")):
              data.count+" registros salvos · "+data.requests+" consultas";
            output.push({category,ok:true,message});
            setResults(p=>({...p,[slot]:[...output]}));
          }
        }catch{
          output.push({category,ok:false,message:"Não foi possível confirmar o resultado. Consulte o status antes de tentar novamente."});
          setResults(p=>({...p,[slot]:[...output]}));
          break;
        }
      }
    }finally{inFlight.current=false;setRunning(null);if(mounted.current)await load();}
  }
  const slots:Slot[]=["penkal","saopaulo"];
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><h1 className="font-semibold text-2xl tracking-tight">Integração Mercado Livre</h1>
          <p className="mt-1 text-muted-foreground text-sm">Autorize as contas e atualize os dados quando precisar.</p></div>
        <button type="button" className={btn} disabled={loading||!!running} onClick={()=>void load()}>
          <RefreshCw className={"size-4 "+(loading?"animate-spin":"")}/> Atualizar status
        </button>
      </div>
      <div className="flex items-start gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4">
        <ShieldCheck className="mt-0.5 size-5 shrink-0 text-emerald-600"/>
        <div><p className="font-semibold text-sm">Sincronização exclusivamente manual</p>
          <p className="mt-1 text-muted-foreground text-sm">Sem agendamentos, consultas ao abrir a página ou processamento de notificações. A API é consultada apenas ao autorizar uma conta ou clicar em sincronizar.</p></div>
      </div>
      <div className="flex items-start gap-3 rounded-lg border p-4">
        <Database className="mt-0.5 size-5 shrink-0 text-muted-foreground"/>
        <div><p className="font-medium text-sm">Coleta inicial para validação</p>
          <p className="text-muted-foreground text-sm">Os dados ficam separados dos relatórios atuais. Vendas e publicidade: somente datas encerradas ainda não coletadas. A primeira coleta começa sete dias antes de hoje, e cada clique processa até sete datas pendentes. Hoje fica sempre de fora. Produtos e Full consultam a situação atual. Limites por execução: 180 consultas e 90 segundos; dias concluídos permanecem salvos mesmo se um dia posterior falhar.</p></div>
      </div>
      {error&&<div role="alert" className="flex gap-2 rounded-lg border border-destructive/50 p-3 text-destructive text-sm"><AlertCircle className="size-5 shrink-0"/>{error}</div>}
      {loading&&accounts.length===0&&<p className="text-muted-foreground text-sm">Consultando status no banco de dados...</p>}
      {slots.map(slot=>{
        const account=accounts.find(a=>a.slot===slot);
        const slotName=slot==="penkal"?"Penkal":"São Paulo";
        const blocked=!account?.connected||account.busy||!!running||loading;
        return (
          <section key={slot} className="overflow-hidden rounded-xl border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b p-5">
              <div className="flex items-center gap-3">
                <div className="flex size-11 items-center justify-center rounded-lg bg-muted"><Store className="size-5"/></div>
                <div><h2 className="font-semibold text-lg">{slotName}</h2>
                  <p className={"text-sm "+(account?.connected?"text-emerald-600":"text-muted-foreground")}>
                    {account?.connected?"Conectado · "+account.nickname:loading?"Verificando...":"Aguardando autorização"}
                  </p></div>
              </div>
              <div className="flex flex-wrap gap-2">
                {!loading&&account&&!account.busy&&!running&&<a className={btn} href={"/api/mercadolivre/autorizar?conta="+slot}><Link2 className="size-4"/>{account.connected?"Reautorizar":"Autorizar conta"}</a>}
                <button type="button" disabled={blocked} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-primary-foreground text-sm font-medium hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50" onClick={()=>void sync(slot,CATEGORIES.map(c=>c.key))}>
                  <CloudDownload className="size-4"/> Sincronizar tudo
                </button>
              </div>
            </div>
            {running?.slot===slot&&<div aria-live="polite" className="flex items-center gap-2 border-b bg-muted/50 px-5 py-3 text-sm"><Loader2 className="size-4 animate-spin"/> Atualizando {CATEGORIES.find(c=>c.key===running.category)?.name} · {running.step} de {running.total}. Aguarde a conclusão.</div>}
            {account?.busy&&!running&&<div className="border-b px-5 py-3 text-amber-700 text-sm">A conta tem uma execução ativa. Clique em Atualizar status para consultar o resultado.</div>}
            <div className="divide-y">
              {CATEGORIES.map(category=>{
                const history=account?.history.find(h=>h.category===category.key);
                const current=results[slot]?.find(r=>r.category===category.key);
                return <div key={category.key} className="grid gap-3 p-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-center">
                  <div><p className="font-medium">{category.name}</p><p className="mt-1 text-muted-foreground text-xs">{category.detail}</p></div>
                  <div className="space-y-1 text-xs">
                    <p className="text-muted-foreground">Último resultado válido: <span className="font-medium text-foreground">{formatDate(history?.last_success_at)}</span></p>
                    {history?.last_success_at&&<p className="text-muted-foreground">{history.record_count.toLocaleString("pt-BR")} registros {history.period_from&&history.period_to?"· "+history.period_from+" a "+history.period_to:""}</p>}
                    {(category.key==="vendas"||category.key==="publicidade")&&<p className="text-muted-foreground">
                      {history?.completed_days??0} dias concluídos · {history?.pending_days??7} pendentes · Hoje excluído
                    </p>}
                    {history?.status==="error"&&!current&&<p role="alert" className="flex items-start gap-1 text-destructive"><AlertCircle className="size-4 shrink-0"/>{history.error_message}</p>}
                    {history?.status==="running"&&!current&&<p className="text-muted-foreground">Em execução</p>}
                    {current&&<p aria-live="polite" className={"flex items-start gap-1 "+(current.ok?"text-emerald-600":"text-destructive")}>{current.ok?<CheckCircle2 className="size-4 shrink-0"/>:<AlertCircle className="size-4 shrink-0"/>}{current.message}</p>}
                  </div>
                  <button type="button" className={btn} disabled={blocked} onClick={()=>void sync(slot,[category.key])}>{running?.slot===slot&&running.category===category.key?<Loader2 className="size-4 animate-spin"/>:<RefreshCw className="size-4"/>} Sincronizar</button>
                </div>;
              })}
            </div>
          </section>
        );
      })}
      <p className="text-muted-foreground text-xs">Se a API negar acesso, revise as permissões de leitura no Mercado Livre Developers e reautorize a conta.</p>
    </div>
  );
}
