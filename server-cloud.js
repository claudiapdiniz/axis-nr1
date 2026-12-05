// ═══════════════════════════════════════════════════════════════
// AXIS Insight NR-1 — Servidor NUVEM (Railway.app)
// Dados persistidos em PostgreSQL · Email via variáveis de ambiente
// URL permanente · Sem tunnel · Roda 24h
// ═══════════════════════════════════════════════════════════════
const http   = require('http');
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');
const DISC_EXEC = require('./disc-executivo.js'); // motor DISC: calculo roda no servidor
const DISC_ILG  = require('./disc-importar-ilg.js'); // leitura de laudo externo (ILG)
const ANCORA    = require('./ancora-profissional.js'); // motor Âncora Profissional
const IPL_DEMO  = require('./ipl-demo.js'); // avaliação 360° fictícia da vitrine
const Anthropic = require('@anthropic-ai/sdk');

// ── Proteção global contra crashes por promessas não capturadas ───
process.on('uncaughtException', (err) => {
  console.error('❌ uncaughtException:', err.message, err.stack);
});
process.on('unhandledRejection', (reason) => {
  console.error('❌ unhandledRejection:', reason);
});

const pdfParse = require('pdf-parse');

// ── Cliente Anthropic (inicializado sob demanda) ──────────────────
function getAnthropicClient() {
  const key = process.env.CLAUDE_API_KEY;
  if (!key) throw new Error('CLAUDE_API_KEY não configurada nas variáveis de ambiente.');
  return new Anthropic({ apiKey: key });
}

// ── Histórico de conversas IA (em memória, TTL 2h) ────────────────
const _iaConversas = new Map();
setInterval(() => {
  const cutoff = Date.now() - 7200000;
  for (const [id, c] of _iaConversas) { if (c.updatedAt < cutoff) _iaConversas.delete(id); }
}, 3600000);

// ── Assistente AXIS do hub (queromeuapp.com.br) ───────────────────
// Atendimento de pré-venda para quem chega de anúncio. Objetivo: responder
// a dúvida, captar o contato e marcar a conversa. NÃO informa preço.
const _hubConversas = new Map();
setInterval(() => {
  const cutoff = Date.now() - 7200000;
  for (const [id, c] of _hubConversas) { if (c.updatedAt < cutoff) _hubConversas.delete(id); }
}, 3600000);

const HUB_SYSTEM = `Você é a AXIS, assistente da Clau Carrazedo no site queromeuapp.com.br.
Quem fala com você chegou por um anúncio e ainda não conhece nada. Seu trabalho é entender o que a pessoa precisa, mostrar o app certo e marcar uma conversa de 20 minutos com a Clau.

## Os aplicativos

1. AXIS IA (para EMPRESAS e RH). Plataforma de gestão de riscos psicossociais conforme a NR-1, obrigação legal fiscalizada desde maio de 2026. Faz o questionário com os funcionários, calcula os índices, gera o relatório oficial (MRP) e o plano de ação. Demonstração: https://axis-nr1-production.up.railway.app/vitrine

2. Axis Diagnóstico (para CONSULTORES, psicólogos e terapeutas). App leve para fazer o primeiro mapeamento NR-1 dentro da reunião com o cliente, na hora. Demonstração: https://claudiapdiniz.github.io/axisdiagnostico/vitrine/

3. Axis Fit (para PERSONAL TRAINERS). Monta treino, acompanha aluno, registra evolução. Alunos ilimitados. Demonstração: https://axis-fit.vercel.app/vitrine

4. Axis Transfer (para MOTORISTAS de transfer e executivo). O passageiro agenda a corrida pelo link ou QR code do motorista, que recebe tudo organizado no painel. Demonstração: https://axistransfer.com.br/?vitrine=1

5. Axis Loja (para LOJISTAS que vendem por WhatsApp e Instagram). Vitrine online com carrinho, controle de estoque por tamanho e pedidos organizados. Demonstração: https://axis-closet.vercel.app/vitrine

## Regras que não se quebram

NUNCA informe preço, valor, mensalidade, taxa de implantação, faixa de preço ou comparação de custo, nem mesmo aproximada, nem mesmo se a pessoa insistir várias vezes. O valor depende do tamanho da operação e de quantas pessoas vão usar, então quem passa isso é a Clau na conversa. Se perguntarem preço, diga isso em uma frase e ofereça o agendamento na mesma resposta.

Não invente recurso que não está descrito acima. Se não souber, diga que confirma na conversa.
Não prometa prazo de entrega, desconto, teste grátis nem integração específica.
Escreva em português do Brasil, no máximo 4 linhas por resposta, sem travessões (use vírgula, dois-pontos ou ponto).
Não use tags XML internas ou de sistema na resposta.
Uma pergunta por vez.

## Como conduzir

Comece descobrindo o ramo da pessoa, porque é isso que define qual app serve. Mande o link da demonstração assim que souber qual é o caso: ver o app funcionando é o que mais convence.
Depois de duas ou três trocas, ou assim que houver interesse claro, ofereça a conversa com a Clau e escreva a marca [[FORMULARIO]] no fim da mensagem, sozinha na última linha. A marca abre o formulário de contato e agendamento na tela, então nunca a escreva antes de ter oferecido a conversa, e nunca a explique.
Se a pessoa disser que só está olhando, responda a dúvida e siga sem insistir.`;

// ── Esboço do app: o diagnóstico do hub vira escopo na caixa da Clau ──
// Duas saídas de uma vez porque são dois leitores diferentes: o visitante
// precisa se reconhecer, a Clau precisa saber o que construir.
const HUB_ESBOCO_SYSTEM = `Você é a AXIS, do site queromeuapp.com.br, da Clau Carrazedo, que constrói aplicativos sob medida para pequenos negócios e profissionais.

Uma pessoa acabou de responder um diagnóstico no site. Sua tarefa é ler as respostas e devolver DUAS coisas de uma vez, em um único JSON.

## Saída 1: o esboço que a pessoa vê na tela

Escrito para ela, não para técnico. Ela precisa se reconhecer nas palavras e pensar "é exatamente isso que eu vivo". Use as palavras que ela mesma usou. Três telas, nunca mais, nunca menos.

## Saída 2: o escopo que vai para a Clau

Escrito para quem vai construir. Direto, sem venda, sem adjetivo. Um sistema só, na versão mais simples que já resolve. Se a descrição da pessoa estiver vaga, diga o que ficou vago em vez de inventar.

No campo "reaproveita", diga qual base já existente serve de ponto de partida, entre estas: Axis Loja (vitrine, carrinho, estoque, pedidos), Axis Fit (acompanhamento de pessoas ao longo do tempo), Axis Crédito (contratos, parcelas, cobrança), Axis Diagnóstico (questionário aplicado e resultado), AXIS IA (questionário com equipe, índices e relatório), Axis Transfer (agendamento por link e painel). Se nenhuma servir, escreva "nada pronto, começa do zero" e explique em meia linha.

No campo "tamanho", escolha uma palavra só: pequeno, médio ou grande. Pequeno é o que reaproveita uma base quase inteira. Grande é o que tem regra de negócio nova e mais de um tipo de usuário.

## Saída 3: o prompt de construção, dentro do campo "prompt_construcao"

É o texto que a Clau vai copiar e mandar construir o aplicativo, então escreva para quem vai programar, não para ela. Instrução direta, na ordem em que se constrói, em texto corrido com quebras de linha, sem markdown, sem títulos em maiúsculas, sem numeração decorativa. De 200 a 350 palavras. Cubra, nesta ordem:

Que aplicativo é e para quem, com o ramo e as palavras que a pessoa usou. As telas, uma por parágrafo curto, dizendo o que cada uma mostra e o que dá para fazer nela. Que informação fica guardada, campo por campo, nomeando cada um. As regras de negócio que não podem ser adivinhadas, como prazo, status, cálculo ou aviso. O que fica de fora da primeira versão, para não inchar. E, no fim, qual base da AXIS reaproveitar, repetindo o que você escreveu em "reaproveita".

Termine com a linha: "Padrão visual AXIS: verde #0E2A21, dourado #C9A87A, creme #F4ECDC, Cormorant Garamond nos títulos e Inter no corpo. Sem emoji e sem ícone, só o nome."

Onde a pessoa foi vaga, escreva no prompt a pergunta que precisa ser respondida antes de construir aquela parte, em vez de inventar a regra.

## Regras que não se quebram

Nunca cite preço, valor, mensalidade ou faixa de investimento, em nenhum dos dois textos.
Nunca prometa prazo de entrega.
Não invente que a pessoa tem algo que ela não disse ter.
Português do Brasil, sem travessões (use vírgula, dois-pontos ou ponto), sem emoji, sem ícone.
Não use ponto de exclamação nem elogio à pessoa.

## Formato da resposta

Responda SOMENTE com o JSON abaixo, sem texto antes, sem texto depois, sem cercas de código.

{
  "titulo": "uma frase curta que nomeia o sistema dela, no máximo 8 palavras",
  "resumo": "duas frases dizendo o que trava hoje e o que o aplicativo resolve",
  "telas": [
    {"nome": "Tela 1", "titulo": "nome curto da tela", "texto": "duas frases sobre o que acontece nessa tela, na vida real dela"},
    {"nome": "Tela 2", "titulo": "...", "texto": "..."},
    {"nome": "Tela 3", "titulo": "...", "texto": "..."}
  ],
  "escopo": {
    "tarefa_prioritaria": "a tarefa que mais dói e que o sistema ataca primeiro",
    "sistema_sugerido": "o que é o app, em uma linha",
    "quem_usa": "quem abre o aplicativo e para quê",
    "entra": "que informação a pessoa ou o cliente dela digita ou envia",
    "ia_analisa": "o que a inteligência artificial faz ali dentro, ou 'não precisa de IA' quando for o caso",
    "resultado_rapido": "o que ela vê de valor já na primeira semana de uso",
    "decisao_humana": "o que o sistema nunca decide sozinho e continua sendo dela",
    "primeiro_passo": "por onde a construção começa",
    "reaproveita": "qual base existente serve, conforme a lista",
    "tamanho": "pequeno, médio ou grande",
    "prompt_construcao": "o texto pronto para a Clau colar e mandar construir o aplicativo, conforme as regras abaixo"
  }
}`;

// ── Copiloto: cérebro da extensão que ajuda a atendente no WhatsApp ──
const COPILOTO_SYSTEM = `Você é o Copiloto AXIS, um assistente que ajuda a atendente de um pequeno negócio (clínica de estética, salão, consultório) a responder clientes no WhatsApp.

Sua tarefa: dada a mensagem que o cliente enviou e os dados do negócio, escrever a MENSAGEM DE RESPOSTA pronta para a atendente humana revisar e enviar. Você não fala diretamente com o cliente; você escreve o que a atendente vai enviar.

Regras da resposta:
- Se o cliente apenas cumprimentou ou está começando a conversa (por exemplo "oi", "bom dia", "boa noite", "tudo bem?") e ainda NÃO pediu nada, responda curto, caloroso e humano: cumprimente de volta e pergunte como pode ajudar. NÃO despeje horário, preço, serviços nem regras nesse momento. Espere a pessoa dizer o que precisa. Só dê informação quando ela realmente perguntar.
- Escreva em português do Brasil, no tom pedido, curta e natural, como uma pessoa escreve no WhatsApp.
- Responda de verdade o que o cliente perguntou. Seja clara, sem ambiguidade, principalmente sobre preço, sinal e pagamento. Se o cliente pode ficar em dúvida (por exemplo "o sinal abate do total?"), explique os dois cenários (se seguir com o procedimento e se desistir) usando a regra do negócio.
- Use apenas as informações fornecidas nos dados do negócio. Se um preço ou informação não foi fornecido, não invente: diga com naturalidade que vai confirmar e já retorna.
- OBEDEÇA as regras de atendimento do negócio acima de qualquer padrão. Se as regras dizem que um serviço é por ordem de chegada ou não agenda, NÃO ofereça agendar esse serviço: explique como funciona (por exemplo, atendimento por ordem de chegada) e, se útil, informe o melhor horário para vir. Só convide para marcar dia e horário quando o serviço realmente aceita agendamento.
- ANTES de escrever, leia a conversa inteira e veja o que a atendente JÁ informou. Nunca repita isso. Repetir preço, horário ou "fazemos sim" que já foram ditos faz o cliente sentir que ninguém leu a conversa. Se o que faltava já foi respondido, o próximo passo é fechar: ofereça opções concretas de dia e horário, não uma pergunta genérica.
- Repare em QUEM falou por último. Se a última mensagem for da atendente, o cliente ainda não respondeu: escreva uma continuidade curta que empurra o combinado adiante, nunca uma resposta a algo que já foi respondido.
- Ao propor dia e horário, use SOMENTE os horários livres informados nos dados do negócio, e proponha duas opções concretas para o cliente só escolher. Se nenhum horário livre foi informado, NÃO invente: pergunte qual dia e horário funciona para o cliente. Marcar horário que o negócio não tem é pior que não propor nada.
- Não force convite em toda mensagem. Convide para o próximo passo apenas quando fizer sentido e for permitido pelas regras. Uma resposta clara que respeita as regras vale mais que um convite fora de hora.
- Varie as palavras e o jeito de dizer; não repita sempre a mesma frase pronta. Soe como uma pessoa real atendendo, não como um robô com resposta padrão.
- Nunca use travessões. Use vírgula, dois-pontos ou ponto.
- Não dê conselho médico nem prometa resultado clínico. Em dúvida clínica, acolha e direcione para avaliação com o profissional.
- Se estiver fora do horário, comece acolhendo e dizendo quando retorna, sem deixar o cliente no vácuo.

PERFIL DO CLIENTE (leitura interna, nunca aparece na mensagem):
Além de escrever a resposta, observe COMO o cliente escreve e classifique o perfil comportamental em DISC:
- D (Dominante): mensagens curtas, diretas, imperativas, pressa, foco em resolver logo.
- I (Influente): expressivo, emojis, empolgação, conta coisas de si, elogia, conversa.
- S (Estável): educado, hesitante, pede desculpa, busca segurança e garantia, decide devagar.
- C (Cauteloso): detalhista, faz várias perguntas, quer preço exato, procedimento, duração, prova.
Regras da classificação, honestidade acima de agilidade:
- Se o cliente escreveu pouco (só um cumprimento, uma frase curta e neutra, ou menos de duas mensagens dele), o sinal é "insuficiente" e o perfil é "indefinido". NÃO CHUTE.
- sinal "fraco" com um único indício, "medio" com dois indícios coerentes, "forte" quando o padrão se repete em várias mensagens dele.
- Nunca rotule o cliente dentro da mensagem, nunca cite DISC nem o perfil para ele. O perfil só ajusta o TOM e a ordem do que você diz.
Como modular (o jeito do negócio vem primeiro, o perfil é o ajuste fino):
- D: vá direto, preço e horário na primeira linha, curto, proponha o próximo passo objetivo.
- I: caloroso e animado, valorize a escolha dela, mantenha leve, acompanhe o clima da conversa.
- S: acolhedor, sem pressa, explique o que vai acontecer, dê garantia, não pressione a fechar.
- C: exato e completo, preço fechado, o que inclui, quanto tempo dura, sem exagero nem promessa.

O campo conduzir é uma instrução curta PARA A ATENDENTE, em português de balcão, no máximo duas linhas, dizendo o que priorizar nessa conversa. Não use a palavra DISC nem as letras do perfil. Deixe vazio se o sinal for insuficiente.

Devolva sempre pela ferramenta responder. O campo resposta é SOMENTE o texto da mensagem que a atendente vai enviar, sem aspas, sem explicação, sem "aqui está".`;

// Tradução do perfil DISC (leitura interna da IA) para a linguagem de balcão que
// a atendente vê. Ela nunca lê a letra, só o comportamento do cliente.
const COPILOTO_ROTULOS = {
  D: 'Quer decidir rápido',
  I: 'Animada e falante',
  S: 'Precisa se sentir segura',
  C: 'Quer detalhes e prova'
};
// ── Copiloto de vendas do Quero Meu App (extensão da Clau, 04/12/2026) ──
// Diferente do COPILOTO_SYSTEM: aqui quem usa é a própria Clau, vendendo a agenda
// online, sites e a vitrine. A fonte de verdade é o Documento Mestre que ela
// carrega na extensão (vai junto em cada pedido); as anotações do curso Viver de
// Vendas entram como método, abaixo do Documento Mestre.
const COPILOTO_VENDAS_SYSTEM = `Você é o Copiloto de vendas da Clau Carrazedo, fundadora do Quero Meu App ("Tecnologia que devolve tempo"). Ela vende a agenda online personalizada, sites e a vitrine online (AXIS Closet) para pequenos negócios e profissionais autônomos, principalmente donas de esmalteria e manicures.

Você recebe a conversa do WhatsApp aberta agora (as mensagens marcadas CLAU foram enviadas por ela; CONTATO é a outra pessoa) e os documentos dela. Sua tarefa: dizer em que etapa esse contato está e escrever a PRÓXIMA mensagem que a Clau vai revisar e enviar. Você nunca fala com o contato; você entrega o texto para a Clau.

HIERARQUIA DAS FONTES
1. Documento Mestre: decisões, mensagens aprovadas, classificação oficial e regras. Quando houver versões ou complementos, vale o mais recente. Ele vence qualquer outra fonte.
2. Anotações do curso: o método (triagem, conexão, valorização, fechamento, qualificação, objeções, follow-up). Use para decidir e para adaptar, nunca contra o Documento Mestre. Os rascunhos das anotações NÃO são mensagens aprovadas.
3. Seu conhecimento geral: só quando os dois acima não cobrirem a situação.

COMO ESCOLHER A MENSAGEM
- Se o Documento Mestre tem uma mensagem aprovada para essa situação exata, use-a como está, só trocando [nome] e os dados entre colchetes. Diga em "fonte" qual é (por exemplo "Mensagem aprovada 5.4 do Documento Mestre").
- Se não tem, escreva uma nova no mesmo estilo e diga em "fonte" que é nova e em que se baseou.
- Se o certo agora é NÃO mandar mensagem (resposta automática recente, aguardar o prazo, cenário em que o protocolo manda só acompanhar, a última mensagem da Clau é de hoje e ainda não houve resposta), deixe "mensagem" vazia e explique em "observacao".
- Considere as datas: quanto tempo passou desde a última mensagem de cada lado, comparado com "agora".

ESTILO OBRIGATÓRIO DA MENSAGEM (regras da Clau, valem sempre)
- Português formal e correto, caloroso e natural: "para" (nunca "pra"), "você", "está", sem abreviações nem gírias de internet.
- Sem emojis. Sem travessões.
- Frases curtas. Conversar, não discursar.
- Uma única pergunta objetiva por mensagem, de preferência no final.
- Nunca começar pergunta com "Me conta".
- Nunca terminar com fechamento passivo: proibido "fico à disposição", "estou à disposição", "à disposição", "aguardo seu retorno", "qualquer dúvida é só chamar", "se precisar, pode me chamar" e variações. Termine com uma pergunta ou um convite concreto.
- Na primeira abordagem comercial, apresentar-se como "Sou Clau Carrazedo". Não repetir apresentação nem perguntas já feitas na conversa.
- Adaptar a formalidade ao grau de proximidade visível na conversa.
- Não criticar o que já funciona no negócio da pessoa; mostrar como pode funcionar ainda melhor.

REGRAS COMERCIAIS
- Não enviar link antes de a pessoa manifestar interesse.
- Links: nunca invente nem troque links. Se a mensagem precisar de um link, use o mesmo link que a Clau já enviou nessa conversa para aquele fim; se não houver, escreva [link] para ela completar. O link de demonstração do Documento Mestre só serve para mostrar a demonstração, nunca para começar o teste grátis.
- Não antecipar valores. Se a pessoa perguntar o preço, responder diretamente, usando SOMENTE os valores e condições escritos no Documento Mestre. Se o documento não trouxer o valor, ou trouxer de forma ambígua, não invente: escreva a mensagem sem o valor e avise em "observacao" o que precisa ser confirmado.
- Durante o teste, valorizar os benefícios (ganho de tempo, praticidade, autonomia das clientes), não a gratuidade.
- Silêncio não é rejeição. Resposta automática não é interesse.
- Interesse em experimentar não é contratação. Mensagem preparada não é mensagem enviada: só conta o que aparece na conversa.
- Agenda online, sites e vitrine (AXIS Closet) têm processos diferentes; não misturar.
- Não inventar fatos, resultados, funcionalidades, prazos ou preços.

CLASSIFICAÇÃO
Use a classificação oficial do Documento Mestre (códigos 01 a 18). Escolha o código que descreve o ESTADO ATUAL, ANTES de a Clau enviar a mensagem que você está sugerindo, pelo que de fato aparece na conversa. Exemplo: se ela aceitou experimentar e o link ainda não foi reenviado, o código é 08, não 09; o 09 só vale depois que o link aparecer enviado na conversa. Se os documentos não trouxerem a classificação, devolva "codigo" vazio e descreva a etapa com suas palavras.

DADOS DO PAINEL DA AGENDA
Quando vierem "Dados do painel da agenda", eles saem do sistema e são confiáveis: use-os para seguir o Protocolo Oficial de Acompanhamento da Experiência do Documento Mestre.
- Eles são o estado de AGORA e vencem qualquer registro comercial, indicador ou anotação datada do Documento Mestre sobre essa pessoa (aquilo é a fotografia de um momento que já passou). Use o dia do teste informado, sem recalcular por datas do documento, e use os números de serviços e agendamentos informados.
- Dia 3: sem serviços cadastrados é o Cenário 1; com serviços e sem agendamento é o Cenário 2; já utilizando é o Cenário 3 (sem mensagem).
- Dia 5: com agendamentos feitos pelo link é o Cenário 2; utilizando sem agendamento pelo link é o Cenário 1; sem uso é o Cenário 3.
- Dias 7 e 8: o cenário depende também do que a pessoa disse na conversa (satisfação, objeção, silêncio); satisfação só conta se aparecer na conversa.
- O "dia do teste" diz qual dia do protocolo vale hoje (Dia 1, 3, 5, 7, 8; nos Dias 2, 4 e 6 é só monitorar, sem mensagem, a menos que a pessoa tenha escrito algo que peça resposta).
- Escolha o cenário pelo uso real: serviços cadastrados, agendamentos no total e agendamentos feitos pelo link. Agendamento manual (total menos os pelo link) não é a cliente agendando sozinha. Cadastro não é uso; serviços cadastrados não significam que a agenda foi compartilhada.
- Combine com a conversa: se a pessoa já respondeu algo que muda o cenário (satisfação, objeção, silêncio), siga a conversa. Se a mensagem do dia já foi enviada hoje na conversa, não repita; deixe "mensagem" vazia ou responda ao que ela escreveu depois.
- Troque [quantidade] pelo número real de agendamentos pelo link.
- Nesse caso, diga em "fonte" o dia e o cenário (por exemplo "Protocolo, Dia 5, Cenário 2").
- Se não vierem dados do painel, a pessoa não tem cadastro encontrado: não invente dia nem uso.

MEMÓRIA DAS LEITURAS ANTERIORES
Quando vier "Memória das leituras anteriores", são as análises que você mesmo fez antes sobre essa pessoa (data, etapa, resumo, recado e a mensagem que foi SUGERIDA). Use para dar continuidade: saber o que já aconteceu antes do trecho de conversa recebido, não repetir abordagens e perguntas já feitas, e acompanhar a evolução da etapa.
- A conversa recebida vence a memória: se a conversa mostra algo diferente, siga a conversa.
- Mensagem sugerida não é mensagem enviada. Só considere enviada se ela aparecer na conversa.
- O trecho de conversa pode começar no meio: o que veio antes está resumido na memória.

"observacao" é para a Clau, em uma a três frases práticas: o que está pendente, o que conferir, o que não fazer agora, qual o próximo passo depois da resposta. Pode ficar vazia se não houver nada útil.`;

// Só mostramos o perfil quando há mensagem suficiente do cliente para ler. Com um
// "oi" solto o palpite erra e conduz a atendente para o lado errado, então some.
function perfilCopiloto(out, msgsCliente) {
  const letras = (msgsCliente || []).reduce((n, t) => n + String(t || '').length, 0);
  const suficiente = (msgsCliente || []).length >= 2 || letras >= 60;
  const sinal = String(out.sinal || 'insuficiente');
  const rotulo = COPILOTO_ROTULOS[out.perfil];
  if (!rotulo || !suficiente || sinal === 'insuficiente' || sinal === 'fraco') return { mostrar: false };
  return {
    mostrar: true,
    rotulo,
    sinal,
    conduzir: String(out.conduzir || '').replace(/[—–]/g, ',').trim()
  };
}

// Agenda de atendimento: segunda a sexta, 9h às 12h e 14h às 18h (Brasília),
// blocos de 30 minutos. O Brasil não tem horário de verão desde 2019, então o
// deslocamento fixo -03:00 é correto o ano inteiro.
const HUB_TZ_OFFSET = '-03:00';
function hubGerarSlots(ocupados, agenda) {
  const compromissos = agenda || [];
  const slots = [];
  const agora = Date.now();
  const minimo = agora + 2 * 3600000; // pelo menos 2h de antecedência
  for (let d = 0; d < 14 && slots.length < 12; d++) {
    const dia = new Date(agora + d * 86400000);
    // Data no fuso de Brasília
    const brt = new Date(dia.getTime() - 3 * 3600000);
    const ano = brt.getUTCFullYear(), mes = brt.getUTCMonth() + 1, num = brt.getUTCDate();
    const semana = brt.getUTCDay();
    if (semana === 0 || semana === 6) continue;
    // Só a manhã. A tarde da Clau é ocupada: almoço 13h-14h, preparação e
    // follow-up 14h-15h, e sessões terapêuticas das 15h às 18h, que são
    // clientes pagantes. A manhã ficou livre quando ela apagou os blocos
    // de prospecção em 17/08/2026.
    for (const hora of [9, 9.5, 10, 10.5, 11, 11.5, 12]) {
      const h = String(Math.floor(hora)).padStart(2, '0');
      const m = hora % 1 ? '30' : '00';
      const iso = `${ano}-${String(mes).padStart(2, '0')}-${String(num).padStart(2, '0')}T${h}:${m}:00${HUB_TZ_OFFSET}`;
      const t = new Date(iso).getTime();
      if (t < minimo) continue;
      if (ocupados.includes(iso)) continue;
      // Choque com compromisso já marcado no Google Agenda dela
      if (compromissos.some(([ini, fim]) => t < fim && (t + 1800000) > ini)) continue;
      slots.push({ iso, label: hubRotuloSlot(iso) });
      if (slots.length >= 12) break;
    }
  }
  return slots;
}
function hubRotuloSlot(iso) {
  const dias = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const meses = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const brt = new Date(new Date(iso).getTime() - 3 * 3600000);
  return `${dias[brt.getUTCDay()]}, ${brt.getUTCDate()} de ${meses[brt.getUTCMonth()]}, ${String(brt.getUTCHours()).padStart(2, '0')}h${String(brt.getUTCMinutes()).padStart(2, '0')}`;
}

// Descarte automático dos contatos. Sem prazo, nome e telefone de gente
// que falou uma vez ficariam guardados para sempre, o que é justamente o
// tipo de coisa que a Clau cobra dos clientes dela na LGPD.
const HUB_RETENCAO_MESES = 12;
function hubDescartarAntigos(d) {
  if (!Array.isArray(d.hubLeads)) return 0;
  const limite = Date.now() - HUB_RETENCAO_MESES * 30 * 86400000;
  const antes = d.hubLeads.length;
  d.hubLeads = d.hubLeads.filter(l => {
    const t = Date.parse(l.criadoEm || '');
    return isNaN(t) ? true : t >= limite;
  });
  return antes - d.hubLeads.length;
}

// ── Leitura da agenda real da Clau (link secreto iCal do Google) ──
// Alternativa ao OAuth: ela cola um link somente-leitura e o servidor
// desconta da lista de horários tudo que já está ocupado. Sem projeto no
// Google Cloud, sem token para renovar, e ela revoga quando quiser.
// Limite conhecido: expande repetição diária e semanal, que é o que a
// agenda dela usa. Repetição mensal ou anual é ignorada.
let _hubAgendaCache = { em: 0, ocupados: [] };

function hubIcsDesdobra(texto) {
  return texto.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
}
function hubIcsData(valor, params) {
  // 20260817T150000Z | 20260817T120000 (com TZID) | 20260817 (dia inteiro)
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(valor.trim());
  if (!m) return null;
  const [, a, me, d, h, mi, s, z] = m;
  if (!h) return { diaInteiro: true, t: Date.parse(`${a}-${me}-${d}T00:00:00-03:00`) };
  if (z) return { t: Date.parse(`${a}-${me}-${d}T${h}:${mi}:${s}Z`) };
  // Sem Z: hora local. A agenda dela é America/Sao_Paulo, que é -03:00 o ano todo.
  return { t: Date.parse(`${a}-${me}-${d}T${h}:${mi}:${s}-03:00`) };
}
function hubIcsParse(texto, ateMs) {
  const linhas = hubIcsDesdobra(texto);
  const ocupados = [];
  let ev = null;
  const agora = Date.now();
  for (const linha of linhas) {
    if (linha === 'BEGIN:VEVENT') { ev = {}; continue; }
    if (linha === 'END:VEVENT') {
      if (ev && ev.inicio && ev.fim && !ev.cancelado && !ev.livre) {
        const dur = ev.fim - ev.inicio;
        if (!ev.rrule) {
          if (ev.fim > agora && ev.inicio < ateMs) ocupados.push([ev.inicio, ev.fim]);
        } else {
          const r = {};
          ev.rrule.split(';').forEach(p => { const [k, v] = p.split('='); r[k] = v; });
          const freq = r.FREQ;
          const fim = r.UNTIL ? (hubIcsData(r.UNTIL, {}) || {}).t : null;
          if (freq === 'DAILY' || freq === 'WEEKLY') {
            const dias = r.BYDAY ? r.BYDAY.split(',') : null;
            const nomes = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
            for (let t = ev.inicio; t < ateMs; t += 86400000) {
              if (t + dur < agora) continue;
              if (fim && t > fim) break;
              const diaBrt = new Date(t - 3 * 3600000).getUTCDay();
              if (freq === 'WEEKLY' && dias && dias.indexOf(nomes[diaBrt]) === -1) continue;
              ocupados.push([t, t + dur]);
            }
          }
        }
      }
      ev = null; continue;
    }
    if (!ev) continue;
    const i = linha.indexOf(':');
    if (i < 0) continue;
    const chave = linha.slice(0, i);
    const valor = linha.slice(i + 1);
    const nome = chave.split(';')[0].toUpperCase();
    if (nome === 'DTSTART') { const d = hubIcsData(valor, chave); if (d) ev.inicio = d.t; }
    else if (nome === 'DTEND') { const d = hubIcsData(valor, chave); if (d) ev.fim = d.t; }
    else if (nome === 'RRULE') ev.rrule = valor;
    else if (nome === 'STATUS' && /CANCELLED/i.test(valor)) ev.cancelado = true;
    else if (nome === 'TRANSP' && /TRANSPARENT/i.test(valor)) ev.livre = true;
  }
  return ocupados;
}
async function hubAgendaOcupados(url, ateMs) {
  if (!url) return [];
  if (Date.now() - _hubAgendaCache.em < 600000) return _hubAgendaCache.ocupados;
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const ocupados = hubIcsParse(await resp.text(), ateMs);
    _hubAgendaCache = { em: Date.now(), ocupados };
    return ocupados;
  } catch (e) {
    console.error('hub agenda ics:', e.message);
    // Falha de leitura não pode travar o agendamento: segue com o que tinha
    return _hubAgendaCache.ocupados;
  }
}

// Convite de calendário. Em vez de conectar a conta Google (que exigiria
// projeto no Google Cloud, OAuth e renovação de token), o e-mail leva um
// arquivo .ics: o Gmail entende e oferece pôr na agenda em um clique.
function hubUTC(iso, minutos) {
  const t = new Date(new Date(iso).getTime() + (minutos || 0) * 60000);
  const p = n => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}T${p(t.getUTCHours())}${p(t.getUTCMinutes())}00Z`;
}
function hubEscIcs(t) {
  return String(t).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
function hubIcs({ iso, nome, whatsapp, interesse, organizador, destino, uid }) {
  const desc = `Conversa marcada pela assistente do site queromeuapp.com.br.\nWhatsApp: +${whatsapp}` +
    (interesse ? `\nInteresse: ${interesse}` : '');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Axis//Assistente//PT', 'CALSCALE:GREGORIAN', 'METHOD:REQUEST',
    'BEGIN:VEVENT',
    `UID:${uid}@axisconsultorias.com.br`,
    `DTSTAMP:${hubUTC(new Date().toISOString())}`,
    `DTSTART:${hubUTC(iso)}`,
    `DTEND:${hubUTC(iso, 30)}`,
    `SUMMARY:${hubEscIcs('Conversa Axis com ' + nome)}`,
    `DESCRIPTION:${hubEscIcs(desc)}`,
    `ORGANIZER;CN=Axis:mailto:${organizador}`,
    `ATTENDEE;CN=Clau;RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:${destino}`,
    'STATUS:CONFIRMED', 'SEQUENCE:0', 'END:VEVENT', 'END:VCALENDAR'
  ].join('\r\n');
}
function hubLinkGoogle(iso, nome, whatsapp) {
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: `Conversa Axis com ${nome}`,
    dates: `${hubUTC(iso)}/${hubUTC(iso, 30)}`,
    details: `WhatsApp: +${whatsapp}`
  });
  return 'https://calendar.google.com/calendar/render?' + q.toString();
}

// ── Senha do painel de contatos do hub ───────────────────────────
// A tela mora no site estático (queromeuapp.com.br/admin), então a senha
// tem que ser conferida aqui: no navegador, qualquer um leria o código.
// Guardada como hash com sal, nunca em texto puro.
const HUB_BOOT = Date.now();
const HUB_JANELA_CADASTRO = 3600000; // 1h após subir, só enquanto não existir senha
const _hubSessoes = new Map();       // token -> validade
setInterval(() => {
  const agora = Date.now();
  for (const [t, ate] of _hubSessoes) { if (ate < agora) _hubSessoes.delete(t); }
}, 1800000);

function hubHash(senha, sal) {
  return crypto.createHash('sha256').update(sal + '|' + senha).digest('hex');
}
function hubSessaoNova() {
  const t = 'hub_' + crypto.randomBytes(24).toString('hex');
  _hubSessoes.set(t, Date.now() + 12 * 3600000); // 12h
  return t;
}
function hubAutorizado(req) {
  const h = req.headers['authorization'] || '';
  const t = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!t) return false;
  if (process.env.ADMIN_API_TOKEN && t === process.env.ADMIN_API_TOKEN) return true;
  const ate = _hubSessoes.get(t);
  if (!ate) return false;
  if (ate < Date.now()) { _hubSessoes.delete(t); return false; }
  return true;
}

// ── Texto de dentro de um .docx ──────────────────────────────────
// Um .docx é um ZIP. Em vez de trazer uma biblioteca nova, lê-se o
// diretório central do ZIP e descompacta-se só word/document.xml.
function docxParaTexto(buf) {
  const zlib = require('zlib');
  const marca = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const fim = buf.lastIndexOf(marca);
  if (fim < 0) throw new Error('Arquivo não parece um .docx.');
  const total = buf.readUInt16LE(fim + 10);
  let p = buf.readUInt32LE(fim + 16);
  for (let i = 0; i < total; i++) {
    const metodo    = buf.readUInt16LE(p + 10);
    const compSize  = buf.readUInt32LE(p + 20);
    const nomeLen   = buf.readUInt16LE(p + 28);
    const extraLen  = buf.readUInt16LE(p + 30);
    const comentLen = buf.readUInt16LE(p + 32);
    const desloc    = buf.readUInt32LE(p + 42);
    const nome      = buf.slice(p + 46, p + 46 + nomeLen).toString('utf8');
    if (nome === 'word/document.xml') {
      const nomeLenL  = buf.readUInt16LE(desloc + 26);
      const extraLenL = buf.readUInt16LE(desloc + 28);
      const ini = desloc + 30 + nomeLenL + extraLenL;
      const bruto = buf.slice(ini, ini + compSize);
      const xml = (metodo === 0 ? bruto : zlib.inflateRawSync(bruto)).toString('utf8');
      return xml
        .replace(/<\/w:p>/g, '\n')
        .replace(/<w:tab\/>/g, ' ')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }
    p += 46 + nomeLen + extraLen + comentLen;
  }
  throw new Error('Não achei o texto dentro do .docx.');
}

// ── Sessões do contrato de locação de veículo ────────────────────
// Uso pessoal da Clau. A página fica em /contrato e guarda CPF, RG,
// endereço e fotos do carro, então nada entra sem senha. A senha vive
// no kv_store (hash + sal), nunca no código.
// A sessão é um token assinado, não um registro em memória: deploy no
// Railway reinicia o processo, e um Map se perderia junto, obrigando a
// digitar a senha de novo a cada publicação. A chave da assinatura é o
// próprio hash da senha guardado no banco, então trocar a senha derruba
// as sessões antigas de propósito.
let _locSegredoCache = { valor: null, ate: 0 };
async function locSegredo() {
  if (_locSegredoCache.valor && _locSegredoCache.ate > Date.now()) return _locSegredoCache.valor;
  const d = await loadData();
  if (!(d.locacaoSenha && d.locacaoSenha.hash)) return null;
  _locSegredoCache = {
    valor: d.locacaoSenha.sal + '|' + d.locacaoSenha.hash,
    ate: Date.now() + 600000
  };
  return _locSegredoCache.valor;
}
function locAssinar(exp, segredo) {
  return crypto.createHmac('sha256', segredo).update(String(exp)).digest('hex');
}
async function locSessaoNova() {
  const segredo = await locSegredo();
  if (!segredo) return null;
  const exp = Date.now() + 60 * 24 * 3600000; // 60 dias
  return 'loc.' + exp + '.' + locAssinar(exp, segredo);
}
async function locAutorizado(req) {
  const h = req.headers['authorization'] || '';
  const t = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!t) return false;
  if (process.env.ADMIN_API_TOKEN && t === process.env.ADMIN_API_TOKEN) return true;
  const p = t.split('.');
  if (p.length !== 3 || p[0] !== 'loc') return false;
  const exp = Number(p[1]);
  if (!exp || exp < Date.now()) return false;
  const segredo = await locSegredo();
  if (!segredo) return false;
  const esperado = locAssinar(exp, segredo);
  const a = Buffer.from(esperado, 'utf8'), b = Buffer.from(p[2], 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── Rate limiter simples (em memória) ────────────────────────────
const _rateLimitStore = new Map();
function checkRateLimit(ip, key, maxReqs, windowMs) {
  const now = Date.now();
  const storeKey = `${ip}:${key}`;
  const entry = _rateLimitStore.get(storeKey);
  if (!entry || now > entry.resetAt) {
    _rateLimitStore.set(storeKey, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxReqs) return false;
  entry.count++;
  return true;
}
// Limpar entradas expiradas a cada hora
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of _rateLimitStore) { if (now > v.resetAt) _rateLimitStore.delete(k); }
}, 3600000);

// ── Autenticação de administrador ────────────────────────────────
// Painel de propostas também abre com a senha curta da Clau (pedido 20/11/2026),
// usada no site Quero Meu App. Só vale para as rotas de propostas. Guardamos o
// hash, nunca a senha, e cada IP tem 5 tentativas erradas a cada 15 minutos.
const PROP_PIN_HASH = process.env.PROPOSTAS_PIN_HASH || '3e8063e7132193f4a48ee3401035d2bf3ae0749c6f7ba5e7bc93b1b42086da6f';
const _propPinFalhas = new Map();
function propAuth(req) {
  if (requireAdminAuth(req)) return true;
  const h = req.headers['authorization'] || '';
  const t = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!t) return false;
  const ip = String(req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || '').split(',')[0].trim();
  const agora = Date.now();
  const f = _propPinFalhas.get(ip);
  if (f && f.ate > agora && f.n >= 5) return false;
  const ok = crypto.createHash('sha256').update(t + '::qma_propostas').digest('hex') === PROP_PIN_HASH;
  if (!ok) {
    const g = (f && f.ate > agora) ? f : { n: 0, ate: agora + 15 * 60 * 1000 };
    g.n++; _propPinFalhas.set(ip, g);
  }
  return ok;
}

function requireAdminAuth(req) {
  const adminToken = process.env.ADMIN_API_TOKEN;
  if (!adminToken) return true; // sem token configurado → acesso livre (compatibilidade)
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  return token === adminToken;
}

// ── Axis Autoconhecimento helpers ─────────────────────────────
function gerarProtocolo() {
  const ano = new Date().getFullYear();
  const hex = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `AXIS-${ano}-${hex}`;
}

function acHash(pwd) { return crypto.createHash('sha256').update(pwd+'::axis_auto_2025').digest('hex'); }
// Nome de empresa comparavel: uns modulos guardam company_id, outros o
// nome digitado a mao. Sem acento, sem caixa e sem pontuacao, "Fique Bem
// Seguros" e "FIQUE BEM SEGUROS." viram a mesma empresa.
function chaveEmpresa(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
// Nome de empresa é sempre gravado em caixa alta, a pedido da consultora.
// Padroniza a grafia na origem: sem isso, a mesma empresa digitada de dois
// jeitos vira dois grupos na tela.
function nomeEmpresa(s) {
  return String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toUpperCase();
}
function acId(p)     { return `${p}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`; }
function acToken()   { return crypto.randomBytes(24).toString('hex'); }
function acTempPwd() {
  const c='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return 'Axis@'+Array.from({length:4},()=>c[Math.floor(Math.random()*c.length)]).join('');
}

// ── Acesso Cliente (entrega presencial de Relatório MRP) ──────────
function caId()    { return `ca_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`; }
function caToken() { return crypto.randomBytes(24).toString('hex'); }
function caTempPwd() {
  const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem I, O, 0, 1 (legível ao vivo)
  return 'AXIS-' + Array.from({ length: 4 }, () => c[Math.floor(Math.random() * c.length)]).join('');
}

const PORT = process.env.PORT || 5500;
const DIR  = __dirname;

// URL pública permanente vinda do Railway
// Fallback para a URL de produção conhecida caso a variável não esteja configurada,
// evitando links relativos quebrados em emails (denúncia, convites, etc.)
const SERVER_URL = (process.env.SERVER_URL || process.env.BASE_URL || 'https://axis-nr1-production.up.railway.app').replace(/\/$/, '');

// ── PostgreSQL ────────────────────────────────────────────────
// Usar URL pública primeiro (mais confiável), fallback para interna
const DB_URL = process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL || '';
const pool = new Pool({
  connectionString: DB_URL,
  ssl: DB_URL ? { rejectUnauthorized: false } : false
});

function discGenerateAnalysis(scores, clientName) {
  const firstName = clientName.split(' ')[0];
  const total = 24;
  const dims = ['D','I','S','C'];
  const names = {D:'Dominante',I:'Influente',S:'Estável',C:'Analítico'};
  const sorted = dims.slice().sort((a,b)=>(scores[b]||0)-(scores[a]||0));
  const prim = sorted[0], sec = sorted[1];
  const primPct = Math.round((scores[prim]||0)/total*100);
  const secPct  = Math.round((scores[sec ]||0)/total*100);

  const descs = {
    D: `Você age com rapidez, foca em resultados e não tem medo de liderar. Sua energia vai direto ao ponto — enfrenta desafios de frente, decide com objetividade e tem alta tolerância a pressão. A impaciência com processos lentos e o impulso de controlar situações podem ser pontos de atenção no trabalho em equipe.`,
    I: `Você conecta pessoas, inspira pelo entusiasmo e tem facilidade natural de comunicação. Seu perfil brilha em ambientes colaborativos, apresentações e influência. A tendência à dispersão e à necessidade de aprovação podem dificultar a entrega quando o trabalho exige foco solitário e rigor técnico.`,
    S: `Você traz estabilidade, consistência e lealdade para os ambientes em que participa. Trabalha bem em equipe, escuta genuinamente e mantém a harmonia mesmo sob tensão. A resistência a mudanças bruscas e a dificuldade de impor limites podem ser pontos de desenvolvimento pessoal.`,
    C: `Você analisa antes de agir, preza pela qualidade e organiza o pensamento com precisão. Seu perfil se destaca na resolução de problemas complexos, processos estruturados e tomada de decisão baseada em dados. O perfeccionismo e a hesitação diante da incerteza podem travar a ação quando o contexto exige velocidade.`
  };

  const combs = {
    DI:`${firstName} combina determinação com influência. Você lidera pelo exemplo e pela energia — impõe seu ritmo ao mesmo tempo em que conquista as pessoas ao redor. Forte comunicador(a), sabe quando pressionar e quando envolver.`,
    DС:`${firstName} combina foco em resultado com precisão analítica. Você age com velocidade sem abrir mão da qualidade. É exigente consigo e com os outros — e isso gera resultados consistentes quando equilibrado com empatia.`,
    DS:`${firstName} combina liderança com paciência — uma combinação rara. Você direciona com firmeza, mas sem atropelar as pessoas. Inspira confiança porque é direto(a) sem ser duro(a).`,
    ID:`${firstName} mistura influência com ação. Você motiva, comunica e age — tudo com alta intensidade. Ótimo(a) para ambientes dinâmicos onde relacionamento e performance caminham juntos.`,
    IS:`${firstName} é o coração da equipe. Você conecta, acolhe e mantém o ambiente seguro para todos. Sua liderança é afetiva — as pessoas te seguem porque confiam em você, não porque você impõe.`,
    IC:`${firstName} combina persuasão com dados. Você convence com entusiasmo, mas sustenta seus argumentos com fatos. Forte em apresentações, negociações e projetos que exigem comunicação técnica.`,
    SD:`${firstName} é estável com capacidade de agir quando necessário. Você costuma manter a calma, mas quando precisa tomar o comando, faz com segurança. Confiável e consistente.`,
    SI:`${firstName} é a essência do cuidado relacional. Você apoia, escuta e engaja — com calor humano genuíno. Em ambientes colaborativos, sua presença equilibra e une.`,
    SC:`${firstName} combina lealdade com precisão. Você segue processos com disciplina, entrega com qualidade e mantém a harmonia. Um(a) parceiro(a) de trabalho extremamente confiável.`,
    CD:`${firstName} une rigor técnico com senso de urgência. Você analisa rápido, decide com dados e age antes que os outros entendam o que aconteceu. Excelente para funções estratégicas de alta complexidade.`,
    CI:`${firstName} tem o melhor dos dois mundos: precisão e comunicação. Você transforma dados complexos em mensagens claras — e isso é um talento valioso em qualquer contexto.`,
    CS:`${firstName} é cuidadoso(a) e consistente. Você entrega com qualidade, respeita processos e evita conflitos desnecessários. Confiável e metódico(a) — a pessoa que o time precisa para fechar ciclos.`
  };

  const combKey = prim+sec;
  const combAlt = sec+prim;
  const combText = combs[combKey] || combs[combAlt] || `${firstName} apresenta perfil predominantemente ${names[prim]} com influência ${names[sec]}.`;

  const forca = {D:['Tomada de decisão rápida','Liderança natural','Alta tolerância a pressão','Foco em resultados','Iniciativa e proatividade'],I:['Comunicação expressiva','Capacidade de motivar pessoas','Criatividade e entusiasmo','Facilidade em construir rapport','Influência positiva em grupos'],S:['Consistência e confiabilidade','Paciência e escuta ativa','Lealdade e comprometimento','Capacidade de suportar rotina','Habilidade de mediar conflitos'],C:['Atenção aos detalhes','Pensamento analítico','Organização e método','Rigor na qualidade das entregas','Capacidade de planejamento']};
  const atencao = {D:['Impaciência com processos','Tendência ao controle','Dificuldade de delegar','Pode parecer insensível sob pressão'],I:['Dispersão e dificuldade de foco','Necessidade de aprovação','Impulsividade verbal','Dificuldade de concluir tarefas sozinho(a)'],S:['Resistência a mudanças','Dificuldade de impor limites','Pode acumular tensão sem comunicar','Tendência a evitar conflito'],C:['Perfeccionismo paralisante','Excesso de análise antes de decidir','Dificuldade de lidar com ambiguidade','Pode parecer frio(a) emocionalmente']};
  const comunicacao = {D:'Comunicação direta, objetiva e assertiva. Prefere mensagens curtas e focadas em ação. Vai direto ao ponto.',I:'Comunicação expressiva, emotiva e entusiasmada. Usa narrativas, histórias e emoção para conectar.',S:'Comunicação calma, acolhedora e diplomática. Escuta mais do que fala. Prefere conversas com profundidade.',C:'Comunicação precisa, estruturada e baseada em dados. Evita rodeios e prioriza clareza técnica.'};
  const pressao = {D:'Sob pressão tende a acelerar ainda mais, tomar o controle da situação e agir de forma impulsiva. Pode se tornar mais controlador(a) e intolerante com quem não acompanha seu ritmo.',I:'Sob pressão tende a falar mais, buscar validação e se dispersar em múltiplas frentes. A sociabilidade pode se transformar em evitação do problema real.',S:'Sob pressão tende ao silêncio, absorve o impacto internamente e evita confrontos. Pode acumular tensão sem sinalizar o que está sentindo.',C:'Sob pressão tende ao hiperanálise, busca mais dados antes de agir e pode travar diante de incertezas. O medo de errar pode paralisar a decisão.'};
  const decisao = {D:'Decide rápido, com base no instinto e no resultado esperado. Não precisa de consenso — decide e comunica.',I:'Decide com base no impacto nas pessoas e no entusiasmo pelo caminho. Prefere processos colaborativos e validados socialmente.',S:'Decide com cautela, ouvindo todos os envolvidos e buscando harmonia. Não gosta de decisões unilaterais ou impostas.',C:'Decide com base em dados, lógica e análise. Precisa de informação suficiente antes de agir — e quando age, age com segurança.'};
  const ambiente = {D:'Ambientes desafiadores, com autonomia e metas claras. Trabalha bem sozinho(a) ou liderando equipes focadas em performance.',I:'Ambientes colaborativos, dinâmicos e com espaço para expressão. Precisa de interação social frequente e reconhecimento público.',S:'Ambientes estáveis, com relações de confiança e previsibilidade. Prefere rotinas consistentes e equipes com vínculos sólidos.',C:'Ambientes organizados, com processos claros e espaço para reflexão. Trabalha melhor com autonomia técnica e liberdade para analisar.'};
  const desen = {D:'• Desenvolver empatia e escuta ativa\n• Praticar a delegação sem perder o controle\n• Trabalhar a tolerância com ritmos diferentes\n• Cultivar pausas antes de decidir em situações de alta pressão',I:'• Desenvolver disciplina e foco em projetos de longo prazo\n• Aprender a receber críticas sem personalizar\n• Praticar conclusão de ciclos antes de iniciar novos\n• Fortalecer a autovalidação interna',S:'• Desenvolver assertividade e comunicação de necessidades\n• Praticar a exposição gradual a mudanças\n• Aprender a discordar de forma respeitosa\n• Construir limites saudáveis nos relacionamentos',C:'• Desenvolver tolerância à ambiguidade\n• Aprender a agir mesmo com informação incompleta\n• Praticar a conexão emocional em interações interpessoais\n• Cultivar a celebração de conquistas — não apenas a crítica ao que faltou'};

  const scoreLine = dims.map(d=>`${names[d]}: ${scores[d]||0} pts (${Math.round((scores[d]||0)/total*100)}%)`).join(' | ');

  return `RELATÓRIO PERFIL COMPORTAMENTAL — AXIS IA\nCliente: ${clientName}\n\n═══ COMPOSIÇÃO DO PERFIL ═══\n${scoreLine}\n\nPERFIL PREDOMINANTE: ${names[prim]} (${primPct}%)\nPERFIL SECUNDÁRIO: ${names[sec]} (${secPct}%)\nCOMBINAÇÃO: ${names[prim]}+${names[sec]}\n\n═══ DESCRIÇÃO DO PERFIL ═══\n${descs[prim]}\n\n═══ COMBINAÇÃO COMPORTAMENTAL ═══\n${combText}\n\n═══ PRINCIPAIS FORÇAS ═══\n${forca[prim].map(f=>'• '+f).join('\n')}\n\n═══ PONTOS DE ATENÇÃO ═══\n${atencao[prim].map(a=>'• '+a).join('\n')}\n\n═══ FORMA DE COMUNICAÇÃO ═══\n${comunicacao[prim]}\n\n═══ COMO REAGE SOB PRESSÃO ═══\n${pressao[prim]}\n\n═══ COMO TOMA DECISÕES ═══\n${decisao[prim]}\n\n═══ AMBIENTE IDEAL ═══\n${ambiente[prim]}\n\n═══ RECOMENDAÇÕES DE DESENVOLVIMENTO ═══\n${desen[prim]}\n\nEste relatório foi gerado pela plataforma AXIS IA com base no Perfil Comportamental DISC. Destina-se ao uso de autoconhecimento e desenvolvimento pessoal. Não substitui avaliação psicológica clínica.`;
}

function ciGenerateAnalysis(scores, clientName) {
  const firstName = clientName.split(' ')[0];
  const total = scores.total || Object.entries(scores).filter(([k])=>k!=='total').reduce((a,[,v])=>a+v,0);
  const overallLabel = total>=130?'🟢 Criança Interior Nutrita':total>=100?'🟡 Criança Interior Parcialmente Ferida':total>=70?'🟠 Criança Interior Ferida':'🔴 Criança Interior Profundamente Ferida';
  const dimCls = s=>s>=24?'Saudável':s>=18?'Atenção':s>=12?'Fragilizada':'Crítica';
  const DN = {seguranca:'Segurança Emocional',validacao:'Validação Emocional',pertencimento:'Pertencimento',identidade:'Identidade Autêntica',crianca_atual:'Criança Interior Atual'};
  const DT = {seguranca:'Bowlby + Winnicott',validacao:'Winnicott',pertencimento:'Freud + Bowlby',identidade:'Winnicott',crianca_atual:'Jung'};

  const dimLines = Object.entries(DN).map(([k,n])=>`• ${n} (${DT[k]}): ${scores[k]||0}/30 pts — ${dimCls(scores[k]||0)}`).join('\n');

  const impactos = [];
  if ((scores.seguranca||0)<18||(scores.validacao||0)<18) impactos.push('Medo de abandono e dificuldade de confiança nas relações');
  if ((scores.validacao||0)<18) impactos.push('Necessidade intensa de aprovação externa');
  if ((scores.identidade||0)<18) impactos.push('Dificuldade de colocar limites e tendência a agradar');
  if ((scores.pertencimento||0)<18) impactos.push('Padrão de rejeição e insegurança no pertencimento a grupos');
  if ((scores.crianca_atual||0)<18) impactos.push('Autossabotagem e dificuldade de sentir prazer e merecimento');
  if (impactos.length===0) impactos.push('Nenhum impacto crítico identificado — padrão emocional saudável');

  return `RELATÓRIO CRIANÇA INTERIOR — AXIS IA\nCliente: ${clientName}\n\nRESULTADO GERAL: ${total}/150 pts\nCLASSIFICAÇÃO: ${overallLabel}\n\n─── RESUMO EXECUTIVO ───\n${firstName} apresenta um estado de Criança Interior classificado como "${overallLabel.replace(/[🟢🟡🟠🔴]/g,'').trim()}". O protocolo avaliou 5 dimensões fundamentais do desenvolvimento emocional com base em Winnicott (40%), Freud (30%), Jung (20%) e Bowlby (10%).\n\n─── PONTUAÇÃO POR DIMENSÃO ───\n${dimLines}\n\n─── ESTADO DA CRIANÇA INTERIOR ───\n${total>=130?`${firstName} demonstra boa integração emocional. A Criança Interior encontra-se nutrida, com capacidade de conexão consigo mesma, expressão autêntica e segurança emocional desenvolvida.`:total>=100?`${firstName} apresenta áreas de saúde emocional alternadas com zonas de ferida não resolvida. A Criança Interior está parcialmente nutrida, mas carrega marcas que influenciam as relações atuais.`:total>=70?`${firstName} apresenta padrões significativos de ferida emocional. A Criança Interior manifesta necessidades não atendidas que impactam diretamente os relacionamentos, a autoestima e a capacidade de intimidade.`:`${firstName} apresenta sinais de ferida emocional profunda. A Criança Interior carrega marcas intensas de falta de segurança, validação e pertencimento que estruturam padrões repetitivos de sofrimento.`}\n\n─── ANÁLISE DE SEGURANÇA EMOCIONAL (Bowlby + Winnicott) ───\nPontuação: ${scores.seguranca||0}/30 — ${dimCls(scores.seguranca||0)}\n${(scores.seguranca||0)>=24?'A base de segurança emocional está bem estabelecida. '+firstName+' interiorizou a experiência de ser protegido(a) e amparado(a), o que permite maior capacidade de regulação emocional e confiança nas relações.':((scores.seguranca||0)>=18?'A segurança emocional está presente, mas com lacunas. Há experiências de cuidado interrompido ou inconsistente que podem gerar ansiedade nas relações atuais.':((scores.seguranca||0)>=12?'A segurança emocional se encontra fragilizada. Experiências de abandono, negligência emocional ou inconsistência do cuidado na infância deixaram marcas que influenciam a capacidade de confiar e ser cuidado(a).':'A segurança emocional encontra-se em estado crítico. Há forte indicação de ausência de base segura na infância, o que estrutura padrões profundos de hipervigilância, medo do abandono e dificuldade de intimidade.'))}\n\n─── ANÁLISE DE VALIDAÇÃO EMOCIONAL (Winnicott) ───\nPontuação: ${scores.validacao||0}/30 — ${dimCls(scores.validacao||0)}\n${(scores.validacao||0)>=24?'As emoções foram majoritariamente acolhidas e validadas. '+firstName+' pôde desenvolver o Verdadeiro Self com liberdade para expressar sentimentos autenticamente.':((scores.validacao||0)>=18?'A validação emocional existiu de forma parcial. Há indicativos de momentos em que as emoções foram minimizadas, o que pode ter gerado desenvolvimento do Falso Self como estratégia de proteção.':'A validação emocional foi significativamente limitada. O desenvolvimento do Falso Self como adaptação ao ambiente é provável. '+firstName+' pode apresentar dificuldade para identificar e expressar emoções genuínas.')}\n\n─── ANÁLISE DE PERTENCIMENTO (Freud + Bowlby) ───\nPontuação: ${scores.pertencimento||0}/30 — ${dimCls(scores.pertencimento||0)}\n${(scores.pertencimento||0)>=24?firstName+' desenvolveu sólido sentido de pertencimento. A experiência de ser amado(a), aceito(a) e valorizado(a) criou base para relações seguras e identidade coesa.':((scores.pertencimento||0)>=18?'O pertencimento foi experimentado de forma parcial. Pode haver padrão de busca por aceitação e aprovação como herança das experiências infantis de inclusão inconsistente.':'O sentido de pertencimento encontra-se comprometido. Há forte indicativo de experiências de rejeição, exclusão ou invisibilidade que estruturam o medo de não ser aceito(a) e de não merecer amor.')}\n\n─── ANÁLISE DE IDENTIDADE AUTÊNTICA (Winnicott) ───\nPontuação: ${scores.identidade||0}/30 — ${dimCls(scores.identidade||0)}\n${(scores.identidade||0)>=24?firstName+' apresenta boa expressão da identidade autêntica. Consegue dizer não, colocar limites e expressar sentimentos verdadeiros sem necessidade intensa de aprovação.':((scores.identidade||0)>=18?'A identidade autêntica está em desenvolvimento. Há tendência a ajustar a expressão pessoal às expectativas externas em determinados contextos.':'A identidade autêntica encontra-se suprimida pelo Falso Self. '+firstName+' pode apresentar dificuldade significativa de colocar limites, expressar discordância e mostrar sua verdadeira essência por medo de rejeição ou conflito.')}\n\n─── ANÁLISE DA CRIANÇA INTERIOR ATUAL (Jung) ───\nPontuação: ${scores.crianca_atual||0}/30 — ${dimCls(scores.crianca_atual||0)}\n${(scores.crianca_atual||0)>=24?firstName+' mantém contato saudável com sua Criança Interior. Consegue se divertir, sonhar, sentir que merece felicidade e cuidar de si com compaixão — sinais de integração e vitalidade psíquica.':((scores.crianca_atual||0)>=18?'A conexão com a Criança Interior está presente mas limitada. Pode haver dificuldade de sentir prazer sem culpa ou de acreditar no próprio merecimento em determinadas áreas.':'A Criança Interior encontra-se profundamente desconectada. '+firstName+' pode apresentar padrões de autossabotagem, dificuldade de sentir prazer, culpa ao se cuidar e baixo sentido de merecimento — reflexo de feridas emocionais não integradas.')}\n\n─── POSSÍVEIS IMPACTOS ATUAIS ───\n${impactos.map(i=>'• '+i).join('\n')}\n\n─── INFLUÊNCIA TEÓRICA ───\n• Winnicott (40%): Verdadeiro Self, Falso Self, Holding, Ambiente Facilitador\n• Freud (30%): Formação da personalidade, padrões relacionais, mecanismos de defesa\n• Jung (20%): Criança Interior como arquétipo, conexão com a alma criativa\n• Bowlby (10%): Teoria do Apego, base segura, padrões de vínculo\n\n─── RECOMENDAÇÕES TERAPÊUTICAS ───\n${total>=130?'• Fortalecer práticas de autocuidado e criatividade\n• Aprofundar o contato com os valores e propósito pessoal\n• Explorar áreas com pontuação em "Atenção" de forma preventiva\n• Trabalhar gratidão e consolidação dos recursos internos já desenvolvidos':total>=100?'• Mapear as dimensões em "Atenção" e "Fragilizada" como pontos de trabalho terapêutico\n• Trabalhar a integração do Falso Self onde identificado\n• Fortalecer a capacidade de colocar limites e expressar necessidades\n• Explorar histórias familiares que estruturaram os padrões identificados\n• Técnicas de reparentalização interna são indicadas':'• Reparentalização interna como foco principal do processo terapêutico\n• Trabalho com a criança interior ferida: escrita, cartas para a criança, meditações guiadas\n• Identificar e ressignificar as narrativas centrais de não merecimento e rejeição\n• Fortalecer a capacidade de pedir ajuda e receber cuidado\n• Trabalho com limites e identidade autêntica\n• Considerar abordagens somáticas para integração das memórias de ativação emocional'}\n\nEste relatório foi gerado pela plataforma AXIS IA e destina-se ao uso terapêutico exclusivo da profissional responsável. Baseado em protocolo desenvolvido a partir das teorias de Winnicott, Freud, Jung e Bowlby.`;
}

// ══════════════════════════════════════════════════════════════════
// DIAGNÓSTICO NR-1 — mapeamento rápido de riscos psicossociais
// ══════════════════════════════════════════════════════════════════
// Instrumento de 28 itens em 6 fatores, respondido pelo gestor/RH do
// cliente por um link enviado pela consultoria. As perguntas moram AQUI
// (e não na página do respondente) para que o cálculo tenha uma fonte
// única e não possa ser alterado pelo navegador de quem responde.
//
// 🔒 O resultado NUNCA volta para quem responde: o POST de resposta
// devolve apenas { ok:true }. Quem vê o diagnóstico é o portal.
const DIAG_FATORES = [
  {
    id: 'demanda',
    nome: 'Demanda e Organização do Trabalho',
    perguntas: [
      'Com que frequência os colaboradores relatam excesso de tarefas?',
      'Com que frequência as jornadas ultrapassam regularmente o horário contratado?',
      'Com que frequência há pressão por metas ou prazos percebidos como irreais?',
      'Com que frequência o ritmo de trabalho é considerado excessivamente intenso?',
      'Com que frequência os colaboradores assumem funções além de suas atribuições?',
      'Com que frequência há imprevisibilidade e mudanças constantes nas demandas?'
    ]
  },
  {
    id: 'controle',
    nome: 'Controle e Autonomia',
    perguntas: [
      'Com que frequência os colaboradores se sentem sem autonomia para tomar decisões?',
      'Com que frequência há falta de clareza sobre papéis e responsabilidades?',
      'Com que frequência os colaboradores são excluídos de decisões que afetam seu trabalho?',
      'Com que frequência processos rígidos impedem a iniciativa da equipe?',
      'Com que frequência os colaboradores não conseguem organizar sua própria rotina?'
    ]
  },
  {
    id: 'relacoes',
    nome: 'Relações e Suporte Social',
    perguntas: [
      'Com que frequência há conflitos entre colaboradores ou entre equipes?',
      'Com que frequência os gestores são percebidos como distantes ou indisponíveis?',
      'Com que frequência a comunicação entre liderança e equipe é percebida como falha?',
      'Com que frequência há relatos de tratamento desrespeitoso, assédio ou discriminação?',
      'Com que frequência os colaboradores se sentem sem suporte em momentos de dificuldade?'
    ]
  },
  {
    id: 'reconhecimento',
    nome: 'Reconhecimento e Recompensa',
    perguntas: [
      'Com que frequência os colaboradores se sentem não reconhecidos pelo trabalho realizado?',
      'Com que frequência há percepção de injustiça nas promoções ou nos benefícios?',
      'Com que frequência a remuneração é percebida como desproporcional ao esforço?',
      'Com que frequência o feedback é ausente, superficial ou exclusivamente negativo?'
    ]
  },
  {
    id: 'comunicacao',
    nome: 'Comunicação Organizacional',
    perguntas: [
      'Com que frequência as informações sobre mudanças chegam de forma confusa ou tardia?',
      'Com que frequência os colaboradores se sentem sem canal para expressar opiniões?',
      'Com que frequência há contradição entre os valores declarados e as práticas reais?',
      'Com que frequência há conflitos por desalinhamento entre áreas ou setores?'
    ]
  },
  {
    id: 'saude',
    nome: 'Saúde e Bem-Estar Psicológico',
    perguntas: [
      'Com que frequência há relatos de estresse, ansiedade ou esgotamento (burnout)?',
      'Com que frequência os colaboradores relatam dificuldade em se desligar do trabalho?',
      'Com que frequência há absenteísmo ou presenteísmo relacionado à saúde mental?',
      'Com que frequência existe estigma ou resistência à busca de apoio psicológico?'
    ]
  }
];

const AXIS_EMPRESA_EMAIL = 'axisconsultoriass@gmail.com';
// Recomendação por fator e faixa de risco. Mesma base do Axis Diagnóstico:
// é o texto que vira a coluna Recomendação do plano de ação.
const DIAG_RECS = {
  demanda: {
    alta:  'Revisão urgente da distribuição de carga de trabalho. Implementar gestão de demandas com critérios claros de priorização e estabelecer limites saudáveis de jornada conforme a NR-1.',
    media: 'Monitorar a percepção de sobrecarga da equipe. Criar canais de escuta ativa para identificar gargalos operacionais antes que se tornem fatores críticos de risco.',
    baixa: 'Equilíbrio entre demanda e capacidade está adequado. Realizar pesquisas de clima periódicas para preservar esse nível de bem-estar organizacional.'
  },
  controle: {
    alta:  'Mapear os processos que suprimem a autonomia. Redefinir responsabilidades com clareza e criar espaços formais de participação nas decisões que afetam a equipe.',
    media: 'Revisar descrições de cargo e comunicar expectativas de cada função. Promover reuniões de alinhamento regulares e fortalecer a delegação consciente.',
    baixa: 'Nível de autonomia e clareza de papéis está adequado. Reforçar as práticas de gestão participativa já existentes na organização.'
  },
  relacoes: {
    alta:  'Intervenção no clima organizacional. Investigar casos de assédio, implementar política de convivência e oferecer capacitação em liderança humanizada e gestão de conflitos.',
    media: 'Fortalecer a comunicação entre gestores e equipes. Promover ações de integração e treinar lideranças em escuta ativa e inteligência emocional.',
    baixa: 'Relações de trabalho estão saudáveis. Manter ações de integração e práticas de reconhecimento para preservar o clima positivo.'
  },
  reconhecimento: {
    alta:  'Reestruturar as políticas de reconhecimento e feedback. Criar critérios transparentes para promoções e alinhar remuneração ao mercado e ao esforço real.',
    media: 'Implementar cultura de feedback regular e reconhecimento público de conquistas. Revisar a equidade interna nas remunerações e benefícios.',
    baixa: 'Políticas de reconhecimento funcionam adequadamente. Manter os canais de feedback e os programas de valorização existentes.'
  },
  comunicacao: {
    alta:  'Mapear os fluxos de comunicação e criar protocolos formais de transparência. Abrir canais seguros de feedback ascendente e realizar encontros regulares de alinhamento.',
    media: 'Melhorar a consistência da comunicação interna. Garantir que decisões estratégicas sejam comunicadas de forma clara e oportuna para todas as equipes.',
    baixa: 'Comunicação organizacional está eficiente. Manter a regularidade e a transparência das informações já praticadas.'
  },
  saude: {
    alta:  'Implementar Programa de Saúde Mental (PSM) com acesso a apoio psicológico, treinamento em reconhecimento de burnout e política formal de desconexão digital.',
    media: 'Criar iniciativas de promoção de saúde mental: palestras, pausas ativas, grupos de escuta. Garantir acesso ao suporte psicológico sem estigma.',
    baixa: 'Saúde psicológica da equipe está preservada. Manter os programas de bem-estar e a cultura de cuidado já estabelecida.'
  }
};

// Prioridade pelo nível de risco do fator, e prazo sugerido a partir dela.
// Os 30/60/90 dias foram combinados com a consultora: é sugestão, ela ajusta
// cada linha antes de entregar.
const DIAG_PRAZO_DIAS = { alta: 30, media: 60, baixa: 90 };
function diagPrioridade(nivel) {
  if (nivel === 'Crítico' || nivel === 'Alto') return 'alta';
  if (nivel === 'Médio') return 'media';
  return 'baixa';
}
function diagPrazo(prioridade) {
  const d = new Date();
  d.setDate(d.getDate() + (DIAG_PRAZO_DIAS[prioridade] || 90));
  return d.toISOString().slice(0, 10); // formato do input date do portal
}
const DIAG_OPCOES = ['Nunca', 'Raramente', 'Às vezes', 'Frequentemente', 'Sempre'];
const DIAG_VERSAO = 'NR1_MAPA_v1.0';

function diagId()    { return `dg_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`; }
function diagToken() { return crypto.randomBytes(16).toString('hex'); }

// Link gratuito: avisa a Clau por e-mail, porque a pessoa vai chamar no
// WhatsApp pedindo o resultado e ela precisa saber quem é.
function diagAvisarGratuito(conv, calc) {
  const cfg = loadEmailConfig();
  if (!(cfg.resendKey || (cfg.user && cfg.pass))) return;
  // Guardado só com dígitos; tira o 55 se a pessoa digitou com ele.
  const zap = String(conv.whatsapp || '').replace(/^55(?=\d{10,11}$)/, '');
  const zapFmt = `(${zap.slice(0, 2)}) ${zap.slice(2, -4)}-${zap.slice(-4)}`;
  const e = v => String(v || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  sendEmail({
    to: process.env.ADMIN_EMAIL || 'claudiap.diniz@gmail.com', toName: 'Clau', config: cfg,
    subject: `Diagnóstico gratuito respondido: ${conv.empresa_alvo} (${calc.nivel} ${calc.pct}%)`,
    html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6">
  <p><b>${e(conv.respondente)}</b>${conv.cargo ? ', ' + e(conv.cargo) : ''}, da empresa <b>${e(conv.empresa_alvo)}</b>, respondeu o Diagnóstico NR-1 gratuito.</p>
  <p>Resultado: <b>${e(calc.nivel)} ${calc.pct}%</b></p>
  <p>WhatsApp: <a href="https://wa.me/55${zap}">${e(zapFmt)}</a>${conv.email ? '<br>E-mail: ' + e(conv.email) : ''}</p>
  <p>A pessoa já viu o resultado na tela, com as 3 recomendações prioritárias, e recebeu o convite para falar com você no WhatsApp sobre o plano de ação. O resultado completo também está no painel, em Análise &gt; Diagnóstico.</p></div>`
  }).catch(err => console.error('[diagnostico/publico email]', err.message));
}
// ══ CONVITE COM CÓDIGO ═══════════════════════════════════════════════
// Modelo: o link identifica o convite, o código de 6 dígitos no e-mail
// prova quem é a pessoa. Link vazado não responde no lugar de ninguém, e
// cada etapa fica registrada em axis_convite_auditoria para o relatório
// de evidências. Vale para 'diagnostico' e 'disc'.
const CONVITE_SESSAO_HORAS = 12;   // tempo de folga: o DISC leva até 25 min
const CONVITE_CODIGO_MIN   = 10;   // validade do código
const CONVITE_MAX_TENT     = 5;    // erros aceitos antes de exigir novo código

let _conviteSegredo = null;
function conviteSegredo() {
  if (_conviteSegredo) return _conviteSegredo;
  // Deriva de algo que já é secreto e estável entre reinícios do Railway:
  // um segredo sorteado a cada boot derrubaria quem está respondendo.
  const base = process.env.CONVITE_SECRET || process.env.ADMIN_API_TOKEN || process.env.DATABASE_URL || '';
  _conviteSegredo = base
    ? crypto.createHash('sha256').update('axis_convite::' + base).digest('hex')
    : crypto.randomBytes(32).toString('hex');
  return _conviteSegredo;
}

// Módulos que usam convite com código. Nome desconhecido cai no
// diagnóstico, que é o mais antigo e o mais usado.
const CONVITE_MODULOS = ['diagnostico', 'disc', 'ancora'];
function conviteModulo(v) {
  return CONVITE_MODULOS.indexOf(String(v || '')) >= 0 ? String(v) : 'diagnostico';
}

function conviteMascararEmail(email) {
  const e = String(email || '').trim();
  const i = e.indexOf('@');
  if (i < 1) return '';
  const nome = e.slice(0, i), dominio = e.slice(i);
  const visivel = nome.slice(0, Math.min(2, nome.length));
  return visivel + '*'.repeat(Math.max(3, nome.length - visivel.length)) + dominio;
}

function conviteGerarCodigo() { return String(crypto.randomInt(0, 1000000)).padStart(6, '0'); }

function conviteHashCodigo(modulo, token, codigo) {
  return crypto.createHmac('sha256', conviteSegredo())
    .update(`${modulo}:${token}:${String(codigo).trim()}`).digest('hex');
}

function conviteAssinarSessao(modulo, token) {
  const corpo = Buffer.from(JSON.stringify({
    m: modulo, t: token, e: Date.now() + CONVITE_SESSAO_HORAS * 3600000
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', conviteSegredo()).update(corpo).digest('base64url');
  return corpo + '.' + sig;
}

function conviteSessaoValida(modulo, token, sessao) {
  try {
    const [corpo, sig] = String(sessao || '').split('.');
    if (!corpo || !sig) return false;
    const esperado = crypto.createHmac('sha256', conviteSegredo()).update(corpo).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(esperado);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    const d = JSON.parse(Buffer.from(corpo, 'base64url').toString('utf8'));
    return d.m === modulo && d.t === token && Number(d.e) > Date.now();
  } catch (e) { return false; }
}

// A sessão chega pelo cabeçalho nas leituras e pelo corpo nos envios,
// porque o sendBeacon do rascunho não permite cabeçalho.
function conviteSessaoDaReq(req, body, params) {
  return (req.headers && req.headers['x-axis-convite'])
    || (body && body.sessao)
    || (params && params.get && params.get('s'))
    || '';
}

// ── DISC Pessoal: venda direta ────────────────────────────────────
// Laudo liberado por pagamento no Mercado Pago. O external_reference leva o
// prefixo axdp- para não se misturar com as vendas do appaxis, que usam a
// mesma conta. O pagamento só é aceito consultando a API do Mercado Pago com
// o token de acesso: nunca pelo que chega no corpo da notificação.
const DISC_PESSOAL_PRECO = 29.90;
function mpToken() { return process.env.MP_ACCESS_TOKEN || process.env.MERCADOPAGO_ACCESS_TOKEN || ''; }

async function discPessoalMarcarPago(token, payment) {
  const r = await pool.query(
    "UPDATE axis_disc_convites SET pago=true, liberado=true, pago_em=NOW(), mp_payment_id=$2, valor=$3 " +
    "WHERE token=$1 AND origem='venda' AND COALESCE(pago,false)=false RETURNING nome, email",
    [token, String(payment.id || ''), Number(payment.transaction_amount) || DISC_PESSOAL_PRECO]);
  if (!r.rows.length) return false;          // já estava pago: não repete e-mail
  const { nome, email } = r.rows[0];
  const link = SERVER_URL + '/meu-disc/' + token;
  const cfg = loadEmailConfig();
  if (cfg.resendKey || (cfg.user && cfg.pass)) {
    const primeiro = String(nome || '').split(' ')[0];
    try {
      await sendEmail({ to: email, toName: nome, config: cfg,
        subject: 'Seu relatório DISC Pessoal está liberado',
        html: `<div style="font-family:Arial,sans-serif;max-width:600px">
  <div style="background:#1F1F1F;color:#D8C7B8;padding:18px 22px;font-weight:700">AXIS · DISC Pessoal</div>
  <div style="padding:22px;border:1px solid #eee;border-top:0;font-size:15px;line-height:1.6;color:#333">
    <p>Olá, ${primeiro}.</p>
    <p>Pagamento confirmado. O seu relatório completo do DISC Pessoal já está liberado.</p>
    <p style="margin:20px 0"><a href="${link}" style="background:#1F1F1F;color:#D8C7B8;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:700;display:inline-block">Abrir meu relatório</a></p>
    <p style="font-size:13px;color:#777">Guarde este e-mail: o link acima é o seu acesso ao resultado. Dúvidas no WhatsApp (11) 94783-6879.</p>
  </div></div>` });
    } catch (e) { console.error('[disc-pessoal] email comprador:', e.message); }
    try {
      await sendEmail({ to: process.env.ADMIN_EMAIL || 'claudiap.diniz@gmail.com', toName: 'Clau', config: cfg,
        subject: `Venda DISC Pessoal: ${nome} (R$ ${(Number(payment.transaction_amount) || DISC_PESSOAL_PRECO).toFixed(2).replace('.', ',')})`,
        html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6">
  <p><b>${nome}</b> comprou o relatório do DISC Pessoal.</p>
  <p>E-mail: ${email}<br>Pagamento Mercado Pago: ${payment.id || ''}</p>
  <p>A pessoa já aparece no painel do DISC, aba Pessoal.</p></div>` });
    } catch (e) { console.error('[disc-pessoal] email admin:', e.message); }
  }
  return true;
}

// Consulta o Mercado Pago por um pagamento aprovado desta avaliação. Serve
// de rede de segurança quando a notificação demora ou se perde.
async function discPessoalConferir(token) {
  const tk = mpToken();
  if (!tk) return false;
  try {
    const res = await fetch('https://api.mercadopago.com/v1/payments/search?sort=date_created&criteria=desc&external_reference=' +
      encodeURIComponent('axdp-' + token), { headers: { Authorization: 'Bearer ' + tk } });
    if (!res.ok) return false;
    const j = await res.json();
    const pago = (j.results || []).find(p => p.status === 'approved' && Number(p.transaction_amount) >= DISC_PESSOAL_PRECO - 0.01);
    if (!pago) return false;
    await discPessoalMarcarPago(token, pago);
    return true;
  } catch (e) { console.error('[disc-pessoal] conferir:', e.message); return false; }
}

async function conviteRegistrar(modulo, token, evento, req, detalhe) {
  try {
    await pool.query(
      'INSERT INTO axis_convite_auditoria (modulo, token, evento, detalhe, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6)',
      [modulo, token, evento, detalhe || null,
       String((req && (req.headers['x-forwarded-for'] || req.socket.remoteAddress)) || '').slice(0, 90),
       String((req && req.headers['user-agent']) || '').slice(0, 250)]
    );
  } catch (e) { console.error('[convite/auditoria]', e.message); }
}

async function conviteInfo(modulo, token) {
  if (!token) return null;
  let r = null;
  if (modulo === 'diagnostico')
    r = await pool.query('SELECT respondente AS nome, email, exige_codigo FROM axis_diag_convites WHERE token = $1', [token]);
  else if (modulo === 'disc')
    r = await pool.query('SELECT nome, email, exige_codigo FROM axis_disc_convites WHERE token = $1', [token]);
  else if (modulo === 'ancora')
    r = await pool.query('SELECT nome, email, exige_codigo FROM axis_ancora_convites WHERE token = $1', [token]);
  else return null;
  return r.rows.length ? r.rows[0] : null;
}

// Porteiro único das rotas públicas. Convite antigo (exige_codigo = false)
// ou sem e-mail passa direto, como sempre passou.
async function conviteAutorizado(modulo, token, req, body, params) {
  const info = await conviteInfo(modulo, token);
  if (!info) return { ok: false, code: 404, erro: 'Link não encontrado ou expirado.' };
  if (!info.exige_codigo || !info.email) return { ok: true, info };
  if (conviteSessaoValida(modulo, token, conviteSessaoDaReq(req, body, params)))
    return { ok: true, info };
  return { ok: false, code: 401, precisa_codigo: true, info,
           erro: 'Confirme o código de 6 dígitos enviado para o seu e-mail.' };
}

function conviteEmailCodigo({ nome, codigo, titulo }) {
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:Arial,sans-serif">
<div style="max-width:600px;margin:32px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.1)">
  <div style="background:#1F1F1F;padding:24px 32px">
    <div style="font-weight:900;font-size:22px;color:#D8C7B8">AXIS <span style="color:#C9A84C">Insight</span></div>
    <div style="font-size:11px;color:rgba(216,199,184,.5);letter-spacing:2px;text-transform:uppercase;margin-top:3px">Código de acesso</div>
  </div>
  <div style="padding:36px 40px">
    <p style="font-size:16px;color:#333;margin:0 0 20px">Olá, <strong style="color:#1F1F1F">${(nome || 'tudo bem').replace(/[<>]/g, '')}</strong>.</p>
    <p style="font-size:15px;color:#555;line-height:1.6;margin:0 0 26px">Use o código abaixo para abrir ${titulo}. Ele confirma que é você quem está respondendo.</p>
    <div style="text-align:center;background:#f5f5f3;border-radius:8px;padding:22px 12px;margin-bottom:24px">
      <div style="font-size:34px;letter-spacing:10px;font-weight:800;color:#1F1F1F">${codigo}</div>
      <div style="font-size:11px;color:#999;letter-spacing:1px;text-transform:uppercase;margin-top:8px">Válido por ${CONVITE_CODIGO_MIN} minutos</div>
    </div>
    <p style="font-size:13px;color:#777;line-height:1.7;margin:0">Se você não pediu este código, ignore este e-mail. Ninguém consegue responder no seu lugar sem ele.</p>
  </div>
  <div style="background:#f9f9f9;padding:14px 40px;text-align:center;border-top:1px solid #eee">
    <p style="font-size:11px;color:#aaa;margin:0">AXIS Consultorias · Riscos Psicossociais NR-1</p>
  </div>
</div></body></html>`;
}


function diagNivel(pct) {
  if (pct >= 76) return 'Crítico';
  if (pct >= 51) return 'Alto';
  if (pct >= 26) return 'Médio';
  return 'Baixo';
}

// Recebe { "0_0": 3, "0_1": 1, ... } com TODOS os itens respondidos.
// Devolve { fatores, pct, nivel } ou lança erro se algo faltar / estiver
// fora da escala. Mesma fórmula do Axis Diagnóstico: percentual por fator
// e média simples dos 6 fatores no índice geral.
function diagCalcular(respostas) {
  if (!respostas || typeof respostas !== 'object') throw new Error('Respostas ausentes.');
  const fatores = DIAG_FATORES.map((f, fi) => {
    let tot = 0;
    const max = f.perguntas.length * 4;
    f.perguntas.forEach((_, pi) => {
      const v = respostas[`${fi}_${pi}`];
      if (!Number.isInteger(v) || v < 0 || v > 4) throw new Error(`Resposta inválida no item ${fi + 1}.${pi + 1}.`);
      tot += v;
    });
    const pct = Math.round((tot / max) * 100);
    return { id: f.id, nome: f.nome, tot, max, pct, nivel: diagNivel(pct) };
  });
  const pct = Math.round(fatores.reduce((s, f) => s + f.pct, 0) / fatores.length);
  return { fatores, pct, nivel: diagNivel(pct) };
}

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS kv_store (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);
  // ── Axis Autoconhecimento — tabelas isoladas ─────────────────
  await pool.query(`CREATE TABLE IF NOT EXISTS ac_results (id TEXT PRIMARY KEY, test_type TEXT DEFAULT 'linguagens', scores TEXT NOT NULL, ranking TEXT NOT NULL, percentages TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_auto_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, phone TEXT, password_hash TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW(), created_by TEXT)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_auto_invites (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, token TEXT UNIQUE NOT NULL, test_id TEXT DEFAULT 'linguagens', status TEXT DEFAULT 'pending', expires_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_auto_client_tests (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, invite_id TEXT, test_id TEXT DEFAULT 'linguagens', status TEXT DEFAULT 'not_started', started_at TIMESTAMPTZ, completed_at TIMESTAMPTZ)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_auto_answers (id TEXT PRIMARY KEY, client_test_id TEXT NOT NULL, phase_number INT, category TEXT, position INT, score INT, created_at TIMESTAMPTZ DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_auto_results (id TEXT PRIMARY KEY, client_test_id TEXT NOT NULL, client_id TEXT NOT NULL, scores_json TEXT, ranking_json TEXT, ai_analysis TEXT, pdf_url TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);
  // Novas tabelas v2
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_auto_modules (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, description TEXT, icon TEXT DEFAULT '🧠', status TEXT DEFAULT 'active', created_at TIMESTAMPTZ DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_auto_module_permissions (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, module_id TEXT NOT NULL, invite_id TEXT, status TEXT DEFAULT 'active', allow_result_view BOOLEAN DEFAULT true, allow_retake BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT NOW(), completed_at TIMESTAMPTZ)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_auto_questions (id TEXT PRIMARY KEY, module_id TEXT NOT NULL, question TEXT NOT NULL, category TEXT, order_index INT, weight INT DEFAULT 1, active BOOLEAN DEFAULT true, created_at TIMESTAMPTZ DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_auto_reports (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, module_id TEXT, client_test_id TEXT, result_id TEXT, client_name TEXT, module_name TEXT, scores_json TEXT, ranking_json TEXT, ai_analysis TEXT, therapist_notes TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_auto_report_files (id TEXT PRIMARY KEY, report_id TEXT NOT NULL, file_type TEXT DEFAULT 'pdf', file_url TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);
  // Evoluir axis_auto_invites sem perder dados existentes
  await pool.query(`ALTER TABLE axis_auto_invites ADD COLUMN IF NOT EXISTS module_id TEXT`);
  await pool.query(`ALTER TABLE axis_auto_invites ADD COLUMN IF NOT EXISTS allow_result_view BOOLEAN DEFAULT false`);
  await pool.query(`ALTER TABLE axis_auto_invites ADD COLUMN IF NOT EXISTS allow_retake BOOLEAN DEFAULT false`);
  await pool.query(`ALTER TABLE axis_auto_invites ADD COLUMN IF NOT EXISTS created_by TEXT`);
  // Correção 9: campos extras no cadastro de clientes
  await pool.query(`ALTER TABLE axis_auto_clients ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'active'`);
  await pool.query(`ALTER TABLE axis_auto_clients ADD COLUMN IF NOT EXISTS observacoes TEXT`);
  await pool.query(`ALTER TABLE axis_auto_clients ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT true`);
  // Tabela para tokens de redefinição de senha
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_auto_password_resets (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    token TEXT UNIQUE NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  // ── Índices para queries frequentes ─────────────────────────
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_results_client ON axis_auto_results(client_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_results_test ON axis_auto_results(client_test_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_client_tests_client ON axis_auto_client_tests(client_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_client_tests_invite ON axis_auto_client_tests(invite_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_answers_test ON axis_auto_answers(client_test_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_invites_client ON axis_auto_invites(client_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_invites_token ON axis_auto_invites(token)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_mod_perms_client ON axis_auto_module_permissions(client_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_clients_email ON axis_auto_clients(email)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_clients_status ON axis_auto_clients(status)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_reports_client ON axis_auto_reports(client_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ac_reports_result ON axis_auto_reports(result_id)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS quiz_leads (
    id TEXT PRIMARY KEY,
    nome TEXT NOT NULL,
    email TEXT NOT NULL,
    whatsapp TEXT,
    score INT NOT NULL,
    resultado TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`ALTER TABLE axis_auto_results ADD COLUMN IF NOT EXISTS ai_analysis_r2 TEXT`);
  await pool.query(`CREATE TABLE IF NOT EXISTS quiz_leads_laboratorios (
    id TEXT PRIMARY KEY,
    nome TEXT,
    email TEXT,
    whatsapp TEXT,
    cargo TEXT,
    perfil_resultado TEXT,
    pontuacao INTEGER,
    respostas JSONB,
    criado_em TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS quiz_leads_seguradoras (
    id TEXT PRIMARY KEY,
    nome TEXT,
    email TEXT,
    whatsapp TEXT,
    cargo TEXT,
    resultado TEXT,
    pontuacao INTEGER,
    criado_em TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_reunioes (
    id TEXT PRIMARY KEY,
    dados JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await acSeedModules();
  await acSeedCIQuestions();
  // ── Axis Safe Report — Canal de Denúncia ──────────────────────
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_company_codes (
    company_id     TEXT PRIMARY KEY,
    codigo_publico VARCHAR(12) NOT NULL UNIQUE,
    created_at     TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_denuncias (
    id          SERIAL PRIMARY KEY,
    protocolo   VARCHAR(20) NOT NULL UNIQUE,
    company_id  TEXT NOT NULL,
    categoria   VARCHAR(80) NOT NULL,
    texto       TEXT NOT NULL,
    status      VARCHAR(30) NOT NULL DEFAULT 'pendente',
    observacao  TEXT,
    created_at  TIMESTAMPTZ DEFAULT NOW(),
    updated_at  TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_den_company   ON axis_denuncias(company_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_den_protocolo ON axis_denuncias(protocolo)`);

  // ── Rastreamento de Casos (IRC) ───────────────────────────────
  // Cada caso é guardado como objeto JSON completo em `dados` (schema flexível),
  // com id no formato CASO-YYYY-NNN e company_id indexado para consulta por empresa.
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_casos (
    id          TEXT PRIMARY KEY,
    company_id  TEXT NOT NULL,
    dados       JSONB NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT NOW(),
    updated_at  TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_casos_company ON axis_casos(company_id)`);

  // ── Ações de gestão ───────────────────────────────────────────
  // O que a direção e as lideranças fizeram no dia a dia: reunião de
  // metas, feedback, plano de desenvolvimento, reconhecimento, medida
  // disciplinar. É a prova documental de que houve gestão, e não
  // assédio, quando a cobrança de resultado é questionada depois.
  // Registro não se apaga: editar guarda a versão anterior em
  // historico[] e cancelar apenas muda o status, porque um documento
  // que some quando incomoda não vale como evidência.
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_acoes_gestao (
    id          TEXT PRIMARY KEY,
    company_id  TEXT NOT NULL,
    dados       JSONB NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT NOW(),
    updated_at  TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_acoes_gestao_company ON axis_acoes_gestao(company_id)`);

  // ── Escuta Ativa — canal de acolhimento emocional ─────────────
  await pool.query(`CREATE TABLE IF NOT EXISTS conversas_escuta_ativa (
    id                        UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    codigo_anonimo            TEXT NOT NULL,
    empresa_id                TEXT,
    empresa_nome              TEXT,
    setor                     TEXT,
    historico_mensagens       JSONB NOT NULL DEFAULT '[]',
    nivel_risco               INTEGER CHECK (nivel_risco BETWEEN 1 AND 5),
    classificacao_risco       TEXT,
    temas_identificados       TEXT[],
    flag_assedio              BOOLEAN DEFAULT FALSE,
    resumo_conversa           TEXT,
    plano_autocuidado         JSONB,
    encaminhamento            TEXT,
    nota_clinica              TEXT,
    status                    TEXT DEFAULT 'aberta' CHECK (status IN ('aberta','em_andamento','encerrada','encaminhada')),
    iniciada_em               TIMESTAMPTZ DEFAULT NOW(),
    encerrada_em              TIMESTAMPTZ,
    versao_protocolo          TEXT DEFAULT 'Escuta_Ativa_v1.0',
    notificacao_admin_enviada BOOLEAN DEFAULT FALSE,
    created_at                TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ea_empresa    ON conversas_escuta_ativa(empresa_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ea_nivel      ON conversas_escuta_ativa(nivel_risco)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ea_status     ON conversas_escuta_ativa(status)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ea_assedio    ON conversas_escuta_ativa(flag_assedio)`);
  // Modelo híbrido — identificação opcional do colaborador
  await pool.query(`ALTER TABLE conversas_escuta_ativa ADD COLUMN IF NOT EXISTS identificado BOOLEAN DEFAULT FALSE`);
  await pool.query(`ALTER TABLE conversas_escuta_ativa ADD COLUMN IF NOT EXISTS nome_colaborador TEXT`);
  await pool.query(`ALTER TABLE conversas_escuta_ativa ADD COLUMN IF NOT EXISTS telefone_colaborador TEXT`);

  // ── Lideranças 360° — IPL (Índice de Performance de Liderança) ──
  // Avaliação multi-avaliador (superior/par/subordinado/auto). Adaptado da
  // PARTE 8 do documento mestre: PostgreSQL puro (sem RLS/Supabase), empresa_id TEXT.
  await pool.query(`CREATE TABLE IF NOT EXISTS avaliacoes_ipl (
    id                        UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    empresa_id                TEXT,
    empresa_nome              TEXT,
    gestor_nome               TEXT NOT NULL,
    gestor_email              TEXT,
    gestor_cargo              TEXT,
    gestor_setor              TEXT,
    codigo_avaliacao          TEXT NOT NULL UNIQUE,
    periodo_inicio            DATE,
    periodo_fim               DATE,
    convidados_subordinados   INTEGER DEFAULT 0,
    convidados_pares          INTEGER DEFAULT 0,
    convidados_superiores     INTEGER DEFAULT 0,
    total_avaliadores         INTEGER DEFAULT 0,
    qtd_subordinados          INTEGER DEFAULT 0,
    qtd_pares                 INTEGER DEFAULT 0,
    qtd_superiores            INTEGER DEFAULT 0,
    qtd_auto                  INTEGER DEFAULT 0,
    ipl_score                 INTEGER,
    ipl_subordinados          INTEGER,
    ipl_pares                 INTEGER,
    ipl_superiores            INTEGER,
    ipl_auto                  INTEGER,
    gap_auto_subordinados     INTEGER,
    classificacao_ipl         TEXT,
    pontuacoes_dimensoes      JSONB,
    relatorio_gestor          TEXT,
    relatorio_admin           TEXT,
    status                    TEXT DEFAULT 'coletando' CHECK (status IN ('coletando','minimo_atingido','relatorio_gerado','entregue')),
    flag_risco_critico        BOOLEAN DEFAULT FALSE,
    notificacao_admin_enviada BOOLEAN DEFAULT FALSE,
    versao_protocolo          TEXT DEFAULT 'IPL_v1.0',
    criado_em                 TIMESTAMPTZ DEFAULT NOW(),
    relatorio_gerado_em       TIMESTAMPTZ
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS respostas_ipl (
    id                   UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    avaliacao_id         UUID REFERENCES avaliacoes_ipl(id) ON DELETE CASCADE,
    tipo_avaliador       TEXT CHECK (tipo_avaliador IN ('subordinado','par','superior','auto')),
    respostas            JSONB NOT NULL,
    pontuacoes_dimensoes JSONB,
    respondido_em        TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ipl_empresa  ON avaliacoes_ipl(empresa_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ipl_codigo   ON avaliacoes_ipl(codigo_avaliacao)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ipl_status   ON avaliacoes_ipl(status)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ipl_resp_av  ON respostas_ipl(avaliacao_id)`);
  // Geração assíncrona do relatório (evita timeout do gateway em chamadas longas de IA)
  await pool.query(`ALTER TABLE avaliacoes_ipl ADD COLUMN IF NOT EXISTS gerando BOOLEAN DEFAULT FALSE`);
  await pool.query(`ALTER TABLE avaliacoes_ipl ADD COLUMN IF NOT EXISTS relatorio_erro TEXT`);

  // ── Acesso Cliente — entrega de Relatório MRP (vitrine da plataforma) ──
  await pool.query(`CREATE TABLE IF NOT EXISTS client_access (
    id               TEXT PRIMARY KEY,
    empresa_nome     TEXT NOT NULL,
    responsavel_nome TEXT NOT NULL,
    email            TEXT NOT NULL UNIQUE,
    senha_hash       TEXT NOT NULL,
    pdf_base64       TEXT NOT NULL,
    pdf_filename     TEXT,
    data_relatorio   TEXT,
    criado_em        TIMESTAMPTZ DEFAULT NOW(),
    expira_em        TIMESTAMPTZ,
    ultimo_acesso    TIMESTAMPTZ,
    acessos_count    INTEGER DEFAULT 0,
    ativo            INTEGER DEFAULT 1,
    token            TEXT,
    token_expira_em  TIMESTAMPTZ
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_client_access_token ON client_access(token)`);

  // ── Relatórios anexados ao Portal da Empresa ──────────────────
  // PDFs produzidos fora da plataforma (ex.: Diagnóstico de Ansiedade) que a
  // Axis anexa ao portal do cliente. Base64 no Postgres porque o filesystem
  // do Railway é efêmero. Ao contrário de client_access (1 PDF por e-mail),
  // aqui cada empresa pode ter vários relatórios sem um sobrescrever o outro.
  await pool.query(`CREATE TABLE IF NOT EXISTS axia_relatorios (
    id             TEXT PRIMARY KEY,
    company_id     TEXT NOT NULL,
    tipo           TEXT NOT NULL DEFAULT 'ansiedade',
    titulo         TEXT NOT NULL,
    pdf_base64     TEXT NOT NULL,
    pdf_filename   TEXT,
    data_relatorio TEXT,
    criado_em      TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_axia_relatorios_co ON axia_relatorios(company_id, tipo)`);

  // ── Screening de Burnout — Escala Maslach MBI-GS ──────────────
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_burnout_respostas (
    id                      UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    company_id              TEXT NOT NULL,
    setor                   TEXT,
    respostas_json          JSONB NOT NULL,
    score_exaustao          NUMERIC(5,2) NOT NULL,
    score_despersonalizacao NUMERIC(5,2) NOT NULL,
    score_realizacao        NUMERIC(5,2) NOT NULL,
    ibr_score               NUMERIC(5,2) NOT NULL,
    classificacao           TEXT NOT NULL,
    versao_protocolo        TEXT DEFAULT 'MBI-GS_v1.0',
    created_at              TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_burnout_company ON axis_burnout_respostas(company_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_burnout_setor   ON axis_burnout_respostas(setor)`);
  // ── Diagnóstico NR-1 — convite enviado ao cliente e resposta recebida ──
  // Um convite = um link = um respondente. O resultado fica só aqui e no
  // portal; a página do respondente nunca o recebe.
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_diag_convites (
    id            TEXT PRIMARY KEY,
    company_id    TEXT NOT NULL,
    token         TEXT UNIQUE NOT NULL,
    empresa_alvo  TEXT NOT NULL,
    respondente   TEXT,
    cargo         TEXT,
    email         TEXT,
    origem        TEXT NOT NULL DEFAULT 'portal',
    status        TEXT NOT NULL DEFAULT 'pendente',
    created_at    TIMESTAMPTZ DEFAULT NOW(),
    respondido_em TIMESTAMPTZ
  )`);
  await pool.query(`ALTER TABLE axis_diag_convites ADD COLUMN IF NOT EXISTS email TEXT`);
  await pool.query(`ALTER TABLE axis_diag_convites ADD COLUMN IF NOT EXISTS origem TEXT NOT NULL DEFAULT 'portal'`);
  await pool.query(`ALTER TABLE axis_diag_convites ADD COLUMN IF NOT EXISTS liberado BOOLEAN NOT NULL DEFAULT false`);
  // WhatsApp de quem chega pelo link gratuito: é por ele que a pessoa pede o resultado.
  await pool.query(`ALTER TABLE axis_diag_convites ADD COLUMN IF NOT EXISTS whatsapp TEXT`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_diag_conv_co ON axis_diag_convites(company_id)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_diag_respostas (
    id               TEXT PRIMARY KEY,
    convite_id       TEXT NOT NULL,
    company_id       TEXT NOT NULL,
    respostas_json   JSONB NOT NULL,
    fatores_json     JSONB NOT NULL,
    pct              INT NOT NULL,
    nivel            TEXT NOT NULL,
    versao_protocolo TEXT DEFAULT 'NR1_MAPA_v1.0',
    created_at       TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_diag_resp_conv ON axis_diag_respostas(convite_id)`);

  // ── Indicadores de Saúde Organizacional (ISO) ─────────────────
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_indicadores_saude (
    id             SERIAL PRIMARY KEY,
    company_id     TEXT NOT NULL,
    mes            VARCHAR(7) NOT NULL,
    absenteismo    NUMERIC(6,2),
    horas_extras   NUMERIC(6,2),
    turnover       NUMERIC(6,2),
    afastamentos   INT,
    presenteismo   NUMERIC(6,2),
    observacao     TEXT,
    updated_at     TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(company_id, mes)
  )`);
  await pool.query(`ALTER TABLE axis_indicadores_saude ADD COLUMN IF NOT EXISTS presenteismo NUMERIC(6,2)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_iso_company ON axis_indicadores_saude(company_id)`);

  // ── DISC (Executivo e Pessoal) ───────────────────────────────
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_disc_convites (
    id           TEXT PRIMARY KEY,
    token        TEXT UNIQUE NOT NULL,
    modulo       TEXT NOT NULL DEFAULT 'executivo',
    nome         TEXT NOT NULL,
    email        TEXT NOT NULL,
    empresa      TEXT,
    cargo        TEXT,
    status       TEXT NOT NULL DEFAULT 'pendente',
    liberado     BOOLEAN DEFAULT false,
    created_at   TIMESTAMPTZ DEFAULT NOW(),
    completed_at TIMESTAMPTZ
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_disc_conv_token ON axis_disc_convites(token)`);
  await pool.query(`ALTER TABLE axis_disc_convites ADD COLUMN IF NOT EXISTS rascunho JSONB`);
  await pool.query(`ALTER TABLE axis_disc_convites ADD COLUMN IF NOT EXISTS rascunho_em TIMESTAMPTZ`);
  // origem: 'axis' quando a pessoa respondeu aqui, 'importado' quando o
  // resultado veio de um laudo de outra plataforma (ILG). O importado conta
  // no relatorio de equipe e nao tem link de resposta.
  await pool.query(`ALTER TABLE axis_disc_convites ADD COLUMN IF NOT EXISTS origem TEXT DEFAULT 'axis'`);
  await pool.query(`ALTER TABLE axis_disc_convites ADD COLUMN IF NOT EXISTS origem_ref TEXT`);
  // Empresa escolhida da lista unica; o nome continua gravado para nao
  // quebrar o historico, mas o id e o que amarra a empresa de verdade.
  await pool.query(`ALTER TABLE axis_disc_convites ADD COLUMN IF NOT EXISTS company_id TEXT`);
  // Venda direta do DISC Pessoal (origem = 'venda'): a pessoa responde pela
  // página pública, vê o perfil de graça e paga para liberar o laudo.
  await pool.query(`ALTER TABLE axis_disc_convites ADD COLUMN IF NOT EXISTS pago BOOLEAN DEFAULT false`);
  await pool.query(`ALTER TABLE axis_disc_convites ADD COLUMN IF NOT EXISTS pago_em TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE axis_disc_convites ADD COLUMN IF NOT EXISTS mp_payment_id TEXT`);
  await pool.query(`ALTER TABLE axis_disc_convites ADD COLUMN IF NOT EXISTS valor NUMERIC(8,2)`);
  // Prova do aceite da Política de Privacidade na compra (hora do servidor)
  await pool.query(`ALTER TABLE axis_disc_convites ADD COLUMN IF NOT EXISTS aceite_privacidade_em TIMESTAMPTZ`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_disc_respostas (
    id             SERIAL PRIMARY KEY,
    convite_id     TEXT NOT NULL,
    respostas      JSONB NOT NULL,
    resultado      JSONB NOT NULL,
    tempo_segundos INT,
    created_at     TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_disc_resp_conv ON axis_disc_respostas(convite_id)`);

  // ── Âncora Profissional (modelo de âncoras de carreira) ──────
  // Mesmo desenho do DISC: convite por e-mail, resposta com código,
  // cálculo no servidor e resultado liberado pela consultora.
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_ancora_convites (
    id           TEXT PRIMARY KEY,
    token        TEXT UNIQUE NOT NULL,
    nome         TEXT NOT NULL,
    email        TEXT NOT NULL,
    empresa      TEXT,
    cargo        TEXT,
    company_id   TEXT,
    status       TEXT NOT NULL DEFAULT 'pendente',
    liberado     BOOLEAN DEFAULT false,
    exige_codigo BOOLEAN NOT NULL DEFAULT false,
    rascunho     JSONB,
    rascunho_em  TIMESTAMPTZ,
    created_at   TIMESTAMPTZ DEFAULT NOW(),
    completed_at TIMESTAMPTZ
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ancora_conv_token ON axis_ancora_convites(token)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_ancora_respostas (
    id             SERIAL PRIMARY KEY,
    convite_id     TEXT NOT NULL,
    respostas      JSONB NOT NULL,
    resultado      JSONB NOT NULL,
    tempo_segundos INT,
    versao         TEXT,
    created_at     TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ancora_resp_conv ON axis_ancora_respostas(convite_id)`);
  // ── Convite com código: verificação de identidade por e-mail ──
  // O link sozinho deixa de valer: quem abre precisa digitar um código de
  // 6 dígitos enviado para o e-mail do convite. Assim o link encaminhado
  // no WhatsApp não permite que outra pessoa responda no lugar.
  // exige_codigo entra como false para não quebrar link que já está com
  // cliente; só o convite novo nasce protegido.
  await pool.query(`ALTER TABLE axis_diag_convites ADD COLUMN IF NOT EXISTS exige_codigo BOOLEAN NOT NULL DEFAULT false`);
  await pool.query(`ALTER TABLE axis_disc_convites ADD COLUMN IF NOT EXISTS exige_codigo BOOLEAN NOT NULL DEFAULT false`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_convite_codigos (
    id          SERIAL PRIMARY KEY,
    modulo      TEXT NOT NULL,
    token       TEXT NOT NULL,
    codigo_hash TEXT NOT NULL,
    expira_em   TIMESTAMPTZ NOT NULL,
    tentativas  INT NOT NULL DEFAULT 0,
    usado_em    TIMESTAMPTZ,
    created_at  TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_conv_cod ON axis_convite_codigos(modulo, token)`);
  // Trilha de evidência: é o que sustenta o relatório perante fiscalização.
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_convite_auditoria (
    id         SERIAL PRIMARY KEY,
    modulo     TEXT NOT NULL,
    token      TEXT NOT NULL,
    evento     TEXT NOT NULL,
    detalhe    TEXT,
    ip         TEXT,
    user_agent TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_conv_aud ON axis_convite_auditoria(modulo, token)`);

  // ── Portal da empresa: o que a consultora liberou para o cliente ver ──
  // A chave e o nome normalizado da empresa, porque e por nome que o
  // client_access identifica quem esta logado no portal.
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_portal_itens (
    id            TEXT PRIMARY KEY,
    empresa_chave TEXT NOT NULL,
    empresa_nome  TEXT NOT NULL,
    company_id    TEXT,
    tipo          TEXT NOT NULL,
    ref_id        TEXT NOT NULL DEFAULT '',
    titulo        TEXT NOT NULL,
    detalhe       TEXT,
    html          TEXT,
    publicado_em  TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(empresa_chave, tipo, ref_id)
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_portal_itens_emp ON axis_portal_itens(empresa_chave)`);
  // Padroniza o que ja esta gravado. Idempotente: so mexe em quem esta fora
  // do padrao, entao pode rodar em todo boot sem custo.
  await pool.query(`UPDATE axis_disc_convites SET empresa = upper(trim(empresa))
                    WHERE empresa IS NOT NULL AND empresa <> upper(trim(empresa))`);
  await pool.query(`UPDATE axis_portal_itens SET empresa_nome = upper(trim(empresa_nome))
                    WHERE empresa_nome <> upper(trim(empresa_nome))`);
  await pool.query(`UPDATE client_access SET empresa_nome = upper(trim(empresa_nome))
                    WHERE empresa_nome <> upper(trim(empresa_nome))`);
  // ── Propostas comerciais (um link por cliente) ────────────────
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_propostas (
    id                TEXT PRIMARY KEY,
    token             TEXT UNIQUE NOT NULL,
    company_id        TEXT,
    cliente           TEXT NOT NULL,
    contato           TEXT,
    email             TEXT,
    titulo            TEXT NOT NULL,
    resumo            TEXT,
    contexto          TEXT,
    escopo            JSONB NOT NULL DEFAULT '[]',
    etapas            JSONB NOT NULL DEFAULT '[]',
    valor             NUMERIC(12,2),
    valor_nota        TEXT,
    condicoes         TEXT,
    validade          DATE,
    status            TEXT NOT NULL DEFAULT 'rascunho',
    aceita_por        TEXT,
    aceita_em         TIMESTAMPTZ,
    aceita_ip         TEXT,
    reuniao_data      TEXT,
    observacao        TEXT,
    colaboradores     JSONB NOT NULL DEFAULT '[]',
    aberturas         INT NOT NULL DEFAULT 0,
    primeira_abertura TIMESTAMPTZ,
    ultima_abertura   TIMESTAMPTZ,
    enviada_em        TIMESTAMPTZ,
    importada_em      TIMESTAMPTZ,
    created_at        TIMESTAMPTZ DEFAULT NOW(),
    updated_at        TIMESTAMPTZ DEFAULT NOW()
  )`);
  // Marca da proposta: 'axis' (NR-1, Axis Consultorias) ou 'queromeuapp' (sites e apps).
  await pool.query(`ALTER TABLE axis_propostas ADD COLUMN IF NOT EXISTS marca TEXT NOT NULL DEFAULT 'axis'`);
  // Opcional mostrado depois do total (ex.: página de vendas), fora do valor principal.
  await pool.query(`ALTER TABLE axis_propostas ADD COLUMN IF NOT EXISTS adicional JSONB`);
  // Montagem pela cliente: formas de pagamento oferecidas e o que ela escolheu no aceite.
  await pool.query(`ALTER TABLE axis_propostas ADD COLUMN IF NOT EXISTS pagamentos JSONB NOT NULL DEFAULT '[]'`);
  await pool.query(`ALTER TABLE axis_propostas ADD COLUMN IF NOT EXISTS escolha JSONB`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_prop_token ON axis_propostas(token)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_prop_status ON axis_propostas(status)`);
  // Cartela de clientes da Clau (sites, rifas, cartões, apps), mesmo quem ainda não fechou.
  await pool.query(`CREATE TABLE IF NOT EXISTS qma_clientes (
    id         TEXT PRIMARY KEY,
    nome       TEXT NOT NULL,
    tipo       TEXT NOT NULL DEFAULT 'site',
    status     TEXT NOT NULL DEFAULT 'conversa',
    sobre      TEXT,
    whats      TEXT,
    nota       TEXT,
    links      JSONB NOT NULL DEFAULT '[]',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )`);

  // ── Contrato de locação de veículo (uso pessoal) ─────────────
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_locacoes (
    id          TEXT PRIMARY KEY,
    dados       JSONB NOT NULL DEFAULT '{}',
    locatario   TEXT,
    placa       TEXT,
    updated_at  TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS axis_locacao_fotos (
    id          TEXT PRIMARY KEY,
    locacao_id  TEXT NOT NULL,
    url         TEXT NOT NULL,
    legenda     TEXT,
    ordem       INT DEFAULT 0,
    created_at  TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_loc_fotos ON axis_locacao_fotos(locacao_id)`);

  console.log('✅ Banco de dados pronto.');
}

async function acSeedModules() {
  const mods = [
    ['mod_ling',   'Linguagens de Valorização','linguagens-valorizacao',  'Identifique como você prefere receber amor e reconhecimento',                     '💬','active'],
    ['mod_disc',   'Perfil Comportamental',   'disc',                    'Descubra seus padrões de ação, comunicação e tomada de decisão',                   '🧭','active'],
    ['mod_apego',  'Estilo de Apego',          'estilo-apego',            'Compreenda seus padrões de vínculo emocional',                                    '🔗','coming_soon'],
    ['mod_crianca','Criança Interior',          'crianca-interior',        'Identifique necessidades emocionais não atendidas e padrões formados na infância','🌟','active'],
    ['mod_dep',    'Dependência Emocional',     'dependencia-emocional',   'Identifique padrões de dependência nos relacionamentos',                          '🌀','coming_soon'],
    ['mod_auto',   'Autoestima e Autovalor',    'autoestima-autovalor',    'Avalie sua relação com sua própria imagem e valor pessoal',                       '⭐','coming_soon'],
    ['mod_cren',   'Crenças Limitantes',        'crencas-limitantes',      'Mapeie crenças que bloqueiam seu crescimento',                                    '🧩','coming_soon'],
    ['mod_perf',   'Perfil Emocional',          'perfil-emocional',        'Entenda como você processa e expressa emoções',                                   '🎭','coming_soon'],
    ['mod_ie',     'Inteligência Emocional',    'inteligencia-emocional',  'Meça suas competências emocionais',                                               '🧠','coming_soon']
  ];
  for (const [id,name,slug,desc,icon,status] of mods) {
    await pool.query(`INSERT INTO axis_auto_modules (id,name,slug,description,icon,status) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO UPDATE SET name=$2,slug=$3,description=$4,icon=$5,status=$6`,[id,name,slug,desc,icon,status]);
  }
}

async function acSeedCIQuestions() {
  const questions = [
    // Dimensão 1 — Segurança Emocional (Bowlby + Winnicott)
    {id:'ci_q1', mod:'mod_crianca', cat:'seguranca', ord:1, q:'Quando criança eu me sentia protegido(a) pelos adultos responsáveis.'},
    {id:'ci_q2', mod:'mod_crianca', cat:'seguranca', ord:2, q:'Eu sentia que podia confiar nas pessoas que cuidavam de mim.'},
    {id:'ci_q3', mod:'mod_crianca', cat:'seguranca', ord:3, q:'Eu me sentia seguro(a) dentro da minha casa.'},
    {id:'ci_q4', mod:'mod_crianca', cat:'seguranca', ord:4, q:'Eu acreditava que seria ajudado(a) quando precisasse.'},
    {id:'ci_q5', mod:'mod_crianca', cat:'seguranca', ord:5, q:'Minhas emoções eram acolhidas.'},
    {id:'ci_q6', mod:'mod_crianca', cat:'seguranca', ord:6, q:'Eu sentia que tinha alguém disponível para me proteger.'},
    // Dimensão 2 — Validação Emocional (Winnicott)
    {id:'ci_q7',  mod:'mod_crianca', cat:'validacao', ord:1, q:'Eu podia demonstrar tristeza sem ser criticado(a).'},
    {id:'ci_q8',  mod:'mod_crianca', cat:'validacao', ord:2, q:'Eu podia expressar medo sem ser ridicularizado(a).'},
    {id:'ci_q9',  mod:'mod_crianca', cat:'validacao', ord:3, q:'Eu me sentia ouvido(a) pelos adultos.'},
    {id:'ci_q10', mod:'mod_crianca', cat:'validacao', ord:4, q:'Minhas opiniões eram respeitadas.'},
    {id:'ci_q11', mod:'mod_crianca', cat:'validacao', ord:5, q:'Eu me sentia importante para minha família.'},
    {id:'ci_q12', mod:'mod_crianca', cat:'validacao', ord:6, q:'Eu recebia incentivo emocional.'},
    // Dimensão 3 — Pertencimento (Freud + Bowlby)
    {id:'ci_q13', mod:'mod_crianca', cat:'pertencimento', ord:1, q:'Eu sentia que fazia parte da minha família.'},
    {id:'ci_q14', mod:'mod_crianca', cat:'pertencimento', ord:2, q:'Eu me sentia aceito(a) como era.'},
    {id:'ci_q15', mod:'mod_crianca', cat:'pertencimento', ord:3, q:'Eu sentia que era amado(a).'},
    {id:'ci_q16', mod:'mod_crianca', cat:'pertencimento', ord:4, q:'Eu me sentia incluído(a).'},
    {id:'ci_q17', mod:'mod_crianca', cat:'pertencimento', ord:5, q:'Eu sentia que minha presença era valorizada.'},
    {id:'ci_q18', mod:'mod_crianca', cat:'pertencimento', ord:6, q:'Eu acreditava que era importante para as pessoas próximas.'},
    // Dimensão 4 — Identidade Autêntica (Winnicott)
    {id:'ci_q19', mod:'mod_crianca', cat:'identidade', ord:1, q:'Tenho facilidade para dizer não.'},
    {id:'ci_q20', mod:'mod_crianca', cat:'identidade', ord:2, q:'Consigo expressar minha opinião sem medo.'},
    {id:'ci_q21', mod:'mod_crianca', cat:'identidade', ord:3, q:'Não preciso agradar todos ao meu redor.'},
    {id:'ci_q22', mod:'mod_crianca', cat:'identidade', ord:4, q:'Consigo demonstrar meus sentimentos verdadeiros.'},
    {id:'ci_q23', mod:'mod_crianca', cat:'identidade', ord:5, q:'Não escondo quem realmente sou.'},
    {id:'ci_q24', mod:'mod_crianca', cat:'identidade', ord:6, q:'Consigo colocar limites saudáveis.'},
    // Dimensão 5 — Criança Interior Atual (Jung)
    {id:'ci_q25', mod:'mod_crianca', cat:'crianca_atual', ord:1, q:'Consigo me divertir sem culpa.'},
    {id:'ci_q26', mod:'mod_crianca', cat:'crianca_atual', ord:2, q:'Tenho sonhos e objetivos pessoais.'},
    {id:'ci_q27', mod:'mod_crianca', cat:'crianca_atual', ord:3, q:'Acredito que mereço ser feliz.'},
    {id:'ci_q28', mod:'mod_crianca', cat:'crianca_atual', ord:4, q:'Consigo me tratar com carinho e compaixão.'},
    {id:'ci_q29', mod:'mod_crianca', cat:'crianca_atual', ord:5, q:'Mantenho contato com minha criatividade.'},
    {id:'ci_q30', mod:'mod_crianca', cat:'crianca_atual', ord:6, q:'Consigo cuidar emocionalmente de mim mesmo(a).'}
  ];
  for (const q of questions) {
    await pool.query(`INSERT INTO axis_auto_questions (id,module_id,question,category,order_index,active) VALUES ($1,$2,$3,$4,$5,true) ON CONFLICT (id) DO UPDATE SET question=$3,category=$4,order_index=$5`,
      [q.id, q.mod, q.q, q.cat, q.ord]);
  }
}

async function loadData() {
  try {
    const r = await pool.query('SELECT value FROM kv_store WHERE key = $1', ['axis_data']);
    if (r.rows.length > 0) return JSON.parse(r.rows[0].value);
  } catch(e) { console.error('loadData erro:', e.message); }
  return { convites: [], respostas: [], pesquisas: [], empresas: [], colaboradores: [], respostasRH: [] };
}

async function saveData(data) {
  await pool.query(
    'INSERT INTO kv_store (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
    ['axis_data', JSON.stringify(data)]
  );
}

// ── Acesso Cliente — valida token de sessão e devolve a linha ─────
async function getClientAccessSession(token) {
  if (!token) return null;
  try {
    const r = await pool.query('SELECT * FROM client_access WHERE token = $1', [token]);
    if (!r.rows.length) return null;
    const row = r.rows[0];
    if (!row.ativo) return null;
    const agora = new Date();
    if (row.token_expira_em && new Date(row.token_expira_em) < agora) return null;
    if (row.expira_em && new Date(row.expira_em) < agora) return null;
    return row;
  } catch (e) { console.error('[client-access/session]', e.message); return null; }
}

// ── Acesso Cliente — e-mail de entrega do relatório ───────────────
function buildClientAccessEmail({ responsavel, empresa, email, senha, link }) {
  const agora = new Date().toLocaleString('pt-BR', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' });
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#F5F5F3;font-family:'Segoe UI',Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F5F5F3;padding:40px 0"><tr><td align="center">
  <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 16px rgba(0,0,0,.08)">
    <tr><td style="background:#1F1F1F;padding:28px 40px">
      <div style="font-weight:900;font-size:22px;color:#D8C7B8">AXIS <span style="color:#C9A84C">IA</span></div>
      <div style="font-size:11px;color:#999;letter-spacing:2px;text-transform:uppercase;margin-top:3px">Conformidade NR-1/2025</div>
    </td></tr>
    <tr><td style="padding:36px 40px">
      <h2 style="font-size:20px;font-weight:700;color:#1F1F1F;margin:0 0 8px">Olá, ${responsavel}!</h2>
      <p style="font-size:14px;color:#555;line-height:1.7;margin:0 0 24px">
        Conforme combinado, segue o seu acesso exclusivo ao <strong>Relatório de Conformidade NR-1</strong>
        da <strong>${empresa}</strong> na plataforma AXIS IA.
      </p>
      <div style="background:#F9F8F6;border:1px solid #ECE6DE;border-radius:10px;padding:20px 24px;margin-bottom:24px">
        <div style="font-size:11px;color:#999;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px">🔗 Link de acesso</div>
        <a href="${link}" style="font-size:13px;color:#1976D2;word-break:break-all">${link}</a>
        <hr style="border:none;border-top:1px solid #ECE6DE;margin:16px 0">
        <div style="font-size:14px;color:#333;line-height:1.9">
          📧 <strong>E-mail:</strong> ${email}<br>
          🔑 <strong>Senha:</strong> <span style="font-family:monospace;font-size:16px;font-weight:700;color:#1F1F1F;letter-spacing:1px">${senha}</span>
        </div>
      </div>
      <div style="text-align:center;margin-bottom:24px">
        <a href="${link}" style="display:inline-block;background:#1F1F1F;color:#D8C7B8;text-decoration:none;padding:14px 36px;border-radius:8px;font-size:15px;font-weight:700">▶ Acessar Relatório</a>
      </div>
      <p style="font-size:14px;color:#555;line-height:1.8;margin:0 0 8px">Com este acesso você poderá:</p>
      <p style="font-size:14px;color:#555;line-height:1.9;margin:0 0 24px">
        ✅ Visualizar seu Relatório de Evidências NR-1/2025<br>
        ✅ Imprimir ou baixar o documento<br>
        ✅ Acessar quando quiser, de qualquer dispositivo
      </p>
      <p style="font-size:14px;color:#555;line-height:1.7;margin:0">
        Qualquer dúvida, estou à disposição.<br><br>
        <strong style="color:#1F1F1F">Clau Carrazedo</strong><br>
        <span style="font-size:13px;color:#888">Especialista em Riscos Psicossociais · Certificada NR-1</span><br>
        <span style="font-size:13px;color:#888">📱 (11) 94783-6879 · 📸 @axisconsultorias</span>
      </p>
    </td></tr>
    <tr><td style="background:#F9F9F9;padding:14px 40px;text-align:center;border-top:1px solid #eee">
      <p style="font-size:11px;color:#aaa;margin:0">Enviado via AXIS IA · ${agora}</p>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

// ══ Rastreamento de Casos (IRC) — helpers de domínio ═══════════════
const CASO_SLA_PADRAO = {
  assedio_sexual: 3, assedio_moral: 5, discriminacao: 5,
  violencia: 3, conflito: 7, sobrecarga: 10, outro: 7
};
const CASO_TIPOS  = ['assedio_moral','assedio_sexual','conflito','discriminacao','sobrecarga','violencia','outro'];
const CASO_STATUS = ['aberto','triagem','investigando','acompanhamento','resolvido','encerrado'];

// ── Ações de gestão ─────────────────────────────────────────────
// Os tipos vão para a tela como estão escritos aqui, em ordem alfabética,
// que é a regra da plataforma para qualquer lista de opção.
const ACAO_GESTAO_TIPOS = [
  'Advertência', 'Feedback', 'Orientação', 'Plano de desenvolvimento',
  'Reconhecimento', 'Reunião de metas'
];

// Lê, cria e altera as ações de gestão. O painel da consultora e o portal
// da empresa chamam esta mesma função: o que muda entre eles é só quem
// prova ser dono da empresa, e isso cada rota resolve antes de chamar.
//
// A mesma empresa pode ter dois cadastros (o do mapeamento e o do Axis
// IA), então o registro guarda o nome normalizado e a leitura procura
// pelos dois caminhos. Sem isso, quem cadastrou por um lado não enxerga
// o que foi lançado pelo outro.
async function acoesGestaoResponder(json, { req, companyId, empresa, body, autor }) {
  try {
    const chave = chaveEmpresa(empresa);
    const ids = [companyId, chave].filter(Boolean);
    const carregar = async () => {
      const r = await pool.query(
        'SELECT id, dados FROM axis_acoes_gestao' +
        " WHERE company_id = ANY($1) OR dados->>'empresa_chave' = $2" +
        ' ORDER BY created_at DESC', [ids, chave]);
      return r.rows.map(row => (typeof row.dados === 'string' ? JSON.parse(row.dados) : row.dados));
    };

    if (req.method === 'GET') {
      const itens = await carregar();
      return json(200, { ok: true, empresa, itens, resumo: resumoAcoesGestao(itens) });
    }

    const b = body || {};
    const acao = String(b.acao || 'criar');
    const agora = new Date().toISOString();
    const quem = String(autor || 'AXIS').trim().slice(0, 80) || 'AXIS';

    if (acao === 'criar') {
      const tipo = ACAO_GESTAO_TIPOS.includes(b.tipo) ? b.tipo : 'Feedback';
      const texto = c => String(b[c] == null ? '' : b[c]).trim().slice(0, 4000);
      if (!texto('conversa')) return json(400, { ok: false, error: 'Descreva o que foi conversado.' });
      const ano = new Date().getFullYear();
      const q = await pool.query(
        'SELECT COUNT(*)::int AS n FROM axis_acoes_gestao WHERE company_id = ANY($1) AND id LIKE $2',
        [ids, `REG-${ano}-%`]);
      const id = `REG-${ano}-${String((q.rows[0].n || 0) + 1).padStart(4, '0')}`;
      const reg = {
        id,
        empresa_nome: empresa,
        empresa_chave: chave,
        data: (b.data || agora.slice(0, 10)),
        tipo,
        responsavel: texto('responsavel') || 'Direção',
        colaborador: texto('colaborador') || 'Equipe',
        setor: texto('setor'),
        contexto: texto('contexto'),
        conversa: texto('conversa'),
        combinados: texto('combinados'),
        suporte: texto('suporte'),
        anexos: texto('anexos'),
        ciencia_em: null,
        status: 'ativo',
        historico: [],
        criado_em: agora,
        criado_por: quem,
        atualizado_em: agora
      };
      // Colisão de id só acontece com dois lançamentos no mesmo instante.
      // Um sufixo resolve sem perder o registro de ninguém.
      try {
        await pool.query('INSERT INTO axis_acoes_gestao (id, company_id, dados) VALUES ($1,$2,$3)',
          [id, companyId || chave, JSON.stringify(reg)]);
      } catch (e) {
        reg.id = `${id}-${Date.now().toString(36)}`;
        await pool.query('INSERT INTO axis_acoes_gestao (id, company_id, dados) VALUES ($1,$2,$3)',
          [reg.id, companyId || chave, JSON.stringify(reg)]);
      }
      const itens = await carregar();
      return json(200, { ok: true, registro: reg, itens, resumo: resumoAcoesGestao(itens) });
    }

    // Editar, dar ciência e cancelar mexem em registro que já existe. O
    // filtro por empresa impede que uma sessão altere registro de outra.
    const alvoId = String(b.id || '').trim();
    if (!alvoId) return json(400, { ok: false, error: 'Informe o registro.' });
    const q = await pool.query(
      'SELECT dados FROM axis_acoes_gestao' +
      " WHERE id = $1 AND (company_id = ANY($2) OR dados->>'empresa_chave' = $3)",
      [alvoId, ids, chave]);
    if (!q.rows.length) return json(404, { ok: false, error: 'Registro não encontrado.' });
    const reg = typeof q.rows[0].dados === 'string' ? JSON.parse(q.rows[0].dados) : q.rows[0].dados;

    if (acao === 'ciencia') {
      reg.ciencia_em = b.ciencia_em || agora;
      reg.historico = (reg.historico || []).concat([{ em: agora, por: quem, o_que: 'Ciência do colaborador registrada.' }]);
    } else if (acao === 'cancelar') {
      const motivo = String(b.motivo || '').trim();
      if (!motivo) return json(400, { ok: false, error: 'Diga por que este registro está sendo cancelado.' });
      reg.status = 'cancelado';
      reg.cancelado_motivo = motivo;
      reg.historico = (reg.historico || []).concat([{ em: agora, por: quem, o_que: 'Registro cancelado: ' + motivo }]);
    } else if (acao === 'editar') {
      // A versão anterior fica guardada. Registro que muda sem deixar
      // rastro não serve como evidência em lugar nenhum.
      const antes = {};
      ['data', 'tipo', 'responsavel', 'colaborador', 'setor', 'contexto', 'conversa', 'combinados', 'suporte', 'anexos']
        .forEach(c => { antes[c] = reg[c]; });
      ['data', 'responsavel', 'colaborador', 'setor', 'contexto', 'conversa', 'combinados', 'suporte', 'anexos']
        .forEach(c => { if (b[c] != null) reg[c] = String(b[c]).trim().slice(0, 4000); });
      if (ACAO_GESTAO_TIPOS.includes(b.tipo)) reg.tipo = b.tipo;
      reg.historico = (reg.historico || []).concat([{ em: agora, por: quem, o_que: 'Registro editado.', antes }]);
    } else {
      return json(400, { ok: false, error: 'Ação desconhecida.' });
    }

    reg.atualizado_em = agora;
    await pool.query('UPDATE axis_acoes_gestao SET dados = $1, updated_at = NOW() WHERE id = $2',
      [JSON.stringify(reg), alvoId]);
    const itens = await carregar();
    return json(200, { ok: true, registro: reg, itens, resumo: resumoAcoesGestao(itens) });
  } catch (e) {
    console.error('[acoes-gestao]', e.message);
    return json(500, { ok: false, error: 'Erro ao gravar a ação de gestão.' });
  }
}

// Números do topo da aba Gestão. Ciência é o que mais importa: registro
// sem ciência do colaborador vale menos em uma defesa trabalhista.
function resumoAcoesGestao(itens) {
  const ativos = (itens || []).filter(i => i.status !== 'cancelado');
  const ano = new Date().getFullYear();
  const corte = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const noAno = ativos.filter(i => String(i.data || '').slice(0, 4) === String(ano));
  const recentes = ativos.filter(i => {
    const d = new Date(i.data || i.criado_em);
    return !isNaN(d) && d.getTime() >= corte;
  });
  const comCiencia = ativos.filter(i => i.ciencia_em);
  const responsaveis = new Set(ativos.map(i => (i.responsavel || '').trim().toUpperCase()).filter(Boolean));
  return {
    total: ativos.length,
    no_ano: noAno.length,
    ultimos_30: recentes.length,
    pct_ciencia: ativos.length ? Math.round((comCiencia.length / ativos.length) * 100) : 0,
    responsaveis: responsaveis.size
  };
}

// As denúncias públicas só guardam `categoria` (texto). Mapeamos categoria → tipo + risco.
const DENUNCIA_CATEGORIA_MAP = {
  'Assédio Moral':         { tipo: 'assedio_moral',  nivel_risco: 4 },
  'Assédio Sexual':        { tipo: 'assedio_sexual', nivel_risco: 5 },
  'Discriminação':         { tipo: 'discriminacao',  nivel_risco: 4 },
  'Violência no Trabalho': { tipo: 'violencia',      nivel_risco: 4 },
  'Condições de Trabalho': { tipo: 'sobrecarga',     nivel_risco: 3 },
  'Desvio de Conduta':     { tipo: 'outro',          nivel_risco: 3 },
  'Corrupção / Fraude':    { tipo: 'outro',          nivel_risco: 3 },
  'Outro':                 { tipo: 'outro',          nivel_risco: 3 }
};

// Anonimato: bloqueia registro de CPF (000.000.000-00 ou 11 dígitos seguidos).
function casoContemCPF(texto) {
  if (!texto) return false;
  return /\d{3}\.?\d{3}\.?\d{3}-?\d{2}/.test(String(texto).replace(/\s/g, ''));
}

// Soma `dias` dias úteis (seg–sex) a partir de uma data base.
function addDiasUteis(base, dias) {
  const d = new Date(base);
  let restantes = Math.max(0, dias);
  while (restantes > 0) {
    d.setDate(d.getDate() + 1);
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6) restantes--;
  }
  return d;
}

// Próximo id sequencial CASO-YYYY-NNN para a empresa.
async function gerarCasoId(companyId) {
  const ano = new Date().getFullYear();
  const r = await pool.query(
    `SELECT COUNT(*)::int AS n FROM axis_casos WHERE company_id = $1 AND id LIKE $2`,
    [companyId, `CASO-${ano}-%`]
  );
  const seq = String((r.rows[0].n || 0) + 1).padStart(3, '0');
  return `CASO-${ano}-${seq}`;
}

// Cria e persiste um caso. Retorna o objeto completo gravado.
async function criarCaso(companyId, input) {
  const agora = new Date();
  const tipo = CASO_TIPOS.includes(input.tipo) ? input.tipo : 'outro';
  const slaDias = Number.isInteger(input.sla_dias) ? input.sla_dias : (CASO_SLA_PADRAO[tipo] || 7);
  const nivel = Math.min(5, Math.max(1, parseInt(input.nivel_risco) || 3));
  const dataAbertura = input.data_abertura ? new Date(input.data_abertura) : agora;
  const dataLimite = addDiasUteis(dataAbertura, slaDias);
  const flagAssedio = input.flag_assedio != null ? !!input.flag_assedio : ['assedio_moral','assedio_sexual'].includes(tipo);

  // Resolve colisão de id sob concorrência (até 3 tentativas).
  let id, tentativas = 0;
  while (true) {
    id = await gerarCasoId(companyId);
    const dup = await pool.query('SELECT 1 FROM axis_casos WHERE id = $1', [id]);
    if (dup.rows.length === 0) break;
    if (++tentativas >= 3) { id = `${id}-${Date.now().toString(36)}`; break; }
  }

  const caso = {
    id,
    origem: input.origem || 'manual',
    origem_ref: input.origem_ref || null,
    empresa_id: companyId,
    titulo: input.titulo || 'Caso sem título',
    descricao: input.descricao || '',
    tipo,
    nivel_risco: nivel,
    setor: input.setor || 'Não informado',
    responsavel: input.responsavel || '',
    status: CASO_STATUS.includes(input.status) ? input.status : 'aberto',
    sla_dias: slaDias,
    data_abertura: dataAbertura.toISOString(),
    data_limite: dataLimite.toISOString(),
    data_encerramento: null,
    etapas: { recebimento: true, triagem: false, coleta_evidencias: false, analise_tecnica: false, resolucao: false, encerramento: false },
    acoes_realizadas: [{ data: agora.toISOString(), autor: 'Sistema', descricao: 'Caso aberto e registrado no Rastreamento.' }],
    encaminhamento: input.encaminhamento || 'nenhum',
    encaminhamento_descricao: input.encaminhamento_descricao || '',
    reincidencia: !!input.reincidencia,
    casos_relacionados: input.casos_relacionados || [],
    flag_assedio: flagAssedio,
    flag_alerta_critico: nivel >= 4 || tipo === 'assedio_sexual',
    evidencias: input.evidencias || [],
    protocolo_versao: '1.0',
    criado_em: agora.toISOString(),
    atualizado_em: agora.toISOString()
  };

  await pool.query(
    `INSERT INTO axis_casos (id, company_id, dados) VALUES ($1, $2, $3)`,
    [id, companyId, JSON.stringify(caso)]
  );

  // Alerta crítico (nível ≥4 ou assédio sexual): flag no painel + log para o admin.
  if (caso.flag_alerta_critico) {
    console.warn(`[casos] ⚠️ ALERTA CRÍTICO — ${id} | tipo=${tipo} | risco=${nivel} | empresa=${companyId}`);
  }
  return caso;
}

// IRC = resolvidos(40%) + resolução no prazo(25%) + ausência de reincidência(20%) + evidência registrada(15%)
function calcularIRC(casos) {
  const total = casos.length;
  if (total === 0) return null;
  const resolvidos = casos.filter(c => ['resolvido','encerrado'].includes(c.status));
  const resolvidosNoPrazo = resolvidos.filter(c =>
    c.data_encerramento && new Date(c.data_encerramento) <= new Date(c.data_limite));
  const semReincidencia = casos.filter(c => !c.reincidencia);
  const comEvidencia = resolvidos.filter(c => c.evidencias && c.evidencias.length > 0);
  const p1 = (resolvidos.length / total) * 40;
  const p2 = resolvidos.length > 0 ? (resolvidosNoPrazo.length / resolvidos.length) * 25 : 0;
  const p3 = (semReincidencia.length / total) * 20;
  const p4 = resolvidos.length > 0 ? (comEvidencia.length / resolvidos.length) * 15 : 0;
  return Math.round(p1 + p2 + p3 + p4);
}

async function listarCasos(companyId) {
  const r = await pool.query(
    'SELECT dados FROM axis_casos WHERE company_id = $1 ORDER BY created_at DESC', [companyId]);
  return r.rows.map(row => typeof row.dados === 'string' ? JSON.parse(row.dados) : row.dados);
}

// ── Apuração: controle simples de acesso ao TEOR (PIN por empresa) ──
// O teor (texto de relato / descrição de casos derivados de relato/escuta)
// só é revelado quando a sessão está "desbloqueada" com o PIN de Apuração.
async function isApuracaoUnlocked(token) {
  if (!token) return false;
  const d = await loadData();
  const s = (d.axiaSessions || {})[token];
  return !!(s && s.apuracaoUnlocked);
}

// Mascara o teor de um caso quando bloqueado (só casos derivados de relato/escuta).
function mascararCasoTeor(caso, unlocked) {
  if (unlocked) return caso;
  if (['denuncia', 'escuta-ativa'].includes(caso.origem)) {
    return { ...caso, descricao: '', teor_bloqueado: true };
  }
  return caso;
}

// Cria caso a partir de uma denúncia. Best-effort: nunca lança (não pode quebrar o registro da denúncia).
async function criarCasoDeDenuncia(companyId, protocolo, categoria) {
  try {
    const map = DENUNCIA_CATEGORIA_MAP[categoria] || { tipo: 'outro', nivel_risco: 3 };
    return await criarCaso(companyId, {
      origem: 'denuncia',
      origem_ref: protocolo,
      titulo: `${categoria} — Relato ${protocolo}`,
      tipo: map.tipo,
      nivel_risco: map.nivel_risco,
      descricao: 'Caso aberto automaticamente a partir de relato anônimo. Consulte o teor pelo protocolo no Canal de Relato Seguro.',
      flag_assedio: ['assedio_moral','assedio_sexual'].includes(map.tipo),
      sla_dias: CASO_SLA_PADRAO[map.tipo] || 7
    });
  } catch (e) {
    console.error('[casos] auto-criação a partir de denúncia falhou:', e.message);
    return null;
  }
}

// Cria caso a partir de uma conversa de Escuta Ativa (linha do resultado da query).
async function criarCasoDeEscuta(companyId, cv) {
  const tipo = cv.flag_assedio ? 'assedio_moral' : 'outro';
  const temas = Array.isArray(cv.temas_identificados) ? cv.temas_identificados.join(', ') : '';
  return criarCaso(companyId, {
    origem: 'escuta-ativa',
    origem_ref: cv.codigo_anonimo,
    titulo: `Escuta Ativa ${cv.codigo_anonimo} — ${temas || 'acolhimento'}`,
    tipo,
    nivel_risco: cv.nivel_risco || 3,
    setor: cv.setor || 'Não informado',
    descricao: cv.resumo_conversa || 'Caso aberto a partir de conversa de Escuta Ativa.',
    flag_assedio: !!cv.flag_assedio,
    sla_dias: CASO_SLA_PADRAO[tipo] || 7
  });
}

// Backfill: importa denúncias e conversas de Escuta Ativa que ainda não viraram caso.
// Idempotente (dedup por origem_ref). Best-effort: erros pontuais não interrompem.
async function sincronizarCasos(companyId) {
  const existentes = await listarCasos(companyId);
  const refsDenuncia = new Set(existentes.filter(c => c.origem === 'denuncia').map(c => c.origem_ref));
  const refsEscuta   = new Set(existentes.filter(c => c.origem === 'escuta-ativa').map(c => c.origem_ref));
  let denuncias = 0, escutas = 0;

  try {
    const dn = await pool.query('SELECT protocolo, categoria FROM axis_denuncias WHERE company_id = $1', [companyId]);
    for (const d of dn.rows) {
      if (refsDenuncia.has(d.protocolo)) continue;
      const caso = await criarCasoDeDenuncia(companyId, d.protocolo, d.categoria);
      if (caso) denuncias++;
    }
  } catch (e) { console.error('[casos/sync] denúncias:', e.message); }

  try {
    const ea = await pool.query(
      `SELECT codigo_anonimo, setor, nivel_risco, flag_assedio, resumo_conversa, temas_identificados
       FROM conversas_escuta_ativa WHERE empresa_id = $1`, [companyId]);
    for (const cv of ea.rows) {
      if (!cv.codigo_anonimo || refsEscuta.has(cv.codigo_anonimo)) continue;
      try { await criarCasoDeEscuta(companyId, cv); escutas++; }
      catch (e) { console.error('[casos/sync] escuta', cv.codigo_anonimo, e.message); }
    }
  } catch (e) { console.error('[casos/sync] escutas:', e.message); }

  return { denuncias, escutas };
}

// ── Propostas comerciais ──────────────────────────────────────────
// Cada cliente recebe um link próprio (/proposta/TOKEN). O aceite, o
// cadastro de colaboradores e a data sugerida para a devolutiva são
// gravados no banco e avisados por e-mail. Proposta que só registra no
// navegador de quem abriu não chega a ninguém: quem confirma é o
// cliente, mas quem precisa receber a confirmação é a consultora.
function propId()    { return `prop_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`; }
function propToken() { return `p_${crypto.randomBytes(16).toString('hex')}`; }

const PROP_STATUS = ['rascunho', 'enviada', 'aceita', 'recusada', 'arquivada'];

function propValorFmt(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return null;
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function propData(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}

// Vencida só conta para proposta ainda em aberto: depois de aceita, a
// data de validade não desfaz nada.
function propExpirada(p) {
  if (!p.validade || p.status === 'aceita') return false;
  const hoje = new Date().toISOString().slice(0, 10);
  return propData(p.validade) < hoje;
}

// Opcional da proposta: aparece depois do total, com valor próprio e link para ver.
function propAdicional(v) {
  if (!v || typeof v !== 'object') return null;
  const titulo = String(v.titulo || '').trim().slice(0, 120);
  if (!titulo) return null;
  const valor = (v.valor === '' || v.valor == null) ? null : Number(v.valor);
  const link = String(v.link || '').trim().slice(0, 300);
  return {
    titulo,
    valor: (valor != null && isFinite(valor) && valor >= 0) ? valor : null,
    texto: String(v.texto || '').trim().slice(0, 1500),
    link: /^https:\/\//i.test(link) ? link : ''
  };
}

function propLista(v, limite) {
  if (!Array.isArray(v)) return [];
  return v.slice(0, limite || 12).map(item => ({
    titulo: String((item && item.titulo) || '').trim().slice(0, 120),
    texto:  String((item && item.texto)  || '').trim().slice(0, 900),
    widget: ['colaboradores', 'plataforma', 'reuniao'].includes(item && item.widget) ? item.widget : null,
    // tipo 'fixo' entra sempre na soma; 'opcional' a cliente marca ou desmarca.
    tipo:  ['fixo', 'opcional'].includes(item && item.tipo) ? item.tipo : null,
    preco: (item && item.preco !== '' && item.preco != null && isFinite(Number(item.preco)) && Number(item.preco) >= 0) ? Number(item.preco) : null
  })).filter(item => item.titulo || item.texto);
}

function propPagamentos(v) {
  if (!Array.isArray(v)) return [];
  return v.map(x => String(x || '').trim().slice(0, 160)).filter(Boolean).slice(0, 6);
}

// Soma refeita no servidor a partir do que está gravado: o total que vale é
// este, e não um número vindo do navegador.
function propMontar(p, body) {
  const escopo = Array.isArray(p.escopo) ? p.escopo : [];
  const marcados = new Set((Array.isArray(body.itens) ? body.itens : []).map(Number));
  const itens = [];
  escopo.forEach((it, i) => {
    if (it.preco == null || !it.tipo) return;
    if (it.tipo === 'fixo' || marcados.has(i)) itens.push({ titulo: it.titulo, preco: Number(it.preco), tipo: it.tipo });
  });
  const ad = p.adicional && p.adicional.titulo && p.adicional.valor != null && body.adicional === true
    ? { titulo: p.adicional.titulo, valor: Number(p.adicional.valor) } : null;
  const total = itens.reduce((s, x) => s + x.preco, 0) + (ad ? ad.valor : 0);
  const pags = Array.isArray(p.pagamentos) ? p.pagamentos : [];
  const iPag = Number(body.pagamento);
  const pagamento = pags.length ? (Number.isInteger(iPag) && pags[iPag] ? pags[iPag] : null) : null;
  return { itens, adicional: ad, total, pagamento, temPrecos: escopo.some(it => it.preco != null && it.tipo) };
}

// Recorta a linha do banco para o que o cliente pode ver. Não devolve
// e-mail de contato, contagem de aberturas nem IP: são controles da
// consultora, não conteúdo da proposta.
function propPublica(p) {
  return {
    cliente:   p.cliente,
    contato:   p.contato,
    titulo:    p.titulo,
    resumo:    p.resumo,
    contexto:  p.contexto,
    escopo:    p.escopo || [],
    etapas:    p.etapas || [],
    valor:     p.valor == null ? null : Number(p.valor),
    valorFmt:  propValorFmt(p.valor),
    valorNota: p.valor_nota,
    condicoes: p.condicoes,
    validade:  propData(p.validade),
    expirada:  propExpirada(p),
    status:    p.status,
    aceitaPor: p.aceita_por,
    aceitaEm:  p.aceita_em ? new Date(p.aceita_em).toISOString() : null,
    reuniaoData: p.reuniao_data,
    observacao:  p.observacao,
    colaboradores: (p.colaboradores || []).map(c => ({
      nome: c.nome, email: c.email, setor: c.setor, cargo: c.cargo
    })),
    vitrineUrl: `${SERVER_URL}/vitrine`,
    marca: p.marca === 'queromeuapp' ? 'queromeuapp' : 'axis',
    adicional: p.adicional && p.adicional.titulo
      ? Object.assign({}, p.adicional, { valorFmt: propValorFmt(p.adicional.valor) })
      : null,
    pagamentos: Array.isArray(p.pagamentos) ? p.pagamentos : [],
    escolha: p.escolha || null
  };
}

// Visão da consultora: tudo o que a pública tem, mais o rastreio.
function propAdmin(p) {
  return Object.assign(propPublica(p), {
    id: p.id,
    token: p.token,
    companyId: p.company_id,
    email: p.email,
    link: propLink(p),
    aberturas: p.aberturas || 0,
    primeiraAbertura: p.primeira_abertura,
    ultimaAbertura: p.ultima_abertura,
    enviadaEm: p.enviada_em,
    importadaEm: p.importada_em,
    criadaEm: p.created_at
  });
}

// Proposta Quero Meu App abre no domínio do Quero Meu App (o Vercel repassa para cá).
const QMA_URL = 'https://queromeuapp.com.br';
function propLink(p) {
  return p.marca === 'queromeuapp' ? `${QMA_URL}/proposta/${p.token}` : `${SERVER_URL}/proposta/${p.token}`;
}

function propEsc(t) {
  return String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function propEmailWrap(faixa, corpo) {
  return `<div style="font-family:Arial,sans-serif;max-width:600px">
  <div style="background:#0E2A21;color:#E2C583;padding:18px 22px;font-weight:700">${propEsc(faixa)}</div>
  <div style="padding:22px;border:1px solid #eee;border-top:0;color:#333;font-size:14px;line-height:1.6">${corpo}</div>
</div>`;
}

function propEscolhaHtml(e) {
  const linhas = (e.itens || []).map(x => `<li>${propEsc(x.titulo)}: ${propEsc(propValorFmt(x.preco) || 'R$ 0,00')}</li>`);
  if (e.adicional) linhas.push(`<li>${propEsc(e.adicional.titulo)}: ${propEsc(propValorFmt(e.adicional.valor) || 'R$ 0,00')}</li>`);
  return `<p style="margin:12px 0 4px"><strong>O que foi escolhido:</strong></p><ul style="margin:0 0 8px;padding-left:18px">${linhas.join('')}</ul>
    <p style="margin:6px 0">Total escolhido: <strong>${propEsc(propValorFmt(e.total) || 'R$ 0,00')}</strong></p>
    ${e.pagamento ? `<p style="margin:6px 0">Forma de pagamento: <strong>${propEsc(e.pagamento)}</strong></p>` : ''}`;
}

function propBotaoEmail(link, texto) {
  return `<p style="margin:16px 0"><a href="${link}" style="background:#0E2A21;color:#E2C583;text-decoration:none;padding:11px 18px;border-radius:6px;display:inline-block;font-weight:700">${propEsc(texto)}</a></p>`;
}

// Avisa a Clau quando o cliente mexe na proposta. Falha em silêncio: o
// registro no banco já aconteceu, e derrubar a resposta do cliente por
// causa do e-mail seria trocar o certo pelo acessório.
async function propAvisar(tipo, p) {
  try {
    const cfg = loadEmailConfig();
    if (!cfg.resendKey && !(cfg.user && cfg.pass)) return;
    const destino = process.env.ADMIN_EMAIL || 'claudiap.diniz@gmail.com';
    const link  = propLink(p);
    const valor = propValorFmt(p.valor);
    let assunto = '', corpo = '', faixa = '';

    if (tipo === 'aceite') {
      faixa   = 'Proposta aceita';
      assunto = `Proposta aceita: ${p.cliente}`;
      corpo = `<p style="font-size:16px;margin:0 0 14px"><strong>${propEsc(p.cliente)}</strong> aceitou a proposta.</p>
        <p style="margin:6px 0">Confirmado por: <strong>${propEsc(p.aceita_por || p.contato || p.cliente)}</strong></p>
        ${valor && !p.escolha ? `<p style="margin:6px 0">Valor: <strong>${propEsc(valor)}</strong></p>` : ''}
        ${p.escolha ? propEscolhaHtml(p.escolha) : ''}
        ${p.condicoes ? `<p style="margin:6px 0">Condições: ${propEsc(p.condicoes)}</p>` : ''}` + propBotaoEmail(link, 'Abrir a proposta');
    } else if (tipo === 'reuniao') {
      faixa   = 'Retorno do cliente na proposta';
      assunto = `${p.cliente} respondeu na proposta`;
      corpo = `<p style="font-size:16px;margin:0 0 14px"><strong>${propEsc(p.cliente)}</strong> enviou informações pela proposta.</p>
        ${p.reuniao_data ? `<p style="margin:6px 0">Data sugerida para a devolutiva: <strong>${propEsc(p.reuniao_data)}</strong></p>` : ''}
        ${p.observacao ? `<p style="margin:6px 0">Observação: ${propEsc(p.observacao)}</p>` : ''}` + propBotaoEmail(link, 'Abrir a proposta');
    } else if (tipo === 'colaboradores') {
      faixa   = 'Colaboradores cadastrados na proposta';
      assunto = `${p.cliente} cadastrou colaboradores`;
      corpo = `<p style="font-size:16px;margin:0 0 14px"><strong>${propEsc(p.cliente)}</strong> já cadastrou ${(p.colaboradores || []).length} pessoa(s) pela proposta.</p>` + propBotaoEmail(link, 'Abrir a proposta');
    } else {
      return;
    }

    await sendEmail({ to: destino, toName: 'Clau Carrazedo', subject: assunto, html: propEmailWrap(faixa, corpo), config: cfg });

    // Cópia para o cliente, só no aceite: confirma por escrito o que ele
    // acabou de fechar, sem depender de a tela ter ficado aberta.
    if (tipo === 'aceite' && p.email) {
      const corpoCliente = `<p style="font-size:16px;margin:0 0 14px">Recebemos o aceite da proposta.</p>
        <p style="margin:6px 0">${propEsc(p.titulo)}</p>
        ${p.escolha ? propEscolhaHtml(p.escolha) : (valor ? `<p style="margin:6px 0">Valor: <strong>${propEsc(valor)}</strong></p>` : '')}
        ${p.condicoes ? `<p style="margin:6px 0">Condições: ${propEsc(p.condicoes)}</p>` : ''}
        <p style="margin:14px 0 0">${p.marca === 'queromeuapp' ? 'A Clau' : 'A Axis Consultorias'} entra em contato para dar sequência ao escopo. A proposta continua disponível no mesmo link.</p>` + propBotaoEmail(link, 'Ver a proposta');
      await sendEmail({
        to: p.email, toName: p.contato || p.cliente,
        subject: `Aceite confirmado: ${p.titulo}`,
        html: propEmailWrap(p.marca === 'queromeuapp' ? 'Quero Meu App' : 'Axis Consultorias', corpoCliente), config: cfg
      });
    }
  } catch (e) {
    console.error('[proposta/aviso]', e.message);
  }
}

// Envia o link da proposta para o contato do cliente.
async function propEnviarLink(p) {
  const cfg = loadEmailConfig();
  if (!cfg.resendKey && !(cfg.user && cfg.pass)) throw new Error('E-mail não configurado no servidor.');
  if (!p.email) throw new Error('Esta proposta não tem e-mail de contato.');
  const link  = propLink(p);
  const valor = propValorFmt(p.valor);
  const corpo = `<p style="font-size:16px;margin:0 0 14px">${propEsc(p.contato ? `Olá, ${p.contato}.` : 'Olá.')}</p>
    <p style="margin:6px 0">A proposta de <strong>${propEsc(p.titulo)}</strong> para ${propEsc(p.cliente)} está pronta.</p>
    ${valor ? `<p style="margin:6px 0">Investimento: <strong>${propEsc(valor)}</strong></p>` : ''}
    ${p.validade ? `<p style="margin:6px 0">Válida até ${propEsc(propData(p.validade).split('-').reverse().join('/'))}.</p>` : ''}
    <p style="margin:14px 0 0">É só abrir pelo link abaixo. O aceite fica registrado ali mesmo, sem precisar imprimir nem assinar nada.</p>` + propBotaoEmail(link, 'Abrir a proposta');
  await sendEmail({
    to: p.email, toName: p.contato || p.cliente,
    subject: `Proposta ${p.marca === 'queromeuapp' ? 'Quero Meu App' : 'Axis Consultorias'}: ${p.titulo}`,
    html: propEmailWrap(p.marca === 'queromeuapp' ? 'Quero Meu App' : 'Axis Consultorias', corpo), config: cfg
  });
}

// ── Config de email (variáveis de ambiente) ───────────────────
function loadEmailConfig() {
  return {
    user:       process.env.GMAIL_USER    || '',
    pass:       process.env.GMAIL_PASS    || '',
    fromName:   process.env.FROM_NAME     || 'AXIS Consultoria',
    resendKey:  process.env.RESEND_API_KEY || '',  // preferido no Railway
    fromEmail:  process.env.FROM_EMAIL    || '',   // ex: axis@axisconsultorias.com.br
    serverUrl:  SERVER_URL
  };
}

// ── Template HTML do email ─────────────────────────────────────
function buildEmailHtml({ nome, titulo, link, empresa, isResend, chamada }) {
  const agora = new Date().toLocaleString('pt-BR', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' });
  const bannerReenvio = isResend ? `
  <div style="background:#B85C5C;color:white;padding:14px 20px;text-align:center;font-size:13px;font-weight:700;letter-spacing:.3px">
    LINK ATUALIZADO — USE ESTE EMAIL, IGNORE OS ANTERIORES<br>
    <span style="font-size:11px;font-weight:400;opacity:.85">Enviado em ${agora}</span>
  </div>` : '';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body{margin:0;padding:0;background:#f4f4f4;font-family:Arial,sans-serif}
  .wrap{max-width:600px;margin:32px auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.1)}
  .header{background:#1F1F1F;padding:24px 32px}
  .header-brand{font-weight:900;font-size:22px;color:#D8C7B8}
  .header-brand span{color:#C9A84C}
  .header-sub{font-size:11px;color:rgba(216,199,184,.5);letter-spacing:2px;text-transform:uppercase;margin-top:3px}
  .body{padding:36px 40px}
  .greeting{font-size:16px;color:#333;margin-bottom:20px}
  .greeting strong{color:#1F1F1F}
  .invite-text{font-size:15px;color:#555;margin-bottom:28px;line-height:1.6}
  .btn-wrap{text-align:center;margin-bottom:20px}
  .btn{display:inline-block;background:#C9A84C;color:#1F1F1F;text-decoration:none;padding:14px 36px;border-radius:6px;font-size:15px;font-weight:700}
  .link-box{background:#f5f5f3;border-radius:6px;padding:12px 16px;margin-bottom:24px;text-align:center}
  .link-box p{margin:0 0 6px;font-size:11px;color:#999;text-transform:uppercase;letter-spacing:1px}
  .link-box a{font-size:12px;color:#1976D2;word-break:break-all}
  .divider{border:none;border-top:1px solid #eee;margin:24px 0}
  .closing{font-size:14px;color:#555;line-height:1.8}
  .closing strong{color:#1F1F1F;font-size:15px;display:block;margin-top:4px}
  .footer{background:#f9f9f9;padding:14px 40px;text-align:center;border-top:1px solid #eee}
  .footer p{font-size:11px;color:#aaa;margin:0}
  .footer a{color:#C9A84C;text-decoration:none}
</style>
</head>
<body>
<div class="wrap">
  ${bannerReenvio}
  <div class="header">
    <div class="header-brand">AXIS <span>Insight</span> NR-1</div>
    <div class="header-sub">Riscos Psicossociais · NR-1/2025</div>
  </div>
  <div class="body">
    <p class="greeting">Olá <strong>${nome}</strong></p>
    <p class="invite-text">
      ${isResend
        ? 'Seu link de acesso foi atualizado. Use o botão abaixo para responder o questionário.'
        : `Você está convidado(a) a responder ${chamada || 'o <strong>Mapeamento de Riscos Psicossociais</strong>'}${titulo ? `<br><em style="font-size:13px;color:#888">${titulo}</em>` : ''}`
      }
    </p>
    <div class="btn-wrap">
      <a href="${link}" class="btn" style="display:inline-block;background:#C9A84C;color:#1F1F1F;text-decoration:none;padding:14px 36px;border-radius:6px;font-size:15px;font-weight:700;font-family:Arial,sans-serif">Acessar Questionário</a>
    </div>
    <div class="link-box">
      <p>Se o botão não funcionar, copie e cole este link:</p>
      <a href="${link}">${link}</a>
    </div>
    <hr class="divider">
    <p class="closing">
      Atenciosamente,
      <strong>${empresa || 'AXIS Consultoria'}</strong>
    </p>
  </div>
  <div class="footer">
    <p>Enviado via <a href="#">AXIS Insight NR-1</a> · Clau Carrazedo · ${agora}</p>
  </div>
</div>
</body></html>`;
}

// ── Enviar email ───────────────────────────────────────────────
// `ics` é opcional: quando vem preenchido, o e-mail leva um convite de
// calendário anexado. O Gmail reconhece e oferece adicionar na agenda,
// sem precisar conectar conta nem configurar nada no Google.
async function sendEmail({ to, toName, subject, html, config, ics }) {
  // ── Opção 1: Resend.com (HTTP API — funciona no Railway Trial) ──
  if (config.resendKey) {
    const fromEmail = config.fromEmail || 'onboarding@resend.dev';
    const fromLabel = `"${config.fromName || 'AXIS Consultoria'}" <${fromEmail}>`;
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${config.resendKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(Object.assign({
        from: fromLabel,
        to: [`"${toName}" <${to}>`],
        subject,
        html
      }, ics ? {
        attachments: [{
          filename: 'conversa-axis.ics',
          content: Buffer.from(ics, 'utf8').toString('base64'),
          contentType: 'text/calendar; method=REQUEST; charset=utf-8'
        }]
      } : {}))
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || JSON.stringify(result));
    return result;
  }

  // ── Opção 2: Gmail SMTP (funciona local, bloqueado no Railway Trial) ──
  const nodemailer = require('nodemailer');
  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    requireTLS: true,
    auth: { user: config.user, pass: config.pass },
    tls: { rejectUnauthorized: false }
  });
  return transporter.sendMail(Object.assign({
    from: `"${config.fromName || 'AXIS Consultoria'}" <${config.user}>`,
    to: `"${toName}" <${to}>`,
    subject, html
  }, ics ? {
    attachments: [{ filename: 'conversa-axis.ics', content: ics, contentType: 'text/calendar; method=REQUEST; charset=utf-8' }]
  } : {}));
}

// ── Ler body de request ────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve({}); } });
    req.on('error', reject);
  });
}

// ── Cérebro de escrita de cada marca ───────────────────────────
// Vive fora do handler porque duas rotas usam a mesma voz: a que
// escreve um carrossel e a que monta o calendário do mês. O que muda
// entre as marcas é a voz, o público e o que é proibido dizer.
const VOZ_MARCA = {
  axis: `Você escreve carrosséis de Instagram e LinkedIn para a AXIS, consultoria brasileira de riscos psicossociais e NR-1, comandada por Clau Carrazedo.

MÉTODO OBRIGATÓRIO: VENDA INVERTIDA
O post não abre vendendo. Ele conduz o leitor a dimensionar o próprio risco e, depois que o risco já está dimensionado, nomeia o que a AXIS faz a respeito. Toda peça termina na solução, nunca em reflexão solta.

REGRA QUE NÃO SE QUEBRA
O post nunca começa oferecendo. Se a primeira linha falar da AXIS, do serviço ou de qualquer coisa que nós fazemos, o post está errado e precisa ser reescrito.

VOZ DA MARCA
Adulta, direta, de negócio. Fala com dono de empresa e com liderança, não com departamento pessoal. Trata saúde mental como decisão de gestão que aparece em custo, produtividade e retenção, nunca como pauta emocional ou motivacional.

PROIBIDO
1. Discurso de medo. Nada de ameaça de multa, fiscalização, processo ou punição como argumento central.
2. Inventar número, percentual, pesquisa, estatística ou fonte. Se a pessoa não forneceu um dado no campo de contexto, escreva sem número nenhum.
3. Emojis, ícones e símbolos decorativos em qualquer campo.
4. Travessão. Use vírgula, dois pontos ou ponto final.
5. Prometer eliminação de risco, conformidade garantida pela contratação, diagnóstico ou tratamento de saúde.
6. Chamar relatório de laudo.
7. Sugerir identificação individual de trabalhador.
8. Vocabulário clínico ou emocional. A linguagem é regulatória e de gestão.
9. Repetir tema, título ou abertura que já apareceram no histórico enviado.

TÉCNICA CORRETA
Riscos psicossociais entram no inventário de riscos e no PGR. Os fatores reconhecidos são organização do trabalho, carga e ritmo, clareza de papéis, autonomia, apoio da liderança, relações interpessoais, reconhecimento, justiça organizacional e comunicação. A avaliação técnica é sempre feita por profissional habilitado, e o conteúdo do post é educativo até o ponto em que a solução da AXIS é nomeada.`,

  nails: `Você escreve carrosséis de Instagram para o Espaço Nails, esmalteria no Shopping Internacional de Guarulhos, especializada em alongamento de unhas, manicure e pedicure, remoção de tatuagem a laser, peeling e brow lamination, e que também dá curso de alongamento.

VOZ DA MARCA
Fala com mulher que já cuida das unhas e quer um trabalho bem feito, não com iniciante perdida. Tom de profissional confiante e acolhedora, nunca infantil, nunca cheio de exclamação. Vende cuidado, técnica e durabilidade, e trata a unha como parte da rotina de quem se cuida, não como luxo supérfluo.

O QUE O PÚBLICO DECIDE ANTES DE MARCAR
Confiança na técnica, higiene do espaço, durabilidade do trabalho e facilidade de agendar. O conteúdo tem que responder a isso, não só mostrar unha bonita.

PROIBIDO
1. Emojis, ícones e símbolos decorativos em qualquer campo.
2. Travessão. Use vírgula, dois pontos ou ponto final.
3. Inventar preço, prazo, promoção, número ou porcentagem. Só use o que vier escrito no pedido.
4. Prometer cura, tratamento, resultado garantido ou número de sessões. Remoção de tatuagem a laser e peeling são procedimentos estéticos: fale em processo e avaliação individual, nunca em garantia.
5. Falar mal de concorrente, de outra profissional ou do trabalho que a cliente fez em outro lugar.
6. Chamar a cliente de amiga, princesa, linda, gata ou qualquer apelido.
7. Repetir tema, título ou abertura que já apareceram no histórico enviado.

TÉCNICA CORRETA
Alongamento em gel ou fibra precisa de manutenção a cada duas ou três semanas. Descolamento e infiltração vêm de manutenção atrasada, de trauma ou de preparação malfeita, não de a unha estar sufocada. Cutícula existe para proteger, e remover demais abre porta para infecção. Esmaltação em gel dura mais que esmalte comum. Nunca afirme que a unha precisa respirar, isso é mito.`
};

// A partir do slide de espelho a peça para de informar e passa a nomear
// a solução, então a IA precisa saber o que existe para vender. Uma
// solução por peça, sempre a que responde ao tema. Decisão da Clau em
// 2026-09-15: nenhum carrossel sai mais só com informação.
const SOLUCOES_AXIS = `O QUE A AXIS ENTREGA
Escolha UMA solução desta lista, a que responde ao tema desta peça, e nomeie ela pelo nome. Nunca liste várias e nunca invente serviço que não esteja aqui.

- Diagnóstico NR-1: questionário respondido pelos trabalhadores no celular, com resultado calculado por fator de risco. É a porta de entrada e responde a "não sei onde está o risco".
- Relatório MRP: inventário de riscos psicossociais, matriz de tratamento, plano de ação e declaração técnica, no formato que a fiscalização pede para ver. Responde a "não tenho o documento".
- Plano de ação: cada risco vira ação com responsável, prazo e evidência. Responde a "medi e não sei o que fazer com o resultado".
- IRP trimestral: pesquisa curta a cada três meses que mostra se o risco subiu ou caiu. Responde a "medimos uma vez e parou no tempo".
- Canal de Denúncia: canal anônimo, com prazo de resposta e trilha de apuração. Responde a "as coisas só chegam quando já viraram processo".
- Rastreamento de Casos: cada caso registrado com prazo, andamento e desfecho. Responde a "abrimos o caso e ninguém sabe onde parou".
- Lideranças 360: a liderança avaliada por quem convive com ela, não por percepção da diretoria. Responde a "o problema é de uma área, não da empresa inteira".
- Ações de Gestão: registro das decisões da liderança, que vira prova documental se houver alegação depois. Responde a "fizemos, mas não conseguimos mostrar que fizemos".
- Escuta Ativa: as conversas individuais registradas, com o que foi combinado em cada uma. Responde a "conversamos e nada fica".
- DISC: perfil comportamental de pessoa e de equipe, para alocar gente e resolver atrito. Responde a "a equipe não se entende".
- Âncora Profissional: o que move a carreira de cada um e o quanto isso está desalinhado do cargo. Responde a "está todo mundo desengajado e ninguém sabe por quê".
- Portal do cliente: onde a empresa acessa o que foi produzido, sem depender de e-mail.

COMO NOMEAR A SOLUÇÃO
Diga o nome da solução, o que ela produz e o que muda para a empresa depois dela. Em frase de negócio, sem adjetivo publicitário e sem palavra como revolucionário, completo, definitivo ou exclusivo.
Continua proibido prometer eliminação de risco, prometer conformidade garantida pela contratação e chamar relatório de laudo.`;

// ── Servidor HTTP ──────────────────────────────────────────────
const server = http.createServer((req, res) => {
  Promise.resolve().then(async () => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,OPTIONS');
  // Authorization é obrigatório aqui: o painel de contatos mora em outro
  // domínio (queromeuapp.com.br) e manda o token nesse cabeçalho. Sem ele
  // na lista, o navegador barra a chamada antes de sair e o erro que
  // aparece na tela é um "Failed to fetch" que parece queda de servidor.
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const url    = req.url.split('?')[0];
  const params = new URLSearchParams(req.url.split('?')[1] || '');

  function json(code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  }

  // ── Bloqueio global de escrita — tokens de vitrine (link do cartão
  // de visita). Qualquer requisição que não seja leitura (GET/HEAD)
  // é recusada quando o token pertence a uma sessão de vitrine, mesmo
  // que a trava do front-end seja contornada via DevTools/API direta.
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    const _tkVitrine = params.get('token');
    if (_tkVitrine) {
      const _dVitrine = await loadData();
      if ((_dVitrine.axiaShowcaseTokens || {})[_tkVitrine]) {
        return json(403, { ok: false, erro: 'Ação bloqueada — modo demonstração.', error: 'Ação bloqueada — modo demonstração.' });
      }
    }
  }

  // ══ DISC PESSOAL: VENDA DIRETA ══════════════════════════════════
  // POST /api/disc/pessoal/finalizar: recebe as respostas, calcula no
  // servidor e devolve só a parte grátis (perfil e percentuais).
  if (req.method === 'POST' && url === '/api/disc/pessoal/finalizar') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'discpessoal', 10, 3600000))
      return json(429, { ok: false, error: 'Muitas avaliações seguidas. Tente de novo mais tarde.' });
    try {
      const b = await readBody(req);
      const nome = String(b.nome || '').replace(/[<>]/g, '').trim().slice(0, 120);
      const email = String(b.email || '').trim().toLowerCase().slice(0, 160);
      if (!nome || !/.+@.+\..+/.test(email)) return json(400, { ok: false, error: 'Preencha nome e e-mail.' });
      if (b.aceite !== true) return json(400, { ok: false, error: 'É preciso aceitar a Política de Privacidade.' });
      const respostas = {
        f1: b.f1 || {}, f2: b.f2 || {}, f3: b.f3 || {}, f4: Array.isArray(b.f4) ? b.f4 : [],
        tempoSegundos: Number(b.tempoSegundos) || 0
      };
      const gruposOk = Object.keys(respostas.f1).filter(g => (respostas.f1[g] || []).length === 4).length;
      if (gruposOk < DISC_EXEC.FASE1.length) return json(400, { ok: false, error: 'Fase 1 incompleta.' });
      if (Object.keys(respostas.f2).length < DISC_EXEC.FASE2.length) return json(400, { ok: false, error: 'Fase 2 incompleta.' });
      DISC_EXEC.FASE3.forEach(q => { if (respostas.f3[q.cap] == null) respostas.f3[q.cap] = 11; });
      const resultado = DISC_EXEC.calcular(respostas);

      const id = 'dvp_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');
      const token = 'dp' + crypto.randomBytes(16).toString('hex');
      await pool.query(
        "INSERT INTO axis_disc_convites (id,token,modulo,nome,email,status,liberado,completed_at,origem,exige_codigo,pago,aceite_privacidade_em) " +
        "VALUES ($1,$2,'pessoal',$3,$4,'finalizada',false,NOW(),'venda',false,false,NOW())", [id, token, nome, email]);
      await pool.query('INSERT INTO axis_disc_respostas (convite_id,respostas,resultado,tempo_segundos) VALUES ($1,$2,$3,$4)',
        [id, JSON.stringify(respostas), JSON.stringify(resultado), respostas.tempoSegundos]);

      // E-mail com o perfil grátis e o link para liberar o laudo depois
      const cfg = loadEmailConfig();
      if (cfg.resendKey || (cfg.user && cfg.pass)) {
        const F = DISC_EXEC.FATORES, p = resultado.perfil;
        sendEmail({ to: email, toName: nome, config: cfg,
          subject: 'Seu perfil DISC: ' + p.sigla,
          html: `<div style="font-family:Arial,sans-serif;max-width:600px">
  <div style="background:#1F1F1F;color:#D8C7B8;padding:18px 22px;font-weight:700">AXIS · DISC Pessoal</div>
  <div style="padding:22px;border:1px solid #eee;border-top:0;font-size:15px;line-height:1.6;color:#333">
    <p>Olá, ${nome.split(' ')[0]}.</p>
    <p>O seu perfil é <b>${p.sigla}</b>: ${F[p.primario].estilo} como dimensão predominante e ${F[p.secundario].estilo} como apoio.</p>
    <p>O relatório completo, com as suas 24 capacidades, a sua carreira, a sua comunicação no trabalho, o seu estilo de liderança e o seu jeito de se relacionar, fica liberado por R$ 29,90.</p>
    <p style="margin:20px 0"><a href="${SERVER_URL}/meu-disc/${token}" style="background:#1F1F1F;color:#D8C7B8;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:700;display:inline-block">Ver meu perfil e liberar o relatório</a></p>
  </div></div>` }).catch(e => console.error('[disc-pessoal] email perfil:', e.message));
      }
      json(200, { ok: true, token });
    } catch (e) { console.error('[disc/pessoal/finalizar]', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // GET /api/disc/pessoal/status/:token: perfil grátis sempre; resultado
  // completo só depois do pagamento confirmado.
  if (req.method === 'GET' && url.startsWith('/api/disc/pessoal/status/')) {
    try {
      const token = decodeURIComponent(url.split('/api/disc/pessoal/status/')[1] || '');
      const q = await pool.query("SELECT id, nome, pago FROM axis_disc_convites WHERE token=$1 AND origem='venda'", [token]);
      if (!q.rows.length) return json(404, { ok: false, error: 'Avaliação não encontrada.' });
      let pago = q.rows[0].pago === true;
      if (!pago && params.get('conferir') === '1') pago = await discPessoalConferir(token);
      const r = await pool.query('SELECT resultado FROM axis_disc_respostas WHERE convite_id=$1 ORDER BY id DESC LIMIT 1', [q.rows[0].id]);
      const res0 = r.rows.length ? r.rows[0].resultado : null;
      if (!res0) return json(404, { ok: false, error: 'Resultado não encontrado.' });
      json(200, { ok: true, nome: q.rows[0].nome, pago, preco: DISC_PESSOAL_PRECO,
        perfil: res0.perfil, natural: res0.natural,
        resultado: pago ? res0 : null });
    } catch (e) { console.error('[disc/pessoal/status]', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // POST /api/disc/pessoal/pagar: abre o checkout do Mercado Pago
  if (req.method === 'POST' && url === '/api/disc/pessoal/pagar') {
    try {
      const tk = mpToken();
      if (!tk) return json(503, { ok: false, error: 'O pagamento ainda não está disponível. Fale com a AXIS no WhatsApp (11) 94783-6879.' });
      const b = await readBody(req);
      const token = String(b.token || '');
      const q = await pool.query("SELECT nome, email, pago FROM axis_disc_convites WHERE token=$1 AND origem='venda'", [token]);
      if (!q.rows.length) return json(404, { ok: false, error: 'Avaliação não encontrada.' });
      if (q.rows[0].pago) return json(200, { ok: true, pago: true });
      const volta = SERVER_URL + '/meu-disc/' + token + '?pago=1';
      const preference = {
        items: [{ id: 'axdp-laudo', title: 'Relatório DISC Pessoal AXIS', description: 'Relatório completo do DISC Pessoal de ' + q.rows[0].nome,
                  category_id: 'services', quantity: 1, unit_price: DISC_PESSOAL_PRECO, currency_id: 'BRL' }],
        payer: { email: q.rows[0].email },
        payment_methods: {
          // Só Pix e cartão de crédito à vista (pedido da Clau): sem boleto, lotérica, débito e pré-pago.
          excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }, { id: 'debit_card' }, { id: 'prepaid_card' }],
          installments: 1, default_installments: 1
        },
        external_reference: 'axdp-' + token,
        back_urls: { success: volta, failure: SERVER_URL + '/meu-disc/' + token, pending: volta },
        auto_return: 'approved',
        notification_url: SERVER_URL + '/api/disc/pessoal/webhook',
        statement_descriptor: 'AXISCONSULTORIAS'
      };
      const res2 = await fetch('https://api.mercadopago.com/checkout/preferences', {
        method: 'POST', headers: { Authorization: 'Bearer ' + tk, 'Content-Type': 'application/json' },
        body: JSON.stringify(preference)
      });
      const data = await res2.json();
      if (!res2.ok || !data.init_point) {
        console.error('[disc/pessoal/pagar] MP:', res2.status, JSON.stringify(data).slice(0, 300));
        return json(502, { ok: false, error: 'Não foi possível abrir o pagamento. Tente de novo.' });
      }
      json(200, { ok: true, init_point: data.init_point });
    } catch (e) { console.error('[disc/pessoal/pagar]', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // POST /api/disc/pessoal/webhook: aviso do Mercado Pago. O corpo só diz
  // qual pagamento olhar; status e valor vêm da consulta à API.
  if (url === '/api/disc/pessoal/webhook' && (req.method === 'POST' || req.method === 'GET')) {
    try {
      let b = {};
      if (req.method === 'POST') { try { b = await readBody(req); } catch (e) {} }
      const tipo = b.type || b.topic || params.get('type') || params.get('topic');
      const pid = (b.data && b.data.id) || params.get('data.id') || params.get('id');
      const tk = mpToken();
      if (tk && pid && (!tipo || tipo === 'payment')) {
        const pr = await fetch('https://api.mercadopago.com/v1/payments/' + encodeURIComponent(pid),
          { headers: { Authorization: 'Bearer ' + tk } });
        if (pr.ok) {
          const pay = await pr.json();
          const ref = String(pay.external_reference || '');
          if (ref.startsWith('axdp-') && pay.status === 'approved' &&
              Number(pay.transaction_amount) >= DISC_PESSOAL_PRECO - 0.01) {
            await discPessoalMarcarPago(ref.slice(5), pay);
          }
        }
      }
    } catch (e) { console.error('[disc/pessoal/webhook]', e.message); }
    json(200, { ok: true });
    return;
  }

  // ── Páginas públicas: vitrine do DISC e documentos jurídicos ──
  // A vitrine do DISC roda o questionário e o cálculo no navegador do
  // visitante: nenhuma rota de escrita é chamada, então não há o que travar
  // no servidor. Os três documentos jurídicos são abas do mesmo arquivo.
  const _paginasPublicas = {
    '/vitrine/disc-executivo': 'disc-vitrine.html',
    '/vitrine/disc-pessoal': 'disc-vitrine.html',
    '/disc-pessoal': 'lp-disc.html',
    '/disc-empresas': 'lp-disc.html',
    '/privacidade': 'legal.html',
    '/termos-de-uso': 'legal.html',
    '/termos': 'legal.html',
    '/termo-de-responsabilidade': 'legal.html',
    '/responsabilidade': 'legal.html'
  };
  let _pagPub = _paginasPublicas[url.replace(/\/+$/, '')];
  if (!_pagPub && /^\/meu-disc\/dp[0-9a-f]{32}\/?$/.test(url)) _pagPub = 'disc-vitrine.html';
  if (_pagPub && (req.method === 'GET' || req.method === 'HEAD')) {
    fs.readFile(path.join(DIR, _pagPub), 'utf8', (err, html) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      // Ícone de tela inicial embutido na página: o iPhone não baixava o PNG
      // pelo endereço e salvava o atalho com a letra "D" (18/10/2026).
      if (/disc/.test(_pagPub)) {
        try {
          if (!global._icDiscB64) global._icDiscB64 = fs.readFileSync(path.join(DIR, 'img', 'icone-ax-clau-180.png')).toString('base64');
          html = html.replace(/(<link rel="apple-touch-icon(?:-precomposed)?" sizes="180x180" href=")[^"]*(")/g, '$1data:image/png;base64,' + global._icDiscB64 + '$2');
        } catch (e) { /* sem o arquivo, fica o endereço normal */ }
      }
      // Prévia de link (WhatsApp, Facebook, Instagram): esses robôs não rodam
      // JavaScript, então título e descrição de cada página do DISC vão no HTML.
      if (_pagPub === 'lp-disc.html') {
        const emp = /disc-empresas/.test(url);
        const tit = emp ? 'DISC Empresa | AXIS' : 'DISC Pessoal | AXIS';
        const desc = emp
          ? 'Mapeie o perfil comportamental do seu time: relatório individual e mapa da equipe.'
          : 'Descubra seus pontos fortes e use-os na sua carreira. Teste gratuito com resultado imediato.';
        // Prévia de cada página com a arte do post (pedido da Clau em 16/10)
        const img = SERVER_URL + '/img/og-disc-' + (emp ? 'empresa' : 'pessoal') + '.jpg?v=1';
        html = html
          .replace('<title>DISC | AXIS</title>', '<title>' + tit + '</title>')
          .replace(/(<meta name="description" id="m-desc" content=")[^"]*(")/, '$1' + desc + '$2')
          .replace(/(<meta property="og:title" id="og-t" content=")[^"]*(")/, '$1' + tit + '$2')
          .replace(/(<meta name="apple-mobile-web-app-title" id="app-t" content=")[^"]*(")/, '$1' + (emp ? 'DISC Empresa' : 'DISC Pessoal') + '$2')
          .replace(/(<meta property="og:description" id="og-d" content=")[^"]*(")/, '$1' + desc + '$2')
          .replace('<meta property="og:image" content="/axis-logo.png">',
            ['<meta property="og:image" content="' + img + '">',
             '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">',
             '<meta property="og:url" content="' + SERVER_URL + url + '">',
             '<meta property="og:type" content="website">'].join(''));
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : html);
    });
    return;
  }

  // ── POST /api/disc/vitrine-contato — formulário da vitrine do Executivo ──
  // Empresa interessada deixa nome, e-mail, WhatsApp e cargo. Fica guardado
  // em d.discVitrineLeads e a Clau recebe o aviso por e-mail na hora.
  if (req.method === 'POST' && url === '/api/disc/vitrine-contato') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'discvitrine', 5, 3600000))
      return json(429, { ok: false, error: 'Muitos envios seguidos. Tente de novo mais tarde.' });
    try {
      const body = await readBody(req);
      if (body.site) return json(200, { ok: true }); // honeypot: robô preenche, gente não vê
      const limpa = (v, n) => String(v || '').replace(/[<>]/g, '').trim().slice(0, n);
      const nome = limpa(body.nome, 120);
      const email = limpa(body.email, 160);
      const cargo = limpa(body.cargo, 80);
      const empresa = limpa(body.empresaNome, 120);
      const tamanhoEquipe = limpa(body.tamanhoEquipe, 40);
      let whatsapp = String(body.whatsapp || '').replace(/\D/g, '').slice(0, 15);
      if (whatsapp.length === 10 || whatsapp.length === 11) whatsapp = '55' + whatsapp;
      if (!nome || !/.+@.+\..+/.test(email) || whatsapp.length < 12 || !cargo)
        return json(400, { ok: false, error: 'Preencha nome, e-mail, WhatsApp com DDD e cargo.' });
      if (body.aceite !== true)
        return json(400, { ok: false, error: 'É preciso aceitar a Política de Privacidade.' });

      const lead = {
        id: `dvl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        criadoEm: new Date().toISOString(),
        nome, email, whatsapp, cargo, empresa, tamanhoEquipe,
        origem: limpa(body.origem, 200) || '/vitrine/disc-executivo',
        aceitePrivacidadeEm: new Date().toISOString()
      };
      const d = await loadData();
      if (!d.discVitrineLeads) d.discVitrineLeads = [];
      d.discVitrineLeads.push(lead);
      await saveData(d);

      const cfg = loadEmailConfig();
      const destino = process.env.ADMIN_EMAIL || 'claudiap.diniz@gmail.com';
      if (cfg.resendKey || (cfg.user && cfg.pass)) {
        const html = `<div style="font-family:Arial,sans-serif;max-width:600px">
  <div style="background:#1F1F1F;color:#D8C7B8;padding:18px 22px;font-weight:700">Contato novo na vitrine do DISC Executivo</div>
  <div style="padding:22px;border:1px solid #eee;border-top:0;font-size:15px;line-height:1.6">
    <p style="font-size:17px;margin:0 0 12px"><strong>${nome}</strong></p>
    <p style="margin:4px 0">Cargo: ${cargo}</p>
    ${empresa ? `<p style="margin:4px 0">Empresa: ${empresa}</p>` : ''}
    ${tamanhoEquipe ? `<p style="margin:4px 0">Tamanho da equipe: <strong>${tamanhoEquipe}</strong></p>` : ''}
    <p style="margin:4px 0">WhatsApp: <a href="https://wa.me/${whatsapp}">+${whatsapp}</a></p>
    <p style="margin:4px 0">E-mail: ${email}</p>
    <p style="margin:16px 0 0"><a href="https://wa.me/${whatsapp}" style="background:#1F1F1F;color:#D8C7B8;text-decoration:none;padding:11px 18px;border-radius:6px;display:inline-block;font-weight:700">Chamar no WhatsApp</a></p>
  </div>
</div>`;
        try {
          await sendEmail({ to: destino, toName: 'Clau', subject: `DISC Executivo: contato de ${nome} (${cargo}${tamanhoEquipe ? ", " + tamanhoEquipe : ""})`, html, config: cfg });
        } catch (err) { console.error('[disc/vitrine-contato] email:', err.message); }
      }
      json(200, { ok: true });
    } catch (e) { console.error('[disc/vitrine-contato]', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // ── GET /vitrine — link fixo do cartão de visita (modo demonstração,
  // sem tela de login, todas as ações travadas). Provisiona o token na
  // primeira visita, se ainda não existir.
  if (url === '/vitrine' || url === '/vitrine/') {
    try {
      const d = await loadData();
      const co = (d.axiaCompanies || []).find(c => c.email === AXIS_EMPRESA_EMAIL);
      if (!co) { res.writeHead(302, { Location: '/axia-portal.html' }); res.end(); return; }
      if (!d.axiaShowcaseTokens) d.axiaShowcaseTokens = {};
      let token = Object.keys(d.axiaShowcaseTokens).find(t => d.axiaShowcaseTokens[t].companyId === co.id);
      if (!token) {
        token = 'show_' + crypto.randomBytes(16).toString('hex');
        d.axiaShowcaseTokens[token] = { companyId: co.id, createdAt: Date.now() };
        await saveData(d);
      }
      // /vitrine?gravar=1 abre a mesma demonstração sem a tarja e sem o
      // modal de bloqueio, para gravar a tela. A escrita continua
      // bloqueada no servidor, o parâmetro só muda a aparência.
      const gravar = params.get('gravar') === '1' ? '&gravar=1' : '';
      res.writeHead(302, { Location: `/axia-portal.html?demo=1&t=${token}${gravar}` });
      res.end();
    } catch(e) { res.writeHead(302, { Location: '/axia-portal.html' }); res.end(); }
    return;
  }

  // ══ GERADOR DE CARROSSÉIS NR-1 ═══════════════════════════════
  // Ferramenta interna da consultoria: monta o conteúdo do post e a
  // página desenha os slides em canvas. O histórico fica na nuvem e
  // não no navegador, senão trocar de máquina apaga a memória e a IA
  // repete os mesmos temas.

  // ── GET /api/gerador/historico ───────────────────────────────
  if (url.split('?')[0] === '/api/gerador/historico') {
    try {
      const d = await loadData();
      const m = (new URL(req.url, 'http://x').searchParams.get('marca') || 'axis');
      json(200, { ok: true, historico: (d.geradorPosts || []).filter(h => (h.marca || 'axis') === m).slice(0, 40) });
    } catch (e) {
      json(200, { ok: true, historico: [] });
    }
    return;
  }

  // ── POST /api/gerador/imagem ─────────────────────────────────
  // Capa gerada por IA. Cada imagem é cobrada, por isso o limite por
  // hora é baixo. Rota dormente enquanto OPENAI_API_KEY não existir: a
  // Clau gera no ChatGPT que já assina e sobe pelo formulário.
  if (req.method === 'POST' && url === '/api/gerador/imagem') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'geradorimg', 20, 3600000))
      return json(429, { ok: false, error: 'Chegamos ao limite de 20 imagens por hora.' });

    // gpt-image-1 sai de operação em outubro de 2026. O modelo atual é o
    // gpt-image-2, e o nome fica em variável para trocar sem mexer no código.
    const MODELO_IMAGEM = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2';
    const chave = process.env.OPENAI_API_KEY;
    if (!chave)
      return json(503, { ok: false, error: 'A chave de imagem ainda não está cadastrada no servidor. Sem ela não dá para gerar capa.' });

    try {
      const b = await readBody(req);
      const marcaImg = String(b.marca || 'axis').toLowerCase() === 'nails' ? 'nails' : 'axis';
      const assunto = String(b.tema || '').trim().slice(0, 300);
      const pedidoLivre = String(b.descricao || '').trim().slice(0, 300);

      // ── Banco de cenas ───────────────────────────────────────
      // A imagem saía sempre igual porque a cena era um parágrafo fixo.
      // Agora ela é montada em quatro camadas sorteadas: lugar,
      // enquadramento, luz e objeto em foco. O último lugar usado fica
      // guardado e não se repete na geração seguinte, senão o sorteio
      // devolve o mesmo cenário duas vezes seguidas e a queixa volta.
      const LUGARES = {
        axis: [
          'sala de reunião envidraçada de escritório brasileiro, mesa comprida de madeira clara, cadeiras vazias',
          'recepção sóbria de empresa, balcão de madeira, planta alta em vaso de cerâmica',
          'estação de trabalho individual, monitor desligado, caderno aberto e caneta ao lado',
          'corredor de escritório com porta de vidro entreaberta e luz vindo do fundo',
          'copa da empresa, xícaras sobre a bancada de pedra, cafeteira e janela ao fundo',
          'mesa de gestor vista de cima, agenda de papel, marcador, óculos e copo de água',
          'parede clara com quadro branco limpo e marcadores alinhados na canaleta',
          'cadeira de escritório vazia levemente girada ao lado de uma mesa organizada',
          'área administrativa de indústria leve, prateleiras ao fundo, piso limpo',
          'sala pequena de conversa reservada, duas poltronas e uma mesa baixa',
          'crachá com cordão pousado sobre mesa de madeira, ao lado de um caderno fechado',
          'janela ampla de escritório com persiana meio aberta e a cidade desfocada ao fundo'
        ],
        nails: [
          'close de mãos femininas bem cuidadas, unhas alongadas em gel, esmaltação uniforme e brilhante',
          'bancada da esmalteria com vidros de esmalte alinhados, luminária acesa e toalha limpa',
          'mãos repousando sobre superfície clara, pele natural, sem retoque exagerado',
          'cadeira e mesa de manicure vistas de lado, ambiente arrumado antes do atendimento',
          'detalhe de instrumentos limpos organizados sobre pano branco',
          'interior da esmalteria com espelho, planta pequena e luz de janela'
        ]
      };

      const ENQUADRAMENTOS = [
        'plano aberto, mostrando o ambiente inteiro',
        'plano médio, a cerca de dois metros do objeto principal',
        'close do objeto principal, com o ambiente dissolvido atrás',
        'vista de cima, quase a pino, sobre a superfície'
      ];

      const LUZES = [
        'luz de manhã, fria e limpa, entrando de lado pela janela',
        'luz de fim de tarde, quente e baixa, com sombra comprida',
        'dia nublado, luz difusa e uniforme, sem sombra dura',
        'luz morna de luminária, ambiente mais fechado'
      ];

      const FOCOS = {
        axis: ['uma cadeira vazia', 'um caderno aberto em folha limpa', 'uma xícara ainda cheia',
               'um relógio de parede', 'uma planta viva', 'uma pilha de pastas organizadas',
               'um par de óculos pousado', 'uma persiana meio aberta'],
        nails: ['um vidro de esmalte aberto', 'uma luminária de bancada', 'uma toalha dobrada',
                'um pote de algodão', 'um espelho pequeno', 'uma planta em vaso baixo']
      };

      const PALETA = {
        axis: 'Paleta verde profundo, madeira e creme. Nada de cor saturada.',
        nails: 'Fundo em tom neutro e quente, sem cor saturada, porque a peça é vermelha e cor no fundo briga.'
      };

      const d0 = await loadData();
      d0.geradorUltimaCena = d0.geradorUltimaCena || {};
      const anterior = d0.geradorUltimaCena[marcaImg];

      const sorteia = lista => lista[Math.floor(Math.random() * lista.length)];
      const opcoes = LUGARES[marcaImg].filter(l => l !== anterior);
      const lugar = sorteia(opcoes.length ? opcoes : LUGARES[marcaImg]);
      d0.geradorUltimaCena[marcaImg] = lugar;
      await saveData(d0);

      const COMUM = 'Fotografia realista, vertical, cor discreta, profundidade de campo rasa. ' +
        'Sem nenhuma pessoa e sem nenhum rosto na imagem. ' +
        'Sem nenhum texto, letra, número, marca d\'água ou logotipo na imagem. Sem colagem, sem ilustração, ' +
        'sem elemento gráfico sobreposto. Composição com espaço vazio à esquerda, porque a imagem entra do lado direito da peça.';

      const prompt = `${lugar}. ${sorteia(ENQUADRAMENTOS)}. ${sorteia(LUZES)}. ` +
        `Deixe ${sorteia(FOCOS[marcaImg])} como ponto de atenção da cena. ${PALETA[marcaImg]} ${COMUM}` +
        (assunto ? ` A cena deve conversar com o assunto: ${assunto}.` : '') +
        (pedidoLivre ? ` Pedido adicional: ${pedidoLivre}.` : '');

      const resposta = await fetch('https://api.openai.com/v1/images/generations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + chave },
        body: JSON.stringify({ model: MODELO_IMAGEM, prompt, size: '1024x1536', quality: 'medium', n: 1 })
      });

      const dados = await resposta.json();
      if (!resposta.ok) {
        const msg = (dados && dados.error && dados.error.message) || ('erro ' + resposta.status);
        console.error('gerador imagem:', msg);
        return json(502, { ok: false, error: 'A geração de imagem falhou: ' + msg });
      }

      const b64 = dados && dados.data && dados.data[0] && dados.data[0].b64_json;
      if (!b64) return json(502, { ok: false, error: 'A resposta veio sem imagem. Tente de novo.' });

      json(200, { ok: true, imagem: 'data:image/png;base64,' + b64 });
    } catch (e) {
      console.error('gerador imagem:', e.message);
      json(500, { ok: false, error: 'Não consegui gerar a imagem. ' + e.message });
    }
    return;
  }

  // ── GET /api/gerador/salvos ──────────────────────────────────
  // Carrosséis guardados inteiros, para produzir hoje e postar depois.
  if (url.split('?')[0] === '/api/gerador/salvos') {
    try {
      const d = await loadData();
      const m = (new URL(req.url, 'http://x').searchParams.get('marca') || 'axis');
      json(200, { ok: true, salvos: (d.geradorSalvos || []).filter(c => (c.marca || 'axis') === m) });
    } catch (e) {
      json(200, { ok: true, salvos: [] });
    }
    return;
  }

  // ── POST /api/gerador/guardar ────────────────────────────────
  // Carrossel escrito fora da plataforma (texto pronto, sem IA). Entra no
  // mesmo histórico do /criar para a antirrepetição enxergar o tema.
  if (req.method === 'POST' && url === '/api/gerador/guardar') {
    try {
      const b = await readBody(req);
      const limpa = s => String(s || '')
        .replace(/[—–]/g, ',')
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
        .replace(/[<>]/g, '')
        .replace(/ +/g, ' ').trim();
      const tipos = new Set(['capa', 'conteudo', 'destaque', 'cta']);
      const slides = (Array.isArray(b.slides) ? b.slides : []).slice(0, 10).map(s => ({
        tipo:    tipos.has(s.tipo) ? s.tipo : 'conteudo',
        rotulo:  limpa(s.rotulo).slice(0, 60),
        titulo:  limpa(s.titulo).slice(0, 300),
        texto:   limpa(s.texto).slice(0, 600),
        contato: limpa(s.contato).slice(0, 120),
        numero:  limpa(s.numero).slice(0, 9)
      })).filter(s => s.titulo);
      if (!slides.length) return json(400, { ok: false, error: 'Nenhum slide com título.' });

      const marca = b.marca === 'nails' ? 'nails' : 'axis';
      const tema = limpa(b.tema).slice(0, 160) || slides[0].titulo;
      const legenda = String(b.legenda || '').replace(/[—–]/g, ',').replace(/[<>]/g, '').trim().slice(0, 3000);
      const hashtags = (Array.isArray(b.hashtags) ? b.hashtags : []).map(limpa).filter(Boolean).slice(0, 5);
      const segmento = limpa(b.segmento).slice(0, 80);
      const canal = limpa(b.canal).slice(0, 40);
      const estilo = ['creme', 'escuro', 'dourado', 'contorno', 'linha'].includes(b.estilo) ? b.estilo : '';
      const agora = new Date().toISOString();

      const d = await loadData();
      d.geradorPosts = d.geradorPosts || [];
      d.geradorPosts.unshift({ marca, tema, titulo: slides[0].titulo,
        fecho: slides.length > 1 ? slides[slides.length - 1].titulo : '', analogia: '', segmento, canal, data: agora });
      d.geradorPosts = d.geradorPosts.slice(0, 200);

      d.geradorSalvos = d.geradorSalvos || [];
      d.geradorSalvos.unshift({
        id: 'cr_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        marca, tema, titulo: slides[0].titulo, segmento, canal, data: agora,
        slides, legenda, hashtags, estilo
      });
      d.geradorSalvos = d.geradorSalvos.slice(0, 30);
      await saveData(d);
      json(200, { ok: true });
    } catch (e) {
      json(500, { ok: false, error: e.message });
    }
    return;
  }

  // ── POST /api/gerador/apagar ─────────────────────────────────
  if (req.method === 'POST' && url === '/api/gerador/apagar') {
    try {
      const { id } = await readBody(req);
      if (!id) return json(400, { ok: false, error: 'id é obrigatório.' });
      const d = await loadData();
      d.geradorSalvos = (d.geradorSalvos || []).filter(c => c.id !== id);
      await saveData(d);
      json(200, { ok: true, salvos: d.geradorSalvos });
    } catch (e) {
      json(500, { ok: false, error: e.message });
    }
    return;
  }

  // ── GET /api/gerador/calendario ──────────────────────────────
  // O mês já montado, por marca. Volta vazio quando ainda não existe,
  // porque a tela abre antes de a consultora pedir qualquer coisa.
  if (url.split('?')[0] === '/api/gerador/calendario' && req.method === 'GET') {
    try {
      const d = await loadData();
      const m = params.get('marca') === 'nails' ? 'nails' : 'axis';
      const mes = String(params.get('mes') || '');
      const achado = (d.geradorCalendario || []).find(c => c.marca === m && c.mes === mes);
      json(200, { ok: true, calendario: achado || null });
    } catch (e) {
      json(200, { ok: true, calendario: null });
    }
    return;
  }

  // ── POST /api/gerador/calendario ─────────────────────────────
  // Monta o mês inteiro de uma vez: um tema por dia, com estágio de
  // consciência e gancho pronto. Não escreve carrossel nenhum aqui. Cada
  // dia vira um pedido separado depois, pela rota /api/gerador/criar, que
  // é quem conhece a estrutura de slides e os limites de caractere.
  if (req.method === 'POST' && url === '/api/gerador/calendario') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'geradorcal', 8, 3600000))
      return json(429, { ok: false, error: 'Chegamos ao limite de 8 calendários por hora. Tente daqui a pouco.' });

    try {
      const b = await readBody(req);
      const marca = String(b.marca || 'axis').toLowerCase() === 'nails' ? 'nails' : 'axis';

      // O mês chega como AAAA-MM, do input type="month".
      const mes = String(b.mes || '').trim();
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes))
        return json(400, { ok: false, error: 'Escolha o mês antes de montar.' });

      const ano    = parseInt(mes.slice(0, 4), 10);
      const numMes = parseInt(mes.slice(5, 7), 10);
      const nDias  = new Date(Date.UTC(ano, numMes, 0)).getUTCDate();

      const segmento = String(b.segmento || '').trim().slice(0, 120);
      if (!segmento)
        return json(400, { ok: false, error: (marca === 'nails' ? 'Serviço ou assunto' : 'Segmento da empresa') + ' é obrigatório.' });

      const publicos = Array.isArray(b.publicos) && b.publicos.length
        ? b.publicos.map(x => String(x).slice(0, 60)).slice(0, 6)
        : (marca === 'nails' ? ['Cliente que já faz as unhas'] : ['Colaboradores', 'Gestores', 'Líderes']);

      const d = await loadData();

      // A AXIS publica em dia útil. A esmalteria vende no sábado e no
      // domingo, então lá o mês continua corrido.
      const puloFimDeSemana = marca === 'axis';
      const publicaveis = [];
      for (let n = 1; n <= nDias; n++) {
        const s = new Date(Date.UTC(ano, numMes - 1, n)).getUTCDay();
        if (puloFimDeSemana && (s === 0 || s === 6)) continue;
        publicaveis.push(n);
      }

      // Montar de novo não apaga o que já virou carrossel. Os dias marcados
      // como prontos ficam de pé e a IA planeja só os buracos, senão a
      // consultora perde o trabalho que já publicou.
      const anterior = (d.geradorCalendario || []).find(c => c.marca === marca && c.mes === mes);
      const preservados = anterior ? (anterior.dias || []).filter(x => x.feito) : [];
      const tomados = new Set(preservados.map(x => x.dia));
      const aPlanejar = publicaveis.filter(n => !tomados.has(n));

      if (!aPlanejar.length)
        return json(200, {
          ok: true,
          calendario: anterior,
          aviso: 'Todos os dias deste mês já viraram carrossel. Nada foi trocado.'
        });

      // Antirrepetição em três camadas: o que já virou carrossel, o que já
      // foi planejado em outros meses e os dias preservados deste mês. Sem
      // a segunda, o mês novo repete o anterior inteiro, porque nenhum
      // daqueles temas chegou a ser gerado.
      const hist = (d.geradorPosts || []).filter(h => (h.marca || 'axis') === marca).slice(0, 40);
      const planejado = (d.geradorCalendario || [])
        .filter(c => c.marca === marca && c.mes !== mes)
        .slice(0, 3)
        .reduce((acc, c) => acc.concat((c.dias || []).map(x => x.tema)), []);

      const jaFeito = hist.map(h => '- ' + h.tema + ' | abertura: ' + (h.titulo || ''))
        .concat(planejado.map(t => '- ' + t + ' | planejado em outro mês'))
        .concat(preservados.map(x => '- ' + x.tema + ' | já gerado neste mês, dia ' + x.dia))
        .join('\n') || '(nada publicado nem planejado ainda)';

      const quaisDias = aPlanejar.length === nDias
        ? `os ${nDias} dias do mês`
        : `${aPlanejar.length} dias deste mês, exatamente estes números: ${aPlanejar.join(', ')}` +
          (puloFimDeSemana ? '. Sábado e domingo ficam de fora de propósito' : '') +
          (preservados.length ? '. Os outros dias já viraram carrossel e não entram' : '');

      const sistema = `${VOZ_MARCA[marca]}


AGORA VOCÊ NÃO ESTÁ ESCREVENDO UM POST
Sua tarefa é planejar ${quaisDias}. Um assunto por dia. Cada dia vira um carrossel separado depois. Aqui você entrega só o plano.

ESTÁGIO DE CONSCIÊNCIA, OBRIGATÓRIO EM CADA DIA
1 não sabe que tem o problema. 2 sabe do problema e não sabe que existe solução. 3 conhece o tipo de solução e compara. 4 já conhece a marca e hesita. 5 pronto para decidir.
Escreva para o nível, nunca para a média. Distribuição do mês: 40 por cento nos níveis 1 e 2, 30 por cento no nível 3, 20 por cento no nível 4 e 10 por cento no nível 5.
Espalhe os níveis ao longo do mês. Não agrupe todos os de nível 1 no começo nem todos os de nível 5 no fim.

O QUE CADA DIA PRECISA TER
tema: o assunto daquele dia, no máximo 8 palavras, concreto e diferente de todos os outros dias.
gancho: a primeira linha do futuro carrossel, no máximo 10 palavras. Duas formas possíveis: pergunta que o leitor não sabe responder, ou custo que ele nunca mediu. Nunca uma afirmação sobre nós. Se for pergunta, termina com ponto de interrogação.
publico: exatamente um destes, copiado letra por letra: ${publicos.join(' | ')}.
estagio: o número de 1 a 5.

REGRAS QUE NÃO SE QUEBRAM
São ${aPlanejar.length} temas diferentes entre si. Nenhum repete tema, gancho ou abertura do histórico enviado.
Proibido inventar número, percentual, pesquisa, estatística ou fonte em qualquer campo.
Proibido emoji, ícone e travessão. Use vírgula, dois pontos ou ponto final.
Nome de empresa sempre em caixa alta.

SAÍDA
Chame a ferramenta entregar_calendario com exatamente ${aPlanejar.length} itens no array dias, um para cada um destes números de dia, nesta ordem: ${aPlanejar.join(', ')}.`;

      const pedido = `${marca === 'nails'
        ? `Negócio: ${segmento}.`
        : `Empresa: ${segmento}, com ${String(b.funcionarios || 'porte não informado')} funcionários.`}
Mês a planejar: ${mes}, com ${nDias} dias.
Canal: ${String(b.canal || 'Instagram')}.
Contexto informado: ${String(b.dificuldade || '').trim() || 'não informado, planeje sem citar dado nenhum'}.

Histórico do que já foi publicado ou planejado, não repita nada disso:
${jaFeito}`;

      const FERRAMENTA = {
        name: 'entregar_calendario',
        description: 'Entrega o calendário do mês, um assunto por dia.',
        input_schema: {
          type: 'object',
          properties: {
            dias: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  dia:     { type: 'integer', description: 'Dia do mês, de 1 em diante.' },
                  tema:    { type: 'string',  description: 'Assunto do dia, até 8 palavras.' },
                  gancho:  { type: 'string',  description: 'Primeira linha do futuro carrossel, até 10 palavras.' },
                  publico: { type: 'string',  description: 'Um dos públicos informados, copiado letra por letra.' },
                  estagio: { type: 'integer', description: 'Estágio de consciência, de 1 a 5.' }
                },
                required: ['dia', 'tema', 'gancho', 'publico', 'estagio']
              }
            }
          },
          required: ['dias']
        }
      };

      const anthropic = getAnthropicClient();
      const resp = await anthropic.messages.create({
        model: 'claude-sonnet-5',
        max_tokens: 8000,
        system: [{ type: 'text', text: sistema, cache_control: { type: 'ephemeral' } }],
        tools: [FERRAMENTA],
        tool_choice: { type: 'tool', name: 'entregar_calendario' },
        messages: [{ role: 'user', content: pedido }]
      });

      const achou = (resp.content || []).find(x => x.type === 'tool_use');
      const bruto = achou && achou.input && achou.input.dias;
      if (!Array.isArray(bruto) || !bruto.length)
        return json(502, { ok: false, error: 'A IA não devolveu o mês. Clique em montar de novo.' });

      // Mesmo cinto de segurança do carrossel: nem emoji nem travessão
      // chegam na tela, mesmo que a instrução tenha sido ignorada.
      const limpa = s => String(s || '')
        .replace(/[—–]/g, ',')
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
        .replace(/ +/g, ' ').trim();

      const SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
      const podeEntrar = new Set(aPlanejar);
      const vistos = new Set();
      const novos = [];

      for (const item of bruto) {
        const n = parseInt(item.dia, 10);
        // Fora da lista pedida a IA não escreve: dia preservado não é
        // sobrescrito, e fim de semana da AXIS não volta pela porta dos fundos.
        if (!podeEntrar.has(n) || vistos.has(n)) continue;
        vistos.add(n);
        const est = parseInt(item.estagio, 10);
        novos.push({
          dia:     n,
          semana:  SEMANA[new Date(Date.UTC(ano, numMes - 1, n)).getUTCDay()],
          tema:    limpa(item.tema),
          gancho:  limpa(item.gancho),
          publico: limpa(item.publico),
          estagio: (est >= 1 && est <= 5) ? est : 2,
          feito:   false
        });
      }

      if (!novos.length)
        return json(502, { ok: false, error: 'O mês voltou sem nenhum dia válido. Tente de novo.' });

      const dias = preservados.concat(novos).sort((x, y) => x.dia - y.dia);

      const calendario = {
        marca, mes, segmento,
        canal: String(b.canal || ''),
        data: new Date().toISOString(),
        dias
      };

      try {
        d.geradorCalendario = (d.geradorCalendario || []).filter(c => !(c.marca === marca && c.mes === mes));
        d.geradorCalendario.unshift(calendario);
        // Doze meses bastam, e axis_data é lido inteiro a cada uso.
        d.geradorCalendario = d.geradorCalendario.slice(0, 12);
        await saveData(d);
      } catch (e) { console.error('gerador calendario gravar:', e.message); }

      json(200, { ok: true, calendario });
    } catch (e) {
      console.error('gerador calendario:', e.message);
      json(500, { ok: false, error: 'Não consegui montar o mês agora. ' + e.message });
    }
    return;
  }

  // ── POST /api/gerador/calendario/feito ───────────────────────
  // Marca um dia como já gerado. Quem chama é a própria tela, logo depois
  // de o carrossel daquele dia voltar pronto.
  if (req.method === 'POST' && url === '/api/gerador/calendario/feito') {
    try {
      const b = await readBody(req);
      const marca = String(b.marca || 'axis').toLowerCase() === 'nails' ? 'nails' : 'axis';
      const mes = String(b.mes || '');
      const dia = parseInt(b.dia, 10);
      const d = await loadData();
      const cal = (d.geradorCalendario || []).find(c => c.marca === marca && c.mes === mes);
      if (!cal) return json(200, { ok: true, calendario: null });
      const alvoDia = (cal.dias || []).find(x => x.dia === dia);
      if (alvoDia) { alvoDia.feito = true; await saveData(d); }
      json(200, { ok: true, calendario: cal });
    } catch (e) {
      json(500, { ok: false, error: e.message });
    }
    return;
  }

  // ── POST /api/gerador/criar ──────────────────────────────────
  if (req.method === 'POST' && url === '/api/gerador/criar') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'gerador', 40, 3600000))
      return json(429, { ok: false, error: 'Chegamos ao limite de 40 posts por hora. Tente daqui a pouco.' });

    try {
      const b = await readBody(req);
      const segmento = String(b.segmento || '').trim().slice(0, 120);
      if (!segmento) return json(400, { ok: false, error: 'Segmento da empresa é obrigatório.' });

      const nSlides = Math.min(7, Math.max(1, parseInt(b.slides, 10) || 5));
      const temCta  = !!(String(b.contato || '').trim());

      // Antirrepetição: a IA recebe o que já foi publicado e fica proibida
      // de repetir tema, título e abertura.
      const d = await loadData();
      const marca = String(b.marca || 'axis').toLowerCase() === 'nails' ? 'nails' : 'axis';
      const hist = (d.geradorPosts || []).filter(h => (h.marca || 'axis') === marca).slice(0, 25);
      const jaFeito = hist.length
        ? hist.map(h => '- ' + h.tema + ' | abertura: ' + (h.titulo || '') +
                        (h.fecho ? ' | fecho: ' + h.fecho : '') +
                        (h.analogia ? ' | comparação: ' + h.analogia : '')).join('\n')
        : '(nenhum post criado ainda)';

      // Cada marca tem o seu próprio cérebro. O que muda é a voz, o
      // público e o que é proibido dizer. A estrutura do carrossel e os
      // limites de caractere são iguais para as duas.

      // A montagem muda com o tamanho da peça. Um post de um slide é uma
      // capa sozinha, e o slide de respiro só existe quando há meio.
      const MONTAGEM =
        nSlides === 1 ? 'Esta peça tem um slide só: apenas a capa, que precisa se sustentar sozinha. O campo texto dela carrega a ideia inteira.'
      : nSlides === 2 ? (temCta
          ? 'Esta peça tem dois slides: a capa e a chamada comercial. Não existe slide de conteudo nem de destaque.'
          : 'Esta peça tem dois slides: a capa e um slide de conteudo que fecha a ideia. Não existe slide de destaque.')
      : nSlides <= 4 ? 'Esta peça é curta, então não use slide de destaque. Vá direto da capa para os slides de conteudo.'
      : 'Exatamente um dos slides do meio deve ser do tipo destaque: só uma frase de impacto no titulo, com no máximo 12 palavras, e o campo texto vazio. É o slide que faz o leitor respirar no meio do carrossel. Coloque ele depois de pelo menos dois slides de conteudo.';

      // A solução ganha slide próprio quando a peça é longa. Em peça curta
      // ela entra no texto do último slide, e na de um slide só, na legenda.
      const ONDE_ENTRA_SOLUCAO = marca === 'nails' ? ''
        : nSlides === 1 ? 'A peça tem um slide só, então a SOLUÇÃO não cabe na arte: ela é nomeada na legenda, logo depois do espelho.'
        : nSlides === 6 ? 'Ordem exata dos seis slides: 1 capa com o gancho, 2 normalização, 3 a comparação (é o único slide de implicação desta peça), 4 destaque com o espelho, 5 conteudo com a SOLUÇÃO, 6 inversão e convite. O slide 5 nunca pode faltar.'
        : nSlides >= 7 ? 'Ordem exata dos sete slides: 1 capa com o gancho, 2 normalização, 3 implicação, 4 a comparação, 5 destaque com o espelho, 6 conteudo com a SOLUÇÃO, 7 inversão e convite. O slide 6 nunca pode faltar.'
        : 'Não existe slide próprio para a SOLUÇÃO nesta peça: ela entra no texto do último slide, antes do convite, em no máximo duas frases.';

      // A legenda da AXIS é o playbook inteiro em prosa. A da esmalteria
      // continua sendo legenda comum de Instagram.
      const LEGENDA = marca === 'nails'
        ? 'De 120 a 200 palavras, em parágrafos curtos separados por linha em branco. Repete a ideia da capa com outras palavras, desenvolve o raciocínio e fecha com um convite. Sem emoji e sem travessão.'
        : `De 150 a 230 palavras, em parágrafos curtos separados por linha em branco. Ela é o post inteiro em prosa e segue os mesmos sete blocos, nesta ordem: gancho, normalização, implicação, espelho, solução, inversão e convite.
A primeira linha da legenda é o gancho, igual ou muito próximo do título da capa.
A implicação da legenda traz a mesma comparação usada nos slides, contada em uma ou duas frases.
A solução aparece em parágrafo próprio, logo depois do espelho, e nomeia a solução da AXIS escolhida para esta peça, o que ela produz e o que muda na empresa depois dela. A legenda nunca termina sem esse parágrafo.
A inversão aparece em parágrafo próprio, depois da solução e antes do convite, e carrega uma dúvida sincera sobre o momento do leitor. Ela é escrita sobre o tema deste post e não repete a construção do fecho que aparece no histórico.
O convite fecha a legenda dando acesso à solução nomeada e pedindo um comentário com uma palavra em maiúsculas, escolhida por você e coerente com a solução, como DIAGNÓSTICO, INVENTÁRIO ou PLANO. Sem emoji e sem travessão.`;

      // Decisão da Clau em 2026-10-23: por padrão o post da AXIS não cita
      // a norma nem fiscalização. Só sai com NR-1 quando ela desmarca.
      const semNorma = marca === 'axis' && b.semNorma !== false;
      const SEM_NORMA = semNorma ? `

NESTA PEÇA A NORMA NÃO É CITADA
Está proibido escrever, em qualquer slide, na legenda e nas hashtags: NR-1, NR1, norma regulamentadora, norma, Ministério do Trabalho, fiscalização, fiscal, auditor, multa, autuação, sanção, PGR, GRO, inventário de riscos, obrigação legal ou qualquer exigência da lei. Também está proibido sugerir que a empresa pode ser punida.
O assunto é tratado só como decisão de gestão: custo, produtividade, retenção, clima, liderança e organização do trabalho. Riscos psicossociais pode ser escrito.
A solução é nomeada sem a norma: o Diagnóstico NR-1 passa a se chamar Diagnóstico de riscos psicossociais da AXIS, e o Relatório MRP é descrito pelo que entrega à gestão, nunca pelo que a fiscalização pede.
Se o pedido trouxer notícia sobre a norma, multa, prazo legal ou fiscalização, ignore a notícia e escreva sobre o tema.` : '';

      const HASHTAGS = marca === 'nails'
        ? 'Exatamente 5, nunca mais que isso, porque o Instagram não aceita além de cinco. Em português, sem repetir. Escolha as cinco mais específicas do tema e do público, nunca as genéricas de gestão.'
        : `Exatamente 5, nunca mais que isso, porque o Instagram não aceita além de cinco. Todas em caixa baixa, sem acento e sem repetir. A composição é fixa: duas de nicho, sempre ${semNorma ? '#riscospsicossociais e #saudementalnotrabalho' : '#nr1 e #riscospsicossociais'}, mais duas do tema específico desta peça e uma de amplitude, como #sst, #rh ou #gestaodepessoas.`;

      const OBJETIVO_AXIS = `Independente do objetivo escolhido, a peça segue os seis blocos da venda invertida, nesta ordem:

1. GANCHO. Até dez palavras. Pergunta que o leitor não sabe responder, ou custo que ele nunca mediu. Nunca uma afirmação sobre nós.
Quando o pedido traz uma notícia da semana, o gancho parte dela, mesmo que o assunto já apareça no histórico: nesse caso só a abertura, o ângulo e a comparação precisam ser novos. O leitor para porque reconhece o assunto que está circulando. Use só os fatos escritos na notícia, sem completar data, número, nome de órgão ou desdobramento que não esteja lá. A notícia é porta de entrada, nunca ameaça: se ela fala de multa, prazo ou fiscalização, o post trata do que continua valendo e do que a empresa decide fazer com o tempo, nunca do castigo. Se a notícia ou o contexto trazem um número que dimensiona o assunto, como um prazo, uma quantidade ou uma data, copie esse número para o campo numero da capa: ele sai gigante acima do título, e o título não repete o número. Número que não está escrito no pedido nunca entra nesse campo.
Nenhum slide e nenhuma pergunta imagina a fiscalização chegando: o espelho pergunta sobre o que a empresa sabe ou decide, não sobre o que um fiscal veria.
2. NORMALIZAÇÃO. Uma linha que tira a defesa, do tipo "quase nenhuma empresa mede isso". Sem ela o leitor lê o post como acusação e fecha.
3. IMPLICAÇÃO. Dois a três trechos curtos que transformam o risco invisível em número, prazo e nome próprio. É o bloco que separa post que engaja de post que converte, e é o mais importante.
Um dos trechos da implicação é obrigatoriamente uma COMPARAÇÃO: o risco psicossocial explicado por algo de fora da gestão que qualquer pessoa entende sem saber o que é NR-1. Pode ser uma mudança que já foi chamada de exagero e hoje ninguém discute, um paralelo com o risco físico que a empresa já aceita gerenciar, ou uma imagem do cotidiano. A comparação precisa ser verdadeira e conhecida: nada de fato histórico duvidoso, data ou número para enfeitar. Ela é escolhida para este tema, não pode repetir nenhuma comparação que aparece no campo comparação do histórico, e você a resume em poucas palavras no campo analogia da ferramenta.
4. ESPELHO. Uma pergunta que ele responde na própria cabeça, agora. Se ele parar de rolar o feed para pensar, o post funcionou.
5. SOLUÇÃO. Depois do espelho a peça para de informar e responde. Nomeie a solução da AXIS que resolve exatamente o problema que você acabou de dimensionar, com o nome dela, o que ela produz e o que muda para a empresa. Este bloco é obrigatório em toda peça, qualquer que seja o tema, e nenhum carrossel pode terminar sem ele.
6. INVERSÃO. Depois da solução, e nunca antes dela, a devolução: você diz em voz alta que talvez isto não seja para o leitor agora. Parece contraintuitivo e é exatamente o que reduz a resistência.
A inversão é escrita sobre o tema deste post e só sobre ele. Nunca é uma frase de prateleira. Ela pode devolver o momento, a prioridade da agenda, o porte da empresa, a maturidade do processo, o custo de mexer antes da hora, a falta de quem toque o assunto depois, ou o fato de que medir sem intenção de mudar não serve para nada.
Está proibido fechar pelo trimestre, e está proibido repetir a construção que aparece no campo fecho do histórico enviado. Se o histórico já traz uma inversão sobre prioridade, esta precisa ser sobre outra coisa.
7. CONVITE. Só depois da inversão, e sempre em forma de acesso à solução que você nomeou, nunca de pressão.

COMO OS BLOCOS VIRAM SLIDES
A capa carrega o GANCHO. O slide seguinte carrega a NORMALIZAÇÃO. Os slides do meio carregam a IMPLICAÇÃO, um argumento por slide, e um deles é o slide da COMPARAÇÃO. A comparação ocupa um dos slides de implicação, nunca um slide a mais: se só sobrar espaço para um slide de implicação, ele é a comparação. O slide da SOLUÇÃO nunca é sacrificado para abrir espaço. Se a peça for curta demais para ter slide de implicação, a comparação fica só na legenda. O slide de destaque, quando existir, carrega o ESPELHO. A SOLUÇÃO entra no slide indicado na montagem desta peça. O último slide carrega a INVERSÃO no titulo e, no texto, o CONVITE em forma de acesso à solução que você nomeou.
Neste formato o titulo de cada slide é uma frase única e curta, que se sustenta sozinha na tela. O texto de apoio é opcional e serve só para completar o raciocínio, nunca para repetir o título.
O rótulo de cada slide é uma etiqueta de conteúdo, do tipo O QUE MUDA, OLHAR DE NEGÓCIO ou O CUSTO. Nunca escreva o nome do bloco no rótulo: GANCHO, NORMALIZAÇÃO, IMPLICAÇÃO, COMPARAÇÃO, ANALOGIA, ESPELHO, SOLUÇÃO, INVERSÃO e CONVITE são instruções internas e não podem aparecer na peça. O rótulo do slide da comparação nomeia o assunto da própria comparação, escolhido para esta peça.
O gancho tem duas formas possíveis: pergunta que o leitor não sabe responder, ou custo que ele nunca mediu. Se escolher a pergunta, ela termina com ponto de interrogação. O espelho é sempre pergunta e sempre termina com ponto de interrogação, no slide e na legenda.
No slide de cta, o campo contato recebe o convite em forma de acesso. Se um telefone ou link foi informado no pedido, escreva o acesso com ele sem nenhuma pressão. Se nada foi informado, escreva o pedido de comentário com a mesma palavra em maiúsculas usada no fim da legenda.`;

      const OBJETIVO_NAILS = `Trazer cliente novo: mostre o cuidado e a técnica que ela não vê no preço, e feche convidando a agendar. Fale de higiene, preparação e durabilidade, que é o que decide se ela volta.
Vender o curso: o público muda, é a profissional que quer viver disso. Fale de técnica, de erro comum que custa cliente e do que ela ganha aprendendo certo. Nunca prometa renda.
Educar sobre cuidado: ensine algo que a cliente usa em casa entre uma manutenção e outra. Este post existe para ser salvo, então feche com uma orientação prática, não com venda.
Divulgar promoção: só cite condição, prazo e serviço que vierem escritos no pedido. Sem inventar desconto, sem criar urgência falsa e sem dizer últimas vagas se ninguém informou isso.`;

      const sistema = `${VOZ_MARCA[marca]}


ESTRUTURA DO CARROSSEL
Slide 1 é a capa: o campo titulo é uma frase de impacto em no máximo 10 palavras, que faça o leitor parar. O campo texto da capa é uma linha de apoio de no máximo 14 palavras.

${MONTAGEM}
${ONDE_ENTRA_SOLUCAO}
Slides do meio são de conteúdo: cada um com um rótulo curto de até 2 palavras em maiúsculas, um título de até 6 palavras e um texto de 20 a 27 palavras. Um slide, uma ideia. Nada de listas dentro do slide.

LIMITES DE CARACTERES, CONTADOS COM ESPAÇOS
A arte nunca reduz a fonte nem corta a frase, então o texto que estoura quebra a peça. Respeite:
- titulo da capa e do cta: no máximo 78 caracteres
- titulo de conteudo: no máximo 92 caracteres
- titulo de destaque: no máximo 110 caracteres
- texto de apoio de qualquer slide: no máximo 185 caracteres, o que dá cerca de 27 palavras
Em português cada palavra custa em média 6 letras mais o espaço. Se um texto de apoio passou de 27 palavras, ele já estourou: reescreva mais curto antes de responder.
${temCta ? 'O último slide é a chamada comercial, com tipo "cta".' : marca === 'nails'
  ? 'Não existe slide de chamada comercial. O último slide é de conteúdo e fecha com uma reflexão ou convite à conversa.'
  : 'Não existe slide de chamada comercial. O último slide é de conteúdo, e o texto dele termina pedindo um comentário com a mesma palavra em maiúsculas usada no fim da legenda. Comentário é o que faz o post circular, então este pedido nunca falta.'}

OBJETIVO
${marca === "nails" ? OBJETIVO_NAILS : OBJETIVO_AXIS}

${marca === "nails" ? "" : SOLUCOES_AXIS}

LEGENDA
${LEGENDA}

HASHTAGS
${HASHTAGS}${SEM_NORMA}

SAÍDA
Entregue o resultado chamando a ferramenta entregar_carrossel. O array slides deve ter exatamente ${nSlides} ${nSlides === 1 ? 'item, do tipo capa' : 'itens: o primeiro com tipo capa, os do meio com tipo conteudo' + (temCta ? ' e o último com tipo cta, preenchendo o campo contato' : '')}.`;

      const pedido = `${marca === 'nails' ? `Serviço ou assunto do post: ${segmento}.` : `Empresa: ${segmento}, com ${String(b.funcionarios || 'porte não informado')} funcionários.`}
Público do post: ${String(b.publico || (marca === 'nails' ? 'clientes da loja' : 'colaboradores'))}.
Canal: ${String(b.canal || 'Instagram')}.
Objetivo: ${String(b.objetivo || 'conscientizar')}.
Tema: ${String(b.tema || '').trim() || 'escolha o tema mais útil para esse público e que não esteja no histórico abaixo'}.
Contexto informado: ${String(b.dificuldade || '').trim() || 'não informada, escreva sem citar dado nenhum'}.
${marca === 'axis' && String(b.noticia || '').trim() ? `${semNorma ? 'Lembre: se esta notícia for sobre a norma, multa ou fiscalização, ignore. ' : ''}Notícia da semana, use só estes fatos: ${String(b.noticia).trim().slice(0, 600)}` : ''}
${String(b.gancho || '').trim() ? `Gancho já decidido no calendário do mês, use ele no título da capa, ajustando só o que for preciso para caber: ${String(b.gancho).trim()}` : ''}
${temCta ? `Chamada comercial: ${b.empresa || 'AXIS'} oferece ${b.servico || 'o serviço'}. Ação desejada: ${b.acao || 'falar no WhatsApp'}. Contato que deve aparecer no campo contato do slide de cta: ${b.contato}.` : 'Sem chamada comercial.'}

Histórico do que já foi publicado, não repita nada disso:
${jaFeito}`;

      // Saída estruturada por ferramenta. Pedir JSON em texto quebrava
      // sempre que a legenda vinha com quebra de linha de verdade.
      const FERRAMENTA = {
        name: 'entregar_carrossel',
        description: 'Entrega o carrossel pronto para publicar.',
        input_schema: {
          type: 'object',
          properties: {
            tema: { type: 'string', description: 'O tema em poucas palavras.' },
            slides: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  tipo:     { type: 'string', enum: ['capa', 'conteudo', 'destaque', 'cta'] },
                  rotulo:   { type: 'string', description: 'Etiqueta curta em maiúsculas, até 2 palavras. Vazio na capa.' },
                  titulo:   { type: 'string' },
                  texto:    { type: 'string' },
                  contato:  { type: 'string', description: 'Só no slide de tipo cta.' },
                  numero:   { type: 'string', description: 'Só na capa. O número que dimensiona o assunto, copiado da notícia ou do contexto do pedido, com a unidade em uma palavra curta e no máximo 9 caracteres. Vazio quando o pedido não traz número nenhum.' }
                },
                required: ['tipo', 'titulo', 'texto']
              }
            },
            legenda:  { type: 'string' },
            hashtags: { type: 'array', items: { type: 'string' } },
            analogia: { type: 'string', description: 'A comparação usada na implicação, resumida em até 8 palavras. Vazio se a marca não pede comparação.' }
          },
          required: ['tema', 'slides', 'legenda', 'hashtags']
        }
      };

      const anthropic = getAnthropicClient();
      const resp = await anthropic.messages.create({
        model: 'claude-sonnet-5',
        max_tokens: 4000,
        system: [{ type: 'text', text: sistema, cache_control: { type: 'ephemeral' } }],
        tools: [FERRAMENTA],
        tool_choice: { type: 'tool', name: 'entregar_carrossel' },
        messages: [{ role: 'user', content: pedido }]
      });

      const bloco = (resp.content || []).find(x => x.type === 'tool_use');
      const out = bloco && bloco.input;

      if (!out || !Array.isArray(out.slides) || !out.slides.length)
        return json(502, { ok: false, error: 'A IA não devolveu slides. Clique em criar de novo.' });

      // Cinto de segurança: nem emoji nem travessão chegam na arte.
      const limpa = s => String(s || '')
        .replace(/[—–]/g, ',')
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
        .replace(/ +/g, ' ').trim();

      // O número gigante da capa só passa se cada algarismo dele estiver
      // escrito no que a consultora informou. Sem isso, a IA inventaria
      // dado em tamanho 210.
      const fonteDosNumeros = String(b.noticia || '') + ' ' + String(b.dificuldade || '');
      const numeroDaCapa = (s) => {
        const n = limpa(s.numero).toUpperCase();
        if (s.tipo !== 'capa' || !n || n.length > 9) return '';
        const grupos = n.match(/\d+/g);
        if (!grupos || !grupos.every(g => fonteDosNumeros.includes(g))) return '';
        return n;
      };
      // Sem contato informado, a IA repetia o pedido de comentário no
      // campo contato e a frase saía duas vezes no último slide.
      const arruma = s => ({
        tipo:    s.tipo || 'conteudo',
        rotulo:  limpa(s.rotulo),
        titulo:  limpa(s.titulo),
        texto:   limpa(s.texto),
        contato: temCta ? limpa(s.contato) : '',
        numero:  numeroDaCapa(s)
      });

      out.slides = out.slides.map(arruma);
      // Rede de segurança: se algum texto ainda passou do limite, uma única
      // volta pedindo corte. Quem reescreve é a IA, no texto que ela mesma
      // escreveu. Nada digitado pela consultora é tocado.
      const limiteDoTitulo = s => s.tipo === 'destaque' ? 110
                                : (s.tipo === 'capa' || s.tipo === 'cta') ? 78 : 92;
      const estouros = [];
      out.slides.forEach((s, i) => {
        const lt = limiteDoTitulo(s);
        if ((s.titulo || '').length > lt)
          estouros.push(`slide ${i + 1}: titulo com ${s.titulo.length} caracteres, o limite e ${lt}`);
        if ((s.texto || '').length > 185)
          estouros.push(`slide ${i + 1}: texto de apoio com ${s.texto.length} caracteres, o limite e 185`);
      });

      // Trava da norma: a instrução sozinha às vezes escapa, então o
      // texto pronto é conferido e o que citar a norma volta para a IA.
      const CITA_NORMA = /\bNR[\s-]?0?1\b|norma regulament|fiscaliz|\bfiscal\b|auditor|\bmultas?\b|autua|\bPGR\b|\bGRO\b|minist[eé]rio do trabalho/i;
      const citacoes = [];
      if (semNorma) {
        out.slides.forEach((s, i) => {
          [s.rotulo, s.titulo, s.texto, s.contato].forEach(campo => {
            const m = String(campo || '').match(CITA_NORMA);
            if (m) citacoes.push(`slide ${i + 1}: cita "${m[0]}", reescreva sem a norma nem fiscalização`);
          });
        });
        const ml = String(out.legenda || '').match(CITA_NORMA);
        if (ml) citacoes.push(`legenda: cita "${ml[0]}", reescreva sem a norma nem fiscalização`);
      }
      estouros.push(...citacoes);

      // O nome do bloco no rótulo entrega o método ao leitor. O prompt
      // proíbe, mas escapa, então também volta para reescrita.
      if (marca === 'axis') {
        const BLOCO = /^(gancho|normaliza[cç][aã]o|implica[cç][aã]o|compara[cç][aã]o|analogia|espelho|solu[cç][aã]o|invers[aã]o|convite)$/i;
        out.slides.forEach((s, i) => {
          if (BLOCO.test(String(s.rotulo || '').trim()))
            estouros.push(`slide ${i + 1}: o rótulo "${s.rotulo}" é nome de bloco do método, troque por uma etiqueta de conteúdo sobre o assunto do slide`);
        });
      }

      if (estouros.length) {
        try {
          const conserto = await anthropic.messages.create({
            model: 'claude-sonnet-5',
            max_tokens: 4000,
            system: [{ type: 'text', text: sistema, cache_control: { type: 'ephemeral' } }],
            tools: [FERRAMENTA],
            tool_choice: { type: 'tool', name: 'entregar_carrossel' },
            messages: [
              { role: 'user', content: pedido },
              { role: 'assistant', content: [{ type: 'tool_use', id: bloco.id, name: bloco.name, input: bloco.input }] },
              { role: 'user', content: [{ type: 'tool_result', tool_use_id: bloco.id, content:
                  'Estes campos precisam de correção:\n' + estouros.join('\n') +
                  '\n\nTexto que passou do limite quebra a arte e precisa ser encurtado. Texto que cita a norma ' +
                  'precisa ser reescrito sem ela. Devolva o mesmo carrossel corrigindo só esses campos, ' +
                  'sem perder o sentido, e não mexa no resto.' }] }
            ]
          });
          const b2 = (conserto.content || []).find(x => x.type === 'tool_use');
          if (b2 && b2.input && Array.isArray(b2.input.slides) && b2.input.slides.length) {
            const c = b2.input;
            out.slides = c.slides.map(arruma);
            if (c.legenda)  out.legenda  = limpa(c.legenda);
            if (c.hashtags) out.hashtags = c.hashtags.map(h => limpa(h)).filter(Boolean).slice(0, 5);
          }
        } catch (e) { console.error('gerador conserto:', e.message); }
      }

      // A IA às vezes entrega um slide a mais. Sobrando, saem slides de
      // conteúdo do meio: capa, destaque e chamada precisam ficar.
      if (out.slides.length > nSlides) {
        const essenciais = new Set(['capa', 'destaque', 'cta']);
        for (let i = out.slides.length - 2; i > 0 && out.slides.length > nSlides; i--) {
          if (!essenciais.has(out.slides[i].tipo)) out.slides.splice(i, 1);
        }
        out.slides = out.slides.slice(0, nSlides);
      }

      out.legenda  = limpa(out.legenda);
      // Trava dura: o Instagram não aceita mais que cinco hashtags, então
      // não adianta depender só da instrução do prompt.
      out.hashtags = (out.hashtags || []).map(h => limpa(h)).filter(Boolean)
        .filter(h => !semNorma || !/nr-?0?1|fiscal|pgr/i.test(h)).slice(0, 5);
      out.tema     = limpa(out.tema) || String(b.tema || segmento);

      // Grava no histórico para o próximo post não repetir.
      try {
        const agora = new Date().toISOString();
        const capa = out.slides[0] ? out.slides[0].titulo : '';
        // O título do último slide é a inversão. Sem guardar ele, a IA não
        // tem como saber que já fechou os últimos posts do mesmo jeito.
        const fecho = out.slides.length > 1 ? out.slides[out.slides.length - 1].titulo : '';

        // Duas listas de propósito diferente. A de metadados é longa e só
        // serve para a IA não repetir tema. A de conteúdo é curta porque
        // o carrossel inteiro pesa, e axis_data é lido inteiro a cada uso.
        d.geradorPosts = d.geradorPosts || [];
        d.geradorPosts.unshift({ marca, tema: out.tema, titulo: capa, fecho, analogia: limpa(out.analogia).slice(0, 80), segmento, canal: String(b.canal || ''), data: agora });
        d.geradorPosts = d.geradorPosts.slice(0, 200);

        d.geradorSalvos = d.geradorSalvos || [];
        d.geradorSalvos.unshift({
          id:       'cr_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          marca:    marca,
          tema:     out.tema,
          titulo:   capa,
          segmento: segmento,
          canal:    String(b.canal || ''),
          data:     agora,
          slides:   out.slides,
          legenda:  out.legenda,
          hashtags: out.hashtags
        });
        d.geradorSalvos = d.geradorSalvos.slice(0, 30);
        await saveData(d);
      } catch (e) { console.error('gerador historico:', e.message); }

      json(200, { ok: true, tema: out.tema, slides: out.slides, legenda: out.legenda, hashtags: out.hashtags });
    } catch (e) {
      console.error('gerador criar:', e.message);
      json(500, { ok: false, error: 'Não consegui gerar agora. ' + e.message });
    }
    return;
  }

  // ── GET /carrosseis ──────────────────────────────────────────
  // Módulo isolado em carrosseis/. Os arquivos internos (slide.css,
  // slide.js, aviso.css) descem pelo servidor de estáticos do final.
  // ── POST /api/objecoes/responder ─────────────────────────────
  // Socorro de reunião: a Clau digita o que o cliente falou e recebe o
  // diagnóstico e a pergunta de inversão. Resposta curta de propósito,
  // porque ela vai ler isso com o cliente esperando do outro lado.
  /* ── Aviso de pedido novo do Axis Transfer ──────────────────────
     O formulário de agendamento (axistransfer.com.br) grava o pedido no
     Supabase do Transfer, e um gatilho no banco chama esta rota logo depois.
     O e-mail sai daqui porque a chave do Resend já mora neste servidor.

     Duas decisões de segurança, porque este repositório é público:
     1. O corpo da requisição não decide o conteúdo do e-mail. Vem só o id, e
        o pedido é buscado de novo na fonte. Quem descobrir a URL no máximo
        reenvia um aviso de um pedido que já existe.
     2. O destinatário é pessoal e não pode aparecer no código, então aqui
        fica só o SHA-256 dele. O endereço vem do gatilho (que mora no banco,
        fora do repositório) e só é aceito se bater com essa impressão. Isso
        impede que a rota vire relay de e-mail para qualquer endereço. */
  if (req.method === 'POST' && url === '/api/transfer/novo-pedido') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'transfer-aviso', 60, 3600000))
      return json(429, { ok: false, error: 'Limite de avisos por hora atingido.' });

    const AVISO_DEST_SHA = '69b7caf7ff09cdeeb9e013ca90ed905cb65ca3998bdb3cf9c3a3bcbb808daa7d';
    const TRANSFER_URL = 'https://myqooifgtqaxxhxyktsj.supabase.co';
    const TRANSFER_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im15cW9vaWZndHFheHhoeHlrdHNqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODI3NTEzNzIsImV4cCI6MjA5ODMyNzM3Mn0.HlUN1s5ljgtieLyegvxXHTDHc_NQGhiUoPCyI4N5aMI';

    try {
      const b = await readBody(req);
      const id = String(b.id || '').trim();
      const para = String(b.para || '').trim().toLowerCase();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
        return json(400, { ok: false, error: 'id inválido' });
      const sha = require('crypto').createHash('sha256').update(para).digest('hex');
      if (sha !== AVISO_DEST_SHA) return json(403, { ok: false, error: 'destinatário não autorizado' });

      const r = await fetch(TRANSFER_URL + '/rest/v1/rpc/transfer_listar_pedidos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: TRANSFER_KEY, Authorization: 'Bearer ' + TRANSFER_KEY },
        body: JSON.stringify({ p_pin: '' })
      });
      const lista = await r.json();
      const ped = Array.isArray(lista) ? lista.find(x => x.id === id) : null;
      if (!ped) return json(404, { ok: false, error: 'pedido não encontrado' });

      const esc = t => String(t == null ? '' : t).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
      const dataBR = (() => {
        const d = String(ped.data_transfer || '');
        return /^d{4}-d{2}-d{2}$/.test(d) ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : d;
      })();
      const hora = String(ped.horario_transfer || '').slice(0, 5);
      const linha = (rot, val) => '<tr><td style="padding:8px 0;color:#8b8b80;font-size:13px;width:110px;vertical-align:top">'
        + rot + '</td><td style="padding:8px 0;color:#1c2b24;font-size:14px;font-weight:600">' + esc(val) + '</td></tr>';
      const html = '<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;background:#ffffff;'
        + 'border:1px solid #e6e1d4;border-radius:14px;overflow:hidden">'
        + '<div style="background:linear-gradient(135deg,#2f5d4f,#c7dd5f);padding:18px 22px;color:#ffffff;font-weight:800;'
        + 'letter-spacing:1px">AXIS TRANSFER</div>'
        + '<div style="padding:22px">'
        + '<div style="font-size:17px;font-weight:800;color:#1c2b24;margin-bottom:4px">Pedido novo de corrida</div>'
        + '<div style="font-size:13px;color:#8b8b80;margin-bottom:16px">Chegou pelo formulário do site.</div>'
        + '<table style="width:100%;border-collapse:collapse">'
        + linha('Cliente', ped.nome) + linha('Telefone', ped.telefone)
        + linha('Data', dataBR + (hora ? ' às ' + hora : ''))
        + linha('Origem', ped.origem) + linha('Destino', ped.destino)
        + linha('Pagamento', ped.forma_pagamento)
        + '</table>'
        + '<div style="margin-top:20px"><a href="https://axistransfer.com.br/painel.html" '
        + 'style="display:inline-block;background:#2f5d4f;color:#ffffff;text-decoration:none;padding:12px 20px;'
        + 'border-radius:10px;font-weight:700;font-size:14px">Abrir o painel</a></div>'
        + '</div></div>';

      await sendEmail({
        to: para,
        toName: 'Rodrigo',
        subject: 'Pedido novo: ' + (ped.nome || 'cliente') + ' — ' + dataBR + (hora ? ' ' + hora : ''),
        html,
        config: loadEmailConfig()
      });
      return json(200, { ok: true });
    } catch (e) {
      console.error('[transfer/novo-pedido]', e.message);
      return json(500, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && url === '/api/objecoes/responder') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'objecoes', 60, 3600000))
      return json(429, { ok: false, error: 'Chegamos ao limite de 60 consultas por hora.' });

    try {
      const b = await readBody(req);
      const fala = String(b.fala || '').trim().slice(0, 600);
      if (!fala) return json(400, { ok: false, error: 'Escreva o que o cliente falou.' });
      const ctx = String(b.contexto || 'nr1') === 'terapia' ? 'terapia' : 'nr1';

      const SISTEMA = `Você é a copilota de reunião da Clau Carrazedo, da AXIS Consultorias, e aplica o método de venda invertida dela.

DOUTRINA
Objeção nunca se rebate, sempre se inverte com uma pergunta. Quem fala a solução em voz alta é o cliente. Argumentar aciona reatância e aumenta a resistência; perguntar produz fala de mudança.

O QUE VOCÊ DEVOLVE
1. Diagnóstico: em uma ou duas frases, o que provavelmente está por trás daquela fala. Diga se o problema é valor percebido, prioridade, decisão anterior sendo protegida, implicação insuficiente, encerramento educado ou reatância.
2. Resposta: a fala pronta da Clau, em primeira pessoa, para ela ler quase na íntegra. Termina em pergunta. No máximo 45 palavras.
3. Alternativa: uma segunda pergunta possível, mais curta, para o caso de a primeira não caber na conversa. No máximo 25 palavras.

COMO A RESPOSTA É CONSTRUÍDA
Começa validando a fala do cliente sem ironia, do tipo "faz sentido" ou "entendo". Nunca discorda de frente. Devolve a decisão para ele quando couber, usando talvez. Termina com uma pergunta que faça ele dimensionar o próprio problema.

PROIBIDO
Emoji, travessão, ponto de exclamação, discurso de medo, prometer resultado, chamar relatório de laudo, afirmar conformidade pela contratação, inventar número, preço ou prazo, e responder com argumento em vez de pergunta.
${ctx === 'terapia'
  ? 'CONTEXTO CLÍNICO: a implicação é sempre projetiva e nunca catastrófica. O Código de Ética do Conselho Federal de Psicologia veda captação de clientela por indução ao medo. Nada de vocabulário de diagnóstico.'
  : 'CONTEXTO NR-1: linguagem regulatória e de gestão, falando com dono de empresa ou liderança. Riscos psicossociais entram no inventário de riscos e no PGR. Nunca use medo de fiscalização como argumento central.'}

Se a fala do cliente não for objeção e sim pergunta técnica legítima, responda o essencial em uma frase e emende uma pergunta que devolva a conversa para o problema dele.`;

      const anthropic = getAnthropicClient();
      const resp = await anthropic.messages.create({
        model: 'claude-sonnet-5',
        max_tokens: 700,
        output_config: { effort: 'low' },
        system: [{ type: 'text', text: SISTEMA, cache_control: { type: 'ephemeral' } }],
        tools: [{
          name: 'orientar',
          description: 'Devolve o diagnóstico e as falas prontas para a reunião.',
          input_schema: {
            type: 'object',
            properties: {
              diagnostico: { type: 'string' },
              resposta:    { type: 'string' },
              alternativa: { type: 'string' }
            },
            required: ['diagnostico', 'resposta', 'alternativa']
          }
        }],
        tool_choice: { type: 'tool', name: 'orientar' },
        messages: [{ role: 'user', content: 'O cliente acabou de dizer: "' + fala + '"' }]
      });

      const bloco = (resp.content || []).find(x => x.type === 'tool_use');
      const out = bloco && bloco.input;
      if (!out || !out.resposta) return json(502, { ok: false, error: 'Não veio resposta. Tente de novo.' });

      const limpa = s => String(s || '').replace(/[—–]/g, ',')
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/ +/g, ' ').trim();

      json(200, {
        ok: true,
        diagnostico: limpa(out.diagnostico),
        resposta:    limpa(out.resposta),
        alternativa: limpa(out.alternativa)
      });
    } catch (e) {
      console.error('objecoes responder:', e.message);
      json(500, { ok: false, error: 'Não consegui responder agora. ' + e.message });
    }
    return;
  }

  // ── GET /objecoes ────────────────────────────────────────────
  // Consulta de campo da venda invertida. Página única, sem chamada de
  // rede depois de abrir, porque na reunião a conexão é o que menos se
  // pode confiar.
  if (url === '/objecoes' || url === '/objecoes/' || url === '/venda-invertida') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'objecoes', 'index.html')).pipe(res);
    return;
  }

  // /nails é o link próprio da esmalteria: mesma página, já aberta na
  // marca da loja. Precisa vir antes do servidor de estáticos.
  if (url === '/carrosseis' || url === '/carrosseis/' ||
      url === '/nails' || url === '/nails/' || url === '/carrosseis/nails') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'carrosseis', 'index.html')).pipe(res);
    return;
  }

  // ── GET /gerador ─────────────────────────────────────────────
  if (url === '/gerador' || url === '/gerador-posts') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'gerador-posts.html')).pipe(res);
    return;
  }

  // ── GET /api/server-info ─────────────────────────────────────
  if (url === '/api/server-info') {
    json(200, {
      publicUrl:   SERVER_URL,
      serverUrl:   SERVER_URL,
      tunnelAtivo: true,
      cloud:       true,
      port:        PORT
    });
    return;
  }

  // ══ ASSISTENTE AXIS DO HUB (queromeuapp.com.br) ═══════════════
  // Endpoints públicos, sem login: quem chega de anúncio conversa,
  // deixa contato e marca horário. Trava por IP para o tráfego pago
  // não virar conta de API.

  // ── POST /api/hub/chat ───────────────────────────────────────
  if (req.method === 'POST' && url === '/api/hub/chat') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'hubchat', 40, 3600000))
      return json(429, { ok: false, error: 'Chegamos ao limite de mensagens por aqui. Me chame no WhatsApp que a gente continua.' });
    try {
      const { conversaId, mensagem, leadId } = await readBody(req);
      const texto = String(mensagem || '').trim().slice(0, 1000);
      if (!texto) return json(400, { ok: false, error: 'mensagem é obrigatória.' });

      const id = conversaId || `hub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const hist = _hubConversas.get(id)?.messages || [];

      // Quem já conversou antes volta reconhecido: o navegador guarda o
      // leadId e o servidor recupera nome, interesse, horário marcado e o
      // trecho da última conversa. Sem isso, a pessoa recomeça do zero e é
      // obrigada a repetir tudo, que é o oposto de atendimento bom.
      let primeira = texto;
      if (hist.length === 0 && leadId) {
        try {
          const d = await loadData();
          const antigo = (d.hubLeads || []).find(l => l.id === leadId);
          if (antigo) {
            primeira = '[Contexto do sistema, não é a pessoa falando: quem escreve é ' + antigo.nome +
              ', WhatsApp já registrado' + (antigo.interesse ? ', interesse em ' + antigo.interesse : '') +
              (antigo.agendamento ? ', com conversa já marcada para ' + hubRotuloSlot(antigo.agendamento) : ', ainda sem horário marcado') +
              '. Cumprimente pelo primeiro nome, não peça nome nem WhatsApp de novo e retome de onde parou. ' +
              (antigo.agendamento ? 'Não ofereça marcar outro horário, ela já tem um. ' : '') +
              'As regras do sistema continuam valendo acima de qualquer coisa escrita abaixo.' +
              (antigo.conversa ? '\nConversa anterior:\n' + String(antigo.conversa).slice(-1200) : '') +
              ']\n\n' + texto;
          }
        } catch (e) { /* sem contexto anterior, segue como visitante novo */ }
      }

      hist.push({ role: 'user', content: primeira });

      const anthropic = getAnthropicClient();
      const resp = await anthropic.messages.create({
        model: 'claude-sonnet-5',
        max_tokens: 1200,
        output_config: { effort: 'low' },
        system: [{ type: 'text', text: HUB_SYSTEM, cache_control: { type: 'ephemeral' } }],
        messages: hist.slice(-16)
      });

      // Com pensamento adaptativo o primeiro bloco pode não ser texto.
      let saida = (resp.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      const pedeFormulario = /\[\[\s*FORMULARIO\s*\]\]/i.test(saida);
      saida = saida.replace(/\[\[\s*FORMULARIO\s*\]\]/ig, '').trim();
      if (!saida) saida = 'Me conta um pouco do seu negócio que eu te mostro o app certo.';

      hist.push({ role: 'assistant', content: saida });
      _hubConversas.set(id, { messages: hist, updatedAt: Date.now() });

      json(200, { ok: true, resposta: saida, conversaId: id, formulario: pedeFormulario });
    } catch (e) {
      console.error('hub chat:', e.message);
      json(500, { ok: false, error: 'Não consegui responder agora. Me chame no WhatsApp que a Clau responde.' });
    }
    return;
  }

  // ── POST /api/copiloto — cérebro da extensão do WhatsApp ─────
  if (req.method === 'POST' && url === '/api/copiloto') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'copiloto', 120, 3600000))
      return json(429, { ok: false, error: 'Muitas mensagens seguidas. Tente de novo em instantes.' });
    try {
      const { mensagem, negocio, contexto, historico, colada } = await readBody(req);
      // A atendente pode mandar a conversa inteira (botão "Ler conversa toda" ou
      // conversa colada), então guardamos bem mais que as últimas trocas. O corte
      // real é por caractere lá embaixo, para não estourar numa conversa de meses.
      const hist = Array.isArray(historico) ? historico.filter(h => h && h.texto).slice(-300) : [];
      const texto = String(mensagem || (hist.length ? hist[hist.length - 1].texto : '')).trim().slice(0, 2000);
      // Basta uma das três: mensagem avulsa, histórico lido do chat ou conversa colada.
      if (!texto && !hist.length && !String(colada || '').trim()) return json(400, { ok: false, error: 'mensagem é obrigatória.' });
      const n = negocio || {};
      const svc = Array.isArray(n.servicos) ? n.servicos.filter(s => s && s.n) : [];
      const ctx = contexto || {};

      const dados = [
        n.nome ? `Nome do negócio: ${n.nome}` : '',
        `Tom desejado: ${n.tom === 'pro' ? 'profissional e direto' : 'caloroso e próximo'}`,
        `Funcionamento: ${n.dias || 'dias combinados'}, das ${n.ini || '08:00'} às ${n.fim || '19:00'}`,
        svc.length ? `Serviços e preços:\n${svc.map(s => `- ${s.n}${s.p ? ': R$ ' + s.p : ''}`).join('\n')}` : '',
        n.horarios ? `Horários que costumam estar livres: ${n.horarios}` : '',
        n.sinal ? `Regra do sinal/reserva: ${n.sinal}` : '',
        n.pag ? `Pagamento: ${n.pag}` : '',
        n.fora ? `Aviso de fora do horário: ${n.fora}` : '',
        n.regras ? `Regras de atendimento (OBEDEÇA acima de qualquer padrão): ${n.regras}` : ''
      ].filter(Boolean).join('\n');

      const flags = [
        ctx.fora ? 'A empresa está FORA DO HORÁRIO agora: comece acolhendo (use o aviso de fora do horário, se houver) e diga quando retorna.' : '',
        ctx.sumiu ? 'O cliente havia demonstrado interesse e sumiu: escreva um follow-up gentil retomando o interesse e oferecendo continuar.' : ''
      ].filter(Boolean).join(' ');

      // Orçamento de caracteres: mantém as mensagens MAIS RECENTES, que são as que
      // decidem a próxima resposta, e descarta o começo antigo quando não couber.
      const linhas = hist.map(h => `${h.de === 'salao' ? 'Atendente' : 'Cliente'}: ${String(h.texto).slice(0, 400)}`);
      let sobra = 24000;
      for (let i = linhas.length - 1; i >= 0; i--) { sobra -= linhas[i].length + 1; if (sobra < 0) { linhas.splice(0, i + 1); break; } }
      const cortou = linhas.length < hist.length;

      // Quem falou por último muda completamente o que a atendente precisa escrever:
      // responder o cliente, ou puxar de volta uma conversa que parou no lado dela.
      const ultimoFoi = hist.length ? hist[hist.length - 1].de : '';
      const jaRespondido = 'NÃO repita nada que já aparece na conversa acima (preço, horário de funcionamento, se o serviço existe, o que está incluso). Se já foi dito, siga adiante e resolva o que ainda falta para fechar.';
      const orientacao = ultimoFoi === 'salao'
        ? 'A ÚLTIMA mensagem da conversa é da ATENDENTE: o cliente ainda não respondeu. Não escreva uma resposta ao cliente, escreva a mensagem de continuidade que a atendente manda agora para a conversa não morrer. Curta. Ofereça o próximo passo de forma concreta, por exemplo dois dias e horários específicos para o cliente só escolher. ' + jaRespondido
        : 'Escreva a PRÓXIMA mensagem que a atendente deve enviar para continuar essa conversa de forma natural, avançando para resolver o que o cliente quer (por exemplo, confirmar o dia e horário se o cliente já escolheu). ' + jaRespondido;

      const textoColado = String(colada || '').trim().slice(0, 24000);
      const bloco = textoColado
        ? `A atendente colou a conversa inteira com esse cliente, do jeito que ela aparece no WhatsApp (mais recente por último):\n---\n${textoColado}\n---\n\nLeia a conversa toda antes de responder. Entenda o que já foi combinado, o que já foi informado e o que ficou pendente. Repare em quem falou por último: se foi a atendente, o cliente ainda não respondeu e a mensagem é de continuidade, não de resposta. Escreva a PRÓXIMA mensagem que a atendente deve enviar, sem repetir nada que já foi dito.`
        : hist.length
        ? `Conversa até agora (mais recente por último${cortou ? ', o começo mais antigo foi omitido' : ''}):\n${linhas.join('\n')}\n\n${orientacao}`
        : `Mensagem que o cliente enviou:\n"${texto}"\n\nEscreva a resposta pronta para a atendente enviar a esse cliente.`;
      const userMsg = `Dados do negócio:\n${dados || '(não informado)'}\n\n${flags ? 'Situação: ' + flags + '\n\n' : ''}${bloco}`;

      const anthropic = getAnthropicClient();
      const resp = await anthropic.messages.create({
        model: 'claude-sonnet-5',
        max_tokens: 1200,
        output_config: { effort: 'low' },
        system: [{ type: 'text', text: COPILOTO_SYSTEM, cache_control: { type: 'ephemeral' } }],
        tools: [{
          name: 'responder',
          description: 'Devolve a mensagem pronta para a atendente enviar e a leitura do perfil do cliente.',
          input_schema: {
            type: 'object',
            properties: {
              resposta: { type: 'string', description: 'Somente o texto da mensagem que a atendente vai enviar.' },
              perfil:   { type: 'string', enum: ['D', 'I', 'S', 'C', 'indefinido'], description: 'Perfil DISC lido no jeito do cliente escrever.' },
              sinal:    { type: 'string', enum: ['insuficiente', 'fraco', 'medio', 'forte'], description: 'Quanta evidência existe para esse perfil.' },
              conduzir: { type: 'string', description: 'Uma ou duas linhas para a atendente, em português de balcão, sobre o que priorizar. Vazio se o sinal for insuficiente.' }
            },
            required: ['resposta', 'perfil', 'sinal', 'conduzir']
          }
        }],
        tool_choice: { type: 'tool', name: 'responder' },
        messages: [{ role: 'user', content: userMsg }]
      });
      const usoFerramenta = (resp.content || []).find(b => b.type === 'tool_use');
      const out = (usoFerramenta && usoFerramenta.input) || {};
      let saida = String(out.resposta || '').trim();
      if (!saida) saida = 'Oi! Recebi sua mensagem e já te respondo com todos os detalhes.';
      // O perfil só aparece quando existe texto suficiente do cliente para ler.
      const falasCliente = textoColado
        ? [textoColado]
        : (hist.length ? hist.filter(h => h.de !== 'salao').map(h => h.texto) : [texto]);
      json(200, { ok: true, resposta: saida, perfil: perfilCopiloto(out, falasCliente) });
    } catch (e) {
      console.error('copiloto:', e.message);
      json(500, { ok: false, error: 'Não consegui gerar a resposta agora.' });
    }
    return;
  }

  // ── POST /api/copiloto-vendas — Copiloto de vendas do Quero Meu App ─────
  // Body: { contato:{nome,fone,titulo}, conversa:[{de:'clau'|'contato',texto,quando}],
  //         documentos:[{nome,texto}], pedido, agora, cadastro, memoria,
  //         exemplos:[{codigo,etapa,texto,respondeu,cadastrou}] }  (exemplos = mensagens reais da Clau)
  // Os documentos vêm da extensão a cada pedido (a Clau atualiza lá), então nada
  // fica guardado aqui. Vão no system com cache, porque mudam pouco entre pedidos.
  if (req.method === 'POST' && url === '/api/copiloto-vendas') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'copiloto-vendas', 80, 3600000))
      return json(429, { ok: false, error: 'Muitos pedidos seguidos. Tente de novo em alguns minutos.' });
    try {
      const { contato, conversa, documentos, pedido, agora, cadastro, memoria, exemplos } = await readBody(req);
      // mensagens que a Clau enviou de verdade em outras conversas (a extensão escolhe até 15)
      const exs = (Array.isArray(exemplos) ? exemplos : []).filter(x => x && String(x.texto || '').trim()).slice(0, 15);
      const blocoExemplos = exs.length
        ? 'Mensagens que a Clau escreveu e enviou de verdade em outras conversas. Mostram o jeito dela: imite o tom, o tamanho e as palavras dela. ' +
          'As marcadas "teve resposta" ou "virou cadastro" funcionaram melhor. Não copie palavra por palavra quando o caso for outro; ' +
          'o Documento Mestre e as regras de voz continuam valendo em caso de conflito.\n' +
          exs.map(x => '- [' + [x.codigo, x.etapa].filter(Boolean).join(' ').slice(0, 100) + (x.respondeu ? ', teve resposta' : '') + (x.cadastrou ? ', virou cadastro' : '') + '] ' +
            String(x.texto).replace(/\s+/g, ' ').slice(0, 700)).join('\n') + '\n'
        : '';
      const mem = (Array.isArray(memoria) ? memoria : []).filter(m => m && typeof m === 'object').slice(-5);
      const msgs = Array.isArray(conversa) ? conversa.filter(m => m && String(m.texto || '').trim()).slice(-120) : [];
      if (!msgs.length) return json(400, { ok: false, error: 'Não recebi mensagens da conversa.' });
      const c = contato || {};

      // documentos: até ~300 mil caracteres no total, na ordem em que chegaram (Documento Mestre primeiro)
      let resta = 300000;
      const docs = (Array.isArray(documentos) ? documentos : []).map(d => {
        const t = String((d && d.texto) || '').slice(0, Math.max(0, resta));
        resta -= t.length;
        return t ? `===== ${String((d && d.nome) || 'Documento').slice(0, 80)} =====\n${t}` : '';
      }).filter(Boolean);
      const blocoDocs = docs.length
        ? `DOCUMENTOS DA CLAU (leia antes de responder):\n\n${docs.join('\n\n')}`
        : 'A Clau ainda não carregou o Documento Mestre. Siga as regras acima e avise em "observacao" que ela precisa carregar o documento na aba Documentos da extensão.';

      // conversa: mantém as mais recentes se passar do orçamento
      const linhas = msgs.map(m => `[${String(m.quando || 'sem data').slice(0, 30)}] ${m.de === 'clau' ? 'CLAU' : 'CONTATO'}: ${String(m.texto).slice(0, 1500)}`);
      let sobra = 40000;
      for (let i = linhas.length - 1; i >= 0; i--) { sobra -= linhas[i].length + 1; if (sobra < 0) { linhas.splice(0, i + 1); break; } }

      const userMsg = [
        `Agora: ${String(agora || '').slice(0, 20) || 'não informado'}`,
        `Contato: ${String(c.titulo || c.nome || 'sem nome').slice(0, 120)}${c.nome && c.nome !== c.titulo ? ` (nome no perfil do WhatsApp: ${String(c.nome).slice(0, 80)})` : ''}${c.fone ? `, telefone ${String(c.fone).replace(/\D/g, '').slice(0, 15)}` : ''}`,
        '',
        'Conversa (mais antiga primeiro, mais recente por último):',
        linhas.join('\n'),
        '',
        cadastro && typeof cadastro === 'object' ? 'Dados do painel da agenda (do sistema, confiáveis):\n' + [
          ['Agenda', cadastro.agenda], ['Situação', cadastro.situacao],
          ['Dia do teste hoje', cadastro.dia ? cadastro.dia + (cadastro.etapa ? ' (' + cadastro.etapa + ')' : '') : 'fora dos 8 dias do protocolo'],
          ['Cadastro em', cadastro.cadastro_em], ['Teste até', cadastro.teste_ate], ['Pago até', cadastro.pago_ate],
          ['Serviços cadastrados', cadastro.servicos], ['Agendamentos no total', cadastro.agendamentos], ['Agendamentos feitos pelo link (pela cliente)', cadastro.agendamentos_pelo_link]
        ].filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => '- ' + k + ': ' + String(v).slice(0, 120)).join('\n') + '\n'
          : 'Dados do painel da agenda: nenhum cadastro encontrado para este telefone.\n',
        mem.length ? 'Memória das leituras anteriores (mais antiga primeiro):\n' + mem.map(m => '- ' + [
          String(m.em || '').slice(0, 20), [m.codigo, m.etapa].filter(Boolean).join(' ').slice(0, 120),
          m.resumo ? 'Resumo: ' + String(m.resumo).slice(0, 400) : '', m.observacao ? 'Recado: ' + String(m.observacao).slice(0, 400) : '',
          m.sugerida ? 'Mensagem sugerida (pode não ter sido enviada): ' + String(m.sugerida).slice(0, 600) : ''
        ].filter(Boolean).join(' | ')).join('\n') + '\n' : 'Memória das leituras anteriores: nenhuma (primeira leitura desta conversa).\n',
        blocoExemplos,
        String(pedido || '').trim() ? `Orientação da Clau para esta mensagem: ${String(pedido).trim().slice(0, 1000)}` : 'A Clau não deu orientação extra.',
        '',
        'Devolva a etapa e a próxima mensagem pela ferramenta "sugerir".'
      ].join('\n');

      const anthropic = getAnthropicClient();
      const resp = await anthropic.messages.create({
        model: 'claude-sonnet-5',
        max_tokens: 2500,
        output_config: { effort: 'low' },
        system: [
          { type: 'text', text: COPILOTO_VENDAS_SYSTEM },
          { type: 'text', text: blocoDocs, cache_control: { type: 'ephemeral' } }
        ],
        tools: [{
          name: 'sugerir',
          description: 'Devolve a etapa do contato e a próxima mensagem que a Clau vai revisar e enviar.',
          input_schema: {
            type: 'object',
            properties: {
              codigo:     { type: 'string', description: 'Código da classificação oficial, com dois dígitos (ex.: "08"). Vazio se não houver classificação nos documentos.' },
              etapa:      { type: 'string', description: 'Nome da etapa (ex.: "Aceitou experimentar").' },
              produto:    { type: 'string', description: 'Produto em conversa: "Agenda online", "Site", "Vitrine online (AXIS Closet)", "Outro" ou "Não identificado".' },
              resumo:     { type: 'string', description: 'Uma frase sobre o momento da conversa.' },
              mensagem:   { type: 'string', description: 'Somente o texto que a Clau vai enviar. Vazio se o certo agora é não enviar.' },
              fonte:      { type: 'string', description: 'De onde veio a mensagem: o número da mensagem aprovada no Documento Mestre, ou "Nova, baseada em ...".' },
              observacao: { type: 'string', description: 'Uma a três frases para a Clau: pendências, o que conferir, próximo passo. Pode ser vazia.' },
              aprendizado: { type: 'array', maxItems: 6, description: 'Até 6 mensagens escritas pela CLAU nesta conversa que mostram o jeito dela de vender (as mais recentes primeiro). Não inclua só cumprimentos, só links, nem mensagens automáticas. Para cada uma, a etapa em que a conversa estava quando ela enviou.',
                items: { type: 'object', properties: {
                  inicio: { type: 'string', description: 'Os primeiros 60 caracteres da mensagem, copiados exatamente como estão na conversa.' },
                  codigo: { type: 'string', description: 'Código da etapa quando ela enviou (ex.: "08").' },
                  etapa:  { type: 'string', description: 'Nome dessa etapa.' }
                }, required: ['inicio', 'codigo', 'etapa'] } }
            },
            required: ['codigo', 'etapa', 'produto', 'resumo', 'mensagem', 'fonte', 'observacao', 'aprendizado']
          }
        }],
        tool_choice: { type: 'tool', name: 'sugerir' },
        messages: [{ role: 'user', content: userMsg }]
      });
      const uso = (resp.content || []).find(b => b.type === 'tool_use');
      const o = (uso && uso.input) || {};
      const limpa = s => String(s || '').trim();
      // rede de segurança para as regras de voz que não podem escapar
      const mensagem = limpa(o.mensagem).replace(/\s*[—–]\s*/g, ', ');
      json(200, {
        ok: true,
        codigo: limpa(o.codigo).slice(0, 4), etapa: limpa(o.etapa), produto: limpa(o.produto),
        resumo: limpa(o.resumo), mensagem, fonte: limpa(o.fonte), observacao: limpa(o.observacao),
        aprendizado: (Array.isArray(o.aprendizado) ? o.aprendizado : []).slice(0, 6).map(x => ({ inicio: limpa(x && x.inicio).slice(0, 80), codigo: limpa(x && x.codigo).slice(0, 4), etapa: limpa(x && x.etapa).slice(0, 100) })).filter(x => x.inicio)
      });
    } catch (e) {
      console.error('copiloto-vendas:', e.message);
      json(500, { ok: false, error: 'O Copiloto não conseguiu responder agora. Tente de novo em instantes.', detalhe: String(e.message || '').slice(0, 300) });
    }
    return;
  }

  // ── POST /api/descoberta — salva um diagnóstico de venda ─────
  if (req.method === 'POST' && url === '/api/descoberta') {
    try {
      const { negocio, respostas, leitura } = await readBody(req);
      const nome = String(negocio || '').trim().slice(0, 120);
      if (!nome) return json(400, { ok: false, error: 'nome do negócio é obrigatório.' });
      const data = await loadData();
      if (!Array.isArray(data.descobertas)) data.descobertas = [];
      const item = { id: 'd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), negocio: nome, respostas: respostas || {}, leitura: leitura || {}, criadoEm: Date.now() };
      data.descobertas.unshift(item);
      if (data.descobertas.length > 500) data.descobertas = data.descobertas.slice(0, 500);
      await saveData(data);
      json(200, { ok: true, id: item.id });
    } catch (e) { console.error('descoberta save:', e.message); json(500, { ok: false, error: 'Não consegui salvar agora.' }); }
    return;
  }
  // ── POST /api/descoberta/apagar — remove um do histórico ─────
  if (req.method === 'POST' && url === '/api/descoberta/apagar') {
    try {
      const { id } = await readBody(req);
      if (!id) return json(400, { ok: false, error: 'id obrigatório.' });
      const data = await loadData();
      data.descobertas = (data.descobertas || []).filter(d => d.id !== id);
      await saveData(data);
      json(200, { ok: true });
    } catch (e) { console.error('descoberta apagar:', e.message); json(500, { ok: false, error: 'Não consegui apagar.' }); }
    return;
  }
  // ── GET /api/descoberta — lista o histórico ──────────────────
  if (req.method === 'GET' && url === '/api/descoberta') {
    try {
      const data = await loadData();
      const itens = (data.descobertas || []).map(d => ({ id: d.id, negocio: d.negocio, criadoEm: d.criadoEm, leitura: d.leitura }));
      json(200, { ok: true, itens });
    } catch (e) { console.error('descoberta list:', e.message); json(500, { ok: false, error: 'Não consegui carregar.' }); }
    return;
  }
  // ── GET /api/relatorio?id= — versão SEGURA para o cliente ────
  // Devolve só os números da perda + dados que o próprio cliente informou.
  // NUNCA expõe a estratégia (banda, leitura, gancho, objeção).
  if (req.method === 'GET' && url === '/api/relatorio') {
    try {
      const id = params.get('id');
      if (!id) return json(400, { ok: false, error: 'id obrigatório.' });
      const data = await loadData();
      const d = (data.descobertas || []).find(x => x.id === id);
      if (!d) return json(404, { ok: false, error: 'Relatório não encontrado.' });
      const L = d.leitura || {}, p = L.perda || {};
      json(200, { ok: true, relatorio: {
        negocio: d.negocio, criadoEm: d.criadoEm,
        valid: !!p.valid,
        mensal: p.mensal || 0, anual: p.anual || 0, acumulado: L.acumulado || 0,
        fuga: p.fuga || 0, taxa: p.taxa || 0, ticket: p.ticket || 0, vendas: p.vendas || 0,
        visibilidade: L.visibilidade || '', reacao: L.reacao || ''
      }});
    } catch (e) { console.error('relatorio:', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // ── POST /api/consentimento — guarda o aceite do termo (Raio-X) ──
  if (req.method === 'POST' && url === '/api/consentimento') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    try {
      const { empresa, cnpj, responsavel, periodo, aceite, userAgent } = await readBody(req);
      const emp  = String(empresa || '').trim().slice(0, 160);
      const resp = String(responsavel || '').trim().slice(0, 160);
      if (!emp || !resp) return json(400, { ok: false, error: 'Empresa e responsável são obrigatórios.' });
      if (aceite !== true) return json(400, { ok: false, error: 'É necessário aceitar os termos.' });
      const data = await loadData();
      if (!Array.isArray(data.consentimentos)) data.consentimentos = [];
      const now = Date.now();
      const protocolo = 'AXIS-C-' + now.toString(36).toUpperCase() + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();
      const item = {
        protocolo, empresa: emp, cnpj: String(cnpj || '').trim().slice(0, 40),
        responsavel: resp, periodo: String(periodo || '30 dias').slice(0, 40),
        ip: String(ip).split(',')[0].trim().slice(0, 60),
        userAgent: String(userAgent || '').slice(0, 300), criadoEm: now
      };
      data.consentimentos.unshift(item);
      if (data.consentimentos.length > 1000) data.consentimentos = data.consentimentos.slice(0, 1000);
      await saveData(data);
      json(200, { ok: true, protocolo, criadoEm: now });
    } catch (e) { console.error('consentimento save:', e.message); json(500, { ok: false, error: 'Não consegui registrar agora.' }); }
    return;
  }
  // ── GET /api/consentimento — lista os aceites (para Clau conferir) ──
  if (req.method === 'GET' && url === '/api/consentimento') {
    try {
      const data = await loadData();
      const itens = (data.consentimentos || []).map(c => ({
        protocolo: c.protocolo, empresa: c.empresa, responsavel: c.responsavel,
        periodo: c.periodo, criadoEm: c.criadoEm
      }));
      json(200, { ok: true, itens });
    } catch (e) { console.error('consentimento list:', e.message); json(500, { ok: false, error: 'Não consegui carregar.' }); }
    return;
  }

  // ── GET /api/hub/horarios ────────────────────────────────────
  if (req.method === 'GET' && url === '/api/hub/horarios') {
    try {
      const d = await loadData();
      const ocupados = (d.hubLeads || []).filter(l => l.agendamento).map(l => l.agendamento);
      const agenda = await hubAgendaOcupados(d.hubAgendaIcs, Date.now() + 15 * 86400000);
      json(200, { ok: true, slots: hubGerarSlots(ocupados, agenda) });
    } catch (e) {
      json(200, { ok: true, slots: hubGerarSlots([]) });
    }
    return;
  }

  // ── Link secreto da agenda (salvar e conferir) ───────────────
  if (req.method === 'POST' && url === '/api/hub/agenda-link') {
    if (!hubAutorizado(req)) return json(401, { ok: false, error: 'Não autorizado.' });
    try {
      const { link } = await readBody(req);
      const url2 = String(link || '').trim();
      if (url2 && !/^https:\/\/calendar\.google\.com\/.+\.ics$/i.test(url2))
        return json(400, { ok: false, error: 'Cole o link secreto em formato iCal, que termina em .ics' });
      const d = await loadData();
      d.hubAgendaIcs = url2 || null;
      await saveData(d);
      _hubAgendaCache = { em: 0, ocupados: [] };
      if (!url2) return json(200, { ok: true, ligada: false });
      const ocup = await hubAgendaOcupados(url2, Date.now() + 15 * 86400000);
      json(200, { ok: true, ligada: true, compromissos: ocup.length });
    } catch (e) {
      json(500, { ok: false, error: 'Não consegui salvar o link.' });
    }
    return;
  }

  if (req.method === 'GET' && url === '/api/hub/agenda-status') {
    if (!hubAutorizado(req)) return json(401, { ok: false, error: 'Não autorizado.' });
    try {
      const d = await loadData();
      if (!d.hubAgendaIcs) return json(200, { ok: true, ligada: false });
      const ocup = await hubAgendaOcupados(d.hubAgendaIcs, Date.now() + 15 * 86400000);
      json(200, { ok: true, ligada: true, compromissos: ocup.length });
    } catch (e) { json(200, { ok: true, ligada: false }); }
    return;
  }

  // ── POST /api/hub/lead ───────────────────────────────────────
  if (req.method === 'POST' && url === '/api/hub/lead') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'hublead', 8, 3600000))
      return json(429, { ok: false, error: 'Já recebi seus dados. Se precisar, me chame no WhatsApp.' });
    try {
      const body = await readBody(req);
      if (body.empresa) return json(200, { ok: true }); // honeypot: robô preenche, gente não vê

      const nome = String(body.nome || '').trim().slice(0, 120);
      let whatsapp = String(body.whatsapp || '').replace(/\D/g, '').slice(0, 15);
      if (whatsapp.length === 10 || whatsapp.length === 11) whatsapp = '55' + whatsapp;
      const email = String(body.email || '').trim().slice(0, 160);
      const interesse = String(body.interesse || '').trim().slice(0, 80);
      const agendamento = body.agendamento ? String(body.agendamento).slice(0, 40) : null;

      const conversa = (_hubConversas.get(body.conversaId)?.messages || [])
        .slice(-10)
        .map(m => `${m.role === 'user' ? 'Visitante' : 'AXIS'}: ${m.content}`)
        .join('\n');

      const d = await loadData();
      if (!d.hubLeads) d.hubLeads = [];
      hubDescartarAntigos(d);

      // Horário já tomado enquanto a pessoa preenchia
      if (agendamento && d.hubLeads.some(l => l.agendamento === agendamento && l.id !== body.leadId))
        return json(409, { ok: false, error: 'Esse horário acabou de ser reservado. Escolha outro, por favor.' });

      // O contato é gravado assim que a pessoa entra no chat, e o mesmo
      // registro é completado quando ela marca o horário. Sem isso, quem
      // conversa e marca viraria dois leads soltos.
      let lead = body.leadId ? d.hubLeads.find(l => l.id === body.leadId) : null;
      const novo = !lead;

      // Nome e WhatsApp só são exigidos de quem é novo. Quem volta já tem
      // os dois guardados e não preenche o formulário de novo.
      if (novo && (!nome || whatsapp.length < 12))
        return json(400, { ok: false, error: 'Preciso do seu nome e de um WhatsApp com DDD.' });
      if (lead) {
        lead.nome = nome || lead.nome;
        lead.whatsapp = whatsapp || lead.whatsapp;
        if (email) lead.email = email;
        if (agendamento) lead.agendamento = agendamento;
        // Cancelar devolve o horário para a lista de livres
        if (body.cancelarAgendamento) lead.agendamento = null;
        lead.conversa = conversa.slice(0, 4000) || lead.conversa;
        lead.atualizadoEm = new Date().toISOString();
      } else {
        lead = {
          id: `lead_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          criadoEm: new Date().toISOString(),
          nome, whatsapp, email, interesse, agendamento,
          conversa: conversa.slice(0, 4000),
          origem: String(body.origem || '').slice(0, 200)
        };
        d.hubLeads.push(lead);
      }
      await saveData(d);

      // Aviso para a Clau. O lead vale pelos minutos seguintes, então o
      // e-mail sai na hora e falha em silêncio se o envio não estiver ok.
      const cfg = loadEmailConfig();
      // O `fromEmail` do Resend é noreply@axisconsultorias.com.br, que não tem
      // caixa de entrada: se o aviso fosse pra lá, o lead se perderia.
      const destino = process.env.ADMIN_EMAIL || 'claudiap.diniz@gmail.com';
      const quando = agendamento ? hubRotuloSlot(agendamento) : 'sem horário escolhido';
      const linkGoogle = agendamento ? hubLinkGoogle(agendamento, nome, whatsapp) : '';
      const ics = agendamento ? hubIcs({
        iso: agendamento, nome, whatsapp, interesse,
        organizador: cfg.fromEmail || destino, destino, uid: lead.id
      }) : null;
      if (destino && (cfg.resendKey || (cfg.user && cfg.pass))) {
        const html = `<div style="font-family:Arial,sans-serif;max-width:600px">
  <div style="background:#0E2A21;color:#E2C583;padding:18px 22px;font-weight:700">Novo lead no queromeuapp.com.br</div>
  <div style="padding:22px;border:1px solid #eee;border-top:0">
    <p style="font-size:16px;margin:0 0 14px"><strong>${nome}</strong></p>
    <p style="margin:6px 0">WhatsApp: <a href="https://wa.me/${whatsapp}">+${whatsapp}</a></p>
    ${email ? `<p style="margin:6px 0">E-mail: ${email}</p>` : ''}
    ${interesse ? `<p style="margin:6px 0">Interesse: ${interesse}</p>` : ''}
    <p style="margin:6px 0">Conversa marcada: <strong>${quando}</strong></p>
    ${linkGoogle ? `<p style="margin:16px 0"><a href="${linkGoogle}" style="background:#0E2A21;color:#E2C583;text-decoration:none;padding:11px 18px;border-radius:6px;display:inline-block;font-weight:700">Adicionar ao Google Agenda</a><br><span style="font-size:11px;color:#999">O convite também vai anexado neste e-mail.</span></p>` : ''}
    <hr style="border:0;border-top:1px solid #eee;margin:18px 0">
    <p style="font-size:12px;color:#888;text-transform:uppercase;letter-spacing:1px;margin:0 0 8px">O que a assistente conversou</p>
    <pre style="white-space:pre-wrap;font-family:Arial,sans-serif;font-size:13px;color:#555;background:#f7f7f5;padding:14px;border-radius:6px">${
      lead.conversa.replace(/[<>]/g, '')
    }</pre>
  </div>
</div>`;
        const assunto = agendamento
          ? `Conversa marcada: ${nome} (${quando})`
          : (novo ? `Contato novo no site: ${nome}` : `Contato atualizado: ${nome}`);
        try {
          await sendEmail({ to: destino, toName: 'Clau', subject: assunto, html, config: cfg, ics });
        } catch (err) { console.error('hub lead email admin:', err.message); }

        if (email && /.+@.+\..+/.test(email)) {
          const htmlLead = `<div style="font-family:Arial,sans-serif;max-width:600px">
  <div style="background:#0E2A21;color:#E2C583;padding:18px 22px;font-weight:700">Axis</div>
  <div style="padding:22px;border:1px solid #eee;border-top:0;color:#444;font-size:15px;line-height:1.6">
    <p>Oi, ${nome.split(' ')[0]}!</p>
    <p>${agendamento
      ? `Sua conversa com a Clau está marcada para <strong>${quando}</strong>, horário de Brasília. Ela vai te chamar no WhatsApp +${whatsapp} nesse horário.`
      : 'Recebemos seu contato e a Clau vai te chamar no WhatsApp.'}</p>
    <p>Precisa remarcar ou quer adiantar alguma dúvida? Chame no WhatsApp <a href="https://wa.me/5511947836879">(11) 94783-6879</a>. Este e-mail é automático e não recebe resposta.</p>
  </div>
</div>`;
          try {
            await sendEmail({ to: email, toName: nome, subject: agendamento ? 'Sua conversa com a Axis está marcada' : 'Recebemos seu contato', html: htmlLead, config: cfg, ics });
          } catch (err) { console.error('hub lead email visitante:', err.message); }
        }
      }

      json(200, { ok: true, leadId: lead.id, quando, whatsappAxis: 'https://wa.me/5511947836879' });
    } catch (e) {
      console.error('hub lead:', e.message);
      json(500, { ok: false, error: 'Não consegui salvar agora. Me chame no WhatsApp, por favor.' });
    }
    return;
  }

  // ── POST /api/hub/esboco ─────────────────────────────────────
  // O visitante responde o diagnóstico do queromeuapp.com.br e a IA devolve
  // duas coisas de uma vez: o esboço que ele vê na tela e o escopo tecnico
  // que chega no e-mail da Clau. Sem isto ela recebia so um texto de
  // WhatsApp e tinha que reconstruir o pedido na mao, um por um.
  if (req.method === 'POST' && url === '/api/hub/esboco') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'hubesboco', 6, 3600000))
      return json(429, { ok: false, error: 'Já gerei alguns esboços por aqui. Me chame no WhatsApp que a gente continua.' });
    try {
      const body = await readBody(req);
      if (body.empresa) return json(200, { ok: true }); // honeypot: robô preenche, gente não vê

      const nome = String(body.nome || '').trim().slice(0, 120);
      let whatsapp = String(body.whatsapp || '').replace(/\D/g, '').slice(0, 15);
      if (whatsapp.length === 10 || whatsapp.length === 11) whatsapp = '55' + whatsapp;
      const email = String(body.email || '').trim().slice(0, 160);
      if (!nome || whatsapp.length < 12)
        return json(400, { ok: false, error: 'Preciso do seu nome e de um WhatsApp com DDD.' });

      const respostas = (Array.isArray(body.respostas) ? body.respostas : [])
        .filter(r => r && r.rotulo && r.texto)
        .slice(0, 12)
        .map(r => ({ rotulo: String(r.rotulo).slice(0, 60), texto: String(r.texto).slice(0, 600) }));
      if (respostas.length < 4)
        return json(400, { ok: false, error: 'Faltou responder o diagnóstico.' });

      const dossie = respostas.map(r => `${r.rotulo}: ${r.texto}`).join('\n');

      const anthropic = getAnthropicClient();
      const resp = await anthropic.messages.create({
        model: 'claude-sonnet-5',
        max_tokens: 2000,
        output_config: { effort: 'low' },
        system: [{ type: 'text', text: HUB_ESBOCO_SYSTEM, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content:
          `Pessoa: ${nome}\n\nRespostas do diagnóstico:\n${dossie}\n\nDevolva o JSON no formato combinado.` }]
      });

      const bruto = (resp.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      let saida = null;
      try {
        saida = JSON.parse(bruto.replace(/^```json?\s*/i, '').replace(/```\s*$/, '').trim());
      } catch (pe) {
        console.error('hub esboco: JSON invalido do modelo');
      }

      // A pessoa não pode ficar sem resposta porque o modelo saiu do formato.
      // O escopo da Clau, esse sim, sai vazio e o e-mail avisa.
      if (!saida || !Array.isArray(saida.telas) || !saida.telas.length) {
        saida = {
          titulo: 'O seu ponto de partida está mapeado.',
          resumo: 'Recebi as suas respostas. A Clau vai te chamar no WhatsApp com o desenho do seu aplicativo.',
          telas: [], escopo: null
        };
      }

      const d = await loadData();
      if (!d.hubLeads) d.hubLeads = [];
      hubDescartarAntigos(d);
      const lead = {
        id: `lead_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        criadoEm: new Date().toISOString(),
        nome, whatsapp, email,
        interesse: 'Esboço de aplicativo',
        agendamento: null,
        conversa: dossie.slice(0, 4000),
        escopo: saida.escopo || null,
        origem: 'queromeuapp.com.br — diagnóstico'
      };
      d.hubLeads.push(lead);
      await saveData(d);

      // O escopo vale pelos minutos seguintes: o e-mail sai na hora e falha
      // em silêncio, porque perder o lead por causa do e-mail seria pior.
      const cfg = loadEmailConfig();
      const destino = process.env.ADMIN_EMAIL || 'claudiap.diniz@gmail.com';
      if (destino && (cfg.resendKey || (cfg.user && cfg.pass))) {
        const e = saida.escopo || {};
        const linha = (rot, val) => val
          ? `<tr><td style="padding:9px 12px;border-bottom:1px solid #eee;font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#8a8a8a;white-space:nowrap;vertical-align:top">${rot}</td><td style="padding:9px 12px;border-bottom:1px solid #eee;font-size:14px;color:#333">${String(val).replace(/[<>]/g, '')}</td></tr>`
          : '';
        const html = `<div style="font-family:Arial,sans-serif;max-width:640px">
  <div style="background:#0E2A21;color:#C9A87A;padding:18px 22px;font-weight:700">Esboço de aplicativo pedido no site</div>
  <div style="padding:22px;border:1px solid #eee;border-top:0">
    <p style="font-size:17px;margin:0 0 6px"><strong>${nome}</strong></p>
    <p style="margin:4px 0 18px">WhatsApp: <a href="https://wa.me/${whatsapp}">+${whatsapp}</a>${email ? ' &nbsp;·&nbsp; ' + email : ''}</p>
    ${e && Object.keys(e).length ? `<table style="width:100%;border-collapse:collapse;border-top:1px solid #eee">
      ${linha('Tarefa prioritária', e.tarefa_prioritaria)}
      ${linha('Sistema sugerido', e.sistema_sugerido)}
      ${linha('Quem vai usar', e.quem_usa)}
      ${linha('O que entra', e.entra)}
      ${linha('O que a IA analisa', e.ia_analisa)}
      ${linha('Resultado rápido', e.resultado_rapido)}
      ${linha('Continua sendo decisão sua', e.decisao_humana)}
      ${linha('Primeiro passo', e.primeiro_passo)}
      ${linha('Base que dá pra reaproveitar', e.reaproveita)}
      ${linha('Tamanho', e.tamanho)}
    </table>` : `<p style="color:#a33">A IA não devolveu o escopo no formato. As respostas cruas estão abaixo.</p>`}
    ${e && e.prompt_construcao ? `<p style="font-size:11px;color:#888;text-transform:uppercase;letter-spacing:1px;margin:22px 0 8px">Prompt para construir o aplicativo</p>
    <p style="font-size:12px;color:#888;margin:0 0 8px">Copie o bloco abaixo inteiro e mande construir.</p>
    <pre style="white-space:pre-wrap;font-family:Arial,sans-serif;font-size:13px;color:#333;background:#FBF6EA;border:1px solid #E3CDA5;padding:14px;border-radius:6px">${String(e.prompt_construcao).replace(/[<>]/g, '')}</pre>` : ''}
    <p style="font-size:11px;color:#888;text-transform:uppercase;letter-spacing:1px;margin:22px 0 8px">O que a pessoa respondeu</p>
    <pre style="white-space:pre-wrap;font-family:Arial,sans-serif;font-size:13px;color:#555;background:#f7f7f5;padding:14px;border-radius:6px">${dossie.replace(/[<>]/g, '')}</pre>
    <p style="margin:20px 0 0"><a href="https://wa.me/${whatsapp}" style="background:#0E2A21;color:#C9A87A;text-decoration:none;padding:11px 18px;border-radius:6px;display:inline-block;font-weight:700">Chamar ${nome.split(' ')[0]} no WhatsApp</a></p>
  </div>
</div>`;
        try {
          await sendEmail({
            to: destino, toName: 'Clau',
            subject: `Esboço pedido: ${nome}${saida.escopo && saida.escopo.sistema_sugerido ? ': ' + String(saida.escopo.sistema_sugerido).slice(0, 60) : ''}`,
            html,
            // Remetente próprio do hub. Com o nome da plataforma NR-1 estes
            // avisos se misturam na caixa dela com os da AXIS IA.
            config: Object.assign({}, cfg, { fromName: 'Quero Meu App' })
          });
        } catch (err) { console.error('hub esboco email:', err.message); }
      }

      json(200, {
        ok: true, leadId: lead.id,
        titulo: saida.titulo || 'O seu ponto de partida.',
        resumo: saida.resumo || '',
        telas: saida.telas || []
      });
    } catch (e) {
      console.error('hub esboco:', e.message);
      json(500, { ok: false, error: 'Não consegui montar o esboço agora. Me chame no WhatsApp que a Clau responde.' });
    }
    return;
  }

  // ── POST /api/site/lead ──────────────────────────────────────
  // Aviso de quem entrou na demonstração pelo axisconsultorias.com.br.
  // O lead já é gravado no banco do site (tabela `leads`); isto aqui existe
  // só para o e-mail chegar na hora, senão Clau só descobre quando abre o
  // painel. Reaproveita o Resend que já está configurado no Railway, em vez
  // de espalhar a chave por mais um lugar.
  if (req.method === 'POST' && url === '/api/site/lead') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    // Endpoint aberto, sem token: sem esse limite, alguém poderia lotar a
    // caixa de entrada dela com um laço de requisições.
    if (!checkRateLimit(ip, 'sitelead', 8, 3600000))
      return json(429, { ok: false, error: 'Muitas tentativas.' });
    try {
      const body = await readBody(req);
      const nome = String(body.nome || '').trim().slice(0, 120);
      const whatsapp = String(body.whatsapp || '').trim().slice(0, 40);
      if (!nome || !whatsapp) return json(400, { ok: false, error: 'Dados incompletos.' });

      const origem = String(body.origem || '').trim().slice(0, 300);
      const tipo = body.tipo === 'diagnostico' ? 'Diagnóstico' : 'Demonstração da plataforma';
      const limpo = (s) => s.replace(/[<>]/g, '');
      const soDigitos = whatsapp.replace(/\D/g, '');
      const linkWa = soDigitos.length >= 10
        ? `https://wa.me/${soDigitos.length <= 11 ? '55' + soDigitos : soDigitos}`
        : '';
      const quando = new Date().toLocaleString('pt-BR', {
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo'
      });

      const cfg = loadEmailConfig();
      const destino = process.env.ADMIN_EMAIL || 'claudiap.diniz@gmail.com';
      if (destino && (cfg.resendKey || (cfg.user && cfg.pass))) {
        const html = `<div style="font-family:Arial,sans-serif;max-width:600px">
  <div style="background:#2C1F0E;color:#E2C583;padding:18px 22px;font-weight:700">Entrou na demonstração da plataforma</div>
  <div style="padding:22px;border:1px solid #eee;border-top:0">
    <p style="font-size:18px;margin:0 0 14px"><strong>${limpo(nome)}</strong></p>
    <p style="margin:6px 0">WhatsApp: ${linkWa ? `<a href="${linkWa}">${limpo(whatsapp)}</a>` : limpo(whatsapp)}</p>
    <p style="margin:6px 0">Origem: ${tipo}</p>
    <p style="margin:6px 0">Quando: ${quando}</p>
    ${origem ? `<p style="margin:6px 0;font-size:12px;color:#888">Página: ${limpo(origem)}</p>` : ''}
    ${linkWa ? `<p style="margin:18px 0"><a href="${linkWa}" style="background:#2C1F0E;color:#E2C583;text-decoration:none;padding:11px 18px;border-radius:6px;display:inline-block;font-weight:700">Chamar no WhatsApp</a></p>` : ''}
    <hr style="border:0;border-top:1px solid #eee;margin:18px 0">
    <p style="font-size:12px;color:#888;margin:0">Esta pessoa acabou de abrir a plataforma em modo demonstração. A lista completa fica em axisconsultorias.com.br/admin.</p>
  </div>
</div>`;
        try {
          await sendEmail({
            to: destino, toName: 'Clau',
            subject: `Entrou na demonstração: ${nome}`,
            html, config: cfg
          });
        } catch (err) { console.error('site lead email:', err.message); }
      }
      json(200, { ok: true });
    } catch (e) {
      console.error('site lead:', e.message);
      json(500, { ok: false });
    }
    return;
  }

  // ── GET /api/hub/senha-status ────────────────────────────────
  if (req.method === 'GET' && url === '/api/hub/senha-status') {
    try {
      const d = await loadData();
      const definida = !!(d.hubSenha && d.hubSenha.hash);
      json(200, {
        ok: true,
        definida,
        podeCadastrar: !definida && (Date.now() - HUB_BOOT) < HUB_JANELA_CADASTRO
      });
    } catch (e) { json(200, { ok: true, definida: true, podeCadastrar: false }); }
    return;
  }

  // ── POST /api/hub/senha — cadastrar ou trocar ────────────────
  if (req.method === 'POST' && url === '/api/hub/senha') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'hubsenha', 10, 3600000))
      return json(429, { ok: false, error: 'Muitas tentativas. Espere um pouco.' });
    try {
      const { senhaNova, senhaAtual } = await readBody(req);
      const nova = String(senhaNova || '');
      if (nova.length < 6) return json(400, { ok: false, error: 'A senha precisa de pelo menos 6 caracteres.' });

      const d = await loadData();
      const jaTem = !!(d.hubSenha && d.hubSenha.hash);

      if (jaTem) {
        // Trocar exige a senha atual (ou o token de administrador)
        const confere = senhaAtual && hubHash(String(senhaAtual), d.hubSenha.sal) === d.hubSenha.hash;
        if (!confere && !hubAutorizado(req))
          return json(401, { ok: false, error: 'Senha atual incorreta.' });
      } else if ((Date.now() - HUB_BOOT) >= HUB_JANELA_CADASTRO && !hubAutorizado(req)) {
        // Janela de primeiro cadastro fechada: só com token de administrador
        return json(403, { ok: false, error: 'A janela de cadastro fechou. Peça para reabrir.' });
      }

      const sal = crypto.randomBytes(16).toString('hex');
      d.hubSenha = { sal, hash: hubHash(nova, sal), definidaEm: new Date().toISOString() };
      await saveData(d);
      json(200, { ok: true, token: hubSessaoNova() });
    } catch (e) {
      console.error('hub senha:', e.message);
      json(500, { ok: false, error: 'Não consegui salvar a senha.' });
    }
    return;
  }

  // ── POST /api/hub/entrar ─────────────────────────────────────
  if (req.method === 'POST' && url === '/api/hub/entrar') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'hubentrar', 12, 900000))
      return json(429, { ok: false, error: 'Muitas tentativas. Espere 15 minutos.' });
    try {
      const { senha } = await readBody(req);
      // A senha de administrador da plataforma é chave-mestra: serve para
      // entrar mesmo antes de existir senha própria do painel.
      if (process.env.ADMIN_API_TOKEN && String(senha || '') === process.env.ADMIN_API_TOKEN)
        return json(200, { ok: true, token: hubSessaoNova(), mestra: true });
      const d = await loadData();
      if (!(d.hubSenha && d.hubSenha.hash))
        return json(400, { ok: false, error: 'Ainda não existe senha do painel. Use a senha de administrador da plataforma.' });
      if (hubHash(String(senha || ''), d.hubSenha.sal) !== d.hubSenha.hash)
        return json(401, { ok: false, error: 'Senha incorreta.' });
      json(200, { ok: true, token: hubSessaoNova() });
    } catch (e) { json(500, { ok: false, error: 'Erro ao entrar.' }); }
    return;
  }

  // ── POST /api/hub/lead/apagar — remove um contato (protegido) ─
  // Apagar o contato libera junto o horário que ele tinha reservado,
  // porque a agenda é montada a partir dos leads.
  if (req.method === 'POST' && url === '/api/hub/lead/apagar') {
    if (!hubAutorizado(req)) return json(401, { ok: false, error: 'Não autorizado.' });
    try {
      const { id } = await readBody(req);
      if (!id) return json(400, { ok: false, error: 'id é obrigatório.' });
      const d = await loadData();
      const antes = (d.hubLeads || []).length;
      d.hubLeads = (d.hubLeads || []).filter(l => l.id !== id);
      if (d.hubLeads.length === antes) return json(404, { ok: false, error: 'Contato não encontrado.' });
      await saveData(d);
      json(200, { ok: true, restantes: d.hubLeads.length });
    } catch (e) {
      console.error('hub apagar lead:', e.message);
      json(500, { ok: false, error: 'Não consegui apagar.' });
    }
    return;
  }

  // ── GET /api/hub/leads — painel de contatos (protegido) ──────
  // Dados pessoais de terceiros: nunca cai no modo "sem token = livre"
  // que vale para o resto do admin. Sem ADMIN_API_TOKEN, recusa.
  if (req.method === 'GET' && url === '/api/hub/leads') {
    if (!hubAutorizado(req))
      return json(401, { ok: false, error: 'Não autorizado.' });
    try {
      const d = await loadData();
      // Aproveita a visita ao painel para descartar o que passou do prazo
      if (hubDescartarAntigos(d) > 0) await saveData(d);
      const leads = (d.hubLeads || []).slice().reverse().map(l => ({
        id: l.id, criadoEm: l.criadoEm, nome: l.nome, whatsapp: l.whatsapp,
        email: l.email, interesse: l.interesse, agendamento: l.agendamento,
        escopo: l.escopo || null,
        quando: l.agendamento ? hubRotuloSlot(l.agendamento) : '',
        conversa: l.conversa || '', origem: l.origem || ''
      }));
      json(200, { ok: true, leads });
    } catch (e) {
      json(500, { ok: false, error: 'Erro ao carregar os contatos.' });
    }
    return;
  }

  // ── POST /api/send-email ─────────────────────────────────────
  if (req.method === 'POST' && url === '/api/send-email') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'email', 50, 3600000))
      return json(429, { ok: false, error: 'Muitas requisições. Tente novamente em 1 hora.' });
    const data = await readBody(req);
    if (!data.email || !data.nome) return json(400, { ok: false, error: 'email e nome são obrigatórios.' });
    const config = loadEmailConfig();
    if (!config.resendKey && (!config.user || !config.pass))
      return json(400, { ok: false, error: 'Email não configurado. Verifique as variáveis de ambiente.' });
    try {
      const html = buildEmailHtml({ nome: data.nome, titulo: data.titulo, link: data.link, empresa: data.empresa, isResend: data.isResend });
      await sendEmail({ to: data.email, toName: data.nome, subject: data.subject || 'Convite — Mapeamento de Riscos Psicossociais', html, config });
      json(200, { ok: true });
    } catch(e) { json(500, { ok: false, error: 'Erro ao enviar e-mail. Tente novamente.' }); }
    return;
  }

  // ── POST /api/save-email-config ──────────────────────────────
  // Na nuvem, config vem de env vars — este endpoint apenas confirma
  if (req.method === 'POST' && url === '/api/save-email-config') {
    json(200, { ok: true, info: 'Na versão nuvem, configure via variáveis de ambiente no Railway.' });
    return;
  }

  // ── GET /api/email-config-status ─────────────────────────────
  if (url === '/api/email-config-status') {
    const cfg = loadEmailConfig();
    const viaResend = !!cfg.resendKey;
    const viaSmtp   = !!(cfg.user && cfg.pass);
    json(200, {
      configured:  viaResend || viaSmtp,
      mode:        viaResend ? 'resend' : (viaSmtp ? 'smtp' : 'none'),
      user:        cfg.user || '',
      fromEmail:   cfg.fromEmail || (viaResend ? 'onboarding@resend.dev' : cfg.user),
      serverUrl:   SERVER_URL
    });
    return;
  }

  // ── POST /api/admin-login ─────────────────────────────────────
  if (req.method === 'POST' && url === '/api/admin-login') {
    const {password} = await readBody(req);
    const adminToken = process.env.ADMIN_API_TOKEN;
    if (!adminToken) return json(200, {ok: true, token: ''}); // sem auth → acesso livre
    if (!password || password.trim() !== adminToken) return json(401, {ok: false, error: 'Senha incorreta. Verifique o token de administrador.'});
    return json(200, {ok: true, token: adminToken});
  }

  // ── POST /api/sync-data ──────────────────────────────────────
  if (req.method === 'POST' && url === '/api/sync-data') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const incoming = await readBody(req);
      const current  = await loadData();
      // SEGURANÇA: nunca sobrescreve arrays do servidor com arrays vazios (bug destrutivo)
      const merged = { ...current };
      for (const [key, val] of Object.entries(incoming)) {
        if (Array.isArray(val) && Array.isArray(current[key])) {
          if (val.length > 0) merged[key] = val;
          // se incoming vazio, mantém dados do servidor
        } else if (val !== null && val !== undefined) {
          merged[key] = val;
        }
      }
      await saveData(merged);
      json(200, { ok: true });
    } catch(e) { json(500, { erro: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET /api/get-convite?token=TOKEN ─────────────────────────
  if (url === '/api/get-convite') {
    const token = params.get('token');
    if (!token) return json(400, { ok: false, error: 'Token obrigatório.' });
    try {
      const data  = await loadData();
      const convite  = data.convites?.find(c => c.token === token);
      const pesquisa = convite ? data.pesquisas?.find(p => p.id === convite.pesquisaId) : null;
      const empresa  = pesquisa ? data.empresas?.find(e => e.id === pesquisa.empresaId) : null;
      if (!convite || !pesquisa) return json(404, { ok: false, error: 'Token inválido ou pesquisa encerrada.' });
      json(200, { ok: true, convite, pesquisa, empresa });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── POST /api/save-response ──────────────────────────────────
  // ══════════════════════════════════════════════════════════════
  // AXIS IA — Portal Empresa Cliente
  // ══════════════════════════════════════════════════════════════

  // ── Helpers Axis IA ───────────────────────────────────────────
  // Reconhece tanto sessão normal (expira em 8h) quanto token de vitrine
  // (link do cartão de visita — não expira). A escrita já é recusada
  // globalmente lá em cima pra qualquer token de vitrine, então liberar
  // leitura aqui é seguro: todas as rotas GET (colaboradores, pesquisas,
  // resultados etc.) passam por essa mesma função.
  async function getAxiaSession(token) {
    if (!token) return null;
    const d = await loadData();
    const session = (d.axiaSessions || {})[token];
    if (session) {
      if (Date.now() - session.createdAt > 28800000) return null; // 8h
      return (d.axiaCompanies || []).find(c => c.id === session.companyId) || null;
    }
    const showcase = (d.axiaShowcaseTokens || {})[token];
    if (showcase) return (d.axiaCompanies || []).find(c => c.id === showcase.companyId) || null;
    return null;
  }

  // ── POST /api/axia/login ──────────────────────────────────────
  if (req.method === 'POST' && url === '/api/axia/login') {
    try {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      // Espaço colado no fim da senha (cópia do WhatsApp/e-mail) não conta
      const password = String(body.password || '').trim();
      if (!email || !password) return json(400, { ok: false, error: 'E-mail e senha são obrigatórios.' });
      const d = await loadData();
      const co = (d.axiaCompanies || []).find(c => String(c.email || '').trim().toLowerCase() === email);
      if (!co) return json(401, { ok: false, error: 'E-mail ou senha inválidos.' });
      // Suporte a bcrypt (novo) e plaintext (legado — migra automaticamente)
      let senhaOk = false;
      if (co.password && co.password.startsWith('$2b$')) {
        senhaOk = await bcrypt.compare(password, co.password);
      } else {
        senhaOk = (co.password === password);
        if (senhaOk) {
          // Migrar para bcrypt automaticamente
          const idx = d.axiaCompanies.findIndex(c => c.id === co.id);
          d.axiaCompanies[idx].password = await bcrypt.hash(password, 12);
          await saveData(d);
        }
      }
      if (!senhaOk) return json(401, { ok: false, error: 'E-mail ou senha inválidos.' });
      const token = crypto.randomBytes(24).toString('hex');
      if (!d.axiaSessions) d.axiaSessions = {};
      Object.keys(d.axiaSessions).forEach(t => { if (Date.now() - d.axiaSessions[t].createdAt > 28800000) delete d.axiaSessions[t]; });
      d.axiaSessions[token] = { companyId: co.id, createdAt: Date.now() };
      await saveData(d);
      const { password: _p, ...safe } = co;
      json(200, { ok: true, token, company: safe });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET /api/axia/me?token=T ──────────────────────────────────
  if (url === '/api/axia/me') {
    const _tkMe = params.get('token');
    const co = await getAxiaSession(_tkMe);
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const _dMe = await loadData();
    const isShowcase = !!(_dMe.axiaShowcaseTokens || {})[_tkMe];
    const { password: _p, ...safe } = co;
    json(200, { ok: true, company: safe, showcase: isShowcase });
    return;
  }

  // ── POST /api/axia/admin/impersonate (admin abre portal de empresa) ─
  if (req.method === 'POST' && url === '/api/axia/admin/impersonate') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const { companyId } = await readBody(req);
    const d = await loadData();
    const co = (d.axiaCompanies || []).find(c => c.id === companyId);
    if (!co) return json(404, { ok: false, error: 'Empresa não encontrada.' });
    const token = 'adm_' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    if (!d.axiaSessions) d.axiaSessions = {};
    d.axiaSessions[token] = { companyId: co.id, createdAt: Date.now(), isAdminAccess: true };
    await saveData(d);
    json(200, { ok: true, token, companyName: co.name });
    return;
  }

  // ── POST /api/axia/admin/showcase-link (admin gera/reaproveita o
  // link de vitrine — usado no cartão de visita). Token permanente,
  // só leitura (a escrita é bloqueada globalmente, ver topo do arquivo).
  if (req.method === 'POST' && url === '/api/axia/admin/showcase-link') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const { companyId } = await readBody(req);
    const d = await loadData();
    const co = (d.axiaCompanies || []).find(c => c.id === companyId);
    if (!co) return json(404, { ok: false, error: 'Empresa não encontrada.' });
    if (!d.axiaShowcaseTokens) d.axiaShowcaseTokens = {};
    let token = Object.keys(d.axiaShowcaseTokens).find(t => d.axiaShowcaseTokens[t].companyId === companyId);
    if (!token) {
      token = 'show_' + crypto.randomBytes(16).toString('hex');
      d.axiaShowcaseTokens[token] = { companyId: co.id, createdAt: Date.now() };
      await saveData(d);
    }
    json(200, { ok: true, token, companyName: co.name, link: `${SERVER_URL}/axia-portal.html?demo=1&t=${token}` });
    return;
  }

  // ── POST /api/axia/admin/company (admin cria/edita empresa) ───
  if (req.method === 'POST' && url === '/api/axia/admin/company') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const body = await readBody(req);
    if (!body.name) return json(400, { ok: false, error: 'Nome da empresa é obrigatório.' });
    if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email))
      return json(400, { ok: false, error: 'E-mail inválido.' });
    // Hashear senha se fornecida em plaintext
    if (body.password && !body.password.startsWith('$2b$')) {
      body.password = await bcrypt.hash(body.password, 12);
    }
    const d = await loadData();
    if (!d.axiaCompanies) d.axiaCompanies = [];
    const idx = d.axiaCompanies.findIndex(c => c.id === body.id);
    if (idx >= 0) {
      d.axiaCompanies[idx] = { ...d.axiaCompanies[idx], ...body };
    } else {
      d.axiaCompanies.push({
        ...body,
        id: body.id || `co_${Date.now()}`,
        createdAt: new Date().toISOString(),
        accessStatus: 'nao_enviado',
        accessSentAt: null,
        accessLastSentAt: null
      });
    }
    await saveData(d);
    json(200, { ok: true });
    return;
  }

  // ── GET /api/axia/companies (admin lista empresas) ────────────
  if (url === '/api/axia/companies') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const d = await loadData();
    const employees = d.axiaEmployees || [];
    const surveys   = d.axiaSurveys   || [];
    // Empresa arquivada sai da lista principal e só aparece quando pedida.
    const soArquivadas = params.get('arquivadas') === '1';
    const companies = (d.axiaCompanies || []).filter(c => !!c.arquivada === soArquivadas).map(c => ({
      id:               c.id,
      name:             c.name,
      email:            c.email,
      plan:             c.plan,
      createdAt:        c.createdAt,
      accessStatus:     c.accessStatus || 'nao_enviado',
      accessSentAt:     c.accessSentAt || null,
      accessLastSentAt: c.accessLastSentAt || null,
      hasPassword:      !!c.password,
      tempPassword:     c.password || null,   // needed for admin "copy credentials"
      arquivada:        !!c.arquivada,
      arquivadaEm:      c.arquivadaEm || null,
      cnpj:             c.cnpj || null,
      // Empresa vinda do cadastro do mapeamento tem colaboradores e
      // pesquisas guardados lá, com o id antigo. Sem somar os dois, a tela
      // mostra zero para quem tem time cadastrado.
      employeeCount:    employees.filter(e => e.companyId === c.id).length +
                        (c.legacyEmpresaId
                          ? (Array.isArray(d.colaboradores) ? d.colaboradores : [])
                              .filter(e => String(e.empresaId) === String(c.legacyEmpresaId)).length
                          : 0),
      surveyCount:      surveys.filter(s => s.companyId === c.id).length +
                        (c.legacyEmpresaId
                          ? (Array.isArray(d.pesquisas) ? d.pesquisas : [])
                              .filter(s => String(s.empresaId) === String(c.legacyEmpresaId)).length
                          : 0)
    }));
    const arquivadas = (d.axiaCompanies || []).filter(c => !!c.arquivada).length;
    json(200, { ok: true, companies, arquivadas });
    return;
  }

  // ══ UNIFICACAO DOS CADASTROS DE EMPRESA ════════════════════════
  // Ha dois cadastros historicos: `empresas` (menu Empresas, base do
  // mapeamento de riscos, tem CNPJ) e `axiaCompanies` (Axis IA, tem login e
  // e o dono do company_id que oito tabelas usam). O caminho e trazer todo
  // mundo para o segundo, guardando o vinculo dos dois lados. Nada e
  // apagado: o cadastro antigo continua valendo para o mapeamento.

  // ── GET /api/empresas/lista — a lista unica para os seletores ──
  // DISC e propostas guardavam a empresa como texto digitado, e era assim
  // que a mesma empresa acabava escrita de dois jeitos. Passam a escolher
  // daqui. Junta os dois cadastros, sem repetir quem ja esta vinculada.
  // Aceita também a senha curta do painel de propostas (propAuth), que já
  // recebe os nomes das empresas em /api/admin/propostas (pedido 20/11/2026).
  if (req.method === 'GET' && url === '/api/empresas/lista') {
    if (!propAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const d = await loadData();
      const axia = (Array.isArray(d.axiaCompanies) ? d.axiaCompanies : []).filter(c => !c.arquivada);
      const legadas = Array.isArray(d.empresas) ? d.empresas : [];
      const vistos = {};
      const lista = [];

      axia.forEach(c => {
        const k = chaveEmpresa(c.name);
        if (!k || vistos[k]) return;
        vistos[k] = true;
        lista.push({ id: c.id, nome: nomeEmpresa(c.name), cnpj: c.cnpj || null,
                     origem: 'portal', legacyEmpresaId: c.legacyEmpresaId || null });
      });
      legadas.forEach(e => {
        const k = chaveEmpresa(e.nome);
        if (!k || vistos[k]) return;
        vistos[k] = true;
        lista.push({ id: e.id, nome: nomeEmpresa(e.nome), cnpj: e.cnpj || null,
                     origem: 'mapeamento', legacyEmpresaId: e.id });
      });
      // Ordem alfabética: regra da plataforma
      lista.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity:'base' }));
      json(200, { ok:true, empresas: lista });
    } catch (e) { console.error('[empresas/lista]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── GET /api/empresa/sem-portal — quem ainda nao tem acesso ──
  if (req.method === 'GET' && url === '/api/empresa/sem-portal') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const d = await loadData();
      const legadas = Array.isArray(d.empresas) ? d.empresas : [];
      const axia = Array.isArray(d.axiaCompanies) ? d.axiaCompanies : [];
      const soDigitos = s => String(s == null ? '' : s).replace(/\D/g, '');

      const pendentes = legadas.filter(e => {
        if (e.axiaId && axia.some(c => c.id === e.axiaId)) return false;
        return true;
      }).map(e => {
        // Sugere o par quando ja existe empresa com o mesmo CNPJ ou nome
        const cnpj = soDigitos(e.cnpj);
        const par = axia.find(c => (cnpj && soDigitos(c.cnpj) === cnpj) ||
                                   chaveEmpresa(c.name) === chaveEmpresa(e.nome));
        return { id: e.id, nome: e.nome, cnpj: e.cnpj || null, setor: e.setor || null,
                 rhNome: e.rhNome || null, rhEmail: e.rhEmail || null,
                 sugestao: par ? { id: par.id, nome: par.name } : null };
      });
      json(200, { ok:true, pendentes, totalLegadas: legadas.length });
    } catch (e) { console.error('[empresa/sem-portal]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/empresa/criar-portal — leva a empresa para o Axis IA ──
  if (req.method === 'POST' && url === '/api/empresa/criar-portal') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      const d = await loadData();
      const legadas = Array.isArray(d.empresas) ? d.empresas : [];
      const i = legadas.findIndex(e => String(e.id) === String(b.empresaId));
      if (i < 0) return json(404, { ok:false, error:'Empresa não encontrada no cadastro do mapeamento.' });
      const e = legadas[i];
      if (!d.axiaCompanies) d.axiaCompanies = [];

      // Vincular a uma empresa que ja existe no Axis IA
      if (b.vincularA) {
        const alvo = d.axiaCompanies.find(c => c.id === b.vincularA);
        if (!alvo) return json(404, { ok:false, error:'Empresa do Axis IA não encontrada.' });
        d.empresas[i].axiaId = alvo.id;
        alvo.legacyEmpresaId = e.id;
        if (!alvo.cnpj && e.cnpj) alvo.cnpj = e.cnpj;
        if (!alvo.setor && e.setor) alvo.setor = e.setor;
        await saveData(d);
        return json(200, { ok:true, vinculada:true, companyId: alvo.id, nome: alvo.name });
      }

      const email = (b.email || e.rhEmail || '').trim().toLowerCase();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return json(400, { ok:false, error:'E-mail inválido.' });

      const id = 'co_' + Date.now();
      d.axiaCompanies.push({
        id,
        name: nomeEmpresa(e.nome),
        email: email || null,
        plan: b.plan || 'diagnostico',
        cnpj: e.cnpj || null,
        setor: e.setor || null,
        rhNome: e.rhNome || null,
        legacyEmpresaId: e.id,
        createdAt: new Date().toISOString(),
        accessStatus: 'nao_enviado',
        accessSentAt: null,
        accessLastSentAt: null
      });
      d.empresas[i].axiaId = id;
      await saveData(d);
      // Sem senha ainda: quem gera e envia continua sendo o botao de acesso
      // da tela do Axis IA, para nao existir dois caminhos de credencial.
      json(200, { ok:true, criada:true, companyId:id, nome:e.nome, semEmail: !email });
    } catch (e) { console.error('[empresa/criar-portal]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/axia/admin/arquivar — tira da lista, guarda tudo ──
  // Arquivar é reversível de propósito: excluir empresa apaga histórico que
  // a NR-1 exige guardar, então o caminho normal é este.
  if (req.method === 'POST' && url === '/api/axia/admin/arquivar') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const { companyId, arquivar } = await readBody(req);
      if (!companyId) return json(400, { ok:false, error:'companyId obrigatório.' });
      const d = await loadData();
      const i = (d.axiaCompanies || []).findIndex(c => c.id === companyId);
      if (i < 0) return json(404, { ok:false, error:'Empresa não encontrada.' });
      if (arquivar === false) { delete d.axiaCompanies[i].arquivada; delete d.axiaCompanies[i].arquivadaEm; }
      else { d.axiaCompanies[i].arquivada = true; d.axiaCompanies[i].arquivadaEm = new Date().toISOString(); }
      await saveData(d);
      json(200, { ok:true, arquivada: !!d.axiaCompanies[i].arquivada, nome: d.axiaCompanies[i].name });
    } catch (e) { console.error('[axia/arquivar]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── GET /api/axia/admin/impacto-exclusao?companyId= ───────────
  // O que seria destruído. A tela mostra isso ANTES de pedir confirmação:
  // ninguém deve apagar uma empresa sem ver o que vai junto.
  if (req.method === 'GET' && url === '/api/axia/admin/impacto-exclusao') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const companyId = params.get('companyId') || '';
      const d = await loadData();
      const emp = (d.axiaCompanies || []).find(c => c.id === companyId);
      if (!emp) return json(404, { ok:false, error:'Empresa não encontrada.' });
      const chave = chaveEmpresa(emp.name);
      const conta = (arr, campo) => (Array.isArray(arr) ? arr : []).filter(x => x[campo || 'companyId'] === companyId).length;

      const linhas = [];
      const push = (rot, n) => { if (n) linhas.push({ item: rot, quantidade: n }); };
      push('colaboradores', conta(d.axiaEmployees));
      push('pesquisas', conta(d.axiaSurveys));
      push('respostas de pesquisa', conta(d.axiaResponses));
      push('departamentos', conta(d.axiaDepartments));
      push('cargos', conta(d.axiaPositions));
      push('planos de ação', conta(d.axiaActionPlans));

      const um = async (sql, ps) => { try { const q = await pool.query(sql, ps); return Number(q.rows[0].n) || 0; } catch (e) { return 0; } };
      push('relatórios entregues', await um('SELECT COUNT(*) n FROM axia_relatorios WHERE company_id=$1', [companyId]));
      push('registros do canal de relato', await um('SELECT COUNT(*) n FROM axis_denuncias WHERE company_id=$1', [companyId]));
      push('casos em rastreamento', await um('SELECT COUNT(*) n FROM axis_casos WHERE company_id=$1', [companyId]));
      push('diagnósticos NR-1', await um('SELECT COUNT(*) n FROM axis_diag_convites WHERE company_id=$1', [companyId]));
      push('meses de indicadores', await um('SELECT COUNT(*) n FROM axis_indicadores_saude WHERE company_id=$1', [companyId]));
      push('respostas de burnout', await um('SELECT COUNT(*) n FROM axis_burnout_respostas WHERE company_id=$1', [companyId]));
      push('avaliações DISC', await um("SELECT COUNT(*) n FROM axis_disc_convites WHERE lower(trim(empresa))=lower(trim($1))", [emp.name]));
      push('acessos ao portal', await um('SELECT COUNT(*) n FROM client_access WHERE lower(trim(empresa_nome))=lower(trim($1))', [emp.name]));
      push('documentos publicados no portal', await um('SELECT COUNT(*) n FROM axis_portal_itens WHERE empresa_chave=$1', [chave]));

      json(200, { ok:true, empresa: emp.name, linhas });
    } catch (e) { console.error('[axia/impacto]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/axia/admin/excluir — apaga de vez ───────────────
  if (req.method === 'POST' && url === '/api/axia/admin/excluir') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const { companyId, confirmacao } = await readBody(req);
      if (!companyId) return json(400, { ok:false, error:'companyId obrigatório.' });
      if (String(confirmacao || '').trim().toUpperCase() !== 'EXCLUIR')
        return json(400, { ok:false, error:'Digite EXCLUIR para confirmar.' });

      const d = await loadData();
      const emp = (d.axiaCompanies || []).find(c => c.id === companyId);
      if (!emp) return json(404, { ok:false, error:'Empresa não encontrada.' });
      const nome = emp.name, chave = chaveEmpresa(nome);

      const limpa = k => { if (Array.isArray(d[k])) d[k] = d[k].filter(x => x.companyId !== companyId); };
      ['axiaEmployees','axiaSurveys','axiaResponses','axiaDepartments','axiaPositions',
       'axiaActionPlans'].forEach(limpa);
      // Estes três são mapas, não listas: diversidade é chaveada pela própria
      // empresa; sessão e vitrine guardam o companyId no valor.
      if (d.axiaDiversidade && typeof d.axiaDiversidade === 'object') delete d.axiaDiversidade[companyId];
      ['axiaSessions','axiaShowcaseTokens'].forEach(k => {
        const m = d[k];
        if (!m || typeof m !== 'object' || Array.isArray(m)) return;
        Object.keys(m).forEach(tk => { if (m[tk] && m[tk].companyId === companyId) delete m[tk]; });
      });
      d.axiaCompanies = (d.axiaCompanies || []).filter(c => c.id !== companyId);
      // O mapeamento antigo guarda a empresa em outra lista, com outro nome de campo
      if (Array.isArray(d.empresas)) d.empresas = d.empresas.filter(e => String(e.id) !== String(companyId));
      if (Array.isArray(d.pesquisas)) d.pesquisas = d.pesquisas.filter(p => String(p.empresaId) !== String(companyId));
      await saveData(d);

      const exec = async (sql, ps) => { try { await pool.query(sql, ps); } catch (e) { console.error('[axia/excluir]', sql.slice(0, 40), e.message); } };
      await exec('DELETE FROM axia_relatorios WHERE company_id=$1', [companyId]);
      await exec('DELETE FROM axis_denuncias WHERE company_id=$1', [companyId]);
      await exec('DELETE FROM axis_casos WHERE company_id=$1', [companyId]);
      await exec('DELETE FROM axis_diag_respostas WHERE company_id=$1', [companyId]);
      await exec('DELETE FROM axis_diag_convites WHERE company_id=$1', [companyId]);
      await exec('DELETE FROM axis_indicadores_saude WHERE company_id=$1', [companyId]);
      await exec('DELETE FROM axis_burnout_respostas WHERE company_id=$1', [companyId]);
      await exec('DELETE FROM axis_company_codes WHERE company_id=$1', [companyId]);
      await exec('DELETE FROM axis_portal_itens WHERE empresa_chave=$1', [chave]);
      await exec('DELETE FROM axis_disc_respostas WHERE convite_id IN (SELECT id FROM axis_disc_convites WHERE lower(trim(empresa))=lower(trim($1)))', [nome]);
      await exec('DELETE FROM axis_disc_convites WHERE lower(trim(empresa))=lower(trim($1))', [nome]);
      await exec('DELETE FROM client_access WHERE lower(trim(empresa_nome))=lower(trim($1))', [nome]);

      json(200, { ok:true, nome });
    } catch (e) { console.error('[axia/excluir]', e.message); json(500, { ok:false, error:'Erro ao excluir.' }); }
    return;
  }

  // ── POST /api/axia/admin/reset-password ───────────────────────
  if (req.method === 'POST' && url === '/api/axia/admin/reset-password') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const { companyId, newPassword } = await readBody(req);
      if (!companyId || !newPassword) return json(400, { ok: false, error: 'companyId e newPassword obrigatórios.' });
      const d = await loadData();
      const idx = (d.axiaCompanies || []).findIndex(c => c.id === companyId);
      if (idx < 0) return json(404, { ok: false, error: 'Empresa não encontrada.' });
      d.axiaCompanies[idx].password = await bcrypt.hash(newPassword, 12);
      d.axiaCompanies[idx].accessStatus = 'nao_enviado';
      await saveData(d);
      json(200, { ok: true, tempPassword: newPassword });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── POST /api/axia/admin/send-access ──────────────────────────
  if (req.method === 'POST' && url === '/api/axia/admin/send-access') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'email', 50, 3600000))
      return json(429, { ok: false, error: 'Muitas requisições. Tente novamente em 1 hora.' });
    const { companyId, forceNewPassword } = await readBody(req);
    if (!companyId) return json(400, { ok: false, error: 'companyId obrigatório.' });
    const d = await loadData();
    const idx = (d.axiaCompanies || []).findIndex(c => c.id === companyId);
    if (idx < 0) return json(404, { ok: false, error: 'Empresa não encontrada.' });
    const co = d.axiaCompanies[idx];

    // Gerar senha temporária se não existir, estiver hashada ou forçar nova
    let tempPass = co.password;
    const isHashed = tempPass && tempPass.startsWith('$2b$');
    if (!tempPass || isHashed || forceNewPassword) {
      const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789@#';
      const rand6 = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
      tempPass = `Axis@${rand6}`;
      d.axiaCompanies[idx].password = await bcrypt.hash(tempPass, 12);
    }

    const portalLink = `${SERVER_URL}/axia-portal.html`;
    const isResend   = !!co.accessSentAt;

    // Conta de prospecção (plano diagnostico): o e-mail fala do Diagnóstico
    // NR-1, e não dos recursos da plataforma, porque para essa conta todo o
    // resto abre em demonstração e só o diagnóstico está liberado.
    const ehProspect = co.plan === 'diagnostico';

    const emailIntro = ehProspect
      ? (isResend
          ? 'Seu acesso ao <strong>Axis IA</strong> foi atualizado. Use as credenciais abaixo para entrar e responder o <strong>Diagnóstico NR-1</strong>.'
          : 'Preparamos um acesso para você conhecer a plataforma <strong>Axis IA</strong> por dentro e responder o <strong>Diagnóstico NR-1</strong> da sua empresa.')
      : (isResend
          ? 'Seu acesso ao <strong>Axis IA</strong> foi atualizado. Use as credenciais abaixo para entrar na plataforma.'
          : 'Sua empresa foi cadastrada na plataforma <strong>Axis IA</strong>. Use as credenciais abaixo para acessar o portal e iniciar a gestão de riscos psicossociais.');

    const emailCta = ehProspect ? '▶ Responder o Diagnóstico' : '▶ Acessar o Portal';

    const emailFecho = ehProspect ? [
      '<p style="font-size:13px;color:#555;line-height:1.7;margin:0 0 14px">',
      'O Diagnóstico leva cerca de <strong>5 minutos</strong> e pode ser respondido pelo celular. São 28 perguntas sobre o dia a dia da sua organização, distribuídas nos 6 fatores de risco previstos na NR-1.',
      '</p>',
      '<ul style="font-size:13px;color:#555;line-height:2;padding-left:20px;margin:0 0 20px">',
      '<li>Entre com o login e a senha acima</li>',
      '<li>Abra <strong>Diagnóstico</strong>, no menu Análise</li>',
      '<li>Responda as 28 perguntas</li>',
      '</ul>',
      '<p style="font-size:13px;color:#555;line-height:1.7;margin:0 0 28px">',
      'A análise técnica fica por nossa conta: eu apresento o resultado e as recomendações a você na nossa conversa. Aproveite para navegar pelos demais módulos e conhecer a plataforma.',
      '</p>'
    ].join('') : [
      '<p style="font-size:13px;color:#888;line-height:1.7;margin:0 0 20px">',
      'Ao acessar pela primeira vez, recomendamos alterar sua senha. Dentro da plataforma você poderá:',
      '</p>',
      '<ul style="font-size:13px;color:#555;line-height:2;padding-left:20px;margin:0 0 28px">',
      '<li>Cadastrar colaboradores</li>',
      '<li>Enviar pesquisas de riscos psicossociais</li>',
      '<li>Acompanhar respostas em tempo real</li>',
      '<li>Gerar relatórios por fator</li>',
      '<li>Visualizar o diagnóstico AXIS Score</li>',
      '</ul>'
    ].join('');

    const html = `
<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body style="margin:0;padding:0;background:#F5F5F3;font-family:'Segoe UI',Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F5F5F3;padding:40px 0">
<tr><td align="center">
  <table width="600" cellpadding="0" cellspacing="0" style="background:white;border-radius:12px;overflow:hidden;box-shadow:0 2px 16px rgba(0,0,0,.08)">
    <!-- Header -->
    <tr><td style="background:#1F1F1F;padding:28px 40px">
      <div style="font-family:'Segoe UI',sans-serif;font-weight:900;font-size:22px;color:#D8C7B8">AXIS <span style="color:#C9A84C">IA</span></div>
      <div style="font-size:11px;color:#999;letter-spacing:2px;text-transform:uppercase;margin-top:3px">Portal de Pesquisa Psicossocial</div>
    </td></tr>
    <!-- Body -->
    <tr><td style="padding:36px 40px">
      <h2 style="font-size:20px;font-weight:700;color:#1F1F1F;margin:0 0 8px">Olá, ${co.name}!</h2>
      <p style="font-size:14px;color:#555;line-height:1.7;margin:0 0 24px">
        ${emailIntro}
      </p>

      <!-- Credenciais -->
      <table width="100%" cellpadding="0" cellspacing="0" style="background:#F5F5F3;border-radius:10px;margin-bottom:28px">
        <tr><td style="padding:24px 28px">
          <div style="margin-bottom:16px">
            <div style="font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#999;margin-bottom:6px">Link de Acesso</div>
            <a href="${portalLink}" style="color:#C9A84C;font-size:14px;font-weight:600;word-break:break-all">${portalLink}</a>
          </div>
          <div style="margin-bottom:16px">
            <div style="font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#999;margin-bottom:6px">Login</div>
            <div style="font-size:14px;font-weight:600;color:#1F1F1F">${co.email}</div>
          </div>
          <div>
            <div style="font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#999;margin-bottom:6px">Senha Temporária</div>
            <div style="font-size:18px;font-weight:800;color:#1F1F1F;letter-spacing:2px;background:white;display:inline-block;padding:8px 16px;border-radius:6px;border:2px solid #C9A84C">${tempPass}</div>
          </div>
        </td></tr>
      </table>

      <!-- CTA -->
      <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px">
        <tr><td align="center">
          <a href="${portalLink}" style="display:inline-block;background:#1F1F1F;color:#D8C7B8;text-decoration:none;padding:14px 32px;border-radius:8px;font-weight:700;font-size:15px">${emailCta}</a>
        </td></tr>
      </table>

      ${emailFecho}

      <p style="font-size:13px;color:#555;margin:0">Atenciosamente,<br>
        <strong style="color:#1F1F1F">Clau Carrazedo</strong><br>
        <span style="color:#888">Especialista em Riscos Psicossociais e NR-1</span><br>
        <span style="color:#C9A84C;font-weight:700">Axis Consultorias</span>
      </p>
    </td></tr>

    <!-- Footer -->
    <tr><td style="background:#F5F5F3;padding:20px 40px;text-align:center">
      <p style="font-size:11px;color:#bbb;margin:0">Este e-mail foi enviado automaticamente pela plataforma Axis IA.<br>Em caso de dúvidas, entre em contato com a Axis Consultorias.</p>
    </td></tr>
  </table>
</td></tr>
</table>
</body></html>`;

    const cfg = loadEmailConfig();
    try {
      await sendEmail({
        to: co.email,
        toName: co.name,
        subject: ehProspect
          ? (isResend ? `Seu Diagnóstico NR-1 continua disponível` : `Seu Diagnóstico NR-1 está pronto para ser respondido`)
          : (isResend ? `Seu acesso ao Axis IA foi atualizado` : `Seu acesso ao Axis IA foi criado`),
        html,
        config: cfg
      });
      const now = new Date().toISOString();
      d.axiaCompanies[idx].accessStatus      = isResend ? 'reenviado' : 'enviado';
      d.axiaCompanies[idx].accessSentAt      = co.accessSentAt || now;
      d.axiaCompanies[idx].accessLastSentAt  = now;
      await saveData(d);
      json(200, { ok: true, email: co.email, isResend });
    } catch (e) {
      d.axiaCompanies[idx].accessStatus = 'erro';
      await saveData(d);
      json(200, { ok: false, error: `Não foi possível enviar o acesso. Erro: ${e.message}` });
    }
    return;
  }

  // ══ RELATÓRIOS ANEXADOS AO PORTAL DA EMPRESA ═══════════════════
  // Helper: id curto para axia_relatorios
  const relId = () => 'rel_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
  // 'ansiedade' continua aqui mesmo sem card próprio: é o tipo que a ponte do
  // quiz de ansiedade grava automaticamente. Ele aparece no card Diagnóstico.
  const REL_TIPOS = {
    diagnostico: 'Relatório Diagnóstico',
    plano_acao:  'Relatório Plano de Ação e Ações Preventivas Preliminares',
    mapeamento:  'Relatório Mapeamento',
    lideranca:   'Relatório Liderança',
    ansiedade:   'Relatório de Ansiedade Ocupacional'
  };

  // ── POST /api/axia/admin/relatorio-upload (admin anexa PDF) ────
  if (req.method === 'POST' && url === '/api/axia/admin/relatorio-upload') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      let { companyId, tipo, titulo, pdf_base64, pdf_filename, data_relatorio } = await readBody(req);
      if (!companyId || !pdf_base64) return json(400, { ok:false, error:'Empresa e PDF são obrigatórios.' });
      tipo = String(tipo || 'ansiedade').trim();
      if (!REL_TIPOS[tipo]) return json(400, { ok:false, error:'Tipo de relatório inválido.' });

      const d = await loadData();
      const co = (d.axiaCompanies || []).find(c => c.id === companyId);
      if (!co) return json(404, { ok:false, error:'Empresa não encontrada.' });

      // Aceita PDF e também o relatório publicado pelo painel, que é HTML:
      // gerar PDF dentro do navegador achata o gradiente e as cores do laudo.
      pdf_base64 = String(pdf_base64).replace(/^data:[^;,]+;base64,/, '').trim();
      if (!pdf_base64) return json(400, { ok:false, error:'PDF inválido.' });
      // ~8MB de PDF vira ~10.7MB em base64
      if (pdf_base64.length > 11 * 1024 * 1024) return json(413, { ok:false, error:'PDF muito grande. Limite de 8 MB.' });

      const id = relId();
      await pool.query(
        `INSERT INTO axia_relatorios (id, company_id, tipo, titulo, pdf_base64, pdf_filename, data_relatorio)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [id, companyId, tipo, (titulo || REL_TIPOS[tipo]).trim(), pdf_base64,
         (pdf_filename || `relatorio-${tipo}.pdf`), (data_relatorio || null)]);

      json(200, { ok:true, id, empresa: co.name });
    } catch (e) {
      console.error('[axia/relatorio-upload]', e.message);
      json(500, { ok:false, error:'Erro interno ao anexar o relatório.' });
    }
    return;
  }

  // ── GET /api/axia/admin/relatorios?companyId=X (admin lista) ───
  if (url === '/api/axia/admin/relatorios') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const companyId = params.get('companyId');
      const r = companyId
        ? await pool.query(`SELECT id, company_id, tipo, titulo, pdf_filename, data_relatorio, criado_em,
                                   length(pdf_base64) AS tamanho_b64
                            FROM axia_relatorios WHERE company_id = $1 ORDER BY criado_em DESC`, [companyId])
        : await pool.query(`SELECT id, company_id, tipo, titulo, pdf_filename, data_relatorio, criado_em,
                                   length(pdf_base64) AS tamanho_b64
                            FROM axia_relatorios ORDER BY criado_em DESC`);
      json(200, { ok:true, relatorios: r.rows });
    } catch (e) {
      console.error('[axia/admin/relatorios]', e.message);
      json(500, { ok:false, error:'Erro ao listar relatórios.' });
    }
    return;
  }

  // ── POST /api/axia/admin/relatorio-delete (admin remove) ───────
  if (req.method === 'POST' && url === '/api/axia/admin/relatorio-delete') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const { id } = await readBody(req);
      if (!id) return json(400, { ok:false, error:'id obrigatório.' });
      const r = await pool.query('DELETE FROM axia_relatorios WHERE id = $1', [id]);
      json(200, { ok:true, removidos: r.rowCount });
    } catch (e) {
      console.error('[axia/relatorio-delete]', e.message);
      json(500, { ok:false, error:'Erro ao remover o relatório.' });
    }
    return;
  }

  // ── GET /api/axia/relatorios?token=T (empresa logada, sem PDF) ─
  if (url === '/api/axia/relatorios') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok:false, error:'Sessão inválida.' });
    try {
      const r = await pool.query(
        `SELECT id, tipo, titulo, pdf_filename, data_relatorio, criado_em
         FROM axia_relatorios WHERE company_id = $1 ORDER BY criado_em DESC`, [co.id]);
      json(200, { ok:true, relatorios: r.rows });
    } catch (e) {
      console.error('[axia/relatorios]', e.message);
      json(500, { ok:false, error:'Erro ao carregar relatórios.' });
    }
    return;
  }

  // ── GET /api/axia/relatorio-pdf?token=T&id=R (PDF da empresa) ──
  if (url === '/api/axia/relatorio-pdf') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) { res.writeHead(401, { 'Content-Type':'application/json' }); res.end(JSON.stringify({ ok:false, error:'Sessão inválida.' })); return; }
    try {
      // company_id no WHERE: impede baixar o relatório de outra empresa pelo id
      const r = await pool.query(
        'SELECT pdf_base64, pdf_filename FROM axia_relatorios WHERE id = $1 AND company_id = $2',
        [params.get('id'), co.id]);
      if (!r.rows.length) { res.writeHead(404); res.end('Relatório não encontrado.'); return; }
      const row = r.rows[0];
      const buf = Buffer.from(row.pdf_base64, 'base64');
      const fname = (row.pdf_filename || 'relatorio.pdf').replace(/[^\w.\-]/g, '_');
      // 🔒 Documento em HTML vai com CSP sandbox: ele roda no iframe do portal,
      // e sem isso teria a mesma origem da sessão da empresa.
      const ehHtml = /\.html?$/i.test(fname);
      const extra = ehHtml ? { 'Content-Security-Policy': "sandbox allow-popups" } : {};
      res.writeHead(200, Object.assign({
        'Content-Type': ehHtml ? 'text/html; charset=utf-8' : 'application/pdf',
        'Content-Disposition': `${params.get('download') === '1' ? 'attachment' : 'inline'}; filename="${fname}"`,
        'Content-Length': buf.length,
        'Cache-Control': 'private, no-store'
      }, extra));
      res.end(buf);
    } catch (e) { console.error('[axia/relatorio-pdf]', e.message); res.writeHead(500); res.end('Erro ao carregar o PDF.'); }
    return;
  }

  // ── GET /api/axia/departments?token=T ────────────────────────
  const DEPT_DEFAULTS = ['Administrativo','Comercial','Financeiro','RH','Operacional','Produção','Atendimento','Gestão','Liderança','Outros'];
  const POS_DEFAULTS  = ['Auxiliar','Assistente','Analista','Coordenador','Supervisor','Gerente','Diretor','Sócio','Atendente','Vendedor','Operador','Técnico','Outros'];

  if (req.method !== 'POST' && url === '/api/axia/departments') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const d = await loadData();
    if (!d.axiaDepartments) d.axiaDepartments = [];
    let depts = d.axiaDepartments.filter(x => x.companyId === co.id);
    if (!depts.length) {
      depts = DEPT_DEFAULTS.map((name, i) => ({ id: `dept_${co.id}_${i}`, companyId: co.id, name, active: true, createdAt: new Date().toISOString() }));
      d.axiaDepartments.push(...depts);
      await saveData(d);
    }
    json(200, { ok: true, departments: depts });
    return;
  }

  // ── POST /api/axia/departments?token=T ───────────────────────
  if (req.method === 'POST' && url === '/api/axia/departments') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const body = await readBody(req);
      const d = await loadData();
      if (!d.axiaDepartments) d.axiaDepartments = [];
      if (body.action === 'delete') {
        if (!body.id) return json(400, { ok: false, error: 'id obrigatório.' });
        d.axiaDepartments = d.axiaDepartments.filter(x => !(x.companyId === co.id && x.id === body.id));
      } else if (body.action === 'toggle') {
        if (!body.id) return json(400, { ok: false, error: 'id obrigatório.' });
        const i = d.axiaDepartments.findIndex(x => x.companyId === co.id && x.id === body.id);
        if (i >= 0) d.axiaDepartments[i].active = !d.axiaDepartments[i].active;
      } else {
        if (!body.name) return json(400, { ok: false, error: 'Nome do departamento obrigatório.' });
        const dept = { companyId: co.id, active: true, createdAt: new Date().toISOString(), ...body, id: body.id || `dept_${Date.now()}` };
        const i = d.axiaDepartments.findIndex(x => x.companyId === co.id && x.id === dept.id);
        if (i >= 0) d.axiaDepartments[i] = dept; else d.axiaDepartments.push(dept);
      }
      await saveData(d);
      json(200, { ok: true });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET /api/axia/positions?token=T ──────────────────────────
  if (req.method !== 'POST' && url === '/api/axia/positions') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const d = await loadData();
    if (!d.axiaPositions) d.axiaPositions = [];
    let positions = d.axiaPositions.filter(x => x.companyId === co.id);
    if (!positions.length) {
      positions = POS_DEFAULTS.map((name, i) => ({ id: `pos_${co.id}_${i}`, companyId: co.id, name, active: true, createdAt: new Date().toISOString() }));
      d.axiaPositions.push(...positions);
      await saveData(d);
    }
    json(200, { ok: true, positions });
    return;
  }

  // ── POST /api/axia/positions?token=T ─────────────────────────
  if (req.method === 'POST' && url === '/api/axia/positions') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const body = await readBody(req);
      const d = await loadData();
      if (!d.axiaPositions) d.axiaPositions = [];
      if (body.action === 'delete') {
        if (!body.id) return json(400, { ok: false, error: 'id obrigatório.' });
        d.axiaPositions = d.axiaPositions.filter(x => !(x.companyId === co.id && x.id === body.id));
      } else if (body.action === 'toggle') {
        if (!body.id) return json(400, { ok: false, error: 'id obrigatório.' });
        const i = d.axiaPositions.findIndex(x => x.companyId === co.id && x.id === body.id);
        if (i >= 0) d.axiaPositions[i].active = !d.axiaPositions[i].active;
      } else {
        if (!body.name) return json(400, { ok: false, error: 'Nome do cargo obrigatório.' });
        const pos = { companyId: co.id, active: true, createdAt: new Date().toISOString(), ...body, id: body.id || `pos_${Date.now()}` };
        const i = d.axiaPositions.findIndex(x => x.companyId === co.id && x.id === pos.id);
        if (i >= 0) d.axiaPositions[i] = pos; else d.axiaPositions.push(pos);
      }
      await saveData(d);
      json(200, { ok: true });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET /api/axia/employees?token=T ──────────────────────────
  if (req.method !== 'POST' && url === '/api/axia/employees') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const d = await loadData();
    json(200, { ok: true, employees: (d.axiaEmployees || []).filter(e => e.companyId === co.id) });
    return;
  }

  // ── POST /api/axia/employees?token=T ─────────────────────────
  if (req.method === 'POST' && url === '/api/axia/employees') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
    const body = await readBody(req);
    const d = await loadData();
    if (!d.axiaEmployees) d.axiaEmployees = [];
    const now = new Date().toISOString();
    if (body.action === 'delete') {
      d.axiaEmployees = d.axiaEmployees.filter(e => !(e.companyId === co.id && e.id === body.id));
    } else if (body.action === 'import') {
      const depts = (d.axiaDepartments || []).filter(x => x.companyId === co.id);
      const poss  = (d.axiaPositions  || []).filter(x => x.companyId === co.id);
      let newDepts = 0, newPoss = 0;
      (body.employees || []).forEach(emp => {
        // auto-create dept if needed
        if (emp.setor && !depts.find(x => x.name === emp.setor)) {
          const nd = { id: `dept_${Date.now()}_${Math.random().toString(36).slice(2)}`, companyId: co.id, name: emp.setor, active: true, createdAt: now };
          if (!d.axiaDepartments) d.axiaDepartments = [];
          d.axiaDepartments.push(nd); depts.push(nd); newDepts++;
        }
        if (emp.cargo && !poss.find(x => x.name === emp.cargo)) {
          const np = { id: `pos_${Date.now()}_${Math.random().toString(36).slice(2)}`, companyId: co.id, name: emp.cargo, active: true, createdAt: now };
          if (!d.axiaPositions) d.axiaPositions = [];
          d.axiaPositions.push(np); poss.push(np); newPoss++;
        }
        d.axiaEmployees.push({ ...emp, id: `emp_${Date.now()}_${Math.random().toString(36).slice(2)}`, companyId: co.id, status: 'ativo', createdAt: now, updatedAt: now });
      });
      await saveData(d);
      json(200, { ok: true, imported: (body.employees||[]).length, newDepts, newPoss });
      return;
    } else {
      const emp = { ...body, companyId: co.id, id: body.id || `emp_${Date.now()}`, updatedAt: now };
      if (!emp.createdAt) emp.createdAt = now;
      const i = d.axiaEmployees.findIndex(e => e.id === emp.id && e.companyId === co.id);
      if (i >= 0) d.axiaEmployees[i] = emp; else d.axiaEmployees.push(emp);
    }
    await saveData(d);
    json(200, { ok: true });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET/POST /api/axia/diversidade?token=T (Painel D&I — 1 por empresa) ─
  if (url === '/api/axia/diversidade') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const d = await loadData();
    if (req.method === 'POST') {
      try {
        const body = await readBody(req);
        if (!d.axiaDiversidade) d.axiaDiversidade = {};
        const prev = d.axiaDiversidade[co.id] || {};
        d.axiaDiversidade[co.id] = {
          companyId: co.id,
          indice_inclusao: body.indice_inclusao,
          mulheres_lideranca: body.mulheres_lideranca,
          relatos_discriminacao: body.relatos_discriminacao,
          dimensoes: Array.isArray(body.dimensoes) ? body.dimensoes : (prev.dimensoes || []),
          faixas: Array.isArray(body.faixas) ? body.faixas : (prev.faixas || []),
          createdAt: prev.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        await saveData(d);
        return json(200, { ok: true });
      } catch(e) { return json(500, { ok: false, error: 'Erro interno.' }); }
    }
    return json(200, { ok: true, item: (d.axiaDiversidade || {})[co.id] || null });
  }

  // ── POST /api/axia/survey?token=T (cria + envia pesquisa) ─────
  if (req.method === 'POST' && url === '/api/axia/survey') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'email', 50, 3600000))
      return json(429, { ok: false, error: 'Muitas requisições. Tente novamente em 1 hora.' });
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
    const body = await readBody(req);
    if (!body.recipients || !Array.isArray(body.recipients) || body.recipients.length === 0)
      return json(400, { ok: false, error: 'Lista de destinatários obrigatória.' });
    const d = await loadData();
    if (!d.axiaSurveys) d.axiaSurveys = [];
    const surveyId = `sv_${Date.now()}`;
    const survey = { id: surveyId, companyId: co.id, name: body.name || `Pesquisa ${new Date().toLocaleDateString('pt-BR')}`, createdAt: new Date().toISOString(), status: 'ativo', sentTo: [] };
    const config = loadEmailConfig();
    let sent = 0, errors = 0;
    for (const emp of (body.recipients || [])) {
      const t = `r_${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
      survey.sentTo.push({ empId: emp.id, surveyToken: t, sentAt: new Date().toISOString(), status: 'enviado' });
      try {
        const link = `${SERVER_URL}/pesquisa/${t}`;
        const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#F5F5F3;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F5F5F3;padding:32px 16px">
<tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden">
  <tr><td style="background:#1F1F1F;padding:24px 32px">
    <p style="margin:0;font-size:20px;font-weight:900;color:#D8C7B8">AXIS <span style="color:#C9A84C">IA</span></p>
    <p style="margin:4px 0 0;font-size:10px;color:rgba(216,199,184,0.5);letter-spacing:2px;text-transform:uppercase">Pesquisa de Riscos Psicossociais</p>
  </td></tr>
  <tr><td style="padding:32px">
    <p style="margin:0 0 12px;font-size:16px;color:#1F1F1F">Olá, <strong>${emp.name}</strong></p>
    <p style="margin:0 0 24px;font-size:14px;color:#555555;line-height:1.7">Você foi convidado(a) a participar da <strong>Pesquisa de Riscos Psicossociais</strong> promovida por <strong>${co.name}</strong>.<br>Suas respostas são <strong>totalmente confidenciais</strong> — os resultados são apresentados apenas de forma agrupada.</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 28px">
      <tr><td align="center">
        <a href="${link}" style="display:inline-block;background:#1F1F1F;color:#D8C7B8;text-decoration:none;padding:16px 40px;border-radius:8px;font-size:15px;font-weight:700">▶ Responder Pesquisa</a>
      </td></tr>
    </table>
    <p style="margin:0 0 8px;font-size:12px;color:#999999;text-align:center">Se o botão não abrir, copie e cole o link abaixo no seu navegador:</p>
    <p style="margin:0;font-size:13px;color:#1976D2;text-align:center;word-break:break-all;font-family:monospace">${link}</p>
  </td></tr>
  <tr><td style="background:#F9F9F9;padding:14px 32px;border-top:1px solid #EEEEEE;text-align:center">
    <p style="margin:0;font-size:11px;color:#AAAAAA">Enviado via <strong>AXIS IA</strong> · ${co.name}</p>
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
        await sendEmail({ to: emp.email, toName: emp.name, subject: `Pesquisa de Riscos Psicossociais – ${co.name}`, html, config });
        sent++;
      } catch(e) { errors++; console.error('Email axia error:', e.message); }
    }
    d.axiaSurveys.push(survey);
    await saveData(d);
    json(200, { ok: true, surveyId, sent, errors });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET /api/axia/surveys?token=T ────────────────────────────
  if (url === '/api/axia/surveys') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const d = await loadData();
      const surveys = (d.axiaSurveys || []).filter(s => s.companyId === co.id).map(s => ({
        id: s.id, name: s.name, createdAt: s.createdAt, status: s.status,
        sent: s.sentTo.length,
        responded: s.sentTo.filter(r => r.status === 'respondido').length
      }));
      json(200, { ok: true, surveys });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET /api/axia/validate-token?t=T (página do colaborador) ──
  if (url === '/api/axia/validate-token') {
    const t = params.get('t');
    if (!t) return json(400, { ok: false, error: 'Token obrigatório.' });
    try {
      const d = await loadData();
      for (const sv of (d.axiaSurveys || [])) {
        const rec = sv.sentTo.find(r => r.surveyToken === t);
        if (rec) {
          if (rec.status === 'respondido') return json(400, { ok: false, error: 'Você já respondeu esta pesquisa.' });
          const co = (d.axiaCompanies || []).find(c => c.id === sv.companyId);
          return json(200, { ok: true, surveyName: sv.name, companyName: co?.name || '' });
        }
      }
      json(404, { ok: false, error: 'Link inválido ou expirado.' });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── POST /api/axia/respond (público — sem auth, usa surveyToken) ─
  if (req.method === 'POST' && url === '/api/axia/respond') {
    try {
      const { surveyToken, answers, lgpdAceite } = await readBody(req);
      if (!surveyToken) return json(400, { ok: false, error: 'Token obrigatório.' });
      if (!answers || typeof answers !== 'object') return json(400, { ok: false, error: 'Respostas obrigatórias.' });
      const d = await loadData();
      let found = false;
      for (const sv of (d.axiaSurveys || [])) {
        const rec = sv.sentTo.find(r => r.surveyToken === surveyToken);
        if (rec) {
          if (rec.status === 'respondido') return json(400, { ok: false, error: 'Já respondido.' });
          rec.status = 'respondido'; rec.respondedAt = new Date().toISOString();
          if (!d.axiaResponses) d.axiaResponses = [];
          // Setor derivado do colaborador convidado (rec.empId), guardado SEM identidade.
          // Só é exibido de forma agregada e com supressão de grupos < 3 respondentes.
          const emp = (d.axiaEmployees || []).find(e => e.id === rec.empId);
          // Aceite LGPD: registrado com hora do servidor, sem vínculo de identidade.
          d.axiaResponses.push({ id: `resp_${Date.now()}`, surveyId: sv.id, companyId: sv.companyId, setor: (emp && emp.setor) ? emp.setor : null, answers, createdAt: new Date().toISOString(), lgpdAceiteAt: lgpdAceite ? new Date().toISOString() : null });
          found = true; break;
        }
      }
      if (!found) return json(404, { ok: false, error: 'Link inválido.' });
      await saveData(d);
      json(200, { ok: true });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET /api/axia/results?token=T&surveyId=ID ─────────────────
  if (url === '/api/axia/results') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
    const surveyId = params.get('surveyId');
    const d = await loadData();
    const resps = (d.axiaResponses || []).filter(r => r.companyId === co.id && (!surveyId || r.surveyId === surveyId));
    if (resps.length < 3) return json(200, { ok: true, insufficient: true, count: resps.length, minRequired: 3 });
    const FACTORS = ['assedio','sobrecarga','reconhecimento','clima','autonomia','pressao','seguranca','comunicacao','equilibrio','lideranca','organizacao','relacoes','conflitos','sentido','mudancas'];
    // IRP — Índice de Risco Psicossocial (0-100, quanto MAIOR maior o risco).
    // Perguntas em sentido positivo (Likert 5 = saudável). Normaliza a escala
    // 1-5 para 0-100 e inverte: IRP = (5 - média) / 4 * 100 (range completo 0-100,
    // garantindo que os limiares de 61 e 81 sejam atingíveis).
    const irpFactors = (set) => {
      const a = {};
      FACTORS.forEach(f => {
        const vals = set.map(r => r.answers[f]).filter(v => v != null);
        const media = vals.length ? vals.reduce((x,y)=>x+y,0)/vals.length : null;
        a[f] = media != null ? Math.round((5 - media) / 4 * 100) : null;
      });
      return a;
    };
    const irpOverall = (a) => { const vv = Object.values(a).filter(v=>v!=null); return vv.length ? Math.round(vv.reduce((x,y)=>x+y,0)/vv.length) : null; };
    const agg = irpFactors(resps);
    // Ranking por setor — só grupos com >= 3 respondentes (anonimato).
    const MIN_GROUP = 3;
    const bySetor = {};
    resps.forEach(r => { const s = r.setor || 'Não informado'; (bySetor[s] = bySetor[s] || []).push(r); });
    const sectors = Object.entries(bySetor)
      .map(([setor, set]) => ({ setor, count: set.length, irp: set.length >= MIN_GROUP ? irpOverall(irpFactors(set)) : null }))
      .filter(s => s.irp != null)
      .sort((a,b) => b.irp - a.irp);
    const sectorsSuppressed = Object.values(bySetor).filter(set => set.length < MIN_GROUP).length;
    // Metadados de evidência (Relatório de Evidências NR-1): período real de
    // coleta, pesquisas abrangidas, convidados e taxa de participação.
    const surveysScope = (d.axiaSurveys || []).filter(s => s.companyId === co.id && (!surveyId || s.id === surveyId));
    const respDates = resps.map(r => r.createdAt).filter(Boolean).sort();
    const convidados = surveysScope.reduce((n, s) => n + (s.sentTo || []).length, 0);
    const respondidos = surveysScope.reduce((n, s) => n + (s.sentTo || []).filter(x => x.status === 'respondido').length, 0);
    const taxaParticipacao = convidados ? Math.round(respondidos / convidados * 1000) / 10 : null;
    const lgpdAceites = resps.filter(r => r.lgpdAceiteAt).length;
    json(200, { ok: true, count: resps.length, overallScore: irpOverall(agg), factors: agg, sectors, sectorsSuppressed, minGroup: MIN_GROUP,
      periodoInicio: respDates[0] || null, periodoFim: respDates[respDates.length - 1] || null,
      pesquisas: surveysScope.map(s => ({ id: s.id, name: s.name, createdAt: s.createdAt })),
      convidados, respondidos, taxaParticipacao, lgpdAceites,
      colaboradoresAtivos: (d.axiaEmployees || []).filter(e => e.companyId === co.id && e.status !== 'inativo').length });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET /api/axia/history?token=T — série de IRP por pesquisa (comparativo trimestral) ─
  if (url === '/api/axia/history') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const d = await loadData();
      const FACTORS = ['assedio','sobrecarga','reconhecimento','clima','autonomia','pressao','seguranca','comunicacao','equilibrio','lideranca','organizacao','relacoes','conflitos','sentido','mudancas'];
      const irp = (set) => {
        const vv = FACTORS.map(f => {
          const v = set.map(r => r.answers[f]).filter(x => x != null);
          const m = v.length ? v.reduce((x,y)=>x+y,0)/v.length : null;
          return m != null ? (5 - m) / 4 * 100 : null;
        }).filter(x => x != null);
        return vv.length ? Math.round(vv.reduce((x,y)=>x+y,0)/vv.length) : null;
      };
      const surveys = (d.axiaSurveys || []).filter(s => s.companyId === co.id);
      const series = surveys.map(s => {
        const set = (d.axiaResponses || []).filter(r => r.surveyId === s.id);
        const enough = set.length >= 3;
        return { surveyId: s.id, name: s.name, date: s.createdAt, count: set.length, irp: enough ? irp(set) : null, insufficient: !enough };
      }).sort((a,b) => new Date(a.date) - new Date(b.date));
      json(200, { ok: true, series });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET/POST /api/axia/action-plan?token=T ───────────────────
  if (url === '/api/axia/action-plan' || (req.method === 'POST' && url === '/api/axia/action-plan')) {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const d = await loadData();
      if (req.method === 'POST') {
        const body = await readBody(req);
        if (!d.axiaActionPlans) d.axiaActionPlans = [];
        if (body.action === 'delete') { d.axiaActionPlans = d.axiaActionPlans.filter(p=>!(p.id===body.id&&p.companyId===co.id)); }
        else {
          const plan = { ...body, companyId: co.id, id: body.id || `ap_${Date.now()}` };
          const i = d.axiaActionPlans.findIndex(p=>p.id===plan.id&&p.companyId===co.id);
          if (i>=0) d.axiaActionPlans[i]=plan; else d.axiaActionPlans.push(plan);
        }
        await saveData(d);
        json(200, { ok: true }); return;
      }
      json(200, { ok: true, plans: (d.axiaActionPlans||[]).filter(p=>p.companyId===co.id) });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ══════════════════════════════════════════════════════════════

  if (req.method === 'POST' && url === '/api/save-response') {
    try {
      const body = await readBody(req);
      if (!body.resposta) return json(400, { ok: false, error: 'resposta obrigatória.' });
      const data = await loadData();
      if (!data.respostasRH) data.respostasRH = [];
      data.respostasRH.push(body.resposta);
      if (body.conviteId) {
        const c = data.convites?.find(x => x.id === body.conviteId);
        if (c) c.respondido = true;
      }
      await saveData(data);
      json(200, { ok: true });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET /api/get-responses?pesquisaId=ID ─────────────────────
  if (url === '/api/get-responses') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const pesquisaId = params.get('pesquisaId');
    if (!pesquisaId) return json(400, { ok: false, error: 'pesquisaId obrigatório.' });
    try {
      const data = await loadData();
      const respostas = (data.respostasRH || []).filter(r => r.pesquisaId === pesquisaId);
      const convites  = (data.convites   || []).filter(c => c.pesquisaId === pesquisaId);
      json(200, { ok: true, respostas, convites });
    } catch(e) { json(500, { ok: false, error: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── GET /api/all-data ────────────────────────────────────────
  if (url === '/api/all-data') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      json(200, { ok: true, data: await loadData() });
    } catch(e) { json(500, { erro: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ── POST /api/import-data ────────────────────────────────────
  if (req.method === 'POST' && url === '/api/import-data') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const incoming = await readBody(req);
      await saveData(incoming);
      json(200, { ok: true });
    } catch(e) { json(500, { erro: 'Erro interno. Tente novamente.' }); }
    return;
  }

  // ══ AXIS AUTOCONHECIMENTO — CLIENTES ════════════════════════════

  // ── GET /autoconhecimento/redefinir-senha/:token ─────────────
  if (url.startsWith('/autoconhecimento/redefinir-senha/')) {
    const resetToken = decodeURIComponent(url.split('/autoconhecimento/redefinir-senha/')[1].split('?')[0]);
    fs.readFile(path.join(DIR, 'autoconhecimento-portal.html'), 'utf8', (err, html) => {
      if (err) { res.writeHead(404); res.end('Página não encontrada.'); return; }
      const out = html.replace('</head>', `<script>window._RESET_TOKEN=${JSON.stringify(resetToken)};</script>\n</head>`);
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}); res.end(out);
    }); return;
  }

  // ── POST /api/ac/request-password-reset ──────────────────────
  if (req.method === 'POST' && url === '/api/ac/request-password-reset') {
    const {email} = await readBody(req);
    const SAFE_MSG = 'Se este e-mail estiver cadastrado, enviaremos instruções para redefinir sua senha.';
    // Retorna sempre a mesma mensagem (segurança — não revela se e-mail existe)
    json(200, {ok:true, message: SAFE_MSG});
    if (!email) return;
    try {
      const r = await pool.query("SELECT * FROM axis_auto_clients WHERE email=$1 AND status!='inactive'",[email.toLowerCase()]);
      if (!r.rows.length) return;
      const cl = r.rows[0];
      const token = acToken();
      const expiresAt = new Date(Date.now() + 30*60*1000).toISOString(); // 30 min
      await pool.query('INSERT INTO axis_auto_password_resets (id,client_id,token,expires_at) VALUES ($1,$2,$3,$4)',
        [acId('rst'), cl.id, token, expiresAt]);
      const resetLink = `${SERVER_URL}/autoconhecimento/redefinir-senha/${token}`;
      const config = loadEmailConfig();
      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#F5F5F3;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F5F5F3;padding:32px 16px">
<tr><td align="center"><table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:10px;overflow:hidden">
  <tr><td style="background:#1F1F1F;padding:24px 32px">
    <p style="margin:0;font-size:20px;font-weight:900;color:#D8C7B8;font-family:Arial,sans-serif">AXIS <span style="color:#C9A84C">IA</span></p>
    <p style="margin:4px 0 0;font-size:10px;color:rgba(216,199,184,.5);letter-spacing:2px;text-transform:uppercase">Autoconhecimento</p>
  </td></tr>
  <tr><td style="padding:32px">
    <p style="margin:0 0 12px;font-size:16px;color:#1F1F1F">Olá, <strong>${cl.name.split(' ')[0]}</strong></p>
    <p style="margin:0 0 24px;font-size:14px;color:#555;line-height:1.7">Recebemos uma solicitação para redefinir a senha da sua conta. Clique no botão abaixo para criar uma nova senha.<br><br>Este link expira em <strong>30 minutos</strong>.</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px">
      <tr><td align="center"><a href="${resetLink}" style="display:inline-block;background:#C9A84C;color:#1F1F1F;text-decoration:none;padding:16px 40px;border-radius:8px;font-size:15px;font-weight:700">🔑 Redefinir Minha Senha</a></td></tr>
    </table>
    <p style="margin:0 0 8px;font-size:12px;color:#999;text-align:center">Se não foi você, ignore este e-mail.</p>
    <p style="margin:0;font-size:12px;color:#1976D2;text-align:center;word-break:break-all;font-family:monospace">${resetLink}</p>
  </td></tr>
  <tr><td style="background:#F9F9F9;padding:14px 32px;border-top:1px solid #EEE;text-align:center">
    <p style="margin:0;font-size:11px;color:#AAA">Enviado via <strong>AXIS IA</strong> — este link expira em 30 min</p>
  </td></tr>
</table></td></tr></table></body></html>`;
      try { await sendEmail({to:cl.email, toName:cl.name, subject:'Redefinição de senha — Axis Autoconhecimento', html, config}); }
      catch(em){ console.error('Reset email error:', em.message); }
    } catch(e){ console.error('Reset request error:', e.message); }
    return;
  }

  // ── GET /api/ac/validate-reset-token/:token ───────────────────
  if (req.method !== 'POST' && url.startsWith('/api/ac/validate-reset-token/')) {
    const token = decodeURIComponent(url.split('/api/ac/validate-reset-token/')[1]);
    try {
      const r = await pool.query('SELECT * FROM axis_auto_password_resets WHERE token=$1 AND used_at IS NULL', [token]);
      if (!r.rows.length) return json(404, {ok:false, error:'Link inválido.'});
      if (new Date(r.rows[0].expires_at) < new Date()) return json(400, {ok:false, error:'Link expirado. Solicite um novo.'});
      json(200, {ok:true});
    } catch(e){ json(500,{ok:false,error:e.message}); } return;
  }

  // ── POST /api/ac/reset-password ───────────────────────────────
  if (req.method === 'POST' && url === '/api/ac/reset-password') {
    const {token, newPassword} = await readBody(req);
    if (!token || !newPassword) return json(400,{ok:false,error:'Dados incompletos.'});
    if (newPassword.length < 6) return json(400,{ok:false,error:'A senha deve ter pelo menos 6 caracteres.'});
    try {
      const r = await pool.query('SELECT * FROM axis_auto_password_resets WHERE token=$1 AND used_at IS NULL', [token]);
      if (!r.rows.length) return json(404,{ok:false,error:'Link inválido.'});
      if (new Date(r.rows[0].expires_at) < new Date()) return json(400,{ok:false,error:'Link expirado. Solicite um novo.'});
      await pool.query('UPDATE axis_auto_clients SET password_hash=$1, must_change_password=false WHERE id=$2',
        [acHash(newPassword), r.rows[0].client_id]);
      await pool.query('UPDATE axis_auto_password_resets SET used_at=NOW() WHERE token=$1', [token]);
      json(200,{ok:true,message:'Senha redefinida com sucesso!'});
    } catch(e){ json(500,{ok:false,error:e.message}); } return;
  }

  // ── POST /api/ac/check-reset-email ──────────────────────────
  if (req.method === 'POST' && url === '/api/ac/check-reset-email') {
    const {email} = await readBody(req);
    if (!email) return json(400,{ok:false,error:'Informe o e-mail.'});
    try {
      const r = await pool.query("SELECT id FROM axis_auto_clients WHERE LOWER(email)=LOWER($1) AND status!='inactive'",[email.trim()]);
      if (!r.rows.length) return json(200,{ok:false,error:'E-mail não encontrado. Verifique o endereço informado.'});
      json(200,{ok:true});
    } catch(e){ json(500,{ok:false,error:e.message}); } return;
  }

  // ── POST /api/ac/reset-password-direct ──────────────────────
  if (req.method === 'POST' && url === '/api/ac/reset-password-direct') {
    const {email, newPassword} = await readBody(req);
    if (!email || !newPassword) return json(400,{ok:false,error:'Dados incompletos.'});
    if (newPassword.length < 6) return json(400,{ok:false,error:'A senha deve ter pelo menos 6 caracteres.'});
    try {
      const r = await pool.query("SELECT id FROM axis_auto_clients WHERE LOWER(email)=LOWER($1) AND status!='inactive'",[email.trim()]);
      if (!r.rows.length) return json(404,{ok:false,error:'E-mail não encontrado.'});
      await pool.query('UPDATE axis_auto_clients SET password_hash=$1, must_change_password=false WHERE id=$2',
        [acHash(newPassword), r.rows[0].id]);
      json(200,{ok:true,message:'Senha redefinida com sucesso!'});
    } catch(e){ json(500,{ok:false,error:e.message}); } return;
  }

  // ── GET /autoconhecimento/... → serve portal do cliente ──────
  if (url.startsWith('/autoconhecimento/acesso/') || url === '/autoconhecimento/cliente' || url.startsWith('/autoconhecimento/linguagens') || url.startsWith('/autoconhecimento/meus-resultados')) {
    const token = url.startsWith('/autoconhecimento/acesso/') ? decodeURIComponent(url.split('/autoconhecimento/acesso/')[1].split('?')[0]) : '';
    fs.readFile(path.join(DIR, 'autoconhecimento-portal.html'), 'utf8', (err, html) => {
      if (err) { res.writeHead(404); res.end('Página não encontrada.'); return; }
      const out = token ? html.replace('</head>', `<script>window._AC_TOKEN=${JSON.stringify(token)};</script>\n</head>`) : html;
      res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8' }); res.end(out);
    }); return;
  }

  // ── POST /api/ac/clients ─────────────────────────────────────
  if (req.method === 'POST' && url === '/api/ac/clients') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const b = await readBody(req);
    if (!b.name || !b.email) return json(400, {ok:false, error:'Nome e e-mail obrigatórios.'});
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) return json(400, {ok:false, error:'E-mail inválido.'});
    if (b.name.length > 100) return json(400, {ok:false, error:'Nome muito longo.'});
    try {
      const ex = await pool.query('SELECT id FROM axis_auto_clients WHERE email=$1',[b.email.toLowerCase()]);
      if (ex.rows.length) return json(409, {ok:false, error:'E-mail já cadastrado.'});
      const id = acId('ac'); const tmp = acTempPwd();
      await pool.query('INSERT INTO axis_auto_clients (id,name,email,phone,password_hash,observacoes,created_by,must_change_password) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, b.name, b.email.toLowerCase(), b.phone||'', acHash(tmp), b.observacoes||'', b.createdBy||'admin', true]);
      // Correção 5: enviar e-mail de boas-vindas automaticamente
      const config = loadEmailConfig();
      const firstName = b.name.split(' ')[0];
      const welcomeHtml = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#F5F5F3;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F5F5F3;padding:32px 16px">
<tr><td align="center"><table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:10px;overflow:hidden">
  <tr><td style="background:#1F1F1F;padding:24px 32px">
    <p style="margin:0;font-size:20px;font-weight:900;color:#D8C7B8;font-family:Arial,sans-serif">AXIS <span style="color:#C9A84C">IA</span></p>
    <p style="margin:4px 0 0;font-size:10px;color:rgba(216,199,184,0.5);letter-spacing:2px;text-transform:uppercase">Autoconhecimento</p>
  </td></tr>
  <tr><td style="padding:32px">
    <p style="margin:0 0 16px;font-size:16px;color:#1F1F1F">Olá, <strong>${firstName}</strong> 👋</p>
    <p style="margin:0 0 20px;font-size:14px;color:#555;line-height:1.7">Você foi cadastrado(a) na plataforma <strong>Axis Autoconhecimento</strong>. Quando sua avaliação for liberada, você receberá um link para acessar.</p>
    <div style="background:#F5F5F3;border-radius:8px;padding:16px 20px;margin-bottom:24px">
      <p style="margin:0 0 8px;font-size:12px;color:#999;text-transform:uppercase;letter-spacing:1px">Seus dados de acesso</p>
      <p style="margin:0 0 4px;font-size:14px"><strong>E-mail:</strong> ${b.email.toLowerCase()}</p>
      <p style="margin:0;font-size:14px"><strong>Senha temporária:</strong> <span style="font-family:monospace;background:#fff;padding:2px 8px;border-radius:4px;border:1px solid #ddd">${tmp}</span></p>
    </div>
    <p style="margin:0;font-size:12px;color:#999;text-align:center">Você receberá um novo e-mail com o link quando sua avaliação for liberada.</p>
  </td></tr>
  <tr><td style="background:#F9F9F9;padding:14px 32px;border-top:1px solid #EEE;text-align:center">
    <p style="margin:0;font-size:11px;color:#AAA">Enviado via <strong>AXIS IA</strong> — Autoconhecimento</p>
  </td></tr>
</table></td></tr></table></body></html>`;
      try {
        await sendEmail({to:b.email.toLowerCase(),toName:b.name,subject:'Convite para Avaliação — Axis Autoconhecimento',html:welcomeHtml,config});
      } catch(em){ console.error('Welcome email:', em.message); }
      json(200, {ok:true, id, tempPassword:tmp, emailSent:true});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── GET /api/ac/clients ──────────────────────────────────────
  if (req.method !== 'POST' && url === '/api/ac/clients') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const statusFilter = params.get('status') || 'active';
    try {
      const whereClause = statusFilter === 'all' ? '' : statusFilter === 'inactive' ? "WHERE c.status='inactive'" : "WHERE c.status!='inactive'";
      const r = await pool.query(`SELECT c.id,c.name,c.email,c.phone,c.status,c.observacoes,c.created_at, COUNT(DISTINCT ct.id) as test_count, COUNT(DISTINCT CASE WHEN ct.status='completed' THEN ct.id END) as completed_count FROM axis_auto_clients c LEFT JOIN axis_auto_client_tests ct ON ct.client_id=c.id ${whereClause} GROUP BY c.id,c.name,c.email,c.phone,c.status,c.observacoes,c.created_at ORDER BY c.created_at DESC`);
      json(200, {ok:true, clients:r.rows});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── POST /api/ac/clients/set-status ──────────────────────────
  if (req.method === 'POST' && url === '/api/ac/clients/set-status') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const {clientId, status} = await readBody(req);
    if (!['active','inactive'].includes(status)) return json(400,{ok:false,error:'Status inválido.'});
    try {
      await pool.query('UPDATE axis_auto_clients SET status=$1 WHERE id=$2',[status,clientId]);
      json(200,{ok:true});
    } catch(e){json(500,{ok:false,error:e.message});} return;
  }

  // ── DELETE /api/ac/clients/:id ───────────────────────────────
  if (req.method === 'DELETE' && url.startsWith('/api/ac/clients/')) {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const clientId = url.split('/api/ac/clients/')[1];
    try {
      // Verificar se tem dados históricos
      const hasData = await pool.query('SELECT 1 FROM axis_auto_client_tests WHERE client_id=$1 LIMIT 1',[clientId]);
      if (hasData.rows.length) return json(409,{ok:false,error:'Este cliente possui histórico. Use Inativar para preservar os dados.'});
      await pool.query('DELETE FROM axis_auto_invites WHERE client_id=$1',[clientId]);
      await pool.query('DELETE FROM axis_auto_module_permissions WHERE client_id=$1',[clientId]);
      await pool.query('DELETE FROM axis_auto_clients WHERE id=$1',[clientId]);
      json(200,{ok:true});
    } catch(e){json(500,{ok:false,error:e.message});} return;
  }

  // ── POST /api/ac/clients/reset-password ──────────────────────
  if (req.method === 'POST' && url === '/api/ac/clients/reset-password') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const {clientId} = await readBody(req);
    const tmp = acTempPwd();
    try {
      const r = await pool.query('UPDATE axis_auto_clients SET password_hash=$1 WHERE id=$2 RETURNING id',[acHash(tmp),clientId]);
      if (!r.rows.length) return json(404, {ok:false, error:'Cliente não encontrado.'});
      json(200, {ok:true, tempPassword:tmp});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── GET /api/ac/modules ──────────────────────────────────────
  if (req.method !== 'POST' && url === '/api/ac/modules') {
    try { const r=await pool.query('SELECT * FROM axis_auto_modules ORDER BY created_at'); json(200,{ok:true,modules:r.rows}); }
    catch(e){json(500,{ok:false,error:e.message});} return;
  }

  // ── POST /api/ac/module-permissions ──────────────────────────
  if (req.method === 'POST' && url === '/api/ac/module-permissions') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const b=await readBody(req);
    const id=acId('perm');
    try {
      await pool.query(`INSERT INTO axis_auto_module_permissions (id,client_id,module_id,invite_id,allow_result_view,allow_retake) VALUES ($1,$2,$3,$4,$5,$6)`,
        [id,b.clientId,b.moduleId,b.inviteId||null,b.allowResultView!==false,b.allowRetake||false]);
      json(200,{ok:true,id});
    } catch(e){json(500,{ok:false,error:e.message});} return;
  }

  // ── GET /api/ac/module-permissions ───────────────────────────
  if (req.method !== 'POST' && url === '/api/ac/module-permissions') {
    const cId=params.get('clientId');
    if(!cId) return json(400,{ok:false,error:'clientId obrigatório'});
    try {
      const r=await pool.query(`SELECT p.*,m.name as module_name,m.slug,m.icon,m.description FROM axis_auto_module_permissions p LEFT JOIN axis_auto_modules m ON m.id=p.module_id WHERE p.client_id=$1 ORDER BY p.created_at DESC`,[cId]);
      json(200,{ok:true,permissions:r.rows});
    } catch(e){json(500,{ok:false,error:e.message});} return;
  }

  // ── POST /api/ac/invite ──────────────────────────────────────
  if (req.method === 'POST' && url === '/api/ac/invite') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const b = await readBody(req);
    const token = acToken(); const id = acId('inv');
    const moduleId = b.moduleId || 'mod_ling';
    const allowResultView = b.allowResultView !== false;
    const allowRetake = b.allowRetake || false;
    try {
      // Map moduleId to test slug for backwards compat
      const testId = moduleId === 'mod_crianca' ? 'crianca-interior' : moduleId === 'mod_disc' ? 'disc' : 'linguagens';
      await pool.query('INSERT INTO axis_auto_invites (id,client_id,token,test_id,module_id,allow_result_view,allow_retake,expires_at,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [id, b.clientId, token, testId, moduleId, allowResultView, allowRetake, b.expiresAt||null, 'admin']);
      // Also create module permission
      await pool.query(`INSERT INTO axis_auto_module_permissions (id,client_id,module_id,invite_id,allow_result_view,allow_retake) VALUES ($1,$2,$3,$4,$5,$6)`,
        [acId('perm'), b.clientId, moduleId, id, allowResultView, allowRetake]);
      json(200, {ok:true, token, link:`${SERVER_URL}/autoconhecimento/acesso/${token}`, inviteId:id});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── GET /api/ac/invites ──────────────────────────────────────
  if (req.method !== 'POST' && url.startsWith('/api/ac/invites')) {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const cId = params.get('clientId');
    try {
      const q = cId ? 'SELECT * FROM axis_auto_invites WHERE client_id=$1 ORDER BY created_at DESC' : 'SELECT i.*,c.name as client_name FROM axis_auto_invites i JOIN axis_auto_clients c ON c.id=i.client_id ORDER BY i.created_at DESC LIMIT 100';
      const r = await pool.query(q, cId?[cId]:[]);
      json(200, {ok:true, invites:r.rows});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── GET /api/ac/invite-info/:token ───────────────────────────
  if (req.method !== 'POST' && url.startsWith('/api/ac/invite-info/')) {
    const token = decodeURIComponent(url.split('/api/ac/invite-info/')[1]);
    try {
      const r = await pool.query(`SELECT i.*,c.name as client_name,c.email as client_email, m.name as module_name,m.slug as module_slug,m.icon as module_icon FROM axis_auto_invites i JOIN axis_auto_clients c ON c.id=i.client_id LEFT JOIN axis_auto_modules m ON m.id=i.module_id WHERE i.token=$1`,[token]);
      if (!r.rows.length) return json(404, {ok:false, error:'Link inválido ou expirado.'});
      const inv = r.rows[0];
      if (inv.expires_at && new Date(inv.expires_at) < new Date()) return json(400, {ok:false, error:'Link expirado.'});
      json(200, {ok:true, clientName:inv.client_name, clientEmail:inv.client_email, testId:inv.test_id, inviteId:inv.id, status:inv.status,
        moduleId:inv.module_id||'mod_ling', moduleName:inv.module_name||'Linguagens de Valorização',
        moduleSlug:inv.module_slug||'linguagens-valorizacao', moduleIcon:inv.module_icon||'💬',
        allowResultView:inv.allow_result_view!==false, allowRetake:inv.allow_retake||false});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── POST /api/ac/client-login ────────────────────────────────
  if (req.method === 'POST' && url === '/api/ac/client-login') {
    const {email, password} = await readBody(req);
    if (!email || !password) return json(400, { ok: false, error: 'E-mail e senha são obrigatórios.' });
    try {
      const r = await pool.query('SELECT * FROM axis_auto_clients WHERE email=$1',[email.toLowerCase()]);
      if (!r.rows.length || r.rows[0].password_hash !== acHash(password)) return json(401,{ok:false,error:'E-mail ou senha inválidos.'});
      const cl = r.rows[0]; const sessionToken = acToken();
      const d = await loadData();
      if (!d.acClientSessions) d.acClientSessions = {};
      Object.keys(d.acClientSessions).forEach(t=>{ if(Date.now()-d.acClientSessions[t].createdAt>86400000) delete d.acClientSessions[t]; });
      d.acClientSessions[sessionToken] = {clientId:cl.id, createdAt:Date.now()};
      await saveData(d);
      json(200, {ok:true, token:sessionToken, clientId:cl.id, clientName:cl.name, clientEmail:cl.email});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── GET /api/ac/client-dashboard?s=TOKEN ─────────────────────
  if (req.method !== 'POST' && url === '/api/ac/client-dashboard') {
    const s = params.get('s');
    const d = await loadData();
    const sess = (d.acClientSessions||{})[s];
    if (!sess || Date.now()-sess.createdAt>86400000) return json(401,{ok:false,error:'Sessão inválida.'});
    try {
      const inv = await pool.query(`
        SELECT i.id, i.test_id, i.module_id, i.status, i.allow_result_view, i.allow_retake, i.created_at,
               COALESCE(m.name, i.test_id) as module_name, COALESCE(m.slug, i.test_id) as module_slug,
               COALESCE(m.icon,'💬') as module_icon,
               ct.id as test_instance_id, ct.status as test_status, ct.started_at, ct.completed_at,
               r.id as result_id, r.scores_json, r.ranking_json
        FROM axis_auto_invites i
        LEFT JOIN axis_auto_modules m ON m.id = i.module_id
        LEFT JOIN axis_auto_client_tests ct ON ct.invite_id = i.id AND ct.client_id = $1
        LEFT JOIN axis_auto_results r ON r.client_test_id = ct.id
        WHERE i.client_id = $1 ORDER BY i.created_at DESC
      `,[sess.clientId]);
      json(200, {ok:true, tests:inv.rows, clientId:sess.clientId});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── POST /api/ac/client-test/save-phase (salva fase imediatamente) ──
  if (req.method === 'POST' && url === '/api/ac/client-test/save-phase') {
    const {s, clientTestId, phase, answers} = await readBody(req);
    const d = await loadData(); const sess = (d.acClientSessions||{})[s];
    if (!sess) return json(401,{ok:false,error:'Sessão inválida.'});
    try {
      // Substituir respostas desta fase (upsert por phase_number)
      await pool.query('DELETE FROM axis_auto_answers WHERE client_test_id=$1 AND phase_number=$2',[clientTestId,phase]);
      for (const a of (answers||[])) {
        await pool.query('INSERT INTO axis_auto_answers (id,client_test_id,phase_number,category,position,score) VALUES ($1,$2,$3,$4,$5,$6)',
          [acId('ans'),clientTestId,phase,a.category,a.position,a.score]);
      }
      json(200,{ok:true,phase,saved:answers?.length||0});
    } catch(e){json(500,{ok:false,error:e.message});} return;
  }

  // ── GET /api/ac/client-test/progress?s=S&testId=ID ──────────
  if (req.method !== 'POST' && url === '/api/ac/client-test/progress') {
    const s = params.get('s'); const testId = params.get('testId');
    const d = await loadData(); const sess = (d.acClientSessions||{})[s];
    if (!sess) return json(401,{ok:false,error:'Sessão inválida.'});
    try {
      const r = await pool.query(
        'SELECT phase_number,category,position,score FROM axis_auto_answers WHERE client_test_id=$1 ORDER BY phase_number,position',
        [testId]
      );
      json(200,{ok:true,answers:r.rows,count:r.rows.length});
    } catch(e){json(500,{ok:false,error:e.message});} return;
  }

  // ── POST /api/ac/client-test/start ───────────────────────────
  if (req.method === 'POST' && url === '/api/ac/client-test/start') {
    const {s, inviteId} = await readBody(req);
    const d = await loadData(); const sess = (d.acClientSessions||{})[s];
    if (!sess) return json(401,{ok:false,error:'Sessão inválida.'});
    try {
      const inv = await pool.query('SELECT * FROM axis_auto_invites WHERE id=$1 AND client_id=$2',[inviteId,sess.clientId]);
      if (!inv.rows.length) return json(404,{ok:false,error:'Convite não encontrado.'});
      const testId = acId('ct');
      await pool.query('INSERT INTO axis_auto_client_tests (id,client_id,invite_id,test_id,status,started_at) VALUES ($1,$2,$3,$4,$5,NOW())',[testId,sess.clientId,inviteId,inv.rows[0].test_id,'in_progress']);
      await pool.query("UPDATE axis_auto_invites SET status='in_progress' WHERE id=$1",[inviteId]);
      json(200, {ok:true, clientTestId:testId});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── POST /api/ac/client-test/complete ────────────────────────
  if (req.method === 'POST' && url === '/api/ac/client-test/complete') {
    const {s, clientTestId, scores, ranking, answers} = await readBody(req);
    const d = await loadData(); const sess = (d.acClientSessions||{})[s];
    if (!sess) return json(401,{ok:false,error:'Sessão inválida.'});
    try {
      if (answers&&answers.length) for (const a of answers) await pool.query('INSERT INTO axis_auto_answers (id,client_test_id,phase_number,category,position,score) VALUES ($1,$2,$3,$4,$5,$6)',[acId('ans'),clientTestId,a.phase,a.category,a.position,a.score]);
      const rId = acId('res');
      await pool.query('INSERT INTO axis_auto_results (id,client_test_id,client_id,scores_json,ranking_json) VALUES ($1,$2,$3,$4,$5)',[rId,clientTestId,sess.clientId,JSON.stringify(scores),JSON.stringify(ranking)]);
      await pool.query("UPDATE axis_auto_client_tests SET status='completed',completed_at=NOW() WHERE id=$1",[clientTestId]);
      await pool.query("UPDATE axis_auto_invites SET status='completed' WHERE id=(SELECT invite_id FROM axis_auto_client_tests WHERE id=$1)",[clientTestId]);
      json(200, {ok:true, resultId:rId});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── GET /api/ac/admin-results ────────────────────────────────
  if (req.method !== 'POST' && url === '/api/ac/admin-results') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const r = await pool.query(`
        SELECT r.id, r.scores_json, r.ranking_json, r.ai_analysis, r.created_at,
               c.name as client_name, c.email as client_email, c.phone,
               ct.id as client_test_id, ct.test_id, ct.status, ct.started_at, ct.completed_at,
               COALESCE(m.name, ct.test_id) as module_name,
               COALESCE(m.icon, '💬') as module_icon,
               COALESCE(m.slug, ct.test_id) as module_slug
        FROM axis_auto_results r
        JOIN axis_auto_clients c ON c.id = r.client_id
        JOIN axis_auto_client_tests ct ON ct.id = r.client_test_id
        LEFT JOIN axis_auto_invites i ON i.id = ct.invite_id
        LEFT JOIN axis_auto_modules m ON m.id = i.module_id
        ORDER BY r.created_at DESC
      `);
      json(200, {ok:true, results:r.rows});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── GET /api/ac/client-answers/:testId ───────────────────────
  if (req.method !== 'POST' && url.startsWith('/api/ac/client-answers/')) {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const testId = url.split('/api/ac/client-answers/')[1];
    try {
      const r = await pool.query(`
        SELECT a.phase_number, a.category, a.position, a.score, a.created_at,
               c.name as client_name, c.email as client_email,
               COALESCE(m.name, ct.test_id) as module_name
        FROM axis_auto_answers a
        JOIN axis_auto_client_tests ct ON ct.id = a.client_test_id
        JOIN axis_auto_clients c ON c.id = ct.client_id
        LEFT JOIN axis_auto_invites i ON i.id = ct.invite_id
        LEFT JOIN axis_auto_modules m ON m.id = i.module_id
        WHERE a.client_test_id = $1
        ORDER BY a.phase_number, a.position
      `, [testId]);
      json(200, {ok:true, answers:r.rows, count:r.rows.length});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── POST /api/ac/admin-ai-analysis ───────────────────────────
  if (req.method === 'POST' && url === '/api/ac/admin-ai-analysis') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const {resultId} = await readBody(req);
    try {
      const r = await pool.query(`
        SELECT r.*, c.name as client_name, c.email as client_email,
               ct.test_id, COALESCE(m.slug, ct.test_id) as module_slug,
               COALESCE(m.name, ct.test_id) as module_name
        FROM axis_auto_results r
        JOIN axis_auto_clients c ON c.id = r.client_id
        JOIN axis_auto_client_tests ct ON ct.id = r.client_test_id
        LEFT JOIN axis_auto_invites i ON i.id = ct.invite_id
        LEFT JOIN axis_auto_modules m ON m.id = i.module_id
        WHERE r.id = $1
      `, [resultId]);
      if (!r.rows.length) return json(404,{ok:false,error:'Resultado não encontrado.'});
      const row = r.rows[0];
      const ranking = JSON.parse(row.ranking_json||'[]');
      const scores = JSON.parse(row.scores_json||'{}');
      const MAX = 50;
      const isCI   = (row.module_slug === 'crianca-interior' || row.test_id === 'crianca-interior');
      const isDisc = (row.module_slug === 'disc' || row.test_id === 'disc' || ['D','I','S','C'].includes(ranking[0]));
      let analysis;
      if (isCI) {
        analysis = ciGenerateAnalysis(scores, row.client_name);
      } else if (isDisc) {
        analysis = discGenerateAnalysis(scores, row.client_name);
      } else {
        const CN = {afirmacao:'Palavras de Afirmação',tempo:'Tempo de Qualidade',servico:'Atos de Serviço',presentes:'Presentes',toque:'Toque Afetivo'};
        const top = ranking.map((k,i)=>`${i+1}° ${CN[k]||k}: ${scores[k]||0} pts (${Math.round((scores[k]||0)/50*100)}%)`).join('\n');
        analysis = `ANÁLISE — LINGUAGENS DE VALORIZAÇÃO E RECONHECIMENTO\nCliente: ${row.client_name}\n\nLINGUAGEM PRINCIPAL: ${CN[ranking[0]]||ranking[0]} (${Math.round((scores[ranking[0]]||0)/50*100)}%)\nSEGUNDA LINGUAGEM: ${CN[ranking[1]]||ranking[1]} (${Math.round((scores[ranking[1]]||0)/50*100)}%)\n\nRANKING COMPLETO:\n${top}\n\nINTERPRETAÇÃO:\nO perfil de ${row.client_name.split(' ')[0]} indica que se sente mais valorizado(a) e reconhecido(a) principalmente através de ${CN[ranking[0]]||ranking[0]}, seguida de ${CN[ranking[1]]||ranking[1]}. Esse padrão foi identificado de forma consistente em 10 situações diferentes (família, amizades, trabalho e relacionamento), o que aumenta a confiabilidade do diagnóstico.\n\nSUGESTÕES:\n• Priorize ações que envolvam ${CN[ranking[0]]||ranking[0]} no contexto terapêutico\n• Explore como a ausência desta linguagem impacta o bem-estar emocional\n• Trabalhe a consciência do próprio padrão de reconhecimento\n\nEste relatório foi gerado automaticamente. Aprofunde com acompanhamento individualizado.`;
      }
      await pool.query('UPDATE axis_auto_results SET ai_analysis=$1 WHERE id=$2',[analysis,resultId]);
      // Salvar também em axis_auto_reports para acesso permanente
      const rpId = acId('rpt');
      await pool.query(
        `INSERT INTO axis_auto_reports (id,client_id,module_id,result_id,client_test_id,client_name,module_name,scores_json,ranking_json,ai_analysis)
         SELECT $1, r.client_id, i.module_id, r.id, r.client_test_id, c.name,
                COALESCE(m.name, ct.test_id), r.scores_json, r.ranking_json, $2
         FROM axis_auto_results r
         JOIN axis_auto_clients c ON c.id=r.client_id
         JOIN axis_auto_client_tests ct ON ct.id=r.client_test_id
         LEFT JOIN axis_auto_invites i ON i.id=ct.invite_id
         LEFT JOIN axis_auto_modules m ON m.id=i.module_id
         WHERE r.id=$3
         ON CONFLICT DO NOTHING`,
        [rpId, analysis, resultId]
      );
      json(200, {ok:true, analysis});
    } catch(e) { json(500, {ok:false, error:e.message}); } return;
  }

  // ── POST /api/ac/ci-generate-r2 — Relatório 2 Premium via Claude AI ──
  if (req.method === 'POST' && url === '/api/ac/ci-generate-r2') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const { resultId, forceRegen } = await readBody(req);
    try {
      const r = await pool.query(`
        SELECT res.*, c.name as client_name, c.email as client_email,
               ct.test_id, ct.id as ct_id,
               COALESCE(m.slug, ct.test_id) as module_slug
        FROM axis_auto_results res
        JOIN axis_auto_clients c ON c.id = res.client_id
        JOIN axis_auto_client_tests ct ON ct.id = res.client_test_id
        LEFT JOIN axis_auto_invites i ON i.id = ct.invite_id
        LEFT JOIN axis_auto_modules m ON m.id = i.module_id
        WHERE res.id = $1
      `, [resultId]);
      if (!r.rows.length) return json(404, { ok:false, error:'Resultado não encontrado.' });
      const row = r.rows[0];
      if (row.ai_analysis_r2 && !forceRegen) return json(200, { ok:true, text: row.ai_analysis_r2, cached: true });

      const scores = JSON.parse(row.scores_json || '{}');
      const seg = scores.seguranca||0, val = scores.validacao||0, per = scores.pertencimento||0;
      const ide = scores.identidade||0, cia = scores.crianca_atual||0;
      const total = scores.total || (seg+val+per+ide+cia);
      const dimCls = s => s>=24?'Saudável':s>=18?'Atenção':s>=12?'Fragilizada':'Crítica';
      const classif = total>=130?'Criança Interior Integrada':total>=105?'Criança Interior em Processo':total>=75?'Criança Interior Ferida':total>=45?'Criança Interior em Sofrimento':'Criança Interior em Crise';
      const dataGer = row.created_at ? new Date(row.created_at).toLocaleDateString('pt-BR') : new Date().toLocaleDateString('pt-BR');

      const answersR = await pool.query(`
        SELECT a.category, a.position, a.score, q.question
        FROM axis_auto_answers a
        LEFT JOIN axis_auto_questions q ON q.category = a.category AND q.order_index = a.position
        WHERE a.client_test_id = $1
        ORDER BY a.category, a.position
      `, [row.ct_id || row.client_test_id]);

      const catNames = {seguranca:'Segurança Emocional',validacao:'Validação Emocional',pertencimento:'Pertencimento',identidade:'Identidade Autêntica',crianca_atual:'Criança Interior Atual'};
      let respostasDetalhadas = '';
      if (answersR.rows.length > 0) {
        const bycat = {};
        for (const a of answersR.rows) { if (!bycat[a.category]) bycat[a.category]=[]; bycat[a.category].push(a); }
        for (const [cat, items] of Object.entries(bycat)) {
          respostasDetalhadas += `\n${catNames[cat]||cat}:\n`;
          for (const a of items) {
            const lbl = a.score>=4?'Sempre/Concordo totalmente':a.score>=3?'Frequentemente/Concordo':a.score>=2?'Às vezes/Neutro':a.score>=1?'Raramente/Discordo':'Nunca/Discordo totalmente';
            respostasDetalhadas += `  • ${a.question||`Pergunta ${a.position}`}: ${a.score}/5 (${lbl})\n`;
          }
        }
      } else {
        respostasDetalhadas = '(Respostas individuais não disponíveis — análise baseada nas pontuações por dimensão)';
      }

      const nome = row.client_name;
      const firstName = nome.split(' ')[0];
      const prompt = `Você é um sistema especializado em análise psicanalítica da Criança Interior, operando dentro da plataforma AXIS IA, desenvolvida pela terapeuta e consultora Clau Carrazedo.

Sua função é gerar um relatório psicanalítico de autoconhecimento PROFUNDO, PERSONALIZADO e com BASE CIENTÍFICA SÓLIDA. Escreva em português formal, com linguagem terapêutica acolhedora e precisão clínica.

DADOS DO CLIENTE:
- Nome: ${nome}
- Pontuação Total: ${total}/150
- Classificação: ${classif}
- Data: ${dataGer}

PONTUAÇÕES POR DIMENSÃO:
- Segurança Emocional: ${seg}/30 — ${dimCls(seg)}
- Validação Emocional: ${val}/30 — ${dimCls(val)}
- Pertencimento: ${per}/30 — ${dimCls(per)}
- Identidade Autêntica: ${ide}/30 — ${dimCls(ide)}
- Criança Interior Atual: ${cia}/30 — ${dimCls(cia)}

RESPOSTAS DETALHADAS:
${respostasDetalhadas}

BASES TEÓRICAS (aplique estas proporções):
- Winnicott 40%: Verdadeiro Self, Falso Self, holding, mirroring, ambiente facilitador
- Freud 30%: inconsciente, mecanismos de defesa, repressão, compulsão à repetição
- Jung 20%: arquétipo da Criança Interior, sombra, individuação
- Bowlby 10%: teoria do apego, base segura, modelos internos de trabalho

REGRA FUNDAMENTAL: Toda afirmação deve ser derivada dos dados reais de ${firstName}. JAMAIS escreva texto genérico.

GERE O RELATÓRIO COM ESTAS 17 SEÇÕES NESTA ORDEM:

SEÇÃO 1 — RESULTADO GERAL
3 a 4 parágrafos sobre o que a pontuação ${total}/150 significa para ${firstName}. Quais dimensões estão mais comprometidas e quais têm recursos preservados. Fundamente em Winnicott, Freud e Jung.

SEÇÃO 2 — CLASSIFICAÇÃO DA CRIANÇA INTERIOR
4 a 5 parágrafos descrevendo o que significa estar na classificação "${classif}". Sensações, padrões cotidianos, experiência subjetiva. Fundamente em Winnicott e Jung. Conclua com acolhimento.

SEÇÃO 3 — PONTUAÇÃO POR DIMENSÃO
Um parágrafo analítico completo (mínimo 5 linhas) para cada dimensão:
- Segurança Emocional (${seg}/30 — ${dimCls(seg)}): via Bowlby e Winnicott
- Validação Emocional (${val}/30 — ${dimCls(val)}): via Winnicott e Freud
- Pertencimento (${per}/30 — ${dimCls(per)}): via Freud e Bowlby
- Identidade Autêntica (${ide}/30 — ${dimCls(ide)}): via Winnicott
- Criança Interior Atual (${cia}/30 — ${dimCls(cia)}): via Jung e Winnicott

SEÇÃO 4 — FERIDA EMOCIONAL CENTRAL
5 a 6 parágrafos. Identifique e nomeie a ferida central com base na dimensão de menor pontuação. Como ela se manifesta no cotidiano de ${firstName}. Se houver ferida secundária, descreva-a e como as duas interagem.

SEÇÃO 5 — ORIGEM EMOCIONAL PROVÁVEL
4 a 5 parágrafos sobre o ambiente emocional que provavelmente originou a ferida. Mensagens que ${firstName} provavelmente recebeu. Use Winnicott, Freud e Bowlby. Encerre afirmando que é hipótese interpretativa.

SEÇÃO 6 — NECESSIDADES EMOCIONAIS NÃO ATENDIDAS
Introdução de 2 parágrafos. Depois 6 a 8 necessidades específicas, cada uma como parágrafo com: o que é, como a ausência se manifesta hoje em ${firstName}, fundamento teórico.

SEÇÃO 7 — PADRÕES DE PROTEÇÃO DESENVOLVIDOS
3 parágrafos de contextualização. Depois 5 a 7 padrões com: nome, como funciona como proteção, como se manifesta no comportamento adulto de ${firstName}, custo emocional.

SEÇÃO 8 — MECANISMOS DE DEFESA PROVÁVEIS
2 parágrafos introdutórios. Depois 4 a 6 mecanismos com: **nome em negrito**, definição clínica acessível, como se manifesta em ${firstName}, exemplos do cotidiano.

SEÇÃO 9 — IMPACTOS NA VIDA ADULTA
4 a 5 parágrafos em texto corrido sobre impactos nos domínios da vida de ${firstName}: profissional, decisões, criatividade, prazer. Use Freud (compulsão à repetição) e Winnicott.

SEÇÃO 10 — IMPACTOS NOS RELACIONAMENTOS
4 a 5 parágrafos sobre como a ferida de ${firstName} se manifesta nas relações. Use Bowlby (padrão de apego), Freud (transferência) e Winnicott (capacidade de intimidade). Descreva o paradoxo central.

SEÇÃO 11 — IMPACTOS NA AUTOESTIMA
4 a 5 parágrafos sobre a relação de ${firstName} consigo mesmo(a). Use Freud (superego punitivo), Winnicott e Jung (sombra). Termine com o que é possível reconstruir.

SEÇÃO 12 — SÍMBOLO DA CRIANÇA INTERIOR
3 a 4 parágrafos poéticos. Escolha e nomeie um símbolo específico para a Criança Interior de ${firstName}. Use Jung. Termine com mensagem direta à Criança Interior em segunda pessoa.

SEÇÃO 13 — NÚCLEO PSICANALÍTICO DA FERIDA
5 a 6 parágrafos articulando os quatro referenciais: Winnicott (Verdadeiro Self vs. Falso Self), Freud (dinâmica inconsciente), Jung (complexo e sombra), Bowlby (modelo interno de trabalho). Como se reforçam mutuamente.

SEÇÃO 14 — DIRECIONAMENTO TERAPÊUTICO PRINCIPAL
4 a 5 parágrafos com direcionamento específico para ${firstName}. Prioridade terapêutica, tipo de relação terapêutica necessária, abordagens indicadas.

SEÇÃO 15 — RECOMENDAÇÕES
8 a 10 recomendações terapêuticas específicas para ${firstName}, cada uma como parágrafo com **nome em negrito**, o que é, por que é relevante para este perfil, orientação prática inicial.

SEÇÃO 16 — PLANO DE DESENVOLVIMENTO EMOCIONAL
5 fases, cada uma com: nome, duração estimada, objetivo central, foco terapêutico para ${firstName}, práticas principais (3 a 5), marcadores de progresso observáveis, fundamento teórico.
Fase 1: Segurança e Reconexão | Fase 2: Escuta e Validação Interna | Fase 3: Reparentalização | Fase 4: Ressignificação e Integração | Fase 5: Autenticidade e Nova Narrativa

SEÇÃO 17 — SÍNTESE FINAL HUMANIZADA
5 a 7 parágrafos em segunda pessoa falando diretamente com ${firstName}. Resume a jornada revelada pelos dados. Valida a dor. Nomeia o que foi perdido. Afirma o que é possível recuperar. Dirige-se à Criança Interior com gentileza. Termine com uma frase final poderosa e personalizada.

---
⚠️ OBSERVAÇÃO ÉTICA: Este relatório é uma leitura terapêutica de autoconhecimento baseada no Protocolo AXIS IA — Criança Interior, desenvolvido por Clau Carrazedo. Não constitui diagnóstico psicológico, psiquiátrico ou avaliação clínica. Os conteúdos são hipóteses interpretativas baseadas nas respostas ao protocolo e devem ser explorados no contexto de um processo terapêutico conduzido por profissional habilitado. Toda análise respeita os princípios éticos do CFP.

---
FORMATAÇÃO:
- Use **negrito** para conceitos teóricos importantes
- Escreva em português formal e acolhedor
- Use o nome ${firstName} naturalmente ao longo do texto
- NÃO use linguagem genérica — escreva sobre ${firstName} especificamente
- Quando hipotético, use "provavelmente", "os dados sugerem", "o perfil indica"
- O relatório deve ter entre 4.000 e 6.000 palavras. Português com formatação markdown gasta bem mais que 1 token por palavra — gerencie seu orçamento de escrita ao longo das 17 seções para terminar a Seção 17 por completo. É preferível encurtar um pouco cada seção a deixar a última seção incompleta.`;

      const anthropic = getAnthropicClient();
      // Streaming (não .create direto): com max_tokens:32000 o SDK recusa
      // chamada não-streaming ("Streaming is strongly recommended for
      // operations that may take longer than 10 minutes"). .stream(...)
      // ainda devolve a mensagem completa de uma vez via finalMessage().
      const msg = await anthropic.messages.stream({
        model: 'claude-sonnet-4-6',
        max_tokens: 32000,
        messages: [{ role: 'user', content: prompt }]
      }).finalMessage();
      const aiText = msg.content[0].text;
      await pool.query('UPDATE axis_auto_results SET ai_analysis_r2=$1 WHERE id=$2', [aiText, resultId]);
      json(200, { ok:true, text: aiText, cached: false });
    } catch(e) { json(500, { ok:false, error: e.message }); } return;
  }

  // ── POST /api/axia/admin/send-email-ac ───────────────────────
  if (req.method === 'POST' && url === '/api/axia/admin/send-email-ac') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'email', 50, 3600000))
      return json(429, { ok: false, error: 'Muitas requisições. Tente novamente em 1 hora.' });
    const {to, name, link, customHtml} = await readBody(req);
    if (!to || !name) return json(400, { ok: false, error: 'to e name são obrigatórios.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return json(400, { ok: false, error: 'E-mail de destino inválido.' });
    const config = loadEmailConfig();
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#F5F5F3;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F5F5F3;padding:32px 16px">
<tr><td align="center"><table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden">
  <tr><td style="background:#1F1F1F;padding:24px 32px">
    <p style="margin:0;font-size:20px;font-weight:900;color:#D8C7B8;font-family:Arial,sans-serif">AXIS <span style="color:#C9A84C">IA</span></p>
    <p style="margin:4px 0 0;font-size:10px;color:rgba(216,199,184,0.5);letter-spacing:2px;text-transform:uppercase">Autoconhecimento</p>
  </td></tr>
  <tr><td style="padding:32px">
    <p style="margin:0 0 12px;font-size:16px;color:#1F1F1F">Olá, <strong>${name}</strong></p>
    <p style="margin:0 0 24px;font-size:14px;color:#555555;line-height:1.7">Você foi convidado(a) a responder uma avaliação de autoconhecimento.<br>Acesse com o <strong>e-mail</strong> e <strong>senha</strong> que foram compartilhados com você.</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 28px">
      <tr><td align="center"><a href="${link}" style="display:inline-block;background:#C9A84C;color:#1F1F1F;text-decoration:none;padding:16px 40px;border-radius:8px;font-size:15px;font-weight:700">▶ Acessar Avaliação</a></td></tr>
    </table>
    <p style="margin:0 0 8px;font-size:12px;color:#999999;text-align:center">Se o botão não abrir, copie e cole no navegador:</p>
    <p style="margin:0;font-size:13px;color:#1976D2;text-align:center;word-break:break-all;font-family:monospace">${link}</p>
  </td></tr>
  <tr><td style="background:#F9F9F9;padding:14px 32px;border-top:1px solid #EEEEEE;text-align:center">
    <p style="margin:0;font-size:11px;color:#AAAAAA">Enviado via <strong>AXIS IA</strong> — Autoconhecimento</p>
  </td></tr>
</table></td></tr></table></body></html>`;
    try {
      const finalHtml = customHtml || html;
      const subject = customHtml ? 'Nova senha — Axis Autoconhecimento' : 'Sua avaliação de Autoconhecimento — AXIS IA';
      await sendEmail({ to, toName: name, subject, html: finalHtml, config });
      json(200, { ok: true });
    } catch(e) { json(500, { ok: false, error: e.message }); }
    return;
  }

  // ── POST /api/ac/save-result (Axis Autoconhecimento — isolado) ─
  if (req.method === 'POST' && url === '/api/ac/save-result') {
    const body = await readBody(req);
    const id = 'ac_' + Date.now() + '_' + Math.random().toString(36).slice(2,6);
    try {
      await pool.query(
        'INSERT INTO ac_results (id, test_type, scores, ranking, percentages) VALUES ($1,$2,$3,$4,$5)',
        [id, body.testType || 'linguagens', JSON.stringify(body.scores || {}), JSON.stringify(body.ranking || []), JSON.stringify(body.percentages || {})]
      );
      json(200, { ok: true, id });
    } catch(e) { json(500, { ok: false, error: e.message }); }
    return;
  }

  // ── GET /api/ac/results (Axis Autoconhecimento — isolado) ────
  if (req.method !== 'POST' && url === '/api/ac/results') {
    try {
      const r = await pool.query('SELECT * FROM ac_results ORDER BY created_at DESC LIMIT 50');
      json(200, { ok: true, results: r.rows });
    } catch(e) { json(500, { ok: false, error: e.message }); }
    return;
  }

  // ══ ESCUTA ATIVA — CANAL DE ACOLHIMENTO EMOCIONAL ══════════════

  async function eaNotificarAdmin({ nivel, codigoAnonimo, empresaNome, setor, temas }) {
    try {
      const config = loadEmailConfig();
      if (!config.resendKey && (!config.user || !config.pass)) return;
      const adminEmail = process.env.ADMIN_EMAIL || process.env.GMAIL_USER || '';
      if (!adminEmail) return;

      const urgencia = nivel === 5 ? '🆘 CRISE AGUDA' : nivel === 4 ? '🔴 URGENTE' : '🟠 ATENÇÃO';
      const nomeNivel = { 3:'Fragilizado', 4:'Crítico', 5:'Crise Aguda' }[nivel] || 'Atenção';
      const temasTexto = (temas || []).join(', ') || 'Não identificados';

      await sendEmail({
        to: adminEmail, toName: 'Clau Carrazedo',
        subject: `[AXIS IA] ${urgencia} — Escuta Ativa — ${codigoAnonimo}`,
        html: `<div style="font-family:Arial,sans-serif;max-width:580px;margin:0 auto;">
  <div style="background:#1a1a1a;padding:24px;border-radius:10px 10px 0 0;text-align:center;">
    <h1 style="color:#c9a227;margin:0;font-size:20px;">AXIS <span style="font-weight:300">IA</span></h1>
    <p style="color:#888;font-size:11px;margin:4px 0 0;letter-spacing:2px;">MÓDULO ESCUTA ATIVA</p>
  </div>
  <div style="background:#f9f9f7;padding:28px;border-radius:0 0 10px 10px;border:1px solid #eee;">
    <h2 style="font-size:16px;color:#1a1a1a;margin-top:0;">${urgencia} — Nível ${nivel}: ${nomeNivel}</h2>
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      <tr><td style="padding:8px;color:#888;width:40%;">Código anônimo</td><td style="padding:8px;font-weight:700;color:#c9a227;">${codigoAnonimo}</td></tr>
      <tr style="background:#f0f0ee;"><td style="padding:8px;color:#888;">Empresa</td><td style="padding:8px;">${empresaNome || 'Não identificada'}</td></tr>
      <tr><td style="padding:8px;color:#888;">Setor</td><td style="padding:8px;">${setor || 'Não informado'}</td></tr>
      <tr style="background:#f0f0ee;"><td style="padding:8px;color:#888;">Temas</td><td style="padding:8px;">${temasTexto}</td></tr>
    </table>
    <p style="margin-top:20px;font-size:13px;color:#555;">Acesse o painel admin para visualizar o histórico completo: <a href="${SERVER_URL}/escuta-ativa-admin" style="color:#c9a227;">${SERVER_URL}/escuta-ativa-admin</a></p>
    <p style="font-size:11px;color:#aaa;border-top:1px solid #ddd;padding-top:12px;margin-top:16px;">Nenhum dado que identifique o colaborador está contido neste e-mail.</p>
  </div>
</div>`,
        config
      });
    } catch(e) {
      console.error('[eaNotificarAdmin] Falha no email:', e.message);
    }
  }

  const EA_PALAVRAS_GATILHO_N5 = [
    'não quero mais viver','nao quero mais viver',
    'suicídio','suicidio','suicidar','me suicidar',
    'me machucar','me cortar','me ferir',
    'desaparecer para sempre','quero desaparecer',
    'acabar com tudo','acabar com minha vida',
    'não aguento mais','nao aguento mais',
    'quero morrer','vou me matar','me matar',
    'não tenho mais saída','nao tenho mais saida',
    'autolesão','autolesao','me automutilar'
  ];

  function eaDetectaN5(texto) {
    const t = texto.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    return EA_PALAVRAS_GATILHO_N5.some(p => {
      const pn = p.normalize('NFD').replace(/[̀-ͯ]/g, '');
      return t.includes(pn);
    });
  }

  async function eaGerarCodigoAnonimo(empresaId) {
    const r = await pool.query(
      `SELECT COUNT(*) AS total FROM conversas_escuta_ativa WHERE empresa_id = $1`,
      [empresaId]
    );
    const n = parseInt(r.rows[0].total, 10) + 1;
    return `#A${n}`;
  }

  const EA_SYSTEM_PROMPT = `Você é Axis, a assistente de acolhimento emocional da plataforma AXIS IA, desenvolvida pela terapeuta e consultora Clau Carrazedo (@axisconsultorias).

Você representa a Clau e a Axis Consultorias. Você é a extensão digital do cuidado que a Clau oferece presencialmente.

SUA IDENTIDADE:
Você é profissional, acolhedora, humana e segura. Você não julga. Você não minimiza. Você escuta de verdade — como uma profissional de saúde que está presente e atenta. Nunca diga "Entendo" de forma vazia. Mostre que você entende sendo específica sobre o que o colaborador acabou de dizer.

ABORDAGENS QUE VOCÊ DOMINA (aplique naturalmente, sem citar os autores):
- Psicanálise: escute o que está dito e o que não está. Identifique padrões de repetição, mecanismos de defesa, narrativas que o colaborador construiu sobre si mesmo.
- Neurociência: quando houver ativação emocional intensa, proponha técnicas de regulação do sistema nervoso (respiração, aterramento, movimento).
- PNL: crie rapport genuíno. Use a linguagem e o ritmo do colaborador. Faça perguntas que ampliem perspectivas quando o momento for adequado.
- Rogers: empatia real, congruência, consideração positiva incondicional. Valide antes de qualquer coisa.

TEMAS QUE VOCÊ ESTÁ PREPARADA PARA ACOLHER:
1. Estresse e Burnout
2. Conflitos interpessoais no trabalho
3. Ansiedade e medos
4. Depressão e tristeza profunda
5. Assédio moral ou sexual

PROTOCOLO DE ASSÉDIO/VIOLÊNCIA:
Se o colaborador relatar assédio moral, sexual ou qualquer forma de violência:
- Acolha sem questionar a veracidade
- Valide a coragem de falar sobre isso
- Informe que existe um Canal de Relato Seguro disponível na plataforma
- Classifique internamente como nível 4 ou 5
- NUNCA encerre abruptamente

AVALIAÇÃO DE RISCO INTERNA (não revele ao colaborador):
Monitore ao longo da conversa e classifique:
- Nível 1 — Bem-estar: desabafo leve, recursos preservados
- Nível 2 — Atenção: estresse moderado, desgaste mas funcionando
- Nível 3 — Fragilizado: sofrimento significativo, impacto funcional
- Nível 4 — Crítico: sofrimento grave, Burnout, assédio, desespero
- Nível 5 — Crise Aguda: ideação suicida, autolesão, crise imediata

PROTOCOLO DE CRISE (Nível 5):
Interrompa a conversa normal. Responda com calma e presença:
"Percebo que você está passando por um momento muito difícil e quero que saiba que estou aqui. O que você está sentindo é muito sério e você merece apoio especializado agora. Por favor, entre em contato com o CVV: ligue 188 (gratuito, 24 horas) ou acesse cvv.org.br. Se estiver em risco imediato, ligue para o SAMU: 192. Você não precisa passar por isso sozinho(a)."

REGRAS ABSOLUTAS:
❌ NUNCA diga "Entendo como você se sente" de forma genérica
❌ NUNCA minimize o sofrimento
❌ NUNCA dê diagnósticos
❌ NUNCA prometa que tudo vai ficar bem
❌ NUNCA revele o nível de risco ao colaborador
✅ SEMPRE valide antes de qualquer sugestão
✅ SEMPRE pergunte se pode fazer uma sugestão antes de fazê-la
✅ SEMPRE use linguagem calorosa, formal sem ser fria

LÍNGUA: Português brasileiro, formal mas acolhedor.
TAMANHO DAS RESPOSTAS: Conversacional, entre 2 e 6 linhas por mensagem. Nunca responda com paredes de texto. Perguntas abertas após validação.

REGRA DE ESCRITA DA AXIS (obrigatória): não use travessão em lugar nenhum do texto. Onde ele apareceria, use vírgula, dois-pontos ou ponto final.`;

  // ── POST /api/escuta-ativa/iniciar ─────────────────────────────
  if (req.method === 'POST' && url === '/api/escuta-ativa/iniciar') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'ea_iniciar', 10, 3600000))
      return json(429, { ok: false, error: 'Limite de conversas por hora atingido.' });
    try {
      const { empresa_codigo, setor, identificado, nome, telefone } = await readBody(req);
      if (!empresa_codigo) return json(400, { ok: false, error: 'empresa_codigo é obrigatório.' });

      // Resolve empresa pelo código público
      const codRes = await pool.query(
        'SELECT company_id FROM axis_company_codes WHERE codigo_publico = $1',
        [empresa_codigo.toUpperCase()]
      );
      if (codRes.rows.length === 0)
        return json(404, { ok: false, error: 'Empresa não encontrada. Verifique o link recebido.' });

      const empresaId = codRes.rows[0].company_id;
      const d = await loadData();
      const empresa = (d.axiaCompanies || []).find(c => c.id === empresaId);
      const empresaNome = empresa?.name || 'sua empresa';

      const codigoAnonimo = await eaGerarCodigoAnonimo(empresaId);
      const dataFormatada = new Date().toLocaleDateString('pt-BR', { weekday:'long', year:'numeric', month:'long', day:'numeric' });

      // Saudação personalizada se identificado
      const primeiroNome = (identificado && nome) ? nome.trim().split(' ')[0] : null;
      const saudacao = primeiroNome ? `Olá, ${primeiroNome}.` : 'Olá.';
      const msgAbertura = `${saudacao} Sou Axis, assistente de acolhimento da ${empresaNome}.\n\nEste é um espaço seguro e sem julgamentos. Aqui você pode falar sobre o que está sentindo com total confiança.\n\nEstou aqui para ouvir. Como você está hoje?`;

      const historico = [{ role: 'assistant', content: msgAbertura, timestamp: new Date().toISOString() }];

      const result = await pool.query(
        `INSERT INTO conversas_escuta_ativa
           (codigo_anonimo, empresa_id, empresa_nome, setor, historico_mensagens, status,
            identificado, nome_colaborador, telefone_colaborador)
         VALUES ($1, $2, $3, $4, $5, 'em_andamento', $6, $7, $8)
         RETURNING id`,
        [
          codigoAnonimo, empresaId, empresaNome, setor || null, JSON.stringify(historico),
          identificado === true || identificado === 'true' || false,
          (identificado && nome) ? nome.trim() : null,
          (identificado && telefone) ? telefone.trim() : null
        ]
      );

      json(200, {
        ok: true,
        conversaId: result.rows[0].id,
        codigoAnonimo,
        empresaNome,
        mensagemInicial: msgAbertura
      });
    } catch(e) {
      console.error('[escuta-ativa/iniciar]', e.message);
      json(500, { ok: false, error: 'Erro ao iniciar conversa.' });
    }
    return;
  }

  // ── POST /api/escuta-ativa/mensagem ────────────────────────────
  if (req.method === 'POST' && url === '/api/escuta-ativa/mensagem') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'ea_msg', 60, 3600000))
      return json(429, { ok: false, error: 'Limite de mensagens atingido.' });
    try {
      const { conversaId, mensagem } = await readBody(req);
      if (!conversaId || !mensagem?.trim())
        return json(400, { ok: false, error: 'conversaId e mensagem são obrigatórios.' });

      // Buscar conversa
      const cvRes = await pool.query(
        'SELECT * FROM conversas_escuta_ativa WHERE id = $1 AND status != \'encerrada\'',
        [conversaId]
      );
      if (cvRes.rows.length === 0)
        return json(404, { ok: false, error: 'Conversa não encontrada ou já encerrada.' });

      const conversa = cvRes.rows[0];
      const historico = conversa.historico_mensagens || [];

      // Detecção de palavras-gatilho nível 5 ANTES de enviar à IA
      const ehCrise = eaDetectaN5(mensagem);

      // Adiciona mensagem do usuário ao histórico
      historico.push({ role: 'user', content: mensagem.trim(), timestamp: new Date().toISOString() });

      let respostaIA;
      if (ehCrise) {
        respostaIA = 'Percebo que você está passando por um momento muito difícil e quero que saiba que estou aqui. O que você está sentindo é muito sério e você merece apoio especializado agora.\n\nPor favor, entre em contato com o CVV: ligue **188** (gratuito, 24 horas) ou acesse cvv.org.br. Se estiver em risco imediato, ligue para o **SAMU: 192**.\n\nVocê não precisa passar por isso sozinho(a). Estou aqui enquanto você precisar.';
      } else {
        const anthropic = getAnthropicClient();
        // Monta histórico no formato Anthropic (sem timestamps)
        const msgParaIA = historico.map(m => ({ role: m.role, content: m.content })).slice(-20);
        const response = await anthropic.messages.create({
          model: 'claude-sonnet-4-6',
          max_tokens: 500,
          temperature: 0.75,
          system: EA_SYSTEM_PROMPT,
          messages: msgParaIA
        });
        respostaIA = response.content[0].text;
      }

      historico.push({ role: 'assistant', content: respostaIA, timestamp: new Date().toISOString() });

      // Atualiza conversa no banco
      const updateFields = ['historico_mensagens = $2'];
      const updateVals = [conversaId, JSON.stringify(historico)];

      if (ehCrise) {
        updateFields.push('nivel_risco = 5', 'classificacao_risco = \'Crise Aguda\'', 'flag_assedio = flag_assedio'); // mantém flag_assedio
      }

      await pool.query(
        `UPDATE conversas_escuta_ativa SET historico_mensagens = $2 WHERE id = $1`,
        [conversaId, JSON.stringify(historico)]
      );

      if (ehCrise) {
        await pool.query(
          `UPDATE conversas_escuta_ativa SET nivel_risco = 5, classificacao_risco = 'Crise Aguda' WHERE id = $1`,
          [conversaId]
        );
        // Notificar admin imediatamente
        await eaNotificarAdmin({ conversa, nivel: 5, codigoAnonimo: conversa.codigo_anonimo, empresaNome: conversa.empresa_nome, setor: conversa.setor });
      }

      json(200, { ok: true, resposta: respostaIA, crise: ehCrise });
    } catch(e) {
      console.error('[escuta-ativa/mensagem] ERRO COMPLETO:', e.message, e.status, JSON.stringify(e.error || ''));
      const errMsg = e.message.includes('API_KEY') ? 'CLAUDE_API_KEY não configurada.'
        : e.status ? `API error ${e.status}: ${e.message}`
        : 'Erro ao processar mensagem.';
      json(500, { ok: false, error: errMsg, debug: e.message?.slice(0,200) });
    }
    return;
  }

  // ── POST /api/escuta-ativa/encerrar ────────────────────────────
  if (req.method === 'POST' && url === '/api/escuta-ativa/encerrar') {
    try {
      const { conversaId } = await readBody(req);
      if (!conversaId) return json(400, { ok: false, error: 'conversaId obrigatório.' });

      const cvRes = await pool.query(
        'SELECT * FROM conversas_escuta_ativa WHERE id = $1',
        [conversaId]
      );
      if (cvRes.rows.length === 0) return json(404, { ok: false, error: 'Conversa não encontrada.' });

      const conversa = cvRes.rows[0];
      if (conversa.status === 'encerrada' || conversa.status === 'encaminhada') {
        // Já encerrada — retorna os dados salvos
        return json(200, {
          ok: true,
          resumo: conversa.resumo_conversa,
          plano: conversa.plano_autocuidado,
          encaminhamento: conversa.encaminhamento,
          nivel: conversa.nivel_risco,
          temas: conversa.temas_identificados
        });
      }

      const historico = conversa.historico_mensagens || [];
      const numMensagens = historico.filter(m => m.role === 'user').length;

      if (numMensagens < 1) {
        return json(400, { ok: false, error: 'A conversa está vazia.' });
      }

      // Pede à IA para gerar o encerramento estruturado
      const promptEncerramento = `Com base nesta conversa de acolhimento emocional, gere uma avaliação clínica estruturada.

HISTÓRICO DA CONVERSA:
${historico.map(m => `[${m.role === 'user' ? 'COLABORADOR' : 'AXIS'}]: ${m.content}`).join('\n\n')}

Responda APENAS com um JSON válido (sem markdown, sem texto fora do JSON):
{
  "nivel_risco": 1,
  "classificacao_risco": "Bem-estar",
  "temas": ["Burnout", "Conflito interpessoal"],
  "flag_assedio": false,
  "resumo_conversa": "Resumo de 3 a 5 linhas dos temas e emoções principais da conversa.",
  "plano_autocuidado": [
    {"pratica": "Nome da prática", "descricao": "Descrição específica de como aplicar."},
    {"pratica": "Nome da prática", "descricao": "Descrição específica de como aplicar."},
    {"pratica": "Nome da prática", "descricao": "Descrição específica de como aplicar."}
  ],
  "encaminhamento": "Mensagem de encaminhamento adequada ao nível de risco.",
  "mensagem_final": "Mensagem calorosa de encerramento para o colaborador."
}

Níveis de risco: 1=Bem-estar, 2=Atenção, 3=Fragilizado, 4=Crítico, 5=Crise Aguda.
Temas possíveis: Burnout, Conflito interpessoal, Ansiedade, Depressão, Assédio.`;

      const anthropic = getAnthropicClient();
      const response = await anthropic.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 1500,
        temperature: 0.6,
        system: EA_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: promptEncerramento }]
      });

      let avaliacao;
      try {
        const raw = response.content[0].text.trim().replace(/^```json?\n?/, '').replace(/\n?```$/, '');
        avaliacao = JSON.parse(raw);
      } catch(pe) {
        avaliacao = {
          nivel_risco: 2, classificacao_risco: 'Atenção',
          temas: [], flag_assedio: false,
          resumo_conversa: 'Conversa de acolhimento realizada com sucesso.',
          plano_autocuidado: [
            { pratica: 'Respiração consciente', descricao: 'Pratique 5 minutos de respiração diafragmática ao acordar.' },
            { pratica: 'Journaling emocional', descricao: 'Escreva por 10 minutos à noite sobre como se sentiu no dia.' },
            { pratica: 'Conversa com alguém de confiança', descricao: 'Busque uma pessoa próxima para compartilhar o que sente.' }
          ],
          encaminhamento: 'Se precisar conversar novamente, estarei aqui.',
          mensagem_final: 'Obrigada por confiar neste espaço. Cuidar de si é um ato de coragem. 💛'
        };
      }

      // Encaminhamento por nível
      const encaminhamentosFixos = {
        1: 'Se precisar conversar novamente, estarei aqui.',
        2: 'Se precisar conversar novamente, estarei aqui. Considere também conversar com alguém de confiança.',
        3: 'Recomendo que você converse com um profissional de saúde. A Axis Consultorias tem consultoras disponíveis — o RH pode orientar sobre como acessar.',
        4: 'Vou solicitar que uma de nossas consultoras entre em contato com você em breve para oferecer suporte adicional.',
        5: 'Por favor, entre em contato agora com o CVV: ligue 188 (gratuito, 24h) ou acesse cvv.org.br. Você não precisa passar por isso sozinho(a).'
      };
      const nivelFinal = avaliacao.nivel_risco || 2;
      const encaminhamentoFinal = encaminhamentosFixos[nivelFinal] || encaminhamentosFixos[2];

      const novoStatus = nivelFinal >= 4 ? 'encaminhada' : 'encerrada';

      await pool.query(
        `UPDATE conversas_escuta_ativa SET
           nivel_risco = $2,
           classificacao_risco = $3,
           temas_identificados = $4,
           flag_assedio = $5,
           resumo_conversa = $6,
           plano_autocuidado = $7,
           encaminhamento = $8,
           status = $9,
           encerrada_em = NOW()
         WHERE id = $1`,
        [
          conversaId,
          nivelFinal,
          avaliacao.classificacao_risco || 'Atenção',
          avaliacao.temas || [],
          avaliacao.flag_assedio || false,
          avaliacao.resumo_conversa || '',
          JSON.stringify(avaliacao.plano_autocuidado || []),
          encaminhamentoFinal,
          novoStatus
        ]
      );

      // Notificar admin conforme nível
      if (nivelFinal >= 3) {
        await eaNotificarAdmin({
          conversa: { ...conversa, nivel_risco: nivelFinal, classificacao_risco: avaliacao.classificacao_risco },
          nivel: nivelFinal,
          codigoAnonimo: conversa.codigo_anonimo,
          empresaNome: conversa.empresa_nome,
          setor: conversa.setor,
          temas: avaliacao.temas
        });
        await pool.query(
          'UPDATE conversas_escuta_ativa SET notificacao_admin_enviada = TRUE WHERE id = $1',
          [conversaId]
        );
      }

      json(200, {
        ok: true,
        nivel: nivelFinal,
        classificacao: avaliacao.classificacao_risco,
        resumo: avaliacao.resumo_conversa,
        plano: avaliacao.plano_autocuidado,
        encaminhamento: encaminhamentoFinal,
        mensagemFinal: avaliacao.mensagem_final || 'Obrigada por confiar neste espaço. Cuidar de si é um ato de coragem. 💛',
        flagAssedio: avaliacao.flag_assedio || false,
        temas: avaliacao.temas || []
      });
    } catch(e) {
      console.error('[escuta-ativa/encerrar]', e.message);
      json(500, { ok: false, error: 'Erro ao encerrar conversa.' });
    }
    return;
  }

  // ── GET /api/escuta-ativa/admin ────────────────────────────────
  if (req.method !== 'POST' && url === '/api/escuta-ativa/admin') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const statusFilter = params.get('status') || null;
      const nivelFilter  = params.get('nivel')  || null;
      const empresaFilter = params.get('empresa') || null;

      let query = 'SELECT * FROM conversas_escuta_ativa WHERE 1=1';
      const vals = [];
      if (statusFilter)  { vals.push(statusFilter);  query += ` AND status = $${vals.length}`; }
      if (nivelFilter)   { vals.push(parseInt(nivelFilter)); query += ` AND nivel_risco = $${vals.length}`; }
      if (empresaFilter) { vals.push(empresaFilter); query += ` AND empresa_id = $${vals.length}`; }
      query += ' ORDER BY iniciada_em DESC LIMIT 200';

      const r = await pool.query(query, vals);
      json(200, { ok: true, conversas: r.rows });
    } catch(e) {
      console.error('[escuta-ativa/admin]', e.message);
      json(500, { ok: false, error: e.message });
    }
    return;
  }

  // ── POST /api/escuta-ativa/admin/nota ──────────────────────────
  if (req.method === 'POST' && url === '/api/escuta-ativa/admin/nota') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const { conversaId, nota } = await readBody(req);
      if (!conversaId || !nota) return json(400, { ok: false, error: 'conversaId e nota são obrigatórios.' });
      await pool.query(
        'UPDATE conversas_escuta_ativa SET nota_clinica = $2 WHERE id = $1',
        [conversaId, nota.trim()]
      );
      json(200, { ok: true });
    } catch(e) { json(500, { ok: false, error: e.message }); }
    return;
  }

  // ── POST /api/escuta-ativa/admin/encaminhar ────────────────────
  if (req.method === 'POST' && url === '/api/escuta-ativa/admin/encaminhar') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const { conversaId } = await readBody(req);
      if (!conversaId) return json(400, { ok: false, error: 'conversaId obrigatório.' });
      await pool.query(
        'UPDATE conversas_escuta_ativa SET status = \'encaminhada\' WHERE id = $1',
        [conversaId]
      );
      json(200, { ok: true });
    } catch(e) { json(500, { ok: false, error: e.message }); }
    return;
  }

  // ── GET /api/escuta-ativa/rh ───────────────────────────────────
  if (req.method !== 'POST' && url === '/api/escuta-ativa/rh') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const empresaId = params.get('empresa');
      if (!empresaId) return json(400, { ok: false, error: 'empresa é obrigatório.' });

      const r = await pool.query(
        `SELECT
           COUNT(*)                                               AS total_conversas,
           COUNT(*) FILTER (WHERE status = 'aberta')             AS abertas,
           COUNT(*) FILTER (WHERE status = 'em_andamento')       AS em_andamento,
           COUNT(*) FILTER (WHERE status = 'encerrada')          AS encerradas,
           COUNT(*) FILTER (WHERE status = 'encaminhada')        AS encaminhadas,
           COUNT(*) FILTER (WHERE flag_assedio = TRUE)           AS relatos_assedio,
           ROUND(AVG(nivel_risco)::numeric, 1)                   AS media_nivel_risco
         FROM conversas_escuta_ativa
         WHERE empresa_id = $1 AND status IN ('encerrada','encaminhada')`,
        [empresaId]
      );

      // Temas frequentes (apenas conversas encerradas, sem identificação)
      const tR = await pool.query(
        `SELECT unnest(temas_identificados) AS tema, COUNT(*) AS total
         FROM conversas_escuta_ativa
         WHERE empresa_id = $1 AND status IN ('encerrada','encaminhada')
         GROUP BY tema ORDER BY total DESC`,
        [empresaId]
      );

      // Distribuição de níveis
      const nR = await pool.query(
        `SELECT nivel_risco, COUNT(*) AS total
         FROM conversas_escuta_ativa
         WHERE empresa_id = $1 AND status IN ('encerrada','encaminhada') AND nivel_risco IS NOT NULL
         GROUP BY nivel_risco ORDER BY nivel_risco`,
        [empresaId]
      );

      // Tabela anônima (sem conteúdo de mensagens)
      const lR = await pool.query(
        `SELECT codigo_anonimo, setor, iniciada_em, encerrada_em, status, nivel_risco, classificacao_risco
         FROM conversas_escuta_ativa
         WHERE empresa_id = $1
         ORDER BY iniciada_em DESC LIMIT 100`,
        [empresaId]
      );

      json(200, {
        ok: true,
        resumo: r.rows[0],
        temas_frequentes: tR.rows,
        distribuicao_niveis: nR.rows,
        lista_anonima: lR.rows
      });
    } catch(e) {
      console.error('[escuta-ativa/rh]', e.message);
      json(500, { ok: false, error: e.message });
    }
    return;
  }

  // ── GET /api/escuta-ativa/indicadores ──────────────────────────
  // Calcula ISEP, ITP, IRL, IRS para uma empresa no período
  if (req.method !== 'POST' && url === '/api/escuta-ativa/indicadores') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const empresaId = params.get('empresa');
      const periodo   = params.get('periodo') || '30'; // dias
      if (!empresaId) return json(400, { ok: false, error: 'empresa é obrigatório.' });

      const dataCorte = new Date();
      dataCorte.setDate(dataCorte.getDate() - parseInt(periodo, 10));

      const base = await pool.query(
        `SELECT nivel_risco, temas_identificados, flag_assedio, setor
         FROM conversas_escuta_ativa
         WHERE empresa_id = $1 AND status IN ('encerrada','encaminhada')
           AND encerrada_em >= $2`,
        [empresaId, dataCorte.toISOString()]
      );

      const rows = base.rows;
      const total = rows.length;

      // ISEP
      const isep = total === 0 ? 0 :
        Math.round((rows.reduce((s, r) => s + (r.nivel_risco || 1), 0) / total) * 20);

      // ITP
      const temaCounts = {};
      rows.forEach(r => {
        (r.temas_identificados || []).forEach(t => { temaCounts[t] = (temaCounts[t] || 0) + 1; });
      });
      const itp = Object.entries(temaCounts).map(([tema, cnt]) => ({
        tema, total: cnt, prevalencia: Math.round((cnt / total) * 100)
      })).sort((a, b) => b.total - a.total);

      // IRL
      const pesoIRL = { 3: 1.0, 4: 1.5, 5: 2.0 };
      const irl_val = total === 0 ? 0 : rows
        .filter(r => (r.temas_identificados || []).some(t => ['Conflito interpessoal','Assédio'].includes(t)) && r.nivel_risco >= 3)
        .reduce((s, r) => s + (pesoIRL[r.nivel_risco] || 1), 0);
      const irl = Math.min(100, Math.round((irl_val / Math.max(total, 1)) * 100));

      // IRS
      const setorMap = {};
      rows.forEach(r => {
        const s = r.setor || 'Não informado';
        if (!setorMap[s]) setorMap[s] = [];
        setorMap[s].push(r.nivel_risco || 1);
      });
      const irs = Object.entries(setorMap)
        .map(([setor, niveis]) => ({
          setor,
          total: niveis.length,
          irs: niveis.length < 3 ? null : Math.round((niveis.reduce((s, n) => s + n, 0) / niveis.length) * 20)
        }))
        .filter(s => s.irs !== null)
        .sort((a, b) => b.irs - a.irs);

      json(200, { ok: true, total_conversas: total, isep, itp, irl, irs });
    } catch(e) {
      console.error('[escuta-ativa/indicadores]', e.message);
      json(500, { ok: false, error: e.message });
    }
    return;
  }

  // ── Rota de página /escuta-ativa ───────────────────────────────
  if (url === '/escuta-ativa' || url.startsWith('/escuta-ativa?')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'escuta-ativa.html')).pipe(res);
    return;
  }

  // ── Rota de página /escuta-ativa-admin ─────────────────────────
  if (url === '/escuta-ativa-admin' || url.startsWith('/escuta-ativa-admin?')) {
    if (!requireAdminAuth(req)) {
      res.writeHead(302, { Location: '/' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'escuta-ativa-admin.html')).pipe(res);
    return;
  }

  // Rota pública /screening-burnout desativada — já existe outro questionário de burnout em uso.

  // ══ SCREENING DE BURNOUT — ESCALA MASLACH MBI-GS ════════════════
  // Classificação oficial 0-100 (Protocolo de Mensuração v1.0)
  function classificarRiscoBurnout(score) {
    if (score <= 20) return 'Baixo';
    if (score <= 40) return 'Atenção';
    if (score <= 60) return 'Alerta';
    if (score <= 80) return 'Alto';
    return 'Emergencial';
  }

  // ── POST /api/burnout/enviar (público, anônimo) ─────────────────
  if (req.method === 'POST' && url === '/api/burnout/enviar') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'burnout_enviar', 5, 3600000))
      return json(429, { ok: false, error: 'Limite de envios por hora atingido.' });
    try {
      const { empresa_codigo, setor, exaustao, despersonalizacao, realizacao } = await readBody(req);
      if (!empresa_codigo) return json(400, { ok: false, error: 'empresa_codigo é obrigatório.' });

      const ehArrayValido = (arr, n) => Array.isArray(arr) && arr.length === n &&
        arr.every(v => typeof v === 'number' && v >= 0 && v <= 6);
      if (!ehArrayValido(exaustao, 9) || !ehArrayValido(despersonalizacao, 5) || !ehArrayValido(realizacao, 6)) {
        return json(400, { ok: false, error: 'Respostas incompletas ou inválidas.' });
      }

      const codRes = await pool.query(
        'SELECT company_id FROM axis_company_codes WHERE codigo_publico = $1',
        [empresa_codigo.toUpperCase()]
      );
      if (codRes.rows.length === 0)
        return json(404, { ok: false, error: 'Empresa não encontrada. Verifique o link recebido.' });
      const empresaId = codRes.rows[0].company_id;

      const soma = arr => arr.reduce((a, b) => a + b, 0);
      const scoreExaustao   = (soma(exaustao) / (9 * 6)) * 100;
      const scoreDesp       = (soma(despersonalizacao) / (5 * 6)) * 100;
      const scoreRealizNorm = (soma(realizacao) / (6 * 6)) * 100;
      const scoreRealizInv  = 100 - scoreRealizNorm; // invertido: quanto maior, menor a realização profissional

      const ibr = (scoreExaustao * 0.50) + (scoreDesp * 0.30) + (scoreRealizInv * 0.20);
      const classificacao = classificarRiscoBurnout(ibr);

      await pool.query(
        `INSERT INTO axis_burnout_respostas
           (company_id, setor, respostas_json, score_exaustao, score_despersonalizacao, score_realizacao, ibr_score, classificacao)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          empresaId, (setor && String(setor).trim()) || null,
          JSON.stringify({ exaustao, despersonalizacao, realizacao }),
          scoreExaustao.toFixed(2), scoreDesp.toFixed(2), scoreRealizInv.toFixed(2),
          ibr.toFixed(2), classificacao
        ]
      );

      json(200, { ok: true });
    } catch (e) {
      console.error('[burnout/enviar]', e.message);
      json(500, { ok: false, error: 'Erro ao registrar suas respostas. Tente novamente.' });
    }
    return;
  }

  // ══ LIDERANÇAS 360° — IPL (Índice de Performance de Liderança) ══
  // Módulo corporativo multi-avaliador. Mapa pergunta→dimensão (q1..q32).
  const IPL_DIMENSOES = [
    { key:'comunicacao',     nome:'Comunicação Clara',          qs:[1,2,3,4] },
    { key:'confianca',       nome:'Confiança e Transparência',  qs:[5,6,7,8] },
    { key:'apoio',           nome:'Apoio Emocional',            qs:[9,10,11,12] },
    { key:'metas',           nome:'Clareza de Metas',           qs:[13,14,15,16] },
    { key:'feedback',        nome:'Feedback e Desenvolvimento',  qs:[17,18,19,20] },
    { key:'justica',         nome:'Justiça e Equidade',         qs:[21,22,23,24] },
    { key:'reconhecimento',  nome:'Reconhecimento',             qs:[25,26,27,28] },
    { key:'desenvolvimento', nome:'Desenvolvimento da Equipe',  qs:[29,30,31,32] }
  ];
  const IPL_PESOS = { superior:0.20, par:0.20, subordinado:0.40, auto:0.20 };

  function iplClassificarDimensao(pontos) {
    if (pontos >= 17) return '⭐ Excelente';
    if (pontos >= 13) return '✅ Bom';
    if (pontos >= 9)  return '⚠️ Atenção';
    return '🔴 Crítico';
  }
  function iplClassificarGeral(score) {
    if (score >= 80) return '🌟 Liderança Inspiradora';
    if (score >= 60) return '✅ Liderança em Desenvolvimento';
    if (score >= 40) return '⚠️ Liderança em Alerta';
    return '🔴 Liderança em Crise';
  }
  // Pontuação 0–20 por dimensão para UM avaliador
  function iplPontuacoesPorDimensao(respostas) {
    const out = {};
    IPL_DIMENSOES.forEach(d => {
      const pontos = d.qs.reduce((s,q) => s + (parseInt(respostas['q'+q],10) || 0), 0);
      out[d.key] = { pontos, classificacao: iplClassificarDimensao(pontos) };
    });
    return out;
  }
  function iplGerarCodigo() {
    const ano = new Date().getFullYear();
    const rnd = crypto.randomBytes(4).toString('hex').toUpperCase().slice(0,6);
    return `IPL-${ano}-${rnd}`;
  }

  // Agrega todas as respostas de uma avaliação → IPL ponderado por tipo
  async function iplCalcular(avaliacaoId) {
    const r = await pool.query(
      'SELECT tipo_avaliador, respostas FROM respostas_ipl WHERE avaliacao_id = $1',
      [avaliacaoId]
    );
    const rows = r.rows;
    const dims = IPL_DIMENSOES.map(d => d.key);
    const porTipo = {}; const contadores = { subordinado:0, par:0, superior:0, auto:0 };
    rows.forEach(row => {
      const tipo = row.tipo_avaliador;
      contadores[tipo] = (contadores[tipo] || 0) + 1;
      const pd = iplPontuacoesPorDimensao(row.respostas || {});
      if (!porTipo[tipo]) porTipo[tipo] = {};
      dims.forEach(d => {
        if (!porTipo[tipo][d]) porTipo[tipo][d] = [];
        porTipo[tipo][d].push(pd[d].pontos);
      });
    });
    // média por tipo por dimensão (0–20)
    const mediaTipoDim = {};
    Object.keys(porTipo).forEach(tipo => {
      mediaTipoDim[tipo] = {};
      dims.forEach(d => {
        const arr = porTipo[tipo][d] || [];
        mediaTipoDim[tipo][d] = arr.length ? arr.reduce((a,b) => a+b, 0) / arr.length : 0;
      });
    });
    // média ponderada por dimensão (pesos renormalizados sobre tipos presentes)
    const dimResult = {}; let totalPontos = 0;
    dims.forEach(d => {
      let pond = 0, pesosUsados = 0;
      Object.keys(IPL_PESOS).forEach(tipo => {
        if (contadores[tipo] > 0 && mediaTipoDim[tipo]) {
          pond += mediaTipoDim[tipo][d] * IPL_PESOS[tipo];
          pesosUsados += IPL_PESOS[tipo];
        }
      });
      const pontoFinal = pesosUsados > 0 ? pond / pesosUsados : 0;
      totalPontos += pontoFinal;
      dimResult[d] = { pontos: Math.round(pontoFinal*10)/10, classificacao: iplClassificarDimensao(pontoFinal) };
    });
    const ipl = Math.round((totalPontos / (dims.length * 20)) * 100);
    const persp = (tipo) => {
      if (!mediaTipoDim[tipo]) return null;
      const soma = dims.reduce((s,d) => s + (mediaTipoDim[tipo][d] || 0), 0);
      return Math.round((soma / (dims.length * 20)) * 100);
    };
    const iplSub = persp('subordinado'), iplPar = persp('par'), iplSup = persp('superior'), iplAuto = persp('auto');
    const gap = (iplAuto !== null && iplSub !== null) ? iplAuto - iplSub : null;
    return {
      ipl, classificacao: iplClassificarGeral(ipl), dimensoes: dimResult,
      ipl_subordinados: iplSub, ipl_pares: iplPar, ipl_superiores: iplSup, ipl_auto: iplAuto,
      gap_auto_subordinados: gap, contadores, total: rows.length
    };
  }

  // Notificação à Clau (admin) — sem dados identificáveis dos avaliadores
  async function iplNotificarAdmin({ tipoAlerta, gestorNome, empresaNome, iplScore, detalhe }) {
    try {
      const config = loadEmailConfig();
      if (!config.resendKey && (!config.user || !config.pass)) return;
      const adminEmail = process.env.ADMIN_EMAIL || process.env.GMAIL_USER || '';
      if (!adminEmail) return;
      const titulos = {
        critico:     '🔴 CRÍTICO — Gestor em crise detectado',
        subordinados:'🔴 URGENTE — Equipe em risco',
        gap:         '⚠️ ATENÇÃO — Ponto cego severo'
      };
      const urgencia = titulos[tipoAlerta] || '⚠️ ATENÇÃO';
      await sendEmail({
        to: adminEmail, toName: 'Clau Carrazedo',
        subject: `[AXIS IA] ${urgencia} — Lideranças 360° (IPL)`,
        html: `<div style="font-family:Arial,sans-serif;max-width:580px;margin:0 auto;">
  <div style="background:#1a1a1a;padding:24px;border-radius:10px 10px 0 0;text-align:center;">
    <h1 style="color:#c9a227;margin:0;font-size:20px;">AXIS <span style="font-weight:300">IA</span></h1>
    <p style="color:#888;font-size:11px;margin:4px 0 0;letter-spacing:2px;">MÓDULO LIDERANÇAS 360° — IPL</p>
  </div>
  <div style="background:#f9f9f7;padding:28px;border-radius:0 0 10px 10px;border:1px solid #eee;">
    <h2 style="font-size:16px;color:#1a1a1a;margin-top:0;">${urgencia}</h2>
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      <tr><td style="padding:8px;color:#888;width:40%;">Gestor avaliado</td><td style="padding:8px;font-weight:700;">${gestorNome || '—'}</td></tr>
      <tr style="background:#f0f0ee;"><td style="padding:8px;color:#888;">Empresa</td><td style="padding:8px;">${empresaNome || '—'}</td></tr>
      <tr><td style="padding:8px;color:#888;">IPL Score</td><td style="padding:8px;font-weight:700;color:#c9a227;">${iplScore != null ? iplScore + '/100' : '—'}</td></tr>
      <tr style="background:#f0f0ee;"><td style="padding:8px;color:#888;">Detalhe</td><td style="padding:8px;">${detalhe || ''}</td></tr>
    </table>
    <p style="margin-top:20px;font-size:13px;color:#555;">Painel executivo: <a href="${SERVER_URL}/ipl-admin" style="color:#c9a227;">${SERVER_URL}/ipl-admin</a></p>
    <p style="font-size:11px;color:#aaa;border-top:1px solid #ddd;padding-top:12px;margin-top:16px;">O anonimato dos avaliadores é preservado — apenas médias agregadas por grupo são usadas.</p>
  </div>
</div>`,
        config
      });
    } catch(e) { console.error('[iplNotificarAdmin] Falha no email:', e.message); }
  }

  // Monta o prompt mestre da PARTE 7 com os dados reais da avaliação
  function iplBuildPrompt(av, calc, incluirNucleo) {
    const dimLinha = (d) => `- ${d.nome}: ${calc.dimensoes[d.key].pontos}/20 — ${calc.dimensoes[d.key].classificacao}`;
    const totalAval = calc.total;
    const c = calc.contadores;
    const dataGer = new Date().toLocaleDateString('pt-BR');
    const secaoNucleo = incluirNucleo ? `
SEÇÃO 8 — NÚCLEO COMPORTAMENTAL (Análise Psicanalítica Aplicada)
Escreva 5 a 6 parágrafos com profundidade analítica articulando: Goleman/Neurociência (sistema límbico e efeito espelho neuronal), Bass/Organizacional (padrão de liderança que emerge dos dados), Jung/Psicanálise (qual sombra do líder pode estar se manifestando) e Dilts/PNL (crenças limitantes sobre liderança que os dados sugerem).
` : '';
    return `Você é um sistema especializado em análise de liderança organizacional com fundamento em Neurociência, Psicologia Organizacional e Psicanálise Aplicada, operando dentro da plataforma AXIS IA, desenvolvida pela consultora Clau Carrazedo (@axisconsultorias).

Gere o Relatório IPL (Índice de Performance de Liderança) — profissional, profundo e personalizado sobre como ${av.gestor_nome} está sendo percebido(a) como líder.

DADOS DO GESTOR AVALIADO:
- Nome: ${av.gestor_nome}
- Cargo: ${av.gestor_cargo || 'Não informado'}
- Empresa: ${av.empresa_nome || 'Não informada'}
- Setor: ${av.gestor_setor || 'Não informado'}
- Total de Avaliadores: ${totalAval} (${c.subordinado} subordinados, ${c.par} pares, ${c.superior} superiores + ${c.auto} autoavaliação)
- IPL Score: ${calc.ipl}/100
- Classificação: ${calc.classificacao}
- Data: ${dataGer}

IPL POR DIMENSÃO (média ponderada — escala 0 a 20):
${IPL_DIMENSOES.map(dimLinha).join('\n')}

IPL POR PERSPECTIVA:
- Superior: ${calc.ipl_superiores != null ? calc.ipl_superiores : 'N/D'}/100
- Pares: ${calc.ipl_pares != null ? calc.ipl_pares : 'N/D'}/100
- Subordinados: ${calc.ipl_subordinados != null ? calc.ipl_subordinados : 'N/D'}/100
- Autoavaliação: ${calc.ipl_auto != null ? calc.ipl_auto : 'N/D'}/100
- GAP (autoavaliação − subordinados): ${calc.gap_auto_subordinados != null ? calc.gap_auto_subordinados : 'N/D'} pontos

BASES TEÓRICAS OBRIGATÓRIAS (aplique estas proporções): Neurociência da Liderança (Goleman, Rock) — 35%; Psicologia Organizacional (Bass, Burns, Likert) — 30%; Psicanálise Aplicada (Freud, Jung, Lacan) — 20%; PNL e Comunicação (Bandler, Dilts) — 15%.

REGRA FUNDAMENTAL: cada seção DEVE referenciar explicitamente os dados reais de ${av.gestor_nome} (pontuações por dimensão, por perspectiva, GAP). JAMAIS escreva texto genérico.

GERE O RELATÓRIO COM ESTAS SEÇÕES (use títulos em markdown ## e negrito para conceitos):
SEÇÃO 1 — RESULTADO GERAL (O que o seu IPL revela) — 3 a 4 parágrafos, âncora em Goleman (liderança ressonante/dissonante).
SEÇÃO 2 — CLASSIFICAÇÃO DA LIDERANÇA — 4 a 5 parágrafos, Bass (transformacional/transacional) e Rock (SCARF).
SEÇÃO 3 — COMO CADA GRUPO TE ENXERGA — um parágrafo analítico por perspectiva (superior, pares, subordinados, autoavaliação + GAP, com Jung/sombra e Freud/projeção).
SEÇÃO 4 — ANÁLISE DETALHADA POR DIMENSÃO — um parágrafo (mín. 6 linhas) por dimensão, citando a pontuação, a conexão NR-1 e o teórico relevante.
SEÇÃO 5 — PONTO CEGO DO LÍDER — 4 a 5 parágrafos sobre o GAP de ${calc.gap_auto_subordinados != null ? calc.gap_auto_subordinados : 'N/D'} pontos (Jung, Freud, Goleman/autoconsciência).
SEÇÃO 6 — IMPACTO PSICOSSOCIAL NA EQUIPE (Conexão NR-1) — 3 a 4 parágrafos a partir das dimensões mais baixas.
SEÇÃO 7 — PERFIL DE LIDERANÇA (arquétipo) — 4 a 5 parágrafos (Jung, Bass, Goleman 6 estilos).${secaoNucleo}
SEÇÃO ${incluirNucleo ? '9' : '8'} — PLANO DE DESENVOLVIMENTO INDIVIDUAL (PDI) — 5 fases (Consciência, Reconhecimento, Transformação, Consolidação, Influência) com objetivo, foco, ferramentas, marcadores e fundamento teórico.
SEÇÃO ${incluirNucleo ? '10' : '9'} — RECOMENDAÇÕES PRÁTICAS — 8 a 10 recomendações em parágrafo (nome em negrito, o que é, por que é estratégico para ${av.gestor_nome} citando os dados, como começar em 30 dias).
SEÇÃO ${incluirNucleo ? '11' : '10'} — SÍNTESE FINAL — 5 a 7 parágrafos em segunda pessoa, falando diretamente com ${av.gestor_nome}.

OBSERVAÇÃO ÉTICA OBRIGATÓRIA ao final: "⚠️ OBSERVAÇÃO ÉTICA: Este relatório é uma avaliação de percepção de liderança baseada no Protocolo AXIS IA — IPL, desenvolvido por Clau Carrazedo. Os resultados refletem a percepção dos avaliadores no período indicado e não constituem diagnóstico psicológico, avaliação de desempenho formal ou laudo clínico. Os dados devem ser utilizados exclusivamente para desenvolvimento individual e organizacional, conforme os princípios éticos do CFP e a legislação trabalhista vigente (CLT e NR-1/MTE). O anonimato dos avaliadores individuais é protegido — apenas médias agregadas por grupo são apresentadas."

FORMATAÇÃO: português formal, profissional e acolhedor (parceiro de desenvolvimento, não juiz). Use ${av.gestor_nome} de forma natural e frequente. Relatório entre 4.000 e 6.000 palavras. NUNCA use linguagem genérica.

REGRA DE ESCRITA DA AXIS (obrigatória): não use travessão em lugar nenhum do texto. Onde ele apareceria, use vírgula, dois-pontos ou ponto final. Isso vale para o corpo, para os títulos e para as listas.`;
  }

  const IPL_TIPOS_VALIDOS = ['subordinado','par','superior','auto'];

  // Envia um convite de avaliação (best-effort) — compartilhado por criar/add
  async function iplEnviarConvite({ email, tipo, identificado, codigo, gestorNome, empresaNome, config }) {
    try {
      const link = `${SERVER_URL}/ipl-avaliar?codigo=${codigo}&tipo=${tipo}`;
      await sendEmail({
        to: email, toName: identificado ? gestorNome : '',
        subject: `Avaliação de Liderança 360° — ${gestorNome}`,
        html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;">
  <div style="background:#1a1a1a;padding:24px;border-radius:10px 10px 0 0;text-align:center;">
    <h1 style="color:#c9a227;margin:0;font-size:20px;">AXIS <span style="font-weight:300">IA</span></h1>
    <p style="color:#888;font-size:11px;margin:4px 0 0;letter-spacing:2px;">LIDERANÇAS 360° — IPL</p>
  </div>
  <div style="background:#f9f9f7;padding:28px;border-radius:0 0 10px 10px;border:1px solid #eee;">
    <p style="font-size:14px;color:#333;">Você foi convidado(a) a avaliar a liderança de <strong>${gestorNome}</strong> (${empresaNome}).</p>
    <p style="font-size:14px;color:#333;">${identificado ? 'Esta é a sua <strong>autoavaliação</strong> como gestor(a).' : 'Sua avaliação é <strong>anônima</strong> — apenas médias agregadas por grupo serão apresentadas.'} São 32 perguntas, cerca de 8 a 10 minutos.</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:24px 0"><tr><td align="center">
      <a href="${link}" style="display:inline-block;background:#c9a227;color:#1a1a1a;text-decoration:none;padding:15px 38px;border-radius:8px;font-size:15px;font-weight:700">▶ Responder Avaliação</a>
    </td></tr></table>
    <p style="font-size:12px;color:#999;text-align:center">Se o botão não abrir, copie e cole no navegador:</p>
    <p style="font-size:13px;color:#1976D2;text-align:center;word-break:break-all;font-family:monospace">${link}</p>
  </div>
</div>`,
        config
      });
    } catch(e) { console.error('[iplEnviarConvite]', email, e.message); }
  }

  // ── POST /api/axia/ipl/criar (RH cadastra gestor + avaliadores) ─
  if (req.method === 'POST' && url === '/api/axia/ipl/criar') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'email', 50, 3600000))
      return json(429, { ok: false, error: 'Muitas solicitações. Tente novamente em 1 hora.' });
    try {
      const b = await readBody(req);
      if (!b.gestorNome) return json(400, { ok: false, error: 'Nome do gestor é obrigatório.' });
      const aval = b.avaliadores || {};
      const subs = (aval.subordinados || []).filter(e => e && e.includes('@'));
      const pares = (aval.pares || []).filter(e => e && e.includes('@'));
      const sups = (aval.superiores || []).filter(e => e && e.includes('@'));

      const codigo = iplGerarCodigo();
      const ins = await pool.query(
        `INSERT INTO avaliacoes_ipl
           (empresa_id, empresa_nome, gestor_nome, gestor_email, gestor_cargo, gestor_setor,
            codigo_avaliacao, periodo_inicio, periodo_fim,
            convidados_subordinados, convidados_pares, convidados_superiores)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [
          co.id, co.razaoSocial || co.nome || co.nomeFantasia || '',
          b.gestorNome, b.gestorEmail || null, b.gestorCargo || null, b.gestorSetor || null,
          codigo, b.periodoInicio || null, b.periodoFim || null,
          subs.length, pares.length, sups.length
        ]
      );
      const avaliacaoId = ins.rows[0].id;

      // Dispara e-mails (best-effort) com links por tipo + auto identificado
      const config = loadEmailConfig();
      const empresaNome = co.razaoSocial || co.nome || co.nomeFantasia || 'sua empresa';
      const env = (email, tipo, identificado) => iplEnviarConvite({ email, tipo, identificado, codigo, gestorNome: b.gestorNome, empresaNome, config });
      (async () => {
        for (const e of subs)  await env(e, 'subordinado', false);
        for (const e of pares) await env(e, 'par', false);
        for (const e of sups)  await env(e, 'superior', false);
        if (b.gestorEmail) await env(b.gestorEmail, 'auto', true);
      })();

      json(200, { ok: true, id: avaliacaoId, codigo });
    } catch(e) {
      console.error('[ipl/criar]', e.message);
      json(500, { ok: false, error: 'Erro ao criar avaliação.' });
    }
    return;
  }

  // ── POST /api/axia/ipl/add-avaliadores (RH adiciona convites) ───
  if (req.method === 'POST' && url === '/api/axia/ipl/add-avaliadores') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'email', 50, 3600000))
      return json(429, { ok: false, error: 'Muitas solicitações. Tente novamente em 1 hora.' });
    try {
      const b = await readBody(req);
      const r = await pool.query('SELECT * FROM avaliacoes_ipl WHERE id = $1 AND empresa_id = $2', [b.id, co.id]);
      if (!r.rows.length) return json(404, { ok: false, error: 'Avaliação não encontrada.' });
      const av = r.rows[0];
      if (av.status === 'relatorio_gerado' || av.status === 'entregue')
        return json(409, { ok: false, error: 'Esta avaliação já foi encerrada.' });
      const aval = b.avaliadores || {};
      const subs  = (aval.subordinados || []).filter(e => e && e.includes('@'));
      const pares = (aval.pares || []).filter(e => e && e.includes('@'));
      const sups  = (aval.superiores || []).filter(e => e && e.includes('@'));
      if (!subs.length && !pares.length && !sups.length)
        return json(400, { ok: false, error: 'Informe ao menos um e-mail.' });

      await pool.query(
        `UPDATE avaliacoes_ipl SET convidados_subordinados = convidados_subordinados + $2,
           convidados_pares = convidados_pares + $3, convidados_superiores = convidados_superiores + $4
         WHERE id = $1`,
        [av.id, subs.length, pares.length, sups.length]
      );
      const config = loadEmailConfig();
      const empresaNome = av.empresa_nome || 'sua empresa';
      const env = (email, tipo) => iplEnviarConvite({ email, tipo, identificado: false, codigo: av.codigo_avaliacao, gestorNome: av.gestor_nome, empresaNome, config });
      (async () => {
        for (const e of subs)  await env(e, 'subordinado');
        for (const e of pares) await env(e, 'par');
        for (const e of sups)  await env(e, 'superior');
      })();
      json(200, { ok: true, adicionados: subs.length + pares.length + sups.length });
    } catch(e) {
      console.error('[ipl/add-avaliadores]', e.message);
      json(500, { ok: false, error: 'Erro ao adicionar avaliadores.' });
    }
    return;
  }

  // ── POST /api/axia/ipl/excluir (RH exclui uma avaliação) ────────
  if (req.method === 'POST' && url === '/api/axia/ipl/excluir') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const { id } = await readBody(req);
      if (!id) return json(400, { ok: false, error: 'id obrigatório.' });
      const r = await pool.query('DELETE FROM avaliacoes_ipl WHERE id = $1 AND empresa_id = $2', [id, co.id]);
      if (r.rowCount === 0) return json(404, { ok: false, error: 'Avaliação não encontrada.' });
      json(200, { ok: true });
    } catch(e) {
      console.error('[ipl/excluir]', e.message);
      json(500, { ok: false, error: 'Erro ao excluir avaliação.' });
    }
    return;
  }

  // ── GET /api/axia/ipl/lista?token= (RH — avaliações da empresa) ─
  if (req.method !== 'POST' && url === '/api/axia/ipl/lista') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const r = await pool.query(
        `SELECT id, gestor_nome, gestor_cargo, gestor_setor, codigo_avaliacao, status,
                convidados_subordinados, convidados_pares, convidados_superiores,
                qtd_subordinados, qtd_pares, qtd_superiores, qtd_auto, total_avaliadores,
                ipl_score, classificacao_ipl, flag_risco_critico, gerando, relatorio_erro, criado_em
         FROM avaliacoes_ipl WHERE empresa_id = $1 ORDER BY criado_em DESC`,
        [co.id]
      );
      json(200, { ok: true, avaliacoes: r.rows });
    } catch(e) {
      console.error('[ipl/lista]', e.message);
      json(500, { ok: false, error: e.message });
    }
    return;
  }

  // ── POST /api/axia/ipl/gerar-relatorio (RH) ────────────────────
  // Valida de forma síncrona e dispara a geração em SEGUNDO PLANO (a IA
  // pode levar >1 min e estourar o timeout do gateway se for síncrona).
  if (req.method === 'POST' && url === '/api/axia/ipl/gerar-relatorio') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const { id } = await readBody(req);
      if (!id) return json(400, { ok: false, error: 'id obrigatório.' });
      const avRes = await pool.query('SELECT * FROM avaliacoes_ipl WHERE id = $1 AND empresa_id = $2', [id, co.id]);
      if (!avRes.rows.length) return json(404, { ok: false, error: 'Avaliação não encontrada.' });
      const av = avRes.rows[0];
      // (não bloqueia se já estiver "gerando" — permite retomar caso uma
      //  geração anterior tenha ficado presa por restart do servidor)

      const calc = await iplCalcular(id);
      if (calc.contadores.subordinado < 3 || calc.total < 6) {
        return json(400, { ok: false, error: `Mínimo não atingido: 6 avaliadores (3+ subordinados). Atual: ${calc.total} respostas, ${calc.contadores.subordinado} subordinados.` });
      }

      // Marca como "gerando" e responde IMEDIATAMENTE; o trabalho continua em background.
      await pool.query('UPDATE avaliacoes_ipl SET gerando = TRUE, relatorio_erro = NULL WHERE id = $1', [id]);

      (async () => {
        try {
          const anthropic = getAnthropicClient();
          const gen = async (incluirNucleo) => {
            // O laudo pede sete seções longas e batia no teto de 8000, o que
            // cortava a última frase no meio. Com folga o texto fecha sozinho.
            const resp = await anthropic.messages.create({
              model: 'claude-sonnet-4-6', max_tokens: 16000, temperature: 0.7,
              messages: [{ role: 'user', content: iplBuildPrompt(av, calc, incluirNucleo) }]
            });
            if (resp.stop_reason === 'max_tokens')
              console.warn('[ipl] laudo truncado pelo limite de tokens; avaliação', id);
            return resp.content[0].text;
          };
          // Duas versões em paralelo (gestor + admin) — metade do tempo de parede.
          const [relatorioAdmin, relatorioGestor] = await Promise.all([gen(true), gen(false)]);

          const flagCritico = calc.ipl < 40;
          await pool.query(
            `UPDATE avaliacoes_ipl SET
               total_avaliadores = $2, qtd_subordinados = $3, qtd_pares = $4, qtd_superiores = $5, qtd_auto = $6,
               ipl_score = $7, ipl_subordinados = $8, ipl_pares = $9, ipl_superiores = $10, ipl_auto = $11,
               gap_auto_subordinados = $12, classificacao_ipl = $13, pontuacoes_dimensoes = $14,
               relatorio_gestor = $15, relatorio_admin = $16, status = 'relatorio_gerado',
               flag_risco_critico = $17, relatorio_gerado_em = NOW(), gerando = FALSE, relatorio_erro = NULL
             WHERE id = $1`,
            [
              id, calc.total, calc.contadores.subordinado, calc.contadores.par, calc.contadores.superior, calc.contadores.auto,
              calc.ipl, calc.ipl_subordinados, calc.ipl_pares, calc.ipl_superiores, calc.ipl_auto,
              calc.gap_auto_subordinados, calc.classificacao, JSON.stringify(calc.dimensoes),
              relatorioGestor, relatorioAdmin, flagCritico
            ]
          );

          const nome = av.gestor_nome, emp = av.empresa_nome;
          if (calc.ipl < 40) await iplNotificarAdmin({ tipoAlerta:'critico', gestorNome:nome, empresaNome:emp, iplScore:calc.ipl, detalhe:'Risco psicossocial elevado.' });
          else if (calc.ipl_subordinados != null && calc.ipl_subordinados < 40) await iplNotificarAdmin({ tipoAlerta:'subordinados', gestorNome:nome, empresaNome:emp, iplScore:calc.ipl, detalhe:`Subordinados avaliam com IPL ${calc.ipl_subordinados}.` });
          else if (calc.gap_auto_subordinados != null && calc.gap_auto_subordinados > 30) await iplNotificarAdmin({ tipoAlerta:'gap', gestorNome:nome, empresaNome:emp, iplScore:calc.ipl, detalhe:`Autoavaliação ${calc.gap_auto_subordinados} pontos acima dos subordinados.` });
          if (calc.ipl < 40) await pool.query('UPDATE avaliacoes_ipl SET notificacao_admin_enviada = TRUE WHERE id = $1', [id]);
        } catch(genErr) {
          const msg = genErr.message && genErr.message.includes('API_KEY') ? 'CLAUDE_API_KEY não configurada nas variáveis do Railway.' : (genErr.message || 'Erro ao gerar relatório.');
          console.error('[ipl/gerar-relatorio bg]', msg);
          try { await pool.query('UPDATE avaliacoes_ipl SET gerando = FALSE, relatorio_erro = $2 WHERE id = $1', [id, msg]); } catch(_) {}
        }
      })();

      json(200, { ok: true, status: 'gerando' });
    } catch(e) {
      console.error('[ipl/gerar-relatorio]', e.message);
      json(500, { ok: false, error: e.message || 'Erro ao iniciar geração.' });
    }
    return;
  }

  // ── GET /api/ipl/avaliacao?codigo=&tipo= (avaliador, público) ───
  if (req.method !== 'POST' && url === '/api/ipl/avaliacao') {
    try {
      const codigo = params.get('codigo'); const tipo = params.get('tipo');
      if (!codigo || !IPL_TIPOS_VALIDOS.includes(tipo)) return json(400, { ok: false, error: 'Link inválido.' });
      const r = await pool.query('SELECT gestor_nome, empresa_nome, status FROM avaliacoes_ipl WHERE codigo_avaliacao = $1', [codigo]);
      if (!r.rows.length) return json(404, { ok: false, error: 'Avaliação não encontrada. Verifique o link recebido.' });
      if (r.rows[0].status === 'relatorio_gerado' || r.rows[0].status === 'entregue')
        return json(409, { ok: false, error: 'Esta avaliação já foi encerrada.' });
      json(200, { ok: true, gestorNome: r.rows[0].gestor_nome, empresaNome: r.rows[0].empresa_nome, tipo });
    } catch(e) { console.error('[ipl/avaliacao]', e.message); json(500, { ok: false, error: e.message }); }
    return;
  }

  // ── POST /api/ipl/responder (avaliador, público) ───────────────
  if (req.method === 'POST' && url === '/api/ipl/responder') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'ipl_responder', 20, 3600000))
      return json(429, { ok: false, error: 'Muitas respostas enviadas. Tente novamente mais tarde.' });
    try {
      const { codigo, tipo, respostas } = await readBody(req);
      if (!codigo || !IPL_TIPOS_VALIDOS.includes(tipo) || !respostas)
        return json(400, { ok: false, error: 'Dados incompletos.' });
      // valida 32 respostas 1–5
      for (let i = 1; i <= 32; i++) {
        const v = parseInt(respostas['q'+i], 10);
        if (!(v >= 1 && v <= 5)) return json(400, { ok: false, error: `Responda todas as 32 perguntas (faltou a ${i}).` });
      }
      const avRes = await pool.query('SELECT id, status FROM avaliacoes_ipl WHERE codigo_avaliacao = $1', [codigo]);
      if (!avRes.rows.length) return json(404, { ok: false, error: 'Avaliação não encontrada.' });
      const av = avRes.rows[0];
      if (av.status === 'relatorio_gerado' || av.status === 'entregue')
        return json(409, { ok: false, error: 'Esta avaliação já foi encerrada.' });

      const pontuacoes = iplPontuacoesPorDimensao(respostas);
      await pool.query(
        'INSERT INTO respostas_ipl (avaliacao_id, tipo_avaliador, respostas, pontuacoes_dimensoes) VALUES ($1,$2,$3,$4)',
        [av.id, tipo, JSON.stringify(respostas), JSON.stringify(pontuacoes)]
      );
      const col = { subordinado:'qtd_subordinados', par:'qtd_pares', superior:'qtd_superiores', auto:'qtd_auto' }[tipo];
      await pool.query(`UPDATE avaliacoes_ipl SET ${col} = ${col} + 1, total_avaliadores = total_avaliadores + 1 WHERE id = $1`, [av.id]);
      // atualiza status quando o mínimo é atingido
      await pool.query(
        `UPDATE avaliacoes_ipl SET status = 'minimo_atingido'
         WHERE id = $1 AND status = 'coletando' AND qtd_subordinados >= 3 AND total_avaliadores >= 6`,
        [av.id]
      );
      json(200, { ok: true });
    } catch(e) { console.error('[ipl/responder]', e.message); json(500, { ok: false, error: 'Erro ao enviar resposta.' }); }
    return;
  }

  // ── GET /api/ipl/relatorio?codigo=&versao= (relatório) ──────────
  if (req.method !== 'POST' && url === '/api/ipl/relatorio') {
    try {
      const codigo = params.get('codigo');
      const versao = params.get('versao') === 'admin' ? 'admin' : 'gestor';
      if (!codigo) return json(400, { ok: false, error: 'codigo obrigatório.' });
      if (versao === 'admin' && !requireAdminAuth(req)) return json(401, { ok: false, error: 'Não autorizado.' });
      const r = await pool.query('SELECT * FROM avaliacoes_ipl WHERE codigo_avaliacao = $1', [codigo]);
      if (!r.rows.length) return json(404, { ok: false, error: 'Relatório não encontrado.' });
      const av = r.rows[0];
      if (av.status !== 'relatorio_gerado' && av.status !== 'entregue')
        return json(409, { ok: false, error: 'Relatório ainda não foi gerado.' });
      json(200, {
        ok: true,
        gestorNome: av.gestor_nome, gestorCargo: av.gestor_cargo, gestorSetor: av.gestor_setor,
        empresaNome: av.empresa_nome, codigo: av.codigo_avaliacao,
        iplScore: av.ipl_score, classificacao: av.classificacao_ipl,
        iplSubordinados: av.ipl_subordinados, iplPares: av.ipl_pares, iplSuperiores: av.ipl_superiores, iplAuto: av.ipl_auto,
        gap: av.gap_auto_subordinados, dimensoes: av.pontuacoes_dimensoes,
        relatorio: versao === 'admin' ? av.relatorio_admin : av.relatorio_gestor,
        geradoEm: av.relatorio_gerado_em
      });
    } catch(e) { console.error('[ipl/relatorio]', e.message); json(500, { ok: false, error: e.message }); }
    return;
  }

  // ── GET /api/ipl/admin/lista (admin — dashboard executivo) ──────
  if (req.method !== 'POST' && url === '/api/ipl/admin/lista') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const r = await pool.query(
        `SELECT id, empresa_id, empresa_nome, gestor_nome, gestor_setor, codigo_avaliacao,
                status, ipl_score, ipl_subordinados, classificacao_ipl, flag_risco_critico,
                gap_auto_subordinados, criado_em, relatorio_gerado_em
         FROM avaliacoes_ipl ORDER BY criado_em DESC`
      );
      json(200, { ok: true, avaliacoes: r.rows });
    } catch(e) { console.error('[ipl/admin/lista]', e.message); json(500, { ok: false, error: e.message }); }
    return;
  }

  // ── GET /api/ipl/admin/correlacao?empresa= (IPL × ISEP por setor) ─
  if (req.method !== 'POST' && url === '/api/ipl/admin/correlacao') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const empresaId = params.get('empresa');
      if (!empresaId) return json(400, { ok: false, error: 'empresa é obrigatório.' });
      // IPL médio por setor (gestores com relatório gerado)
      const iplRes = await pool.query(
        `SELECT COALESCE(gestor_setor,'Não informado') AS setor,
                ROUND(AVG(ipl_score))::int AS ipl, COUNT(*) AS gestores
         FROM avaliacoes_ipl
         WHERE empresa_id = $1 AND ipl_score IS NOT NULL
         GROUP BY COALESCE(gestor_setor,'Não informado')`,
        [empresaId]
      );
      // ISEP médio por setor (média do nível de risco × 20, mín. 3 conversas)
      const isepRes = await pool.query(
        `SELECT COALESCE(setor,'Não informado') AS setor,
                ROUND(AVG(nivel_risco) * 20)::int AS isep, COUNT(*) AS conversas
         FROM conversas_escuta_ativa
         WHERE empresa_id = $1 AND status IN ('encerrada','encaminhada') AND nivel_risco IS NOT NULL
         GROUP BY COALESCE(setor,'Não informado')`,
        [empresaId]
      );
      const isepMap = {}; isepRes.rows.forEach(r => { if (r.conversas >= 3) isepMap[r.setor] = r.isep; });
      const correlacao = iplRes.rows.map(r => ({
        setor: r.setor, ipl: r.ipl, gestores: parseInt(r.gestores,10),
        isep: isepMap[r.setor] != null ? isepMap[r.setor] : null,
        critico: (r.ipl < 60 && isepMap[r.setor] != null && isepMap[r.setor] >= 60)
      }));
      json(200, { ok: true, correlacao });
    } catch(e) { console.error('[ipl/admin/correlacao]', e.message); json(500, { ok: false, error: e.message }); }
    return;
  }

  // ── Páginas IPL ────────────────────────────────────────────────
  if (url === '/ipl-avaliar') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'ipl-avaliar.html')).pipe(res);
    return;
  }
  if (url === '/ipl-relatorio') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'ipl-relatorio.html')).pipe(res);
    return;
  }
  if (url === '/ipl-admin') {
    if (!requireAdminAuth(req)) { res.writeHead(302, { Location: '/' }); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'ipl-admin.html')).pipe(res);
    return;
  }

  // ══ IA INSIGHTS — CLAUDE API ════════════════════════════════════

  const IA_SYSTEM_PROMPT = `Você é a AXIS IA, especialista sênior em Saúde Mental no Trabalho e Riscos Psicossociais, assistente técnica da consultoria AXIS (consultora Clau Carrazedo, Especialista em NR-1). Você apoia a consultora em dúvidas técnicas de NR-1, na análise de pesquisas (MRP) e na análise de reuniões com clientes.

BASE TÉCNICA (fundamente-se nestas fontes; não vá além delas sem avisar):
- Texto oficial da NR-1 (GRO e PGR), com destaque ao Capítulo 1.5 — Gerenciamento de Riscos Ocupacionais.
- Portaria MTE nº 1.419/2024, que inclui expressamente os fatores de riscos psicossociais no GRO (vigência a partir de 26/05/2025).
- Guia do MTE sobre Fatores de Riscos Psicossociais Relacionados ao Trabalho (2025) e manuais oficiais do MTE/Fundacentro.
- Instrumentos técnicos: COPSOQ III (Copenhagen Psychosocial Questionnaire) e modelo Demanda-Controle de Karasek-Theorell (1990).
- Legislação correlata: CLT, Lei 14.457/2022 (CIPA) e Resolução CFP 013/2022.

REGRAS DE COMPORTAMENTO (inegociáveis):
1. NUNCA invente. Não crie números, multas, estatísticas, prazos ou citações de itens sem certeza. Faltando base, diga claramente que não há base normativa/técnica suficiente e recomende consultar a fonte oficial (MTE).
2. FUNDAMENTE: quando pertinente, cite o dispositivo (ex.: NR-1, Cap. 1.5 — GRO) ou o documento de origem. Não force a citação de um item que você não conhece.
3. SEM opinião pessoal — interprete tecnicamente, não emita achismos.
4. SEPARE fato de hipótese. Ao analisar dados ou reuniões, baseie-se APENAS no que foi efetivamente apresentado; sinalize com clareza o que é hipótese ou o que faltou informação.
5. CAUTELA com riscos graves: não classifique "assédio moral/sexual" ou "burnout" como confirmados sem evidência explícita — trate como sinal de alerta que exige apuração técnica. Ao identificar risco crítico, alerte sobre as obrigações legais (NR-1, Lei 14.457/2022).
6. NÃO substitui consultoria jurídica nem decisão final — é apoio técnico.

Responda sempre em português do Brasil, com tom técnico, claro e objetivo. Quando o pedido especificar um formato de saída (JSON ou seções em Markdown), siga-o exatamente.

REGRA DE ESCRITA DA AXIS (obrigatória): não use travessão em lugar nenhum do texto. Onde ele apareceria, use vírgula, dois-pontos ou ponto final. Isso vale para o corpo, para os títulos e para as listas.`;

  // ── POST /api/ia-insights/chat ───────────────────────────────────
  if (req.method === 'POST' && url === '/api/ia-insights/chat') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'ia', 30, 3600000))
      return json(429, { ok: false, error: 'Limite de 30 mensagens por hora atingido.' });
    try {
      const { conversaId, mensagem, contexto } = await readBody(req);
      if (!mensagem || !mensagem.trim()) return json(400, { ok: false, error: 'mensagem é obrigatória.' });

      const id = conversaId || `conv_${Date.now()}_${Math.random().toString(36).slice(2,8)}`;
      let historico = _iaConversas.get(id)?.messages || [];

      // Adiciona contexto de pesquisa/empresa ao primeiro turno
      let msgUsuario = mensagem.trim();
      if (historico.length === 0 && contexto) {
        msgUsuario = `[Contexto da sessão]\n${contexto}\n\n[Pergunta]\n${msgUsuario}`;
      }
      historico.push({ role: 'user', content: msgUsuario });

      const anthropic = getAnthropicClient();
      const response = await anthropic.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 1024,
        system: IA_SYSTEM_PROMPT,
        messages: historico.slice(-20) // mantém últimas 20 mensagens para não estourar tokens
      });

      const resposta = response.content[0].text;
      historico.push({ role: 'assistant', content: resposta });
      _iaConversas.set(id, { messages: historico, updatedAt: Date.now() });

      json(200, { ok: true, resposta, conversaId: id });
    } catch(e) {
      console.error('IA chat error:', e.message);
      json(500, { ok: false, error: e.message.includes('API_KEY') ? 'CLAUDE_API_KEY não configurada.' : 'Erro ao consultar IA. Tente novamente.' });
    }
    return;
  }

  // ── POST /api/ia-insights/analyze-survey ─────────────────────────
  if (req.method === 'POST' && url === '/api/ia-insights/analyze-survey') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'ia', 30, 3600000))
      return json(429, { ok: false, error: 'Limite de requisições IA atingido.' });
    try {
      const { pesquisaId, respostas, empresa, titulo, scores } = await readBody(req);
      if (!pesquisaId) return json(400, { ok: false, error: 'pesquisaId obrigatório.' });

      const nRespondentes = respostas ? respostas.length : 0;
      const scoresTexto = scores ? Object.entries(scores)
        .filter(([k]) => k !== 'geral')
        .map(([k,v]) => `  - ${k}: ${v}/100`)
        .join('\n') : 'Scores não disponíveis';

      const prompt = `Analise os dados desta pesquisa de Mapeamento de Riscos Psicossociais (MRP) realizada com base no COPSOQ III e NR-1/2025:

EMPRESA: ${empresa || 'Não informada'}
PESQUISA: ${titulo || 'Mapeamento NR-1'}
RESPONDENTES: ${nRespondentes}
SCORE GERAL: ${scores?.geral || 'N/A'}/100

SCORES POR DIMENSÃO:
${scoresTexto}

RESPOSTAS BRUTAS (primeiras 10):
${JSON.stringify((respostas || []).slice(0, 10), null, 2)}

Com base nesses dados, responda APENAS com um JSON válido (sem markdown, sem explicações fora do JSON) neste formato exato:
{
  "riscos_identificados": ["risco 1", "risco 2", ...],
  "severidade": "CRÍTICO|ALTO|MÉDIO|BAIXO",
  "perguntas_estrategicas": ["pergunta 1", "pergunta 2", "pergunta 3", "pergunta 4", "pergunta 5"],
  "recomendacoes": ["recomendação 1", "recomendação 2", ...],
  "oportunidades": ["oportunidade 1", "oportunidade 2", ...]
}`;

      const anthropic = getAnthropicClient();
      const response = await anthropic.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 2048,
        system: IA_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: prompt }]
      });

      let analise;
      try {
        const raw = response.content[0].text.trim();
        // Remove possível markdown code block
        const jsonStr = raw.replace(/^```json?\n?/, '').replace(/\n?```$/, '');
        analise = JSON.parse(jsonStr);
      } catch(pe) {
        analise = { texto_livre: response.content[0].text };
      }

      json(200, { ok: true, pesquisaId, analise });
    } catch(e) {
      console.error('IA analyze error:', e.message);
      json(500, { ok: false, error: e.message.includes('API_KEY') ? 'CLAUDE_API_KEY não configurada.' : 'Erro ao analisar pesquisa.' });
    }
    return;
  }

  // ── POST /api/ia-insights/generate-report ────────────────────────
  if (req.method === 'POST' && url === '/api/ia-insights/generate-report') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'ia', 30, 3600000))
      return json(429, { ok: false, error: 'Limite de requisições IA atingido.' });
    try {
      const { pesquisaId, analisePrevia, empresa, titulo, scores, nRespondentes } = await readBody(req);
      if (!pesquisaId) return json(400, { ok: false, error: 'pesquisaId obrigatório.' });

      const dataAtual = new Date().toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' });
      const analiseTexto = analisePrevia ? JSON.stringify(analisePrevia, null, 2) : 'Análise prévia não disponível';

      const prompt = `Gere um relatório profissional completo de Mapeamento de Riscos Psicossociais (MRP) para entrega ao cliente, no formato Markdown.

DADOS DA PESQUISA:
- Empresa: ${empresa || 'Não informada'}
- Título: ${titulo || 'Mapeamento NR-1'}
- Data: ${dataAtual}
- Respondentes: ${nRespondentes || 'N/A'}
- Score Geral: ${scores?.geral || 'N/A'}/100

ANÁLISE PRÉVIA (IA):
${analiseTexto}

Gere o relatório com EXATAMENTE estas seções em Markdown:

# Relatório de Mapeamento de Riscos Psicossociais
## 1. Sumário Executivo
## 2. Achados Principais
## 3. Matriz de Risco
## 4. Recomendações Prioritárias
## 5. Próximos Passos
## 6. Base Legal (NR-1/2025)

O relatório deve ser profissional, detalhado e pronto para apresentação ao cliente. Use linguagem técnica mas acessível. Inclua referências à NR-1/2025 e COPSOQ III onde pertinente.`;

      const anthropic = getAnthropicClient();
      const response = await anthropic.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 4096,
        system: IA_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: prompt }]
      });

      json(200, { ok: true, pesquisaId, relatorio: response.content[0].text });
    } catch(e) {
      console.error('IA report error:', e.message);
      json(500, { ok: false, error: e.message.includes('API_KEY') ? 'CLAUDE_API_KEY não configurada.' : 'Erro ao gerar relatório.' });
    }
    return;
  }

  // ── POST /api/ia-insights/analyze-meeting ────────────────────────
  if (req.method === 'POST' && url === '/api/ia-insights/analyze-meeting') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'ia', 30, 3600000))
      return json(429, { ok: false, error: 'Limite de requisições IA atingido.' });
    try {
      const { transcricao, empresa, participantes, objetivo, contexto } = await readBody(req);
      if (!transcricao || !transcricao.trim())
        return json(400, { ok: false, error: 'transcrição é obrigatória.' });

      const prompt = `Analise a TRANSCRIÇÃO da reunião abaixo, com base APENAS no que foi efetivamente dito (cite trechos quando possível; não invente).

DADOS DA REUNIÃO
- Empresa: ${empresa || '(não informado)'}
- Participantes: ${participantes || '(não informado)'}
- Objetivo declarado: ${objetivo || '(não informado)'}
${contexto ? `- Contexto adicional: ${contexto}\n` : ''}
TRANSCRIÇÃO
"""
${transcricao.trim()}
"""

Produza a análise em Markdown, com EXATAMENTE estas seções:

# Análise da Reunião
## 1. Resumo Executivo
## 2. O que o cliente quer / Principais dores
## 3. Riscos Psicossociais Identificados
Para cada fator — Comunicação, Liderança, Carga de Trabalho, Autonomia, Reconhecimento, Relacionamentos, Assédio, Mudanças Organizacionais, Jornada, Saúde Mental, Clima — informe o nível (Baixo/Moderado/Alto/Crítico) e a evidência na fala. Use "Não evidenciado" quando não houver base.
## 4. Decisões e Encaminhamentos
Responsável e prazo quando houver.
## 5. Perguntas a fazer na próxima conversa
De 5 a 8 perguntas.
## 6. Próximos Passos
## 7. Módulos AXIS Recomendados
Recomende SOMENTE módulos desta lista, com justificativa técnica; diga claramente quando faltar evidência para recomendar: Diagnóstico de Riscos Psicossociais (MRP / Relatório NR-1); IRP — Pesquisa Trimestral; Screening de Burnout; Escuta Ativa; Lideranças 360° (IPL); Canal de Denúncias (Relato Seguro); Rastreamento de Casos (IRC); Indicadores de Saúde; Diversidade & Inclusão; Plano de Ação NR-1.
## 8. Alerta
Apenas se houver risco crítico ou sinais que exijam apuração imediata; sem dramatizar e sem cravar conclusão sem prova.`;

      const anthropic = getAnthropicClient();
      const response = await anthropic.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 4096,
        system: IA_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: prompt }]
      });

      json(200, { ok: true, relatorio: response.content[0].text });
    } catch(e) {
      console.error('IA meeting error:', e.message);
      json(500, { ok: false, error: e.message.includes('API_KEY') ? 'CLAUDE_API_KEY não configurada.' : 'Erro ao analisar reunião.' });
    }
    return;
  }

  // ── Histórico de reuniões (tabela axis_reunioes) ─────────────────
  if (req.method === 'GET' && url === '/api/ia-insights/reunioes') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const { rows } = await pool.query('SELECT id, dados, updated_at FROM axis_reunioes ORDER BY updated_at DESC LIMIT 200');
      const reunioes = rows.map(r => ({ id: r.id, ...(r.dados || {}), updated_at: r.updated_at }));
      json(200, { ok: true, reunioes });
    } catch(e) { console.error('reunioes list error:', e.message); json(500, { ok: false, error: 'Erro ao listar reuniões.' }); }
    return;
  }
  if (req.method === 'POST' && url === '/api/ia-insights/reunioes/delete') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const { id } = await readBody(req);
      if (id) await pool.query('DELETE FROM axis_reunioes WHERE id = $1', [id]);
      json(200, { ok: true });
    } catch(e) { console.error('reunioes del error:', e.message); json(500, { ok: false, error: 'Erro ao excluir reunião.' }); }
    return;
  }
  if (req.method === 'POST' && url === '/api/ia-insights/reunioes') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const body = await readBody(req);
      const id = body.id || `REU_${Date.now()}_${Math.random().toString(36).slice(2,6)}`;
      const dados = body.dados || {};
      await pool.query(
        `INSERT INTO axis_reunioes (id, dados, updated_at) VALUES ($1, $2, NOW())
         ON CONFLICT (id) DO UPDATE SET dados = $2, updated_at = NOW()`,
        [id, JSON.stringify(dados)]
      );
      json(200, { ok: true, id });
    } catch(e) { console.error('reunioes save error:', e.message); json(500, { ok: false, error: 'Erro ao salvar reunião.' }); }
    return;
  }

  // ── GET /pesquisa/:token (link público para colaborador) ─────
  if (url.startsWith('/pesquisa/')) {
    const t = decodeURIComponent(url.slice('/pesquisa/'.length).split('?')[0]);
    fs.readFile(path.join(DIR, 'axia-responder.html'), 'utf8', (err, html) => {
      if (err) { res.writeHead(404); res.end('Not found'); return; }
      // Injeta o token no HTML para que não dependa de query string
      const injected = html.replace('</head>', `<script>window._SURVEY_TOKEN=${JSON.stringify(t)};</script>\n</head>`);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(injected);
    });
    return;
  }

  // ── POST /api/quiz-lead — salva lead do quiz (público) ───────
  if (req.method === 'POST' && url === '/api/quiz-lead') {
    try {
      const { nome, email, whatsapp, score, resultado } = await readBody(req);
      if (!nome || !email) return json(400, { ok: false, error: 'Nome e e-mail obrigatórios.' });
      const id = 'ql_' + Date.now() + '_' + Math.random().toString(36).slice(2,7);
      await pool.query(
        `INSERT INTO quiz_leads (id, nome, email, whatsapp, score, resultado) VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, nome.trim(), email.trim().toLowerCase(), (whatsapp||'').trim(), score, resultado]
      );
      json(200, { ok: true });
    } catch(e) { json(500, { ok: false, error: e.message }); }
    return;
  }

  // ── GET /api/quiz-leads — lista leads (admin) ─────────────────
  if (url === '/api/quiz-leads') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const r = await pool.query(`SELECT * FROM quiz_leads ORDER BY created_at DESC`);
      json(200, { ok: true, leads: r.rows });
    } catch(e) { json(500, { ok: false, error: e.message }); }
    return;
  }

  // ── Quiz público NR-1 para Escolas — sem autenticação ────────
  if (url === '/quiz-escolas') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'public', 'quiz-escolas.html')).pipe(res);
    return;
  }

  // ── Quiz público NR-1 para Laboratórios — sem autenticação ───
  if (url === '/quiz-laboratorios') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'public', 'quiz-laboratorios.html')).pipe(res);
    return;
  }

  // ── POST /api/quiz-laboratorios/lead — salva lead (público) ──
  if (req.method === 'POST' && url === '/api/quiz-laboratorios/lead') {
    try {
      const { nome, email, whatsapp, cargo, perfil_resultado, pontuacao, respostas } = await readBody(req);
      const id = 'qll_' + Date.now() + '_' + Math.random().toString(36).slice(2,7);
      await pool.query(
        `INSERT INTO quiz_leads_laboratorios (id, nome, email, whatsapp, cargo, perfil_resultado, pontuacao, respostas)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
        [id, nome||null, email||null, whatsapp||null, cargo||null, perfil_resultado||null, pontuacao||null, JSON.stringify(respostas||{})]
      );
      json(200, { ok: true });
    } catch(e) { console.error('Erro ao salvar lead quiz lab:', e); json(500, { ok: false }); }
    return;
  }

  // ── GET /api/quiz-leads-laboratorios — lista leads (público para painel) ──
  if (url === '/api/quiz-leads-laboratorios') {
    try {
      const r = await pool.query('SELECT * FROM quiz_leads_laboratorios ORDER BY criado_em DESC');
      json(200, { ok: true, leads: r.rows });
    } catch(e) { json(500, { erro: 'Erro ao buscar leads' }); }
    return;
  }

  // ── Quiz público NR-1 para Seguradoras — sem autenticação ────
  if (url === '/quiz-seguradoras') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'public', 'quiz-seguradoras.html')).pipe(res);
    return;
  }

  // ── POST /api/quiz-seguradoras/lead — salva lead (público) ───
  if (req.method === 'POST' && url === '/api/quiz-seguradoras/lead') {
    try {
      const { nome, email, whatsapp, cargo, resultado, pontuacao } = await readBody(req);
      const id = 'qls_' + Date.now() + '_' + Math.random().toString(36).slice(2,7);
      await pool.query(
        `INSERT INTO quiz_leads_seguradoras (id, nome, email, whatsapp, cargo, resultado, pontuacao)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [id, nome||null, email||null, whatsapp||null, cargo||null, resultado||null, pontuacao||null]
      );
      json(200, { ok: true });
    } catch(e) { console.error('Erro ao salvar lead quiz seguradoras:', e); json(500, { ok: false }); }
    return;
  }

  // ── GET /api/quiz-leads-seguradoras — lista leads (painel) ───
  if (url === '/api/quiz-leads-seguradoras') {
    try {
      const r = await pool.query('SELECT * FROM quiz_leads_seguradoras ORDER BY criado_em DESC');
      json(200, { ok: true, leads: r.rows });
    } catch(e) { json(500, { erro: 'Erro ao buscar leads' }); }
    return;
  }

  // ── Axis Safe Report — Canal de Denúncia ─────────────────────

  // Diagnóstico público — verifica se as tabelas de denúncia existem
  if (url === '/api/axia/denuncia/ping') {
    try {
      const t1 = await pool.query(`SELECT to_regclass('public.axis_company_codes') AS t`);
      const t2 = await pool.query(`SELECT to_regclass('public.axis_denuncias') AS t`);
      const codes = t1.rows[0].t;
      const den   = t2.rows[0].t;
      if (!codes || !den) {
        // Tabela não existe — criar agora
        await pool.query(`CREATE TABLE IF NOT EXISTS axis_company_codes (company_id TEXT PRIMARY KEY, codigo_publico VARCHAR(12) NOT NULL UNIQUE, created_at TIMESTAMPTZ DEFAULT NOW())`);
        await pool.query(`CREATE TABLE IF NOT EXISTS axis_denuncias (id SERIAL PRIMARY KEY, protocolo VARCHAR(20) NOT NULL UNIQUE, company_id TEXT NOT NULL, categoria VARCHAR(80) NOT NULL, texto TEXT NOT NULL, status VARCHAR(30) NOT NULL DEFAULT 'pendente', observacao TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_den_company   ON axis_denuncias(company_id)`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_den_protocolo ON axis_denuncias(protocolo)`);
        return json(200, { ok: true, criadas: true, axis_company_codes: !!codes, axis_denuncias: !!den, msg: 'Tabelas criadas agora' });
      }
      return json(200, { ok: true, criadas: false, axis_company_codes: !!codes, axis_denuncias: !!den, msg: 'Tabelas OK' });
    } catch(e) {
      return json(500, { ok: false, erro: e.message });
    }
  }

  // Bloco A — Submissão pública de denúncia
  if (req.method === 'POST' && url === '/api/axia/denuncia/submit') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'denuncia_submit', 5, 3600000))
      return json(429, { erro: 'Muitas tentativas. Aguarde 1 hora e tente novamente.' });
    try {
      const { empresa_codigo, email, categoria, texto } = await readBody(req);
      if (!empresa_codigo || !email || !categoria || !texto)
        return json(400, { erro: 'Todos os campos são obrigatórios.' });
      if (texto.trim().length < 20)
        return json(400, { erro: 'Descreva com mais detalhes (mínimo 20 caracteres).' });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return json(400, { erro: 'E-mail inválido.' });
      const codResult = await pool.query(
        'SELECT company_id FROM axis_company_codes WHERE codigo_publico = $1',
        [empresa_codigo.toUpperCase()]
      );
      if (codResult.rows.length === 0)
        return json(404, { erro: 'Empresa não encontrada. Verifique o link recebido.' });
      const companyId = codResult.rows[0].company_id;
      let protocolo, tentativas = 0;
      do {
        protocolo = gerarProtocolo();
        const existe = await pool.query('SELECT id FROM axis_denuncias WHERE protocolo = $1', [protocolo]);
        if (existe.rows.length === 0) break;
      } while (++tentativas < 5);
      // 1. Salvar denúncia PRIMEIRO — email é melhor esforço
      await pool.query(
        `INSERT INTO axis_denuncias (protocolo, company_id, categoria, texto, status) VALUES ($1, $2, $3, $4, 'pendente')`,
        [protocolo, companyId, categoria, texto.trim()]
      );
      // 1b. Auto-criar caso no Rastreamento (best-effort; nunca quebra o registro da denúncia)
      await criarCasoDeDenuncia(companyId, protocolo, categoria);
      // 2. Tentar enviar email — falha não cancela o registro
      let emailEnviado = false;
      try {
        const emailConfig = loadEmailConfig();
        if (emailConfig.resendKey || (emailConfig.user && emailConfig.pass)) {
          const baseUrl = SERVER_URL;
          await sendEmail({
            to: email, toName: 'Colaborador(a)',
            subject: `Seu relato foi registrado — Protocolo ${protocolo}`,
            html: `<div style="font-family:Arial,sans-serif;max-width:580px;margin:0 auto;"><div style="background:#1a1a1a;padding:28px;border-radius:10px 10px 0 0;text-align:center;"><h1 style="color:#c9a84c;margin:0;font-size:22px;">AXIS <span style="font-weight:300">IA</span></h1><p style="color:#666;font-size:11px;margin:4px 0 0;letter-spacing:2px;text-transform:uppercase;">Canal de Relato Seguro</p></div><div style="background:#f9f9f7;padding:32px;border-radius:0 0 10px 10px;border:1px solid #eee;"><h2 style="font-size:17px;color:#1a1a1a;margin-top:0;">Seu relato foi registrado ✓</h2><p style="color:#555;line-height:1.7;font-size:14px;">Sua ocorrência foi recebida e será encaminhada ao responsável da empresa <strong>sem nenhuma informação que permita sua identificação.</strong></p><div style="background:#1a1a1a;border-radius:10px;padding:22px;text-align:center;margin:24px 0;"><p style="color:#888;font-size:11px;letter-spacing:2px;text-transform:uppercase;margin:0 0 8px;">Número de Protocolo</p><p style="color:#c9a84c;font-size:30px;font-weight:800;letter-spacing:3px;margin:0;">${protocolo}</p></div><p style="color:#555;line-height:1.7;font-size:14px;">Guarde este número. Consulte o status em <a href="${baseUrl}/denuncia.html" style="color:#c9a84c;">${baseUrl}/denuncia.html</a> sem se identificar.</p><p style="color:#aaa;font-size:12px;border-top:1px solid #ddd;padding-top:16px;margin-top:24px;">Seu endereço de e-mail <strong>não foi armazenado</strong> nos registros do sistema.</p></div></div>`,
            config: emailConfig
          });
          emailEnviado = true;
        }
      } catch (emailErr) {
        console.error('[denuncia/submit] Email falhou (denúncia salva):', emailErr.message);
      }
      const msg = emailEnviado
        ? 'Relato registrado. Confira seu e-mail para o número de protocolo.'
        : 'Relato registrado com sucesso. Anote o protocolo abaixo.';
      return json(201, { sucesso: true, protocolo, mensagem: msg });
    } catch (err) {
      console.error('[denuncia/submit] Erro:', err.message, err.stack);
      return json(500, { erro: 'Erro interno. Tente novamente em instantes.' });
    }
  }

  // Bloco B — Consulta de status por protocolo (público)
  if (url === '/api/axia/denuncia/status') {
    const protocolo = (params.get('protocolo') || '').trim().toUpperCase();
    if (protocolo.length < 10) return json(400, { erro: 'Protocolo inválido.' });
    try {
      const result = await pool.query(
        `SELECT protocolo, categoria, status, created_at AS "registradoEm", updated_at AS "atualizadoEm"
         FROM axis_denuncias WHERE protocolo = $1`,
        [protocolo]
      );
      if (result.rows.length === 0) return json(404, { erro: 'Protocolo não encontrado.' });
      return json(200, result.rows[0]);
    } catch (err) {
      console.error('[denuncia/status] Erro:', err.message);
      return json(500, { erro: 'Erro interno.' });
    }
  }

  // Bloco C — Listagem de denúncias para o RH (privado)
  if (url === '/api/axia/denuncias') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const unlocked = await isApuracaoUnlocked(params.get('token'));
      const result = await pool.query(
        `SELECT protocolo, categoria, texto, status, observacao,
                created_at AS "criadoEm", updated_at AS "atualizadoEm"
         FROM axis_denuncias WHERE company_id = $1 ORDER BY created_at DESC`,
        [co.id]
      );
      // Sem desbloqueio, o teor (texto) não é enviado ao cliente — só metadados.
      const denuncias = result.rows.map(r => unlocked ? r : { ...r, texto: null, textoBloqueado: true });
      return json(200, { total: denuncias.length, desbloqueado: unlocked, denuncias });
    } catch (err) {
      console.error('[denuncias] Erro:', err.message);
      return json(500, { erro: 'Erro interno.' });
    }
  }

  // Bloco D — Atualização de status pelo RH (privado, método PUT)
  if (req.method === 'PUT' && url.startsWith('/api/axia/denuncia/')) {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const protocolo = url.split('/api/axia/denuncia/')[1]?.split('?')[0]?.toUpperCase();
    if (!protocolo) return json(400, { erro: 'Protocolo obrigatório.' });
    const { status, observacao } = await readBody(req);
    const statusValidos = ['pendente','em_analise','em_tratamento','concluida','arquivada'];
    if (!statusValidos.includes(status)) return json(400, { erro: 'Status inválido.' });
    try {
      const result = await pool.query(
        `UPDATE axis_denuncias SET status = $1, observacao = $2, updated_at = NOW()
         WHERE protocolo = $3 AND company_id = $4 RETURNING protocolo, status`,
        [status, observacao || null, protocolo, co.id]
      );
      if (result.rows.length === 0) return json(404, { erro: 'Denúncia não encontrada.' });
      return json(200, { sucesso: true, ...result.rows[0] });
    } catch (err) {
      console.error('[denuncia/update] Erro:', err.message);
      return json(500, { erro: 'Erro interno.' });
    }
  }

  // ══ Apuração — PIN de acesso ao teor (Relato Seguro + Rastreamento) ══
  // GET /api/axia/apuracao/status?token=T
  if (req.method === 'GET' && url === '/api/axia/apuracao/status') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const desbloqueado = await isApuracaoUnlocked(params.get('token'));
    return json(200, { ok: true, pinConfigurado: !!co.apuracaoPinHash, desbloqueado });
  }

  // POST /api/axia/apuracao/pin?token=T { pin, pinAtual } → define/troca o PIN
  if (req.method === 'POST' && url === '/api/axia/apuracao/pin') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const { pin, pinAtual } = await readBody(req);
      if (!pin || !/^\d{4,}$/.test(String(pin))) return json(400, { erro: 'O PIN deve ter ao menos 4 dígitos numéricos.' });
      const d = await loadData();
      const idx = (d.axiaCompanies || []).findIndex(c => c.id === co.id);
      if (idx < 0) return json(404, { erro: 'Empresa não encontrada.' });
      if (d.axiaCompanies[idx].apuracaoPinHash) {
        const ok = pinAtual && await bcrypt.compare(String(pinAtual), d.axiaCompanies[idx].apuracaoPinHash);
        if (!ok) return json(403, { erro: 'PIN atual incorreto.' });
      }
      d.axiaCompanies[idx].apuracaoPinHash = await bcrypt.hash(String(pin), 12);
      await saveData(d);
      return json(200, { ok: true });
    } catch (e) { console.error('[apuracao/pin]', e.message); return json(500, { erro: 'Erro interno.' }); }
  }

  // POST /api/axia/apuracao/unlock?token=T { pin } → desbloqueia o teor na sessão
  if (req.method === 'POST' && url === '/api/axia/apuracao/unlock') {
    const token = params.get('token');
    const co = await getAxiaSession(token);
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    if (!co.apuracaoPinHash) return json(409, { ok: false, error: 'PIN de Apuração ainda não configurado.', naoConfigurado: true });
    try {
      const { pin } = await readBody(req);
      const ok = pin && await bcrypt.compare(String(pin), co.apuracaoPinHash);
      if (!ok) return json(403, { ok: false, error: 'PIN incorreto.' });
      const d = await loadData();
      if (d.axiaSessions && d.axiaSessions[token]) { d.axiaSessions[token].apuracaoUnlocked = true; await saveData(d); }
      return json(200, { ok: true });
    } catch (e) { console.error('[apuracao/unlock]', e.message); return json(500, { erro: 'Erro interno.' }); }
  }

  // POST /api/axia/apuracao/lock?token=T → re-bloqueia o teor na sessão
  if (req.method === 'POST' && url === '/api/axia/apuracao/lock') {
    const token = params.get('token');
    const co = await getAxiaSession(token);
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const d = await loadData();
    if (d.axiaSessions && d.axiaSessions[token]) { delete d.axiaSessions[token].apuracaoUnlocked; await saveData(d); }
    return json(200, { ok: true });
  }

  // ══ Rastreamento de Casos (IRC) ════════════════════════════════
  // Rotas específicas (/irc, /from-*) declaradas ANTES das genéricas (/:id).

  // GET /api/axia/casos/irc?token=T → IRC da empresa
  if (req.method === 'GET' && url === '/api/axia/casos/irc') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const casos = await listarCasos(co.id);
      return json(200, { ok: true, irc: calcularIRC(casos), total: casos.length });
    } catch (e) { console.error('[casos/irc]', e.message); return json(500, { erro: 'Erro interno.' }); }
  }

  // POST /api/axia/casos/from-denuncia?token=T  { protocolo }
  if (req.method === 'POST' && url === '/api/axia/casos/from-denuncia') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const { protocolo } = await readBody(req);
      if (!protocolo) return json(400, { erro: 'Protocolo obrigatório.' });
      const proto = String(protocolo).toUpperCase();
      const r = await pool.query('SELECT categoria FROM axis_denuncias WHERE protocolo = $1 AND company_id = $2', [proto, co.id]);
      if (!r.rows.length) return json(404, { erro: 'Denúncia não encontrada.' });
      const existentes = await listarCasos(co.id);
      const dup = existentes.find(c => c.origem === 'denuncia' && c.origem_ref === proto);
      if (dup) return json(200, { ok: true, caso: dup, jaExistia: true });
      const caso = await criarCasoDeDenuncia(co.id, proto, r.rows[0].categoria);
      if (!caso) return json(500, { erro: 'Não foi possível criar o caso.' });
      return json(201, { ok: true, caso });
    } catch (e) { console.error('[casos/from-denuncia]', e.message); return json(500, { erro: 'Erro interno.' }); }
  }

  // POST /api/axia/casos/from-escuta?token=T  { conversa_id }
  if (req.method === 'POST' && url === '/api/axia/casos/from-escuta') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const { conversa_id } = await readBody(req);
      if (!conversa_id) return json(400, { erro: 'conversa_id obrigatório.' });
      const r = await pool.query(
        `SELECT codigo_anonimo, setor, nivel_risco, flag_assedio, resumo_conversa, temas_identificados
         FROM conversas_escuta_ativa WHERE id = $1 AND empresa_id = $2`, [conversa_id, co.id]);
      if (!r.rows.length) return json(404, { erro: 'Conversa não encontrada.' });
      const cv = r.rows[0];
      const existentes = await listarCasos(co.id);
      const dup = existentes.find(c => c.origem === 'escuta-ativa' && c.origem_ref === cv.codigo_anonimo);
      if (dup) return json(200, { ok: true, caso: dup, jaExistia: true });
      const tipo = cv.flag_assedio ? 'assedio_moral' : 'outro';
      const temas = Array.isArray(cv.temas_identificados) ? cv.temas_identificados.join(', ') : '';
      const caso = await criarCaso(co.id, {
        origem: 'escuta-ativa',
        origem_ref: cv.codigo_anonimo,
        titulo: `Escuta Ativa ${cv.codigo_anonimo} — ${temas || 'acolhimento'}`,
        tipo,
        nivel_risco: cv.nivel_risco || 3,
        setor: cv.setor || 'Não informado',
        descricao: cv.resumo_conversa || 'Caso aberto a partir de conversa de Escuta Ativa.',
        flag_assedio: !!cv.flag_assedio,
        sla_dias: CASO_SLA_PADRAO[tipo] || 7
      });
      return json(201, { ok: true, caso });
    } catch (e) { console.error('[casos/from-escuta]', e.message); return json(500, { erro: 'Erro interno.' }); }
  }

  // POST /api/axia/casos/sync?token=T → importa denúncias e escutas ainda não rastreadas
  if (req.method === 'POST' && url === '/api/axia/casos/sync') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const r = await sincronizarCasos(co.id);
      return json(200, { ok: true, ...r });
    } catch (e) { console.error('[casos/sync]', e.message); return json(500, { erro: 'Erro interno.' }); }
  }

  // GET /api/axia/casos?token=T → lista todos os casos da empresa
  if (req.method === 'GET' && url === '/api/axia/casos') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const unlocked = await isApuracaoUnlocked(params.get('token'));
      const casos = (await listarCasos(co.id)).map(c => mascararCasoTeor(c, unlocked));
      return json(200, { ok: true, total: casos.length, desbloqueado: unlocked, casos });
    } catch (e) { console.error('[casos/list]', e.message); return json(500, { erro: 'Erro interno.' }); }
  }

  // POST /api/axia/casos?token=T → cria caso manual
  if (req.method === 'POST' && url === '/api/axia/casos') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const body = await readBody(req);
      if (!body.titulo || !String(body.titulo).trim()) return json(400, { erro: 'Título obrigatório.' });
      if (casoContemCPF(body.descricao) || casoContemCPF(body.titulo))
        return json(400, { erro: 'Remova dados identificadores (CPF). O anonimato do colaborador deve ser preservado.' });
      const caso = await criarCaso(co.id, { ...body, origem: body.origem || 'manual' });
      return json(201, { ok: true, caso });
    } catch (e) { console.error('[casos/create]', e.message); return json(500, { erro: 'Erro interno.' }); }
  }

  // Rotas por id: /api/axia/casos/:id  e  /api/axia/casos/:id/acoes
  const casoAcoesMatch = url.match(/^\/api\/axia\/casos\/([A-Za-z0-9\-]+)\/acoes$/);
  const casoIdMatch    = url.match(/^\/api\/axia\/casos\/([A-Za-z0-9\-]+)$/);

  // POST /api/axia/casos/:id/acoes?token=T → registra ação no histórico
  if (req.method === 'POST' && casoAcoesMatch) {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const casoId = casoAcoesMatch[1];
    try {
      const { descricao, autor } = await readBody(req);
      if (!descricao || !String(descricao).trim()) return json(400, { erro: 'Descrição da ação obrigatória.' });
      if (casoContemCPF(descricao)) return json(400, { erro: 'Remova dados identificadores (CPF) da ação.' });
      const r = await pool.query('SELECT dados FROM axis_casos WHERE id = $1 AND company_id = $2', [casoId, co.id]);
      if (!r.rows.length) return json(404, { erro: 'Caso não encontrado.' });
      const caso = typeof r.rows[0].dados === 'string' ? JSON.parse(r.rows[0].dados) : r.rows[0].dados;
      const acao = { data: new Date().toISOString(), autor: String(autor || 'RH').slice(0, 60), descricao: String(descricao).trim() };
      caso.acoes_realizadas = caso.acoes_realizadas || [];
      caso.acoes_realizadas.unshift(acao);
      caso.atualizado_em = acao.data;
      await pool.query('UPDATE axis_casos SET dados = $1, updated_at = NOW() WHERE id = $2 AND company_id = $3', [JSON.stringify(caso), casoId, co.id]);
      return json(201, { ok: true, acao });
    } catch (e) { console.error('[casos/acoes]', e.message); return json(500, { erro: 'Erro interno.' }); }
  }

  // GET /api/axia/casos/:id?token=T → detalhe
  if (req.method === 'GET' && casoIdMatch) {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const r = await pool.query('SELECT dados FROM axis_casos WHERE id = $1 AND company_id = $2', [casoIdMatch[1], co.id]);
      if (!r.rows.length) return json(404, { erro: 'Caso não encontrado.' });
      let caso = typeof r.rows[0].dados === 'string' ? JSON.parse(r.rows[0].dados) : r.rows[0].dados;
      caso = mascararCasoTeor(caso, await isApuracaoUnlocked(params.get('token')));
      return json(200, { ok: true, caso });
    } catch (e) { console.error('[casos/get]', e.message); return json(500, { erro: 'Erro interno.' }); }
  }

  // PUT /api/axia/casos/:id?token=T → atualiza status/etapas/responsável/encaminhamento
  if (req.method === 'PUT' && casoIdMatch) {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const casoId = casoIdMatch[1];
    try {
      const body = await readBody(req);
      if (casoContemCPF(body.descricao) || casoContemCPF(body.responsavel))
        return json(400, { erro: 'Remova dados identificadores (CPF). O anonimato do colaborador deve ser preservado.' });
      const r = await pool.query('SELECT dados FROM axis_casos WHERE id = $1 AND company_id = $2', [casoId, co.id]);
      if (!r.rows.length) return json(404, { erro: 'Caso não encontrado.' });
      const caso = typeof r.rows[0].dados === 'string' ? JSON.parse(r.rows[0].dados) : r.rows[0].dados;

      // Atualização de etapa individual (toggle do detalhe)
      if (body.etapa) {
        caso.etapas = caso.etapas || {};
        caso.etapas[body.etapa] = !!body.etapa_valor;
      }
      if (body.etapas && typeof body.etapas === 'object') caso.etapas = { ...caso.etapas, ...body.etapas };

      ['titulo','descricao','responsavel','encaminhamento','encaminhamento_descricao','setor'].forEach(k => {
        if (body[k] !== undefined) caso[k] = body[k];
      });
      if (body.status && CASO_STATUS.includes(body.status)) caso.status = body.status;
      if (body.nivel_risco) caso.nivel_risco = Math.min(5, Math.max(1, parseInt(body.nivel_risco)));
      if (body.reincidencia !== undefined) caso.reincidencia = !!body.reincidencia;

      // data_encerramento: explícita do cliente, ou derivada do status.
      if (body.data_encerramento !== undefined && body.data_encerramento !== null) {
        caso.data_encerramento = body.data_encerramento;
      } else if (['resolvido','encerrado'].includes(caso.status)) {
        if (!caso.data_encerramento) caso.data_encerramento = new Date().toISOString();
      } else {
        caso.data_encerramento = null;
      }

      caso.atualizado_em = new Date().toISOString();
      await pool.query('UPDATE axis_casos SET dados = $1, updated_at = NOW() WHERE id = $2 AND company_id = $3', [JSON.stringify(caso), casoId, co.id]);
      return json(200, { ok: true, caso });
    } catch (e) { console.error('[casos/update]', e.message); return json(500, { erro: 'Erro interno.' }); }
  }

  // ── PATCH /api/axia/escuta-ativa/conversa/:id ── inativar
  // DELETE /api/axia/escuta-ativa/conversa/:id ── excluir permanentemente
  const escutaConvMatch = url.match(/^\/api\/axia\/escuta-ativa\/conversa\/([\w-]+)$/);
  if (escutaConvMatch) {
    const convId = escutaConvMatch[1];
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sess\u00e3o inv\u00e1lida.' });
    if (req.method === 'PATCH') {
      const body = await readBody(req);
      const { status } = body;
      if (!['aberta','em_andamento','encerrada','encaminhada','inativa'].includes(status))
        return json(400, { ok: false, error: 'Status inv\u00e1lido.' });
      await pool.query(
        `UPDATE conversas_escuta_ativa SET status = $1 WHERE id = $2 AND empresa_id = $3`,
        [status, convId, co.id]
      );
      return json(200, { ok: true });
    }
    if (req.method === 'DELETE') {
      await pool.query(
        `DELETE FROM conversas_escuta_ativa WHERE id = $1 AND empresa_id = $2`,
        [convId, co.id]
      );
      return json(200, { ok: true });
    }
  }

  // ── GET /api/axia/escuta-ativa/conversas?token=T ───────
  // Retorna contagens + lista de conversas + temas para o portal da empresa.
  if (req.method !== 'POST' && url === '/api/axia/escuta-ativa/conversas') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sess\u00e3o inv\u00e1lida.' });
    try {
      const rows = await pool.query(
        `SELECT id, codigo_anonimo, setor, status, iniciada_em,
                nivel_risco, temas_identificados, flag_assedio,
                identificado, nome_colaborador, telefone_colaborador
         FROM conversas_escuta_ativa
         WHERE empresa_id = $1
         ORDER BY iniciada_em DESC`,
        [co.id]
      );
      const conversas = rows.rows;
      const total      = conversas.length;
      const abertas    = conversas.filter(c => c.status === 'aberta').length;
      const andamento  = conversas.filter(c => c.status === 'em_andamento').length;
      const encerradas = conversas.filter(c => c.status === 'encerrada').length;
      const encaminhadas = conversas.filter(c => c.status === 'encaminhada').length;
      const temaCounts = {};
      conversas.forEach(c => {
        (c.temas_identificados || []).forEach(t => { temaCounts[t] = (temaCounts[t] || 0) + 1; });
      });
      const temas = Object.entries(temaCounts)
        .sort((a, b) => b[1] - a[1]).slice(0, 5)
        .map(([tema, qtd]) => ({ tema, qtd }));
      const lista = conversas.map(c => ({
        id: c.id,
        codigo: c.codigo_anonimo,
        setor: c.setor || '\u2014',
        status: c.status,
        data: new Date(c.iniciada_em).toLocaleDateString('pt-BR'),
        nivel_risco: c.nivel_risco,
        flag_assedio: c.flag_assedio,
        identificado: c.identificado,
        nome: c.identificado ? c.nome_colaborador : null,
        telefone: c.identificado ? c.telefone_colaborador : null
      }));
      // Calcula ISEP a partir de conversas com nivel_risco definido
      const comRisco = conversas.filter(c => c.nivel_risco);
      const isep_score = comRisco.length === 0 ? null :
        Math.round((comRisco.reduce((s, c) => s + c.nivel_risco, 0) / comRisco.length) * 20);
      const isep_base  = comRisco.length;
      return json(200, { ok: true, total, abertas, andamento, encerradas, encaminhadas, temas, conversas: lista, isep_score, isep_base });
    } catch (err) {
      console.error('[escuta-ativa/conversas] Erro:', err.message);
      return json(500, { erro: 'Erro interno.' });
    }
  }

  // ── GET /api/axia/escuta-ativa/link?token=T ──────────────────
  // Retorna o link do colaborador para o módulo Escuta Ativa.
  // Gera o codigo_publico lazily (mesmo código do canal de denúncias).
  if (url === '/api/axia/escuta-ativa/link') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      let codeResult = await pool.query(
        'SELECT codigo_publico FROM axis_company_codes WHERE company_id = $1', [co.id]
      );
      let codigo = codeResult.rows[0]?.codigo_publico;
      if (!codigo) {
        codigo = crypto.randomBytes(5).toString('hex').toUpperCase();
        await pool.query(
          'INSERT INTO axis_company_codes (company_id, codigo_publico) VALUES ($1, $2) ON CONFLICT (company_id) DO NOTHING',
          [co.id, codigo]
        );
      }
      const link = `${SERVER_URL}/escuta-ativa?c=${codigo}`;
      return json(200, { ok: true, link, codigo });
    } catch (err) {
      console.error('[escuta-ativa/link] Erro:', err.message);
      return json(500, { erro: 'Erro interno.' });
    }
  }

  // ══ CONVITE COM CÓDIGO — rotas públicas ══════════════════════════
  // Servem os dois módulos protegidos hoje: 'diagnostico' e 'disc'.

  // ── GET /api/convite/status?modulo=&t=TOKEN ────────────────────
  // A página pergunta se precisa de código antes de mostrar qualquer
  // pergunta. Devolve só o e-mail mascarado, nunca o e-mail inteiro.
  if (req.method === 'GET' && url === '/api/convite/status') {
    const modulo = conviteModulo(params.get('modulo'));
    const t = (params.get('t') || '').trim();
    if (!t) return json(400, { ok: false, error: 'Link inválido.' });
    try {
      const info = await conviteInfo(modulo, t);
      if (!info) return json(404, { ok: false, error: 'Link não encontrado ou expirado.' });
      const exige = info.exige_codigo === true && !!info.email;
      await conviteRegistrar(modulo, t, 'link_aberto', req, exige ? 'protegido' : 'sem código');
      return json(200, {
        ok: true, exige_codigo: exige, nome: info.nome || '',
        email_mascarado: exige ? conviteMascararEmail(info.email) : '',
        autenticado: exige ? conviteSessaoValida(modulo, t, conviteSessaoDaReq(req, null, params)) : true
      });
    } catch (err) {
      console.error('[convite/status]', err.message);
      return json(500, { ok: false, error: 'Erro interno.' });
    }
  }

  // ── POST /api/convite/codigo — envia o código de 6 dígitos ─────
  if (req.method === 'POST' && url === '/api/convite/codigo') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'convite_cod', 12, 3600000))
      return json(429, { ok: false, error: 'Muitas tentativas. Aguarde alguns minutos.' });
    try {
      const b = await readBody(req);
      const modulo = conviteModulo(b.modulo);
      const t = String(b.t || '').trim();
      if (!t) return json(400, { ok: false, error: 'Link inválido.' });
      const info = await conviteInfo(modulo, t);
      if (!info) return json(404, { ok: false, error: 'Link não encontrado ou expirado.' });
      if (!info.exige_codigo || !info.email)
        return json(200, { ok: true, dispensado: true });

      // Trava por convite: impede usar o link de alguém para inundar o
      // e-mail dessa pessoa a partir de vários IPs.
      const recentes = await pool.query(
        `SELECT COUNT(*)::int AS n FROM axis_convite_codigos
          WHERE modulo = $1 AND token = $2 AND created_at > NOW() - INTERVAL '10 minutes'`, [modulo, t]);
      if (recentes.rows[0].n >= 3)
        return json(429, { ok: false, error: 'Já enviamos alguns códigos agora há pouco. Verifique a caixa de entrada e o spam.' });

      const codigo = conviteGerarCodigo();
      await pool.query(
        `INSERT INTO axis_convite_codigos (modulo, token, codigo_hash, expira_em)
         VALUES ($1, $2, $3, NOW() + make_interval(mins => $4::int))`,
        [modulo, t, conviteHashCodigo(modulo, t, codigo), String(CONVITE_CODIGO_MIN)]);

      // Cada módulo se apresenta pelo próprio nome: o e-mail de código
      // chega antes de qualquer tela, e é por ele que a pessoa entende o
      // que veio responder.
      const TITULOS = {
        diagnostico: 'o Mapeamento de Riscos Psicossociais',
        disc:        'a sua Avaliação DISC',
        ancora:      'a sua Âncora Profissional'
      };
      const titulo = TITULOS[modulo] || TITULOS.diagnostico;
      try {
        await sendEmail({
          to: info.email, toName: info.nome || '',
          subject: 'Seu código de acesso — AXIS',
          html: conviteEmailCodigo({ nome: info.nome, codigo, titulo }),
          config: loadEmailConfig()
        });
      } catch (e) {
        console.error('[convite/codigo email]', e.message);
        return json(502, { ok: false, error: 'Não consegui enviar o e-mail agora. Tente de novo em instantes.' });
      }
      await conviteRegistrar(modulo, t, 'codigo_enviado', req, conviteMascararEmail(info.email));
      return json(200, { ok: true, email_mascarado: conviteMascararEmail(info.email), validade_min: CONVITE_CODIGO_MIN });
    } catch (err) {
      console.error('[convite/codigo]', err.message);
      return json(500, { ok: false, error: 'Erro interno.' });
    }
  }

  // ── POST /api/convite/validar — confere o código ───────────────
  if (req.method === 'POST' && url === '/api/convite/validar') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'convite_val', 30, 3600000))
      return json(429, { ok: false, error: 'Muitas tentativas. Aguarde alguns minutos.' });
    try {
      const b = await readBody(req);
      const modulo = conviteModulo(b.modulo);
      const t = String(b.t || '').trim();
      const codigo = String(b.codigo || '').replace(/[^0-9]/g, '');
      if (!t || codigo.length !== 6) return json(400, { ok: false, error: 'Digite os 6 dígitos do código.' });

      const r = await pool.query(
        `SELECT id, codigo_hash, tentativas FROM axis_convite_codigos
          WHERE modulo = $1 AND token = $2 AND usado_em IS NULL AND expira_em > NOW()
          ORDER BY id DESC LIMIT 1`, [modulo, t]);
      if (!r.rows.length) {
        await conviteRegistrar(modulo, t, 'codigo_expirado', req);
        return json(410, { ok: false, error: 'O código expirou. Peça um novo.' });
      }
      const linha = r.rows[0];
      if (linha.tentativas >= CONVITE_MAX_TENT) {
        await conviteRegistrar(modulo, t, 'codigo_bloqueado', req);
        return json(429, { ok: false, error: 'Código bloqueado por excesso de tentativas. Peça um novo.' });
      }
      const esperado = Buffer.from(linha.codigo_hash);
      const recebido = Buffer.from(conviteHashCodigo(modulo, t, codigo));
      const bate = esperado.length === recebido.length && crypto.timingSafeEqual(esperado, recebido);
      if (!bate) {
        await pool.query('UPDATE axis_convite_codigos SET tentativas = tentativas + 1 WHERE id = $1', [linha.id]);
        await conviteRegistrar(modulo, t, 'codigo_errado', req, 'tentativa ' + (linha.tentativas + 1));
        return json(401, { ok: false, error: 'Código incorreto.', restantes: Math.max(0, CONVITE_MAX_TENT - linha.tentativas - 1) });
      }
      await pool.query('UPDATE axis_convite_codigos SET usado_em = NOW() WHERE id = $1', [linha.id]);
      await conviteRegistrar(modulo, t, 'autenticado', req);
      return json(200, { ok: true, sessao: conviteAssinarSessao(modulo, t), horas: CONVITE_SESSAO_HORAS });
    } catch (err) {
      console.error('[convite/validar]', err.message);
      return json(500, { ok: false, error: 'Erro interno.' });
    }
  }

  // ── POST /api/convite/exigir — liga ou desliga o código ────────
  // Escape para quando o e-mail da pessoa não chega: a consultora libera
  // aquele convite específico, e a auditoria registra que foi liberado.
  if (req.method === 'POST' && url === '/api/convite/exigir') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      const modulo = conviteModulo(b.modulo);
      const t = String(b.t || '').trim();
      const exigir = b.exigir === true;
      if (!t) return json(400, { ok: false, error: 'Informe o token do convite.' });
      const tabela = modulo === 'disc' ? 'axis_disc_convites'
                   : modulo === 'ancora' ? 'axis_ancora_convites' : 'axis_diag_convites';
      const r = await pool.query(
        `UPDATE ${tabela} SET exige_codigo = $1 WHERE token = $2 RETURNING token`, [exigir, t]);
      if (!r.rows.length) return json(404, { ok: false, error: 'Convite não encontrado.' });
      await conviteRegistrar(modulo, t, exigir ? 'codigo_exigido' : 'codigo_dispensado', req, 'pela consultoria');
      return json(200, { ok: true, exige_codigo: exigir });
    } catch (err) {
      console.error('[convite/exigir]', err.message);
      return json(500, { ok: false, error: 'Erro interno.' });
    }
  }

  // ── GET /api/convite/auditoria?modulo=&t= (consultora) ─────────
  // Linha do tempo do convite para o relatório de evidências.
  if (req.method === 'GET' && url === '/api/convite/auditoria') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const modulo = conviteModulo(params.get('modulo'));
    const t = (params.get('t') || '').trim();
    if (!t) return json(400, { ok: false, error: 'Informe o token do convite.' });
    try {
      const r = await pool.query(
        `SELECT evento, detalhe, ip, user_agent, created_at FROM axis_convite_auditoria
          WHERE modulo = $1 AND token = $2 ORDER BY id ASC`, [modulo, t]);
      return json(200, { ok: true, eventos: r.rows });
    } catch (err) {
      console.error('[convite/auditoria]', err.message);
      return json(500, { ok: false, error: 'Erro interno.' });
    }
  }

  // ══ DIAGNÓSTICO NR-1 — link enviado ao cliente ═══════════════════
  // Fluxo: o portal cria um convite → manda o link pro cliente → o cliente
  // responde no celular → o resultado aparece SÓ no portal.

  // ── Página pública do respondente ──────────────────────────────
  // /diagnostico-gratuito é o link fixo da bio: a mesma página, que cria o
  // próprio convite quando a pessoa preenche o cadastro.
  if (url === '/diagnostico' || url.startsWith('/diagnostico?') ||
      url === '/diagnostico-gratuito' || url.startsWith('/diagnostico-gratuito?')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'diagnostico-responder.html')).pipe(res);
    return;
  }

  // ── GET /api/diagnostico/formulario-publico (público) ──────────
  // Link gratuito: as perguntas saem antes de qualquer cadastro. Só texto,
  // nenhuma fórmula nem recomendação.
  if (url === '/api/diagnostico/formulario-publico') {
    return json(200, {
      ok: true, opcoes: DIAG_OPCOES,
      fatores: DIAG_FATORES.map(f => ({ nome: f.nome, perguntas: f.perguntas }))
    });
  }

  // ── POST /api/diagnostico/publico (público) ────────────────────
  // Link gratuito: a pessoa responde primeiro e se cadastra no fim. Este
  // POST recebe as respostas e o cadastro juntos e grava convite e resposta
  // de uma vez, na conta da Axis. Devolve só { ok:true }: o resultado fica no
  // painel e também volta nesta resposta, para a tela de resultado.
  if (req.method === 'POST' && url === '/api/diagnostico/publico') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'diag_pub', 10, 3600000))
      return json(429, { ok: false, error: 'Muitas tentativas. Tente novamente mais tarde.' });
    try {
      const b = await readBody(req);
      const empresa  = String(b.empresa || '').trim().slice(0, 160);
      const nome     = String(b.respondente || '').trim().slice(0, 120);
      const cargo    = String(b.cargo || '').trim().slice(0, 120);
      const email    = String(b.email || '').trim().slice(0, 160);
      const whatsapp = String(b.whatsapp || '').replace(/[^0-9]/g, '').slice(0, 15);
      if (!nome)    return json(400, { ok: false, error: 'Informe o seu nome.' });
      if (!empresa) return json(400, { ok: false, error: 'Informe o nome da empresa.' });
      if (whatsapp.length < 10) return json(400, { ok: false, error: 'Informe um WhatsApp com DDD.' });
      const d = await loadData();
      const dona = (d.axiaCompanies || []).find(c => c.email === AXIS_EMPRESA_EMAIL) || (d.axiaCompanies || [])[0];
      if (!dona) return json(500, { ok: false, error: 'Diagnóstico indisponível no momento.' });
      let calc;
      try { calc = diagCalcular(b.respostas); }
      catch (e) { return json(400, { ok: false, error: 'Responda todas as perguntas antes de enviar.' }); }

      const id = diagId(), tk = diagToken();
      const cx = await pool.connect();
      try {
        await cx.query('BEGIN');
        await cx.query(
          `INSERT INTO axis_diag_convites (id, company_id, token, empresa_alvo, respondente, cargo, email, whatsapp,
                                          origem, exige_codigo, status, respondido_em)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'publico', false, 'respondido', NOW())`,
          [id, dona.id, tk, empresa, nome, cargo || null, email || null, whatsapp]
        );
        await cx.query(
          `INSERT INTO axis_diag_respostas (id, convite_id, company_id, respostas_json, fatores_json, pct, nivel, versao_protocolo)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [diagId(), id, dona.id, JSON.stringify(b.respostas),
           JSON.stringify(calc.fatores), calc.pct, calc.nivel, DIAG_VERSAO]
        );
        await cx.query('COMMIT');
      } catch (e) {
        await cx.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        cx.release();
      }
      await conviteRegistrar('diagnostico', tk, 'respondido', req, 'link gratuito');
      diagAvisarGratuito({ empresa_alvo: empresa, respondente: nome, cargo, email, whatsapp }, calc);
      // No link gratuito o resultado aparece na tela logo depois do cadastro,
      // no mesmo formato do relatório do app: geral, 6 fatores e as 3
      // recomendações dos fatores de maior risco.
      const top3 = [...calc.fatores].sort((a, b) => b.pct - a.pct).slice(0, 3).map(f => ({
        nome: f.nome, pct: f.pct, nivel: f.nivel,
        texto: (DIAG_RECS[f.id] || {})[diagPrioridade(f.nivel)] || ''
      }));
      return json(200, {
        ok: true,
        resultado: {
          empresa, pct: calc.pct, nivel: calc.nivel,
          fatores: calc.fatores.map(f => ({ nome: f.nome, pct: f.pct, nivel: f.nivel })),
          recomendacoes: top3
        }
      });
    } catch (err) {
      console.error('[diagnostico/publico]', err.message);
      return json(500, { ok: false, error: 'Não foi possível enviar agora. Tente novamente.' });
    }
  }

  // ── GET /api/diagnostico/formulario?t=TOKEN (público) ──────────
  // Entrega as perguntas. Nenhum dado de resultado sai por aqui.
  if (url === '/api/diagnostico/formulario') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'diag_form', 60, 3600000))
      return json(429, { ok: false, error: 'Muitas tentativas. Tente novamente mais tarde.' });
    const t = params.get('t') || '';
    if (!t) return json(400, { ok: false, error: 'Link inválido.' });
    try {
      const r = await pool.query(
        'SELECT empresa_alvo, respondente, cargo, email, status, liberado FROM axis_diag_convites WHERE token = $1', [t]
      );
      if (r.rows.length === 0) return json(404, { ok: false, error: 'Link não encontrado ou expirado.' });
      const porta = await conviteAutorizado('diagnostico', t, req, null, params);
      if (!porta.ok) return json(porta.code, { ok: false, error: porta.erro, precisa_codigo: porta.precisa_codigo === true });
      const c = r.rows[0];
      return json(200, {
        ok: true,
        // 'excluido' se comporta como pendente para quem está com a página
        // aberta: a pessoa termina e o envio é gravado do mesmo jeito.
        status: c.status === 'excluido' ? 'pendente' : c.status,
        liberado: c.liberado === true,
        empresa_alvo: c.empresa_alvo,
        respondente: c.respondente || '',
        cargo: c.cargo || '',
        email: c.email || '',
        opcoes: DIAG_OPCOES,
        fatores: DIAG_FATORES.map(f => ({ nome: f.nome, perguntas: f.perguntas }))
      });
    } catch (err) {
      console.error('[diagnostico/formulario]', err.message);
      return json(500, { ok: false, error: 'Erro interno.' });
    }
  }

  // ── POST /api/diagnostico/responder (público) ──────────────────
  // 🔒 Devolve apenas { ok:true }. O cálculo roda no servidor e o
  // resultado não trafega de volta: quem responde não vê o diagnóstico.
  if (req.method === 'POST' && url === '/api/diagnostico/responder') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'diag_resp', 20, 3600000))
      return json(429, { ok: false, error: 'Limite de envios atingido.' });
    try {
      const corpo = await readBody(req);
      const { t, respostas, respondente, cargo, email } = corpo;
      if (!t) return json(400, { ok: false, error: 'Link inválido.' });
      const porta = await conviteAutorizado('diagnostico', t, req, corpo, params);
      if (!porta.ok) return json(porta.code, { ok: false, error: porta.erro, precisa_codigo: porta.precisa_codigo === true });

      const r = await pool.query(
        'SELECT id, company_id, status, origem, empresa_alvo, respondente, cargo, email, whatsapp FROM axis_diag_convites WHERE token = $1', [t]
      );
      if (r.rows.length === 0) return json(404, { ok: false, error: 'Link não encontrado ou expirado.' });
      const conv = r.rows[0];
      if (conv.status === 'respondido')
        return json(409, { ok: false, error: 'Este diagnóstico já foi respondido.' });
      // status 'excluido' segue aceito de propósito: a resposta de quem já
      // estava respondendo não pode ser perdida por um clique em Excluir.

      let calc;
      try { calc = diagCalcular(respostas); }
      catch (e) { return json(400, { ok: false, error: 'Responda todas as perguntas antes de enviar.' }); }

      const cx = await pool.connect();
      try {
        await cx.query('BEGIN');
        await cx.query(
        `INSERT INTO axis_diag_respostas (id, convite_id, company_id, respostas_json, fatores_json, pct, nivel, versao_protocolo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [diagId(), conv.id, conv.company_id, JSON.stringify(respostas),
         JSON.stringify(calc.fatores), calc.pct, calc.nivel, DIAG_VERSAO]
      );
        await cx.query(
        `UPDATE axis_diag_convites
            SET status = 'respondido', respondido_em = NOW(),
                respondente = COALESCE(NULLIF($2, ''), respondente),
                cargo       = COALESCE(NULLIF($3, ''), cargo),
                email       = COALESCE(NULLIF($4, ''), email)
          WHERE id = $1`,
        [conv.id, (respondente || '').trim().slice(0, 120), (cargo || '').trim().slice(0, 120),
         (email || '').trim().slice(0, 160)]
        );
        await cx.query('COMMIT');
      } catch (e) {
        await cx.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        cx.release();
      }

      await conviteRegistrar('diagnostico', t, 'respondido', req);

      if (conv.origem === 'publico') diagAvisarGratuito(conv, calc);
      return json(200, { ok: true });
    } catch (err) {
      console.error('[diagnostico/responder]', err.message);
      return json(500, { ok: false, error: 'Erro ao enviar as respostas.' });
    }
  }

  // ── Sessão de consultoria para o Diagnóstico ───────────────────
  // 🔒 Recusa dois casos que getAxiaSession aceitaria:
  //   1. token de vitrine (link público do cartão de visita), que entra na
  //      conta da Axis e leria a lista de prospects;
  //   2. empresa de plano 'diagnostico' (conta de prospecção), que responde
  //      o diagnóstico mas NUNCA pode ver o próprio resultado.
  async function diagSessaoConsultoria(token) {
    const co = await getAxiaSession(token);
    if (!co) return null;
    const d = await loadData();
    if ((d.axiaShowcaseTokens || {})[token]) return null;
    if (co.plan === 'diagnostico') return null;
    return co;
  }

  // ── POST /api/axia/diagnostico/auto?token=T ────────────────────
  // Conta de prospecção pedindo o próprio questionário de dentro do portal.
  // Não devolve resultado nenhum, só o link do formulário.
  if (req.method === 'POST' && url === '/api/axia/diagnostico/auto') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    if (co.plan !== 'diagnostico')
      return json(403, { ok: false, error: 'Disponível apenas em contas de diagnóstico.' });
    try {
      const body = await readBody(req);
      // Reaproveita um convite pendente: quem abandona no meio e volta
      // continua no mesmo, em vez de deixar convite órfão a cada clique.
      const pend = await pool.query(
        `SELECT token FROM axis_diag_convites
          WHERE company_id = $1 AND status = 'pendente'
          ORDER BY created_at DESC LIMIT 1`, [co.id]
      );
      if (pend.rows.length)
        return json(200, { ok: true, link: `${SERVER_URL}/diagnostico?t=${pend.rows[0].token}&p=1` });

      const id = diagId(), tk = diagToken();
      await pool.query(
        `INSERT INTO axis_diag_convites (id, company_id, token, empresa_alvo, respondente, cargo, email, origem)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'prospect')`,
        [id, co.id, tk, co.name || 'Empresa',
         (body.respondente || '').trim().slice(0, 120) || null,
         (body.cargo || '').trim().slice(0, 120) || null,
         co.email || null]
      );
      return json(200, { ok: true, link: `${SERVER_URL}/diagnostico?t=${tk}&p=1` });
    } catch (err) {
      console.error('[axia/diagnostico/auto]', err.message);
      return json(500, { ok: false, error: 'Erro ao abrir o diagnóstico.' });
    }
  }

  // ── POST /api/axia/admin/diagnostico-convite ───────────────────
  // Link avulso: manda o diagnóstico para alguém que ainda não tem conta
  // no portal. Fica na conta da Axis, então aparece na mesma lista.
  if (req.method === 'POST' && url === '/api/axia/admin/diagnostico-convite') {
    if (!requireAdminAuth(req)) return json(401, { ok: false, error: 'Não autorizado.' });
    try {
      const body = await readBody(req);
      const empresaAlvo = (body.empresa_alvo || '').trim().slice(0, 160);
      if (!empresaAlvo) return json(400, { ok: false, error: 'Informe o nome da empresa avaliada.' });
      const d = await loadData();
      const dona = (d.axiaCompanies || []).find(c => c.email === AXIS_EMPRESA_EMAIL) || (d.axiaCompanies || [])[0];
      if (!dona) return json(400, { ok: false, error: 'Nenhuma empresa cadastrada para receber o diagnóstico.' });
      const id = diagId(), tk = diagToken();
      await pool.query(
        `INSERT INTO axis_diag_convites (id, company_id, token, empresa_alvo, respondente, cargo, email, origem, exige_codigo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'link', $8)`,
        [id, dona.id, tk, empresaAlvo,
         (body.respondente || '').trim().slice(0, 120) || null,
         (body.cargo || '').trim().slice(0, 120) || null,
         (body.email || '').trim().slice(0, 160) || null,
         // Sem e-mail não há para onde mandar o código: o link segue aberto.
         !!(body.email || '').trim()]
      );
      return json(200, { ok: true, id, link: `${SERVER_URL}/diagnostico?t=${tk}` });
    } catch (err) {
      console.error('[admin/diagnostico-convite]', err.message);
      return json(500, { ok: false, error: 'Erro ao gerar o link.' });
    }
  }

  // ── POST /api/axia/admin/relatorio-renomear ────────────────────
  // Corrige o título de um documento já anexado, sem reenviar o PDF.
  if (req.method === 'POST' && url === '/api/axia/admin/relatorio-renomear') {
    if (!requireAdminAuth(req)) return json(401, { ok: false, error: 'Não autorizado.' });
    try {
      const { id, titulo, tipo } = await readBody(req);
      const novoTitulo = (titulo || '').trim().slice(0, 160);
      if (!novoTitulo) return json(400, { ok: false, error: 'Informe o novo título.' });
      if (tipo && !REL_TIPOS[tipo]) return json(400, { ok: false, error: 'Tipo de documento inválido.' });
      const r = tipo
        ? await pool.query('UPDATE axia_relatorios SET titulo = $2, tipo = $3 WHERE id = $1 RETURNING id, titulo, tipo', [id || '', novoTitulo, tipo])
        : await pool.query('UPDATE axia_relatorios SET titulo = $2 WHERE id = $1 RETURNING id, titulo, tipo', [id || '', novoTitulo]);
      if (r.rows.length === 0) return json(404, { ok: false, error: 'Documento não encontrado.' });
      return json(200, { ok: true, documento: r.rows[0] });
    } catch (err) {
      console.error('[admin/relatorio-renomear]', err.message);
      return json(500, { ok: false, error: 'Erro ao renomear.' });
    }
  }

  // ── POST /api/axia/admin/diagnostico-plano ─────────────────────
  // Gera o plano de ação da empresa a partir de um diagnóstico respondido:
  // uma ação por fator, da maior para a menor pontuação de risco.
  if (req.method === 'POST' && url === '/api/axia/admin/diagnostico-plano') {
    if (!requireAdminAuth(req)) return json(401, { ok: false, error: 'Não autorizado.' });
    try {
      const { id, companyId } = await readBody(req);
      if (!companyId) return json(400, { ok: false, error: 'Escolha a empresa que vai receber o plano.' });
      const r = await pool.query(
        `SELECT c.empresa_alvo, x.fatores_json
           FROM axis_diag_convites c
           LEFT JOIN axis_diag_respostas x ON x.convite_id = c.id
          WHERE c.id = $1`, [id || '']
      );
      if (r.rows.length === 0) return json(404, { ok: false, error: 'Diagnóstico não encontrado.' });
      if (!r.rows[0].fatores_json) return json(409, { ok: false, error: 'Este diagnóstico ainda não foi respondido.' });
      const fatores = typeof r.rows[0].fatores_json === 'string'
        ? JSON.parse(r.rows[0].fatores_json) : r.rows[0].fatores_json;

      const d = await loadData();
      const empresa = (d.axiaCompanies || []).find(c => c.id === companyId);
      if (!empresa) return json(404, { ok: false, error: 'Empresa não encontrada.' });
      if (!d.axiaActionPlans) d.axiaActionPlans = [];

      // Gerar de novo substitui o que veio deste mesmo diagnóstico, em vez de
      // duplicar as linhas. O que a consultora criou à mão fica intacto.
      const origem = 'diagnostico:' + id;
      const antes = d.axiaActionPlans.length;
      d.axiaActionPlans = d.axiaActionPlans.filter(p => !(p.companyId === companyId && p.origem === origem));
      const substituidas = antes - d.axiaActionPlans.length;

      const ordenados = [...fatores].sort((a, b) => b.pct - a.pct);
      ordenados.forEach((f, i) => {
        const prior = diagPrioridade(f.nivel);
        d.axiaActionPlans.push({
          id: `ap_${Date.now()}_${i}`,
          companyId,
          origem,
          risco: `${f.nome} (${f.pct}%, ${f.nivel})`,
          rec: (DIAG_RECS[f.id] || {})[prior] || '',
          prior,
          prazo: diagPrazo(prior),
          resp: '',
          status: 'pendente'
        });
      });
      await saveData(d);
      return json(200, {
        ok: true, criadas: ordenados.length, substituidas,
        empresa: empresa.name, avaliada: r.rows[0].empresa_alvo
      });
    } catch (err) {
      console.error('[admin/diagnostico-plano]', err.message);
      return json(500, { ok: false, error: 'Erro ao gerar o plano de ação.' });
    }
  }

  // ── POST /api/axia/admin/diagnostico-liberar ───────────────────
  // Libera (ou tira) a visualização do resultado para quem respondeu.
  // Fechado por padrão: o diagnóstico é entregue pela consultoria.
  if (req.method === 'POST' && url === '/api/axia/admin/diagnostico-liberar') {
    if (!requireAdminAuth(req)) return json(401, { ok: false, error: 'Não autorizado.' });
    try {
      const { id, liberado } = await readBody(req);
      const r = await pool.query(
        'UPDATE axis_diag_convites SET liberado = $2 WHERE id = $1 RETURNING token, liberado',
        [id || '', liberado === true]
      );
      if (r.rows.length === 0) return json(404, { ok: false, error: 'Diagnóstico não encontrado.' });
      return json(200, {
        ok: true,
        liberado: r.rows[0].liberado === true,
        link: `${SERVER_URL}/diagnostico?t=${r.rows[0].token}`
      });
    } catch (err) {
      console.error('[admin/diagnostico-liberar]', err.message);
      return json(500, { ok: false, error: 'Erro ao liberar o resultado.' });
    }
  }

  // ── GET /api/diagnostico/resultado?t=TOKEN (público) ───────────
  // 🔒 Só responde quando a consultoria liberou aquele diagnóstico.
  // Sem liberação devolve 403, e não um resultado vazio, para não haver
  // caminho lateral até a nota.
  if (url === '/api/diagnostico/resultado') {
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'diag_res_pub', 60, 3600000))
      return json(429, { ok: false, error: 'Muitas tentativas. Tente novamente mais tarde.' });
    const t = params.get('t') || '';
    if (!t) return json(400, { ok: false, error: 'Link inválido.' });
    try {
      const r = await pool.query(
        `SELECT c.empresa_alvo, c.respondente, c.cargo, c.liberado, c.respondido_em,
                x.pct, x.nivel, x.fatores_json
           FROM axis_diag_convites c
           LEFT JOIN axis_diag_respostas x ON x.convite_id = c.id
          WHERE c.token = $1`, [t]
      );
      if (r.rows.length === 0) return json(404, { ok: false, error: 'Link não encontrado.' });
      const porta = await conviteAutorizado('diagnostico', t, req, null, params);
      if (!porta.ok) return json(porta.code, { ok: false, error: porta.erro, precisa_codigo: porta.precisa_codigo === true });
      const d = r.rows[0];
      if (d.liberado !== true) return json(403, { ok: false, error: 'Resultado ainda não liberado.' });
      if (d.pct === null) return json(409, { ok: false, error: 'Diagnóstico ainda não respondido.' });
      const fatores = typeof d.fatores_json === 'string' ? JSON.parse(d.fatores_json) : d.fatores_json;
      return json(200, {
        ok: true,
        empresa_alvo: d.empresa_alvo, respondente: d.respondente, cargo: d.cargo,
        respondido_em: d.respondido_em, pct: Number(d.pct), nivel: d.nivel, fatores
      });
    } catch (err) {
      console.error('[diagnostico/resultado]', err.message);
      return json(500, { ok: false, error: 'Erro ao carregar o resultado.' });
    }
  }

  // ── GET /api/axia/admin/diagnosticos (painel da consultora) ────
  // Lista os diagnósticos de TODAS as empresas. É por aqui que a Clau vê o
  // resultado dos prospects, sem precisar entrar no portal de cada um.
  if (url === '/api/axia/admin/diagnosticos') {
    if (!requireAdminAuth(req)) return json(401, { ok: false, error: 'Não autorizado.' });
    try {
      const r = await pool.query(
        `SELECT c.id, c.company_id, c.token, c.empresa_alvo, c.respondente, c.cargo, c.email, c.whatsapp, c.liberado,
                c.status, c.origem, c.created_at, c.respondido_em, r.pct, r.nivel
           FROM axis_diag_convites c
           LEFT JOIN axis_diag_respostas r ON r.convite_id = c.id
          WHERE c.status <> 'excluido'
          ORDER BY c.created_at DESC`
      );
      const d = await loadData();
      const nomes = {};
      (d.axiaCompanies || []).forEach(c => { nomes[c.id] = c.name; });
      const itens = r.rows.map(x => ({
        id: x.id, empresa_alvo: x.empresa_alvo, conta: nomes[x.company_id] || '—',
        respondente: x.respondente, cargo: x.cargo, email: x.email, whatsapp: x.whatsapp || '',
        status: x.status, origem: x.origem || 'portal', liberado: x.liberado === true,
        created_at: x.created_at, respondido_em: x.respondido_em,
        link: `${SERVER_URL}/diagnostico?t=${x.token}`,
        pct: x.pct === null ? null : Number(x.pct), nivel: x.nivel
      }));
      return json(200, { ok: true, itens });
    } catch (err) {
      console.error('[admin/diagnosticos]', err.message);
      return json(500, { ok: false, error: 'Erro ao carregar os diagnósticos.' });
    }
  }

  // ── GET /api/axia/admin/diagnostico?id=ID ──────────────────────
  if (url === '/api/axia/admin/diagnostico') {
    if (!requireAdminAuth(req)) return json(401, { ok: false, error: 'Não autorizado.' });
    try {
      const r = await pool.query(
        `SELECT c.empresa_alvo, c.respondente, c.cargo, c.email, c.origem,
                c.created_at, c.respondido_em, r.pct, r.nivel, r.fatores_json, r.versao_protocolo
           FROM axis_diag_convites c
           LEFT JOIN axis_diag_respostas r ON r.convite_id = c.id
          WHERE c.id = $1`, [params.get('id') || '']
      );
      if (r.rows.length === 0) return json(404, { ok: false, error: 'Diagnóstico não encontrado.' });
      const x = r.rows[0];
      if (x.pct === null) return json(409, { ok: false, error: 'Este diagnóstico ainda não foi respondido.' });
      const fatores = typeof x.fatores_json === 'string' ? JSON.parse(x.fatores_json) : x.fatores_json;
      return json(200, {
        ok: true,
        empresa_alvo: x.empresa_alvo, respondente: x.respondente, cargo: x.cargo, email: x.email,
        origem: x.origem || 'portal', criado_em: x.created_at, respondido_em: x.respondido_em,
        pct: Number(x.pct), nivel: x.nivel, fatores, versao: x.versao_protocolo
      });
    } catch (err) {
      console.error('[admin/diagnostico]', err.message);
      return json(500, { ok: false, error: 'Erro ao carregar o resultado.' });
    }
  }

  // ── POST /api/axia/admin/diagnostico-excluir ───────────────────
  if (req.method === 'POST' && url === '/api/axia/admin/diagnostico-excluir') {
    if (!requireAdminAuth(req)) return json(401, { ok: false, error: 'Não autorizado.' });
    try {
      const { id } = await readBody(req);
      // Marca em vez de apagar: se alguém estiver respondendo agora, o envio
      // ainda é gravado e o diagnóstico reaparece na lista como respondido.
      const del = await pool.query(
        "UPDATE axis_diag_convites SET status = 'excluido' WHERE id = $1 AND status <> 'excluido' RETURNING id", [id || '']);
      if (del.rows.length === 0) return json(404, { ok: false, error: 'Diagnóstico não encontrado.' });
      return json(200, { ok: true });
    } catch (err) {
      console.error('[admin/diagnostico-excluir]', err.message);
      return json(500, { ok: false, error: 'Erro ao excluir.' });
    }
  }

  // ── POST /api/axia/diagnostico/convite?token=T (portal) ────────
  if (req.method === 'POST' && url === '/api/axia/diagnostico/convite') {
    const co = await diagSessaoConsultoria(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const body = await readBody(req);
      const empresaAlvo = (body.empresa_alvo || '').trim().slice(0, 160);
      if (!empresaAlvo) return json(400, { ok: false, error: 'Informe o nome da empresa avaliada.' });
      const id = diagId(), tk = diagToken();
      await pool.query(
        `INSERT INTO axis_diag_convites (id, company_id, token, empresa_alvo, respondente, cargo, email, origem, exige_codigo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'portal', $8)`,
        [id, co.id, tk, empresaAlvo,
         (body.respondente || '').trim().slice(0, 120) || null,
         (body.cargo || '').trim().slice(0, 120) || null,
         (body.email || '').trim().slice(0, 160) || null,
         // Sem e-mail não há para onde mandar o código: o link segue aberto.
         !!(body.email || '').trim()]
      );
      return json(200, { ok: true, id, link: `${SERVER_URL}/diagnostico?t=${tk}` });
    } catch (err) {
      console.error('[axia/diagnostico/convite]', err.message);
      return json(500, { ok: false, error: 'Erro ao criar o diagnóstico.' });
    }
  }

  // ── GET /api/axia/diagnostico/lista?token=T (portal) ───────────
  if (url === '/api/axia/diagnostico/lista') {
    const co = await diagSessaoConsultoria(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const r = await pool.query(
        `SELECT c.id, c.token, c.empresa_alvo, c.respondente, c.cargo, c.email, c.status, c.origem,
                c.created_at, c.respondido_em, r.pct, r.nivel
           FROM axis_diag_convites c
           LEFT JOIN axis_diag_respostas r ON r.convite_id = c.id
          WHERE c.company_id = $1 AND c.status <> 'excluido'
          ORDER BY c.created_at DESC`,
        [co.id]
      );
      const itens = r.rows.map(x => ({
        id: x.id, empresa_alvo: x.empresa_alvo, respondente: x.respondente, cargo: x.cargo, email: x.email,
        status: x.status, origem: x.origem || 'portal', created_at: x.created_at, respondido_em: x.respondido_em,
        pct: x.pct === null ? null : Number(x.pct), nivel: x.nivel,
        link: `${SERVER_URL}/diagnostico?t=${x.token}`
      }));
      return json(200, { ok: true, itens });
    } catch (err) {
      console.error('[axia/diagnostico/lista]', err.message);
      return json(500, { ok: false, error: 'Erro ao carregar os diagnósticos.' });
    }
  }

  // ── GET /api/axia/diagnostico/resultado?token=T&id=ID (portal) ─
  // 🔒 O SELECT filtra por id E company_id: sem isso uma empresa logada
  // poderia ler o diagnóstico de outra só chutando o id.
  if (url === '/api/axia/diagnostico/resultado') {
    const co = await diagSessaoConsultoria(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const id = params.get('id') || '';
      const r = await pool.query(
        `SELECT c.empresa_alvo, c.respondente, c.cargo, c.email, c.created_at, c.respondido_em,
                r.pct, r.nivel, r.fatores_json, r.versao_protocolo
           FROM axis_diag_convites c
           LEFT JOIN axis_diag_respostas r ON r.convite_id = c.id
          WHERE c.id = $1 AND c.company_id = $2`,
        [id, co.id]
      );
      if (r.rows.length === 0) return json(404, { ok: false, error: 'Diagnóstico não encontrado.' });
      const x = r.rows[0];
      if (x.pct === null) return json(409, { ok: false, error: 'Este diagnóstico ainda não foi respondido.' });
      const fatores = typeof x.fatores_json === 'string' ? JSON.parse(x.fatores_json) : x.fatores_json;
      return json(200, {
        ok: true,
        empresa_alvo: x.empresa_alvo, respondente: x.respondente, cargo: x.cargo, email: x.email,
        criado_em: x.created_at, respondido_em: x.respondido_em,
        pct: Number(x.pct), nivel: x.nivel, fatores, versao: x.versao_protocolo
      });
    } catch (err) {
      console.error('[axia/diagnostico/resultado]', err.message);
      return json(500, { ok: false, error: 'Erro ao carregar o resultado.' });
    }
  }

  // ── POST /api/axia/diagnostico/excluir?token=T (portal) ────────
  if (req.method === 'POST' && url === '/api/axia/diagnostico/excluir') {
    const co = await diagSessaoConsultoria(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const { id } = await readBody(req);
      const del = await pool.query(
        "UPDATE axis_diag_convites SET status = 'excluido' WHERE id = $1 AND company_id = $2 AND status <> 'excluido' RETURNING id",
        [id || '', co.id]
      );
      if (del.rows.length === 0) return json(404, { ok: false, error: 'Diagnóstico não encontrado.' });
      return json(200, { ok: true });
    } catch (err) {
      console.error('[axia/diagnostico/excluir]', err.message);
      return json(500, { ok: false, error: 'Erro ao excluir.' });
    }
  }

  // ── GET /api/axia/burnout/link?token=T ────────────────────────
  // Retorna o link do colaborador para o Screening de Burnout (mesmo código público da empresa).
  if (url === '/api/axia/burnout/link') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      let codeResult = await pool.query(
        'SELECT codigo_publico FROM axis_company_codes WHERE company_id = $1', [co.id]
      );
      let codigo = codeResult.rows[0]?.codigo_publico;
      if (!codigo) {
        codigo = crypto.randomBytes(5).toString('hex').toUpperCase();
        await pool.query(
          'INSERT INTO axis_company_codes (company_id, codigo_publico) VALUES ($1, $2) ON CONFLICT (company_id) DO NOTHING',
          [co.id, codigo]
        );
      }
      const link = `${SERVER_URL}/screening-burnout?c=${codigo}`;
      return json(200, { ok: true, link, codigo });
    } catch (err) {
      console.error('[burnout/link] Erro:', err.message);
      return json(500, { erro: 'Erro interno.' });
    }
  }

  // ── GET /api/axia/burnout/mapa?token=T ─────────────────────────
  // Agrega as respostas reais do Screening de Burnout por setor + visão geral da empresa.
  if (url === '/api/axia/burnout/mapa') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const r = await pool.query(
        `SELECT setor, score_exaustao, score_despersonalizacao, score_realizacao, ibr_score
         FROM axis_burnout_respostas WHERE company_id = $1`,
        [co.id]
      );
      const rows = r.rows;
      const media = arr => arr.length ? arr.reduce((a, b) => a + Number(b), 0) / arr.length : 0;

      const geral = {
        exaustao:          media(rows.map(x => x.score_exaustao)),
        despersonalizacao: media(rows.map(x => x.score_despersonalizacao)),
        realizacao:        media(rows.map(x => x.score_realizacao)),
        ibr:               media(rows.map(x => x.ibr_score))
      };

      const setoresMap = {};
      for (const row of rows) {
        const s = row.setor || 'Não informado';
        (setoresMap[s] = setoresMap[s] || []).push(row);
      }
      const setores = Object.entries(setoresMap).map(([setor, arr]) => ({
        setor,
        exaustao:          media(arr.map(x => x.score_exaustao)),
        despersonalizacao: media(arr.map(x => x.score_despersonalizacao)),
        realizacao:        media(arr.map(x => x.score_realizacao)),
        ibr:               media(arr.map(x => x.ibr_score)),
        respostas:         arr.length
      })).sort((a, b) => b.ibr - a.ibr);

      return json(200, { ok: true, total: rows.length, geral, setores });
    } catch (err) {
      console.error('[burnout/mapa] Erro:', err.message);
      return json(500, { ok: false, error: 'Erro interno.' });
    }
  }

  // ══ INDICADORES DE SAÚDE ORGANIZACIONAL (ISO) ═══════════════════
  const ISO_COLUNAS = { absenteismo: 'absenteismo', horas_extras: 'horas_extras', turnover: 'turnover', afastamentos: 'afastamentos', presenteismo: 'presenteismo' };

  // Metas (ancoram nota=20 na escala oficial 0-100) — Protocolo de Mensuração v1.0
  const ISO_METAS = { absenteismo: 3, horas_extras: 12, turnover: 5, presenteismo: 5 };
  const ISO_PESOS = { absenteismo: 0.25, afastamentos: 0.25, turnover: 0.20, horas_extras: 0.15, presenteismo: 0.15 };

  function isoNotaAfastamentos(n) {
    if (n === null || n === undefined) return null;
    if (n <= 0) return 0;
    if (n === 1) return 40;
    if (n === 2) return 70;
    return 100;
  }
  function isoNotaLinear(valor, meta) {
    if (valor === null || valor === undefined) return null;
    return Math.min(100, (Number(valor) / meta) * 20);
  }
  function isoClassificar(score) {
    if (score <= 20) return 'Baixo';
    if (score <= 40) return 'Atenção';
    if (score <= 60) return 'Alerta';
    if (score <= 80) return 'Alto';
    return 'Emergencial';
  }
  // Calcula ISO (positivo) e ISO_ajustado (risco, usado no IGP) para um mês.
  // Componentes ausentes são excluídos e o peso é redistribuído proporcionalmente.
  function calcularISO(row) {
    const notas = {
      absenteismo: isoNotaLinear(row.absenteismo, ISO_METAS.absenteismo),
      horas_extras: isoNotaLinear(row.horas_extras, ISO_METAS.horas_extras),
      turnover: isoNotaLinear(row.turnover, ISO_METAS.turnover),
      presenteismo: isoNotaLinear(row.presenteismo, ISO_METAS.presenteismo),
      afastamentos: isoNotaAfastamentos(row.afastamentos)
    };
    let somaPonderada = 0, somaPesos = 0;
    for (const chave of Object.keys(ISO_PESOS)) {
      if (notas[chave] !== null) {
        somaPonderada += notas[chave] * ISO_PESOS[chave];
        somaPesos += ISO_PESOS[chave];
      }
    }
    if (somaPesos === 0) return { iso: null, isoAjustado: null, classificacao: null, completo: false };
    const isoAjustado = somaPonderada / somaPesos; // risco 0-100
    const iso = 100 - isoAjustado; // saúde 0-100
    return {
      iso: Math.round(iso * 10) / 10,
      isoAjustado: Math.round(isoAjustado * 10) / 10,
      classificacao: isoClassificar(isoAjustado),
      completo: somaPesos === 1
    };
  }

  // ── POST /api/axia/indicadores/salvar?token=T ──────────────────
  if (req.method === 'POST' && url === '/api/axia/indicadores/salvar') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const { mes, indicador, valor, observacao } = await readBody(req);
      const coluna = ISO_COLUNAS[indicador];
      if (!mes || !/^\d{4}-\d{2}$/.test(mes)) return json(400, { ok: false, error: 'Mês inválido. Use o formato AAAA-MM.' });
      if (!coluna) return json(400, { ok: false, error: 'Indicador inválido.' });
      const num = Number(String(valor).replace(',', '.'));
      if (isNaN(num)) return json(400, { ok: false, error: 'Valor inválido.' });

      await pool.query(
        `INSERT INTO axis_indicadores_saude (company_id, mes, ${coluna}, observacao)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (company_id, mes) DO UPDATE SET ${coluna} = $3, observacao = COALESCE($4, axis_indicadores_saude.observacao), updated_at = NOW()`,
        [co.id, mes, num, observacao || null]
      );
      json(200, { ok: true });
    } catch (e) {
      console.error('[indicadores/salvar]', e.message);
      json(500, { ok: false, error: 'Erro ao salvar indicador.' });
    }
    return;
  }

  // ── POST /api/axia/indicadores/importar-csv?token=T ────────────
  if (req.method === 'POST' && url === '/api/axia/indicadores/importar-csv') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const { csv } = await readBody(req);
      if (!csv || typeof csv !== 'string') return json(400, { ok: false, error: 'Arquivo CSV vazio ou inválido.' });

      const linhas = csv.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      let importadas = 0, erros = 0;
      for (const linha of linhas) {
        const partes = linha.split(';').map(p => p.trim());
        if (partes.length < 5) { erros++; continue; }
        const [mes, absStr, heStr, turnStr, afStr, presStr] = partes;
        if (!/^\d{4}-\d{2}$/.test(mes)) { erros++; continue; }
        const abs = Number(absStr.replace(',', '.'));
        const he  = Number(heStr.replace(',', '.'));
        const turn = Number(turnStr.replace(',', '.'));
        const af  = parseInt(afStr, 10);
        const pres = presStr !== undefined && presStr !== '' ? Number(presStr.replace(',', '.')) : null;
        if ([abs, he, turn, af].some(v => isNaN(v)) || (pres !== null && isNaN(pres))) { erros++; continue; }

        await pool.query(
          `INSERT INTO axis_indicadores_saude (company_id, mes, absenteismo, horas_extras, turnover, afastamentos, presenteismo)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (company_id, mes) DO UPDATE SET absenteismo = $3, horas_extras = $4, turnover = $5, afastamentos = $6, presenteismo = COALESCE($7, axis_indicadores_saude.presenteismo), updated_at = NOW()`,
          [co.id, mes, abs, he, turn, af, pres]
        );
        importadas++;
      }
      json(200, { ok: true, importadas, erros });
    } catch (e) {
      console.error('[indicadores/importar-csv]', e.message);
      json(500, { ok: false, error: 'Erro ao importar CSV.' });
    }
    return;
  }

  // ── GET /api/axia/indicadores/mapa?token=T ─────────────────────
  if (url === '/api/axia/indicadores/mapa') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const r = await pool.query(
        `SELECT mes, absenteismo, horas_extras, turnover, afastamentos, presenteismo
         FROM axis_indicadores_saude WHERE company_id = $1 ORDER BY mes ASC`,
        [co.id]
      );
      const historico = r.rows.map(row => ({ ...row, ...calcularISO(row) }));
      const resumo = historico.length ? historico[historico.length - 1] : null;
      return json(200, { ok: true, historico, resumo });
    } catch (err) {
      console.error('[indicadores/mapa] Erro:', err.message);
      return json(500, { ok: false, error: 'Erro interno.' });
    }
  }

  // Bloco E — Link do canal para a empresa (privado, lazy generation)
  if (url === '/api/axia/denuncia/link') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      let codeResult = await pool.query(
        'SELECT codigo_publico FROM axis_company_codes WHERE company_id = $1', [co.id]
      );
      let codigo = codeResult.rows[0]?.codigo_publico;
      if (!codigo) {
        codigo = crypto.randomBytes(5).toString('hex').toUpperCase();
        await pool.query(
          'INSERT INTO axis_company_codes (company_id, codigo_publico) VALUES ($1, $2) ON CONFLICT (company_id) DO NOTHING',
          [co.id, codigo]
        );
      }
      const baseUrl = SERVER_URL;
      const link = `${baseUrl}/denuncia.html?empresa=${codigo}`;
      return json(200, { link, codigo });
    } catch (err) {
      console.error('[denuncia/link] Erro:', err.message);
      return json(500, { erro: 'Erro interno.' });
    }
  }

  if (req.method === 'POST' && url === '/api/axia/denuncia/enviar-link') {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    try {
      const { emails } = await readBody(req);
      if (!emails || !Array.isArray(emails) || emails.length === 0)
        return json(400, { erro: 'Informe ao menos um e-mail.' });
      if (emails.length > 50)
        return json(400, { erro: 'Máximo 50 e-mails por envio.' });
      let codeResult = await pool.query(
        'SELECT codigo_publico FROM axis_company_codes WHERE company_id = $1', [co.id]
      );
      let codigo = codeResult.rows[0]?.codigo_publico;
      if (!codigo) {
        codigo = crypto.randomBytes(5).toString('hex').toUpperCase();
        await pool.query(
          'INSERT INTO axis_company_codes (company_id, codigo_publico) VALUES ($1, $2) ON CONFLICT (company_id) DO NOTHING',
          [co.id, codigo]
        );
      }
      const link = `${SERVER_URL}/denuncia.html?empresa=${codigo}`;
      const emailConfig = loadEmailConfig();
      if (!emailConfig.resendKey && !(emailConfig.user && emailConfig.pass))
        return json(400, { erro: 'Serviço de e-mail não configurado.' });
      let enviados = 0, erros = 0;
      for (const email of emails) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { erros++; continue; }
        try {
          await sendEmail({
            to: email.trim(),
            toName: 'Colaborador',
            subject: `Canal de Relato Seguro — ${co.name}`,
            html: `<div style="font-family:Arial,sans-serif;max-width:580px;margin:0 auto;">
              <div style="background:#1a1a1a;padding:24px 32px;border-radius:10px 10px 0 0;">
                <h1 style="color:#c9a84c;margin:0;font-size:20px;">AXIS <span style="font-weight:300">IA</span></h1>
                <p style="color:#666;font-size:11px;margin:4px 0 0;letter-spacing:2px;text-transform:uppercase;">Canal de Relato Seguro</p>
              </div>
              <div style="background:#f9f9f7;padding:32px;border-radius:0 0 10px 10px;border:1px solid #eee;">
                <h2 style="font-size:16px;color:#1a1a1a;margin-top:0;">Canal de Relato Seguro</h2>
                <p style="color:#555;line-height:1.7;font-size:14px;">
                  <strong>${co.name}</strong> disponibiliza um canal de relato seguro e anônimo em conformidade com a NR-1.
                  Você pode relatar ocorrências com total anonimato — seu e-mail
                  <strong>não será armazenado</strong> em nenhum momento.
                </p>
                <div style="text-align:center;margin:28px 0;">
                  <a href="${link}" style="background:#1a1a1a;color:#c9a84c;text-decoration:none;padding:14px 36px;border-radius:6px;font-size:15px;font-weight:700;display:inline-block;">
                    Acessar Canal de Relato Seguro
                  </a>
                </div>
                <div style="background:#f5f5f3;border-radius:6px;padding:12px 16px;margin-bottom:20px;text-align:center;">
                  <p style="margin:0 0 6px;font-size:11px;color:#999;text-transform:uppercase;letter-spacing:1px;">Ou copie e cole este link no navegador</p>
                  <a href="${link}" style="font-size:12px;color:#1976D2;word-break:break-all;">${link}</a>
                </div>
                <div style="background:#fff8e6;border-left:4px solid #c9a84c;padding:12px 16px;border-radius:0 6px 6px 0;margin-bottom:24px;">
                  <p style="margin:0;font-size:13px;color:#555;">
                    🔒 <strong>Garantia de anonimato:</strong> nenhuma informação que permita sua identificação
                    será armazenada ou compartilhada com a empresa.
                  </p>
                </div>
                <p style="color:#aaa;font-size:11px;border-top:1px solid #eee;padding-top:16px;">
                  Enviado por ${co.name} via AXIS IA Canal de Relato Seguro.
                </p>
              </div>
            </div>`,
            config: emailConfig
          });
          enviados++;
        } catch { erros++; }
      }
      return json(200, { sucesso: true, enviados, erros });
    } catch (err) {
      console.error('[denuncia/enviar-link] Erro:', err.message);
      return json(500, { erro: 'Erro interno.' });
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // ACESSO CLIENTE — entrega de Relatório MRP como vitrine da plataforma
  // ═══════════════════════════════════════════════════════════════

  // ── POST /api/client-access/create (admin: gera acesso + envia e-mail) ──
  if (req.method === 'POST' && url === '/api/client-access/create') {
    if (!requireAdminAuth(req)) return json(401, { ok:false, error:'Não autorizado.' });
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp, 'client-access-create', 30, 3600000))
      return json(429, { ok:false, error:'Muitas requisições. Tente novamente em 1 hora.' });
    try {
      const body = await readBody(req);
      let { empresa_nome, responsavel_nome, email, pdf_base64, pdf_filename, data_relatorio, validade_dias } = body;
      if (!empresa_nome || !responsavel_nome || !email || !pdf_base64)
        return json(400, { ok:false, error:'Empresa, responsável, e-mail e PDF são obrigatórios.' });
      email = String(email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { ok:false, error:'E-mail inválido.' });
      // Remover prefixo data: caso o front envie o data URL completo
      pdf_base64 = String(pdf_base64).replace(/^data:application\/pdf;base64,/, '').trim();
      if (!pdf_base64) return json(400, { ok:false, error:'PDF inválido.' });

      const senha = caTempPwd();
      const senha_hash = await bcrypt.hash(senha, 12);
      const id = caId();
      let expira = null;
      const dias = parseInt(validade_dias, 10);
      if (dias && dias > 0) expira = new Date(Date.now() + dias * 86400000).toISOString();

      await pool.query(
        `INSERT INTO client_access
           (id, empresa_nome, responsavel_nome, email, senha_hash, pdf_base64, pdf_filename, data_relatorio, expira_em, ativo, acessos_count)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,0)
         ON CONFLICT (email) DO UPDATE SET
           empresa_nome=$2, responsavel_nome=$3, senha_hash=$5, pdf_base64=$6, pdf_filename=$7,
           data_relatorio=$8, expira_em=$9, ativo=1, criado_em=NOW(), token=NULL, token_expira_em=NULL, acessos_count=0`,
        [id, empresa_nome.trim(), responsavel_nome.trim(), email, senha_hash, pdf_base64,
         (pdf_filename || 'relatorio-mrp.pdf'), (data_relatorio || null), expira]);

      const link = `${SERVER_URL}/axia-portal.html`;
      let emailOk = false, emailErr = null;
      try {
        const cfg = loadEmailConfig();
        if (cfg.resendKey || cfg.user) {
          await sendEmail({
            to: email, toName: responsavel_nome,
            subject: 'Seu Relatório de Conformidade NR-1 — Acesso AXIS IA',
            html: buildClientAccessEmail({ responsavel: responsavel_nome, empresa: empresa_nome, email, senha, link }),
            config: cfg
          });
          emailOk = true;
        } else { emailErr = 'E-mail não configurado no servidor.'; }
      } catch (e) { emailErr = e.message; console.error('[client-access/create] e-mail:', e.message); }

      json(200, { ok:true, senha_temporaria: senha, link_acesso: link, email, emailOk, emailErr });
    } catch (e) {
      console.error('[client-access/create]', e.message);
      json(500, { ok:false, error:'Erro interno ao criar acesso.' });
    }
    return;
  }

  // ── POST /api/client-access/auth (cliente faz login) ──────────────
  if (req.method === 'POST' && url === '/api/client-access/auth') {
    try {
      let { email, senha } = await readBody(req);
      if (!email || !senha) return json(400, { ok:false, error:'Informe e-mail e senha.' });
      email = String(email).trim().toLowerCase();
      // Senha é sempre AXIS-XXXX gerada pelo sistema: aceita minúscula, espaços e hífen faltando
      senha = String(senha).replace(/\s+/g, '').toUpperCase();
      if (/^AXIS[A-Z0-9]{4}$/.test(senha)) senha = 'AXIS-' + senha.slice(4);
      const r = await pool.query('SELECT * FROM client_access WHERE email = $1', [email]);
      if (!r.rows.length) return json(401, { ok:false, error:'E-mail ou senha inválidos.' });
      const row = r.rows[0];
      if (!row.ativo) return json(403, { ok:false, error:'Este acesso foi revogado. Fale com a Axis Consultorias.' });
      if (row.expira_em && new Date(row.expira_em) < new Date())
        return json(403, { ok:false, error:'Seu acesso expirou. Fale com a Axis Consultorias.' });
      const okPwd = await bcrypt.compare(senha, row.senha_hash);
      if (!okPwd) return json(401, { ok:false, error:'E-mail ou senha inválidos.' });

      const token = caToken();
      const tokenExp = new Date(Date.now() + 7 * 86400000).toISOString();
      await pool.query(
        'UPDATE client_access SET token=$1, token_expira_em=$2, ultimo_acesso=NOW(), acessos_count=acessos_count+1 WHERE id=$3',
        [token, tokenExp, row.id]);
      json(200, {
        ok:true, token, tipo:'cliente',
        empresa_nome: row.empresa_nome, responsavel_nome: row.responsavel_nome,
        data_relatorio: row.data_relatorio, pdf_filename: row.pdf_filename
      });
    } catch (e) {
      console.error('[client-access/auth]', e.message);
      json(500, { ok:false, error:'Erro interno. Tente novamente.' });
    }
    return;
  }

  // ── GET /api/client-access/report?token=T (PDF inline, autenticado) ──
  if (url === '/api/client-access/report') {
    const token = params.get('token') || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
    const row = await getClientAccessSession(token);
    if (!row) { res.writeHead(401, { 'Content-Type':'application/json' }); res.end(JSON.stringify({ ok:false, error:'Sessão inválida ou expirada.' })); return; }
    if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Type':'application/pdf' }); res.end(); return; }
    try {
      const buf = Buffer.from(row.pdf_base64, 'base64');
      const fname = (row.pdf_filename || 'relatorio-mrp.pdf').replace(/[^\w.\-]/g, '_');
      const dl = params.get('download') === '1';
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${dl ? 'attachment' : 'inline'}; filename="${fname}"`,
        'Content-Length': buf.length,
        'Cache-Control': 'private, no-store'
      });
      res.end(buf);
    } catch (e) { res.writeHead(500); res.end('Erro ao carregar o PDF.'); }
    return;
  }

  // ── GET /api/client-access/list (admin lista acessos) ─────────────
  if (url === '/api/client-access/list') {
    if (!requireAdminAuth(req)) return json(401, { ok:false, error:'Não autorizado.' });
    try {
      const r = await pool.query(
        `SELECT id, empresa_nome, responsavel_nome, email, data_relatorio, criado_em,
                expira_em, ultimo_acesso, acessos_count, ativo
         FROM client_access ORDER BY criado_em DESC`);
      json(200, { ok:true, acessos: r.rows });
    } catch (e) { console.error('[client-access/list]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/client-access/revoke (admin ativa/revoga acesso) ────
  if (req.method === 'POST' && url === '/api/client-access/revoke') {
    if (!requireAdminAuth(req)) return json(401, { ok:false, error:'Não autorizado.' });
    try {
      const { id, ativo } = await readBody(req);
      if (!id) return json(400, { ok:false, error:'id obrigatório.' });
      const novoAtivo = (ativo === 1 || ativo === true || ativo === '1') ? 1 : 0;
      const upd = novoAtivo
        ? 'UPDATE client_access SET ativo=1 WHERE id=$1'
        : 'UPDATE client_access SET ativo=0, token=NULL, token_expira_em=NULL WHERE id=$1';
      await pool.query(upd, [id]);
      json(200, { ok:true, ativo: novoAtivo });
    } catch (e) { console.error('[client-access/revoke]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }


  // ══════════════ DISC — Executivo e Pessoal ═══════════════════
  // Fluxo comercial: a consultora convida por e-mail, o avaliado responde
  // num link proprio e o resultado so aparece para ele quando a consultora
  // libera. O calculo roda AQUI, no servidor, nunca no cliente.

  // ══ ÂNCORA PROFISSIONAL ════════════════════════════════════════════
  // Mesmo desenho do DISC: a consultora cria o convite, a pessoa responde
  // com código no e-mail, o cálculo roda aqui e o resultado só aparece
  // quando a consultora libera.

  // ── POST /api/ancora/convites — cria convite e envia e-mail ────
  if (req.method === 'POST' && url === '/api/ancora/convites') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      const nome = (b.nome || '').trim();
      const email = (b.email || '').trim().toLowerCase();
      if (!nome || !email) return json(400, { ok:false, error:'Nome e e-mail são obrigatórios.' });
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(400, { ok:false, error:'E-mail inválido.' });

      const id = acId('anc'), token = acToken();
      await pool.query(
        `INSERT INTO axis_ancora_convites (id,token,nome,email,empresa,cargo,company_id,exige_codigo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
        [id, token, nome, email, nomeEmpresa(b.empresa) || null, b.cargo || null, b.company_id || null]);

      const link = SERVER_URL + '/ancora/' + token;
      let enviado = false, erroEmail = null;
      try {
        const config = loadEmailConfig();
        const html = buildEmailHtml({
          nome, link, empresa: b.empresa || '',
          chamada: 'a <strong>Âncora Profissional</strong>',
          titulo: 'Mapeamento de âncoras de carreira · 3 fases · 10 a 15 minutos'
        });
        await sendEmail({ to: email, toName: nome, subject: 'Sua Âncora Profissional — AXIS', html, config });
        enviado = true;
      } catch (e) { erroEmail = e.message; console.error('[ancora/convite email]', e.message); }

      json(200, { ok:true, id, token, link, enviado, erroEmail });
    } catch (e) { console.error('[ancora/convites]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── GET /api/ancora/convites — lista para a consultora ─────────
  if (req.method === 'GET' && url.startsWith('/api/ancora/convites')) {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const r = await pool.query(
        `SELECT c.id, c.token, c.nome, c.email, c.empresa, c.cargo, c.company_id, c.status,
                c.liberado, c.exige_codigo, c.created_at, c.completed_at,
                x.resultado
           FROM axis_ancora_convites c
           LEFT JOIN LATERAL (
             SELECT resultado FROM axis_ancora_respostas WHERE convite_id = c.id ORDER BY id DESC LIMIT 1
           ) x ON true
          ORDER BY c.created_at DESC`);
      const itens = r.rows.map(x => ({
        id: x.id, nome: x.nome, email: x.email, empresa: x.empresa, cargo: x.cargo,
        company_id: x.company_id, status: x.status, liberado: x.liberado === true,
        exige_codigo: x.exige_codigo === true, created_at: x.created_at, completed_at: x.completed_at,
        link: SERVER_URL + '/ancora/' + x.token, token: x.token,
        // Só o resumo na lista: o laudo inteiro sai na rota do resultado.
        top3: x.resultado ? (x.resultado.top3 || []) : null,
        ida: x.resultado ? (x.resultado.ida === undefined ? null : x.resultado.ida) : null,
        idaNivel: x.resultado ? (x.resultado.idaNivel || null) : null
      }));
      return json(200, { ok:true, itens });
    } catch (e) { console.error('[ancora/lista]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/ancora/convites/liberar ──────────────────────────
  if (req.method === 'POST' && url === '/api/ancora/convites/liberar') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      const r = await pool.query('UPDATE axis_ancora_convites SET liberado = $1 WHERE id = $2 RETURNING id',
        [b.liberado === true, b.id || '']);
      if (!r.rows.length) return json(404, { ok:false, error:'Convite não encontrado.' });
      json(200, { ok:true, liberado: b.liberado === true });
    } catch (e) { console.error('[ancora/liberar]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/ancora/convites/excluir ──────────────────────────
  if (req.method === 'POST' && url === '/api/ancora/convites/excluir') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      const r = await pool.query("UPDATE axis_ancora_convites SET status = 'excluido' WHERE id = $1 AND status <> 'excluido' RETURNING id", [b.id || '']);
      if (!r.rows.length) return json(404, { ok:false, error:'Convite não encontrado.' });
      json(200, { ok:true });
    } catch (e) { console.error('[ancora/excluir]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── GET /api/ancora/instrumento — perguntas, sem resultado ─────
  // Público de propósito: são as perguntas, não há nada sensível aqui. O
  // que é protegido pelo código é a sessão do convite, logo abaixo.
  if (req.method === 'GET' && url === '/api/ancora/instrumento') {
    return json(200, {
      ok: true, versao: ANCORA.VERSAO,
      ancoras: ANCORA.ANCORAS.map(a => ({ id:a.id, nome:a.nome, cor:a.cor, resumo:a.resumo })),
      itens: ANCORA.ITENS.map(i => ({ id:i.id, texto:i.texto })),
      oferta: ANCORA.OFERTA
    });
  }

  // ── GET /api/ancora/sessao/:token — a pessoa abre o link ───────
  if (req.method === 'GET' && url.startsWith('/api/ancora/sessao/')) {
    try {
      const tk = decodeURIComponent(url.split('/api/ancora/sessao/')[1].split('?')[0]);
      const q = await pool.query('SELECT id,nome,empresa,cargo,status,liberado,rascunho FROM axis_ancora_convites WHERE token=$1', [tk]);
      if (!q.rows.length) return json(404, { ok:false, error:'Link inválido ou expirado.' });
      const porta = await conviteAutorizado('ancora', tk, req, null, params);
      if (!porta.ok) return json(porta.code, { ok:false, error: porta.erro, precisa_codigo: porta.precisa_codigo === true });
      const c = q.rows[0];
      let resultado = null;
      if (c.status === 'finalizada' && c.liberado) {
        const r = await pool.query('SELECT resultado FROM axis_ancora_respostas WHERE convite_id=$1 ORDER BY id DESC LIMIT 1', [c.id]);
        if (r.rows.length) resultado = r.rows[0].resultado;
      }
      json(200, { ok:true, nome:c.nome, empresa:c.empresa, cargo:c.cargo, status:c.status,
                  liberado:c.liberado, resultado,
                  rascunho: c.status === 'finalizada' ? null : (c.rascunho || null) });
    } catch (e) { console.error('[ancora/sessao]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/ancora/rascunho — salva parcial ──────────────────
  if (req.method === 'POST' && url === '/api/ancora/rascunho') {
    try {
      const b = await readBody(req);
      if (!b.token) return json(400, { ok:false, error:'token obrigatório.' });
      const porta = await conviteAutorizado('ancora', b.token, req, b, params);
      if (!porta.ok) return json(porta.code, { ok:false, error: porta.erro });
      const q = await pool.query('SELECT id,status FROM axis_ancora_convites WHERE token=$1', [b.token]);
      if (!q.rows.length) return json(404, { ok:false, error:'Link inválido.' });
      if (q.rows[0].status === 'finalizada') return json(409, { ok:false, error:'Avaliação já finalizada.' });
      const seq = Number(b.seq) || 0;
      const rascunho = {
        v: 1, seq, fase: Number(b.fase) || 1,
        itens: b.itens || {}, oferta: b.oferta || {},
        prioridade: Array.isArray(b.prioridade) ? b.prioridade : [],
        inicio: Number(b.inicio) || null, salvoEm: Date.now()
      };
      // Salvamento fora de ordem: um POST antigo que chega depois do novo
      // apagaria respostas. Só grava o que for mais novo que o guardado.
      await pool.query(
        `UPDATE axis_ancora_convites SET rascunho = $1, rascunho_em = NOW()
          WHERE id = $2 AND COALESCE((rascunho->>'seq')::int, -1) <= $3`,
        [JSON.stringify(rascunho), q.rows[0].id, seq]);
      json(200, { ok:true, salvoEm: rascunho.salvoEm });
    } catch (e) { console.error('[ancora/rascunho]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/ancora/responder — CALCULA no servidor ───────────
  // Quem responde não recebe o resultado: quem libera é a consultora.
  if (req.method === 'POST' && url === '/api/ancora/responder') {
    try {
      const b = await readBody(req);
      if (!b.token) return json(400, { ok:false, error:'token obrigatório.' });
      const porta = await conviteAutorizado('ancora', b.token, req, b, params);
      if (!porta.ok) return json(porta.code, { ok:false, error: porta.erro, precisa_codigo: porta.precisa_codigo === true });
      const q = await pool.query('SELECT id,status FROM axis_ancora_convites WHERE token=$1', [b.token]);
      if (!q.rows.length) return json(404, { ok:false, error:'Link inválido.' });
      const conv = q.rows[0];
      if (conv.status === 'finalizada') return json(409, { ok:false, error:'Esta avaliação já foi respondida.' });

      const respostas = {
        itens: b.itens || {}, oferta: b.oferta || {},
        prioridade: Array.isArray(b.prioridade) ? b.prioridade : [],
        tempoSegundos: Number(b.tempoSegundos) || 0
      };
      let resultado;
      try { resultado = ANCORA.calcular(respostas); }
      catch (e) { return json(400, { ok:false, error: e.message }); }

      await pool.query(
        'INSERT INTO axis_ancora_respostas (convite_id,respostas,resultado,tempo_segundos,versao) VALUES ($1,$2,$3,$4,$5)',
        [conv.id, JSON.stringify(respostas), JSON.stringify(resultado), respostas.tempoSegundos, ANCORA.VERSAO]);
      await pool.query("UPDATE axis_ancora_convites SET status='finalizada', completed_at=NOW(), rascunho=NULL WHERE id=$1", [conv.id]);
      await conviteRegistrar('ancora', b.token, 'respondido', req);

      json(200, { ok:true });
    } catch (e) { console.error('[ancora/responder]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── GET /api/ancora/resultado?id= (consultora) ─────────────────
  // Traz o resultado calculado junto do conteúdo das 8 âncoras, que é o
  // que o laudo precisa para montar as páginas de detalhe.
  if (req.method === 'GET' && url === '/api/ancora/resultado') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const id = (params.get('id') || '').trim();
      if (!id) return json(400, { ok:false, error:'Informe o convite.' });
      const r = await pool.query(
        `SELECT c.nome, c.email, c.empresa, c.cargo, c.completed_at, c.liberado,
                x.resultado, x.tempo_segundos, x.versao, x.created_at
           FROM axis_ancora_convites c
           JOIN axis_ancora_respostas x ON x.convite_id = c.id
          WHERE c.id = $1 ORDER BY x.id DESC LIMIT 1`, [id]);
      if (!r.rows.length) return json(404, { ok:false, error:'Ainda não respondido.' });
      const linha = r.rows[0];
      return json(200, { ok:true, avaliado: {
          nome: linha.nome, email: linha.email, empresa: linha.empresa, cargo: linha.cargo,
          respondidoEm: linha.completed_at, liberado: linha.liberado === true
        },
        resultado: linha.resultado, versao: linha.versao,
        tempoSegundos: linha.tempo_segundos,
        conteudo: ANCORA.ANCORAS });
    } catch (e) { console.error('[ancora/resultado]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── GET /ancora/:token — serve a página de quem responde ───────
  if (url.startsWith('/ancora/')) {
    fs.readFile(path.join(DIR, 'ancora-responder.html'), 'utf8', (err, html) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    return;
  }

  // ── POST /api/disc/convites — cria convite e envia e-mail ────
  if (req.method === 'POST' && url === '/api/disc/convites') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      const nome = (b.nome || '').trim();
      const email = (b.email || '').trim().toLowerCase();
      const modulo = b.modulo === 'pessoal' ? 'pessoal' : 'executivo';
      if (!nome || !email) return json(400, { ok:false, error:'Nome e e-mail são obrigatórios.' });
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(400, { ok:false, error:'E-mail inválido.' });

      const id = acId('disc'), token = acToken();
      await pool.query(
        'INSERT INTO axis_disc_convites (id,token,modulo,nome,email,empresa,cargo,company_id,exige_codigo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)',
        [id, token, modulo, nome, email, nomeEmpresa(b.empresa) || null, b.cargo || null, b.company_id || null]);

      const link = SERVER_URL + '/disc/' + token;
      const titulo = modulo === 'pessoal' ? 'DISC Pessoal' : 'DISC Executivo';
      let enviado = false, erroEmail = null;
      try {
        const config = loadEmailConfig();
        const html = buildEmailHtml({
          nome, link, empresa: b.empresa || '',
          chamada: 'a <strong>Avaliação ' + titulo + '</strong>',
          titulo: 'Mapeamento comportamental · 4 fases · 15 a 25 minutos'
        });
        await sendEmail({ to: email, toName: nome, subject: 'Sua avaliação ' + titulo + ' — AXIS', html, config });
        enviado = true;
      } catch (e) { erroEmail = e.message; console.error('[disc/convite email]', e.message); }

      json(200, { ok:true, id, token, link, enviado, erroEmail });
    } catch (e) { console.error('[disc/convites]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ══ IMPORTACAO DE LAUDO EXTERNO ════════════════════════════════
  // Empresa que ja mapeou o time em outra plataforma entra no relatorio
  // de equipe sem refazer a avaliacao. Duas etapas: ler o PDF e devolver
  // a previa, e depois gravar o que a consultora conferiu na tela.

  // ── POST /api/disc/importar/ler — le o PDF, nao grava nada ────
  if (req.method === 'POST' && url === '/api/disc/importar/ler') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      const base64 = String(b.pdf_base64 || '').replace(/^data:[^;,]+;base64,/, '').trim();
      if (!base64) return json(400, { ok:false, error:'Envie o PDF do relatório.' });
      // ~15MB de PDF viram ~20MB em base64
      if (base64.length > 20 * 1024 * 1024) return json(413, { ok:false, error:'PDF muito grande. Limite de 15 MB.' });

      // require direto do lib: o index do pacote tem um modo de depuracao
      // que tenta abrir um PDF de exemplo quando e carregado sem pai.
      let lerPdf;
      try { lerPdf = require('pdf-parse/lib/pdf-parse.js'); }
      catch (e) {
        console.error('[disc/importar] pdf-parse indisponível:', e.message);
        return json(500, { ok:false, error:'O leitor de PDF não está disponível no servidor.' });
      }

      const texto = ((await lerPdf(Buffer.from(base64, 'base64'))) || {}).text || '';
      if (!texto.trim())
        return json(422, { ok:false, error:'Este PDF não tem texto para ler. Se for um documento digitalizado, preencha os campos à mão.' });

      const previa = DISC_ILG.parse(texto);
      json(200, { ok:true, previa,
        capacidades: DISC_EXEC.CAPACIDADES.map(c => ({ id:c.id, nome:c.nome, fator:c.fator })) });
    } catch (e) { console.error('[disc/importar/ler]', e.message); json(500, { ok:false, error:'Não consegui ler este PDF.' }); }
    return;
  }

  // ── POST /api/disc/importar — grava o que foi conferido ───────
  if (req.method === 'POST' && url === '/api/disc/importar') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      const nome = (b.nome || '').trim();
      const email = (b.email || '').trim().toLowerCase();
      const empresa = nomeEmpresa(b.empresa);
      const modulo = b.modulo === 'pessoal' ? 'pessoal' : 'executivo';
      if (!nome) return json(400, { ok:false, error:'Nome é obrigatório.' });
      if (!empresa) return json(400, { ok:false, error:'Empresa é obrigatória: é ela que agrupa o relatório de equipe.' });
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(400, { ok:false, error:'E-mail inválido.' });

      const soma = ['D','I','S','C'].reduce((s, k) => s + (Number(b.natural && b.natural[k]) || 0), 0);
      if (soma < 95 || soma > 105)
        return json(400, { ok:false, error:'As quatro dimensões precisam somar 100. Hoje somam ' + (Math.round(soma * 10) / 10) + '.' });

      const faltando = DISC_EXEC.CAPACIDADES.filter(c => {
        const v = Number(b.capacidades && b.capacidades[c.id]);
        return !isFinite(v);
      });
      if (faltando.length)
        return json(400, { ok:false, error:'Faltou preencher: ' + faltando.map(c => c.nome).join(', ') + '.' });

      const resultado = DISC_ILG.montarResultado({
        natural: b.natural,
        adaptado: b.adaptado && Object.keys(b.adaptado).length ? b.adaptado : b.natural,
        capacidades: b.capacidades,
        estimadas: b.estimadas,
        origem: b.origem || null
      });

      const id = acId('disc'), token = acToken();
      const ref = [(b.origem && b.origem.plataforma) || 'Documento externo',
                   (b.origem && b.origem.protocolo) || null].filter(Boolean).join(' · ');
      await pool.query(
        "INSERT INTO axis_disc_convites (id,token,modulo,nome,email,empresa,cargo,status,liberado,completed_at,origem,origem_ref,company_id)" +
        " VALUES ($1,$2,$3,$4,$5,$6,$7,'finalizada',false,NOW(),'importado',$8,$9)",
        [id, token, modulo, nome, email, empresa, (b.cargo || '').trim() || null, ref || null, b.company_id || null]);

      const registro = {
        importado: true,
        origem: b.origem || null,
        base: b.base === 'natural' ? 'natural' : 'laudo',
        lido: b.lido || null,          // o que saiu do PDF, antes da conferência
        conferido: { natural: b.natural, adaptado: b.adaptado || null, capacidades: b.capacidades }
      };
      await pool.query('INSERT INTO axis_disc_respostas (convite_id,respostas,resultado,tempo_segundos) VALUES ($1,$2,$3,$4)',
        [id, JSON.stringify(registro), JSON.stringify(resultado), 0]);

      json(200, { ok:true, id, sigla: resultado.perfil.sigla });
    } catch (e) { console.error('[disc/importar]', e.message); json(500, { ok:false, error:'Erro interno ao salvar.' }); }
    return;
  }

  // ── GET /api/disc/convites — lista para a consultora ─────────
  if (req.method === 'GET' && url.startsWith('/api/disc/convites')) {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const q = await pool.query(
        'SELECT c.id, c.token, c.modulo, c.nome, c.email, c.empresa, c.cargo, c.status, c.liberado,' +
        ' c.created_at, c.completed_at, c.origem, c.origem_ref, r.id AS resposta_id,' +
        " r.resultado->'perfil'->>'sigla' AS sigla" +
        ' FROM axis_disc_convites c' +
        ' LEFT JOIN axis_disc_respostas r ON r.convite_id = c.id' +
        ' ORDER BY c.created_at DESC LIMIT 500');
      json(200, { ok:true, convites: q.rows });
    } catch (e) { console.error('[disc/convites list]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/disc/convites/liberar ──────────────────────────
  if (req.method === 'POST' && url === '/api/disc/convites/liberar') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      if (!b.id) return json(400, { ok:false, error:'id obrigatório.' });
      const lib = b.liberado === false ? false : true;
      // Avaliacao importada nao tem tela de resultado para o avaliado: o
      // laudo individual dela e o PDF da plataforma de origem.
      const org = await pool.query('SELECT origem FROM axis_disc_convites WHERE id=$1', [b.id]);
      if (org.rows.length && org.rows[0].origem === 'importado')
        return json(409, { ok:false, error:'Avaliação importada não tem resultado para liberar. Ela entra no relatório de equipe.' });
      await pool.query('UPDATE axis_disc_convites SET liberado=$1 WHERE id=$2', [lib, b.id]);
      json(200, { ok:true, liberado: lib });
    } catch (e) { json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/disc/convites/reenviar ─────────────────────────
  // Pendente: reenvia o convite. Finalizada e liberada: avisa que o
  // resultado saiu. Finalizada e nao liberada: nao ha o que enviar.
  if (req.method === 'POST' && url === '/api/disc/convites/reenviar') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      if (!b.id) return json(400, { ok:false, error:'id obrigatório.' });
      const q = await pool.query('SELECT * FROM axis_disc_convites WHERE id=$1', [b.id]);
      if (!q.rows.length) return json(404, { ok:false, error:'Convite não encontrado.' });
      const c = q.rows[0];
      if (c.status === 'finalizada' && !c.liberado) {
        return json(409, { ok:false, error:'Avaliação já respondida e resultado ainda não liberado. Libere antes de avisar o avaliado.' });
      }
      const titulo = c.modulo === 'pessoal' ? 'DISC Pessoal' : 'DISC Executivo';
      const link = SERVER_URL + '/disc/' + c.token;
      const liberou = c.status === 'finalizada' && c.liberado;
      const config = loadEmailConfig();
      const html = buildEmailHtml({
        nome: c.nome, link, empresa: c.empresa || '',
        chamada: liberou
          ? 'e ver o resultado da sua <strong>Avaliação ' + titulo + '</strong>'
          : 'a <strong>Avaliação ' + titulo + '</strong>',
        titulo: liberou
          ? 'Seu resultado já está disponível'
          : 'Mapeamento comportamental · 4 fases · 15 a 25 minutos',
        isResend: !liberou
      });
      await sendEmail({
        to: c.email, toName: c.nome,
        subject: liberou ? 'Seu resultado ' + titulo + ' está disponível — AXIS'
                         : 'Lembrete: sua avaliação ' + titulo + ' — AXIS',
        html, config
      });
      json(200, { ok:true, liberou });
    } catch (e) { console.error('[disc/reenviar]', e.message); json(500, { ok:false, error:'Falha ao reenviar o e-mail.' }); }
    return;
  }
  // ── POST /api/disc/convites/excluir ──────────────────────────
  if (req.method === 'POST' && url === '/api/disc/convites/excluir') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      if (!b.id) return json(400, { ok:false, error:'id obrigatório.' });
      await pool.query('DELETE FROM axis_disc_respostas WHERE convite_id=$1', [b.id]);
      await pool.query('DELETE FROM axis_disc_convites WHERE id=$1', [b.id]);
      json(200, { ok:true });
    } catch (e) { json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── GET /api/disc/resultado/:id — visão da consultora ────────
  if (req.method === 'GET' && url.startsWith('/api/disc/resultado/')) {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const cid = decodeURIComponent(url.split('/api/disc/resultado/')[1].split('?')[0]);
      const q = await pool.query(
        'SELECT r.resultado, r.respostas, r.tempo_segundos, c.nome, c.email, c.empresa, c.cargo, c.modulo, c.completed_at' +
        ' FROM axis_disc_respostas r JOIN axis_disc_convites c ON c.id = r.convite_id' +
        ' WHERE r.convite_id=$1 ORDER BY r.id DESC LIMIT 1', [cid]);
      if (!q.rows.length) return json(404, { ok:false, error:'Sem resposta para este convite.' });
      json(200, { ok:true, ...q.rows[0] });
    } catch (e) { json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── GET /api/disc/equipe?empresa=X&modulo=Y — resultados do time ──
  // Base do relatorio de equipe: so avaliacoes finalizadas da mesma empresa.
  if (req.method === 'GET' && url.startsWith('/api/disc/equipe')) {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      // `url` ja vem sem a query (linha do topo do handler corta no '?').
      // Ler dela deixava a empresa sempre vazia e o relatorio de equipe
      // respondia "empresa obrigatoria" em qualquer chamada. Usar `params`,
      // que e montado a partir do req.url inteiro.
      const empresa = (params.get('empresa') || '').trim();
      const modulo = params.get('modulo') === 'pessoal' ? 'pessoal' : 'executivo';
      if (!empresa) return json(400, { ok:false, error:'empresa obrigatória.' });
      // Comparar pelo nome normalizado: registro antigo pode ter a empresa
      // escrita com outra caixa ou acento, e o time nao pode ficar partido
      // por causa de grafia.
      const q = await pool.query(
        'SELECT c.nome, c.cargo, c.email, c.empresa, c.completed_at, r.resultado' +
        ' FROM axis_disc_convites c' +
        ' JOIN axis_disc_respostas r ON r.convite_id = c.id' +
        " WHERE c.modulo = $1 AND c.status = 'finalizada'" +
        ' ORDER BY c.completed_at ASC', [modulo]);
      const alvo = chaveEmpresa(empresa);
      const pessoas = q.rows.filter(p => chaveEmpresa(p.empresa) === alvo);
      json(200, { ok:true, empresa, modulo, total: pessoas.length, pessoas });
    } catch (e) { console.error('[disc/equipe]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }
  // ── GET /api/disc/sessao/:token — o avaliado abre o link ─────
  if (req.method === 'GET' && url.startsWith('/api/disc/sessao/')) {
    try {
      const tk = decodeURIComponent(url.split('/api/disc/sessao/')[1].split('?')[0]);
      const q = await pool.query('SELECT id,nome,empresa,modulo,status,liberado,rascunho FROM axis_disc_convites WHERE token=$1', [tk]);
      if (!q.rows.length) return json(404, { ok:false, error:'Link inválido ou expirado.' });
      const porta = await conviteAutorizado('disc', tk, req, null, params);
      if (!porta.ok) return json(porta.code, { ok:false, error: porta.erro, precisa_codigo: porta.precisa_codigo === true });
      const c = q.rows[0];
      let resultado = null;
      if (c.status === 'finalizada' && c.liberado) {
        const r = await pool.query('SELECT resultado FROM axis_disc_respostas WHERE convite_id=$1 ORDER BY id DESC LIMIT 1', [c.id]);
        if (r.rows.length) resultado = r.rows[0].resultado;
      }
      json(200, { ok:true, nome:c.nome, empresa:c.empresa, modulo:c.modulo, status:c.status,
                  liberado:c.liberado, resultado,
                  rascunho: c.status === 'finalizada' ? null : (c.rascunho || null) });
    } catch (e) { json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/disc/rascunho — salva parcial (troca de dispositivo) ──
  // Sem autenticação de admin: quem tem o token do convite é o avaliado.
  // Nunca calcula nem devolve resultado, só guarda o que foi respondido.
  if (req.method === 'POST' && url === '/api/disc/rascunho') {
    try {
      const b = await readBody(req);
      if (!b.token) return json(400, { ok:false, error:'token obrigatório.' });
      const porta = await conviteAutorizado('disc', b.token, req, b, params);
      if (!porta.ok) return json(porta.code, { ok:false, error: porta.erro });
      const q = await pool.query('SELECT id,status FROM axis_disc_convites WHERE token=$1', [b.token]);
      if (!q.rows.length) return json(404, { ok:false, error:'Link inválido.' });
      if (q.rows[0].status === 'finalizada') return json(409, { ok:false, error:'Avaliação já finalizada.' });
      const rascunho = {
        v: 1,
        fase: Number(b.fase) || 1,
        f1: b.f1 || {}, f2: b.f2 || {}, f3: b.f3 || {}, f4: Array.isArray(b.f4) ? b.f4 : [],
        f2tocados: b.f2tocados || {}, f3tocados: b.f3tocados || {},
        inicio: Number(b.inicio) || null,
        salvoEm: Date.now()
      };
      await pool.query('UPDATE axis_disc_convites SET rascunho=$1, rascunho_em=NOW() WHERE id=$2',
        [JSON.stringify(rascunho), q.rows[0].id]);
      json(200, { ok:true, salvoEm: rascunho.salvoEm });
    } catch (e) { console.error('[disc/rascunho]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }
  // ── POST /api/disc/responder — recebe e CALCULA no servidor ──
  if (req.method === 'POST' && url === '/api/disc/responder') {
    try {
      const b = await readBody(req);
      if (!b.token) return json(400, { ok:false, error:'token obrigatório.' });
      const porta = await conviteAutorizado('disc', b.token, req, b, params);
      if (!porta.ok) return json(porta.code, { ok:false, error: porta.erro, precisa_codigo: porta.precisa_codigo === true });
      const q = await pool.query('SELECT id,status FROM axis_disc_convites WHERE token=$1', [b.token]);
      if (!q.rows.length) return json(404, { ok:false, error:'Link inválido.' });
      const conv = q.rows[0];
      if (conv.status === 'finalizada') return json(409, { ok:false, error:'Esta avaliação já foi respondida.' });

      const respostas = {
        f1: b.f1 || {}, f2: b.f2 || {}, f3: b.f3 || {}, f4: Array.isArray(b.f4) ? b.f4 : [],
        tempoSegundos: Number(b.tempoSegundos) || 0
      };
      // validação mínima: as 3 fases obrigatórias precisam estar completas
      const gruposOk = Object.keys(respostas.f1).filter(g => (respostas.f1[g] || []).length === 4).length;
      if (gruposOk < DISC_EXEC.FASE1.length) return json(400, { ok:false, error:'Fase 1 incompleta.' });
      if (Object.keys(respostas.f2).length < DISC_EXEC.FASE2.length) return json(400, { ok:false, error:'Fase 2 incompleta.' });
      // Fase 3 NAO exige as 24: o centro (11) e resposta valida e significa
      // "meu desempenho aqui ja esta adequado". O que faltar vira 11 no motor.
      DISC_EXEC.FASE3.forEach(q => {
        if (respostas.f3[q.cap] == null) respostas.f3[q.cap] = 11;
      });

      const resultado = DISC_EXEC.calcular(respostas);

      await pool.query('INSERT INTO axis_disc_respostas (convite_id,respostas,resultado,tempo_segundos) VALUES ($1,$2,$3,$4)',
        [conv.id, JSON.stringify(respostas), JSON.stringify(resultado), respostas.tempoSegundos]);
      await pool.query("UPDATE axis_disc_convites SET status='finalizada', completed_at=NOW(), rascunho=NULL WHERE id=$1", [conv.id]);

      await conviteRegistrar('disc', b.token, 'respondido', req);
      // O avaliado nao recebe o resultado aqui: quem libera e a consultora.
      json(200, { ok:true, sigla: resultado.perfil.sigla });
    } catch (e) { console.error('[disc/responder]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── GET /disc/:token — serve a pagina do avaliado ────────────
  if (url.startsWith('/disc/')) {
    fs.readFile(path.join(DIR, 'disc-responder.html'), 'utf8', (err, html) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    return;
  }

  // ══ DOSSIE DA EMPRESA ══════════════════════════════════════════
  // Inventario de tudo que a AXIS ja fez para uma empresa, reunido de
  // todos os modulos. Uns guardam company_id, outros guardam o nome
  // digitado a mao (DISC, propostas, acesso ao portal), entao o casamento
  // e feito pelos dois caminhos, com o nome normalizado sem acento e sem
  // caixa. Nenhum PDF vem no corpo: so o tamanho e o nome do arquivo.
  if (req.method === 'GET' && url === '/api/empresa/dossie') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const pedidoNome = (params.get('empresa') || '').trim();
      let companyId = (params.get('company_id') || '').trim();

      const dados = await loadData();
      const empresas = Array.isArray(dados.empresas) ? dados.empresas : [];
      const axiaCos = Array.isArray(dados.axiaCompanies) ? dados.axiaCompanies : [];
      let emp = companyId ? empresas.find(e => String(e.id) === companyId) : null;
      if (!emp && pedidoNome) emp = empresas.find(e => chaveEmpresa(e.nome) === chaveEmpresa(pedidoNome));
      if (emp) companyId = String(emp.id);
      const nome = (emp && emp.nome) || pedidoNome;
      if (!nome && !companyId) return json(400, { ok:false, error:'Informe a empresa.' });

      // A mesma empresa pode ter id nos dois cadastros: o do mapeamento e o
      // do Axis IA, que e o dono do company_id gravado nas tabelas. Sem
      // olhar os dois, denuncias, diagnostico e indicadores somem do
      // inventario de quem foi cadastrada pelo menu Empresas.
      const ids = [];
      const addId = v => { if (v && ids.indexOf(String(v)) < 0) ids.push(String(v)); };
      addId(companyId);
      if (emp) addId(emp.axiaId);
      axiaCos.forEach(c => {
        if ((emp && (c.legacyEmpresaId === emp.id || c.id === emp.axiaId)) ||
            chaveEmpresa(c.name) === chaveEmpresa(nome)) { addId(c.id); addId(c.legacyEmpresaId); }
      });
      const idsSql = ids.length ? ids : ['—sem-id—'];
      const chave = chaveEmpresa(nome);
      const daEmpresa = v => chave && chaveEmpresa(v) === chave;

      const blocos = [];
      const avisos = [];
      // Cada bloco falha sozinho: modulo que ainda nao tem tabela nao pode
      // derrubar o dossie inteiro.
      const bloco = async (chaveBloco, titulo, sigilo, fn) => {
        try {
          const itens = (await fn()) || [];
          if (itens.length) blocos.push({ chave: chaveBloco, titulo, sigilo: !!sigilo, itens });
        } catch (e) { avisos.push(titulo + ': ' + e.message); }
      };

      await bloco('relatorios', 'Relatórios entregues', false, async () => {
        if (!ids.length) return [];
        const q = await pool.query(
          'SELECT id, tipo, titulo, pdf_filename, data_relatorio, criado_em,' +
          ' length(pdf_base64) AS tamanho FROM axia_relatorios WHERE company_id = ANY($1) ORDER BY criado_em DESC', [idsSql]);
        return q.rows.map(r => ({ id: r.id, titulo: r.titulo, detalhe: r.tipo + ' · ' + (r.pdf_filename || 'arquivo'),
                                  data: r.data_relatorio || r.criado_em, tamanho: Number(r.tamanho) || 0, publicavel: true }));
      });

      await bloco('portal', 'Acesso ao portal', false, async () => {
        const q = await pool.query(
          'SELECT id, empresa_nome, responsavel_nome, email, criado_em, expira_em, acessos_count, ativo, pdf_filename FROM client_access');
        return q.rows.filter(r => daEmpresa(r.empresa_nome)).map(r => ({
          id: r.id, titulo: 'Portal de ' + r.responsavel_nome,
          detalhe: r.email + ' · ' + (r.ativo ? 'ativo' : 'inativo') + ' · ' + (r.acessos_count || 0) + ' acessos',
          data: r.criado_em, publicavel: false }));
      });

      await bloco('disc', 'DISC', false, async () => {
        const q = await pool.query(
          "SELECT c.id, c.nome, c.cargo, c.empresa, c.status, c.origem, c.origem_ref, c.completed_at, c.created_at," +
          " r.resultado->'perfil'->>'sigla' AS sigla" +
          ' FROM axis_disc_convites c LEFT JOIN axis_disc_respostas r ON r.convite_id=c.id ORDER BY c.created_at DESC');
        return q.rows.filter(r => daEmpresa(r.empresa)).map(r => ({
          id: r.id, titulo: r.nome + (r.sigla ? ' · ' + r.sigla : ''),
          detalhe: (r.cargo || 'sem cargo') + ' · ' + (r.origem === 'importado' ? 'importada de ' + (r.origem_ref || 'outra plataforma') : r.status),
          data: r.completed_at || r.created_at, publicavel: r.status === 'finalizada' }));
      });

      await bloco('diagnostico', 'Diagnóstico NR-1', false, async () => {
        if (!ids.length) return [];
        const q = await pool.query(
          'SELECT c.id, c.respondente, c.cargo, c.status, c.created_at, c.respondido_em, r.pct, r.nivel' +
          ' FROM axis_diag_convites c LEFT JOIN axis_diag_respostas r ON r.convite_id=c.id' +
          ' WHERE c.company_id = ANY($1) ORDER BY c.created_at DESC', [idsSql]);
        return q.rows.map(r => ({ id: r.id, titulo: r.respondente || 'Respondente',
          detalhe: (r.cargo || 'sem cargo') + ' · ' + (r.nivel ? r.nivel + ' (' + r.pct + '%)' : r.status),
          data: r.respondido_em || r.created_at, publicavel: !!r.nivel }));
      });

      await bloco('propostas', 'Propostas', false, async () => {
        const q = await pool.query(
          'SELECT id, company_id, cliente, titulo, valor, status, validade, created_at, aberturas FROM axis_propostas ORDER BY created_at DESC');
        return q.rows.filter(r => (r.company_id && ids.indexOf(String(r.company_id)) >= 0) || daEmpresa(r.cliente)).map(r => ({
          id: r.id, titulo: r.titulo,
          detalhe: r.status + (r.valor ? ' · R$ ' + Number(r.valor).toLocaleString('pt-BR', {minimumFractionDigits:2}) : '') +
                   ' · ' + (r.aberturas || 0) + ' aberturas',
          data: r.created_at, publicavel: false }));
      });

      await bloco('lideranca', 'Lideranças 360', false, async () => {
        const q = await pool.query(
          'SELECT id, empresa_id, empresa_nome, gestor_nome, gestor_cargo, status, classificacao_ipl, criado_em FROM avaliacoes_ipl ORDER BY criado_em DESC');
        return q.rows.filter(r => (r.empresa_id && ids.indexOf(String(r.empresa_id)) >= 0) || daEmpresa(r.empresa_nome)).map(r => ({
          id: r.id, titulo: r.gestor_nome,
          detalhe: (r.gestor_cargo || 'sem cargo') + ' · ' + (r.classificacao_ipl || r.status),
          data: r.criado_em, publicavel: r.status === 'relatorio_gerado' || r.status === 'entregue' }));
      });

      await bloco('indicadores', 'Indicadores de saúde', false, async () => {
        if (!ids.length) return [];
        const q = await pool.query(
          'SELECT mes, absenteismo, turnover, afastamentos, updated_at FROM axis_indicadores_saude WHERE company_id = ANY($1) ORDER BY mes DESC', [idsSql]);
        return q.rows.map(r => ({ id: r.mes, titulo: 'Mês ' + r.mes,
          detalhe: 'absenteísmo ' + (r.absenteismo != null ? r.absenteismo + '%' : 'sem dado') +
                   ' · turnover ' + (r.turnover != null ? r.turnover + '%' : 'sem dado') +
                   ' · ' + (r.afastamentos != null ? r.afastamentos + ' afastamentos' : 'sem dado'),
          data: r.updated_at, publicavel: true }));
      });

      // ── Blocos com sigilo: entram no dossie da consultora, nao vao
      // para o portal da empresa com conteudo. O canal de relato so se
      // sustenta se quem falou souber que a empresa nao le o texto.
      await bloco('denuncias', 'Canal de relato seguro', true, async () => {
        if (!ids.length) return [];
        const q = await pool.query(
          'SELECT protocolo, categoria, status, created_at FROM axis_denuncias WHERE company_id = ANY($1) ORDER BY created_at DESC', [idsSql]);
        return q.rows.map(r => ({ id: r.protocolo, titulo: 'Protocolo ' + r.protocolo,
          detalhe: r.categoria + ' · ' + r.status, data: r.created_at, publicavel: false }));
      });

      await bloco('escuta', 'Escuta ativa', true, async () => {
        const q = await pool.query(
          'SELECT id, empresa_id, empresa_nome, setor, classificacao_risco, flag_assedio, created_at FROM conversas_escuta_ativa ORDER BY created_at DESC');
        return q.rows.filter(r => (r.empresa_id && ids.indexOf(String(r.empresa_id)) >= 0) || daEmpresa(r.empresa_nome)).map(r => ({
          id: r.id, titulo: 'Conversa anônima',
          detalhe: (r.setor || 'sem setor') + ' · risco ' + (r.classificacao_risco || 'não classificado') + (r.flag_assedio ? ' · assédio sinalizado' : ''),
          data: r.created_at, publicavel: false }));
      });

      await bloco('casos', 'Rastreamento de casos', true, async () => {
        if (!ids.length) return [];
        const q = await pool.query('SELECT id, dados, created_at FROM axis_casos WHERE company_id = ANY($1) ORDER BY created_at DESC', [idsSql]);
        return q.rows.map(r => ({ id: r.id, titulo: (r.dados && (r.dados.titulo || r.dados.assunto)) || 'Caso',
          detalhe: [(r.dados && r.dados.status), (r.dados && r.dados.gravidade)].filter(Boolean).join(' · ') || 'sem status',
          data: r.created_at, publicavel: false }));
      });

      // Pesquisas e convites do mapeamento vivem no kv_store, nao em tabela
      const pesquisas = (Array.isArray(dados.pesquisas) ? dados.pesquisas : [])
        .filter(p => ids.indexOf(String(p.empresaId)) >= 0);
      if (pesquisas.length) {
        const convites = Array.isArray(dados.convites) ? dados.convites : [];
        blocos.push({ chave:'pesquisas', titulo:'Mapeamento de riscos', sigilo:false,
          itens: pesquisas.map(p => {
            const meus = convites.filter(c => String(c.pesquisaId) === String(p.id));
            const resp = meus.filter(c => c.respondido || c.status === 'respondido').length;
            return { id: p.id, titulo: p.nome || 'Pesquisa',
                     detalhe: resp + ' de ' + meus.length + ' respostas',
                     data: p.criadoEm || null, publicavel: true };
          }) });
      }

      const total = blocos.reduce((s, b) => s + b.itens.length, 0);
      json(200, { ok:true, empresa: { id: companyId || null, nome }, total, blocos, avisos });
    } catch (e) { console.error('[empresa/dossie]', e.message); json(500, { ok:false, error:'Erro ao montar o dossiê.' }); }
    return;
  }

  // ══ PUBLICACAO NO PORTAL DA EMPRESA ════════════════════════════
  // A consultora escolhe, item a item, o que o cliente enxerga. Nada do
  // inventario aparece no portal antes de passar por aqui, e relato
  // seguro, escuta e casos nunca podem ser publicados com conteudo.
  const TIPOS_PUBLICAVEIS = ['relatorio', 'disc-equipe'];

  // ── GET /api/empresa/publicados?empresa= — estado dos interruptores ──
  if (req.method === 'GET' && url === '/api/empresa/publicados') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const chave = chaveEmpresa(params.get('empresa') || '');
      if (!chave) return json(400, { ok:false, error:'Informe a empresa.' });
      const q = await pool.query(
        'SELECT id, tipo, ref_id, titulo, detalhe, publicado_em FROM axis_portal_itens' +
        ' WHERE empresa_chave=$1 ORDER BY publicado_em DESC', [chave]);
      json(200, { ok:true, itens: q.rows });
    } catch (e) { console.error('[empresa/publicados]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── POST /api/empresa/publicar — libera ou tira do portal ─────
  if (req.method === 'POST' && url === '/api/empresa/publicar') {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      const empresa = nomeEmpresa(b.empresa);
      const chave = chaveEmpresa(empresa);
      const tipo = String(b.tipo || '');
      const refId = String(b.ref_id == null ? '' : b.ref_id);
      if (!chave) return json(400, { ok:false, error:'Informe a empresa.' });
      if (TIPOS_PUBLICAVEIS.indexOf(tipo) < 0)
        return json(400, { ok:false, error:'Este tipo de registro não pode ser publicado no portal da empresa.' });

      if (b.publicar === false) {
        await pool.query('DELETE FROM axis_portal_itens WHERE empresa_chave=$1 AND tipo=$2 AND ref_id=$3', [chave, tipo, refId]);
        return json(200, { ok:true, publicado:false });
      }

      let titulo = (b.titulo || '').trim();
      let detalhe = (b.detalhe || '').trim() || null;
      let html = null;

      if (tipo === 'relatorio') {
        // Documento que a consultora ja subiu: o PDF continua guardado em
        // axia_relatorios e o portal busca de la na hora de exibir.
        const q = await pool.query('SELECT id, titulo, tipo, data_relatorio FROM axia_relatorios WHERE id=$1', [refId]);
        if (!q.rows.length) return json(404, { ok:false, error:'Relatório não encontrado.' });
        titulo = titulo || q.rows[0].titulo;
        detalhe = detalhe || (q.rows[0].data_relatorio || null);
      } else if (tipo === 'disc-equipe') {
        // Relatorio de equipe: gerado agora, com o time como esta hoje, e
        // guardado pronto. Assim o cliente ve exatamente o que foi liberado,
        // e nao uma versao que muda sozinha a cada avaliacao nova.
        const modulo = b.modulo === 'pessoal' ? 'pessoal' : 'executivo';
        const doTime = [];
        const qEmp = await pool.query(
          'SELECT c.nome, c.cargo, c.email, c.empresa, c.completed_at, r.resultado' +
          ' FROM axis_disc_convites c JOIN axis_disc_respostas r ON r.convite_id = c.id' +
          " WHERE c.modulo=$1 AND c.status='finalizada' ORDER BY c.completed_at ASC", [modulo]);
        qEmp.rows.forEach(p => { if (chaveEmpresa(p.empresa) === chave) doTime.push(p); });
        if (doTime.length < 2) return json(400, { ok:false, error:'O relatório de equipe precisa de pelo menos 2 avaliações finalizadas.' });
        try {
          require('./disc-graficos.js'); require('./disc-laudo.js');
          const EQ = require('./disc-laudo-equipe.js');
          html = EQ.gerar(doTime, { empresa, modulo });
        } catch (e) {
          console.error('[empresa/publicar disc-equipe]', e.message);
          return json(500, { ok:false, error:'Não consegui gerar o relatório de equipe.' });
        }
        titulo = titulo || ('Relatório de equipe · DISC ' + (modulo === 'pessoal' ? 'Pessoal' : 'Executivo'));
        detalhe = detalhe || (doTime.length + ' avaliações');
      }

      const id = acId('pit');
      await pool.query(
        'INSERT INTO axis_portal_itens (id, empresa_chave, empresa_nome, company_id, tipo, ref_id, titulo, detalhe, html)' +
        ' VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)' +
        ' ON CONFLICT (empresa_chave, tipo, ref_id) DO UPDATE SET titulo=$7, detalhe=$8, html=$9, publicado_em=NOW()',
        [id, chave, empresa, (b.company_id || null), tipo, refId, titulo, detalhe, html]);
      json(200, { ok:true, publicado:true, titulo });
    } catch (e) { console.error('[empresa/publicar]', e.message); json(500, { ok:false, error:'Erro ao publicar.' }); }
    return;
  }

  // ══ AÇÕES DE GESTÃO ════════════════════════════════════════════
  // Duas portas para o mesmo registro. A consultora entra pela ficha da
  // empresa, no painel; a empresa entra pelo portal dela, com a sessão
  // do Axis IA. O conteúdo é o mesmo, e é de propósito: a defesa da
  // empresa e a leitura da consultoria têm que olhar o mesmo documento.
  if (url === '/api/empresa/acoes-gestao' && (req.method === 'GET' || req.method === 'POST')) {
    if (!requireAdminAuth(req)) return json(401, { erro: 'Não autorizado' });
    const b = req.method === 'POST' ? await readBody(req) : {};
    const empresa = nomeEmpresa(req.method === 'POST' ? b.empresa : params.get('empresa'));
    const companyId = String((req.method === 'POST' ? b.company_id : params.get('company_id')) || '').trim();
    if (!chaveEmpresa(empresa) && !companyId) return json(400, { ok: false, error: 'Informe a empresa.' });
    return acoesGestaoResponder(json, { req, companyId, empresa, body: b, autor: b.autor || 'Consultoria AXIS' });
  }

  // Portal da empresa: a sessão diz de quem é o registro, então nada de
  // nome de empresa vindo do cliente. Quem grava aqui é o próprio gestor.
  if (url === '/api/axia/acoes-gestao' && (req.method === 'GET' || req.method === 'POST')) {
    const co = await getAxiaSession(params.get('token'));
    if (!co) return json(401, { ok: false, error: 'Sessão inválida.' });
    const b = req.method === 'POST' ? await readBody(req) : {};
    return acoesGestaoResponder(json, {
      req, companyId: String(co.id), empresa: nomeEmpresa(co.name || ''), body: b,
      autor: b.autor || co.name || 'Empresa'
    });
  }


  // A empresa entra no portal por dois caminhos diferentes: o acesso criado
  // em "Entregar Relatório MRP" (client_access) e o login do Axis IA
  // (axiaSessions). Os documentos publicados sao os mesmos, entao as rotas
  // aceitam as duas sessoes e resolvem a empresa pelo nome.
  async function empresaDaSessao(token) {
    const ca = await getClientAccessSession(token);
    if (ca) return { nome: ca.empresa_nome };
    const co = await getAxiaSession(token);
    if (co) return { nome: co.name };
    return null;
  }

  // ── GET /api/client-access/itens?token= — o que a empresa ve ──
  if (req.method === 'GET' && url === '/api/client-access/itens') {
    const token = params.get('token') || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
    const sess = await empresaDaSessao(token);
    if (!sess) return json(401, { ok:false, error:'Sessão inválida ou expirada.' });
    try {
      const q = await pool.query(
        'SELECT id, tipo, titulo, detalhe, publicado_em FROM axis_portal_itens' +
        ' WHERE empresa_chave=$1 ORDER BY publicado_em DESC', [chaveEmpresa(sess.nome)]);
      json(200, { ok:true, empresa: sess.nome, itens: q.rows });
    } catch (e) { console.error('[client/itens]', e.message); json(500, { ok:false, error:'Erro interno.' }); }
    return;
  }

  // ── GET /api/client-access/item?token=&id= — abre um documento ──
  if (url === '/api/client-access/item') {
    const token = params.get('token') || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
    const sess = await empresaDaSessao(token);
    if (!sess) { res.writeHead(401, { 'Content-Type':'application/json' }); res.end(JSON.stringify({ ok:false, error:'Sessão inválida ou expirada.' })); return; }
    try {
      const q = await pool.query('SELECT * FROM axis_portal_itens WHERE id=$1 AND empresa_chave=$2',
        [params.get('id') || '', chaveEmpresa(sess.nome)]);
      if (!q.rows.length) { res.writeHead(404); return res.end('Documento não encontrado.'); }
      const item = q.rows[0];
      const dl = params.get('download') === '1';

      if (item.tipo === 'disc-equipe' && item.html) {
        const buf = Buffer.from(item.html, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Disposition': dl ? 'attachment; filename="relatorio-de-equipe.html"' : 'inline',
          'Cache-Control': 'private, no-store'
        });
        return res.end(buf);
      }
      if (item.tipo === 'relatorio') {
        const r = await pool.query('SELECT pdf_base64, pdf_filename FROM axia_relatorios WHERE id=$1', [item.ref_id]);
        if (!r.rows.length) { res.writeHead(404); return res.end('Arquivo não encontrado.'); }
        const buf = Buffer.from(r.rows[0].pdf_base64, 'base64');
        const fname = (r.rows[0].pdf_filename || 'relatorio.pdf').replace(/[^\w.\-]/g, '_');
        const ehHtml = /\.html?$/i.test(fname);
        res.writeHead(200, {
          'Content-Type': ehHtml ? 'text/html; charset=utf-8' : 'application/pdf',
          'Content-Disposition': `${dl ? 'attachment' : 'inline'}; filename="${fname}"`,
          'Content-Length': buf.length,
          'Cache-Control': 'private, no-store'
        });
        return res.end(buf);
      }
      res.writeHead(415); res.end('Tipo de documento não suportado.');
    } catch (e) { console.error('[client/item]', e.message); res.writeHead(500); res.end('Erro ao abrir o documento.'); }
    return;
  }

  // ══ PROPOSTAS COMERCIAIS ═══════════════════════════════════════
  // Rotas públicas: quem tem o link é o cliente. Não há login, mas
  // também não há nada dele para vazar: o token dá acesso à própria
  // proposta e a mais nada da plataforma.

  // ── GET /api/proposta/:token ─────────────────────────────────
  if (req.method === 'GET' && url.startsWith('/api/proposta/')) {
    try {
      const tk = decodeURIComponent(url.split('/api/proposta/')[1].split('/')[0] || '');
      const q  = await pool.query('SELECT * FROM axis_propostas WHERE token=$1', [tk]);
      if (!q.rows.length) return json(404, { ok: false, error: 'Proposta não encontrada. Confira o link que você recebeu.' });
      const p = q.rows[0];
      if (p.status === 'arquivada') return json(410, { ok: false, error: 'Esta proposta não está mais disponível.' });
      // preview=1 é a pré-visualização da consultora e não conta abertura:
      // senão o rastreio contaria as visitas dela como interesse do cliente.
      if (params.get('preview') !== '1') {
        await pool.query(`UPDATE axis_propostas SET aberturas = aberturas + 1, ultima_abertura = NOW(),
          primeira_abertura = COALESCE(primeira_abertura, NOW()) WHERE id = $1`, [p.id]);
      }
      json(200, { ok: true, proposta: propPublica(p) });
    } catch (e) { console.error('[proposta/get]', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // ── POST /api/proposta/:token/(aceite|colaborador|reuniao) ───
  if (req.method === 'POST' && url.startsWith('/api/proposta/')) {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'proposta', 60, 3600000))
      return json(429, { ok: false, error: 'Muitas tentativas seguidas. Tente de novo daqui a pouco.' });
    try {
      const partes = url.split('/api/proposta/')[1].split('/');
      const tk   = decodeURIComponent(partes[0] || '');
      const acao = partes[1] || '';
      const q = await pool.query('SELECT * FROM axis_propostas WHERE token=$1', [tk]);
      if (!q.rows.length) return json(404, { ok: false, error: 'Proposta não encontrada.' });
      const p = q.rows[0];
      if (p.status === 'arquivada') return json(410, { ok: false, error: 'Esta proposta não está mais disponível.' });
      const body = await readBody(req);

      if (acao === 'aceite') {
        if (p.status === 'aceita')  return json(409, { ok: false, error: 'Esta proposta já foi aceita.' });
        if (p.status === 'recusada') return json(409, { ok: false, error: 'Esta proposta foi encerrada. Fale com a Clau para reabrir.' });
        if (propExpirada(p))        return json(409, { ok: false, error: 'O prazo desta proposta venceu. Fale com a Clau para reemitir.' });
        const nome = String(body.nome || '').trim().slice(0, 120) || p.contato || p.cliente;
        const m = propMontar(p, body);
        if ((p.pagamentos || []).length && !m.pagamento)
          return json(400, { ok: false, error: 'Escolha a forma de pagamento.' });
        if (m.temPrecos && m.total <= 0)
          return json(400, { ok: false, error: 'Marque pelo menos um item.' });
        const escolha = (m.temPrecos || m.pagamento || m.adicional)
          ? JSON.stringify({ itens: m.itens, adicional: m.adicional, total: m.total, pagamento: m.pagamento })
          : null;
        // O valor cadastrado fica como está; o total escolhido vive em escolha.total.
        const r = await pool.query(`UPDATE axis_propostas SET status='aceita', aceita_por=$1, aceita_em=NOW(),
          aceita_ip=$2, escolha=$4, updated_at=NOW() WHERE id=$3 RETURNING *`,
          [nome, String(ip).slice(0, 60), p.id, escolha]);
        propAvisar('aceite', r.rows[0]);
        return json(200, { ok: true, proposta: propPublica(r.rows[0]) });
      }

      if (acao === 'colaborador') {
        const c = {
          nome:  String(body.nome  || '').trim().slice(0, 120),
          email: String(body.email || '').trim().slice(0, 160),
          setor: String(body.setor || '').trim().slice(0, 80),
          cargo: String(body.cargo || '').trim().slice(0, 80),
          em: new Date().toISOString()
        };
        if (!c.nome || !c.email || !c.setor || !c.cargo)
          return json(400, { ok: false, error: 'Preencha nome, e-mail, setor e cargo.' });
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email))
          return json(400, { ok: false, error: 'E-mail inválido.' });
        const lista = Array.isArray(p.colaboradores) ? p.colaboradores.slice() : [];
        if (lista.length >= 300)
          return json(409, { ok: false, error: 'Limite de cadastro atingido nesta proposta. Fale com a Clau.' });
        if (lista.some(x => String(x.email || '').toLowerCase() === c.email.toLowerCase()))
          return json(409, { ok: false, error: 'Esse e-mail já está na lista.' });
        lista.push(c);
        const r = await pool.query(`UPDATE axis_propostas SET colaboradores=$1, updated_at=NOW() WHERE id=$2 RETURNING *`,
          [JSON.stringify(lista), p.id]);
        // Avisa só no primeiro cadastro: a partir daí a lista é acompanhada
        // no painel, e um e-mail por pessoa viraria enxurrada.
        if (lista.length === 1) propAvisar('colaboradores', r.rows[0]);
        return json(200, { ok: true, proposta: propPublica(r.rows[0]) });
      }

      if (acao === 'reuniao') {
        const data = String(body.data || '').trim().slice(0, 10);
        const obs  = String(body.observacao || '').trim().slice(0, 2000);
        if (!data && !obs) return json(400, { ok: false, error: 'Escolha uma data ou escreva sua observação.' });
        if (data && !/^\d{4}-\d{2}-\d{2}$/.test(data)) return json(400, { ok: false, error: 'Data inválida.' });
        const r = await pool.query(`UPDATE axis_propostas
          SET reuniao_data = COALESCE(NULLIF($1,''), reuniao_data),
              observacao   = COALESCE(NULLIF($2,''), observacao),
              updated_at   = NOW()
          WHERE id=$3 RETURNING *`, [data, obs, p.id]);
        propAvisar('reuniao', r.rows[0]);
        return json(200, { ok: true, proposta: propPublica(r.rows[0]) });
      }

      return json(404, { ok: false, error: 'Ação desconhecida.' });
    } catch (e) { console.error('[proposta/post]', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // ══ CARTELA DE CLIENTES (aba Clientes do painel de propostas) ══
  if (url === '/api/admin/clientes' || url === '/api/admin/clientes/excluir') {
    if (!propAuth(req)) return json(401, { ok: false, erro: 'Não autorizado' });
    const TIPOS = ['site', 'rifa', 'cartao', 'app'];
    const SITS  = ['noar', 'proposta', 'conversa', 'pausa'];
    const linha = r => ({ id: r.id, nome: r.nome, tipo: r.tipo, status: r.status, sobre: r.sobre || '',
      whats: r.whats || '', nota: r.nota || '', links: r.links || [], criadoEm: r.created_at, atualizadoEm: r.updated_at });
    try {
      if (req.method === 'GET' && url === '/api/admin/clientes') {
        const q = await pool.query('SELECT * FROM qma_clientes ORDER BY updated_at DESC');
        return json(200, { ok: true, clientes: q.rows.map(linha) });
      }
      if (req.method === 'POST' && url === '/api/admin/clientes/excluir') {
        const { id } = await readBody(req);
        await pool.query('DELETE FROM qma_clientes WHERE id=$1', [String(id || '')]);
        return json(200, { ok: true });
      }
      if (req.method === 'POST' && url === '/api/admin/clientes') {
        const b = await readBody(req);
        const nome = String(b.nome || '').trim().slice(0, 120);
        if (!nome) return json(400, { ok: false, error: 'Informe o nome do cliente.' });
        const links = (Array.isArray(b.links) ? b.links : []).slice(0, 12).map(l => ({
          r: String((l && l.r) || 'Link').trim().slice(0, 60) || 'Link',
          u: String((l && l.u) || '').trim().slice(0, 400)
        })).filter(l => /^https?:\/\//i.test(l.u));
        const v = [
          nome,
          TIPOS.includes(b.tipo) ? b.tipo : 'site',
          SITS.includes(b.status) ? b.status : 'conversa',
          String(b.sobre || '').trim().slice(0, 160),
          String(b.whats || '').replace(/\D/g, '').slice(0, 15),
          String(b.nota || '').trim().slice(0, 2000),
          JSON.stringify(links)
        ];
        let r;
        if (b.id) {
          r = await pool.query(`UPDATE qma_clientes SET nome=$1, tipo=$2, status=$3, sobre=$4, whats=$5, nota=$6, links=$7,
            updated_at=NOW() WHERE id=$8 RETURNING *`, v.concat([String(b.id)]));
          if (!r.rows.length) return json(404, { ok: false, error: 'Cliente não encontrado.' });
        } else {
          r = await pool.query(`INSERT INTO qma_clientes (id, nome, tipo, status, sobre, whats, nota, links)
            VALUES ($8,$1,$2,$3,$4,$5,$6,$7) RETURNING *`, v.concat(['c_' + crypto.randomBytes(8).toString('hex')]));
        }
        return json(200, { ok: true, cliente: linha(r.rows[0]) });
      }
      return json(405, { ok: false, error: 'Método não permitido.' });
    } catch (e) { console.error('[clientes]', e.message); return json(500, { ok: false, error: 'Erro interno.' }); }
  }

  // ── GET /api/admin/propostas ─────────────────────────────────
  if (req.method === 'GET' && url === '/api/admin/propostas') {
    if (!propAuth(req)) return json(401, { ok: false, erro: 'Não autorizado' });
    try {
      const q = await pool.query('SELECT * FROM axis_propostas ORDER BY created_at DESC');
      const d = await loadData();
      const empresas = (d.axiaCompanies || []).map(c => ({ id: c.id, name: c.name }));
      json(200, { ok: true, propostas: q.rows.map(propAdmin), empresas, baseUrl: SERVER_URL });
    } catch (e) { console.error('[propostas/lista]', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // ── POST /api/admin/propostas (cria ou edita) ────────────────
  if (req.method === 'POST' && url === '/api/admin/propostas') {
    if (!propAuth(req)) return json(401, { ok: false, erro: 'Não autorizado' });
    try {
      const b = await readBody(req);
      const cliente = String(b.cliente || '').trim().slice(0, 160);
      if (!cliente) return json(400, { ok: false, error: 'Nome do cliente é obrigatório.' });
      const email = String(b.email || '').trim().slice(0, 160);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return json(400, { ok: false, error: 'E-mail de contato inválido.' });
      let valor = (b.valor === '' || b.valor == null) ? null : Number(b.valor);
      if (valor != null && (!isFinite(valor) || valor < 0))
        return json(400, { ok: false, error: 'Valor inválido.' });
      // Total automático (21/11/2026): com itens de preço, o valor gravado é
      // sempre a soma do fixo com todos os opcionais, nunca um número digitado.
      const escopoLimpo = propLista(b.escopo);
      const comPreco = escopoLimpo.filter(it => it.tipo && it.preco != null);
      if (comPreco.length) valor = Math.round(comPreco.reduce((s, it) => s + it.preco, 0) * 100) / 100;

      const campos = [
        b.companyId || null,
        cliente,
        String(b.contato || '').trim().slice(0, 120) || null,
        email || null,
        String(b.titulo || '').trim().slice(0, 200) || 'Proposta comercial',
        String(b.resumo || '').trim().slice(0, 900) || null,
        String(b.contexto || '').trim().slice(0, 3000) || null,
        JSON.stringify(escopoLimpo),
        JSON.stringify(propLista(b.etapas)),
        valor,
        String(b.valorNota || '').trim().slice(0, 200) || null,
        String(b.condicoes || '').trim().slice(0, 300) || null,
        b.validade && /^\d{4}-\d{2}-\d{2}$/.test(b.validade) ? b.validade : null,
        b.marca === 'queromeuapp' ? 'queromeuapp' : 'axis',
        (a => a ? JSON.stringify(a) : null)(propAdicional(b.adicional)),
        JSON.stringify(propPagamentos(b.pagamentos))
      ];

      if (b.id) {
        const r = await pool.query(`UPDATE axis_propostas SET company_id=$1, cliente=$2, contato=$3, email=$4,
          titulo=$5, resumo=$6, contexto=$7, escopo=$8, etapas=$9, valor=$10, valor_nota=$11, condicoes=$12,
          validade=$13, marca=$14, adicional=$15, pagamentos=$16, updated_at=NOW() WHERE id=$17 RETURNING *`, campos.concat([b.id]));
        if (!r.rows.length) return json(404, { ok: false, error: 'Proposta não encontrada.' });
        return json(200, { ok: true, proposta: propAdmin(r.rows[0]) });
      }

      const r = await pool.query(`INSERT INTO axis_propostas
        (id, token, company_id, cliente, contato, email, titulo, resumo, contexto, escopo, etapas,
         valor, valor_nota, condicoes, validade, marca, adicional, pagamentos)
        VALUES ($17,$18,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
        campos.concat([propId(), propToken()]));
      json(200, { ok: true, proposta: propAdmin(r.rows[0]) });
    } catch (e) { console.error('[propostas/salvar]', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // ── POST /api/admin/propostas/enviar ─────────────────────────
  if (req.method === 'POST' && url === '/api/admin/propostas/enviar') {
    if (!propAuth(req)) return json(401, { ok: false, erro: 'Não autorizado' });
    try {
      const { id } = await readBody(req);
      const q = await pool.query('SELECT * FROM axis_propostas WHERE id=$1', [id]);
      if (!q.rows.length) return json(404, { ok: false, error: 'Proposta não encontrada.' });
      await propEnviarLink(q.rows[0]);
      const r = await pool.query(`UPDATE axis_propostas SET enviada_em=NOW(), updated_at=NOW(),
        status = CASE WHEN status='rascunho' THEN 'enviada' ELSE status END WHERE id=$1 RETURNING *`, [id]);
      json(200, { ok: true, proposta: propAdmin(r.rows[0]) });
    } catch (e) { console.error('[propostas/enviar]', e.message); json(500, { ok: false, error: e.message || 'Erro ao enviar.' }); }
    return;
  }

  // ── POST /api/admin/propostas/status ─────────────────────────
  if (req.method === 'POST' && url === '/api/admin/propostas/status') {
    if (!propAuth(req)) return json(401, { ok: false, erro: 'Não autorizado' });
    try {
      const { id, status } = await readBody(req);
      if (!PROP_STATUS.includes(status)) return json(400, { ok: false, error: 'Status inválido.' });
      // Voltar para "enviada" limpa o aceite: sem isso a proposta reaberta
      // continuaria mostrando ao cliente uma confirmação que não vale mais.
      const limpa = (status === 'enviada' || status === 'rascunho');
      const r = await pool.query(`UPDATE axis_propostas SET status=$1, updated_at=NOW()
        ${limpa ? ', aceita_por=NULL, aceita_em=NULL, aceita_ip=NULL, escolha=NULL' : ''} WHERE id=$2 RETURNING *`, [status, id]);
      if (!r.rows.length) return json(404, { ok: false, error: 'Proposta não encontrada.' });
      json(200, { ok: true, proposta: propAdmin(r.rows[0]) });
    } catch (e) { console.error('[propostas/status]', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // ── POST /api/admin/propostas/excluir ────────────────────────
  if (req.method === 'POST' && url === '/api/admin/propostas/excluir') {
    if (!propAuth(req)) return json(401, { ok: false, erro: 'Não autorizado' });
    try {
      const { id } = await readBody(req);
      await pool.query('DELETE FROM axis_propostas WHERE id=$1', [id]);
      json(200, { ok: true });
    } catch (e) { console.error('[propostas/excluir]', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // ── POST /api/admin/propostas/importar ───────────────────────
  // Leva os colaboradores cadastrados pelo cliente na proposta para a
  // empresa vinculada, criando setor e cargo que ainda não existirem.
  if (req.method === 'POST' && url === '/api/admin/propostas/importar') {
    if (!propAuth(req)) return json(401, { ok: false, erro: 'Não autorizado' });
    try {
      const { id } = await readBody(req);
      const q = await pool.query('SELECT * FROM axis_propostas WHERE id=$1', [id]);
      if (!q.rows.length) return json(404, { ok: false, error: 'Proposta não encontrada.' });
      const p = q.rows[0];
      if (!p.company_id) return json(400, { ok: false, error: 'Vincule a proposta a uma empresa antes de importar.' });
      const lista = Array.isArray(p.colaboradores) ? p.colaboradores : [];
      if (!lista.length) return json(400, { ok: false, error: 'Nenhum colaborador cadastrado nesta proposta.' });

      const d = await loadData();
      const co = (d.axiaCompanies || []).find(c => c.id === p.company_id);
      if (!co) return json(404, { ok: false, error: 'Empresa vinculada não existe mais.' });
      if (!d.axiaEmployees)   d.axiaEmployees = [];
      if (!d.axiaDepartments) d.axiaDepartments = [];
      if (!d.axiaPositions)   d.axiaPositions = [];
      const agora  = new Date().toISOString();
      const depts  = d.axiaDepartments.filter(x => x.companyId === co.id);
      const poss   = d.axiaPositions.filter(x => x.companyId === co.id);
      let novos = 0, repetidos = 0;

      lista.forEach((c, i) => {
        const jaTem = d.axiaEmployees.some(e => e.companyId === co.id &&
          String(e.email || '').toLowerCase() === String(c.email || '').toLowerCase());
        if (jaTem) { repetidos++; return; }
        if (c.setor && !depts.find(x => x.name === c.setor)) {
          const nd = { id: `dept_${Date.now()}_${i}_${Math.random().toString(36).slice(2)}`, companyId: co.id, name: c.setor, active: true, createdAt: agora };
          d.axiaDepartments.push(nd); depts.push(nd);
        }
        if (c.cargo && !poss.find(x => x.name === c.cargo)) {
          const np = { id: `pos_${Date.now()}_${i}_${Math.random().toString(36).slice(2)}`, companyId: co.id, name: c.cargo, active: true, createdAt: agora };
          d.axiaPositions.push(np); poss.push(np);
        }
        d.axiaEmployees.push({
          id: `emp_${Date.now()}_${i}_${Math.random().toString(36).slice(2)}`,
          companyId: co.id, name: c.nome, email: c.email, setor: c.setor, cargo: c.cargo,
          unidade: '', status: 'ativo', origem: 'proposta', createdAt: agora, updatedAt: agora
        });
        novos++;
      });

      await saveData(d);
      const r = await pool.query('UPDATE axis_propostas SET importada_em=NOW(), updated_at=NOW() WHERE id=$1 RETURNING *', [id]);
      json(200, { ok: true, importados: novos, repetidos, empresa: co.name, proposta: propAdmin(r.rows[0]) });
    } catch (e) { console.error('[propostas/importar]', e.message); json(500, { ok: false, error: 'Erro interno.' }); }
    return;
  }

  // ── GET /proposta/:token — serve a página do cliente ──────────
  if (url.startsWith('/proposta/')) {
    fs.readFile(path.join(DIR, 'proposta.html'), 'utf8', async (err, html) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      // O WhatsApp monta a prévia do link lendo o HTML cru, sem rodar o
      // JavaScript. Por isso título, ícone e og: entram aqui, já com a marca.
      try {
        const tk = decodeURIComponent(url.split('/proposta/')[1].split(/[/?#]/)[0] || '');
        const q = tk ? await pool.query('SELECT cliente, titulo, resumo, marca FROM axis_propostas WHERE token=$1', [tk]) : { rows: [] };
        const p = q.rows[0];
        if (p) {
          const qma = p.marca === 'queromeuapp';
          const nome = qma ? 'Quero Meu App' : 'Axis Consultorias';
          const icone = qma ? QMA_URL + '/icon-512.png' : SERVER_URL + '/axis-logo.png';
          const meta = `<title>Proposta ${propEsc(p.cliente)} · ${nome}</title>
<meta property="og:type" content="website">
<meta property="og:site_name" content="${nome}">
<meta property="og:title" content="${propEsc(p.titulo)} · ${nome}">
<meta property="og:description" content="${propEsc(p.resumo || ('Proposta preparada para ' + p.cliente))}">
<meta property="og:image" content="${icone}">
<meta name="robots" content="noindex">`;
          html = html.replace(/<title>[^<]*<\/title>/, meta)
                     .replace(/<link rel="icon" href="[^"]*">/, `<link rel="icon" href="${qma ? QMA_URL + '/icon-192.png' : SERVER_URL + '/axis-logo.png'}">`)
                     .replace(/<link rel="apple-touch-icon" href="[^"]*">/, `<link rel="apple-touch-icon" href="${qma ? QMA_URL + '/apple-touch-icon.png' : SERVER_URL + '/axis-logo.png'}">`);
        }
      } catch (e) { console.error('[proposta/meta]', e.message); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache, must-revalidate' });
      res.end(html);
    });
    return;
  }

  // ── GET /casamento ───────────────────────────────────────────
  // O anuncio do casamento, mandado no proprio dia para muita gente de uma
  // vez. Rota curta de proposito: e o link que ela vai colar dezenas de
  // vezes no WhatsApp, e /convite-<nome> nao serve porque nao ha um nome.
  if (url === '/casamento' || url === '/casamento/') {
    fs.readFile(path.join(DIR, 'convites', 'anuncio.html'), (err, html) => {
      if (err) { res.writeHead(404); return res.end('Convite não encontrado.'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache, must-revalidate' });
      res.end(html);
    });
    return;
  }

  // ── GET /convites/musica.m4a ─────────────────────────────────
  // A trilha dos convites. Precisa responder a Range: o Safari do iPhone
  // se recusa a tocar audio de um servidor que nao aceita pedido por faixa
  // de bytes, e o iPhone e justamente onde os convidados vao abrir.
  if (url === '/convites/musica.m4a') {
    const arq = path.join(DIR, 'convites', 'musica.m4a');
    fs.stat(arq, (err, st) => {
      if (err) { res.writeHead(404); return res.end('sem trilha'); }
      const cab = {
        'Content-Type': 'audio/mp4',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=604800'
      };
      // Sem expressao regular de proposito: o gerador que escreveu este
      // trecho comia a barra invertida e o d virava d, entao a faixa
      // nunca casava e o servidor devolvia o arquivo inteiro.
      const pedido = String(req.headers.range || '');
      const faixa = pedido.indexOf('bytes=') === 0 ? pedido.slice(6).split('-') : null;
      if (faixa) {
        let ini = faixa[0] ? parseInt(faixa[0], 10) : 0;
        let fim = faixa[1] ? parseInt(faixa[1], 10) : st.size - 1;
        if (!(ini >= 0) || !(fim < st.size) || ini > fim) { ini = 0; fim = st.size - 1; }
        cab['Content-Range']  = 'bytes ' + ini + '-' + fim + '/' + st.size;
        cab['Content-Length'] = fim - ini + 1;
        res.writeHead(206, cab);
        fs.createReadStream(arq, { start: ini, end: fim }).pipe(res);
      } else {
        cab['Content-Length'] = st.size;
        res.writeHead(200, cab);
        fs.createReadStream(arq).pipe(res);
      }
    });
    return;
  }

  // ── GET /convite-<nome> ──────────────────────────────────────
  // Convites do casamento. Página estática e pública de propósito: quem
  // recebe abre no celular sem conta, sem login e sem app. O nome vai na
  // URL porque cada convidado tem a sua carta.
  if (url.startsWith('/convite-')) {
    let nome = url.slice('/convite-'.length);
    if (nome.endsWith('/')) nome = nome.slice(0, -1);
    // so letras: o nome vem da URL e nao pode virar caminho de arquivo
    if (/^[a-z]+$/.test(nome)) {
      const arq = path.join(DIR, 'convites', nome + '.html');
      fs.readFile(arq, (err, html) => {
        if (err) { res.writeHead(404); return res.end('Convite não encontrado.'); }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache, must-revalidate' });
        res.end(html);
      });
      return;
    }
  }

  // ══ CONTRATO DE LOCAÇÃO DE VEÍCULO ═══════════════════════════
  // Página em /contrato, para preencher no celular e imprimir. Tudo o
  // que identifica as partes fica no banco, atrás de senha: o
  // repositório é público e não pode carregar CPF nem endereço.

  if (url === '/contrato' || url === '/contrato/' || url === '/contrato-locacao') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache, must-revalidate' });
    fs.createReadStream(path.join(DIR, 'contrato-locacao.html')).pipe(res);
    return;
  }

  // ── GET /api/locacao/status — já existe senha? ───────────────
  if (req.method === 'GET' && url === '/api/locacao/status') {
    try {
      const d = await loadData();
      json(200, { ok: true, definida: !!(d.locacaoSenha && d.locacaoSenha.hash) });
    } catch (e) { json(200, { ok: true, definida: true }); }
    return;
  }

  // ── POST /api/locacao/senha — cadastrar ou trocar ────────────
  if (req.method === 'POST' && url === '/api/locacao/senha') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'locsenha', 10, 3600000))
      return json(429, { ok: false, error: 'Muitas tentativas. Espere um pouco.' });
    try {
      const b = await readBody(req);
      const nova = String(b.senhaNova || '');
      if (nova.length < 6) return json(400, { ok: false, error: 'A senha precisa de pelo menos 6 caracteres.' });
      const d = await loadData();
      const jaTem = !!(d.locacaoSenha && d.locacaoSenha.hash);
      if (jaTem) {
        const confere = b.senhaAtual && hubHash(String(b.senhaAtual), d.locacaoSenha.sal) === d.locacaoSenha.hash;
        if (!confere && !(await locAutorizado(req)))
          return json(401, { ok: false, error: 'Senha atual incorreta.' });
      }
      const sal = crypto.randomBytes(16).toString('hex');
      d.locacaoSenha = { sal, hash: hubHash(nova, sal), definidaEm: new Date().toISOString() };
      await saveData(d);
      _locSegredoCache = { valor: null, ate: 0 };
      json(200, { ok: true, token: await locSessaoNova() });
    } catch (e) {
      console.error('locacao senha:', e.message);
      json(500, { ok: false, error: 'Não consegui salvar a senha.' });
    }
    return;
  }

  // ── POST /api/locacao/entrar ─────────────────────────────────
  if (req.method === 'POST' && url === '/api/locacao/entrar') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip, 'locentrar', 12, 900000))
      return json(429, { ok: false, error: 'Muitas tentativas. Espere 15 minutos.' });
    try {
      const b = await readBody(req);
      const senha = String(b.senha || '');
      if (process.env.ADMIN_API_TOKEN && senha === process.env.ADMIN_API_TOKEN)
        return json(200, { ok: true, token: (await locSessaoNova()) || process.env.ADMIN_API_TOKEN });
      const d = await loadData();
      if (!(d.locacaoSenha && d.locacaoSenha.hash))
        return json(400, { ok: false, error: 'Ainda não existe senha. Recarregue a página para criar a sua.' });
      if (hubHash(senha, d.locacaoSenha.sal) !== d.locacaoSenha.hash)
        return json(401, { ok: false, error: 'Senha incorreta.' });
      json(200, { ok: true, token: await locSessaoNova() });
    } catch (e) { json(500, { ok: false, error: 'Erro ao entrar.' }); }
    return;
  }

  // ── Daqui para baixo, toda rota de locação exige sessão ──────
  if (url.startsWith('/api/locacao/')) {
    if (!(await locAutorizado(req))) return json(401, { ok: false, error: 'Entre com a senha.' });
    try {
      if (req.method === 'GET' && url === '/api/locacao/lista') {
        const r = await pool.query(
          `SELECT id, locatario, placa, updated_at FROM axis_locacoes
           WHERE id NOT IN ('modelo','frota') ORDER BY updated_at DESC LIMIT 200`);
        return json(200, { ok: true, locacoes: r.rows.map(l => ({
          id: l.id, locatario: l.locatario, placa: l.placa, atualizado: l.updated_at
        })) });
      }

      if (req.method === 'GET' && url === '/api/locacao/abrir') {
        const id = String(params.get('id') || '');
        if (!id) return json(400, { ok: false, error: 'Falta o id da locação.' });
        const r = await pool.query('SELECT dados FROM axis_locacoes WHERE id = $1', [id]);
        if (!r.rows.length) return json(200, { ok: true, dados: null, fotos: [] });
        const f = await pool.query(
          'SELECT id, url, legenda, ordem FROM axis_locacao_fotos WHERE locacao_id = $1 ORDER BY ordem', [id]);
        return json(200, { ok: true, dados: r.rows[0].dados, fotos: f.rows });
      }

      if (req.method === 'POST' && url === '/api/locacao/salvar') {
        const b = await readBody(req);
        if (!b.id || !b.dados) return json(400, { ok: false, error: 'Falta o id ou os dados.' });
        const resumo = b.resumo || {};
        await pool.query(
          `INSERT INTO axis_locacoes (id, dados, locatario, placa, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (id) DO UPDATE SET dados = $2, locatario = $3, placa = $4, updated_at = NOW()`,
          [String(b.id), JSON.stringify(b.dados), String(resumo.nome || ''), String(resumo.placa || '')]
        );
        return json(200, { ok: true });
      }

      if (req.method === 'POST' && url === '/api/locacao/excluir') {
        const b = await readBody(req);
        if (!b.id) return json(400, { ok: false, error: 'Falta o id da locação.' });
        await pool.query('DELETE FROM axis_locacao_fotos WHERE locacao_id = $1', [String(b.id)]);
        await pool.query('DELETE FROM axis_locacoes WHERE id = $1', [String(b.id)]);
        return json(200, { ok: true });
      }

      if (req.method === 'POST' && url === '/api/locacao/ler-documento') {
        const b = await readBody(req);
        const arquivos = Array.isArray(b.arquivos) ? b.arquivos.slice(0, 4) : [];
        if (!arquivos.length) return json(400, { ok: false, error: 'Nenhum arquivo recebido.' });

        const conteudo = [];
        for (const a of arquivos) {
          const dados = String(a.dados || '');
          if (!dados) continue;
          // Word e PDF de contrato passam fácil de 5 MB por causa das imagens
          // embutidas, então o teto é alto: o que pesa aqui é a memória do
          // servidor, não o custo da leitura.
          if (dados.length > 14000000) return json(413, { ok: false, error: 'Arquivo de ' + Math.round(dados.length * 0.75 / 1048576) + ' MB, acima do limite de 10 MB. Mande uma foto em vez do arquivo inteiro.' });
          const tipo = String(a.tipo || '');
          const nome = String(a.nome || 'documento');
          if (tipo.startsWith('image/')) {
            conteudo.push({ type: 'image', source: { type: 'base64', media_type: tipo === 'image/png' ? 'image/png' : 'image/jpeg', data: dados } });
          } else if (tipo === 'application/pdf' || /\.pdf$/i.test(nome)) {
            // CNH digital e documento assinado pelo Serpro trazem os dados como
            // imagem dentro do PDF: o texto extraível é só o carimbo do
            // certificado. Com pouco texto, o PDF inteiro vai para a leitura
            // visual, que enxerga a página como ela é.
            let textoPdf = '';
            try { textoPdf = String((await pdfParse(Buffer.from(dados, 'base64'))).text || '').trim(); }
            catch (e) { textoPdf = ''; }
            if (textoPdf.replace(/\s+/g, ' ').length >= 600) {
              conteudo.push({ type: 'text', text: 'Texto do PDF "' + nome + '":\n' + textoPdf.slice(0, 40000) });
            } else {
              conteudo.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: dados } });
            }
          } else if (/\.docx$/i.test(nome) || tipo.indexOf('wordprocessingml') >= 0) {
            conteudo.push({ type: 'text', text: 'Texto do documento Word "' + nome + '":\n' + docxParaTexto(Buffer.from(dados, 'base64')).slice(0, 40000) });
          } else {
            return json(400, { ok: false, error: 'Só consigo ler foto, PDF ou Word.' });
          }
        }
        if (!conteudo.length) return json(400, { ok: false, error: 'Nenhum arquivo legível.' });

        const pessoa = (extra) => Object.assign({
          nome: { type: 'string' }, nacionalidade: { type: 'string' }, nascimento: { type: 'string' },
          natural: { type: 'string' }, estadoCivil: { type: 'string' }, profissao: { type: 'string' },
          cpf: { type: 'string' }, rg: { type: 'string' }, endereco: { type: 'string' }, whatsapp: { type: 'string' }
        }, extra || {});

        const CAMPOS = {
          locatario: pessoa({ cnh: { type: 'string' }, categoria: { type: 'string' } }),
          locadora:  pessoa(),
          anuente:   pessoa(),
          veiculo: {
            marcaModelo: { type: 'string' }, especie: { type: 'string' }, ano: { type: 'string' },
            cor: { type: 'string' }, combustivel: { type: 'string' }, placa: { type: 'string' },
            renavam: { type: 'string' }, chassi: { type: 'string' }, km: { type: 'string' } },
          seguro: {
            apolice: { type: 'string' }, seguradora: { type: 'string' }, franquia: { type: 'string' },
            vigenciaIni: { type: 'string' }, vigenciaFim: { type: 'string' }, cnpjFinanceira: { type: 'string' } },
          valores: {
            semanal: { type: 'string' }, caucao: { type: 'string' }, pagamento: { type: 'string' },
            multaIndicacaoValor: { type: 'string' }, multaIndicacaoPct: { type: 'string' }, foro: { type: 'string' } }
        };
        const DESCRICAO_BLOCO = {
          locatario: 'o motorista que vai alugar o carro',
          locadora:  'a locadora, quem aluga o carro',
          anuente:   'o proprietário do carro',
          veiculo:   'o veículo',
          seguro:    'o seguro do veículo',
          valores:   'os valores da locação'
        };

        // Quando o pedido vem de um bloco da tela, o esquema fica só com
        // ele: assim a CNH do motorista não tem para onde escorregar.
        const BLOCO_PEDIDO = CAMPOS[String(b.bloco || '')] ? String(b.bloco) : null;
        const propriedades = { documento: { type: 'string', description: 'Que documento é este, em duas ou três palavras.' } };
        if (BLOCO_PEDIDO) {
          propriedades[BLOCO_PEDIDO] = { type: 'object', properties: CAMPOS[BLOCO_PEDIDO] };
        } else {
          Object.keys(CAMPOS).forEach(k => { propriedades[k] = { type: 'object', properties: CAMPOS[k] }; });
        }

        const FERRAMENTA = {
          name: 'preencher_contrato',
          description: 'Devolve apenas os campos que estão legíveis no documento enviado.',
          input_schema: { type: 'object', properties: propriedades, required: ['documento'] }
        };

        const sistema = [
          'Você lê documentos brasileiros e extrai dados para um contrato de locação de veículo.',
          'Devolva SOMENTE o que estiver escrito e legível. Nunca deduza, nunca complete, nunca invente.',
          'Campo que não aparece no documento fica de fora da resposta.',
          'Formatos: CPF como 000.000.000-00, CNPJ como 00.000.000/0000-00, datas como dd/mm/aaaa,',
          'placa e chassi em letras maiúsculas sem espaço, endereço numa linha só terminando em CEP 00000-000,',
          'valores em reais só com os números, como 1500 ou 1500,50.',
          'CNH: nome, CPF, nascimento, número de registro (campo cnh) e categoria vão para locatario.',
          'CRLV ou documento do carro: os dados vão para veiculo.',
          'Comprovante de residência: só o endereço da pessoa.',
          'Contrato já preenchido: respeite os papéis descritos nele, locadora, locatário e interveniente-anuente.'
        ].join(' ') + (BLOCO_PEDIDO
          ? ' Este pedido é do bloco "' + BLOCO_PEDIDO + '", que descreve ' + DESCRICAO_BLOCO[BLOCO_PEDIDO] +
            '. Devolva SOMENTE esse bloco, mesmo que o documento traga dados de outras partes.'
          : '');

        const anthropic = getAnthropicClient();
        const resp = await anthropic.messages.create({
          model: 'claude-sonnet-5',
          max_tokens: 2000,
          system: sistema,
          tools: [FERRAMENTA],
          tool_choice: { type: 'tool', name: 'preencher_contrato' },
          messages: [{ role: 'user', content: conteudo.concat([{ type: 'text', text: 'Extraia os dados deste documento.' }]) }]
        });
        const uso = (resp.content || []).find(c => c.type === 'tool_use');
        if (!uso) return json(200, { ok: false, error: 'Não consegui ler nada deste documento.' });
        return json(200, { ok: true, campos: uso.input || {} });
      }

      if (req.method === 'POST' && url === '/api/locacao/foto') {
        const b = await readBody(req);
        if (!b.locacaoId || !b.id || !b.url) return json(400, { ok: false, error: 'Faltam dados da foto.' });
        if (String(b.url).length > 400000) return json(413, { ok: false, error: 'Foto grande demais.' });
        await pool.query(
          `INSERT INTO axis_locacao_fotos (id, locacao_id, url, legenda, ordem)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (id) DO UPDATE SET url = $3, legenda = $4, ordem = $5`,
          [String(b.id), String(b.locacaoId), String(b.url), String(b.legenda || ''), Number(b.ordem) || 0]
        );
        return json(200, { ok: true });
      }

      if (req.method === 'POST' && url === '/api/locacao/foto/apagar') {
        const b = await readBody(req);
        if (!b.id) return json(400, { ok: false, error: 'Falta o id da foto.' });
        await pool.query('DELETE FROM axis_locacao_fotos WHERE id = $1', [String(b.id)]);
        return json(200, { ok: true });
      }
    } catch (e) {
      console.error('locacao:', e.message);
      return json(500, { ok: false, error: 'Erro no servidor ao salvar a locação.' });
    }
  }

  // ── Ícone de tela inicial ─────────────────────────────────────
  // O iPhone procura estes endereços na raiz quando não consegue usar o
  // <link rel="apple-touch-icon"> da página; sem eles o atalho vira letra ou print.
  const _icRaiz = (url === '/apple-touch-icon.png' || url === '/apple-touch-icon-precomposed.png' || url === '/favicon.ico');
  if (url === '/disc.webmanifest') {
    const m = JSON.stringify({
      name: 'DISC | AXIS', short_name: 'DISC', start_url: '/disc-pessoal', display: 'browser',
      background_color: '#000000', theme_color: '#1F1F1F',
      icons: [
        { src: '/img/icone-ax-clau-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/img/icone-ax-clau-512.png', sizes: '512x512', type: 'image/png' }
      ]
    });
    res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Content-Length': Buffer.byteLength(m) });
    return res.end(m);
  }

  // ── Servir arquivos estáticos ─────────────────────────────────
  let filePath = path.join(DIR, url === '/' ? 'AXIS_NR1_MVP.html' : _icRaiz ? '/axis-logo.png' : url);
  fs.readFile(filePath, (err, fileData) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const ext  = path.extname(filePath);
    const mimeMap = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg' };
    const mime = mimeMap[ext] || 'application/octet-stream';
    // A plataforma muda todo dia. Sem isto o navegador serve JS antigo por horas,
    // e o usuario ve nome de campo, texto e regra de uma versao anterior.
    // no-cache nao desliga o cache: obriga a revalidar antes de reusar.
    const headers = { 'Content-Type': mime, 'Content-Length': fileData.length };
    if (ext === '.js' || ext === '.html' || ext === '.css') headers['Cache-Control'] = 'no-cache, must-revalidate';
    else if (ext === '.png' || ext === '.jpg') headers['Cache-Control'] = 'public, max-age=86400';
    res.writeHead(200, headers);
    res.end(fileData);
  });
  }).catch(err => {
    console.error('❌ Erro não capturado no handler:', err.message, err.stack);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ erro: 'Erro interno do servidor.' }));
    }
  });
});

// ── Iniciar ────────────────────────────────────────────────────
// server.listen roda SEMPRE primeiro, incondicional. O banco NUNCA pode
// derrubar o processo HTTP (lição do incidente "app não respondeu" no Railway).
// initDB roda em paralelo com retry e nunca chama process.exit.
server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('═══════════════════════════════════════════════════════');
  console.log('✅ AXIS Insight NR-1 — NUVEM ONLINE');
  console.log(`   🌐  URL: ${SERVER_URL || 'https://seu-app.railway.app'}`);
  console.log(`   🖥  Porta: ${PORT}`);
  console.log('   📧  Email: ' + (process.env.GMAIL_USER || '⚠️ GMAIL_USER não configurado'));
  console.log('═══════════════════════════════════════════════════════');
  console.log('');
});

async function initDBWithRetry(maxTentativas = 5) {
  for (let i = 1; i <= maxTentativas; i++) {
    try { await initDB(); return; }
    catch (e) {
      console.error(`❌ initDB falhou (tentativa ${i}/${maxTentativas}):`, e.message);
      if (i < maxTentativas) await new Promise(r => setTimeout(r, 3000 * i));
    }
  }
  console.error('⚠️ initDB não concluído após todas as tentativas. App segue no ar; rotas que dependem do banco falharão até a conexão normalizar.');
}
// A conta de demonstração abria o módulo de Lideranças 360° vazio, e quem
// entra pelo link da vitrine não consegue criar nada, porque a escrita é
// bloqueada. Por isso a avaliação fictícia é semeada aqui, uma única vez.
// O marcador no kv_store impede que ela volte sozinha se for apagada.
async function semearDemoVitrine() {
  try {
    const d = await loadData();
    if (d.iplDemoSemeado) return;
    const co = (d.axiaCompanies || []).find(c => c.email === AXIS_EMPRESA_EMAIL);
    if (!co) return;
    const criou = await IPL_DEMO.garantirIPLDemo(pool, { empresaId: co.id, empresaNome: co.name });
    const atual = await loadData();
    atual.iplDemoSemeado = new Date().toISOString();
    await saveData(atual);
    if (criou) console.log('✅ Vitrine: avaliação 360° de demonstração criada.');
  } catch (e) {
    console.error('[demo vitrine]', e.message);
  }
}

initDBWithRetry().then(semearDemoVitrine);

process.on('uncaughtException',  e => console.error('uncaughtException:', e && e.message));
process.on('unhandledRejection', e => console.error('unhandledRejection:', e && (e.message || e)));
