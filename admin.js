import { firebaseConfig } from './config.js';

// Regras de negócio puras (sem tela e sem banco): preço, parcelas e leitura de contrato.

const PACOTES = ['Standard', 'Prata', 'Ouro', 'Premium'];

const CONFIG_PADRAO = {
  convidadosRef: 80,        // os valores-base abaixo valem para este nº de convidados
  passo: 20,                // a cada 20 convidados…
  variacao: 5,              // …R$ 5 a menos (ou a mais) por pessoa
  modo: 'faixa',            // 'faixa' = muda a cada 20 completos | 'proporcional' = muda gradualmente
  travarTotal: true,        // não deixa o total cair quando o nº de convidados cresce demais
  base: { Standard: 4678.92, Prata: 5348.78, Ouro: 6234.12, Premium: 7291.29 },
  adicionais: [
    { id: 'personalizacao', nome: 'Personalização nos drinks', valor: 300, inclusoEm: ['Ouro', 'Premium'] },
    { id: 'bolha', nome: 'Drinks com bolha comestível', valor: 250, inclusoEm: [] },
    { id: 'algodao', nome: 'Drinks com algodão doce', valor: 400, inclusoEm: [] }
  ],
  entradaPct: 20, avistaPct: 2.5, parcelasPix: 4, parcelasCartao: 12, diasQuitacao: 15, diasValidade: 10
};

