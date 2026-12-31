import { firebaseConfig, contato } from './config.js';

const p2 = n => String(n).padStart(2, '0');
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const dataBR = s => s.split('-').reverse().join('/');

// Acesso a dados. Com Firebase configurado usa Firestore; sem ele, modo demonstração neste navegador.
const demo = !firebaseConfig.apiKey;
const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
const limpo = o => JSON.parse(JSON.stringify(o));
const novoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

let _app, _fs;
const app = () => _app ??= import(SDK + 'firebase-app.js').then(m => m.initializeApp(firebaseConfig));
const fs = () => _fs ??= Promise.all([app(), import(SDK + 'firebase-firestore.js')]).then(([a, m]) => ({ m, d: m.getFirestore(a) }));

const mem = {};
const K = c => 'bdq_' + c;
const lerLocal = c => { try { return JSON.parse(localStorage.getItem(K(c))) || mem[c] || {}; } catch { return mem[c] || {}; } };
const gravarLocal = (c, o) => { mem[c] = o; localStorage.setItem(K(c), JSON.stringify(o)); };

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

const $ = s => document.querySelector(s);

const $$ = s => [...document.querySelectorAll(s)];
const calmo = matchMedia('(prefers-reduced-motion:reduce)');
const troca = f => !calmo.matches && document.startViewTransition ? document.startViewTransition(f) : (f(), null);

// ───── transição entre páginas: um painel com o logo sobe e sai ─────
const onda = $('#onda'), CORES = ['#ff93ab', '#9bd4f5', '#c5dc5a', '#ff7a45', '#ffd338']; let nCor = -1;
async function servir(noMeio) {
  if (calmo.matches || document.hidden || !onda.animate) { noMeio(); return; }
  const mover = (de, ate, o) => onda.animate([{ transform: `translateY(${de})` }, { transform: `translateY(${ate})` }], { duration: 520, easing: 'cubic-bezier(.7,0,.2,1)', fill: 'both', ...o }).finished.catch(() => {});
  onda.style.background = CORES[nCor = (nCor + 1) % CORES.length];
  onda.hidden = false;
  await mover('101%', '0'); noMeio();
  await mover('0', '-101%', { delay: 160 });
  onda.hidden = true;
}

const PAGINAS = ['inicio', 'fotos', 'cardapio', 'pacotes', 'sobre', 'orcamento'];
const pagina = p => $(`[data-p="${p}"]`), doHash = () => PAGINAS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'inicio';
let atual = 'inicio', alvo = 'inicio', servindo = false;
const menu = v => { document.documentElement.classList.toggle('menu', v); $('#abre').setAttribute('aria-expanded', v); $('#abre').textContent = v ? 'Fechar' : 'Menu'; };
function mostrar(p, foco) {
  atual = p; menu(false);
  $$('.pg').forEach(e => e.classList.toggle('on', e.dataset.p === p));
  $$('#menu a').forEach(e => e.hash === '#' + p ? e.setAttribute('aria-current', 'page') : e.removeAttribute('aria-current'));
  if (doHash() !== p) location.hash = p;
  document.title = p === 'inicio' ? 'Bar da Quinta · Drinks para o seu evento' : `${pagina(p).dataset.t} · Bar da Quinta`;
  scrollTo(0, 0); aoRolar(); verCarta();
  if (foco) { const t = pagina(p).querySelector('h1,h2'); t.tabIndex = -1; t.focus({ preventScroll: true }); }
}
async function ir(p) {
  alvo = p;
  if (servindo) return;
  if (p === atual) { menu(false); scrollTo({ top: 0, behavior: calmo.matches ? 'auto' : 'smooth' }); return; }
  servindo = true;
  [...pagina(p).querySelectorAll('img')].slice(0, 8).forEach(i => { i.loading = 'eager'; });
  await servir(() => mostrar(alvo, true));
  servindo = false;
  if (alvo !== atual) ir(alvo);
}
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="#"]'); if (!a || e.metaKey || e.ctrlKey) return;
  e.preventDefault(); ir(a.hash.slice(1));
});
addEventListener('hashchange', () => { const p = doHash(); if (p !== atual) ir(p); });
$('#abre').onclick = () => menu(!document.documentElement.classList.contains('menu'));
addEventListener('keydown', e => { if (e.key === 'Escape') menu(false); });

// ───── início: luz sobre as taças ─────
const copos = $('.copos');
$('.hero').addEventListener('pointermove', e => {
  const r = copos.getBoundingClientRect(); copos.classList.add('mao');
  copos.style.setProperty('--x', Math.max(0, Math.min(100, (e.clientX - r.left) / r.width * 100)) + '%');
});

