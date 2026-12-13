# Comanda — controle de consumo para bares e restaurantes (SaaS)

Cada estabelecimento tem a própria equipe (cada pessoa com o próprio login), os próprios preços e as próprias contas de clientes. Cada mesa tem um garçom responsável e cada pedido guarda quem o lançou.

> **Em construção (branch `saas`). Antes de usar com clientes reais:** configure a [cópia de segurança](#cópia-de-segurança) e veja [o que falta](#o-que-falta).

## Como usar

1. A plataforma cria o estabelecimento em `/plataforma`, com o **login e a senha do dono** do bar (escolhidos por ela).
2. O dono entra em `/` no tablet ou celular. Ele é **administrador**: em **Administração** (cadeado, só aparece para admin) cadastra a equipe, os **clientes**, os produtos e os preços.
3. Cada pessoa da equipe recebe **login e senha próprios** e entra com eles. Os pedidos saem no nome de quem está logado. Num aparelho compartilhado, quem for usar sai (botão **Sair**) e entra com o próprio login.
4. A primeira tela são os **eventos** (a noite ou o dia de trabalho), com quatro botões no alto, como na tela das comandas: **Em andamento**, **Agendados**, **Pendentes** e **Encerrados**. Um admin cria o evento com nome e, se quiser, data, início e fim (fim antes do início = dia seguinte); ou marca **Não quero informar data e horário**. A hora da criação é sempre gravada.
   - **Agendado:** tem início no futuro; as comandas só abrem a partir dele.
   - **Pendente:** passou **24 horas do início** (sem horário, **da criação**) e não foi encerrado. Não abre comanda nova; as abertas continuam até serem pagas e o evento ser encerrado.
   - **Encerrados:** mostra os do **último mês**, com o ano e o dia do encerramento. Para outros, o filtro **De / Até** (dias) busca pela **data do evento**: o início ou, sem horário, o dia da criação (até 2 anos de uma vez).
   - Clicar no evento entra nele; **Eventos**, no alto, volta para a lista. O aparelho lembra em que evento estava.
5. Dentro do evento, **Novo cliente** abre a comanda: digite o nome (ou o CPF) e **escolha um cliente cadastrado** na lista; o CPF vem do cadastro. Cada cliente tem no máximo uma comanda aberta por evento. Mesa e garçom responsável são escolhidos ali e podem ser trocados em **Editar**.
6. **+ Consumo** lança o pedido no nome de quem está logado. **+** lança mais um; **−** cancela uma unidade do pedido mais recente.
7. **Encerrar** (da comanda) mostra a conta e pede a forma de pagamento: PIX, crédito, débito ou dinheiro (uma por conta; o sistema não calcula troco nem faz fechamento de caixa). As encerradas ficam em **Concluídos** do evento e podem ser reabertas.
8. **Encerrar evento** (só admin) só funciona quando **todas as comandas do evento já foram pagas**. Evento encerrado não recebe comanda nova nem reabre comanda; um admin pode **Reabrir** o evento. Evento sem nenhuma comanda pode ser excluído.

### Clientes

Em **Administração → Clientes** (só admin): nome obrigatório; CPF, telefone, e-mail e observação opcionais. O CPF não se repete entre clientes ativos. Cliente não é apagado, só **desativado** (as comandas antigas continuam apontando para ele); desativado não aparece na escolha da comanda.

**Bares da versão anterior:** ao ligar o servidor, as comandas já encerradas vão para um evento encerrado "Antes dos eventos" e as abertas para um evento aberto "Contas abertas da versão anterior". Cada nome (ou CPF) dessas comandas vira um cliente cadastrado.

Os aparelhos se atualizam sozinhos a cada 4 segundos. O sistema precisa de internet: sem resposta do servidor, aparece uma faixa vermelha e **nada novo é salvo**; o pedido que falhou continua na janela para tentar de novo.

## Acessos

| Quem | Como entra | O que faz |
|---|---|---|
| Plataforma (você) | `/plataforma`, com a senha definida no servidor | Cria, vê, edita, suspende, reativa e exclui bares; vê e troca a senha do dono de cada bar |
| Administrador do bar (o dono e quem ele promover) | `/`, com o próprio login e senha | Tudo do dia a dia, mais **Administração**: usuários (com as senhas), produtos e preços, relatórios |
| Colaborador | `/`, com o próprio login e senha | Abre contas, lança e cancela pedidos, encerra e reabre; troca a própria senha |

- O **login é único entre todos os bares**. Se "joao" já existir, escolha outro (ex.: `joao.beto`).
- Senhas com **6 caracteres ou mais**. Cada um **vê** e troca a própria em **Minha conta** (o nome no topo), inclusive quem não é admin.
- Um admin tem **o mesmo poder do dono**: cria usuários, promove outros a admin, vê e troca as senhas de todos. Ninguém consegue desativar nem tirar o admin **do dono** (nem de si mesmo).
- **Usuários** mostra, para o admin, o login e a senha de cada um (escondida até clicar em **Mostrar**) e quem está **online agora** (atividade nos últimos 3 minutos).
- As senhas ficam com hash (para conferir a entrada) e **criptografadas** (para o admin e a plataforma verem). A chave sai do `SESSION_SECRET`, que não fica no banco nem nas cópias: quem tiver só o banco não lê as senhas. Se o `SESSION_SECRET` mudar, as entradas continuam funcionando, mas as senhas deixam de aparecer até serem trocadas.
- Trocar a senha de alguém desconecta os aparelhos dessa pessoa. Desativar corta o acesso na hora. Suspender o bar corta o acesso de todos.
- A sessão dura 30 dias. Erros de senha são limitados a cada 10 minutos. Quem souber um login consegue, errando de propósito de vários lugares, bloquear **novas entradas** nele por 10 minutos (aparelhos já conectados continuam).
- **Bares da versão anterior** (login único do bar e PIN): ao ligar o servidor, o login do bar vira o usuário **dono** (admin), com a mesma senha. A senha antiga não aparece para ninguém até ser trocada. Os funcionários antigos ficam **sem acesso** até um admin dar login e senha a eles. O PIN deixa de existir.

### Painel da plataforma

- Ao criar um bar, você define o **login e a senha do dono**.
- Cadastro do cliente, **opcional**, ao criar ou em **Editar**: responsável, telefone ou WhatsApp, e-mail, CNPJ ou CPF (confere os dígitos, inclusive do CNPJ alfanumérico) e endereço. Só a plataforma vê; os aparelhos do bar não recebem.
- **Visualizar** mostra o cadastro, o login e a **senha do dono** (escondida até clicar em **Mostrar**) e deixa **trocar a senha** dele (suporte, quando ele esquecer). Trocar desconecta só os aparelhos do dono. Em **Editar** dá para trocar o nome e o login do dono.
- **Excluir** (lixeira) apaga o estabelecimento e **todos** os dados dele, sem volta (só restaurando uma cópia do banco inteiro). Pede o login do dono e a senha da plataforma; os erros dessa senha contam no mesmo limite da entrada da plataforma.

## Relatórios (administradores)

Em **Administração → Relatórios**: métricas e planilha do Excel de **Hoje, 24 horas, 7 dias, 30 dias ou 12 meses**. A tela se atualiza a cada minuto.

O quadro **Por garçom** separa duas contas:

| Colunas | Para quem vai | O que entra |
|---|---|---|
| Mesas pagas, faturamento, ticket médio | Garçom **responsável** quando a conta foi encerrada | Contas pagas no período. A soma é o faturamento total |
| Itens lançados, valor lançado | Quem **lançou** cada pedido | Pedidos feitos no período, mesmo em contas abertas. **Não é dinheiro recebido**: usa o preço pago ou, em conta aberta, o preço atual |

- Se o responsável for trocado, o faturamento inteiro da mesa vai para o último.
- Uma conta paga no período entra no faturamento mesmo que os pedidos sejam de antes dele.
- Cancelamentos não contam como itens; aparecem no quadro próprio.
- **Quem atendeu cada conta** lista o responsável de cada mesa e todos que lançaram pedidos nela.

### Conferência

Reabrir comanda e cancelar itens podem ser feitos por qualquer colaborador. Para o administrador conferir depois:

- **Comandas reabertas:** quem reabriu, quando, o valor e a forma de antes, o valor e a forma do encerramento seguinte e quem encerrou. Ficam destacadas as que passaram a registrar **menos do que o pago** e as que foram **excluídas** antes de um novo encerramento.
- **Cancelamentos:** quem cancelou, quando, o produto, a quantidade e a comanda.

Continuam aparecendo mesmo que a comanda seja excluída. O período vale para o horário da reabertura ou do cancelamento. Um destaque **não prova** irregularidade (pode ser a correção de um erro), e o nome é o de quem estava logado. Uma comanda "ainda aberta" não é destacada: confira antes de fechar o dia. A tela mostra os 200 registros mais recentes de cada quadro; a planilha traz todos do período.

A planilha tem as abas **Consumo por cliente**, **Contas** (responsável, quem lançou, quem encerrou, pagamento), **Pedidos** (data, hora e quem lançou), **Produtos**, **Garçons**, **Reaberturas** e **Cancelamentos**, no mesmo período da tela.

**Consumo por cliente** é a primeira aba: cada comanda é um bloco, com uma linha por produto (quantidade, valor unitário e total), o garçom responsável, o evento e uma linha de total. O bloco mostra o consumo inteiro da comanda, mesmo o anterior ao período. Comanda encerrada usa os preços do pagamento; aberta, os atuais. Ao somar a coluna de valores, não some junto as linhas de total.

## Cópia de segurança

A cópia é feita por um computador seu (não pelo Render, que dorme no plano gratuito). Ela usa o `pg_dump` do PostgreSQL, gera **um arquivo criptografado** com o banco inteiro e testa a restauração num banco temporário. O seu painel mostra quando foi a última e fica vermelho se passar de 36 horas.

A conexão com o Neon é sempre criptografada, com o certificado conferido; a com o Postgres do próprio computador (`localhost`) não usa SSL. Também funciona com o banco da versão anterior, antes de migrar.

O arquivo tem nomes e CPFs. Sem a `BACKUP_SENHA` **ninguém consegue abri-lo, nem você**: guarde a senha fora do computador que faz a cópia.

### Configurar

1. Instale o PostgreSQL no computador, de versão **igual ou mais nova** que a do banco do Neon (o `pg_dump` não copia um servidor mais novo que ele).
2. Copie `backup.env.exemplo` para `backup.env` e preencha.
3. Confira a configuração. Este comando só lê os bancos e não mostra senhas nem endereços:

```powershell
node scripts/backup.js checar
```

4. Faça a primeira cópia e veja se aparece **Conferida**:

```powershell
node scripts/backup.js criar
```

5. Guarde as cópias **fora do computador** também: aponte `BACKUP_PASTA` para uma pasta sincronizada (OneDrive, Google Drive). Só o arquivo criptografado vai para lá.

### Repetir todo dia (Windows)

No **Agendador de Tarefas** → **Criar Tarefa**:

- **Disparadores:** diariamente, num horário em que o computador costuma estar ligado.
- **Ações:** Programa `C:\Program Files\nodejs\node.exe`; Argumentos `scripts\backup.js criar`; **Iniciar em**: a pasta do projeto.
- **Configurações:** marque **Executar a tarefa o mais cedo possível após uma inicialização agendada perdida**.

O resultado de cada execução fica em `backup.log`, na pasta das cópias. Quem avisa se parar de funcionar é o painel: **olhe o aviso quando entrar nele**.

### Conferir um arquivo

```powershell
node scripts/backup.js conferir "CAMINHO-DO-ARQUIVO"
```

### Recuperar depois de uma perda

1. Crie um banco **novo e vazio** (por exemplo, um novo banco no Neon). A ferramenta recusa um destino que já tenha tabelas.
2. Coloque o endereço dele em `DESTINO_URL`, no `backup.env`.
3. Restaure:

```powershell
node scripts/backup.js restaurar "CAMINHO-DO-ARQUIVO"
```

4. No Render, troque `DATABASE_URL` para o banco restaurado. Troque também no `backup.env` e apague o `DESTINO_URL`.
5. Tudo volta ao momento da cópia, **inclusive senhas e suspensões**. Refaça no painel o que mudou depois (quem foi suspenso e quem trocou de senha por segurança).

O que foi lançado **depois da última cópia se perde**: com uma cópia por dia, pode ser quase um dia de movimento. A restauração é do banco inteiro; não há opção de recuperar um só estabelecimento.

## Variáveis de ambiente

| Nome | Obrigatória | Para quê |
|---|---|---|
| `DATABASE_URL` | sim | Banco Postgres (Neon) |
| `SESSION_SECRET` | sim | Assina as sessões (32 caracteres ou mais) |
| `PLATAFORMA_SENHA` | para usar o painel | Senha do dono (12 caracteres ou mais) |
| `PLATAFORMA_LOGIN` | não | Login do dono (padrão `dono`) |
| `PGSSL` | não | `disable` só para um Postgres local |
| `PROXY_SALTOS` | não | Proxies na frente do servidor (padrão: 1 no Render, 0 fora). **Conferir no Render antes de publicar**: o limite de tentativas por aparelho depende disso |
| `PORT`, `HOST` | não | Padrão: `3210` em `127.0.0.1` |

## Rodar no computador

Precisa de Node 18 ou mais recente e de um Postgres. No PowerShell:

```powershell
npm install
$env:DATABASE_URL = "postgresql://usuario:senha@127.0.0.1:5432/comanda"; $env:PGSSL = "disable"
$env:SESSION_SECRET = "troque-por-um-texto-aleatorio-de-32-ou-mais"; $env:PLATAFORMA_SENHA = "escolha-uma-senha-longa"
npm start
```

Depois abra http://localhost:3210/plataforma.

## Testes

Precisam de um Postgres de verdade, do `pg_dump` e do `pg_restore` (no PATH, ou aponte `PG_BIN` para a pasta `bin`). Um simulador não serve para testar gravações simultâneas. Aponte `TEST_DATABASE_URL` para um servidor onde o usuário possa criar bancos; cada arquivo de teste cria um banco vazio e o apaga no final. Use um Postgres só de testes.

```powershell
$env:TEST_DATABASE_URL = "postgresql://usuario:senha@127.0.0.1:5432/postgres"; $env:PGSSL = "disable"; $env:PG_BIN = "C:\Program Files\PostgreSQL\18\bin"
npm test
```

## API

As rotas e o nível de acesso de cada uma estão em `server/rotas.js`.

- Sessão de cada usuário: `Authorization: Bearer <token>`. Rotas de admin respondem 403 com `semPermissao: true` para quem não é admin.
- Nas ações do dia a dia, quem fez é sempre o usuário logado (o `garcomId` mandado é ignorado).
- Ao criar funcionário, produto, conta, pedido ou cancelamento, o aparelho manda um `id` próprio (ex.: `crypto.randomUUID()`). Reenviar o mesmo `id` não grava duas vezes.
- Para encerrar, o aparelho manda o total que mostrou (`totalEsperadoCentavos`). Se a conta mudou, o servidor recusa.
- `GET /api/dados?revisao=N` responde `semMudancas` quando nada mudou desde a revisão `N`.
- Valores sempre em centavos.

## Dados

Tabelas `estabelecimentos`, `funcionarios`, `produtos`, `clientes`, `noites` (os eventos da tela), `comandas`, `pedidos`, `eventos` (histórico de cancelamentos e reaberturas) e `copias` (registro das cópias de segurança), criadas quando o servidor liga. `eventos` registra cancelamentos, encerramentos, reaberturas, exclusões e troca de garçom responsável. Funcionários e produtos são desativados, não apagados.

As tabelas da versão anterior (`app_state`, `accounts`, `backups`) **não são lidas nem alteradas**.

## O que falta

- **Cópia de segurança em uso:** configurar no computador que vai fazê-la, agendar e testar com o banco do Neon (a conexão criptografada com ele ainda não foi testada).
- **Hospedagem paga:** o plano gratuito do Render dorme quando fica sem uso. Conferir também o `PROXY_SALTOS`.
- **Migração** dos dados da versão anterior, se houver dados reais.
- **LGPD:** o sistema guarda CPF. Falta definir, com orientação jurídica, termos de uso, política de privacidade, por quanto tempo guardar os dados e como atender pedidos de exclusão.

## Estrutura

```
render.yaml             publicação no Render
index.html              tela dos estabelecimentos
plataforma.html         painel do dono
sw.js                   desliga o modo sem internet da versão anterior
server/
  server.js             liga o servidor, entrega as telas, confere o acesso
  rotas.js              rotas da API e limites de tentativas
  estabelecimentos.js   entrada de cada usuário, migração e ações da plataforma
  usuarios.js           login, senha (hash e criptografada) e o que o admin vê
  auditoria.js          cancelamentos e reaberturas para a gerência
  operacao.js           equipe, produtos, contas e pedidos
  db.js                 tabelas e transações
  auth.js               hash, sessão e limite de tentativas
  validar.js            erros e conferência dos dados recebidos
assets/js/
  api.js                sessão e chamadas ao servidor
  store.js              dados na tela, atualização e quem está logado
  app.js                contas, pedidos, encerramento e login
  ui.js                 janelas, avisos e cards
  waiter.js             Minha conta: quem está logado e troca da própria senha
  events.js             eventos: lista, entrar, criar, encerrar e reabrir
  prices.js             consulta de preços
  manage.js             administração: usuários, clientes, produtos e relatórios
  reports.js            relatórios: busca os dados, período e download
  metrics.js            indicadores, gráficos e tabelas
  excel.js              planilha .xlsx
  waiter-stats.js       números por garçom (tela e planilha)
  plataforma.js         painel do dono
  billing.js            preços e total da conta (servidor e tela)
  utils.js, icons.js, theme.js
scripts/
  backup.js             cópia de segurança pela linha de comando
  checar.js             confere a configuração da cópia
  copia.js              criar, conferir, restaurar e limpar
  cripto.js             arquivo criptografado
backup.env.exemplo      modelo da configuração da cópia
tests/                  testes do servidor, relatórios e cópia (npm test)
```
