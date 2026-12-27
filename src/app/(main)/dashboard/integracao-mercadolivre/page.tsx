"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import PerformancePanel from "./performance-panel";
import {syncPromotions} from "@/lib/mercadolivre/sync-promotions";
import {readSyncResponse,type SyncProgress} from "@/lib/mercadolivre/sync-progress";
import { AlertCircle, CheckCircle2, CloudDownload, Database, Link2, Loader2, RefreshCw, ShieldCheck, Store } from "lucide-react";

const CATEGORIES = [
  {key:"vendas",name:"Vendas",detail:"Pedidos e financeiro operacional por SKU dos dias encerrados (sem dados pessoais)."},
  {key:"produtos",name:"Produtos",detail:"Catálogo, preços, status, identificação e campanhas promocionais dos anúncios ativos."},
  {key:"publicidade",name:"Publicidade",detail:"Métricas Product Ads por MLB dos dias encerrados ainda sem dados."},
  {key:"full",name:"Estoque Full",detail:"Planejamento de reposição e estoque informado por esse recurso Full."}
] as const;
type Category=(typeof CATEGORIES)[number]["key"];
type Slot="penkal"|"saopaulo";
type History={category:Category;status:"running"|"success"|"error";last_attempt_at:string;last_success_at:string|null;error_message:string|null;record_count:number;request_count:number;period_from:string|null;period_to:string|null;coverage_start:string|null;completed_days:number;pending_days:number|null;warning?:string|null;full_summary?:{linked:number;planning_count:number;physical_count:number;planning_total:number|null;physical_total:number|null;available:number|null;unavailable:number|null}|null};
type PendingEmpty={id:string;category:Category;data_day:string|null;created_at:string};
type AdsRun={day:string;status:string;published_count:number;unlinked_count:number;requests:number;error_message:string|null;updated_at:string};
type Account={id:string;name:string;slot:Slot;connected:boolean;nickname:string|null;busy:boolean;history:History[];empty_pending:PendingEmpty[];ads_mlb?:AdsRun[]};
type Result={category:Category;message:string;ok:boolean;warning?:boolean;pending?:boolean};
const num=(n:number)=>n.toLocaleString("pt-BR");
function SyncProgressBar({progress,status}:{progress:SyncProgress;status:"running"|"success"|"warning"|"error"}){
  const known=typeof progress.total==="number"&&progress.total>0&&typeof progress.done==="number";
  const max=status==="success"?1:known?progress.total!:1;
  const value=status==="success"?1:known?Math.min(max,Math.max(0,progress.done!)):status==="running"?undefined:0;
  const color=status==="success"?"#16a34a":status==="warning"?"#d97706":status==="error"?"#dc2626":"#16a34a";
  return <div className="space-y-1 text-xs md:col-span-3" aria-live="polite">
    <p className="text-muted-foreground">{progress.label}{known&&status!=="success"?" · "+num(progress.done!)+" / "+num(progress.total!):""}{progress.requests!==undefined?" · "+num(progress.requests)+" consultas":""}</p>
    <progress aria-label={progress.label} className="block h-2 w-full" style={{accentColor:color}} max={max} value={value}/>
  </div>;
}
type SalesPeriod={mode:"yesterday"|"custom";from:string;to:string};
function yesterday(){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
  const date=parts.find(x=>x.type==="year")!.value+"-"+parts.find(x=>x.type==="month")!.value+"-"+parts.find(x=>x.type==="day")!.value;
  return new Date(Date.parse(date+"T00:00:00Z")-86400000).toISOString().slice(0,10);
}
function defaultSalesPeriod():SalesPeriod{const day=yesterday();return {mode:"yesterday",from:day,to:day};}
function validSalesPeriod(p:SalesPeriod){return p.mode==="yesterday"||!!p.from&&!!p.to&&p.from<=p.to&&p.to<=yesterday()&&Date.parse(p.to)-Date.parse(p.from)<=365*86400000;}
function adsEarliest(){return new Date(Date.parse(yesterday()+"T00:00:00Z")-89*86400000).toISOString().slice(0,10);}
function validAdsPeriod(p:SalesPeriod){return p.mode==="yesterday"||!!p.from&&!!p.to&&p.from<=p.to&&p.from>=adsEarliest()&&p.to<=yesterday();}
const ENDPOINT="/api/mercadolivre/sincronizar";
const formatDate=(value:string|null|undefined)=>value?new Date(value).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}):"Nunca";
const btn="inline-flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm font-medium hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

