import {randomUUID,createHash} from "node:crypto";
import type {NextRequest} from "next/server";
import {createClient} from "@/lib/supabase/server";
import {belongsToSlot,getAdminClient,json,encrypt,decrypt,getOAuthConfig,type AccountSlot} from "../_lib/integration";
import {ManualReader,SyncError,lastClosedDay,type Connection} from "../_lib/manual-reader";
import {object,identifier,parseMonthlyBilling,compareFinancial,accumulateBilling,selectFinancialSample,type BillingProgress} from "../_lib/financial-diagnostic";
import {orderFinancialFields,sumOrderFees,parseShipmentCosts,parseOrderDiscounts,type OperationalPayment} from "../_lib/financial-operational";
export const runtime="nodejs";
export const maxDuration=120;
export const dynamic="force-dynamic";
export async function POST(req:NextRequest){
 if(req.headers.get("origin")!=="https://penkal-dashboard.vercel.app"||!req.headers.get("content-type")?.startsWith("application/json"))return json({error:"Solicitação manual inválida."},403);
 const db=getAdminClient();if(!db)return json({error:"Integração indisponível."},503);
 let accountId:string|null=null,lock:string|null=null;
 try{
  const raw=await req.text();if(raw.length>350000)throw new SyncError("Solicitação inválida.");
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
  if(b.mode==="operational"){
   const action=b.action;
   if(!["order","freight","discounts"].includes(action))throw new SyncError("Ação de diagnóstico inválida.");
   const orderId=identifier(b.orderId);
   if(!orderId||!ids.includes(orderId))throw new SyncError("Informe o número de um pedido salvo nesta conta e data.");
   const saved=object(snapshot.find(v=>identifier(object(v).id)===orderId));
   const groupId=identifier(saved.pack_id)??orderId;
   const group=compareFinancial(snapshot,[],sheet,false).groups.find(g=>g.id===groupId);
   const config=getOAuthConfig();if(!config)throw new SyncError("Configuração financeira indisponível.");
   const purpose="meli-financial-operational:"+accountId+":"+user.id;
   const fingerprint=createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
   type State={day:string;orderId:string;fingerprint:string;expires:number;shipmentId:string|null;payments:OperationalPayment[]|null;fee:number|null;status:string|null};
   let state:State;
   const reader=new ManualReader(conn as Connection);
   let source="vendas salvas";
   if(action==="order"){
    let shippingId=identifier(saved.shipping_id),payments=Array.isArray(saved.financial_payments)?saved.financial_payments as OperationalPayment[]:null,fee=sumOrderFees(saved);
    let status=typeof saved.status==="string"?saved.status:null;
    if(!Object.hasOwn(saved,"shipping_id")||payments===null){
     await reader.authorize();
     const fresh=object(await reader.diagnosticFinancialOrder(orderId));
     if(identifier(fresh.id)!==orderId||identifier(object(fresh.seller).id)!==identifier(conn.seller_id))throw new SyncError("Pedido não corresponde à conta conectada.");
     const fields=orderFinancialFields(fresh);shippingId=fields.shipping_id??null;payments=fields.financial_payments??null;fee=sumOrderFees(fresh);status=typeof fresh.status==="string"?fresh.status:null;source="API de pedidos";
    }
    state={day,orderId,fingerprint,expires:Date.now()+2*3600000,shipmentId:shippingId,payments,fee,status};
   }else{
    try{
     if(typeof b.continuation!=="string"||b.continuation.length>100000)throw new Error();
     state=decrypt(b.continuation,config.encryptionKey,purpose) as State;
     if(state.day!==day||state.orderId!==orderId||state.fingerprint!==fingerprint||state.expires<Date.now())throw new Error();
    }catch{throw new SyncError("Diagnóstico operacional expirado ou inválido. Consulte o pedido novamente.");}
   }
   const expectedFee=group?.orders===1?group.sheetFee:null;
   const expectedGross=group&&group.sheetRows>0&&group.sheetFreightGrossRows===group.sheetRows?group.sheetFreightGross:null;
   const expectedBuyer=expectedGross!==null?group!.sheetFreightRevenue:null;
   const expectedBasic=expectedGross!==null&&expectedBuyer!==null?expectedGross-expectedBuyer:null;
   const shipmentScope=!!state.shipmentId&&!!group&&(group.orders===1||group.orderIds.every(id=>id===orderId||identifier(object(snapshot.find(v=>identifier(object(v).id)===id)).shipping_id)===state.shipmentId))&&!snapshot.some(v=>{const o=object(v),i=identifier(o.id);return identifier(o.shipping_id)===state.shipmentId&&(identifier(o.pack_id)??i)!==groupId;});
   let freight:ReturnType<typeof parseShipmentCosts>|null=null,discounts:ReturnType<typeof parseOrderDiscounts>|null=null;
   try{
    if(action==="freight"){
     if(!state.shipmentId)throw new Error("Pedido sem identificador de envio confirmado. Ausência não significa frete zero.");
     await reader.authorize();freight=parseShipmentCosts(await reader.diagnosticShipmentCosts(state.shipmentId),String(conn.seller_id));
    }else if(action==="discounts"){
     await reader.authorize();discounts=parseOrderDiscounts(await reader.diagnosticOrderDiscounts(orderId));
    }
   }catch(e){throw new SyncError(e instanceof Error?e.message:"Resposta operacional inválida.");}
   return json({ok:true,day,orderId,groupId,groupOrders:group?.orders??0,skus:group?.skus??[],action,source:action==="order"?source:action==="freight"?"Mercado Envios":"Descontos do pedido",requests:reader.calls,order:{shipmentId:state.shipmentId,status:state.status,fee:state.fee,payments:state.payments},freight,discounts,
    sheet:{fee:expectedFee,freightGross:expectedGross,buyerFreight:expectedBuyer,freightBasic:expectedBasic,otherFreight:expectedGross!==null?group!.sheetFreightOther:null},
    comparison:{feeDifference:state.fee!==null&&expectedFee!==null?state.fee-expectedFee:null,shipmentScope,freightDifference:freight&&shipmentScope&&expectedBasic!==null?freight.sellerCost-expectedBasic:null,buyerDifference:freight&&shipmentScope&&expectedBuyer!==null?freight.buyerCost-expectedBuyer:null},
    financialValidated:false,continuation:encrypt(state,config.encryptionKey,purpose)});
  }
  const sample=selectFinancialSample(snapshot);
  const config=getOAuthConfig();if(!config)throw new SyncError("Configuração financeira indisponível.");
  const purpose="meli-financial-diagnostic:"+accountId+":"+user.id;
  const fingerprint=createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
  let previous:BillingProgress|null=null;
  const token=b.continuation;
  if(token!==undefined&&token!==null){
   try{
    if(typeof token!=="string"||token.length>340000)throw new Error();
    const state=decrypt(token,config.encryptionKey,purpose) as {day:string;fingerprint:string;expires:number;progress:BillingProgress;sample:string[]};
    if(JSON.stringify(state.sample)!==JSON.stringify(sample)||state.day!==day||state.fingerprint!==fingerprint||state.expires<Date.now()||!state.progress||(state.progress.detailIds.length>=state.progress.total&&!state.progress.needsEndCheck))throw new Error();
    previous=state.progress;
   }catch{throw new SyncError("Continuação da amostra antiga ou expirada. Inicie o teste da amostra reduzida.");}
  }
  const reader=new ManualReader(conn as Connection);await reader.authorize();
  // One billing request per manual click; no automatic retries.
  const monthlyPayload=await reader.diagnosticFinancialPeriod(day,sample,previous?.cursor??"0");
  let progress:BillingProgress;
  try{progress=accumulateBilling(previous,parseMonthlyBilling(monthlyPayload,sample),reader.calls);}catch(e){throw new SyncError(e instanceof Error?e.message:"Formato do relatório mensal não reconhecido.");}
  const complete=progress.detailIds.length===progress.total&&!progress.needsEndCheck;
  const nextToken=!complete?encrypt({day,fingerprint,expires:Date.now()+2*3600000,progress,sample},config.encryptionKey,purpose):null;
  if(nextToken&&nextToken.length>340000)throw new SyncError("A amostra excedeu o limite seguro de continuação. Nenhum relatório alterado.");
  const batches=["Amostra reduzida de "+sample.length+" pedidos (apenas BILL do mês "+day.slice(0,7)+"). Notas de crédito não solicitadas.",...(!complete?[progress.detailIds.length===progress.total?"Total inicial alcançado, mas a API alterou o contador: confirme o fim da paginação manualmente.":"Paginação parcial: consulte a próxima página manualmente."]:[]),...progress.issues];
  return json({ok:true,day,requests:progress.requests,pages:progress.pages,batches,sampleCount:sample.length,periodRows:progress.detailIds.length,periodTotal:progress.total,pageTotals:progress.pageTotals,continuation:nextToken,report:compareFinancial(snapshot,progress.bills,sheet,complete&&progress.issues.length===0)});

 }catch(e){return json({error:e instanceof SyncError?e.message:"Não foi possível executar o diagnóstico financeiro. Nenhum relatório alterado."},502);}
 finally{if(lock&&accountId)await db.from("mercado_livre_manual_locks").delete().eq("account_id",accountId).eq("run_id",lock);}
}
