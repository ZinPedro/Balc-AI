(() => {
  const year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());

  const menuButton = document.querySelector(".menu-toggle");
  const nav = document.getElementById("main-nav");
  if (menuButton && nav) {
    menuButton.addEventListener("click", () => {
      const isOpen = nav.classList.toggle("open");
      menuButton.setAttribute("aria-expanded", String(isOpen));
      menuButton.setAttribute("aria-label", isOpen ? "Fechar menu" : "Abrir menu");
    });
    nav.querySelectorAll("a").forEach((link) => link.addEventListener("click", () => {
      nav.classList.remove("open");
      menuButton.setAttribute("aria-expanded", "false");
      menuButton.setAttribute("aria-label", "Abrir menu");
    }));
  }

  const revealItems = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const observer = new IntersectionObserver((entries, currentObserver) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("visible");
          currentObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12 });
    revealItems.forEach((item) => observer.observe(item));
  } else {
    revealItems.forEach((item) => item.classList.add("visible"));
  }

  const chat = document.getElementById("demo-chat");
  const suggestions = document.getElementById("demo-suggestions");
  const footnote = document.getElementById("demo-footnote");
  const resetButton = document.getElementById("reset-demo");
  const scenarioButtons = document.querySelectorAll("[data-scenario]");
  const voiceButton = document.getElementById("voice-note");
  const toast = document.getElementById("voice-toast");
  let scenario = "search";
  let toastTimer;

  let answers = [];
  let finished = false;
  let cancelled = false;
  const products = ["Soja", "Milho", "Café"];
  const quantities = ["50 sacas", "100 sacas", "200 sacas"];
  const scenarios = {
    search: [
      { question: "Olá! Qual produto você procura?", options: products },
      { question: "Qual quantidade você deseja comprar?", options: quantities },
      { question: "Em qual região prefere encontrar ofertas?", options: ["São Paulo", "Paraná", "Qualquer região"] }
    ],
    publish: [
      { question: "Vamos preparar seu anúncio. Qual produto deseja vender?", options: products },
      { question: "Quantas sacas você possui?", options: quantities },
      { question: "Qual preço deseja por saca?", options: ["R$ 100", "R$ 120", "R$ 150"] },
      { question: "Onde está localizada sua produção?", options: ["São Paulo", "Paraná", "Minas Gerais"] }
    ]
  };
  const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

  function addMessage(text, role) {
    const row = document.createElement("div");
    row.className = `chat-row ${role === "user" ? "user-row" : "bot-row"}`;
    if (role === "bot") {
      const avatar = document.createElement("span");
      avatar.className = "chat-avatar";
      avatar.textContent = "B";
      row.appendChild(avatar);
    }
    const bubble = document.createElement("div");
    bubble.className = `chat-bubble ${role === "user" ? "user-bubble" : "bot-bubble"}`;
    bubble.textContent = text;
    row.appendChild(bubble);
    chat.appendChild(row);
    chat.scrollTop = chat.scrollHeight;
  }

  function addResult(result) {
    const card = document.createElement("div");
    card.className = "demo-result";
    const top = document.createElement("div");
    top.className = "demo-result-top";
    top.textContent = result.eyebrow;
    const title = document.createElement("strong");
    title.textContent = result.title;
    const body = document.createElement("p");
    body.textContent = result.text;
    const tag = document.createElement("span");
    tag.className = "result-tag";
    tag.textContent = result.tag;
    card.append(top, title);
    if (result.details) {
      card.classList.add("demo-result-summary");
      const details = document.createElement("dl");
      details.className = "demo-summary-details";
      result.details.forEach(([label, value, total = false]) => {
        const row = document.createElement("div");
        row.className = total ? "demo-summary-row demo-summary-total" : "demo-summary-row";
        const term = document.createElement("dt");
        term.textContent = label;
        const description = document.createElement("dd");
        description.textContent = value;
        row.append(term, description);
        details.appendChild(row);
      });
      card.appendChild(details);
    }
    if (result.text) card.appendChild(body);
    card.appendChild(tag);
    chat.appendChild(card);
    chat.scrollTop = chat.scrollHeight;
  }

  function renderChoices(choices) {
    suggestions.replaceChildren();
    choices.forEach((choice) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = choice;
      button.dataset.choice = choice;
      if (["Confirmar simulação", "Consultar ofertas"].includes(choice)) button.classList.add("demo-choice-primary");
      if (choice === "Cancelar") button.classList.add("demo-choice-cancel");
      suggestions.appendChild(button);
    });
    chat.appendChild(suggestions);
    suggestions.hidden = false;
    chat.scrollTop = chat.scrollHeight;
  }

  function renderDemo(focusChoice = false) {
    if (!chat || !suggestions) return;
    const steps = scenarios[scenario];
    const publishing = scenario === "publish";
    chat.replaceChildren();
    suggestions.replaceChildren();
    steps.slice(0, answers.length + 1).forEach((step, index) => {
      addMessage(step.question, "bot");
      if (index < answers.length) addMessage(answers[index], "user");
    });
    if (cancelled) {
      addMessage("Simulação cancelada. Nenhuma operação foi executada.", "bot");
      renderChoices(["Recomeçar", "Ver outro cenário"]);
    } else if (answers.length < steps.length) {
      const options = [...steps[answers.length].options];
      if (answers.length) options.push("Voltar uma etapa");
      options.push("Cancelar");
      renderChoices(options);
    } else {
      const details = [
        ["Quantidade", answers[1]],
        ...(publishing ? [["Preço por saca", money.format(Number(answers[2].replace("R$ ", "")))]] : []),
        ["Região", answers[publishing ? 3 : 2]],
        ...(publishing ? [["Valor total", money.format(parseInt(answers[1], 10) * Number(answers[2].replace("R$ ", ""))), true]] : [])
      ];
      addResult({ eyebrow: publishing ? "RESUMO DO ANÚNCIO" : "CRITÉRIOS DE BUSCA", title: answers[0], details, tag: "Dados ilustrativos" });
      if (finished) {
        addMessage(publishing ? "Confirmar simulação" : "Consultar ofertas", "user");
        addResult({ eyebrow: "SIMULAÇÃO CONCLUÍDA", title: publishing ? "Anúncio preparado" : "Busca preparada", text: publishing ? "Na integração real, a publicação exige autenticação, habilitação de vendedor e validação dos dados." : "Na integração real, a consulta utiliza os critérios suportados pela API. Nenhum resultado ao vivo foi consultado aqui.", tag: "Nenhuma operação real executada" });
        renderChoices(["Recomeçar", "Ver outro cenário"]);
      } else {
        addMessage(publishing ? "Confira os dados. Deseja confirmar a simulação?" : "Confira os critérios. Deseja simular a consulta?", "bot");
        renderChoices([publishing ? "Confirmar simulação" : "Consultar ofertas", "Voltar uma etapa", "Cancelar"]);
      }
    }
    const placeholder = document.getElementById("composer-placeholder");
    if (placeholder) placeholder.textContent = finished || cancelled ? "Escolha um novo cenário para continuar..." : `Etapa ${Math.min(answers.length + 1, steps.length + 1)} de ${steps.length + 1} · Escolha uma opção`;
    if (focusChoice) {
      const first = suggestions.querySelector("button");
      if (first) first.focus({ preventScroll: true });
    }
  }

  function resetDemo(nextScenario = scenario, focusChoice = false) {
    if (!scenarios[nextScenario]) return;
    scenario = nextScenario;
    answers = [];
    finished = false;
    cancelled = false;
    if (footnote) footnote.textContent = scenario === "publish"
      ? "Simulação: publicação real requer autenticação e habilitação de vendedor."
      : "Simulação: filtros ilustrativos; nenhum dado do catálogo real é consultado.";
    scenarioButtons.forEach((button) => {
      const active = button.dataset.scenario === scenario;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    renderDemo(focusChoice);
  }

  if (chat && suggestions) {
    suggestions.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-choice]");
      if (!button) return;
      const choice = button.dataset.choice;
      if (choice === "Recomeçar") return resetDemo(scenario, true);
      if (choice === "Ver outro cenário") return resetDemo(scenario === "search" ? "publish" : "search", true);
      if (finished || cancelled) return;
      if (choice === "Cancelar") cancelled = true;
      else if (choice === "Voltar uma etapa") answers.pop();
      else if (answers.length === scenarios[scenario].length) {
        if (choice === (scenario === "publish" ? "Confirmar simulação" : "Consultar ofertas")) finished = true;
        else return;
      } else if (scenarios[scenario][answers.length].options.includes(choice)) answers.push(choice);
      else return;
      renderDemo(true);
    });
  }
  scenarioButtons.forEach((button) => button.addEventListener("click", () => resetDemo(button.dataset.scenario, true)));
  if (resetButton) resetButton.addEventListener("click", () => resetDemo(scenario, true));

  if (voiceButton && toast) {
    voiceButton.addEventListener("click", () => {
      toast.textContent = "A interação por voz faz parte do widget BALC. Nesta página, a conversa é uma simulação textual para apresentar o fluxo.";
      toast.classList.add("show");
      window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => toast.classList.remove("show"), 4200);
    });
  }

  const backToTop = document.getElementById("back-to-top");
if (backToTop) {
    backToTop.addEventListener("click", function (event) {
        event.preventDefault();

        window.scrollTo({
            top: 0,
            behavior: window.matchMedia(
                "(prefers-reduced-motion: reduce)"
            ).matches ? "instant" : "smooth"
        });
    });
}

  if (chat && suggestions) resetDemo("search");
})();
