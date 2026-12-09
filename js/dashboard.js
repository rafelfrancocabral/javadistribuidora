// ============================================================
// Java Distribuidora - Painel administrativo
// ============================================================
const AUTH_KEY = 'jv2_admin_auth';
const WHATSAPP_NUMBER = '5512997780047';

function adminToken() { return localStorage.getItem(AUTH_KEY) || ''; }
function redirectLogin() { try { localStorage.removeItem(AUTH_KEY); } catch (e) {} window.location.href = 'login.html'; }
// Todas as acoes do painel passam por funcoes RPC que exigem o token de sessao.
async function adminCall(rpcName, params) {
    const { data, error } = await db.rpc(rpcName, Object.assign({}, params || {}, { _token: adminToken() }));
    if (error) {
        const m = String((error && error.message) || '');
        if (/n[aã]o autorizado|sess[aã]o/gi.test(m)) redirectLogin();
        throw error;
    }
    return data;
}

// Registra atividade no Tracker (fire-and-forget).
function trackAction(texto) {
    if (!texto) return;
    adminCall('admin_registrar_tracker', { _texto: texto }).catch(e => console.error('tracker', e));
}

let products = [];
let categories = [];
let quotes = [];
let pendingUploads = [];
let clients = [];
let tracker = [];
let currentChartPeriod = 'month';
let currentChartGroup = 'java';
let mqLine = 'java';
let goals = [];

const STATUS_FLOW = ['em_andamento', 'recebido', 'analise', 'aprovado', 'concluido', 'cancelado'];
const STATUS_NEXT = { em_andamento: 'recebido', recebido: 'analise', analise: 'aprovado', aprovado: 'concluido', concluido: 'recebido', entregue: 'concluido' };
const PRODUCT_SELECT = 'id, codigo, nome, marca, categoria, subcategoria, preco, preco_custo, unidade, descricao, palavraschave, imagens, video, visivel, estoque, isdestaque, ispromocao, precopromocional, black_friday, somente_orcamento, linha, icmsst, embalagem, created_at, updated_at';
const PDF_HEADER_STYLE = 1;

// ---------- Helpers ----------
function formatPrice(v) { return 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function parsePrice(str) { if (str == null || str === '') return 0; let s = String(str).replace(/\./g, '').replace(/,/g, '.').replace(/[^\d.]/g, ''); const n = parseFloat(s); return isNaN(n) ? 0 : n; }
function priceInput(v) { if (v == null) return ''; return Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function escapeHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
function sha256Hex(str) { const input = String(str); if (!window.crypto || !window.crypto.subtle) { let hash = 0; for (let i = 0; i < input.length; i++) { hash = ((hash << 5) - hash) + input.charCodeAt(i); hash |= 0; } return Promise.resolve(('00000000' + (hash >>> 0).toString(16)).slice(-8)); } const buf = new TextEncoder().encode(input); return crypto.subtle.digest('SHA-256', buf).then(d => Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, '0')).join('')); }
function cnpjDigits(s) { return String(s || '').replace(/\D/g, ''); }
function formatCnpj(c) { if (!c) return ''; const d = c.replace(/\D/g, ''); if (d.length !== 14) return c; return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5'); }
function timeAgo(ts) { if (!ts) return ''; const d = new Date(ts); const diff = Date.now() - d.getTime(); const min = Math.floor(diff / 60000); if (min < 1) return 'agora'; if (min < 60) return min + ' min atrás'; const hrs = Math.floor(min / 60); if (hrs < 24) return hrs + 'h atrás'; const days = Math.floor(hrs / 24); if (days < 7) return days + 'd atrás'; return d.toLocaleDateString('pt-BR'); }
function formatDate(ts) { if (!ts) return ''; const d = new Date(ts); return d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); }
// Data de referencia da VENDA = quando o status virou 'concluido' (concluido_em).
// Quando nao ha conclusao (ex.: status antigo sem carimbo), usa a criacao.
function saleDate(q) { if (q && q.concluido_em) { const d = new Date(q.concluido_em); if (!isNaN(d.getTime())) return d; } return new Date(q.created_at); }

// ---------- ICMS-ST ----------
// Regra do PDF: a aliquota do catalogo tem precedencia sobre o snapshot do item.
// So produtos Dymar tem icmsst > 0, mas o calculo vale para qualquer item com ST.
let _productsByCodeCacheSource = null;
let _productsByCodeCache = null;
function productByCode(codigo) {
    if (!codigo) return null;
    if (_productsByCodeCacheSource !== products || !_productsByCodeCache) {
        const map = {};
        products.forEach(p => { if (p.codigo) map[String(p.codigo).trim().toLowerCase()] = p; });
        _productsByCodeCache = map;
        _productsByCodeCacheSource = products;
    }
    return _productsByCodeCache[String(codigo).trim().toLowerCase()] || null;
}
function itemIcmsRate(it) {
    if (!it) return 0;
    const prod = productByCode(it.codigo);
    const prodRate = prod ? (Number(prod.icmsst) || 0) : 0;
    const snapRate = Number(it.icmsst) || 0;
    return prodRate > 0 ? prodRate : snapRate;
}
function itemSubtotalForSt(it) {
    if (!it) return 0;
    if (it.subtotal != null && it.subtotal !== '') return Number(it.subtotal) || 0;
    return (Number(it.preco) || 0) * (Number(it.quantidade) || 0);
}
function quoteIcmsSt(q) {
    if (!q || !Array.isArray(q.itens)) return 0;
    return q.itens.reduce((s, it) => {
        const rate = itemIcmsRate(it);
        return rate > 0 ? s + itemSubtotalForSt(it) * rate / 100 : s;
    }, 0);
}
function quoteTotalWithSt(q) { return (Number(q && q.total) || 0) + quoteIcmsSt(q); }
function toast(msg, isError) { const t = document.getElementById('toast'); if (!t) return; t.className = 'toast show' + (isError ? ' error' : ''); t.innerHTML = (isError ? '<i class="fas fa-exclamation-circle"></i>' : '<i class="fas fa-check-circle"></i>') + '<span>' + escapeHtml(msg) + '</span>'; clearTimeout(t._timer); t._timer = setTimeout(() => { t.className = 'toast'; }, 2600); }

// ---------- Javapai UI: animacoes, tema e graficos SVG ----------
function reducedMotion() { return window.matchMedia && window.matchMedia('(prefers-reduced-motion:reduce)').matches; }
function jpInt(v) { return Math.round(Number(v) || 0).toLocaleString('pt-BR'); }
function jpMoneyShort(v) {
    const n = Number(v) || 0;
    if (Math.abs(n) >= 1000000) return 'R$ ' + (n / 1000000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' mi';
    if (Math.abs(n) >= 1000) return 'R$ ' + (n / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' mil';
    return formatPrice(n).replace(',00', '');
}
function jpCountUp(el, to, fmt) {
    if (!el) return;
    const target = Number(to) || 0;
    if (reducedMotion()) { el.textContent = fmt(target); el._v = target; return; }
    const t0 = performance.now(), from = el._v || 0;
    el._v = target;
    (function frame(t) {
        const p = Math.min((t - t0) / 700, 1), e = 1 - Math.pow(1 - p, 3);
        el.textContent = fmt(from + (target - from) * e);
        if (p < 1) setTimeout(() => frame(performance.now()), 16);
    })(t0);
}
function jpPlaceSegments() {
    document.querySelectorAll('.seg').forEach(seg => {
        const ind = seg.querySelector(':scope > i');
        const active = seg.querySelector('button.active') || seg.querySelector('button[aria-pressed="true"]');
        if (!ind || !active) return;
        seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === active ? 'true' : 'false'));
        ind.style.width = active.offsetWidth + 'px';
        ind.style.transform = 'translateX(' + (active.offsetLeft - 4) + 'px)';
    });
}
function jpInitUI() {
    const root = document.documentElement;
    const btn = document.getElementById('themeToggle');
    if (btn) btn.addEventListener('click', () => {
        const dark = root.dataset.theme ? root.dataset.theme === 'dark' : (window.matchMedia && window.matchMedia('(prefers-color-scheme:dark)').matches);
        root.dataset.theme = dark ? 'light' : 'dark';
        try { localStorage.setItem('jv2_tema', root.dataset.theme); } catch (e) {}
    });
    document.addEventListener('click', () => jpPlaceSegments());
    window.addEventListener('resize', jpPlaceSegments);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(jpPlaceSegments).catch(() => {});
    jpPlaceSegments();
}

// ---------- Navigation ----------
const VIEW_TITLES = { 'dashboard': 'Painel do Lojista', 'orcamentos': 'Gerenciar Orçamentos', 'produtos': 'Gerenciar Produtos', 'categorias': 'Gerenciar Categorias', 'clientes': 'Gerenciar Clientes', 'base': 'Base — Clientes e Recompra', 'agendar': 'Agendar Visita', 'playbook': 'Playbook — Metas e Estratégias', 'tracker': 'Tracker — Atividades', 'log': 'Log — Buscas', 'prize': 'Prize — Regras de Prêmios', 'rules': 'Rules — Regras de Pontuação', 'league': 'League — Pontos e Resgates' };

function setCurrentGroup(group) {
    currentChartGroup = group;
    document.querySelectorAll('[data-group]').forEach(btn => btn.classList.toggle('active', btn.dataset.group === group));
    // Re-render current view with new group filter
    const activeView = document.querySelector('.dash-nav-item.active[data-view]')?.dataset.view || 'dashboard';
    switchView(activeView);
}

function switchView(view) {
    document.querySelectorAll('.dash-view').forEach(v => v.style.display = 'none');
    const el = document.getElementById('view-' + view);
    if (el) el.style.display = '';
    document.querySelectorAll('.dash-nav-item[data-view]').forEach(item => item.classList.toggle('active', item.dataset.view === view));
    document.getElementById('dashPageTitle').textContent = VIEW_TITLES[view] || 'Painel';
    if (view === 'orcamentos') renderQuotes();
    if (view === 'produtos') renderProducts();
    if (view === 'categorias') renderCategories();
    if (view === 'clientes') renderClients();
    if (view === 'base') renderBase();
    if (view === 'agendar') { renderAgenda(); renderVisitLeads(); renderVisitFrequencia(); }
    if (view === 'playbook') renderPlaybook();
    if (view === 'tracker') renderTracker();
    if (view === 'log') { loadSiteSearches(); renderSiteSearches(); }
    if (view === 'prize') { loadPremios(); }
    if (view === 'rules') { loadRegrasPontuacao(); }
    if (view === 'league') { _podiumConfettiPending = true; loadLeague(); }
    if (view === 'dashboard') renderOverview();
    document.getElementById('dashSidebar').classList.remove('open');
    jpPlaceSegments();
}

// Make setCurrentGroup globally accessible for group tabs
window.setCurrentGroup = setCurrentGroup;

// ---------- Charts ----------

function periodSince(period) {
    const now = new Date();
    if (period === 'today') return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (period === 'month') return new Date(now.getFullYear(), now.getMonth(), 1);
    const d = parseInt(period) || 7;
    return new Date(now.getTime() - d * 86400000);
}

function getQuotesInPeriod(period, group = currentChartGroup) {
    const since = periodSince(period);
    return quotes.filter(q => new Date(q.created_at) >= since && q.linha === group);
}

// Vendas concluidas: filtra pela DATA DA VENDA (concluido_em), nao pela criacao.
function getSalesInPeriod(period, group = currentChartGroup) {
    const since = periodSince(period);
    return quotes.filter(q => q.status === 'concluido' && q.linha === group && saleDate(q) >= since);
}

