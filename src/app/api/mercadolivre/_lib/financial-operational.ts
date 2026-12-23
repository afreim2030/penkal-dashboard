// Operational finance: sanitize only identifiers and financial fields.
// All amounts returned by diagnostics are cents; null means not confirmed.
import {object,identifier} from "./financial-diagnostic";
type Row=Record<string,unknown>;
function amount(v:unknown):number|null {
 if(v===null||v===undefined||v===""||typeof v==="boolean")return null;
 if(typeof v!=="number"&&typeof v!=="string")return null;
 const n=Number(v);return Number.isFinite(n)&&Math.abs(n)<1e10?Math.round(n*100):null;
}
function safeLabel(v:unknown):string|null{return typeof v==="string"&&/^[A-Za-z0-9_-]{1,50}$/.test(v)?v:null;}
function list(v:unknown):unknown[]{return Array.isArray(v)?v:[];}
export type OperationalPayment={id:string;status:string|null;marketplaceFee:number|null;transactionAmount:number|null;refundedAmount:number|null;installments:number|null};
export function orderFinancialFields(raw:unknown){
 const o=object(raw),shipping=object(o.shipping);
 const result:{shipping_id?:string|null;financial_payments?:OperationalPayment[]}={};
 if(Object.hasOwn(shipping,"id")){const id=identifier(shipping.id);if(id||shipping.id===null)result.shipping_id=id;}
 if(Array.isArray(o.payments)){
  const payments:OperationalPayment[]=[];const seen=new Set<string>();let valid=true;
  for(const value of o.payments){
   const p=object(value),id=identifier(p.id);
   if(!id||seen.has(id)){valid=false;break;}seen.add(id);
   payments.push({id,status:safeLabel(p.status),marketplaceFee:amount(p.marketplace_fee),transactionAmount:amount(p.transaction_amount),refundedAmount:amount(p.transaction_amount_refunded),installments:typeof p.installments==="number"&&Number.isSafeInteger(p.installments)?p.installments:null});
  }
  if(valid)result.financial_payments=payments;
 }
 return result;
}
export function sumOrderFees(raw:unknown):number|null {
 const lines=object(raw).order_items;
 if(!Array.isArray(lines)||!lines.length)return null;
 let sum=0;
 for(const value of lines){
  const l=object(value),q=l.quantity,fee=amount(l.sale_fee);
  if(typeof q!=="number"||!Number.isSafeInteger(q)||q<1||fee===null||fee<0)return null;
  sum+=q*fee;
 }
 return sum;
}
export function parseShipmentCosts(raw:unknown,seller:string){
 const o=object(raw),receiver=object(o.receiver);
 if(!Array.isArray(o.senders))throw new Error("Custos de envio sem lista de vendedores.");
 const senders=o.senders.map(object).filter(s=>identifier(s.user_id)===seller);
 if(senders.length!==1)throw new Error("Não foi possível identificar unicamente os custos do vendedor conectado.");
 const sender=senders[0],sellerCost=amount(sender.cost),buyerCost=amount(receiver.cost);
 if(sellerCost===null||sellerCost<0||buyerCost===null||buyerCost<0)throw new Error("Custos do vendedor ou comprador não informados.");
 const discounts=(v:unknown)=>Array.isArray(v)?v.map(value=>{const d=object(value);return {type:safeLabel(d.type),promotedAmount:amount(d.promoted_amount)};}):null;
 return {grossAmount:amount(o.gross_amount),sellerCost,buyerCost,sellerCompensation:amount(sender.compensation),buyerCompensation:amount(receiver.compensation),sellerDiscounts:discounts(sender.discounts),buyerDiscounts:discounts(receiver.discounts)};
}
export function parseOrderDiscounts(raw:unknown){
 const o=object(raw);if(!Array.isArray(o.details))throw new Error("A API não retornou a lista de descontos documentada.");
 const entries=o.details.map(value=>{
  const d=object(value),supplier=object(d.supplier);
  if(!Array.isArray(d.items))throw new Error("Desconto sem itens discriminados.");
  return {type:safeLabel(d.type),fundingMode:safeLabel(supplier.funding_mode),items:list(d.items).map(value=>{const i=object(value),a=object(i.amounts);return {mlb:safeLabel(i.id),quantity:typeof i.quantity==="number"&&Number.isSafeInteger(i.quantity)?i.quantity:null,total:amount(a.total),seller:amount(a.seller)};})};
 });
 return {entries,empty:entries.length===0,notes:["Descontos no preço podem já estar refletidos no unit_price. Não subtrair automaticamente.","Cashback e subsídios não equivalem necessariamente a custo do vendedor."]};
}
