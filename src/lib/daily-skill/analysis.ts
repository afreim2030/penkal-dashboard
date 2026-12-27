import type {Metric,Priority,WindowResult,WindowKey} from "./types";
export const blankMetric=():Metric=>({revenue:null,orders:null,units:null,ticket:null,cancelled:null,cancelledRevenue:null,visits:null,conversion:null,investment:null,tacos:null,profit:null,margin:null,roas:null,acos:null,adsRevenue:null,impressions:null,clicks:null,cpc:null,ctr:null,direct:null,indirect:null});
export const shift=(d:string,n:number)=>{const t=new Date(d+"T12:00:00Z");t.setUTCDate(t.getUTCDate()+n);return t.toISOString().slice(0,10);};
export const daysBetween=(a:string,b:string)=>Math.round((Date.parse(b+"T12:00:00Z")-Date.parse(a+"T12:00:00Z"))/86400000)+1;
export const yesterday=()=>shift(new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()),-1);
export const keys:WindowKey[]=["yesterday","7d","30d","month"];
export function windowFor(key:WindowKey,end:string){
 const start=key==="month"?end.slice(0,8)+"01":shift(end,key==="yesterday"?0:key==="7d"?-6:-29);
 const days=daysBetween(start,end), previousEnd=shift(start,-1),previousStart=shift(previousEnd,1-days);
 return {key,label:{yesterday:"Ontem","7d":"Últimos 7 dias","30d":"Últimos 30 dias",month:"Mês atual"}[key],start,end,previousStart,previousEnd,days};
}
export const change=(curr:number|null,prev:number|null)=>curr===null||prev===null||prev===0?null:(curr-prev)/Math.abs(prev);
export const fmtPct=(n:number)=>new Intl.NumberFormat("pt-BR",{style:"percent",maximumFractionDigits:1}).format(n);
export const fmtMoney=(n:number)=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(n);
export function overviewPriorities(w:WindowResult):Priority[]{
 const items:Priority[]=[];const a=w.current,b=w.previous;
 const rev=change(a.revenue,b.revenue),vis=change(a.visits,b.visits),conv=change(a.conversion,b.conversion),profit=change(a.profit,b.profit),ads=change(a.investment,b.investment);
 const add=(id:string,level:Priority["level"],title:string,detail:string,action:string,score:number,href="/dashboard/default")=>items.push({id,level,category:"Visão geral",title,detail,action,score,href});
 if(rev!==null&&rev<=-.1)add("overview-revenue",rev<=-.25?"critical":"warning","Queda de faturamento",fmtPct(rev)+" vs. período anterior","Investigar os anúncios de maior peso no faturamento.",rev<=-.25?90:70);
 if(vis!==null&&vis<=-.1&&conv!==null&&Math.abs(conv)<.1)add("overview-traffic","warning","Perda de tráfego","Visitas "+fmtPct(vis)+"; conversão "+fmtPct(conv)+".","Conferir tráfego e exposição dos anúncios.",65,"/dashboard/performance");
 if(conv!==null&&conv<=-.1&&vis!==null&&vis>=-.1)add("overview-conversion","warning","Conversão em queda","Conversão "+fmtPct(conv)+"; visitas "+fmtPct(vis)+".","Revisar oferta, preço e disponibilidade.",70,"/dashboard/performance");
 if(profit!==null&&profit<-.1&&rev!==null&&rev>0)add("overview-profit","critical","Faturamento cresce, lucro cai","Faturamento "+fmtPct(rev)+"; lucro "+fmtPct(profit)+".","Conferir despesas e resultado por SKU.",95,"/dashboard/lucro");
 if(ads!==null&&rev!==null&&ads>rev+.1&&ads>0)add("overview-ads","warning","Publicidade cresce mais que faturamento","Ads "+fmtPct(ads)+"; faturamento "+fmtPct(rev)+".","Verificar TACOS e rentabilidade por SKU.",75,"/dashboard/publicidade");
 if(rev!==null&&rev>=.1&&profit!==null&&profit>=.1)add("overview-growth","opportunity","Crescimento com rentabilidade","Faturamento "+fmtPct(rev)+"; lucro "+fmtPct(profit)+".","Identificar produtos que sustentam o resultado.",55);
 return items;
}
