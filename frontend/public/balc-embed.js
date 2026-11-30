/**
 * BALC Embed Script (Plug & Unplug em 1 linha)
 *
 * Como qualquer site acopla o BALC:
 * <script src="http://localhost:5174/balc-embed.js" data-site="demo_generico"></script>
 *
 * Para remover: basta apagar a linha acima. Zero alterações no backend ou banco do cliente.
 */
(function () {
  if (window.__BALC_EMBED_LOADED__) return;
  window.__BALC_EMBED_LOADED__ = true;

  const currentScript = document.currentScript;
  const siteId = (currentScript && currentScript.getAttribute("data-site")) || "demo_generico";
  const fallbackOrigin = currentScript ? new URL(currentScript.src).origin : "http://localhost:5174";
  const rawBaseUrl = (currentScript && currentScript.getAttribute("data-url")) || fallbackOrigin;
  let balcBaseUrl = fallbackOrigin;
  let expectedOrigin = fallbackOrigin;
  try {
    const parsedUrl = new URL(rawBaseUrl, window.location.href);
    if (parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:") {
      balcBaseUrl = parsedUrl.href;
      expectedOrigin = parsedUrl.origin;
    }
  } catch {
    balcBaseUrl = fallbackOrigin;
    expectedOrigin = fallbackOrigin;
  }

  // 1. Estilos responsivos do overlay e do modal flutuante
  if (!document.getElementById("balc-embed-styles")) {
    const style = document.createElement("style");
    style.id = "balc-embed-styles";
    style.textContent = `
      @keyframes balcModalEnter {
        from { opacity: 0; transform: translateY(12px) scale(0.98); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      #balc-floating-trigger {
        position: fixed;
        bottom: 24px;
        right: 24px;
        z-index: 2147483646;
        display: inline-flex;
        align-items: center;
        gap: 10px;
        background-color: #0b57d0;
        color: #ffffff;
        border: 3px solid #ffffff;
        border-radius: 999px;
        padding: 16px 24px;
        font-size: 20px;
        font-weight: 700;
        font-family: system-ui, -apple-system, sans-serif;
        cursor: pointer;
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
        transition: transform 0.15s ease, box-shadow 0.15s ease;
      }
      #balc-floating-trigger:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
      }
      #balc-overlay-container {
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        background-color: rgba(15, 23, 42, 0.58);
        backdrop-filter: blur(4px);
        -webkit-backdrop-filter: blur(4px);
        display: none;
        align-items: center;
        justify-content: center;
        padding: 24px;
        box-sizing: border-box;
        transition: background-color 0.2s ease;
      }
      #balc-overlay-container.balc-mode-dock {
        background-color: transparent;
        backdrop-filter: none;
        -webkit-backdrop-filter: none;
        justify-content: flex-end;
        align-items: center;
        padding: 12px;
        pointer-events: none;
      }
      #balc-modal-shell {
        width: min(780px, 100%);
        height: min(90vh, 900px);
        height: min(90dvh, 900px);
        max-height: calc(100dvh - 32px);
        border: 2px solid rgba(15, 23, 42, 0.22);
        border-radius: 22px;
        background-color: #ffffff;
        box-shadow: 0 24px 64px rgba(15, 23, 42, 0.4);
        animation: balcModalEnter 0.18s ease-out;
        pointer-events: auto;
        overflow: hidden;
        display: flex;
        flex-direction: column;
        transition: width 0.22s ease, height 0.22s ease, border-radius 0.22s ease, box-shadow 0.22s ease;
      }
      #balc-overlay-container.balc-mode-dock #balc-modal-shell {
        width: min(440px, 38vw);
        min-width: 360px;
        height: calc(100vh - 24px);
        height: calc(100dvh - 24px);
        max-height: calc(100dvh - 24px);
        border-radius: 20px;
        box-shadow: 0 18px 48px rgba(15, 23, 42, 0.28);
      }
      #balc-modal-shell.balc-dragging {
        transition: none !important;
        box-shadow: 0 26px 64px rgba(15, 23, 42, 0.38) !important;
      }
      #balc-drag-handle {
        display: none;
        align-items: center;
        justify-content: center;
        gap: 8px;
        height: 32px;
        padding: 0 12px;
        background: #f1f5f9;
        color: #475569;
        border-bottom: 1px solid rgba(15, 23, 42, 0.12);
        font-family: system-ui, -apple-system, sans-serif;
        font-size: 12px;
        font-weight: 700;
        letter-spacing: 0.02em;
        cursor: grab;
        user-select: none;
        -webkit-user-select: none;
        touch-action: none;
        flex-shrink: 0;
      }
      #balc-drag-handle:hover {
        background: #e2e8f0;
        color: #1e293b;
      }
      #balc-modal-shell.balc-dragging #balc-drag-handle {
        cursor: grabbing;
        background: #dbeafe;
        color: #1e3a8a;
      }
      #balc-drag-pill {
        width: 36px;
        height: 4px;
        border-radius: 999px;
        background: currentColor;
        opacity: 0.45;
      }
      #balc-overlay-container.balc-mode-dock #balc-drag-handle {
        display: flex;
      }
      #balc-modal-frame {
        width: 100%;
        height: 100%;
        flex: 1;
        min-height: 0;
        border: none;
        display: block;
        background-color: #ffffff;
      }
      #balc-modal-shell.balc-dragging #balc-modal-frame {
        pointer-events: none;
      }
      @media (max-width: 767px) {
        #balc-overlay-container.balc-mode-dock {
          background-color: rgba(15, 23, 42, 0.58);
          backdrop-filter: blur(4px);
          -webkit-backdrop-filter: blur(4px);
          justify-content: center;
          align-items: center;
          pointer-events: auto;
        }
        #balc-overlay-container.balc-mode-dock #balc-modal-shell {
          width: min(780px, 100%);
          min-width: 0;
          height: min(86dvh, 840px);
        }
        #balc-overlay-container.balc-mode-dock #balc-drag-handle {
          display: none;
        }
      }
      @media (max-width: 639px), (max-height: 540px) {
        #balc-overlay-container,
        #balc-overlay-container.balc-mode-dock {
          padding: 0;
        }
        #balc-modal-shell,
        #balc-overlay-container.balc-mode-dock #balc-modal-shell {
          width: 100%;
          min-width: 0;
          height: 100%;
          max-height: 100dvh;
          border: none;
          border-radius: 0;
          box-shadow: none;
        }
      }
    `;
    (document.head || document.body).appendChild(style);
  }

  // 2. Botão flutuante de alto contraste
  const triggerBtn = document.createElement("button");
  triggerBtn.id = "balc-floating-trigger";
  triggerBtn.type = "button";
  triggerBtn.setAttribute("aria-label", "Ativar BALC — Atendimento por Voz e Letras Grandes");
  triggerBtn.innerHTML =
    '<svg width="26" height="26" viewBox="0 0 100 100" aria-hidden="true">' +
    '<rect x="3" y="3" width="94" height="94" rx="27" fill="#0b192d" stroke="#5489c3" stroke-width="4"></rect>' +
    '<rect x="25" y="40" width="10" height="33" rx="5" fill="#78b5f4"></rect>' +
    '<rect x="45" y="23" width="10" height="55" rx="5" fill="#b5f47a"></rect>' +
    '<rect x="65" y="30" width="10" height="38" rx="5" fill="#78b5f4"></rect>' +
    "</svg>" +
    "<span>Ativar BALC (Modo Fácil)</span>";

  // 3. Modal / Painel Lateral sobreposto com iframe isolado (allow="microphone")
  const overlay = document.createElement("div");
  overlay.id = "balc-overlay-container";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "BALC — Balconista Virtual Acessível");

  const modalShell = document.createElement("div");
  modalShell.id = "balc-modal-shell";

  const dragHandle = document.createElement("div");
  dragHandle.id = "balc-drag-handle";
  dragHandle.title = "Arraste para mover o BALC (clique duplo para voltar à lateral direita)";
  dragHandle.setAttribute("aria-label", "Arraste para mover o painel do BALC");
  dragHandle.innerHTML = '<span id="balc-drag-pill" aria-hidden="true"></span><span>Arraste para mover</span>';

  const iframe = document.createElement("iframe");
  iframe.id = "balc-modal-frame";
  iframe.title = "BALC — Balconista Virtual Acessível";
  iframe.setAttribute("allow", "microphone; autoplay");

  modalShell.appendChild(dragHandle);
  modalShell.appendChild(iframe);
  overlay.appendChild(modalShell);

  let currentLayout = "modal";
  let dockPosition = null; // { left, top } quando o usuário move livremente no modo dock
  let dragState = null;
  let lastHostToken;
  let lastHostContext;

  function syncHostAuthToIframe(tokenValue) {
    if (tokenValue === undefined || !iframe.contentWindow) return;
    iframe.contentWindow.postMessage(
      { type: "BALC_HOST_AUTH", token: tokenValue || null },
      expectedOrigin
    );
  }

  function syncHostContextToIframe(contextValue) {
    if (contextValue === undefined || !iframe.contentWindow) return;
    iframe.contentWindow.postMessage(
      { type: "BALC_HOST_CONTEXT", context: contextValue || {} },
      expectedOrigin
    );
  }

  window.addEventListener("balc:host-auth", function (event) {
    const detail = event && event.detail;
    lastHostToken = detail && typeof detail.token === "string" ? detail.token : null;
    syncHostAuthToIframe(lastHostToken);
  });

  window.addEventListener("balc:host-context", function (event) {
    lastHostContext = event && event.detail ? event.detail : {};
    syncHostContextToIframe(lastHostContext);
  });

  function clearInlinePosition() {
    modalShell.style.position = "";
    modalShell.style.left = "";
    modalShell.style.top = "";
    modalShell.style.margin = "";
  }

  function applyClampedDockPosition(left, top) {
    const margin = 8;
    const rect = modalShell.getBoundingClientRect();
    const width = rect.width || 400;
    const height = rect.height || 600;
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    const clampedLeft = Math.min(Math.max(margin, left), maxLeft);
    const clampedTop = Math.min(Math.max(margin, top), maxTop);

    dockPosition = { left: clampedLeft, top: clampedTop };
    modalShell.style.position = "fixed";
    modalShell.style.left = `${clampedLeft}px`;
    modalShell.style.top = `${clampedTop}px`;
    modalShell.style.margin = "0";
  }

  function notifyLayout() {
    if (iframe.contentWindow) {
      iframe.contentWindow.postMessage(
        { type: "BALC_LAYOUT_STATE", mode: currentLayout },
        expectedOrigin
      );
    }
  }

  function setLayout(mode) {
    currentLayout = mode === "dock" ? "dock" : "modal";
    if (currentLayout === "dock") {
      overlay.classList.add("balc-mode-dock");
      overlay.setAttribute("aria-modal", "false");
      if (dockPosition && window.innerWidth >= 768) {
        requestAnimationFrame(() => {
          if (currentLayout === "dock" && dockPosition && window.innerWidth >= 768) {
            applyClampedDockPosition(dockPosition.left, dockPosition.top);
          }
        });
      }
    } else {
      overlay.classList.remove("balc-mode-dock");
      overlay.setAttribute("aria-modal", "true");
      clearInlinePosition();
    }
    notifyLayout();
  }

  // Arrastar livremente no modo painel lateral (com pointer capture + clamp na tela)
  dragHandle.addEventListener("pointerdown", function (event) {
    if (currentLayout !== "dock" || window.innerWidth < 768) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;

    const rect = modalShell.getBoundingClientRect();
    dragState = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
    };

    applyClampedDockPosition(rect.left, rect.top);
    modalShell.classList.add("balc-dragging");
    document.body.style.userSelect = "none";

    try {
      dragHandle.setPointerCapture(event.pointerId);
    } catch {
      /* fallback sem pointer capture */
    }
  });

  dragHandle.addEventListener("pointermove", function (event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    applyClampedDockPosition(
      event.clientX - dragState.offsetX,
      event.clientY - dragState.offsetY
    );
  });

  function endDrag(event) {
    if (!dragState || (event && event.pointerId !== dragState.pointerId)) return;
    const pid = dragState.pointerId;
    dragState = null;
    modalShell.classList.remove("balc-dragging");
    document.body.style.userSelect = "";
    try {
      if (dragHandle.hasPointerCapture(pid)) {
        dragHandle.releasePointerCapture(pid);
      }
    } catch {
      /* ignore */
    }
  }

  dragHandle.addEventListener("pointerup", endDrag);
  dragHandle.addEventListener("pointercancel", endDrag);

  // Clique duplo na barra de arrasto volta o painel para o canto direito padrão
  dragHandle.addEventListener("dblclick", function () {
    dockPosition = null;
    clearInlinePosition();
  });

  window.addEventListener("resize", function () {
    if (currentLayout !== "dock") return;
    if (window.innerWidth < 768) {
      clearInlinePosition();
    } else if (dockPosition) {
      applyClampedDockPosition(dockPosition.left, dockPosition.top);
    }
  });

  function navigateHost(rawUrl, shouldDock) {
    if (typeof rawUrl !== "string") return;
    const cleanUrl = rawUrl.trim();
    if (!cleanUrl.startsWith("/") || cleanUrl.startsWith("//")) return;

    const currentFull = window.location.pathname + window.location.search;
    if (currentFull !== cleanUrl) {
      try {
        window.history.pushState({}, "", cleanUrl);
        window.dispatchEvent(new PopStateEvent("popstate"));
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch {
        window.location.assign(cleanUrl);
        return;
      }
    }

    if (shouldDock !== false && window.innerWidth >= 768) {
      setLayout("dock");
    }
  }

  function openBalc() {
    if (!iframe.src) {
      iframe.src = `${balcBaseUrl.replace(/\/$/, "")}/?site=${encodeURIComponent(siteId)}&embedded=1`;
    }
    overlay.style.display = "flex";
    triggerBtn.style.display = "none";
    notifyLayout();
  }

  function closeBalc() {
    if (iframe.contentWindow) {
      iframe.contentWindow.postMessage({ type: "BALC_STOP_MEDIA" }, expectedOrigin);
    }
    overlay.style.display = "none";
    triggerBtn.style.display = "inline-flex";
    triggerBtn.focus();
  }

  iframe.addEventListener("load", notifyLayout);
  triggerBtn.addEventListener("click", openBalc);

  // Clicar fora do card no modo modal central fecha o BALC
  overlay.addEventListener("click", function (event) {
    if (event.target === overlay && currentLayout === "modal") {
      closeBalc();
    }
  });

  // Escuta comandos seguros enviados pelo iframe do BALC (validando origem e fonte)
  window.addEventListener("message", function (event) {
    if (event.origin !== expectedOrigin || event.source !== iframe.contentWindow) {
      return;
    }
    if (!event.data || typeof event.data !== "object") return;

    if (event.data.type === "BALC_CLOSE") {
      closeBalc();
    } else if (event.data.type === "BALC_READY") {
      notifyLayout();
      if (lastHostToken !== undefined) {
        syncHostAuthToIframe(lastHostToken);
      }
      if (lastHostContext !== undefined) {
        syncHostContextToIframe(lastHostContext);
      }
      window.dispatchEvent(new CustomEvent("balc:request-auth"));
      window.dispatchEvent(new CustomEvent("balc:request-context"));
    } else if (event.data.type === "BALC_NAVIGATE") {
      navigateHost(event.data.url, event.data.dock);
    } else if (event.data.type === "BALC_SET_LAYOUT") {
      setLayout(event.data.mode);
    } else if (event.data.type === "BALC_AUTH_SYNC" && event.data.payload) {
      lastHostToken =
        typeof event.data.payload.token === "string" ? event.data.payload.token : null;
      window.dispatchEvent(
        new CustomEvent("balc:auth-sync", { detail: event.data.payload })
      );
    } else if (event.data.type === "BALC_LOGOUT") {
      lastHostToken = null;
      window.dispatchEvent(new CustomEvent("balc:auth-logout"));
    } else if (event.data.type === "BALC_SELLER_ENABLED") {
      window.dispatchEvent(new CustomEvent("balc:seller-enabled"));
    }
  });

  window.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && overlay.style.display === "flex") {
      closeBalc();
    }
  });

  document.body.appendChild(triggerBtn);
  document.body.appendChild(overlay);
})();