function jpRenderLineChart(el, labels, sales, meta) {
    const W = 720, H = 300, L = 62, R = 14, T = 12, B = 40;
    const n = labels.length;
    if (!n) { el.innerHTML = ''; return; }
    const top = Math.max(1000, Math.ceil(Math.max.apply(null, sales.concat(meta)) / 10000) * 10000);
    const x = i => L + i * (W - L - R) / Math.max(1, n - 1);
    const y = v => T + (H - T - B) * (1 - Math.max(0, Number(v) || 0) / top);
    const path = arr => arr.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)).join('');
    const line = path(sales);
    const area = line + `L${x(n - 1)} ${y(0)}L${x(0)} ${y(0)}Z`;
    let grid = '';
    for (let i = 0; i <= 5; i++) {
        const v = top * i / 5;
        grid += `<line class="jp-gl" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="jp-ax" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${jpMoneyShort(v)}</text>`;
    }
    const step = n > 20 ? Math.ceil(n / 12) : (n > 12 ? 2 : 1);
    let xs = '';
    for (let i = 0; i < n; i += step) xs += `<text class="jp-ax" x="${x(i)}" y="${H - 14}" text-anchor="middle">${escapeHtml(labels[i])}</text>`;

    const tip = document.getElementById('jpTip');
    if (tip && tip.parentNode === el) tip.remove();
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Vendas acumuladas contra meta diária">
        <defs><linearGradient id="jpAreaGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#16a870" stop-opacity=".30"/><stop offset="1" stop-color="#16a870" stop-opacity="0"/></linearGradient></defs>
        ${grid}${xs}
        <path d="${area}" fill="url(#jpAreaGrad)"/>
        <path d="${path(meta)}" fill="none" stroke="var(--jp-warn)" stroke-width="2" stroke-dasharray="6 5"/>
        <path id="jpLine" d="${line}" fill="none" stroke="var(--jp-ok)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" style="transition:stroke-dashoffset 1.2s ease"/>
        <line id="jpCross" class="jp-gl" y1="${T}" y2="${H - B}" stroke-dasharray="3 3" opacity="0"/>
        <circle id="jpDot" r="5.5" fill="var(--jp-card)" stroke="var(--jp-ok)" stroke-width="3" opacity="0"/>
        <rect id="jpHit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent"/>
    </svg>`;
    if (tip) el.appendChild(tip);
    // setTimeout tambem funciona quando a pagina carrega em aba oculta (rAF fica pausado).
    setTimeout(() => { const ln = el.querySelector('#jpLine'); if (ln) ln.style.strokeDashoffset = 0; }, 40);

    const svg = el.querySelector('svg');
    const cross = el.querySelector('#jpCross'), dot = el.querySelector('#jpDot'), hit = el.querySelector('#jpHit');
    if (!svg || !hit) return;
    const move = e => {
        const r = svg.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width * W;
        const i = Math.max(0, Math.min(n - 1, Math.round((px - L) / ((W - L - R) / Math.max(1, n - 1)))));
        const X = x(i), Y = y(sales[i]);
        if (cross) { cross.setAttribute('x1', X); cross.setAttribute('x2', X); cross.setAttribute('opacity', 1); }
        if (dot) { dot.setAttribute('cx', X); dot.setAttribute('cy', Y); dot.setAttribute('opacity', 1); }
        if (tip) {
            tip.innerHTML = '<b>' + escapeHtml(labels[i]) + '</b>Vendas: ' + formatPrice(sales[i]) + '<br>Meta: ' + formatPrice(meta[i] || 0);
            tip.style.left = X / W * r.width + 'px';
            tip.style.top = Y / H * r.height + 'px';
            tip.style.opacity = 1;
        }
    };
    const out = () => {
        if (tip) tip.style.opacity = 0;
        if (cross) cross.setAttribute('opacity', 0);
        if (dot) dot.setAttribute('opacity', 0);
    };
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerleave', out);
}

function buildQuoteChart(period) {
    const el = document.getElementById('chartQuotes');
    const empty = document.getElementById('chartQuotesEmpty');
    const periodQ = getSalesInPeriod(period);

    const labels = [];
    const dataAcumSt = [];
    const dataMeta = [];
    const buckets = [];
    if (period === 'today') {
        for (let h = 8; h <= 20; h += 2) {
            const lo = new Date(); lo.setHours(h, 0, 0, 0);
            const hi = new Date(lo.getTime() + 7200000);
            buckets.push({ label: h + 'h', start: lo, end: hi });
        }
    } else if (period === 'month') {
        const now = new Date();
        const dayCount = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
        for (let i = 0; i < dayCount; i++) {
            const d = new Date(now.getFullYear(), now.getMonth(), i + 1);
            buckets.push({ label: d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }), start: new Date(d.getFullYear(), d.getMonth(), d.getDate()), end: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1) });
        }
    } else {
        const days = parseInt(period) || 7;
        const step = days > 14 ? days / 12 : 1;
        let cur = days;
        while (cur > 0) {
            const next = Math.max(0, Math.round(cur - step));
            const loBase = new Date(); loBase.setDate(loBase.getDate() - (cur - 1));
            const lo = new Date(loBase.getFullYear(), loBase.getMonth(), loBase.getDate());
            const hiBase = new Date(); hiBase.setDate(hiBase.getDate() - next);
            const hi = new Date(hiBase.getFullYear(), hiBase.getMonth(), hiBase.getDate() + 1);
            const fLabel = lo.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
            const lLabel = new Date(hi.getTime() - 86400000).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
            buckets.push({ label: fLabel === lLabel ? fLabel : fLabel + ' → ' + lLabel, start: lo, end: hi });
            cur = next;
        }
    }

    function metaDoDiaEm(d) {
        const ym = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
        const g = goals.find(x => x && x.tipo === 'mensal' && x.linha === currentChartGroup && String(x.mes).slice(0, 7) === ym);
        const goal = g ? (Number(g.valor) || 0) : 0;
        const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
        return dim ? (goal / dim) : 0;
    }
    const first = buckets.length ? buckets[0].start : new Date();
    const last = buckets.length ? buckets[buckets.length - 1].end : new Date();
    const daily = [];
    for (let dd = new Date(first); dd < last && daily.length < 900; dd.setDate(dd.getDate() + 1)) {
        daily.push({ start: new Date(dd.getFullYear(), dd.getMonth(), dd.getDate()), val: metaDoDiaEm(dd) });
    }
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const dayMs = 86400000;
    let sumSt = 0, metaAcum = 0, di = 0;
    buckets.forEach(bkt => {
        labels.push(bkt.label);
        const noBucket = q => { const d = saleDate(q); return d >= bkt.start && d < bkt.end; };
        sumSt += periodQ.reduce((s, q) => s + (noBucket(q) ? quoteTotalWithSt(q) : 0), 0);
        dataAcumSt.push(sumSt);
        if (period === 'today') {
            const dm = metaDoDiaEm(dayStart);
            dataMeta.push(dm * Math.min(1, Math.max(0, (bkt.end.getTime() - dayStart.getTime()) / dayMs)));
        } else {
            while (di < daily.length && daily[di].start < bkt.end) { metaAcum += daily[di].val; di++; }
            dataMeta.push(metaAcum);
        }
    });
    if (empty) empty.style.display = (periodQ.length || dataMeta.some(v => v > 0)) ? 'none' : '';

    const vendas = dataAcumSt.length ? dataAcumSt[dataAcumSt.length - 1] : 0;
    const previstos = dataMeta.length ? dataMeta[dataMeta.length - 1] : 0;
    const pct = previstos > 0 ? Math.min(100, vendas / previstos * 100) : 0;
    const ring = document.getElementById('goalRing');
    if (ring) ring.style.strokeDashoffset = 220 * (1 - pct / 100);
    const pctEl = document.getElementById('goalPercent');
    if (pctEl) pctEl.textContent = Math.round(pct) + '%';
    const goalText = document.getElementById('goalText');
    if (goalText) goalText.textContent = previstos > 0 ? formatPrice(vendas) + ' de ' + formatPrice(previstos) + ' previstos' : 'Sem meta mensal cadastrada neste período';

    if (el) jpRenderLineChart(el, labels, dataAcumSt, dataMeta);
}

const BIBLE_VERSES = [
    { text: 'Confia no Senhor de todo o teu coração e não te estribes no teu próprio entendimento.', ref: 'Provérbios 3:5' },
    { text: 'Tudo posso naquele que me fortalece.', ref: 'Filipenses 4:13' },
    { text: 'O Senhor é o meu pastor; nada me faltará.', ref: 'Salmos 23:1' },
    { text: 'Entrega o teu caminho ao Senhor; confia nele, e ele o fará.', ref: 'Salmos 37:5' },
    { text: 'Não temas, porque eu sou contigo; não te assombres, porque eu sou o teu Deus; eu te fortaleço, e te ajudo, e te sustento com a destra da minha justiça.', ref: 'Isaías 41:10' },
    { text: 'Deus é o nosso refúgio e fortaleza, socorro bem presente nas tribulações.', ref: 'Salmos 46:1' },
    { text: 'Buscai primeiro o reino de Deus, e a sua justiça, e todas estas coisas vos serão acrescentadas.', ref: 'Mateus 6:33' },
    { text: 'O Senhor pelejará por vós, e vós vos calareis.', ref: 'Êxodo 14:14' },
    { text: 'Bem-aventurado o homem que confia no Senhor, cuja esperança é o Senhor.', ref: 'Jeremias 17:7' },
    { text: 'Se Deus é por nós, quem será contra nós?', ref: 'Romanos 8:31' },
    { text: 'Em tudo dai graças, porque esta é a vontade de Deus em Cristo Jesus para convosco.', ref: '1 Tessalonicenses 5:16-18' },
    { text: 'Lançando sobre ele toda a vossa ansiedade, porque ele tem cuidado de vós.', ref: '1 Pedro 5:7' },
    { text: 'O Senhor te abençoe e te guarde; o Senhor faça resplandecer o seu rosto sobre ti e tenha misericórdia de ti.', ref: 'Números 6:24-25' },
    { text: 'Aquietai-vos e sabei que eu sou Deus.', ref: 'Salmos 46:10' },
    { text: 'Ele é o mesmo ontem, e hoje, e eternamente.', ref: 'Hebreus 13:8' },
    { text: 'O Senhor é bom, um refúgio em tempos de angústia. Ele protege os que nele confiam.', ref: 'Naum 1:7' },
    { text: 'Não te desamparei nem te deixarei.', ref: 'Hebreus 13:5' },
    { text: 'Clama a mim, e responder-te-ei e anunciar-te-ei coisas grandes e firmes, que não sabes.', ref: 'Jeremias 33:3' },
    { text: 'Os que esperam no Senhor renovam as suas forças.', ref: 'Isaías 40:31' },
    { text: 'Deleita-te também no Senhor, e ele te concederá o que deseja o teu coração.', ref: 'Salmos 37:4' },
    { text: 'Põe a tua esperança no Senhor, sê forte e corajoso; põe a tua esperança no Senhor.', ref: 'Salmos 27:14' },
    { text: 'Aquele que começou boa obra em vós há de completá-la até ao Dia de Jesus Cristo.', ref: 'Filipenses 1:6' },
    { text: 'O Senhor guarda os teus passos e te livra do mal.', ref: 'Salmos 121:7-8' },
    { text: 'Confia em mim, pois eu sei os planos que tenho para vocês, planos de bem e não de mal.', ref: 'Jeremias 29:11' },
    { text: 'O choro pode durar uma noite, mas a alegria vem pela manhã.', ref: 'Salmos 30:5' },
    { text: 'Sede fortes e corajosos, não temais, nem vos assusteis por causa deles, pois o Senhor teu Deus é quem vai contigo.', ref: 'Deuteronômio 31:6' },
    { text: 'Jesus Cristo é o mesmo ontem, e hoje, e eternamente.', ref: 'Hebreus 13:8' },
    { text: 'O amor de Deus derramado em nossos corações pelo Espírito Santo que nos foi dado.', ref: 'Romanos 5:5' },
    { text: 'Tudo coopera para o bem daqueles que amam a Deus, daqueles que são chamados segundo o seu propósito.', ref: 'Romanos 8:28' },
    { text: 'Não andeis ansiosos por coisa alguma; antes, em tudo, sejam conhecidas, diante de Deus, as vossas petições pela oração e súplicas, com ação de graças.', ref: 'Filipenses 4:6' },
    { text: 'O Senhor é justo em todos os seus caminhos e fiel em todas as suas obras.', ref: 'Salmos 145:17' },
    { text: 'Fiel é Deus, pelo qual fostes chamados à comunhão de seu Filho Jesus Cristo, nosso Senhor.', ref: '1 Coríntios 1:9' },
    { text: 'Quem habita no esconderijo do Altíssimo, à sombra do Onipotente descansará.', ref: 'Salmos 91:1' },
    { text: 'Mil cairão ao teu lado, e dez mil à tua direita, mas não chegará a ti.', ref: 'Salmos 91:7' },
    { text: 'Bendize, ó minha alma, ao Senhor, e não te esqueças de nenhum dos seus benefícios.', ref: 'Salmos 103:2' },
    { text: 'Ele sara os de coração quebrantado e cuida das suas feridas.', ref: 'Salmos 147:3' },
    { text: 'O Senhor é perto de todos os que o invocam, de todos os que o invocam em verdade.', ref: 'Salmos 145:18' },
    { text: 'Cristo nos libertou para que permaneçamos livres.', ref: 'Gálatas 5:1' },
    { text: 'Eu sou o caminho, e a verdade, e a vida. Ninguém vem ao Pai senão por mim.', ref: 'João 14:6' }
];

const MOTIVATIONAL_MESSAGES = [
    'A persistência realiza o impossível.',
    'O sucesso começa com a decisão de tentar.',
    'Cada dia é uma nova chance para recomeçar.',
    'Grandes coisas nunca vêm da zona de conforto.',
    'Seu esforço de hoje é o seu sucesso de amanhã.',
    'Foque no progresso, não na perfeição.',
    'A disciplina vence o talento quando o talento não se disciplina.',
    'Nunca é tarde para ser quem você poderia ter sido.',
    'Pequenos passos todos os dias levam a grandes resultados.',
    'Acredite em você. Você é mais forte do que imagina.',
    'Transforme obstáculos em oportunidades.',
    'O melhor momento para começar é agora.',
    'Sua determinação hoje molda seu futuro amanhã.',
    'Não desista. Os começos são sempre os mais difíceis.',
    'Coragem não é a ausência de medo, é agir apesar dele.',
    'Quem persiste, conquista.',
    'Sonhe grande, comece pequeno, aja agora.',
    'Seu único limite é você mesmo.',
    'Cada erro é uma lição em direção ao sucesso.',
    'Vença a procrastinação com ação imediata.',
    'Trabalhe em silêncio e deixe o sucesso fazer barulho.',
    'Excelência é fazer o melhor com o que você tem hoje.',
    'Confie no processo. Tudo tem seu tempo.',
    'Você é capaz de muito mais do que pensa.',
    'O fracasso é apenas uma oportunidade para recomeçar com mais sabedoria.',
    'Mantenha o foco. Elimine as distrações.',
    'A atitude certa supera qualquer obstáculo.',
    'Construa seu futuro com as ações de hoje.',
    'Pense positivo. Aja com fé. Colha com gratidão.',
    'Seja a versão melhor de você mesmo todos os dias.',
    'Oportunidades são criadas por quem se prepara.',
    'Persistência é o caminho do êxito.',
    'Levante-se mais forte a cada queda.',
    'Invista em você. Ninguém fará isso por você.',
    'Grandes realizações exigem tempo e dedicação.',
    'Seu futuro começa com uma decisão hoje.',
    'Não espere por oportunidades, crie-as.',
    'Dificuldades preparam pessoas comuns para destinos extraordinários.',
    'A força não vem do que você consegue fazer, vem de superar o que achava impossível.',
    'Faça hoje o que outros não querem, para ter amanhã o que outros não terão.'
];

function showBibleVerse() {
    const verseEl = document.getElementById('dashBibleVerse');
    const refEl = document.getElementById('dashBibleRef');
    if (!verseEl || !refEl) return;
    const dayOfYear = Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0)) / 86400000);
    const idx = dayOfYear % BIBLE_VERSES.length;
    const v = BIBLE_VERSES[idx];
    verseEl.textContent = '"' + v.text + '"';
    refEl.textContent = v.ref;
}

function showMotivational() {
    const motEl = document.getElementById('dashMotivational');
    if (!motEl) return;
    const dayOfYear = Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0)) / 86400000);
    const idx = (dayOfYear + 7) % MOTIVATIONAL_MESSAGES.length;
    motEl.textContent = MOTIVATIONAL_MESSAGES[idx];
}

function initInspiration() {
    showBibleVerse();
    showMotivational();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initInspiration);
} else {
    initInspiration();
}

function buildPaymentChart() {
    const el = document.getElementById('chartPayments');
    const empty = document.getElementById('chartPaymentsEmpty');
    const map = {};
    getSalesInPeriod(currentChartPeriod).forEach(q => {
        (Array.isArray(q.itens) ? q.itens : []).forEach(i => {
            let cat = i.categoria;
            if (!cat) {
                const prod = productByCode(i.codigo) || products.find(p => (p.nome && p.nome === i.nome));
                cat = prod?.categoria || 'Sem categoria';
            }
            const sub = itemSubtotalForSt(i);
            const st = sub * itemIcmsRate(i) / 100;
            map[cat] = (map[cat] || 0) + (sub || 0) + st;
        });
    });
    const sorted = Object.entries(map).sort((a, b) => b[1] - a[1]);
    const labels = sorted.map(([cat]) => cat);
    const data = sorted.map(([, value]) => value);
    if (empty) empty.style.display = labels.length ? 'none' : '';
    if (!el || !labels.length) { if (el) el.innerHTML = ''; return; }

    // Barras animadas, sem tooltip: o usuario pediu para nao exibir legenda ao passar o mouse.
    const colors = ['#4cc16a', '#4a7cf0', '#eaa23a', '#e0504f', '#8b5cf6', '#3fb0d0', '#3fa878', '#ee7d3a', '#e0509a', '#6b7488', '#8a8fa3'];
    const mx = data[0] || 1;
    el.innerHTML = labels.map((cat, i) => `<div class="jp-bar" style="--c:${colors[i % colors.length]}" tabindex="0"><span>${escapeHtml(cat)}</span><span class="t"><i data-w="${Math.max(2, data[i] / mx * 100)}"></i></span><em>${jpMoneyShort(data[i])}</em></div>`).join('');
    // setTimeout tambem funciona quando a pagina carrega em aba oculta (rAF fica pausado).
    setTimeout(() => el.querySelectorAll('[data-w]').forEach(b => { b.style.width = b.dataset.w + '%'; }), 40);
}

// ---------- Helpers ----------
function findQuoteClient(q) {
    const email = String(q.email || '').toLowerCase();
    const nome = String(q.nome_cliente || '').toLowerCase();
    return clients.find(c => (c.email && c.email.toLowerCase() === email) || (c.razao_social && c.razao_social.toLowerCase() === nome)) || null;
}

function getQuoteClientName(q) {
    const client = findQuoteClient(q);
    return client?.razao_social || q.nome_cliente || q.email || 'Desconhecido';
}

// ---------- Top clientes ----------
function renderTopClients() {
    const el = document.getElementById('topClients');
    if (!el) return;
    const periodQ = getSalesInPeriod(currentChartPeriod);
    const map = {};
    periodQ.forEach(q => {
        const email = (q.email || '').toLowerCase();
        const nome = (q.nome_cliente || '').toLowerCase();
        const client = clients.find(c => (c.email && c.email.toLowerCase() === email) || (c.razao_social && c.razao_social.toLowerCase() === nome));
        const displayName = client?.razao_social || q.nome_cliente || q.email || 'Desconhecido';
        const key = displayName.toLowerCase();
        if (!map[key]) map[key] = { nome: displayName, total: 0, pedidos: 0 };
        map[key].total += quoteTotalWithSt(q);
        map[key].pedidos += 1;
    });
    const top = Object.values(map).sort((a, b) => b.total - a.total).slice(0, 10);
    if (!top.length) { el.innerHTML = '<div class="empty-state"><i class="fas fa-users"></i><p>Nenhuma venda concluída neste período.</p></div>'; return; }
    const max = top[0].total || 1;
    el.innerHTML = top.map((c, i) => `
        <div class="top-client">
            <div class="top-client-rank">${i + 1}</div>
            <div class="top-client-body">
                <div class="top-client-name">${escapeHtml(c.nome)}</div>
                <div class="top-client-bar"><div class="top-client-bar-fill" style="width:${Math.max(4, (c.total / max) * 100)}%"></div></div>
            </div>
            <div class="top-client-meta">
                <span class="top-client-total">${formatPrice(c.total)}</span>
                <span class="top-client-count">${c.pedidos} ${c.pedidos === 1 ? 'pedido' : 'pedidos'}</span>
            </div>
        </div>`).join('');
}

// ---------- Mais vendidos ----------
function renderTopSellers() {
    const el = document.getElementById('topSellers');
    if (!el) return;
    if (!products.length) { el.innerHTML = '<div class="empty-state"><i class="fas fa-box-open"></i><p>Nenhum produto no catálogo.</p></div>'; return; }
    const groupProducts = products.filter(p => p.linha === currentChartGroup);
    const sold = {};
    getSalesInPeriod(currentChartPeriod).forEach(q => {
        (Array.isArray(q.itens) ? q.itens : []).forEach(i => {
            const k = String((i.codigo || i.nome || '')).trim().toLowerCase();
            if (!k) return;
            sold[k] = (sold[k] || 0) + (Number(i.quantidade) || 0);
        });
    });
    const rows = groupProducts.map(p => {
        const kC = String(p.codigo || '').trim().toLowerCase();
        const kN = String(p.nome || '').trim().toLowerCase();
        const qty = Math.max(sold[kC] || 0, sold[kN] || 0);
        return { p, qty, total: qty * (Number(p.preco) || 0) };
    }).filter(r => r.qty > 0).sort((a, b) => b.qty - a.qty || (String(a.p.codigo || '').localeCompare(String(b.p.codigo || '')))).slice(0, 10);
    if (!rows.length) { el.innerHTML = '<div class="empty-state"><i class="fas fa-chart-line"></i><p>Nenhuma venda concluída ainda.</p></div>'; return; }
    const max = rows[0].qty || 1;
    el.innerHTML = rows.map((r, i) => `
        <div class="top-seller">
            <div class="top-seller-rank">${i + 1}</div>
            <div class="top-seller-body">
                <div class="top-seller-name">${escapeHtml(r.p.nome)} ${r.p.codigo ? '<small>' + escapeHtml(r.p.codigo) + '</small>' : ''}</div>
                <div class="top-seller-bar"><div class="top-seller-bar-fill" style="width:${Math.max(4, (r.qty / max) * 100)}%"></div></div>
            </div>
            <div class="top-seller-meta">
                <span class="top-seller-qty">${r.qty}x</span>
                <span class="top-seller-count">${formatPrice(r.total)}</span>
            </div>
        </div>`).join('');
}

// ---------- Curva ABC (meia rosca de faturamento por produto) ----------
// Mesmo critério do relatório mensal: produtos ordenados pelo faturamento;
// A = até 80% acumulado, B = até 95%, C = restante.
const ABC_FAIXAS = [
    { chave: 'A', nome: 'Curva A', cor: 'a' },
    { chave: 'B', nome: 'Curva B', cor: 'b' },
    { chave: 'C', nome: 'Curva C', cor: 'c' }
];

function abcArcPath(inicio, fim) {
    const cx = 130, cy = 122, r = 94;
    const ponto = f => {
        const a = Math.PI * (1 - f);
        return [cx + r * Math.cos(a), cy - r * Math.sin(a)];
    };
    const [x1, y1] = ponto(inicio);
    const [x2, y2] = ponto(fim);
    return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function renderAbcCurve() {
    const el = document.getElementById('abcGauge');
    if (!el) return;

    const mapa = {};
    getSalesInPeriod(currentChartPeriod).forEach(q => {
        (Array.isArray(q.itens) ? q.itens : []).forEach(it => {
            const codigo = String(it.codigo || '').trim();
            const prod = productByCode(codigo);
            const nome = String(it.nome || (prod && prod.nome) || codigo || 'Sem descrição').trim() || 'Sem descrição';
            const chave = (codigo || nome).toLowerCase();
            if (!mapa[chave]) mapa[chave] = {
                nome,
                categoria: String(it.categoria || (prod && prod.categoria) || 'Sem categoria'),
                total: 0,
                qtd: 0
            };
            const sub = itemSubtotalForSt(it);
            const aliquota = itemIcmsRate(it);
            mapa[chave].total += sub + (aliquota > 0 ? sub * aliquota / 100 : 0);
            mapa[chave].qtd += Number(it.quantidade) || 0;
        });
    });

    const itens = Object.values(mapa).sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome, 'pt-BR'));
    const total = itens.reduce((s, x) => s + x.total, 0);
    const resumo = { A: { total: 0, qtd: 0, produtos: 0 }, B: { total: 0, qtd: 0, produtos: 0 }, C: { total: 0, qtd: 0, produtos: 0 } };
    let acumulado = 0;
    itens.forEach(x => {
        const pct = total > 0 ? x.total / total * 100 : 0;
        const antes = acumulado;
        acumulado += pct;
        const classe = antes < 80 ? 'A' : antes < 95 ? 'B' : 'C';
        resumo[classe].total += x.total;
        resumo[classe].qtd += x.qtd;
        resumo[classe].produtos += 1;
    });
    const participacao = chave => total > 0 ? resumo[chave].total / total * 100 : 0;

    const GAP = 0.006;
    let inicio = 0;
    let arcos = '';
    ABC_FAIXAS.forEach(f => {
        const fracao = participacao(f.chave) / 100;
        if (fracao <= 0) return;
        const de = inicio + (inicio > 0 ? GAP / 2 : 0);
        const ate = inicio + fracao - (inicio + fracao < 1 ? GAP / 2 : 0);
        if (ate > de) arcos += `<path class="abc-seg abc-seg-${f.cor}" d="${abcArcPath(de, ate)}"/>`;
        inicio += fracao;
    });

    const valorCentro = Math.abs(total) >= 1000000 ? jpMoneyShort(total) : formatPrice(total);
    const aria = ABC_FAIXAS.map(f => `${f.nome}: ${formatPrice(resumo[f.chave].total)} (${participacao(f.chave).toFixed(1)}%)`).join('; ');
    const legenda = ABC_FAIXAS.map(f => {
        const r = resumo[f.chave];
        const p = participacao(f.chave);
        const itensTxt = r.produtos === 1 ? '1 produto' : r.produtos + ' produtos';
        const qtdTxt = jpInt(r.qtd) + (r.qtd === 1 ? ' item' : ' itens');
        return `<div class="abc-legend-row abc-${f.cor}">
            <span class="abc-tag">${f.chave}</span>
            <div class="abc-meta"><strong>${f.nome}</strong><small>${itensTxt} · ${qtdTxt}</small></div>
            <div class="abc-values"><strong>${formatPrice(r.total)}</strong><em>${p.toFixed(1)}%</em></div>
        </div>`;
    }).join('');

    el.innerHTML = `
        <div class="abc-dial">
            <svg viewBox="0 0 260 140" role="img" aria-label="Meia rosca da curva ABC — ${escapeHtml(aria)}">
                <title>Curva ABC — faturamento por produto</title>
                <path class="abc-track" d="${abcArcPath(0, 1)}"/>
                ${arcos}
                <text class="abc-center-label" x="130" y="80">Faturamento</text>
                <text class="abc-center-value" x="130" y="108">${escapeHtml(valorCentro)}</text>
            </svg>
        </div>
        <div class="abc-legend">${legenda}</div>
        <div class="abc-foot"><i class="fas fa-circle-info"></i> ${total > 0 ? 'A até 80% · B até 95% · C restante' : 'Nenhuma venda concluída neste período.'}</div>
    `;
}

// ---------- Base: perfil de compra, recompra e visitas ----------
// Usa o histórico completo (vendas concluídas) da linha selecionada.
const BASE_DAY = 86400000;
const BASE_STATUS = {
    recompra: { label: 'Na hora de recomprar', cls: 'recompra', icon: 'fa-rotate' },
    visita: { label: 'Precisa de visita', cls: 'visita', icon: 'fa-user-clock' },
    'em-dia': { label: 'Em dia', cls: 'em-dia', icon: 'fa-circle-check' }
};
let baseStatusFilter = 'all';

function baseInitials(nome) {
    const parts = String(nome || '?').trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || '?')[0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
}

function basePhone(cli) {
    return cli && cli.telefone ? String(cli.telefone).replace(/\D/g, '') : '';
}

function baseWhatsApp(cli, message) {
    const phone = basePhone(cli);
    return phone ? 'https://wa.me/55' + phone + '?text=' + encodeURIComponent(message) : '';
}

function baseStatusInfo(row) {
    if (row.status === 'em-dia' && row.primeira) return { label: '1ª compra', cls: 'em-dia', icon: 'fa-seedling' };
    return BASE_STATUS[row.status] || BASE_STATUS['em-dia'];
}

function baseDaysText(days) {
    if (days <= 0) return 'hoje';
    return days === 1 ? '1 dia' : days + ' dias';
}

function baseNextText(row) {
    if (!row.next) return '—';
    const diff = Math.round((row.next - Date.now()) / BASE_DAY);
    if (diff > 0) return 'em ' + (diff === 1 ? '1 dia' : diff + ' dias');
    if (diff === 0) return 'hoje';
    const atraso = -diff;
    return 'atrasada há ' + (atraso === 1 ? '1 dia' : atraso + ' dias');
}

function baseWhatsMessage(row) {
    if (row.status === 'visita') {
        const ritmo = row.avgDays ? ' Seu ritmo habitual é de aproximadamente ' + Math.round(row.avgDays) + ' dias.' : '';
        return 'Olá! Notamos que já faz ' + row.daysSince + ' dias desde sua última compra.' + ritmo + ' Queremos agendar uma visita para apresentar as novidades e novas condições.';
    }
    if (row.status === 'recompra') {
        const cat = row.topCats.length ? ' de ' + row.topCats[0].nome : '';
        return 'Olá! Pelo seu histórico de compras, já está na hora de repor seus produtos' + cat + '. Podemos preparar um orçamento com as melhores condições?';
    }
    return 'Olá! Tudo bem? Queremos saber se precisa repor algum produto. Estamos à disposição para ajudar.';
}

function baseActionText(row) {
    const top = (row.recentCats && row.recentCats.length) ? row.recentCats[0] : null;
    const catTxt = top
        ? ' Priorizar ' + top.nome + ' (' + Math.round(top.pct) + '% do valor ' + (row.recentOrders.length === 1 ? 'do último pedido' : 'dos últimos ' + row.recentOrders.length + ' pedidos') + ').'
        : '';
    if (row.status === 'visita') {
        const ritmo = row.avgDays ? ' Ritmo médio de ' + Math.round(row.avgDays) + ' dias entre compras.' : '';
        return 'Agendar visita: são ' + row.daysSince + ' dias sem compra.' + ritmo + catTxt;
    }
    if (row.status === 'recompra') {
        return 'Entrar em contato para reposição: já passou do intervalo médio' + (row.avgDays ? ' de ' + Math.round(row.avgDays) + ' dias' : '') + '.' + catTxt;
    }
    if (row.next) {
        const diff = Math.round((row.next - Date.now()) / BASE_DAY);
        const quando = diff > 0 ? 'em ' + diff + (diff === 1 ? ' dia' : ' dias') : diff === 0 ? 'para hoje' : 'atrasada há ' + (-diff) + ' dias';
        return 'Manter relacionamento. Próxima compra prevista ' + quando + '.' + catTxt;
    }
    return 'Acompanhar pós-venda e manter contato para a próxima reposição.' + catTxt;
}

function buildClientBase(group = currentChartGroup) {
    const mapa = {};
    const linha = String(group || 'java').toLowerCase();

    quotes.forEach(q => {
        if (String(q.status || '').toLowerCase() !== 'concluido') return;
        if (String(q.linha || 'java').toLowerCase() !== linha) return;
        const data = saleDate(q);
        if (!data || isNaN(data.getTime())) return;

        const cli = findQuoteClient(q);
        const email = String((cli && cli.email) || q.email || '').trim().toLowerCase();
        const nomeQ = String(q.nome_cliente || '').trim().toLowerCase();
        const chave = cli ? 'id:' + cli.id : (email ? 'email:' + email : 'nome:' + nomeQ);
        if (!chave || chave === 'nome:') return;

        if (!mapa[chave]) {
            mapa[chave] = {
                id: cli ? cli.id : null,
                nome: (cli && cli.razao_social) || q.nome_cliente || q.email || 'Cliente',
                email,
                telefone: (cli && cli.telefone) || q.telefone || '',
                cnpj: (cli && cli.cnpj) || '',
                total: 0, compras: 0, qtd: 0, dates: [], cats: {},
                orders: [], lastQuoteId: null, lastQuoteTs: 0
            };
        }
        const row = mapa[chave];
        row.total += quoteTotalWithSt(q);
        row.compras += 1;
        row.dates.push(data.getTime());
        // Guarda o orçamento concluído mais recente para abrir o PDF direto na Base.
        if (data.getTime() >= row.lastQuoteTs) {
            row.lastQuoteTs = data.getTime();
            row.lastQuoteId = q.id;
        }

        const orderCats = {};
        const orderProducts = [];
        (Array.isArray(q.itens) ? q.itens : []).forEach(it => {
            const prod = productByCode(it.codigo) || products.find(p => p.nome && p.nome === it.nome);
            const cat = String(it.categoria || (prod && prod.categoria) || 'Sem categoria');
            const sub = itemSubtotalForSt(it);
            const rate = itemIcmsRate(it);
            const valor = sub + (rate > 0 ? sub * rate / 100 : 0);
            if (!row.cats[cat]) row.cats[cat] = { nome: cat, total: 0, qtd: 0 };
            row.cats[cat].total += valor;
            row.cats[cat].qtd += Number(it.quantidade) || 0;
            row.qtd += Number(it.quantidade) || 0;
            orderCats[cat] = (orderCats[cat] || 0) + valor;
            const nomeProd = String((prod && prod.nome) || it.nome || '').trim();
            if (nomeProd && !orderProducts.some(x => x.toLowerCase() === nomeProd.toLowerCase())) orderProducts.push(nomeProd);
        });
        row.orders.push({
            id: q.id,
            codigo: q.codigo_cliente || '',
            ts: data.getTime(),
            total: quoteTotalWithSt(q),
            cats: orderCats,
            produtos: orderProducts,
            itens: (Array.isArray(q.itens) ? q.itens.length : 0)
        });
    });

    const agora = Date.now();
    return Object.values(mapa).map(row => {
        row.dates.sort((a, b) => a - b);
        let soma = 0, intervalos = 0;
        for (let i = 1; i < row.dates.length; i++) {
            const gap = (row.dates[i] - row.dates[i - 1]) / BASE_DAY;
            if (gap > 0) { soma += gap; intervalos += 1; }
        }
        const avgDays = intervalos ? soma / intervalos : null;
        const last = row.dates[row.dates.length - 1];
        const daysSince = Math.max(0, Math.floor((agora - last) / BASE_DAY));
        const ratio = avgDays ? daysSince / avgDays : null;
        let status = 'em-dia';
        if (!avgDays) {
            if (daysSince >= 45) status = 'visita';
        } else if (ratio >= 2) {
            status = 'visita';
        } else if (ratio >= 1) {
            status = 'recompra';
        }
        const cats = Object.values(row.cats).sort((a, b) => b.total - a.total);
        row.orders.sort((a, b) => b.ts - a.ts);
        row.orders = row.orders.slice(0, 8);
        const recentOrders = row.orders.slice(0, 5);
        const recentMap = {};
        recentOrders.forEach(o => {
            Object.keys(o.cats || {}).forEach(cat => {
                if (!recentMap[cat]) recentMap[cat] = { total: 0, pedidos: 0 };
                recentMap[cat].total += o.cats[cat];
                recentMap[cat].pedidos += 1;
            });
        });
        const recentTotal = Object.values(recentMap).reduce((s, x) => s + x.total, 0);
        const recentCats = Object.entries(recentMap).map(([nome, x]) => ({
            nome, total: x.total, pedidos: x.pedidos,
            pct: recentTotal ? x.total / recentTotal * 100 : 0,
            pctPedidos: recentOrders.length ? x.pedidos / recentOrders.length * 100 : 0
        })).sort((a, b) => b.total - a.total);
        return Object.assign(row, {
            avgDays, last, daysSince, ratio, status,
            primeira: row.compras < 2,
            ticket: row.compras ? row.total / row.compras : 0,
            cats, topCats: cats.slice(0, 3), recentOrders, recentCats,
            next: avgDays ? last + avgDays * BASE_DAY : null
        });
    }).sort((a, b) => {
        const ordem = { visita: 0, recompra: 1, 'em-dia': 2 };
        return (ordem[a.status] - ordem[b.status])
            || ((b.ratio || 0) - (a.ratio || 0))
            || (b.total - a.total);
    });
}

function baseSummary(rows) {
    const total = rows.reduce((s, r) => s + r.total, 0);
    const compras = rows.reduce((s, r) => s + r.compras, 0);
    const intervalos = rows.filter(r => r.avgDays).map(r => r.avgDays);
    return {
        clientes: rows.length,
        compras,
        total,
        ticket: compras ? total / compras : 0,
        avgGeral: intervalos.length ? intervalos.reduce((s, x) => s + x, 0) / intervalos.length : null,
        recompra: rows.filter(r => r.status === 'recompra'),
        visita: rows.filter(r => r.status === 'visita'),
        emDia: rows.filter(r => r.status === 'em-dia')
    };
}

function baseKpisHtml(s) {
    return `
        <div class="base-kpi k-base"><span class="l"><i class="fas fa-users"></i>Base ativa</span><strong class="n">${jpInt(s.clientes)}</strong><span class="s">clientes com compra concluída</span></div>
        <div class="base-kpi k-recompra"><span class="l"><i class="fas fa-rotate"></i>Na hora de recomprar</span><strong class="n">${jpInt(s.recompra.length)}</strong><span class="s">passaram do intervalo médio</span></div>
        <div class="base-kpi k-visita"><span class="l"><i class="fas fa-user-clock"></i>Para visitar</span><strong class="n">${jpInt(s.visita.length)}</strong><span class="s">2× o intervalo ou 45+ dias</span></div>
        <div class="base-kpi k-emdia"><span class="l"><i class="fas fa-circle-check"></i>Em dia</span><strong class="n">${jpInt(s.emDia.length)}</strong><span class="s">dentro do ritmo de compra</span></div>
        <div class="base-kpi k-ticket"><span class="l"><i class="fas fa-receipt"></i>Ticket médio</span><strong class="n">${formatPrice(s.ticket)}</strong><span class="s">${s.avgGeral ? 'recompra a cada ~' + Math.round(s.avgGeral) + ' dias' : 'sem histórico de intervalo'}</span></div>
    `;
}

function baseCatsHtml(row) {
    if (!row.topCats.length) return '<span class="base-cat">Sem categoria</span>';
    return row.topCats.map(c => {
        const pct = row.total > 0 ? c.total / row.total * 100 : 0;
        return `<span class="base-cat" title="${escapeHtml(jpInt(c.qtd))} itens">${escapeHtml(c.nome)} <em>${pct.toFixed(0)}%</em></span>`;
    }).join('');
}

// Tom aprovado pelo dono: pessoal e próximo, como pessoa falando com pessoa.
// Evitar linguagem corporativa. Sempre citar o último pedido/produtos e a
// entrega em breve na cidade do cliente. Ver AGENTS.md (Tom de comunicação).
function baseTemplateMessage(row, city) {
    const lastOrder = (row.recentOrders && row.recentOrders.length) ? row.recentOrders[0] : null;
    let prods = (lastOrder && Array.isArray(lastOrder.produtos) && lastOrder.produtos.length)
        ? lastOrder.produtos.slice(0, 5)
        : [];
    if (!prods.length && row.topCats && row.topCats.length) prods = row.topCats.slice(0, 2).map(c => c.nome);
    let prodTxt = '';
    if (prods.length === 1) prodTxt = prods[0];
    else if (prods.length > 1) prodTxt = prods.slice(0, -1).join(', ') + ' e ' + prods[prods.length - 1];

    const dataTxt = lastOrder ? new Date(lastOrder.ts).toLocaleDateString('pt-BR') : '';
    const pedTxt = lastOrder && lastOrder.codigo ? ' (pedido nº ' + lastOrder.codigo + ')' : '';
    const cidade = String(city || '').trim() || 'sua cidade';

    const linhas = [];
    linhas.push('Olá! Tudo bem? Aqui é da equipe Java Distribuidora. 😊');
    linhas.push('');
    if (lastOrder) {
        linhas.push('Estamos passando para saber como você está e como anda o estoque por aí. No seu último pedido com a gente' +
            (dataTxt ? ', em ' + dataTxt : '') + pedTxt + (prodTxt ? ', você levou ' + prodTxt : '') + '.');
    } else {
        linhas.push('Estamos passando para saber como você está e como anda o estoque por aí.');
    }
    linhas.push('');
    linhas.push('Como estão esses itens? Se precisar repor, já deixo tudo separado com as condições atualizadas para você.');
    linhas.push('');
    linhas.push('E já aproveito para avisar: teremos entrega em breve em ' + cidade + '. Se quiser, já programo seu pedido para essa rota.');
    linhas.push('');
    linhas.push('Fico à disposição por aqui. Um abraço!');
    linhas.push('');
    linhas.push('Se quiser, dá para comprar direto pelo site: www.javadistribuidora.com.br');
    return linhas.join('\n');
}

function openBaseTemplate(idx) {
    const row = (window.__baseList || [])[Number(idx)];
    if (!row) return;
    window.__tplRow = row;
    const modal = document.getElementById('baseTemplateModal');
    if (!modal) return;
    let savedCity = '';
    try { savedCity = localStorage.getItem('jv2_tpl_city') || ''; } catch (e) {}
    const sub = document.getElementById('baseTplSubtitle');
    if (sub) {
        const last = row.recentOrders && row.recentOrders[0];
        sub.textContent = row.nome + (last ? ' · último pedido em ' + new Date(last.ts).toLocaleDateString('pt-BR') : '');
    }
    const cityInput = document.getElementById('baseTplCity');
    if (cityInput) cityInput.value = savedCity;
    regenerateBaseTemplate();
    const phoneBtn = document.getElementById('baseTplWhats');
    if (phoneBtn) phoneBtn.style.display = basePhone(row) ? '' : 'none';
    modal.classList.add('open');
    setTimeout(() => { const t = document.getElementById('baseTplMessage'); if (t) { t.focus(); t.setSelectionRange(0, 0); } }, 60);
}

function closeBaseTemplate() {
    const modal = document.getElementById('baseTemplateModal');
    if (modal) modal.classList.remove('open');
    window.__tplRow = null;
}

function regenerateBaseTemplate() {
    const row = window.__tplRow;
    if (!row) return;
    const cityInput = document.getElementById('baseTplCity');
    const city = cityInput ? cityInput.value : '';
    try { localStorage.setItem('jv2_tpl_city', String(city || '').trim()); } catch (e) {}
    const area = document.getElementById('baseTplMessage');
    if (area) area.value = baseTemplateMessage(row, city);
}

function baseTemplateText() {
    const area = document.getElementById('baseTplMessage');
    return area ? String(area.value || '') : '';
}

function copyBaseTemplateMessage() {
    const text = baseTemplateText();
    if (!text.trim()) return;
    const done = () => toast('Mensagem copiada. Agora é só colar no WhatsApp.');
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopyTemplate(text, done));
    } else {
        fallbackCopyTemplate(text, done);
    }
}

function fallbackCopyTemplate(text, done) {
    const area = document.getElementById('baseTplMessage');
    try {
        if (area) { area.focus(); area.select(); }
        const ok = document.execCommand && document.execCommand('copy');
        if (ok) done();
        else toast('Não foi possível copiar automaticamente. Selecione o texto e copie.', true);
    } catch (e) {
        toast('Não foi possível copiar automaticamente. Selecione o texto e copie.', true);
    }
}

function openBaseTemplateWhatsApp() {
    const row = window.__tplRow;
    if (!row) return;
    const text = baseTemplateText();
    const url = baseWhatsApp(row, text);
    if (!url) { toast('Cliente sem telefone cadastrado.', true); return; }
    window.open(url, '_blank', 'noopener');
}

function baseCardHtml(row, idx) {
    const st = baseStatusInfo(row);
    const meta = [];
    if (row.email) meta.push(`<span><i class="fas fa-envelope"></i>${escapeHtml(row.email)}</span>`);
    if (row.cnpj) meta.push(`<span><i class="fas fa-building"></i>${escapeHtml(formatCnpj(row.cnpj))}</span>`);
    if (row.telefone) meta.push(`<span><i class="fas fa-phone"></i>${escapeHtml(row.telefone)}</span>`);
    const wa = baseWhatsApp(row, baseWhatsMessage(row));
    return `<article class="base-card is-${st.cls}">
        <div class="base-card-top">
            <div class="base-avatar">${escapeHtml(baseInitials(row.nome))}</div>
            <div class="base-id">
                <div class="base-name">${escapeHtml(row.nome)} <span class="base-badge is-${st.cls}"><i class="fas ${st.icon}"></i>${st.label}</span></div>
                <div class="base-meta">${meta.join('') || '<span>Sem contato cadastrado</span>'}</div>
            </div>
            <div class="base-ticket"><span>Ticket médio</span><strong>${formatPrice(row.ticket)}</strong></div>
        </div>
        <div class="base-stats">
            <div class="base-stat"><span>Compras</span><b>${jpInt(row.compras)}</b></div>
            <div class="base-stat"><span>Última compra</span><b>há ${baseDaysText(row.daysSince)}</b></div>
            <div class="base-stat"><span>Média entre compras</span><b>${row.avgDays ? Math.round(row.avgDays) + ' dias' : '—'}</b></div>
            <div class="base-stat"><span>Próxima prevista</span><b>${baseNextText(row)}</b></div>
        </div>
        <div class="base-cats"><span class="base-cats-label">Mais compradas</span>${baseCatsHtml(row)}</div>
        <div class="base-actions">${row.lastQuoteId ? `<button type="button" class="btn btn-ghost btn-sm" onclick="downloadQuotePDF('${String(row.lastQuoteId)}')" title="Abrir o PDF do último pedido"><i class="fas fa-file-pdf"></i> Ver último pedido</button>` : ''}<button type="button" class="btn btn-ghost btn-sm" onclick="openBaseTemplate(${idx})" title="Mensagem de reaproximação pronta para copiar no WhatsApp"><i class="fas fa-comment-dots"></i> Template</button>${wa ? `<a class="btn btn-primary btn-sm" href="${wa}" target="_blank" rel="noopener"><i class="fab fa-whatsapp"></i> WhatsApp</a>` : '<span class="base-no-contact"><i class="fas fa-phone-slash"></i> Sem telefone</span>'}</div>
    </article>`;
}

function renderBase() {
    const rows = buildClientBase();
    const summary = baseSummary(rows);
    const kpis = document.getElementById('baseKpis');
    if (kpis) kpis.innerHTML = baseKpisHtml(summary);
    const sub = document.getElementById('baseSubtitle');
    if (sub) sub.textContent = 'Histórico completo · Linha ' + (GROUP_LABELS[currentChartGroup] || 'Java') + ' · ' + rows.length + (rows.length === 1 ? ' cliente' : ' clientes');
    renderBaseList(rows);
}

function filterBaseRows(rows) {
    if (!rows) rows = buildClientBase();
    const search = String((document.getElementById('baseSearch') || {}).value || '').trim().toLowerCase();
    const digits = search.replace(/\D/g, '');
    let list = rows;
    if (baseStatusFilter !== 'all') list = list.filter(r => r.status === baseStatusFilter);
    if (search) {
        list = list.filter(r => {
            const alvo = [r.nome, r.email, r.cnpj, r.telefone].join(' ').toLowerCase();
            return alvo.includes(search)
                || (digits && String(r.cnpj || '').replace(/\D/g, '').includes(digits))
                || (digits && String(r.telefone || '').replace(/\D/g, '').includes(digits))
                || r.cats.some(c => c.nome.toLowerCase().includes(search));
        });
    }
    return list;
}

function renderBaseList(rows) {
    const el = document.getElementById('baseList');
    if (!el) return;
    const list = filterBaseRows(rows);
    if (!list.length) {
        el.innerHTML = '<div class="base-empty"><i class="fas fa-users"></i><p>Nenhum cliente encontrado com esse filtro.</p></div>';
        return;
    }
    window.__baseList = list;
    el.innerHTML = list.map((r, i) => baseCardHtml(r, i)).join('');
}

function downloadBaseReportPDF() {
    try {
        toast('Gerando relatório da Base...');
        if (!window.jspdf || !window.jspdf.jsPDF) { toast('Biblioteca de PDF não carregada (verifique a conexão).', true); return; }
        const rows = filterBaseRows();
        if (!rows.length) { toast('Nenhum cliente para incluir no relatório.', true); return; }

        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ unit: 'mm', format: 'a4' });
        const pageW = 210, pageH = 297, margin = 14, width = pageW - margin * 2;
        const pk = [242, 47, 227], pu = [176, 42, 224], dp = [91, 35, 153], ink = [31, 26, 46];
        const muted = [107, 107, 120], cardBg = [248, 245, 254], cardLine = [228, 214, 249];
        const zebra = [250, 247, 254], rowLine = [238, 230, 251], codeGray = [141, 138, 160];
        const statusMeta = {
            'visita': { label: 'Precisa de visita', color: [217, 119, 6] },
            'recompra': { label: 'Na hora de recomprar', color: [109, 61, 240] },
            'em-dia': { label: 'Em dia', color: [22, 163, 74] }
        };
        const lineLabel = GROUP_LABELS[currentChartGroup] || 'Java';
        const now = new Date();
        const dateStr = now.toLocaleDateString('pt-BR');
        const timeStr = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        const filterLabels = { all: 'Todos os clientes', recompra: 'Na hora de recomprar', visita: 'Para visitar', 'em-dia': 'Em dia' };
        const searchVal = String((document.getElementById('baseSearch') || {}).value || '').trim();
        const scopeLabel = 'Filtro: ' + (filterLabels[baseStatusFilter] || 'Todos os clientes') + (searchVal ? '  •  Busca: "' + searchVal + '"' : '');

        const hGrad = (gx, gy, gw, gh, stops, steps) => {
            steps = steps || 50;
            const colorAt = t0 => {
                let i = 0;
                while (i < stops.length - 2 && t0 > stops[i + 1][0]) i++;
                const a = stops[i], b = stops[i + 1];
                const f = Math.max(0, Math.min(1, (t0 - a[0]) / ((b[0] - a[0]) || 1)));
                return [0, 1, 2].map(k => Math.round(a[1][k] + (b[1][k] - a[1][k]) * f));
            };
            for (let k = 0; k < steps; k++) {
                const t0 = k / steps, t1 = (k + 1) / steps;
                const c = colorAt((t0 + t1) / 2);
                doc.setFillColor(c[0], c[1], c[2]);
                doc.rect(gx + gw * t0, gy, gw * (t1 - t0) + 0.25, gh, 'F');
            }
        };
        const fit = (text, maxW, size, bold) => {
            doc.setFont('helvetica', bold ? 'bold' : 'normal');
            doc.setFontSize(size);
            let s = String(text == null ? '' : text);
            if (doc.getTextWidth(s) <= maxW) return s;
            while (s.length > 1 && doc.getTextWidth(s + '…') > maxW) s = s.slice(0, -1);
            return s + '…';
        };
        const money = v => formatPrice(Number(v) || 0);
        const phoneFmt = v => {
            const d = String(v || '').replace(/\D/g, '');
            if (d.length === 11) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7);
            if (d.length === 10) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 6) + '-' + d.slice(6);
            return String(v || '');
        };
        const fmtDate = ts => new Date(ts).toLocaleDateString('pt-BR');
        const drawBar = (x, by, w, h, pct, color) => {
            doc.setFillColor(cardBg[0], cardBg[1], cardBg[2]);
            doc.roundedRect(x, by, w, h, h / 2, h / 2, 'F');
            const fw = Math.max(1.2, w * Math.max(0, Math.min(1, (Number(pct) || 0) / 100)));
            doc.setFillColor(color[0], color[1], color[2]);
            doc.roundedRect(x, by, fw, h, h / 2, h / 2, 'F');
        };

        let y = 0;
        const newClientPage = () => {
            doc.addPage();
            hGrad(0, 0, pageW, 4.5, [[0, dp], [0.5, pu], [1, pk]], 40);
            doc.setFont('helvetica', 'bold'); doc.setFontSize(7); doc.setTextColor(dp[0], dp[1], dp[2]);
            doc.text('RELATÓRIO DA BASE  •  LINHA ' + lineLabel.toUpperCase() + '  •  ' + dateStr, margin, 11);
            doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.4);
            doc.line(margin, 13.5, pageW - margin, 13.5);
            y = 20;
        };
        const ensure = h => { if (y + h > 277) newClientPage(); };
        const sectionTitle = label => {
            ensure(11);
            doc.setFillColor(dp[0], dp[1], dp[2]);
            doc.roundedRect(margin, y + 1, 2.2, 4.2, 1.1, 1.1, 'F');
            doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(dp[0], dp[1], dp[2]);
            doc.text(label, margin + 4.5, y + 4.4);
            doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.3);
            doc.line(margin, y + 6.5, pageW - margin, y + 6.5);
            y += 9;
        };
        const kpiBox = (x, by, w, h, label, value, sub, valueSize) => {
            doc.setFillColor(cardBg[0], cardBg[1], cardBg[2]);
            doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.3);
            doc.roundedRect(x, by, w, h, 2.2, 2.2, 'FD');
            doc.setFillColor(dp[0], dp[1], dp[2]);
            doc.roundedRect(x, by, 1.2, h, 0.6, 0.6, 'F');
            doc.setFont('helvetica', 'bold'); doc.setFontSize(6.3); doc.setTextColor(muted[0], muted[1], muted[2]);
            doc.text(fit(label.toUpperCase(), w - 7, 6.3, true), x + 4, by + 4.6);
            doc.setFont('helvetica', 'bold'); doc.setFontSize(valueSize || 12); doc.setTextColor(ink[0], ink[1], ink[2]);
            doc.text(fit(value, w - 7, valueSize || 12, true), x + 4, by + 11.8);
            if (sub) {
                doc.setFont('helvetica', 'normal'); doc.setFontSize(6.3); doc.setTextColor(muted[0], muted[1], muted[2]);
                doc.text(fit(sub, w - 7, 6.3, false), x + 4, by + 16.8);
            }
        };

        // ---------- página de resumo ----------
        hGrad(0, 0, pageW, 7, [[0, dp], [0.5, pu], [1, pk]], 60);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.setTextColor(dp[0], dp[1], dp[2]);
        doc.text('RELATÓRIO DA BASE', margin, 24);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(ink[0], ink[1], ink[2]);
        doc.text('Clientes com compra concluída  ·  Linha ' + lineLabel, margin, 31);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(muted[0], muted[1], muted[2]);
        doc.text('Gerado em ' + dateStr + ' às ' + timeStr, pageW - margin, 24, { align: 'right' });
        doc.text(scopeLabel, pageW - margin, 29, { align: 'right' });
        doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.4);
        doc.line(margin, 35, pageW - margin, 35);
        y = 42;

        sectionTitle('VISÃO GERAL');
        const s = baseSummary(rows);
        const gap = 4, kpiCols = 4;
        const kpiW = (width - gap * (kpiCols - 1)) / kpiCols, kpiH = 20;
        const kpis = [
            ['Base ativa', String(s.clientes), 'clientes com compra concluída'],
            ['Compras', jpInt(s.compras), 'pedidos concluídos'],
            ['Faturamento', money(s.total), 'total com ICMS-ST'],
            ['Ticket médio', money(s.ticket), 'por pedido concluído'],
            ['Recompra média', s.avgGeral ? Math.round(s.avgGeral) + ' dias' : '—', 'intervalo entre compras'],
            ['Na hora de recomprar', String(s.recompra.length), 'passaram do intervalo médio'],
            ['Para visitar', String(s.visita.length), '2× o intervalo ou 45+ dias'],
            ['Em dia', String(s.emDia.length), 'dentro do ritmo de compra']
        ];
        kpis.forEach((k, i) => {
            const col = i % kpiCols, lin = Math.floor(i / kpiCols);
            kpiBox(margin + col * (kpiW + gap), y + lin * (kpiH + gap), kpiW, kpiH, k[0], k[1], k[2], 12);
        });
        y += 2 * (kpiH + gap) + 3;

        sectionTitle('PRIORIDADES DE AÇÃO');
        const priority = rows.slice(0, 8);
        const pcols = [
            { key: 'nome', label: 'CLIENTE', w: width * 0.36, align: 'left', bold: true },
            { key: 'status', label: 'STATUS', w: width * 0.18, align: 'left' },
            { key: 'days', label: 'DIAS SEM COMPRA', w: width * 0.13, align: 'right' },
            { key: 'cat', label: 'CATEGORIA (ÚLTIMOS PEDIDOS)', w: width * 0.23, align: 'left' },
            { key: 'pct', label: '%', w: width * 0.10, align: 'right' }
        ];
        doc.setFillColor(dp[0], dp[1], dp[2]);
        doc.roundedRect(margin, y, width, 7, 1.5, 1.5, 'F');
        let px = margin;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(6.5); doc.setTextColor(255, 255, 255);
        pcols.forEach(c => {
            const tx = c.align === 'right' ? px + c.w - 1.8 : px + 1.8;
            doc.text(c.label, tx, y + 4.6, { align: c.align });
            px += c.w;
        });
        y += 7;
        const pRowH = 8;
        priority.forEach((r, idx) => {
            if (idx % 2 === 0) { doc.setFillColor(zebra[0], zebra[1], zebra[2]); doc.rect(margin, y, width, pRowH, 'F'); }
            const top = r.recentCats && r.recentCats[0];
            const vals = {
                nome: fit(r.nome, pcols[0].w - 3.6, 7, true),
                status: (statusMeta[r.status] || statusMeta['em-dia']).label,
                days: String(r.daysSince),
                cat: top ? fit(top.nome, pcols[3].w - 3.6, 7, false) : '—',
                pct: top ? Math.round(top.pct) + '%' : '—'
            };
            let cx = margin;
            pcols.forEach(c => {
                const tx = c.align === 'right' ? cx + c.w - 1.8 : cx + 1.8;
                doc.setFont('helvetica', c.bold ? 'bold' : 'normal'); doc.setFontSize(7);
                doc.setTextColor(ink[0], ink[1], ink[2]);
                if (c.key === 'status') { doc.setFont('helvetica', 'bold'); const sc = (statusMeta[r.status] || statusMeta['em-dia']).color; doc.setTextColor(sc[0], sc[1], sc[2]); }
                doc.text(vals[c.key], tx, y + 5.2, { align: c.align });
                cx += c.w;
            });
            y += pRowH;
        });
        if (rows.length > priority.length) {
            doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(muted[0], muted[1], muted[2]);
            doc.text('+ ' + (rows.length - priority.length) + ' clientes detalhados individualmente nas próximas páginas.', margin, y + 4);
            y += 8;
        }

        sectionTitle('COMO LER ESTE RELATÓRIO');
        const notes = [
            'Dias sem compra: tempo desde a última venda concluída. Recompra = passou do intervalo médio; visita = 2× o intervalo ou 45+ dias sem comprar.',
            'Categorias: participação no valor dos últimos 5 pedidos concluídos. A barra e o % mostram onde o cliente concentra as compras.',
            'Ação sugerida: considera o status atual e a categoria de maior participação para orientar o contato.'
        ];
        doc.setFont('helvetica', 'normal'); doc.setFontSize(7.3); doc.setTextColor(muted[0], muted[1], muted[2]);
        notes.forEach(n => {
            doc.splitTextToSize(n, width).forEach(ln => { doc.text(ln, margin, y); y += 3.8; });
            y += 1.5;
        });

        // ---------- uma página detalhada por cliente ----------
        rows.forEach(row => {
            newClientPage();
            const meta = statusMeta[row.status] || statusMeta['em-dia'];
            const top = row.recentCats && row.recentCats[0] ? row.recentCats[0] : null;
            const lastOrder = row.recentOrders && row.recentOrders[0] ? row.recentOrders[0] : null;

            doc.setFont('helvetica', 'bold'); doc.setFontSize(7);
            const badgeW = doc.getTextWidth(meta.label) + 8;
            const badgeX = pageW - margin - badgeW;
            doc.setFillColor(meta.color[0], meta.color[1], meta.color[2]);
            doc.roundedRect(badgeX, y, badgeW, 6.5, 3.2, 3.2, 'F');
            doc.setTextColor(255, 255, 255);
            doc.text(meta.label, badgeX + badgeW / 2, y + 4.3, { align: 'center' });
            doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(ink[0], ink[1], ink[2]);
            doc.text(fit(row.nome, width - badgeW - 8, 16, true), margin, y + 5.5);
            y += 9;

            const contato = [];
            if (row.cnpj) contato.push('CNPJ ' + formatCnpj(row.cnpj));
            if (row.telefone) contato.push(phoneFmt(row.telefone));
            if (row.email) contato.push(row.email);
            doc.setFont('helvetica', 'normal'); doc.setFontSize(7.8); doc.setTextColor(muted[0], muted[1], muted[2]);
            doc.text(fit(contato.join('  •  ') || 'Sem contato cadastrado', width, 7.8, false), margin, y + 3.5);
            y += 7;
            doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.4);
            doc.line(margin, y, pageW - margin, y);
            y += 6;

            const boxW = (width - gap * 3) / 4, boxH = 21;
            const boxes1 = [
                ['Dias sem compra', String(row.daysSince), 'Última compra em ' + fmtDate(row.last)],
                ['Compras concluídas', String(row.compras), 'Total comprado ' + money(row.total)],
                ['Ticket médio', money(row.ticket), 'Por pedido concluído'],
                ['Média entre compras', row.avgDays ? Math.round(row.avgDays) + ' dias' : '—', 'Ritmo histórico']
            ];
            boxes1.forEach((b, i) => kpiBox(margin + i * (boxW + gap), y, boxW, boxH, b[0], b[1], b[2], 12));
            y += boxH + gap;

            const boxes2 = [
                ['Próxima prevista', row.next ? fmtDate(row.next) : '—', row.next ? baseNextText(row) : 'sem intervalo consistente'],
                ['Categoria destaque', top ? top.nome : '—', top ? Math.round(top.pct) + '% ' + (row.recentOrders.length === 1 ? 'do último pedido' : 'dos últimos ' + row.recentOrders.length + ' pedidos') : 'sem itens nos pedidos'],
                ['Último pedido', lastOrder ? money(lastOrder.total) : money(row.total), lastOrder ? fmtDate(lastOrder.ts) + (lastOrder.codigo ? ' · Pedido ' + lastOrder.codigo : '') : '—'],
                ['Primeira compra', fmtDate(row.dates[0]), 'Cliente há ' + Math.max(0, Math.floor((Date.now() - row.dates[0]) / BASE_DAY)) + ' dias']
            ];
            boxes2.forEach((b, i) => kpiBox(margin + i * (boxW + gap), y, boxW, boxH, b[0], b[1], b[2], b[0] === 'Categoria destaque' ? 10 : 12));
            y += boxH + 3;

            const nRec = row.recentOrders.length;
            sectionTitle(nRec === 1 ? 'CATEGORIA NO ÚLTIMO PEDIDO' : 'CATEGORIAS NOS ÚLTIMOS ' + nRec + ' PEDIDOS');
            if (!row.recentCats.length) {
                doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(muted[0], muted[1], muted[2]);
                doc.text('Sem itens categorizados nos pedidos recentes.', margin, y);
                y += 8;
            } else {
                row.recentCats.slice(0, 6).forEach((c, ci) => {
                    const catRowH = 12;
                    ensure(catRowH);
                    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(ink[0], ink[1], ink[2]);
                    doc.text(fit(c.nome, width * 0.66, 8.5, true), margin, y + 3.2);
                    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(dp[0], dp[1], dp[2]);
                    doc.text(Math.round(c.pct) + '%', pageW - margin, y + 3.2, { align: 'right' });
                    drawBar(margin, y + 5.4, width, 2.2, c.pct, ci === 0 ? pk : pu);
                    doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5); doc.setTextColor(muted[0], muted[1], muted[2]);
                    doc.text(money(c.total) + '  ·  ' + c.pedidos + ' de ' + nRec + ' pedido' + (nRec === 1 ? '' : 's'), margin, y + 10.6);
                    y += catRowH;
                });
            }
            y += 1;

            sectionTitle('ÚLTIMOS PEDIDOS');
            const ocols = [
                { key: 'data', label: 'DATA', w: width * 0.18, align: 'left' },
                { key: 'pedido', label: 'PEDIDO', w: width * 0.22, align: 'left' },
                { key: 'itens', label: 'ITENS', w: width * 0.12, align: 'right' },
                { key: 'total', label: 'TOTAL', w: width * 0.20, align: 'right' },
                { key: 'cat', label: 'CATEGORIA PRINCIPAL', w: width * 0.28, align: 'left' }
            ];
            if (!row.recentOrders.length) {
                doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(muted[0], muted[1], muted[2]);
                doc.text('Nenhum pedido concluído encontrado.', margin, y);
                y += 8;
            } else {
                doc.setFillColor(cardBg[0], cardBg[1], cardBg[2]);
                doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.3);
                doc.roundedRect(margin, y, width, 7, 1.5, 1.5, 'FD');
                let ox = margin;
                doc.setFont('helvetica', 'bold'); doc.setFontSize(6.5); doc.setTextColor(dp[0], dp[1], dp[2]);
                ocols.forEach(c => {
                    const tx = c.align === 'right' ? ox + c.w - 1.8 : ox + 1.8;
                    doc.text(c.label, tx, y + 4.6, { align: c.align });
                    ox += c.w;
                });
                y += 7;
                row.recentOrders.slice(0, 5).forEach((o, oi) => {
                    const oRowH = 9;
                    ensure(oRowH);
                    if (oi % 2 === 0) { doc.setFillColor(zebra[0], zebra[1], zebra[2]); doc.rect(margin, y, width, oRowH, 'F'); }
                    const catEntries = Object.entries(o.cats || {}).sort((a, b) => b[1] - a[1]);
                    const catTotal = catEntries.reduce((sum, [, v]) => sum + v, 0);
                    const mainCat = catEntries.length ? catEntries[0][0] + ' · ' + (catTotal > 0 ? Math.round(catEntries[0][1] / catTotal * 100) : 0) + '%' : '—';
                    const vals = {
                        data: fmtDate(o.ts),
                        pedido: o.codigo ? 'Nº ' + o.codigo : String(o.id || '—'),
                        itens: String(o.itens || 0),
                        total: money(o.total),
                        cat: mainCat
                    };
                    let cx = margin;
                    ocols.forEach(c => {
                        const tx = c.align === 'right' ? cx + c.w - 1.8 : cx + 1.8;
                        doc.setFont('helvetica', c.key === 'total' ? 'bold' : 'normal'); doc.setFontSize(7.3); doc.setTextColor(ink[0], ink[1], ink[2]);
                        doc.text(fit(vals[c.key], c.w - 3.6, 7.3, c.key === 'total'), tx, y + 5.7, { align: c.align });
                        cx += c.w;
                    });
                    y += oRowH;
                });
            }
            y += 4;

            const action = baseActionText(row);
            doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
            const actionLines = doc.splitTextToSize(action, width - 10);
            const actionH = Math.max(17, actionLines.length * 4.2 + 10);
            ensure(actionH);
            doc.setFillColor(cardBg[0], cardBg[1], cardBg[2]);
            doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.3);
            doc.roundedRect(margin, y, width, actionH, 2.5, 2.5, 'FD');
            doc.setFillColor(meta.color[0], meta.color[1], meta.color[2]);
            doc.roundedRect(margin, y, 1.5, actionH, 0.75, 0.75, 'F');
            doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(meta.color[0], meta.color[1], meta.color[2]);
            doc.text('AÇÃO SUGERIDA', margin + 5, y + 6);
            doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(ink[0], ink[1], ink[2]);
            actionLines.forEach((ln, i) => doc.text(ln, margin + 5, y + 12 + i * 4.2));
            y += actionH + 4;

            const phoneDigits = String(row.telefone || '').replace(/\D/g, '');
            if (phoneDigits) {
                ensure(6);
                doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(dp[0], dp[1], dp[2]);
                doc.textWithLink('Abrir conversa no WhatsApp', margin, y, { url: 'https://wa.me/55' + phoneDigits });
                y += 5;
            }
        });

        // ---------- rodapé em todas as páginas ----------
        const totalPages = doc.internal.getNumberOfPages();
        for (let i = 1; i <= totalPages; i++) {
            doc.setPage(i);
            doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.4);
            doc.line(margin, 286, pageW - margin, 286);
            doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(dp[0], dp[1], dp[2]);
            doc.text('Java Distribuidora', margin, 291);
            doc.setFont('helvetica', 'normal'); doc.setTextColor(codeGray[0], codeGray[1], codeGray[2]);
            doc.text('  •  Relatório da Base — Linha ' + lineLabel, margin + 29, 291);
            doc.text('Página ' + i + '/' + totalPages, pageW - margin, 291, { align: 'right' });
        }

        const fileName = 'Relatorio_Base_' + lineLabel + '_' + now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0') + '.pdf';
        doc.setProperties({ title: 'Relatório da Base — Linha ' + lineLabel });
        const blobUrl = URL.createObjectURL(doc.output('blob'));
        let win = null;
        try { win = window.open(blobUrl, '_blank'); } catch (e) { win = null; }
        if (win) {
            setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
            toast('Relatório gerado com ' + rows.length + ' cliente' + (rows.length === 1 ? '' : 's') + '.');
        } else {
            URL.revokeObjectURL(blobUrl);
            doc.save(fileName);
            toast('Relatório baixado com ' + rows.length + ' cliente' + (rows.length === 1 ? '' : 's') + '.');
        }
    } catch (e) {
        console.error('Base report PDF error:', e);
        toast('Erro ao gerar relatório: ' + (e && e.message ? e.message : e), true);
    }
}

function baseMiniHtml(row) {
    const cat = row.topCats.length ? row.topCats[0] : null;
    const catTxt = cat ? escapeHtml(cat.nome) + ' · ' + (row.total > 0 ? Math.round(cat.total / row.total * 100) : 0) + '% do faturamento' : 'Sem categoria';
    const ritmo = row.avgDays ? 'compra a cada ~' + Math.round(row.avgDays) + ' d' : 'primeira compra';
    return `<div class="base-mini">
        <div class="base-mini-top"><strong>${escapeHtml(row.nome)}</strong><em>há ${baseDaysText(row.daysSince)}</em></div>
        <div class="base-mini-meta">ticket <b>${formatPrice(row.ticket)}</b> · ${ritmo}${row.next ? ' · recompra ' + baseNextText(row) : ''}</div>
        <div class="base-mini-cats">${catTxt}</div>
    </div>`;
}

function renderBaseOverview() {
    if (!document.getElementById('baseDash')) return;
    const rows = buildClientBase();
    const s = baseSummary(rows);
    const title = document.getElementById('baseDashTitle');
    if (title) title.innerHTML = '<i class="fas fa-people-group"></i> Base — Recompra e Visitas — ' + (GROUP_LABELS[currentChartGroup] || 'Java');
    const sub = document.getElementById('baseDashSub');
    if (sub) sub.textContent = 'Histórico completo · ' + rows.length + (rows.length === 1 ? ' cliente comprador' : ' clientes compradores') + (s.avgGeral ? ' · recompra média de ' + Math.round(s.avgGeral) + ' dias' : '');
    const kpis = document.getElementById('baseDashKpis');
    if (kpis) kpis.innerHTML = baseKpisHtml(s);
    const rc = document.getElementById('baseDashRecompraCount');
    const vc = document.getElementById('baseDashVisitaCount');
    if (rc) rc.textContent = s.recompra.length;
    if (vc) vc.textContent = s.visita.length;
    const recompraEl = document.getElementById('baseDashRecompra');
    const visitaEl = document.getElementById('baseDashVisita');
    if (recompraEl) recompraEl.innerHTML = s.recompra.length
        ? s.recompra.slice(0, 5).map(baseMiniHtml).join('')
        : '<div class="base-mini-empty"><i class="fas fa-check-circle"></i> Nenhum cliente passou do intervalo médio agora.</div>';
    if (visitaEl) visitaEl.innerHTML = s.visita.length
        ? s.visita.slice(0, 5).map(baseMiniHtml).join('')
        : '<div class="base-mini-empty"><i class="fas fa-check-circle"></i> Nenhum cliente precisa de visita no momento.</div>';
    const foot = document.getElementById('baseDashFoot');
    if (foot) foot.textContent = s.clientes
        ? 'Recompra = passou do intervalo médio de compras; visita = 2× o intervalo ou 45+ dias sem comprar. ' + s.emDia.length + (s.emDia.length === 1 ? ' cliente em dia.' : ' clientes em dia.')
        : 'Ainda não há vendas concluídas nesta linha.';
}

// ---------- Overview ----------
const GROUP_LABELS = { java: 'Java', dymar: 'Dymar' };

function updateChartTitles() {
    const g = GROUP_LABELS[currentChartGroup] || 'Java';
    const qTitle = document.getElementById('chartQuotesTitle');
    const pTitle = document.getElementById('chartPaymentsTitle');
    const abcTitle = document.getElementById('abcCurveTitle');
    if (qTitle) qTitle.innerHTML = '<i class="fas fa-chart-line"></i> Total em Vendas (R$) — ' + g;
    if (pTitle) pTitle.innerHTML = '<i class="fas fa-chart-column"></i> Vendas por categoria — ' + g;
    if (abcTitle) abcTitle.innerHTML = '<i class="fas fa-chart-pie"></i> Curva ABC — Faturamento — ' + g;
}

async function renderOverview() {
    updateChartTitles();
    const salesQ = getSalesInPeriod(currentChartPeriod);
    let acessos = 0;
    try {
        const r = await adminCall('admin_contar_acessos', { _desde: periodSince(currentChartPeriod).toISOString() });
        if (typeof r === 'number') acessos = r;
    } catch (e) { acessos = 0; }
    const totalSt = salesQ.reduce((s, q) => s + quoteIcmsSt(q), 0);
    const totalSold = salesQ.reduce((s, q) => s + quoteTotalWithSt(q), 0);
    const comStLinha = currentChartGroup === 'dymar' || totalSt > 0;
    const soldClients = new Set(salesQ.map(q => q.email || q.nome_cliente));
    const soldItems = salesQ.reduce((s, q) => s + (Array.isArray(q.itens) ? q.itens.reduce((a, i) => a + (Number(i.quantidade) || 0), 0) : 0), 0);
    jpCountUp(document.getElementById('metricVisits'), acessos, jpInt);
    jpCountUp(document.getElementById('metricSales'), salesQ.length, jpInt);
    jpCountUp(document.getElementById('metricSold'), totalSold, formatPrice);
    const soldLabel = document.getElementById('metricSoldLabel');
    if (soldLabel) soldLabel.textContent = comStLinha ? 'Total vendido c/ ST' : 'Total vendido';
    jpCountUp(document.getElementById('metricClients'), soldClients.size, jpInt);
    jpCountUp(document.getElementById('metricSoldItems'), soldItems, jpInt);

    buildQuoteChart(currentChartPeriod);
    buildPaymentChart();
    renderTopClients();
    renderTopSellers();
    renderAbcCurve();
    renderBaseOverview();
    renderGoalsCharts();
}

// ---------- Quotes ----------
function statusLabel(s) { const map = { em_andamento: 'Em andamento', recebido: 'Recebido', analise: 'Em análise', aprovado: 'Aprovado', entregue: 'Entregue', concluido: 'Concluído', cancelado: 'Cancelado' }; return map[s] || s; }

async function loadQuotes() {
    try { const data = await adminCall('admin_listar_orcamentos', {}); quotes = (Array.isArray(data) ? data : []).map(q => { q.linha = q.linha || 'java'; return q; }); } catch (e) { console.error('Erro ao carregar orçamentos:', e); quotes = []; toast('Erro ao carregar orçamentos: ' + ((e && e.message) || e), true); }
    updatePendingBadge();
}

function updatePendingBadge() { const badge = document.getElementById('pendingQuotesBadge'); if (!badge) return; const n = quotes.filter(q => q.status === 'recebido').length; badge.textContent = n; badge.style.display = n > 0 ? '' : 'none'; }

function renderQuotes() {
    const statusFilter = document.getElementById('statusFilter').value;
    const search = document.getElementById('quoteSearch').value.trim().toLowerCase();
    const base = getQuotesInPeriod(currentChartPeriod, currentChartGroup);
    const searched = search ? base.filter(q => (q.nome_cliente || '').toLowerCase().includes(search) || (q.email || '').toLowerCase().includes(search) || (q.telefone || '').toLowerCase().includes(search) || (q.codigo_cliente || '').toLowerCase().includes(search)) : base;

    // Resumo do gerencia.html: contadores e totais animados por status.
    const tiles = [['all', 'Todos'], ['em_andamento', 'Em andamento'], ['recebido', 'Recebidos'], ['concluido', 'Concluídos']];
    const tilesEl = document.getElementById('quoteTiles');
    if (tilesEl) {
        if (!tilesEl.children.length) tilesEl.innerHTML = tiles.map(t => `<button class="gv-tile" data-s="${t[0]}" aria-pressed="false"><span class="l"><i></i>${t[1]}</span><div class="n">0</div><div class="t">R$ 0,00</div></button>`).join('');
        tiles.forEach(([k]) => {
            const tile = tilesEl.querySelector('.gv-tile[data-s="' + k + '"]');
            if (!tile) return;
            const sub = k === 'all' ? searched : searched.filter(q => q.status === k);
            tile.setAttribute('aria-pressed', String(statusFilter === k));
            jpCountUp(tile.querySelector('.n'), sub.length, jpInt);
            jpCountUp(tile.querySelector('.t'), sub.reduce((a, q) => a + quoteTotalWithSt(q), 0), formatPrice);
        });
    }

    let list = searched;
    if (statusFilter !== 'all') list = list.filter(q => q.status === statusFilter);
    const el = document.getElementById('quoteList');
    const count = document.getElementById('quoteCount');
    if (count) count.textContent = list.length + ' orçamento' + (list.length === 1 ? '' : 's') + ' · ' + formatPrice(list.reduce((a, q) => a + quoteTotalWithSt(q), 0));
    if (!list.length) {
        el.innerHTML = '<div class="gv-empty"><i class="fas fa-inbox"></i><b>Nenhum orçamento encontrado</b><span>Tente outro período, status ou termo de busca.</span><button class="btn btn-primary" id="resetQuoteFilters">Limpar filtros</button></div>';
        const reset = document.getElementById('resetQuoteFilters');
        if (reset) reset.onclick = () => { document.getElementById('statusFilter').value = 'all'; document.getElementById('quoteSearch').value = ''; renderQuotes(); };
        return;
    }
    el.innerHTML = groupsHtml(list);
    jpPlaceSegments();
}

function groupsHtml(list) {
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const today = [], yesterday = [], older = [];
    list.forEach(q => {
        const d = new Date(q.created_at);
        const startD = new Date(d.getFullYear(), d.getMonth(), d.getDate());
        const diff = Math.round((startToday - startD) / 86400000);
        if (diff <= 0) today.push(q);
        else if (diff === 1) yesterday.push(q);
        else older.push(q);
    });
    const dateOf = ts => new Date(ts).toLocaleDateString('pt-BR');
    const head = (name, ts, count, todayFlag) => `<div class="gv-grp${todayFlag ? ' today' : ''}"><b>${name}</b>${ts ? `<em>${dateOf(ts)}</em>` : ''}<span>${count}</span></div>`;
    let html = '', n = 0;
    if (today.length) html += head('Hoje', today[0].created_at, today.length, true) + `<div class="gv-rows">${today.map(q => quoteCardHtml(q, n++)).join('')}</div>`;
    if (yesterday.length) html += head('Ontem', yesterday[0].created_at, yesterday.length, false) + `<div class="gv-rows">${yesterday.map(q => quoteCardHtml(q, n++)).join('')}</div>`;
    if (older.length) html += head('Outros dias', null, older.length, false) + `<div class="gv-rows">${older.map(q => quoteCardHtml(q, n++)).join('')}</div>`;
    return html;
}

function quoteCardHtml(q, i) {
    const st = quoteIcmsSt(q);
    const comSt = String(q.linha || '').toLowerCase() === 'dymar' || st > 0;
    const isSite = (q.origem === 'site') || (q.origem == null && !(q.codigo_cliente && /^C-\d{4,}$/.test(String(q.codigo_cliente))) && (q.status_entrega != null && String(q.status_entrega).trim() !== ''));
    return `
        <article class="gv-row s-${escapeHtml(q.status)}" style="--n:${Math.min(i || 0, 14)}" data-id="${q.id}" tabindex="0">
            <div class="gv-main">
                <span class="gv-id">#${escapeHtml(q.codigo_cliente || q.id)}</span>
                <b class="gv-client">${escapeHtml(getQuoteClientName(q))}</b>
                <span class="gv-origin ${isSite ? 'site' : 'manual'}" title="${isSite ? 'Pedido feito pelo site' : 'Orçamento manual (painel)'}"><i class="fas ${isSite ? 'fa-globe' : 'fa-pen-to-square'}"></i>${isSite ? 'Site' : 'Manual'}</span>
                <span class="gv-meta d" title="Data"><i class="fas fa-clock"></i>${formatDate(q.created_at)}</span>
                ${q.pagamento ? `<span class="gv-meta" title="Prazo"><i class="fas fa-calendar-alt"></i>${escapeHtml(q.pagamento)}</span>` : ''}
            </div>
            <span class="gv-pill">${statusLabel(q.status)}</span>
            <span class="gv-val">${formatPrice(comSt ? quoteTotalWithSt(q) : q.total)}</span>
            <div class="gv-acts">
                <button class="ab view" onclick="openQuoteDetail('${q.id}')" data-tip="Ver detalhes" aria-label="Detalhes"><i class="fas fa-eye"></i></button>
                <button class="ab pdf" onclick="downloadQuotePDF('${q.id}')" data-tip="Baixar PDF" aria-label="PDF"><i class="fas fa-file-pdf"></i></button>
                <button class="ab share" onclick="downloadQuotePDF('${q.id}', 'share')" data-tip="Compartilhar PDF" aria-label="Compartilhar"><i class="fas fa-share-nodes"></i></button>
                <button class="ab edit" onclick="editQuote('${q.id}')" data-tip="Editar" aria-label="Editar"><i class="fas fa-pen"></i></button>
                <button class="ab go" onclick="advanceQuote('${q.id}')" data-tip="Avançar status" aria-label="Avançar"><i class="fas fa-arrow-right"></i></button>
                <a class="ab wa" href="https://wa.me/${(q.telefone || '').replace(/\D/g, '') || WHATSAPP_NUMBER}" target="_blank" data-tip="WhatsApp" aria-label="WhatsApp"><i class="fab fa-whatsapp"></i></a>
                <button class="ab del" onclick="deleteQuote('${q.id}')" data-tip="Excluir" aria-label="Excluir"><i class="fas fa-trash"></i></button>
            </div>
        </article>`;
}

function openQuoteDetail(id) {
    try {
    const q = quotes.find(x => String(x.id) === String(id));
    if (!q) return;
    const items = (Array.isArray(q.itens) && q.itens.length) ? q.itens : null;
    const st = quoteIcmsSt(q);
    const comSt = String(q.linha || '').toLowerCase() === 'dymar' || st > 0;
    let itemsHtml = '';
    if (items) { itemsHtml = '<div class="qd-items">' + items.map(it => `<div class="qd-item"><span>${escapeHtml(it.nome || '')} ${it.codigo ? '(' + escapeHtml(it.codigo) + ')' : ''} <small>${it.quantidade}x</small></span><span>${formatPrice(it.subtotal || (it.preco * it.quantidade))}</span></div>`).join('') + '</div>'; }
    else if (q.itens && typeof q.itens === 'string') { itemsHtml = '<p style="color:var(--text-secondary);font-size:0.85rem;white-space:pre-wrap">' + escapeHtml(q.itens) + '</p>'; }

    const quoteFlow = ['em_andamento', 'recebido', 'analise', 'aprovado', 'concluido'];
    document.getElementById('quoteDetailBody').innerHTML = `
        <div class="gv-big">${formatPrice(comSt ? quoteTotalWithSt(q) : q.total)}</div>
        <div class="gv-steps">${quoteFlow.map(s => `<button class="gv-step ${q.status === s ? 'on' : ''}" data-s="${s}" onclick="document.getElementById('qdStatusSelect').value='${s}';changeQuoteStatus('${q.id}')"><i></i>${statusLabel(s)}</button>`).join('')}</div>
        <div class="qd-row"><span>Cliente</span><span>${escapeHtml(getQuoteClientName(q))}</span></div>
        <div class="qd-row"><span>Código Cliente</span><span>${escapeHtml(q.codigo_cliente || '')}</span></div>
        
        <div class="qd-row"><span>Data</span><span>${formatDate(q.created_at)}</span></div>
        <div class="qd-row"><span>Status</span><span><span class="status-pill status-${escapeHtml(q.status)}">${statusLabel(q.status)}</span></span></div>
        ${itemsHtml}
        ${q.pagamento ? `<div class="qd-row"><span>Prazo</span><span>${escapeHtml(q.pagamento)}</span></div>` : ''}
        ${q.obs ? `<div class="qd-row" style="align-items:flex-start"><span>Observações</span><span style="text-align:right;color:#1f9d55;font-weight:600;white-space:pre-wrap">${escapeHtml(q.obs)}</span></div>` : ''}
        <div class="qd-row"><span>${comSt ? 'Total com ICMS-ST' : 'Total'}</span><span style="font-weight:700;color:var(--accent)">${formatPrice(comSt ? quoteTotalWithSt(q) : q.total)}</span></div>
        <div class="qd-actions">
            <button class="btn btn-whatsapp-outline" onclick="downloadQuotePDF('${q.id}')"><i class="fas fa-file-pdf"></i> Ver PDF</button>
            <button class="btn btn-whatsapp-outline" onclick="downloadQuotePDF('${q.id}', 'share')"><i class="fas fa-share-nodes"></i> Compartilhar PDF</button>
            <a class="btn btn-whatsapp-outline" href="https://wa.me/${(q.telefone||'').replace(/\D/g,'') || WHATSAPP_NUMBER}?text=${encodeURIComponent(buildQuoteMessage(q))}" target="_blank"><i class="fab fa-whatsapp"></i> Enviar WhatsApp</a>
            <button class="btn btn-primary" onclick="editQuote('${q.id}')"><i class="fas fa-pen"></i> Editar</button>
        </div>
        <div class="qd-status-form">
            <label style="font-size:0.8rem;color:var(--text-secondary);display:block;margin-bottom:6px">Alterar status</label>
            <div style="display:flex;gap:8px">
                <select class="dash-select" id="qdStatusSelect" style="flex:1;min-width:0">
                    ${STATUS_FLOW.map(s => `<option value="${s}" ${s === q.status ? 'selected' : ''}>${statusLabel(s)}</option>`).join('')}
                </select>
                <button class="btn btn-primary btn-sm" onclick="changeQuoteStatus('${q.id}')"><i class="fas fa-check"></i> Aplicar</button>
            </div>
        </div>`;
    document.getElementById('quoteDetailModal').classList.add('open');
    } catch (e) { console.error(e); toast('Erro ao abrir detalhes: ' + e.message, true); }
}

async function changeQuoteStatus(id) { const sel = document.getElementById('qdStatusSelect'); const newStatus = sel.value; try { await adminCall('admin_atualizar_status_orcamento', { _id: id, _status: newStatus }); } catch (e) { toast('Erro: ' + e.message, true); return; } const q = quotes.find(x => String(x.id) === String(id)); const stockChanged = newStatus === 'concluido' || (q && q.status === 'concluido'); if (q) { q.status = newStatus; q.concluido_em = newStatus === 'concluido' ? new Date().toISOString() : null; } trackAction('Orçamento ' + (q ? (q.codigo_cliente || q.id) : id) + ' (' + (q ? q.nome_cliente : '') + '): status alterado para ' + statusLabel(newStatus)); updatePendingBadge(); document.getElementById('quoteDetailModal').classList.remove('open'); renderQuotes(); if (stockChanged) { loadProducts().then(() => { try { renderProducts(); } catch (e) {} }).catch(() => {}); } toast('Status atualizado para ' + statusLabel(newStatus)); }

async function advanceQuote(id) { const q = quotes.find(x => String(x.id) === String(id)); if (!q) return; const next = STATUS_NEXT[q.status]; if (!next) { toast('Orçamento cancelado', true); return; } const stockChanged = next === 'concluido' || q.status === 'concluido'; try { await adminCall('admin_atualizar_status_orcamento', { _id: id, _status: next }); } catch (e) { toast('Erro: ' + e.message, true); return; } q.status = next; q.concluido_em = next === 'concluido' ? new Date().toISOString() : null; trackAction('Orçamento ' + (q.codigo_cliente || q.id) + ' (' + q.nome_cliente + '): status avançado para ' + statusLabel(next)); updatePendingBadge(); renderQuotes(); if (stockChanged) { loadProducts().then(() => { try { renderProducts(); } catch (e) {} }).catch(() => {}); } toast('Status avançado para ' + statusLabel(next)); }

async function deleteQuote(id) { if (!confirm('Excluir este orçamento?')) return; const qq = quotes.find(x => String(x.id) === String(id)); try { await adminCall('admin_excluir_orcamento', { _id: id }); } catch (e) { toast('Erro: ' + e.message, true); return; } quotes = quotes.filter(x => String(x.id) !== String(id)); trackAction('Orçamento excluído: ' + (qq ? (qq.codigo_cliente || qq.nome_cliente || qq.id) : id)); updatePendingBadge(); renderQuotes(); loadProducts().then(() => { try { renderProducts(); } catch (e) {} }).catch(() => {}); toast('Orçamento excluído'); }

function buildQuoteMessage(q) { const lines = ['*ORÇAMENTO - JAVA DISTRIBUIDORA*', '']; const quoteName = getQuoteClientName(q); if (q.codigo_cliente) lines.push('Cliente: ' + quoteName + ' (#' + q.codigo_cliente + ')'); else lines.push('Cliente: ' + quoteName); if (q.codigo_retirada) lines.push('Cód. Retirada: ' + q.codigo_retirada); lines.push('Data: ' + formatDate(q.created_at)); lines.push(''); if (Array.isArray(q.itens) && q.itens.length) { q.itens.forEach(it => { lines.push('• ' + it.nome + ' (' + (it.codigo||'') + ')'); lines.push('  ' + it.quantidade + 'x ' + formatPrice(it.preco) + ' = ' + formatPrice(it.subtotal || (it.preco * it.quantidade))); }); } else { lines.push(String(q.itens || '')); } lines.push(''); const st = quoteIcmsSt(q); const comSt = String(q.linha || '').toLowerCase() === 'dymar' || st > 0; lines.push((comSt ? 'Total com ICMS-ST: ' : 'Total: ') + formatPrice(comSt ? quoteTotalWithSt(q) : q.total)); if (q.pagamento) lines.push('Prazo de pagamento: ' + q.pagamento); if (q.obs) { lines.push(''); lines.push('Observações: ' + q.obs); } lines.push(''); lines.push('WhatsApp: (12) 99778-0047'); return lines.join('\n'); }

function buildPaymentLines(pagamento, baseDate, total) { if (!pagamento) return []; const p = String(pagamento).trim(); const pLower = p.toLowerCase(); const nums = p.match(/\d+/g) || []; if (/^(?:à|a)\s*vista$/.test(pLower)) { const baseV = baseDate ? new Date(baseDate) : new Date(); const valorV = Number(total) > 0 ? formatPrice(Number(total)) : ''; return ['Vencimento imediato — ' + baseV.toLocaleDateString('pt-BR') + (valorV ? ' — ' + valorV : '')]; } let prazos = []; if (/^\d+x$/i.test(p)) { const n = parseInt(nums[0]); if (n > 1) for (let i = 1; i <= n; i++) prazos.push(30 * i); } else if (/boleto/.test(pLower)) { prazos.push(nums.length ? parseInt(nums[0]) : 30); } else if (nums.length) { prazos = nums.map(n => parseInt(n)).filter(n => n > 0); } if (!prazos.length) return []; const base = baseDate ? new Date(baseDate) : new Date(); const qtd = prazos.length; const valorParcela = Number(total) > 0 ? Number(total) / qtd : 0; return prazos.map((dias, i) => { const dt = new Date(base.getTime() + dias * 86400000); const dia = dt.toLocaleDateString('pt-BR'); const parcelaText = prazos.length === 1 ? 'Vencimento em ' + dia + ' (' + dias + ' dias)' : (i + 1) + 'ª parcela' + (dias ? ' (' + dias + ' dias)' : '') + ' — ' + dia; return valorParcela > 0 ? parcelaText + ' — ' + formatPrice(valorParcela) : parcelaText; }); }

let _dymarLogoDataPromise = null;
function loadDymarLogoData() {
    if (_dymarLogoDataPromise) return _dymarLogoDataPromise;
    _dymarLogoDataPromise = new Promise(resolve => {
        const img = new Image();
        img.onload = () => {
            try {
                const canvas = document.createElement('canvas');
                canvas.width = img.naturalWidth || img.width;
                canvas.height = img.naturalHeight || img.height;
                canvas.getContext('2d').drawImage(img, 0, 0);
                resolve(canvas.toDataURL('image/jpeg', 0.92));
            } catch (e) { resolve(null); }
        };
        img.onerror = () => resolve(null);
        img.src = 'img/dymar.jpg';
    });
    return _dymarLogoDataPromise;
}

async function downloadQuotePDF(id, mode) { const q = quotes.find(x => String(x.id) === String(id)); if (!q) return; const shareMode = mode === 'share'; if (!window.jspdf || !window.jspdf.jsPDF) { toast('Biblioteca de PDF não carregada (verifique a conexão).', true); return; } const isMobile = /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(navigator.userAgent || '') || (navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent || '')); let win = null; if (!shareMode) { try { win = window.open('', '_blank'); } catch (e) { win = null; } if (win) { try { win.document.write('<title>Gerando PDF…</title><p style="font-family:sans-serif;padding:24px;color:#5b5466;">Gerando o PDF…</p>'); } catch (e) {} } } const { jsPDF } = window.jspdf; const doc = new jsPDF({ unit: 'mm', format: 'a4' }); const pageW = 210, margin = 16; const width = pageW - margin * 2; let y = margin; const brand = '#5B2399'; const light = '#6b6b78';
    const pk = [242,47,227], pu = [176,42,224], dp = [91,35,153], ink = [31,26,46];
    const muted = [107,107,120], cardBg = [248,245,254], cardLine = [228,214,249];
    const headBg = [239,230,252], headLine = [220,200,248], zebra = [250,247,254];
    const rowLine = [238,230,251], codeGray = [141,138,160], white = [255,255,255];
    const hGrad = (gx, gy, gw, gh, stops, steps) => {
        steps = steps || 60;
        const colorAt = t0 => { let i = 0; while (i < stops.length - 2 && t0 > stops[i+1][0]) i++; const a = stops[i], b = stops[i+1]; const f = Math.max(0, Math.min(1, (t0 - a[0]) / ((b[0] - a[0]) || 1))); return [0,1,2].map(k => Math.round(a[1][k] + (b[1][k] - a[1][k]) * f)); };
        for (let k = 0; k < steps; k++) { const t0 = k / steps, t1 = (k + 1) / steps; const c = colorAt((t0 + t1) / 2); doc.setFillColor(c[0], c[1], c[2]); doc.rect(gx + gw * t0, gy, gw * (t1 - t0) + 0.25, gh, 'F'); }
    };
    const sectionTitle = (label) => {
        doc.setTextColor(dp[0], dp[1], dp[2]); doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.text(label, margin, y);
        doc.setDrawColor(dp[0], dp[1], dp[2]); doc.setLineWidth(0.5); doc.line(margin, y + 2, pageW - margin, y + 2);
        doc.setDrawColor(pk[0], pk[1], pk[2]); doc.setLineWidth(1); doc.line(margin, y + 2, margin + 22, y + 2);
        y += 9;
    }; const subX = pageW - margin; const items = (Array.isArray(q.itens) && q.itens.length) ? q.itens : null; const byCode = {}; if (products.length) products.forEach(p => { if (p.codigo) byCode[String(p.codigo).trim().toLowerCase()] = p; }); const _isDymarItem = it => { const p = it && it.codigo ? byCode[String(it.codigo).trim().toLowerCase()] : null; return (p && String(p.linha || '').toLowerCase() === 'dymar') || Number(it && it.icmsst) > 0; }; const isDymarPdf = (String(q.linha || '').toLowerCase() === 'dymar') || (items ? items.some(_isDymarItem) : false); const isOrderPdf = ['aprovado', 'concluido'].includes(String(q.status || '').toLowerCase()); const pdfTitle = isOrderPdf ? 'PEDIDO Nº ' : 'ORÇAMENTO Nº '; const itemsTitle = isOrderPdf ? 'ITENS DO PEDIDO' : 'ITENS DO ORÇAMENTO'; const dymarLogoData = isDymarPdf ? await loadDymarLogoData() : null;

    const Hd = 48; const stripeH = 9; const pink = pk; const hStyle = PDF_HEADER_STYLE || 1; let bg, tc, sc, divC;
    if (hStyle === 3) { bg = [72, 72, 78]; tc = [255, 255, 255]; sc = [238, 214, 244]; divC = [255, 255, 255]; }
    else if (hStyle === 2) { bg = [230, 230, 233]; tc = [20, 20, 26]; sc = [96, 96, 106]; divC = [210, 170, 225]; }
    else { bg = [255, 255, 255]; tc = ink; sc = muted; divC = pk; }
    doc.setFillColor(bg[0], bg[1], bg[2]); doc.rect(0, 0, pageW, Hd, 'F');
    hGrad(0, 0, pageW, stripeH, [[0, pk], [0.55, pu], [1, dp]]);
    doc.setFillColor(pk[0], pk[1], pk[2]); doc.rect(0, stripeH, pageW, 1, 'F');

    const dymarLogoOk = !!(isDymarPdf && dymarLogoData); const headerLogo = dymarLogoOk ? dymarLogoData : (typeof COMPANY_LOGO_DATA === 'string' ? COMPANY_LOGO_DATA : null); if (headerLogo) { try { if (hStyle === 3) { doc.setFillColor(255, 255, 255); doc.rect(margin, 14, 34, 24, 'F'); if (dymarLogoOk) doc.addImage(headerLogo, 'JPEG', margin + 6, 15, 22, 22); else doc.addImage(headerLogo, 'PNG', margin + 2, 16, 30, 20); } else { if (dymarLogoOk) doc.addImage(headerLogo, 'JPEG', margin, 16, 24, 24); else doc.addImage(headerLogo, 'PNG', margin, 17, 34, 24); } } catch (e) {} }

    doc.setFillColor(245, 240, 253); doc.setDrawColor(headLine[0], headLine[1], headLine[2]); doc.setLineWidth(0.3); doc.roundedRect(pageW - margin - 46, 16, 46, 8, 2.5, 2.5, 'FD');
    doc.setTextColor(dp[0], dp[1], dp[2]); doc.setFontSize(8); doc.setFont('helvetica', 'bold'); doc.text('EMITIDO EM ' + formatDate(q.created_at), pageW - margin - 23, 21.2, { align: 'center' });
    const docTitle = pdfTitle + String(q.codigo_cliente || q.id || '');
    doc.setTextColor(ink[0], ink[1], ink[2]); doc.setFont('helvetica', 'bold'); doc.setFontSize(19); doc.text(docTitle, pageW / 2, 28, { align: 'center' });
    const titleW = doc.getTextWidth(docTitle); doc.setDrawColor(pk[0], pk[1], pk[2]); doc.setLineWidth(0.9); doc.line(pageW / 2 - titleW / 2, 32.5, pageW / 2 + titleW / 2, 32.5);
    y = Hd + 4;

    sectionTitle('DADOS DO CLIENTE');
    let cnpjCliente = ''; const cCliente = findQuoteClient(q); if (cCliente && cCliente.cnpj) cnpjCliente = formatCnpj(cCliente.cnpj);
    const clientRows = [['Razão Social', getQuoteClientName(q)], ['CNPJ', cnpjCliente], ['Email', q.email], ['Telefone', q.telefone]].filter(r => r[1]);
    const nRows = Math.max(1, Math.ceil(clientRows.length / 2)); const cardTop = y - 7; const cardH = nRows * 12 + 3;
    doc.setFillColor(cardBg[0], cardBg[1], cardBg[2]); doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.3); doc.roundedRect(margin, cardTop, width, cardH, 2.5, 2.5, 'FD');
    doc.setFillColor(pk[0], pk[1], pk[2]); doc.roundedRect(margin, cardTop, 1.4, cardH, 0.7, 0.7, 'F');
    const colHalf = pageW / 2; let colIdx = 0;
    clientRows.forEach(row => { const cx = (colIdx % 2 === 0 ? margin : colHalf) + 3.5; const cy = y + Math.floor(colIdx / 2) * 12; doc.setFont('helvetica', 'bold'); doc.setTextColor(muted[0], muted[1], muted[2]); doc.setFontSize(7.5); doc.text(row[0].toUpperCase(), cx, cy); doc.setFont('helvetica', 'normal'); doc.setTextColor(ink[0], ink[1], ink[2]); doc.setFontSize(10.5); let val = String(row[1]); if (doc.getTextWidth(val) > colHalf - margin - 8) val = doc.splitTextToSize(val, colHalf - margin - 8)[0]; doc.text(val, cx, cy + 6); colIdx++; });
    y += nRows * 12 + 4;

    sectionTitle(itemsTitle);
    let codeX, descX, qtyX, tabX, dscX, liqX, icmsX, codeC, prodC, qtyC, tabC, dscC, liqC, icmsC, subC, prodTrunc, seps;
    if (isDymarPdf) {
        codeX = 14; descX = 26; qtyX = 80; tabX = 96; dscX = 110; liqX = 126; icmsX = 142;
        codeC = (codeX + descX) / 2; prodC = (descX + qtyX) / 2; qtyC = (qtyX + tabX) / 2; tabC = (tabX + dscX) / 2; dscC = (dscX + liqX) / 2; liqC = (liqX + icmsX) / 2; icmsC = (icmsX + (icmsX + 14)) / 2; subC = ((icmsX + 14) + subX) / 2;
        prodTrunc = qtyX - descX - 3;
        seps = [descX, qtyX, tabX, dscX, liqX, icmsX, (icmsX + 14)];
    } else {
        codeX = 16; descX = 34; qtyX = 86; tabX = 104; dscX = 122; liqX = 142; icmsX = 164;
        codeC = (codeX + descX) / 2; prodC = (descX + qtyX) / 2; qtyC = (qtyX + tabX) / 2; tabC = (tabX + dscX) / 2; dscC = (dscX + liqX) / 2; liqC = (liqX + icmsX) / 2; subC = (icmsX + subX) / 2;
        prodTrunc = qtyX - descX - 6;
        seps = [descX, qtyX, tabX, dscX, liqX, icmsX];
    }

    doc.setFillColor(headBg[0], headBg[1], headBg[2]); doc.setDrawColor(headLine[0], headLine[1], headLine[2]); doc.setLineWidth(0.3); doc.roundedRect(margin, y, width, 7, 1.5, 1.5, 'FD');
    seps.forEach(col => { if (col !== subX) doc.line(col, y, col, y + 7); });
    doc.setTextColor(dp[0], dp[1], dp[2]); doc.setFontSize(7.5); doc.setFont('helvetica', 'bold');
    doc.text('CÓD', codeC, y + 4.8, { align: 'center' }); doc.text('PRODUTO', prodC, y + 4.8, { align: 'center' }); doc.text('QTDE', qtyC, y + 4.8, { align: 'center' }); doc.text('TABELA', tabC, y + 4.8, { align: 'center' }); doc.text('DESC', dscC, y + 4.8, { align: 'center' }); doc.text('P.LÍQ', liqC, y + 4.8, { align: 'center' }); if (isDymarPdf) doc.text('ICMS-ST', icmsC, y + 4.8, { align: 'center' }); doc.text('SUBTOTAL', subC, y + 4.8, { align: 'center' }); y += 11;
    doc.setFont('helvetica', 'normal'); doc.setTextColor(30, 30, 40); doc.setFontSize(8.5);
    if (items) { items.forEach((it, ri) => { if (y > (isDymarPdf ? 270 : 272)) { doc.addPage(); y = margin; } const name = it.nome || ''; const code = it.codigo || ''; const qty = it.quantidade || 0; const unit = it.preco || 0; const descPct = (it.desconto != null && it.desconto !== '') ? Math.max(0, Math.min(100, Number(it.desconto) || 0)) : 0; const liqUnit = unit * (1 - descPct / 100); const sub = (it.subtotal != null && it.subtotal !== '') ? Number(it.subtotal) : liqUnit * qty; const __p = it.codigo ? byCode[String(it.codigo).trim().toLowerCase()] : null; const _prodIcms = __p ? (Number(__p.icmsst) || 0) : 0; const _itIcms = Number(it.icmsst) || 0; const icmsRate = _prodIcms > 0 ? _prodIcms : _itIcms; const hasIcms = icmsRate > 0; let _dl = doc.splitTextToSize(String(name), prodTrunc); if (isDymarPdf) { if (_dl.length > 3) _dl = _dl.slice(0, 3); } else { if (_dl.length > 4) _dl = _dl.slice(0, 4); } const _nLines = _dl.length; const _vy = y + (_nLines - 1) * (isDymarPdf ? 1.4 : 1.7); const rowH = isDymarPdf ? (10 + Math.max(0, _nLines - 1) * 2.6) : (14 + Math.max(0, _nLines - 2) * 3.4); const rowBg = ri % 2 === 0 ? zebra : white; doc.setFillColor(rowBg[0], rowBg[1], rowBg[2]); doc.setDrawColor(rowLine[0], rowLine[1], rowLine[2]); doc.setLineWidth(0.2); doc.rect(margin, y - (isDymarPdf ? 4 : 5.5), width, rowH, 'FD'); doc.setDrawColor(headLine[0], headLine[1], headLine[2]); doc.setLineWidth(0.25); const _cT = y - (isDymarPdf ? 4 : 5.5); const _cB = _cT + rowH; seps.forEach(col => { if (col !== subX) doc.line(col, _cT, col, _cB); }); doc.setFont('helvetica', 'bold'); doc.setFontSize(isDymarPdf ? 7.2 : 9); doc.setTextColor(codeGray[0], codeGray[1], codeGray[2]); doc.text(String(code), codeC, _vy, { align: 'center' }); doc.setFont('helvetica', 'bold'); doc.setTextColor(ink[0], ink[1], ink[2]); doc.setFontSize(isDymarPdf ? 7.2 : 8); _dl.forEach((ln, li) => doc.text(ln, descX + 2, y + li * (isDymarPdf ? 2.4 : 3.4), { align: 'left' })); doc.setFont('helvetica', 'normal'); doc.setTextColor(ink[0], ink[1], ink[2]); doc.setFontSize(isDymarPdf ? 7 : 9); doc.text(String(qty), qtyC, _vy, { align: 'center' }); doc.text(formatPrice(unit), tabC, _vy, { align: 'center' }); doc.text(descPct > 0 ? descPct.toLocaleString('pt-BR') + '%' : '', dscC, _vy, { align: 'center' }); doc.text(formatPrice(liqUnit), liqC, _vy, { align: 'center' }); if (isDymarPdf) doc.text(hasIcms ? icmsRate.toLocaleString('pt-BR') + '%' : '', icmsC, _vy, { align: 'center' }); doc.setFont('helvetica', 'bold'); doc.setFontSize(isDymarPdf ? 7.5 : 9); doc.text(formatPrice(sub), subC, _vy, { align: 'center' }); doc.setFontSize(9.5); y += rowH + (isDymarPdf ? 0.8 : 2); }); }
    y += 4; if (y > 275) { doc.addPage(); y = margin; }
    doc.setDrawColor(headLine[0], headLine[1], headLine[2]); doc.setLineWidth(0.5); doc.line(margin, y, pageW - margin, y); y += 7;
    const totalTabela = Number(q.total) || 0;
    let icmsTotal = 0;
    if (items) {
        items.forEach(it => { const __p = it.codigo ? byCode[String(it.codigo).trim().toLowerCase()] : null; const _prodIcms = __p ? (Number(__p.icmsst) || 0) : 0; const _itIcms = Number(it.icmsst) || 0; const icmsRate = _prodIcms > 0 ? _prodIcms : _itIcms; if (icmsRate > 0) { const sub = Number(it.subtotal || (it.preco * it.quantidade)) || 0; icmsTotal += sub * icmsRate / 100; } });
    }
    let brutoTotal = 0, descTotal = 0;
    if (items) items.forEach(it => { const u = Number(it.preco) || 0; const qq = Number(it.quantidade) || 0; const d = (it.desconto != null && it.desconto !== '') ? Math.max(0, Math.min(100, Number(it.desconto) || 0)) : 0; if (it.codigo) { brutoTotal += u * qq; if (d > 0) descTotal += u * qq * d / 100; } });
    const trows = descTotal > 0 ? [
        { label: 'SUBTOTAL (preço de tabela)', val: formatPrice(brutoTotal), bold: false, size: 10, color: light, fill: false },
        { label: 'DESCONTO', val: '- ' + formatPrice(descTotal), bold: false, size: 10, color: light, fill: false },
        { label: 'TOTAL', val: formatPrice(totalTabela), bold: true, size: 12, color: brand, fill: false },
        ...(isDymarPdf ? [
            { label: 'ICMS-ST (percentuais dos itens Dymar)', val: formatPrice(icmsTotal), bold: false, size: 10, color: light, fill: false },
            { label: 'TOTAL COM ICMS-ST', val: formatPrice(totalTabela + icmsTotal), bold: true, size: 12, color: brand, fill: true }
        ] : [])
    ] : (isDymarPdf ? [
        { label: 'TOTAL (preço de tabela)', val: formatPrice(totalTabela), bold: true, size: 10, color: brand, fill: false },
        { label: 'ICMS-ST (percentuais dos itens Dymar)', val: formatPrice(icmsTotal), bold: false, size: 10, color: light, fill: false },
        { label: 'TOTAL COM ICMS-ST', val: formatPrice(totalTabela + icmsTotal), bold: true, size: 12, color: brand, fill: true }
    ] : [
        { label: 'TOTAL', val: formatPrice(totalTabela), bold: true, size: 12, color: brand, fill: true }
    ]);
    const tRowH = 9, tBoxH = tRowH * trows.length;
    if (y + tBoxH > 278) { doc.addPage(); y = margin; }
    doc.setFillColor(cardBg[0], cardBg[1], cardBg[2]); doc.setDrawColor(headLine[0], headLine[1], headLine[2]); doc.setLineWidth(0.4); doc.roundedRect(margin, y, width, tBoxH, 2.5, 2.5, 'FD');
    const totalStops = [[0, dp], [0.7, [142,43,196]], [1, [196,43,221]]];
    trows.forEach((r, i) => {
        const ry = y + i * tRowH;
        if (i > 0) { doc.setDrawColor(headLine[0], headLine[1], headLine[2]); doc.setLineWidth(0.2); doc.line(margin, ry, pageW - margin, ry); }
        if (r.fill) hGrad(margin + 0.5, ry + 0.5, width - 1, tRowH - 1, totalStops, 48);
        const fg = r.fill ? white : dp;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(r.fill ? 13 : 10); doc.setTextColor(fg[0], fg[1], fg[2]);
        doc.text(r.label, margin + 4, ry + 6.2);
        doc.setFontSize(r.fill ? 15 : 10); doc.text(r.val, subX - 4, ry + 6.2, { align: 'right' });
    });
    y += tBoxH + 6;
    if (q.pagamento) { const totalPagamento = Number(q.total) + ((isDymarPdf) ? icmsTotal : 0); const payLines = buildPaymentLines(q.pagamento, q.created_at, totalPagamento); doc.setFontSize(10); doc.setTextColor(dp[0], dp[1], dp[2]); doc.setFont('helvetica', 'bold'); doc.text('Forma de pagamento:', margin, y); doc.setFont('helvetica', 'normal'); doc.text(String(q.pagamento), margin + 50, y); y += 7; payLines.forEach(l => { if (y > 275) { doc.addPage(); y = margin; } doc.setFontSize(9.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(30, 30, 40); doc.text('• ' + l, margin, y); y += 6; }); }
    if (q.obs) { if (y > 255) { doc.addPage(); y = margin; } y += 3; doc.setFontSize(10); doc.setTextColor(31, 157, 85); doc.setFont('helvetica', 'bold'); doc.text('Prêmio / Observações:', margin, y); y += 6; doc.setFontSize(9.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(30, 30, 40); const obsLines = doc.splitTextToSize(String(q.obs), width); obsLines.forEach(l => { if (y > 275) { doc.addPage(); y = margin; } doc.text(l, margin, y); y += 5.5; }); }
    for (let i = 1; i <= doc.internal.getNumberOfPages(); i++) { doc.setPage(i); doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.4); doc.line(margin, 285, pageW - margin, 285); doc.setFontSize(8.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(dp[0], dp[1], dp[2]); doc.text('Java Distribuidora', margin, 290); doc.setFont('helvetica', 'normal'); doc.setTextColor(codeGray[0], codeGray[1], codeGray[2]); doc.text('  •  (12) 99778-0047  •  Pedido mínimo R$ 300,00', margin + 29, 290); doc.text('Página ' + i + '/' + doc.internal.getNumberOfPages(), pageW - margin, 290, { align: 'right' }); }
    const clientName = getQuoteClientName(q) || 'Cliente';
    const docNumber = String(q.codigo_cliente || q.id || '');
    const docKind = isOrderPdf ? 'Pedido' : 'Orçamento';
    const safeClientName = String(clientName).replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim() || 'Cliente';
    const baseName = (safeClientName + ' - ' + docKind + ' ' + docNumber).trim();
    const fileName = baseName + '.pdf';
    doc.setProperties({ title: baseName });
    const blob = doc.output('blob');
    if (shareMode) {
        const shareTitle = baseName;
        const file = new File([blob], fileName, { type: 'application/pdf' });
        let canShareFile = false;
        try { canShareFile = !!(navigator.share && navigator.canShare && navigator.canShare({ files: [file] })); } catch (e) { canShareFile = false; }
        if (canShareFile) {
            try {
                await navigator.share({ files: [file], title: shareTitle });
                toast('PDF compartilhado.');
                return;
            } catch (e) {
                if (e && e.name === 'AbortError') return;
            }
        }
        doc.save(fileName);
        toast('PDF salvo. Anexe o arquivo no WhatsApp.');
        return;
    }
    const url = URL.createObjectURL(blob);
    const pdfLabel = 'PDF do ' + (isOrderPdf ? 'pedido' : 'orçamento');
    if (win && !win.closed) {
        win.location.href = url;
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        toast(pdfLabel + ' aberto no navegador.');
    } else {
        let opened = null;
        try { opened = window.open(url, '_blank'); } catch (e) { opened = null; }
        if (opened) { setTimeout(() => URL.revokeObjectURL(url), 60000); toast(pdfLabel + ' aberto no navegador.'); }
        else if (isMobile) { window.location.href = url; }
        else { URL.revokeObjectURL(url); doc.save(fileName); toast(pdfLabel + ' baixado.'); }
    } }

// ---------- Products ----------
let productsSort = { key: '', dir: 1 };
const _collator = new Intl.Collator('pt', { numeric: true, sensitivity: 'base' });
const PRODUCT_SORTERS = {
    codigo: (a, b) => _collator.compare(String(a.codigo || ''), String(b.codigo || '')),
    nome: (a, b) => _collator.compare(String(a.nome || ''), String(b.nome || '')),
    categoria: (a, b) => _collator.compare(String(a.categoria || ''), String(b.categoria || '')) || _collator.compare(String(a.nome || ''), String(b.nome || '')),
    preco: (a, b) => (Number(a.preco) || 0) - (Number(b.preco) || 0),
    estoque: (a, b) => (Number(a.estoque) || 0) - (Number(b.estoque) || 0)
};
function sortProducts(key) {
    if (productsSort.key === key) productsSort.dir *= -1;
    else productsSort = { key, dir: 1 };
    renderProducts();
}
function updateSortHeaders() {
    ['codigo', 'nome', 'categoria', 'preco', 'estoque'].forEach(k => {
        const el = document.getElementById('arr_' + k);
        if (!el) return;
        el.textContent = (productsSort.key === k) ? (productsSort.dir === 1 ? '↑' : '↓') : '';
        const th = el.closest ? el.closest('th.sort-th') : null;
        if (th) th.classList.toggle('sort-on', productsSort.key === k);
        if (th) th.setAttribute('title', productsSort.key === k ? (productsSort.dir === 1 ? 'Menor para maior (clique para inverter)' : 'Maior para menor (clique para inverter)') : 'Clique para ordenar');
    });
}
async function loadProducts() { try { const data = await adminCall('admin_listar_produtos', {}); products = Array.isArray(data) ? data : []; } catch (e) { console.error('Erro ao carregar produtos:', e); products = []; } }

function renderProducts() { const search = document.getElementById('productSearch').value.trim().toLowerCase(); let list = products.filter(p => p.linha === currentChartGroup); if (search) list = list.filter(p => (p.nome || '').toLowerCase().includes(search) || (p.codigo || '').toLowerCase().includes(search) || (p.marca || '').toLowerCase().includes(search) || (p.categoria || '').toLowerCase().includes(search)); if (productsSort.key && PRODUCT_SORTERS[productsSort.key]) { list = list.slice().sort((a, b) => PRODUCT_SORTERS[productsSort.key](a, b) * productsSort.dir); } else { list = list.slice().sort((a, b) => (b.black_friday ? 1 : 0) - (a.black_friday ? 1 : 0) || _collator.compare(String(a.nome || ''), String(b.nome || ''))); } updateSortHeaders(); const tbody = document.getElementById('productTableBody'); if (!list.length) { tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:30px;color:var(--text-muted)">Nenhum produto encontrado</td></tr>'; return; } tbody.innerHTML = list.map(p => { const img = (p.imagens && p.imagens.length) ? p.imagens[0] : ''; const imgHtml = img ? `<img class="prod-img" src="${escapeHtml(img)}" alt="" loading="lazy" onerror="this.onerror=null;this.style.display='none'">` : '<div class="prod-no-img"><i class="fas fa-image"></i></div>'; const linhaLabel = p.linha === 'java' ? '<span class="linha-badge linha-java">Java</span>' : '<span class="linha-badge linha-dymar">Dymar</span>'; return `<tr><td data-label="Imagem">${imgHtml}</td><td data-label="Código"><span class="prod-code">${escapeHtml(p.codigo || '—')}</span></td><td data-label="Produto"><div class="prod-name" title="${escapeHtml(p.nome)}">${escapeHtml(p.nome)}${p.black_friday ? ' <span class="badge-black">BLACK</span>' : ''}</div><div class="prod-code">${escapeHtml(p.marca || '')}</div></td><td data-label="Categoria">${escapeHtml(p.categoria || '—')}</td><td data-label="Pasta">${linhaLabel}</td><td data-label="Preço" class="price-cell">${formatPrice(p.preco)}${(p.ispromocao || p.black_friday) && p.precopromocional > 0 ? `<br><small style="color:var(--warning)">Promo: ${formatPrice(p.precopromocional)}</small>` : ''}</td><td data-label="Estoque">${p.estoque}</td><td data-label="Visível"><button class="toggle ${p.visivel ? 'on' : ''}" onclick="toggleVisibility('${p.id}')" title="Visível no catálogo"></button></td><td data-label="Ações"><div style="display:flex;gap:6px"><button class="icon-btn" onclick="openProductModal('${p.id}')" title="Editar"><i class="fas fa-pen"></i></button><button class="icon-btn danger" onclick="deleteProduct('${p.id}')" title="Excluir"><i class="fas fa-trash"></i></button></div></td></tr>`; }).join(''); }

async function toggleVisibility(id) { const p = products.find(x => String(x.id) === String(id)); if (!p) return; const newVal = !p.visivel; try { await adminCall('admin_toggle_produto', { _id: id, _visivel: newVal }); } catch (e) { toast('Erro: ' + e.message, true); return; } p.visivel = newVal; trackAction('Produto ' + (p.codigo ? '[' + p.codigo + '] ' : '') + p.nome + ' ' + (newVal ? 'visível no catálogo' : 'oculto do catálogo')); renderProducts(); toast(newVal ? 'Produto visível no catálogo' : 'Produto oculto do catálogo'); }
async function deleteProduct(id) { if (!confirm('Excluir este produto?')) return; const pp = products.find(x => String(x.id) === String(id)); try { await adminCall('admin_excluir_produto', { _id: id }); } catch (e) { toast('Erro: ' + e.message, true); return; } products = products.filter(x => String(x.id) !== String(id)); trackAction('Produto excluído: ' + (pp ? ((pp.codigo ? '[' + pp.codigo + '] ' : '') + pp.nome) : id)); renderProducts(); toast('Produto excluído'); }

async function clearAllFlags() {
    const count = products.filter(p => p.isdestaque || p.ispromocao).length;
    if (count === 0) { toast('Nenhum produto está em destaque ou promoção.'); return; }
    if (!confirm(`Remover DESTAQUE e PROMOÇÃO de todos os ${count} produto(s)? Essa ação atualiza a vitrine do site.`)) return;
    const btn = document.getElementById('btnClearFlags');
    const oldHtml = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Limpando...'; }
    try {
        const changed = await adminCall('admin_limpar_flags_produtos');
        const limpos = (typeof changed === 'number') ? changed : count;
        products.forEach(p => { p.isdestaque = false; p.ispromocao = false; p.precopromocional = 0; });
        trackAction('Destaques e promoções removidos em massa (' + limpos + ' produtos)');
        renderProducts();
        updateChartTitles();
        toast('Vitrine limpa: ' + limpos + ' produto(s) atualizado(s).');
    } catch (e) {
        toast('Erro: ' + e.message, true);
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = oldHtml; }
    }
}

// ---------- Product modal ----------
let editingImages = [];
function fillCategorySelects() { const catSel = document.getElementById('prodCategoria'); catSel.innerHTML = '<option value="">Sem categoria</option>' + categories.map(c => `<option value="${escapeHtml(c.nome)}">${escapeHtml(c.nome)}</option>`).join(''); fillSubcatSelect(); }
function fillSubcatSelect() { const cat = document.getElementById('prodCategoria').value; const subSel = document.getElementById('prodSubcategoria'); const current = subSel.value; const subs = categories.length && cat ? categories.filter(c => c.nome === cat).flatMap(c => c.subcategorias || []) : []; subSel.innerHTML = '<option value="">Sem subcategoria</option>' + subs.map(s => `<option value="${escapeHtml(s)}" ${s === current ? 'selected' : ''}>${escapeHtml(s)}</option>`).join(''); }

function toggleIcmsField() { const f = document.getElementById('icmsField'); const sel = document.getElementById('prodLinha'); if (f && sel) f.style.display = (String(sel.value).toLowerCase() === 'dymar') ? '' : 'none'; }
function openProductModal(id) { editingImages = []; pendingUploads = []; document.getElementById('productForm').reset(); document.getElementById('promoPriceField').style.display = 'none'; fillCategorySelects(); const title = document.getElementById('productModalTitle'); const isNew = (id == null); if (isNew) { title.textContent = 'Novo Produto'; document.getElementById('productId').value = ''; document.getElementById('prodEstoque').value = 0; document.getElementById('prodUnidade').value = 'UN'; document.getElementById('prodLinha').value = 'java'; document.getElementById('prodIcmsSt').value = ''; document.getElementById('prodPrecoCusto').value = ''; document.getElementById('prodEmbalagem').value = 1; toggleIcmsField(); } else { const p = products.find(x => String(x.id) === String(id)); if (!p) return; title.textContent = 'Editar — ' + (p.codigo || p.nome); document.getElementById('productId').value = p.id; document.getElementById('prodCodigo').value = p.codigo || ''; document.getElementById('prodNome').value = p.nome || ''; document.getElementById('prodMarca').value = p.marca || ''; document.getElementById('prodCategoria').value = p.categoria || ''; fillSubcatSelect(); document.getElementById('prodSubcategoria').value = p.subcategoria || ''; document.getElementById('prodLinha').value = p.linha || 'java'; document.getElementById('prodIcmsSt').value = priceInput(p.icmsst); toggleIcmsField(); document.getElementById('prodPreco').value = priceInput(p.preco); document.getElementById('prodPrecoCusto').value = priceInput(p.preco_custo); document.getElementById('prodEstoque').value = p.estoque || 0; document.getElementById('prodUnidade').value = p.unidade || 'UN'; document.getElementById('prodEmbalagem').value = parseInt(p.embalagem) > 1 ? parseInt(p.embalagem) : 1; document.getElementById('prodDescricao').value = p.descricao || ''; document.getElementById('prodKeywords').value = (Array.isArray(p.palavraschave) ? p.palavraschave : []).join(', '); document.getElementById('prodDestaque').checked = !!p.isdestaque; document.getElementById('prodPromocao').checked = !!p.ispromocao; document.getElementById('prodBlack').checked = !!p.black_friday; document.getElementById('prodSomenteOrcamento').checked = !!p.somente_orcamento; document.getElementById('prodPrecoPromo').value = priceInput(p.precopromocional); if (p.ispromocao || p.black_friday) document.getElementById('promoPriceField').style.display = ''; editingImages = Array.isArray(p.imagens) ? p.imagens.slice() : []; renderImgPreviews(); fillImgUrlInputs(); } document.getElementById('productModal').classList.add('open'); }
function closeProductModal() {
    document.getElementById('productModal').classList.remove('open');
    pendingUploads = [];
    editingImages = [];
    document.getElementById('imgPreviews').innerHTML = '';
    for (let i = 1; i <= 5; i++) {
        const el = document.getElementById('prodImg' + i);
        if (el) el.value = '';
    }
    const fileInput = document.getElementById('imgFileInput');
    if (fileInput) fileInput.value = '';
}
function renderImgPreviews() { const wrap = document.getElementById('imgPreviews'); wrap.innerHTML = editingImages.map((url, i) => `<div class="img-preview"><img src="${escapeHtml(url)}" alt="" onerror="this.onerror=null;this.style.display='none'"><button type="button" class="remove-img" onclick="removeEditingImage(${i})"><i class="fas fa-xmark"></i></button></div>`).join(''); }
function removeEditingImage(i) { editingImages.splice(i, 1); renderImgPreviews(); fillImgUrlInputs(); }
function fillImgUrlInputs() { for (let i = 0; i < 5; i++) { document.getElementById('prodImg' + (i + 1)).value = editingImages[i] || ''; } }

function hashFileBuffer(buffer) { if (!window.crypto || !window.crypto.subtle) { let hash = 0; const arr = new Uint8Array(buffer); for (let i = 0; i < arr.length; i++) { hash = ((hash << 5) - hash) + arr[i]; hash |= 0; } return Promise.resolve(('00000000' + (hash >>> 0).toString(16)).slice(-8)); } return crypto.subtle.digest('SHA-256', buffer).then(h => Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, '0')).join('')); }
async function fileToWebP(file, width) { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = (e) => { const img = new Image(); img.onload = () => { const canvas = document.createElement('canvas'); let w = img.width, h = img.height; if (w > width) { h = Math.round(h * width / w); w = width; } canvas.width = w; canvas.height = h; canvas.getContext('2d').drawImage(img, 0, 0, w, h); canvas.toBlob(blob => { if (blob) resolve(blob); else reject(new Error('falha ao criar WebP')); }, 'image/webp', 0.82); }; img.onerror = () => reject(new Error('imagem inválida')); img.src = e.target.result; }; reader.onerror = () => reject(new Error('leitura falhou')); reader.readAsDataURL(file); }); }
function bitmapToWebP(bitmap, width, quality) { return new Promise((resolve, reject) => { let w = bitmap.width, h = bitmap.height; if (w > width) { h = Math.round(h * width / w); w = width; } const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h; canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h); canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('falha ao criar WebP')), 'image/webp', quality); }); }
async function processProductImage(file) {
    // Decodifica a imagem UMA vez e gera main (1200) + thumb (400) a partir dela.
    let bitmap = null;
    if (window.createImageBitmap) {
        try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { bitmap = null; }
    }
    if (!bitmap) {
        const main = await fileToWebP(file, 1000);
        const thumb = await fileToWebP(file, 400);
        const hash = await hashFileBuffer(await main.arrayBuffer());
        return { main, thumb, hash };
    }
    const main = await bitmapToWebP(bitmap, 1000, 0.75);
    const thumb = await bitmapToWebP(bitmap, 400, 0.8);
    if (bitmap.close) bitmap.close();
    const hash = await hashFileBuffer(await main.arrayBuffer());
    return { main, thumb, hash };
}
async function uploadToR2(webpMain, webpThumb, hash) { console.log('[uploadToR2] Uploading:', hash); if (typeof R2_WORKER_URL === 'undefined' || !R2_WORKER_URL || typeof R2_PUBLIC_BASE_URL === 'undefined' || !R2_PUBLIC_BASE_URL) throw new Error('R2 não configurado: verifique js/r2-config.js'); const form = new FormData(); form.append('main', webpMain, hash + '.webp'); form.append('thumb', webpThumb, hash + '_thumb.webp'); form.append('hash', hash); const headers = {}; { const token = adminToken(); if (!/^[0-9a-f]{48}$/.test(token)) throw new Error('Sessão expirada. Faça login novamente.'); headers['Authorization'] = 'Bearer ' + token; } console.log('[uploadToR2] Sending to:', R2_WORKER_URL + '/upload'); const res = await fetch(R2_WORKER_URL + '/upload', { method: 'POST', body: form, headers }); console.log('[uploadToR2] Response status:', res.status); if (!res.ok) { let msg = 'Falha no upload (' + res.status + ')'; try { const d = await res.json(); if (d.error) msg += ': ' + d.error; } catch (e) {} throw new Error(msg); } const result = { main: R2_PUBLIC_BASE_URL + '/produtos/' + hash + '.webp', thumb: R2_PUBLIC_BASE_URL + '/produtos/' + hash + '_thumb.webp' }; console.log('[uploadToR2] Success:', result); return result; }
function showUploading(btn, on) { btn.disabled = on; if (on) { btn.dataset.orig = btn.innerHTML; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Enviando...'; } else { if (btn.dataset.orig) btn.innerHTML = btn.dataset.orig; } }

async function saveProduct(e) { e.preventDefault(); const btn = document.getElementById('productSubmit'); showUploading(btn, true); try { const id = document.getElementById('productId').value; const uploadedNew = []; if (pendingUploads && pendingUploads.length) { for (const f of pendingUploads) { try { const { main, thumb, hash } = await processProductImage(f); const uploaded = await uploadToR2(main, thumb, hash); uploadedNew.push(uploaded.main); } catch (uploadErr) { console.error('Erro upload R2:', uploadErr); toast('Falha ao enviar imagem para R2: ' + uploadErr.message, true); showUploading(btn, false); return; } } pendingUploads = []; } const urlImgs = []; for (let i = 0; i < 5; i++) { const v = document.getElementById('prodImg' + (i + 1)).value.trim(); if (v) urlImgs.push(v); } editingImages = urlImgs.length ? urlImgs : []; if (uploadedNew.length) editingImages = editingImages.concat(uploadedNew).slice(0, 5); const palavraschave = document.getElementById('prodKeywords').value.split(',').map(s => s.trim()).filter(Boolean); const isp = document.getElementById('prodPromocao').checked; const somenteOrcamento = document.getElementById('prodSomenteOrcamento').checked; const payload = { codigo: document.getElementById('prodCodigo').value.trim() || null, nome: document.getElementById('prodNome').value.trim(), marca: document.getElementById('prodMarca').value.trim(), categoria: document.getElementById('prodCategoria').value, subcategoria: document.getElementById('prodSubcategoria').value || null, preco: parsePrice(document.getElementById('prodPreco').value), preco_custo: parsePrice(document.getElementById('prodPrecoCusto').value), unidade: document.getElementById('prodUnidade').value, embalagem: parseInt(document.getElementById('prodEmbalagem').value) || 1, descricao: document.getElementById('prodDescricao').value, palavraschave, imagens: editingImages, estoque: parseInt(document.getElementById('prodEstoque').value) || 0, isdestaque: document.getElementById('prodDestaque').checked, ispromocao: isp, precopromocional: (isp || document.getElementById('prodBlack').checked) ? parsePrice(document.getElementById('prodPrecoPromo').value) : 0, black_friday: document.getElementById('prodBlack').checked, somente_orcamento: somenteOrcamento, linha: document.getElementById('prodLinha').value, icmsst: parsePrice(document.getElementById('prodIcmsSt').value) || 0, visivel: true, updated_at: new Date().toISOString() }; await adminCall('admin_salvar_produto', { _payload: id ? Object.assign({}, payload, { id: id }) : payload }); closeProductModal(); await loadProducts(); renderProducts(); trackAction((id ? 'Produto atualizado' : 'Produto cadastrado') + ': ' + (payload.codigo ? '[' + payload.codigo + '] ' : '') + payload.nome + (uploadedNew.length ? ' (com nova imagem)' : '')); toast(r2NotConfigured ? 'Produto salvo, mas imagens não enviadas (R2 ainda não configurado)' : 'Produto salvo com sucesso'); } catch (err) { console.error(err); toast('Erro: ' + err.message, true); } finally { showUploading(btn, false); } }

// ---------- Importação de Produtos (CSV) ----------
let importRows = [];

function importNormalizeHeader(h) { return String(h || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, ''); }

function decodeImportText(bytes) {
    const U8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (U8.length >= 3 && U8[0] === 0xEF && U8[1] === 0xBB && U8[2] === 0xBF) return new TextDecoder('utf-8').decode(U8.subarray(3));
    if (U8.length >= 2 && U8[0] === 0xFF && U8[1] === 0xFE) return new TextDecoder('utf-16le').decode(U8.subarray(2));
    if (U8.length >= 2 && U8[0] === 0xFE && U8[1] === 0xFF) return new TextDecoder('utf-16be').decode(U8.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(U8); }
    catch (e) { return new TextDecoder('windows-1252').decode(U8); }
}

function parseCSVText(text) {
    const nl = text.indexOf('\n');
    const firstLine = nl >= 0 ? text.slice(0, nl) : text;
    const delim = (firstLine.split(';').length - 1) > (firstLine.split(',').length - 1) ? ';' : ',';
    const rows = [];
    let field = '', record = [], inQuotes = false;
    const pushRow = () => { if (record.some(f => String(f).trim() !== '')) rows.push(record); record = []; };
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inQuotes) {
            if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false; }
            else field += ch;
        } else if (ch === '"') { inQuotes = true; }
        else if (ch === delim) { record.push(field); field = ''; }
        else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; record.push(field); field = ''; pushRow(); }
        else field += ch;
    }
    record.push(field);
    pushRow();
    return rows;
}

function importPrice(str) {
    if (str == null) return 0;
    let s = String(str).replace(/[R$\u00A0\s]/g, '');
    if (!s) return 0;
    if (s.includes(',')) {
        const lastComma = s.lastIndexOf(',');
        s = s.slice(0, lastComma).replace(/\./g, '') + '.' + s.slice(lastComma + 1);
    } else if (s.includes('.')) {
        const parts = s.split('.');
        const last = parts[parts.length - 1];
        if (last.length === 3 && s.replace(/\./g, '').length > 3) s = s.replace(/\./g, '');
    }
    const n = parseFloat(s);
    return isNaN(n) ? 0 : n;
}

function crc32(buf) {
    let table = crc32.table;
    if (!table) {
        table = crc32.table = new Int32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
            table[n] = c;
        }
    }
    let c = 0 ^ -1;
    for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ table[(c ^ buf[i]) & 0xFF];
    return (c ^ -1) >>> 0;
}
function xlsxUtf8(s) { return new TextEncoder().encode(s); }
function buildXlsxZip(entries) {
    const parts = [], central = [];
    let offset = 0;
    const now = new Date();
    const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF;
    const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;
    for (const e of entries) {
        const nameBytes = xlsxUtf8(e.name);
        const data = e.data;
        const crc = crc32(data);
        const local = new Uint8Array(30 + nameBytes.length + data.length);
        const dv = new DataView(local.buffer);
        dv.setUint32(0, 0x04034b50, true);
        dv.setUint16(4, 20, true);
        dv.setUint16(6, 0x0800, true);
        dv.setUint16(8, 0, true);
        dv.setUint16(10, dosTime, true);
        dv.setUint16(12, dosDate, true);
        dv.setUint32(14, crc, true);
        dv.setUint32(18, data.length, true);
        dv.setUint32(22, data.length, true);
        dv.setUint16(26, nameBytes.length, true);
        dv.setUint16(28, 0, true);
        local.set(nameBytes, 30);
        local.set(data, 30 + nameBytes.length);
        parts.push(local);
        const cen = new Uint8Array(46 + nameBytes.length);
        const cdv = new DataView(cen.buffer);
        cdv.setUint32(0, 0x02014b50, true);
        cdv.setUint16(4, 20, true);
        cdv.setUint16(6, 20, true);
        cdv.setUint16(8, 0x0800, true);
        cdv.setUint16(10, 0, true);
        cdv.setUint16(12, dosTime, true);
        cdv.setUint16(14, dosDate, true);
        cdv.setUint32(16, crc, true);
        cdv.setUint32(20, data.length, true);
        cdv.setUint32(24, data.length, true);
        cdv.setUint16(28, nameBytes.length, true);
        cdv.setUint32(42, offset, true);
        cen.set(nameBytes, 46);
        central.push({ bytes: cen, offset });
        offset += local.length;
    }
    let centralSize = 0;
    central.forEach(c => centralSize += c.bytes.length);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, central.length, true);
    ev.setUint16(10, central.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    const out = new Uint8Array(offset + centralSize + 22);
    let p = 0;
    parts.forEach(b => { out.set(b, p); p += b.length; });
    central.forEach(c => { out.set(c.bytes, p); p += c.bytes.length; });
    out.set(eocd, p);
    return out;
}
function downloadImportTemplate() {
    const col = (ref, txt) => `<c r="${ref}" t="inlineStr"><is><t>${txt}</t></is></c>`;
    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols><col min="1" max="1" width="10"/><col min="2" max="2" width="10"/><col min="3" max="3" width="32"/><col min="4" max="4" width="16"/><col min="5" max="5" width="10"/><col min="6" max="6" width="12"/><col min="7" max="7" width="12"/><col min="8" max="8" width="12"/><col min="9" max="9" width="22"/><col min="10" max="10" width="10"/><col min="11" max="11" width="16"/></cols>
<sheetData>
<row r="1">${col('A1', 'Código')}${col('B1', 'Unidade')}${col('C1', 'Nome do Produto')}${col('D1', 'Marca')}${col('E1', 'Linha')}${col('F1', 'Preço')}${col('G1', 'ICMS-ST')}${col('H1', 'Embalagem')}${col('I1', 'Categoria')}${col('J1', 'Estoque')}${col('K1', 'Preço de Custo')}</row>
<row r="2">${col('A2', '001')}${col('B2', 'UN')}${col('C2', 'Exemplo de Produto')}${col('D2', 'Exemplo')}${col('E2', 'Java')}<c r="F2" s="1"><v>12.5</v></c><c r="H2" s="1"><v>1</v></c>${col('I2', 'Solda')}${col('J2', '10')}<c r="K2" s="1"><v>7.5</v></c></row>
<row r="3">${col('A3', '002')}${col('B3', 'UN')}${col('C3', 'Exemplo de Produto 2')}${col('D3', 'Exemplo')}${col('E3', 'Dymar')}<c r="F3" s="1"><v>12.5</v></c><c r="G3" s="1"><v>18</v></c><c r="H3" s="1"><v>12</v></c>${col('I3', 'Solda')}${col('J3', '5')}<c r="K3" s="1"><v>9.9</v></c></row>
</sheetData>
</worksheet>`;
downloadXlsxFile(xlsxEntries(sheet), 'template-produtos.xlsx');
}

