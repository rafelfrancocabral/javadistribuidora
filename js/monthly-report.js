// ============================================================
// Java Distribuidora - Relatório de vendas em PDF (aba Orçamentos)
// Usa exatamente os mesmos dados do painel: vendas concluídas,
// data da venda (concluido_em) e total com ICMS-ST.
// ============================================================

// Mesmos períodos da barra superior do painel.
const REPORT_PERIODS = [
    { key: 'today', label: 'Hoje' },
    { key: '7', label: '7 dias' },
    { key: 'month', label: 'Este mês' },
    { key: '30', label: '30 dias' },
    { key: '90', label: '90 dias' },
    { key: '365', label: '365 dias' }
];
let reportSelectedPeriod = 'month';

function reportPeriodLabel(period) {
    const p = REPORT_PERIODS.find(x => x.key === period);
    return p ? p.label : 'Este mês';
}

// A linha segue a aba selecionada na view de Orçamentos (Java / Dymar).
function reportGroup() {
    const active = document.querySelector('.group-tab.active[data-group]');
    const g = (typeof currentChartGroup === 'string' && currentChartGroup) || (active && active.dataset.group) || 'java';
    return String(g).toLowerCase() === 'dymar' ? 'dymar' : 'java';
}

function reportGroupLabel() { return reportGroup() === 'dymar' ? 'Dymar' : 'Java'; }

function reportPeriodRange(period) {
    const key = REPORT_PERIODS.some(p => p.key === period) ? period : 'month';
    const now = new Date();
    let start, end;
    if (key === 'month') {
        start = new Date(now.getFullYear(), now.getMonth(), 1);
        end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    } else if (key === 'today') {
        start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    } else {
        // periodSince() é a mesma função usada pelos gráficos do painel.
        start = periodSince(key);
        end = now;
    }
    const last = new Date(end.getTime() - 1);
    const fmt = d => String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
    const intervalo = fmt(start) + ' a ' + fmt(last);
    let rotulo;
    if (key === 'month') rotulo = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(start);
    else if (key === 'today') rotulo = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' }).format(start);
    else rotulo = intervalo;
    const dateSlug = String(start.getFullYear()) + '-' + String(start.getMonth() + 1).padStart(2, '0') + '-' + String(start.getDate()).padStart(2, '0');
    const slugMap = { today: 'Hoje', month: 'Mensal', '7': 'Ultimos7dias', '30': 'Ultimos30dias', '90': 'Ultimos90dias', '365': 'Ultimos365dias' };
    return { key, start, end, rotulo, intervalo, slug: slugMap[key] + '_' + dateSlug };
}

function reportWeekBlocks(start, end) {
    const blocks = [];
    const total = Math.max(1, end.getTime() - start.getTime());
    const count = Math.max(1, Math.ceil(total / (7 * 86400000)));
    const fmt = d => String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0');
    for (let i = 0; i < count; i++) {
        const bStart = new Date(start.getTime());
        bStart.setDate(bStart.getDate() + i * 7);
        const bEnd = new Date(start.getTime());
        if (i === count - 1) bEnd.setTime(end.getTime());
        else bEnd.setDate(bEnd.getDate() + (i + 1) * 7);
        blocks.push({ numero: i + 1, de: bStart, ate: bEnd, label: fmt(bStart) + ' a ' + fmt(new Date(bEnd.getTime() - 1)) });
    }
    return blocks;
}

function classifyAbc(rows) {
    const total = rows.reduce((s, x) => s + (Number(x.valor) || 0), 0);
    let acum = 0;
    return rows.map(x => {
        const pct = total > 0 ? (Number(x.valor) || 0) / total * 100 : 0;
        const antes = acum;
        acum += pct;
        // O item que cruza o limite entra na faixa que ele inicia.
        const cls = antes < 80 ? 'A' : antes < 95 ? 'B' : 'C';
        return Object.assign({}, x, { pct, acum: Math.min(100, acum), cls });
    });
}

