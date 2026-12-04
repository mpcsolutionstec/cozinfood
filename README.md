# COZINFOOD

Painel web responsivo para operação de restaurante, construído com React, Vite, Tailwind CSS e Supabase. O projeto começa em modo de demonstração e troca para leitura/Realtime do Supabase ao fornecer as variáveis públicas do projeto.

## Executar localmente

1. Instale Node.js 20 ou superior.
2. Copie `.env.example` para `.env` e informe `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY` (ou a variável legada `VITE_SUPABASE_ANON_KEY`).
3. Rode `npm install` e `npm run dev`.
4. Execute `supabase/schema.sql` no SQL Editor de um projeto Supabase novo. Cadastre o restaurante e crie usuários em Authentication; associe cada UUID em `profiles` com a unidade e papel correspondentes.

Sem `.env`, a interface carrega amostras locais; ações de escrita não são persistidas. Com Supabase, os hooks assinam mudanças de `order_items` e `tables` usando Postgres Changes. Ative Realtime para essas tabelas no projeto.

## Publicação no GitHub Pages

O workflow `.github/workflows/pages.yml` cria o build e publica em `https://mpcsolutionstec.github.io/cozinfood/` ao enviar commits para `main`. Em Settings → Pages, selecione GitHub Actions. Cadastre `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY` como Actions Variables (ou a variável legada `VITE_SUPABASE_ANON_KEY`) e publique novamente. A chave publicável é destinada ao navegador e só é segura com RLS habilitado; nunca use `service_role`, token privado do Mercado Pago ou segredo de webhook no navegador.

O repositório foi publicado e o workflow do Pages está habilitado. Cadastre as variáveis publicáveis do Supabase para conectar a interface ao projeto.

## Escopo funcional desta base

- Tela de cadastro e login com Supabase Auth; somente perfis ativos `admin` conseguem abrir o painel. O cadastro cria a identidade Auth, mas não concede papel administrativo nem associação a restaurante automaticamente.
- Dashboard, mapa visual de mesas, fila KDS filtrável por setor, construtor demonstrativo de pizzas e quadro inicial de delivery.
- SQL multi-tenant com entidades operacionais, RLS, Realtime, totalizadores e baixa de ficha técnica ao marcar item como entregue.
- A tela ainda não implementa fluxo de caixa completo, formulário de abertura de pedido, fila offline sincronizada, geração de QR Pix dividido, menu público ou webhook real. Os botões/indicadores que aparecem como demonstração não representam transações concluídas.

## Arquitetura de produção

Hospede somente o frontend no Pages. Use Supabase Auth/RLS para acesso por restaurante e Edge Functions (ou servidor próprio) para operações privilegiadas. Para Pix, a Edge Function cria a preferência/ordem no Mercado Pago com segredo guardado em secret do servidor, grava pagamento com referência idempotente e recebe webhook validado; o navegador só consulta estado no banco. Para WhatsApp, encaminhe eventos de estado para um provedor por função/server. Para QR público, implemente RPC com `SECURITY DEFINER` que valide token da mesa, calcule preços no banco e limite campos graváveis; não abra INSERT anônimo irrestrito nas tabelas de pedidos.

No cadastro, a pessoa informa também o nome do restaurante. Após confirmar o e-mail e entrar, a função `bootstrap_restaurant_admin` cria a unidade e vincula somente a conta autenticada como `admin`; uma conta não pode se associar ao restaurante de outra pessoa. Configure a URL de redirecionamento de confirmação de e-mail em Supabase Auth para o domínio do app.

## Pastas

- `src/hooks`: subscriptions do KDS e mesas.
- `src/lib/supabaseClient.js`: cliente Supabase usando chave publicável.
- `supabase/schema.sql`: DDL inicial do banco, enums, índices, triggers e policies.
- `.github/workflows/pages.yml`: build e publicação via GitHub Pages.
# Delivery e entregadores

1. Aplique `supabase/migrations/20261204120000_delivery_management.sql` no SQL Editor depois das migrations atuais do COZINFOOD (incluindo financeiro/caixa).
2. Para cotar por rota, defina `VITE_GOOGLE_MAPS_API_KEY` no ambiente do Vite e habilite Geocoding API e Routes API. Restrinja a chave por origem HTTP e por API no Google Cloud. O calculador usa distancia de rota e recorre a Haversine ou taxa do bairro quando a API de rotas falhar.
3. Em **Equipe e acessos > Criar acesso**, escolha **Entregador** e convide por e-mail. A migration cria e vincula automaticamente o cadastro operacional do entregador. O usuario entra no mesmo app CozinFood com o papel `motoboy` e ve apenas as proprias entregas.

O schema desta aplicacao usa `restaurant_id` no lugar de `company_id`, e associa despacho a `orders`, `couriers` e `cash_registers` existentes. O acerto cria movimento `sangria` ou `reforco` no caixa aberto por meio de RPC transacional. A funcao Supabase `invite-staff` tambem deve ser redeployada para aceitar o novo papel de entregador.