function xlsxEntries(sheet) {
    return [
        { name: '[Content_Types].xml', data: xlsxUtf8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`) },
        { name: '_rels/.rels', data: xlsxUtf8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`) },
        { name: 'xl/workbook.xml', data: xlsxUtf8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Produtos" sheetId="1" r:id="rId1"/></sheets>
</workbook>`) },
        { name: 'xl/_rels/workbook.xml.rels', data: xlsxUtf8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`) },
        { name: 'xl/styles.xml', data: xlsxUtf8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>
<fonts count="1"><font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font></fonts>
<fills count="1"><fill><patternFill patternType="none"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`) },
        { name: 'xl/worksheets/sheet1.xml', data: xlsxUtf8(sheet) }
    ];
}

function downloadXlsxFile(entries, filename) {
    const zip = buildXlsxZip(entries);
    const blob = new Blob([zip], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(a.href);
}

async function downloadCatalogPDF() {
    try {
        toast('Gerando catálogo...');
        if (!products || !products.length) { toast('Nenhum produto carregado.', true); return; }
        if (!window.jspdf || !window.jspdf.jsPDF) { toast('Biblioteca de PDF não carregada.', true); return; }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const pageW = 210, pageH = 297, margin = 14, contentW = pageW - margin * 2;
    const brand = '#581c87'; const light = '#5b5466'; const pink = [255, 47, 230];
    const line = (currentChartGroup === 'dymar') ? 'Dymar' : 'Java';
    const dymarLogoData = (currentChartGroup === 'dymar') ? await loadDymarLogoData() : null;
    doc.setProperties({ title: 'Catálogo ' + line });
    const visibleProducts = products.filter(p => p.linha === currentChartGroup && p.visivel !== false);
    const catalogProducts = visibleProducts.length ? visibleProducts : products.filter(p => p.linha === currentChartGroup);
    if (!catalogProducts.length) { toast('Nenhum produto para gerar catálogo.', true); return; }

    // Category order = site order (alphabetical by nome)
    const catNames = [...new Set(catalogProducts.map(p => p.categoria || 'Sem categoria'))];
    const catOrder = [...catNames].sort((a, b) => String(a).localeCompare(String(b), 'pt-BR'));

    // Load image as dataURL (best-effort)
        async function imgDataUrl(url) {
        if (!url) return null;
        if (String(url).startsWith('data:')) return url;
        const tryFetch = async (u) => {
            try {
                const resp = await fetch(u, { mode: 'cors' });
                if (!resp.ok) { console.warn('fetch not ok', resp.status, u); return null; }
                const blob = await resp.blob();
                return await new Promise((resolve) => {
                    const fr = new FileReader();
                    fr.onload = () => resolve(fr.result);
                    fr.onerror = () => resolve(null);
                    fr.readAsDataURL(blob);
                });
            } catch (e) { console.warn('fetch error', u, e && e.message); return null; }
        };
        let r = await tryFetch(url);
        if (r) return r;
        console.warn('image fetch failed (direct):', url);
        try {
            const base = (typeof R2_PUBLIC_BASE_URL === 'string') ? R2_PUBLIC_BASE_URL : '';
            const worker = (typeof R2_WORKER_URL === 'string') ? R2_WORKER_URL : '';
            if (worker) {
                let proxyUrl = null;
                if (base && String(url).startsWith(base)) {
                    const key = String(url).slice(base.length).replace(/^\/+/, '');
                    proxyUrl = worker.replace(/\/+$/, '') + '/image?key=' + encodeURIComponent(key);
                } else {
                    proxyUrl = worker.replace(/\/+$/, '') + '/image?url=' + encodeURIComponent(url);
                }
                console.log('trying proxy:', proxyUrl);
                r = await tryFetch(proxyUrl);
                if (r) return r;
                console.warn('image fetch failed (proxy):', proxyUrl);
            } else {
                console.warn('proxy skipped: R2_WORKER_URL ausente');
            }
        } catch (e) { console.error('proxy error:', e); }
        // Fallback 2: CORS proxy publico
        try {
            const cp = 'https://corsproxy.io/?' + encodeURIComponent(url);
            console.log('trying corsproxy:', cp);
            r = await tryFetch(cp);
            if (r) return r;
            console.warn('image fetch failed (corsproxy):', url);
        } catch (e) { console.error('corsproxy error:', e); }
        return null;
    }

    // Preload images
    const imgCache = new Map();
    const urls = [...new Set(catalogProducts.map(p => (p.imagens && p.imagens.length) ? p.imagens[0] : null).filter(Boolean))];
    await Promise.all(urls.map(async (u) => { imgCache.set(u, await imgDataUrl(u)); }));

    function drawHeader(title) {
        const Hd = 42;
        doc.setFillColor(255, 255, 255); doc.rect(0, 0, pageW, Hd, 'F');
        doc.setFillColor(pink[0], pink[1], pink[2]); doc.rect(0, Hd, pageW, 2.2, 'F');
        const useDymar = (currentChartGroup === 'dymar');
        const logoOk = !!(useDymar && dymarLogoData);
        const headerLogo = logoOk ? dymarLogoData : (typeof COMPANY_LOGO_DATA === 'string' ? COMPANY_LOGO_DATA : null);
        if (headerLogo) {
            try {
                if (logoOk) doc.addImage(headerLogo, 'JPEG', margin, 6, 20, 20);
                else doc.addImage(headerLogo, 'PNG', margin, 6, 32, 22);
            } catch (e) {}
        }
        doc.setTextColor(20, 20, 26); doc.setFont('helvetica', 'bold'); doc.setFontSize(18);
        doc.text(title, pageW / 2, 18, { align: 'center' });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(96, 96, 106);
        doc.text('Linha ' + line + '  •  ' + new Date().toLocaleDateString('pt-BR'), pageW / 2, 27, { align: 'center' });
    }

    function drawFooter() {
        const n = doc.internal.getNumberOfPages();
        doc.setPage(n);
        doc.setFontSize(8); doc.setTextColor(154, 147, 168); doc.setFont('helvetica', 'normal');
        doc.text('Java Distribuidora  •  (12) 99778-0047', pageW / 2, pageH - 8, { align: 'center' });
        doc.text('Página ' + n + '/' + doc.internal.getNumberOfPages(), pageW - margin, pageH - 8, { align: 'right' });
    }

    // First page with Java logo
    if (line === 'Java') {
        doc.addPage();
        doc.setFillColor(255, 255, 255); doc.rect(0, 0, pageW, pageH, 'F');
        const javaLogo = typeof COMPANY_LOGO_DATA === 'string' ? COMPANY_LOGO_DATA : null;
        if (javaLogo) {
            try { doc.addImage(javaLogo, 'PNG', (pageW - 80) / 2, 70, 80, 56); } catch (e) {}
        }
        doc.setFont('helvetica', 'bold'); doc.setFontSize(26); doc.setTextColor(88, 28, 135);
        doc.text('CATÁLOGO JAVA', pageW / 2, 150, { align: 'center' });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(12); doc.setTextColor(96, 96, 106);
        doc.text(new Date().toLocaleDateString('pt-BR'), pageW / 2, 165, { align: 'center' });
        doc.setFontSize(10);
        doc.text('Java Distribuidora  •  (12) 99778-0047', pageW / 2, pageH - 20, { align: 'center' });
    }

    drawHeader('CATÁLOGO DE PRODUTOS');
    let y = 50;

    const cols = 4;
    const cellW = contentW / cols;
    const imgSize = 38;
    const cellH = 70;

    function newPage() {
        doc.addPage();
        drawHeader('CATÁLOGO DE PRODUTOS');
        y = 50;
    }

    catOrder.forEach((cat) => {
        const catProducts = catalogProducts
            .filter(p => (p.categoria || 'Sem categoria') === cat)
            .sort((a, b) => {
                const wa = (a.isdestaque ? 2 : 0) + (a.ispromocao ? 1 : 0);
                const wb = (b.isdestaque ? 2 : 0) + (b.ispromocao ? 1 : 0);
                if (wa !== wb) return wb - wa;
                return String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR');
            });
        if (!catProducts.length) return;

        // Category band
        if (y + 12 > pageH - margin) newPage();
        doc.setFillColor(88, 28, 135); doc.rect(margin, y, contentW, 9, 'F');
        doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
        doc.text(String(cat).toUpperCase(), margin + 4, y + 6.2);
        y += 13;

        // Grid
        let col = 0;
        catProducts.forEach((p) => {
            if (y + cellH > pageH - margin) { newPage(); col = 0; }
            const x = margin + col * cellW;
            const imgUrl = (p.imagens && p.imagens.length) ? p.imagens[0] : null;
            const dataUrl = imgUrl ? imgCache.get(imgUrl) : null;

            // Photo
            const imgX = x + (cellW - imgSize) / 2;
            const imgY = y;
            if (dataUrl) {
                let added = false;
                for (const fmt of ['WEBP', 'PNG', 'JPEG']) {
                    try { doc.addImage(dataUrl, fmt, imgX, imgY, imgSize, imgSize); added = true; break; } catch (e) { /* try next */ }
                }
                if (!added) { console.warn('addImage failed for', imgUrl); }
            } else {
                console.warn('image fetch failed:', imgUrl);
                doc.setFillColor(245, 245, 248); doc.setDrawColor(220, 210, 232); doc.rect(imgX, imgY, imgSize, imgSize, 'FD');
                doc.setFontSize(8); doc.setTextColor(154, 147, 168); doc.setFont('helvetica', 'normal');
                doc.text('sem foto', imgX + imgSize / 2, imgY + imgSize / 2, { align: 'center' });
            }

            // Code
            doc.setFont('helvetica', 'bold'); doc.setFontSize(8.8); doc.setTextColor(88, 28, 135);
            doc.text(String(p.codigo || '—'), x + cellW / 2, imgY + imgSize + 6, { align: 'center' });

            // Description
            doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(30, 30, 40);
            const desc = String(p.nome || '').trim();
            const lines = doc.splitTextToSize(desc, cellW - 4).slice(0, 2);
            let ly = imgY + imgSize + 11;
            lines.forEach((ln) => { doc.text(ln, x + cellW / 2, ly, { align: 'center' }); ly += 4; });

            col++;
            if (col >= cols) { col = 0; y += cellH; }
        });
        if (col > 0) { y += cellH; col = 0; }
        y += 4;
    });

    // Footer on all pages
    const total = doc.internal.getNumberOfPages();
    for (let i = 1; i <= total; i++) {
        doc.setPage(i);
        doc.setFontSize(8); doc.setTextColor(154, 147, 168); doc.setFont('helvetica', 'normal');
        doc.text('Java Distribuidora  •  (12) 99778-0047  •  Catálogo de Produtos', pageW / 2, pageH - 8, { align: 'center' });
        doc.text('Página ' + i + '/' + total, pageW - margin, pageH - 8, { align: 'right' });
    }

    const url = (typeof doc.output === 'function') ? (doc.output('bloburl') || URL.createObjectURL(doc.output('blob'))) : null;
    if (!url) throw new Error('Falha ao gerar blob do PDF');
    const win = window.open(url, '_blank');
    if (!win) toast('Permita pop-ups para ver o PDF.', true);
    toast('Catálogo gerado com ' + catalogProducts.length + ' produtos.');
    } catch (e) { console.error('Catalog PDF error:', e); toast('Erro ao gerar catálogo: ' + (e && e.message ? e.message : e), true); }
}

function exportProductsXlsx() {
    if (!products || !products.length) { toast('Nenhum produto para exportar', true); return; }
    const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const tc = (c, n, v) => `<c r="${c}${n}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
    const nc = (c, n, v) => `<c r="${c}${n}" s="1"><v>${Number(v) || 0}</v></c>`;
    const head = ['Código', 'Unidade', 'Nome do Produto', 'Marca', 'Linha', 'Preço', 'ICMS-ST', 'Embalagem', 'Categoria', 'Estoque', 'Preço de Custo'];
    const rows = ['<row r="1">' + head.map((h, i) => tc(String.fromCharCode(65 + i), 1, h)).join('') + '</row>'];
    products.forEach((p, i) => {
        const n = i + 2;
        rows.push(`<row r="${n}">${tc('A', n, p.codigo || '')}${tc('B', n, p.unidade || 'UN')}${tc('C', n, p.nome || '')}${tc('D', n, p.marca || '')}${tc('E', n, p.linha || 'java')}${nc('F', n, p.preco)}${nc('G', n, p.icmsst)}${nc('H', n, p.embalagem || 1)}${tc('I', n, p.categoria || '')}${nc('J', n, p.estoque)}${nc('K', n, p.preco_custo)}</row>`);
    });
    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols><col min="1" max="1" width="10"/><col min="2" max="2" width="10"/><col min="3" max="3" width="34"/><col min="4" max="4" width="16"/><col min="5" max="5" width="10"/><col min="6" max="6" width="12"/><col min="7" max="7" width="10"/><col min="8" max="8" width="12"/><col min="9" max="9" width="22"/><col min="10" max="10" width="10"/><col min="11" max="11" width="16"/></cols>
<sheetData>${rows.join('')}</sheetData>
</worksheet>`;
    downloadXlsxFile(xlsxEntries(sheet), 'produtos-java.xlsx');
    toast('Exportação concluída: ' + products.length + ' produto(s).');
}

function findZipEOCD(view) {
    const len = view.byteLength;
    for (let i = len - 22; i >= Math.max(0, len - 22 - 65535); i--) {
        if (view.getUint32(i, true) === 0x06054b50) return i;
    }
    return -1;
}

async function readXlsxRows(buf) {
    if (typeof DecompressionStream === 'undefined') throw new Error('navegador não suporta leitura de .xlsx (atualize o navegador)');
    const view = new DataView(buf);
    const eocd = findZipEOCD(view);
    if (eocd < 0) throw new Error('arquivo .xlsx inválido');
    const count = view.getUint16(eocd + 10, true);
    let p = view.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const entries = {};
    for (let i = 0; i < count; i++) {
        const method = view.getUint16(p + 10, true);
        const compSize = view.getUint32(p + 20, true);
        const nameLen = view.getUint16(p + 28, true);
        const extraLen = view.getUint16(p + 30, true);
        const commentLen = view.getUint16(p + 32, true);
        const localOffset = view.getUint32(p + 42, true);
        entries[dec.decode(new Uint8Array(buf, p + 46, nameLen))] = { method, compSize, localOffset };
        p += 46 + nameLen + extraLen + commentLen;
    }
    const readEntry = async (name) => {
        const en = entries[name];
        if (!en) return null;
        const nameLen = view.getUint16(en.localOffset + 26, true);
        const extraLen = view.getUint16(en.localOffset + 28, true);
        const start = en.localOffset + 30 + nameLen + extraLen;
        const bytes = new Uint8Array(buf, start, en.compSize);
        if (en.method === 0) return dec.decode(bytes);
        if (en.method === 8) {
            const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
            return dec.decode(await new Response(stream).arrayBuffer());
        }
        throw new Error('compressão não suportada');
    };
    const sheetName = Object.keys(entries).find(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
    if (!sheetName) throw new Error('planilha não encontrada no arquivo');
    const sheetXml = await readEntry(sheetName);
    const ssXml = await readEntry('xl/sharedStrings.xml');
    let shared = [];
    if (ssXml) {
        const sdoc = new DOMParser().parseFromString(ssXml, 'application/xml');
        shared = Array.from(sdoc.getElementsByTagName('si')).map(si => Array.from(si.getElementsByTagName('t')).map(t => t.textContent).join(''));
    }
    const doc = new DOMParser().parseFromString(sheetXml, 'application/xml');
    const rows = [];
    Array.from(doc.getElementsByTagName('row')).forEach(rowEl => {
        const rIdx = Math.max(0, parseInt(rowEl.getAttribute('r') || (rows.length + 1), 10) - 1);
        const arr = [];
        Array.from(rowEl.getElementsByTagName('c')).forEach(c => {
            const ref = c.getAttribute('r') || '';
            const letters = ref.replace(/[0-9]/g, '');
            const colIdx = letters ? (letters.split('').reduce((a, ch) => a * 26 + (ch.charCodeAt(0) - 64), 0) - 1) : arr.length;
            const t = c.getAttribute('t');
            let val = '';
            if (t === 'inlineStr') val = Array.from(c.getElementsByTagName('t')).map(x => x.textContent).join('');
            else { const v = c.getElementsByTagName('v')[0]; val = v ? (t === 's' ? (shared[parseInt(v.textContent, 10)] || '') : v.textContent) : ''; }
            arr[colIdx] = val;
        });
        rows[rIdx] = arr;
    });
    return rows.filter(r => Array.isArray(r) && r.some(x => String(x == null ? '' : x).trim() !== ''));
}

async function handleProductImport(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let rows;
    try {
        const fileBuf = await file.arrayBuffer();
        if (/\.xlsx$/i.test(file.name)) rows = await readXlsxRows(fileBuf);
        else rows = parseCSVText(decodeImportText(fileBuf));
    } catch (err) { console.error('import error:', err); toast('Erro ao ler arquivo: ' + err.message, true); return; }
    if (rows.length < 2) { toast('Arquivo sem dados', true); return; }
    const headers = rows[0].map(importNormalizeHeader);
    const idx = { codigo: headers.indexOf('codigo'), unidade: headers.indexOf('unidade'), nome: Math.max(headers.indexOf('nomedoproduto'), headers.indexOf('nome')), marca: headers.indexOf('marca'), linha: headers.indexOf('linha'), preco: headers.indexOf('preco'), icmsst: headers.indexOf('icmsst'), embalagem: headers.indexOf('embalagem'), categoria: headers.indexOf('categoria'), estoque: headers.indexOf('estoque'), precocusto: headers.indexOf('precodecusto') };
    if (idx.codigo < 0 || idx.nome < 0 || idx.preco < 0) { toast('Headers esperados: Código, Unidade, Nome do Produto, Marca, Linha, Preço, ICMS-ST, Embalagem, Categoria, Estoque, Preço de Custo', true); return; }
    const expectedCols = headers.length;
    const fixPriceSplit = (r) => {
        if (!Array.isArray(r)) return r;
        let last = r.length - 1;
        while (last >= 0 && String(r[last] == null ? '' : r[last]).trim() === '') last--;
        if (last < r.length - 1) r = r.slice(0, last + 1);
        if (r.length <= expectedCols || idx.preco < 0) return r;
        const merged = r.slice(idx.preco).join(',');
        if (!merged.includes(',') || importPrice(merged) <= 0) return r;
        return r.slice(0, idx.preco).concat([merged]);
    };
    const dataRows = rows.slice(1).map(fixPriceSplit);
    if (dataRows.length > 1000) { toast('Máximo de 1000 produtos por importação', true); return; }
    const UNIDADES = ['UN', 'KG', 'MT', 'M2', 'M3', 'LT', 'PAR', 'KIT', 'CX', 'PC'];
    importRows = dataRows.map((r, originalIndex) => {
        const cell = (i) => (i >= 0 && r[i] != null ? String(r[i]).trim() : '');
        const has = (k) => idx[k] >= 0;
        const codigo = cell(idx.codigo);
        const existing = products.find(p => p.codigo && String(p.codigo).toLowerCase() === codigo.toLowerCase()) || null;
        const isNew = !existing;
        const catRaw = has('categoria') ? cell(idx.categoria) : '';
        const catMatch = catRaw ? categories.find(c => ((c.nome || '')).toLowerCase() === catRaw.toLowerCase()) : null;
        let error = '';
        if (!codigo) error = 'Código obrigatório';
        else if (catRaw && categories.length && !catMatch) error = 'Categoria inexistente: ' + catRaw;
        else if (isNew) {
            if (!cell(idx.nome)) error = 'Nome do produto obrigatório';
            else if (!/^(java|dymar)$/.test(cell(idx.linha).toLowerCase())) error = 'Linha deve ser Java ou Dymar';
            else if (!(importPrice(cell(idx.preco)) > 0)) error = 'Preço inválido';
        }
        const update = {};
        const diff = [];
        const fmtP = (n) => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ',');
        const upd = (k, a, b, label, fmt) => {
            const av = fmt ? fmt(a) : String(a == null ? '' : a);
            const bv = fmt ? fmt(b) : String(b == null ? '' : b);
            if (av === bv) return;
            diff.push(label + ': ' + av + ' → ' + bv);
            update[k] = b;
        };
        if (!error && !isNew) {
            if (has('nome') && cell(idx.nome) !== '') upd('nome', existing.nome || '', cell(idx.nome), 'nome');
            if (has('marca') && cell(idx.marca) !== '') upd('marca', existing.marca || '', cell(idx.marca), 'marca');
            if (has('unidade') && cell(idx.unidade) !== '') { let u = cell(idx.unidade).toUpperCase(); if (!UNIDADES.includes(u)) u = existing.unidade || 'UN'; upd('unidade', (existing.unidade || 'UN').toUpperCase(), u, 'unidade'); }
            if (has('linha') && /^(java|dymar)$/.test(cell(idx.linha).toLowerCase())) upd('linha', existing.linha || '', cell(idx.linha).toLowerCase(), 'linha');
            if (has('preco') && cell(idx.preco) !== '' && importPrice(cell(idx.preco)) > 0) upd('preco', Number(existing.preco) || 0, importPrice(cell(idx.preco)), 'preço', fmtP);
            if (has('icmsst') && cell(idx.icmsst) !== '') upd('icmsst', Number(existing.icmsst) || 0, importPrice(cell(idx.icmsst)), 'ICMS-ST', (n) => Number(n || 0).toLocaleString('pt-BR') + '%');
            if (has('embalagem') && cell(idx.embalagem) !== '') { let v = parseInt(cell(idx.embalagem), 10); if (!(v >= 1) || v > 999) v = Number(existing.embalagem) > 1 ? Number(existing.embalagem) : 1; upd('embalagem', Number(existing.embalagem) || 1, v, 'embalagem'); }
            if (has('estoque') && cell(idx.estoque) !== '') upd('estoque', Number(existing.estoque) || 0, parseInt(cell(idx.estoque), 10) || 0, 'estoque');
            if (has('precocusto') && cell(idx.precocusto) !== '') upd('preco_custo', Number(existing.preco_custo) || 0, importPrice(cell(idx.precocusto)), 'preço de custo', fmtP);
            if (catMatch && (existing.categoria || '') !== catMatch.nome) upd('categoria', existing.categoria || '(vazia)', catMatch.nome, 'categoria');
        }
        const skip = !error && !isNew && !diff.length;
        const nome = isNew ? cell(idx.nome) : (update.nome !== undefined ? update.nome : existing.nome);
        const marca = isNew ? cell(idx.marca) : (update.marca !== undefined ? update.marca : existing.marca);
        const unidade = isNew ? (UNIDADES.includes(cell(idx.unidade).toUpperCase()) ? cell(idx.unidade).toUpperCase() : 'UN') : (update.unidade !== undefined ? update.unidade : (existing.unidade || 'UN'));
        const linha = isNew ? (cell(idx.linha).toLowerCase() === 'java' ? 'java' : 'dymar') : (update.linha !== undefined ? update.linha : existing.linha);
        const icmsst = isNew ? (idx.icmsst >= 0 ? importPrice(cell(idx.icmsst)) : 0) : (update.icmsst !== undefined ? update.icmsst : (Number(existing.icmsst) || 0));
        const embalagem = isNew ? (idx.embalagem >= 0 ? (parseInt(cell(idx.embalagem), 10) || 1) : 1) : (update.embalagem !== undefined ? update.embalagem : (Number(existing.embalagem) > 1 ? Number(existing.embalagem) : 1));
        const preco = isNew ? importPrice(cell(idx.preco)) : (update.preco !== undefined ? update.preco : (Number(existing.preco) || 0));
        const precoCusto = isNew ? (idx.precocusto >= 0 ? importPrice(cell(idx.precocusto)) : 0) : (update.preco_custo !== undefined ? update.preco_custo : (Number(existing.preco_custo) || 0));
        const estoque = isNew ? (idx.estoque >= 0 ? parseInt(cell(idx.estoque), 10) || 0 : 0) : (update.estoque !== undefined ? update.estoque : (Number(existing.estoque) || 0));
        const categoria = isNew ? (catMatch ? catMatch.nome : catRaw) : (update.categoria !== undefined ? update.categoria : existing.categoria);
        return { codigo, existing, isNew, nome, marca, unidade, linha, categoria, icmsst, embalagem, preco: Number(preco) || 0, precoCusto: Number(precoCusto) || 0, estoque: Number(estoque) || 0, update, diff, skip, originalIndex, ok: !error, error };
    });
    const seen = {};
    importRows.forEach(r => {
        const k = String(r.codigo).toLowerCase();
        if (r.ok && seen[k]) { r.ok = false; r.error = 'Código duplicado no arquivo'; }
        else if (r.ok) seen[k] = r.originalIndex;
    });
    renderImportModal();
    document.getElementById('importModal').classList.add('open');
}

function renderImportModal() {
    const novos = importRows.filter(r => r.ok && r.isNew).length;
    const atualiza = importRows.filter(r => r.ok && !r.isNew && !r.skip).length;
    const iguais = importRows.filter(r => r.ok && r.skip).length;
    const bad = importRows.filter(r => !r.ok).length;
    document.getElementById('importSummary').innerHTML =
        '<span class="imp-summary-ok"><i class="fas fa-plus-circle"></i> ' + novos + ' novo(s)</span>' +
        '<span class="imp-summary-upd' + (atualiza ? '' : ' imp-summary-hide') + '"><i class="fas fa-sync-alt"></i> ' + atualiza + ' atualização(ões)</span>' +
        '<span class="imp-summary-skip' + (iguais ? '' : ' imp-summary-hide') + '"><i class="fas fa-minus-circle"></i> ' + iguais + ' sem alteração</span>' +
        '<span class="imp-summary-err' + (bad ? '' : ' imp-summary-hide') + '"><i class="fas fa-exclamation-triangle"></i> ' + bad + ' com erro</span>';
    document.getElementById('importTableBody').innerHTML = importRows.map(r => {
        const badge = !r.ok ? '<span class="imp-badge imp-badge-err">Erro</span>'
            : r.skip ? '<span class="imp-badge imp-badge-skip">Sem alteração</span>'
            : r.isNew ? '<span class="imp-badge imp-badge-ok">Novo</span>'
            : '<span class="imp-badge imp-badge-upd">Atualizar</span>';
        const motivo = r.error ? escapeHtml(r.error)
            : r.skip ? 'Cadastro idêntico — será ignorado'
            : r.diff.length ? r.diff.map(d => escapeHtml(d)).join('<br>')
            : '';
        return `<tr class="${r.ok ? 'imp-row-ok' : 'imp-row-err'}">
            <td>${badge}</td>
            <td>${escapeHtml(r.codigo)}</td>
            <td>${escapeHtml(r.nome)}</td>
            <td>${escapeHtml(r.marca)}</td>
            <td>${r.linha ? (r.linha === 'dymar' ? 'Dymar' : 'Java') : '-'}</td>
            <td>${r.icmsst > 0 ? (Number(r.icmsst).toLocaleString('pt-BR') + '%') : '—'}</td>
            <td>${r.embalagem || 1}</td>
            <td>${formatPrice(r.preco)}</td>
            <td>${r.precoCusto > 0 ? formatPrice(r.precoCusto) : '—'}</td>
            <td>${motivo}</td>
            <td>${r.ok && !r.skip ? `<button class="icon-btn" onclick="prefillImportRow(${r.originalIndex})" title="Abrir no formulário de produto"><i class="fas fa-pen"></i></button>` : ''}</td>
        </tr>`;
    }).join('');
}

function prefillImportRow(i) {
    const r = importRows.find(x => x.originalIndex === i);
    if (!r) return;
    openProductModal(r.existing ? r.existing.id : null);
    document.getElementById('prodCodigo').value = r.codigo;
    document.getElementById('prodUnidade').value = r.unidade;
    document.getElementById('prodNome').value = r.nome;
    document.getElementById('prodMarca').value = r.marca;
    document.getElementById('prodLinha').value = r.linha;
    document.getElementById('prodIcmsSt').value = priceInput(r.icmsst);
    document.getElementById('prodEmbalagem').value = parseInt(r.embalagem) > 1 ? parseInt(r.embalagem) : 1;
    toggleIcmsField();
    document.getElementById('prodPreco').value = priceInput(r.preco);
    document.getElementById('prodPrecoCusto').value = priceInput(r.precoCusto);
    if (r.categoria) {
        const sel = document.getElementById('prodCategoria');
        const opt = Array.prototype.find.call(sel.options, o => o.value === r.categoria);
        if (opt) sel.value = r.categoria; else sel.value = '';
    }
}

async function confirmImport() {
    const valid = importRows.filter(r => r.ok && !r.skip);
    if (!valid.length) { toast('Nenhuma alteração para importar', true); return; }
    const btn = document.getElementById('importConfirm');
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Importando...';
    let imported = 0, updated = 0, failed = 0;
    const padraoCategoria = document.getElementById('prodCategoria') ? document.getElementById('prodCategoria').value : '';
    const nowIso = new Date().toISOString();
    for (let i = 0; i < valid.length; i += 50) {
        const batch = valid.slice(i, i + 50);
        const results = await Promise.all(batch.map(async (row) => {
            try {
                if (row.existing) {
                    await adminCall('admin_salvar_produto', { _payload: Object.assign({}, row.update, { id: row.existing.id, updated_at: nowIso }) });
                    updated++;
                } else {
                    const payload = { codigo: row.codigo || null, nome: row.nome, marca: row.marca || '', categoria: row.categoria || padraoCategoria, subcategoria: null, preco: row.preco, preco_custo: row.precoCusto || 0, unidade: row.unidade, estoque: row.estoque || 0, descricao: '', palavraschave: [], imagens: [], isdestaque: false, ispromocao: false, precopromocional: 0, somente_orcamento: false, linha: row.linha, icmsst: row.icmsst || 0, embalagem: Math.max(1, parseInt(row.embalagem, 10) || 1), visivel: true, updated_at: nowIso };
                    await adminCall('admin_salvar_produto', { _payload: payload });
                    imported++;
                }
            } catch (err) { failed++; console.error('import row error:', err); }
        }));
    }
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-file-import"></i> Confirmar Importação';
    await loadProducts();
    renderProducts();
    document.getElementById('importModal').classList.remove('open');
    toast('Importação concluída: ' + imported + ' criado(s), ' + updated + ' atualizado(s)' + (failed ? ', ' + failed + ' com erro' : ''));
}

// ---------- Categories ----------
async function renderCategories() { const el = document.getElementById('categoryList'); if (!categories.length) { el.innerHTML = '<div class="empty-state"><i class="fas fa-folder-open"></i><p>Nenhuma categoria</p></div>'; return; } el.innerHTML = categories.map(c => `<div class="cat-row"><span><i class="fas fa-folder" style="color:var(--accent);margin-right:8px"></i>${escapeHtml(c.nome)}</span><div class="cat-row-actions"><input type="text" class="dash-input" id="subcatInput_${c.id}" placeholder="Adicionar subcategoria" style="min-width:180px;margin-right:6px"><button class="icon-btn" onclick="addSubcategory('${c.id}')" title="Adicionar subcategoria"><i class="fas fa-plus"></i></button><button class="icon-btn danger" onclick="deleteCategory('${c.id}')" title="Excluir"><i class="fas fa-trash"></i></button></div></div>`).join(''); }

async function loadCategories() { try { let all = []; let from = 0; while (true) { const { data, error } = await db.from(SUPABASE_CATEGORIES_TABLE).select('*').order('id', { ascending: true }).range(from, from + 499); if (error) throw error; if (!data || !data.length) break; all = all.concat(data); if (data.length < 500) break; from += 500; } try { const { data: subs } = await db.from(SUPABASE_SUBCATEGORIES_TABLE).select('*').order('id', { ascending: true }); all = all.map(c => ({ ...c, subcategorias: (subs || []).filter(s => s.categoria === c.nome).map(s => s.nome) })); } catch (e) { console.error('Subcats:', e); } categories = all; } catch (e) { console.error('Erro ao carregar categorias:', e); categories = []; } }

async function addCategory() { const input = document.getElementById('newCategoryName'); const name = input.value.trim(); if (!name) { toast('Digite um nome', true); return; } try { await adminCall('admin_salvar_categoria', { _nome: name }); } catch (e) { toast('Erro: ' + e.message, true); return; } input.value = ''; await loadCategories(); renderCategories(); trackAction('Categoria adicionada: ' + name); toast('Categoria adicionada'); }
async function deleteCategory(id) { const c = categories.find(x => String(x.id) === String(id)); if (!c) return; if (!confirm('Excluir a categoria "' + c.nome + '"?')) return; try { await adminCall('admin_excluir_categoria', { _id: id }); } catch (e) { toast('Erro: ' + e.message, true); return; } await loadCategories(); renderCategories(); trackAction('Categoria excluída: ' + c.nome); toast('Categoria excluída'); }
async function addSubcategory(catId) { const c = categories.find(x => String(x.id) === String(catId)); if (!c) return; const input = document.getElementById('subcatInput_' + catId); const name = input.value.trim(); if (!name) { toast('Digite a subcategoria', true); return; } try { await adminCall('admin_salvar_subcategoria', { _nome: name, _categoria: c.nome }); } catch (e) { toast('Erro: ' + e.message, true); return; } await loadCategories(); renderCategories(); toast('Subcategoria adicionada'); }

// ---------- Clients ----------
async function loadClients() { try { const data = await adminCall('admin_listar_clientes', {}); clients = Array.isArray(data) ? data : []; } catch (e) { console.error('Erro ao carregar clientes:', e); clients = []; } }

function renderClients() { const search = document.getElementById('clientSearch').value.trim().toLowerCase(); let list = clients; if (search) list = list.filter(c => (c.razao_social || '').toLowerCase().includes(search) || (c.cnpj || '').toLowerCase().includes(search) || (c.email || '').toLowerCase().includes(search)); const el = document.getElementById('clientList'); if (!list.length) { el.innerHTML = '<div class="empty-state"><i class="fas fa-users"></i><p>Nenhum cliente cadastrado</p></div>'; return; } el.innerHTML = list.map(c => `<div class="client-item"><div class="client-info"><div class="client-name">${escapeHtml(c.razao_social)} ${c.senha_padrao ? '<span class="pw-default-badge">senha padrão</span>' : ''}</div><div class="client-meta"><span>#${c.id}</span><span><i class="fas fa-envelope"></i>${escapeHtml(c.email || '')}</span>${c.cnpj ? `<span><i class="fas fa-building"></i>${escapeHtml(formatCnpj(c.cnpj))}</span>` : ''}${c.telefone ? `<span><i class="fas fa-phone"></i>${escapeHtml(c.telefone)}</span>` : ''}</div></div><div class="client-actions"><button class="icon-btn" onclick="openClientModal('${c.id}')" title="Editar"><i class="fas fa-pen"></i></button><button class="icon-btn danger" onclick="deleteClient('${c.id}')" title="Excluir"><i class="fas fa-trash"></i></button></div></div>`).join(''); }

function openClientModal(id) { const c = id ? clients.find(x => String(x.id) === String(id)) : null; document.getElementById('clientModalTitle').textContent = c ? 'Editar Cliente' : 'Novo Cliente'; document.getElementById('clientId').value = c ? c.id : ''; document.getElementById('clRazao').value = c ? c.razao_social : ''; document.getElementById('clCnpj').value = c ? (c.cnpj || '') : ''; document.getElementById('clEmail').value = c ? (c.email || '') : ''; document.getElementById('clTelefone').value = c ? (c.telefone || '') : ''; document.getElementById('clSenha').value = ''; const hint = document.getElementById('clSenhaHint'); if (!c) { hint.textContent = 'Se deixar em branco, a senha será o CNPJ somente com números.'; } else { hint.textContent = 'Deixe em branco para manter a senha atual. Senha padrão usada no cadastro: ' + (cnpjDigits(c.cnpj) || '—'); } const _chkMesmaLoja = document.getElementById('clMesmaLoja'); if (_chkMesmaLoja) _chkMesmaLoja.checked = false; document.getElementById('clientModal').classList.add('open'); }
function closeClientModal() { document.getElementById('clientModal').classList.remove('open'); }

async function saveClient(e) { e.preventDefault(); try { const id = document.getElementById('clientId').value; const razao = document.getElementById('clRazao').value.trim(); const cnpj = document.getElementById('clCnpj').value.trim(); const email = document.getElementById('clEmail').value.trim().toLowerCase(); const telefone = document.getElementById('clTelefone').value.trim(); const manualSenha = document.getElementById('clSenha').value; const mesmaLoja = !!(document.getElementById('clMesmaLoja') && document.getElementById('clMesmaLoja').checked); const _cliAtual = id ? clients.find(x => String(x.id) === String(id)) : null; const _cnpjAtual = _cliAtual && _cliAtual.cnpj ? _cliAtual.cnpj.replace(/\D/g, '') : ''; if (!razao || !email) { toast('Preencha razão social e email', true); return; } const cnpjDV = cnpj && cnpj.replace(/\D/g, ''); if (cnpjDV && !mesmaLoja && cnpjDV !== _cnpjAtual) { const duplicado = clients.some(c => String(c.id) !== String(id) && c.cnpj && c.cnpj.replace(/\D/g, '') === cnpjDV); if (duplicado) { toast('Já existe um cliente com este CNPJ. Se for outra unidade da mesma loja, marque a opção "Outra unidade da mesma loja".', true); return; } } const isNew = !id; let error; try { const cli = { razao_social: razao, cnpj: cnpj, email: email, telefone: telefone, novo: isNew }; if (isNew) { const pw = manualSenha || cnpjDigits(cnpj); if (!pw) { toast('Informe uma senha ou preencha o CNPJ', true); return; } cli.senha = await sha256Hex(pw); cli.senha_trocada = !!manualSenha; } else if (manualSenha) { cli.senha = await sha256Hex(manualSenha); } if (id) cli.id = id; await adminCall('admin_salvar_cliente', { _cliente: cli }); } catch (err2) { error = err2; } if (error) { if (/duplicate|unique|clientes_email|23505/i.test(error.message)) { toast('Já existe um cliente com este email', true); } else { toast('Erro: ' + error.message, true); } return; } closeClientModal(); await loadClients(); renderClients(); trackAction((id ? 'Cliente atualizado' : 'Cliente cadastrado') + ': ' + razao); toast(id ? 'Cliente atualizado' : 'Cliente cadastrado'); } catch (err) { console.error('saveClient error:', err); toast('Erro ao salvar', true); } }

async function deleteClient(id) { const c = clients.find(x => String(x.id) === String(id)); if (!c) return; if (!confirm('Excluir o cliente "' + c.razao_social + '"?')) return; try { await adminCall('admin_excluir_cliente', { _id: id }); } catch (e) { toast('Erro: ' + e.message, true); return; } await loadClients(); renderClients(); trackAction('Cliente excluído: ' + c.razao_social); toast('Cliente excluído'); }

function renderVisitLeads() {
    const el = document.getElementById('visitLeadList');
    const info = document.getElementById('visitCountInfo');
    if (!el || !clients.length) { if (el) el.innerHTML = '<div class="empty-state"><i class="fas fa-calendar-check"></i><p>Nenhum cliente cadastrado</p></div>'; return; }
    const cutoff = Date.now() - 45 * 86400000;
    const lastBuy = {};
    quotes.filter(q => q.status === 'concluido').forEach(q => {
        const key = String((q.email || q.nome_cliente || '') + '|').toLowerCase();
        if (!key || key === '|') return;
        const t = saleDate(q).getTime();
        if (!(key in lastBuy) || t > lastBuy[key]) lastBuy[key] = t;
    });
    const list = clients.filter(c => {
        const keys = [String(c.email || '').toLowerCase(), String(c.razao_social || '').toLowerCase()];
        let bought = false, lastT = 0;
        keys.forEach(k => { if (!k) return; if (k in lastBuy) { bought = true; if (lastBuy[k] > lastT) lastT = lastBuy[k]; } });
        if (!bought) return false;
        return lastT < cutoff;
    });
    const search = document.getElementById('visitSearch').value.trim().toLowerCase();
    if (search) { const filtered = list.filter(c => (c.razao_social || '').toLowerCase().includes(search) || (c.email || '').toLowerCase().includes(search) || (c.cnpj || '').toLowerCase().includes(search)); list.length = 0; list.push(...filtered); }
    if (info) info.textContent = list.length + (list.length === 1 ? ' cliente para visita' : ' clientes para visita');
    if (!list.length) { el.innerHTML = '<div class="empty-state"><i class="fas fa-check-circle"></i><p>Nenhum cliente precisa de visita. Todos compraram nos últimos 45 dias ou nunca compraram.</p></div>'; return; }
    el.innerHTML = list.sort((a, b) => {
        const la = (function (c) { const keys = [String(c.email || '').toLowerCase(), String(c.razao_social || '').toLowerCase()]; let t = 0; keys.forEach(k => { if (k && k in lastBuy && lastBuy[k] > t) t = lastBuy[k]; }); return t; })(a);
        const lb = (function (c) { const keys = [String(c.email || '').toLowerCase(), String(c.razao_social || '').toLowerCase()]; let t = 0; keys.forEach(k => { if (k && k in lastBuy && lastBuy[k] > t) t = lastBuy[k]; }); return t; })(b);
        return la - lb;
    }).map(c => {
        const keys = [String(c.email || '').toLowerCase(), String(c.razao_social || '').toLowerCase()];
        let lastT = 0; keys.forEach(k => { if (k && k in lastBuy && lastBuy[k] > lastT) lastT = lastBuy[k]; });
        const days = Math.floor((Date.now() - lastT) / 86400000);
        const phone = c.telefone ? String(c.telefone).replace(/\D/g, '') : '';
        const wa = phone ? `href="https://wa.me/55${phone}?text=${encodeURIComponent('Olá! Vimos que já faz ' + days + ' dias desde sua última compra. Queremos agendar uma visita para apresentar as novas condições.')}" target="_blank"` : 'disabled';
        return `<div class="client-item"><div class="client-info"><div class="client-name">${escapeHtml(c.razao_social)}</div><div class="client-meta"><span><i class="fas fa-envelope"></i>${escapeHtml(c.email || '')}</span>${c.cnpj ? `<span><i class="fas fa-building"></i>${escapeHtml(formatCnpj(c.cnpj))}</span>` : ''}${c.telefone ? `<span><i class="fas fa-phone"></i>${escapeHtml(c.telefone)}</span>` : ''}<span class="visit-days"><i class="fas fa-clock"></i>${days} dias sem comprar</span></div></div><div class="client-actions"><a class="btn btn-primary btn-sm" ${wa} title="Agendar visita"><i class="fab fa-whatsapp"></i> Agendar Visita</a></div></div>`;
    }).join('');
}

// ---------- Prioridade por frequência ----------
function renderVisitFrequencia() {
    const el = document.getElementById('visitFreqList');
    const empty = document.getElementById('visitFreqEmpty');
    if (!el || !clients.length) { if (empty) empty.style.display = ''; return; }
    const buyDates = {};
    quotes.filter(q => q.status === 'concluido').forEach(q => {
        const keys = [String((q.email || '') + '|').toLowerCase(), String((q.nome_cliente || '') + '|').toLowerCase()];
        keys.forEach(k => { if (!k || k === '|') return; if (!buyDates[k]) buyDates[k] = []; buyDates[k].push(saleDate(q).getTime()); });
    });
    Object.keys(buyDates).forEach(k => buyDates[k].sort((a, b) => a - b));
    const rows = [];
    clients.forEach(c => {
        const keys = [String((c.email || '') + '|').toLowerCase(), String((c.razao_social || '') + '|').toLowerCase()];
        const dates = [];
        keys.forEach(k => { if (buyDates[k]) buyDates[k].forEach(t => dates.push(t)); });
        if (dates.length < 2) return;
        dates.sort((a, b) => a - b);
        let sum = 0, count = 0;
        for (let i = 1; i < dates.length; i++) { const gap = (dates[i] - dates[i - 1]) / 86400000; if (gap > 0) { sum += gap; count++; } }
        if (!count) return;
        const avgInterval = sum / count;
        const last = dates[dates.length - 1];
        const days = Math.floor((Date.now() - last) / 86400000);
        const ratio = days / avgInterval;
        let badge, cls;
        if (ratio >= 3) { badge = 'Alta'; cls = 'prio-high'; }
        else if (ratio >= 2) { badge = 'Média'; cls = 'prio-mid'; }
        else { badge = 'Baixa'; cls = 'prio-low'; }
        rows.push({ c, days, avgInterval, ratio, badge, cls });
    });
    if (!rows.length) { if (el) el.innerHTML = ''; if (empty) empty.style.display = ''; return; }
    if (empty) empty.style.display = 'none';
    el.innerHTML = rows.sort((a, b) => b.ratio - a.ratio).map(r => {
        const c = r.c;
        const phone = c.telefone ? String(c.telefone).replace(/\D/g, '') : '';
        const wa = phone ? `href="https://wa.me/55${phone}?text=${encodeURIComponent('Olá! Notamos que você costuma comprar a cada ' + Math.round(r.avgInterval) + ' dias e já faz ' + r.days + ' dias. Queremos agendar uma visita para repor o estoque com novas condições.')}" target="_blank"` : 'disabled';
        return `<div class="client-item"><div class="client-info"><div class="client-name">${escapeHtml(c.razao_social)} <span class="prio-badge ${r.cls}">${r.badge}</span></div><div class="client-meta"><span><i class="fas fa-envelope"></i>${escapeHtml(c.email || '')}</span>${c.cnpj ? `<span><i class="fas fa-building"></i>${escapeHtml(formatCnpj(c.cnpj))}</span>` : ''}<span><i class="fas fa-repeat"></i>compra a cada ~${Math.round(r.avgInterval)} dias</span><span class="visit-days"><i class="fas fa-clock"></i>${r.days} dias sem comprar</span></div></div><div class="client-actions"><a class="btn btn-primary btn-sm" ${wa} title="Agendar visita"><i class="fab fa-whatsapp"></i> Agendar Visita</a></div></div>`;
    }).join('');
}

// ---------- Manual quote ----------
function openQuoteModal() { document.getElementById('quoteDetailModal').classList.remove('open'); document.getElementById('quoteForm').reset(); const cl = document.getElementById('mqClientList'); if (cl) cl.innerHTML = clients.map(c => `<option value="${escapeHtml(c.razao_social)}">${escapeHtml(c.cnpj || c.email || '')}</option>`).join(''); setMqLine(currentChartGroup === 'dymar' ? 'dymar' : 'java'); renderMqPaymentOptions(0, ''); document.getElementById('quoteModal').classList.add('open'); }
function closeQuoteModal() { document.getElementById('quoteModal').classList.remove('open'); }

function setMqLine(line) {
    mqLine = line;
    document.querySelectorAll('#mqLineTabs .mq-line-tab').forEach(b => b.classList.toggle('active', b.dataset.mqline === line));
    const pay = document.getElementById('mqPayment');
    if (pay) pay.value = '';
    const container = document.getElementById('mqItems');
    const empty = document.getElementById('mqItemsEmpty');
    if (container) container.innerHTML = '';
    if (empty) empty.classList.remove('hidden');
    addQuoteItem();
    updateQuoteTotal();
}

function addQuoteItem() {
    const container = document.getElementById('mqItems');
    const empty = document.getElementById('mqItemsEmpty');
    const row = document.createElement('div');
    row.className = 'quote-item';
    row.innerHTML = `<div class="qi-product qi-code-wrap"><input type="text" class="qi-code qiData" placeholder="Código..." autocomplete="off"><div class="qi-code-list"></div></div><div class="qi-product qi-name-wrap"><input type="text" class="qi-search qiData" placeholder="Produto..." autocomplete="off"><div class="qi-list"></div></div><input type="text" class="qi-unit qiData" inputmode="decimal" placeholder="Unitário R$" title="Preço unitário (editável)" aria-label="Preço unitário"><input type="text" class="qi-qty qiData" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="1" min="1" step="1" aria-label="Quantidade"><input type="text" class="qi-desc qiData" inputmode="decimal" value="" placeholder="%" title="Desconto (%) — aceita decimais" aria-label="Desconto (%)"><span class="qi-sub qiData"></span><button type="button" class="icon-btn danger" title="Remover item"><i class="fas fa-trash"></i></button>`;
    const codeInput = row.querySelector('.qi-code');
    const searchInput = row.querySelector('.qi-search');
    const unitInput = row.querySelector('.qi-unit');
    const qtyInput = row.querySelector('.qi-qty');
    const descInput = row.querySelector('.qi-desc');
    const subEl = row.querySelector('.qi-sub');
    const codeList = row.querySelector('.qi-code-list');
    const listEl = row.querySelector('.qi-list');
    const selProduct = { id: null, nome: '', codigo: '', preco: 0, unidade: '' };

    // Aceita "1.234,56" e "1234.56" / "12,5" e "12.5".
    function parseMoney(v) {
        let s = String(v == null ? '' : v).replace(/[^\d.,]/g, '').trim();
        if (!s) return 0;
        if (s.indexOf(',') !== -1) s = s.replace(/\./g, '').replace(',', '.');
        else { const parts = s.split('.'); if (parts.length > 2) s = parts.slice(0, -1).join('') + '.' + parts[parts.length - 1]; }
        const n = parseFloat(s);
        return isFinite(n) ? n : 0;
    }
    function fmtPct(n) { return String(Math.round(n * 100) / 100).replace('.', ','); }
    function basePrice() { return selProduct.id ? (Number(selProduct.preco) || 0) : (parseFloat(row.dataset.preco) || 0); }
    function readDesc() {
        const v = parseFloat(String(descInput.value).replace(',', '.'));
        return (isFinite(v) && v > 0) ? Math.min(100, v) : 0;
    }
    function qtyNow(persist) {
        const emb = parseInt(qtyInput.min) || 1;
        const raw = String(qtyInput.value).replace(/\D/g, '');
        let qty = parseInt(raw) || emb;
        // Enquanto digita, vale o numero digitado. O multiplo da embalagem
        // e aplicado no blur (persist) ou ao escolher o produto.
        if (persist && emb > 1 && qty % emb) qty = Math.ceil(qty / emb) * emb;
        if (persist && raw !== '' && Number(raw) !== qty) qtyInput.value = String(qty);
        return qty;
    }
    function setSubtotal(unit, qty) {
        subEl.textContent = (unit > 0 && qty > 0) ? formatPrice(unit * qty) : '';
        updateQuoteTotal();
    }
    function fillFields() { codeInput.value = selProduct.codigo || ''; searchInput.value = selProduct.nome || ''; }

    // Preço unitário digitado -> recalcula o % de desconto.
    function applyUnit() {
        const qty = qtyNow();
        if (String(unitInput.value).trim() === '') { setSubtotal(0, qty); return; }
        const unit = parseMoney(unitInput.value);
        const base = basePrice();
        if (base > 0) {
            const pct = (1 - unit / base) * 100;
            descInput.value = pct > 0 ? fmtPct(Math.min(100, pct)) : '';
        }
        setSubtotal(unit, qty);
    }
    // % de desconto digitado (aceita decimais) -> recalcula o preço unitário.
    function applyDesc() {
        const qty = qtyNow();
        const base = basePrice();
        const pct = readDesc();
        const unit = base > 0 ? base * (1 - pct / 100) : parseMoney(unitInput.value);
        if (base > 0) unitInput.value = priceInput(unit);
        setSubtotal(unit, qty);
    }
    function updateSub() { setSubtotal(parseMoney(unitInput.value), qtyNow()); }

    function selectProduct(p) {
        selProduct.id = p.id; selProduct.nome = p.nome; selProduct.codigo = p.codigo;
        selProduct.preco = Number(p.preco) || 0; selProduct.unidade = p.unidade || '';
        selProduct.embalagem = parseInt(p.embalagem) || 1;
        row.dataset.codigo = p.codigo || '';
        row.dataset.preco = String(Number(p.preco) || 0);
        row.dataset.icmsst = String(Number(p.icmsst) || 0);
        const emb = selProduct.embalagem > 1 ? selProduct.embalagem : 1;
        qtyInput.min = emb; qtyInput.step = emb;
        qtyInput.placeholder = String(emb);
        // Quantidade abaixo do minimo vira o proprio placeholder (nada de "1" fixo no campo).
        if (qtyInput.value !== '' && (parseInt(qtyInput.value) || 1) < emb) qtyInput.value = '';
        qtyNow(true);
        fillFields();
        codeList.classList.remove('open'); listEl.classList.remove('open');
        applyDesc();
    }
    let debT;
    searchInput.addEventListener('input', () => { selProduct.id = null; clearTimeout(debT); debT = setTimeout(() => { const t = searchInput.value.trim().toLowerCase(); listEl.innerHTML = ''; if (!t) { listEl.classList.remove('open'); updateSub(); return; } const matches = products.filter(p => p.visivel !== false && p.linha === mqLine && ((p.nome || '').toLowerCase().includes(t) || (p.codigo || '').toLowerCase().includes(t) || (p.marca || '').toLowerCase().includes(t) || ((p.palavraschave || []).join(' ').toLowerCase().includes(t)))).slice(0, 30); matches.forEach(p => { const opt = document.createElement('div'); opt.className = 'qi-opt'; opt.innerHTML = `<strong>${escapeHtml(p.nome || '')}</strong> <small>#${escapeHtml(p.codigo || '—')} · ${escapeHtml(p.marca || '')} · ${formatPrice(p.preco)}</small>`; opt.addEventListener('mousedown', (ev) => { ev.preventDefault(); selectProduct(p); }); listEl.appendChild(opt); }); if (matches.length) listEl.classList.add('open'); else listEl.classList.remove('open'); }, 180); });
    let debC;
    codeInput.addEventListener('input', () => { selProduct.id = null; if (codeInput.classList.contains('resolved')) codeInput.classList.remove('resolved'); clearTimeout(debC); debC = setTimeout(() => { const t = codeInput.value.trim().toLowerCase(); codeList.innerHTML = ''; if (!t) { codeList.classList.remove('open'); updateSub(); return; } const matches = products.filter(p => p.visivel !== false && p.linha === mqLine && (p.codigo || '').toLowerCase().includes(t)).slice(0, 20); matches.forEach(p => { const opt = document.createElement('div'); opt.className = 'qi-opt'; opt.innerHTML = `<strong>#${escapeHtml(p.codigo || '')}</strong> <small>${escapeHtml(p.nome || '')} · ${formatPrice(p.preco)}</small>`; opt.addEventListener('mousedown', (ev) => { ev.preventDefault(); selectProduct(p); }); codeList.appendChild(opt); }); if (matches.length) codeList.classList.add('open'); else codeList.classList.remove('open'); }, 150); });
    codeInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); const c = codeInput.value.trim().toLowerCase(); codeList.innerHTML = ''; codeList.classList.remove('open'); if (!c) return; const exact = products.find(p => p.visivel !== false && p.linha === mqLine && String(p.codigo || '').toLowerCase() === c); 
            if (exact) { selectProduct(exact); codeInput.classList.add('resolved'); } else { const partial = products.filter(p => p.visivel !== false && p.linha === mqLine && (p.codigo || '').toLowerCase().includes(c)); if (partial.length === 1) { selectProduct(partial[0]); codeInput.classList.add('resolved'); } else { searchInput.focus(); } } } }); searchInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); qtyInput.focus(); } }); document.addEventListener('click', (ev) => { if (!listEl.contains(ev.target) && ev.target !== searchInput) listEl.classList.remove('open'); if (!codeList.contains(ev.target) && ev.target !== codeInput) codeList.classList.remove('open'); }); qtyInput.addEventListener('focus', () => { setTimeout(() => { try { qtyInput.select(); } catch (e) {} }, 0); }); qtyInput.addEventListener('input', () => { const clean = qtyInput.value.replace(/\D/g, ''); if (clean !== qtyInput.value) qtyInput.value = clean; setSubtotal(parseMoney(unitInput.value), qtyNow()); }); qtyInput.addEventListener('blur', () => { const clean = qtyInput.value.replace(/\D/g, ''); if (clean !== qtyInput.value) qtyInput.value = clean; setSubtotal(parseMoney(unitInput.value), qtyNow(true)); }); qtyInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); setSubtotal(parseMoney(unitInput.value), qtyNow(true)); qtyInput.blur(); } }); descInput.addEventListener('input', applyDesc); unitInput.addEventListener('input', applyUnit); unitInput.addEventListener('blur', () => { if (unitInput.value !== '') unitInput.value = priceInput(parseMoney(unitInput.value)); }); const delBtn = row.querySelector('.icon-btn'); delBtn.addEventListener('click', () => { row.remove(); if (!container.children.length) addQuoteItem(); updateQuoteTotal(); }); container.appendChild(row); if (empty) empty.classList.add('hidden'); codeInput.focus(); }

