// Monetary values are integer cents. Only sanitized values are persisted.
import {identifier,object} from "./financial-diagnostic";
import {orderFinancialFields,parseOrderDiscounts,parseShipmentCosts,type OperationalPayment} from "./financial-operational";

type Row=Record<string,unknown>;
export type LineResult={orderId:string;index:number;fees:number|null;freight:number|null;coupons:number|null;ready:boolean;fullRefunded?:true};
export type OrderFinance={shipment:string|null;fees:number[]|null;refunded:boolean;ignorePartialRefund?:boolean;fullRefunded?:true;issue:boolean};
export type ShipmentFinance={cost:number;orders:Record<string,{quantity:number;cost:number;items:Record<string,number>}>};
export type Work={orders:Record<string,OrderFinance>;shipments:Record<string,ShipmentFinance|null>;discounts:Record<string,number[]|null>;results:Record<string,LineResult[]>;issues:number};
export function blankWork():Work{return {orders:{},shipments:{},discounts:{},results:{},issues:0};}
export function cents(x:unknown):number|null{
 if(typeof x!=="number"||!Number.isFinite(x)||x<0||x>1e8)return null;
 return Math.round(x*100);
}
export function orderId(o:unknown){const id=identifier(object(o).id);if(!id||!/^\d{1,20}$/.test(id))throw new Error("Identificação de pedido inválida.");return id;}
function lines(o:unknown):Row[]{const data=object(o).order_items;if(!Array.isArray(data)||!data.length)throw new Error("Pedido sem itens.");return data.map(object);}
function quantity(v:unknown):number{if(typeof v!=="number"||!Number.isSafeInteger(v)||v<1||v>1e6)throw new Error("Quantidade inválida.");return v;}
function mlb(v:unknown):string{const id=typeof v==="string"?v:null;if(!id||!/^MLB\d+$/.test(id))throw new Error("MLB inválido.");return id;}
function lineKey(l:Row){return mlb(object(l.item).id)+":"+String(object(l.item).variation_id??"")+":"+quantity(l.quantity)+":"+String(l.unit_price);}
export function allocate(total:number,weights:number[]):number[]{
 if(!Number.isSafeInteger(total)||total<0||!weights.length||weights.some(w=>!Number.isSafeInteger(w)||w<0))throw new Error("Rateio inválido.");
 const sum=weights.reduce((a,b)=>a+b,0);
 const use=sum?weights:weights.map(()=>1),denominator=sum||weights.length;
 const exact=use.map(w=>total*w/denominator),result=exact.map(Math.floor);
 const order=exact.map((v,i)=>({i,remainder:v-result[i]})).sort((a,b)=>b.remainder-a.remainder||a.i-b.i);
 for(let left=total-result.reduce((a,b)=>a+b,0),i=0;left>0;left--,i++)result[order[i].i]++;
 return result;
}
export function orderFinance(saved:unknown,fresh?:unknown):OrderFinance{
 const o=object(saved),source=fresh===undefined?o:object(fresh),savedLines=lines(o),sourceLines=lines(source);
 const byKey=new Map<string,Row[]>();
 for(const l of sourceLines){const k=lineKey(l);byKey.set(k,[...(byKey.get(k)??[]),l]);}
 const matched=savedLines.map(l=>byKey.get(lineKey(l))?.shift());
 const eligible=(v:unknown)=>v==="paid"||v==="partially_refunded";
 const issue=!eligible(o.status)||!eligible(source.status)||source.currency_id!=="BRL"||sourceLines.length!==savedLines.length||matched.some(l=>!l);
 const values=fresh===undefined?source:orderFinancialFields(source);
 const ship=identifier(values.shipping_id);
 const shipment=ship&&/^\d{1,20}$/.test(ship)?ship:null;
 const payments=Array.isArray(values.financial_payments)?values.financial_payments as OperationalPayment[]:null;
 // Confirm a total refund only with a cancelled fresh order, matching original lines and fully refunded payment(s). Never infer it from an ambiguous, partial or charged-back payment.
 const fullyRefunded=eligible(o.status)&&source.status==="cancelled"&&source.currency_id==="BRL"&&sourceLines.length===savedLines.length&&matched.every(Boolean)&&!!payments?.length&&payments.every(p=>p.status==="refunded"&&typeof p.transactionAmount==="number"&&Number.isSafeInteger(p.transactionAmount)&&p.transactionAmount>0&&p.refundedAmount===p.transactionAmount);
 const refunded=!!payments?.some(p=>(p.refundedAmount??0)>0||p.status==="refunded"||p.status==="charged_back"||p.status==="partially_refunded");
 // Ignore the partial refund amount only for explicitly partial orders. Full refunds and chargebacks remain blocked.
 const ignorePartialRefund=(o.status==="partially_refunded"||source.status==="partially_refunded")&&eligible(o.status)&&eligible(source.status)&&!payments?.some(p=>p.status==="refunded"||p.status==="charged_back");
 const fees=matched.map((l,i)=>{const v=cents(l?.sale_fee);return v===null?null:v*quantity(savedLines[i].quantity);});
 const finalFees:number[]|null=fees.every((v):v is number=>v!==null)?fees:null;
 // Use the documented per-unit fee; a pack may share payment identifiers.
 if(fullyRefunded)return {shipment,fees:null,refunded:true,fullRefunded:true,issue:false};
 return {shipment,fees:issue?null:finalFees,refunded,ignorePartialRefund,issue};
}
export function needsFresh(o:unknown){const r=object(o);return !Object.hasOwn(r,"shipping_id")||!Array.isArray(r.financial_payments)||!r.financial_payments.length||lines(o).some(l=>cents(l.sale_fee)===null);}
export function shipmentFinance(rawCosts:unknown,rawItems:unknown,seller:string):ShipmentFinance{
 const costs=parseShipmentCosts(rawCosts,seller);
 if(!Array.isArray(rawItems)||!rawItems.length)throw new Error("Envio sem discriminação de itens.");
 const orders:ShipmentFinance["orders"]={};
 for(const value of rawItems){
  const item=object(value),id=identifier(item.order_id),sender=identifier(item.sender_id);
  if(!id||!/^\d{1,20}$/.test(id))throw new Error("Envio sem vínculo confirmado.");
  if(sender&&sender!==seller)continue;
  const code=mlb(item.item_id),q=quantity(item.quantity);
  const entry=orders[id]??(orders[id]={quantity:0,cost:0,items:{}});
  entry.quantity+=q;entry.items[code]=(entry.items[code]??0)+q;
 }
 const ids=Object.keys(orders).sort();
 if(!ids.length)throw new Error("Envio sem pedidos do vendedor.");
 const amounts=allocate(costs.sellerCost,ids.map(id=>orders[id].quantity));
 ids.forEach((id,i)=>{orders[id].cost=amounts[i];});
 return {cost:costs.sellerCost,orders};
}
export function freightFor(o:unknown,shipment:ShipmentFinance|null):number[]|null{
 const order=shipment?.orders[orderId(o)],items=lines(o);
 if(!order)return null;
 const expected:Record<string,number>={};
 for(const line of items){const code=mlb(object(line.item).id);expected[code]=(expected[code]??0)+quantity(line.quantity);}
 if(Object.keys(expected).length!==Object.keys(order.items).length||Object.entries(expected).some(([id,q])=>order.items[id]!==q)){
  // For a partial refund, the shipment can contain fewer units than the
  // original sale. Only accept a single original line, the same product,
  // one order in the shipment, and the entire verified seller freight.
  const [code]=Object.keys(expected);
  const shipped=order.items[code];
  if(object(o).status==="partially_refunded"&&items.length===1&&Object.keys(expected).length===1&&
    Object.keys(order.items).length===1&&Object.keys(shipment!.orders).length===1&&
    Number.isSafeInteger(shipped)&&shipped>0&&shipped<expected[code]&&order.quantity===shipped&&
    Number.isSafeInteger(order.cost)&&order.cost>=0&&order.cost===shipment!.cost)return [order.cost];
  return null;
 }
 return allocate(order.cost,items.map(l=>quantity(l.quantity)));
}
export function couponsFor(o:unknown,raw:unknown):number[]|null{
 const d=parseOrderDiscounts(raw),items=lines(o),result=items.map(()=>0);
 for(const entry of d.entries){
  if(entry.type==="discount")continue; // unit_price already reflects price promotions.
  if(entry.type!=="coupon"){
   // Cashback/unknown adjustments are not presumed free for the seller.
   if(entry.items.some(i=>i.seller!==0))return null;
   continue;
  }
  for(const item of entry.items){
   const match=items.map((l,i)=>({l,i})).filter(({l})=>object(l.item).id===item.mlb);
   if(item.seller===null||item.seller<0||!match.length||item.quantity===null||item.quantity<1||item.quantity>match.reduce((n,{l})=>n+quantity(l.quantity),0))return null;
   const split=allocate(item.seller,match.map(({l})=>quantity(l.quantity)));
   match.forEach(({i},j)=>{result[i]+=split[j];});
  }
 }
 return result;
}
export function resultsFor(o:unknown,finance:OrderFinance,freight:number[]|null,coupons:number[]|null):LineResult[]{
 if(finance.fullRefunded===true&&!finance.issue)return lines(o).map((_,i)=>({orderId:orderId(o),index:i,fees:null,freight:null,coupons:null,ready:true,fullRefunded:true}));
 return lines(o).map((_,i)=>{const fees=finance.fees?.[i]??null,shipping=freight?.[i]??null,coupon=coupons?.[i]??null;
 return {orderId:orderId(o),index:i,fees,freight:shipping,coupons:coupon,ready:!finance.issue&&(!finance.refunded||finance.ignorePartialRefund===true)&&fees!==null&&shipping!==null&&coupon!==null};});
}
