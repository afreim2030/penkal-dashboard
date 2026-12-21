# Integração Mercado Livre — somente manual

- Abra /dashboard/integracao-mercadolivre (menu Integração Mercado Livre).
- OAuth requer uma sessão do painel e valida titular e conta. A reautorização não inicia coleta.
- GET /api/mercadolivre/sincronizar consulta exclusivamente o banco local, sem acesso ao Mercado Livre.
- POST /api/mercadolivre/sincronizar (mesma origem, sessão válida, conta do titular) coleta uma categoria explicitamente selecionada. O botão "Sincronizar tudo" faz quatro solicitações sequenciais iniciadas pelo usuário. Não há cron, polling, webhook worker ou retry automático.
- O webhook reconhece as notificações sem gravar ou consultar dados. Recomenda-se desmarcar os tópicos na aplicação ML.
- O token é renovado somente durante uma coleta manual, quando necessário. Não há operações de escrita comercial no Mercado Livre.
- Vendas e métricas de campanha: calendário incremental por conta, categoria e data encerrada, no horário de São Paulo. A primeira execução planeja os sete dias até ontem; depois inclui as datas faltantes desde o início da cobertura. Cada clique processa até sete dias e o dia atual é rejeitado no servidor e no banco. Dias sem registros NÃO são concluídos automaticamente: registram um aviso em mercado_livre_manual_empty_pending. A data só entra no calendário após confirmação explícita do titular, ou é liberada para uma nova consulta manual. Um aviso pendente é ignorado pelas próximas sincronizações até ser resolvido. Não há reconsulta automática de dias concluídos, inclusive correções posteriores. Se todos os dias estiverem completos, a execução não consulta a API nem renova o token. Catálogo: busca scan e items/bulk (20 IDs por chamada). Full: planejamento de reposição, não estoque físico disponível exato.
- Limites de segurança por categoria: até 3.000 registros, 180 chamadas e 90 segundos de coleta (a função tem prazo de 120 segundos). Se houver erro, resposta incompleta ou zero registros, o último snapshot válido fica intacto. Para Produtos e Full, uma consulta vazia também exige confirmação antes de substituir o resultado anterior por zero. Confirmar ou liberar nova tentativa não consulta o Mercado Livre. Para dados por data, cada dia é gravado atomicamente e o próximo clique retoma os que ficaram faltando. Não há repetição automática. Bloqueio de execução por conta; se uma função cair, há vencimento em cinco minutos.
- Os snapshots de Produtos e Full ficam em mercado_livre_manual_syncs; vendas e campanhas diárias ficam em mercado_livre_manual_days, com cobertura e resumo na primeira tabela. Não alteram os dados existentes de vendas, produtos ou relatórios importados. Após validação de uma coleta real, mapear os snapshots ao modelo do dashboard. Dados pessoais dos compradores não são armazenados.
- As tabelas e funções da integração são privadas, acessíveis via service_role no servidor; nenhuma chave é enviada ao navegador.

Referências da API:
- https://developers.mercadolivre.com.br/pt_br/pedidos-e-opinioes
- https://developers.mercadolivre.com.br/pt_br/itens-e-buscas
- https://developers.mercadolivre.com.br/pt_br/product-ads-para-catalogo-e-user-products-leitura
- https://developers.mercadolivre.com.br/pt_br/planejamento-de-reposicao-para-fulfilment