// Regras de prazo (mesmas do site): o valor do orçamento libera mais datas.
// <= R$500 -> 1 data; > R$500 -> +2 datas; > R$750 -> +3 datas; > R$1000 -> todas.
// A linha Dymar tem prazos próprios, sempre disponíveis.
const MQ_PRAZO_VISTA = 'À vista';
const MQ_PRAZOS_1DATA = ['7', '14', '21', '28', '35', '42'];
const MQ_PRAZOS_2DATAS = ['7/14', '28/35', '28/56'];
const MQ_PRAZOS_3DATAS = ['7/14/21', '21/28/35', '28/35/42', '28/42/56'];
const MQ_PRAZOS_4DATAS = ['28/35/42/77'];
const MQ_PRAZOS_DYMAR = ['10 dias', '15 dias', '30 dias', '45 dias', '10/20 dias', '30/60 dias', '28/42/56 dias', '30/45/60 dias', '30/60/90 dias', '30/40/50/60 dias'];
const mqPrazoLabel = p => p.indexOf('/') === -1 ? p + ' dias' : p;
function mqPrazoOptions(total) {
    if (String(mqLine || '').toLowerCase() === 'dymar') return [MQ_PRAZO_VISTA].concat(MQ_PRAZOS_DYMAR);
    let prazos = MQ_PRAZOS_1DATA.slice();
    if (total > 500) prazos = prazos.concat(MQ_PRAZOS_2DATAS);
    if (total > 750) prazos = prazos.concat(MQ_PRAZOS_3DATAS);
    if (total > 1000) prazos = prazos.concat(MQ_PRAZOS_4DATAS);
    return [MQ_PRAZO_VISTA].concat(prazos.map(mqPrazoLabel));
}
function renderMqPaymentOptions(total, desired) {
    const input = document.getElementById('mqPayment');
    const list = document.getElementById('mqPaymentOptions');
    if (!input) return;
    const current = (desired !== undefined ? desired : input.value) || '';
    const opts = mqPrazoOptions(total);
    if (list) list.innerHTML = opts.map(o => `<option value="${escapeHtml(o)}"></option>`).join('');
    // Preserva o valor atual (selecionado ou digitado manualmente).
    input.value = current;
}

