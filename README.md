# RC Headline — Playout de GC para vMix (v2.10)

Playout em HTML5 (fundo transparente, 1920×1080) com API de controle própria,
pensada para ser usada por um controlador externo (ex.: programa Windows em
C++/ImGui). Todos os elementos têm controle independente, entrada e saída
animadas, e podem ser disparados individualmente, em grupo ou por presets.

## Elementos

| ID          | O que é                                                    | Ações extras            |
|-------------|------------------------------------------------------------|-------------------------|
| `tag`       | Selo no canto superior direito ("URGENTE", "PLANTÃO"…)     |                         |
| `title`     | Barra de título da manchete                                |                         |
| `name`      | Entrevistado (nome + função) sobreposto ao título, com tempo em tela |               |
| `headline`  | Faixa principal (linha única esticada ou duas linhas)      |                         |
| `ticker`    | Faixa inferior com texto em loop                           | `add`, `remove`         |
| `clock`     | Relógio sobre o início do ticker (`18:59 PM`)              |                         |
| `live`      | Participação externa: AO VIVO / POR TELEFONE / VIDEOCHAMADA… + local, repórter e hora local | |
| `credit`    | Crédito de imagens ("IMAGENS: CINEGRAFISTA AMADOR")        |                         |
| `countdown` | Contagem regressiva, progressiva ou até um horário         | `start`, `pause`, `reset` |
| `breaking`  | Plantão em destaque: faixa grande no meio da tela (selo, texto, linha de apoio) |  |
| `infobox`   | Quadro de dados: tempo, cotações, placar (linhas `Rótulo \| Valor \| Variação`) |  |
| `quote`     | Citação em destaque (texto, autor, cargo) |  |
| `social`    | Redes sociais: uma rede ou várias (`networks`, linhas `rede \| perfil`), formatos barra/lista/rodízio, 5 posições |  |
| `stinger`   | Transição de tela cheia (toca e sai sozinho); usa cores e logo do perfil |  |
| `logo`      | Logo do programa: `src` (`img/arquivo.png` ou URL), `anchor` (posição), `x`/`y` (deslocamento em px), `scale` |  |

Ações válidas para todos: `in`, `out`, `toggle`, `update`.

---

## 1. Executar

Requisito: **Node.js 18+** (sem dependências). `node server.js` — no Windows, `iniciar.bat`.

| Endereço                               | Uso                                        |
|----------------------------------------|--------------------------------------------|
| `http://IP:8088/playout`          | Browser Input do vMix (1920×1080)          |
| `http://IP:8088/control`          | Painel de controle e editor de layout      |
| `http://IP:8088/producao`         | **Produção**: espelho de manchetes e GCs de convidados para operação ao vivo |
| `http://IP:8088/login`            | **Entrar** (usuário, senha e código de verificação) |
| `http://IP:8088/campo`            | **Campo** (celular): repórter dispara manchete e convidados |
| `http://IP:8088/comerciais`       | **Comerciais**: cadastro de clientes e GCs para o disparo automático de VTs |
| `http://IP:8088/usuarios`         | Usuários, senhas e sessões (cada um troca a própria senha) |
| `http://IP:8088/api/schema`            | Descrição completa da API (para o C++)     |

Todas as páginas pedem login, **menos o playout** (`/playout`), que o vMix
abre sem senha. Veja a seção 1.1.

`config.json`: porta, token, grupos, perfil inicial e valores padrão.
`profiles.json` e `presets.json` são editados pela API/painel (ou à mão).
`state.json` é criado automaticamente e guarda o que está no ar.

Os endereços funcionam **com ou sem** `.html` (`/producao` = `/producao.html`;
também `/controle` e `/painel` levam ao painel). Endereços antigos com `.html`
continuam valendo — não é preciso reconfigurar o vMix.

**vMix**: Add Input → Web Browser → URL do playout, 1920×1080. O fundo já é
transparente. Recarregar o input (Refresh) restaura tudo como estava, inclusive
perfil e ajustes de layout.

## 1.1 Login, usuários e acesso

- **Tela de login** (`/login`): usuário, senha e um **código de verificação**
  (captcha) gerado pelo próprio servidor — imagem com 5 caracteres distorcidos,
  sem depender de internet nem de serviços externos. Cada código vale para uma
  tentativa e expira em 5 min; ↻ gera outro.
- **Sessão**: cookie seguro (HttpOnly, SameSite) que dura **12 h** sem uso e
  se renova a cada uso (`auth.sessionHours` no `config.json`; mínimo 5 h).
  Sobrevive a reiniciar o servidor (`sessions.json`). Sair: menu 👤 → Sair, ou
  `/logout`.
- **Proteção**: 8 senhas erradas para o mesmo usuário bloqueiam esse usuário
  por 5 min; muitas falhas do mesmo IP bloqueiam por 1 min. Pedidos de outros
  sites com o cookie são recusados.
- **Perfis de acesso**:

  | Perfil | Abre | Pode |
  |---|---|---|
  | `admin` | tudo | tudo, inclusive usuários e sessões |
  | `operador` | Produção, Painel, Comerciais, Campo | toda a operação |
  | `comercial` | Comerciais | cadastro e disparo de comerciais (`/api/commercial*`) |
  | `campo` | Campo | só `/api/field/*` |

  Quem abre uma página que o perfil não permite volta à sua página inicial
  com um aviso.
- **users.json** — base dos usuários:

  ```json
  { "users": [
    { "name": "Ana Lima", "user": "ana", "role": "campo", "password": "senha-inicial" }
  ] }
  ```
  Ao ler o arquivo, o servidor troca `password` (texto) por `hash` (scrypt) e
  regrava o arquivo — a senha em texto some. Para criar alguém ou redefinir uma
  senha à mão, escreva `"password"` de novo. `"active": false` bloqueia o
  usuário. O arquivo é relido quando muda (sem reiniciar). Sem `users.json`, o
  servidor cria um `admin` com senha aleatória e mostra no console.
  O pacote vem com `admin` / `admin2026`, `operador` / `operador2026`,
  `comercial` / `comercial2026`, `ana` / `campo2026` e `carlos` / `trocar123`
  — **troque as senhas** em `/usuarios` antes de usar.
- **Página Usuários** (`/usuarios`): todos trocam a própria senha; o admin
  cria, edita, desativa e exclui usuários, troca senhas (encerrando as sessões
  daquele usuário) e vê/encerra as sessões ativas. Sempre fica pelo menos um
  administrador.
- **Automação e RC Controle** não usam login: usam o **token da API**
  (`X-API-Key`). Se o `config.json` não tiver `token`, o servidor gera um ao
  iniciar, grava no arquivo e mostra no console. `commercialToken` e
  `fieldToken` continuam valendo só para as rotas deles.
- **Sem acesso livre**: o playout precisa só de `/api/events` e
  `/api/playout/report`, que continuam abertos; todo o resto da API exige
  sessão ou token.
- Para desligar o login (rede isolada, testes): `"auth": {"enabled": false}`
  — volta o comportamento antigo (token opcional). `"captcha": false` desliga só
  o código de verificação.
- Fora da rede local, publique o servidor atrás de HTTPS (proxy reverso ou
  túnel) ou VPN; com HTTPS o cookie é marcado como `Secure`.

Parâmetros de teste do playout (não use no ar): `?bg=checker`, `?bg=000000`,
`?guides=1` (áreas seguras), `?debug=1`, `?fit=1`, `?noreport=1`,
`?server=http://host:8088`, `?standalone=1`.

## 2. Área segura

Todos os elementos ficam dentro do **title safe de 90%** (96 px nas laterais,
54 px em cima e embaixo). A grade inferior é empilhada a partir da margem
inferior: ticker → headline → título. Para mudar, ajuste `--safe-*`,
`--ticker-height`, `--headline-height`, `--title-height` e `--stack-gap`
(no `theme.css`, no painel ou por `POST /api/layout`) — tudo acompanha.

## 3. Customização visual — camadas

```
theme.css            base (cores, fontes, tamanhos, posições, animações padrão)
  └ perfil ativo     profiles.json        → /api/profiles
     └ ajustes ao vivo                    → /api/layout (painel "Layout e tema")
        └ "style" de um disparo           → { "style": { "--bg": "#C00" } }
```

Arquivos CSS: `theme.css` (editar), `effects.css` (efeitos prontos),
`animations.css` (@keyframes), `profiles.css` (regras extras por perfil),
`fonts.css` (@font-face), `playout.css` (estrutura).

**Fontes próprias**: copie os arquivos para `public/fonts/`, declare o
`@font-face` em `fonts.css` e use o nome em `--font-base` (ou `--font-headline`
etc.) — no theme.css, no painel, ou via `/api/layout`.