const cent = v => Math.round((Number(v) || 0) * 100 + 1e-7) / 100;
const brl = v => 'R$ ' + cent(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function lerNumero(t) {
  if (typeof t === 'number') return t;
  let s = String(t ?? '').replace(/[^\d,.-]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  return Number(s) || 0;
}

// ── datas (sempre texto AAAA-MM-DD, sem fuso) ──
const p2 = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const hoje = () => iso(new Date());
const deIso = s => { const [a, m, d] = s.split('-').map(Number); return new Date(a, m - 1, d); };
const maisDias = (s, n) => { const d = deIso(s); d.setDate(d.getDate() + n); return iso(d); };
function maisMeses(s, n) {
  const d = deIso(s), dia = d.getDate();
  d.setDate(1); d.setMonth(d.getMonth() + n);
  d.setDate(Math.min(dia, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return iso(d);
}
const dataBR = s => /^\d{4}-\d\d-\d\d$/.test(s || '') ? s.split('-').reverse().join('/') : '';

// ── preço ──
function totalPuro(cfg, pacote, n, modo) {
  const f = (n - cfg.convidadosRef) / cfg.passo;
  const passos = modo === 'proporcional' ? f : Math.trunc(f);
  const pp = cfg.base[pacote] / cfg.convidadosRef - passos * cfg.variacao;
  return Math.max(0, pp * n);
}
function precoPacote(cfg, pacote, convidados) {
  const n = Math.max(0, Math.floor(Number(convidados) || 0));
  if (!n) return { total: 0, porPessoa: 0, regra: 0, travado: false };
  const regra = cent(totalPuro(cfg, pacote, n, cfg.modo));
  let total = regra;
  if (cfg.travarTotal && n > cfg.convidadosRef) {
    for (let k = cfg.convidadosRef; k <= n; k += cfg.passo) total = Math.max(total, cent(totalPuro(cfg, pacote, k, cfg.modo)));
  }
  return { total, porPessoa: cent(total / n), regra, travado: total > regra };
}

// o = { convidados, manual:{pacote:total}, extras:[{id,nome,valor,inclusoEm}], deslocamento, desconto }
function calcular(cfg, pacote, o) {
  const auto = precoPacote(cfg, pacote, o.convidados);
  const m = o.manual?.[pacote];
  const pacoteValor = m === undefined || m === null || m === '' ? auto.total : cent(lerNumero(m));
  const extras = (o.extras || []).map(e => {
    const incluso = (e.inclusoEm || []).includes(pacote);
    return { ...e, incluso, valor: incluso ? 0 : cent(e.valor) };
  });
  const somaExtras = cent(extras.reduce((s, e) => s + e.valor, 0));
  const total = Math.max(0, cent(pacoteValor + somaExtras + cent(o.deslocamento) - cent(o.desconto)));
  return { ...auto, pacote, pacoteValor, extras, somaExtras, total, porPessoa: o.convidados ? cent(pacoteValor / o.convidados) : 0 };
}
function dividir(total, n) {
  const c = Math.round(cent(total) * 100), b = Math.floor(c / n), r = c - b * n;
  return Array.from({ length: n }, (_, i) => (b + (i < r ? 1 : 0)) / 100);
}
function pagamento(total, t) {
  const entrada = cent(total * t.entradaPct / 100);
  const saldo = cent(total - entrada);
  return { entrada, saldo, parcelas: dividir(saldo, Math.max(1, t.parcelasPix)), avista: cent(total * (1 - t.avistaPct / 100)) };
}
// Cronograma de recebimentos. Nenhuma parcela vence depois do limite de quitação.
function cronograma({ total, forma, entradaPct, avistaPct, parcelas, inicio, dataEvento, diasQuitacao }) {
  if (forma === 'avista') return [{ desc: 'Pagamento à vista', valor: cent(total * (1 - avistaPct / 100)), venc: inicio }];
  if (forma === 'cartao') return [{ desc: 'Cartão de crédito', valor: cent(total), venc: inicio }];
  const entrada = cent(total * entradaPct / 100);
  const limite = dataEvento ? maisDias(dataEvento, -diasQuitacao) : null;
  const l = entrada ? [{ desc: 'Entrada', valor: entrada, venc: inicio }] : [];
  dividir(cent(total - entrada), Math.max(1, parcelas)).forEach((v, i, a) => {
    let venc = maisMeses(inicio, i + 1);
    if (limite && venc > limite) venc = limite < inicio ? inicio : limite;
    l.push({ desc: `Parcela ${i + 1}/${a.length}`, valor: v, venc });
  });
  return l;
}

// Parcelas do Pix pela data: uma por mês que falta até o evento. Só a última pode cair no próprio limite de quitação.
function maxPix(dataEvento, diasQuitacao, inicio) {
  const limite = maisDias(dataEvento, -(diasQuitacao || 0));
  let n = 0; while (n < 60 && maisMeses(inicio, n + 1) <= limite) n++;
  if (n < 60 && maisMeses(inicio, n + 1) <= dataEvento && (n ? maisMeses(inicio, n) : inicio) < limite) n++;
  return Math.max(1, n);
}
// Termos do orçamento já com o número de parcelas que vale hoje. Evento fechado guarda o que foi combinado.
function termosDe(q) {
  const t = q.termos; if (q.status === 'fechado' || !q.data) return t;
  const m = maxPix(q.data, t.diasQuitacao, hoje());
  return { ...t, parcelasPix: t.pixManual ? Math.min(Math.max(1, t.parcelasPix || 1), m) : m };
}

// ── leitura de contrato ──
const MESES = { janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12 };
const semAcento = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const TIPOS_CONTRATO = ['Casamento', 'Aniversário', '15 anos', 'Corporativo', 'Formatura', 'Confraternização', 'Chá revelação', 'Batizado'];

function lerContrato(texto) {
  const t = String(texto).replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ');
  const low = semAcento(t).toLowerCase();
  // mantém os índices alinhados entre o texto original e o sem acento
  const alinhado = low.length === t.length;
  const perto = (i, n = 70) => low.slice(Math.max(0, i - n), i);
  const datas = [], valores = [];
  let m;
  const rd = /\b(\d{1,2})\s?[\/.\-]\s?(\d{1,2})\s?[\/.\-]\s?(20\d\d|\d\d)\b|\b(\d{1,2})[ºo°]? de ([a-z]+) de (20\d\d)\b/g;
  while ((m = rd.exec(low))) {
    const d = +(m[1] || m[4]), me = m[2] ? +m[2] : MESES[m[5]], a = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : +m[6];
    if (!me || me > 12 || d < 1 || d > new Date(a, me, 0).getDate()) continue;
    datas.push({ i: m.index, fim: rd.lastIndex, iso: `${a}-${p2(me)}-${p2(d)}` });
  }
  const rv = /r\$\s?(\d{1,3}(?:\.\d{3})+(?:,\d{2})?|\d+(?:,\d{2})?)/g;
  while ((m = rv.exec(low))) valores.push({ i: m.index, fim: rv.lastIndex, valor: lerNumero(m[1]) });

  // pontua cada candidato pela palavra-chave mais próxima antes dele
  const melhor = (lista, chaves, ruins = []) => {
    let top = null, nota = 0;
    for (const x of lista) {
      const ctx = perto(x.i);
      let n = 0;
      for (const [re, peso] of chaves) { const k = ctx.search(new RegExp(`(?:${re})(?!.*(?:${re}))`, 's')); if (k >= 0) n = Math.max(n, peso + k / 100); }
      for (const re of ruins) if (new RegExp(re).test(ctx.slice(-35))) n -= 2;
      if (n > nota) { nota = n; top = x; }
    }
    return top;
  };
  const vTotal = melhor(valores, [['valor total', 4], ['valor global', 4], ['total de', 3], ['preco (?:total|do|certo)', 3], ['importancia de', 3], ['valor do (?:pacote|contrato|servico)', 3], ['\\btotal\\b', 2]], ['parcela', 'entrada', 'sinal', 'multa', 'adicional', 'hora']);
  const total = vTotal?.valor || Math.max(0, ...valores.map(v => v.valor));
  const vEntrada = melhor(valores, [['entrada', 3], ['\\bsinal\\b', 3], ['reserva', 2]], ['parcela', 'total', 'saldo', 'restante']);
  let entrada = vEntrada && vEntrada.valor < total ? vEntrada.valor : 0;
  if (!entrada) {
    const pc = low.match(/(?:entrada|sinal|reserva)[^.%\n]{0,40}?(\d{1,2}(?:,\d+)?)\s?%/) || low.match(/(\d{1,2}(?:,\d+)?)\s?%[^.\n]{0,40}?(?:entrada|sinal)/);
    if (pc) entrada = cent(total * lerNumero(pc[1]) / 100);
  }
  const mp = low.match(/(\d{1,2})\s?(?:\([a-z ]+\)\s?)?(?:x\b|vezes|parcelas|prestacoes)/);
  const parcelas = mp && +mp[1] >= 1 && +mp[1] <= 24 ? +mp[1] : 0;
  const dEvento = melhor(datas, [['data do evento', 5], ['evento[^.]{0,40}(?:dia|em|data)', 4], ['realizar-se-a', 4], ['realizado (?:no dia|em)', 4], ['\\bno dia\\b', 2], ['\\bdata\\b', 1]], ['vencimento', 'parcela', 'nascimento', 'assina', 'validade', 'entrada', 'pagamento']);
  // vencimentos: data e valor de parcela próximos entre si
  const venc = [];
  for (const d of datas) {
    if (d === dEvento) continue;
    if (!/venc|parcela|entrada|sinal|pag[ao]|\d[ªa]\b|restante|saldo|\bate\b/.test(low.slice(Math.max(0, d.i - 90), d.i))) continue;
    const linhaIni = low.lastIndexOf('\n', d.i), linhaFim = low.indexOf('\n', d.fim) < 0 ? low.length : low.indexOf('\n', d.fim);
    const c = valores.filter(v => v !== vTotal && !/multa|juros|mora\b/.test(perto(v.i, 40)) && v.i > linhaIni - 60 && v.i < linhaFim).sort((a, b) => Math.abs(a.i - d.i) - Math.abs(b.i - d.i))[0];
    if (c && !venc.some(x => x._v === c)) venc.push({ _v: c, valor: c.valor, venc: d.iso, desc: /entrada|sinal/.test(low.slice(Math.max(0, c.i - 45), linhaFim)) && !venc.length ? 'Entrada' : `Parcela ${venc.filter(x => x.desc !== 'Entrada').length + 1}` });
  }
  const orig = alinhado ? t : low;
  const pega = res => { for (const re of res) { const k = re.exec(low); if (k) { const a = k.index + k[0].lastIndexOf(k[1]); return orig.slice(a, a + k[1].length).trim().replace(/[,;.:\s]+$/, ''); } } return ''; };
  const cliente = pega([/contratante\s?(?:\(a\))?\s?:\s*(?:nome\s?:\s*)?([a-z][a-z .'-]{3,60}?)(?=,|\n|;| cpf| rg| cnpj| portador| inscrit|$)/, /cliente\s?:\s*([a-z][a-z .'-]{3,60}?)(?=,|\n|;| cpf| cnpj|$)/, /nome\s?:\s*([a-z][a-z .'-]{3,60}?)(?=,|\n|;| cpf| cnpj|$)/]);
  const local = pega([/(?:local do evento|local da festa|local de realizacao|local)\s?:\s*([^\n;]{3,90}?)(?=\n|;|\. |$)/, /endereco do evento\s?:\s*([^\n;]{3,90}?)(?=\n|;|$)/]);
  const mc = low.match(/(\d{2,4})\s?(?:\([a-z ]+\)\s?)?(?:convidados|pessoas|participantes)/) || low.match(/(?:convidados|numero de pessoas)\s?:?\s*(\d{2,4})/);
  const pacote = PACOTES.find(p => new RegExp(`pacote[^\\n]{0,20}${p.toLowerCase()}`).test(low)) || '';
  const tipo = TIPOS_CONTRATO.find(x => low.includes(semAcento(x).toLowerCase())) || '';
  return {
    cliente, tipo, data: dEvento?.iso || '', local, convidados: mc ? +mc[1] : '', pacote, total: cent(total), entrada: cent(entrada), parcelas,
    vencimentos: venc.map(({ _v, ...x }) => x).sort((a, b) => a.venc.localeCompare(b.venc)),
    valoresLidos: [...new Set(valores.map(v => v.valor))], datasLidas: [...new Set(datas.map(d => d.iso))]
  };
}

// Extrai o texto de um .docx (zip) sem biblioteca externa.
async function textoDocx(buf) {
  const v = new DataView(buf), u = new Uint8Array(buf);
  let e = buf.byteLength - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Arquivo .docx inválido');
  let p = v.getUint32(e + 16, true);
  for (let n = v.getUint16(e + 10, true); n--;) {
    const met = v.getUint16(p + 10, true), tam = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), off = v.getUint32(p + 42, true);
    if (new TextDecoder().decode(u.subarray(p + 46, p + 46 + nl)) === 'word/document.xml') {
      const ini = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true);
      let d = u.subarray(ini, ini + tam);
      if (met === 8) d = new Uint8Array(await new Response(new Blob([d]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      return new TextDecoder().decode(d).replace(/<w:tab[^>]*\/>/g, ' ').replace(/<w:br[^>]*\/>|<\/w:p>/g, '\n').replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    }
    p += 46 + nl + xl + cl;
  }
  throw new Error('Texto não encontrado no .docx');
}

// ── estoque ──
// Falta comprar para um evento: necessidade menos o estoque que sobra depois dos eventos anteriores.
function sugestaoCompras(itens, eventos, evento, hj = hoje()) {
  const antes = eventos.filter(e => e.id !== evento.id && !e.estoqueBaixado && e.data >= hj && (e.data < evento.data || (e.data === evento.data && e.id < evento.id)));
  return itens.filter(i => i.porConvidado > 0).map(i => {
    const precisa = i.porConvidado * (evento.convidados || 0);
    const livre = Math.max(0, (i.qtd || 0) - antes.reduce((s, e) => s + i.porConvidado * (e.convidados || 0), 0));
    return { item: i, precisa: Math.ceil(precisa * 100 - 1e-6) / 100, livre, falta: Math.max(0, Math.ceil(precisa - livre - 1e-6)) };
  });
}

// ── conteúdo dos pacotes para a proposta ──
const EQ = 'Bartenders de acordo com a quantidade de convidados do evento';
const CAIP = ['Caipirinhas gourmet', 'Ginger Berry, Lemon Fresh, Pineapple e frutas vermelhas'], GIN = ['Gin gourmet', 'Tropical Gin, Pink Gin, Refresh, Gin Tônica e Golden Passion'],
  SODA = ['Festival soda italiana', 'Morango, maçã verde, tangerina, frutas vermelhas, limão siciliano, gengibre e curaçao blue'], MOS = 'Festival de Moscow Mule';
const DETALHES = {
  Standard: { escolha: 2, bebidas: ['Vodka Smirnoff', 'Saquê Sakeih', 'Cachaça Velho Barreiro', 'Rum Montilla'], incluso: ['Copos descartáveis', 'Mobiliário', EQ],
    drinks: [['Caipirinhas gourmet', 'Frutas vermelhas e combinações de frutas à sua escolha'], SODA, ['Moscow Mule', 'Limão, soda, vodka e espuma de gengibre']] },
  Prata: { escolha: 3, bebidas: ['Vodka Smirnoff', 'Saquê Sakeih', 'Cachaça Velho Barreiro', 'Rum Bacardi', 'Gin Seagers', 'Energético Baly'], incluso: ['Copos e taças de vidro', 'Mobiliário', EQ],
    drinks: [CAIP, GIN, [MOS, 'Tradicional, frutas vermelhas e maracujá'], SODA] },
  Ouro: { escolha: 3, bebidas: ['Vodka Absolut', 'Saquê Azuma Kirin', 'Cachaça Sagatiba', 'Rum Bacardi', 'Gin Gordon’s', 'Energético Baly'], incluso: ['Copos e taças de vidro', 'Mobiliário', EQ, 'Logo personalizado nos drinks'],
    drinks: [CAIP, GIN, [MOS, 'Tradicional, frutas vermelhas, maracujá e capim santo'], SODA, ['Fitzgerald', 'Limão siciliano, angostura e gin'], ['Negroni', 'Martini, Campari e gin']] },
  Premium: { escolha: 3, bebidas: ['Vodka Absolut', 'Saquê Azuma Kirin', 'Cachaça Sagatiba', 'Rum Bacardi', 'Gin Tanqueray', 'Energético Red Bull'], incluso: ['Copos e taças de vidro', 'Mobiliário', EQ, 'Logo personalizado nos drinks'],
    drinks: [CAIP, GIN, [MOS, 'Tradicional, frutas vermelhas, maracujá e capim santo'], SODA, ['Fitzgerald', 'Limão siciliano, angostura e gin'], ['Negroni', 'Martini, Campari e gin'], ['Aperol Spritz', 'Espumante, Aperol e água com gás']] }
};

// Acesso a dados. Com Firebase configurado usa Firestore + Auth; sem ele, modo demonstração neste navegador.
const demo = !firebaseConfig.apiKey;
const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
const limpo = o => JSON.parse(JSON.stringify(o));
const novoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

let _app, _fs, _au;
const app = () => _app ??= import(SDK + 'firebase-app.js').then(m => m.initializeApp(firebaseConfig));
const fs = () => _fs ??= Promise.all([app(), import(SDK + 'firebase-firestore.js')]).then(([a, m]) => ({ m, d: m.getFirestore(a) }));
const au = () => _au ??= Promise.all([app(), import(SDK + 'firebase-auth.js')]).then(([a, m]) => ({ m, a: m.getAuth(a) }));

const mem = {};
const K = c => 'bdq_' + c;
const lerLocal = c => { try { return JSON.parse(localStorage.getItem(K(c))) || mem[c] || {}; } catch { return mem[c] || {}; } };
const gravarLocal = (c, o) => { mem[c] = o; localStorage.setItem(K(c), JSON.stringify(o)); };

async function listar(col) {
  if (demo) return Object.values(lerLocal(col));
  const { m, d } = await fs();
  return (await m.getDocs(m.collection(d, col))).docs.map(x => ({ ...x.data(), id: x.id }));
}
// ops: [['set', coleção, objeto com id], ['del', coleção, id]]. Tudo entra junto ou nada entra.
async function gravarTudo(ops) {
  ops = ops.map(([t, c, x]) => [t, c, t === 'set' ? limpo(x) : x]);
  if (demo) {
    const cols = {};
    for (const [t, c, x] of ops) { const o = cols[c] ??= { ...lerLocal(c) }; if (t === 'set') o[x.id] = x; else delete o[x]; }
    const antes = {}; for (const c in cols) antes[c] = lerLocal(c);
    try { for (const c in cols) gravarLocal(c, cols[c]); }
    catch { for (const c in antes) { try { gravarLocal(c, antes[c]); } catch {} } throw new Error('Este navegador não tem espaço para guardar isso no modo demonstração.'); }
    return;
  }
  const { m, d } = await fs();
  const b = m.writeBatch(d);
  for (const [t, c, x] of ops) t === 'set' ? b.set(m.doc(d, c, x.id), x) : b.delete(m.doc(d, c, x));
  await b.commit();
}
const salvar = (col, obj) => gravarTudo([['set', col, obj]]);
const apagar = (col, id) => gravarTudo([['del', col, id]]);

// Arquivos vão em pedaços no próprio Firestore (cabe no plano gratuito, sem o Firebase Storage).
const PED = 700000;
async function salvarArquivo(id, dataUrl) {
  const n = Math.ceil(dataUrl.length / PED);
  for (let i = 0; i < n; i++) await salvar('arquivos', { id: `${id}_${i}`, d: dataUrl.slice(i * PED, (i + 1) * PED) });
  return n;
}
async function lerArquivo(id, n) {
  let s = '';
  if (demo) { const o = lerLocal('arquivos'); for (let i = 0; i < n; i++) s += o[`${id}_${i}`]?.d || ''; return s; }
  const { m, d } = await fs();
  for (let i = 0; i < n; i++) s += (await m.getDoc(m.doc(d, 'arquivos', `${id}_${i}`))).data()?.d || '';
  return s;
}

async function aoMudarLogin(f) { if (demo) return f({ email: 'demonstração' }); const { m, a } = await au(); m.onAuthStateChanged(a, f); }
async function entrar(email, senha) { const { m, a } = await au(); return m.signInWithEmailAndPassword(a, email, senha); }
async function sair() { if (demo) return; const { m, a } = await au(); return m.signOut(a); }


// ───────── utilidades ─────────
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
class Raw { constructor(s) { this.s = s; } }
const raw = s => new Raw(s);
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = v => v === null || v === undefined || v === false || v === true ? '' : v instanceof Raw ? v.s : Array.isArray(v) ? v.map(fmt).join('') : esc(v);
const h = (t, ...v) => raw(t.reduce((a, s, i) => a + s + (i < v.length ? fmt(v[i]) : ''), ''));
const por = (el, x) => { el.innerHTML = fmt(x); };
const num2 = v => v === '' || v === null || v === undefined ? '' : cent(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qt = v => (Math.round((+v || 0) * 100) / 100).toLocaleString('pt-BR');
const un = (q, u) => /^(kg|lt|ml)$/i.test(u) || Math.abs(q) < 2 || /s$/.test(u) ? u : u + 's';
const soma = (l, f = x => x.valor) => cent(l.reduce((s, x) => s + (+f(x) || 0), 0));
const ord = (l, k) => [...l].sort((a, b) => String(a[k] || '').localeCompare(String(b[k] || '')));
const zap = t => { const d = String(t || '').replace(/\D/g, ''); return d.length < 10 ? '' : `https://wa.me/${d.length <= 11 ? '55' + d : d}`; };
const opt = (l, s) => l.map(x => { const [v, n] = Array.isArray(x) ? x : [x, x]; return h`<option value="${v}" ${raw(String(v) === String(s ?? '') ? 'selected' : '')}>${n}</option>`; });
const TIPOS = ['Casamento', 'Aniversário', '15 anos', 'Corporativo', 'Formatura', 'Confraternização', 'Outro'];
let tAviso;
function aviso(t) { const a = $('#aviso'); a.textContent = t; a.classList.add('on'); clearTimeout(tAviso); tAviso = setTimeout(() => a.classList.remove('on'), 4200); }

const dlg = $('#dlg');
function janela(titulo, corpo, { ok = 'Salvar', fn, perigo } = {}) {
  por(dlg, h`<form><h2 class="g">${titulo}</h2>${corpo}<p class="erro" role="alert"></p><div class="ac"><button type="button" class="bt v" data-a="fechar">${fn ? 'Cancelar' : 'Fechar'}</button>${fn && h`<button class="bt ${perigo ? 'x' : ''}">${ok}</button>`}</div></form>`);
  const f = $('form', dlg);
  f.onsubmit = async e => {
    e.preventDefault(); if (!fn) return dlg.close();
    const b = f.querySelector('.ac .bt:last-child'); b.disabled = true;
    try { if (await fn(Object.fromEntries(new FormData(f)), f) !== false) dlg.close(); }
    catch (x) { console.error(x); $('.erro', f).textContent = msgErro(x); }
    b.disabled = false;
  };
  if (!dlg.open) dlg.showModal();
}
const confirmar = (t, p, ok, fn) => janela(t, h`<p>${p}</p>`, { ok, fn, perigo: true });
const msgErro = x => /permission|insufficient/i.test(x?.code + x?.message) ? 'Sem permissão no Firebase. Confira se o seu e-mail está nas regras do Firestore.' : /network|unavailable|offline/i.test(x?.code + x?.message) ? 'Sem conexão. Nada foi salvo, tente de novo.' : x?.message || 'Não foi possível concluir.';

// ───────── estado ─────────
const COLS = ['solicitacoes', 'orcamentos', 'eventos', 'estoque', 'movimentos', 'compras', 'financeiro', 'contratos', 'config'];
const S = {}; let cfg = CONFIG_PADRAO, tela = 'inicio', E = null, C = null;
const F = { mesCal: hoje().slice(0, 7), mesFin: hoje().slice(0, 7), filtro: 'mes', evCompras: '', evento: '' };
const acha = (c, id) => S[c].find(x => x.id === id);
const nomeEv = id => { const e = acha('eventos', id); return e ? e.cliente : ''; };
async function carregar() {
  const r = await Promise.all(COLS.map(listar));
  COLS.forEach((c, i) => S[c] = r[i]);
  cfg = { ...CONFIG_PADRAO, ...(acha('config', 'precos') || {}) };
}
async function gravar(ops, msg) {
  await gravarTudo(ops);
  for (const [t, c, x] of ops) {
    if (!S[c]) continue;
    const id = t === 'set' ? x.id : x, i = S[c].findIndex(y => y.id === id);
    if (t === 'del') { if (i >= 0) S[c].splice(i, 1); } else if (i >= 0) S[c][i] = x; else S[c].push(x);
  }
  if (msg) aviso(msg);
}
const futuros = () => ord(S.eventos.filter(e => e.data >= hoje()), 'data');
const vencidos = () => S.financeiro.filter(f => f.status === 'pendente' && f.venc < hoje());
const baixos = () => S.estoque.filter(i => i.minimo > 0 && i.qtd <= i.minimo);

// ───────── navegação ─────────
const TELAS = { inicio: 'Início', pedidos: 'Pedidos', orcamentos: 'Orçamentos', calendario: 'Calendário', estoque: 'Estoque', compras: 'Compras', financeiro: 'Financeiro', contratos: 'Contratos', ajustes: 'Ajustes' };
const PRINC = ['inicio', 'orcamentos', 'calendario', 'financeiro'];
const ICONES = {'inicio': 'M3 11 12 4l9 7M6 10v9h12v-9', 'orcamentos': 'M7 3h8l4 4v14H7zM10 12h6M10 16h6', 'calendario': 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', 'financeiro': 'M4 19V9M10 19V5M16 19v-7M21 19H3', 'pedidos': 'M4 5h16v11h-9l-5 4v-4H4z', 'estoque': 'M4 8l8-4 8 4v9l-8 4-8-4zM4 8l8 4 8-4M12 12v9', 'compras': 'M3 5h3l2 10h10l2-7H7M9 19h.01M17 19h.01', 'contratos': 'M6 3h12v18H6zM9 8h6M9 12h6M9 17c2-2 3 1 5-1', 'ajustes': 'M4 8h9M17 8h3M4 16h3M11 16h9M15 6v4M9 14v4', 'mais': 'M4 7h16M4 12h16M4 17h16'};
const icone = k => ICONES[k] ? h`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONES[k]}"/></svg>` : '';
function menu() {
  const n = { pedidos: S.solicitacoes.filter(x => x.status === 'novo').length, estoque: baixos().length, financeiro: vencidos().length };
  por($('#nav'), h`<img src="logo.png" alt="Bar da Quinta">${Object.entries(TELAS).map(([k, t]) => h`<button data-a="ir" data-v="${k}" class="${PRINC.includes(k) ? '' : 's'}" ${raw(tela === k ? 'aria-current="page"' : '')}>${icone(k)}<span class="tx">${t}</span>${n[k] ? h`<span class="n">${n[k]}</span>` : ''}</button>`)}<button class="abre" data-a="mais" aria-expanded="false">${icone('mais')}<span class="tx">Mais</span>${n.pedidos + n.estoque ? h`<span class="n">${n.pedidos + n.estoque}</span>` : ''}</button>${demo && h`<span class="dm s">Demonstração</span>`}<a class="fim s" href="index.html">Ver site</a>${!demo && h`<button class="s" data-a="sair">Sair</button>`}`);
}
function ir(t) { tela = t; $('#nav').classList.remove('ab'); desenhar(); scrollTo(0, 0); $('#tela').focus({ preventScroll: true }); }
function desenhar() {
  document.body.dataset.t = tela;
  menu();
  por($('#tela'), h`${V[tela]()}`);
  if (tela === 'editor') atualizarEditor();
}
const cab = (t, ...b) => h`<div class="cab"><h1>${t}</h1><div class="ac">${b}</div></div>`;

const V = {}, A = {};
A.ir = d => { if (d.v === 'orcamentos') E = null; ir(d.v); };
A.fechar = () => dlg.close();
A.mais = (d, b) => b.setAttribute('aria-expanded', $('#nav').classList.toggle('ab'));
A.sair = () => sair();

// ───────── início ─────────
V.inicio = () => {
  const m = hoje().slice(0, 7), pend = S.financeiro.filter(f => f.status === 'pendente');
  const novos = S.solicitacoes.filter(x => x.status === 'novo'), prox = futuros().slice(0, 5);
  const contas = ord(pend, 'venc').slice(0, 6);
  return h`${cab('Início', h`<button class="bt" data-a="novoOrc">Novo orçamento</button>`)}
  <div class="tot"><div><span>Recebido no mês</span><b>${brl(soma(S.financeiro.filter(f => f.tipo === 'receita' && f.status === 'pago' && f.pagoEm?.startsWith(m))))}</b></div>
  <div><span>A receber</span><b>${brl(soma(pend.filter(f => f.tipo === 'receita')))}</b></div><div><span>A pagar</span><b>${brl(soma(pend.filter(f => f.tipo === 'despesa')))}</b></div><div><span>Eventos à frente</span><b>${futuros().length}</b></div></div>
  ${!S.eventos.length && !S.orcamentos.length && demo && h`<p style="margin-bottom:16px"><button class="bt v p" data-a="exemplos">Carregar exemplos</button></p>`}
  <div class="g2"><section class="bx"><h2>Pedidos novos</h2>${lista(novos.slice(0, 5).map(p => h`<li><div>${p.nome}<small>${p.tipo}, ${p.convidados} pessoas, ${dataBR(p.data)}</small></div><button class="bt p" data-a="${deg(p) ? 'agendar' : 'simular'}" data-id="${p.id}">${deg(p) ? 'Agendar' : 'Orçamento'}</button></li>`), 'Nenhum pedido')}</section>
  <section class="bx"><h2>Próximos eventos</h2>${lista(prox.map(e => h`<li><div><button class="lk" data-a="verEvento" data-id="${e.id}">${e.cliente}</button><small>${dataBR(e.data)}, ${e.local || 'local a definir'}</small></div><span class="m">${e.convidados} pessoas</span></li>`), 'Nenhum evento')}</section>
  <section class="bx"><h2>Próximas contas</h2>${lista(contas.map(f => h`<li><div>${f.desc}<small class="${f.venc < hoje() ? 'er' : ''}">${f.venc < hoje() ? 'Venceu' : 'Vence'} em ${dataBR(f.venc)}</small></div><span class="${f.tipo === 'receita' ? 'ok' : ''}">${f.tipo === 'receita' ? '+' : '−'} ${brl(f.valor)}</span></li>`), 'Nada pendente')}</section>
  <section class="bx"><h2>Estoque baixo</h2>${lista(baixos().map(i => h`<li><div>${i.nome}<small>Mínimo ${qt(i.minimo)} ${un(i.minimo, i.unidade)}</small></div><span class="al">${qt(i.qtd)} ${un(i.qtd, i.unidade)}</span></li>`), 'Tudo em dia')}</section></div>`;
};
const lista = (l, vazio) => l.length ? h`<ul class="li">${l}</ul>` : h`<p class="vz">${vazio}</p>`;

// ───────── pedidos do site ─────────
const deg = p => p.tipo === 'Degustação';
const STD = [['novo', 'Novo'], ['agendada', 'Agendada'], ['fechado', 'Realizada'], ['perdido', 'Cancelada']];
const ST = [['novo', 'Novo'], ['negociando', 'Negociando'], ['fechado', 'Fechado'], ['perdido', 'Perdido']];
V.pedidos = () => h`${cab('Pedidos')}<section class="bx">${lista([...S.solicitacoes].sort((a, b) => (b.criadoEm || '').localeCompare(a.criadoEm || '')).map(p => h`<li><div><b>${p.nome}</b><small>${[p.tipo, `${p.convidados} pessoas`, dataBR(p.data) + (p.hora ? ` às ${p.hora}` : ''), p.local].filter(Boolean).join(', ')}</small><small>${p.telefone}${p.pacote && `, interesse: ${p.pacote}`}</small>${p.mensagem && h`<small>“${p.mensagem}”</small>`}</div>
  <div class="ac"><select aria-label="Situação de ${p.nome}" data-m="statusPedido" data-id="${p.id}" style="width:auto;margin:0">${opt(deg(p) ? STD : ST, p.status)}</select>${zap(p.telefone) && h`<a class="bt v p" href="${zap(p.telefone)}" target="_blank" rel="noopener">WhatsApp</a>`}${deg(p) && h`<button class="bt p" data-a="agendar" data-id="${p.id}">Agendar</button>`}<button class="bt ${deg(p) ? 'v' : ''} p" data-a="simular" data-id="${p.id}">Orçamento</button><button class="bt x p" data-a="delPedido" data-id="${p.id}">Excluir</button></div></li>`), 'Nenhum pedido')}</section>`;
A.statusPedido = async (d, el) => { await gravar([['set', 'solicitacoes', { ...acha('solicitacoes', d.id), status: el.value }]], 'Situação atualizada'); menu(); };
A.agendar = d => { const p = acha('solicitacoes', d.id); janela('Degustação', h`<p>${p.nome}, ${p.convidados} pessoas</p><div class="f"><label>Data<input name="data" type="date" value="${p.data}" required></label><label>Horário<input name="hora" type="time" value="${p.hora || ''}" required></label></div><label>Local<input name="local" value="${p.local || ''}"></label>`, { ok: 'Agendar', fn: async f => { await gravar([['set', 'solicitacoes', { ...p, ...f, status: 'agendada' }]], 'Degustação agendada'); desenhar(); } }); };
const agendadas = m => ord(S.solicitacoes.filter(p => deg(p) && p.status === 'agendada' && p.data.startsWith(m)), 'data');
A.delPedido = d => confirmar('Excluir pedido?', 'O pedido some da lista. Orçamentos já criados continuam.', 'Excluir', async () => { await gravar([['del', 'solicitacoes', d.id]], 'Pedido excluído'); desenhar(); });

// ───────── orçamentos ─────────
V.orcamentos = () => h`${cab('Orçamentos', h`<button class="bt" data-a="novoOrc">Novo orçamento</button>`)}<section class="bx">${lista([...S.orcamentos].sort((a, b) => b.criadoEm.localeCompare(a.criadoEm)).map(q => {
  const v = q.mostrar.map(p => conta(q, p).total);
  return h`<li><div><button class="lk" data-a="abrirOrc" data-id="${q.id}">${q.cliente || 'Sem nome'}</button><small>${[q.tipo, `${q.convidados} pessoas`, dataBR(q.data), q.local].filter(Boolean).join(', ')}</small><small>${v.length > 1 ? `De ${brl(Math.min(...v))} a ${brl(Math.max(...v))}` : brl(v[0])}</small></div><div class="ac">${q.status === 'fechado' ? h`<span class="ok">Fechado</span>` : q.validade < hoje() ? h`<span class="al">Vencido em ${dataBR(q.validade)}</span>` : h`<span class="m">Válido até ${dataBR(q.validade)}</span>`}<button class="bt v p" data-a="proposta" data-id="${q.id}">Proposta</button><button class="bt x p" data-a="delOrc" data-id="${q.id}">Excluir</button></div></li>`;
}), 'Nenhum orçamento')}</section>`;
const conta = (q, p) => calcular(q.regra, p, { ...q, extras: q.extras.filter(e => e.ativo) });
function orcNovo(p = {}) {
  const { base, convidadosRef, passo, variacao, modo, travarTotal } = cfg;
  return { id: novoId(), pedidoId: p.id || '', cliente: p.nome || '', telefone: p.telefone || '', tipo: p.tipo || 'Casamento', data: p.data || '', local: p.local || '', convidados: p.convidados || 80,
    regra: { base: { ...base }, convidadosRef, passo, variacao, modo, travarTotal }, manual: {}, extras: cfg.adicionais.map(a => ({ ...a, ativo: false })), deslocamento: 0, desconto: 0,
    termos: { entradaPct: cfg.entradaPct, avistaPct: cfg.avistaPct, parcelasPix: cfg.parcelasPix, parcelasCartao: cfg.parcelasCartao, diasQuitacao: cfg.diasQuitacao },
    validade: maisDias(hoje(), cfg.diasValidade), horas: 5, escolha: '', cortesia: '', mostrar: PACOTES.includes(p.pacote) ? [p.pacote] : [...PACOTES], status: 'aberto', criadoEm: new Date().toISOString() };
}
A.novoOrc = () => { E = orcNovo(); ir('editor'); };
A.simular = d => { const p = acha('solicitacoes', d.id); E = orcNovo(deg(p) ? { id: p.id, nome: p.nome, telefone: p.telefone } : p); ir('editor'); };
A.abrirOrc = d => { E = structuredClone(acha('orcamentos', d.id)); ir('editor'); };
A.delOrc = d => confirmar('Excluir orçamento?', 'Essa ação não pode ser desfeita.', 'Excluir', async () => { await gravar([['del', 'orcamentos', d.id]], 'Orçamento excluído'); desenhar(); });

const cp = (k, r, v, a = '') => h`<label>${r}<input data-k="${k}" value="${v}" ${raw(a)}></label>`;
const DEC = 'inputmode="decimal" data-t="n"', INT = 'type="number" min="0" inputmode="numeric" data-t="i"';
V.editor = () => h`${cab(E.cliente || 'Novo orçamento', h`<button class="bt v" data-a="ir" data-v="orcamentos">Voltar</button><button class="bt v" data-a="copiarResumo">Copiar resumo</button><button class="bt v" data-a="proposta">Ver proposta</button><button class="bt" data-a="salvarOrc">Salvar</button>`)}
<div id="conf"></div><div class="ed"><div class="pilha"><section class="bx pilha"><h2>Evento</h2>
${cp('cliente', 'Cliente', E.cliente)}${cp('telefone', 'WhatsApp', E.telefone, 'type="tel"')}
<div class="f"><label>Tipo<select data-k="tipo">${opt([...new Set([...TIPOS, E.tipo])], E.tipo)}</select></label>${cp('data', 'Data', E.data, 'type="date"')}</div>${cp('local', 'Local', E.local)}${cp('convidados', 'Convidados', E.convidados, INT)}</section>
<section class="bx"><h2>Serviços adicionais</h2>${E.extras.map((e, i) => h`<div class="ex"><input type="checkbox" id="x${i}" data-k="extras.${i}.ativo" data-t="b" ${raw(e.ativo ? 'checked' : '')}><label for="x${i}">${e.nome}${e.inclusoEm?.length ? h`<small> incluso: ${e.inclusoEm.join(', ')}</small>` : ''}</label><input class="num" aria-label="Valor de ${e.nome}" data-k="extras.${i}.valor" value="${num2(e.valor)}" ${raw(DEC)}></div>`)}<button class="bt v p" data-a="addExtra">Adicionar outro serviço</button></section>
<section class="bx pilha"><h2>Ajustes</h2><div class="f">${cp('deslocamento', 'Deslocamento (R$)', num2(E.deslocamento), DEC)}${cp('desconto', 'Desconto (R$)', num2(E.desconto), DEC)}</div>
<div class="f">${cp('termos.entradaPct', 'Entrada (%)', qt(E.termos.entradaPct), DEC)}${cp('termos.avistaPct', 'Desconto à vista (%)', qt(E.termos.avistaPct), DEC)}${cp('termos.parcelasPix', 'Parcelas no Pix', termosDe(E).parcelasPix, INT)}${cp('termos.parcelasCartao', 'Parcelas no cartão', E.termos.parcelasCartao, INT)}${cp('termos.diasQuitacao', 'Quitação (dias antes)', E.termos.diasQuitacao, INT)}${cp('validade', 'Válida até', E.validade, 'type="date"')}${cp('horas', 'Horas de serviço', E.horas, INT)}${cp('escolha', 'Drinks à escolha', E.escolha, INT + ' placeholder="Padrão"')}</div>${cp('cortesia', 'Cortesia', E.cortesia, 'placeholder="Ex.: personalização nos drinks"')}</section></div>
<div class="pk">${PACOTES.map(p => h`<article><h3>${p}</h3><div data-r="${p}"></div><label>Valor do pacote (R$)<input class="num" data-k="manual.${p}" data-t="m" ${raw('inputmode="decimal"')} value="${num2(E.manual[p])}"></label><label class="ck"><input type="checkbox" data-mostrar="${p}" ${raw(E.mostrar.includes(p) ? 'checked' : '')}>Mostrar na proposta</label>${E.status !== 'fechado' ? h`<button class="bt v p" data-a="fecharEvento" data-p="${p}">Fechar evento</button>` : ''}</article>`)}</div></div>`;
function atualizarEditor() {
  const px = $('[data-k="termos.parcelasPix"]'), T = termosDe(E);
  if (px && document.activeElement !== px) px.value = T.parcelasPix;
  const mesmo = S.eventos.filter(e => e.data && e.data === E.data);
  por($('#conf'), mesmo.length && E.status !== 'fechado' ? h`<p class="nt">Já existe evento fechado em ${dataBR(E.data)}: ${mesmo.map(e => e.cliente).join(', ')}.</p>` : '');
  for (const p of PACOTES) {
    const c = conta(E, p), g = pagamento(c.total, T), auto = precoPacote(E.regra, p, E.convidados);
    por($(`[data-r="${p}"]`), h`<div class="t">${brl(c.total)}</div><p class="m">${brl(c.porPessoa)} por pessoa</p><dl style="margin-top:10px">${c.somaExtras > 0 && h`<div><dt>Adicionais</dt><dd>${brl(c.somaExtras)}</dd></div>`}${E.deslocamento > 0 && h`<div><dt>Deslocamento</dt><dd>${brl(E.deslocamento)}</dd></div>`}${E.desconto > 0 && h`<div><dt>Desconto</dt><dd>−${brl(E.desconto)}</dd></div>`}<div><dt>Entrada</dt><dd>${brl(g.entrada)}</dd></div><div><dt>Pix ${g.parcelas.length}x</dt><dd>${brl(g.parcelas[0])}</dd></div><div><dt>À vista</dt><dd>${brl(g.avista)}</dd></div></dl>`);
    $(`[data-k="manual.${p}"]`).placeholder = num2(auto.total);
  }
}
document.addEventListener('input', e => {
  const el = e.target;
  if (tela === 'editor' && el.dataset.k && el.closest('#tela')) {
    const t = el.dataset.t, v = t === 'b' ? el.checked : t === 'n' ? lerNumero(el.value) : t === 'i' ? (el.value === '' ? '' : Math.max(0, Math.floor(+el.value) || 0)) : t === 'm' ? (el.value.trim() === '' ? '' : lerNumero(el.value)) : el.value;
    const ks = el.dataset.k.split('.'), u = ks.pop(); ks.reduce((o, k) => o[k], E)[u] = v; if (u === 'parcelasPix') E.termos.pixManual = v !== ''; atualizarEditor();
  }
  if (el.dataset.mostrar) { E.mostrar = PACOTES.filter(p => $(`[data-mostrar="${p}"]`).checked); }
});
A.addExtra = () => janela('Outro serviço', h`<label>Nome<input name="nome" required maxlength="80"></label><label>Valor (R$)<input name="valor" inputmode="decimal" required></label>`, { ok: 'Adicionar', fn: f => { E.extras.push({ id: novoId(), nome: f.nome.trim(), valor: lerNumero(f.valor), inclusoEm: [], ativo: true }); setTimeout(desenhar); } });
function validarOrc() {
  if (!E.cliente.trim()) { aviso('Informe o nome do cliente.'); $('[data-k="cliente"]').focus(); return false; }
  if (!(E.convidados > 0)) { aviso('Informe o número de convidados.'); $('[data-k="convidados"]').focus(); return false; }
  if (!E.mostrar.length) { aviso('Marque ao menos um pacote para mostrar na proposta.'); return false; }
  return true;
}
A.salvarOrc = async () => {
  if (!validarOrc()) return;
  const ops = [['set', 'orcamentos', structuredClone(E)]], p = acha('solicitacoes', E.pedidoId);
  if (p?.status === 'novo') ops.push(['set', 'solicitacoes', { ...p, status: 'negociando' }]);
  await gravar(ops, 'Orçamento salvo'); menu();
};
function resumo(q) {
  const t = termosDe(q);
  return [`*Bar da Quinta* | Orçamento para ${q.cliente || 'seu evento'}`, [q.tipo, dataBR(q.data), q.local, `${q.convidados} pessoas`].filter(Boolean).join(' · '), '',
    ...q.mostrar.flatMap(p => { const c = conta(q, p), g = pagamento(c.total, t); return [`*${p}*: ${brl(c.total)}`, `Entrada ${brl(g.entrada)} + Pix em até ${g.parcelas.length}x de ${brl(g.parcelas[0])}`, `À vista: ${brl(g.avista)}`, '']; }),
    `Cartão em até ${t.parcelasCartao}x, com a taxa repassada.`, `Quitação até ${t.diasQuitacao} dias antes do evento.`, `Proposta válida até ${dataBR(q.validade)}.`].join('\n');
}
A.copiarResumo = async () => {
  const t = resumo(E);
  try { await navigator.clipboard.writeText(t); aviso('Resumo copiado. É só colar no WhatsApp.'); }
  catch { janela('Resumo', h`<textarea rows="14" readonly>${t}</textarea>`); }
};

// fechar evento → calendário + recebimentos
const lanc = (l, ev, forma) => l.map(x => ({ id: novoId(), tipo: 'receita', desc: `${x.desc} · ${ev.cliente}`, valor: cent(x.valor), venc: x.venc, status: 'pendente', pagoEm: '', categoria: 'Evento', forma, eventoId: ev.id }));
A.fecharEvento = d => {
  if (!validarOrc()) return;
  if (!E.data) { aviso('Informe a data do evento antes de fechar.'); $('[data-k="data"]').focus(); return; }
  const c = conta(E, d.p), t = termosDe(E);
  const crono = f => cronograma({ total: c.total, forma: f.forma, entradaPct: t.entradaPct, avistaPct: t.avistaPct, parcelas: Math.min(+f.parcelas || 1, maxPix(E.data, t.diasQuitacao, f.inicio || hoje())), inicio: f.inicio || hoje(), dataEvento: E.data, diasQuitacao: t.diasQuitacao });
  janela(`Fechar ${d.p}`, h`<p>${E.cliente}, ${dataBR(E.data)}, ${E.convidados} pessoas. Total de <b>${brl(c.total)}</b>.</p><div class="f"><label>Pagamento<select name="forma"><option value="pix">Entrada + Pix parcelado</option><option value="avista">À vista (−${qt(t.avistaPct)}%)</option><option value="cartao">Cartão de crédito</option></select></label><label>Parcelas<input name="parcelas" type="number" min="1" max="${maxPix(E.data, t.diasQuitacao, hoje())}" value="${t.parcelasPix}"></label><label>Primeiro pagamento<input name="inicio" type="date" value="${hoje()}" required></label></div><div id="crono"></div>`, {
    ok: 'Fechar evento', fn: async f => {
      const ev = { id: novoId(), cliente: E.cliente.trim(), telefone: E.telefone, tipo: E.tipo, data: E.data, local: E.local, convidados: E.convidados, pacote: d.p, total: soma(crono(f)), extras: c.extras.map(e => e.nome), orcamentoId: E.id, obs: '', estoqueBaixado: false };
      E.status = 'fechado'; E.termos = { ...t, parcelasPix: Math.max(1, +f.parcelas || t.parcelasPix) };
      const ops = [['set', 'eventos', ev], ['set', 'orcamentos', { ...structuredClone(E), fechadoCom: d.p }], ...lanc(crono(f), ev, f.forma).map(x => ['set', 'financeiro', x])];
      const p = acha('solicitacoes', E.pedidoId); if (p) ops.push(['set', 'solicitacoes', { ...p, status: 'fechado' }]);
      try { await gravar(ops, 'Evento fechado. Já está no calendário e no financeiro.'); } catch (x) { E.status = 'aberto'; throw x; }
      F.evento = ev.id; F.mesCal = ev.data.slice(0, 7); setTimeout(() => ir('evento'));
    }
  });
  const f = $('form', dlg), ver = () => { const v = Object.fromEntries(new FormData(f)); f.parcelas.closest('label').hidden = v.forma !== 'pix'; por($('#crono'), lista(crono(v).map(x => h`<li><div>${x.desc}<small>${dataBR(x.venc)}</small></div><span>${brl(x.valor)}</span></li>`), '')); };
  f.oninput = ver; ver();
};

// ───────── proposta (impressão em PDF) ─────────
const VISUAL = { Standard: ['v', 'r-vermelho', 'r-mule'], Prata: ['r', 'pac-prata', 'r-rosa'], Ouro: ['y', 'pac-ouro', 'r-caju'], Premium: ['a', 'r-aperol', 'r-soda'] };
const CARTA = [['Piña Colada', 'd-pina', 'Abacaxi, leite de coco e rum'],
  ['Limonada Suíça', 'd-limonada', 'Limão, leite de coco e rum'],
  ['Pink Cocktail', 'd-pink', 'Morango, leite de coco e vodka'],
  ['Coconut', 'd-coconut', 'Coco, leite condensado e rum'],
  ['Mojito', 'd-mojito', 'Tradicional, cranberry ou maçã verde'],
  ['Blue Lagoon', 'd-blue', 'Curaçao blue, limão e vodka'],
  ['Sereia Azul', 'd-azul', 'Gin, curaçau blue, abacaxi e limão'],
  ['Xeque Mate', 'd-xeque', 'Chá mate, guaraná e rum'],
  ['Sunrise', 'd-sunrise', 'Morango, laranja e vodka'],
  ['Jambu Drink', 'd-jambu', 'Cachaça de jambu, limão e soda'],
  ['Paraíso Verde', 'd-verde', 'Vodka, kiwi, limão e soda'],
  ['Paixão Vermelha', 'd-rubro', 'Vodka, maracujá e morango']];
A.proposta = d => {
  const q = d.id ? acha('orcamentos', d.id) : E;
  if (!d.id && !validarOrc()) return;
  const t = termosDe(q), im = (n, c) => h`<img class="${c}" src="${n}.webp" alt="">`;
  const pg = (c, x) => h`<section class="pg o-${c}"><div class="pi"><div class="o-tp">Bar da Quinta<i></i><img src="logo.png" alt=""></div>${x}</div></section>`;
  const copos = !q.mostrar.includes('Standard') ? 'Copos e taças de vidro' : q.mostrar.length === 1 ? 'Copos descartáveis' : 'Copos e taças de vidro (descartáveis no Standard)';
  const lista2 = l => l.join(' • ');
  por($('#proposta'), h`<div class="pbar"><button class="bt" data-a="imprimir">Salvar em PDF</button><button class="bt v" data-a="sairProposta">Voltar</button></div>
  ${pg('y o-capa', h`<div class="o-e1">Proposta para</div><div class="o-nome" data-fit>${q.cliente}</div>${im('hero', 'o-hero')}<div class="o-info o-cx">${[['Data', dataBR(q.data) || 'A definir'], ['Convidados', `${q.convidados} pessoas`], ['Evento', q.tipo], ['Local', q.local || 'A definir']].map(([a, b]) => h`<div><span>${a}</span><p>${b}</p></div>`)}</div>`)}
  ${pg('y', h`<div class="o-pac o-ou">O que está incluso</div><div class="o-in"><div class="o-cx"><div class="o-3b">${[['bar-branco', '45% 75%', 'Clássico branco'], ['bar-azul', '20% 88%', 'Colonial azul'], ['bar-ripado', '40% 90%', 'Bar ripado']].map(([f, pos, n]) => h`<div><img src="${f}.jpg" alt="" style="object-position:${pos}"><p>${n}</p></div>`)}</div><p class="o-t">Mobiliário</p><p>Escolha o balcão que mais combina com o seu evento</p></div>${[
    ['n-bartender', '50% 22%', 'Equipe', ['Bartenders experientes', 'Barbacks', 'Quantidade de acordo com os convidados']],
    ['p-frutas', '50% 60%', 'Ingredientes', ['Frutas frescas', 'Bebidas do pacote escolhido', 'Insumos para todos os drinks']],
    ['bar-frutas', '50% 82%', 'Equipamentos', ['Material completo de bar', 'Decoração do balcão', copos]]
  ].map(([f, pos, a, l]) => h`<div class="o-cx"><img src="${f}.jpg" alt="" style="object-position:${pos}"><p class="o-t">${a}</p>${l.map(x => h`<p>${x}</p>`)}</div>`)}</div>`)}
  ${q.mostrar.map(p => {
    const D = DETALHES[p], [cor, i1, i2] = VISUAL[p], c = conta(q, p), g = pagamento(c.total, t), n = g.parcelas.length, ult = g.parcelas.at(-1);
    const linhas = [['Pacote', c.pacoteValor], ...c.extras.map(e => [e.nome, e.incluso ? null : e.valor]), ...(q.deslocamento > 0 ? [['Taxa de deslocamento', q.deslocamento]] : []), ...(q.desconto > 0 ? [['Desconto', -q.desconto]] : [])];
    const opc = q.extras.filter(e => !e.ativo && !(e.inclusoEm || []).includes(p) && e.valor > 0);
    const ln = (a, b) => h`<div class="o-ln"><span>${a}</span><span>${b}</span></div>`;
    return h`${pg(cor, h`<div class="o-pac" data-fit>${p}</div><div class="o-dk" data-cabe>${[...D.drinks, [`+${q.escolha || D.escolha} drinks à sua escolha`, 'Você escolhe na carta']].map(([a, b]) => h`<div><p class="o-t">${a}</p><p>${b}</p></div>`)}</div>${im(i1, 'o-copo')}<div class="o-e2">${q.horas || 5} horas de bar</div>
    <div class="o-pe o-cx" data-cabe><div><p class="o-t">Bebidas</p><p>${lista2(D.bebidas)}</p></div><div><p class="o-t">Incluso</p><p>${lista2(D.incluso)}${q.cortesia ? h`<br>Cortesia: ${q.cortesia}` : ''}</p></div></div>`)}
    ${pg(cor + ' o-orc', h`<div class="o-esq o-cx">${im(i2, 'o-c2')}<div class="o-e3">Pacote ${p}, ${q.convidados} pessoas</div><div class="o-val" data-fit>${brl(c.total)}</div><div class="o-lns" data-cabe>${linhas.length > 1 ? linhas.map(([a, b]) => ln(a, b === null ? 'Incluso' : b < 0 ? `−${brl(-b)}` : brl(b))) : ln('Por pessoa', brl(c.porPessoa))}${opc.length > 0 && h`<p class="o-t">Para adicionar</p>${opc.map(e => ln(e.nome, `+ ${brl(e.valor)}`))}`}</div><div class="o-vld">Válida até ${dataBR(q.validade)}</div></div>
    <div class="o-dir"><div class="o-tit">Como pagar</div><div class="o-pg"><div class="o-pix"><p>Entrada de ${qt(t.entradaPct)}% + Pix</p><p class="o-n" data-fit>${brl(g.entrada)} + ${n}x ${brl(g.parcelas[0])}</p><div class="o-bol"><i>Entrada</i>${n <= 12 ? g.parcelas.map((_, k) => h`<i>${k + 1}</i>`) : h`<i>${n} parcelas</i>`}</div>${g.parcelas[0] - ult > .02 ? h`<p>Última parcela de ${brl(ult)}</p>` : ''}</div>
    <div class="o-dois"><div><p>À vista, ${qt(t.avistaPct)}% de desconto</p><p class="o-n" data-fit>${brl(g.avista)}</p></div><div><p>Cartão, taxa repassada</p><p class="o-n" data-fit>Até ${t.parcelasCartao}x</p></div></div></div>
    <div class="o-q">Quitação até ${t.diasQuitacao} dias antes do evento${q.data ? `: ${dataBR(maisDias(q.data, -t.diasQuitacao))}` : ''}</div></div>`)}`;
  })}
  ${pg('k', h`<div class="o-gr"><div class="o-g0">Drinks à sua escolha</div>${CARTA.map(([a, b, x]) => h`<div>${im(b, '')}<p class="o-t">${a}</p><p>${x}</p></div>`)}<div class="o-mais"><p class="o-t">E muito mais</p><p>Temos muitas outras opções na nossa carta</p></div></div>`)}
  ${pg('y', h`<img class="o-foto" src="equipe-azul.jpg" alt=""><div class="o-fim">Vamos brindar juntos?</div><div class="o-ct">${[['WhatsApp', '(11) 95730-9916'], ['Instagram', '@_bardaquinta'], ['E-mail', 'bardaquintaa@gmail.com']].map(([a, b]) => h`<div><span>${a}</span><p>${b}</p></div>`)}</div>`)}`);
  $('#proposta').hidden = false; $('#app').hidden = true; scrollTo(0, 0);
  // nomes e valores compridos diminuem até caber na página
  const ajustar = () => {
    const menor = (el, ok) => {
      el.removeAttribute('style'); const o = el.offsetParent;
      // prende a caixa em % da página para só a letra encolher
      if (getComputedStyle(el).position === 'absolute') { const W = o.clientWidth / 100, H = o.clientHeight / 100, b = [el.offsetLeft / W, el.offsetTop / H, el.offsetWidth / W, el.offsetHeight / H]; ['left', 'top', 'width', 'height'].forEach((k, i) => { el.style[k] = b[i] + '%'; }); }
      const f = parseFloat(getComputedStyle(el).fontSize) / parseFloat(getComputedStyle(el.parentNode).fontSize); for (let k = f; k > f * .25 && !ok(); k -= f * .02) el.style.fontSize = k + 'em'; };
    for (const el of $$('[data-fit]', $('#proposta'))) menor(el, () => el.scrollWidth <= el.clientWidth + 1);
    for (const el of $$('[data-cabe]', $('#proposta'))) menor(el, () => el.scrollHeight <= el.clientHeight + 1);
  };
  ajustar(); document.fonts?.ready.then(ajustar);
  document.title = `Proposta ${q.cliente} - Bar da Quinta`;
};
A.imprimir = () => print();
A.sairProposta = () => { $('#proposta').hidden = true; $('#app').hidden = false; document.title = 'Painel · Bar da Quinta'; };

// ───────── calendário e eventos ─────────
const mesNome = m => deIso(m + '-01').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
const mudaMes = (m, n) => { const d = deIso(m + '-01'); d.setMonth(d.getMonth() + n); return iso(d).slice(0, 7); };
V.calendario = () => {
  const ini = deIso(F.mesCal + '-01'), dias = []; ini.setDate(1 - ini.getDay());
  do { for (let i = 0; i < 7; i++) { dias.push(iso(ini)); ini.setDate(ini.getDate() + 1); } } while (iso(ini).slice(0, 7) === F.mesCal);
  const doMes = ord(S.eventos.filter(e => e.data.startsWith(F.mesCal)), 'data');
  return h`${cab('Calendário', h`<button class="bt v" data-a="mesCal" data-n="-1" aria-label="Mês anterior">‹</button><b>${mesNome(F.mesCal)}</b><button class="bt v" data-a="mesCal" data-n="1" aria-label="Próximo mês">›</button><button class="bt" data-a="editEvento">Novo evento</button>`)}
  <div class="cal">${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map(d => h`<div class="ds">${d}</div>`)}${dias.map(d => h`<div class="d ${d.startsWith(F.mesCal) ? '' : 'o'} ${d === hoje() ? 'h' : ''}"><span>${+d.slice(8)}</span>${S.eventos.filter(e => e.data === d).map(e => h`<button data-a="verEvento" data-id="${e.id}" title="${e.cliente}">${e.cliente}</button>`)}${agendadas(d).map(p => h`<button class="dg" data-a="agendar" data-id="${p.id}" title="Degustação: ${p.nome}">${p.hora} ${p.nome}</button>`)}</div>`)}</div>
  ${agendadas(F.mesCal).length > 0 && h`<section class="bx" style="margin-top:16px"><h2>Degustações</h2>${lista(agendadas(F.mesCal).map(p => h`<li><div><button class="lk" data-a="agendar" data-id="${p.id}">${p.nome}</button><small>${dataBR(p.data)} às ${p.hora}${p.local && `, ${p.local}`}</small></div><span class="m">${p.convidados} pessoas</span></li>`), '')}</section>`}
  <section class="bx" style="margin-top:16px"><h2>Eventos do mês</h2>${lista(doMes.map(e => h`<li><div><button class="lk" data-a="verEvento" data-id="${e.id}">${e.cliente}</button><small>${dataBR(e.data)}, ${e.tipo}, ${e.local || 'local a definir'}</small></div><span class="m">${e.pacote}, ${e.convidados} pessoas</span></li>`), 'Nenhum evento')}</section>`;
};
A.mesCal = d => { F.mesCal = mudaMes(F.mesCal, +d.n); desenhar(); };
A.verEvento = d => { F.evento = d.id; ir('evento'); };
const finDe = id => S.financeiro.filter(f => f.eventoId === id);
V.evento = () => {
  const e = acha('eventos', F.evento); if (!e) return V.calendario();
  const fin = ord(finDe(e.id), 'venc'), rec = fin.filter(f => f.tipo === 'receita'), des = fin.filter(f => f.tipo === 'despesa'), cts = S.contratos.filter(c => c.eventoId === e.id), cps = S.compras.filter(c => c.eventoId === e.id);
  return h`${cab(e.cliente, h`<button class="bt v" data-a="ir" data-v="calendario">Voltar</button><button class="bt v" data-a="editEvento" data-id="${e.id}">Editar</button>`)}
  <div class="tot"><div><span>Contratado</span><b>${brl(e.total)}</b></div><div><span>Recebido</span><b>${brl(soma(rec.filter(f => f.status === 'pago')))}</b></div><div><span>Falta receber</span><b>${brl(soma(rec.filter(f => f.status !== 'pago')))}</b></div><div><span>Resultado previsto</span><b>${brl(soma(rec) - soma(des))}</b></div></div>
  <div class="g2"><section class="bx"><h2>Evento</h2><p>${dataBR(e.data)}, ${e.tipo}</p><p>${e.local || 'Local a definir'}</p><p>${e.pacote || 'Sem pacote'}, ${e.convidados} pessoas</p>${e.extras?.length > 0 && h`<p class="m">Adicionais: ${e.extras.join(', ')}</p>`}${e.obs && h`<p class="m">${e.obs}</p>`}<div class="ac" style="margin-top:14px">${zap(e.telefone) && h`<a class="bt v p" href="${zap(e.telefone)}" target="_blank" rel="noopener">WhatsApp</a>`}${e.estoqueBaixado ? h`<span class="ok">Consumo já baixado do estoque</span>` : h`<button class="bt v p" data-a="baixar" data-id="${e.id}">Baixar consumo do estoque</button>`}<button class="bt x p" data-a="delEvento" data-id="${e.id}">Excluir evento</button></div></section>
  <section class="bx"><h2>Pagamentos</h2>${lista(fin.map(linhaFin), 'Nenhum lançamento')}<button class="bt v p" data-a="editFin" data-ev="${e.id}">Novo lançamento</button></section>
  <section class="bx"><h2>Compras</h2>${lista(cps.map(c => h`<li><div>${c.nome}<small>${qt(c.qtd)} ${un(c.qtd, c.unidade)}</small></div><span class="${c.comprado ? 'ok' : 'al'}">${c.comprado ? 'Comprado' : 'Falta comprar'}</span></li>`), 'Lista vazia')}<button class="bt v p" data-a="irCompras" data-id="${e.id}">Abrir lista de compras</button></section>
  <section class="bx"><h2>Contrato</h2>${lista(cts.map(c => h`<li><div>${c.nome}<small>Incluído em ${dataBR(c.criadoEm.slice(0, 10))}</small></div>${c.partes > 0 && h`<button class="bt v p" data-a="abrirArq" data-id="${c.id}">Abrir</button>`}</li>`), 'Nenhum contrato')}<button class="bt v p" data-a="irContratos" data-id="${e.id}">Incluir contrato</button></section></div>`;
};
const linhaFin = f => h`<li><div>${f.desc}<small class="${f.status === 'pendente' && f.venc < hoje() ? 'er' : ''}">${f.status === 'pago' ? `${f.tipo === 'receita' ? 'Recebido' : 'Pago'} em ${dataBR(f.pagoEm)}` : `Vence em ${dataBR(f.venc)}`}</small></div><div class="ac"><span>${f.tipo === 'receita' ? '' : '−'}${brl(f.valor)}</span><button class="bt ${f.status === 'pago' ? 'v' : ''} p" data-a="pagar" data-id="${f.id}">${f.status === 'pago' ? 'Desfazer' : f.tipo === 'receita' ? 'Recebi' : 'Paguei'}</button></div></li>`;
A.editEvento = d => {
  const e = acha('eventos', d.id) || { tipo: 'Casamento', convidados: 80, data: '' };
  janela(d.id ? 'Editar evento' : 'Novo evento', h`<label>Cliente<input name="cliente" value="${e.cliente || ''}" required></label><div class="f"><label>WhatsApp<input name="telefone" type="tel" value="${e.telefone || ''}"></label><label>Tipo<select name="tipo">${opt([...new Set([...TIPOS, e.tipo])], e.tipo)}</select></label><label>Data<input name="data" type="date" value="${e.data}" required></label><label>Convidados<input name="convidados" type="number" min="1" value="${e.convidados}" required></label><label>Pacote<select name="pacote">${opt([['', 'Outro'], ...PACOTES], e.pacote)}</select></label><label>Valor contratado (R$)<input name="total" inputmode="decimal" value="${num2(e.total)}" required></label></div><label>Local<input name="local" value="${e.local || ''}"></label><label>Observações<textarea name="obs" rows="3">${e.obs || ''}</textarea></label>`, {
    fn: async f => { const n = { estoqueBaixado: false, extras: [], ...e, ...f, id: e.id || novoId(), convidados: +f.convidados, total: lerNumero(f.total) }; await gravar([['set', 'eventos', n]], 'Evento salvo'); F.evento = n.id; F.mesCal = n.data.slice(0, 7); setTimeout(() => ir('evento')); }
  });
};
A.delEvento = d => { const p = finDe(d.id).filter(f => f.status === 'pendente'); confirmar('Excluir evento?', `Também saem ${p.length} lançamentos pendentes e as compras não feitas. O que já foi pago continua no financeiro.`, 'Excluir', async () => { await gravar([['del', 'eventos', d.id], ...p.map(f => ['del', 'financeiro', f.id]), ...S.compras.filter(c => c.eventoId === d.id && !c.comprado).map(c => ['del', 'compras', c.id])], 'Evento excluído'); ir('calendario'); }); };
A.irCompras = d => { F.evCompras = d.id; ir('compras'); };
A.irContratos = d => { C = null; F.evContrato = d.id; ir('contratos'); };
A.baixar = d => {
  const e = acha('eventos', d.id), its = S.estoque.filter(i => i.qtd > 0 || i.porConvidado > 0);
  if (!its.length) return aviso('Cadastre itens no estoque primeiro.');
  janela('Baixar consumo', h`${ord(its, 'nome').map(i => h`<div class="ex" style="grid-template-columns:minmax(0,1fr) 110px"><label for="b${i.id}">${i.nome} <small>(tem ${qt(i.qtd)} ${un(i.qtd, i.unidade)})</small></label><input class="num" id="b${i.id}" name="${i.id}" inputmode="decimal" value="${qt(Math.min(i.qtd, (i.porConvidado || 0) * e.convidados))}"></div>`)}`, {
    ok: 'Dar baixa', fn: async f => {
      const ops = [['set', 'eventos', { ...e, estoqueBaixado: true }]];
      for (const i of its) { const q = lerNumero(f[i.id]); if (q <= 0) continue; if (q > i.qtd + 1e-9) throw new Error(`${i.nome}: só há ${qt(i.qtd)} ${un(i.qtd, i.unidade)} no estoque.`); ops.push(...mov(i, -q, `Evento ${e.cliente}`, e.id)); }
      await gravar(ops, 'Estoque atualizado'); desenhar();
    }
  });
};

// ───────── estoque ─────────
const mov = (i, q, motivo, eventoId = '', id = novoId()) => [['set', 'estoque', { ...i, qtd: Math.round((i.qtd + q) * 1000) / 1000 }], ['set', 'movimentos', { id, itemId: i.id, nome: i.nome, unidade: i.unidade, qtd: q, motivo, eventoId, em: new Date().toISOString() }]];
V.estoque = () => h`${cab('Estoque', h`<button class="bt" data-a="editItem">Novo item</button>`)}
<div class="tot"><div><span>Itens</span><b>${S.estoque.length}</b></div><div><span>Abaixo do mínimo</span><b>${baixos().length}</b></div><div><span>Valor em estoque</span><b>${brl(soma(S.estoque, i => i.qtd * i.custo))}</b></div></div>
<section class="bx">${S.estoque.length ? h`<div class="tb"><table class="rs"><thead><tr><th>Item</th><th class="num">Quantidade</th><th class="num">Mínimo</th><th class="num">Por convidado</th><th class="num">Custo</th><th></th></tr></thead><tbody>${ord(S.estoque, 'nome').map(i => h`<tr><td><button class="lk" data-a="editItem" data-id="${i.id}">${i.nome}</button> <small>${i.categoria}</small></td><td class="num ${i.minimo > 0 && i.qtd <= i.minimo ? 'al' : ''}" data-l="Tem">${qt(i.qtd)} ${un(i.qtd, i.unidade)}</td><td class="num" data-l="Mínimo">${qt(i.minimo)}</td><td class="num" data-l="Por convidado">${i.porConvidado ? String(i.porConvidado).replace('.', ',') : '–'}</td><td class="num" data-l="Custo">${brl(i.custo)}</td><td><div class="ac"><button class="bt v p" data-a="movItem" data-id="${i.id}" data-s="1">Entrada</button><button class="bt v p" data-a="movItem" data-id="${i.id}" data-s="-1">Saída</button></div></td></tr>`)}</tbody></table></div>` : h`<p class="vz">Nenhum item</p><button class="bt v" data-a="itensIniciais">Usar bebidas dos pacotes</button>`}</section>
<section class="bx" style="margin-top:16px"><h2>Últimas movimentações</h2>${lista([...S.movimentos].sort((a, b) => b.em.localeCompare(a.em)).slice(0, 20).map(m => h`<li><div>${m.nome}<small>${m.motivo}, ${new Date(m.em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</small></div><span class="${m.qtd > 0 ? 'ok' : ''}">${m.qtd > 0 ? '+' : '−'}${qt(Math.abs(m.qtd))} ${un(Math.abs(m.qtd), m.unidade)}</span></li>`), 'Nenhuma movimentação')}</section>`;
A.editItem = d => {
  const i = acha('estoque', d.id) || { categoria: 'Destilado', unidade: 'garrafa', qtd: 0, minimo: 0, custo: 0, porConvidado: 0 };
  janela(d.id ? 'Editar item' : 'Novo item', h`<label>Nome<input name="nome" value="${i.nome || ''}" required></label><div class="f"><label>Categoria<select name="categoria">${opt([...new Set(['Destilado', 'Mixer', 'Fruta', 'Insumo', 'Descartável', 'Utensílio', 'Outro', i.categoria])], i.categoria)}</select></label><label>Unidade<select name="unidade">${opt([...new Set(['garrafa', 'lata', 'litro', 'kg', 'unidade', 'pacote', 'caixa', i.unidade])], i.unidade)}</select></label>${!d.id && h`<label>Quantidade atual<input name="qtd" inputmode="decimal" value="0"></label>`}<label>Mínimo<input name="minimo" inputmode="decimal" value="${qt(i.minimo)}"></label><label>Custo unitário (R$)<input name="custo" inputmode="decimal" value="${num2(i.custo)}"></label><label>Consumo por convidado<input name="porConvidado" inputmode="decimal" value="${String(i.porConvidado || 0).replace('.', ',')}"></label></div>${d.id && h`<button type="button" class="bt x" data-a="delItem" data-id="${i.id}">Excluir item</button>`}`, {
    fn: async f => { const n = { ...i, id: i.id || novoId(), nome: f.nome.trim(), categoria: f.categoria, unidade: f.unidade, minimo: lerNumero(f.minimo), custo: lerNumero(f.custo), porConvidado: lerNumero(f.porConvidado), qtd: d.id ? i.qtd : lerNumero(f.qtd) }; await gravar([['set', 'estoque', n]], 'Item salvo'); desenhar(); }
  });
};
A.delItem = d => confirmar('Excluir item?', 'O item sai do estoque. O histórico de movimentações continua.', 'Excluir', async () => { await gravar([['del', 'estoque', d.id]], 'Item excluído'); desenhar(); });
A.movItem = d => { const i = acha('estoque', d.id), s = +d.s; janela(s > 0 ? 'Entrada' : 'Saída', h`<p>${i.nome}: ${qt(i.qtd)} ${un(i.qtd, i.unidade)} agora.</p><div class="f"><label>Quantidade<input name="q" inputmode="decimal" required></label><label>Motivo<input name="m" value="${s > 0 ? 'Reposição' : 'Ajuste'}"></label></div>`, { fn: async f => { const q = lerNumero(f.q); if (!(q > 0)) throw new Error('Informe uma quantidade maior que zero.'); if (s < 0 && q > i.qtd + 1e-9) throw new Error(`Só há ${qt(i.qtd)} ${un(i.qtd, i.unidade)} no estoque.`); await gravar(mov(i, s * q, f.m || 'Ajuste'), 'Estoque atualizado'); desenhar(); } }); };
A.itensIniciais = async () => { const n = [...new Set(PACOTES.flatMap(p => DETALHES[p].bebidas))]; await gravar(n.map(x => ['set', 'estoque', { id: novoId(), nome: x, categoria: /Energ/.test(x) ? 'Mixer' : 'Destilado', unidade: /Energ/.test(x) ? 'lata' : 'garrafa', qtd: 0, minimo: 0, custo: 0, porConvidado: 0 }]), 'Itens criados. Agora informe quantidade, custo e consumo.'); desenhar(); };

// ───────── compras ─────────
V.compras = () => {
  const evs = futuros().concat(ord(S.eventos.filter(e => e.data < hoje()), 'data').reverse());
  if (!evs.length) return h`${cab('Compras')}<section class="bx"><p class="vz">Nenhum evento</p></section>`;
  const e = acha('eventos', F.evCompras) || evs[0]; F.evCompras = e.id;
  const l = S.compras.filter(c => c.eventoId === e.id), sug = sugestaoCompras(S.estoque, S.eventos, e).filter(s => s.falta > 0 && !l.some(c => c.itemId === s.item.id));
  return h`${cab('Compras', h`<button class="bt" data-a="editCompra">Adicionar compra</button>`)}
  <label style="max-width:460px;margin-bottom:16px">Evento<select data-m="evCompras">${opt(evs.map(x => [x.id, `${dataBR(x.data)} · ${x.cliente} (${x.convidados} pessoas)`]), e.id)}</select></label>
  <div class="tot"><div><span>Gasto</span><b>${brl(soma(l.filter(c => c.comprado), c => c.qtd * c.custo))}</b></div><div><span>Falta comprar</span><b>${brl(soma(l.filter(c => !c.comprado), c => c.qtd * c.custo))}</b></div></div>
  ${sug.length > 0 && h`<section class="bx" style="margin-bottom:16px"><h2>Sugestão pelo estoque</h2>${lista(sug.map(s => h`<li><div>${s.item.nome}<small>Precisa de ${qt(s.precisa)}, livre no estoque ${qt(s.livre)}</small></div><span>Comprar ${qt(s.falta)} ${un(s.falta, s.item.unidade)}</span></li>`), '')}<button class="bt v p" data-a="aceitarSug">Colocar tudo na lista</button></section>`}
  <section class="bx"><h2>Lista</h2>${lista(l.map(c => h`<li><div>${c.nome}<small>${qt(c.qtd)} ${un(c.qtd, c.unidade)} a ${brl(c.custo)}${c.fornecedor && `, ${c.fornecedor}`}</small></div><div class="ac"><span>${brl(c.qtd * c.custo)}</span>${c.comprado ? h`<span class="ok">Comprado</span><button class="bt v p" data-a="desfazerCompra" data-id="${c.id}">Desfazer</button>` : h`<button class="bt p" data-a="comprar" data-id="${c.id}">Comprei</button><button class="bt v p" data-a="editCompra" data-id="${c.id}">Editar</button><button class="bt x p" data-a="delCompra" data-id="${c.id}">Excluir</button>`}</div></li>`), 'Lista vazia')}</section>`;
};
A.evCompras = (d, el) => { F.evCompras = el.value; desenhar(); };
A.aceitarSug = async () => { const e = acha('eventos', F.evCompras); const n = sugestaoCompras(S.estoque, S.eventos, e).filter(s => s.falta > 0 && !S.compras.some(c => c.eventoId === e.id && c.itemId === s.item.id)); await gravar(n.map(s => ['set', 'compras', { id: novoId(), eventoId: e.id, itemId: s.item.id, nome: s.item.nome, unidade: s.item.unidade, qtd: s.falta, custo: s.item.custo, fornecedor: '', comprado: false }]), 'Lista atualizada'); desenhar(); };
A.editCompra = d => {
  const c = acha('compras', d.id) || { qtd: 1, custo: 0 };
  janela(d.id ? 'Editar compra' : 'Adicionar compra', h`<label>Item do estoque<select name="itemId">${opt([['', 'Fora do estoque'], ...ord(S.estoque, 'nome').map(i => [i.id, i.nome])], c.itemId)}</select></label><label>Nome<input name="nome" value="${c.nome || ''}" required></label><div class="f"><label>Quantidade<input name="qtd" inputmode="decimal" value="${qt(c.qtd)}" required></label><label>Unidade<input name="unidade" value="${c.unidade || 'unidade'}"></label><label>Custo unitário (R$)<input name="custo" inputmode="decimal" value="${num2(c.custo)}"></label><label>Fornecedor<input name="fornecedor" value="${c.fornecedor || ''}"></label></div>`, {
    fn: async f => { const n = { ...c, ...f, id: c.id || novoId(), eventoId: c.eventoId || F.evCompras, qtd: lerNumero(f.qtd), custo: lerNumero(f.custo), comprado: false }; if (!(n.qtd > 0)) throw new Error('Informe uma quantidade maior que zero.'); await gravar([['set', 'compras', n]], 'Compra salva'); desenhar(); }
  });
  const f = $('form', dlg); f.itemId.onchange = () => { const i = acha('estoque', f.itemId.value); if (i) { f.nome.value = i.nome; f.unidade.value = i.unidade; f.custo.value = num2(i.custo); } };
};
A.delCompra = async d => { await gravar([['del', 'compras', d.id]], 'Compra removida da lista'); desenhar(); };
A.comprar = d => {
  const c = acha('compras', d.id), i = acha('estoque', c.itemId);
  janela('Registrar compra', h`<p>${c.nome}</p><div class="f"><label>Quantidade comprada<input name="qtd" inputmode="decimal" value="${qt(c.qtd)}" required></label><label>Custo unitário (R$)<input name="custo" inputmode="decimal" value="${num2(c.custo)}" required></label><label>Pagamento<select name="st"><option value="pago">Já paguei</option><option value="pendente">Vou pagar depois</option></select></label><label>Data do pagamento<input name="venc" type="date" value="${hoje()}" required></label></div>`, {
    ok: 'Registrar', fn: async f => {
      const n = { ...c, qtd: lerNumero(f.qtd), custo: lerNumero(f.custo), comprado: true, finId: novoId(), movId: i ? novoId() : '' }; if (!(n.qtd > 0)) throw new Error('Informe uma quantidade maior que zero.');
      const ops = [['set', 'compras', n], ['set', 'financeiro', { id: n.finId, tipo: 'despesa', desc: `${n.nome} (${qt(n.qtd)} ${un(n.qtd, n.unidade)})`, valor: cent(n.qtd * n.custo), venc: f.venc, status: f.st, pagoEm: f.st === 'pago' ? f.venc : '', categoria: 'Compras', forma: '', eventoId: n.eventoId }]];
      if (i) ops.push(...mov({ ...i, custo: n.custo || i.custo }, n.qtd, `Compra para ${nomeEv(n.eventoId)}`, n.eventoId, n.movId));
      await gravar(ops, 'Compra registrada'); desenhar();
    }
  });
};
A.desfazerCompra = d => confirmar('Desfazer compra?', 'A despesa sai do financeiro e a quantidade sai do estoque.', 'Desfazer', async () => {
  const c = acha('compras', d.id), i = c.movId && acha('estoque', c.itemId), ops = [['set', 'compras', { ...c, comprado: false, finId: '', movId: '' }]];
  if (acha('financeiro', c.finId)) ops.push(['del', 'financeiro', c.finId]);
  if (i) { if (i.qtd < c.qtd) throw new Error('Parte já saiu do estoque. Ajuste o estoque antes de desfazer.'); ops.push(['set', 'estoque', { ...i, qtd: Math.round((i.qtd - c.qtd) * 1000) / 1000 }], ['del', 'movimentos', c.movId]); }
  await gravar(ops, 'Compra desfeita'); desenhar();
});

// ───────── financeiro ─────────
const diaFin = f => f.status === 'pago' ? f.pagoEm : f.venc;
const filtraFin = () => ord(F.filtro === 'todos' ? S.financeiro : F.filtro === 'vencidos' ? vencidos() : S.financeiro.filter(f => diaFin(f).startsWith(F.mesFin)), 'venc');
V.financeiro = () => {
  const l = filtraFin(), g = (t, s) => soma(l.filter(f => f.tipo === t && f.status === s));
  const caixa = S.financeiro.filter(f => f.status === 'pago').reduce((s, f) => s + (f.tipo === 'receita' ? f.valor : -f.valor), 0);
  const ms = Array.from({ length: 6 }, (_, i) => mudaMes(hoje().slice(0, 7), i - 2)).map(m => { const x = S.financeiro.filter(f => diaFin(f).startsWith(m)); return { m, r: soma(x.filter(f => f.tipo === 'receita')), d: soma(x.filter(f => f.tipo === 'despesa')) }; });
  const mx = Math.max(1, ...ms.flatMap(x => [x.r, x.d])), curto = v => v >= 1000 ? (v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' mil' : qt(Math.round(v));
  const pe = S.eventos.map(e => { const f = finDe(e.id), r = soma(f.filter(x => x.tipo === 'receita')), d = soma(f.filter(x => x.tipo === 'despesa')); return { e, r, d }; }).filter(x => x.r || x.d).sort((a, b) => b.e.data.localeCompare(a.e.data));
  return h`${cab('Financeiro', h`<button class="bt v" data-a="csv">Exportar planilha</button><button class="bt" data-a="editFin">Novo lançamento</button>`)}
  <div class="ac" style="margin-bottom:16px"><select data-m="filtroFin" aria-label="Mostrar" style="width:auto;margin:0">${opt([['mes', 'Por mês'], ['vencidos', `Vencidos (${vencidos().length})`], ['todos', 'Todos']], F.filtro)}</select>${F.filtro === 'mes' && h`<button class="bt v p" data-a="mesFin" data-n="-1" aria-label="Mês anterior">‹</button><b>${mesNome(F.mesFin)}</b><button class="bt v p" data-a="mesFin" data-n="1" aria-label="Próximo mês">›</button>`}</div>
  <div class="tot"><div><span>Recebido</span><b>${brl(g('receita', 'pago'))}</b></div><div><span>A receber</span><b>${brl(g('receita', 'pendente'))}</b></div><div><span>Pago</span><b>${brl(g('despesa', 'pago'))}</b></div><div><span>A pagar</span><b>${brl(g('despesa', 'pendente'))}</b></div><div><span>Saldo</span><b>${caixa < 0 ? '−' : ''}${brl(Math.abs(caixa))}</b></div></div>
  <section class="bx" style="margin-bottom:16px"><h2>Lançamentos</h2>${l.length ? h`<div class="tb"><table class="rs"><thead><tr><th>Descrição</th><th>Vencimento</th><th>Situação</th><th class="num">Valor</th><th></th></tr></thead><tbody>${l.map(f => h`<tr><td><button class="lk" data-a="editFin" data-id="${f.id}">${f.desc}</button> <small>${f.categoria}</small></td><td data-l="Vence">${dataBR(f.venc)}</td><td class="${f.status === 'pago' ? 'ok' : f.venc < hoje() ? 'er' : ''}">${f.status === 'pago' ? `${f.tipo === 'receita' ? 'Recebido' : 'Pago'} em ${dataBR(f.pagoEm)}` : f.venc < hoje() ? 'Vencido' : 'Pendente'}</td><td class="num">${f.tipo === 'receita' ? '' : '−'}${brl(f.valor)}</td><td><button class="bt ${f.status === 'pago' ? 'v' : ''} p" data-a="pagar" data-id="${f.id}">${f.status === 'pago' ? 'Desfazer' : f.tipo === 'receita' ? 'Recebi' : 'Paguei'}</button></td></tr>`)}</tbody></table></div>` : h`<p class="vz">Nenhum lançamento</p>`}</section>
  <div class="g2"><section class="bx"><h2>Previsto por mês</h2><div class="gr">${ms.map(x => h`<div><div class="b" title="Entradas ${brl(x.r)}, saídas ${brl(x.d)}"><i style="height:${x.r / mx * 100}%"></i><i class="s" style="height:${x.d / mx * 100}%"></i></div><span>${deIso(x.m + '-01').toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')}<br>${curto(x.r)}<br>${curto(x.d)}</span></div>`)}</div><div class="lg"><span><i></i>Entradas</span><span><i class="s"></i>Saídas</span></div></section>
  <section class="bx"><h2>Resultado por evento</h2>${lista(pe.slice(0, 10).map(({ e, r, d }) => h`<li><div><button class="lk" data-a="verEvento" data-id="${e.id}">${e.cliente}</button><small>Receita ${brl(r)}, gastos ${brl(d)}</small></div><span class="${r - d < 0 ? 'er' : ''}">${r - d < 0 ? '−' : ''}${brl(Math.abs(r - d))}</span></li>`), 'Nenhum lançamento')}</section></div>`;
};
A.filtroFin = (d, el) => { F.filtro = el.value; desenhar(); };
A.mesFin = d => { F.mesFin = mudaMes(F.mesFin, +d.n); desenhar(); };
A.pagar = async d => {
  const f = acha('financeiro', d.id);
  if (f.status === 'pago') { await gravar([['set', 'financeiro', { ...f, status: 'pendente', pagoEm: '' }]], 'Voltou para pendente'); return desenhar(); }
  janela(f.tipo === 'receita' ? 'Registrar recebimento' : 'Registrar pagamento', h`<p>${f.desc}</p><div class="f"><label>Valor (R$)<input name="valor" inputmode="decimal" value="${num2(f.valor)}" required></label><label>Data<input name="em" type="date" value="${hoje()}" required></label></div>`, {
    ok: 'Registrar', fn: async x => {
      const v = cent(lerNumero(x.valor)); if (!(v > 0)) throw new Error('Informe um valor maior que zero.');
      const ops = [['set', 'financeiro', { ...f, valor: v, status: 'pago', pagoEm: x.em }]];
      if (v < f.valor) ops.push(['set', 'financeiro', { ...f, id: novoId(), valor: cent(f.valor - v), desc: f.desc.replace(/ \(restante\)$/, '') + ' (restante)' }]);
      await gravar(ops, 'Registrado'); desenhar();
    }
  });
};
A.editFin = d => {
  const f = acha('financeiro', d.id) || { tipo: 'despesa', venc: hoje(), status: 'pendente', eventoId: d.ev || '', categoria: 'Outros', pagoEm: '' };
  janela(d.id ? 'Editar lançamento' : 'Novo lançamento', h`<div class="f"><label>Tipo<select name="tipo">${opt([['despesa', 'Despesa'], ['receita', 'Receita']], f.tipo)}</select></label><label>Categoria<select name="categoria">${opt([...new Set(['Evento', 'Compras', 'Equipe', 'Transporte', 'Equipamento', 'Marketing', 'Impostos', 'Outros', f.categoria])], f.categoria)}</select></label></div><label>Descrição<input name="desc" value="${f.desc || ''}" required></label><div class="f"><label>Valor (R$)<input name="valor" inputmode="decimal" value="${num2(f.valor)}" required></label><label>Vencimento<input name="venc" type="date" value="${f.venc}" required></label><label>Situação<select name="status">${opt([['pendente', 'Pendente'], ['pago', 'Pago']], f.status)}</select></label><label>Pago em<input name="pagoEm" type="date" value="${f.pagoEm || ''}"></label></div><label>Evento<select name="eventoId">${opt([['', 'Nenhum'], ...ord(S.eventos, 'data').map(e => [e.id, `${dataBR(e.data)} · ${e.cliente}`])], f.eventoId)}</select></label>${d.id && h`<button type="button" class="bt x" data-a="delFin" data-id="${f.id}">Excluir lançamento</button>`}`, {
    fn: async x => { const v = cent(lerNumero(x.valor)); if (!(v > 0)) throw new Error('Informe um valor maior que zero.'); await gravar([['set', 'financeiro', { forma: '', ...f, ...x, id: f.id || novoId(), valor: v, pagoEm: x.status === 'pago' ? x.pagoEm || hoje() : '' }]], 'Lançamento salvo'); desenhar(); }
  });
};
A.delFin = d => confirmar('Excluir lançamento?', 'Ele sai dos totais do financeiro.', 'Excluir', async () => { await gravar([['del', 'financeiro', d.id]], 'Lançamento excluído'); desenhar(); });
function baixarTexto(nome, t, tipo) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t], { type: tipo })); a.download = nome; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 9000); }
A.csv = () => { const c = v => { const s = String(v ?? ''); return `"${(/^[=+\-@]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; }; baixarTexto('financeiro-bar-da-quinta.csv', '\ufeff' + [['Tipo', 'Descrição', 'Categoria', 'Evento', 'Vencimento', 'Situação', 'Pago em', 'Valor'], ...filtraFin().map(f => [f.tipo, f.desc, f.categoria, nomeEv(f.eventoId), dataBR(f.venc), f.status, dataBR(f.pagoEm), num2(f.valor)])].map(l => l.map(c).join(';')).join('\r\n'), 'text/csv'); };

// ───────── contratos ─────────
async function textoPdf(buf) {
  const p = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.530/legacy/build/pdf.min.mjs');
  p.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.530/legacy/build/pdf.worker.min.mjs';
  const d = await p.getDocument({ data: buf, isEvalSupported: false }).promise; let t = '';
  for (let i = 1; i <= d.numPages; i++) t += (await (await d.getPage(i)).getTextContent()).items.map(x => x.str + (x.hasEOL ? '\n' : '')).join('') + '\n';
  return t;
}
V.contratos = () => C ? revisao() : h`${cab('Contratos')}<section class="bx" style="margin-bottom:16px"><h2>Incluir contrato</h2><input type="file" id="arq" accept=".pdf,.docx,.txt" data-m="lerArq" aria-label="Arquivo do contrato"><p class="erro" id="earq" role="alert"></p></section>
<section class="bx"><h2>Contratos guardados</h2>${lista([...S.contratos].sort((a, b) => b.criadoEm.localeCompare(a.criadoEm)).map(c => h`<li><div>${c.cliente}<small>${c.nome}, ${brl(c.total)}, evento em ${dataBR(c.data)}</small></div><div class="ac">${acha('eventos', c.eventoId) && h`<button class="bt v p" data-a="verEvento" data-id="${c.eventoId}">Ver evento</button>`}${c.partes > 0 && h`<button class="bt v p" data-a="abrirArq" data-id="${c.id}">Abrir</button>`}<button class="bt x p" data-a="delContrato" data-id="${c.id}">Excluir</button></div></li>`), 'Nenhum contrato')}</section>`;
A.lerArq = async (d, el) => {
  const a = el.files[0]; if (!a) return; const er = $('#earq'); er.textContent = '';
  if (a.size > 8e6) { er.textContent = 'O arquivo passa de 8 MB. Reduza o PDF e tente de novo.'; return; }
  aviso('Lendo contrato…');
  try {
    const buf = await a.arrayBuffer(), ext = a.name.split('.').pop().toLowerCase();
    const url = await new Promise((r, j) => { const f = new FileReader(); f.onload = () => r(f.result); f.onerror = j; f.readAsDataURL(a); });
    const texto = ext === 'pdf' ? await textoPdf(buf.slice(0)) : ext === 'docx' ? await textoDocx(buf) : new TextDecoder().decode(buf);
    $('#aviso').classList.remove('on'); abrirRevisao(lerContrato(texto), texto, a.name, url);
  } catch (x) { console.error(x); er.textContent = 'Não consegui ler este arquivo. Confira se é um PDF, .docx ou .txt sem senha.'; }
};
function abrirRevisao(r, texto, nome, url) {
  const ev = acha('eventos', F.evContrato) || S.eventos.find(e => r.data && e.data === r.data && r.cliente && e.cliente.toLowerCase().split(' ')[0] === r.cliente.toLowerCase().split(' ')[0]);
  C = { ...r, texto, nome, url, eventoId: ev?.id || '', linhas: r.vencimentos };
  if (ev) for (const k of ['cliente', 'data', 'local', 'convidados', 'pacote', 'tipo', 'total']) C[k] ||= ev[k];
  if (!C.linhas.length && C.total) C.linhas = gerarLinhas(C);
  C.lancar = !ev || !finDe(ev.id).length; F.evContrato = ''; ir('contratos');
}
const gerarLinhas = c => { const pct = c.total ? (c.entrada || 0) / c.total * 100 : 0; return cronograma({ total: c.total, forma: 'pix', entradaPct: pct, avistaPct: 0, parcelas: c.parcelas || 1, inicio: hoje(), dataEvento: c.data, diasQuitacao: cfg.diasQuitacao }); };
function revisao() {
  const vazio = C.texto.trim().length < 40;
  return h`${cab('Conferir contrato', h`<button class="bt v" data-a="cancContrato">Cancelar</button><button class="bt" data-a="salvarContrato">Salvar contrato</button>`)}
  ${vazio ? h`<p class="nt">Arquivo sem texto. Preencha os campos.</p>` : ''}
  <form id="fc" class="g2"><section class="bx pilha"><h2>Dados do evento</h2><label>Ligar a<select name="eventoId">${opt([['', 'Criar evento novo'], ...ord(S.eventos, 'data').map(e => [e.id, `${dataBR(e.data)} · ${e.cliente}`])], C.eventoId)}</select></label><label>Cliente<input name="cliente" value="${C.cliente}" required></label><div class="f"><label>Tipo<select name="tipo">${opt([...new Set([...TIPOS, C.tipo || 'Outro'])], C.tipo || 'Outro')}</select></label><label>Data<input name="data" type="date" value="${C.data}" required></label><label>Convidados<input name="convidados" type="number" min="1" value="${C.convidados}" required></label><label>Pacote<select name="pacote">${opt([['', 'Outro'], ...PACOTES], C.pacote)}</select></label></div><label>Local<input name="local" value="${C.local}"></label></section>
  <section class="bx pilha"><h2>Pagamento</h2><div class="f"><label>Valor total (R$)<input name="total" inputmode="decimal" value="${num2(C.total || '')}" required></label><label>Entrada (R$)<input name="entrada" inputmode="decimal" value="${num2(C.entrada)}"></label><label>Parcelas<input name="parcelas" type="number" min="1" max="24" value="${C.parcelas || 1}"></label></div><button type="button" class="bt v p" data-a="recalc">Gerar parcelas</button>
  <div><h3 style="margin-bottom:8px">Recebimentos</h3>${C.linhas.map((l, i) => h`<div class="vr"><input aria-label="Descrição" data-l="${i}.desc" value="${l.desc}"><input class="num" aria-label="Valor" inputmode="decimal" data-l="${i}.valor" value="${num2(l.valor)}"><input type="date" aria-label="Vencimento" data-l="${i}.venc" value="${l.venc}"><button type="button" class="bt x p" data-a="delLinha" data-i="${i}" aria-label="Remover recebimento">×</button></div>`)}<button type="button" class="bt v p" data-a="addLinha">Adicionar recebimento</button><p id="dif" style="margin-top:10px"></p></div>
  <label class="ck"><input type="checkbox" name="lancar" ${raw(C.lancar ? 'checked' : '')}>Lançar no financeiro</label><p class="m" id="jatem"></p></section></form>
  ${!vazio && h`<details class="bx" style="margin-top:16px"><summary style="cursor:pointer">Texto lido do arquivo</summary><p style="white-space:pre-wrap;margin-top:12px;font-size:.88rem">${C.texto.slice(0, 20000)}</p></details>`}`;
}
function conferirSoma() {
  const f = $('#fc'); if (!f) return; const t = lerNumero(f.total.value), s = soma(C.linhas), d = cent(t - s), p = $('#dif');
  p.textContent = Math.abs(d) < .005 ? 'A soma bate com o valor total.' : `Soma dos recebimentos: ${brl(s)}. ${d > 0 ? 'Faltam' : 'Sobram'} ${brl(Math.abs(d))} em relação ao total.`; p.className = Math.abs(d) < .005 ? 'ok' : 'al';
  const fin = finDe(f.eventoId.value).filter(x => x.tipo === 'receita'), pg = fin.filter(x => x.status === 'pago');
  $('#jatem').textContent = f.eventoId.value && fin.length ? `Substitui os recebimentos pendentes do evento.${pg.length ? ` Já recebido: ${brl(soma(pg))}.` : ''}` : '';
}
const guardarForm = () => { const f = $('#fc'), x = Object.fromEntries(new FormData(f)); Object.assign(C, x, { total: lerNumero(x.total), entrada: lerNumero(x.entrada), parcelas: +x.parcelas || 1, convidados: +x.convidados || '', lancar: f.lancar.checked }); };
document.addEventListener('input', e => { if (!e.target.closest('#fc')) return; const l = e.target.dataset.l; if (l) { const [i, k] = l.split('.'); C.linhas[i][k] = k === 'valor' ? lerNumero(e.target.value) : e.target.value; } conferirSoma(); });
const redesenhaRev = () => { desenhar(); conferirSoma(); };
A.recalc = () => { guardarForm(); C.linhas = gerarLinhas(C); redesenhaRev(); };
A.delLinha = d => { guardarForm(); C.linhas.splice(+d.i, 1); redesenhaRev(); };
A.addLinha = () => { guardarForm(); C.linhas.push({ desc: `Parcela ${C.linhas.length}`, valor: 0, venc: hoje() }); redesenhaRev(); };
A.cancContrato = () => { C = null; desenhar(); };
A.salvarContrato = async (d, el) => {
  const f = $('#fc'); if (!f.reportValidity()) return; guardarForm();
  if (!(C.total > 0)) return aviso('Informe o valor total.');
  if (C.lancar && C.linhas.some(l => !(l.valor > 0) || !l.venc)) return aviso('Todo recebimento precisa de valor e data.');
  el.disabled = true;
  try {
    const id = novoId(), ant = acha('eventos', C.eventoId), ev = { telefone: '', extras: [], obs: '', estoqueBaixado: false, ...ant, id: ant?.id || novoId(), cliente: C.cliente.trim(), tipo: C.tipo, data: C.data, local: C.local, convidados: C.convidados, pacote: C.pacote, total: C.total };
    let partes = 0, falha = false;
    try { partes = await salvarArquivo(id, C.url); } catch (x) { if (!demo) throw x; falha = true; }
    const ops = [['set', 'eventos', ev], ['set', 'contratos', { id, nome: C.nome, cliente: ev.cliente, data: ev.data, total: ev.total, eventoId: ev.id, partes, criadoEm: new Date().toISOString() }]];
    if (C.lancar) { if (ant) finDe(ant.id).filter(x => x.tipo === 'receita' && x.status === 'pendente').forEach(x => ops.push(['del', 'financeiro', x.id])); lanc(C.linhas, ev, 'contrato').forEach(x => ops.push(['set', 'financeiro', x])); }
    await gravar(ops, falha ? 'Contrato salvo sem o arquivo: não coube no modo demonstração.' : 'Contrato salvo e lançado.');
    C = null; F.evento = ev.id; F.mesCal = ev.data.slice(0, 7); ir('evento');
  } finally { el.disabled = false; }
};
A.abrirArq = async d => {
  const c = acha('contratos', d.id); aviso('Buscando arquivo…');
  const s = await lerArquivo(c.id, c.partes), [cab, b64] = s.split(','), u = Uint8Array.from(atob(b64), x => x.charCodeAt(0)), url = URL.createObjectURL(new Blob([u], { type: /\.pdf$/i.test(c.nome) ? 'application/pdf' : 'application/octet-stream' }));
  janela('Contrato', h`<p>${c.nome}</p><div class="ac" style="justify-content:flex-start"><a class="bt" href="${url}" target="_blank" ${raw(/\.pdf$/i.test(c.nome) ? '' : `download="${esc(c.nome)}"`)}>Abrir arquivo</a></div>`);
};
A.delContrato = d => { const c = acha('contratos', d.id); confirmar('Excluir contrato?', 'O arquivo é apagado. O evento e os lançamentos continuam.', 'Excluir', async () => { await gravar([['del', 'contratos', c.id], ...Array.from({ length: c.partes || 0 }, (_, i) => ['del', 'arquivos', `${c.id}_${i}`])], 'Contrato excluído'); desenhar(); }); };

// ───────── ajustes ─────────
V.ajustes = () => h`${cab('Ajustes', h`<button class="bt" data-a="salvarAjustes">Salvar ajustes</button>`)}<form id="fa" class="g2">
<section class="bx pilha"><h2>Preço dos pacotes</h2><label>Convidados de referência<input name="convidadosRef" type="number" min="1" value="${cfg.convidadosRef}" required></label><div class="f">${PACOTES.map(p => h`<label>${p} (R$)<input name="base.${p}" inputmode="decimal" value="${num2(cfg.base[p])}" required></label>`)}</div>
<div class="f"><label>A cada (convidados)<input name="passo" type="number" min="1" value="${cfg.passo}" required></label><label>Variação por pessoa (R$)<input name="variacao" inputmode="decimal" value="${num2(cfg.variacao)}" required></label></div><label>Cálculo<select name="modo">${opt([['faixa', 'Por faixa'], ['proporcional', 'Gradual']], cfg.modo)}</select></label><label class="ck"><input type="checkbox" name="travarTotal" ${raw(cfg.travarTotal ? 'checked' : '')}>Travar queda do total</label><div id="tabela" class="tb"></div></section>
<div class="pilha"><section class="bx"><h2>Serviços adicionais</h2>${cfg.adicionais.map((a, i) => h`<div style="border-top:1px solid var(--l);padding:12px 0" data-ad="${i}"><div class="vr" style="grid-template-columns:minmax(0,1fr) 110px 40px;border:0;padding:0"><input aria-label="Nome" data-ad-n value="${a.nome}"><input class="num" aria-label="Valor" inputmode="decimal" data-ad-v value="${num2(a.valor)}"><button type="button" class="bt x p" data-a="delAdic" data-i="${i}" aria-label="Remover ${a.nome}">×</button></div><div class="ac"><small>Já incluso no:</small>${PACOTES.map(p => h`<label class="ck" style="min-height:32px"><input type="checkbox" data-ad-p="${p}" ${raw(a.inclusoEm?.includes(p) ? 'checked' : '')}>${p}</label>`)}</div></div>`)}<button type="button" class="bt v p" data-a="addAdic">Adicionar serviço</button></section>
<section class="bx"><h2>Condições padrão</h2><div class="f"><label>Entrada (%)<input name="entradaPct" inputmode="decimal" value="${qt(cfg.entradaPct)}"></label><label>Desconto à vista (%)<input name="avistaPct" inputmode="decimal" value="${qt(cfg.avistaPct)}"></label><label>Parcelas no Pix (sem data)<input name="parcelasPix" type="number" min="1" value="${cfg.parcelasPix}"></label><label>Parcelas no cartão<input name="parcelasCartao" type="number" min="1" value="${cfg.parcelasCartao}"></label><label>Quitação (dias antes)<input name="diasQuitacao" type="number" min="0" value="${cfg.diasQuitacao}"></label><label>Validade em dias<input name="diasValidade" type="number" min="1" value="${cfg.diasValidade}"></label></div></section>
<section class="bx"><h2>Cópia de segurança</h2><button type="button" class="bt v p" data-a="backup">Baixar cópia</button></section></div></form>`;
function lerAjustes() {
  const f = $('#fa'), x = Object.fromEntries(new FormData(f)), n = k => lerNumero(x[k]);
  return { ...cfg, id: 'precos', convidadosRef: Math.max(1, n('convidadosRef')), passo: Math.max(1, n('passo')), variacao: n('variacao'), modo: x.modo, travarTotal: f.travarTotal.checked, base: Object.fromEntries(PACOTES.map(p => [p, n('base.' + p)])),
    adicionais: $$('[data-ad]').map((e, i) => ({ id: cfg.adicionais[i].id, nome: $('[data-ad-n]', e).value.trim(), valor: lerNumero($('[data-ad-v]', e).value), inclusoEm: $$('[data-ad-p]:checked', e).map(c => c.dataset.adP) })).filter(a => a.nome),
    entradaPct: n('entradaPct'), avistaPct: n('avistaPct'), parcelasPix: Math.max(1, n('parcelasPix')), parcelasCartao: Math.max(1, n('parcelasCartao')), diasQuitacao: n('diasQuitacao'), diasValidade: Math.max(1, n('diasValidade')) };
}
function tabelaPrecos() { const el = $('#tabela'); if (!el) return; const c = lerAjustes(), r = c.convidadosRef, p = c.passo; por(el, h`<table><thead><tr><th>Convidados</th>${PACOTES.map(x => h`<th class="num">${x}</th>`)}</tr></thead><tbody>${[-2, -1, 0, 1, 2, 3, 4, 6].map(k => r + k * p).filter(n => n > 0).map(n => h`<tr><td>${n}</td>${PACOTES.map(x => { const v = precoPacote(c, x, n); return h`<td class="num ${v.travado ? 'al' : ''}">${qt(Math.round(v.total))}</td>`; })}</tr>`)}</tbody></table>`); }
document.addEventListener('input', e => { if (e.target.closest('#fa')) tabelaPrecos(); });
A.salvarAjustes = async () => { if (!$('#fa').reportValidity()) return; const n = lerAjustes(); await gravar([['set', 'config', n]], 'Ajustes salvos'); cfg = { ...CONFIG_PADRAO, ...n }; desenhar(); };
A.addAdic = () => { cfg = lerAjustes(); cfg.adicionais.push({ id: novoId(), nome: '', valor: 0, inclusoEm: [] }); desenhar(); $$('[data-ad-n]').at(-1).focus(); };
A.delAdic = d => { const c = lerAjustes(); c.adicionais.splice(+d.i, 1); cfg = c; desenhar(); aviso('Toque em Salvar ajustes para confirmar.'); };
A.backup = () => baixarTexto(`bar-da-quinta-${hoje()}.json`, JSON.stringify(S, null, 1), 'application/json');

// ───────── exemplos (só no modo demonstração) ─────────
A.exemplos = async () => {
  const d = n => maisDias(hoje(), n), ops = [], add = (c, o) => { ops.push(['set', c, { id: novoId(), ...o }]); return ops.at(-1)[2]; };
  add('solicitacoes', { nome: 'Cliente Exemplo 1', telefone: '(11) 90000-0001', tipo: 'Aniversário', convidados: 60, data: d(75), local: 'Cotia', pacote: 'Prata', mensagem: 'Texto fictício.', status: 'novo', criadoEm: new Date().toISOString() });
  const v = add('estoque', { nome: 'Vodka (exemplo)', categoria: 'Destilado', unidade: 'garrafa', qtd: 6, minimo: 8, custo: 40, porConvidado: .06 }); add('estoque', { nome: 'Limão (exemplo)', categoria: 'Fruta', unidade: 'kg', qtd: 3, minimo: 2, custo: 6, porConvidado: .1 });
  for (const [c, t, dias, p, n] of [['Cliente Exemplo 2', 'Casamento', 24, 'Ouro', 120], ['Cliente Exemplo 3', 'Corporativo', 52, 'Prata', 80]]) {
    const total = precoPacote(cfg, p, n).total, ev = add('eventos', { cliente: c, telefone: '(11) 90000-0002', tipo: t, data: d(dias), local: 'Local fictício', convidados: n, pacote: p, total, extras: [], obs: '', estoqueBaixado: false });
    lanc(cronograma({ total, forma: 'pix', entradaPct: 20, avistaPct: 0, parcelas: 2, inicio: d(-10), dataEvento: ev.data, diasQuitacao: 15 }), ev, 'pix').forEach((f, i) => ops.push(['set', 'financeiro', i ? f : { ...f, status: 'pago', pagoEm: f.venc }]));
  }
  await gravar(ops, 'Exemplos fictícios carregados'); desenhar();
};

// ───────── eventos de tela ─────────
async function agir(nome, el) { try { await A[nome]?.(el.dataset, el); if (tela === 'ajustes') tabelaPrecos(); if (tela === 'contratos' && C) conferirSoma(); } catch (x) { console.error(x); aviso(msgErro(x)); } }
document.addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b) agir(b.dataset.a, b); });
document.addEventListener('change', e => { const m = e.target.dataset.m; if (m) agir(m, e.target).then(() => { if (tela === 'contratos' && C) conferirSoma(); }); });

$('#flogin').onsubmit = async e => {
  e.preventDefault(); const f = e.target, er = $('.erro', f), b = $('button', f); er.textContent = ''; b.disabled = true;
  try { await entrar(f.email.value.trim(), f.senha.value); f.senha.value = ''; } catch (x) { er.textContent = /network/.test(x.code) ? 'Sem conexão com a internet.' : /too-many/.test(x.code) ? 'Muitas tentativas. Aguarde alguns minutos.' : 'E-mail ou senha incorretos.'; }
  b.disabled = false;
};
aoMudarLogin(async u => {
  $('#login').hidden = !!u; $('#app').hidden = !u;
  if (!u) { $('#proposta').hidden = true; por($('#tela'), ''); return; }
  por($('#tela'), h`<p class="vz">Carregando…</p>`);
  try { await carregar(); desenhar(); } catch (x) { console.error(x); por($('#tela'), h`<p class="nt">${msgErro(x)}</p>${!demo && h`<button class="bt v" data-a="sair">Sair</button>`}`); }
}).catch(x => { console.error(x); $('#login').hidden = false; $('#flogin .erro').textContent = 'Não consegui conectar ao Firebase. Confira o arquivo js/config.js.'; });
