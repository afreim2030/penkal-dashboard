import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { belongsToSlot, getAdminClient, json, type AccountSlot } from "../_lib/integration";
import { isCategory, lastClosedDay, ManualReader, SyncError, type Connection, type ReaderProgress } from "../_lib/manual-reader";

export const runtime = "nodejs";
export const maxDuration = 120;
export const dynamic = "force-dynamic";

async function authorizedAccounts() {
  const supabase=await createClient();
  const {data:{user},error:authError}=await supabase.auth.getUser();
  if(authError||!user) return null;
  const {data,error}=await supabase.from("marketplace_accounts").select("id,name").eq("owner_user_id",user.id);
  if(error) throw new Error("Account lookup failed");
  return {user,accounts:(data??[]).filter(a=>belongsToSlot(a.name,"penkal")||belongsToSlot(a.name,"saopaulo"))};
}

function fullSummary(rows:unknown) {
  if(!Array.isArray(rows)||!rows.length||!rows.some(r=>r&&typeof r==="object"&&Object.hasOwn(r,"planning_total")))return null;
  const valid=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
  const planning=rows.filter(r=>r&&valid(r.planning_total));
  const physical=rows.filter(r=>r&&valid(r.physical_total)&&valid(r.available_quantity)&&valid(r.not_available_quantity));
  return {linked:rows.length,planning_count:planning.length,physical_count:physical.length,
    planning_total:planning.length?planning.reduce((n,r)=>n+r.planning_total,0):null,
    physical_total:physical.length?physical.reduce((n,r)=>n+r.physical_total,0):null,
    available:physical.length?physical.reduce((n,r)=>n+r.available_quantity,0):null,
    unavailable:physical.length?physical.reduce((n,r)=>n+r.not_available_quantity,0):null};
}
function fullWarning(rows:unknown):string|null {
  if(!Array.isArray(rows))return null;
  const incomplete=rows.filter(r=>r&&typeof r==="object"&&Array.isArray(r.missing_fields)&&r.missing_fields.length>0).length;
  const fallback=rows.filter(r=>r&&typeof r==="object"&&r.stock_source==="inventory").length;
  const known=rows.flatMap(r=>r&&typeof r==="object"&&Array.isArray(r.full_known_unresolved)?r.full_known_unresolved:[]);
  const notes:string[]=[];
  if(known.length)notes.push("Pendência conhecida no Mercado Livre: "+known.length+" produto(s) sem retorno (HTTP 404), não contabilizado(s). Não equivale a estoque zero.");
  if(incomplete)notes.push(incomplete+" produto(s) com dados complementares indisponíveis; campos ausentes não são zero.");
  if(fallback)notes.push("Estoque físico de "+fallback+" conferido, mas total de planejamento indisponível.");
  return notes.length?notes.join(" "):null;
}

export async function GET() {
  try {
    const auth=await authorizedAccounts();
    if(!auth) return json({error:"Entre no Penkal Dashboard."},401);
    const admin=getAdminClient();
    if(!admin) return json({error:"Integração não configurada."},503);
    const ids=auth.accounts.map(a=>a.id);
    if(!ids.length) return json({accounts:[]});
    const [connections,history,locks,emptyPending,fullSnapshots,adsRuns]=await Promise.all([
      admin.from("mercado_livre_connections").select("account_id,seller_nickname").in("account_id",ids),
      admin.from("mercado_livre_manual_syncs").select("account_id,category,status,last_attempt_at,last_success_at,error_message,record_count,request_count,period_from,period_to,coverage_start,completed_days").in("account_id",ids),
      admin.from("mercado_livre_manual_locks").select("account_id,category,expires_at").in("account_id",ids),
      admin.from("mercado_livre_manual_empty_pending").select("id,account_id,category,data_day,created_at").in("account_id",ids).order("created_at",{ascending:true}),
      admin.from("mercado_livre_manual_syncs").select("account_id,snapshot").eq("category","full").in("account_id",ids),
      admin.from("mercado_livre_ads_mlb_runs").select("account_id,day,status,published_count,unlinked_count,requests,error_message,updated_at").in("account_id",ids).order("day",{ascending:false}).limit(180)
    ]);
    if(connections.error||history.error||locks.error||emptyPending.error||adsRuns.error) return json({error:"Não foi possível carregar os registros locais."},503);
    return json({accounts:auth.accounts.map(a=>{
      const connection=connections.data.find(c=>c.account_id===a.id);
      const lock=locks.data.find(l=>l.account_id===a.id && Date.parse(l.expires_at)>Date.now());
      return {id:a.id,name:a.name,slot:belongsToSlot(a.name,"penkal")?"penkal":"saopaulo",
        connected:!!connection,nickname:connection?.seller_nickname??null,busy:!!lock,
        empty_pending:emptyPending.data.filter(e=>e.account_id===a.id),
        ads_mlb:adsRuns.data.filter(e=>e.account_id===a.id),
        history:history.data.filter(h=>h.account_id===a.id).map(h=>{
          const closed=h.category==="vendas"||h.category==="publicidade";
          const days=h.coverage_start?Math.max(0,Math.floor((Date.parse(lastClosedDay())-Date.parse(h.coverage_start))/86400000)+1-(h.completed_days??0)):7;
          const pending=closed?days:null;
          const snapshot=h.category==="full"?fullSnapshots.data?.find(f=>f.account_id===a.id)?.snapshot:null;
          const warning=fullWarning(snapshot),full_summary=fullSummary(snapshot);
          return h.status==="running"&&(!lock||lock.category!==h.category)?
            {...h,pending_days:pending,status:"error",error_message:"Execução interrompida. Dias concluídos preservados. Você pode tentar novamente."}:{...h,pending_days:pending,warning,full_summary};
        })};
    })});
  } catch { return json({error:"Não foi possível consultar a integração."},503); }
}

