import {randomUUID} from "node:crypto";
import type {NextRequest} from "next/server";
import {createClient} from "@/lib/supabase/server";
import {belongsToSlot,getAdminClient,json,type AccountSlot} from "../_lib/integration";
import {ManualReader,SyncError,lastClosedDay,type Connection} from "../_lib/manual-reader";
import {discover,groupRows,compare,type Group,type AdRow} from "../_lib/ads-diagnostic";
export const runtime="nodejs";
export const maxDuration=120;
export const dynamic="force-dynamic";
const TABLE="mercado_livre_ads_diagnostics";
export async function POST(req:NextRequest){
 if(req.headers.get("origin")!=="https://penkal-dashboard.vercel.app"||!req.headers.get("content-type")?.startsWith("application/json"))return json({error:"Solicitação manual inválida."},403);
 const db=getAdminClient();if(!db)return json({error:"Integração indisponível."},503);
 let accountId:string|null=null,lock:string|null=null;
 try{
  const raw=await req.text();if(raw.length>1024)throw new SyncError("Solicitação inválida.");
  const b=JSON.parse(raw);const day=b.day,slot=b.slot;
  if(slot!=="penkal"&&slot!=="saopaulo")throw new SyncError("Conta inválida.");
  const stamp=typeof day==="string"?Date.parse(day+"T00:00:00Z"):NaN,oldest=Date.parse(lastClosedDay()+"T00:00:00Z")-89*86400000;
  if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==day||day>lastClosedDay()||stamp<oldest)throw new SyncError("Selecione dia encerrado nos últimos 90 dias.");
  if(b.action!=="start"&&b.action!=="step"&&b.action!=="saved")throw new SyncError("Ação inválida.");
  const client=await createClient();const {data:{user},error:ue}=await client.auth.getUser();if(ue||!user)return json({error:"Conta não autorizada."},401);
  const {data:accounts,error:ae}=await client.from("marketplace_accounts").select("id,name").eq("owner_user_id",user.id);
  const a=(accounts??[]).filter(x=>belongsToSlot(x.name,slot as AccountSlot));
  if(ae||a.length!==1)return json({error:"Conta não autorizada."},401);
  accountId=a[0].id;
  const {data:active,error:activeError}=await client.rpc("current_marketplace_account_id");
  if(activeError||active!==accountId)return json({error:"Selecione esta conta no seletor principal do Dashboard antes de validar a planilha."},409);
  const {data:conn,error:ce}=await db.from("mercado_livre_connections").select("account_id,seller_id,token_ciphertext,expires_at").eq("account_id",accountId).maybeSingle();
  if(ce||!conn)return json({error:"Autorize a conta."},409);
  const lease=randomUUID();const {data:claimed,error:le}=await db.rpc("claim_meli_performance",{p_account:accountId,p_owner:user.id,p_run:lease});
  if(le||!claimed)return json({error:"Outra sincronização está em andamento."},409);lock=lease;
  const reader=new ManualReader(conn as Connection);
  if(b.action==="start"){
   await reader.authorize();const groups=await discover(reader,day);
   const id=randomUUID();
   const {error}=await db.from(TABLE).upsert({account_id:accountId,id,day,groups,rows:[],issues:[],cursor:0,requests:reader.calls,updated_at:new Date().toISOString()},{onConflict:"account_id,day"});
   if(error)throw new SyncError("Não foi possível iniciar o diagnóstico isolado.");
   return json({ok:true,id,day,cursor:0,total:groups.length,requests:reader.calls,status:"pending",skipped:0,planned:groups.filter(g=>!g.zeroConfirmed).length});
  }
  if(b.action==="step"&&(typeof b.id!=="string"||!/^[-a-f0-9]{36}$/.test(b.id)))throw new SyncError("Inicie o diagnóstico.");
  const query=db.from(TABLE).select("*").eq("account_id",accountId).eq("day",day);
  const {data:run,error:re}=await (b.action==="step"?query.eq("id",b.id):query).maybeSingle();
  if(re||!run)throw new SyncError("Diagnóstico não encontrado. Inicie novamente.");
  const groups=run.groups as Group[],rows=run.rows as AdRow[],issues=run.issues as {group:string;error:string}[];
  let cursor=Number(run.cursor),requests=Number(run.requests);
  if(cursor<groups.length&&b.action==="step"){
   let queried=0,authorized=false;
   while(cursor<groups.length&&queried<10){
    const g=groups[cursor];
    if(g.zeroConfirmed===true){cursor++;continue;}
    if(!authorized){await reader.authorize();authorized=true;}queried++;
    try{const batch=await groupRows(reader,g,day);if(!batch.length)issues.push({group:g.id,error:"Nenhum anúncio retornado; ausência não confirmada."});rows.push(...batch);}
    catch(e){const message=e instanceof SyncError?e.message:"Falha na consulta do grupo.";if(/429|401|403|Limite de tempo|conexão falhou/.test(message))throw new SyncError("Grupo "+g.id+": "+message+" Lote não avançado; retome manualmente.");issues.push({group:g.id,error:message});}
    cursor++;
    if(rows.length>10000)throw new SyncError("Limite de 10.000 anúncios excedido.");
   }
   requests+=reader.calls;
   const {error}=await db.from(TABLE).update({rows,issues,cursor,requests,updated_at:new Date().toISOString()}).eq("id",run.id).eq("account_id",accountId);
   if(error)throw new SyncError("Não foi possível salvar progresso do diagnóstico.");
  }
  const common={ok:true,id:run.id,day,cursor,total:groups.length,requests,skipped:groups.slice(0,cursor).filter(g=>g.zeroConfirmed===true).length,planned:groups.filter(g=>g.zeroConfirmed!==true).length};
  if(cursor<groups.length)return json({...common,status:"pending",issueCount:issues.length});
  const sheet:Record<string,unknown>[]=[];let expected:number|null=null;
  for(let offset=0;;offset+=500){
   const {data,error,count}=await client.from("ad_metrics").select("id,mlb_raw,campaign_name,investment,revenue,impressions,clicks,direct_sales,indirect_sales",{count:"exact"}).eq("account_id",accountId).eq("period_start",day).eq("period_end",day).neq("source_file","API Mercado Livre Product Ads").order("id").range(offset,offset+499);
   if(error)throw new SyncError("Não foi possível ler a planilha da conta selecionada ("+(error.code??"erro") +").");
   if(count===null||count>10000||(expected!==null&&count!==expected))throw new SyncError("Planilha não pôde ser integralmente conferida: contagem ausente ou divergente.");
   expected=count;sheet.push(...(data??[]));if(sheet.length===count)break;if(!data?.length||sheet.length>count)throw new SyncError("Paginação da planilha inconsistente.");
  }
  const {data:campaign,error:ca}=await db.from("mercado_livre_manual_days").select("snapshot,revalidation_required").eq("account_id",accountId).eq("category","publicidade").eq("data_day",day).maybeSingle();
  if(ca)throw new SyncError("Não foi possível consultar campanhas salvas.");
  const report=compare(rows,sheet,campaign&&!campaign.revalidation_required&&Array.isArray(campaign.snapshot)?campaign.snapshot:null,issues);
  return json({...common,status:"complete",report});
 }catch(e){return json({error:e instanceof SyncError?e.message:"Não foi possível executar o diagnóstico."},502);}
 finally{if(lock&&accountId)await db.from("mercado_livre_manual_locks").delete().eq("account_id",accountId).eq("run_id",lock);}
}
