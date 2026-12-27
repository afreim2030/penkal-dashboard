import {randomUUID} from "node:crypto";
import type {NextRequest} from "next/server";
import {createClient} from "@/lib/supabase/server";
import {belongsToSlot,getAdminClient,json,type AccountSlot} from "../_lib/integration";
import {ManualReader,SyncError,type Connection} from "../_lib/manual-reader";
import {initializePerformance,performanceBatch,validatePeriod,type Sale} from "../_lib/performance-reader";
import {diagnoseVisits} from "../_lib/visits-diagnostic";
export const runtime="nodejs";
export const maxDuration=120;
export const dynamic="force-dynamic";
const TABLE="mercado_livre_performance_runs", ITEMS="mercado_livre_performance_items";
const META="id,period_start,period_end,status,initialized,cursor,total,requests,error_message,completed_at,updated_at";
async function account(slot:unknown){
 if(slot!=="penkal"&&slot!=="saopaulo")return null;
 const client=await createClient();
 const {data:{user},error}=await client.auth.getUser();
 if(error||!user)return null;
 const {data,error:err}=await client.from("marketplace_accounts").select("id,name").eq("owner_user_id",user.id);
 if(err)throw new Error("Conta indisponível.");
 const a=(data??[]).filter(x=>belongsToSlot(x.name,slot as AccountSlot));
 if(a.length!==1)return null;
 return {id:a[0].id,owner:user.id};
}
export async function GET(req:NextRequest){
 try{
  const p=req.nextUrl.searchParams,a=await account(p.get("slot"));if(!a)return json({error:"Conta não autorizada."},401);
  const {from,to}=validatePeriod(p.get("from"),p.get("to"));
  const db=getAdminClient();if(!db)return json({error:"Integração indisponível."},503);
  const {data:history,error:histError}=await db.from(TABLE).select(META).eq("account_id",a.id).order("period_end",{ascending:false}).limit(30);
  if(histError)throw new Error();
  const {data:run,error}=await db.from(TABLE).select(META).eq("account_id",a.id).eq("period_start",from).eq("period_end",to).maybeSingle();
  if(error)throw new Error();
  const {data:dailyRuns,error:dailyError}=await db.from(TABLE).select(META).eq("account_id",a.id).gte("period_start",from).lte("period_end",to).order("period_start");
  if(dailyError)throw new Error();
  const daily=(dailyRuns??[]).filter(x=>x.period_start===x.period_end);
  let rows:unknown[]=[],count=0;
  if(run?.status==="complete"){
   const page=Math.max(0,Math.min(60,Number.parseInt(p.get("page")??"0",10)||0));
   const {data,error,count:n}=await db.from(ITEMS).select("mlb,sku,title,listing_status,visits,sales_count,units_sold,gross_sales,conversion,quality,quality_status,collected_at",{count:"exact"}).eq("run_id",run.id).order("mlb").range(page*50,page*50+49);
   if(error)throw new Error();rows=data??[];count=n??0;
  }
  return json({run,history,rows,count,daily});
 }catch(e){return json({error:e instanceof SyncError?e.message:"Não foi possível consultar a performance armazenada."},400);}
}
export async function POST(req:NextRequest){
 if(req.headers.get("origin")!=="https://penkal-dashboard.vercel.app"||!req.headers.get("content-type")?.startsWith("application/json"))return json({error:"Solicitação manual inválida."},403);
 let body:Record<string,unknown>;
 try{const raw=await req.text();if(raw.length>1024)throw new Error();body=JSON.parse(raw);if(!body||typeof body!=="object")throw new Error();}catch{return json({error:"Solicitação inválida."},400);}
 let runId:string|null=null,lock:string|null=null,accountId:string|null=null;
 const db=getAdminClient();if(!db)return json({error:"Integração indisponível."},503);
 try{
  const {from,to}=validatePeriod(body.from,body.to);
  const a=await account(body.slot);if(!a)return json({error:"Conta não autorizada."},401);accountId=a.id;
  if(body.action!=="step"&&body.action!=="confirm_empty"&&body.action!=="retry_empty"&&body.action!=="validate_visits")return json({error:"Ação inválida."},400);
  const {data:conn,error:ce}=await db.from("mercado_livre_connections").select("account_id,seller_id,token_ciphertext,expires_at").eq("account_id",a.id).maybeSingle();
  if(ce||!conn)return json({error:"Autorize a conta antes de sincronizar."},409);
  const lease=randomUUID();
  const {data:claimed,error:le}=await db.rpc("claim_meli_performance",{p_account:a.id,p_owner:a.owner,p_run:lease});
  if(le||!claimed)return json({error:"Outra sincronização está em andamento. Aguarde e tente novamente."},409);
  lock=lease;
  if(body.action==="validate_visits"){
   if(from!==to)return json({error:"Selecione um único dia encerrado para validar visitas."},400);
   const {data:existing,error:ee}=await db.from(TABLE).select("id,status").eq("account_id",a.id).eq("period_start",from).eq("period_end",to).maybeSingle();
   if(ee||existing?.status!=="complete")return json({error:"Selecione um período de um dia já concluído."},409);
   const {data:samples,error:se}=await db.from(ITEMS).select("mlb,sku,visits").eq("run_id",existing.id).order("visits",{ascending:false}).order("mlb").limit(10);
   if(se||!samples?.length)return json({error:"Não há anúncios salvos para validar."},409);
   const reader=new ManualReader(conn as Connection);
   await reader.authorize();
   const rows=await diagnoseVisits(reader,samples,from);
   return json({ok:true,day:from,rows,requests:reader.calls});
  }
  let {data:run,error:re}=await db.from(TABLE).select("*").eq("account_id",a.id).eq("period_start",from).eq("period_end",to).maybeSingle();
  if(re)throw new SyncError("Não foi possível consultar a execução.");
  if(!run){
   if(body.action!=="step")return json({error:"Não há resposta vazia para confirmar."},400);
   const {data,error}=await db.from(TABLE).insert({account_id:a.id,period_start:from,period_end:to}).select("*").single();
   if(error||!data)throw new SyncError("Não foi possível iniciar a execução.");run=data;
  }
  runId=run.id;
  if(run.status==="complete")return json({ok:true,status:"complete",cursor:run.cursor,total:run.total,requests:run.requests});
  if(run.status==="awaiting_confirmation"){
   if(body.action==="retry_empty"){
    const {error}=await db.from(TABLE).update({initialized:false,items:[],total:0,cursor:0,status:"pending",error_message:null,updated_at:new Date().toISOString()}).eq("id",run.id);
    if(error)throw new SyncError("Não foi possível liberar a tentativa.");
    return json({ok:true,status:"pending",cursor:0,total:0,requests:run.requests});
   }
   if(body.action==="confirm_empty"){
    const {error}=await db.from(TABLE).update({status:run.initialized&&run.cursor===run.total?"complete":"pending",error_message:null,updated_at:new Date().toISOString(),completed_at:run.cursor===run.total?new Date().toISOString():null}).eq("id",run.id);
    if(error)throw new SyncError("Não foi possível confirmar a ausência de dados.");
    return json({ok:true,status:run.cursor===run.total?"complete":"pending",cursor:run.cursor,total:run.total,requests:run.requests});
   }
   return json({ok:true,status:"awaiting_confirmation",cursor:run.cursor,total:run.total,requests:run.requests});
  }
  if(body.action!=="step")return json({error:"Nenhuma ausência de dados aguarda confirmação."},400);
  const reader=new ManualReader(conn as Connection);
  await reader.authorize();
  if(!run.initialized){
   const {data:saved,error:savedError}=await db.from("mercado_livre_manual_days").select("data_day,record_count,snapshot,revalidation_required").eq("account_id",a.id).eq("category","vendas").gte("data_day",from).lte("data_day",to).order("data_day");
   if(savedError)throw new SyncError("Não foi possível consultar as vendas já sincronizadas. Nenhum relatório foi alterado.");
   const items=await initializePerformance(reader,from,to,saved??[]);
   // Zero sales or an empty catalogue must be explicitly acknowledged.
   const status=items.length===0||items.every(x=>x.sales_count===0)?"awaiting_confirmation":"pending";
   const {error}=await db.from(TABLE).update({initialized:true,items,total:items.length,status,cursor:0,requests:run.requests+reader.calls,error_message:status==="awaiting_confirmation"?"Nenhuma venda retornou no período. Confira no Mercado Livre antes de confirmar.":null,updated_at:new Date().toISOString()}).eq("id",run.id);
   if(error)throw new SyncError("Não foi possível salvar o planejamento.");
   return json({ok:true,status,cursor:0,total:items.length,requests:run.requests+reader.calls});
  }
  const entries=(run.items as Sale[]).slice(run.cursor,run.cursor+10);
  if(!entries.length)throw new SyncError("Plano de coleta inconsistente.");
  const rows=await performanceBatch(reader,entries,from,to,String(conn.seller_id));
  const {error:writeError}=await db.from(ITEMS).upsert(rows.map(x=>({...x,run_id:run.id,collected_at:new Date().toISOString()})),{onConflict:"run_id,mlb"});
  if(writeError)throw new SyncError("Não foi possível gravar o lote. A execução pode ser retomada.");
  const cursor=run.cursor+rows.length,status=cursor===run.total?"complete":"pending";
  // This is a database-only count; do not request any additional ML data.
  const {count:qualityMissing,error:countError}=await db.from(ITEMS).select("mlb",{count:"exact",head:true}).eq("run_id",run.id).eq("quality_status","unavailable");
  if(countError||qualityMissing===null)throw new SyncError("Não foi possível conferir a quantidade de anúncios sem qualidade. A execução pode ser retomada.");
  const warning=qualityMissing>0?`Atenção: ${qualityMissing} anúncio(s) sem qualidade/recomendações disponíveis. Vendas e visitas validadas foram preservadas; qualidade não foi presumida como zero.`:null;
  const {error}=await db.from(TABLE).update({cursor,status,requests:run.requests+reader.calls,error_message:warning,updated_at:new Date().toISOString(),completed_at:status==="complete"?new Date().toISOString():null}).eq("id",run.id);
  if(error)throw new SyncError("Não foi possível gravar o progresso. A execução pode ser retomada.");
  return json({ok:true,status,cursor,total:run.total,requests:run.requests+reader.calls,qualityMissing,warning});
 }catch(e){
  const message=e instanceof SyncError?e.message:"Falha inesperada na coleta de performance. Lotes anteriores preservados.";
  if(runId)await db.from(TABLE).update({status:"error",error_message:message,updated_at:new Date().toISOString()}).eq("id",runId).neq("status","complete").neq("status","awaiting_confirmation");
  return json({error:message},502);
 }finally{
  if(lock&&accountId)await db.from("mercado_livre_manual_locks").delete().eq("account_id",accountId).eq("run_id",lock);
 }
}
