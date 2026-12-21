import {SyncError,type ManualReader} from "./manual-reader";
import {nextDay} from "./performance-reader";

type Sample={mlb:string;sku:string|null;visits:number};
type Result={visits:number|null;from:string|null;to:string|null;error:string|null};
type R=Record<string,unknown>;
function record(v:unknown):R{
 if(!v||typeof v!=="object"||Array.isArray(v))throw new SyncError("Resposta de visitas inválida.");
 return v as R;
}
function date(v:unknown){
 if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(v)||!Number.isFinite(Date.parse(v)))throw new SyncError("Data retornada inválida.");
 return v;
}
function total(v:unknown){
 if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0)throw new SyncError("Total de visitas inválido.");
 return v;
}
export function parseDiagnostic(raw:unknown,mlb:string,day:string,window:boolean):Result{
 const r=record(Array.isArray(raw)&&raw.length===1?raw[0]:raw);
 if(r.item_id!==mlb||r.error!=null)throw new SyncError("Anúncio divergente ou erro na resposta.");
 const from=date(r.date_from),to=date(r.date_to),visits=total(r.total_visits);
 if(window){
  if(r.last!==1||r.unit!=="day"||from.slice(0,10)!==day||to.slice(0,10)!==nextDay(day)||!Array.isArray(r.results)||r.results.length!==1)throw new SyncError("Janela não confirmou exatamente um dia: "+from+" a "+to+".");
  const row=record(r.results[0]);
  if(date(row.date).slice(0,10)!==day||total(row.total)!==visits)throw new SyncError("Detalhamento diário divergente do total.");
 }
 return {visits,from,to,error:null};
}
export async function diagnoseVisits(reader:ManualReader,samples:Sample[],day:string){
 if(!samples.length||samples.length>10||new Set(samples.map(s=>s.mlb)).size!==samples.length)throw new SyncError("Amostra inválida.");
 const rows=[];
 for(const s of samples){
  if(!/^MLB\d+$/.test(s.mlb)||!Number.isSafeInteger(s.visits)||s.visits<0)throw new SyncError("Anúncio salvo inválido.");
  const check=async(window:boolean):Promise<Result>=>{
   try{
    const raw=window?await reader.performanceGet("/items/"+s.mlb+"/visits/time_window",{last:"1",unit:"day",ending:nextDay(day)})
     :await reader.performanceGet("/items/visits",{ids:s.mlb,date_from:day+"T00:00:00.000-03:00",date_to:day+"T23:59:59.999-03:00"});
    try{return parseDiagnostic(raw,s.mlb,day,window);}
    catch(e){if(e instanceof SyncError)return {visits:null,from:null,to:null,error:e.message};throw e;}
   }catch(e){
    if(e instanceof SyncError&&/^Mercado Livre retornou HTTP (400|404|410|422)\./.test(e.message))return {visits:null,from:null,to:null,error:e.message};
    throw e;
   }
  };
  rows.push({mlb:s.mlb,sku:s.sku,saved:s.visits,window:await check(true),local:await check(false)});
 }
 return rows;
}