function updateQuoteTotal() { let total = 0; document.querySelectorAll('#mqItems .quote-item').forEach(row => { const qty = parseInt(row.querySelector('.qi-qty').value) || 1; const sub = row.querySelector('.qi-sub').textContent; const v = parseFloat(String(sub).replace('R$', '').replace(/\./g, '').replace(',', '.')) || 0; total += v; }); const disp = document.getElementById('mqTotalDisplay'); if (disp) disp.textContent = formatPrice(total); renderMqPaymentOptions(total); }

function collectQuoteItems() { const itens = []; document.querySelectorAll('#mqItems .quote-item').forEach(row => { const nome = (row.querySelector('.qi-search').value || '').trim(); const qtyEl = row.querySelector('.qi-qty'); const qty = parseInt(qtyEl.value) || parseInt(qtyEl.min) || 1; const subText = row.querySelector('.qi-sub').textContent; if (!nome || !subText) return; const sub = parseFloat(String(subText).replace('R$', '').replace(/\./g, '').replace(',', '.')) || 0; const di = row.querySelector('.qi-desc'); const dv = di ? parseFloat(String(di.value).replace(',', '.')) : 0; const descPct = (isFinite(dv) && dv > 0) ? Math.round(Math.min(100, dv) * 100) / 100 : 0; const ui = row.querySelector('.qi-unit'); const unitStr = ui ? String(ui.value || '').trim() : ''; const unitFinal = unitStr ? (unitStr.indexOf(',') !== -1 ? (parseFloat(unitStr.replace(/\./g, '').replace(',', '.')) || 0) : (parseFloat(unitStr) || 0)) : 0; let tableUnit = (descPct > 0 && descPct < 100 && qty) ? (sub / qty) / (1 - descPct / 100) : (unitFinal || (qty ? sub / qty : 0)); tableUnit = Math.round((tableUnit || 0) * 100) / 100; const codigo = row.dataset.codigo || ''; const prod = codigo ? products.find(p => p && p.codigo && String(p.codigo).trim().toLowerCase() === String(codigo).trim().toLowerCase()) : null; const icmsst = prod ? (Number(prod.icmsst) || 0) : ((row.dataset.icmsst != null && row.dataset.icmsst !== '') ? (Number(row.dataset.icmsst) || 0) : 0); itens.push({ nome, codigo, quantidade: qty, preco: tableUnit, desconto: descPct, subtotal: sub, icmsst }); }); return itens; }

