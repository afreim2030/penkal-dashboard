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
export function parseDiagnostic(raw:unknown,mlb:string,day:string):Result{
 const r=record(Array.isArray(raw)&&raw.length===1?raw[0]:raw);
 if(r.item_id!==mlb||r.error!=null)throw new SyncError("Anúncio divergente ou erro na resposta.");
 const from=date(r.date_from),to=date(r.date_to),visits=total(r.total_visits);
 // This is a diagnostic, not a trusted production metric. Preserve the
 // returned end date for comparison; APIs may normalize an inclusive end.
 if(from.slice(0,10)!==day||![day,nextDay(day)].includes(to.slice(0,10)))throw new SyncError("Período retornado divergente: "+from+" a "+to+".");
 return {visits,from,to,error:null};
}
export async function diagnoseVisits(reader:ManualReader,samples:Sample[],day:string){
 if(!samples.length||samples.length>10||new Set(samples.map(s=>s.mlb)).size!==samples.length)throw new SyncError("Amostra inválida.");
 const rows=[];
 for(const s of samples){
  if(!/^MLB\d+$/.test(s.mlb)||!Number.isSafeInteger(s.visits)||s.visits<0)throw new SyncError("Anúncio salvo inválido.");
  const check=async():Promise<Result>=>{
   try{
    const raw=await reader.performanceGet("/items/visits",{ids:s.mlb,date_from:day,date_to:day});
    try{return parseDiagnostic(raw,s.mlb,day);}
    catch(e){if(e instanceof SyncError)return {visits:null,from:null,to:null,error:e.message};throw e;}
   }catch(e){
    if(e instanceof SyncError&&/^Mercado Livre retornou HTTP (400|404|410|422)\./.test(e.message))return {visits:null,from:null,to:null,error:e.message};
    throw e;
   }
  };
  rows.push({mlb:s.mlb,sku:s.sku,saved:s.visits,inclusive:await check()});
 }
 return rows;
}
