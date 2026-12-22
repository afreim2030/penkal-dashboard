import { AlertCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { createClient } from "@/lib/supabase/server";
import type { FullApiOverview } from "@/lib/mercadolivre/full-overview";
import { FullApiPanel } from "../_components/full-api-panel";
import { FullFifoDashboard } from "./_components/full-fifo-dashboard";
import { loadFullFifoAnalysis } from "./_lib/load-full-fifo-analysis";

export default async function FullInventoryPage() {
  const supabase = await createClient();
  const [apiResult, fifoResult] = await Promise.allSettled([
    supabase.rpc("get_full_api_overview"),
    loadFullFifoAnalysis(),
  ]);
  const api = apiResult.status === "fulfilled" && !apiResult.value.error
    ? apiResult.value.data as FullApiOverview | null : null;
  const fifo = fifoResult.status === "fulfilled" ? fifoResult.value : null;
  return (
    <div className="flex flex-col gap-5">
      {api ? <FullApiPanel data={api} /> : (
        <Alert><AlertCircle /><AlertTitle>Dados da API FULL indisponíveis</AlertTitle>
          <AlertDescription>{apiResult.status === "rejected" || apiResult.value.error ? "Não foi possível consultar os dados sincronizados." : "Sincronize Estoque Full na página de integração para carregar os dados da conta."}</AlertDescription>
        </Alert>
      )}
      {fifo ? <>
        <p className="text-sm text-muted-foreground">Análise histórica de idade, tempo de estoque e giro: mantida no snapshot da planilha, sem substituir estoque físico por planejamento ou por valores ausentes da API.</p>
        <FullFifoDashboard data={fifo} />
      </> : <Alert><AlertCircle /><AlertTitle>{fifoResult.status === "rejected" ? "Análise histórica indisponível" : "Nenhum snapshot histórico encontrado"}</AlertTitle><AlertDescription>O cálculo de idade FIFO depende do histórico de recebimentos e da planilha de estoque físico.</AlertDescription></Alert>}
    </div>
  );
}
