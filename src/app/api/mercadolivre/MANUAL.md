# Integração Mercado Livre — somente manual

- Abra /dashboard/integracao-mercadolivre (menu Integração Mercado Livre).
- OAuth requer uma sessão do painel e valida titular e conta. A reautorização não inicia coleta.
- GET /api/mercadolivre/sincronizar consulta exclusivamente o banco local, sem acesso ao Mercado Livre.
- POST /api/mercadolivre/sincronizar (mesma origem, sessão válida, conta do titular) coleta uma categoria explicitamente selecionada. O botão "Sincronizar tudo" faz quatro solicitações sequenciais iniciadas pelo usuário. Não há cron, polling, webhook worker ou retry automático.
- O webhook reconhece as notificações sem gravar ou consultar dados. Recomenda-se desmarcar os tópicos na aplicação ML.
- O token é renovado somente durante uma coleta manual, quando necessário. Não há operações de escrita comercial no Mercado Livre.
- Vendas e métricas de campanha: janela móvel de sete dias no horário de São Paulo; não constitui histórico completo. Catálogo: busca scan e items/bulk (20 IDs por chamada). Full: planejamento de reposição, não estoque físico disponível exato.
- Limites de segurança por categoria: até 3.000 registros, 180 chamadas e 90 segundos de coleta (a função tem prazo de 120 segundos). Se houver erro ou resposta incompleta, o último snapshot válido fica intacto. Não há repetição automática. Bloqueio de execução por conta; se uma função cair, há vencimento em cinco minutos.
- As coletas são armazenadas separadamente em mercado_livre_manual_syncs. Não alteram os dados existentes de vendas, produtos ou relatórios importados. Após validação de uma coleta real, mapear os snapshots ao modelo do dashboard. Dados pessoais dos compradores não são armazenados.
- As tabelas e funções da integração são privadas, acessíveis via service_role no servidor; nenhuma chave é enviada ao navegador.

Referências da API:
- https://developers.mercadolivre.com.br/pt_br/pedidos-e-opinioes
- https://developers.mercadolivre.com.br/pt_br/itens-e-buscas
- https://developers.mercadolivre.com.br/pt_br/product-ads-para-catalogo-e-user-products-leitura
- https://developers.mercadolivre.com.br/pt_br/planejamento-de-reposicao-para-fulfilment
