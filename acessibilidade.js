(function () {
  // marca esta janela: se a página estiver dentro de um iframe, o script da página
  // de fora vê que ela já cuida de si mesma e não mexe nos textos dela
  window.__acessEscala = true;

  var raiz = document.documentElement;
  var CHAVE = "recorte-acessibilidade";

  /* Tamanho do texto: 0 = padrão do site (mínimo), 1..3 = maiores. */
  var ESCALAS = [1, 1.125, 1.25, 1.5];
  var MAX = ESCALAS.length - 1;

  /* Peso da fonte: padrão = como o site já está; medium = no mínimo 500; bold = no mínimo 700.
     Textos que já são mais pesados que isso (títulos em 800/900) não são mexidos. */
  var PESOS = { padrao: 0, medium: 500, bold: 700 };

  /* A FUNGIS (fonte dos títulos, fontes.css) só tem 3 desenhos: 400, 700 e 900. Não existe 500,
     então nela o Medium usa o 700 e o Bold usa o 900. Quando o texto já está no 700 (ex.: a frase
     sobre a foto), o Medium engrossa um pouco com um contorno na cor da letra (em "em", acompanha o tamanho). */
  var FUNGIS_PESOS = { medium: 700, bold: 900 };
  var TRACO_MEDIUM = "0.02em";

  var estado = { tema: "claro", tamanho: 0, cor: "padrao", peso: "padrao", contraste: "padrao" };

  // primeira visita: respeita o modo escuro do sistema (a escolha salva abaixo prevalece)
  if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    estado.tema = "escuro";
  }

  function limitar(n) { return Math.max(0, Math.min(MAX, n)); }

  // copia para o estado as preferências salvas
  function lerSalvo(texto) {
    try {
      var salvo = JSON.parse(texto);
      if (!salvo) return;
      estado.tema = salvo.tema || estado.tema;
      estado.cor = salvo.cor || estado.cor;
      if (salvo.peso in PESOS) estado.peso = salvo.peso;
      if (salvo.contraste === "padrao" || salvo.contraste === "invertido") estado.contraste = salvo.contraste;
      // "v: 2" = escala nova. Valores antigos (que tinham tamanhos menores) são ignorados.
      if (salvo.v === 2 && typeof salvo.tamanho === "number") estado.tamanho = limitar(salvo.tamanho);
    } catch (e) {}
  }
  try { lerSalvo(localStorage.getItem(CHAVE)); } catch (e) {}

  function pintarAtributos() {
    raiz.setAttribute("data-tema", estado.tema);
    raiz.setAttribute("data-tamanho", String(estado.tamanho));
    raiz.setAttribute("data-cor", estado.cor);
    raiz.setAttribute("data-peso", estado.peso);
    raiz.setAttribute("data-contraste", estado.contraste);
    // publicada já aqui para o CSS (guarda-roupa, ajuda, faixa) usar antes do primeiro desenho
    raiz.style.setProperty("--escala-texto", String(ESCALAS[estado.tamanho] || 1));
  }

  function aplicar() {
    pintarAtributos();
    try {
      localStorage.setItem(CHAVE, JSON.stringify({
        v: 2, tema: estado.tema, tamanho: estado.tamanho, cor: estado.cor, peso: estado.peso,
        contraste: estado.contraste
      }));
    } catch (e) {}
    atualizarBotoes();
    agendarEscala(true);
  }

  var painel;

  function atualizarBotoes() {
    if (!painel) return;
    painel.querySelectorAll("[data-tema]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.dataset.tema === estado.tema);
    });
    painel.querySelectorAll("[data-cor]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.dataset.cor === estado.cor);
    });
    painel.querySelectorAll("[data-contraste]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.dataset.contraste === estado.contraste);
    });
    painel.querySelectorAll("[data-peso]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.dataset.peso === estado.peso);
    });
    var menos = painel.querySelector("[data-tamanho='menos']");
    menos.disabled = estado.tamanho <= 0;   // no tamanho padrão do site o A− fica bloqueado
    menos.title = menos.disabled ? "Este já é o tamanho padrão" : "";
    painel.querySelector("[data-tamanho='mais']").disabled = estado.tamanho >= MAX;
  }

  /* ---------- TEXTO: TAMANHO E PESO ----------
     Guarda o valor original de cada elemento com texto e aplica por cima:
     tamanho = original x escala (px, rem, em e vw, tanto faz);
     peso    = Montserrat: font-weight no mínimo 500 (medium) ou 700 (bold);
               FUNGIS (títulos): usa os desenhos reais 700 (medium) e 900 (bold).
     Funciona também nas páginas carregadas em iframes do mesmo domínio. */
  /* nunca mexe no painel nem no botão de acessibilidade */
  var SELETOR_IGNORADO = ".acess-painel, .acess-botao, [data-acess-abrir]";
  /* .gr (guarda-roupa) e .ajuda (popup) crescem por CSS, com a escala em --escala-texto;
     aqui o script só cuida do PESO delas */
  var SELETOR_SO_CSS = ".gr, .ajuda";
  var TAGS_IGNORADAS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1 };
  var TAGS_CAMPO = { INPUT: 1, TEXTAREA: 1, SELECT: 1 };
  var originais = new WeakMap();      // elemento -> font-size e font-weight inline que existiam antes
  var alterados = [];
  var observados = new WeakSet();     // documentos que já têm observador
  var iframesOuvidos = new WeakSet(); // iframes que já têm listener de "load"
  var escalaAgendada = false;

  function modificado() { return estado.tamanho !== 0 || estado.peso !== "padrao"; }

  function temTextoProprio(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && n.nodeValue.trim()) return true;
    }
    return false;
  }

  function primeiraFamilia(cs) {
    return (cs.fontFamily || "").split(",")[0].replace(/["']/g, "").trim().toLowerCase();
  }

  function guardar(el, prop) {
    return { valor: el.style.getPropertyValue(prop), prio: el.style.getPropertyPriority(prop) };
  }
  function restaurar(el, prop, o) {
    if (o && o.valor) el.style.setProperty(prop, o.valor, o.prio);
    else el.style.removeProperty(prop);
  }

  // este documento + iframes do mesmo domínio que NÃO têm o próprio script
  function documentosAlvo() {
    var docs = [document];
    (function varrer(doc) {
      doc.querySelectorAll("iframe").forEach(function (fr) {
        if (!iframesOuvidos.has(fr)) {
          iframesOuvidos.add(fr);
          fr.addEventListener("load", function () { agendarEscala(true); });
        }
        try {
          var d = fr.contentDocument;
          if (!d || !d.body) return;
          if (fr.contentWindow.__acessEscala) return;   // a página do iframe se cuida sozinha
          docs.push(d);
          varrer(d);
        } catch (e) { /* outro domínio: não dá para mexer */ }
      });
    })(document);
    return docs;
  }

  function semTransicao(doc, ligar) {
    if (ligar && !doc.getElementById("acess-sem-transicao-css")) {
      var s = doc.createElement("style");
      s.id = "acess-sem-transicao-css";
      s.textContent = "html.acess-sem-transicao *,html.acess-sem-transicao *::before,html.acess-sem-transicao *::after{transition:none!important}";
      (doc.head || doc.documentElement).appendChild(s);
    }
    doc.documentElement.classList.toggle("acess-sem-transicao", ligar);
  }

  // as páginas só carregam a Montserrat 400/600/700/800; o medium (500) é pedido só quando alguém escolhe
  function garantirMedium(doc) {
    if (doc.getElementById("acess-montserrat-500")) return;
    var l = doc.createElement("link");
    l.id = "acess-montserrat-500";
    l.rel = "stylesheet";
    l.href = "https://fonts.googleapis.com/css2?family=Montserrat:wght@500&display=swap";
    (doc.head || doc.documentElement).appendChild(l);
  }

  function observar(doc) {
    if (observados.has(doc) || !doc.body) return;
    observados.add(doc);
    // popups e textos criados depois (esteregg.js, ajuda.js, cards...)
    new MutationObserver(function () {
      if (modificado()) agendarEscala(false);
    }).observe(doc.body, { childList: true, subtree: true, characterData: true });
  }

  function aplicarTexto() {
    escalaAgendada = false;
    if (!document.body) return;
    var f = ESCALAS[estado.tamanho] || 1;
    var alvoPeso = PESOS[estado.peso] || 0;
    raiz.style.setProperty("--escala-texto", String(f));

    var docs = documentosAlvo();
    docs.forEach(function (d) {
      semTransicao(d, true);
      observar(d);
      if (alvoPeso === 500) garantirMedium(d);
    });

    // 1) desfaz o que foi aplicado antes
    alterados.forEach(function (el) {
      var o = originais.get(el);
      if (!o) return;
      restaurar(el, "font-size", o.tamanho);
      restaurar(el, "font-weight", o.peso);
      restaurar(el, "-webkit-text-stroke-width", o.traco);
      originais.delete(el);
    });
    alterados = [];

    // 2) mede tudo (sem alterar nada) e 3) aplica tamanho e peso
    if (f !== 1 || alvoPeso) {
      var lista = [];
      docs.forEach(function (d) {
        var visao = d.defaultView;
        d.body.querySelectorAll("*").forEach(function (el) {
          if (TAGS_IGNORADAS[el.tagName]) return;
          if (!TAGS_CAMPO[el.tagName] && !temTextoProprio(el)) return;
          if (el.closest(SELETOR_IGNORADO)) return;
          var cs = visao.getComputedStyle(el);
          var item = { el: el };
          if (f !== 1 && !el.closest(SELETOR_SO_CSS)) {
            var px = parseFloat(cs.fontSize);
            if (px) item.px = px;
          }
          if (alvoPeso) {
            var w = parseInt(cs.fontWeight, 10) || 400;
            if (primeiraFamilia(cs) === "fungis") {
              var alvoF = FUNGIS_PESOS[estado.peso];
              if (w < alvoF) item.peso = alvoF;
              else if (estado.peso === "medium" && w < 900) item.traco = TRACO_MEDIUM;
            } else if (w < alvoPeso) {
              item.peso = alvoPeso;
            }
          }
          if (item.px || item.peso || item.traco) lista.push(item);
        });
      });
      lista.forEach(function (it) {
        originais.set(it.el, {
          tamanho: guardar(it.el, "font-size"),
          peso: guardar(it.el, "font-weight"),
          traco: guardar(it.el, "-webkit-text-stroke-width")
        });
        if (it.px) it.el.style.setProperty("font-size", (it.px * f) + "px", "important");
        if (it.peso) it.el.style.setProperty("font-weight", String(it.peso), "important");
        if (it.traco) it.el.style.setProperty("-webkit-text-stroke-width", it.traco, "important");
        alterados.push(it.el);
      });
    }

    void raiz.offsetHeight;
    requestAnimationFrame(function () {
      docs.forEach(function (d) { semTransicao(d, false); });
    });
  }

  function agendarEscala(rapido) {
    if (escalaAgendada) return;
    escalaAgendada = true;
    setTimeout(aplicarTexto, rapido ? 0 : 150);
  }

  // Diagnóstico: com o tamanho/peso alterado, digite acessDiagnostico() no console (F12)
  // para listar os textos que NÃO foram alterados e o motivo.
  window.acessDiagnostico = function () {
    var out = [];
    document.body.querySelectorAll("*").forEach(function (el) {
      if (TAGS_IGNORADAS[el.tagName] || !temTextoProprio(el) || originais.has(el)) return;
      var cls = typeof el.className === "string" && el.className.trim()
        ? "." + el.className.trim().split(/\s+/).join(".") : "";
      out.push({
        elemento: el.tagName.toLowerCase() + cls,
        motivo: el.closest(SELETOR_IGNORADO) ? "ignorado de propósito"
              : el.closest(SELETOR_SO_CSS) ? "tamanho por CSS (peso é por aqui)"
              : "não alterado (já tem o peso máximo ou tamanho igual ao padrão)"
      });
    });
    console.table(out);
    return out.length;
  };

  function iniciarEscala() {
    aplicarTexto();
    window.addEventListener("load", function () { agendarEscala(true); });
    // tamanhos em vw mudam ao redimensionar a janela
    window.addEventListener("resize", function () {
      if (modificado()) agendarEscala(false);
    });
  }

  // outra janela/iframe com este script mudou a preferência: acompanha
  window.addEventListener("storage", function (e) {
    if (e.key !== CHAVE) return;
    lerSalvo(e.newValue);
    pintarAtributos();
    atualizarBotoes();
    agendarEscala(true);
  });

  function montar() {
    var botao = document.querySelector("[data-acess-abrir]");
    var externo = !!botao;
    if (!botao) {
      botao = document.createElement("button");
      botao.className = "acess-botao";
      botao.type = "button";
      botao.setAttribute("aria-label", "Ferramentas de acessibilidade");
      botao.innerHTML = '<img src="img/instrucoes/icone-ferramentas@4x.png" alt="">';
    }
    botao.setAttribute("aria-expanded", "false");
    botao.setAttribute("aria-controls", "acess-painel");

    painel = document.createElement("div");
    painel.className = "acess-painel";
    painel.id = "acess-painel";
    painel.hidden = true;
    painel.setAttribute("role", "dialog");
    painel.setAttribute("aria-label", "Ferramentas de acessibilidade");
    painel.innerHTML =
      '<div class="acess-grupo"><h2>Modo</h2><div class="acess-linha">' +
        '<button type="button" class="acess-opcao" data-tema="claro">Claro</button>' +
        '<button type="button" class="acess-opcao" data-tema="escuro">Escuro</button>' +
      '</div></div>' +
      '<div class="acess-grupo"><h2>Tamanho</h2><div class="acess-linha">' +
        '<button type="button" class="acess-opcao" data-tamanho="menos" aria-label="Diminuir texto">A −</button>' +
        '<button type="button" class="acess-opcao" data-tamanho="mais" aria-label="Aumentar texto">A +</button>' +
      '</div></div>' +
      '<div class="acess-grupo"><h2>Peso</h2><div class="acess-linha">' +
        '<button type="button" class="acess-opcao" data-peso="padrao" aria-label="Peso da fonte padrão">Padrão</button>' +
        '<button type="button" class="acess-opcao" data-peso="medium" aria-label="Peso da fonte medium">Medium</button>' +
        '<button type="button" class="acess-opcao" data-peso="bold" aria-label="Peso da fonte bold">Bold</button>' +
      '</div></div>' +
      '<div class="acess-grupo"><h2>Cor</h2><div class="acess-linha">' +
        '<button type="button" class="acess-opcao" data-cor="padrao">Padrão</button>' +
        '<button type="button" class="acess-opcao" data-cor="deuteranopia">Deuteranopia</button>' +
        '<button type="button" class="acess-opcao" data-cor="protanopia">Protanopia</button>' +
        '<button type="button" class="acess-opcao" data-cor="tritanopia">Tritanopia</button>' +
      '</div></div>' +
      '<div class="acess-grupo"><h2>Contraste</h2><div class="acess-linha">' +
        '<button type="button" class="acess-opcao" data-contraste="padrao" aria-label="Contraste padrão">Padrão</button>' +
        '<button type="button" class="acess-opcao" data-contraste="invertido" aria-label="Contraste invertido">Invertido</button>' +
      '</div></div>';

    if (!externo) document.body.appendChild(botao);
    document.body.appendChild(painel);

    function abrir(sim) {
      painel.hidden = !sim;
      botao.setAttribute("aria-expanded", String(sim));
    }

    botao.addEventListener("click", function (e) {
      e.stopPropagation();
      abrir(painel.hidden);
    });

    painel.addEventListener("click", function (e) {
      e.stopPropagation();
      var b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.tema) estado.tema = b.dataset.tema;
      if (b.dataset.cor) estado.cor = b.dataset.cor;
      if (b.dataset.peso) estado.peso = b.dataset.peso;
      if (b.dataset.contraste) estado.contraste = b.dataset.contraste;
      if (b.dataset.tamanho === "menos") estado.tamanho = limitar(estado.tamanho - 1);
      if (b.dataset.tamanho === "mais") estado.tamanho = limitar(estado.tamanho + 1);
      aplicar();
    });

    // clicar fora ou apertar Esc fecha
    document.addEventListener("click", function () { abrir(false); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !painel.hidden) { abrir(false); botao.focus(); }
    });

    atualizarBotoes();
    iniciarEscala();
  }

  aplicar();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", montar);
  } else {
    montar();
  }
})();

