# Integração Mercado Livre

URLs cadastradas no DevCenter:

- https://penkal-dashboard.vercel.app/api/mercadolivre/callback
- https://penkal-dashboard.vercel.app/api/mercadolivre/callback-saopaulo
- https://penkal-dashboard.vercel.app/api/mercadolivre/webhook

O início da autorização de cada conta é protegido pela sessão do painel:
`/api/mercadolivre/autorizar?conta=penkal` ou `?conta=saopaulo`.

Configurar exclusivamente no servidor, no ambiente Vercel:

- `MERCADO_LIVRE_APP_ID`
- `MERCADO_LIVRE_CLIENT_SECRET`
- `MERCADO_LIVRE_ENCRYPTION_KEY` (32 bytes aleatórios em base64; preservar a chave com segurança)
- `SUPABASE_SECRET_KEY` (ou `SUPABASE_SERVICE_ROLE_KEY`)

A migração de integração cria duas tabelas com RLS, acesso restrito à função de servidor e
os RPCs correspondentes. Não inserir tokens, segredos nem arquivos .env no repositório.
Os callbacks verificam a sessão, conta, state e PKCE S256 e armazenam os tokens criptografados.
O webhook registra eventos para vendedores vinculados; não executa sincronização ou alterações.
O worker de processamento e a renovação automática do token ainda precisam ser implementados.
Enquanto as credenciais não estiverem configuradas, a autorização e os POSTs retornam 503;
os GETs dos três endereços públicos confirmam a existência das rotas sem dados confidenciais.
