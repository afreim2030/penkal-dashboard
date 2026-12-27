import { createClient } from "@/lib/supabase/server";
import type { SkillSnapshot } from "@/lib/daily-skill/types";
import { DailySkill } from "./_components/daily-skill";

export default async function Page(){
 const supabase=await createClient();
 const {data:accountId,error}=await supabase.rpc("get_active_marketplace_account_id");
 if(error||!accountId)return <p role="alert">Não foi possível identificar a conta ativa.</p>;
 const {data:account,error:accountError}=await supabase.from("marketplace_accounts").select("name").eq("id",accountId).single();
 if(accountError||!account)return <p role="alert">Não foi possível identificar a conta ativa.</p>;
 const {data:stored,error:storageError}=await supabase.from("daily_skill_snapshots").select("report_id,saved_at,report,action_states").eq("account_id",accountId).maybeSingle();
 const initial=stored&&stored.report?.accountId===String(accountId)?{reportId:stored.report_id,savedAt:stored.saved_at,report:stored.report,states:stored.action_states} as SkillSnapshot:null;
 return <DailySkill key={String(accountId)} accountId={String(accountId)} accountName={account.name} initial={initial} storageError={!!storageError}/>;
}