// Molduras dos popups: trocam pela versão do modo noturno.
// Os popups são criados por outros scripts (esteregg.js, ajuda.js), às vezes só depois de um clique,
// por isso observamos a página e a troca de tema.
(function () {
  var raiz = document.documentElement;
  var MOLDURAS = [
    { seletor: "img.eg-popup__moldura", claro: "popupachado@4x.png", escuro: "popupachadomodonoturno@4x.png" },
    { seletor: "img.ajuda__moldura",    claro: "molduraajuda@4x.png", escuro: "molduraajudamodonoturno@4x.png" }
  ];

  function ajustar() {
    var escuro = raiz.getAttribute("data-tema") === "escuro";
    MOLDURAS.forEach(function (m) {
      var nome = escuro ? m.escuro : m.claro;
      document.querySelectorAll(m.seletor).forEach(function (img) {
        var src = img.getAttribute("src") || "";
        var pasta = src.slice(0, src.lastIndexOf("/") + 1);
        var atual = src.slice(pasta.length);
        if (atual !== m.claro && atual !== m.escuro) return;   // outra imagem: não mexe
        if (atual !== nome) img.setAttribute("src", pasta + nome);
      });
    });
  }

  function iniciar() {
    ajustar();
    new MutationObserver(ajustar).observe(document.documentElement, {
      subtree: true, childList: true, attributes: true, attributeFilter: ["data-tema"]
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", iniciar);
  } else {
    iniciar();
  }
})();
