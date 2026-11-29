import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Limpa emojis, markdown e símbolos que fazem o sintetizador soletrar ou pausar errado.
 */
function sanitizeTextForSpeech(text) {
  return String(text || '')
    .replace(/[*_`#~>|]/g, ' ')
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Escolhe a voz pt-BR mais natural disponível no navegador, evitando vozes robóticas (ex: eSpeak).
 */
function selectBestPtBrVoice(voices) {
  if (!voices || voices.length === 0) return null;

  const ptBrVoices = voices.filter((v) => v.lang && v.lang.toLowerCase().replace('_', '-').startsWith('pt-br'));
  const ptVoices = ptBrVoices.length > 0 ? ptBrVoices : voices.filter((v) => v.lang && v.lang.toLowerCase().startsWith('pt'));

  if (ptVoices.length === 0) return null;

  const preferredKeywords = ['natural', 'neural', 'google', 'francisca', 'antonio', 'thalita', 'luciana', 'maria', 'online'];
  for (const kw of preferredKeywords) {
    const match = ptVoices.find((v) => v.name.toLowerCase().includes(kw));
    if (match) return match;
  }

  return ptVoices.find((v) => !v.localService) || ptVoices[0];
}

const BALC_API_URL = import.meta.env.VITE_BALC_API_URL || 'http://localhost:8001';

/**
 * Hook de Voz:
 * - TTS neural via backend (/balc/tts com edge-tts) e fallback para Web Speech API
 * - Botão "Toque para Falar" (Toggle / Push-to-Talk)
 * - Trava anti-eco: cancela fala antes de ouvir e bloqueia microfone durante TTS
 */
export function useVoice({ onTranscript, voice = 'pt-BR-FranciscaNeural' }) {
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speakingId, setSpeakingId] = useState(null);
  const [voiceError, setVoiceError] = useState('');

  const recognitionRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioChunksRef = useRef([]);
  const activeModeRef = useRef(null); // 'speech' | 'recorder' | null
  const userStoppedRef = useRef(false);
  const audioContextRef = useRef(null);
  const vadIntervalRef = useRef(null);
  const vadSilenceTimeoutRef = useRef(false);
  const hasSpokenRef = useRef(true);
  const gotSpeechResultRef = useRef(false);
  const bestVoiceRef = useRef(null);
  const audioRef = useRef(null);
  const onTranscriptRef = useRef(onTranscript);
  const speakSessionRef = useRef(0);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  const SpeechRecognition =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;

  const hasMediaRecorder =
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  const isSupported = Boolean(SpeechRecognition || hasMediaRecorder);

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

    const loadVoices = () => {
      const voices = window.speechSynthesis.getVoices();
      bestVoiceRef.current = selectBestPtBrVoice(voices);
    };

    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;

    return () => {
      window.speechSynthesis.onvoiceschanged = null;
    };
  }, []);

  const clearVoiceError = useCallback(() => {
    setVoiceError('');
  }, []);

  const stopSpeaking = useCallback(() => {
    speakSessionRef.current += 1;

    if (audioRef.current) {
      const audio = audioRef.current;
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      try {
        audio.load();
      } catch {
        // ignora erro ao resetar elemento de áudio
      }
      audioRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
    setSpeakingId(null);
  }, []);

  const speakWithBrowserFallback = useCallback((cleanText, messageId, onEnded, sessionId) => {
    if (sessionId !== speakSessionRef.current) return;

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setIsSpeaking(false);
      setSpeakingId(null);
      if (onEnded) onEnded();
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.lang = 'pt-BR';
    utterance.rate = 1.05;
    utterance.pitch = 1.0;

    const selectedVoice =
      bestVoiceRef.current || selectBestPtBrVoice(window.speechSynthesis.getVoices());
    if (selectedVoice) {
      utterance.voice = selectedVoice;
    }

    utterance.onstart = () => {
      if (sessionId !== speakSessionRef.current) return;
      setIsSpeaking(true);
      setSpeakingId(messageId);
    };
    utterance.onend = () => {
      if (sessionId !== speakSessionRef.current) return;
      setIsSpeaking(false);
      setSpeakingId(null);
      if (onEnded) onEnded();
    };
    utterance.onerror = () => {
      if (sessionId !== speakSessionRef.current) return;
      setIsSpeaking(false);
      setSpeakingId(null);
      if (onEnded) onEnded();
    };

    window.speechSynthesis.speak(utterance);
  }, []);

  const speak = useCallback(
    async (text, messageId = null, onEnded = null) => {
      if (typeof window === 'undefined' || !text) return;

      const cleanText = sanitizeTextForSpeech(text);
      if (!cleanText) {
        if (onEnded) onEnded();
        return;
      }

      // Trava anti-eco: para o microfone se estiver ouvindo antes de falar
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignora erro ao abortar
        }
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        userStoppedRef.current = true;
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignora
        }
      }
      activeModeRef.current = null;
      setIsListening(false);

      stopSpeaking();
      const sessionId = speakSessionRef.current;
      let fallbackTriggered = false;

      const triggerFallback = () => {
        if (fallbackTriggered || sessionId !== speakSessionRef.current) return;
        fallbackTriggered = true;
        if (audioRef.current) {
          audioRef.current.onended = null;
          audioRef.current.onerror = null;
          audioRef.current.pause();
          audioRef.current.removeAttribute('src');
          audioRef.current = null;
        }
        speakWithBrowserFallback(cleanText, messageId, onEnded, sessionId);
      };

      try {
        setIsSpeaking(true);
        setSpeakingId(messageId);

        const ttsText = cleanText.slice(0, 600);
        const params = new URLSearchParams({ text: ttsText, voice });
        const streamUrl = `${BALC_API_URL}/balc/tts?${params.toString()}`;
        const audio = new Audio(streamUrl);
        audioRef.current = audio;

        audio.onended = () => {
          if (sessionId !== speakSessionRef.current) return;
          stopSpeaking();
          if (onEnded) onEnded();
        };
        audio.onerror = () => {
          triggerFallback();
        };

        await audio.play();
      } catch (err) {
        if (sessionId !== speakSessionRef.current) return;
        if (err.name === 'AbortError') return;
        if (err.name === 'NotAllowedError') {
          stopSpeaking();
          return;
        }
        triggerFallback();
      }
    },
    [speakWithBrowserFallback, stopSpeaking, voice]
  );

  const cleanupMediaStream = useCallback(() => {
    if (vadIntervalRef.current) {
      clearInterval(vadIntervalRef.current);
      vadIntervalRef.current = null;
    }
    if (audioContextRef.current) {
      try {
        void audioContextRef.current.close();
      } catch {
        // ignora
      }
      audioContextRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignora
        }
      });
      mediaStreamRef.current = null;
    }
  }, []);

  const stopListening = useCallback(() => {
    userStoppedRef.current = true;
    activeModeRef.current = null;

    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignora
      }
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        cleanupMediaStream();
      }
    } else {
      cleanupMediaStream();
    }
    setIsListening(false);
  }, [cleanupMediaStream]);

  const startMediaRecorderFallback = useCallback(async () => {
    activeModeRef.current = 'recorder';
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (constraintErr) {
        if (constraintErr?.name === 'OverconstrainedError') {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } else {
          throw constraintErr;
        }
      }

      if (userStoppedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        activeModeRef.current = null;
        setIsListening(false);
        return;
      }

      mediaStreamRef.current = stream;
      audioChunksRef.current = [];

      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
      const chosenType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';
      const recorder = chosenType ? new MediaRecorder(stream, { mimeType: chosenType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      // Configura detecção automática de silêncio (VAD) para parar quando o usuário terminar de falar
      const AudioCtx = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
      if (AudioCtx) {
        try {
          const ctx = new AudioCtx();
          if (ctx.state === 'suspended') {
            await ctx.resume();
          }
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          source.connect(analyser);
          audioContextRef.current = ctx;

          const dataArray = new Float32Array(analyser.fftSize);
          const startedAt = Date.now();
          let lastSpeechAt = startedAt;
          let speechFrames = 0;
          let peakRms = 0;
          vadSilenceTimeoutRef.current = false;
          hasSpokenRef.current = false;

          vadIntervalRef.current = setInterval(() => {
            if (!mediaRecorderRef.current || mediaRecorderRef.current.state !== 'recording') return;

            analyser.getFloatTimeDomainData(dataArray);
            let sumSquares = 0;
            for (let i = 0; i < dataArray.length; i += 1) {
              sumSquares += dataArray[i] * dataArray[i];
            }
            const rms = Math.sqrt(sumSquares / dataArray.length);
            if (rms > peakRms) peakRms = rms;
            const now = Date.now();

            if (now - startedAt > 250 && rms > 0.01) {
              speechFrames += 1;
              if (speechFrames >= 2) {
                hasSpokenRef.current = true;
                lastSpeechAt = now;
              }
            } else if (hasSpokenRef.current && now - lastSpeechAt >= 1400) {
              stopListening();
            } else if (!hasSpokenRef.current && now - startedAt >= 8000) {
              vadSilenceTimeoutRef.current = true;
              stopListening();
            }
          }, 100);

          recorder._getPeakRms = () => peakRms;
        } catch {
          // Se AudioContext falhar, segue gravação manual pelo botão Parar
          vadSilenceTimeoutRef.current = false;
          hasSpokenRef.current = true;
        }
      } else {
        vadSilenceTimeoutRef.current = false;
        hasSpokenRef.current = true;
      }

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        const timedOutSilent = vadSilenceTimeoutRef.current && !hasSpokenRef.current;
        const peakRms = typeof recorder._getPeakRms === 'function' ? recorder._getPeakRms() : null;
        cleanupMediaStream();
        activeModeRef.current = null;
        setIsListening(false);

        const chunks = audioChunksRef.current;
        audioChunksRef.current = [];
        if (!chunks.length) return;

        if (timedOutSilent || (peakRms !== null && peakRms < 0.002)) {
          console.warn('[BALC voz] Áudio mudo/silencioso detectado:', { peakRms, timedOutSilent });
          setVoiceError('O microfone não captou som. Verifique se está liberado e não está mudo no navegador/sistema.');
          return;
        }

        const mimeType = recorder.mimeType || chosenType || 'audio/webm';
        const blob = new Blob(chunks, { type: mimeType });
        console.info('[BALC voz] Enviando áudio para /balc/stt:', { mimeType, bytes: blob.size, peakRms });
        if (blob.size < 256) return;

        setIsTranscribing(true);
        try {
          const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => {
              const result = String(reader.result || '');
              const commaIdx = result.indexOf(',');
              resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
            };
            reader.onerror = () => reject(new Error('Falha ao ler áudio gravado.'));
            reader.readAsDataURL(blob);
          });

          const resp = await fetch(`${BALC_API_URL}/balc/stt`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ audio_base64: base64, mime_type: mimeType }),
          });
          if (!resp.ok) {
            const errPayload = await resp.json().catch(() => null);
            throw new Error(errPayload?.detail || 'Não consegui entender sua fala agora.');
          }
          const data = await resp.json();
          const transcript = (data?.transcript || '').trim();
          if (transcript && onTranscriptRef.current) {
            onTranscriptRef.current(transcript);
          } else if (!transcript) {
            setVoiceError('Não ouvi nenhuma fala. Tente falar mais perto do microfone.');
          }
        } catch (err) {
          console.warn('[BALC voz] Falha no STT:', err);
          setVoiceError(err?.message || 'Não consegui transcrever sua fala agora.');
        } finally {
          setIsTranscribing(false);
        }
      };

      recorder.onerror = (event) => {
        console.warn('[BALC voz] MediaRecorder error:', event);
        cleanupMediaStream();
        activeModeRef.current = null;
        setIsListening(false);
        setVoiceError('Não foi possível gravar pelo microfone neste navegador.');
      };

      recorder.start(250);
      setIsListening(true);
    } catch (err) {
      console.warn('[BALC voz] getUserMedia/MediaRecorder error:', err?.name, err?.message);
      cleanupMediaStream();
      activeModeRef.current = null;
      setIsListening(false);
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
        setVoiceError('Permita o uso do microfone no navegador para falar com o BALC.');
      } else if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
        setVoiceError('Nenhum microfone foi encontrado neste aparelho.');
      } else {
        setVoiceError('Não foi possível acessar o microfone agora.');
      }
    }
  }, [cleanupMediaStream, stopListening]);

  const startListening = useCallback(() => {
    setVoiceError('');

    if (!isSupported) {
      setVoiceError('Seu navegador não suporta gravação de voz.');
      return;
    }

    if (isListening || isTranscribing) return;

    userStoppedRef.current = false;
    gotSpeechResultRef.current = false;

    // Trava anti-eco: silencia o BALC antes de abrir o microfone
    stopSpeaking();

    if (!SpeechRecognition) {
      void startMediaRecorderFallback();
      return;
    }

    activeModeRef.current = 'speech';
    const recognition = new SpeechRecognition();
    recognition.lang = 'pt-BR';
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      if (activeModeRef.current !== 'speech') return;
      setIsListening(true);
    };

    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();
      gotSpeechResultRef.current = Boolean(transcript);
      activeModeRef.current = null;
      setIsListening(false);
      if (transcript && onTranscriptRef.current) {
        onTranscriptRef.current(transcript);
      }
    };

    recognition.onerror = (event) => {
      if (activeModeRef.current !== 'speech') return;
      console.warn('[BALC voz] SpeechRecognition error:', event.error);

      if (
        (event.error === 'network' ||
          event.error === 'service-not-allowed' ||
          event.error === 'language-not-supported') &&
        hasMediaRecorder
      ) {
        activeModeRef.current = 'recorder';
        void startMediaRecorderFallback();
        return;
      }

      activeModeRef.current = null;
      setIsListening(false);
      if (event.error === 'not-allowed') {
        setVoiceError('Permita o uso do microfone no navegador para falar com o BALC.');
      } else if (event.error === 'audio-capture') {
        setVoiceError('Nenhum microfone foi encontrado ou está em uso por outro programa.');
      } else if (event.error === 'no-speech') {
        setVoiceError('Não ouvi nenhuma fala. Verifique se o microfone não está mudo no sistema.');
      } else if (event.error !== 'aborted') {
        setVoiceError('Não consegui ouvir direito. Tente falar novamente ou toque em um botão.');
      }
    };

    recognition.onend = () => {
      if (activeModeRef.current === 'speech') {
        activeModeRef.current = null;
        setIsListening(false);
        if (!gotSpeechResultRef.current && !userStoppedRef.current) {
          setVoiceError('Não ouvi nenhuma fala. Verifique se o microfone não está mudo no sistema.');
        }
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch (err) {
      console.warn('[BALC voz] recognition.start() falhou:', err);
      if (hasMediaRecorder) {
        activeModeRef.current = 'recorder';
        void startMediaRecorderFallback();
      } else {
        activeModeRef.current = null;
        setIsListening(false);
      }
    }
  }, [SpeechRecognition, hasMediaRecorder, isListening, isSupported, isTranscribing, startMediaRecorderFallback, stopSpeaking]);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
      return;
    }
    startListening();
  }, [isListening, startListening, stopListening]);

  useEffect(() => {
    return () => {
      userStoppedRef.current = true;
      activeModeRef.current = null;
      stopSpeaking();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignora
        }
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignora
        }
      }
      cleanupMediaStream();
    };
  }, [cleanupMediaStream, stopSpeaking]);

  return {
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
  };
}
