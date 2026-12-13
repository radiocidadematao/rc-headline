# RC Headline — Playout de GC para vMix

Playout em HTML5 (fundo transparente, 1920×1080) com API de controle própria.
Todos os elementos têm controle independente, entrada e saída animadas e podem
ser disparados individualmente ou em grupo.

| Elemento   | O que é                                                  |
|------------|----------------------------------------------------------|
| `tag`      | Selo no canto superior direito ("URGENTE")              |
| `title`    | Barra azul — título da manchete                          |
| `name`     | Entrevistado (nome + função), sobreposto ao título, com tempo em tela |
| `headline` | Faixa rosa — manchete (linha única ou duas linhas)       |
| `ticker`   | Faixa inferior com texto em loop                         |
| `clock`    | Relógio à esquerda do ticker (24h + AM/PM, ex.: `18:59 PM`) |

---

## 1. Instalação e execução

Requisito: **Node.js 18 ou superior** (não há dependências para instalar).

```bash
node server.js          # ou: npm start   (no Windows: iniciar.bat)
```

| Endereço                                   | Uso                                  |
|--------------------------------------------|--------------------------------------|
| `http://localhost:8088/playout.html`       | Browser Input do vMix                |
| `http://localhost:8088/control.html`       | Painel de teste (dispara tudo pela API) |
| `http://localhost:8088/api`                | API de controle                      |

Porta, token e grupos ficam em `config.json`. Variáveis de ambiente `PORT` e
`GC_TOKEN` têm prioridade sobre o arquivo.

## 2. Configurando no vMix

1. **Add Input → Web Browser**
2. URL: `http://IP_DO_SERVIDOR:8088/playout.html`
3. Width **1920**, Height **1080**
4. O fundo da página é transparente, então o input já entra com canal alfa —
   use-o como overlay ou em uma camada.

Depois de editar o CSS, clique com o botão direito no input → **Refresh**. O
estado volta exatamente como estava (o servidor guarda o que está no ar).

Parâmetros opcionais da URL (para testes, **não use no ar**): `?bg=checker`,
`?bg=000000`, `?guides=1` (área segura), `?debug=1` (status da conexão),
`?fit=1` (ajusta à janela), `?server=http://host:8088`, `?standalone=1`.

## 3. Customização (CSS)

```
public/css/theme.css       ← cores, fontes, tamanhos, posições e animações (o arquivo a editar)
public/css/fonts.css       ← @font-face das fontes
public/css/animations.css  ← biblioteca de animações (@keyframes)
public/css/playout.css     ← estrutura (normalmente não precisa mexer)
```

O `theme.css` é dividido em blocos, um por elemento (`#gc-tag`, `#gc-title`,
`#gc-name`, `#gc-headline`, `#gc-ticker`, `#gc-clock`), sempre com as mesmas
variáveis: `--bg`, `--fg`, `--font`, `--size`, `--weight`, `--transform`,
`--anim-bar-in`, `--anim-text-in`, `--dur-in` etc.

**Trocar a fonte**

1. Copie os arquivos da fonte para `public/fonts/`
2. Declare em `fonts.css`:
   ```css
   @font-face { font-family: "MinhaFonte"; font-weight: 700; src: url("../fonts/MinhaFonte-Bold.woff2") format("woff2"); }
   ```
3. No `theme.css`: `--font-headline: "MinhaFonte", sans-serif;` (ou `--font-base` para todos)

**Trocar uma animação**: escolha outra da lista no topo do `theme.css`, por
exemplo `--anim-bar-in: gc-wipe-center-in;`.

**Variantes**: estilos alternativos acionados pela API com `variant`. Exemplo
no `theme.css`: `#gc-headline.is-variant-plantao { --bg: #D10000; }` →
`/api/headline/in?text=...&variant=plantao`.

## 4. Regras de comportamento

**Headline**
- Se o texto contém `|`, a parte depois do `|` vai para a 2ª linha (forçado).
- Sem `|`, o sistema mede o texto: se cabe em uma linha, usa **linha única com
  escala vertical maior** (`--single-scale-y`); se não cabe, quebra em duas
  linhas automaticamente (a 1ª linha é preenchida e o restante desce).