## 4. Efeitos de entrada/saída

Por elemento, com `effectIn`, `effectOut` (ou `effect` para os dois) e
`effectSwap` (troca de texto com o elemento no ar). Ficam gravados no elemento
até serem trocados; perfis também podem defini-los.

`wipe` `wipe-right` `wipe-up` `wipe-down` `center` `diagonal` `slide-up`
`slide-down` `slide-left` `slide-right` `push` `stretch` `skew` `flip` `fade`
`zoom` `pop` `bounce` `blur` `typewriter` `cut` — vazio = padrão do tema.

Troca de texto (`effectSwap`): `up` `down` `left` `fade` `cut`.

## 5. Perfis de exibição e variações

O **perfil** é a identidade visual (cores, fontes, formas, efeitos). Todo
perfil tem **três variações**, escolhidas pelos botões **NORMAL / URGENTE /
CRÍTICO** no topo da Produção e do painel (ou `Alt+1/2/3`):

| Variação  | Uso |
|-----------|-----|
| `normal`  | O próprio perfil |
| `urgente` | Plantão, notícia extraordinária, breaking: cores de alerta, tag pulsando, entradas rápidas |
| `critico` | Fatais, policiais, tragédias: tons sóbrios/cinza, nada pisca, transições lentas |

Trocar de perfil **mantém a variação** (ex.: em CRÍTICO, mudar de A Voz da
Cidade para Global News continua em CRÍTICO). Trocar de variação mantém o
perfil. Nada sai do ar: o que está no ar muda de cor na hora.

| Perfil         | NORMAL | URGENTE | CRÍTICO |
|----------------|--------|---------|---------|
| `normal` (RC Padrão) | visual do theme.css | Plantão / extraordinária (vermelho, filete amarelo, "PLANTÃO") | Sóbrio (acidentes e tragédias) |
| `avozdacidade` | **A Voz da Cidade**: azul, moldura dourada, itálico pesado | faixa vermelha com moldura dourada | Dark (fatais/policiais): grafite, logo P&B |
| `redacao`      | Redação 24h: faixa branca, vermelho vivo | Breaking: faixa vermelha | Sóbrio: vermelho vira grafite |
| `global`       | Global News: marinho em degradê | Breaking: faixa vermelha, tag branca | Sóbrio: cinza-azulado |
| `grafite`      | Estúdio Grafite: filetes laranja | Alerta: filetes vermelhos | Neutro: sem laranja |
| `claro`        | Claro institucional | título e filete vermelhos | Sóbrio: preto e cinza |
| `eleicoes`     | Eleições / apuração: roxo e ciano | destaque magenta-vermelho | Sóbrio: ardósia |
| `esporte`      | verde e amarelo | alerta vermelho | Sóbrio: grafite |
| `comercial`    | informe publicitário | tag vermelha | Sóbrio |

Um perfil tem `vars` (variáveis CSS por escopo: `global` ou um elemento),
`data` (padrões por elemento: textos de tag, efeitos, variantes, velocidade do
ticker…) e `variations` — `{ "urgente": {name, vars, data}, "critico": {…} }`,
camadas aplicadas **por cima** do perfil. Um perfil sem variação própria usa a
**genérica** (`DEFAULT_VARIATIONS` em `js/gc-schema.js`): URGENTE com tag
vermelha pulsando; CRÍTICO deixa toda a arte em tons de cinza.

- **Criar uma variação**: ajuste o visual na aba Layout do painel e use
  "Salvar o visual atual como variação" (ou `POST /api/profiles/{id}/capture`
  com `{"variation":"urgente","name":"Plantão"}`).
- **CSS por variação** (`profiles.css`): `html[data-profile="ID"][data-variation="critico"]`.
  O playout marca `data-profile`, `data-variation` e `data-variation-src`
  (`base`, `profile` ou `default`).
- **Compatibilidade**: ids antigos continuam aceitos — `extraordinaria` =
  `normal` + URGENTE, `acidente` = `normal` + CRÍTICO, `avozdacidade-urgente`,
  `avozdacidade-dark` (e qualquer `perfil-urgente` / `perfil-dark`). Arquivos
  `profiles.json` e projetos da v2.4 são convertidos automaticamente.

A logo d'A Voz da Cidade está em `public/img/a-voz-da-cidade.png`. Presets
prontos: `avc-abertura`, `avc-urgente`, `avc-dark`, `plantao` (URGENTE do
perfil atual) e `encerramento` (volta a NORMAL).

## 6. Produção (producao.html)

Interface compacta para operar o programa ao vivo. Tudo fica salvo no servidor
(`productions.json`) e sincronizado entre todas as telas abertas.

- **Monitores PREVIEW (contorno verde) e PROGRAMA (contorno vermelho)**: o
  PREVIEW mostra só o item clicado, no tema com que ele vai entrar, e acompanha a
  edição em tempo real; o PROGRAMA é a saída real. Os rótulos ficam fora da imagem.
- **Variações no topo**: NORMAL / URGENTE / CRÍTICO do perfil ativo
  (`Alt+1/2/3`; com `Shift` a troca acontece atrás do stinger). O seletor ao
  lado troca o perfil mantendo a variação. O monitor PROGRAMA mostra a
  variação no ar.
- **No ar com tema** (▾ ao lado do ▶, ou `Shift+Enter`): coloca o item no ar
  trocando a variação ou o perfil na mesma transição (ex.: manchete entrando já
  em URGENTE ou CRÍTICO). Passar o mouse sobre a opção mostra o resultado no
  PREVIEW. Manchetes e plantões também podem ter "Variação ao entrar no ar" e
  "Perfil ao entrar no ar" fixos no editor.
- **Filtro do espelho**: busca por texto (títulos, manchetes, rótulos, notas; `/`
  foca a busca), tipos (Manchete, Ao vivo, Crédito… — `Ctrl`+clique isola um
  tipo) e estado (no ar, fora do ar, próximo, urgentes, com tema, com notas). A
  busca também filtra grupos e convidados; o filtro fica salvo no navegador.
- **✦ Animações**: entrada, saída e troca de texto de cada elemento, com teste
  no PREVIEW e "aplicar a todos". O que você escolhe aqui fica **fixado**: vale em
  todos os perfis e vai no arquivo do projeto; ↺ devolve ao padrão do perfil.
- **Diálogos próprios** de confirmação (Enter confirma, Esc cancela; em ações
  destrutivas o foco começa em "Cancelar").
- **Produções**: um espelho por programa/dia. Crie, renomeie, defina o perfil
  padrão, duplique e exclua.
- **Espelho**: manchetes (título + manchete, com selo URGENTE/EXCLUSIVO/AO VIVO/PLANTÃO), ao vivo,
  crédito, título, tag, ticker, relógio, logo e contagem. Rótulo interno e notas.
  Arraste para reordenar; o próximo fica marcado **PRÓXIMO** (`Espaço`).
- **Grupos**: conjuntos de itens disparados (▶) e desligados (■) juntos, na
  ordem da lista e com intervalo configurável — ex.: "Ticker + hora",
  "Plantão (tag + ticker + hora)". Monte com "＋ Item" ou "＋ Do espelho".
  O selo mostra **ON AIR** (todos no ar) ou **PARCIAL**.
- **Grupos fixos (estruturais)**: viram botões na barra "Fixos" e não saem com
  **LIMPAR CONTEÚDO** (que tira todo o resto). **LIMPAR TUDO** (`Shift+Esc`)
  tira absolutamente tudo.
- **Botões com memória** (barra superior): clicar com o elemento no ar tira;
  clicar de novo reexibe exatamente o último conteúdo (o texto aparece no botão).
- **Logo (⚙)**: liga/desliga, imagem, posição em 9 âncoras ou "sobre o lower
  third", deslocamento X/Y e escala — tudo ao vivo. **💾 Salvar posição** guarda
  a configuração; **↺ Posição salva** volta a ela. Trocar de perfil nunca altera
  a posição da logo.
- **Salvar / abrir projeto**: "⬇ Salvar projeto" baixa um arquivo `.json` com
  tudo (perfis, presets, produções, grupos, layout ao vivo, conteúdo dos
  elementos e posição salva da logo). "⬆ Abrir projeto" carrega o arquivo,
  tira tudo do ar e substitui as configurações. Também disponível no painel de
  controle. O arquivo não inclui porta nem token.
- **Convidados (GCs)**: cadastro rápido (nome, função, tempo + Enter); teclas
  `1`–`9` disparam/tiram os 9 primeiros.