function buildReportData(period, group) {
    const range = reportPeriodRange(period);
    const linha = String(group || reportGroup()).toLowerCase() === 'dymar' ? 'dymar' : 'java';
    const linhaLabel = linha === 'dymar' ? 'Dymar' : 'Java';
    const sales = quotes.filter(q => {
        if (String(q.status || '').toLowerCase() !== 'concluido') return false;
        if (String(q.linha || '').toLowerCase() !== linha) return false;
        const d = saleDate(q);
        return d && d >= range.start && d < range.end;
    });
    const valor = q => quoteTotalWithSt(q);
    const total = sales.reduce((s, q) => s + valor(q), 0);
    const bruto = sales.reduce((s, q) => s + (Number(q.total) || 0), 0);
    const itensQtd = sales.reduce((s, q) => s + (Array.isArray(q.itens)
        ? q.itens.reduce((a, i) => a + (Number(i.quantidade) || 0), 0) : 0), 0);
    const linhas = { java: { total: 0, vendas: 0 }, dymar: { total: 0, vendas: 0 } };
    sales.forEach(q => {
        const k = String(q.linha || '').toLowerCase() === 'dymar' ? 'dymar' : 'java';
        linhas[k].total += valor(q);
        linhas[k].vendas++;
    });

    // Clientes que compraram no período
    const clientesMap = {};
    sales.forEach(q => {
        const key = String(q.email || q.nome_cliente || 'Desconhecido').trim().toLowerCase();
        if (!clientesMap[key]) clientesMap[key] = {
            nome: getQuoteClientName(q) || q.nome_cliente || q.email || 'Desconhecido',
            total: 0, pedidos: 0
        };
        clientesMap[key].total += valor(q);
        clientesMap[key].pedidos++;
    });
    const clientes = Object.values(clientesMap).sort((a, b) => b.total - a.total);

    // Produtos vendidos e categorias (mesmo critério dos gráficos do painel)
    const prodMap = {}, catMap = {};
    sales.forEach(q => {
        (Array.isArray(q.itens) ? q.itens : []).forEach(it => {
            const codigo = String(it.codigo || '').trim();
            const prod = productByCode(codigo);
            const nome = String(it.nome || (prod && prod.nome) || codigo || 'Sem descrição');
            const categoria = String(it.categoria || (prod && prod.categoria) || 'Sem categoria');
            const sub = itemSubtotalForSt(it);
            const rate = itemIcmsRate(it);
            const v = sub + (rate > 0 ? sub * rate / 100 : 0);
            const qtd = Number(it.quantidade) || 0;
            const pk = (codigo || nome).trim().toLowerCase();
            if (!prodMap[pk]) prodMap[pk] = { nome, codigo, categoria, total: 0, qtd: 0 };
            prodMap[pk].total += v;
            prodMap[pk].qtd += qtd;
            if (!catMap[categoria]) catMap[categoria] = { nome: categoria, total: 0, qtd: 0 };
            catMap[categoria].total += v;
            catMap[categoria].qtd += qtd;
        });
    });
    const produtos = Object.values(prodMap).sort((a, b) => b.total - a.total).map(p => Object.assign({}, p, { valor: p.total }));
    const categorias = Object.values(catMap).sort((a, b) => b.total - a.total).map(c => Object.assign({}, c, { valor: c.total }));

    // Visão por semana (blocos de 7 dias dentro do período)
    let anterior = null;
    const semanas = reportWeekBlocks(range.start, range.end).map(b => {
        const weekSales = sales.filter(q => {
            const d = saleDate(q);
            return d >= b.de && d < b.ate;
        });
        const wt = weekSales.reduce((s, q) => s + valor(q), 0);
        const ck = new Set(weekSales.map(q => String(q.email || q.nome_cliente || '').trim().toLowerCase()).filter(Boolean));
        const variacao = (anterior && anterior > 0) ? (wt - anterior) / anterior * 100 : null;
        anterior = wt;
        return { numero: b.numero, label: b.label, total: wt, vendas: weekSales.length, clientes: ck.size, variacao };
    });

    return {
        period: range.key, periodLabel: reportPeriodLabel(range.key), linha, linhaLabel,
        rotulo: range.rotulo,
        intervalo: range.intervalo, slug: range.slug, geradoEm: new Date(),
        total, bruto, st: total - bruto,
        vendas: sales.length, ticket: sales.length ? total / sales.length : 0,
        itensQtd, clientesDistintos: clientes.length, linhas, semanas, categorias,
        produtosAbc: classifyAbc(produtos),
        clientesAbc: classifyAbc(clientes.map(c => Object.assign({}, c, { valor: c.total }))),
        topClientes: clientes.slice(0, 10)
    };
}