function editQuote(id) { const q = quotes.find(x => String(x.id) === String(id)); if (!q) return; document.getElementById('quoteDetailModal').classList.remove('open'); document.getElementById('quoteForm').reset(); document.getElementById('mqEditId').value = q.id; mqLine = q.linha === 'dymar' ? 'dymar' : 'java'; document.querySelectorAll('#mqLineTabs .mq-line-tab').forEach(b => b.classList.toggle('active', b.dataset.mqline === mqLine)); const cl = document.getElementById('mqClientList'); if (cl) cl.innerHTML = clients.map(c => `<option value="${escapeHtml(c.razao_social)}">${escapeHtml(c.cnpj || c.email || '')}</option>`).join(''); const container = document.getElementById('mqItems'); if (container) container.innerHTML = ''; (q.itens || []).forEach(it => { addQuoteItem(); const lastRow = container.lastElementChild; if (lastRow) { lastRow.querySelector('.qi-search').value = it.nome || ''; lastRow.querySelector('.qi-code').value = it.codigo || ''; lastRow.dataset.codigo = it.codigo || ''; lastRow.dataset.preco = String(Number(it.preco) || 0); if (it.icmsst != null && it.icmsst !== '') lastRow.dataset.icmsst = String(Number(it.icmsst) || 0); const ep = it.codigo ? products.find(x => x && x.codigo && String(x.codigo) === String(it.codigo)) : null; const embE = ep ? (parseInt(ep.embalagem) || 1) : 1; const rawQtyE = parseInt(it.quantidade) || embE; const qtyE = (embE > 1 && rawQtyE % embE) ? Math.ceil(rawQtyE / embE) * embE : rawQtyE; const qtyElE = lastRow.querySelector('.qi-qty'); qtyElE.value = qtyE; qtyElE.min = embE; qtyElE.step = embE; qtyElE.placeholder = String(embE); const dq = (it.desconto != null && it.desconto !== '') ? Math.max(0, Math.min(100, Number(it.desconto) || 0)) : 0; lastRow.querySelector('.qi-desc').value = dq > 0 ? String(dq).replace('.', ',') : ''; lastRow.querySelector('.qi-unit').value = priceInput((Number(it.preco) || 0) * (1 - dq / 100)); lastRow.querySelector('.qi-sub').textContent = formatPrice((Number(it.preco) || 0) * (1 - dq / 100) * qtyE); } }); updateQuoteTotal(); document.getElementById('mqName').value = q.nome_cliente || ''; document.getElementById('mqPhone').value = q.telefone || ''; const _mqTotal = parseFloat(String(document.getElementById('mqTotalDisplay').textContent).replace('R$', '').replace(/\./g, '').replace(',', '.')) || 0; renderMqPaymentOptions(_mqTotal, q.pagamento || ''); document.getElementById('mqObs').value = ''; document.querySelector('#quoteModal h3').textContent = 'Editar Orçamento'; document.getElementById('quoteModal').classList.add('open'); }

function closeQuoteModal() { document.getElementById('quoteModal').classList.remove('open'); document.getElementById('mqEditId').value = ''; document.querySelector('#quoteModal h3').textContent = 'Novo Orçamento Manual'; }

async function novoCodigoOrcamento() {
    try {
        const { data, error } = await db.rpc('proximo_codigo_orcamento');
        if (!error && data) return String(data);
    } catch (e) { /* usa fallback abaixo */ }
    return 'C-' + String(Math.floor(Math.random() * 10000)).padStart(4, '0');
}

async function saveManualQuote(e) { e.preventDefault(); const editId = document.getElementById('mqEditId').value; const isEdit = !!editId; const nome = document.getElementById('mqName').value.trim(); const tel = document.getElementById('mqPhone').value.trim().replace(/\D/g, ''); const pagamento = String(document.getElementById('mqPayment').value || '').trim().replace(/\s+/g, ' '); const obs = document.getElementById('mqObs').value.trim(); const itens = collectQuoteItems(); const total = itens.reduce((s, i) => s + i.subtotal, 0); if (!nome) { toast('Preencha o nome do cliente', true); return; } if (!itens.length) { toast('Adicione ao menos um produto', true); return; } if (!pagamento) { toast('Informe o prazo de pagamento', true); return; } const mixed = itens.filter(i => i.codigo).map(i => products.find(p => p && p.codigo && String(p.codigo) === String(i.codigo))).filter(p => p && p.linha !== mqLine); if (mixed.length) { toast('Produtos não pertencem à linha selecionada (' + (mqLine === 'dymar' ? 'Dymar' : 'Java') + ')', true); return; } const embBad = itens.filter(i => i.codigo).map(i => ({ it: i, p: products.find(p => p && p.codigo && String(p.codigo) === String(i.codigo)) })).filter(x => x.p && x.p.embalagem > 1 && (x.it.quantidade % x.p.embalagem) !== 0); if (embBad.length) { toast('Produto ' + embBad[0].p.codigo + ' é vendido em caixas de ' + embBad[0].p.embalagem, true); return; } let email = ''; const foundClient = clients.find(c => c && c.razao_social && c.razao_social.toLowerCase() === nome.toLowerCase()); if (foundClient) email = foundClient.email || ''; if (obs) itens.push({ nome: 'Observações: ' + obs, quantidade: 1, subtotal: 0 }); const payload = { nome_cliente: nome, telefone: tel, email, itens, total, pagamento, linha: mqLine, origem: 'manual', updated_at: new Date().toISOString() }; if (!isEdit) { payload.codigo_cliente = await novoCodigoOrcamento(); payload.codigo_retirada = String(Math.floor(1000 + Math.random() * 9000)); payload.status = 'recebido'; payload.status_entrega = 'pendente'; } let error; try { await adminCall('admin_salvar_orcamento', { _payload: payload, _id: isEdit ? editId : null }); } catch (e) { error = e; } if (error) { toast('Erro: ' + error.message, true); return; } closeQuoteModal(); await loadQuotes(); renderQuotes(); trackAction((isEdit ? 'Orçamento atualizado' : 'Orçamento criado') + ' - ' + nome + ' (' + (mqLine === 'dymar' ? 'Dymar' : 'Java') + ') - R$ ' + total.toFixed(2).replace('.', ',')); toast(isEdit ? 'Orçamento atualizado' : 'Orçamento criado'); }

// ---------- Agenda de Visitas (calendário + rotas) ----------
let visits = [];
let visitCalYear = new Date().getFullYear();
let visitCalMonth = new Date().getMonth();
let visitSelectedDate = null;
const VISIT_STATUS_LABEL = { agendada: 'Agendada', realizada: 'Realizada', cancelada: 'Cancelada' };
const ROUTE_COLORS = ['#a855f7', '#00e5ff', '#ff2fe6', '#00ffa3', '#4f6bff', '#ffa502', '#ff5c8a', '#22d3ee', '#a3e635'];

function routeColor(route) {
    if (!route) return '#9a93a8';
    let h = 0;
    for (let i = 0; i < route.length; i++) h = (h * 31 + route.charCodeAt(i)) >>> 0;
    return ROUTE_COLORS[h % ROUTE_COLORS.length];
}
function dateKey(d) { const y = d.getFullYear(); const m = String(d.getMonth() + 1).padStart(2, '0'); const day = String(d.getDate()).padStart(2, '0'); return y + '-' + m + '-' + day; }
function fromKey(k) { const p = String(k).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
function fmtBr(k) { const d = fromKey(k); return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }); }

async function loadVisits() {
    try {
        const data = await adminCall('admin_listar_visitas', {});
        visits = Array.isArray(data) ? data : [];
    } catch (e) { console.error('Erro ao carregar visitas:', e); visits = []; }
}

function agendaFiltered() {
    const f = document.getElementById('visitRouteFilter');
    const route = f ? f.value : '';
    return route ? visits.filter(v => (v.rota || '') === route) : visits.slice();
}

function renderAgenda() {
    renderCalendar();
    renderVisitList();
    renderRouteList();
}

