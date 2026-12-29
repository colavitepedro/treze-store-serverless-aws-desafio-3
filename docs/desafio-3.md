# Como o Desafio 3 foi feito

O enunciado pede um agente de compras com checkout conversacional, feito com Amazon Bedrock AgentCore e Strands, que junte o que os Desafios 1 e 2 entregaram. Na Trezê, o cliente escolhe a peça, monta o carrinho e fecha o pedido sem sair da conversa.

![Três telas do chat: peças sugeridas com botão Adicionar, resumo do pedido com formulário de contato e número do pedido registrado](imagens/compra-pelo-chat.png)

As telas acima são do modo de demonstração (`npm run demo`), que roda no computador com um modelo de roteiro. Por isso as mensagens começam com `[demonstração]`.

## O ponto de partida

| Desafio | O que já existia                                                                        | O que o Desafio 3 aproveita                                                                 |
| ------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 1       | Loja serverless: catálogo, carrinho, checkout, pedidos e eventos.                       | O agente chama as mesmas regras de carrinho e pedido e usa as mesmas tabelas.               |
| 2       | Catálogo enriquecido, busca semântica e chat que respondia dúvidas com RAG e guardrail. | O agente usa a mesma base de conhecimento, o mesmo guardrail e a conferência das respostas. |

No Desafio 2, a própria Lambda chamava o modelo, e o chat só consultava: buscava peças e somava preços. Para comprar pela conversa, faltavam três coisas: mexer no carrinho, parar para o cliente conferir e retomar do mesmo ponto depois da confirmação. O agente entrou para resolver isso.

## A compra, passo a passo

![Seis passos: mensagem no chat, conferência na Lambda, agente no AgentCore, ferramentas da loja, pausa com o resumo e gravação do pedido depois do botão](../diagramas/compra-na-conversa.svg)

### 1. A tela envia a mensagem

O chat fica em `public/assets/js/chat.js`. Ele envia `POST /api/chat` com a mensagem, o id da conversa e o id do carrinho. As peças da resposta aparecem com preço, link e o botão **Adicionar**, então dá para comprar sem digitar o nome. Quando há algo no carrinho, aparecem os botões **Ver meu carrinho** e **Fechar pedido**. Os botões mandam uma mensagem comum: o caminho é o mesmo de quem escreve.

O carrinho do chat é o carrinho da loja. Uma peça posta na página do produto aparece na conversa, e o contrário também.

### 2. A Lambda confere quem é

A Lambda Commerce lê o cookie de sessão, valida o tamanho da mensagem e o formato dos campos, e só então chama o agente. O dono do carrinho vem sempre do cookie. O navegador não fala direto com o AgentCore, e o modelo não recebe nem escolhe o id do cliente.

Cada par de cliente e conversa vira um id de sessão próprio no AgentCore (`runtimeSessionId`, um hash dos dois).

### 3. O agente roda no AgentCore

`src/agent/runtime.js` é a entrada do agente no AgentCore Runtime, em Node.js 22. O AgentCore hospeda o código, isola cada sessão e a encerra depois de 5 minutos parada. Fechar a sessão não perde a conversa, porque ela fica no DynamoDB.

O que acontece com a mensagem está em `src/agent/shopping-agent.js`:

1. Carrega a conversa guardada, se for do mesmo cliente.
2. Passa a pergunta pelo guardrail, que bloqueia o que não pode e mascara dado pessoal.
3. Busca na base de conhecimento os trechos mais próximos da pergunta.
4. Monta o prompt com as regras da loja, o catálogo e os trechos.
5. Entrega tudo ao agente do Strands, que conversa com o Nova 2 Lite.
6. Confere a resposta, passa pelo guardrail de saída e guarda a conversa.

### 4. O modelo decide, o código executa

O Strands cuida do ciclo entre modelo e ferramentas: o modelo pede uma ferramenta, o código executa, o resultado volta para o modelo, até sair a resposta. São no máximo 6 chamadas ao modelo por mensagem, com limite de 20 segundos.

As ferramentas estão em `src/agent/tools.js`:

| Ferramenta              | O que faz                                                  | Muda algo?                 |
| ----------------------- | ---------------------------------------------------------- | -------------------------- |
| `buscar_pecas`          | Filtra o catálogo por preço, categoria ou palavra.         | Não                        |
| `calcular_total`        | Soma peças e quantidades.                                  | Não                        |
| `ver_carrinho`          | Mostra peças, quantidades e total.                         | Não                        |
| `adicionar_ao_carrinho` | Soma unidades de uma peça.                                 | Carrinho                   |
| `alterar_quantidade`    | Define a quantidade; zero tira a peça.                     | Carrinho                   |
| `fechar_pedido`         | Mostra o resumo e registra a compra depois da confirmação. | Pedido, só depois do botão |

O modelo informa apenas a peça e a quantidade. O preço sai do catálogo e a conta é feita pelo `CommerceService`, a mesma classe que atende a página do carrinho.

### 5. A conversa pausa no resumo

`fechar_pedido` lê o carrinho e chama o `interrupt` do Strands. O agente para no meio da ferramenta, e o estado dessa pausa é gravado na tabela `Conversations`. A tela recebe o resumo, com peças, total e os campos de nome, e-mail, telefone e observação.

Escrever "confirmo" não fecha a compra: a loja responde que é preciso preencher os dados e usar o botão. Se o cliente fizer outra pergunta, o agente responde e ele pode pedir para fechar de novo.

