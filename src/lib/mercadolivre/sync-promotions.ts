export type PromotionProgress={done:number;total:number;requests:number;unknown:number;complete:boolean};
export async function syncPromotions(slot:"penkal"|"saopaulo",onProgress:(p:PromotionProgress)=>void,shouldContinue:()=>boolean,restart=false){
  let last:PromotionProgress|null=null;
  for(let i=0;i<100&&shouldContinue();i++){
    const response=await fetch("/api/mercadolivre/promotions-sync",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({slot,restart:restart&&i===0})});
    const data=await response.json();
    if(typeof data.done==="number"&&typeof data.total==="number")onProgress(data as PromotionProgress);
    if(!response.ok||!data.ok)throw new Error(data.error??"Falha na consulta de promoções.");
    if(data.complete)return data as PromotionProgress;
    if(last&&data.done<=last.done)throw new Error("Consulta sem avanço. Clique em continuar quando disponível.");
    last=data as PromotionProgress;
  }
  throw new Error("Consulta interrompida. Continue depois; os lotes anteriores foram preservados.");
}