function renderCalendar() {
    const el = document.getElementById('visitCalendar');
    if (!el) return;
    const label = document.getElementById('visitMonthLabel');
    if (label) label.textContent = new Date(visitCalYear, visitCalMonth, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    const byDate = {};
    agendaFiltered().forEach(v => { const k = v.data || ''; if (k) (byDate[k] = byDate[k] || []).push(v); });
    const first = new Date(visitCalYear, visitCalMonth, 1);
    const offset = (first.getDay() + 6) % 7;
    const dim = new Date(visitCalYear, visitCalMonth + 1, 0).getDate();
    const todayKey = dateKey(new Date());
    let html = '<div class="visit-cal-head">' + ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'].map(w => `<span>${w}</span>`).join('') + '</div><div class="visit-cal-grid">';
    for (let i = 0; i < offset; i++) html += '<span class="vc-blank"></span>';
    for (let d = 1; d <= dim; d++) {
        const k = dateKey(new Date(visitCalYear, visitCalMonth, d));
        const dayVisits = byDate[k] || [];
        const isToday = k === todayKey;
        const isSel = k === visitSelectedDate;
        html += `<div class="vc-day ${isToday ? 'today' : ''} ${isSel ? 'selected' : ''}" data-date="${k}"><span class="vc-num">${d}</span><div class="vc-dots">`;
        dayVisits.slice(0, 3).forEach(v => { html += `<span class="vc-dot" style="background:${routeColor(v.rota)}" title="${escapeHtml(v.razao_social)}"></span>`; });
        if (dayVisits.length > 3) html += `<span class="vc-more">+${dayVisits.length - 3}</span>`;
        html += '</div></div>';
    }
    html += '</div>';
    el.innerHTML = html;
    el.querySelectorAll('.vc-day').forEach(cell => {
        cell.addEventListener('click', () => { visitSelectedDate = cell.dataset.date; renderCalendar(); });
    });
}

function visitItemHtml(v, withActions) {
    const st = v.status || 'agendada';
    const doneBtn = withActions && st === 'agendada' ? `<button class="icon-btn" title="Marcar realizada" onclick="setVisitStatus('${v.id}','realizada')"><i class="fas fa-check"></i></button>` : '';
    const cancelBtn = withActions && st === 'agendada' ? `<button class="icon-btn" title="Cancelar visita" onclick="setVisitStatus('${v.id}','cancelada')"><i class="fas fa-ban"></i></button>` : '';
    const editBtn = withActions ? `<button class="icon-btn" title="Editar" onclick="openVisitModal('${v.data}','${v.id}')"><i class="fas fa-pen"></i></button>` : '';
    const delBtn = withActions ? `<button class="icon-btn danger" title="Excluir" onclick="deleteVisit('${v.id}')"><i class="fas fa-trash"></i></button>` : '';
    return `<div class="client-item visit-item" data-status="${st}" style="border-left:4px solid ${routeColor(v.rota)}">
        <div class="client-info">
            <div class="client-name">${escapeHtml(v.razao_social || '(cliente)')} <span class="visit-status visit-status-${st}">${VISIT_STATUS_LABEL[st] || st}</span></div>
            <div class="client-meta">
                <span><i class="far fa-calendar"></i>${fmtBr(v.data)}</span>
                ${v.hora ? `<span><i class="far fa-clock"></i>${escapeHtml(v.hora)}</span>` : ''}
                ${v.rota ? `<span><i class="fas fa-route"></i>${escapeHtml(v.rota)}</span>` : ''}
                ${v.telefone ? `<span><i class="fas fa-phone"></i>${escapeHtml(v.telefone)}</span>` : ''}
            </div>
            ${v.observacoes ? `<div class="visit-obs"><i class="fas fa-note-sticky"></i>${escapeHtml(v.observacoes)}</div>` : ''}
        </div>
        <div class="client-actions">${doneBtn}${cancelBtn}${editBtn}${delBtn}</div>
    </div>`;
}

function renderVisitList() {
    const el = document.getElementById('visitList');
    if (!el) return;
    const today = dateKey(new Date());
    const list = agendaFiltered().filter(v => v.status === 'agendada' && v.data >= today).sort((a, b) => (a.data + ' ' + (a.hora || '')).localeCompare(b.data + ' ' + (b.hora || '')));
    if (!list.length) { el.innerHTML = '<div class="empty-state"><i class="fas fa-calendar-check"></i><p>Nenhuma visita agendada.</p></div>'; return; }
    el.innerHTML = list.map(v => visitItemHtml(v, true)).join('');
}

function renderRouteList() {
    const el = document.getElementById('visitRouteList');
    if (!el) return;
    const byRoute = {};
    visits.filter(v => v.status === 'agendada').forEach(v => { const r = v.rota || 'Sem rota'; (byRoute[r] = byRoute[r] || []).push(v); });
    const routes = Object.keys(byRoute).sort();
    if (!routes.length) { el.innerHTML = '<div class="empty-state"><i class="fas fa-route"></i><p>Nenhuma rota criada ainda.</p></div>'; return; }
    el.innerHTML = routes.map(r => {
        const list = byRoute[r].sort((a, b) => (a.data + ' ' + (a.hora || '')).localeCompare(b.data + ' ' + (b.hora || '')));
        return `<div class="route-block" style="border-color:${routeColor(r)}">
            <div class="route-head"><span class="route-dot" style="background:${routeColor(r)}"></span><strong>${escapeHtml(r)}</strong><span class="route-count">${list.length} ${list.length === 1 ? 'visita' : 'visitas'}</span></div>
            <div class="client-list">${list.map(v => visitItemHtml(v, false)).join('')}</div>
        </div>`;
    }).join('');
}

function updateVisitRouteFilter() {
    const sel = document.getElementById('visitRouteFilter');
    if (!sel) return;
    const current = sel.value;
    const routes = [...new Set(visits.map(v => v.rota).filter(Boolean))].sort();
    sel.innerHTML = '<option value="">Todas as rotas</option>' + routes.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
    if (routes.includes(current)) sel.value = current;
}

function openVisitModal(date, id) {
    const v = id ? visits.find(x => String(x.id) === String(id)) : null;
    document.getElementById('visitForm').reset();
    document.getElementById('visitId').value = v ? v.id : '';
    const dl = document.getElementById('visitClientList');
    if (dl) dl.innerHTML = clients.map(c => `<option value="${escapeHtml(c.razao_social)}">${escapeHtml(c.email || '')}</option>`).join('');
    const rd = document.getElementById('visitRouteListOpts');
    if (rd) rd.innerHTML = [...new Set(visits.map(x => x.rota).filter(Boolean))].map(r => `<option value="${escapeHtml(r)}">`).join('');
    document.getElementById('visitClient').value = v ? (v.razao_social || '') : '';
    document.getElementById('visitEmail').value = v ? (v.email || '') : '';
    document.getElementById('visitPhone').value = v ? (v.telefone || '') : '';
    document.getElementById('visitDate').value = v ? (v.data || '') : (date || dateKey(new Date()));
    document.getElementById('visitTime').value = v ? (v.hora || '') : '';
    document.getElementById('visitRoute').value = v ? (v.rota || '') : '';
    document.getElementById('visitObs').value = v ? (v.observacoes || '') : '';
    document.querySelector('#visitModal h3').textContent = v ? 'Editar Visita' : 'Nova Visita';
    document.getElementById('visitModal').classList.add('open');
}
function closeVisitModal() { document.getElementById('visitModal').classList.remove('open'); }

async function saveVisit(e) {
    e.preventDefault();
    const id = document.getElementById('visitId').value;
    const nome = document.getElementById('visitClient').value.trim();
    const email = document.getElementById('visitEmail').value.trim();
    const tel = document.getElementById('visitPhone').value.trim();
    const data = document.getElementById('visitDate').value;
    const hora = document.getElementById('visitTime').value;
    const rota = document.getElementById('visitRoute').value.trim();
    const obs = document.getElementById('visitObs').value.trim();
    if (!nome || !data) { toast('Preencha cliente e data', true); return; }
    const payload = { razao_social: nome, email, telefone: tel, data, hora: hora || '', rota, observacoes: obs, updated_at: new Date().toISOString() };
    let error;
    try {
        if (id) {
            await adminCall('admin_salvar_visita', { _payload: payload, _id: id });
        } else {
            payload.status = 'agendada';
            await adminCall('admin_salvar_visita', { _payload: payload, _id: null });
        }
    } catch (r) { error = r; }
    if (error) { toast('Erro: ' + error.message, true); return; }
    closeVisitModal();
    await loadVisits();
    updateVisitRouteFilter();
    renderAgenda();
    trackAction((id ? 'Visita atualizada' : 'Visita agendada') + ' - ' + nome + ' (' + data + ' ' + hora + ')');
    toast(id ? 'Visita atualizada' : 'Visita agendada');
}

async function setVisitStatus(id, status) {
    try { await adminCall('admin_set_status_visita', { _id: id, _status: status }); } catch (e) { toast('Erro: ' + e.message, true); return; }
    await loadVisits();
    renderAgenda();
    trackAction('Visita ' + id + ': status alterado para ' + (VISIT_STATUS_LABEL[status] || status));
    toast(VISIT_STATUS_LABEL[status] || status);
}

async function deleteVisit(id) {
    if (!confirm('Excluir esta visita?')) return;
try { await adminCall('admin_excluir_visita', { _id: id }); } catch (e) { toast('Erro: ' + e.message, true); return; }
    if (error) { toast('Erro: ' + error.message, true); return; }
    await loadVisits();
    updateVisitRouteFilter();
    renderAgenda();
    trackAction('Visita excluída (id ' + id + ')');
    toast('Visita excluída');
}

// ---------- Tracker (Atividades) ----------
async function loadTracker() { try { tracker = (await adminCall('admin_listar_tracker', {})) || []; } catch (e) { console.error('loadTracker', e); tracker = []; } }

function trackerTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const now = new Date();
    const diff = now - d;
    if (diff < 0) return d.toLocaleString('pt-BR');
    const min = Math.floor(diff / 60000);
    if (min < 1) return 'agora';
    if (min < 60) return min + ' min atrás';
    const h = Math.floor(min / 60);
    if (h < 24) return h + 'h atrás';
    const dias = Math.floor(h / 24);
    if (dias < 30) return dias + 'd atrás';
    return d.toLocaleDateString('pt-BR');
}

function renderTracker() {
    const el = document.getElementById('trackerList');
    const empty = document.getElementById('trackerEmpty');
    if (!el) return;
    if (!tracker.length) { el.innerHTML = ''; if (empty) empty.style.display = ''; return; }
    if (empty) empty.style.display = 'none';
    const now = new Date();
    el.innerHTML = tracker.map(t => {
        const d = t.criado_em ? new Date(t.criado_em) : null;
        const isToday = d && !isNaN(d.getTime()) && d.getDate() === now.getDate() && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
        const iconColor = isToday ? '#800020' : '#a855f7';
        return `
        <div class="pb-meta-row" style="align-items:flex-start;">
            <span style="flex:0 0 34px;color:${iconColor};"><i class="fas fa-circle-info"></i></span>
            <span style="flex:1;font-size:.9rem;line-height:1.45;">${escapeHtml(t.texto)}</span>
            <span style="font-size:.72rem;color:var(--text-secondary);white-space:nowrap;">${escapeHtml(trackerTime(t.criado_em))}</span>
        </div>`;
    }).join('');
}

async function addTracker() {
    const input = document.getElementById('trackerNewText');
    const texto = (input.value || '').trim();
    if (!texto) { toast('Digite a atividade/anotação', true); return; }
    let error;
    try { await adminCall('admin_registrar_tracker', { _texto: texto }); } catch (r) { error = r; }
    if (error) { toast('Erro: ' + error.message, true); return; }
    input.value = '';
    await loadTracker();
    renderTracker();
    toast('Atividade registrada');
}

let siteSearches = [];
async function loadSiteSearches() {
    try { siteSearches = (await adminCall('admin_listar_site_searches', { _limite: 500 })) || []; } catch (e) { console.error('loadSiteSearches', e); siteSearches = []; }
}
function renderSiteSearches() {
    const el = document.getElementById('searchLogList');
    const empty = document.getElementById('searchLogEmpty');
    if (!el) return;
    if (!siteSearches.length) { el.innerHTML = ''; if (empty) empty.style.display = ''; return; }
    if (empty) empty.style.display = 'none';
    el.innerHTML = siteSearches.map(s => {
        const d = s.created_at ? new Date(s.created_at) : null;
        return `<div class="pb-meta-row" style="align-items:center;">
            <span style="flex:0 0 28px;color:#4facfe;"><i class="fas fa-search"></i></span>
            <span style="flex:1;font-size:.95rem;">${escapeHtml(s.termo)}${s.resultados != null ? ' <span style="color:var(--text-secondary);font-size:.75rem">(' + s.resultados + ' resultados)</span>' : ''}</span>
            <span style="font-size:.72rem;color:var(--text-secondary);white-space:nowrap;">${d && !isNaN(d.getTime()) ? d.toLocaleString('pt-BR') : ''}</span>
        </div>`;
    }).join('');
}

// Prize / Rules / League (v2)
let premios = [];
let regrasPont = [];
let leagueList = [];

async function loadPremios() {
    try { premios = (await adminCall('admin_listar_premios', {})) || []; } catch (e) { premios = []; }
    renderPremios();
}
function renderPremios() {
    const tb = document.getElementById('premiosTableBody');
    const empty = document.getElementById('premiosEmpty');
    if (!tb) return;
    if (!premios.length) { tb.innerHTML = ''; if (empty) empty.style.display = ''; return; }
    if (empty) empty.style.display = 'none';
    tb.innerHTML = premios.map(p => {
        const validade = p.validade ? new Date(String(p.validade).slice(0,10) + 'T00:00:00').toLocaleDateString('pt-BR') : '-';
        const tipo = (p.tipo === 'desconto') ? 'desconto' : 'brinde';
        const desc = Number(p.valor_desconto || 0);
        const beneficio = (tipo === 'desconto')
            ? `<span style="color:#2ed573;font-weight:700;">Desconto ${desc.toFixed(2)}%</span>`
            : `<span style="color:#ffd93b;font-weight:700;">Brinde / Bônus</span>`;
        return `<tr>
            <td data-label="Nome do Prêmio">${escapeHtml(p.nome || '')}</td>
            <td data-label="Pontos necessários" class="right">${Number(p.pontos_necessarios||0).toLocaleString('pt-BR',{minimumFractionDigits:0,maximumFractionDigits:2})}</td>
            <td data-label="Tipo / Benefício">${beneficio}</td>
            <td data-label="Data do término">${validade}</td>
            <td data-label="Status">${p.ativo ? '<span style="color:#2ed573;">Ativo</span>' : '<span style="color:#ff5c5c;">Inativo</span>'}</td>
            <td data-label="Ações"><button class="btn btn-ghost btn-sm" onclick="openPremioModal(${p.id})"><i class="fas fa-pen"></i> Editar</button> <button class="btn btn-ghost btn-sm" onclick="removerPremio(${p.id})"><i class="fas fa-trash"></i> Excluir</button></td>
        </tr>`;
    }).join('');
}
async function removerPremio(id) {
    if (!confirm('Excluir prêmio?')) return;
    try { await adminCall('admin_remover_premio', { _id: id }); toast('Prêmio excluído'); loadPremios(); } catch (e) { toast(e.message,true); }
}
function togglePremioDescontoField() {
    const tipo = document.getElementById('premioTipo')?.value || 'brinde';
    const field = document.getElementById('premioDescontoField');
    const input = document.getElementById('premioDesconto');
    if (field) field.style.display = (tipo === 'desconto') ? '' : 'none';
    if (input) input.required = (tipo === 'desconto');
}
function openPremioModal(id) {
    const p = id ? premios.find(x => String(x.id) === String(id)) : null;
    document.getElementById('premioModalTitle').textContent = p ? 'Editar Prêmio' : 'Adicionar Prêmio';
    document.getElementById('premioId').value = p ? p.id : '';
    document.getElementById('premioNome').value = p ? (p.nome || '') : '';
    document.getElementById('premioValidade').value = p && p.validade ? String(p.validade).slice(0, 10) : '';
    document.getElementById('premioAtivo').value = p ? (p.ativo ? '1' : '0') : '1';
    document.getElementById('premioPontos').value = p ? Number(p.pontos_necessarios || 0) : '';
    document.getElementById('premioTipo').value = p && p.tipo === 'desconto' ? 'desconto' : 'brinde';
    document.getElementById('premioDesconto').value = p && p.valor_desconto != null ? Number(p.valor_desconto) : '';
    togglePremioDescontoField();
    document.getElementById('premioModal').classList.add('open');
}
function closePremioModal() {
    document.getElementById('premioModal').classList.remove('open');
}
async function submitPremioForm(e) {
    e.preventDefault();
    const id = document.getElementById('premioId').value || null;
    const nome = document.getElementById('premioNome').value.trim();
    const validade = document.getElementById('premioValidade').value || null;
    const ativo = document.getElementById('premioAtivo').value === '1';
    const pontos = parseFloat(document.getElementById('premioPontos').value) || 0;
    const tipo = document.getElementById('premioTipo').value || 'brinde';
    const desconto = parseFloat(document.getElementById('premioDesconto').value) || 0;
    if (!nome) { toast('Informe o nome do prêmio', true); return; }
    if (!validade) { toast('Informe a data do término', true); return; }
    if (tipo === 'desconto' && !(desconto > 0)) { toast('Informe o valor do desconto', true); return; }
    try {
        await adminCall('admin_salvar_premio', {
            _id: id, _nome: nome, _pontos_necessarios: pontos, _quantidade: null,
            _ativo: ativo, _validade: validade, _tipo: tipo,
            _valor_desconto: (tipo === 'desconto' ? desconto : null)
        });
        toast('Prêmio salvo');
        closePremioModal();
        loadPremios();
    } catch (err) { toast('Erro: ' + err.message, true); }
}
async function loadLeague() {
    try { leagueList = (await adminCall('admin_listar_league_filtrada', { _limite: 500 })) || []; } catch (e) { leagueList = []; }
    renderLeague();
}
// Confete comemorativo do podio (canvas, sem dependencias externas)
let _podiumConfettiPending = false;
function launchConfetti(duration) {
    try {
        const canvas = document.createElement('canvas');
        canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:9999;';
        document.body.appendChild(canvas);
        const ctx = canvas.getContext('2d');
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        let W = canvas.clientWidth, H = canvas.clientHeight;
        canvas.width = W * dpr; canvas.height = H * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const colors = ['#f5c518', '#ffe066', '#a855f7', '#2563eb', '#00e5ff', '#2ed573', '#ff2fe6'];
        const cx = W / 2;
        const parts = [];
        for (let i = 0; i < 150; i++) {
            parts.push({
                x: cx + (Math.random() - 0.5) * W * 0.7,
                y: -20 - Math.random() * H * 0.35,
                vx: (Math.random() - 0.5) * 3.2,
                vy: 2 + Math.random() * 3.6,
                w: 6 + Math.random() * 6,
                h: 8 + Math.random() * 9,
                rot: Math.random() * Math.PI,
                vr: (Math.random() - 0.5) * 0.28,
                color: colors[(Math.random() * colors.length) | 0],
                shape: Math.random() < 0.25 ? 'circle' : 'rect'
            });
        }
        const start = performance.now();
        const total = duration || 3200;
        (function frame(now) {
            const t = now - start;
            ctx.clearRect(0, 0, W, H);
            for (const p of parts) {
                p.vy += 0.045;
                p.vx *= 0.995;
                p.x += p.vx + Math.sin((p.y + t) / 60) * 0.4; // leve balanço
                p.y += p.vy;
                p.rot += p.vr;
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                ctx.globalAlpha = Math.max(0, 1 - t / total);
                ctx.fillStyle = p.color;
                if (p.shape === 'circle') {
                    ctx.beginPath(); ctx.arc(0, 0, p.w * 0.5, 0, Math.PI * 2); ctx.fill();
                } else {
                    ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
                }
                ctx.restore();
            }
            if (t < total) requestAnimationFrame(frame);
            else canvas.remove();
        })(start);
    } catch (e) { /* silencioso */ }
}
function leagueInitials(nome) {
    const parts = String(nome || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
function leagueTotal(c) {
    return (c && c.pontos_conquistados != null) ? Number(c.pontos_conquistados) : Number((c && c.pontos) || 0);
}
function renderLeaguePodium(list) {
    const el = document.getElementById('leaguePodium');
    if (!el) return;
    const top = (list || []).slice(0, 3);
    if (!top.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
    const medals = ['<i class="fas fa-trophy lp-trophy" aria-hidden="true"></i>', '🥈', '🥉'];
    const places = ['1º Lugar', '2º Lugar', '3º Lugar'];
    // ordem visual do pódio: 2º, 1º, 3º
    const order = [1, 0, 2];
    el.innerHTML = order.map(pos => {
        const c = top[pos];
        if (!c) {
            return `<div class="lp-item lp-empty lp-${pos + 1}">
                <div class="lp-medal">${medals[pos]}</div>
                <div class="lp-avatar">—</div>
                <div class="lp-name">Sem cliente</div>
                <div class="lp-points">0 <small>pontos</small></div>
                <div class="lp-base">${places[pos]}</div>
            </div>`;
        }
        const tot = leagueTotal(c).toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
        return `<div class="lp-item lp-${pos + 1}">
            <div class="lp-medal">${medals[pos]}</div>
            <div class="lp-avatar" title="${escapeHtml(c.razao_social || '')}">${escapeHtml(leagueInitials(c.razao_social || c.email))}</div>
            <div class="lp-name">${escapeHtml(c.razao_social || c.email || '-')}</div>
            <div class="lp-points">${tot}<small>pontos conquistados</small></div>
            <div class="lp-base">${places[pos]}</div>
        </div>`;
    }).join('');
    el.style.display = '';
    if (_podiumConfettiPending) { _podiumConfettiPending = false; if (top.length) launchConfetti(); }
}
function renderLeague() {
    const tb = document.getElementById('leagueTableBody');
    const empty = document.getElementById('leagueEmpty');
    renderLeaguePodium(leagueList);
    if (!tb) return;
    if (!leagueList.length) { tb.innerHTML = ''; if (empty) empty.style.display = ''; return; }
    if (empty) empty.style.display = 'none';
    tb.innerHTML = leagueList.map((c, i) => {
        const pos = i + 1;
        const medal = pos === 1 ? '🥇 ' : pos === 2 ? '🥈 ' : pos === 3 ? '🥉 ' : '';
        const pts = Number(c.pontos || 0).toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
        const resg = Number(c.resgates || 0).toLocaleString('pt-BR');
        // Ranking = pontos conquistados (saldo + pontos gastos). Fallback para saldo se a RPC antiga responder.
        const total = (c.pontos_conquistados != null) ? Number(c.pontos_conquistados) : Number(c.pontos || 0);
        const tot = total.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
        return `<tr>
            <td data-label="Cliente">${medal}${escapeHtml(c.razao_social || '-')}</td>
            <td data-label="E-mail">${escapeHtml(c.email || '-')}</td>
            <td data-label="Telefone">${escapeHtml(c.telefone || '-')}</td>
            <td data-label="Pontos conquistados" class="right"><b style="color:#2563eb;">${tot}</b></td>
            <td data-label="Saldo" class="right">${pts}</td>
            <td data-label="Resgates" class="right">${resg}</td>
            <td data-label="Ações"><button class="btn btn-ghost btn-sm" onclick="openLeagueEditModal(${c.id})"><i class="fas fa-pen"></i> Editar</button></td>
        </tr>`;
    }).join('');
}
function openLeagueEditModal(id) {
    const c = leagueList.find(x => String(x.id) === String(id));
    if (!c) return;
    document.getElementById('leagueEditId').value = c.id;
    document.getElementById('leagueEditNome').value = c.razao_social || c.email || '';
    document.getElementById('leagueEditPontos').value = Number(c.pontos || 0);
    document.getElementById('leagueEditResgates').value = Number(c.resgates || 0);
    document.getElementById('leagueEditModal').classList.add('open');
}
function closeLeagueEditModal() {
    document.getElementById('leagueEditModal').classList.remove('open');
}
async function submitLeagueEditForm(e) {
    e.preventDefault();
    const id = document.getElementById('leagueEditId').value || null;
    const pontos = parseFloat(document.getElementById('leagueEditPontos').value) || 0;
    const resgates = parseInt(document.getElementById('leagueEditResgates').value, 10) || 0;
    if (!id) { toast('Cliente inválido', true); return; }
    try {
        await adminCall('admin_ajustar_pontos_cliente', { _id: id, _pontos: pontos, _resgates: resgates });
        toast('Pontos atualizados');
        closeLeagueEditModal();
        loadLeague();
        trackAction('League: pontos/resgates ajustados manualmente (cliente #' + id + ')');
    } catch (err) { toast('Erro: ' + err.message, true); }
}
async function loadRegrasPontuacao() {
    try { regrasPont = (await adminCall('admin_listar_regras_pontuacao', {})) || []; } catch (e) { regrasPont = []; }
    renderRegrasPontuacao();
}
function renderRegrasPontuacao() {
    const tb = document.getElementById('regrasPontTableBody');
    const empty = document.getElementById('regrasPontEmpty');
    if (!tb) return;
    if (!regrasPont.length) { tb.innerHTML = ''; if (empty) empty.style.display = ''; return; }
    if (empty) empty.style.display = 'none';
    tb.innerHTML = regrasPont.map(r => {
        const min = Number(r.valor_compra_min||0).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
        const max = (r.valor_compra_max != null && r.valor_compra_max !== '') ? Number(r.valor_compra_max).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}) : null;
        const conv = max ? `R$ ${min} até R$ ${max}` : `R$ ${min}`;
        const pts = Number(r.pontos||0).toLocaleString('pt-BR',{minimumFractionDigits:0,maximumFractionDigits:2});
        const validade = r.validade ? new Date(String(r.validade).slice(0,10) + 'T00:00:00').toLocaleDateString('pt-BR') : '-';
        return `<tr>
            <td data-label="Nome da Regra">${escapeHtml(r.nome || '-')}</td>
            <td data-label="Conversão (R$ → pontos)"><b style="color:#2563eb;">${conv} = ${pts} ${Number(r.pontos) === 1 ? 'ponto' : 'pontos'}</b></td>
            <td data-label="Pontos" class="right">${pts}</td>
            <td data-label="Data do término">${validade}</td>
            <td data-label="Status">${r.ativo ? '<span style="color:#2ed573;">Ativo</span>' : '<span style="color:#ff5c5c;">Inativo</span>'}</td>
            <td data-label="Ações"><button class="btn btn-ghost btn-sm" onclick="openRegraPontuacaoModal(${r.id})"><i class="fas fa-pen"></i> Editar</button> <button class="btn btn-ghost btn-sm" onclick="removerRegraPontuacao(${r.id})"><i class="fas fa-trash"></i> Excluir</button></td>
        </tr>`;
    }).join('');
}
async function removerRegraPontuacao(id) {
    if (!confirm('Excluir regra de pontuação?')) return;
    try { await adminCall('admin_remover_regra_pontuacao', {_id:id}); toast('Regra excluída'); loadRegrasPontuacao(); } catch(e){ toast(e.message,true); }
}
function parseMoneyToNumber(str) {
    let s = String(str || '').trim().replace(/[^\d.,-]/g, '');
    if (!s) return 0;
    if (s.indexOf(',') > -1) s = s.replace(/\./g, '').replace(',', '.');
    const n = parseFloat(s);
    return isNaN(n) ? 0 : n;
}
function updateRegraPontPreview() {
    const box = document.getElementById('regraPontPreview');
    if (!box) return;
    const v = parseMoneyToNumber(document.getElementById('regraPontValor').value);
    const p = parseFloat(document.getElementById('regraPontPontos').value) || 0;
    if (v > 0 && p > 0) {
        box.style.display = '';
        box.querySelector('span').textContent = `R$ ${v.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})} = ${p.toLocaleString('pt-BR',{maximumFractionDigits:2})} ${p === 1 ? 'ponto' : 'pontos'}`;
    } else {
        box.style.display = 'none';
    }
}
function openRegraPontuacaoModal(id) {
    const r = id ? regrasPont.find(x => String(x.id) === String(id)) : null;
    document.getElementById('regraPontModalTitle').textContent = r ? 'Editar Regra' : 'Adicionar Regra';
    document.getElementById('regraPontId').value = r ? r.id : '';
    document.getElementById('regraPontNome').value = r ? (r.nome || '') : '';
    document.getElementById('regraPontValidade').value = r && r.validade ? String(r.validade).slice(0, 10) : '';
    document.getElementById('regraPontAtivo').value = r ? (r.ativo ? '1' : '0') : '1';
    document.getElementById('regraPontValor').value = r ? Number(r.valor_compra_min || 0).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}) : '';
    document.getElementById('regraPontPontos').value = r ? Number(r.pontos || 0) : '';
    updateRegraPontPreview();
    document.getElementById('regraPontModal').classList.add('open');
}
function closeRegraPontModal() {
    document.getElementById('regraPontModal').classList.remove('open');
}
async function submitRegraPontForm(e) {
    e.preventDefault();
    const id = document.getElementById('regraPontId').value || null;
    const nome = document.getElementById('regraPontNome').value.trim();
    const validade = document.getElementById('regraPontValidade').value || null;
    const ativo = document.getElementById('regraPontAtivo').value === '1';
    const valor = parseMoneyToNumber(document.getElementById('regraPontValor').value);
    const pontos = parseFloat(document.getElementById('regraPontPontos').value) || 0;
    if (!nome) { toast('Informe o nome da regra', true); return; }
    if (!validade) { toast('Informe a data do término', true); return; }
    if (valor <= 0) { toast('Informe o valor em R$', true); return; }
    if (pontos <= 0) { toast('Informe a quantidade de pontos', true); return; }
    try {
        await adminCall('admin_salvar_regra_pontuacao', { _id: id, _nome: nome, _valor_compra_min: valor, _valor_compra_max: null, _pontos: pontos, _ativo: ativo, _validade: validade });
        toast('Regra salva');
        closeRegraPontModal();
        loadRegrasPontuacao();
    } catch (err) { toast('Erro: ' + err.message, true); }
}

// ---------- Playbook (Metas) ----------
function monthSafe(d) { if (!d) return ''; const dt = new Date(d); if (isNaN(dt.getTime())) return ''; return dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0'); }
function currentYm() { return monthSafe(new Date()); }

function salesForMonth(line, ym) { return quotes.reduce((s, q) => { if (q.linha !== line || q.status !== 'concluido') return s; if (monthSafe(saleDate(q)) !== ym) return s; return s + (Number(q.total) || 0); }, 0); }
function produtoUnitsInMonth(line, prodId, ym) {
    return quotes.reduce((s, q) => {
        if (q.linha !== line || q.status !== 'concluido') return s;
        if (monthSafe(saleDate(q)) !== ym) return s;
        if (!Array.isArray(q.itens)) return s;
        q.itens.forEach(i => {
            const p = products.find(x => x && x.codigo && String(x.codigo) === String(i.codigo));
            const isProd = p && p.id != null && String(p.id) === String(prodId);
            if (isProd) s += Number(i.quantidade) || 0;
        });
        return s;
    }, 0);
}
function clienteSalesInMonth(clienteId, ym) {
    const c = clients.find(x => x && x.id != null && String(x.id) === String(clienteId));
    if (!c) return 0;
    const email = (c.email || '').toLowerCase();
    const nome = (c.razao_social || '').toLowerCase();
    return quotes.reduce((s, q) => {
        if (q.status !== 'concluido') return s;
        if (monthSafe(saleDate(q)) !== ym) return s;
        const qe = (q.email || '').toLowerCase();
        const qn = (q.nome_cliente || '').toLowerCase();
        if (email && qe && email === qe) return s + (Number(q.total) || 0);
        if (nome && qn && (nome === qn)) return s + (Number(q.total) || 0);
        return s;
    }, 0);
}
function categoriaSalesInMonth(line, categoria, ym) {
    const target = String(categoria || '').trim().toLowerCase();
    if (!target) return 0;
    return quotes.reduce((s, q) => {
        if (q.linha !== line || q.status !== 'concluido') return s;
        if (monthSafe(saleDate(q)) !== ym) return s;
        if (!Array.isArray(q.itens)) return s;
        q.itens.forEach(i => {
            const p = products.find(x => x && x.codigo && String(x.codigo) === String(i.codigo));
            const cat = String(i.categoria || (p && p.categoria) || '').trim().toLowerCase();
            if (cat !== target) return;
            const sub = (i.subtotal != null && i.subtotal !== '') ? Number(i.subtotal) : (Number(i.preco) || 0) * (Number(i.quantidade) || 0);
            s += sub || 0;
        });
        return s;
    }, 0);
}

async function loadGoals() { try { goals = (await adminCall('admin_listar_metas', {})) || []; } catch (e) { console.error('loadGoals', e); goals = []; } }

function pbMonthLabel(mes) {
    const m = String(mes).slice(0, 7);
    const [y, mm] = m.split('-');
    const names = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    return names[parseInt(mm, 10)] + ' ' + y;
}

function renderPlaybookLine(containerId, line) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const ym = currentYm();
    const lineGoals = goals.filter(g => g && g.linha === line && g.tipo === 'mensal').sort((a, b) => String(a.mes).localeCompare(String(b.mes)));
    const cur = lineGoals.find(g => String(g.mes).slice(0, 7) === ym);
    const done = salesForMonth(line, ym);
    let html = '';
    if (cur) {
        const goal = Number(cur.valor) || 0;
        const pct = goal > 0 ? Math.min(100, Math.round((done / goal) * 100)) : 0;
        const ok = goal > 0 && done >= goal;
        html += '<div style="padding:12px;border-radius:12px;background:' + (ok ? 'rgba(46,213,115,.10)' : 'rgba(255,255,255,.04)') + ';border:1px solid ' + (ok ? 'rgba(46,213,115,.35)' : 'rgba(255,255,255,.08)') + ';">';
        html += '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:10px;"><span style="font-size:.8rem;color:var(--text-secondary);">Meta de ' + pbMonthLabel(cur.mes) + '</span><span style="font-family:\'Chakra Petch\',sans-serif;">' + formatPrice(done) + ' <span style="color:var(--text-secondary);font-size:.75rem;">de</span> <b>' + formatPrice(goal) + '</b></span></div>';
        html += '<div class="pb-bar"><div style="width:' + pct + '%"></div></div>';
        html += '<div style="display:flex;justify-content:space-between;font-size:.75rem;"><span style="color:var(--text-secondary);">' + pct + '% atingido' + (ok ? ' — <b style="color:#2ed573;">Meta cumprida!</b>' : '') + '</span><span style="color:var(--text-secondary);">Falta ' + formatPrice(Math.max(0, goal - done)) + '</span></div>';
        html += '</div>';
    } else {
        html += '<div class="pb-empty"><i class="fas fa-flag"></i> Sem meta mensal para ' + pbMonthLabel(ym) + '.<br><button class="btn btn-ghost btn-sm" style="margin-top:8px;" onclick="openMetaModal(null,\'' + line + '\',\'mensal\')"><i class="fas fa-plus"></i> Definir meta</button></div>';
    }
    if (lineGoals.length) {
        html += '<div style="margin-top:14px;"><h4 style="font-size:.8rem;color:var(--text-secondary);margin:0 0 6px;">Histórico de metas mensais</h4>';
        lineGoals.forEach(g => {
            const gm = String(g.mes).slice(0, 7);
            const gv = Number(g.valor) || 0;
            const gd = salesForMonth(line, gm);
            const achieved = gv > 0 && gd >= gv;
            html += '<div class="pb-meta-row"><span style="font-size:.85rem;">' + pbMonthLabel(g.mes) + '</span><span class="pb-val" style="' + (achieved ? 'color:#2ed573;' : '') + '">' + formatPrice(gv) + ' <span style="color:var(--text-secondary);font-size:.7rem;font-weight:400;">· ' + (achieved ? 'atingida' : 'realizado ' + formatPrice(gd)) + '</span></span><span class="pb-actions"><button class="btn btn-ghost btn-sm" title="Editar meta" onclick="openMetaModal(' + g.id + ')"><i class="fas fa-pen"></i></button><button class="btn btn-ghost btn-sm" title="Excluir meta" onclick="deleteGoal(' + g.id + ')"><i class="fas fa-trash"></i></button></span></div>';
        });
        html += '</div>';
    }
    el.innerHTML = html;
}

function renderProdutoGoals() {
    const el = document.getElementById('pbProduto');
    if (!el) return;
    const ym = currentYm();
    const listo = goals.filter(g => g && g.tipo === 'produto').sort((a, b) => String(a.mes).localeCompare(String(b.mes))).reverse();
    if (!listo.length) { el.innerHTML = '<div class="pb-empty"><i class="fas fa-box-open"></i> Nenhuma meta de produto.</div>'; return; }
    el.innerHTML = listo.map(g => {
        const p = products.find(x => x && x.id != null && String(x.id) === String(g.produto_id));
        const nome = p ? (p.codigo ? '[' + p.codigo + '] ' : '') + p.nome : 'Produto #' + g.produto_id;
        const qtd = Number(g.unidades) || 0;
        const done = produtoUnitsInMonth(g.linha, g.produto_id, String(g.mes).slice(0, 7));
        const pct = qtd > 0 ? Math.min(100, Math.round((done / qtd) * 100)) : 0;
        const ok = qtd > 0 && done >= qtd;
        const chip = '<span class="dash-code-badge" style="background:' + (g.linha === 'dymar' ? 'rgba(157,107,255,.35)' : 'rgba(255,122,47,.35)') + ';color:#fff;border-radius:999px;padding:2px 10px;font-size:.7rem;">' + (g.linha === 'dymar' ? 'DYMAR' : 'JAVA') + '</span>';
        return '<div class="pb-meta-row" style="flex-wrap:wrap;">' +
            '<span style="flex:1 1 55%;font-size:.85rem;"><b>' + escapeHtml(nome) + '</b><br><span style="color:var(--text-secondary);font-size:.72rem;">' + pbMonthLabel(g.mes) + ' ' + chip + '</span></span>' +
            '<span class="pb-val" style="font-size:.9rem;">' + done + ' <span style="color:var(--text-secondary);font-size:.72rem;">de ' + qtd + ' unid.</span></span>' +
            '<span style="flex:0 0 28%;min-width:120px;"><span class="pb-bar" style="margin:4px 0 0;"><span style="display:block;width:' + pct + '%"></span></span><span style="font-size:.68rem;color:' + (ok ? '#2ed573' : 'var(--text-secondary)') + ';">' + pct + '%' + (ok ? ' — cumprida' : '') + '</span></span>' +
            '<span class="pb-actions"><button class="btn btn-ghost btn-sm" title="Editar" onclick="openMetaModal(' + g.id + ')"><i class="fas fa-pen"></i></button><button class="btn btn-ghost btn-sm" title="Excluir" onclick="deleteGoal(' + g.id + ')"><i class="fas fa-trash"></i></button></span></div>';
    }).join('');
}

