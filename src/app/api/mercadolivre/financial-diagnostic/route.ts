import {randomUUID} from "node:crypto";
import type {NextRequest} from "next/server";
import {createClient} from "@/lib/supabase/server";
import {belongsToSlot,getAdminClient,json,type AccountSlot} from "../_lib/integration";
import {ManualReader,SyncError,lastClosedDay,type Connection} from "../_lib/manual-reader";
import {object,identifier,parseBilling,compareFinancial,type Bill} from "../_lib/financial-diagnostic";
export const runtime="nodejs";
export const maxDuration=120;
export const dynamic="force-dynamic";
export async function POST(req:NextRequest){
 if(req.headers.get("origin")!=="https://penkal-dashboard.vercel.app"||!req.headers.get("content-type")?.startsWith("application/json"))return json({error:"Solicitação manual inválida."},403);
 const db=getAdminClient();if(!db)return json({error:"Integração indisponível."},503);
 let accountId:string|null=null,lock:string|null=null;
 try{
  const raw=await req.text();if(raw.length>1024)throw new SyncError("Solicitação inválida.");
  const b=JSON.parse(raw),day=b.day,slot=b.slot;
  if(slot!=="penkal"&&slot!=="saopaulo")throw new SyncError("Conta inválida.");
  const stamp=typeof day==="string"?Date.parse(day+"T00:00:00Z"):NaN;
  if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==day||day>lastClosedDay())throw new SyncError("Selecione um dia encerrado válido.");
  const client=await createClient();const {data:{user},error:ue}=await client.auth.getUser();if(ue||!user)return json({error:"Conta não autorizada."},401);
  const {data:accounts,error:ae}=await client.from("marketplace_accounts").select("id,name").eq("owner_user_id",user.id);
  const a=(accounts??[]).filter(x=>belongsToSlot(x.name,slot as AccountSlot));
  if(ae||a.length!==1)return json({error:"Conta não autorizada."},401);
  accountId=a[0].id;
  const {data:active,error:activeError}=await client.rpc("current_marketplace_account_id");
  if(activeError||active!==accountId)return json({error:"Selecione esta conta no seletor principal do Dashboard antes de validar."},409);
  const {data:conn,error:ce}=await db.from("mercado_livre_connections").select("account_id,seller_id,token_ciphertext,expires_at").eq("account_id",accountId).maybeSingle();
  if(ce||!conn)return json({error:"Autorize a conta."},409);
  const lease=randomUUID();const {data:claimed,error:le}=await db.rpc("claim_meli_performance",{p_account:accountId,p_owner:user.id,p_run:lease});
  if(le||!claimed)return json({error:"Outra sincronização está em andamento."},409);lock=lease;
  const {data:dayData,error:de}=await db.from("mercado_livre_manual_days").select("snapshot,record_count,revalidation_required").eq("account_id",accountId).eq("category","vendas").eq("data_day",day).maybeSingle();
  if(de||!dayData||dayData.revalidation_required||!Array.isArray(dayData.snapshot)||dayData.snapshot.length!==dayData.record_count)throw new SyncError("Sincronize e valide as vendas deste dia antes do diagnóstico financeiro.");
  const snapshot=dayData.snapshot as unknown[];
  const ids=snapshot.map(o=>identifier(object(o).id));
  if(ids.some(x=>!x)||new Set(ids).size!==ids.length)throw new SyncError("Identificação dos pedidos salvos inconsistente.");
  if(!ids.length)throw new SyncError("Dia sem pedidos: não há valores financeiros para comparar.");
  if(ids.length>600)throw new SyncError("O dia ultrapassa 600 pedidos, limite do primeiro diagnóstico. Nenhum dado foi alterado.");
  const {data:coverage,error:co}=await client.from("sales_import_coverage").select("coverage_status").eq("account_id",accountId).eq("coverage_date",day).eq("coverage_status","complete").limit(1);
  if(co)throw new SyncError("Não foi possível conferir a cobertura da planilha.");
  let sheet:Record<string,unknown>[]|null=null;
  if(coverage?.length){
   sheet=[];const next=new Date(stamp+86400000).toISOString().slice(0,10);let expected:number|null=null;
   for(let offset=0;;offset+=500){
    const {data,error,count}=await client.from("sales").select("id,sale_number,record_type,package_parent_sale_number,sale_fee_tax,fees,shipping_fee,shipping_revenue,exchange_shipping_cost,declared_dimensions_shipping_cost,dimensions_difference_cost,installment_fee,discounts_bonuses,cancellations_refunds,net_amount",{count:"exact"}).eq("account_id",accountId).gte("sale_date",day+"T00:00:00-03:00").lt("sale_date",next+"T00:00:00-03:00").order("id").range(offset,offset+499);
    if(error||count===null||count>10000||(expected!==null&&expected!==count))throw new SyncError("Planilha não pôde ser integralmente conferida.");
    expected=count;sheet.push(...(data??[]));if(sheet.length===count)break;if(!data?.length||sheet.length>count)throw new SyncError("Paginação da planilha inconsistente.");
   }
  }
  const reader=new ManualReader(conn as Connection);await reader.authorize();
  const bills:Bill[]=[];const batches:string[]=[];let includeSeller=false;
  for(let offset=0;offset<ids.length;offset+=30){
   const batch=ids.slice(offset,offset+30) as string[];
   try{
    let raw:unknown;
    try{raw=await reader.diagnosticFinancialGet(batch,includeSeller);}
    catch(e){
     if(offset===0&&e instanceof SyncError&&e.message.includes("HTTP 400")&&e.message.includes("seller_id")&&e.message.includes("obrigatório/ausente")){
      includeSeller=true;raw=await reader.diagnosticFinancialGet(batch,true);
     }else throw e;
    }
    bills.push(...parseBilling(raw,batch));
   }catch(e){
    if(e instanceof SyncError){
     if(!e.message.includes("HTTP 400")||offset!==0||batch.length===1)throw e;
     // One documented single-order request distinguishes rejected batches from unavailable resource.
     try{
      const single=await reader.diagnosticFinancialGet(batch.slice(0,1),includeSeller);
      bills.push(...parseBilling(single,batch.slice(0,1)));
      batches.push("Consulta em lote rejeitada: "+e.message+" Consulta individual de controle aceita; diagnóstico parcial, sem consultar os demais pedidos.");
     }catch(probe){
      const reason=probe instanceof SyncError?probe.message:"Formato do retorno individual não reconhecido.";
      throw new SyncError("Lote de "+batch.length+" pedidos: "+e.message+" Controle de 1 pedido: "+reason+" Nenhum relatório alterado.");
     }
     break;
    }
    batches.push("Lote "+(offset/30+1)+": "+(e instanceof Error?e.message:"Resposta financeira não reconhecida."));break;
   }
  }
  return json({ok:true,day,requests:reader.calls,batches,report:compareFinancial(snapshot,bills,sheet)});
 }catch(e){return json({error:e instanceof SyncError?e.message:"Não foi possível executar o diagnóstico financeiro. Nenhum relatório alterado."},502);}
 finally{if(lock&&accountId)await db.from("mercado_livre_manual_locks").delete().eq("account_id",accountId).eq("run_id",lock);}
}