// The original JSON response remains available for existing clients. Only the
// integration UI opts into a stream; the same auth, locks and writes are used.
export async function POST(request:NextRequest) {
  if(request.headers.get("accept")!=="application/x-ndjson")return execute(request);
  if(request.headers.get("origin")!=="https://penkal-dashboard.vercel.app"||
     !request.headers.get("content-type")?.startsWith("application/json"))return execute(request);
  const encoder=new TextEncoder();
  let connected=true;
  const body=new ReadableStream<Uint8Array>({
    start(controller){
      const send=(event:unknown)=>{
        if(!connected)return;
        try{controller.enqueue(encoder.encode(JSON.stringify(event)+"\n"));}
        catch{connected=false;}
      };
      void (async()=>{
        try{
          const response=await execute(request,progress=>send({type:"progress",...progress}));
          send({type:"result",status:response.status,data:await response.json()});
        }catch{
          send({type:"result",status:503,data:{error:"Não foi possível confirmar o resultado. Consulte o status antes de tentar novamente."}});
        }finally{if(connected){connected=false;controller.close();}}
      })();
    },
    cancel(){connected=false;}
  });
  return new Response(body,{headers:{"Content-Type":"application/x-ndjson; charset=utf-8","Cache-Control":"no-store, no-transform","X-Accel-Buffering":"no"}});
}

