// Shared client helpers: the manual sync API emits only counts and phase
// labels, followed by its original JSON result and HTTP status.
export type SyncProgress={label:string;done?:number;total?:number;requests?:number};
type FinalEvent={type:"result";status:number;data:Record<string,any>};
type ProgressEvent=SyncProgress&{type:"progress"};
export async function readSyncResponse(response:Response,onProgress:(progress:SyncProgress)=>void){
  if(!response.headers.get("content-type")?.includes("application/x-ndjson")){
    return {ok:response.ok,status:response.status,data:await response.json()};
  }
  const reader=response.body?.getReader();
  if(!reader)throw new Error("Resposta de sincronização vazia.");
  const decoder=new TextDecoder();
  let buffer="",result:FinalEvent|undefined;
  const consume=(line:string)=>{
    if(!line.trim())return;
    const event=JSON.parse(line) as ProgressEvent|FinalEvent;
    if(event.type==="progress"&&!result)onProgress(event);
    if(event.type==="result")result=event;
  };
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      buffer+=decoder.decode(value,{stream:true});
      const lines=buffer.split("\n");
      buffer=lines.pop()??"";
      for(const line of lines)consume(line);
    }
    buffer+=decoder.decode();
    consume(buffer);
  }finally{reader.releaseLock();}
  if(!result)throw new Error("Não foi possível confirmar o resultado da sincronização.");
  return {ok:result.status>=200&&result.status<300,status:result.status,data:result.data};
}
