/* ============================================================
   Java Distribuidora — Campanhas sazonais
   ------------------------------------------------------------
   Para ativar/desativar ou mudar as datas, edite apenas este
   arquivo. O site se ajusta sozinho (hero, selos e filtro).

   "ativa" é o interruptor geral. "inicio"/"fim" delimitam o
   período em que a campanha aparece automaticamente.

   As campanhas são resolvidas uma de cada vez: quando uma
   termina, a próxima já entra sozinha, sem precisar mexer no
   HTML (Black November → Super Natal).

   Em dezembro duas campanhas ficam ativas ao mesmo tempo
   (Super Natal + Queima de Estoque). O Natal é a campanha
   principal do catálogo e a Queima entra como segundo hero na
   rotação de 5 segundos.

   Durante o desenvolvimento local é possível forçar uma
   campanha pela URL:
       index.html?campanha=natal
       index.html?campanha=queimaEstoque
       index.html?campanha=blackNovember
       index.html?campanha=normal
   (o atalho só funciona em localhost)
   ============================================================ */
window.CAMPANHA = {
    blackNovember: {
        ativa: true,
        inicio: '2026-11-01T00:00:00-03:00',
        fim: '2026-11-30T23:59:59-03:00',
        // Rótulo usado no selo dos produtos e no filtro do catálogo
        selo: 'Black November',
        // Rótulo do filtro (pill) no catálogo
        filtro: 'Black November',
        // Ícone (Font Awesome) usado no selo/filtro
        icone: 'fa-bolt',
        hero: 'homeBlack',
        countdown: 'bnCountdown',
        classe: 'isBlackCampaign'
    },
    natal: {
        ativa: true,
        inicio: '2026-12-01T00:00:00-03:00',
        fim: '2026-12-31T23:59:59-03:00',
        selo: 'Super Natal',
        filtro: 'Super Natal',
        icone: 'fa-gift',
        hero: 'homeNatal',
        countdown: 'natalCountdown',
        classe: 'isNatalCampaign'
    },
    // Dezembro tem dois heroes: o Natal continua sendo a campanha
    // principal do catálogo (selos/filtros) e a Queima de Estoque
    // entra apenas como hero, alternando na rotação de 5s.
    queimaEstoque: {
        ativa: true,
        inicio: '2026-12-01T00:00:00-03:00',
        fim: '2026-12-31T23:59:59-03:00',
        selo: 'Queima de Estoque',
        filtro: 'Queima de Estoque',
        icone: 'fa-fire',
        hero: 'homeQueima',
        countdown: 'queimaCountdown',
        classe: null
    }
};

