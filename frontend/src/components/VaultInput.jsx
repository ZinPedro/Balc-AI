import { useState } from 'react';
import { EyeIcon, EyeOffIcon, LockIcon, UnlockIcon } from './Icons';

/**
 * Modo Cofre (Zero-Knowledge):
 * Envia a senha DIRETAMENTE para a API do site cliente, sem nunca passar pela LLM
 * ou pelo backend do BALC. O microfone fica desativado neste modo por privacidade.
 */
export function VaultInput({
  siteConfig,
  identifier,
  isRegister = false,
  registerPayload = null,
  onSuccess,
  onCancel,
}) {
  const [localIdentifier, setLocalIdentifier] = useState(identifier || '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const effectiveIdentifier = (identifier || localIdentifier).trim();
  const canRegister = Boolean(isRegister && siteConfig?.auth?.register_endpoint);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!effectiveIdentifier) {
      setError(`Informe ${siteConfig.auth.identifier_label || 'seu identificador'} para continuar.`);
      return;
    }
    if (!password.trim()) {
      setError('Digite sua senha para continuar.');
      return;
    }
    if (canRegister && password.length < 8) {
      setError('A senha precisa ter pelo menos 8 caracteres.');
      return;
    }

    setLoading(true);
    setError('');

    let parsedOrigin = siteConfig.api_base_url;
    try {
      // Modo sandbox (sem API externa conectada): simula retorno de token seguro
      if (siteConfig.simulation_mode || !siteConfig.api_base_url) {
        const fakeToken = `sandbox_jwt_${Date.now()}`;
        setPassword('');
        onSuccess(fakeToken);
        return;
      }

      const auth = siteConfig.auth;
      const endpoint = canRegister ? auth.register_endpoint : auth.login_endpoint;
      const targetUrl = `${siteConfig.api_base_url.replace(/\/$/, '')}/${endpoint.replace(/^\//, '')}`;
      const parsedTargetUrl = new URL(targetUrl);
      parsedOrigin = parsedTargetUrl.origin;
      const isLocalDev =
        parsedTargetUrl.hostname === 'localhost' || parsedTargetUrl.hostname === '127.0.0.1';
      if (parsedTargetUrl.protocol !== 'https:' && !isLocalDev) {
        throw new Error('Conexão insegura: esta operação requer HTTPS para proteger sua senha.');
      }

      const requestBody = canRegister
        ? {
            ...(registerPayload || {}),
            acceptedTerms: true,
            [auth.identifier_field]: effectiveIdentifier,
            [auth.password_field]: password,
          }
        : {
            [auth.identifier_field]: effectiveIdentifier,
            [auth.password_field]: password,
          };

      const resp = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      const data = await resp.json().catch(() => ({}));

      if (!resp.ok) {
        const apiMessage =
          data?.erro?.mensagem ||
          data?.detail ||
          data?.message ||
          'Senha ou usuário incorretos. Tente novamente.';
        throw new Error(apiMessage);
      }

      const token = data[auth.token_response_key] || data.token || data.access_token;

      if (!token) {
        throw new Error('Login aceito, mas não recebemos o token de acesso do site.');
      }

      // Limpa a senha imediatamente da memória
      setPassword('');
      onSuccess(token, data);
    } catch (err) {
      const msg = err?.message || '';
      const isNetworkFailure =
        err instanceof TypeError || /networkerror|failed to fetch|load failed/i.test(msg);
      if (isNetworkFailure) {
        setError(
          `Não foi possível conectar ao servidor de ${siteConfig.site_name} (${parsedOrigin}). Verifique se a API está ligada.`
        );
      } else {
        setError(msg || 'Não foi possível validar sua senha agora.');
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <form className="balc-vault-card" onSubmit={handleSubmit}>
      <div className="balc-vault-badge">
        <LockIcon size={20} />
        <span>
          Modo Cofre Ativo — Sua senha vai direto para {siteConfig.site_name} e nunca passa pela IA
        </span>
      </div>

      {identifier ? (
        <p className="balc-vault-id">
          Conta: <strong>{identifier}</strong>
        </p>
      ) : (
        <>
          <label htmlFor="balc-vault-identifier" className="balc-label">
            Informe {siteConfig.auth.identifier_label || 'seu e-mail ou telefone'}:
          </label>
          <input
            id="balc-vault-identifier"
            type="text"
            className="balc-input"
            value={localIdentifier}
            onChange={(e) => setLocalIdentifier(e.target.value)}
            placeholder={siteConfig.auth.identifier_label || 'seu e-mail ou telefone'}
            autoFocus
            autoComplete="username"
          />
        </>
      )}

      <label htmlFor="balc-vault-password" className="balc-label">
        {canRegister ? 'Crie sua senha (mínimo 8 caracteres):' : 'Digite sua senha com segurança:'}
      </label>

      <div className="balc-password-wrap">
        <input
          id="balc-vault-password"
          type={showPassword ? 'text' : 'password'}
          className="balc-input"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="••••••••"
          autoFocus={Boolean(identifier)}
          autoComplete={canRegister ? 'new-password' : 'current-password'}
        />
        <button
          type="button"
          className="balc-password-toggle"
          onClick={() => setShowPassword((prev) => !prev)}
          aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
          aria-pressed={showPassword}
        >
          {showPassword ? <EyeOffIcon size={22} /> : <EyeIcon size={22} />}
          <span>{showPassword ? 'Ocultar' : 'Mostrar'}</span>
        </button>
      </div>

      {error && (
        <p className="balc-error" role="alert">
          {error}
        </p>
      )}

      <div className="balc-vault-actions">
        <button type="submit" className="balc-btn balc-btn-confirm" disabled={loading}>
          <UnlockIcon size={22} />
          <span>
            {loading
              ? canRegister
                ? 'Criando conta...'
                : 'Verificando...'
              : canRegister
                ? 'Criar Conta com Segurança'
                : 'Entrar com Segurança'}
          </span>
        </button>
        <button type="button" className="balc-btn balc-btn-secondary" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
