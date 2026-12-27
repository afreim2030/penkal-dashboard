import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { keys,overviewPriorities,yesterday,shift } from "@/lib/daily-skill/analysis";
import type { Report,ActionStatus,Priority } from "@/lib/daily-skill/types";
const reply=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"no-store"}});
const statuses:ActionStatus[]=["pending","in_progress","completed","ignored"];
export async function POST(req:Request){
 try{
  const body=await req.json() as {accountId?:string;report?:Report;reportId?:string;actionId?:string;status?:ActionStatus};
  const s=await createClient(),{data:auth}=await s.auth.getUser();
  if(!auth.user)return reply({message:"Usuário não autenticado."},401);
  const {data:id,error:accountError}=await s.rpc("get_active_marketplace_account_id");
  if(accountError||!id||id!==body.accountId)return reply({message:"A conta ativa mudou. Atualize a página."},409);
  if(body.report){
   const r=body.report;
   if(r.accountId!==id||![yesterday(),shift(yesterday(),-1)].includes(r.reference)||!Array.isArray(r.windows)||r.windows.length>keys.length||!r.windows.every(w=>keys.includes(w.key)&&r.windows.filter(x=>x.key===w.key).length===1)||!Array.isArray(r.errors)||(!r.windows.length&&!r.priorities)||(r.priorities!==null&&!Array.isArray(r.priorities.items))||JSON.stringify(r).length>1800000)return reply({message:"Relatório incompleto ou inválido. O último relatório salvo foi preservado."},400);
   const seven=r.windows.find(w=>w.key==="7d");
   if(seven&&!Array.isArray(seven.skuPriorities))return reply({message:"Prioridades inválidas."},400);
   const actions:Priority[]=[...(seven?[...overviewPriorities(seven),...seven.skuPriorities]:[]),...(r.priorities?.items??[])];
   if(actions.some(p=>!p||typeof p.id!=="string"||!p.id||p.id.length>500||typeof p.href!=="string"||!p.href.startsWith("/dashboard/")))return reply({message:"Prioridade inválida."},400);
   const ids=[...new Set(actions.map(p=>p.id))];
   const {data,error}=await s.rpc("save_daily_skill_snapshot",{p_account_id:id,p_report:r,p_action_ids:ids});
   if(error||!data)return reply({message:"Não foi possível salvar o relatório. A última execução permanece preservada."},500);
   return reply({saved:data});
  }
  if(!body.reportId||!body.actionId||body.actionId.length>500||!body.status||!statuses.includes(body.status))return reply({message:"Ação inválida."},400);
  const {data,error}=await s.rpc("set_daily_skill_action",{p_account_id:id,p_report_id:body.reportId,p_action_id:body.actionId,p_status:body.status});
  if(error||data===null)return reply({message:"Não foi possível salvar a situação. O relatório pode ter sido atualizado ou vencido; recarregue a página."},409);
  return reply({states:data});
 }catch{return reply({message:"Não foi possível salvar a alteração."},500);}
}