export default function IntegrationPage(){
  const [salesPeriods,setSalesPeriods]=useState<Record<Slot,SalesPeriod>>(()=>({penkal:defaultSalesPeriod(),saopaulo:defaultSalesPeriod()}));
  const [adsPeriods,setAdsPeriods]=useState<Record<Slot,SalesPeriod>>(()=>({penkal:defaultSalesPeriod(),saopaulo:defaultSalesPeriod()}));
  function changeAdsPeriod(slot:Slot,patch:Partial<SalesPeriod>){
    setAdsPeriods(prev=>({...prev,[slot]:{...prev[slot],...patch}}));
    setResults(prev=>({...prev,[slot]:(prev[slot]??[]).filter(r=>r.category!=="publicidade")}));
    setProgress(prev=>({...prev,[slot]:{...prev[slot],publicidade:undefined}}));
  }
  function changeSalesPeriod(slot:Slot,patch:Partial<SalesPeriod>){
    setSalesPeriods(prev=>({...prev,[slot]:{...prev[slot],...patch}}));
    setResults(prev=>({...prev,[slot]:(prev[slot]??[]).filter(r=>r.category!=="vendas")}));
    setProgress(prev=>({...prev,[slot]:{...prev[slot],vendas:undefined}}));
  }
  const [accounts,setAccounts]=useState<Account[]>([]);
  const [loading,setLoading]=useState(true);
  const [performanceBusy,setPerformanceBusy]=useState(false);
  const [error,setError]=useState("");
  const [running,setRunning]=useState<{slot:Slot;category:Category;step:number;total:number}|null>(null);
  const [results,setResults]=useState<Record<string,Result[]>>({});
  const [progress,setProgress]=useState<Partial<Record<Slot,Partial<Record<Category,SyncProgress>>>>>({});
  function report(slot:Slot,category:Category,p:SyncProgress){
    if(mounted.current)setProgress(prev=>({...prev,[slot]:{...prev[slot],[category]:p}}));
  }
  const [resolving,setResolving]=useState<string|null>(null);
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
  async function syncAds(slot:Slot,period:SalesPeriod):Promise<Result>{
    const {from,to}=period.mode==="yesterday"?defaultSalesPeriod():period;
    const call=async(body:Record<string,unknown>)=>{
      const r=await fetch("/api/mercadolivre/ads-sync",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({slot,from,to,...body})});
      const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error??"Falha na publicidade.");return d;
    };
    let days=0,rows=0,requests=0,unlinked=0,empties=0;
    report(slot,"publicidade",{label:"Consultando datas pendentes"});
    try{
      const plan=await call({action:"plan"});
      if(!plan.days.length)return {category:"publicidade",ok:true,message:"Período selecionado já coberto pela API ou planilhas · 0 consultas."};
      for(const [index,day] of (plan.days as string[]).entries()){
        if(!mounted.current)break;
        const label=day.split("-").reverse().join("/")+" · Dia "+(index+1)+"/"+plan.days.length+" · ";
        report(slot,"publicidade",{label:label+"Preparando grupos"});
        let data=await call({action:"start",day});
        while(data.status==="pending"&&mounted.current){
          report(slot,"publicidade",{label:label+"Consultando grupos",done:Number(data.cursor),total:Number(data.total),requests:Number(data.requests)});
          data=await call({action:"step",day,id:data.id});
        }
        if(!mounted.current)break;
        report(slot,"publicidade",{label:label+"Validando dados",done:data.cursor,total:data.total,requests:data.requests});
        if(data.status==="empty"){
          if(window.confirm("Publicidade de "+day.split("-").reverse().join("/")+" retornou sem atividade. Você conferiu no Mercado Livre e confirma que realmente não há dados?")){
            data=await call({action:"confirm",day,id:data.id});
          }else{await call({action:"retry",day,id:data.id});empties++;continue;}
        }
        if(data.status==="complete"){days++;rows+=Number(data.count??0);requests+=Number(data.requests??0);unlinked+=Number(data.unlinked??0);}
        else if(data.status!=="preserved")throw new Error("Resultado da publicidade não confirmado.");
      }
      const remaining=await call({action:"plan"});
      return {category:"publicidade",ok:empties===0,warning:empties>0||unlinked>0||remaining.pending>0,pending:empties>0||remaining.pending>0,message:days+" dia(s) publicado(s) · "+rows+" registros · "+requests+" consultas"+(unlinked?" · "+unlinked+" registro(s) sem vínculo ao SKU; mantidos no total de publicidade.":"")+(empties?" · "+empties+" data(s) vazia(s) aguardando confirmação.":"")+(remaining.pending?" · "+remaining.pending+" data(s) pendente(s) neste período. Clique novamente para continuar.":" · Período selecionado concluído.")};
    }catch(e){return {category:"publicidade",ok:false,message:(e instanceof Error?e.message:"Falha na coleta de publicidade.")+(days?" · "+days+" dia(s) publicados e preservados.":"")};}

  }
  async function syncFinancial(slot:Slot,from:string,to:string){
    const key="penkal-financial-retry-at";
    const retryAt=Number(localStorage.getItem(key)??0);
    if(retryAt>Date.now())throw new Error("Financeiro pausado após limite da API. Retome depois de "+new Date(retryAt).toLocaleString("pt-BR")+".");
    const call=async(body:Record<string,unknown>)=>{
      const response=await fetch("/api/mercadolivre/financial-sync",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({slot,...body})});
      const data=await response.json();
      if(!response.ok||!data.ok){
        const message=String(data.error??"Não foi possível sincronizar o financeiro.");
        if(response.status===429||message.includes("(429)")){
          const minutes=Number(message.match(/pelo menos (\d+) minuto/)?.[1]??0);
          localStorage.setItem(key,String(Date.now()+Math.max(15,minutes)*60000));
        }
        throw new Error(message);
      }
      return data;
    };
    let days=0,orders=0,issues=0,preserved=0;
    {
      report(slot,"vendas",{label:"Financeiro · Consultando datas pendentes"});
      const plan=await call({action:"plan",from,to});
      for(const [index,day] of (plan.days as string[]).entries()){
        if(!mounted.current)break;
        const label="Financeiro · "+day.split("-").reverse().join("/")+" · Dia "+(index+1)+"/"+plan.days.length+" · ";
        report(slot,"vendas",{label:label+"Preparando pedidos"});
        let data=await call({action:"start",day});
        while(data.status==="pending"&&mounted.current){
          report(slot,"vendas",{label:label+"Consultando pedidos",done:Number(data.count),total:Number(data.total),requests:Number(data.requests)});
          data=await call({action:"step",day});
        }
        if(!mounted.current)break;
        report(slot,"vendas",{label:label+"Validando financeiro",done:data.count,total:data.total,requests:data.requests});
        if(data.status==="complete"){days++;orders+=Number(data.count??0);issues+=Number(data.issues??0);}
        else if(data.status==="preserved")preserved++;
        else throw new Error("Resultado financeiro não confirmado.");
      }
      const missing=Number(plan.missing??0)+preserved;
      return {warning:issues>0||missing>0,pending:missing>0,message:"Financeiro ML: "+days+" dia(s) processado(s) · "+orders+" pedidos · "+Number(plan.existingSheets??0)+" dia(s) de planilha preservado(s)."+(issues?" "+issues+" pedido(s) com campos não confirmados; lucro desses itens indisponível.":"")+(missing?" "+missing+" dia(s) sem cobertura de vendas elegível.":"")+" Consulte Lucro por SKU."};
    }
  }
  async function sync(slot:Slot,categories:Category[]){
    if(inFlight.current||performanceBusy||(categories.includes("vendas")&&!validSalesPeriod(salesPeriods[slot]))||(categories.includes("publicidade")&&!validAdsPeriod(adsPeriods[slot])))return;
    const salesPeriod=salesPeriods[slot],adsPeriod=adsPeriods[slot];
    inFlight.current=true;
    const output:Result[]=(results[slot]??[]).filter(r=>!categories.includes(r.category));
    setResults(p=>({...p,[slot]:[...output]}));
    setProgress(prev=>({...prev,[slot]:Object.fromEntries(Object.entries(prev[slot]??{}).filter(([key])=>!categories.includes(key as Category)))}));
    try{
      for(let i=0;i<categories.length;i++){
        if(!mounted.current)break;
        const category=categories[i];
        setRunning({slot,category,step:i+1,total:categories.length});
        report(slot,category,{label:"Preparando sincronização"});
        try{
          if(category==="publicidade"){const result=await syncAds(slot,adsPeriod);output.push(result);setResults(p=>({...p,[slot]:[...output]}));if(!result.ok&&!result.warning)break;continue;}
          const response=await fetch(ENDPOINT,{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/x-ndjson"},body:JSON.stringify({slot,category,...(category==="vendas"&&salesPeriod.mode==="custom"?{from:salesPeriod.from,to:salesPeriod.to}:{})})});
          const r=await readSyncResponse(response,p=>report(slot,category,p));
          const data=r.data;
          if(!r.ok||!data.ok) {
            output.push({category,ok:false,message:(data.error??"Não foi possível sincronizar.")+(data.daysProcessed>0?" · "+data.daysProcessed+" dias concluídos e preservados.":"")});
            setResults(p=>({...p,[slot]:[...output]}));
            // Stop on concurrency, credentials, or upstream rate limits to prevent repeated work.
            if(r.status===409||r.status===401||String(data.error??"").includes("429")||String(data.error??"").includes("(401)"))break;
          }else{
            const emptyWarning=Number(data.awaitingConfirmation??0)>0;
            const pending=emptyWarning||Number(data.pendingDays??0)>0;
            const warning=emptyWarning||typeof data.warning==="string";
            const message=data.incremental?
              (data.daysProcessed===0&&!warning&&data.pendingDays===0?(category==="vendas"?"Período selecionado já sincronizado · 0 consultas":"Dias encerrados já sincronizados · 0 consultas"):
                data.daysProcessed+" dia(s) concluído(s) · "+data.count+" registros · "+data.requests+" consultas"+
                (warning?" · "+data.awaitingConfirmation+" dia(s) sem dados aguardando sua decisão.":"")+
                (Number(data.pendingDays??0)>Number(data.awaitingConfirmation??0)?" · Há outras datas pendentes. Clique novamente para continuar.":!warning?(category==="vendas"?" · Período selecionado concluído.":" · Atualizado até ontem."):"")):
              emptyWarning?"Nenhum registro retornado. Aguardando sua confirmação; dados anteriores preservados.":data.count+" registros salvos · "+data.requests+" consultas"+(data.warning?" · "+data.warning:"");
            if(category==="vendas"){
              try{
                const financial=await syncFinancial(slot,data.from??(salesPeriod.mode==="custom"?salesPeriod.from:yesterday()),data.to??(salesPeriod.mode==="custom"?salesPeriod.to:yesterday()));
                output.push({category,ok:!emptyWarning,warning:pending||warning||financial.warning,pending:pending||financial.pending,message:message+" · "+financial.message});
              }catch(e){
                const error=e instanceof Error?e.message:"Falha na coleta financeira.";
                output.push({category,ok:false,warning:true,pending:true,message:message+" · Vendas salvas. Financeiro: "+error+" Clique em Sincronizar quando liberado para retomar; etapas anteriores preservadas."});
                setResults(p=>({...p,[slot]:[...output]}));
                if(error.includes("429")||error.includes("limite da API")||error.includes("(401)")||error.includes("(403)"))break;
              }
            }else if(category==="produtos"&&!emptyWarning){
              try{
                report(slot,category,{label:"Consultando promoções dos anúncios ativos"});
                const promotions=await syncPromotions(slot,p=>report(slot,category,{label:"Promoções dos anúncios ativos",done:p.done,total:p.total,requests:p.requests}),()=>mounted.current,true);
                output.push({category,ok:true,warning:promotions.unknown>0,pending:false,message:message+" · Promoções: "+promotions.done+"/"+promotions.total+" anúncios consultados"+(promotions.unknown?" · "+promotions.unknown+" não confirmados.":" · Concluído.")});
              }catch(e){
                const reason=e instanceof Error?e.message:"Falha na consulta de promoções.";
                output.push({category,ok:true,warning:true,pending:true,message:message+" · Catálogo salvo. Promoções: "+reason+" Continue na aba Produtos > Promoções."});
                setResults(p=>({...p,[slot]:[...output]}));
                if(reason.includes("429")||reason.includes("(401)")||reason.includes("(403)"))break;
              }
            }else output.push({category,ok:!emptyWarning,warning:warning||pending,pending,message});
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
  async function resolveEmpty(slot:Slot,pending:PendingEmpty,action:"confirm_empty"|"retry_empty"){
    if(inFlight.current||performanceBusy)return;
    if(action==="confirm_empty"&&!window.confirm(pending.data_day?
      "Você conferiu no Mercado Livre e confirma que esta data realmente não possui dados?":
      "Você conferiu no Mercado Livre e confirma que não há dados? O resultado anterior válido será substituído por zero registros."))return;
    inFlight.current=true;setResolving(pending.id);setError("");
    try{
      const res=await fetch(ENDPOINT,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({slot,category:pending.category,action,pendingId:pending.id})});
      const data=await res.json();
      if(!res.ok||!data.ok)throw new Error(data.error??"Não foi possível registrar a decisão.");
      setResults(prev=>({...prev,[slot]:[...(prev[slot]??[]).filter(r=>r.category!==pending.category),{category:pending.category,ok:true,message:data.message}]}));
      await load();
    }catch(e){setError(e instanceof Error?e.message:"Falha ao resolver aviso.");}
    finally{inFlight.current=false;setResolving(null);}
  }
  const slots:Slot[]=["penkal","saopaulo"];
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><h1 className="font-semibold text-2xl tracking-tight">Integração Mercado Livre</h1>
          <p className="mt-1 text-muted-foreground text-sm">Autorize as contas e atualize os dados quando precisar.</p></div>
        <button type="button" className={btn} disabled={loading||!!running||!!resolving} onClick={()=>void load()}>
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
        <div><p className="font-medium text-sm">Sincronização e preservação do histórico</p>
          <p className="text-muted-foreground text-sm">Vendas: escolha o período; o mesmo botão também busca tarifas, fretes e descontos para Lucro por SKU. Publicidade: escolha o período; as métricas por MLB alimentam os relatórios diretamente, preservando as planilhas existentes. Cada clique processa até sete dias pendentes, sem incluir hoje. Produtos e Full consultam a situação atual. Dias concluídos permanecem salvos mesmo se um dia posterior falhar. Respostas vazias aguardam confirmação.</p></div>
      </div>
      {error&&<div role="alert" className="flex gap-2 rounded-lg border border-destructive/50 p-3 text-destructive text-sm"><AlertCircle className="size-5 shrink-0"/>{error}</div>}
      {loading&&accounts.length===0&&<p className="text-muted-foreground text-sm">Consultando status no banco de dados...</p>}
      {slots.map(slot=>{
        const account=accounts.find(a=>a.slot===slot);
        const slotName=slot==="penkal"?"Penkal":"São Paulo";
        const salesPeriod=salesPeriods[slot];
        const salesValid=validSalesPeriod(salesPeriod);
        const adsPeriod=adsPeriods[slot],adsValid=validAdsPeriod(adsPeriod);
        const adsRange=adsPeriod.mode==="yesterday"?defaultSalesPeriod():adsPeriod;
        const blocked=!account?.connected||account.busy||!!running||!!resolving||loading||performanceBusy;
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
                {!loading&&account&&!account.busy&&!running&&!resolving&&!performanceBusy&&<a className={btn} href={"/api/mercadolivre/autorizar?conta="+slot}><Link2 className="size-4"/>{account.connected?"Reautorizar":"Autorizar conta"}</a>}
                <button type="button" disabled={blocked||!salesValid||!adsValid} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-primary-foreground text-sm font-medium hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50" onClick={()=>void sync(slot,CATEGORIES.map(c=>c.key))}>
                  <CloudDownload className="size-4"/> Sincronizar tudo
                </button>
              </div>
            </div>
            {running?.slot===slot&&<div aria-live="polite" className="flex items-center gap-2 border-b bg-muted/50 px-5 py-3 text-sm"><Loader2 className="size-4 animate-spin"/> Atualizando {CATEGORIES.find(c=>c.key===running.category)?.name} · {running.step} de {running.total}. Aguarde a conclusão.</div>}
            {account?.busy&&!running&&<div className="border-b px-5 py-3 text-amber-700 text-sm">A conta tem uma execução ativa. Clique em Atualizar status para consultar o resultado.</div>}
            <div className="divide-y">
              {CATEGORIES.map(category=>{
                const history=category.key==="publicidade"?undefined:account?.history.find(h=>h.category===category.key);
                const selectedAdsRuns=account?.ads_mlb?.filter(r=>r.day>=adsRange.from&&r.day<=adsRange.to)??[];
                const adsRun=selectedAdsRuns.find(r=>r.status==="complete");
                const adsLatest=selectedAdsRuns.find(r=>r.status==="error"||r.status==="empty"||r.status==="pending")??selectedAdsRuns[0];
                const current=results[slot]?.find(r=>r.category===category.key);
                const empties=category.key==="publicidade"?[]:(account?.empty_pending??[]).filter(e=>e.category===category.key);
                const active=running?.slot===slot&&running.category===category.key;
                const live=progress[slot]?.[category.key];
                const saved=category.key==="publicidade"?adsValid&&selectedAdsRuns.filter(r=>r.status==="complete").length===(Math.round((Date.parse(adsRange.to)-Date.parse(adsRange.from))/86400000)+1):history?.status==="success";
                const status=active?"running":current?(current.pending?"warning":current.ok?"success":current.warning?"warning":"error"):saved?"success":null;
                const bar:SyncProgress=active?(live??{label:"Preparando sincronização"}):current?{
                  ...(status!=="success"&&live?.total&&typeof live.done==="number"&&live.done<live.total?{done:live.done,total:live.total}:{}),
                  label:current.pending?"Pendente de continuação ou confirmação":current.ok?(current.warning?"Concluído com ressalvas":"Concluído"):current.warning?"Atenção · confira o resultado":"Sincronização não concluída"
                }:{label:"Última sincronização concluída · "+num(category.key==="publicidade"?adsLatest?.published_count??0:history?.record_count??0)+" registros",requests:category.key==="publicidade"?adsLatest?.requests:history?.request_count};
                return <div key={category.key} className="grid gap-3 p-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-center">
                  <div><p className="font-medium">{category.name}</p><p className="mt-1 text-muted-foreground text-xs">{category.detail}</p>
                    {category.key==="vendas"&&<div className="mt-3 space-y-2">
                      <label className="grid gap-1 text-xs">Período<select className="w-full max-w-60 rounded-md border bg-background p-2 text-sm" value={salesPeriod.mode} disabled={!!running||!!resolving||performanceBusy} onChange={e=>changeSalesPeriod(slot,e.target.value==="yesterday"?defaultSalesPeriod():{mode:"custom"})}><option value="yesterday">Ontem</option><option value="custom">Período personalizado</option></select></label>
                      {salesPeriod.mode==="custom"?<div className="flex flex-wrap gap-2">
                        <label className="grid gap-1 text-xs">De<input type="date" className="rounded-md border bg-background p-2 text-sm" value={salesPeriod.from} max={salesPeriod.to||yesterday()} disabled={!!running||!!resolving||performanceBusy} onChange={e=>changeSalesPeriod(slot,{from:e.target.value})}/></label>
                        <label className="grid gap-1 text-xs">Até<input type="date" className="rounded-md border bg-background p-2 text-sm" value={salesPeriod.to} min={salesPeriod.from} max={yesterday()} disabled={!!running||!!resolving||performanceBusy} onChange={e=>changeSalesPeriod(slot,{to:e.target.value})}/></label>
                      </div>:<p className="text-xs text-muted-foreground">{yesterday().split("-").reverse().join("/")}</p>}
                      {!salesValid&&<p role="alert" className="text-xs text-destructive">Escolha até 366 dias encerrados, sem incluir hoje.</p>}
                    </div>}
                    {category.key==="publicidade"&&<div className="mt-3 space-y-2">
                      <label className="grid gap-1 text-xs">Período<select className="w-full max-w-60 rounded-md border bg-background p-2 text-sm" value={adsPeriod.mode} disabled={!!running||!!resolving||performanceBusy} onChange={e=>changeAdsPeriod(slot,e.target.value==="yesterday"?defaultSalesPeriod():{mode:"custom"})}><option value="yesterday">Ontem</option><option value="custom">Período personalizado</option></select></label>
                      {adsPeriod.mode==="custom"?<div className="flex flex-wrap gap-2">
                        <label className="grid gap-1 text-xs">De<input type="date" className="rounded-md border bg-background p-2 text-sm" value={adsPeriod.from} min={adsEarliest()} max={adsPeriod.to||yesterday()} disabled={!!running||!!resolving||performanceBusy} onChange={e=>changeAdsPeriod(slot,{from:e.target.value})}/></label>
                        <label className="grid gap-1 text-xs">Até<input type="date" className="rounded-md border bg-background p-2 text-sm" value={adsPeriod.to} min={adsPeriod.from||adsEarliest()} max={yesterday()} disabled={!!running||!!resolving||performanceBusy} onChange={e=>changeAdsPeriod(slot,{to:e.target.value})}/></label>
                      </div>:<p className="text-xs text-muted-foreground">{yesterday().split("-").reverse().join("/")}</p>}
                      {!adsValid&&<p role="alert" className="text-xs text-destructive">Escolha datas encerradas nos últimos 90 dias, sem incluir hoje.</p>}
                    </div>}
                  </div>
                  <div className="space-y-1 text-xs">
                    <p className="text-muted-foreground">{category.key==="publicidade"?"Último resultado válido no período:":"Último resultado válido:"} <span className="font-medium text-foreground">{formatDate(category.key==="publicidade"?adsRun?.updated_at:history?.last_success_at)}</span></p>
                    {history?.last_success_at&&<p className="text-muted-foreground">{history.record_count.toLocaleString("pt-BR")} registros {history.period_from&&history.period_to?"· "+history.period_from+" a "+history.period_to:""}</p>}
                    {category.key==="full"&&history?.full_summary&&<div className="space-y-1 text-muted-foreground">
                      <p>Planejamento: {history.full_summary.planning_total===null?"indisponível":history.full_summary.planning_total.toLocaleString("pt-BR")+" un."} · {history.full_summary.planning_count}/{history.full_summary.linked} inventários</p>
                      <p>Estoque físico: {history.full_summary.physical_total===null?"indisponível":history.full_summary.physical_total.toLocaleString("pt-BR")+" un."} · {history.full_summary.physical_count}/{history.full_summary.linked} inventários</p>
                      <p>Aptas para venda: {history.full_summary.available?.toLocaleString("pt-BR")??"indisponível"} · Não disponíveis: {history.full_summary.unavailable?.toLocaleString("pt-BR")??"indisponível"}</p>
                      <p>Entrada pendente não discriminada pela API de reposição.</p>
                    </div>}
                    {category.key==="vendas"&&<p className="text-muted-foreground">{history?.completed_days??0} dias salvos no histórico · Hoje excluído</p>}
                    {category.key==="publicidade"&&<p className="text-muted-foreground">
                      {adsRun?adsRun.day.split("-").reverse().join("/")+" · "+adsRun.published_count+" registros · "+adsRun.requests+" consultas":"Nenhuma coleta por MLB no período; dados existentes preservados"} · Hoje excluído
                    </p>}
                    {category.key==="publicidade"&&adsLatest?.status==="error"&&!current&&<p className="text-destructive">{adsLatest.error_message}</p>}
                    {category.key==="publicidade"&&adsLatest?.status==="empty"&&!current&&<p className="text-amber-700">Data sem atividade aguardando confirmação. Clique em Sincronizar.</p>}
                    {category.key==="publicidade"&&adsLatest?.status==="pending"&&!current&&<p className="text-muted-foreground">Coleta pendente. Clique em Sincronizar para retomar.</p>}
                    {category.key==="publicidade"&&!!adsRun?.unlinked_count&&<p className="text-amber-700">{adsRun.unlinked_count} registro(s) sem vínculo ao SKU no último dia.</p>}
                    {history?.status==="error"&&!current&&empties.length===0&&<p role="alert" className="flex items-start gap-1 text-destructive"><AlertCircle className="size-4 shrink-0"/>{history.error_message}</p>}
                    {history?.warning&&!current&&<p role="alert" className="flex items-start gap-1 text-amber-700 dark:text-amber-400"><AlertCircle className="size-4 shrink-0"/>{history.warning}</p>}
                    {history?.status==="running"&&!current&&<p className="text-muted-foreground">Em execução</p>}
                    {current&&<p aria-live="polite" className={"flex items-start gap-1 "+(current.warning?"text-amber-700 dark:text-amber-400":current.ok?"text-emerald-600":"text-destructive")}>{current.ok?<CheckCircle2 className="size-4 shrink-0"/>:<AlertCircle className="size-4 shrink-0"/>}{current.message}</p>}
                  {empties.length>0&&<div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3" role="alert">
                      <p className="flex items-center gap-1 font-semibold text-amber-800 dark:text-amber-300"><AlertCircle className="size-4 shrink-0"/> {empties.length} {empties.length===1?"resposta vazia":"respostas vazias"} · Aguardando confirmação</p>
                      {empties.map(e=><div key={e.id} className="space-y-2 border-t border-amber-500/20 pt-2">
                        <p className="font-medium">{e.data_day?e.data_day.split("-").reverse().join("/"):"Consulta de "+category.name} — 0 registros</p>
                        <p className="text-muted-foreground">{e.data_day?"A data não foi marcada como concluída.":"O resultado anterior permanece intacto até sua confirmação."}</p>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" disabled={loading||!!running||!!resolving||!!account?.busy} className="rounded-md bg-amber-600 px-2.5 py-1.5 font-medium text-white hover:bg-amber-700 disabled:opacity-50" onClick={()=>void resolveEmpty(slot,e,"confirm_empty")}>{resolving===e.id?"Aguarde...":"Confirmar que não há dados"}</button>
                          <button type="button" disabled={loading||!!running||!!resolving||!!account?.busy} className="rounded-md border px-2.5 py-1.5 font-medium hover:bg-accent disabled:opacity-50" onClick={()=>void resolveEmpty(slot,e,"retry_empty")}>Liberar nova consulta</button>
                        </div>
                      </div>)}
                    </div>}
                  </div>
                  <button type="button" className={btn} disabled={blocked||(category.key==="vendas"&&!salesValid)||(category.key==="publicidade"&&!adsValid)} onClick={()=>void sync(slot,[category.key])}>{running?.slot===slot&&running.category===category.key?<Loader2 className="size-4 animate-spin"/>:<RefreshCw className="size-4"/>} Sincronizar</button>
                  {status&&<SyncProgressBar progress={bar} status={status}/>}
                </div>;
              })}
            </div>
            <PerformancePanel slot={slot} connected={!!account?.connected} disabled={!!running||!!resolving||loading||performanceBusy||!!account?.busy} onBusy={setPerformanceBusy}/>
          </section>
        );
      })}
      <p className="text-muted-foreground text-xs">Se a API negar acesso, revise as permissões de leitura no Mercado Livre Developers e reautorize a conta.</p>
    </div>
  );
}