// ───── vitrine de drinks ─────
const sl = $$('.sl'), bol = $$('.bol button');
bol.forEach((b, n) => b.onclick = () => {
  sl.forEach((x, i) => x.classList.toggle('at', i === n)); bol.forEach((x, i) => x.setAttribute('aria-pressed', i === n));
});

// ───── rolagem: foto da faixa em profundidade e fotos que se revelam ─────
const faixa = $('.faixa');
function aoRolar() {
  const r = faixa.getBoundingClientRect();
  if (r.height && r.bottom > 0 && r.top < innerHeight && !calmo.matches) faixa.firstElementChild.style.setProperty('--y', ((r.top + r.height / 2 - innerHeight / 2) / innerHeight * -9).toFixed(2) + '%');
}
addEventListener('scroll', () => requestAnimationFrame(aoRolar), { passive: true });
const io = new IntersectionObserver(l => l.forEach(e => { if (e.isIntersecting) { e.target.classList.add('ve'); io.unobserve(e.target); } }), { threshold: .15 });
$$('.rv').forEach(e => io.observe(e));

// ───── clientes: toque para pausar ─────
$('.rola').onclick = e => e.currentTarget.classList.toggle('para');

// ───── pacotes ─────
const abas = $$('.tabs button');
function pacote(n, foco) {
  abas.forEach((b, i) => { const v = i === n; b.setAttribute('aria-selected', v); b.tabIndex = v ? 0 : -1; $('#' + b.getAttribute('aria-controls')).hidden = !v; });
  if (foco) abas[n].focus();
}
abas.forEach((b, i) => {
  b.onclick = () => pacote(i);
  b.onkeydown = e => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); pacote((i + d + abas.length) % abas.length, true); } };
});

// ───── cardápio: carta escolhida pelo cliente ─────
const carta = new Set();
function verCarta() {
  const n = carta.size, b = $('#carta');
  b.hidden = !n || atual === 'orcamento'; b.firstElementChild.textContent = n === 1 ? '1 drink' : `${n} drinks`;
  $$('[data-drink]').forEach(x => x.setAttribute('aria-pressed', carta.has(x.dataset.drink)));
  const e = $('#escolhidos'); e.hidden = !n; e.replaceChildren();
  if (!n) return;
  const t = document.createElement('b'); t.textContent = 'Drinks que você escolheu'; e.append(t);
  for (const d of carta) { const x = document.createElement('button'); x.type = 'button'; x.textContent = d + ' ×'; x.setAttribute('aria-label', 'Tirar ' + d); x.onclick = () => { carta.delete(d); verCarta(); }; e.append(x); }
}
$$('[data-drink]').forEach(b => b.onclick = () => { const d = b.dataset.drink; carta.has(d) ? carta.delete(d) : carta.add(d); verCarta(); });

// ───── fotos: filtro e ampliação ─────
const luz = $('#luz'), grande = luz.querySelector('img'), fts = $$('[data-g]'); let foto = 0;
$$('.fil button').forEach(b => b.onclick = () => troca(() => {
  $$('.fil button').forEach(x => x.setAttribute('aria-pressed', x === b));
  fts.forEach(f => f.hidden = !!b.dataset.f && f.dataset.g !== b.dataset.f);
}));
const por = i => { const o = fts[foto = i].querySelector('img'); grande.src = o.currentSrc || o.src; grande.alt = o.alt; };
const passar = d => { const v = fts.filter(f => !f.hidden); troca(() => por(fts.indexOf(v[(v.indexOf(fts[foto]) + d + v.length) % v.length]))); };
async function abrir(i, abre) {
  const o = fts[i].querySelector('img');
  if (abre) { o.style.viewTransitionName = 'foto'; const t = troca(() => { o.style.viewTransitionName = ''; por(i); luz.showModal(); }); await t?.finished.catch(() => {}); }
  else { const t = troca(() => { luz.close(); o.style.viewTransitionName = 'foto'; }); await t?.finished.catch(() => {}); o.style.viewTransitionName = ''; }
}
fts.forEach((b, i) => b.onclick = () => abrir(i, true));
luz.onclick = e => { const d = e.target.dataset.l; if (d === '0' || e.target === luz) abrir(foto); else if (d) passar(+d); };
luz.addEventListener('cancel', e => { e.preventDefault(); abrir(foto); });
luz.addEventListener('keydown', e => { if (e.key === 'ArrowRight') passar(1); if (e.key === 'ArrowLeft') passar(-1); });
let toque = 0;
luz.addEventListener('touchstart', e => { toque = e.touches[0].clientX; }, { passive: true });
luz.addEventListener('touchend', e => { const d = e.changedTouches[0].clientX - toque; if (Math.abs(d) > 50) passar(d < 0 ? 1 : -1); });