async function execute(request:NextRequest,report?: (progress:ReaderProgress)=>void) {
  // Cookie-authenticated and intentionally same-origin only, even on a direct HTTP call.
  if(request.headers.get("origin")!=="https://penkal-dashboard.vercel.app" ||
     !request.headers.get("content-type")?.startsWith("application/json")) {
    return json({error:"Solicitação manual inválida."},403);
  }
  let input:unknown;
  try { const raw=await request.text(); if(raw.length>1024) throw new Error(); input=JSON.parse(raw); } catch { return json({error:"Solicitação inválida."},400); }
  if(!input||typeof input!=="object") return json({error:"Solicitação inválida."},400);
  const body=input as Record<string,unknown>;
  if(!isCategory(body.category)||(body.slot!=="penkal"&&body.slot!=="saopaulo")) return json({error:"Selecione a conta e a categoria."},400);
  const category=body.category;
  const yesterday=lastClosedDay();
  const validDay=(d:unknown):d is string=>typeof d==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+"T00:00:00Z"))&&new Date(d+"T00:00:00Z").toISOString().slice(0,10)===d;
  let salesFrom=yesterday,salesTo=yesterday;
  if(category==="vendas"&&body.action===undefined&&(body.from!==undefined||body.to!==undefined)){
    if(!validDay(body.from)||!validDay(body.to)||body.from>body.to||body.to>yesterday||Date.parse(body.to)-Date.parse(body.from)>365*86400000)
      return json({error:"Selecione um período válido de até 366 dias encerrados. Hoje fica de fora."},400);
    salesFrom=body.from;salesTo=body.to;
  }
  if(body.action!==undefined&&body.action!=="confirm_empty"&&body.action!=="retry_empty") return json({error:"Ação inválida."},400);
  try {
    const auth=await authorizedAccounts();
    if(!auth) return json({error:"Entre no Penkal Dashboard."},401);
    const matching=auth.accounts.filter(a=>belongsToSlot(a.name,body.slot as AccountSlot));
    if(matching.length!==1) return json({error:"Não foi possível identificar a conta."},409);
    const account=matching[0];
    const admin=getAdminClient();
    if(!admin) return json({error:"Integração não configurada."},503);
    if(body.action==="confirm_empty"||body.action==="retry_empty") {
      if(typeof body.pendingId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.pendingId)) return json({error:"Identificador inválido."},400);
      const {data:resolution,error}=await admin.rpc("resolve_mercado_livre_empty_pending",{
        p_account:account.id,p_owner:auth.user.id,p_pending:body.pendingId,p_action:body.action==="confirm_empty"?"confirm":"retry"
      });
      if(error) return json({error:"Não foi possível registrar sua decisão."},503);
      if(!resolution?.ok) return json({error:resolution?.reason==="busy"?"Aguarde a sincronização em andamento.":"Aviso não encontrado ou já resolvido. Atualize o status."},409);
      return json({ok:true,message:body.action==="confirm_empty"?"Ausência de dados confirmada.":"Nova tentativa liberada. Clique em Sincronizar."});
    }
    const {data:connection,error:lookupError}=await admin.from("mercado_livre_connections")
      .select("account_id,seller_id,token_ciphertext,expires_at").eq("account_id",account.id).maybeSingle();
    if(lookupError) return json({error:"Falha ao consultar a autorização local."},503);
    if(!connection) return json({error:"Autorize a conta antes de sincronizar."},409);
    const run=randomUUID();
    const {data:acquired,error:lockError}=await admin.rpc("start_mercado_livre_manual_sync",{
      p_account:account.id,p_owner:auth.user.id,p_category:category,p_run:run
    });
    if(lockError) return json({error:"Não foi possível iniciar a sincronização."},503);
    if(!acquired) return json({error:"Já existe uma sincronização em andamento nesta conta. Aguarde e consulte o status."},409);
    let dayContext="";
    const reader=new ManualReader(connection as Connection,p=>report?.({...p,label:dayContext+p.label}));
    reader.progress("Preparando sincronização");
    // For dated data, a persistent calendar is the source of truth. Plan before
    // authorizing the API so a fully covered account makes exactly zero calls.
    if(category==="vendas"||category==="publicidade") {
      const args={p_account:account.id,p_owner:auth.user.id,p_category:category,p_run:run};
      let daysProcessed=0, records=0, awaitingConfirmation=0, pendingDays:number|null=null;
      let failure:string|null=null;
      try {
        const {data:plan,error:planError}=category==="vendas"?
          await admin.rpc("plan_mercado_livre_sales_range",{p_account:account.id,p_owner:auth.user.id,p_run:run,p_from:salesFrom,p_to:salesTo}):
          await admin.rpc("plan_mercado_livre_incremental_sync",args);
        if(planError||!plan||!Array.isArray(plan.days)||typeof plan.pending!=="number"||typeof plan.awaiting!=="number"||plan.days.length>7) {
          throw new SyncError("Não foi possível consultar as datas pendentes no banco.");
        }
        pendingDays=plan.pending;
        awaitingConfirmation=plan.awaiting;
        reader.progress("Datas pendentes",0,plan.days.length);
        if(plan.days.length>0) await reader.authorize();
        for(const [index,day] of plan.days.entries()) {
          if(typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day>lastClosedDay()||(category==="vendas"&&(day<salesFrom||day>salesTo))) {
            throw new SyncError("A data indicada pelo banco não está encerrada.");
          }
          dayContext=day.split("-").reverse().join("/")+" · Dia "+(index+1)+"/"+plan.days.length+" · ";
          const result=await reader.collect(category,day);
          reader.progress("Validando e salvando dados");
          if(result.rows.length===0) {
            const {data:registered,error:emptyError}=await admin.rpc("register_mercado_livre_empty_pending",{...args,p_day:day});
            if(emptyError||!registered) throw new SyncError("Resposta vazia no dia "+day+", mas não foi possível registrar o aviso. Nenhum dado foi aceito.");
            awaitingConfirmation++;
            continue;
          }
          const {data:saved,error:dayError}=await admin.rpc("commit_mercado_livre_incremental_day",{
            ...args,p_day:day,p_snapshot:result.rows,p_requests:reader.calls
          });
          if(dayError||!saved) throw new SyncError("Não foi possível confirmar a gravação do dia "+day+". Dias anteriores foram preservados.");
          daysProcessed++;
          records+=result.rows.length;
          pendingDays=Math.max(0,plan.pending-daysProcessed);
          dayContext="";
          reader.progress("Dias salvos",daysProcessed,plan.days.length);
        }
      }catch(e) {
        failure=e instanceof SyncError?e.message:"Falha inesperada na sincronização incremental.";
      }
      dayContext="";
      reader.progress("Finalizando sincronização");
      const {data:finished,error:finishError}=await admin.rpc("finish_mercado_livre_incremental_sync",{
        ...args,p_ok:!failure,p_error:failure,p_requests:reader.calls
      });
      if(finishError||!finished) return json({error:"Não foi possível confirmar o encerramento. Consulte o status antes de tentar novamente.",daysProcessed,pendingDays,awaitingConfirmation},503);
      if(failure) return json({error:failure,daysProcessed,pendingDays,awaitingConfirmation,requests:reader.calls},502);
      return json({ok:true,incremental:true,count:records,requests:reader.calls,daysProcessed,pendingDays,awaitingConfirmation,...(category==="vendas"?{from:salesFrom,to:salesTo}:{})});
    }
    let result:Awaited<ReturnType<ManualReader["collect"]>>|null=null;
    let message:string|null=null;
    let emptyAwaiting=false;
    const args={p_account:account.id,p_owner:auth.user.id,p_category:category,p_run:run};
    try {
      const {data:pending,error:pendingError}=await admin.from("mercado_livre_manual_empty_pending")
        .select("id").eq("account_id",account.id).eq("category",category).is("data_day",null).maybeSingle();
      if(pendingError) throw new SyncError("Não foi possível consultar os avisos locais.");
      if(pending) {
        emptyAwaiting=true;
        message="Resposta vazia aguardando confirmação manual. Dados anteriores preservados.";
      } else {
        await reader.authorize();
        result=await reader.collect(category);
        reader.progress("Validando resultado");
        if(result.rows.length===0) {
          result=null;
          const {data:registered,error:emptyError}=await admin.rpc("register_mercado_livre_empty_pending",{...args,p_day:null});
          if(emptyError||!registered) throw new SyncError("Resposta vazia, mas não foi possível registrar o aviso. Dados anteriores preservados.");
          emptyAwaiting=true;
          message="Resposta vazia aguardando confirmação manual. Dados anteriores preservados.";
        }
      }
    } catch(e) { message=e instanceof SyncError?e.message:"Falha inesperada na coleta. Os dados anteriores foram preservados."; }
    // Never waive a known 404 if the previous successful snapshot contained
    // that UP with an inventory: it may have real stock that must be preserved.
    if(category==="full"&&result&&reader.fullDiagnostic?.unresolved.length){
      const {data:prior,error:priorError}=await admin.from("mercado_livre_manual_syncs").select("snapshot").eq("account_id",account.id).eq("category","full").maybeSingle();
      const omitted=new Set(reader.fullDiagnostic.unresolved.map(p=>p.up));
      if(priorError||(Array.isArray(prior?.snapshot)&&prior.snapshot.some(r=>omitted.has(r?.identifiers?.user_product_id)))){
        result=null;message="Estoque Full: inventário anterior não recuperado ou não conferido. Estoque anterior preservado.";
      }
    }
    if(category==="full"&&reader.fullDiagnostic){
      const diagnostic=reader.fullDiagnostic;
      const {error:diagnosticError}=await admin.from("mercado_livre_full_diagnostics").upsert({
        account_id:account.id,run_id:run,created_at:new Date().toISOString(),listed_count:diagnostic.listed,
        unresolved:diagnostic.unresolved,inventories:diagnostic.inventories,inventory_completed:diagnostic.inventory_completed,
        request_count:reader.calls
      },{onConflict:"account_id"});
      if(diagnosticError){result=null;message=(message??"Falha no Full.")+" Não foi possível salvar o diagnóstico. Estoque anterior preservado.";}
    }
    reader.progress("Salvando resultado");
    const {data:completed,error:saveError}=await admin.rpc("finish_mercado_livre_manual_sync",{
      p_account:account.id,p_owner:auth.user.id,p_category:category,p_run:run,p_ok:!!result,p_error:message,
      p_requests:reader.calls,p_snapshot:result?.rows??null,p_from:result?.from??null,p_to:result?.to??null
    });
    if(saveError||!completed) return json({error:"Não foi possível confirmar o armazenamento. Confira o status antes de tentar novamente."},503);
    if(emptyAwaiting) return json({ok:true,awaitingConfirmation:1,count:0,requests:reader.calls});
    if(!result) return json({error:message??"Falha na coleta.",requests:reader.calls},502);
    return json({ok:true,count:result.rows.length,requests:reader.calls,from:result.from,to:result.to,warning:category==="full"?fullWarning(result.rows):null});
  } catch { return json({error:"Não foi possível concluir a operação. Consulte o estado da sincronização."},503); }
}

