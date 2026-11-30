import { useRef, useState } from 'react';
import { CheckIcon } from './Icons';

/**
 * Modo Anexo:
 * Permite escolher/fotografar um arquivo de forma acessível dentro do chat.
 * Se o manifesto definir upload_endpoint, envia direto para a API do site cliente
 * via FormData com o token do usuário, sem passar o arquivo pela IA.
 */
export function FileUploadInput({
  siteConfig,
  arquivoCampo,
  tokenUsuario,
  onSuccess,
  onSkip,
  onCancel,
}) {
  const inputRef = useRef(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  if (!arquivoCampo) return null;

  async function handleConfirm() {
    if (!selectedFile) {
      setError('Escolha um arquivo antes de continuar.');
      return;
    }

    setLoading(true);
    setError('');

    try {
      let valueToSave = selectedFile.name;

      if (
        arquivoCampo.upload_endpoint &&
        siteConfig?.api_base_url &&
        !siteConfig?.simulation_mode
      ) {
        const targetUrl = `${siteConfig.api_base_url.replace(/\/$/, '')}/${arquivoCampo.upload_endpoint.replace(/^\//, '')}`;
        const formData = new FormData();
        formData.append('arquivo', selectedFile);

        const headers = {};
        if (tokenUsuario) {
          headers.Authorization = `Bearer ${tokenUsuario}`;
        }

        const resp = await fetch(targetUrl, {
          method: 'POST',
          headers,
          body: formData,
        });

        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(
            data?.erro?.mensagem ||
              data?.detail ||
              data?.message ||
              'Não foi possível enviar o arquivo agora.'
          );
        }

        valueToSave = data?.url || data?.id || data?.arquivo || selectedFile.name;
      }

      onSuccess(arquivoCampo.name, valueToSave, selectedFile.name);
    } catch (err) {
      setError(err?.message || 'Erro ao enviar o arquivo. Tente novamente.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="balc-vault-card" role="region" aria-label={arquivoCampo.label}>
      <div className="balc-vault-badge">
        <span>Modo Anexo — {arquivoCampo.label}</span>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept={arquivoCampo.accept || 'image/*,.pdf'}
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0] || null;
          setSelectedFile(file);
          setError('');
        }}
      />

      <button
        type="button"
        className="balc-btn balc-btn-option"
        onClick={() => inputRef.current?.click()}
        disabled={loading}
      >
        <span>
          {selectedFile
            ? `Selecionado: ${selectedFile.name}`
            : 'Escolher arquivo ou tirar foto'}
        </span>
      </button>

      {error && (
        <p className="balc-error" role="alert">
          {error}
        </p>
      )}

      <div className="balc-vault-actions">
        <button
          type="button"
          className="balc-btn balc-btn-confirm"
          onClick={handleConfirm}
          disabled={loading || !selectedFile}
        >
          <CheckIcon size={22} />
          <span>{loading ? 'Enviando...' : 'Anexar e Continuar'}</span>
        </button>

        {!arquivoCampo.required && onSkip && (
          <button
            type="button"
            className="balc-btn balc-btn-secondary"
            onClick={onSkip}
            disabled={loading}
          >
            Pular (opcional)
          </button>
        )}

        <button
          type="button"
          className="balc-btn balc-btn-secondary"
          onClick={onCancel}
          disabled={loading}
        >
          Cancelar
        </button>
      </div>
    </div>
  );
}