- **ON AIR**: calculado pelo estado real — vale para disparos feitos de qualquer
  lugar (painel, API, controlador C++).
- **Estilo alternativo**: campos de "estilo" (antes "variante") são uma lista de
  visuais prontos do tema, ex.: tag *Pulsante*, *Amarelo (exclusivo)*. Para criar
  um novo: regra `#gc-ELEMENTO.is-variant-ID` no theme.css + entrada em
  `VARIANTS` no `js/gc-schema.js`.
- Teclado: `↑↓` seleciona, `←→` troca entre espelho, grupos e convidados,
  `Enter` no ar, `Esc` tira, `E` edita, `Del` exclui, `N` novo convidado,
  `Ctrl+S` salva, `Alt+1/2/3` variação, `L` trava, `R` rodízio, `?` atalhos.

## 6.0f Novidades da v2.10

### Campo: "Voltar com a manchete desligada"
Na página de campo há a opção **Voltar com a manchete desligada** (fica salva
na conta do repórter). Com ela marcada, ao **FINALIZAR**: a manchete do campo
sai do ar e a manchete (título e GC) que estava no ar antes do campo **não
volta** — o resto (ticker, relógio, logo…) volta normalmente. Desmarcada, tudo
volta como estava. O botão passa a dizer "volta sem a manchete" e a
confirmação explica o que vai acontecer.

