/* ==========================================================================
   RC HEADLINE — Esquema compartilhado (v2)
   Fonte única de verdade para elementos, campos, ações, efeitos e variáveis
   de layout. Usado pelo servidor (Node), pelo playout e pelo painel, e
   publicado em GET /api/schema para controladores externos (ex.: C++/ImGui).
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GCSchema = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '2.10.0';

  /* ------------------------------------------------------------ Elementos */
  const ELEMENTS = ['tag', 'title', 'name', 'headline', 'ticker', 'clock', 'live', 'credit', 'countdown', 'logo', 'breaking', 'infobox', 'quote', 'social', 'stinger'];

  const ELEMENT_LABELS = {
    tag: 'Tag (URGENTE)', title: 'Título', name: 'Entrevistado', headline: 'Headline',
    ticker: 'Ticker', clock: 'Relógio', live: 'Participação ao vivo', credit: 'Crédito de imagens',
    countdown: 'Contagem', logo: 'Logo do programa',
    breaking: 'Plantão (destaque)', infobox: 'Quadro de dados', quote: 'Citação', social: 'Redes sociais', stinger: 'Stinger (transição)',
  };

  /** Ações válidas para qualquer elemento. */
  const BASE_ACTIONS = ['in', 'out', 'toggle', 'update'];
  /** Ações extras de alguns elementos. */
  const ELEMENT_ACTIONS = { ticker: ['add', 'remove'], countdown: ['start', 'pause', 'reset'] };
  /** Mantido por compatibilidade com a v1. */
  const ACTIONS = BASE_ACTIONS;

  /** Transitórios: não entram em disparos de grupo, apenas saem com eles. */
  const TRANSIENT = ['name', 'stinger'];

  /* ------------------------------------------------------------ Variações */
  // Todo perfil tem três variações: NORMAL (o próprio perfil), URGENTE e
  // CRÍTICO (fatais, policiais, tragédias). Um perfil pode definir as suas em
  // "variations"; se não definir, valem as genéricas abaixo.
  const VARIATIONS = ['normal', 'urgente', 'critico'];
  const VARIATION_LABELS = { normal: 'NORMAL', urgente: 'URGENTE', critico: 'CRÍTICO' };
  const VARIATION_ALIASES = {
    '': '', normal: 'normal', padrao: 'normal', 'padrão': 'normal', base: 'normal', default: 'normal',
    urgente: 'urgente', urgent: 'urgente', plantao: 'urgente', 'plantão': 'urgente', breaking: 'urgente', extraordinaria: 'urgente',
    critico: 'critico', 'crítico': 'critico', critical: 'critico', dark: 'critico', fatal: 'critico', sobrio: 'critico', 'sóbrio': 'critico', acidente: 'critico', policial: 'critico',
  };
  /** Ids antigos (v2.4) que viraram variações. */
  const LEGACY_PROFILES = {
    extraordinaria: { profile: 'normal', variation: 'urgente' },
    acidente: { profile: 'normal', variation: 'critico' },
  };
  /** Variações genéricas (perfis sem variações próprias). */
  const DEFAULT_VARIATIONS = {
    urgente: {
      name: 'Urgente', description: 'Tag URGENTE pulsando, vermelho de alerta e entradas rápidas.',
      vars: { global: { '--c-tag': '#E10600', '--c-breaking': '#C8102E', '--dur-in': '320ms', '--dur-out': '260ms' }, tag: { '--fg': '#FFFFFF' } },
      data: {
        tag: { text: 'URGENTE', variant: 'pulse', effectIn: 'pop', effectOut: 'fade' },
        headline: { effectIn: 'stretch', effectOut: 'wipe' },
        breaking: { label: 'URGENTE' },
      },
    },
    critico: {
      name: 'Crítico', description: 'Versão sóbria em tons de cinza, sem pulsos e com transições lentas.',
      vars: { global: { '--dur-in': '650ms', '--dur-out': '500ms' }, logo: { '--logo-filter': 'grayscale(1)' } },
      data: {
        tag: { text: 'ATENÇÃO', variant: '', effectIn: 'fade', effectOut: 'fade' },
        headline: { effectIn: 'fade', effectOut: 'fade' },
        title: { effectIn: 'fade', effectOut: 'fade' },
        name: { effectIn: 'fade', effectOut: 'fade' },
        live: { effectIn: 'fade', effectOut: 'fade' },
        breaking: { label: 'ATENÇÃO', effectIn: 'fade', effectOut: 'fade' },
      },
    },
  };
  /** Normaliza o nome de uma variação ('' se inválido). */
  function toVariation(x) {
    const k = String(x == null ? '' : x).trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(VARIATION_ALIASES, k) ? VARIATION_ALIASES[k] : '';
  }
  /**
   * Separa "perfil-variação" (ex.: avozdacidade-dark → avozdacidade + critico).
   * exists(id) diz se um perfil existe. Retorna null se não reconhecer.
   */
  function splitProfileId(id, exists) {
    id = String(id || '');
    if (exists(id)) return { profile: id, variation: '' };
    if (LEGACY_PROFILES[id] && exists(LEGACY_PROFILES[id].profile)) return Object.assign({}, LEGACY_PROFILES[id]);
    const m = id.match(/^(.+)-([a-zà-ú]+)$/);
    if (m && exists(m[1]) && toVariation(m[2])) return { profile: m[1], variation: toVariation(m[2]) };
    return null;
  }

  /* -------------------------------------------------------------- Efeitos */
  const EFFECTS = [
    { id: '',            label: 'Padrão do tema' },
    { id: 'wipe',        label: 'Wipe da esquerda' },
    { id: 'wipe-right',  label: 'Wipe da direita' },
    { id: 'wipe-up',     label: 'Wipe de baixo' },
    { id: 'wipe-down',   label: 'Wipe de cima' },
    { id: 'center',      label: 'Abre do centro' },
    { id: 'diagonal',    label: 'Wipe diagonal' },
    { id: 'slide-up',    label: 'Desliza de baixo' },
    { id: 'slide-down',  label: 'Desliza de cima' },
    { id: 'slide-left',  label: 'Desliza da direita' },
    { id: 'slide-right', label: 'Desliza da esquerda' },
    { id: 'push',        label: 'Empurra (atravessa)' },
    { id: 'stretch',     label: 'Estica na horizontal' },
    { id: 'skew',        label: 'Inclinado' },
    { id: 'flip',        label: 'Giro 3D' },
    { id: 'fade',        label: 'Fade' },
    { id: 'zoom',        label: 'Zoom' },
    { id: 'pop',         label: 'Pop (com rebote)' },
    { id: 'bounce',      label: 'Quique' },
    { id: 'blur',        label: 'Desfoque' },
    { id: 'typewriter',  label: 'Máquina de escrever' },
    { id: 'cut',         label: 'Corte seco' },
  ];
  const EFFECT_IDS = EFFECTS.map((e) => e.id);

  const SWAPS = [
    { id: '',     label: 'Padrão do tema' },
    { id: 'up',   label: 'Sobe' },
    { id: 'down', label: 'Desce' },
    { id: 'left', label: 'Lateral' },
    { id: 'fade', label: 'Fade' },
    { id: 'cut',  label: 'Corte seco' },
  ];
  const SWAP_IDS = SWAPS.map((e) => e.id);

  /** Tipos de participação externa (widget "live"). */
  const LIVE_KINDS = {
    aovivo: 'AO VIVO', telefone: 'POR TELEFONE', video: 'VIDEOCHAMADA', satelite: 'VIA SATÉLITE',
    gravado: 'GRAVADO', reprise: 'REPRISE', arquivo: 'IMAGENS DE ARQUIVO',
  };

  /* ----------------------------------------------------------- Variantes */
  // Estilos alternativos prontos por elemento (classes .is-variant-ID no
  // theme.css). Ao criar uma variante nova no CSS, inclua-a aqui também.
  const VARIANTS = {
    tag: [
      { id: '', label: 'Padrão do perfil' },
      { id: 'urgente', label: 'Urgente — vermelho com brilho pulsando' },
      { id: 'exclusivo', label: 'Exclusivo — preto e amarelo com filete' },
      { id: 'aovivo', label: 'Ao vivo — vermelho com ponto piscando' },
      { id: 'plantao', label: 'Plantão — vermelho com reflexo passando' },
      { id: 'alerta', label: 'Alerta — faixas zebradas em movimento' },
      { id: 'dourado', label: 'Dourado — metálico' },
      { id: 'invertido', label: 'Invertido — branco' },
      { id: 'escuro', label: 'Escuro — grafite' },
      { id: 'contorno', label: 'Contorno — vazado com borda' },
      { id: 'pulse', label: 'Pulsante — cores do perfil' },
      { id: 'piscante', label: 'Piscante — acende e apaga' },
    ],
    title:     [{ id: '', label: 'Padrão do perfil' }, { id: 'plantao', label: 'Vermelho (plantão)' }],
    name:      [{ id: '', label: 'Padrão do perfil' }, { id: 'destaque', label: 'Branco (destaque)' }, { id: 'reporter', label: 'Escuro (repórter)' }],
    headline:  [{ id: '', label: 'Padrão do perfil' }, { id: 'plantao', label: 'Vermelho (plantão)' }, { id: 'escuro', label: 'Escuro' }],
    ticker:    [{ id: '', label: 'Padrão do perfil' }, { id: 'alerta', label: 'Vermelho (alerta)' }],
    clock:     [{ id: '', label: 'Padrão do perfil' }],
    live:      [{ id: '', label: 'Padrão do perfil' }, { id: 'escuro', label: 'Escuro' }],
    credit:    [{ id: '', label: 'Padrão do perfil' }, { id: 'claro', label: 'Claro' }],
    countdown: [{ id: '', label: 'Padrão do perfil' }, { id: 'alerta', label: 'Vermelho (alerta)' }],
    logo:      [{ id: '', label: 'Padrão do perfil' }],
    breaking:  [{ id: '', label: 'Padrão do perfil' }, { id: 'escuro', label: 'Escuro' }, { id: 'amarelo', label: 'Amarelo (alerta)' }],
    infobox:   [{ id: '', label: 'Padrão do perfil' }, { id: 'claro', label: 'Claro' }],
    quote:     [{ id: '', label: 'Padrão do perfil' }, { id: 'claro', label: 'Claro' }],
    social:    [{ id: '', label: 'Padrão do perfil' }, { id: 'claro', label: 'Claro' }],
    stinger:   [{ id: '', label: 'Padrão do perfil' }],
  };

  /** Estilos de stinger (todos cobrem a tela por inteiro na metade da duração). */
  const STINGER_STYLES = [
    { id: 'faixas',   label: 'Faixas inclinadas' },
    { id: 'cortina',  label: 'Cortina (fecha e abre pelo centro)' },
    { id: 'barras',   label: 'Barras verticais em cascata' },
    { id: 'diagonal', label: 'Varredura diagonal com filete' },
    { id: 'circulo',  label: 'Círculo a partir do centro' },
    { id: 'persiana', label: 'Persiana horizontal' },
  ];
  /** Selos que uma manchete pode levar junto (texto + estilo da tag). */
  const FLAGS = {
    urgente:   { text: 'URGENTE',   variant: 'urgente' },
    exclusivo: { text: 'EXCLUSIVO', variant: 'exclusivo' },
    aovivo:    { text: 'AO VIVO',   variant: 'aovivo' },
    plantao:   { text: 'PLANTÃO',   variant: 'plantao' },
  };

  /**
   * Redes do widget "social". Os ícones embutidos são genéricos (sem marcas);
   * as logos oficiais entram ao colocar o arquivo em public/img/social/
   * (whatsapp.svg, youtube.png...). "color" é a cor do quadro do ícone.
   */
  const SOCIAL_NETWORKS = {
    whatsapp:  { label: 'WhatsApp',  icon: '✆', color: '#25D366' },
    youtube:   { label: 'YouTube',   icon: '▶', color: '#FF0000' },
    instagram: { label: 'Instagram', icon: '@', color: 'linear-gradient(45deg, #F58529 0%, #DD2A7B 55%, #8134AF 100%)' },
    facebook:  { label: 'Facebook',  icon: 'f', color: '#1877F2' },
    x:         { label: 'X',         icon: '@', color: '#111111' },
    tiktok:    { label: 'TikTok',    icon: '♪', color: '#111111' },
    site:      { label: 'Site',      icon: '⌂', color: '#3A4250' },
    email:     { label: 'E-mail',    icon: '✉', color: '#3A4250' },
    telefone:  { label: 'Telefone',  icon: '☎', color: '#3A4250' },
  };
  const SOCIAL_MODES = [
    { id: 'single', label: 'Uma rede (rede + perfil + chamada)' },
    { id: 'bar',    label: 'Barra — todas lado a lado' },
    { id: 'stack',  label: 'Lista — uma embaixo da outra' },
    { id: 'cycle',  label: 'Rodízio — uma de cada vez' },
  ];
  const SOCIAL_POSITIONS = [
    { id: 'top-left', label: 'Topo · esquerda' }, { id: 'top-right', label: 'Topo · direita (abaixo da tag)' },
    { id: 'bottom-left', label: 'Acima do lower third · esquerda' }, { id: 'bottom-right', label: 'Acima do lower third · direita' },
    { id: 'center', label: 'Centro (tela de chamada)' },
  ];
  /** "rede | perfil" (uma por linha) → [{ network, handle }] */
  function parseNetworks(list) {
    const arr = Array.isArray(list) ? list : String(list || '').split(/\r?\n/);
    const out = [];
    for (const raw of arr) {
      const line = String(raw || '').trim();
      if (!line) continue;
      const m = line.split('|');
      const net = (m.length > 1 ? m[0] : 'site').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const handle = (m.length > 1 ? m.slice(1).join('|') : m[0]).trim();
      const id = SOCIAL_NETWORKS[net] ? net : Object.keys(SOCIAL_NETWORKS).find((k) => SOCIAL_NETWORKS[k].label.toLowerCase() === net) || 'site';
      if (handle) out.push({ network: id, handle });
    }
    return out.slice(0, 8);
  }

  /** Âncoras da logo. "lowerthird" acompanha o topo do lower third. */
  const LOGO_ANCHORS = [
    { id: 'lowerthird',    label: 'Sobre o lower third (direita)' },
    { id: 'top-left',      label: 'Topo · esquerda' },
    { id: 'top-center',    label: 'Topo · centro' },
    { id: 'top-right',     label: 'Topo · direita' },
    { id: 'middle-left',   label: 'Meio · esquerda' },
    { id: 'middle-right',  label: 'Meio · direita' },
    { id: 'bottom-left',   label: 'Base · esquerda' },
    { id: 'bottom-center', label: 'Base · centro' },
    { id: 'bottom-right',  label: 'Base · direita' },
  ];

  /* --------------------------------------------------------------- Campos */
  // type: string | text | number | bool | enum | list | tz | object
  const COMMON_FIELDS = [
    { key: 'variant',    type: 'variant', label: 'Estilo alternativo', max: 64 },
    { key: 'effectIn',   type: 'enum',   label: 'Efeito de entrada', options: EFFECT_IDS },
    { key: 'effectOut',  type: 'enum',   label: 'Efeito de saída', options: EFFECT_IDS },
    { key: 'effectSwap', type: 'enum',   label: 'Efeito de troca de texto', options: SWAP_IDS },
    { key: 'style',      type: 'object', label: 'Variáveis CSS só deste elemento' },
    { key: 'autoOut',    type: 'number', label: 'Sair sozinho após (0 = não)', unit: 's', min: 0, max: 3600, step: 1, default: 0 },
  ];

  const FIELDS = {
    tag: [
      { key: 'text', type: 'string', label: 'Texto', default: 'URGENTE', max: 120 },
    ],
    title: [
      { key: 'text', type: 'string', label: 'Título', max: 300 },
      { key: 'sub',  type: 'string', label: 'Complemento', max: 300 },
    ],
    name: [
      { key: 'name',      type: 'string', label: 'Nome', max: 200, alias: 'text' },
      { key: 'role',      type: 'string', label: 'Função / cargo', max: 200 },
      { key: 'duration',  type: 'number', label: 'Tempo em tela (0 = manual)', unit: 's', min: 0, max: 3600, step: 0.5, default: 6 },
      { key: 'duckTitle', type: 'bool',   label: 'Ocultar o título enquanto no ar', default: true },
    ],
    headline: [
      { key: 'text', type: 'text', label: 'Texto ("|" força a 2ª linha)', max: 600 },
      { key: 'mode', type: 'enum', label: 'Linhas', options: ['auto', 'single', 'multi'], default: 'auto' },
    ],
    ticker: [
      { key: 'items',     type: 'list',   label: 'Itens (um por linha)' },
      { key: 'separator', type: 'string', label: 'Separador', max: 10, default: '|' },
      { key: 'speed',     type: 'number', label: 'Velocidade', unit: 'px/s', min: 5, max: 2000, step: 5, default: 150 },
      { key: 'apply',     type: 'enum',   label: 'Aplicar mudanças', options: ['loop', 'now'], default: 'loop' },
    ],
    clock: [
      { key: 'format',   type: 'string', label: 'Formato (HH mm ss A)', max: 40, default: 'HH:mm A' },
      { key: 'timezone', type: 'tz',     label: 'Fuso horário (IANA)' },
    ],
    live: [
      { key: 'kind',     type: 'enum',   label: 'Tipo', options: Object.keys(LIVE_KINDS), default: 'aovivo' },
      { key: 'label',    type: 'string', label: 'Rótulo (vazio = pelo tipo)', max: 60 },
      { key: 'location', type: 'string', label: 'Local', max: 120 },
      { key: 'detail',   type: 'string', label: 'Detalhe (repórter, link...)', max: 160 },
      { key: 'showTime', type: 'bool',   label: 'Mostrar hora local', default: false },
      { key: 'timezone', type: 'tz',     label: 'Fuso do local (IANA)' },
      { key: 'dot',      type: 'bool',   label: 'Ponto piscante', default: true },
    ],
    credit: [
      { key: 'prefix', type: 'string', label: 'Prefixo', max: 60, default: 'IMAGENS' },
      { key: 'text',   type: 'string', label: 'Crédito', max: 200 },
    ],
    logo: [
      { key: 'src', type: 'path', label: 'Imagem (img/arquivo.png ou URL)', max: 300 },
      { key: 'alt', type: 'string', label: 'Descrição', max: 120 },
      { key: 'anchor', type: 'enum', label: 'Posição (âncora)', options: LOGO_ANCHORS.map((a) => a.id), default: 'lowerthird' },
      { key: 'x', type: 'number', label: 'Deslocamento X', unit: 'px', min: -1920, max: 1920, step: 1, default: 0 },
      { key: 'y', type: 'number', label: 'Deslocamento Y', unit: 'px', min: -1080, max: 1080, step: 1, default: 0 },
      { key: 'scale', type: 'number', label: 'Escala', min: 0.1, max: 5, step: 0.05, default: 1 },
    ],
    breaking: [
      { key: 'label', type: 'string', label: 'Selo', max: 40, default: 'URGENTE' },
      { key: 'text',  type: 'text',   label: 'Texto principal', max: 300 },
      { key: 'sub',   type: 'string', label: 'Linha de apoio', max: 300 },
    ],
    infobox: [
      { key: 'title',  type: 'string', label: 'Título (ex.: Previsão do tempo)', max: 80 },
      { key: 'rows',   type: 'list',   label: 'Linhas: Rótulo | Valor | Variação (uma por linha)' },
      { key: 'footer', type: 'string', label: 'Fonte / rodapé', max: 120 },
    ],
    quote: [
      { key: 'text',   type: 'text',   label: 'Citação', max: 400 },
      { key: 'author', type: 'string', label: 'Autor', max: 120 },
      { key: 'role',   type: 'string', label: 'Cargo / contexto', max: 160 },
    ],
    social: [
      { key: 'mode',     type: 'enum',   label: 'Formato', options: SOCIAL_MODES.map((m) => m.id), default: 'single' },
      { key: 'network',  type: 'enum',   label: 'Rede (formato "uma rede")', options: Object.keys(SOCIAL_NETWORKS), default: 'instagram' },
      { key: 'handle',   type: 'string', label: 'Perfil / número / endereço', max: 120 },
      { key: 'text',     type: 'string', label: 'Chamada (ex.: Envie sua denúncia)', max: 160 },
      { key: 'title',    type: 'string', label: 'Título do quadro (ex.: SIGA A REDAÇÃO)', max: 80 },
      { key: 'networks', type: 'list',   label: 'Redes (uma por linha: rede | perfil)', max: 8 },
      { key: 'position', type: 'enum',   label: 'Posição', options: SOCIAL_POSITIONS.map((m) => m.id), default: 'top-left' },
      { key: 'icons',    type: 'enum',   label: 'Ícones', options: ['marca', 'tema', 'branco'], default: 'marca' },
      { key: 'interval', type: 'number', label: 'Troca no rodízio', unit: 's', min: 2, max: 60, step: 1, default: 4 },
    ],
    stinger: [
      { key: 'src',      type: 'path',   label: 'Logo central (vazio = logo do programa)', max: 300 },
      { key: 'duration', type: 'number', label: 'Duração', unit: 'ms', min: 600, max: 5000, step: 50, default: 1600 },
      { key: 'transition', type: 'enum', label: 'Estilo da transição', options: [''].concat(STINGER_STYLES.map((x) => x.id)), default: '' },
    ],
    countdown: [
      { key: 'label',     type: 'string', label: 'Rótulo', max: 80, default: 'AO VIVO EM' },
      { key: 'mode',      type: 'enum',   label: 'Modo', options: ['down', 'up', 'target'], default: 'down' },
      { key: 'duration',  type: 'number', label: 'Duração (modo down)', unit: 's', min: 0, max: 86400, step: 1, default: 60 },
      { key: 'target',    type: 'string', label: 'Horário alvo (modo target, HH:mm)', max: 40 },
      { key: 'endText',   type: 'string', label: 'Texto ao terminar', max: 80 },
      { key: 'endAction', type: 'enum',   label: 'Ao terminar', options: ['hold', 'hide'], default: 'hold' },
      { key: 'autostart', type: 'bool',   label: 'Iniciar ao entrar no ar', default: false },
    ],
  };

  /** Campos internos (controlados pelo servidor, não pela API). */
  const RUNTIME = { countdown: ['running', 'startedAt', 'accumulated'] };

  /* ---------------------------------------------- Variáveis de layout */
  // Editáveis ao vivo por /api/layout e pelos perfis. scope: global | elemento
  const v = (name, label, type, extra) => Object.assign({ name, label, type }, extra || {});
  const PX = (min, max) => ({ unit: 'px', min, max, step: 1 });
  const FONT_SUGGESTIONS = [
    '"Inter", "Helvetica Neue", Arial, sans-serif', 'Arial, sans-serif', '"Arial Black", sans-serif',
    '"Segoe UI", sans-serif', 'Tahoma, sans-serif', 'Verdana, sans-serif', 'Impact, sans-serif',
    'Georgia, serif', 'var(--font-base)',
  ];
  const commonVars = () => [
    v('--offset-x', 'Deslocamento horizontal', 'px', PX(-1920, 1920)),
    v('--offset-y', 'Deslocamento vertical', 'px', PX(-1080, 1080)),
    v('--bg', 'Cor de fundo', 'color'),
    v('--fg', 'Cor do texto', 'color'),
    v('--font', 'Fonte', 'font'),
    v('--size', 'Tamanho do texto', 'px', PX(8, 200)),
    v('--weight', 'Peso do texto', 'weight'),
    v('--tracking', 'Espaçamento entre letras', 'number', { unit: 'em', min: -0.1, max: 0.5, step: 0.005 }),
    v('--transform', 'Caixa do texto', 'enum', { options: ['uppercase', 'none', 'capitalize', 'lowercase'] }),
    v('--font-style', 'Estilo da fonte', 'enum', { options: ['normal', 'italic'] }),
    v('--el-scale', 'Escala do elemento', 'number', { min: 0.3, max: 3, step: 0.01 }),
    v('--el-opacity', 'Opacidade do elemento', 'number', { min: 0, max: 1, step: 0.01 }),
    v('--dur-in', 'Duração da entrada', 'ms', { unit: 'ms', min: 0, max: 4000, step: 10 }),
    v('--dur-out', 'Duração da saída', 'ms', { unit: 'ms', min: 0, max: 4000, step: 10 }),
  ];
  const labelVars = () => [
    v('--pad-x', 'Margem interna', 'px', PX(0, 80)),
    v('--sub-size', 'Tamanho do complemento', 'px', PX(8, 120)),
    v('--sub-weight', 'Peso do complemento', 'weight'),
    v('--sub-color', 'Cor do complemento', 'color'),
    v('--sub-gap', 'Espaço até o complemento', 'px', PX(0, 80)),
  ];

  const LAYOUT_VARS = {
    global: [
      { group: 'Área segura', vars: [
        v('--safe-top', 'Margem superior', 'px', PX(0, 400)),
        v('--safe-bottom', 'Margem inferior', 'px', PX(0, 400)),
        v('--safe-left', 'Margem esquerda', 'px', PX(0, 600)),
        v('--safe-right', 'Margem direita', 'px', PX(0, 600)),
      ] },
      { group: 'Grade inferior', vars: [
        v('--ticker-height', 'Altura do ticker', 'px', PX(16, 200)),
        v('--headline-height', 'Altura do headline', 'px', PX(30, 400)),
        v('--title-height', 'Altura do título', 'px', PX(14, 150)),
        v('--stack-gap', 'Espaço entre ticker e headline', 'px', PX(0, 60)),
        v('--title-solo-height', 'Título/GC sem manchete: altura', 'px', PX(14, 150)),
        v('--title-solo-size', 'Título/GC sem manchete: texto', 'px', PX(8, 120)),
      ] },
      { group: 'Paleta', vars: [
        v('--c-text', 'Texto', 'color'),
        v('--c-title', 'Título', 'color'),
        v('--c-name', 'Entrevistado', 'color'),
        v('--c-headline', 'Headline', 'color'),
        v('--c-ticker', 'Ticker', 'color'),
        v('--c-clock', 'Relógio', 'color'),
        v('--c-tag', 'Tag', 'color'),
        v('--c-live', 'Ao vivo (rótulo)', 'color'),
        v('--c-live-info', 'Ao vivo (local)', 'color'),
        v('--c-credit', 'Crédito', 'color'),
        v('--c-countdown', 'Contagem', 'color'),
      ] },
      { group: 'Fontes', vars: [
        v('--font-base', 'Base (todos)', 'font'),
        v('--font-title', 'Título', 'font'),
        v('--font-name', 'Entrevistado', 'font'),
        v('--font-headline', 'Headline', 'font'),
        v('--font-ticker', 'Ticker', 'font'),
        v('--font-clock', 'Relógio', 'font'),
        v('--font-tag', 'Tag', 'font'),
        v('--font-live', 'Ao vivo', 'font'),
        v('--font-credit', 'Crédito', 'font'),
        v('--font-countdown', 'Contagem', 'font'),
      ] },
      { group: 'Animação', vars: [
        v('--dur-in', 'Duração de entrada', 'ms', { unit: 'ms', min: 0, max: 3000, step: 10 }),
        v('--dur-out', 'Duração de saída', 'ms', { unit: 'ms', min: 0, max: 3000, step: 10 }),
        v('--swap-dur', 'Duração da troca de texto', 'ms', { unit: 'ms', min: 0, max: 3000, step: 10 }),
      ] },
    ],
    tag: [{ group: 'Tag', vars: [...commonVars(), v('--height', 'Altura', 'px', PX(10, 150)), v('--pad-x', 'Margem interna', 'px', PX(0, 80))] }],
    title: [{ group: 'Título', vars: [...commonVars(), ...labelVars()] }],
    name: [{ group: 'Entrevistado', vars: [...commonVars(), ...labelVars()] }],
    headline: [
      { group: 'Headline', vars: [...commonVars().filter((x) => !['--size', '--weight'].includes(x.name)), v('--pad-x', 'Margem interna', 'px', PX(0, 120))] },
      { group: 'Linha única', vars: [
        v('--single-size', 'Tamanho', 'px', PX(10, 250)),
        v('--single-weight', 'Peso', 'weight'),
        v('--single-scale-y', 'Escala vertical', 'number', { min: 0.5, max: 3, step: 0.01 }),
        v('--single-offset-y', 'Ajuste vertical', 'px', PX(-100, 100)),
      ] },
      { group: 'Duas linhas', vars: [
        v('--l1-size', '1ª linha: tamanho', 'px', PX(10, 200)),
        v('--l1-weight', '1ª linha: peso', 'weight'),
        v('--l1-color', '1ª linha: cor', 'color'),
        v('--l2-size', '2ª linha: tamanho', 'px', PX(10, 200)),
        v('--l2-weight', '2ª linha: peso', 'weight'),
        v('--l2-color', '2ª linha: cor', 'color'),
        v('--auto-l2-weight', '2ª linha automática: peso', 'weight'),
        v('--line-gap', 'Espaço entre linhas', 'px', PX(-40, 80)),
        v('--min-scale-x', 'Compressão máxima (largura mínima)', 'number', { min: 0.3, max: 1, step: 0.01 }),
      ] },
    ],
    ticker: [{ group: 'Ticker', vars: [...commonVars(),
      v('--text-offset-y', 'Ajuste vertical do texto', 'px', PX(-50, 50)),
      v('--sep-color', 'Cor do separador', 'color'),
      v('--sep-weight', 'Peso do separador', 'weight'),
      v('--sep-gap', 'Espaço do separador', 'px', PX(0, 120)),
    ] }],
    clock: [{ group: 'Relógio', vars: [...commonVars(), v('--width', 'Largura da caixa', 'px', PX(40, 600))] }],
    live: [{ group: 'Participação ao vivo', vars: [...commonVars(),
      v('--height', 'Altura', 'px', PX(14, 150)),
      v('--pad-x', 'Margem interna', 'px', PX(0, 80)),
      v('--label-bg', 'Fundo do rótulo', 'color'),
      v('--label-fg', 'Texto do rótulo', 'color'),
      v('--dot-color', 'Cor do ponto', 'color'),
      v('--sub-size', 'Tamanho do detalhe', 'px', PX(8, 120)),
      v('--sub-weight', 'Peso do detalhe', 'weight'),
      v('--time-bg', 'Fundo da hora', 'color'),
    ] }],
    credit: [{ group: 'Crédito', vars: [...commonVars(),
      v('--height', 'Altura', 'px', PX(10, 120)),
      v('--pad-x', 'Margem interna', 'px', PX(0, 80)),
      v('--prefix-weight', 'Peso do prefixo', 'weight'),
    ] }],
    // posição e escala da logo ficam nos dados (painel da logo / API anchor, x, y, scale)
    logo: [{ group: 'Logo do programa', vars: [
      v('--height', 'Altura base (multiplicada pela escala)', 'px', PX(10, 600)),
      v('--opacity', 'Opacidade', 'number', { min: 0, max: 1, step: 0.01 }),
      v('--logo-filter', 'Filtro (CSS)', 'text'),
    ] }],
    breaking: [{ group: 'Plantão (destaque)', vars: [...commonVars(),
      v('--top', 'Posição vertical (topo)', 'px', PX(0, 1080)),
      v('--height', 'Altura', 'px', PX(40, 500)),
      v('--label-bg', 'Fundo do selo', 'color'),
      v('--label-fg', 'Texto do selo', 'color'),
      v('--label-size', 'Tamanho do selo', 'px', PX(10, 120)),
      v('--sub-size', 'Tamanho da linha de apoio', 'px', PX(8, 120)),
    ] }],
    infobox: [{ group: 'Quadro de dados', vars: [...commonVars(),
      v('--top', 'Posição vertical (topo)', 'px', PX(0, 1080)),
      v('--width', 'Largura', 'px', PX(200, 1200)),
      v('--head-bg', 'Fundo do título', 'color'),
      v('--head-fg', 'Texto do título', 'color'),
      v('--value-size', 'Tamanho dos valores', 'px', PX(10, 120)),
      v('--up', 'Cor de alta', 'color'),
      v('--down', 'Cor de baixa', 'color'),
    ] }],
    quote: [{ group: 'Citação', vars: [...commonVars(),
      v('--top', 'Posição vertical (topo)', 'px', PX(0, 1080)),
      v('--width', 'Largura máxima', 'px', PX(300, 1800)),
      v('--mark-color', 'Cor das aspas', 'color'),
      v('--sub-size', 'Tamanho do autor', 'px', PX(8, 100)),
    ] }],
    social: [{ group: 'Redes sociais', vars: [...commonVars(),
      v('--height', 'Altura', 'px', PX(14, 150)),
      v('--icon-bg', 'Fundo do ícone', 'color'),
      v('--icon-fg', 'Cor do ícone', 'color'),
      v('--sub-size', 'Tamanho da chamada', 'px', PX(8, 100)),
    ] }],
    stinger: [{ group: 'Stinger', vars: [
      v('--st-a', 'Cor do painel 1', 'color'),
      v('--st-b', 'Cor do painel 2', 'color'),
      v('--st-c', 'Cor do painel 3', 'color'),
      v('--st-logo-h', 'Altura da logo', 'px', PX(60, 800)),
    ] }],
    countdown: [{ group: 'Contagem', vars: [...commonVars(),
      v('--height', 'Altura', 'px', PX(14, 200)),
      v('--pad-x', 'Margem interna', 'px', PX(0, 80)),
      v('--label-size', 'Tamanho do rótulo', 'px', PX(8, 120)),
      v('--label-bg', 'Fundo do rótulo', 'color'),
      v('--label-fg', 'Texto do rótulo', 'color'),
    ] }],
  };
  const LAYOUT_SCOPES = Object.keys(LAYOUT_VARS);

  /** Grupos padrão (podem ser redefinidos no config.json). */
  const DEFAULT_GROUPS = {
    lowerthird: ['headline', 'title', 'name'],
    tickerbar: ['ticker', 'clock'],
    field: ['live', 'credit'],
    all: ['ticker', 'clock', 'headline', 'title', 'name', 'tag', 'live', 'credit', 'countdown', 'logo', 'breaking', 'infobox', 'quote', 'social'],
  };

  /* ------------------------------------------------------- Normalização */
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;

  function toBool(x) {
    if (typeof x === 'boolean') return x;
    if (typeof x === 'number') return x !== 0;
    return ['1', 'true', 'yes', 'sim', 'on'].includes(String(x).trim().toLowerCase());
  }
  function toNum(x, min, max) {
    const n = Number(x);
    if (x === '' || x === null || !Number.isFinite(n)) return undefined;
    return Math.min(max, Math.max(min, n));
  }
  function toStr(x, maxLen) {
    if (x === undefined || x === null) return '';
    if (Array.isArray(x)) x = x[x.length - 1];
    return String(x).slice(0, maxLen || 2000);
  }
  function toVariant(x) {
    return toStr(x, 64).toLowerCase().replace(/[^a-z0-9_ -]/g, '').replace(/\s+/g, ' ').trim();
  }
  function cleanCssValue(val) {
    if (val === null || val === undefined) return null;
    const s = String(val).slice(0, 200).trim();
    if (/[;{}<>]/.test(s) || /url\s*\(\s*['"]?\s*javascript:/i.test(s)) return undefined;
    return s;
  }
  /** Objeto de variáveis CSS (--nome: valor). */
  function toStyle(x, allowNull) {
    if (typeof x === 'string') { try { x = JSON.parse(x); } catch (e) { return {}; } }
    const out = {};
    if (!x || typeof x !== 'object' || Array.isArray(x)) return out;
    for (const [k, val] of Object.entries(x)) {
      if (!/^--[a-zA-Z0-9_-]{1,64}$/.test(k)) continue;
      if (val === null || val === '') { if (allowNull) out[k] = null; continue; }
      const s = cleanCssValue(val);
      if (s !== undefined && s !== null) out[k] = s;
    }
    return out;
  }
  function toItems(x) {
    if (x === undefined || x === null) return [];
    if (typeof x === 'string') {
      const t = x.trim();
      if (t.startsWith('[')) { try { x = JSON.parse(t); } catch (e) { x = t.split(/\r?\n/); } }
      else x = t.split(/\r?\n/);
    }
    if (!Array.isArray(x)) x = [x];
    return x.map((s) => String(s).trim()).filter(Boolean).slice(0, 300).map((s) => s.slice(0, 1000));
  }
  /** Caminho de imagem: relativo a /public (sem "..") ou URL http(s). */
  function toPath(x) {
    const s = toStr(x, 300).trim();
    if (!s) return '';
    if (/^https?:\/\/[^\s"'<>()]+$/i.test(s)) return s;
    if (/^\/?[a-z0-9_][a-z0-9_\-./ ]*\.(png|jpe?g|webp|svg|gif)$/i.test(s) && !s.includes('..')) return s.replace(/^\//, '');
    return undefined;
  }

  function isValidTimezone(tz) {
    if (!tz) return true;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
  }

  function fieldDefault(f) {
    if (f.default !== undefined) return clone(f.default);
    switch (f.type) {
      case 'number': return 0;
      case 'bool': return false;
      case 'enum': return f.options[0];
      case 'list': return [];
      case 'object': return {};
      default: return '';
    }
  }

  function buildDefaults() {
    const out = {};
    for (const el of ELEMENTS) {
      const d = {};
      for (const f of FIELDS[el].concat(COMMON_FIELDS)) d[f.key] = fieldDefault(f);
      (RUNTIME[el] || []).forEach((k) => { d[k] = k === 'running' ? false : 0; });
      out[el] = d;
    }
    return out;
  }
  const DEFAULT_DATA = buildDefaults();

  function normField(f, x) {
    switch (f.type) {
      case 'string': case 'text': return toStr(x, f.max || 500);
      case 'number': return toNum(x, f.min !== undefined ? f.min : -1e12, f.max !== undefined ? f.max : 1e12);
      case 'bool': return toBool(x);
      case 'enum': {
        const s = toStr(x, 40).trim().toLowerCase();
        return f.options.includes(s) ? s : undefined;
      }
      case 'list': return toItems(x);
      case 'tz': { const s = toStr(x, 64).trim(); return isValidTimezone(s) ? s : undefined; }
      case 'object': return toStyle(x);
      case 'path': return toPath(x);
      case 'variant': return toVariant(x);
      default: return undefined;
    }
  }

  /**
   * Normaliza dados parciais de um elemento. Retorna só as chaves válidas
   * presentes na entrada. opts.internal = aceita campos de runtime.
   */
  function normalizeData(element, input, opts) {
    const d = {};
    if (!input || typeof input !== 'object' || !FIELDS[element]) return d;
    const src = Object.assign({}, input);
    // atalhos
    if (has(src, 'effect') && !has(src, 'effectIn')) src.effectIn = src.effect;
    if (has(src, 'effect') && !has(src, 'effectOut')) src.effectOut = src.effect;
    if (element === 'ticker' && !has(src, 'items') && has(src, 'text')) src.items = toStr(src.text, 20000).split('|').join('\n');

    for (const f of FIELDS[element].concat(COMMON_FIELDS)) {
      let key = f.key;
      if (!has(src, key) && f.alias && has(src, f.alias)) key = f.alias;
      if (!has(src, key)) continue;
      const val = f.key === 'variant' ? toVariant(src[key]) : normField(f, src[key]);
      if (val !== undefined) d[f.key] = val;
    }
    if (opts && opts.internal) {
      (RUNTIME[element] || []).forEach((k) => {
        if (!has(src, k)) return;
        d[k] = k === 'running' ? toBool(src[k]) : (Number(src[k]) || 0);
      });
    }
    return d;
  }

  function mergeData(base, patch) { return Object.assign({}, base, patch); }

  function hasContent(element, data) {
    switch (element) {
      case 'tag': return !!data.text;
      case 'title': return !!(data.text || data.sub);
      case 'name': return !!(data.name || data.role);
      case 'headline': return !!data.text;
      case 'ticker': return Array.isArray(data.items) && data.items.length > 0;
      case 'live': return !!(data.location || data.detail);
      case 'credit': return !!data.text;
      case 'logo': return !!data.src;
      case 'breaking': return !!(data.text || data.sub);
      case 'infobox': return Array.isArray(data.rows) && data.rows.length > 0;
      case 'quote': return !!data.text;
      case 'social': return data.mode && data.mode !== 'single' ? parseNetworks(data.networks).length > 0 : !!data.handle;
      case 'stinger': return true;
      default: return true;
    }
  }

  /* ------------------------------------------------------------- Ações */
  function actionsFor(element) { return BASE_ACTIONS.concat(ELEMENT_ACTIONS[element] || []); }

  class SchemaError extends Error { constructor(msg) { super(msg); this.status = 400; } }

  /**
   * Converte qualquer ação em uma ação base (in/out/toggle/update) + patch.
   * cur = dados atuais; input = parâmetros recebidos; now = hora do servidor (ms).
   */
  function resolveAction(element, action, cur, input, now) {
    action = String(action || '').toLowerCase();
    if (!actionsFor(element).includes(action)) {
      throw new SchemaError(`ação inválida para ${element}: "${action}". Use: ${actionsFor(element).join(', ')}`);
    }
    input = input || {};
    const patch = normalizeData(element, input);
    now = now || Date.now();

    if (element === 'ticker' && (action === 'add' || action === 'remove')) {
      let items = (cur.items || []).slice();
      if (action === 'add') {
        const add = has(input, 'item') ? toItems(String(input.item)) : (patch.items || []);
        if (!add.length) throw new SchemaError('informe "item" (ou "items") para adicionar');
        const pos = has(input, 'position') ? String(input.position).toLowerCase() : 'end';
        if (pos === 'start' || pos === 'first') items = add.concat(items);
        else if (/^-?\d+$/.test(pos)) { const i = Math.max(0, Math.min(items.length, Number(pos))); items.splice(i, 0, ...add); }
        else items = items.concat(add);
      } else {
        if (has(input, 'all') && toBool(input.all)) items = [];
        else if (has(input, 'index')) {
          let i = Number(input.index);
          if (!Number.isInteger(i)) throw new SchemaError('"index" deve ser um número inteiro');
          if (i < 0) i = items.length + i;
          if (i < 0 || i >= items.length) throw new SchemaError(`índice fora da lista (0..${items.length - 1})`);
          items.splice(i, 1);
        } else if (has(input, 'item')) {
          const t = String(input.item).trim().toLowerCase();
          const before = items.length;
          items = items.filter((s) => s.toLowerCase() !== t);
          if (items.length === before) throw new SchemaError('item não encontrado no ticker');
        } else throw new SchemaError('informe "index", "item" ou "all=true" para remover');
      }
      delete patch.items;
      patch.items = items;
      return { action: 'update', patch };
    }

    if (element === 'countdown') {
      const data = mergeData(cur, patch);
      const run = {};
      const elapsedNow = () => (data.accumulated || 0) + (data.running ? now - (data.startedAt || now) : 0);
      if (action === 'start' || (action === 'in' && data.autostart && !data.running)) {
        if (!data.running) {
          let acc = data.accumulated || 0;
          if (data.mode === 'down' && acc >= data.duration * 1000) acc = 0;
          Object.assign(run, { running: true, startedAt: now, accumulated: acc });
        }
      } else if (action === 'pause') {
        if (data.running) Object.assign(run, { running: false, accumulated: elapsedNow(), startedAt: 0 });
      } else if (action === 'reset') {
        Object.assign(run, { running: false, accumulated: 0, startedAt: 0 });
        if (has(input, 'start') && toBool(input.start)) Object.assign(run, { running: true, startedAt: now });
      }
      Object.assign(patch, run);
      if (['start', 'pause', 'reset'].includes(action)) return { action: 'update', patch };
      return { action, patch };
    }

    return { action, patch };
  }

  /* ---------------------------------------------------------- Contagem */
  function parseTarget(target, now) {
    const t = String(target || '').trim();
    if (!t) return null;
    const m = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (m) {
      const d = new Date(now);
      d.setHours(Number(m[1]), Number(m[2]), Number(m[3] || 0), 0);
      return d.getTime();
    }
    const p = Date.parse(t);
    return Number.isFinite(p) ? p : null;
  }

  function formatDuration(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  /** Valor atual da contagem: { ms, ended, text, endsAt }. */
  function countdownValue(data, now) {
    const elapsed = (data.accumulated || 0) + (data.running ? now - (data.startedAt || now) : 0);
    if (data.mode === 'up') return { ms: elapsed, ended: false, text: formatDuration(elapsed), endsAt: null };
    let remaining, endsAt = null;
    if (data.mode === 'target') {
      const tgt = parseTarget(data.target, now);
      remaining = tgt === null ? 0 : tgt - now;
      endsAt = tgt;
    } else {
      remaining = (Number(data.duration) || 0) * 1000 - elapsed;
      endsAt = data.running ? now + remaining : null;
    }
    const ended = remaining <= 0 && (data.mode === 'target' ? endsAt !== null : (data.running || elapsed > 0));
    const shown = Math.ceil(Math.max(0, remaining) / 1000) * 1000;
    return { ms: Math.max(0, remaining), ended, text: ended && data.endText ? data.endText : formatDuration(shown), endsAt };
  }

  /* ---------------------------------------------------------- Relógio */
  function formatClock(date, format, timezone) {
    const opts = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };
    if (timezone) opts.timeZone = timezone;
    let parts;
    try { parts = new Intl.DateTimeFormat('en-US', opts).formatToParts(date); }
    catch (e) { delete opts.timeZone; parts = new Intl.DateTimeFormat('en-US', opts).formatToParts(date); }
    const get = (t) => Number((parts.find((p) => p.type === t) || {}).value || 0);
    const H = get('hour') % 24, m = get('minute'), s = get('second');
    const h12 = H % 12 === 0 ? 12 : H % 12;
    const pad = (n) => String(n).padStart(2, '0');
    const map = { HH: pad(H), H: String(H), hh: pad(h12), h: String(h12), mm: pad(m), ss: pad(s), A: H < 12 ? 'AM' : 'PM', a: H < 12 ? 'am' : 'pm' };
    // Texto entre colchetes é literal: "HH[h]mm" -> "18h59"
    return String(format || 'HH:mm A').replace(/\[([^\]]*)\]|HH|H|hh|h|mm|ss|A|a/g, (t, lit) => (lit !== undefined ? lit : map[t]));
  }

  /* ------------------------------------------------------------ Resumo */
  function liveLabel(d) { return d.label || LIVE_KINDS[d.kind] || 'AO VIVO'; }

  /** Texto legível do conteúdo de um elemento (usado em /api/status). */
  function summaryText(element, d, now) {
    const j = (...a) => a.filter(Boolean).join(' — ');
    switch (element) {
      case 'tag': return d.text || '';
      case 'title': return j(d.text, d.sub);
      case 'name': return j(d.name, d.role);
      case 'headline': return d.text || '';
      case 'ticker': return (d.items || []).join(` ${d.separator || '|'} `);
      case 'clock': return formatClock(new Date(now || Date.now()), d.format, d.timezone);
      case 'live': return j(liveLabel(d), d.location, d.detail);
      case 'credit': return [d.prefix, d.text].filter(Boolean).join(': ');
      case 'countdown': return j(d.label, countdownValue(d, now || Date.now()).text);
      case 'logo': return d.src || '';
      case 'breaking': return j(d.label, d.text, d.sub);
      case 'infobox': return j(d.title, (d.rows || []).join(' · '));
      case 'quote': return j(d.text, d.author);
      case 'social': return d.mode && d.mode !== 'single'
        ? j(d.title, parseNetworks(d.networks).map((n) => `${SOCIAL_NETWORKS[n.network].label} ${n.handle}`).join(' · '))
        : j((SOCIAL_NETWORKS[d.network] || {}).label, d.handle, d.text);
      case 'stinger': return 'stinger';
      default: return '';
    }
  }

  /** Descrição completa para controladores externos (GET /api/schema). */
  function describe() {
    const elements = {};
    for (const el of ELEMENTS) {
      elements[el] = {
        label: ELEMENT_LABELS[el],
        actions: actionsFor(el),
        transient: TRANSIENT.includes(el),
        fields: FIELDS[el],
        defaults: DEFAULT_DATA[el],
      };
    }
    return {
      version: VERSION,
      elements,
      commonFields: COMMON_FIELDS,
      effects: EFFECTS,
      swaps: SWAPS,
      liveKinds: LIVE_KINDS,
      variants: VARIANTS,
      socialNetworks: SOCIAL_NETWORKS, socialModes: SOCIAL_MODES, socialPositions: SOCIAL_POSITIONS,
      stingerStyles: STINGER_STYLES, flags: FLAGS,
      logoAnchors: LOGO_ANCHORS,
      layout: { scopes: LAYOUT_SCOPES, vars: LAYOUT_VARS, fontSuggestions: FONT_SUGGESTIONS },
      variations: VARIATIONS.map((id) => ({ id, label: VARIATION_LABELS[id] })),
    };
  }

  return {
    VERSION, ELEMENTS, ELEMENT_LABELS, ACTIONS, BASE_ACTIONS, ELEMENT_ACTIONS, TRANSIENT,
    EFFECTS, EFFECT_IDS, SWAPS, SWAP_IDS, LIVE_KINDS, VARIANTS, LOGO_ANCHORS, SOCIAL_NETWORKS, FIELDS, COMMON_FIELDS, RUNTIME,
    LAYOUT_VARS, LAYOUT_SCOPES, FONT_SUGGESTIONS, DEFAULT_DATA, DEFAULT_GROUPS,
    clone, toBool, toNum, toStyle, toVariant, normalizeData, mergeData, hasContent,
    actionsFor, resolveAction, SchemaError, countdownValue, formatDuration, parseTarget,
    formatClock, liveLabel, summaryText, describe,
    VARIATIONS, VARIATION_LABELS, DEFAULT_VARIATIONS, LEGACY_PROFILES, toVariation, splitProfileId,
    STINGER_STYLES, FLAGS, SOCIAL_MODES, SOCIAL_POSITIONS, parseNetworks,
  };
});
