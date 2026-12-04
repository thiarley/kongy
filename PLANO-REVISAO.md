# Plano de revisão do Kongy

| Prioridade | Entrega | Critério de aceite |
|---|---|---|
| P0 | Revisão de importação | Exibir o serviço, rotas novas, conflitos, campos afetados e alterações de plugins antes de qualquer escrita. Conflitos começam como ignorados e podem ser sobrescritos individualmente ou em lote. |
| P0 | Aplicação e recuperação | Revalidar o estado revisado no servidor. Preservar o ID da rota existente, substituir seus campos e reconciliar plugins, incluindo desativados e remoções. Reportar por rota a falha e o estado da recuperação. |
| P0 | Segurança do painel | Revisar autenticação, autorização, configuração da conexão, renderização de dados do Kong, limites de requisição e dependências. Priorizar fronteiras de administração e entradas vindas de arquivos e entidades. |
| P1 | Listagem de rotas | Exibir caminhos, métodos, hosts e plugins com nomes e status. Buscar também por host e plugin, filtrar por método e presença de plugins, manter edição e ações de lote acessíveis e mostrar a seleção. |
| P1 | Performance | Reutilizar conexões HTTP com o Kong, indexar plugins por rota, limitar o DOM da listagem e evitar reconstruir linhas ao selecionar uma rota. Verificar paginação e trocas de serviço. |
| P1 | Inventário da API | Comparar telas e operações com o OpenAPI do repositório e a versão do Gateway usada na infraestrutura. Classificar cobertura, dependências de edição e lacunas por prioridade. |
| P1 | Validação | Executar suítes existentes, testes novos de importação, autorização e paginação e fluxos no Chromium em desktop e celular. Usar um Kong isolado para verificar semântica real de rotas, plugins e recuperação. |

## Cenários de validação

- Arquivo inválido, vazio, repetido, com conflito entre serviços ou com snapshot desatualizado.
- Cancelamento, criação, sobrescrita, opções em lote, ignorar tudo e resultado misto.
- Substituição de campos omitidos, configuração de plugin, remoção de plugin excedente, plugins desativados e nova tentativa após erro.
- Pesquisa por rota, host, caminho e plugin, ações de edição e seleção através de filtros e páginas.
- Inspeção de legibilidade, rolagem, foco, estados vazios e textos em português e inglês no Chromium.

## Comportamento da importação

1. Em **Serviços**, abra o serviço de destino e escolha **Importar JSON**. O arquivo pode conter uma lista de rotas diretamente ou na propriedade `routes`. O limite da interface é de 768 KiB, 200 rotas e 500 plugins, até 100 por rota.
2. O Kongy compara o ID e o nome do arquivo com as rotas da instância em uso. IDs e nomes que apontam para rotas diferentes, colisões com outro serviço, duplicatas no arquivo e entradas recusadas pelo schema aparecem bloqueados no resumo.
3. Rotas novas começam selecionadas. Rotas existentes começam em **Ignorar**. Abra os detalhes para conferir campos atuais, valores do arquivo e ações nos plugins. O resumo de plugins exibe nomes e campos afetados, preservando os valores de configuração fora da prévia. A escolha pode ser individual ou aplicada a todas as existentes.
4. Ao confirmar, o servidor recalcula a revisão e rejeita o lote com HTTP 409 se a configuração revisada mudou. Sobrescrever mantém o ID da rota, aplica os campos enviados com `PUT` e restaura os padrões do Kong para campos omitidos. Uma lista de plugins vazia ou omitida remove os plugins associados diretamente àquela rota, inclusive os desativados. Plugins de serviço, consumidor e globais sem vínculo direto com a rota ficam fora do escopo.
5. Se uma gravação falhar, o Kongy tenta reverter as operações confirmadas daquela rota. O resultado mostra o estado de recuperação. O lote para de aplicar novas rotas se o resultado de uma gravação ou reversão ficar incerto.

O campo `service` do arquivo é vinculado ao serviço escolhido na tela. Nos plugins associados simultaneamente à rota e ao serviço, o vínculo de serviço também aponta para o destino. Vínculos de consumidor ou de grupo mantêm o ID do arquivo e dependem da existência dos respectivos objetos no destino. Exportações da listagem incluem plugins desativados e suas configurações. Trate esses arquivos como configuração administrativa.

