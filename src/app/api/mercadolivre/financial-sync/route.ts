import {randomUUID} from "node:crypto";
import type {NextRequest} from "next/server";
import {createClient} from "@/lib/supabase/server";
import {belongsToSlot,getAdminClient,json,type AccountSlot} from "../_lib/integration";
import {ManualReader,SyncError,lastClosedDay,type Connection} from "../_lib/manual-reader";
import {identifier,object} from "../_lib/financial-diagnostic";
import {blankWork,orderId,needsFresh,orderFinance,shipmentFinance,freightFor,couponsFor,resultsFor,type Work} from "../_lib/financial-sync";

export const runtime="nodejs";
export const maxDuration=120;
export const dynamic="force-dynamic";
const validDay=(d:unknown):d is string=>typeof d==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+"T00:00:00Z"))&&new Date(d+"T00:00:00Z").toISOString().slice(0,10)===d&&d<=lastClosedDay();
const terminal=(e:unknown)=>e instanceof SyncError&&/HTTP (400|404)\b/.test(e.message);
const unknownOrder={shipment:null,fees:null,refunded:false,issue:true};
export async function POST(req:NextRequest){
 if(req.headers.get("origin")!=="https://penkal-dashboard.vercel.app"||!req.headers.get("content-type")?.startsWith("application/json"))return json({error:"Solicitação manual inválida."},403);
 const db=getAdminClient();if(!db)return json({error:"Integração indisponível."},503);
 let accountId:string|null=null,lock:string|null=null;
 try{
  const raw=await req.text();if(raw.length>1500)throw new SyncError("Solicitação inválida.");
  const b=JSON.parse(raw),slot=b.slot;
  if(slot!=="penkal"&&slot!=="saopaulo")throw new SyncError("Conta inválida.");
  const client=await createClient();const {data:{user},error:ue}=await client.auth.getUser();
  if(ue||!user)return json({error:"Conta não autorizada."},401);
  const {data:accounts,error:ae}=await client.from("marketplace_accounts").select("id,name").eq("owner_user_id",user.id);
  const matching=(accounts??[]).filter(a=>belongsToSlot(a.name,slot as AccountSlot));
  if(ae||matching.length!==1)return json({error:"Conta não autorizada."},403);
  accountId=matching[0].id;
  if(b.action==="plan"){
   if(!validDay(b.from)||!validDay(b.to)||b.from>b.to||Date.parse(b.to)-Date.parse(b.from)>365*86400000)throw new SyncError("Período inválido.");
   const [sales,coverage]=await Promise.all([
    db.from("mercado_livre_manual_days").select("data_day").eq("account_id",accountId).eq("category","vendas").eq("revalidation_required",false).gte("data_day",b.from).lte("data_day",b.to).order("data_day"),
    db.from("sales_import_coverage").select("coverage_date,coverage_status").eq("account_id",accountId).gte("coverage_date",b.from).lte("coverage_date",b.to)
   ]);
   if(sales.error||coverage.error)throw new SyncError("Não foi possível consultar o calendário financeiro.");
   const covered=new Set((coverage.data??[]).map(c=>c.coverage_date));
   const completeSheets=new Set((coverage.data??[]).filter(c=>c.coverage_status==="complete").map(c=>c.coverage_date));
   const days=(sales.data??[]).map(d=>d.data_day).filter(d=>!covered.has(d));
   const requested=Math.round((Date.parse(b.to)-Date.parse(b.from))/86400000)+1;
   return json({ok:true,days,existingSheets:completeSheets.size,missing:Math.max(0,requested-days.length-completeSheets.size)});
  }
  const day=b.day;
  if(!validDay(day)||!["start","step"].includes(b.action))throw new SyncError("Selecione um dia encerrado.");
  const lease=randomUUID();const {data:claimed,error:le}=await db.rpc("claim_meli_performance",{p_account:accountId,p_owner:user.id,p_run:lease});
  if(le||!claimed)return json({error:"Outra sincronização está em andamento."},409);lock=lease;
  const [sales,coverage,connection,previous]=await Promise.all([
   db.from("mercado_livre_manual_days").select("snapshot,record_count,revalidation_required").eq("account_id",accountId).eq("category","vendas").eq("data_day",day).maybeSingle(),
   db.from("sales_import_coverage").select("coverage_status").eq("account_id",accountId).eq("coverage_date",day).limit(1),
   db.from("mercado_livre_connections").select("account_id,seller_id,token_ciphertext,expires_at").eq("account_id",accountId).maybeSingle(),
   db.from("mercado_livre_financial_days").select("source_snapshot,work,complete,result,requests").eq("account_id",accountId).eq("data_day",day).maybeSingle()
  ]);
  if(sales.error||coverage.error||connection.error||previous.error)throw new SyncError("Falha ao consultar as vendas e o progresso financeiro.");
  if(coverage.data?.length)return json({ok:true,status:"preserved",count:0,issues:0,requests:0});
  // A historical manual import without coverage must not be counted twice either.
  const next=new Date(Date.parse(day+"T00:00:00Z")+86400000).toISOString().slice(0,10);
  const {data:imported,error:ie}=await db.from("sales").select("id").eq("account_id",accountId).gte("sale_date",day+"T00:00:00-03:00").lt("sale_date",next+"T00:00:00-03:00").limit(1);
  if(ie)throw new SyncError("Não foi possível confirmar a ausência de importação.");
  if(imported?.length)return json({ok:true,status:"preserved",count:0,issues:0,requests:0});
  const snap=sales.data?.snapshot;
  if(!sales.data||sales.data.revalidation_required||!Array.isArray(snap)||snap.length!==sales.data.record_count)throw new SyncError("As vendas ainda não foram sincronizadas para este dia.");
  if(snap.length>3000||new Set(snap.map(orderId)).size!==snap.length)throw new SyncError("Pedidos salvos inconsistentes.");
  if(snap.some(o=>!["paid","cancelled","partially_refunded"].includes(String(object(o).status))))throw new SyncError("Há pedidos com situação não confirmada.");
  const paid=snap.filter(o=>object(o).status==="paid"||object(o).status==="partially_refunded");
  const old=previous.data, same=!!old&&JSON.stringify(old.source_snapshot)===JSON.stringify(snap);
  let work:Work=same?old!.work as Work:blankWork();
  let requests=same?Number(old!.requests):0;
  if(same&&old!.complete&&Array.isArray(old!.result)&&old!.result.every((r:unknown)=>object(r).ready===true))return json({ok:true,status:"complete",count:paid.length,issues:0,requests:0});
  // A new manual click retries only the entries which could not be confirmed.
  if(b.action==="start"&&same&&old!.complete){
   for(const id of Object.keys(work.results)){
    if(work.results[id].every(r=>r.ready))continue;
    const shipment=work.orders[id]?.shipment;
    if(shipment&&work.shipments[shipment]===null)delete work.shipments[shipment];
    if(work.discounts[id]===null)delete work.discounts[id];
    delete work.orders[id];delete work.results[id];
   }
  }
  if(!connection.data)throw new SyncError("Autorize a conta antes de sincronizar.");
  const reader=new ManualReader(connection.data as Connection),seller=String(connection.data.seller_id);
  const started=Date.now();let error:string|null=null;
  try{
   if(paid.some(o=>object(o).status==="paid"&&!Object.hasOwn(work.results,orderId(o))))await reader.authorize();
   for(const o of paid){
    if(reader.calls>=12||Date.now()-started>42000)break;
    const id=orderId(o);if(Object.hasOwn(work.results,id))continue;
    // A known partial refund must not block paid orders. Fees and any returned
    // quantity are not inferred from the refund amount; this order alone stays pending.
    if(object(o).status==="partially_refunded"){
     work.results[id]=resultsFor(o,{...unknownOrder,refunded:true},null,null);
     continue;
    }
    if(!Object.hasOwn(work.orders,id)){
     try{
      if(needsFresh(o)){
       const fresh=await reader.diagnosticFinancialOrder(id),detail=object(fresh);
       if(identifier(detail.id)!==id||identifier(object(detail.seller).id)!==seller)throw new SyncError("Pedido fora da conta conectada.");
       work.orders[id]=orderFinance(o,fresh);
      }else work.orders[id]=orderFinance(o);
     }catch(e){if(e instanceof SyncError&&!terminal(e))throw e;work.orders[id]=unknownOrder;}
    }
    const order=work.orders[id];
    if(order.shipment&&!Object.hasOwn(work.shipments,order.shipment)){
     try{
      const costs=await reader.diagnosticShipmentCosts(order.shipment);
      const items=await reader.financialShipmentItems(order.shipment);
      work.shipments[order.shipment]=shipmentFinance(costs,items,seller);
     }catch(e){if(e instanceof SyncError&&!terminal(e))throw e;work.shipments[order.shipment]=null;}
    }
    if(!Object.hasOwn(work.discounts,id)){
     try{work.discounts[id]=couponsFor(o,await reader.diagnosticOrderDiscounts(id));}
     catch(e){if(e instanceof SyncError&&!terminal(e))throw e;work.discounts[id]=null;}
    }
    work.results[id]=resultsFor(o,order,freightFor(o,order.shipment?work.shipments[order.shipment]??null:null),work.discounts[id]);
   }
  }catch(e){error=e instanceof SyncError?e.message:"Não foi possível interpretar um pedido. O progresso anterior foi preservado.";}
  requests+=reader.calls;
  const results=paid.flatMap(o=>work.results[orderId(o)]??[]);
  const count=paid.filter(o=>Object.hasOwn(work.results,orderId(o))).length,complete=count===paid.length;
  const issues=paid.filter(o=>work.results[orderId(o)]?.some(r=>!r.ready)).length;
  work.issues=issues;
  const {error:saveError}=await db.from("mercado_livre_financial_days").upsert({account_id:accountId,data_day:day,source_snapshot:snap,work,complete,result:complete?results:same&&Array.isArray(old!.result)?old!.result:[],requests,updated_at:new Date().toISOString()},{onConflict:"account_id,data_day"});
  if(saveError)throw new SyncError("Não foi possível gravar o progresso financeiro.");
  if(error)return json({error,count,total:paid.length,issues,requests},error.includes("(429)")?429:502);
  return json({ok:true,status:complete?"complete":"pending",count,total:paid.length,issues,requests});
 }catch(e){return json({error:e instanceof SyncError?e.message:"Não foi possível sincronizar o financeiro."},502);}
 finally{if(lock&&accountId)await db.from("mercado_livre_manual_locks").delete().eq("account_id",accountId).eq("run_id",lock);}
}