(function () {
    var CHAVES = Object.keys(window.CAMPANHA);
    var timer = null;

    // Atalho de desenvolvimento: ?campanha=natal | blackNovember | normal
    var forcar = (function () {
        try {
            var valor = new URLSearchParams(location.search).get('campanha');
            if (!valor) return null;
            var local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
            if (!local) return null;
            if (valor === 'normal') return 'normal';
            return window.CAMPANHA[valor] ? valor : null;
        } catch (e) { return null; }
    })();

    function dentroDoPeriodo(cfg) {
        if (!cfg || !cfg.ativa) return false;
        var agora = Date.now();
        var ini = cfg.inicio ? Date.parse(cfg.inicio) : -Infinity;
        var fim = cfg.fim ? Date.parse(cfg.fim) : Infinity;
        return agora >= ini && agora <= fim;
    }

    // Retorna todas as campanhas em vigor, da mais recente para a mais antiga.
    // Em empate de início a ordem de declaração é preservada (Natal antes da Queima).
    function campanhasAtivas() {
        if (forcar === 'normal') return [];
        if (forcar) return [{ chave: forcar, cfg: window.CAMPANHA[forcar] }];

        var ativas = CHAVES.filter(function (k) { return dentroDoPeriodo(window.CAMPANHA[k]); })
            .map(function (k) { return { chave: k, cfg: window.CAMPANHA[k] }; });
        ativas.sort(function (a, b) {
            return (Date.parse(b.cfg.inicio) || 0) - (Date.parse(a.cfg.inicio) || 0);
        });
        return ativas;
    }

    // Retorna { chave, cfg } da campanha principal (ou null).
    // A principal define tema, selos e filtro do catálogo.
    function campanhaAtual() {
        var ativas = campanhasAtivas();
        return ativas.length ? ativas[0] : null;
    }

    function chaveAtual() {
        var atual = campanhaAtual();
        return atual ? atual.chave : null;
    }

    // API pública usada pelo site (js/script.js) e por outros scripts
    window.campanhaAtual = campanhaAtual;
    window.campanhaAtualChave = chaveAtual;
    window.campanhaAtiva = function () { return !!campanhaAtual(); };
    window.campanhaSelo = function () { var c = campanhaAtual(); return (c && c.cfg.selo) || ''; };
    window.campanhaFiltro = function () { var c = campanhaAtual(); return (c && c.cfg.filtro) || ''; };
    window.campanhaIcone = function () { var c = campanhaAtual(); return (c && c.cfg.icone) || 'fa-tags'; };
    // Compatibilidade com versões antigas do site
    window.blackNovemberAtiva = function () { return chaveAtual() === 'blackNovember'; };

    function pad(n) {
        return String(n).padStart(2, '0');
    }

    function pararContagem() {
        if (timer) { clearInterval(timer); timer = null; }
    }

    // ---------- Hero rotativo ----------
    // Dezembro: Natal ⇄ Queima de Estoque (dois heroes de campanha).
    // Demais períodos: campanha ativa ⇄ institucional.
    var ROTACAO_MS = 5000;
    var rotTimer = null;
    var rotIndex = 0;
    var rotPausada = false;

    function prefereMenosMovimento() {
        try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
        catch (e) { return false; }
    }

    function apontarInicio(alvoId) {
        document.querySelectorAll('a[href^="#home"]').forEach(function (a) {
            a.setAttribute('href', '#' + alvoId);
        });
    }

    // Heroes que participam da rotação, na ordem em que aparecem.
    function poolHeroes() {
        var ativas = campanhasAtivas();
        var ids = [];
        if (ativas.length >= 2) {
            ativas.forEach(function (c) { if (c.cfg.hero) ids.push(c.cfg.hero); });
        } else if (ativas.length === 1) {
            if (ativas[0].cfg.hero) ids.push(ativas[0].cfg.hero);
            ids.push('home');
        } else {
            ids.push('home');
        }
        return ids.filter(function (id, i) {
            return ids.indexOf(id) === i && !!document.getElementById(id);
        });
    }

    function esconderHeroes(excetoId) {
        document.querySelectorAll('section.hero').forEach(function (el) {
            if (el.id !== excetoId) el.style.display = 'none';
        });
    }

    function exibirHero(el, animar) {
        if (!el) return;
        el.style.display = 'flex';
        el.classList.remove('hero-rot-enter');
        if (!animar) return;
        void el.offsetWidth; // reinicia a animação de entrada
        el.classList.add('hero-rot-enter');
        clearTimeout(el._rotEnterTimer);
        el._rotEnterTimer = setTimeout(function () { el.classList.remove('hero-rot-enter'); }, 650);
    }

    function mostrarHero(id, animar) {
        var el = document.getElementById(id);
        if (!el) return;
        esconderHeroes(id);
        exibirHero(el, !!animar);
        apontarInicio(id);
        // O cabeçalho acompanha o tema do hero de queima; o catálogo
        // continua no tema da campanha principal (Natal).
        document.documentElement.classList.toggle('isQueimaHero', id === 'homeQueima');
    }

    function pararRotacao() {
        if (rotTimer) { clearInterval(rotTimer); rotTimer = null; }
        rotIndex = 0;
    }

    function iniciarTimerRotacao() {
        if (rotTimer) { clearInterval(rotTimer); rotTimer = null; }
        var pool = poolHeroes();
        // Com um único hero não há o que alternar.
        if (pool.length < 2 || prefereMenosMovimento()) return;
        rotTimer = setInterval(function () {
            if (document.visibilityState === 'hidden' || rotPausada) return;
            var agora = poolHeroes();
            if (agora.length < 2) { pararRotacao(); return; }
            rotIndex = (rotIndex + 1) % agora.length;
            mostrarHero(agora[rotIndex], true);
        }, ROTACAO_MS);
    }

    function iniciarRotacao() {
        rotIndex = 0;
        iniciarTimerRotacao();
    }

    function navegarHero(delta) {
        var pool = poolHeroes();
        if (pool.length < 2) return;
        rotIndex = (rotIndex + delta + pool.length) % pool.length;
        mostrarHero(pool[rotIndex], true);
        iniciarTimerRotacao();
    }

    function atualizarSetas() {
        var temRotacao = poolHeroes().length > 1;
        document.documentElement.classList.toggle('hero-rot-nav', temRotacao);
        document.querySelectorAll('.hero-nav').forEach(function (nav) {
            nav.hidden = !temRotacao;
        });
    }

    // Cria as setas laterais em cada hero. Elas só aparecem quando a
    // rotação está ativa (mais de um hero no período).
    function criarSetasHero() {
        document.querySelectorAll('section.hero').forEach(function (hero) {
            if (hero.querySelector('.hero-nav')) return;

            var nav = document.createElement('div');
            nav.className = 'hero-nav';
            nav.setAttribute('role', 'group');
            nav.setAttribute('aria-label', 'Navegação entre destaques');

            var prev = document.createElement('button');
            prev.type = 'button';
            prev.className = 'hero-nav-btn hero-nav-prev';
            prev.setAttribute('aria-label', 'Destaque anterior');
            prev.innerHTML = '<i class="fas fa-chevron-left" aria-hidden="true"></i>';

            var next = document.createElement('button');
            next.type = 'button';
            next.className = 'hero-nav-btn hero-nav-next';
            next.setAttribute('aria-label', 'Próximo destaque');
            next.innerHTML = '<i class="fas fa-chevron-right" aria-hidden="true"></i>';

            prev.addEventListener('click', function (e) {
                navegarHero(-1);
                // No mouse, solta o foco para a rotação não ficar pausada.
                if (e.detail > 0) prev.blur();
            });
            next.addEventListener('click', function (e) {
                navegarHero(1);
                if (e.detail > 0) next.blur();
            });

            nav.appendChild(prev);
            nav.appendChild(next);
            hero.appendChild(nav);
        });
    }

    function ligarPausaRotacao() {
        document.querySelectorAll('section.hero').forEach(function (el) {
            el.addEventListener('mouseenter', function () { rotPausada = true; });
            el.addEventListener('mouseleave', function () { rotPausada = false; });
            el.addEventListener('focusin', function () { rotPausada = true; });
            el.addEventListener('focusout', function () { rotPausada = false; });
        });
    }

    // Inclina o palco das vitrines seguindo o mouse (só em ponteiro fino).
    function ligarTiltHero() {
        if (prefereMenosMovimento()) return;
        var ponteiroFino = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
        if (!ponteiroFino) return;

        document.querySelectorAll('[data-tilt]').forEach(function (stage) {
            var rect = null;
            var ultimo = 0;

            function reset() {
                stage.classList.remove('is-tilting');
                stage.style.setProperty('--rx', '0deg');
                stage.style.setProperty('--ry', '0deg');
                stage.style.setProperty('--mx', '50%');
                stage.style.setProperty('--my', '30%');
            }

            stage.addEventListener('pointerenter', function (e) {
                if (e.pointerType && e.pointerType !== 'mouse') return;
                rect = stage.getBoundingClientRect();
                stage.classList.add('is-tilting');
            });

            stage.addEventListener('pointermove', function (e) {
                if (e.pointerType && e.pointerType !== 'mouse') return;
                if (!rect) rect = stage.getBoundingClientRect();
                var agora = Date.now();
                if (agora - ultimo < 16) return;
                ultimo = agora;
                var px = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                var py = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
                stage.style.setProperty('--rx', ((0.5 - py) * 9).toFixed(2) + 'deg');
                stage.style.setProperty('--ry', ((px - 0.5) * 11).toFixed(2) + 'deg');
                stage.style.setProperty('--mx', (px * 100).toFixed(1) + '%');
                stage.style.setProperty('--my', (py * 100).toFixed(1) + '%');
            });

            stage.addEventListener('pointerleave', function () {
                rect = null;
                reset();
            });

            // Mantém o brilho alinhado após rolagem ou redimensionamento.
            window.addEventListener('scroll', function () { rect = null; }, { passive: true });
            window.addEventListener('resize', function () { rect = null; });
        });
    }

    // Aplica a campanha em vigor: hero inicial, classe no <html>,
    // links de "Início" e contagem regressiva.
    function aplicar() {
        var ativas = campanhasAtivas();
        var atual = ativas.length ? ativas[0] : null;

        // Tema, selos e filtro do catálogo seguem a campanha principal.
        CHAVES.forEach(function (k) {
            var cfg = window.CAMPANHA[k];
            if (cfg.classe) document.documentElement.classList.toggle(cfg.classe, !!atual && atual.chave === k);
        });

        var pool = poolHeroes();
        if (pool.length) {
            mostrarHero(pool[0], false);
        } else {
            esconderHeroes(null);
        }
        atualizarSetas();

        // O catálogo (filtro e selos) se redesenha ao trocar de campanha.
        try {
            document.dispatchEvent(new CustomEvent('campanha:mudou', {
                detail: { chave: atual ? atual.chave : null }
            }));
        } catch (e) {}

        // Reinicia a rotação a partir do primeiro hero do período.
        iniciarRotacao();
    }

    function atualizarContagem() {
        var ativas = campanhasAtivas();
        if (!ativas.length) {
            // Nenhuma campanha no ar agora: aplica o hero normal e
            // agenda a próxima (a virada pode cair num intervalo).
            pararContagem();
            aplicar();
            iniciarContagem();
            return;
        }

        var expirou = false;
        ativas.forEach(function (atual) {
            var cfg = atual.cfg;
            var el = cfg.countdown ? document.getElementById(cfg.countdown) : null;
            if (!el) return;

            var restante = Date.parse(cfg.fim) - Date.now();
            if (restante <= 0 && !forcar) { expirou = true; return; }

            var total = Math.max(0, Math.floor(restante / 1000));
            var valores = {
                days: Math.floor(total / 86400),
                hours: Math.floor((total % 86400) / 3600),
                minutes: Math.floor((total % 3600) / 60),
                seconds: total % 60
            };
            Object.keys(valores).forEach(function (k) {
                var node = el.querySelector('[data-cd="' + k + '"]');
                if (node) node.textContent = pad(valores[k]);
            });
        });

        if (expirou) {
            // Campanha terminou com a página aberta: passa para a próxima.
            pararContagem();
            aplicar();
            iniciarContagem();
        }
    }

    var proximaTimer = null;

    // Se nenhuma campanha está no ar, acorda na hora em que a próxima começar
    // (evita a página ficar no hero normal por estar aberta na virada).
    function agendarProxima() {
        if (proximaTimer) { clearTimeout(proximaTimer); proximaTimer = null; }
        if (forcar) return;
        var agora = Date.now();
        var inicios = CHAVES.map(function (k) {
            return Date.parse(window.CAMPANHA[k].inicio);
        }).filter(function (t) { return t > agora; }).sort(function (a, b) { return a - b; });
        if (!inicios.length) return;
        // setTimeout não aceita atrasos muito longos: re-checa no máximo a cada hora
        var espera = Math.min(inicios[0] - agora + 1500, 3600000);
        proximaTimer = setTimeout(function () {
            aplicar();
            iniciarContagem();
        }, espera);
    }

    function iniciarContagem() {
        pararContagem();
        if (!campanhaAtual()) { agendarProxima(); return; }
        atualizarContagem();
        timer = setInterval(atualizarContagem, 1000);
    }

    window.aplicarCampanha = function () {
        aplicar();
        iniciarContagem();
    };

    document.addEventListener('DOMContentLoaded', function () {
        criarSetasHero();
        ligarTiltHero();
        ligarPausaRotacao();
        aplicar();
        iniciarContagem();
    });

    // Aba em segundo plano pode ter os timers atrasados pelo navegador:
    // ao voltar para a página, garante a campanha e a contagem corretas.
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState !== 'visible') return;
        aplicar();
        iniciarContagem();
    });
})();