- `mode`: `auto` (padrão), `single` (sempre uma linha) ou `multi` (sempre duas,
  divisão equilibrada).
- Texto maior que a faixa é comprimido na horizontal até `--min-scale-x`.
- Com a faixa no ar, `update` troca o texto com animação, sem tirar a faixa.

**Entrevistado (`name`)**
- Entra sobre a barra de título. Se o título estiver no ar, ele é ocultado por
  baixo (`duckTitle`, padrão `true`) e volta quando o entrevistado sai.
- Sai sozinho após `duration` segundos (padrão 6; `0` = só sai por comando).
- Disparar de novo com ele no ar troca o texto e reinicia o tempo.
- Funciona também sem o título no ar.

**Ticker**
- O texto corre da direita para a esquerda e, assim que sai da tela (passa da
  borda do relógio, ou da borda da faixa se o relógio estiver fora), recomeça
  pela direita.
- `apply=loop` (padrão): novos itens entram no próximo loop, sem cortar o texto
  que está passando. `apply=now`: troca imediatamente.

**Relógio**
- Formato padrão `HH:mm A` → `18:59 PM`. Tokens: `HH` `H` `hh` `h` `mm` `ss`
  `A` `a`; texto entre colchetes é literal (`HH[h]mm` → `18h59`).
- `timezone` aceita nomes IANA (ex.: `America/Sao_Paulo`).

**Grupos**
- Definidos em `config.json`. Padrão: `lowerthird` (headline, title, name),
  `tickerbar` (ticker, clock), `all` (todos).
- `in` entra em sequência (intervalo `stagger`, padrão 150 ms) e ignora
  elementos sem conteúdo e o entrevistado; `out` sai na ordem inversa e inclui o
  entrevistado.

## 5. API REST

Todas as rotas aceitam **GET com query string** ou **POST com JSON**
(`Content-Type: application/json`). Respostas em JSON:
`{ "ok": true, "executed": [...], "state": {...} }`; erros:
`{ "ok": false, "error": "..." }` com status 400/401/404.

### Rotas

| Rota | Descrição |
|------|-----------|
| `/api/{elemento}/in` | Define os dados (opcional) e coloca no ar |
| `/api/{elemento}/out` | Tira do ar |
| `/api/{elemento}/toggle` | Alterna |
| `/api/{elemento}/update` | Altera os dados; se estiver no ar, troca com animação |
| `/api/group/{grupo}/in` · `/out` · `/toggle` | Dispara um grupo |
| `/api/all/in` · `/api/all/out` | Atalho para o grupo `all` |
| `/api/in` · `/api/out` · `/api/toggle` | Grupo avulso: `{"elements":["title","headline"]}` |
| `/api/batch` | Vários comandos em uma chamada |
| `/api/clear` | Tira tudo do ar instantaneamente (pânico) |
| `/api/reset` | Tira tudo e volta os dados ao padrão |
| `GET /api/state` | Estado completo (o que está no ar e com qual conteúdo) |
| `GET /api/{elemento}` | Estado de um elemento |
| `GET /api/config` | Elementos, grupos e valores padrão |
| `GET /api/events` | Stream SSE em tempo real (`sync`, `command`, `state`) |
| `GET /api/health` | Verificação do servidor |

### Parâmetros comuns (qualquer comando)

| Parâmetro | Tipo | Descrição |
|-----------|------|-----------|
| `cut` | bool | `true` = sem animação (corte seco) |
| `delay` | ms | Atraso antes de executar |
| `stagger` | ms | Intervalo entre elementos (grupos) |
| `variant` | texto | Classe de estilo definida no `theme.css` |
| `style` | objeto | Sobrescreve variáveis CSS só deste disparo, ex.: `{"--bg":"#C00"}` (somente POST/JSON) |

### Parâmetros por elemento