A **Produção é avisada** na hora: faixa laranja no topo ("Ana Lima voltou com
a MANCHETE DESLIGADA", com a manchete que não voltou), um toque sonoro curto e
um aviso. Botões: **▶ Disparar a manchete anterior** (põe de volta exatamente a
que estava) ou **OK, entendi**. O aviso fica até alguém fechar, em todas as
telas da Produção.

Correção importante: no fim de qualquer exibição externa (campo ou VT) o
playout podia deixar no ar elementos que o servidor já tinha tirado (ex.: a
manchete do campo e o relógio continuavam na tela). Causa: uma atualização de
dados cancelava a saída agendada do elemento. Corrigido no motor do playout
(`gc-playout.js`) — agora a tela sempre confere com o estado do servidor.

### OCULTAR / REEXIBIR (break)
Botão **OCULTAR** no topo da Produção (e no Painel), tecla **B**: tira do ar
**tudo** que está visível, com animação de saída, e guarda exatamente como
estava. O botão vira **REEXIBIR · N** (âmbar, pulsando) e o monitor PROGRAMA
mostra "BREAK". REEXIBIR devolve tudo do mesmo jeito: mesmos textos, mesmo
ticker, mesma logo; o GC de convidado volta com o tempo que faltava.
- Botão direito: ocultar tudo menos a logo, menos logo e relógio, sem
  animação; reexibir sem animação; descartar o que está guardado.
- O que entrar no ar durante o break não é atropelado: na volta, só entra o
  que não estiver no ar. "Ocultar também o que entrou depois" junta ao guardado.
- O rodízio automático espera durante o break. Fica salvo no servidor
  (sobrevive a recarregar a página ou reiniciar).

### Barra FIXOS: adicionar
Botão **＋ FIXO** na barra: *Novo fixo* (ticker + relógio, ticker, relógio,
logo, tag, título, crédito, ao vivo, contagem, redes, dados ou vazio) — cria o
grupo fixo e abre o editor para preencher; *Fixar o item selecionado do
espelho*; *Tornar fixo um grupo existente*. No espelho, botão direito →
**📌 Fixar na barra FIXOS**. Botão direito num fixo: ligar/desligar, editar,
deixar de ser fixo, ocultar da barra.

### Stinger: escolher sem tocar
O **▾** ao lado de ◆ Stinger (ou botão direito nele) agora **só seleciona** o
estilo — nada vai ao ar. O estilo escolhido aparece no botão (ex.: CORTINA) e
vale para todos os próximos stingers: botão ◆, item "no ar com stinger",
troca de variação com stinger, API. *Automático* volta ao estilo do
perfil/variação. *◆ Tocar agora* continua no mesmo menu.

### Tema Apple
☰ → Aparência: **Apple** (claro, macOS/iOS) e **Apple escuro** (macOS Dark
Mode) — fonte do sistema (SF), cantos arredondados, botões com sombra fina,
menus e janelas em vidro fosco com destaque azul do sistema, barras de
rolagem finas, chips em pílula. Vale para todas as páginas (Produção,
painel, comerciais, campo, usuários, login). O ◐ alterna entre os dois.
A barra do topo da Produção agora se compacta sozinha em telas de 1280 a
1720 px, sem esconder botões.

## 6.0e Novidades da v2.9

### Barra FIXOS / NO AR
- Sem barra de rolagem: role com a **roda do mouse** sobre a barra ou pelas
  setas **‹ ›** que aparecem nas pontas quando há mais botões do que cabem
  (as pontas ganham um esmaecido indicando que há mais).
- Passe o mouse num botão e clique no **×** para **ocultá-lo da barra**. O
  botão **⋯** no fim da barra lista todos (marque/desmarque), tem a opção
  *"Esconder os que não têm o que reexibir"* e *"Mostrar todos"*. A escolha
  fica salva neste computador. Botão direito num botão também abre essas opções.

### Onde o editor aparece
☰ → **Aparência** → *Onde o editor aparece*, ou os botões no topo do próprio editor:
- **Painel** — como antes, abaixo do PROGRAMA.
- **Janela** — janela solta, arrastável pela barra de título e redimensionável
  pelo canto; posição e tamanho ficam salvos. Os monitores ganham a coluna inteira.
- **Modal** — centralizado, por cima de tudo, com o fundo escurecido.

Na Janela e no Modal, um clique só mostra o item no PREVIEW; para editar use
✎, a tecla **E** ou o botão direito → *Editar*. **Esc** fecha.

### Menu de contexto (botão direito)
Em todos os itens do **ESPELHO**, **GRUPOS**, **CONVIDADOS** e do **Banco de GCs**:
- Espelho: colocar no ar / tirar · no ar com stinger · no ar em NORMAL,
  URGENTE ou CRÍTICO (passar o mouse mostra a variação no PREVIEW) · marcar
  como PRÓXIMO · ver no Preview · editar · duplicar · mover para o topo/fim ·
  copiar texto · **cor do rótulo** · excluir.
- Grupos: ligar todos · desligar todos · tornar fixo (vai para a barra do topo).
- Convidados: GC no ar · no ar por 5 s, 15 s ou fixo · guardar no banco.
- O botão **◆ Stinger** com o botão direito escolhe o estilo da transição.

**Cores de rótulo**: vermelho, laranja, amarelo, verde, ciano, azul, roxo e
rosa — pintam o número do item, para separar blocos do espelho de relance.

### Selos (TAG) — 12 estilos
`variant` do elemento `tag`: `""` (do perfil), `urgente` (brilho pulsante),
`exclusivo` (preto e amarelo com barra lateral e ◆), `aovivo` (ponto piscando),
`plantao` (degradê vermelho com reflexo), `alerta` (zebrado animado),
`dourado` (metálico com reflexo), `invertido`, `escuro`, `contorno`, `pulse`,
`piscante`. Funcionam em todos os perfis (as cores do perfil são respeitadas,
o estilo muda por cima). Na manchete da Produção, o campo **Selo junto**
escolhe URGENTE, EXCLUSIVO, AO VIVO ou PLANTÃO — cada um entra com o seu estilo.

### Stinger — 6 estilos e fim sem travada
`faixas`, `cortina`, `barras`, `diagonal`, `circulo`, `persiana`. A animação
foi refeita: a saída é contínua até o último quadro (antes havia um trecho
lento e parado no fim). Cada perfil tem um estilo padrão e um por variação
(ex.: A Voz da Cidade — faixas no NORMAL, barras no URGENTE, cortina no
CRÍTICO). Na manchete, **Entrar sempre com stinger** faz o item entrar sempre
pela transição. Os vídeos para o vMix (3 versões d'A Voz da Cidade, ProRes
4444 + WebM com alfa) estão em `stinger/` — leia `stinger/LEIA-ME.txt`.

### Redes sociais
Item **＋ Redes** no espelho, botão **⚙** ao lado de REDES na barra do topo
ou ☰ → *Redes sociais*. WhatsApp, YouTube, Instagram e Facebook (e, opcionais,
X, TikTok, site, e-mail, telefone):
- **Formato**: *Barra* (todas lado a lado), *Lista* (uma embaixo da outra),
  *Rodízio* (uma de cada vez, troca a cada N s) ou *Uma rede*.
- **Posição**: topo esquerda/direita, acima do lower third esquerda/direita, centro.
- **Ícones**: cores das redes, cor do perfil ou fundo branco. Título do quadro,
  chamada no fim e saída automática.
- **Logos oficiais**: os ícones que vêm no sistema são desenhos genéricos.
  Para usar as logos oficiais, coloque os arquivos em `public/img/social/`
  com o nome da rede: `whatsapp.svg`, `youtube.svg`, `instagram.svg`,
  `facebook.svg` (ou `.png`). O playout passa a usá-las sozinho (em até 30 s).

### Banco de GCs (convidados organizados)
Aba **★ Banco** na coluna de GCs da Produção. Todo GC que vai ao ar entra no
banco sozinho (desligue com `"guestbook": {"autoLearn": false}`), e a
**categoria é decidida pela função**: Autoridades (prefeito, vereador,
secretário…), Segurança (PM, delegado, bombeiro, sargento…), Justiça, Saúde,
Educação, Especialistas, Economia, Esporte, Cultura, Religião, Comunidade
(morador, comerciante…), Equipe da emissora e Outros. Dá para escolher a
categoria à mão, marcar ★ favoritos e pôr palavras-chave.
- Busca instantânea por nome, função, categoria ou palavra-chave; filtros
  Favoritos, Recentes e Mais usados. **Enter** põe o primeiro resultado no ar,
  **Shift+Enter** adiciona aos convidados da produção.
- **Busca rápida**: **Ctrl+K** ou **G** em qualquer lugar da Produção (ou 🔍).
- Ao digitar o nome de um convidado novo, o banco sugere nome e função.
- **⇪ Importar**: cole uma lista, uma pessoa por linha (`Nome — Função`).
- Arquivo: `guestbook.json` (entra no backup e no exportar/importar projeto).

### Página de campo
- **Convidados e rascunho ficam na conta do repórter** (servidor,
  `field.json`): aparecem em qualquer celular em que ele entrar e só saem
  quando ele mesmo apagar. O que estava salvo só no aparelho é levado para o
  servidor no primeiro acesso.
- Ao digitar o nome, sugere pessoas do Banco de GCs.
- **Ao finalizar**: com "Voltar com a manchete desligada" (v2.10), a
  manchete anterior não volta e a Produção é avisada; sem a opção, tudo volta
  como estava. Para forçar sempre, para todos: `config.json` →
  `"takeover": {"field": {"skipRestore": ["headline","title","name"]}}`
  (o mesmo vale para `"commercial"`). Padrão: `[]`.

### Cores dos botões
☰ → **Aparência** → *Cores dos botões*: Azul (padrão), Vermelho no ar,
Âmbar, Grafite, Roxo, Verde (o antigo) ou **Personalizado** (escolha a cor de
"no ar", "tirar" e "limpar/excluir"). Vale para todas as páginas deste
computador (Produção, painel, comerciais, campo, usuários). Verde e vermelho
dos monitores PREVIEW/PROGRAMA continuam fixos, por convenção.

### Outros
- A aba do navegador mostra **● NO AR** quando há GC no ar (útil com a
  Produção em segundo plano).
- Itens do espelho: *Duplicar* e *Marcar como próximo* também pela API (7.4b).

## 6.0d Comerciais — cadastro e disparo automático (comerciais.html)

O sistema de VT (ou a automação da playlist) não precisa mandar os textos:
basta o **nome do cliente**.

```bash
curl -X POST http://IP:8088/api/commercial/auto -H "Content-Type: application/json" -d '{"client":"bom-preco"}'
curl "http://IP:8088/api/commercial/auto?client=Supermercado%20Bom%20Preço"   # também por GET
curl -X POST http://IP:8088/api/commercial/end                                 # fim do VT
```

O servidor procura o cliente em **`commercials.json`** (pelo ID ou pelo nome,
sem diferenciar maiúsculas e acentos), escolhe o GC e faz o mesmo que
`/api/commercial/start`: suspende o playout do operador, mostra título,
manchete, ticker e relógio do cliente e, ao fim (`/end` ou a duração do GC),
devolve tudo como estava. Chamar `auto` com outro cliente durante o VT troca
os gráficos direto (o que o novo GC não tem sai do ar).

**commercials.json** — um cliente pode ter vários GCs:

```json
{ "clients": [ {
    "id": "bom-preco", "name": "Supermercado Bom Preço", "active": true,
    "profile": "comercial", "variation": "normal", "clock": true,
    "mode": "sequence", "notes": "",
    "gcs": [ {
      "id": "picanha", "label": "Oferta picanha", "title": "Oferta da semana",
      "headline": "Picanha a R$ 49,90 o quilo | Só neste fim de semana",
      "ticker": ["Aberto todos os dias até 22h", "Entrega grátis acima de R$ 150"],
      "duration": 30, "active": true, "validFrom": "", "validUntil": "2026-12-31"
    } ]
} ] }
```

- `profile` / `variation`: tema do VT (vazio = o perfil que estiver no ar).
- `mode` — com vários GCs válidos: `sequence` (alterna a cada disparo; a
  posição sobrevive a reinícios), `first` (sempre o primeiro) ou `random`.
- `duration` (s): encerra sozinho; `0` = até `/api/commercial/end`.
- `active`, `validFrom`, `validUntil` (AAAA-MM-DD): só GCs ativos, dentro da
  validade e com manchete ou ticker vão ao ar. Cliente inativo ou sem GC válido
  → HTTP 409; cliente desconhecido → 404.
- Para forçar um GC: `{"client":"bom-preco","gc":"picanha"}` ou
  `/api/commercial/auto/bom-preco/picanha`. `duration` e `cut` no pedido
  substituem os do cadastro.

O arquivo pode ser editado à mão: o servidor o relê quando muda no disco (se
ficar com erro de JSON, continua com a versão anterior e avisa no console).

**Página Comerciais**: lista de clientes com busca, GCs válidos hoje e
quantas vezes cada um foi ao ar hoje (do as-run); editor do cliente e dos
GCs (reordenar, duplicar, ativar, validade), prévia no perfil/variação do
cliente, comando pronto para a automação (copiar curl/URL), botões para
testar no ar e encerrar o VT, importar/exportar o `commercials.json` (mesclar
ou substituir). `Ctrl+S` salva, `Ctrl+N` novo cliente, `/` busca. Abre com o login de perfil comercial, operador ou admin.

Cada VT entra no **as-run** como "VT comercial — ENTROU / SAIU", com cliente,
GC e duração. A base de comerciais vai junto no arquivo de projeto e nos
backups.

## 6.0c Página de campo — celular (campo.html)

Página para o repórter ou operador de campo, feita para o celular. Usa as
rotas `/api/field` (seção 7.4e): ao disparar, assume o playout como
"Equipe de campo"; ao finalizar, a programação da redação volta como estava.

- **Login**: pela tela `/login` (com o código de verificação), com um usuário
  de perfil `campo` (ou operador/admin). Abrir `/campo` sem sessão leva ao
  login e volta. Sair: botão **Sair** no topo.
- **Manchete**: NORMAL / URGENTE / CRÍTICO (variações do perfil que está no
  ar), título e manchete (`|` força a 2ª linha). Opções: selo (URGENTE,
  PLANTÃO, ATENÇÃO… conforme o perfil), manter o ticker da redação, relógio.
- **Convidados**: nome e função ficam salvos na conta do repórter (v2.9); "NO AR" mostra o GC
  sobre o título pelo tempo escolhido (5, 8, 12, 20 s ou fixo); "TIRAR" tira.
- **DISPARAR** (com confirmação): coloca no ar; com a manchete já no ar e o
  texto alterado, vira **ATUALIZAR** (laranja). **FINALIZAR** devolve o playout
  à redação.
- **Situação no topo**: LIVRE, NO AR — VOCÊ (com cronômetro), OCUPADO (outro
  repórter ou VT comercial), BLOQUEADO (pelo operador) ou SEM CONEXÃO. Se a
  redação encerrar a exibição, o celular vibra e avisa.
- **Prévia**: "Rascunho" mostra como a manchete vai entrar, no perfil e
  variação certos; "Programa" mostra o que está no ar; "Ocultar" economiza
  bateria e dados.
- Um repórter não altera nem finaliza a exibição de outro; o operador da
  Produção pode encerrar qualquer uma ou bloquear o campo (interruptor
  **Campo**). A tela não apaga enquanto a manchete estiver no ar.
- Rascunho salvo na conta (vale em qualquer aparelho), tema claro/escuro (◐) e atalho na tela inicial
  (Compartilhar → Adicionar à Tela de Início).

**Rede e segurança**: o celular precisa alcançar o servidor (mesma rede, VPN
ou túnel). Fora da rede local, use HTTPS (proxy reverso ou túnel) ou VPN.
`users.json` e `sessions.json` não são servidos pela web nem entram no
arquivo de projeto.

## 6.0b Recursos de operação (v2.6)

- **Aparência da interface** (☰ → Aparência, ou ◐ no topo para alternar
  claro/escuro): temas **Estúdio** (padrão), **Grafite**, **Console**, **Noite**
  (brilho mínimo para sala escura), **Claro**, **Cinza**, **Apple** e
  **Apple escuro** (v2.10), e seis cores de
  destaque. Vale para a Produção e o Painel, fica salvo no navegador e não
  muda nada no ar. Verde e vermelho seguem reservados para PREVIEW e NO AR.
- **🔒 Travar operação** (`L`): bloqueia disparos por clique, duplo clique e
  teclado para evitar acidentes durante o ao vivo. **LIMPAR TUDO**
  (`Shift+Esc`) continua funcionando.
- **⟳ Rodízio automático** (`R`): escolha itens do espelho e o intervalo; o
  servidor coloca um a cada N segundos, em ciclo, mesmo com a página fechada.
  Barra de progresso no espelho, ⏭ pula, ■ para. Para sozinho em LIMPAR, ao
  carregar projeto e espera durante exibição externa.
- **Tempo no ar**: o selo ON AIR de cada item mostra há quanto tempo ele está
  no ar (`onAirMs` também em `GET /api/status`).
- **Relatório as-run** (☰ → Relatório as-run): tudo que entrou e saiu do ar e
  as trocas de perfil/variação, com hora, origem e texto. Um CSV por dia em
  `asrun/AAAA-MM-DD.csv` (separador `;`, abre no Excel). Desligue com
  `"asRun": false` no config.json.
- **Backups automáticos** (☰ → Backups): cópia completa do projeto em
  `backups/` ao iniciar e sempre que perfis, presets ou produções mudam (no
  máximo a cada 10 min; ficam os 40 últimos). Restaurar grava antes um backup
  do estado atual. Config: `"backups": false`, `"backupMinutes": 10`,
  `"backupKeep": 40`.
- **Atalhos** (`?`): lista completa de teclas.

## 6.0a Controles avançados, monitores e stinger

- **⚙ Elementos** (Produção): para cada elemento — IN/OUT com ou sem animação,
  deslocamento X/Y, escala, opacidade, cores de fundo e texto, tamanho, estilo
  e caixa do texto, efeitos e durações de entrada/saída e **saída automática**
  (`autoOut`, em segundos, vale para qualquer elemento). Tudo é ajuste ao vivo,
  vale por cima do perfil e vai no arquivo do projeto.
- **Duplo clique** em um item: coloca no ar; se já estiver no ar, tira.
- **Monitores ampliados**: ⤢ em cada monitor ou tecla `F` (lado a lado);
  alterna Preview / Lado a lado / Programa; `Esc` fecha.
- **Stinger**: botão "◆ Stinger" no topo, `POST /api/stinger/in`, ou
  "◆ No ar com stinger" no menu ▾ de um item — o item (e a troca de tema)
  entra no ponto de corte, escondido pela transição. A versão em vídeo para a
  transição Stinger do vMix está na pasta `stinger/` (ProRes 4444 com alfa,
  ponto de corte em 850 ms; 3 estilos).
- O menu **☰** do topo reúne nova/duplicar/renomear/excluir produção e
  salvar/abrir projeto.

## 6.0 Ancoragem automática

- **Sem manchete no ar**, título e GC de convidado descem para logo acima do
  ticker (mesma posição mesmo com o ticker fora) e ficam maiores
  (`--title-solo-height`, `--title-solo-size`). Quando a manchete entra, eles
  sobem suavemente para a posição normal.
- **Crédito de imagens** fica à direita, apoiado na manchete (ou acima do ticker
  sem manchete) e desvia da logo quando ela está "sobre o lower third".

## 6.1 Regras de comportamento

- **Headline**: `|` força a 2ª linha. Sem `|`, mede o texto: cabe em uma linha →
  linha única com escala vertical maior; não cabe → quebra automática.
  `mode`: `auto` | `single` | `multi`. Excesso é comprimido até `--min-scale-x`.
- **Entrevistado**: entra sobre o título (que é ocultado por baixo e volta
  depois), sai após `duration` s (`0` = manual). Disparar de novo reinicia o tempo.
- **Ticker**: reinicia pela direita assim que o texto sai da tela (borda do
  relógio). `apply=loop` aplica mudanças no próximo ciclo; `now` na hora.
- **Contagem**: `mode=down` (usa `duration`), `up` (cronômetro) ou `target`
  (`target="21:30"` ou data ISO). `autostart=true` inicia ao entrar no ar;
  `endAction=hide` tira do ar ao terminar; `endText` substitui o `00:00`.
- **Ao vivo**: `kind` = `aovivo` `telefone` `video` `satelite` `gravado`
  `reprise` `arquivo` (define rótulo e cor); `label` personaliza o rótulo;
  `showTime` + `timezone` mostram a hora local do link.
- **Grupos** (`config.json`): `lowerthird`, `tickerbar`, `field` (live + credit),
  `all`. `in` entra em sequência e pula elementos vazios e o entrevistado; `out`
  sai na ordem inversa.

---

## 7. API REST — referência

Todas as rotas aceitam **GET com query string** ou **POST com JSON**. Sucesso:
`{"ok":true,...}`. Erro: `{"ok":false,"error":"..."}` com 400/401/404.
CORS liberado.

### 7.1 Leitura

| Rota | Retorna |
|------|---------|
| `GET /api/status` | **Estado de tudo, com os textos** (exige sessão ou token — seção 7.5): elementos no ar, texto legível de cada um, dados completos, tempo restante do entrevistado, valor da contagem, linhas do headline como o playout desenhou, estado real reportado pelo playout (`entering/in/leaving/out`), perfil ativo, playouts conectados |
| `GET /api/status/{elemento}` | O mesmo para um elemento |
| `GET /api/state` | Estado bruto (dados + visibilidade + layout efetivo + grupos) |
| `GET /api/{elemento}` | Dados e visibilidade de um elemento |
| `GET /api/schema` | **Descrição completa**: elementos, campos (tipo, rótulo, limites, opções, padrão), ações, efeitos, tipos de "ao vivo", variáveis de layout editáveis por escopo, grupos, perfis e presets. Ideal para gerar a interface do controlador |
| `GET /api/effects` | Lista de efeitos e de trocas de texto |
| `GET /api/layout` | Layout efetivo (perfil + ajustes) |
| `GET /api/layout/schema` | Variáveis de layout editáveis (tipo, unidade, faixa) |
| `GET /api/layout/css` | Layout atual exportado como CSS |
| `GET /api/profiles` · `/api/profiles/{id}` | Perfis |
| `GET /api/presets` · `/api/presets/{id}` | Presets |
| `GET /api/log?limit=50` | Últimos comandos (hora, origem, ação, texto) |
| `GET /api/config` · `GET /api/health` | Configuração / saúde do servidor |
| `GET /api/events` | Stream SSE: `sync`, `command`, `state`, `look` |

Exemplo de `GET /api/status` (resumido):

```json
{
  "ok": true,
  "profile": { "id": "normal", "name": "RC Padrão", "variation": "urgente", "variationLabel": "URGENTE", "hasOverrides": false },
  "onAir": ["headline", "title", "ticker", "clock"],
  "elements": {
    "headline": {
      "visible": true,
      "text": "Fogo atinge matagal | Moradores pedem ação",
      "playout": "in",
      "layout": { "lines": ["Fogo atinge matagal", "Moradores pedem ação"], "split": "pipe", "scale": [1, 1], "overflow": false },
      "data": { "text": "...", "mode": "auto", "effectIn": "", "...": "..." }
    },
    "name":      { "visible": true, "text": "Ana Lima — Deputada", "remainingMs": 4200, "data": { } },
    "countdown": { "visible": false, "text": "AO VIVO EM — 01:00", "countdown": { "display": "01:00", "ms": 60000, "running": false, "ended": false } }
  },
  "playouts": [ { "id": "po-k3x9a1", "ip": "192.168.0.20", "ageMs": 1200, "states": { "headline": "in" } } ]
}
```

### 7.2 Comandos de elemento

| Rota | Descrição |
|------|-----------|
| `/api/{elemento}/in` | Define dados (opcional) e coloca no ar |
| `/api/{elemento}/out` | Tira do ar |
| `/api/{elemento}/toggle` | Alterna |
| `/api/{elemento}/update` | Muda dados; no ar, troca com animação |
| `/api/ticker/add` | `item` (texto), `position` = `end` \| `start` \| índice |
| `/api/ticker/remove` | `index` (aceita negativo), ou `item` (texto), ou `all=true` |
| `/api/countdown/start` · `/pause` · `/reset` | `reset` aceita `start=true` |

Parâmetros comuns: `cut` (sem animação), `delay` (ms), `variant`, `effectIn`,
`effectOut`, `effect`, `effectSwap`, `style` (objeto de variáveis CSS, só JSON).
`variant` aceita os estilos listados em `GET /api/schema` → `variants`.

Campos por elemento (tipos completos em `/api/schema`):

| Elemento | Campos |
|----------|--------|
| `tag` | `text` |
| `title` | `text`, `sub` |
| `name` | `name`, `role`, `duration` (s), `duckTitle` |
| `headline` | `text`, `mode` |
| `ticker` | `items` (array ou uma linha por item), `text` (itens separados por `\|`), `separator`, `speed` (px/s), `apply` |
| `clock` | `format` (`HH mm ss A`, `[literal]`), `timezone` |
| `live` | `kind`, `label`, `location`, `detail`, `showTime`, `timezone`, `dot` |
| `credit` | `prefix`, `text` |
| `countdown` | `label`, `mode`, `duration`, `target`, `endText`, `endAction`, `autostart` |
| `breaking` | `label`, `text`, `sub` |
| `infobox` | `title`, `rows` (array ou uma por linha: `Rótulo \| Valor \| Variação`; `+`/`▲` verde, `-`/`▼` vermelho), `footer` |
| `quote` | `text`, `author`, `role` |
| `social` | `mode` (`single`, `bar`, `stack`, `cycle`), `title`, `networks` (array ou uma por linha: `rede \| perfil`), `network` + `handle` (modo `single`), `text` (chamada), `position` (`top-left`, `top-right`, `bottom-left`, `bottom-right`, `center`), `icons` (`marca`, `tema`, `branco`), `interval` (s, rodízio). Redes: `whatsapp`, `youtube`, `instagram`, `facebook`, `x`, `tiktok`, `site`, `email`, `telefone` |
| `stinger` | `src` (logo central; vazio = logo do programa), `duration` (ms), `transition` (`faixas`, `cortina`, `barras`, `diagonal`, `circulo`, `persiana`; vazio = do perfil) |
| todos | `autoOut` — sai sozinho após N segundos (0 = não) |
| `logo` | `src`, `alt`, `anchor` (`lowerthird`, `top-left`, `top-center`, `top-right`, `middle-left`, `middle-right`, `bottom-left`, `bottom-center`, `bottom-right`), `x`, `y` (px), `scale` |

### 7.3 Grupos, lote e presets

| Rota | Descrição |
|------|-----------|
| `/api/group/{grupo}/in` · `out` · `toggle` | `stagger` (ms); `data` por elemento: `{"data":{"title":{"text":"..."},"headline":{"text":"..."}}}` |
| `/api/all/in` · `/api/all/out` | Grupo `all` |
| `/api/in` · `/api/out` · `/api/toggle` | Grupo avulso: `{"elements":["title","headline"]}` |
| `POST /api/batch` | `{"commands":[ ... ]}` — cada item pode ser um comando de elemento, de grupo, `{"profile":"id"}`, `{"layout":{escopo:{...}}}` ou `{"preset":"id"}`; elementos, grupos e perfis aceitam `delay` (ms) |
| `/api/presets/{id}/run` | Executa um preset |
| `POST /api/presets/{id}` | Cria/atualiza: `{"name","description","commands":[...]}` |
| `/api/presets/{id}/delete` (ou `DELETE /api/presets/{id}`) | Exclui |
| `/api/clear` | Tira tudo do ar sem animação |
| `/api/reset` | Tira tudo, volta dados e layout ao padrão |

### 7.4 Perfis e layout

| Rota | Descrição |
|------|-----------|
| `/api/profiles/{id}/apply` | Aplica mantendo os ajustes ao vivo; `keepOverrides=false` os descarta; `variation=urgente` escolhe a variação (sem ela, mantém a atual); `stinger=1` troca atrás do stinger |
| `/api/variation/{normal\|urgente\|critico}` | Troca só a variação do perfil atual (`profile` opcional, `stinger=1`, `delay`) |
| `GET /api/variation` | Perfil e variação no ar |
| `GET /api/profiles/{id}/look?variation=critico` | Visual + dados de uma combinação, sem aplicar (prévia) |
| `GET /api/profiles/{id}/variations[/{v}]` | Variações do perfil (`custom: false` = genérica) |
| `POST /api/profiles/{id}/variations/{v}` | Grava a variação: `{"name","vars","data"}`; `.../{v}/delete` volta à genérica |
| `POST /api/profiles/{id}` | Cria/atualiza: `{"name","description","vars":{escopo:{...}},"data":{elemento:{...}}}` |
| `/api/profiles/{id}/capture` | Salva o visual atual como perfil (`name`, `description`, `includeData`, `apply`); com `variation=urgente\|critico` salva como variação desse perfil |
| `/api/profiles/{id}/delete` | Exclui (o `normal` não pode ser excluído) |
| `POST /api/layout` | Ajuste ao vivo: `{"vars":{"global":{"--safe-bottom":"70px"},"headline":{"--bg":"#C00"}}}`; valor `null` remove o ajuste |
| `GET /api/layout?scope=headline&--bg=%23C00` | Mesmo ajuste via GET |
| `/api/layout/reset` | Remove ajustes (`scope` opcional) |

Escopos: `global`, `tag`, `title`, `name`, `headline`, `ticker`, `clock`,
`live`, `credit`, `countdown`.

Em `/api/batch` e presets: `{"profile":"global","variation":"critico"}` ou só
`{"variation":"urgente"}`.

### 7.4b Produções

| Rota | Descrição |
|------|-----------|
| `GET /api/productions` | Lista de produções |
| `GET /api/productions/{id}` | Produção completa; cada item e convidado vem com `onAir` e `summary` |
| `POST /api/productions/{id}` | Cria/atualiza: `name`, `notes`, `profile`; com `items`/`guests` importa listas completas |
| `/api/productions/{id}/duplicate` | `{"newId":"...","name":"..."}` |
| `/api/productions/{id}/delete` | Exclui a produção |
| `/api/productions/{id}/next` | Coloca no ar o item seguinte ao último disparado |
| `POST /api/productions/{id}/items` | Adiciona: `{"kind":"manchete","label":"VT 1","data":{"title":"...","headline":"...","flag":"exclusivo","stinger":false},"position":3}` — `flag`: `""`, `urgente`, `exclusivo`, `aovivo`, `plantao` (o antigo `urgent:true` vira `flag:"urgente"`); `stinger:true` entra sempre pela transição |
| `POST /api/productions/{id}/items/{itemId}` | Atualiza (campos parciais; `data` é mesclado) |
| `/api/productions/{id}/items/{itemId}/take` · `out` · `toggle` | Dispara / tira / alterna |
| `/api/productions/{id}/items/{itemId}/move` | `{"to":0}` |
| `/api/productions/{id}/items/{itemId}/duplicate` | Copia o item logo abaixo dele (também para `guests` e `groups`) |
| `/api/productions/{id}/items/{itemId}/cue` | Marca o item como PRÓXIMO (o `next` passa a disparar ele) |
| `/api/productions/{id}/items/{itemId}/delete` | Exclui |
| `POST /api/productions/{id}/items/order` | `{"order":["it-...","it-..."]}` |
| `/api/productions/{id}/guests...` | Mesmas rotas para convidados: `{"name","role","duration"}` |
| `/api/productions/{id}/groups...` | Mesmas rotas para grupos: `{"name","structural":true,"stagger":120,"items":[{"kind":"ticker","data":{...}},{"kind":"clock"}]}`; `take`/`out`/`toggle` agem em todos os itens |
| `/api/productions/{id}/clear` | Tira do ar tudo que não pertence a grupos fixos |

Tipos de item (`kind`): `manchete`, `live`, `credit`, `title`, `tag`, `ticker`,
`clock`, `logo`, `countdown`, `breaking`, `infobox`, `quote`, `social`.
Manchetes e plantões aceitam `data.variation` (`normal`, `urgente`, `critico`)
e manchetes também `data.profile`. Grupos trazem `state` (`on`/`partial`/`off`) e a
produção traz `structuralElements` — campos completos em `GET /api/schema` → `production.kinds`.
O SSE envia o evento `production` (`{"id"}`) a cada mudança. Itens,
convidados e grupos aceitam `color` (`vermelho`, `laranja`, `amarelo`,
`verde`, `ciano`, `azul`, `roxo`, `rosa` ou `""`) — a cor do rótulo.

### 7.4b2 Banco de GCs

| Rota | Descrição |
|------|-----------|
| `GET /api/guestbook?q=&category=&limit=` | Busca. `category`: id da categoria, `favoritos`, `recentes` ou `frequentes`. Devolve `categories`, `counts` e `guests` |
| `GET /api/guestbook/categories` | Categorias e contagem |
| `GET /api/guestbook/categorize?role=Delegado&name=` | Qual categoria o sistema daria |
| `GET /api/guestbook/{id}` | Um registro |
| `POST /api/guestbook` | Cria ou atualiza pelo nome+função: `{"name","role","category":"auto","tags":"a, b","duration":8,"favorite":false,"notes":""}` |
| `POST /api/guestbook/import` | `{"text":"Nome — Função\n..."}` (também `\|`, `;` ou tabulação) |
| `POST /api/guestbook/{id}` · `/delete` · `/favorite` | Edita · exclui · alterna favorito |
| `POST /api/guestbook/{id}/take` | GC no ar (`{"duration":15}` opcional) |
| `POST /api/guestbook/{id}/to-production` | `{"production":"id"}` adiciona aos convidados (não duplica: devolve `existed`) |

O SSE envia o evento `guestbook` a cada mudança.

### 7.4c Logo e projeto

| Rota | Descrição |
|------|-----------|
| `GET /api/logo/position` | Posição salva e posição atual da logo |
| `/api/logo/position/save` | Salva a posição atual (`anchor`, `x`, `y`, `scale`) |
| `/api/logo/position/restore` | Volta à posição salva |
| `GET /api/project/export` | Baixa o projeto completo (`format: "rc-headline-project"`) |
| `POST /api/project/import` | `{"project": {...}}` — carrega um projeto exportado |

### 7.4d Animações fixadas

| Rota | Descrição |
|------|-----------|
| `GET /api/effects` | Efeitos disponíveis, efeitos atuais de cada elemento e os fixados (`fixed`) |
| `POST /api/effects/set` | `{"element":"headline","effectIn":"pop","effectOut":"blur","effectSwap":"fade"}` — `element:"all"` aplica a todos |
| `POST /api/effects/clear` | `{"element":"headline"}` — volta ao padrão do perfil |

### 7.4e Exibição externa: VT comercial e equipe de campo

Um sistema externo assume o playout: o servidor guarda o estado do operador,
tira tudo do ar, mostra os gráficos recebidos e **bloqueia** os disparos do
operador (HTTP 423). Ao encerrar, tudo volta exatamente como estava (conteúdo,
o que estava no ar e perfil). Só uma exibição externa por vez (HTTP 409).

| Rota | Quem usa | Descrição |
|------|----------|-----------|
| `POST /api/commercial/start` | sistema do VT | Assume o playout com os gráficos do cliente |
| `POST /api/commercial/update` | sistema do VT | Troca os gráficos durante o VT |
| `POST /api/commercial/end` | sistema do VT | Fim do VT: devolve o playout ao operador |
| `/api/commercial/auto` | automação | `{"client":"id ou nome"}` (opcional `gc`, `duration`, `cut`) — textos vêm do `commercials.json` (seção 6.0d) |
| `GET /api/commercials[/{id}]` | todos | Clientes com GCs, `validToday` e `stats` (exibições hoje) |
| `GET /api/commercials/export` | todos | Baixa o `commercials.json` |
| `POST /api/commercials/{id}` | página Comerciais | Cria/atualiza o cliente (objeto completo com `gcs`; `renameFrom` troca o ID) |
| `POST /api/commercials/{id}/delete` | página Comerciais | Exclui o cliente |
| `POST /api/commercials/import` | página Comerciais | `{"clients":[...],"merge":true}` — mescla ou substitui a base |
| `POST /api/field/start` · `update` · `end` | equipe de campo | Mesmo mecanismo, para disparos remotos extraordinários |
| `POST /api/field/login` | clientes de API | Igual a `/api/auth/login` (com captcha), devolvendo também `session` para o cabeçalho `X-Session` |
| `GET /api/field/me` | página de campo | Usuário, situação (`mine`, `busy`, `fieldBlocked`), perfil/variação e o que está no ar |
| `POST /api/field/end` | equipe de campo | `{"headlineOff":true}` volta sem a manchete anterior e avisa a Produção (evento `notice`) |
| `POST /api/field/guest` · `guest-out` | página de campo | `{"name","role","duration"}` mostra / tira o GC do convidado (só com a exibição de campo no ar) |
| `GET /api/field/data` · `POST` | página de campo | Convidados e rascunho do usuário logado. POST: `{"add":{"name","role"}}`, `{"remove":"id"}`, `{"draft":{...}}` ou `{"guests":[...]}` (lista completa) |
| `GET /api/field/suggest?q=` | página de campo | Até 5 sugestões do Banco de GCs (só nome e função) |
| `POST /api/field/logout` | página de campo | Encerra a sessão |

A página de campo usa o login comum (`/login`) e o cookie de sessão.
| `GET /api/takeover` | todos | Estado da exibição externa |
| `POST /api/takeover/end` | operador | Encerra qualquer exibição externa e restaura o playout |
| `POST /api/takeover/field-block` | operador | `{"blocked":true}` recusa novos disparos do campo (HTTP 403) |

Parâmetros de `start`/`update` (mesmos da manchete + ticker + hora):
`headline` (com `|`), `mode`, `title`, `sub`, `ticker` (array de itens ou
`{"items":[...],"speed":160}`), `clock` (padrão ligado; `false` desliga ou
`{"format":"HH:mm A"}`), `profile` (tema), `client` / `reporter` (nome exibido
ao operador), `id`, `note`, `duration` (s — encerra sozinho como segurança),
`cut`. Extras: `tag`, `live` (`{"location","detail","kind"}`), `credit`, `logo`.

```bash
curl -X POST http://localhost:8088/api/commercial/start -H "Content-Type: application/json" -d '{
  "client":"Supermercado Bom Preço","title":"Oferta",
  "headline":"Picanha a R$ 49,90 o quilo | Só neste fim de semana",
  "ticker":["Aberto até 22h","Entrega grátis acima de R$ 150"],
  "profile":"comercial","duration":30 }'
curl -X POST http://localhost:8088/api/commercial/end
```

Na Produção aparece uma faixa **EXTERNO** (roxa para VT, laranja para campo)
com o cliente/repórter, tempo decorrido e restante. Os controles de disparo
ficam travados. Para VT: "Forçar encerramento"; para campo: "Suspender campo e
retomar meu playout" e "Bloquear novos disparos do campo". O interruptor
**Campo** no topo libera/bloqueia a equipe de campo a qualquer momento.
`LIMPAR TUDO` também encerra a exibição externa (sem restaurar).

Parâmetros extras de `start`/`update`: `variation` (`normal`, `urgente`,
`critico`), `tag: true` (selo com o texto da variação), `keepTicker: true`
(usa o ticker da redação), `guest: {"name","role","duration"}`.

**Acesso**: `/api/field/*` aceita sessão de perfil campo/operador/admin,
`fieldToken` ou o token principal; `/api/commercial/*` aceita sessão de perfil
comercial/operador/admin, `commercialToken` ou o token principal. Uma exibição iniciada por
um usuário (`takeover.owner`) só é atualizada ou encerrada por ele — ou pelo
operador (`/api/takeover/end`).

**Tokens próprios** (opcionais, `config.json`): `commercialToken` e
`fieldToken` — se definidos, as rotas `/api/commercial/*` e `/api/field/*`
exigem esse token (o token principal também é aceito). Assim a equipe de campo
recebe um token que só dispara gráficos de campo.

### 7.4f Tema e stinger no disparo

`POST /api/stinger/select` `{"transition":"cortina"}` só escolhe o estilo (não
toca); vale para todos os próximos stingers sem estilo explícito. `""` volta
ao do perfil. O estado traz `stingerPick`.

`POST /api/stinger/in` aceita `{"transition":"barras","duration":1600}` —
estilos: `faixas`, `cortina`, `barras`, `diagonal`, `circulo`, `persiana`
(vazio = o do perfil/variação ativos).

`.../take` e `.../next` aceitam `{"stinger":true}`: o stinger toca e o item
entra no ponto de corte (metade da duração), com corte seco por baixo da
transição. Pode ser combinado com `profile`.

`/api/productions/{id}/items/{itemId}/take` e `/api/productions/{id}/next`
aceitam `{"variation":"urgente"}` e/ou `{"profile":"global"}`: o tema muda
antes de o item entrar. `"profile":""` dispara sem trocar, mesmo que o item
tenha tema próprio. `/api/commercial/start` e `/api/field/start` também aceitam
`variation`.

### 7.4f2 Break e avisos

| Rota | Descrição |
|------|-----------|
| `POST /api/break/hide` | OCULTAR: tira do ar tudo o que está visível e guarda. `{"keep":["logo","clock"]}` mantém esses; `{"cut":true}` sem animação |
| `POST /api/break/show` | REEXIBIR: devolve o que foi guardado, como estava (`cut` opcional). Devolve `skipped` = o que já estava no ar |
| `POST /api/break/toggle` | Um ou outro |
| `POST /api/break/discard` | Esquece o que foi guardado (nada sai do ar) |
| `GET /api/break` | `{"hidden":{"active","count","elements","at"}}` (também em `state.hidden`) |
| `GET /api/notice` | Aviso atual para a Produção (ex.: campo voltou sem manchete) |
| `POST /api/notice/dismiss` · `/restore` | Fecha o aviso · dispara de novo a manchete anterior |

Bloqueadas (423) durante exibição externa. Eventos SSE: `hidden`, `notice`.

### 7.4g Rodízio, as-run e backups

| Rota | Descrição |
|------|-----------|
| `/api/rotation/start` | `{"production":"id","items":["it-a","it-b"],"interval":12}` — sem `items`, todas as manchetes |
| `/api/rotation/skip` · `/api/rotation/stop` | Pula para o próximo · encerra |
| `GET /api/rotation` | Estado (`active`, `items`, `current`, `nextAt`, `paused`) |
| `GET /api/asrun` | Dias com registro |
| `GET /api/asrun/{AAAA-MM-DD}` | Registros do dia em JSON; `?format=csv` baixa o CSV |
| `GET /api/backups` | Lista de backups |
| `GET /api/backups/{arquivo}` | Baixa um backup (é um arquivo de projeto) |
| `/api/backups/now` · `/api/backups/{arquivo}/restore` | Grava um backup agora · restaura (bloqueado durante exibição externa) |

Eventos SSE novos: `rotation`. O `state` traz `rotation` e, em cada elemento,
`since` (quando entrou no ar).

### 7.5 Token e sessão

Com o login ligado (padrão), **toda** a API — leituras e comandos — exige
sessão (cookie `rc_session` ou cabeçalho `X-Session`) ou o token
(`X-API-Key:`, `Authorization: Bearer` ou `?token=`). Ficam abertas só
`/api/health`, `/api/events` e `/api/playout/report` (usadas pelo playout).
Sem token configurado, o servidor gera um na primeira execução.

| Rota | Descrição |
|------|-----------|
| `GET /api/auth/captcha` | `{"id","svg"}` — código de verificação (5 min, uso único) |
| `POST /api/auth/login` | `{"user","password","captchaId","captcha"}` → cookie de sessão + `{"name","role","home"}`; `returnToken:true` devolve também `session` |
| `GET /api/auth/me` | Usuário da sessão |
| `POST /api/auth/logout` | Encerra a sessão |
| `POST /api/auth/password` | `{"current","password"}` — troca a própria senha |
| `GET /api/auth/users` · `POST /api/auth/users/{user}` · `.../{user}/delete` | Usuários (admin): `{"name","role","active","password"}` |
| `GET /api/auth/sessions` · `POST /api/auth/sessions/{id}` | Sessões ativas · encerrar uma (admin) |

Erros: 401 `{"login":true}` (sem sessão), 403 (perfil sem permissão), 429
(tentativas demais).

### 7.6 Tempo real (SSE) para o controlador

`GET /api/events?client=controller` mantém uma conexão aberta:
- `sync` — estado completo ao conectar;
- `state` — estado completo após qualquer mudança (inclui saídas automáticas);
- `command` — cada comando executado;
- `look` — layout/perfil/variação alterado (`profile`, `variation`);
- `rotation` — rodízio iniciado, avançou ou parou;
- `commercials` — cadastro de comerciais alterado;
- `production` — produção alterada (`{"id"}`);
- `guestbook` — Banco de GCs alterado;
- `hidden` — OCULTAR/REEXIBIR (break);
- `notice` — aviso para a Produção (`null` quando fechado).

O playout também reporta o estado real a cada mudança e a cada 5 s; um playout
some de `/api/status` → `playouts` após 15 s sem sinal (input fechado ou travado).

### 7.7 Exemplos

```bash
curl -X POST http://localhost:8088/api/headline/in -H "Content-Type: application/json" \
     -d '{"text":"Fogo atinge matagal | Moradores pedem ação","effect":"pop"}'

curl "http://localhost:8088/api/name/in?name=Ana%20Lima&role=Deputada&duration=8"

curl -X POST http://localhost:8088/api/live/in -H "Content-Type: application/json" \
     -d '{"kind":"aovivo","location":"Copacabana, Rio de Janeiro","detail":"Repórter Ana Lima","showTime":true}'

curl "http://localhost:8088/api/ticker/add?item=Chuva%20forte%20no%20litoral&position=start"
curl -X POST http://localhost:8088/api/countdown/in -H "Content-Type: application/json" \
     -d '{"label":"Ao vivo em","duration":30,"autostart":true,"endAction":"hide"}'

curl -X POST http://localhost:8088/api/variation/urgente
curl -X POST "http://localhost:8088/api/profiles/avozdacidade/apply?variation=critico&stinger=1"
curl -X POST http://localhost:8088/api/presets/plantao/run
curl http://localhost:8088/api/status
```

C++ (cpp-httplib):

```cpp
httplib::Client gc("localhost", 8088);
gc.Post("/api/headline/in", R"({"text":"Fogo atinge matagal | Moradores pedem ação"})", "application/json");
auto schema = gc.Get("/api/schema");   // monta a UI dinamicamente
auto status = gc.Get("/api/status");   // indicadores "no ar" e textos atuais
```

## 8. API JavaScript (dentro da página)

```js
GC.in('headline', { text: 'Texto | Segunda linha', effectIn: 'wipe-up' });
GC.exec({ element: 'ticker', action: 'add', data: { item: 'Novo item' } });
GC.exec({ element: 'countdown', action: 'start' });
GC.group('lowerthird', 'in', { stagger: 200 });
GC.applyLook({ profile: 'normal', vars: { global: { '--safe-bottom': '70px' } } });
GC.state();
```

## 9. Estrutura

```
server.js          servidor HTTP + API + SSE (sem dependências)
config.json        porta, token, grupos, perfil inicial, padrões
profiles.json      perfis de exibição (com as variações URGENTE / CRÍTICO)
productions.json   produções (espelhos e convidados)
presets.json       presets (sequências de comandos)
users.json         usuários (nome, usuário, perfil, hash da senha)
guestbook.json     banco de GCs de convidados (criado sozinho)
field.json         convidados e rascunho de cada repórter de campo (criado sozinho)
commercials.json   clientes e GCs para o disparo automático de VTs
sessions.json      sessões de login ativas (criado sozinho; não copie entre máquinas)
guestbook.js       banco de GCs: categorias automáticas, busca, importação
auth.js            login, captcha, senhas (scrypt), sessões e perfis de acesso
asrun/             relatório as-run, um CSV por dia (criado ao usar)
backups/           backups automáticos do projeto (criado ao usar)
stinger/           stingers d'A Voz da Cidade em vídeo para o vMix (3 estilos)
public/
  playout.html     página do Browser Input
  control.html     painel de controle e editor de layout
  producao.html    produção: espelho, convidados e ON AIR
  campo.html       página de campo para celular (login + /api/field)
  comerciais.html  cadastro de clientes e GCs dos comerciais
  login.html       tela de login com código de verificação
  usuarios.html    usuários, senhas e sessões
  js/gc-auth.js    sessão nas páginas (menu 👤, volta ao login quando expira)
  img/             logos (a-voz-da-cidade.png)
  img/social/      (opcional) logos oficiais das redes: whatsapp, youtube, instagram, facebook (.svg/.png)
  css/             theme · effects · animations · profiles · fonts · playout
                   ui-themes (temas da interface: Produção e painel)
  js/gc-schema.js  esquema compartilhado (servidor, playout, painel, /api/schema)
  js/gc-playout.js motor dos elementos
  js/gc-production.js tipos de item, disparo e ON AIR (servidor e página)
  js/gc-ui.js      diálogos de confirmação
  js/gc-uitheme.js tema da interface (claro/escuro, cor de destaque)
  fonts/           Inter (padrão, licença OFL)
```
