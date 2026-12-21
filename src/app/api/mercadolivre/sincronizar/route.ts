import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { belongsToSlot, getAdminClient, json, type AccountSlot } from "../_lib/integration";
import { isCategory, ManualReader, SyncError, type Connection } from "../_lib/manual-reader";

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

export async function GET() {
  try {
    const auth=await authorizedAccounts();
    if(!auth) return json({error:"Entre no Penkal Dashboard."},401);
    const admin=getAdminClient();
    if(!admin) return json({error:"Integração não configurada."},503);
    const ids=auth.accounts.map(a=>a.id);
    if(!ids.length) return json({accounts:[]});
    const [connections,history,locks]=await Promise.all([
      admin.from("mercado_livre_connections").select("account_id,seller_nickname").in("account_id",ids),
      admin.from("mercado_livre_manual_syncs").select("account_id,category,status,last_attempt_at,last_success_at,error_message,record_count,request_count,period_from,period_to").in("account_id",ids),
      admin.from("mercado_livre_manual_locks").select("account_id,category,expires_at").in("account_id",ids)
    ]);
    if(connections.error||history.error||locks.error) return json({error:"Não foi possível carregar os registros locais."},503);
    return json({accounts:auth.accounts.map(a=>{
      const connection=connections.data.find(c=>c.account_id===a.id);
      const lock=locks.data.find(l=>l.account_id===a.id && Date.parse(l.expires_at)>Date.now());
      return {id:a.id,name:a.name,slot:belongsToSlot(a.name,"penkal")?"penkal":"saopaulo",
        connected:!!connection,nickname:connection?.seller_nickname??null,busy:!!lock,
        history:history.data.filter(h=>h.account_id===a.id).map(h=>h.status==="running"&&(!lock||lock.category!==h.category)?
          {...h,status:"error",error_message:"Execução interrompida. Dados anteriores preservados. Você pode tentar novamente."}:h)};
    })});
  } catch { return json({error:"Não foi possível consultar a integração."},503); }
}

export async function POST(request:NextRequest) {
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
  try {
    const auth=await authorizedAccounts();
    if(!auth) return json({error:"Entre no Penkal Dashboard."},401);
    const matching=auth.accounts.filter(a=>belongsToSlot(a.name,body.slot as AccountSlot));
    if(matching.length!==1) return json({error:"Não foi possível identificar a conta."},409);
    const account=matching[0];
    const admin=getAdminClient();
    if(!admin) return json({error:"Integração não configurada."},503);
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
    const reader=new ManualReader(connection as Connection);
    let result:Awaited<ReturnType<ManualReader["collect"]>>|null=null;
    let message:string|null=null;
    try {
      await reader.authorize();
      result=await reader.collect(category);
    } catch(e) { message=e instanceof SyncError?e.message:"Falha inesperada na coleta. Os dados anteriores foram preservados."; }
    const {data:completed,error:saveError}=await admin.rpc("finish_mercado_livre_manual_sync",{
      p_account:account.id,p_owner:auth.user.id,p_category:category,p_run:run,p_ok:!!result,p_error:message,
      p_requests:reader.calls,p_snapshot:result?.rows??null,p_from:result?.from??null,p_to:result?.to??null
    });
    if(saveError||!completed) return json({error:"Não foi possível confirmar o armazenamento. Confira o status antes de tentar novamente."},503);
    if(!result) return json({error:message??"Falha na coleta.",requests:reader.calls},502);
    return json({ok:true,count:result.rows.length,requests:reader.calls,from:result.from,to:result.to});
  } catch { return json({error:"Não foi possível concluir a operação. Consulte o estado da sincronização."},503); }
}