| Elemento | Parâmetros |
|----------|-----------|
| `tag` | `text` |
| `title` | `text`, `sub` (complemento em peso regular) |
| `name` | `name`, `role`, `duration` (s; 0 = manual), `duckTitle` (bool) |
| `headline` | `text` (use `\|` para quebrar), `mode` (`auto`\|`single`\|`multi`) |
| `ticker` | `items` (array, ou texto com uma linha por item), `text` (itens separados por `\|`), `separator`, `speed` (px/s), `apply` (`loop`\|`now`) |
| `clock` | `format`, `timezone` |

### Exemplos

```bash
# Headline em duas linhas forçadas
curl -X POST http://localhost:8088/api/headline/in -H "Content-Type: application/json" \
     -d '{"text":"Fogo atinge matagal perto da linha do trem | Moradores pedem ação da prefeitura"}'

# Mesma coisa via GET (útil para Companion, Stream Deck, scripts do vMix)
curl "http://localhost:8088/api/headline/in?text=Ladr%C3%A3o%20de%20tocos%20%C3%A9%20preso"

# Entrevistado por 8 segundos
curl -X POST http://localhost:8088/api/name/in -H "Content-Type: application/json" \
     -d '{"name":"Carla Abu Câmbio","role":"Apresentadora","duration":8}'

# Ticker
curl -X POST http://localhost:8088/api/ticker/update -H "Content-Type: application/json" \
     -d '{"items":["Primeira notícia","Segunda notícia"],"speed":160}'

# Lower third completo com conteúdo em uma chamada
curl -X POST http://localhost:8088/api/group/lowerthird/in -H "Content-Type: application/json" \
     -d '{"data":{"title":{"text":"Eleições 2026"},"headline":{"text":"Apuração chega a 90% das urnas"}}}'

# Lote: troca headline e mostra a tag URGENTE 300 ms depois
curl -X POST http://localhost:8088/api/batch -H "Content-Type: application/json" -d '{"commands":[
  {"element":"headline","action":"update","data":{"text":"Nova informação"}},
  {"element":"tag","action":"in","data":{"text":"URGENTE"},"delay":300}
]}'

# Tudo fora
curl http://localhost:8088/api/all/out
```

### Token (opcional)

Com `"token": "segredo"` no `config.json`, os comandos exigem o token por
`?token=segredo`, header `X-API-Key: segredo` ou `Authorization: Bearer segredo`.
As rotas de leitura (`state`, `events`, `config`) continuam abertas.

### Tempo real (SSE)

`GET /api/events` mantém a conexão aberta e envia:
- `sync` — estado completo, ao conectar;
- `command` — cada comando executado (`element`, `action`, `data`, `cut`, `delay`);
- `state` — estado completo após cada mudança (inclusive a saída automática do entrevistado).

O controlador pode usar esse stream para manter os indicadores "no ar"
atualizados sem ficar consultando `/api/state`.

### Exemplo em C++ (cpp-httplib)

```cpp
#include "httplib.h"
httplib::Client gc("localhost", 8088);
gc.Post("/api/headline/in",
        R"({"text":"Fogo atinge matagal | Moradores pedem ação"})",
        "application/json");
gc.Post("/api/name/in", R"({"name":"João da Silva","role":"Economista","duration":6})", "application/json");
auto st = gc.Get("/api/state");   // st->body contém o JSON do estado
```

## 6. API JavaScript (dentro da página)

A página também expõe `window.GC`, com a mesma semântica da API REST:

```js
GC.in('headline', { text: 'Texto | Segunda linha' });
GC.update('ticker', { items: ['Um', 'Dois'] });
GC.out('tag', { cut: true });
GC.group('lowerthird', 'in', { stagger: 200 });
GC.exec({ element: 'name', action: 'in', data: { name: 'Fulano', role: 'Cargo', duration: 5 } });
GC.state();
```

## 7. Estrutura

```
server.js            servidor HTTP + API + SSE (sem dependências)
config.json          porta, token, grupos e valores padrão
state.json           estado salvo automaticamente (criado ao rodar)
public/
  playout.html       página do Browser Input
  control.html       painel de teste
  css/               theme.css · fonts.css · animations.css · playout.css
  js/gc-schema.js    validação compartilhada (servidor e página)
  js/gc-playout.js   motor dos elementos
  fonts/             Inter (padrão, licença OFL)
```
