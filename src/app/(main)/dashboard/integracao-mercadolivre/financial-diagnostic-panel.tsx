"use client";
import {useRef,useState} from "react";
type Props={slot:"penkal"|"saopaulo";connected:boolean;disabled:boolean;onBusy:(busy:boolean)=>void};
type Group={id:string;skus:string[];orders:number;received:number;apiFee:number|null;originalFee:number|null;sheetFee:number|null;difference:number|null;orderIds:string[];sheetFreight:number|null;sheetFreightGross:number;sheetFreightRevenue:number;sheetFreightOther:number;sheetRows:number;sheetFreightRows:number;apiFreightGross:number|null;apiFreightBonus:number|null;apiFreight:number|null;freightDifference:number|null;freightAmbiguous:boolean;freightCharges:{id:string;subtype:string;type:string;amount:number;debited:string}[]};
type Result={day:string;requests:number;sampleCount?:number;pages?:number;periodRows?:number;periodTotal?:number|null;batches:string[];report:{orders:number;returned:number;missing:string[];issues:string[];feeCoverage:{net:number;gross:number;rebate:number};api:{fee:number|null;feeGross:number|null;rebates:number|null;freight:number|null};sheet:Record<string,number|null>|null;sheetRows:number;selectedSheetRows:number;unmatchedSheet:number;unmatchedGroups:number;uniqueCharges:number;chargeTypes:Record<string,{count:number;amount:number}>;groups:Group[];freightComparison:{pageComplete:boolean;sampleGroups:number;comparableGroups:number;divergentGroups:number;apiTotal:number|null;sheetTotal:number|null;unallocated:unknown[]}}};
type OperationalResult={day:string;orderId:string;groupId:string;groupOrders:number;skus:string[];action:string;source:string;requests:number;order:{shipmentId:string|null;status:string|null;fee:number|null;payments:{id:string;status:string|null;marketplaceFee:number|null;transactionAmount:number|null;refundedAmount:number|null;installments:number|null}[]|null};freight:{grossAmount:number|null;sellerCost:number;buyerCost:number;sellerCompensation:number|null;buyerCompensation:number|null}|null;discounts:{entries:{type:string|null;fundingMode:string|null;items:{mlb:string|null;quantity:number|null;total:number|null;seller:number|null}[]}[];empty:boolean;notes:string[]}|null;sheet:{fee:number|null;freightGross:number|null;buyerFreight:number|null;freightBasic:number|null;otherFreight:number|null};comparison:{feeDifference:number|null;shipmentScope:boolean;freightDifference:number|null;buyerDifference:number|null};financialValidated:false};
function yesterday(){return new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(Date.now()-86400000));}
function money(n:number|null|undefined){return n==null?"—":(n/100).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});}
export default function FinancialDiagnosticPanel({slot,connected,disabled,onBusy}:Props){
 const [day,setDay]=useState(yesterday),[result,setResult]=useState<Result|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const [continuation,setContinuation]=useState<string|null>(null);
 const [orderId,setOrderId]=useState(""),[operational,setOperational]=useState<OperationalResult|null>(null),[opToken,setOpToken]=useState<string|null>(null);
 const running=useRef(false);
 async function run(continuing=false){
  if((continuing&&!continuation)||running.current||disabled||!connected||!day||day>yesterday())return;
  const retryAt=Number(localStorage.getItem("penkal-financial-retry-at")??0);
  if(retryAt>Date.now()){setError("Consulta pausada por segurança após HTTP 429. Aguarde até "+new Date(retryAt).toLocaleString("pt-BR")+" antes de uma nova tentativa.");return;}
  running.current=true;setBusy(true);onBusy(true);if(!continuing){setResult(null);setContinuation(null);}setError("");
  try{const response=await fetch("/api/mercadolivre/financial-diagnostic",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({slot,day,continuation:continuing?continuation:undefined})});const data=await response.json();if(!response.ok||!data.ok)throw new Error(data.error??"Falha no diagnóstico.");const {continuation:next,...diagnostic}=data;setContinuation(typeof next==="string"?next:null);setResult(diagnostic as Result);}
  catch(e){const message=e instanceof Error?e.message:"Falha no diagnóstico.";if(message.includes("(429)")){const minutes=Number(message.match(/pelo menos (\d+) minuto/)?.[1]??0);localStorage.setItem("penkal-financial-retry-at",String(Date.now()+Math.max(60,minutes)*60000));}setError(message);}
  finally{running.current=false;setBusy(false);onBusy(false);}
 }
 async function runOperational(action:"order"|"freight"|"discounts"){
  if(running.current||disabled||!connected||!day||day>yesterday()||!/^\d{1,20}$/.test(orderId)||(action!=="order"&&!opToken))return;
  const retryAt=Number(localStorage.getItem("penkal-financial-retry-at")??0);
  if(retryAt>Date.now()){setError("Consulta pausada por segurança após HTTP 429. Aguarde até "+new Date(retryAt).toLocaleString("pt-BR")+" antes de uma nova tentativa.");return;}
  running.current=true;setBusy(true);onBusy(true);setError("");
  if(action==="order"){setOperational(null);setOpToken(null);}
  try{
   const response=await fetch("/api/mercadolivre/financial-diagnostic",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({slot,day,mode:"operational",action,orderId,continuation:action==="order"?undefined:opToken})});
   const data=await response.json();if(!response.ok||!data.ok)throw new Error(data.error??"Falha no diagnóstico operacional.");
   const {continuation:next,...diagnostic}=data;setOpToken(typeof next==="string"?next:null);
   setOperational(old=>({...diagnostic,freight:action==="discounts"?old?.freight??null:diagnostic.freight,discounts:action==="freight"?old?.discounts??null:diagnostic.discounts,comparison:action==="discounts"&&old?{...diagnostic.comparison,freightDifference:old.comparison.freightDifference,buyerDifference:old.comparison.buyerDifference}:diagnostic.comparison}) as OperationalResult);
  }catch(e){const message=e instanceof Error?e.message:"Falha no diagnóstico.";if(message.includes("(429)")){const minutes=Number(message.match(/pelo menos (\d+) minuto/)?.[1]??0);localStorage.setItem("penkal-financial-retry-at",String(Date.now()+Math.max(60,minutes)*60000));}setError(message);}
  finally{running.current=false;setBusy(false);onBusy(false);}
 }
 const r=result?.report;
 const freightGroups=r?.groups.filter(g=>g.received>0&&((g.freightDifference??0)!==0||g.apiFreight!==null||(g.sheetFreight??0)!==0)).sort((a,b)=>Math.abs(b.freightDifference??0)-Math.abs(a.freightDifference??0))??[];
 const metrics=r?[
  ["Tarifa líquida de venda",r.api.fee,r.sheet?.fee],
  ["Frete API após bonificação conhecida / líquido da planilha (não comparáveis)",r.api.freight,r.sheet?.freight],
  ["Taxas de parcelamento",null,r.sheet?.installments],
  ["Descontos e bonificações",null,r.sheet?.adjustments],
  ["Cancelamentos e estornos",null,r.sheet?.refunds],
  ["Valor líquido recebido",null,r.sheet?.net],
 ] as const:[];
 return <div className="space-y-3 border-t p-5">
  <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-medium">Diagnóstico de informações financeiras</p><p className="text-xs text-muted-foreground">Amostra de faturamento apenas para conciliação fiscal. Não altera relatórios ou lucro.</p></div><button className="rounded-md border px-3 py-2 text-sm disabled:opacity-50" disabled={busy||disabled||!connected||!day||day>yesterday()} onClick={()=>void run(false)}>{busy?"Consultando…":"Testar amostra reduzida"}</button>{continuation&&<button className="rounded-md border px-3 py-2 text-sm disabled:opacity-50" disabled={busy||disabled||!connected} onClick={()=>void run(true)}>Consultar próxima página</button>}</div>
  <label className="grid max-w-48 gap-1 text-xs">Dia encerrado<input type="date" className="rounded-md border bg-background p-2 text-sm" value={day} max={yesterday()} disabled={busy||disabled} onChange={e=>{setDay(e.target.value);setResult(null);setContinuation(null);setOperational(null);setOpToken(null);setError("");}}/></label>
  <section className="space-y-3 border-y py-3">
   <p className="font-medium text-sm">Conferência operacional por pedido</p>
   <p className="text-xs text-muted-foreground">Consulta os dados do pedido, o custo real do envio e os descontos separadamente. Um recurso por clique; nenhum valor é gravado nos relatórios.</p>
   <div className="flex flex-wrap items-end gap-2">
    <label className="grid gap-1 text-xs">Número da venda<input type="text" inputMode="numeric" maxLength={20} placeholder="Número do pedido" value={orderId} disabled={busy||disabled} onChange={e=>{setOrderId(e.target.value.trim());setOperational(null);setOpToken(null);setError("");}} className="rounded-md border bg-background p-2 text-sm"/></label>
    <button className="rounded-md border px-3 py-2 text-sm disabled:opacity-50" disabled={busy||disabled||!connected||!/^\d{1,20}$/.test(orderId)} onClick={()=>void runOperational("order")}>Consultar pedido</button>
    <button className="rounded-md border px-3 py-2 text-sm disabled:opacity-50" disabled={busy||disabled||!connected||!opToken||!operational?.order.shipmentId||operational.freight!==null} onClick={()=>void runOperational("freight")}>Consultar frete real</button>
    <button className="rounded-md border px-3 py-2 text-sm disabled:opacity-50" disabled={busy||disabled||!connected||!opToken||!operational||operational.discounts!==null} onClick={()=>void runOperational("discounts")}>Consultar descontos</button>
   </div>
   {operational&&<div className="space-y-2 text-xs">
    <p>Pedido {operational.orderId} · pacote {operational.groupId} ({operational.groupOrders} pedido(s)) · {operational.skus.join(", ")}</p>
    <p>Envio: {operational.order.shipmentId??"não confirmado"} · status: {operational.order.status??"não informado"}</p>
    <div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="border-b text-left"><th className="p-2">Indicador</th><th>API</th><th>Planilha</th><th>Diferença</th></tr></thead><tbody>
     <tr className="border-b"><td className="p-2">Tarifa por pedido (sem ajustes posteriores)</td><td>{money(operational.order.fee)}</td><td>{money(operational.sheet.fee)}</td><td>{money(operational.comparison.feeDifference)}</td></tr>
     <tr className="border-b"><td className="p-2">Custo de envio do vendedor / frete líquido básico</td><td>{money(operational.freight?.sellerCost)}</td><td>{money(operational.sheet.freightBasic)}</td><td>{money(operational.comparison.freightDifference)}</td></tr>
     <tr className="border-b"><td className="p-2">Frete pago pelo comprador</td><td>{money(operational.freight?.buyerCost)}</td><td>{money(operational.sheet.buyerFreight)}</td><td>{money(operational.comparison.buyerDifference)}</td></tr>
    </tbody></table></div>
    <p className="text-muted-foreground">Frete bruto registrado na planilha: {money(operational.sheet.freightGross)} · outros custos de envio: {money(operational.sheet.otherFreight)}. O custo logístico sem descontos da API ({money(operational.freight?.grossAmount)}) não é necessariamente o frete bruto faturado.</p>
    {operational.freight&&!operational.comparison.shipmentScope&&<p className="text-amber-700">Não foi possível vincular todo o pacote a um único envio. Diferenças suprimidas.</p>}
    {operational.discounts&&<p>Descontos: {operational.discounts.empty?"nenhum desconto retornado":operational.discounts.entries.length+" grupo(s) retornado(s)"}. Não serão subtraídos automaticamente.</p>}
    <details><summary className="cursor-pointer font-medium">JSON do diagnóstico operacional</summary><textarea readOnly className="mt-2 h-44 w-full rounded-md border bg-background p-2 font-mono text-xs" value={JSON.stringify(operational,null,2)}/><button className="mt-2 rounded-md border px-3 py-2" onClick={()=>void navigator.clipboard.writeText(JSON.stringify(operational,null,2))}>Copiar diagnóstico operacional</button></details>
   </div>}
  </section>
  {busy&&<p className="text-xs text-muted-foreground">Consultando apenas neste clique. Aguarde a conclusão.</p>}
  {error&&<p role="alert" className="text-xs text-destructive">{error}</p>}
  {r&&result&&<div className="space-y-3">
   <p className="text-sm font-medium text-amber-700">Diagnóstico de amostra — valores parciais; não comparar com o total da planilha nem usar para lucro.</p>
   <p className="text-xs text-muted-foreground">Amostra: {result.sampleCount??0} pedidos de {r.orders} · {result.periodRows??0}/{result.periodTotal??"?"} detalhes recebidos · {result.pages??1} página(s). {r.returned} pedidos retornados · {r.feeCoverage.net} com tarifa líquida · {r.uniqueCharges} cobranças únicas · {result.requests} consultas · {r.missing.length} pedidos ausentes · {r.issues.length+result.batches.length} pendências.</p>
   <p className="text-xs text-muted-foreground">{r.sheet?r.sheetRows+" linhas da planilha, "+r.selectedSheetRows+" após excluir filhos com resumo de pacote; "+r.unmatchedSheet+" linhas e "+r.unmatchedGroups+" grupos sem correspondência.":"Não há planilha financeira de cobertura completa para a data."}</p>
   {result.batches.length>0&&<ul className="list-disc pl-5 text-xs text-amber-700">{result.batches.map((issue,i)=><li key={i}>{issue}</li>)}</ul>}
   <p className="text-xs text-muted-foreground">Tarifas e fretes são valores candidatos; a API pode retornar cobranças posteriores à venda. Ausências nunca equivalem a zero.</p>
   <div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="border-b text-left"><th className="p-2">Indicador</th><th>API</th><th>Planilha</th><th>Diferença</th></tr></thead><tbody>{metrics.map(([label,a,s])=><tr key={label} className="border-b"><td className="p-2">{label}</td><td>{money(a)}</td><td>{money(s)}</td><td>{a==null||s==null?"—":result.sampleCount!==undefined?"—":money(a-s)}</td></tr>)}</tbody></table></div>
   <section className="space-y-2 pt-2">
    <p className="font-medium text-sm">Conferência de frete por venda e pacote</p>
    <p className="text-xs text-muted-foreground">Somente grupos da amostra. A comparação usa o frete bruto faturado (BILL), antes da receita do comprador. O valor é candidato, não inclui todas as possíveis notas de crédito; ausência de código não significa frete zero. Nenhuma cobrança de um pacote é multiplicada pelos seus itens.</p>
    {!r.freightComparison.pageComplete&&<p className="text-xs text-amber-700">Paginação incompleta ou com pendências: diferenças suprimidas.</p>}
    <p className="text-xs text-muted-foreground">{r.freightComparison.divergentGroups} divergências em {r.freightComparison.comparableGroups} grupos comparáveis de {r.freightComparison.sampleGroups} consultados · {r.freightComparison.unallocated.length} cobranças não atribuídas com segurança.</p>
    <p className="text-xs">Total bruto apenas dos grupos comparáveis: API {money(r.freightComparison.apiTotal)} · planilha {money(r.freightComparison.sheetTotal)}.</p>
    <div className="max-h-96 overflow-auto"><table className="w-full text-xs"><thead><tr className="border-b text-left"><th className="p-2">Pedido / pacote · SKU</th><th>API bruto</th><th>Bonificação API</th><th>Frete bruto planilha</th><th>Frete recebido</th><th>Outros fretes</th><th>Frete líquido planilha</th><th>Diferença bruta</th></tr></thead><tbody>{freightGroups.map(g=><tr key={g.id} className={"border-b "+((g.freightDifference??0)!==0?"text-amber-700":"")}><td className="p-2"><div>{g.id} · {g.skus.join(", ")||"Sem SKU"}</div><div className="text-muted-foreground">Venda(s): {g.orderIds.join(", ")} · {g.received}/{g.orders}</div><div className="text-muted-foreground">{g.freightCharges.map(c=>c.subtype+" "+money(c.amount)+" ("+c.debited+")").join(" · ")||"Nenhum código de frete identificado"}{g.freightAmbiguous?" · vínculo ambíguo":""}</div></td><td>{money(g.apiFreightGross)}</td><td>{money(g.apiFreightBonus)}</td><td>{g.sheetFreightRows?money(g.sheetFreightGross):"—"}</td><td>{g.sheetFreightRows?money(g.sheetFreightRevenue):"—"}</td><td>{g.sheetFreightRows?money(g.sheetFreightOther):"—"}</td><td>{money(g.sheetFreight)}</td><td>{money(g.freightDifference)}</td></tr>)}</tbody></table></div>
    {!freightGroups.length&&<p className="text-xs text-muted-foreground">Nenhum grupo com informação de frete para conferir.</p>}
   </section>
   <details><summary className="cursor-pointer text-xs font-medium">Cobranças e bonificações por código</summary><div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr><th className="text-left">Código / tipo / descontado da operação</th><th>Registros</th><th>Valor informado</th></tr></thead><tbody>{Object.entries(r.chargeTypes).map(([key,v])=><tr key={key} className="border-b"><td className="p-2">{key}</td><td>{v.count}</td><td>{money(v.amount)}</td></tr>)}</tbody></table></div></details>
   <details><summary className="cursor-pointer text-xs font-medium">Comparação por pacote ou pedido e SKU</summary><div className="max-h-80 overflow-auto"><table className="w-full text-xs"><thead><tr className="border-b"><th className="text-left">Pedido/pacote · SKU / MLB</th><th>Tarifa API</th><th>Planilha</th><th>Diferença</th></tr></thead><tbody>{r.groups.map(g=><tr key={g.id} className="border-b"><td className="p-2">{g.id} · {g.skus.join(", ")||"Sem SKU"} ({g.received}/{g.orders})</td><td>{money(g.apiFee)}</td><td>{money(g.sheetFee)}</td><td>{money(result.sampleCount!==undefined?null:g.difference)}</td></tr>)}</tbody></table></div></details>
   <details><summary className="cursor-pointer text-xs font-medium">Ver JSON completo para conferência</summary><textarea readOnly className="mt-2 h-48 w-full rounded-md border bg-background p-2 font-mono text-xs" value={JSON.stringify(result,null,2)}/><button className="mt-2 rounded-md border px-3 py-2 text-xs" onClick={()=>void navigator.clipboard.writeText(JSON.stringify(result,null,2))}>Copiar diagnóstico</button></details>
  </div>}
 </div>;
}
