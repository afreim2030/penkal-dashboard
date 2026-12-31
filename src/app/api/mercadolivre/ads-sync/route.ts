import {randomUUID} from "node:crypto";
import type {NextRequest} from "next/server";
import {createClient} from "@/lib/supabase/server";
import {belongsToSlot,getAdminClient,json,type AccountSlot} from "../_lib/integration";
import {ManualReader,SyncError,lastClosedDay,type Connection} from "../_lib/manual-reader";
import {discover,groupRows,compare,verifyActiveCampaignZeros,type Group,type AdRow} from "../_lib/ads-diagnostic";
import {prepareAdsPublication} from "../_lib/ads-publication";
export const runtime="nodejs";
export const maxDuration=120;
export const dynamic="force-dynamic";
const TABLE="mercado_livre_ads_mlb_runs";
function campaignRecords(rows:unknown[]):Record<string,unknown>[]{
 return rows.map(row=>{
  if(!row||typeof row!=="object"||Array.isArray(row))throw new SyncError("Formato de campanha inválido.");
  return row as Record<string,unknown>;
 });
}
export async function POST(req:NextRequest){
 if(req.headers.get("origin")!=="https://penkal-dashboard.vercel.app"||!req.headers.get("content-type")?.startsWith("application/json"))return json({error:"Solicitação manual inválida."},403);
 const db=getAdminClient();if(!db)return json({error:"Integração indisponível."},503);
 let accountId:string|null=null,lock:string|null=null,day:string|null=null,runId:string|null=null;
 try{
  const raw=await req.text();if(raw.length>1024)throw new SyncError("Solicitação inválida.");
  const b=JSON.parse(raw);const slot=b.slot,action=b.action;
  if(slot!=="penkal"&&slot!=="saopaulo"||!["plan","start","step","confirm","retry"].includes(action))throw new SyncError("Conta ou ação inválida.");
  const client=await createClient();const {data:{user},error:ue}=await client.auth.getUser();if(ue||!user)return json({error:"Entre no Penkal Dashboard."},401);
  const {data:accounts,error:ae}=await client.from("marketplace_accounts").select("id,name").eq("owner_user_id",user.id);
  const matches=(accounts??[]).filter(x=>belongsToSlot(x.name,slot as AccountSlot));if(ae||matches.length!==1)return json({error:"Conta não autorizada."},401);
  accountId=matches[0].id;
  const {data:active,error:activeError}=await client.rpc("current_marketplace_account_id");
  if(activeError||active!==accountId)return json({error:"Selecione esta conta no seletor principal do Dashboard para sincronizar publicidade por MLB."},409);
  const closed=lastClosedDay(),earliest=new Date(Date.parse(closed+"T00:00:00Z")-89*86400000).toISOString().slice(0,10);
  const validDay=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v&&v>=earliest&&v<=closed;
  const selected=b.from!==undefined||b.to!==undefined;
  if(selected&&(!validDay(b.from)||!validDay(b.to)||b.from>b.to))return json({error:"Selecione datas encerradas nos últimos 90 dias."},400);
  const plan=async(from?:string,to?:string)=>{
   const {data,error}=selected
    ?await client.rpc("plan_meli_ads_mlb_range",{p_account:accountId,p_from:from??b.from,p_to:to??b.to})
    :await client.rpc("plan_meli_ads_mlb",{p_account:accountId});
   if(error||!data||!Array.isArray(data.days)||typeof data.pending!=="number")throw new SyncError("Não foi possível conferir as datas já cobertas.");
   return data as {days:string[];pending:number};
  };
  if(action==="plan")return json({ok:true,...await plan()});
  if(!validDay(b.day)||(selected&&(b.day<b.from||b.day>b.to)))return json({error:"Selecione um dia encerrado dentro do período informado."},400);
  day=b.day as string;
  const {data:conn,error:ce}=await db.from("mercado_livre_connections").select("account_id,seller_id,token_ciphertext,expires_at").eq("account_id",accountId).maybeSingle();
  if(ce||!conn)return json({error:"Autorize a conta."},409);
  const lease=randomUUID();const {data:claimed,error:le}=await db.rpc("claim_meli_performance",{p_account:accountId,p_owner:user.id,p_run:lease});
  if(le||!claimed)return json({error:"Outra sincronização está em andamento."},409);lock=lease;
  const {data:prior,error:pe}=await db.from(TABLE).select("*").eq("account_id",accountId).eq("day",day).maybeSingle();if(pe)throw new SyncError("Não foi possível consultar a coleta anterior.");
  // The database calendar is authoritative. If a manual upload arrived during a run, never overwrite it.
  const pending=await plan(day,day);
  if(!pending.days.includes(day)){
   if(prior&&prior.status!=="complete"){await db.from(TABLE).update({status:"preserved",updated_at:new Date().toISOString()}).eq("id",prior.id);}
   return json({ok:true,day,status:"preserved",count:0,requests:0,unlinked:0});
  }
  let run=prior;const reader=new ManualReader(conn as Connection);
  // A completed collection rejected only by campaign reconciliation may be
  // reused if the current validator now proves it is publishable. Never
  // overwrite historical data or call Mercado Livre again in that case.
  if(action==="start"&&run?.status==="error"&&Number(run.cursor)===run.groups.length&&run.error_message==="Publicidade por MLB não confere com os totais por campanha. Nenhum dado novo foi publicado."){
   let valid=false;
   try{prepareAdsPublication(run.groups as Group[],Number(run.cursor),run.rows as AdRow[],run.campaigns as Record<string,unknown>[]);valid=true;}catch{/* Real divergences require a fresh collection. */}
   if(valid){
    const {data,error}=await db.from(TABLE).update({status:"pending",error_message:null,updated_at:new Date().toISOString()}).eq("id",run.id).select("*").single();
    if(error||!data)throw new SyncError("Não foi possível retomar a coleta validada.");run=data;
   }
  }
  if(action==="start"&&(!run||run.status==="error"||run.status==="preserved"||run.status==="complete")){
   runId=randomUUID();await reader.authorize();
   const campaigns=campaignRecords((await reader.collect("publicidade",day)).rows);
   const groups=verifyActiveCampaignZeros(await discover(reader,day),campaigns);
   const {data,error}=await db.from(TABLE).upsert({account_id:accountId,day,id:runId,status:"pending",groups,rows:[],campaigns,cursor:0,requests:reader.calls,published_count:0,unlinked_count:0,error_message:null,updated_at:new Date().toISOString()},{onConflict:"account_id,day"}).select("*").single();
   if(error||!data)throw new SyncError("Não foi possível iniciar a coleta de publicidade.");run=data;
  }
  if(!run)throw new SyncError("Inicie a sincronização.");
  runId=run.id;
  const groups=run.groups as Group[],rows=run.rows as AdRow[],campaigns=run.campaigns as Record<string,unknown>[];
  let cursor=Number(run.cursor),requests=Number(run.requests);
  const progress=()=>({ok:true,day,id:run.id,cursor,total:groups.length,requests,skipped:groups.slice(0,cursor).filter(g=>g.zeroConfirmed===true&&!g.verifyZero).length});
  if(action==="retry"&&run.status==="empty"){const {error}=await db.from(TABLE).update({status:"error",error_message:"Nova tentativa solicitada.",updated_at:new Date().toISOString()}).eq("id",run.id);if(error)throw new SyncError("Não foi possível liberar a nova tentativa.");return json({...progress(),status:"retry"});}
  if(action==="start")return json({...progress(),status:run.status});
  if(b.id!==run.id)throw new SyncError("Execução alterada. Inicie novamente.");
  if(action==="confirm"&&run.status!=="empty")throw new SyncError("Não há ausência de dados aguardando confirmação.");
  if(action==="step"&&run.status==="empty")return json({...progress(),status:"empty"});
  if(action!=="confirm"&&run.status!=="pending")throw new SyncError("Inicie uma nova sincronização.");
  if(action==="step"&&cursor<groups.length){
   let queried=0,authorized=false;
   while(cursor<groups.length&&queried<10){
    const g=groups[cursor];
    if(g.zeroConfirmed===true&&!g.verifyZero){cursor++;continue;}
    if(!authorized){await reader.authorize();authorized=true;}queried++;
    const batch=await groupRows(reader,g,day);if(!batch.length&&!(g.zeroConfirmed===true&&g.verifyZero))throw new SyncError("Grupo "+g.id+" sem retorno e sem zero confirmado. Nenhum relatório foi alterado.");
    rows.push(...batch);cursor++;
    if(rows.length>10000)throw new SyncError("Limite de anúncios excedido.");
   }
   requests+=reader.calls;
   const {error}=await db.from(TABLE).update({rows,cursor,requests,updated_at:new Date().toISOString()}).eq("id",run.id);
   if(error)throw new SyncError("Não foi possível salvar o progresso.");
  }
  if(cursor<groups.length)return json({...progress(),status:"pending"});
  let ready:ReturnType<typeof prepareAdsPublication>;
  try{ready=prepareAdsPublication(groups,cursor,rows,campaigns);}
  catch(e){
   const report=compare(rows,[],campaigns,[]);
   if(!(e instanceof SyncError)||!e.message.startsWith("Publicidade por MLB não confere")||report.duplicateKeys.length||!report.campaignDifferences.length)throw e;
   // Campaign and group endpoints are not an atomic snapshot. On mismatch,
   // fetch campaign totals once more within the same request budget.
   // If still different, do not publish partial or estimated metrics.
   const before=reader.calls;
   await reader.authorize();
   const updated=campaignRecords((await reader.collect("publicidade",day)).rows);
   requests+=reader.calls-before;
   const {error}=await db.from(TABLE).update({campaigns:updated,requests,updated_at:new Date().toISOString()}).eq("id",run.id);
   if(error)throw new SyncError("Não foi possível salvar a conferência das campanhas.");
   ready=prepareAdsPublication(groups,cursor,rows,updated);
  }
  if(!ready.length&&action!=="confirm"){
   const {error}=await db.from(TABLE).update({status:"empty",updated_at:new Date().toISOString()}).eq("id",run.id);
   if(error)throw new SyncError("Não foi possível registrar a ausência de publicidade.");
   return json({...progress(),status:"empty"});
  }
  if(action==="confirm"&&ready.length)throw new SyncError("A coleta contém atividade; não é uma data vazia.");
  const {data:published,error:pubError}=await client.rpc("publish_meli_ads_mlb_day",{p_account:accountId,p_day:day,p_rows:ready,p_confirm_empty:action==="confirm"});
  if(pubError||!published||!["complete","preserved","already"].includes(published.status))throw new SyncError("Não foi possível publicar a publicidade validada ("+(pubError?.code??"retorno inesperado") +").");
  const status=published.status==="preserved"?"preserved":"complete";
  const {error:saveError}=await db.from(TABLE).update({status,published_count:published.count,unlinked_count:published.unlinked,error_message:null,updated_at:new Date().toISOString()}).eq("id",run.id);
  if(saveError)throw new SyncError("Dados gravados, mas o status não pôde ser confirmado. Atualize antes de tentar novamente.");
  return json({...progress(),status,count:published.count,unlinked:published.unlinked});
 }catch(e){
  const message=e instanceof SyncError?e.message:"Falha inesperada na publicidade. Dias anteriores preservados.";
  if(runId&&lock)await db.from(TABLE).update({status:/429|401|403|Limite de tempo|conexão falhou/.test(message)?"pending":"error",error_message:message.slice(0,300),updated_at:new Date().toISOString()}).eq("id",runId).neq("status","complete");
  return json({error:message},502);
 }finally{if(lock&&accountId)await db.from("mercado_livre_manual_locks").delete().eq("account_id",accountId).eq("run_id",lock);}
}