A Admin API grava rota e plugins em operações separadas. Entre elas, o proxy pode enxergar estados intermediários. O bloqueio do Kongy serializa gravações no mesmo processo. Mudanças de outro cliente da Admin API durante a aplicação e interrupções do processo podem exigir reconciliação manual.

## Cobertura da Admin API

A referência versionada do repositório tem 224 caminhos e 569 operações HTTP. Ela reúne recursos gerais e Enterprise, incluindo variantes com workspace. No início da revisão, a infraestrutura declarava `kong:3.9.3` e o desenvolvimento, `kong:3.5`. A auditoria de CVEs ao final deste documento registra a atualização para 3.9.5. A superfície do proxy administrativo é maior que a da interface e seu funcionamento depende da edição, versão e configuração do Gateway. [OpenAPI do repositório](kong-api-docs/kong-enterprise-admin-api.yaml) · [Admin API do Kong](https://developer.konghq.com/admin-api/)

| Área | Cobertura atual na interface | Lacunas e prioridade |
|---|---|---|
| Serviços e rotas | Listar, criar, editar, excluir, filtrar, editar em lote, exportar e importar rotas. Editor JSON de rota e validação de importação. | **P1** Assistente para os campos avançados, incluindo expressões, headers e roteamento L4. Validação no editor antes de salvar. |
| Plugins | Lista de plugins habilitados na instância, configuração por schema, plugins de serviço, rota e consumidor e operações de cópia. | **P1** Tela de plugins globais, escopos combinados e efetivos, com indicação de qual configuração prevalece no Gateway. |
| Consumidores | CRUD, ACL e credenciais dos plugins disponíveis no formulário, com lista paginada. | **P1** Descoberta de credenciais pelo plugin instalado, rotação com sobreposição e gestão de Consumer Groups, conforme edição. |
| Upstreams e targets | CRUD de upstreams, criação e exclusão de targets e visualização de saúde. | **P1** Health checks ativos/passivos, pesos e operações explícitas para marcar target saudável ou não saudável. |
| Certificados | CRUD de certificados, com associação de SNIs pela tela de certificado. | **P1** Inventário e CRUD de SNIs e CAs, vencimento e rotação. |
| Administração da instância | Informações básicas do Gateway e troca entre destinos permitidos. | **P1** Expor saúde de cluster, control plane, data planes e diagnóstico de DNS conforme os recursos da edição. |
| Workspaces, usuários administrativos e RBAC do Kong | O backend opera no escopo do URL de destino configurado. | **P0** Definir identidade e autorização do painel primeiro. Depois, habilitar token administrativo por destino, seleção de workspace com permissões e auditoria de gravações. |
| Tags, Vaults, chaves, key sets, partials, event hooks e plugins customizados | Tags em formulários de entidades. | **P2** Inventário por tags e gestão por entidade, priorizando os recursos que a instalação realmente usa. |
| Configuração declarativa, cache, logs, licenças e keyring | Operações disponíveis apenas pelo proxy quando o próprio Gateway oferece suporte. | **P2** Definir escopo e permissões por operação antes de expor ações com impacto no Gateway inteiro. DB-less e Konnect exigem fluxos próprios. |

## Segurança e operação

| Achado | Tratamento | Próximo passo |
|---|---|---|
| Destino administrativo podia ser alterado durante o teste de conexão e aceitar URLs arbitrários. | Conexão exige administrador, aceita somente o URL principal ou endereços cadastrados e valida um cliente candidato antes de trocar o destino. | Restringir a Admin API à rede administrativa e revisar credenciais do Kong por ambiente. [Segurança da Admin API](https://developer.konghq.com/gateway/secure-the-admin-api/) |
| Sessões dependiam de uma chave padrão previsível e persistiam após a troca de senha. | Chave aleatória quando `SECRET_KEY` está ausente, JWT com expiração e versão da sessão, revogação após troca de senha. | Configurar chave de produção aleatória e gerenciada como segredo. Migrar para identidade persistente e revogação por sessão. |
| A API lia a identidade do cliente diretamente de cabeçalhos encaminhados. | Limites por IP considerado confiável pelo Uvicorn, janelas com descarte de registros antigos e Nginx sobrescrevendo X-Forwarded-For. | Manter a lista de proxies confiáveis do Uvicorn de acordo com a topologia e adotar um limitador compartilhado para múltiplas réplicas. |
| Havia HTML renderizando valores vindos do Kong e scripts externos carregados no painel. | Escapes nos pontos revisados, scripts empacotados e CSP no Nginx de produção. | Cobrir novos formulários com testes de renderização e migrar os tokens do navegador para sessão HTTP-only ao evoluir a autenticação. |
| O administrador inicial continua armazenado em memória. | A criação inicial é serializada e a senha é processada fora do event loop. | **P0 operacional** Restringir o acesso ao bootstrap a cada reinício até migrar para identidade persistente ou SSO. |
| Alguns arquivos de backup incluem configurações sensíveis de plugins. | A listagem recebe apenas metadados e consulta a configuração completa quando a operação precisa dela. | Integrar cofre, classificação de backups e trilha de auditoria para exportação e importação. |

`KONG_ADMIN_URL` define o destino inicial. Use `KONG_ALLOWED_ADMIN_URLS` como lista JSON de URLs completos para liberar destinos adicionais no formulário. Exemplo com instâncias fictícias:

```dotenv
KONG_ADMIN_URL=https://kong-interno.example:8444
KONG_ALLOWED_ADMIN_URLS=["https://kong-homologacao.example:8444"]
```

## Performance e regressão

- A listagem usa uma requisição do navegador para rotas e metadados de plugins daquele serviço. O backend consulta as coleções em paralelo, reaproveita as conexões e envia a projeção dos plugins. O Kong ainda fornece ao backend a coleção global de plugins, paginada. Instalações grandes devem medir custo e latência dessa consulta antes de introduzir cache ou uma fonte de eventos.
- A tabela desenha até 30 rotas por página. A busca e os filtros incluem as páginas do serviço selecionado. A seleção é atualizada nas linhas já renderizadas. A exportação consulta plugins em lotes de até seis rotas, com página completa por rota.
- Aplique o plano em homologação com volume representativo. Meça tamanho da resposta, chamadas à Admin API e latência de busca. Exercite atualização simultânea via Kongy e por outra automação e verifique os resultados após interrupção de conexão.

| Verificação | Como repetir |
|---|---|
| Backend e integração | Em `backend`, instale `requirements.txt` e `requirements-dev.txt`. Execute `python -m pytest`. A suíte sobe um Kong descartável por padrão. Para usar um Kong descartável já iniciado, passe `KONGY_TEST_ADMIN_URL`. |
| Frontend | Em `frontend`, execute `npm ci`, `npm run test:run` e `npm run build`. |
| Chromium | Em `frontend`, execute `npx playwright install chromium` e `npm run test:e2e` com `KONGY_E2E_URL` e `KONGY_E2E_ADMIN_URL` apontando para o ambiente isolado. Se ele já estiver configurado, passe `KONGY_E2E_USERNAME` e `KONGY_E2E_PASSWORD`. `CHROMIUM_PATH` permite usar um executável existente. As capturas ficam em `KONGY_E2E_ARTIFACTS`, por padrão em `/tmp/kongy-review-artifacts`. |
| Dependências | `npm audit` para o frontend e `pip-audit -r backend/requirements.txt` para o backend. |

Em redes com inspeção TLS, os Dockerfiles aceitam um certificado de CA via segredo de build, com `docker build --secret id=registry_ca,src=/caminho/ca-bundle.pem ...`. A validação TLS de npm e PyPI continua habilitada.

### Resultado desta rodada

- Backend: 84 testes aprovados no Kong 3.9.3, incluindo a integração de importação. Os seis testes de integração também passaram no Kong 3.5.
- Frontend: 39 testes aprovados no Vitest e build de produção concluído. Imagens de backend e frontend construídas com verificação TLS.
- Chromium: build de produção servido pelo Nginx, em 1440 × 960 e 390 × 844. Verificados login, inventário em uma requisição, paginação, filtros, seleção, exportação, edição básica e JSON, edição em lote, plugins, revisão, cancelamento, escolhas em lote, bloqueios, criação, sobrescrita e recusa de revisão desatualizada. Revisão conferida em português e inglês.
- Auditoria de dependências: `npm audit` e `pip-audit` sem vulnerabilidades conhecidas nas dependências resolvidas durante a revisão.

## Auditoria de CVEs em 4 de dezembro de 2026

A auditoria comparou as imagens locais Linux/amd64 com o Trivy 0.76.2, usando a base de 4 de dezembro de 2026 às 07:08 UTC. A contagem é por ocorrência de pacote e CVE. Os avisos dos mantenedores complementaram a análise dos binários empacotados.

| Componente | Achado e tratamento |
|---|---|
| Nginx do Kongy | A imagem anterior, construída com `nginx:alpine`, tinha Nginx 1.31.1. Ela estava nas faixas afetadas por CVE-2026-123007, CVE-2026-123633 e CVE-2026-132779, entre outros avisos. O Dockerfile agora fixa o digest multiplataforma do Nginx estável 1.30.8, atualiza os pacotes do Alpine 3.24 no build e inclui OpenSSL 3.5.10, que corrige CVE-2026-107494 e CVE-2026-124709. O Trivy passou de 266 ocorrências na imagem anterior, incluindo 1 crítica e 70 altas, para zero na imagem final. [Avisos do Nginx](https://nginx.org/en/security_advisories.html) · [Notas do OpenSSL](https://openssl-library.org/news/openssl-3.5-notes/) |
| Kong Gateway | Os manifests, o Compose de desenvolvimento e a suíte de integração usam 3.9.5. Essa revisão inclui CVE-2026-1907 da 3.9.4 e os patches de CVE-2026-123007 e CVE-2026-123633 para o Nginx interno. O Trivy passou de 186 ocorrências na imagem 3.9.3, incluindo 3 altas, para 50 na 3.9.5, todas médias ou baixas. [Changelog do Kong OSS](https://github.com/Kong/kong/blob/3.9.5/CHANGELOG.md) |
| Backend do Kongy | A imagem final usa Python 3.11.18 e Alpine 3.24 com os pacotes atualizados. O Python inclui a correção de CVE-2026-115557, e o OpenSSL da imagem é 3.5.10. O build usa ferramentas Python atualizadas e retira pip, setuptools e wheel da execução. O Trivy passou de 444 ocorrências na imagem inicial Debian, incluindo três críticas, para zero na imagem final. O pip-audit também retornou zero achados nas bibliotecas Python. [Python 3.11.18](https://www.python.org/downloads/release/python-31118/) |
| Build e desenvolvimento Node | O build usa Node 22.23.5 LTS, npm 11.21.3 e Vite 8.4.1. O Vite 8 removeu o binário esbuild da imagem de desenvolvimento. O Trivy ainda registra 19 ocorrências altas de `tar` no npm global. O lockfile do Kongy segue sem achados no npm audit. A imagem de produção é multistage e recebe apenas o bundle estático. Para build local, use Node 20.19 ou Node 22.12 ou superior, conforme o requisito do Vite. [Node.js 22.23.5](https://nodejs.org/en/blog/release/v22.23.5/) · [Vite 8](https://vite.dev/blog/announcing-vite8/) |
| PostgreSQL de desenvolvimento | O Compose usa PostgreSQL 15.20, que corrige CVE-2026-120150 no servidor. A imagem derivada atualiza os pacotes Alpine e recompila o mesmo gosu 1.20 com Go 1.27.4, eliminando do scan a CVE-2025-68121 da biblioteca Go embutida. O único registro restante no Trivy é CVE-2026-39824, restrito ao pacote Windows segundo o mantenedor. A troca da imagem preservou um registro em volume criado pela imagem original. O banco administrado fora do Compose exige conferência própria. [Avisos do PostgreSQL 15](https://www.postgresql.org/support/security/15/) · [Aviso GO-2026-5024](https://pkg.go.dev/vuln/GO-2026-5024) |
| Mock HTTP de desenvolvimento | O Compose passou de `kennethreitz/httpbin` para `go-httpbin 2.26.0` recompilado com Go 1.27.4 em base Distroless atualizada e fixada por digest. Validei a porta interna 80 e o endpoint `/anything`. O Trivy passou de 2.630 ocorrências na imagem anterior para zero na imagem final, incluindo a correção da CVE-2026-111943 da biblioteca Go. [Release do go-httpbin](https://github.com/mccutchen/go-httpbin/releases/tag/v2.26.0) · [Histórico de versões do Go](https://go.dev/doc/devel/release) |
| Imagem copiadora do plugin customizado | O Dockerfile passou de Alpine 3.19, fora do suporte regular, para Alpine 3.24 com atualização de pacotes. O Trivy retornou zero achados na nova imagem local. A imagem usada pelo init container precisa ser publicada e referenciada em novo tag para levar a correção ao cluster. [Ciclo de releases do Alpine](https://www.alpinelinux.org/releases/) |

Os builds de produção usam as correções disponíveis no repositório de pacotes no momento da imagem. Para revalidar a camada de sistema, reconstrua com a base atualizada e sem reaproveitar a camada de atualização de pacotes. Exporte o relatório com `trivy image --scanners vuln --format json <imagem>` e compare o digest auditado com o digest executado no ambiente.

Validação em ambiente isolado com a imagem final do Nginx, backend e Kong 3.9.5. Foram exercitados o bootstrap novo e a migração de um banco 3.5, o carregamento do schema e os 38 testes do plugin customizado, os 84 testes de backend na imagem Alpine, os 39 testes com Vite 8 e o fluxo de rotas no Chromium com as imagens finais. O teste de migração do banco foi repetido com um volume descartável. A publicação de imagens e a implantação em ambientes compartilhados são etapas posteriores.

## Regressão funcional no Chromium

A suíte `npm run test:e2e:app` usa o painel e a Admin API de uma instância descartável. Ela cria recursos de teste e troca a senha do usuário de teste para conferir revogação de sessão. Ela grava `application-results.json` e capturas no diretório `KONGY_E2E_ARTIFACTS`.

| Área | Cenários exercitados |
|---|---|
| Acesso e configuração | Instalação inicial, credenciais inválidas, troca de idioma, URL válida e inválida, mudança de senha, sessão revogada e saída. |
| Dashboard e serviços | Navegação direta, indicadores reais, atualização, pesquisa, formulário e edição, ações de contexto, foco por teclado e exclusão. |
| Rotas e importação | Criação, pesquisa, filtros, ordenação, seleção, paginação, edição básica e JSON, operações em lote, área de transferência, download e exportação. A revisão precede a importação. A suíte cobre cancelamento, conflitos, ignorar, sobrescrever e revisão desatualizada. |
| Cópia e clonagem | Busca de origem no mesmo serviço, cancelamento, plugins selecionados, preservação e sobrescrita de conflitos, cópia para serviço e clonagem com campos, configuração e estado de habilitação. |
| Consumidores | Criação, edição, pesquisa, detalhes e exclusão. Grupos ACL, plugins por consumidor e formulários de Basic Auth, Key Auth, JWT, HMAC Auth e OAuth2. |
| Upstreams e certificados | Os quatro algoritmos, targets de peso zero, cadastro e exclusão. Certificados de teste, edição, SNI e exclusão. |
| Plugins | Abertura do formulário para cada schema anunciado pelo gateway. A suíte mede separadamente a gravação, edição, desativação e exclusão pela interface e os efeitos verificados em requisições ao proxy. |
| Responsividade | Visualização em 1440 × 960 e 390 × 844, incluindo ações em telas de listagem, conteúdo dos modais e navegação por teclado. |

O laboratório usa Kong OSS 3.9.5 com PostgreSQL. A cobertura em execução depende dos plugins e integrações disponíveis nele. Plugins Enterprise, provedores externos, integrações de telemetria e todas as combinações de protocolo e parâmetros exigem ambientes próprios.

Para repetir os testes, inicie uma instância descartável como documentado na seção de performance. Aponte `KONGY_E2E_UPSTREAM_URL` para o mock de echo acessível pelo Kong, por exemplo `http://mock-api` no Compose, e `KONGY_E2E_PROXY_URL` para o proxy acessível pelo executor. Configure `KONGY_E2E_CERT` e `KONGY_E2E_KEY` com o PEM e a chave de teste. Num ambiente exclusivo de testes, configure `RATE_LIMIT_REQUESTS` para acomodar a bateria completa em uma janela. Os limites de produção continuam cobertos pela suíte do backend.

### Resultado da regressão

- Backend com integração no Kong 3.9.5 e PostgreSQL. Os 88 testes passaram. Os 40 testes do frontend também passaram, e o bundle de produção foi construído.
- A suíte ampla no Chromium passou em 12 cenários, incluindo todos os schemas anunciados pelos 46 plugins do laboratório. Seis plugins passaram pelo ciclo de criação, edição, desativação e exclusão na interface. O proxy respondeu como esperado para nove plugins dessa suíte e outros sete na verificação complementar.
- A suíte de rotas passou em desktop e celular, incluindo revisão em português e inglês. Com o plugin customizado selecionado pela configuração do ambiente, a cópia com sobrescrita e a clonagem preservaram a configuração de perfis e o estado de habilitação. A lista do catálogo respeitou a prioridade configurada.
- A imagem final passou no healthcheck do Nginx 1.30.8 com filesystem somente leitura. A nova varredura da imagem retornou zero ocorrências na base Trivy usada na auditoria.