// ---------- Modal de prévia ----------

function syncReportPeriodButtons() {
    document.querySelectorAll('#reportModal [data-period]').forEach(b => {
        const on = b.dataset.period === reportSelectedPeriod;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (typeof jpPlaceSegments === 'function') requestAnimationFrame(() => jpPlaceSegments());
}

function updateReportPreview() {
    const range = reportPeriodRange(reportSelectedPeriod);
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('reportPreviewRange', reportPeriodLabel(reportSelectedPeriod) + '  •  ' + range.intervalo);
    set('reportPreviewLine', 'Linha ' + reportGroupLabel());
    try {
        const d = buildReportData(reportSelectedPeriod, reportGroup());
        set('reportPreviewRevenue', formatPrice(d.total));
        set('reportPreviewSales', jpInt(d.vendas));
        set('reportPreviewClients', jpInt(d.clientesDistintos));
        set('reportPreviewNote', 'Ticket médio ' + formatPrice(d.ticket) + '  •  ' + jpInt(d.itensQtd) +
            ' itens vendidos  •  ICMS-ST ' + formatPrice(d.st));
    } catch (e) {
        set('reportPreviewRevenue', '—'); set('reportPreviewSales', '—');
        set('reportPreviewClients', '—'); set('reportPreviewNote', 'Não foi possível calcular a prévia.');
    }
}

function openReportModal() {
    const modal = document.getElementById('reportModal');
    if (!modal) { downloadMonthlyReport(reportSelectedPeriod); return; }
    reportSelectedPeriod = 'month';
    syncReportPeriodButtons();
    updateReportPreview();
    modal.classList.add('open');
    if (typeof jpPlaceSegments === 'function') requestAnimationFrame(() => jpPlaceSegments());
}

function closeReportModal() {
    const modal = document.getElementById('reportModal');
    if (modal) modal.classList.remove('open');
}

async function downloadMonthlyReport(period, group) {
    if (!window.jspdf || !window.jspdf.jsPDF) { toast('Biblioteca de PDF não carregada (verifique a conexão).', true); return; }
    let data;
    try { data = buildReportData(period || reportSelectedPeriod, group || reportGroup()); }
    catch (e) { toast('Não foi possível gerar o relatório: ' + (e && e.message || e), true); return; }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const pageW = 210, pageH = 297, margin = 14, width = pageW - margin * 2;
    const pk = [242, 47, 227], pu = [176, 42, 224], dp = [91, 35, 153], ink = [31, 26, 46];
    const muted = [107, 107, 120], cardBg = [248, 245, 254], cardLine = [228, 214, 249];
    const zebra = [250, 247, 254], rowLine = [238, 230, 251], codeGray = [141, 138, 160];
    const topStops = [[0, dp], [0.5, pu], [1, pk]];
    const headStops = [[0, [91, 35, 153]], [0.5, [142, 43, 196]], [1, [196, 43, 221]]];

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
    const fit = (text, maxW, size) => {
        doc.setFont('helvetica', 'normal'); doc.setFontSize(size);
        let s = String(text == null ? '' : text);
        if (doc.getTextWidth(s) <= maxW) return s;
        while (s.length > 1 && doc.getTextWidth(s + '…') > maxW) s = s.slice(0, -1);
        return s + '…';
    };
    const rotuloUp = data.rotulo.toUpperCase();
    let y = 0;

    const newPage = () => {
        doc.addPage();
        hGrad(0, 0, pageW, 4.5, topStops, 40);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(dp[0], dp[1], dp[2]);
        doc.text('RELATÓRIO DE VENDAS  •  LINHA ' + data.linhaLabel.toUpperCase() + '  •  ' + rotuloUp, margin, 13);
        doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.4);
        doc.line(margin, 15.5, pageW - margin, 15.5);
        y = 21;
    };
    const ensure = h => { if (y + h > 277) newPage(); };
    const sectionTitle = label => {
        ensure(12);
        doc.setTextColor(dp[0], dp[1], dp[2]); doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5);
        doc.text(label, margin, y);
        doc.setDrawColor(dp[0], dp[1], dp[2]); doc.setLineWidth(0.5); doc.line(margin, y + 2, pageW - margin, y + 2);
        doc.setDrawColor(pk[0], pk[1], pk[2]); doc.setLineWidth(1); doc.line(margin, y + 2, margin + 22, y + 2);
        y += 9;
    };
    const drawBar = (x, by, w, h, pct, color) => {
        doc.setFillColor(cardBg[0], cardBg[1], cardBg[2]); doc.rect(x, by, w, h, 'F');
        doc.setFillColor(color[0], color[1], color[2]);
        doc.rect(x, by, Math.max(0.6, w * Math.max(0, Math.min(1, Number(pct) || 0))), h, 'F');
    };
    const cellX = (x, c) => c.align === 'right' ? x + c.w - 1.8 : c.align === 'center' ? x + c.w / 2 : x + 1.8;
    const drawTable = (cols, rows, rowH) => {
        const totalW = cols.reduce((s, c) => s + c.w, 0);
        const head = () => {
            ensure(11);
            hGrad(margin, y, totalW, 7.5, headStops, 40);
            let x = margin;
            doc.setFont('helvetica', 'bold'); doc.setFontSize(7.2); doc.setTextColor(255, 255, 255);
            cols.forEach(c => { doc.text(c.label, cellX(x, c), y + 5, { align: c.align || 'left' }); x += c.w; });
            y += 7.5;
        };
        head();
        rows.forEach((row, idx) => {
            if (y + rowH > 277) { newPage(); head(); }
            if (idx % 2 === 0) { doc.setFillColor(zebra[0], zebra[1], zebra[2]); doc.rect(margin, y, totalW, rowH, 'F'); }
            let x = margin;
            cols.forEach(c => {
                const px = cellX(x, c);
                if (c.type === 'bar') {
                    drawBar(x + 1.8, y + rowH / 2 - 1, c.w - 3.6, 2, row[c.key], c.color || pk);
                } else {
                    doc.setFont('helvetica', c.bold ? 'bold' : 'normal');
                    doc.setFontSize(c.size || 7.5);
                    if (c.key === 'cls') {
                        const col = String(row.cls) === 'A' ? dp : String(row.cls) === 'B' ? pu : codeGray;
                        doc.setTextColor(col[0], col[1], col[2]); doc.setFont('helvetica', 'bold');
                    } else doc.setTextColor(ink[0], ink[1], ink[2]);
                    doc.text(fit(row[c.key], c.w - 3.6, c.size || 7.5), px, y + rowH / 2 + 1, { align: c.align || 'left' });
                }
                x += c.w;
            });
            doc.setDrawColor(rowLine[0], rowLine[1], rowLine[2]); doc.setLineWidth(0.15);
            doc.line(margin, y + rowH, margin + totalW, y + rowH);
            y += rowH;
        });
        y += 5;
    };

    // ---- Capa / resumo ----
    hGrad(0, 0, pageW, 9, topStops, 60);
    // Apenas a logo da linha que originou o relatório.
    if (data.linha === 'dymar') {
        const dymarLogo = typeof loadDymarLogoData === 'function' ? await loadDymarLogoData() : null;
        if (dymarLogo) { try { doc.addImage(dymarLogo, 'JPEG', pageW - margin - 25, 16, 25, 19); } catch (e) {} }
    } else {
        const javaLogo = typeof COMPANY_LOGO_DATA === 'string' ? COMPANY_LOGO_DATA : null;
        if (javaLogo) { try { doc.addImage(javaLogo, 'PNG', pageW - margin - 30, 15, 30, 21); } catch (e) {} }
    }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(muted[0], muted[1], muted[2]);
    doc.text('EMITIDO EM ' + new Date().toLocaleString('pt-BR'), margin, 18);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.setTextColor(dp[0], dp[1], dp[2]);
    doc.text('RELATÓRIO DE VENDAS', margin, 30);
    doc.setFontSize(11); doc.setTextColor(pk[0], pk[1], pk[2]);
    doc.text('LINHA ' + data.linhaLabel.toUpperCase() + '  •  ' + rotuloUp, margin, 37);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(muted[0], muted[1], muted[2]);
    doc.text(data.periodLabel + '  •  ' + data.intervalo, margin, 43.5);
    doc.setDrawColor(pk[0], pk[1], pk[2]); doc.setLineWidth(1); doc.line(margin, 46, margin + 55, 46);
    y = 51;

    const cardW = (width - 9) / 4;
    const kpis = [
        { label: 'FATURAMENTO', value: formatPrice(data.total), sub: 'total com ST' },
        { label: 'VENDAS', value: jpInt(data.vendas), sub: 'pedidos concluídos' },
        { label: 'TICKET MÉDIO', value: formatPrice(data.ticket), sub: 'por pedido' },
        { label: 'CLIENTES', value: jpInt(data.clientesDistintos), sub: 'compraram no período' }
    ];
    kpis.forEach((k, i) => {
        const x = margin + i * (cardW + 3);
        doc.setFillColor(cardBg[0], cardBg[1], cardBg[2]); doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]);
        doc.roundedRect(x, y, cardW, 21, 2, 2, 'FD');
        doc.setFillColor([dp, pu, pk, dp][i][0], [dp, pu, pk, dp][i][1], [dp, pu, pk, dp][i][2]);
        doc.rect(x, y, cardW, 1.2, 'F');
        doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(muted[0], muted[1], muted[2]);
        doc.text(k.label, x + 3, y + 6.5);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
        doc.text(fit(k.value, cardW - 6, 11), x + 3, y + 13.5);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(6.8); doc.setTextColor(codeGray[0], codeGray[1], codeGray[2]);
        doc.text(fit(k.sub, cardW - 6, 6.8), x + 3, y + 18.5);
    });
    y += 27;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.2); doc.setTextColor(muted[0], muted[1], muted[2]);
    doc.text(fit('Linha ' + data.linhaLabel + '   •   ICMS-ST: ' + formatPrice(data.st) +
        '   •   Itens vendidos: ' + jpInt(data.itensQtd), width, 8.2), margin, y);
    y += 8;

    // ---- Visão por semana ----
    sectionTitle('VISÃO POR SEMANA');
    const weeks = [
        { label: 'SEMANA', key: 'semana', w: 16 },
        { label: 'PERÍODO', key: 'periodo', w: 28 },
        { label: 'FATURAMENTO', key: 'faturamento', w: 32, align: 'right' },
        { label: 'VENDAS', key: 'vendas', w: 14, align: 'right' },
        { label: 'CLIENTES', key: 'clientes', w: 16, align: 'right' },
        { label: 'VARIAÇÃO', key: 'variacao', w: 20, align: 'right' },
        { label: 'FATURAMENTO', key: 'bar', w: 40, type: 'bar' }
    ];
    const maxWeek = Math.max(1, ...data.semanas.map(s => s.total));
    const weekRows = data.semanas.map(s => ({
        semana: String(s.numero),
        periodo: s.label,
        faturamento: formatPrice(s.total),
        vendas: jpInt(s.vendas),
        clientes: jpInt(s.clientes),
        variacao: s.variacao == null ? '—' : (s.variacao >= 0 ? '+' : '') + s.variacao.toFixed(1) + '%',
        bar: s.total / maxWeek
    }));
    if (weekRows.length) drawTable(weeks, weekRows, 11);
    else { doc.setFontSize(9); doc.setTextColor(muted[0], muted[1], muted[2]); doc.text('Nenhuma venda concluída no período.', margin, y + 2); y += 8; }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(codeGray[0], codeGray[1], codeGray[2]);
    doc.text('Blocos de 7 dias • variação em relação ao bloco anterior.', margin, y - 1);
    y += 6;

    // ---- Categorias ----
    sectionTitle('ANÁLISE POR CATEGORIA');
    const maxCat = Math.max(1, ...data.categorias.map(c => c.total));
    const catRows = data.categorias.map(c => ({
        nome: c.nome, faturamento: formatPrice(c.total),
        perc: (data.total > 0 ? c.total / data.total * 100 : 0).toFixed(1) + '%',
        qtd: jpInt(c.qtd), bar: c.total / maxCat
    }));
    drawTable([
        { label: 'CATEGORIA', key: 'nome', w: 58 },
        { label: 'FATURAMENTO', key: 'faturamento', w: 40, align: 'right' },
        { label: 'PARTICIP.', key: 'perc', w: 20, align: 'right' },
        { label: 'ITENS', key: 'qtd', w: 18, align: 'right' },
        { label: 'PARTICIPAÇÃO', key: 'bar', w: 46, type: 'bar' }
    ], catRows, 9);

    // ---- Clientes que mais compraram ----
    sectionTitle('CLIENTES QUE MAIS COMPRARAM');
    drawTable([
        { label: '#', key: 'pos', w: 8 },
        { label: 'CLIENTE', key: 'nome', w: 70 },
        { label: 'PEDIDOS', key: 'pedidos', w: 20, align: 'right' },
        { label: 'FATURAMENTO', key: 'total', w: 42, align: 'right' },
        { label: 'TICKET MÉDIO', key: 'ticket', w: 42, align: 'right' }
    ], data.topClientes.map((c, i) => ({
        pos: String(i + 1), nome: c.nome, pedidos: jpInt(c.pedidos),
        total: formatPrice(c.total), ticket: formatPrice(c.pedidos ? c.total / c.pedidos : 0)
    })), 9);

    // ---- Curva ABC ----
    const abcResumo = lista => {
        const partes = ['A', 'B', 'C'].map(cl => {
            const it = lista.filter(x => x.cls === cl);
            const vl = it.reduce((s, x) => s + x.valor, 0);
            return cl + ': ' + it.length + ' (' + (data.total > 0 ? (vl / data.total * 100).toFixed(1) : '0.0') + '%)';
        });
        return 'A = até 80%  •  B = até 95%  •  C = restante     ' + partes.join('     ');
    };
    sectionTitle('CURVA ABC — PRODUTOS');
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(muted[0], muted[1], muted[2]);
    doc.text(fit(abcResumo(data.produtosAbc), width, 7.5), margin, y - 1);
    y += 4;
    drawTable([
        { label: '#', key: 'pos', w: 8 },
        { label: 'PRODUTO', key: 'nome', w: 56 },
        { label: 'CATEGORIA', key: 'categoria', w: 30 },
        { label: 'FATURAMENTO', key: 'total', w: 32, align: 'right' },
        { label: '%', key: 'pct', w: 14, align: 'right' },
        { label: 'ACUM.', key: 'acum', w: 16, align: 'right' },
        { label: 'ABC', key: 'cls', w: 12, align: 'center' }
    ], data.produtosAbc.map((p, i) => ({
        pos: String(i + 1), nome: p.nome, categoria: p.categoria, total: formatPrice(p.total),
        pct: p.pct.toFixed(1) + '%', acum: p.acum.toFixed(1) + '%', cls: p.cls
    })), 8.5);

    sectionTitle('CURVA ABC — CLIENTES');
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(muted[0], muted[1], muted[2]);
    doc.text(fit(abcResumo(data.clientesAbc), width, 7.5), margin, y - 1);
    y += 4;
    drawTable([
        { label: '#', key: 'pos', w: 8 },
        { label: 'CLIENTE', key: 'nome', w: 66 },
        { label: 'PEDIDOS', key: 'pedidos', w: 18, align: 'right' },
        { label: 'FATURAMENTO', key: 'total', w: 36, align: 'right' },
        { label: '%', key: 'pct', w: 16, align: 'right' },
        { label: 'ACUM.', key: 'acum', w: 18, align: 'right' },
        { label: 'ABC', key: 'cls', w: 14, align: 'center' }
    ], data.clientesAbc.map((c, i) => ({
        pos: String(i + 1), nome: c.nome, pedidos: jpInt(c.pedidos), total: formatPrice(c.total),
        pct: c.pct.toFixed(1) + '%', acum: c.acum.toFixed(1) + '%', cls: c.cls
    })), 8.5);

    // ---- Rodapé em todas as páginas ----
    const paginas = doc.internal.getNumberOfPages();
    for (let i = 1; i <= paginas; i++) {
        doc.setPage(i);
        doc.setDrawColor(cardLine[0], cardLine[1], cardLine[2]); doc.setLineWidth(0.4);
        doc.line(margin, 285, pageW - margin, 285);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(dp[0], dp[1], dp[2]);
        doc.text('Java Distribuidora', margin, 290);
        doc.setFont('helvetica', 'normal'); doc.setTextColor(codeGray[0], codeGray[1], codeGray[2]);
        doc.text('  •  (12) 99778-0047  •  Relatório de vendas — Linha ' + data.linhaLabel, margin + 29, 290);
        doc.text('Página ' + i + '/' + paginas, pageW - margin, 290, { align: 'right' });
    }

    const fileName = 'Relatorio_' + data.linhaLabel + '_' + data.slug + '.pdf';
    doc.setProperties({ title: 'Relatório de vendas — Linha ' + data.linhaLabel + ' — ' + data.rotulo, subject: 'Resumo de vendas, categorias e curva ABC' });
    let win = null;
    try { win = window.open('', '_blank'); } catch (e) { win = null; }
    const blob = doc.output('blob');
    const url = URL.createObjectURL(blob);
    if (win && !win.closed) {
        win.location.href = url;
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    } else {
        const opened = window.open(url, '_blank');
        if (opened) setTimeout(() => URL.revokeObjectURL(url), 60000);
        else { doc.save(fileName); URL.revokeObjectURL(url); }
    }
    toast('Relatório de vendas — Linha ' + data.linhaLabel + ' gerado em PDF.');
}

(function () {
    const btn = document.getElementById('btnReport');
    if (btn) btn.addEventListener('click', openReportModal);
    const modal = document.getElementById('reportModal');
    if (modal) {
        modal.addEventListener('click', e => { if (e.target === modal) closeReportModal(); });
        modal.querySelectorAll('[data-period]').forEach(b => b.addEventListener('click', () => {
            reportSelectedPeriod = b.dataset.period || 'month';
            syncReportPeriodButtons();
            updateReportPreview();
        }));
    }
    const closeBtn = document.getElementById('reportModalClose');
    if (closeBtn) closeBtn.addEventListener('click', closeReportModal);
    const cancel = document.getElementById('reportCancel');
    if (cancel) cancel.addEventListener('click', closeReportModal);
    const generate = document.getElementById('reportGenerate');
    if (generate) generate.addEventListener('click', () => {
        const period = reportSelectedPeriod;
        const group = reportGroup();
        closeReportModal();
        downloadMonthlyReport(period, group);
    });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && modal && modal.classList.contains('open')) closeReportModal();
    });
})();