function renderClienteGoals() {
    const el = document.getElementById('pbCliente');
    if (!el) return;
    const ym = currentYm();
    const listo = goals.filter(g => g && g.tipo === 'cliente').sort((a, b) => String(a.mes).localeCompare(String(b.mes))).reverse();
    if (!listo.length) { el.innerHTML = '<div class="pb-empty"><i class="fas fa-user"></i> Nenhuma meta de cliente.</div>'; return; }
    el.innerHTML = listo.map(g => {
        const c = clients.find(x => x && x.id != null && String(x.id) === String(g.cliente_id));
        const nome = c ? c.razao_social : 'Cliente #' + g.cliente_id;
        const gv = Number(g.valor) || 0;
        const gd = clienteSalesInMonth(g.cliente_id, String(g.mes).slice(0, 7));
        const pct = gv > 0 ? Math.min(100, Math.round((gd / gv) * 100)) : 0;
        const ok = gv > 0 && gd >= gv;
        const chip = '<span class="dash-code-badge" style="background:' + (g.linha === 'dymar' ? 'rgba(157,107,255,.35)' : 'rgba(255,122,47,.35)') + ';color:#fff;border-radius:999px;padding:2px 10px;font-size:.7rem;">' + (g.linha === 'dymar' ? 'DYMAR' : 'JAVA') + '</span>';
        return '<div class="pb-meta-row" style="flex-wrap:wrap;">' +
            '<span style="flex:1 1 55%;font-size:.85rem;"><b>' + escapeHtml(nome) + '</b><br><span style="color:var(--text-secondary);font-size:.72rem;">' + pbMonthLabel(g.mes) + ' ' + chip + '</span></span>' +
            '<span class="pb-val" style="font-size:.9rem;">' + formatPrice(gd) + ' <span style="color:var(--text-secondary);font-size:.72rem;">de ' + formatPrice(gv) + '</span></span>' +
            '<span style="flex:0 0 28%;min-width:120px;"><span class="pb-bar" style="margin:4px 0 0;"><span style="display:block;width:' + pct + '%"></span></span><span style="font-size:.68rem;color:' + (ok ? '#2ed573' : 'var(--text-secondary)') + ';">' + pct + '%' + (ok ? ' — cumprida' : '') + '</span></span>' +
            '<span class="pb-actions"><button class="btn btn-ghost btn-sm" title="Editar" onclick="openMetaModal(' + g.id + ')"><i class="fas fa-pen"></i></button><button class="btn btn-ghost btn-sm" title="Excluir" onclick="deleteGoal(' + g.id + ')"><i class="fas fa-trash"></i></button></span></div>';
    }).join('');
}

function renderCategoriaGoals() {
    const el = document.getElementById('pbCategoria');
    if (!el) return;
    const listo = goals.filter(g => g && g.tipo === 'categoria').sort((a, b) => String(a.mes).localeCompare(String(b.mes))).reverse();
    if (!listo.length) { el.innerHTML = '<div class="pb-empty"><i class="fas fa-layer-group"></i> Nenhuma meta de categoria.</div>'; return; }
    el.innerHTML = listo.map(g => {
        const nome = g.categoria || 'Categoria';
        const gv = Number(g.valor) || 0;
        const gd = categoriaSalesInMonth(g.linha, g.categoria, String(g.mes).slice(0, 7));
        const pct = gv > 0 ? Math.min(100, Math.round((gd / gv) * 100)) : 0;
        const ok = gv > 0 && gd >= gv;
        const chip = '<span class="dash-code-badge" style="background:' + (g.linha === 'dymar' ? 'rgba(157,107,255,.35)' : 'rgba(255,122,47,.35)') + ';color:#fff;border-radius:999px;padding:2px 10px;font-size:.7rem;">' + (g.linha === 'dymar' ? 'DYMAR' : 'JAVA') + '</span>';
        return '<div class="pb-meta-row" style="flex-wrap:wrap;">' +
            '<span style="flex:1 1 55%;font-size:.85rem;"><b>' + escapeHtml(nome) + '</b><br><span style="color:var(--text-secondary);font-size:.72rem;">' + pbMonthLabel(g.mes) + ' ' + chip + '</span></span>' +
            '<span class="pb-val" style="font-size:.9rem;">' + formatPrice(gd) + ' <span style="color:var(--text-secondary);font-size:.72rem;">de ' + formatPrice(gv) + '</span></span>' +
            '<span style="flex:0 0 28%;min-width:120px;"><span class="pb-bar" style="margin:4px 0 0;"><span style="display:block;width:' + pct + '%"></span></span><span style="font-size:.68rem;color:' + (ok ? '#2ed573' : 'var(--text-secondary)') + ';">' + pct + '%' + (ok ? ' — cumprida' : '') + '</span></span>' +
            '<span class="pb-actions"><button class="btn btn-ghost btn-sm" title="Editar" onclick="openMetaModal(' + g.id + ')"><i class="fas fa-pen"></i></button><button class="btn btn-ghost btn-sm" title="Excluir" onclick="deleteGoal(' + g.id + ')"><i class="fas fa-trash"></i></button></span></div>';
    }).join('');
}

// ---------- Acompanhamento de Metas (Visão Geral) ----------
function renderGoalsCharts() {
    const grid = document.getElementById('goalsGrid');
    const section = document.getElementById('goalsCharts');
    if (!grid) return;
    const ym = currentYm();
    const listo = goals.filter(g => g && g.linha === currentChartGroup && (g.tipo === 'produto' || g.tipo === 'cliente' || g.tipo === 'categoria' || g.categoria) && String(g.mes).slice(0, 7) >= ym);
    if (!listo.length) { if (section) section.style.display = 'none'; grid.innerHTML = ''; return; }
    if (section) section.style.display = '';
    const now = new Date();
    const dia = now.getDate();
    const diasNoMes = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const diasRestantes = Math.max(1, diasNoMes - dia + 1);
    const pctMes = Math.round((dia / diasNoMes) * 100);
    const R = 42, C = 2 * Math.PI * R;
    grid.innerHTML = listo.map((g, i) => {
        let titulo, meta, done, porDia, doneTxt, metaTxt, restoTxt, icon;
        const palette = ['#7c3aed', '#2563eb', '#059669', '#dc2626', '#d97706', '#0891b2', '#9333ea', '#db2777', '#4f46e5', '#0d9488', '#be123c', '#1d4ed8'];
        const goalColor = palette[i % palette.length];
        if (g.tipo === 'produto') {
            const p = products.find(x => x && x.id != null && String(x.id) === String(g.produto_id));
            titulo = p ? ((p.codigo ? '[' + p.codigo + '] ' : '') + p.nome) : 'Produto #' + g.produto_id;
            meta = Number(g.unidades) || 0;
            done = produtoUnitsInMonth(g.linha, g.produto_id, ym);
            icon = 'fa-boxes-stacked';
            doneTxt = done + ' unid.';
            metaTxt = meta + ' unid.';
            porDia = Math.ceil(Math.max(0, meta - done) / diasRestantes);
            restoTxt = Math.max(0, meta - done) + ' unid.';
        } else if (g.tipo === 'categoria' || g.categoria) {
            titulo = g.categoria || 'Categoria';
            meta = Number(g.valor) || 0;
            done = categoriaSalesInMonth(g.linha, g.categoria, ym);
            icon = 'fa-layer-group';
            doneTxt = formatPrice(done);
            metaTxt = formatPrice(meta);
            porDia = Math.max(0, meta - done) / diasRestantes;
            restoTxt = formatPrice(Math.max(0, meta - done));
        } else {
            const c = clients.find(x => x && x.id != null && String(x.id) === String(g.cliente_id));
            titulo = c ? c.razao_social : 'Cliente #' + g.cliente_id;
            meta = Number(g.valor) || 0;
            done = clienteSalesInMonth(g.cliente_id, ym);
            icon = 'fa-users';
            doneTxt = formatPrice(done);
            metaTxt = formatPrice(meta);
            porDia = Math.max(0, meta - done) / diasRestantes;
            restoTxt = formatPrice(Math.max(0, meta - done));
        }
        const ok = meta > 0 && done >= meta;
        const pct = meta > 0 ? Math.min(100, Math.round((done / meta) * 100)) : 0;
        const behind = !ok && pctMes > 0 && pct < pctMes;
        const stColor = ok ? '#2ed573' : (behind ? '#e74c3c' : '#ff9f43');
        const stSoft = ok ? 'rgba(46,213,115,.14)' : (behind ? 'rgba(231,76,60,.14)' : 'rgba(255,159,67,.14)');
        const paceTxt = ok ? 'Meta batida!' : (behind ? 'Abaixo do ritmo' : 'Dentro do ritmo');
        const paceIcon = ok ? 'fa-circle-check' : (behind ? 'fa-arrow-trend-down' : 'fa-gauge-high');
        const dash = (pct / 100) * C;
        const ring = '<svg viewBox="0 0 100 100" width="112" height="112" style="flex:0 0 112px;">' +
            '<circle cx="50" cy="50" r="' + R + '" fill="none" stroke="rgba(0,0,0,.08)" stroke-width="9"/>' +
            '<circle cx="50" cy="50" r="' + R + '" fill="none" stroke="' + goalColor + '" stroke-width="9" stroke-linecap="round" stroke-dasharray="' + dash.toFixed(1) + ' ' + C.toFixed(1) + '" transform="rotate(-90 50 50)"/>' +
            '<text x="50" y="47" text-anchor="middle" font-family="\'Chakra Petch\',sans-serif" font-size="23" font-weight="700" fill="' + goalColor + '">' + pct + '%</text>' +
            '<text x="50" y="64" text-anchor="middle" font-size="9.5" fill="#8b8496">da meta</text>' +
            '</svg>';
        const statRow = (lbl, val, color) => '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;"><span style="color:var(--text-muted);font-size:.74rem;">' + lbl + '</span><b style="font-family:\'Chakra Petch\',sans-serif;font-size:.86rem;' + (color ? 'color:' + color + ';' : '') + '">' + val + '</b></div>';
        return '<div class="dash-panel" style="display:flex;flex-direction:column;gap:14px;border-top:3px solid ' + goalColor + ';">' +
            '<div style="display:flex;align-items:center;gap:10px;">' +
                '<span style="width:34px;height:34px;flex:0 0 34px;border-radius:10px;display:flex;align-items:center;justify-content:center;background:' + goalColor + '22;color:' + goalColor + ';font-size:.95rem;"><i class="fas ' + icon + '"></i></span>' +
                '<div style="min-width:0;flex:1;">' +
                    '<div style="font-family:\'Chakra Petch\',sans-serif;font-weight:600;font-size:.86rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="' + escapeHtml(titulo) + '">' + escapeHtml(titulo) + '</div>' +
                    '<div style="color:var(--text-muted);font-size:.7rem;">' + (g.tipo === 'produto' ? 'Meta de produto' : (g.tipo === 'categoria' || g.categoria ? 'Meta de categoria' : 'Meta de cliente')) + ' · ' + pbMonthLabel(g.mes) + ' · ' + (g.linha === 'dymar' ? 'Dymar' : 'Java') + '</div>' +
                '</div>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:16px;">' +
                ring +
                '<div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:7px;">' +
                    statRow('Realizado', doneTxt) +
                    statRow('Meta', metaTxt) +
                    statRow(ok ? 'Excedente' : 'Faltam', ok ? (g.tipo === 'produto' ? (done - meta) + ' unid.' : formatPrice(done - meta)) : restoTxt, stColor) +
                    (ok ? '' : statRow('Necessário/dia', (g.tipo === 'produto' ? porDia + ' unid.' : formatPrice(porDia)), 'var(--text-secondary)')) +
                '</div>' +
            '</div>' +
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:10px;background:' + stSoft + ';">' +
                '<span style="color:' + stColor + ';font-weight:600;font-size:.76rem;"><i class="fas ' + paceIcon + '"></i> ' + paceTxt + '</span>' +
                '<span style="color:var(--text-muted);font-size:.7rem;">' + dia + '/' + diasNoMes + ' dias · ' + pctMes + '% do mês</span>' +
            '</div>' +
        '</div>';
    }).join('');
}

function renderPlaybook() {
    renderPlaybookLine('pbJava', 'java');
    renderPlaybookLine('pbDymar', 'dymar');
    renderProdutoGoals();
    renderClienteGoals();
    renderCategoriaGoals();
}

let metaLine = 'java';
let metaTipo = 'mensal';
let metaProdutoId = null;
let metaClienteId = null;
let metaCategoria = null;

function syncMetaModalFields() {
    const isProd = metaTipo === 'produto';
    const isCli = metaTipo === 'cliente';
    const isCat = metaTipo === 'categoria';
    document.getElementById('metaProdutoField').style.display = isProd ? '' : 'none';
    document.getElementById('metaClienteField').style.display = isCli ? '' : 'none';
    document.getElementById('metaCategoriaField').style.display = isCat ? '' : 'none';
    document.getElementById('metaUnidadesField').style.display = isProd ? '' : 'none';
    document.getElementById('metaValorField').style.display = (isProd) ? 'none' : '';
    document.getElementById('metaValorLabel').textContent = isCli ? 'Meta de venda do cliente (R$) *' : (isCat ? 'Meta de venda da categoria (R$) *' : 'Meta de venda (R$) *');
    document.getElementById('metaValor').required = !isProd;
}

function metaProdutoFill() {
    const el = document.getElementById('metaProdutoList');
    if (el) el.innerHTML = products.filter(p => p.linha === metaLine).map(p => '<option value="' + escapeHtml(p.codigo + ' — ' + p.nome) + '" data-id="' + p.id + '"></option>').join('');
}
function metaClienteFill() {
    const el = document.getElementById('metaClienteList');
    if (el) el.innerHTML = clients.map(c => '<option value="' + escapeHtml(c.razao_social + (c.email ? ' (' + c.email + ')' : '')) + '" data-id="' + c.id + '"></option>').join('');
}
function metaCategoriaFill() {
    const el = document.getElementById('metaCategoriaList');
    if (!el) return;
    const set = new Set();
    (categories || []).forEach(c => { if (c && c.nome) set.add(c.nome); });
    products.filter(p => p.linha === metaLine && p.categoria).forEach(p => set.add(p.categoria));
    const names = Array.from(set).sort((a, b) => String(a).localeCompare(String(b)));
    el.innerHTML = names.map(n => '<option value="' + escapeHtml(n) + '"></option>').join('');
}

function openMetaModal(id, line, tipo) {
    const g = id != null ? goals.find(x => String(x.id) === String(id)) : null;
    metaTipo = tipo || (g ? (g.tipo || 'mensal') : 'mensal');
    metaLine = line || (g ? g.linha : currentChartGroup);
    metaProdutoId = g ? g.produto_id : null;
    metaClienteId = g ? g.cliente_id : null;
    metaCategoria = g ? (g.categoria || null) : null;
    const tpSel = document.getElementById('metaTipo');
    tpSel.value = metaTipo;
    document.querySelectorAll('#metaLineTabs .mq-line-tab').forEach(btn => btn.classList.toggle('active', btn.dataset.mline === metaLine));
    document.getElementById('metaId').value = g ? g.id : '';
    document.getElementById('metaMes').value = g ? String(g.mes).slice(0, 7) : currentYm();
    document.getElementById('metaValor').value = g ? priceInput(Number(g.valor) || 0) : '';
    document.getElementById('metaUnidades').value = g && g.unidades != null ? g.unidades : '';
    metaProdutoFill();
    metaClienteFill();
    document.getElementById('metaProdutoSearch').value = '';
    const pSel = g && g.produto_id != null ? products.find(p => p.id != null && String(p.id) === String(g.produto_id)) : null;
    if (pSel) document.getElementById('metaProdutoSearch').value = (pSel.codigo ? pSel.codigo + ' — ' : '') + pSel.nome;
    document.getElementById('metaClienteSearch').value = '';
    const cSel = g && g.cliente_id != null ? clients.find(c => c.id != null && String(c.id) === String(g.cliente_id)) : null;
    if (cSel) document.getElementById('metaClienteSearch').value = cSel.razao_social + (cSel.email ? ' (' + cSel.email + ')' : '');
    metaCategoriaFill();
    document.getElementById('metaCategoriaSearch').value = g && g.categoria ? g.categoria : '';
    document.getElementById('metaModalTitle').textContent = g ? 'Editar Meta' : 'Nova Meta';
    syncMetaModalFields();
    document.getElementById('metaModal').classList.add('open');
    if (!g && metaTipo === 'mensal') document.getElementById('metaValor').focus();
}
function closeMetaModal() { document.getElementById('metaModal').classList.remove('open'); }

function parsePriceInput(s) { return parseFloat(String(s).replace(/\./g, '').replace(',', '.')) || 0; }

async function saveGoal(e) {
    e.preventDefault();
    const mes = document.getElementById('metaMes').value;
    const id = document.getElementById('metaId').value;
    const valor = parsePriceInput(document.getElementById('metaValor').value);
    const unidadesRaw = document.getElementById('metaUnidades').value;
    const unidades = unidadesRaw ? parseInt(unidadesRaw, 10) : null;
    if (!mes) { toast('Selecione o mês da meta', true); return; }
    if (metaTipo === 'produto') {
        if (!metaProdutoId) { toast('Selecione o produto', true); return; }
        if (!unidades || unidades <= 0) { toast('Informe a quantidade de unidades', true); return; }
    } else {
        if (metaTipo === 'cliente') {
            if (!metaClienteId) { toast('Selecione o cliente', true); return; }
        }
        if (metaTipo === 'categoria') {
            if (!metaCategoria) { toast('Selecione a categoria', true); return; }
        }
        if (valor <= 0) { toast('Informe um valor de meta maior que zero', true); return; }
    }
    let error;
    try {
        await adminCall('admin_salvar_meta', { _linha: metaLine, _mes: mes, _valor: valor, _id: id ? id : null, _tipo: metaTipo, _produto_id: metaProdutoId, _cliente_id: metaClienteId, _unidades: unidades, _categoria: metaTipo === 'categoria' ? metaCategoria : null });
    } catch (r) { error = r; }
    if (error) { toast('Erro: ' + error.message, true); return; }
    closeMetaModal();
    await loadGoals();
    renderPlaybook();
    if (metaTipo === 'produto') { const p = products.find(x => x.id != null && String(x.id) === String(metaProdutoId)); trackAction('Meta de produto atualizada: ' + (p ? p.nome : '') + ' — ' + unidades + ' unid. em ' + pbMonthLabel(mes)); }
    else if (metaTipo === 'cliente') { const c = clients.find(x => x.id != null && String(x.id) === String(metaClienteId)); trackAction('Meta de cliente atualizada: ' + (c ? c.razao_social : '') + ' — ' + formatPrice(valor) + ' em ' + pbMonthLabel(mes)); }
    else if (metaTipo === 'categoria') { trackAction('Meta de categoria atualizada: ' + (metaCategoria || '') + ' — ' + formatPrice(valor) + ' em ' + pbMonthLabel(mes)); }
    else trackAction('Meta mensal de venda atualizada: ' + formatPrice(valor) + ' (' + metaLine.toUpperCase() + ', ' + pbMonthLabel(mes) + ')');
    toast(id ? 'Meta atualizada' : 'Meta salva');
}

async function deleteGoal(id) {
    if (!confirm('Excluir esta meta?')) return;
    let error;
    try { await adminCall('admin_excluir_meta', { _id: id }); } catch (r) { error = r; }
    if (error) { toast('Erro: ' + error.message, true); return; }
    const g = goals.find(x => String(x.id) === String(id));
    trackAction('Meta excluída');
    await loadGoals();
    renderPlaybook();
    toast('Meta excluída');
}

// ---------- Init ----------
document.addEventListener('DOMContentLoaded', function () {
    jpInitUI();
    document.querySelectorAll('.dash-nav-item[data-view]').forEach(item => { item.addEventListener('click', (e) => { e.preventDefault(); switchView(item.dataset.view); }); });
    const baseSearch = document.getElementById('baseSearch');
    if (baseSearch) baseSearch.addEventListener('input', () => { clearTimeout(baseSearch._t); baseSearch._t = setTimeout(() => renderBaseList(), 180); });
    document.querySelectorAll('#baseStatusTabs [data-bstatus]').forEach(btn => {
        btn.addEventListener('click', () => {
            baseStatusFilter = btn.dataset.bstatus;
            document.querySelectorAll('#baseStatusTabs [data-bstatus]').forEach(b => {
                b.classList.toggle('active', b === btn);
                b.setAttribute('aria-pressed', String(b === btn));
            });
            jpPlaceSegments();
            renderBaseList();
        });
    });
    const baseDashOpen = document.getElementById('baseDashOpen');
    if (baseDashOpen) baseDashOpen.addEventListener('click', () => switchView('base'));
    const baseTplCity = document.getElementById('baseTplCity');
    if (baseTplCity) baseTplCity.addEventListener('input', regenerateBaseTemplate);
    const baseTplCopy = document.getElementById('baseTplCopy');
    if (baseTplCopy) baseTplCopy.addEventListener('click', copyBaseTemplateMessage);
    const baseTplWhats = document.getElementById('baseTplWhats');
    if (baseTplWhats) baseTplWhats.addEventListener('click', openBaseTemplateWhatsApp);
    const baseTplClose = document.getElementById('baseTemplateClose');
    if (baseTplClose) baseTplClose.addEventListener('click', closeBaseTemplate);
    const baseTplClose2 = document.getElementById('baseTemplateClose2');
    if (baseTplClose2) baseTplClose2.addEventListener('click', closeBaseTemplate);
    const baseTplOverlay = document.getElementById('baseTemplateModal');
    if (baseTplOverlay) baseTplOverlay.addEventListener('click', (e) => { if (e.target === baseTplOverlay) closeBaseTemplate(); });
    document.getElementById('dashMenuToggle').addEventListener('click', () => { document.getElementById('dashSidebar').classList.toggle('open'); });
    document.getElementById('logoutBtn').addEventListener('click', (e) => { e.preventDefault(); if (confirm('Deseja realmente sair?')) { localStorage.removeItem(AUTH_KEY); window.location.href = 'login.html'; } });
    document.querySelectorAll('.chart-tab[data-period]').forEach(tab => { tab.addEventListener('click', () => {
        document.body.classList.add('jp-loading');
        document.querySelectorAll('.chart-tab[data-period]').forEach(t => t.classList.remove('active')); tab.classList.add('active'); jpPlaceSegments();
        currentChartPeriod = tab.dataset.period; const periodSel = document.getElementById('quotePeriodSelect'); if (periodSel) periodSel.value = tab.dataset.period;
        setTimeout(() => { document.body.classList.remove('jp-loading'); renderOverview(); if (document.querySelector('.dash-nav-item.active[data-view]')?.dataset.view === 'orcamentos') renderQuotes(); }, reducedMotion() ? 0 : 260);
    }); });
    const periodSel = document.getElementById('quotePeriodSelect'); if (periodSel) periodSel.addEventListener('change', () => {
        document.body.classList.add('jp-loading');
        currentChartPeriod = periodSel.value; document.querySelectorAll('.chart-tab[data-period]').forEach(t => t.classList.toggle('active', t.dataset.period === periodSel.value)); jpPlaceSegments();
        setTimeout(() => { document.body.classList.remove('jp-loading'); renderOverview(); if (document.querySelector('.dash-nav-item.active[data-view]')?.dataset.view === 'orcamentos') renderQuotes(); }, reducedMotion() ? 0 : 260);
    });
    const pl = document.getElementById('prodLinha'); if (pl) pl.addEventListener('change', toggleIcmsField);
document.querySelectorAll('[data-group]').forEach(tab => { tab.addEventListener('click', () => {
        document.body.classList.add('jp-loading');
        document.querySelectorAll('[data-group]').forEach(t => t.classList.remove('active')); tab.classList.add('active'); jpPlaceSegments();
        setTimeout(() => { document.body.classList.remove('jp-loading'); setCurrentGroup(tab.dataset.group); }, reducedMotion() ? 0 : 260);
    }); });
    document.getElementById('statusFilter').addEventListener('change', renderQuotes);
    const qSearch = document.getElementById('quoteSearch'); let qDeb; qSearch.addEventListener('input', () => { clearTimeout(qDeb); qDeb = setTimeout(renderQuotes, 250); });
    const quoteListEl = document.getElementById('quoteList');
    if (quoteListEl) quoteListEl.addEventListener('pointermove', e => { const row = e.target.closest('.gv-row'); if (!row) return; const b = row.getBoundingClientRect(); row.style.setProperty('--mx', (e.clientX - b.left) + 'px'); row.style.setProperty('--my', (e.clientY - b.top) + 'px'); });
    const qdOverlay = document.getElementById('quoteDetailModal');
    if (qdOverlay) qdOverlay.addEventListener('click', e => { if (e.target === qdOverlay) qdOverlay.classList.remove('open'); });
    addEventListener('keydown', e => { if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && document.querySelector('.dash-nav-item.active[data-view]')?.dataset.view === 'orcamentos') { e.preventDefault(); document.getElementById('quoteSearch').focus(); } });
    document.getElementById('btnNewQuote').addEventListener('click', openQuoteModal);
    document.getElementById('mqName').addEventListener('change', () => { const nome = document.getElementById('mqName').value.trim().toLowerCase(); const c = clients.find(x => x && x.razao_social && x.razao_social.toLowerCase() === nome); const tel = document.getElementById('mqPhone'); if (c && tel) tel.value = c.telefone || ''; });
    document.getElementById('quoteModalClose').addEventListener('click', closeQuoteModal);
    document.getElementById('quoteCancel').addEventListener('click', closeQuoteModal);
    document.getElementById('mqAddItem').addEventListener('click', addQuoteItem);
    document.querySelectorAll('#mqLineTabs .mq-line-tab').forEach(btn => btn.addEventListener('click', () => { if (btn.dataset.mqline !== mqLine) setMqLine(btn.dataset.mqline); }));
    document.getElementById('quoteForm').addEventListener('submit', saveManualQuote);
    document.getElementById('quoteDetailClose').addEventListener('click', () => { document.getElementById('quoteDetailModal').classList.remove('open'); });
    document.getElementById('btnNewProduct').addEventListener('click', () => openProductModal(null));
    document.getElementById('btnImportProducts').addEventListener('click', () => document.getElementById('productImportFile').click());
    document.getElementById('btnImportTemplate').addEventListener('click', downloadImportTemplate);
    document.getElementById('btnExportProducts').addEventListener('click', exportProductsXlsx);
document.getElementById('btnCatalogPdf').addEventListener('click', downloadCatalogPDF);
    document.getElementById('btnClearFlags').addEventListener('click', clearAllFlags);
    document.getElementById('productImportFile').addEventListener('change', handleProductImport);
    document.getElementById('importModalClose').addEventListener('click', () => document.getElementById('importModal').classList.remove('open'));
    document.getElementById('importCancel').addEventListener('click', () => document.getElementById('importModal').classList.remove('open'));
    document.getElementById('importConfirm').addEventListener('click', confirmImport);
    document.getElementById('productModalClose').addEventListener('click', closeProductModal);
    document.getElementById('productCancel').addEventListener('click', closeProductModal);
    document.getElementById('productForm').addEventListener('submit', saveProduct);
    const pSearch = document.getElementById('productSearch'); let pDeb; pSearch.addEventListener('input', () => { clearTimeout(pDeb); pDeb = setTimeout(renderProducts, 250); });
    document.getElementById('prodPromocao').addEventListener('change', () => {
        const isp = document.getElementById('prodPromocao').checked;
        const isBlack = document.getElementById('prodBlack').checked;
        document.getElementById('promoPriceField').style.display = (isp || isBlack) ? '' : 'none';
    });
    document.getElementById('prodBlack').addEventListener('change', () => {
        const isp = document.getElementById('prodPromocao').checked;
        const isBlack = document.getElementById('prodBlack').checked;
        document.getElementById('promoPriceField').style.display = (isp || isBlack) ? '' : 'none';
    });
    document.getElementById('btnAddCategory').addEventListener('click', addCategory);
    document.getElementById('newCategoryName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCategory(); } });
    document.getElementById('btnNewClient').addEventListener('click', () => openClientModal(null));
    document.getElementById('clientModalClose').addEventListener('click', closeClientModal);
    document.getElementById('clientCancel').addEventListener('click', closeClientModal);
    document.getElementById('clientForm').addEventListener('submit', saveClient);
    const cSearch = document.getElementById('clientSearch'); let cDeb; cSearch.addEventListener('input', () => { clearTimeout(cDeb); cDeb = setTimeout(renderClients, 250); });
    const vSearch = document.getElementById('visitSearch'); let vDeb; if (vSearch) vSearch.addEventListener('input', () => { clearTimeout(vDeb); vDeb = setTimeout(renderVisitLeads, 250); });
    document.getElementById('visitPrevMonth').addEventListener('click', () => { visitCalMonth--; if (visitCalMonth < 0) { visitCalMonth = 11; visitCalYear--; } renderCalendar(); });
    document.getElementById('visitNextMonth').addEventListener('click', () => { visitCalMonth++; if (visitCalMonth > 11) { visitCalMonth = 0; visitCalYear++; } renderCalendar(); });
    document.getElementById('visitTodayBtn').addEventListener('click', () => { const n = new Date(); visitCalYear = n.getFullYear(); visitCalMonth = n.getMonth(); visitSelectedDate = null; renderCalendar(); });
    const visitRouteFilter = document.getElementById('visitRouteFilter'); if (visitRouteFilter) visitRouteFilter.addEventListener('change', renderAgenda);
    document.getElementById('btnNewVisit').addEventListener('click', () => openVisitModal(dateKey(new Date())));
    document.getElementById('visitModalClose').addEventListener('click', closeVisitModal);
    document.getElementById('visitCancel').addEventListener('click', closeVisitModal);
    document.getElementById('visitForm').addEventListener('submit', saveVisit);
    document.getElementById('btnNewGoal').addEventListener('click', () => openMetaModal(null));
    document.getElementById('metaModalClose').addEventListener('click', closeMetaModal);
    document.getElementById('metaCancel').addEventListener('click', closeMetaModal);
    document.getElementById('metaForm').addEventListener('submit', saveGoal);
    document.querySelectorAll('#metaLineTabs .mq-line-tab').forEach(btn => btn.addEventListener('click', () => { metaLine = btn.dataset.mline; document.querySelectorAll('#metaLineTabs .mq-line-tab').forEach(b => b.classList.toggle('active', b.dataset.mline === metaLine)); metaProdutoFill(); metaCategoriaFill(); }));
    const mtSel = document.getElementById('metaTipo');
    if (mtSel) mtSel.addEventListener('change', () => { metaTipo = mtSel.value; syncMetaModalFields(); if (metaTipo === 'produto') metaProdutoFill(); if (metaTipo === 'cliente') metaClienteFill(); if (metaTipo === 'categoria') metaCategoriaFill(); });
    const mpSearch = document.getElementById('metaProdutoSearch');
    if (mpSearch) mpSearch.addEventListener('change', () => {
        const v = mpSearch.value.trim().toLowerCase();
        const p = products.find(x => x && x.linha === metaLine && ((x.codigo && x.codigo.toLowerCase() === v) || (x.codigo && x.nome && (x.codigo + ' — ' + x.nome).toLowerCase() === v) || (x.nome && x.nome.toLowerCase() === v)));
        metaProdutoId = p ? p.id : (mpSearch.value ? metaProdutoId : null);
        if (!p) { toast('Produto não encontrado nesta linha', true); }
    });
    const mcSearch = document.getElementById('metaClienteSearch');
    if (mcSearch) mcSearch.addEventListener('change', () => {
        const v = mcSearch.value.trim().toLowerCase();
        const c = clients.find(x => x && ((x.razao_social && x.razao_social.toLowerCase() === v) || (x.razao_social && x.email && (x.razao_social + ' (' + x.email + ')').toLowerCase() === v)));
        metaClienteId = c ? c.id : (mcSearch.value ? metaClienteId : null);
        if (!c) { toast('Cliente não encontrado', true); }
    });
    const mcatSearch = document.getElementById('metaCategoriaSearch');
    if (mcatSearch) mcatSearch.addEventListener('change', () => {
        const v = mcatSearch.value.trim();
        metaCategoria = v || null;
    });
    const mvInput = document.getElementById('metaValor');
    if (mvInput) mvInput.addEventListener('input', () => { const raw = mvInput.value.replace(/\D/g, ''); const v = raw ? Number(raw) / 100 : 0; mvInput.value = v ? v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''; });
    document.getElementById('btnAddTracker').addEventListener('click', addTracker);
    const trkInput = document.getElementById('trackerNewText');
    if (trkInput) trkInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addTracker(); } });
    document.getElementById('visitClient').addEventListener('change', () => {
        const nome = document.getElementById('visitClient').value.trim().toLowerCase();
        const c = clients.find(x => x && x.razao_social && x.razao_social.toLowerCase() === nome);
        if (!c) return;
        document.getElementById('visitEmail').value = c.email || '';
        document.getElementById('visitPhone').value = c.telefone || '';
    });
    const zone = document.getElementById('imgUploadZone'); const fileInput = document.getElementById('imgFileInput');
    zone.addEventListener('click', () => fileInput.click());
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('dragover'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('dragover'); handleFiles(e.dataTransfer.files); });
    fileInput.addEventListener('change', (e) => { handleFiles(e.target.files); fileInput.value = ''; });
    function handleFiles(files) { 
    console.log('[handleFiles] Files received:', files.length);
    const imgs = Array.from(files).filter(f => f.type.startsWith('image/')); 
    console.log('[handleFiles] Valid images:', imgs.length);
    if (!imgs.length) { toast('Selecione imagens válidas', true); return; } 
    if ((pendingUploads.length + imgs.length) > 5) { toast('Máximo de 5 imagens', true); return; } 
    pendingUploads.push(...imgs); 
    imgs.forEach(f => { 
        const url = URL.createObjectURL(f); 
        const wrap = document.getElementById('imgPreviews'); 
        wrap.innerHTML += `<div class="img-preview"><img src="${url}" alt=""><span class="img-pending" style="position:absolute;bottom:0;left:0;right:0;font-size:0.55rem;background:rgba(0,0,0,0.6);text-align:center">a enviar</span></div>`; 
    }); 
}
    // ===== Auto logout após 5 min inatividade =====
    let inactivityTimer;
    const INACTIVITY_LIMIT = 15 * 60 * 1000; // 15 min

    function resetInactivityTimer() {
        clearTimeout(inactivityTimer);
        inactivityTimer = setTimeout(() => {
            localStorage.removeItem(AUTH_KEY);
            window.location.href = 'login.html';
        }, INACTIVITY_LIMIT);
    }

    ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'].forEach(evt => {
        document.addEventListener(evt, resetInactivityTimer, { passive: true });
    });
    resetInactivityTimer(); // inicia timer
    // ============================================

    // Prize/Rules events
    const btnAddPremio = document.getElementById('btnAddPremio');
    if (btnAddPremio) btnAddPremio.addEventListener('click', () => openPremioModal(null));
    const premioClose = document.getElementById('premioModalClose');
    if (premioClose) premioClose.addEventListener('click', closePremioModal);
    const premioCancel = document.getElementById('premioCancel');
    if (premioCancel) premioCancel.addEventListener('click', closePremioModal);
    const premioForm = document.getElementById('premioForm');
    if (premioForm) premioForm.addEventListener('submit', submitPremioForm);
    const premioTipo = document.getElementById('premioTipo');
    if (premioTipo) premioTipo.addEventListener('change', togglePremioDescontoField);
    const leagueEditForm = document.getElementById('leagueEditForm');
    if (leagueEditForm) leagueEditForm.addEventListener('submit', submitLeagueEditForm);
    const leagueEditClose = document.getElementById('leagueEditClose');
    if (leagueEditClose) leagueEditClose.addEventListener('click', closeLeagueEditModal);
    const leagueEditCancel = document.getElementById('leagueEditCancel');
    if (leagueEditCancel) leagueEditCancel.addEventListener('click', closeLeagueEditModal);
    const leagueEditOverlay = document.getElementById('leagueEditModal');
    if (leagueEditOverlay) leagueEditOverlay.addEventListener('click', (e) => { if (e.target === leagueEditOverlay) closeLeagueEditModal(); });
    const premioOverlay = document.getElementById('premioModal');
    if (premioOverlay) premioOverlay.addEventListener('click', (e) => { if (e.target === premioOverlay) closePremioModal(); });
    const btnAddRegraPontuacao = document.getElementById('btnAddRegraPontuacao');
    if (btnAddRegraPontuacao) btnAddRegraPontuacao.addEventListener('click', () => openRegraPontuacaoModal(null));
    const regraPontClose = document.getElementById('regraPontModalClose');
    if (regraPontClose) regraPontClose.addEventListener('click', closeRegraPontModal);
    const regraPontCancel = document.getElementById('regraPontCancel');
    if (regraPontCancel) regraPontCancel.addEventListener('click', closeRegraPontModal);
    const regraPontForm = document.getElementById('regraPontForm');
    if (regraPontForm) regraPontForm.addEventListener('submit', submitRegraPontForm);
    const regraPontValor = document.getElementById('regraPontValor');
    if (regraPontValor) regraPontValor.addEventListener('input', updateRegraPontPreview);
    const regraPontPontos = document.getElementById('regraPontPontos');
    if (regraPontPontos) regraPontPontos.addEventListener('input', updateRegraPontPreview);
    const regraPontOverlay = document.getElementById('regraPontModal');
    if (regraPontOverlay) regraPontOverlay.addEventListener('click', (e) => { if (e.target === regraPontOverlay) closeRegraPontModal(); });

    init();
});

async function init() { 
    const t0 = localStorage.getItem(AUTH_KEY);
    if (!t0 || !/^[0-9a-f]{48}$/.test(t0)) { redirectLogin(); return; }
    try { await Promise.all([loadProducts(), loadCategories(), loadQuotes(), loadClients(), loadGoals(), loadTracker()]); } catch (e) { console.error(e); } renderOverview(); updatePendingBadge(); switchView('dashboard'); }