### 6. O botão registra o pedido

**Confirmar pedido** envia o id do resumo e os dados de contato. O agente recupera a pausa, e `fechar_pedido` roda de novo, agora com a confirmação:

1. Procura um pedido já gravado com esse id. Se existir, devolve o mesmo.
2. Lê o carrinho outra vez. Se ele não for o que o cliente conferiu, nada é gravado e aparece um resumo novo.
3. Chama `CommerceService.checkout`, que grava o pedido e limpa o carrinho em uma transação.
4. Encerra o turno com o número do pedido, sem chamar o modelo de novo.

Daí em diante, o pedido segue o caminho do Desafio 1: DynamoDB Streams, EventBridge, SQS e a Lambda que marca o pedido como recebido. A [sequência do checkout](../diagramas/fluxo-checkout-aws.svg) mostra essa parte.

## O que protege a compra

O modelo pode errar, a rede pode cair e o cliente pode clicar duas vezes. O código cobre estes casos:

| Situação                                               | O que acontece                                                        |
| ------------------------------------------------------ | --------------------------------------------------------------------- |
| O modelo tenta fechar sem confirmação                  | Só aparece o resumo. Sem o botão, nada é gravado.                     |
| O modelo diz que registrou um pedido que não existe    | A resposta é trocada pela situação real (`src/agent/claim-check.js`). |
| O modelo diz que pôs a peça, mas não usou a ferramenta | A resposta é trocada e mostra o carrinho verdadeiro.                  |
| O carrinho mudou em outra aba                          | Nada é gravado, e aparece um resumo novo.                             |
| O preço mudou com o resumo aberto                      | O valor antigo não é gravado, e aparece um resumo novo.               |
| Clique duplo no botão                                  | Sai um pedido só.                                                     |
| Queda logo depois de gravar                            | Confirmar de novo devolve o mesmo número.                             |
| Carrinho ou resumo de outra pessoa                     | É recusado, porque o dono vem do cookie.                              |

Os testes estão em `test/agent.test.js`, `test/claim-check.test.js` e `e2e/chat.spec.js`.

## Onde ficam os dados

| Dado                    | Onde fica                                       | Por quanto tempo          |
| ----------------------- | ----------------------------------------------- | ------------------------- |
| Carrinho                | Tabela `Carts`                                  | 7 dias                    |
| Conversa e pausa        | Tabela `Conversations`, com os últimos 8 turnos | 24 horas                  |
| Nome, e-mail e telefone | No pedido, na tabela `Orders`                   | Enquanto o pedido existir |

Os dados de contato vão do formulário para o pedido. Eles não entram no texto enviado ao modelo nem na conversa guardada.

## Infraestrutura

A stack é a `TrezeAgenteCompras`, em CDK, separada da stack do Desafio 2. O runtime do agente está em `infra/lib/shopping-agent.ts`, e o pacote sai de `scripts/build-lambda.mjs`.

- **O agente** lê o catálogo, lê e grava carrinhos, pedidos e conversas, consulta a base, chama o Nova 2 Lite e aplica o guardrail. Não pode apagar tabelas, carrinhos nem pedidos.
- **Os prazos** são encaixados: 20 segundos para o agente, 26 para a chamada da Lambda e 29 para a API. Assim o cliente recebe uma mensagem clara, não uma conexão cortada.

## Escolhas do projeto

- **AgentCore Runtime no lugar de outra Lambda.** O enunciado pede o AgentCore, e ele separa o agente da API: cada parte tem suas permissões e pode mudar sem a outra.
- **JavaScript no agente.** A loja já era em Node.js. Com o Strands em JavaScript, as ferramentas usam o código do carrinho e do pedido em vez de repetir as regras em outra linguagem.
- **Formulário para o contato.** O guardrail mascara e-mail e telefone na conversa. Com o formulário, o pedido recebe o dado certo e o modelo não vê nada.
- **Botão para confirmar.** Uma frase como "ok, pode ser" é ambígua. O clique está preso a um resumo exato.
- **Conversa no DynamoDB, sem o AgentCore Memory.** A tabela já existia no Desafio 2 e guarda também a pausa do agente.
- **Compra sem cadastro.** O cookie separa um visitante do outro. O limite é que limpar os cookies ou trocar de aparelho começa outra sessão; o pedido ainda pode ser consultado por número e e-mail. Login com o Cognito faria sentido junto com pagamento ou endereço salvo.

## O que foi testado e o que falta

Os testes rodam a compra inteira com o Strands de verdade, o código da loja e um banco em memória. O modelo é de roteiro (`src/agent/scripted-model.js`): ele pede a ferramenta que o teste manda, inclusive as erradas. Isso prova as regras da compra, mas não mede como o Nova 2 Lite conversa.

Falta publicar a stack e medir na AWS:

- se o Nova 2 Lite escolhe a ferramenta certa em conversas livres, com `node scripts/avaliar-chat.mjs https://SEU-DOMINIO`;
- o tempo de resposta, inclusive na primeira mensagem de uma sessão;
- o custo por compra, hoje só [estimado](custos/README.md).

Outros limites: a loja não cobra nem calcula frete, e o chat não consulta pedidos antigos.

## Para continuar lendo

- [README](../README.md): como rodar, testar e publicar, com o prompt completo do agente.
- [Busca semântica e assistente](assistente.md): base de conhecimento, limites e como desligar o Bedrock.
- [Guia da AWS](guia-aws.md): cada serviço e onde procurar quando algo falha.