// drinks escolhidos em texto, sem passar do limite do pedido
function listaDrinks(max) {
  const l = [...carta]; if (!l.length) return '';
  for (let n = l.length; n > 0; n--) { const t = `Drinks escolhidos: ${l.slice(0, n).join(', ')}${n < l.length ? ` e mais ${l.length - n}` : ''}.`; if (t.length <= max) return t; }
  return `${l.length} drinks escolhidos.`;
}
// ───── formulário de orçamento ─────
document.querySelectorAll('form input[type=date]').forEach(d => { d.min = hoje(); });
document.querySelectorAll('[data-pacote]').forEach(a => a.addEventListener('click', () => { $('#f-pac').value = a.dataset.pacote; }));

function ligarForm(form, monta) {
  const erro = form.querySelector('.erro'), ok = form.nextElementSibling, bt = form.querySelector('.bt.gr'), rotulo = bt.textContent;
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    if (f.site) return; // robô
    let ruim = null;
    for (const c of form.elements) if (c.name && c.name !== 'site') {
      const mal = !c.checkValidity() || (c.name === 'telefone' && c.value.replace(/\D/g, '').length < 10) || (c.required && !c.value.trim());
      c.setAttribute('aria-invalid', mal); if (mal) ruim ??= c;
    }
    if (ruim) {
      erro.textContent = ruim.name === 'telefone' ? 'Informe o WhatsApp com DDD.' : ruim.name === 'data' && ruim.value ? 'Escolha uma data de hoje em diante.' : `Confira o campo "${ruim.closest('label').firstChild.textContent.trim()}".`;
      ruim.focus(); return;
    }
    erro.textContent = '';
    const p = { id: novoId(), nome: f.nome.trim(), telefone: f.telefone.trim(), convidados: parseInt(f.convidados, 10), data: f.data, status: 'novo', criadoEm: new Date().toISOString(), local: '', pacote: '', mensagem: '', ...monta(f) };
    const texto = ['Olá! Quero um orçamento.', `Nome: ${p.nome}`, `Evento: ${p.tipo}`, `Data: ${dataBR(p.data)}`, `Pessoas: ${p.convidados}`, p.local && `Local: ${p.local}`, p.pacote && `Pacote: ${p.pacote}`, p.mensagem].filter(Boolean).join('\n');
    const wa = `https://wa.me/${contato.whatsapp}?text=${encodeURIComponent(texto)}`;
    const aviso = (t, d, b, manter) => {
      ok.replaceChildren();
      const h = document.createElement('h3'), q = document.createElement('p'), a = document.createElement('a');
      h.textContent = t; q.textContent = d; a.textContent = b; a.href = wa; a.className = 'bt gr'; a.target = '_blank'; a.rel = 'noopener';
      ok.append(h, q, a); ok.hidden = false; form.hidden = !manter; ok.focus();
    };
    bt.disabled = true; bt.textContent = 'Enviando…';
    try {
      await salvar('solicitacoes', p);
      await servir(() => demo
        ? aviso('Site em demonstração', 'O pedido ficou salvo só neste aparelho e não chegou ao Bar da Quinta. Envie pelo WhatsApp para falar com a gente.', 'Enviar pelo WhatsApp')
        : aviso('Pedido enviado', `Obrigado, ${p.nome.split(' ')[0]}! Vamos responder no WhatsApp ${p.telefone}.`, 'Adiantar a conversa no WhatsApp'));
      form.reset(); if (form.id === 'form') { carta.clear(); verCarta(); }
    } catch (x) {
      console.error(x);
      aviso('Não conseguimos enviar', 'O pedido não foi registrado. Mande os mesmos dados pelo WhatsApp, já deixamos a mensagem pronta.', 'Enviar pelo WhatsApp', true);
    }
    bt.disabled = false; bt.textContent = rotulo;
  });
}
const form = $('#form');
ligarForm(form, f => ({ tipo: f.tipo, local: f.local.trim(), pacote: f.pacote, mensagem: [f.mensagem.trim(), listaDrinks(980 - f.mensagem.trim().length)].filter(Boolean).join(' ') }));

// guarda o que já foi preenchido se a página recarregar por uma versão nova
const quente = window.claude?.hot;
quente?.snapshot?.(() => ({ f: Object.fromEntries(new FormData(form)), c: [...carta] }));
quente?.ready?.(d => { for (const [k, v] of Object.entries(d?.f || {})) if (form.elements[k] && !form.elements[k].value) form.elements[k].value = v; (d?.c || []).forEach(x => carta.add(x)); verCarta(); });

mostrar(doHash());
