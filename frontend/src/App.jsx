import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CatalogViewer } from './components/CatalogViewer';
import {
  BalcLogoIcon,
  CheckIcon,
  CloseIcon,
  MaximizeIcon,
  MicIcon,
  MoonIcon,
  PhoneIcon,
  PhoneOffIcon,
  SendIcon,
  SidebarIcon,
  StopIcon,
  SunIcon,
  VolumeIcon,
  VolumeOffIcon,
} from './components/Icons';
import { VaultInput } from './components/VaultInput';
import { FileUploadInput } from './components/FileUploadInput';
import { useVoice } from './hooks/useVoice';

const BALC_API_URL = import.meta.env.VITE_BALC_API_URL || 'http://localhost:8001';

function createMsgId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export default function App() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const siteId = params.get('site') || 'balc_livre';
  const isEmbedded = params.get('embedded') === '1';

  const [theme, setTheme] = useState('light');
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [isCallActive, setIsCallActive] = useState(false);
  const [voice, setVoice] = useState('pt-BR-FranciscaNeural');
  const [siteConfig, setSiteConfig] = useState(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [error, setError] = useState('');

  // Estado da conversa em formato de chat
  const [mensagens, setMensagens] = useState([]);
  const [modoEntrada, setModoEntrada] = useState('normal'); // 'normal' | 'senha_cofre' | 'confirmacao' | 'arquivo'
  const [opcoes, setOpcoes] = useState([]);
  const [acaoAtual, setAcaoAtual] = useState(null);
  const [acaoPendente, setAcaoPendente] = useState(null);
  const [dadosColetados, setDadosColetados] = useState({});
  const [identificadorLogin, setIdentificadorLogin] = useState('');
  const [arquivoCampo, setArquivoCampo] = useState(null);
  const [historico, setHistorico] = useState([]);

  // Autenticação isolada (token retornado diretamente do site cliente no Modo Cofre ou sincronizado pelo host)
  const tokenStorageKey = `balc_token_${siteId}`;
  const [tokenUsuario, setTokenUsuario] = useState(() => {
    try {
      return sessionStorage.getItem(tokenStorageKey) || null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    try {
      if (tokenUsuario) {
        sessionStorage.setItem(tokenStorageKey, tokenUsuario);
      } else {
        sessionStorage.removeItem(tokenStorageKey);
      }
    } catch {
      /* ignore */
    }
  }, [tokenStorageKey, tokenUsuario]);

  // Catálogo 1 item por tela
  const [itensCatalogo, setItensCatalogo] = useState([]);
  const [mostrarCatalogo, setMostrarCatalogo] = useState(false);

  // Entrada de texto
  const [textoInput, setTextoInput] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [embedLayout, setEmbedLayout] = useState('modal'); // 'modal' | 'dock'
  const [hostContext, setHostContext] = useState({});

  const chatEndRef = useRef(null);

  const postToHost = useCallback(
    (payload) => {
      if (!isEmbedded || !window.parent || window.parent === window) return;
      let targetOrigin = '*';
      if (document.referrer) {
        try {
          targetOrigin = new URL(document.referrer).origin;
        } catch {
          targetOrigin = '*';
        }
      }
      window.parent.postMessage(payload, targetOrigin);
    },
    [isEmbedded]
  );

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);

    const hexColorPattern = /^#[0-9a-fA-F]{3,8}$/;
    const accent = siteConfig?.theme?.accent_color;
    const confirm = siteConfig?.theme?.confirm_color;

    if (theme === 'light') {
      if (accent && hexColorPattern.test(accent)) {
        root.style.setProperty('--primary', accent);
        root.style.setProperty('--mic-idle', accent);
      } else {
        root.style.removeProperty('--primary');
        root.style.removeProperty('--mic-idle');
      }
      if (confirm && hexColorPattern.test(confirm)) {
        root.style.setProperty('--confirm', confirm);
      } else {
        root.style.removeProperty('--confirm');
      }
    } else {
      root.style.removeProperty('--primary');
      root.style.removeProperty('--mic-idle');
      root.style.removeProperty('--confirm');
    }
  }, [theme, siteConfig]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [mensagens, enviando]);

  const sendMessage = useCallback(
    async (texto, overrideState = {}) => {
      const clean = (texto || '').trim();
      if (!clean || enviando) return;

      const typedBeforeSend = textoInput;
      setEnviando(true);
      setError('');
      setTextoInput('');

      const userMsg = { id: createMsgId('user'), role: 'user', text: clean };
      setMensagens((prev) => [...prev, userMsg]);

      const previousHistory = historico.slice(-8);

      try {
        const resp = await fetch(`${BALC_API_URL}/balc/conversar`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            site_id: siteId,
            texto_usuario: clean,
            acao_atual: overrideState.acaoAtual !== undefined ? overrideState.acaoAtual : acaoAtual,
            acao_pendente:
              overrideState.acaoPendente !== undefined ? overrideState.acaoPendente : acaoPendente,
            dados_coletados:
              overrideState.dadosColetados !== undefined ? overrideState.dadosColetados : dadosColetados,
            historico: previousHistory,
            usuario_autenticado:
              overrideState.usuarioAutenticado !== undefined
                ? overrideState.usuarioAutenticado
                : Boolean(tokenUsuario),
            token_usuario:
              overrideState.tokenUsuario !== undefined ? overrideState.tokenUsuario : tokenUsuario,
            modo_entrada_anterior:
              overrideState.modoEntradaAnterior !== undefined
                ? overrideState.modoEntradaAnterior
                : modoEntrada,
            contexto_site: hostContext,
          }),
        });

        if (!resp.ok) {
          const detail = await resp.text();
          throw new Error(detail || 'Falha ao conversar com o servidor do BALC.');
        }

        const data = await resp.json();
        const assistantMsg = {
          id: createMsgId('assistant'),
          role: 'assistant',
          text: data.mensagem_balconista,
        };

        setMensagens((prev) => [...prev, assistantMsg]);
        setModoEntrada(data.modo_entrada || 'normal');
        setOpcoes(data.opcoes_botoes || []);
        setAcaoAtual(data.acao_atual || null);
        setAcaoPendente(data.acao_pendente || null);
        setDadosColetados(data.dados_coletados || {});
        setArquivoCampo(data.arquivo_campo || null);
        if (data.identificador_login) {
          setIdentificadorLogin(data.identificador_login);
        }

        setHistorico(
          [
            ...previousHistory,
            { role: 'user', text: clean },
            { role: 'assistant', text: data.mensagem_balconista },
          ].slice(-8)
        );

        if (
          data.itens_catalogo &&
          data.itens_catalogo.length > 0 &&
          data.modo_entrada !== 'arquivo' &&
          data.modo_entrada !== 'senha_cofre'
        ) {
          setItensCatalogo(data.itens_catalogo);
          setMostrarCatalogo(true);
        } else {
          setMostrarCatalogo(false);
        }

        if (data.acao_concluida && (data.acao_atual === 'sair_conta' || acaoAtual === 'sair_conta')) {
          setTokenUsuario(null);
          setAcaoAtual(null);
          postToHost({ type: 'BALC_LOGOUT' });
        }

        if (data.acao_concluida && acaoAtual === 'habilitar_vendedor') {
          postToHost({ type: 'BALC_SELLER_ENABLED' });
        }

        if (data.navegar_para && typeof data.navegar_para === 'string') {
          postToHost({
            type: 'BALC_NAVIGATE',
            url: data.navegar_para,
            dock: true,
          });
        }
      } catch (err) {
        setMensagens((prev) => prev.filter((m) => m.id !== userMsg.id));
        if (typedBeforeSend.trim() === clean) {
          setTextoInput(typedBeforeSend);
        }
        setError(`Não consegui falar com o BALC agora. Verifique se o backend está ligado. (${err.message})`);
      } finally {
        setEnviando(false);
      }
    },
    [acaoAtual, acaoPendente, dadosColetados, enviando, historico, hostContext, modoEntrada, postToHost, siteId, textoInput, tokenUsuario]
  );

  const {
    isSupported,
    isListening,
    isTranscribing,
    isSpeaking,
    speakingId,
    voiceError,
    clearVoiceError,
    speak,
    stopSpeaking,
    toggleListening,
    startListening,
    stopListening,
  } = useVoice({
      voice,
      onTranscript: (transcript) => {
        sendMessage(transcript);
      },
    });

  // Carrega o manifesto do site cliente no início
  useEffect(() => {
    let active = true;
    async function loadConfig() {
      setLoadingConfig(true);
      setError('');
      try {
        const resp = await fetch(`${BALC_API_URL}/balc/config/${encodeURIComponent(siteId)}`);
        if (!resp.ok) {
          throw new Error(`Manifesto '${siteId}' não encontrado.`);
        }
        const cfg = await resp.json();
        if (!active) return;
        setSiteConfig(cfg);
        setMensagens([{ id: 'greeting', role: 'assistant', text: cfg.greeting }]);
        setOpcoes(cfg.initial_options || []);
      } catch (err) {
        if (!active) return;
        setError(
          `Não foi possível carregar o BALC para "${siteId}". Inicie o backend na porta 8001. (${err.message})`
        );
      } finally {
        if (active) setLoadingConfig(false);
      }
    }
    loadConfig();
    return () => {
      active = false;
    };
  }, [siteId]);

  // Lê em voz alta automaticamente apenas quando uma nova fala do Balconista chega
  const lastMessage = mensagens[mensagens.length - 1];
  const lastAutoSpokenIdRef = useRef(null);
  useEffect(() => {
    if (
      (autoSpeak || isCallActive) &&
      lastMessage &&
      lastMessage.role === 'assistant' &&
      !loadingConfig &&
      lastAutoSpokenIdRef.current !== lastMessage.id
    ) {
      lastAutoSpokenIdRef.current = lastMessage.id;
      speak(lastMessage.text, lastMessage.id);
    }
  }, [autoSpeak, isCallActive, lastMessage, loadingConfig, speak]);

  // Garante privacidade: desliga o microfone imediatamente ao entrar no Modo Cofre
  useEffect(() => {
    if (modoEntrada === 'senha_cofre' && isListening) {
      stopListening();
    }
  }, [modoEntrada, isListening, stopListening]);

  // Evita que o modo ligação fique preso como "ativo" após erro de permissão/microfone
  useEffect(() => {
    if (voiceError && isCallActive) {
      setIsCallActive(false);
      stopListening();
    }
  }, [voiceError, isCallActive, stopListening]);

  // No modo ligação ao vivo, reabre o microfone automaticamente quando o BALC termina de falar
  useEffect(() => {
    if (
      !isCallActive ||
      isListening ||
      isTranscribing ||
      isSpeaking ||
      enviando ||
      loadingConfig ||
      modoEntrada === 'senha_cofre' ||
      voiceError
    ) {
      return;
    }

    const timer = setTimeout(() => {
      startListening();
    }, 350);

    return () => clearTimeout(timer);
  }, [isCallActive, isListening, isTranscribing, isSpeaking, enviando, loadingConfig, modoEntrada, voiceError, startListening]);

  const speakFromIndex = useCallback(
    (startIndex) => {
      const nextIndex = mensagens.findIndex(
        (m, idx) => idx >= startIndex && m.role === 'assistant'
      );
      if (nextIndex === -1) return;

      const target = mensagens[nextIndex];
      speak(target.text, target.id, () => {
        speakFromIndex(nextIndex + 1);
      });
    },
    [mensagens, speak]
  );

  function handleToggleAutoSpeak() {
    setAutoSpeak((prev) => {
      if (prev) stopSpeaking();
      return !prev;
    });
  }

  function handleToggleCallMode() {
    if (isCallActive) {
      setIsCallActive(false);
      stopListening();
      stopSpeaking();
      return;
    }
    clearVoiceError();
    setIsCallActive(true);
    setAutoSpeak(true);

    const willAutoSpeakLast =
      lastMessage &&
      lastMessage.role === 'assistant' &&
      !loadingConfig &&
      lastAutoSpokenIdRef.current !== lastMessage.id;

    if (!willAutoSpeakLast && !isSpeaking && !enviando && modoEntrada !== 'senha_cofre') {
      startListening();
    }
  }

  function handleVaultSuccess(token, authData) {
    const wasRegister = acaoAtual === 'cadastrar_conta';
    const pendingAction = acaoPendente;
    setTokenUsuario(token);
    setModoEntrada('normal');
    setAcaoPendente(null);
    if (wasRegister) {
      setAcaoAtual(null);
      setDadosColetados({});
    }

    if (authData && typeof authData === 'object') {
      postToHost({
        type: 'BALC_AUTH_SYNC',
        payload: { ...authData, token },
      });
    }

    sendMessage(
      wasRegister ? 'Criei minha conta e entrei com sucesso.' : 'Entrei na minha conta com sucesso.',
      {
        acaoAtual: pendingAction || null,
        acaoPendente: null,
        dadosColetados: wasRegister ? {} : undefined,
        usuarioAutenticado: true,
        tokenUsuario: token,
        modoEntradaAnterior: 'normal',
      }
    );
  }

  function handleFileSuccess(fieldName, valueToSave, displayFileName) {
    const nextDados = { ...(dadosColetados || {}), [fieldName]: valueToSave };
    setDadosColetados(nextDados);
    setArquivoCampo(null);
    setModoEntrada('normal');

    sendMessage(`Anexei o arquivo: ${displayFileName}`, {
      dadosColetados: nextDados,
      modoEntradaAnterior: 'arquivo',
    });
  }

  function handleFileSkip() {
    setArquivoCampo(null);
    setModoEntrada('normal');
    sendMessage('Pular este anexo opcional.', {
      modoEntradaAnterior: 'arquivo',
    });
  }

  function handleVaultCancel() {
    const cancelText = 'Tudo bem! Cancelei o acesso à conta. Como posso te ajudar agora?';
    setModoEntrada('normal');
    setAcaoAtual(null);
    setAcaoPendente(null);
    setIdentificadorLogin('');
    setMensagens((prev) => [
      ...prev,
      {
        id: createMsgId('assistant'),
        role: 'assistant',
        text: cancelText,
      },
    ]);
    setHistorico((prev) => [...prev, { role: 'assistant', text: cancelText }].slice(-8));
    setOpcoes(siteConfig?.initial_options || []);
  }

  const handleCloseEmbedded = useCallback(() => {
    setIsCallActive(false);
    stopListening();
    stopSpeaking();
    postToHost({ type: 'BALC_CLOSE' });
  }, [postToHost, stopListening, stopSpeaking]);

  const handleToggleLayout = useCallback(() => {
    const nextMode = embedLayout === 'dock' ? 'modal' : 'dock';
    setEmbedLayout(nextMode);
    postToHost({ type: 'BALC_SET_LAYOUT', mode: nextMode });
  }, [embedLayout, postToHost]);

  const handleOpenCatalogItemInSite = useCallback(
    (item) => {
      const template = siteConfig?.item_detail_route;
      if (!template || item?.id === undefined || item?.id === null) return;
      const route = template.replace('{id}', encodeURIComponent(String(item.id)));
      postToHost({ type: 'BALC_NAVIGATE', url: route, dock: true });
    },
    [postToHost, siteConfig?.item_detail_route]
  );

  useEffect(() => {
    if (!isEmbedded) return;

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        handleCloseEmbedded();
      }
    };

    const handleParentMessage = (event) => {
      if (event.source !== window.parent) return;
      if (!event.data || typeof event.data !== 'object') return;
      if (event.data.type === 'BALC_STOP_MEDIA') {
        setIsCallActive(false);
        stopListening();
        stopSpeaking();
      } else if (event.data.type === 'BALC_LAYOUT_STATE') {
        setEmbedLayout(event.data.mode === 'dock' ? 'dock' : 'modal');
      } else if (event.data.type === 'BALC_HOST_AUTH') {
        const nextToken = typeof event.data.token === 'string' && event.data.token ? event.data.token : null;
        setTokenUsuario(nextToken);
      } else if (event.data.type === 'BALC_HOST_CONTEXT') {
        const nextCtx = event.data.context && typeof event.data.context === 'object' ? event.data.context : {};
        setHostContext(nextCtx);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('message', handleParentMessage);
    postToHost({ type: 'BALC_READY' });
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('message', handleParentMessage);
    };
  }, [handleCloseEmbedded, isEmbedded, postToHost, stopListening, stopSpeaking]);

  function handleTextSubmit(e) {
    e.preventDefault();
    sendMessage(textoInput);
  }

  const collectedEntries = Object.entries(dadosColetados || {}).filter(
    ([, value]) => value !== null && value !== undefined && value !== ''
  );

  return (
    <div className="balc-shell" data-embedded={isEmbedded ? 'true' : undefined}>
      <header className="balc-header">
        <div className="balc-brand">
          <strong className="balc-brand-title">
            <BalcLogoIcon size={24} />
            <span>BALC</span>
          </strong>
          <span>{siteConfig ? siteConfig.site_name : 'Carregando ambiente...'}</span>
        </div>

        <div className="balc-header-actions">
          {tokenUsuario && (
            <span className="balc-auth-pill">
              <CheckIcon size={16} />
              <span>Conta Conectada</span>
            </span>
          )}

          <select
            className="balc-voice-select"
            value={voice}
            onChange={(e) => setVoice(e.target.value)}
            aria-label="Selecionar voz"
            title="Selecionar voz"
          >
            <option value="pt-BR-FranciscaNeural">Francisca</option>
            <option value="pt-BR-AntonioNeural">Antonio</option>
            <option value="pt-BR-ThalitaMultilingualNeural">Thalita</option>
          </select>

          <button
            type="button"
            className={`balc-icon-btn ${isCallActive ? 'active' : ''}`}
            onClick={handleToggleCallMode}
            disabled={!isSupported}
            aria-label={isCallActive ? 'Encerrar ligação ao vivo' : 'Iniciar ligação ao vivo'}
            title={isCallActive ? 'Encerrar ligação ao vivo' : 'Modo ligação ao vivo'}
          >
            {isCallActive ? <PhoneOffIcon size={20} /> : <PhoneIcon size={20} />}
          </button>

          <button
            type="button"
            className={`balc-icon-btn ${autoSpeak ? 'active' : ''}`}
            onClick={handleToggleAutoSpeak}
            aria-label={autoSpeak ? 'Desativar leitura automática' : 'Ativar leitura automática'}
            title={autoSpeak ? 'Leitura automática ativada' : 'Leitura automática desativada'}
          >
            {autoSpeak ? <VolumeIcon size={20} /> : <VolumeOffIcon size={20} />}
          </button>

          <button
            type="button"
            className="balc-icon-btn"
            onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
            aria-label={theme === 'light' ? 'Ativar modo escuro' : 'Ativar modo claro'}
            title={theme === 'light' ? 'Modo escuro' : 'Modo claro'}
          >
            {theme === 'light' ? <MoonIcon size={20} /> : <SunIcon size={20} />}
          </button>

          {isEmbedded && (
            <>
              <button
                type="button"
                className={`balc-icon-btn ${embedLayout === 'dock' ? 'active' : ''}`}
                onClick={handleToggleLayout}
                aria-label={
                  embedLayout === 'dock'
                    ? 'Expandir BALC no centro da tela'
                    : 'Fixar BALC na lateral para ver o site'
                }
                title={
                  embedLayout === 'dock'
                    ? 'Expandir modal no centro'
                    : 'Encaixar na lateral (ver site junto)'
                }
              >
                {embedLayout === 'dock' ? <MaximizeIcon size={20} /> : <SidebarIcon size={20} />}
              </button>

              <button
                type="button"
                className="balc-icon-btn"
                onClick={handleCloseEmbedded}
                aria-label="Voltar ao site normal"
                title="Voltar ao site normal"
              >
                <CloseIcon size={20} />
              </button>
            </>
          )}
        </div>
      </header>

      {error && (
        <p className="balc-error" role="alert">
          {error}
        </p>
      )}

      {mostrarCatalogo ? (
        <CatalogViewer
          items={itensCatalogo}
          apiBaseUrl={siteConfig?.api_base_url || ''}
          onBackToChat={() => setMostrarCatalogo(false)}
          onOpenInSite={
            isEmbedded && siteConfig?.item_detail_route ? handleOpenCatalogItemInSite : undefined
          }
          onSelectItem={(item) => {
            if (isEmbedded && siteConfig?.item_detail_route) {
              handleOpenCatalogItemInSite(item);
            }
            setMostrarCatalogo(false);
            sendMessage(`Quero saber mais sobre ${item.titulo || item.nome || 'este item'}`);
          }}
        />
      ) : (
        <>
          <main className="balc-chat-feed" aria-live="polite">
            {loadingConfig ? (
              <div className="balc-chat-row assistant">
                <div className="balc-bubble assistant">
                  <p className="balc-bubble-text">
                    Acordando o servidor do BALC... na primeira visita pode levar até 40 segundos.
                  </p>
                </div>
              </div>
            ) : (
              mensagens.map((msg, idx) => {
                const isThisSpeaking = isSpeaking && speakingId === msg.id;
                return (
                  <div key={msg.id} className={`balc-chat-row ${msg.role}`}>
                    <div className={`balc-bubble ${msg.role}`}>
                      <span className="balc-bubble-author">
                        {msg.role === 'assistant' ? 'BALC' : 'Você'}
                      </span>
                      <p className="balc-bubble-text">{msg.text}</p>

                      {msg.role === 'assistant' && (
                        <div className="balc-bubble-actions">
                          <button
                            type="button"
                            className="balc-audio-btn"
                            onClick={() => {
                              if (isThisSpeaking) {
                                stopSpeaking();
                              } else {
                                if (lastMessage && lastMessage.role === 'assistant') {
                                  lastAutoSpokenIdRef.current = lastMessage.id;
                                }
                                setAutoSpeak(true);
                                speakFromIndex(idx);
                              }
                            }}
                            aria-label={isThisSpeaking ? 'Parar leitura' : 'Ouvir mensagem'}
                            title={isThisSpeaking ? 'Parar leitura' : 'Ouvir mensagem'}
                          >
                            {isThisSpeaking ? <StopIcon size={16} /> : <VolumeIcon size={16} />}
                            <span>{isThisSpeaking ? 'Parar' : 'Ouvir'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {enviando && (
              <div className="balc-chat-row assistant">
                <div className="balc-bubble assistant balc-bubble-typing">
                  <span className="balc-bubble-author">BALC</span>
                  <p className="balc-bubble-text">Pensando na melhor resposta...</p>
                </div>
              </div>
            )}

            {collectedEntries.length > 0 && (
              <div className="balc-summary-box">
                <p className="balc-summary-title">Resumo até agora:</p>
                <div className="balc-summary-grid">
                  {collectedEntries.map(([key, value]) => (
                    <div key={key} className="balc-summary-item">
                      <strong>{key}:</strong> {String(value)}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div ref={chatEndRef} />
          </main>

          {modoEntrada === 'senha_cofre' && siteConfig?.auth?.enabled ? (
            <VaultInput
              siteConfig={siteConfig}
              identifier={identificadorLogin}
              isRegister={acaoAtual === 'cadastrar_conta'}
              registerPayload={dadosColetados}
              onSuccess={handleVaultSuccess}
              onCancel={handleVaultCancel}
            />
          ) : modoEntrada === 'arquivo' && arquivoCampo ? (
            <FileUploadInput
              siteConfig={siteConfig}
              arquivoCampo={arquivoCampo}
              tokenUsuario={tokenUsuario}
              onSuccess={handleFileSuccess}
              onSkip={handleFileSkip}
              onCancel={() => {
                setArquivoCampo(null);
                setModoEntrada('normal');
                sendMessage('Cancelar envio');
              }}
            />
          ) : (
            <>
              {opcoes.length > 0 && (
                <section className="balc-options" aria-label="Opções de escolha rápida">
                  {opcoes.map((opcao, idx) => {
                    const isConfirm =
                      modoEntrada === 'confirmacao' && opcao.toLowerCase().includes('confirmar');
                    return (
                      <button
                        key={`${opcao}-${idx}`}
                        type="button"
                        className={`balc-btn ${isConfirm ? 'balc-btn-confirm' : 'balc-btn-option'}`}
                        disabled={enviando}
                        onClick={() => sendMessage(opcao)}
                      >
                        {isConfirm ? (
                          <CheckIcon size={22} />
                        ) : (
                          <span className="balc-option-num">{idx + 1}</span>
                        )}
                        <span>{opcao}</span>
                      </button>
                    );
                  })}
                </section>
              )}

              <footer className="balc-input-dock">
                {voiceError && (
                  <p className="balc-error" role="alert">
                    {voiceError}
                  </p>
                )}

                <button
                  type="button"
                  className={`balc-btn balc-mic-btn ${isListening || isCallActive ? 'listening' : ''}`}
                  onClick={() => {
                    if (isCallActive && isSpeaking) {
                      stopSpeaking();
                      startListening();
                      return;
                    }
                    toggleListening();
                  }}
                  disabled={enviando || isTranscribing || !isSupported}
                >
                  {isListening ? <StopIcon size={24} /> : <MicIcon size={24} />}
                  <span>
                    {isTranscribing
                      ? 'Transcrevendo sua fala...'
                      : isCallActive
                        ? isSpeaking
                          ? 'BALC falando... Toque para interromper'
                          : enviando
                            ? 'BALC pensando...'
                            : isListening
                              ? 'Ligação ativa — ouvindo você...'
                              : 'Ligação ativa — toque para falar'
                        : isListening
                          ? 'Ouvindo você... Toque para parar'
                          : 'Toque aqui para Falar'}
                  </span>
                </button>

                <form className="balc-text-form" onSubmit={handleTextSubmit}>
                  <input
                    type="text"
                    className="balc-input"
                    value={textoInput}
                    onChange={(e) => setTextoInput(e.target.value)}
                    placeholder="Ou escreva aqui com calma..."
                    readOnly={enviando}
                    aria-label="Escreva sua resposta"
                  />
                  <button
                    type="submit"
                    className="balc-btn balc-btn-primary balc-send-btn"
                    disabled={enviando || !textoInput.trim()}
                  >
                    <SendIcon size={20} />
                    <span>Enviar</span>
                  </button>
                </form>
              </footer>
            </>
          )}
        </>
      )}
    </div>
  );
}
