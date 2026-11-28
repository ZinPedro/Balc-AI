import { useEffect, useState } from 'react';
import { ArrowLeftIcon, ArrowRightIcon } from './Icons';

const HIDDEN_KEYS = new Set([
  'id',
  'titulo',
  'nome',
  'name',
  'capa',
  'midias',
  'documentos',
  'fotos',
  'video',
  'pricingMode',
  'publicadoEm',
  'municipio',
  'regiaoAproximada',
  'vendedorId',
  'estadoComercial',
  'estadoModeracao',
  'laudoTecnico',
  'lote',
]);

const LABEL_MAP = {
  produto: 'Produto',
  categoria: 'Categoria',
  cultura: 'Cultura',
  quantidade: 'Quantidade',
  unidade: 'Unidade',
  quantidadeSacas: 'Sacas',
  quantidadeCabecas: 'Cabeças',
  pesoTotalKg: 'Peso total (kg)',
  cidade: 'Cidade',
  uf: 'Estado',
  preco: 'Preço',
  precoTotal: 'Preço total',
  precoPorSaca: 'Preço por saca',
  precoPorCabeca: 'Preço por cabeça',
  valor: 'Valor',
  descricao: 'Descrição',
};

const PRICE_KEYS = new Set(['preco', 'precoTotal', 'precoPorSaca', 'precoPorCabeca', 'valor']);

function formatCurrency(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value);
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function resolveMediaUrl(rawUrl, apiBaseUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  if (rawUrl.startsWith('/') && apiBaseUrl) {
    return `${apiBaseUrl.replace(/\/$/, '')}${rawUrl}`;
  }
  return '';
}

/**
 * Catálogo Limpo: exibe apenas 1 item por tela com navegação clara
 * e botão fixo no topo para voltar à conversa com o BALC a qualquer momento.
 */
export function CatalogViewer({ items, apiBaseUrl = '', onBackToChat, onSelectItem, onOpenInSite }) {
  const [index, setIndex] = useState(0);
  const [failedImageUrl, setFailedImageUrl] = useState('');

  useEffect(() => {
    setIndex(0);
    setFailedImageUrl('');
  }, [items]);

  if (!items || items.length === 0) return null;

  const safeIndex = Math.min(index, items.length - 1);
  const current = items[safeIndex] || items[0];
  const coverUrl = resolveMediaUrl(current?.capa?.url, apiBaseUrl);

  const entries = Object.entries(current).filter(([key, value]) => {
    if (HIDDEN_KEYS.has(key)) return false;
    if (value === null || value === undefined || value === '') return false;
    if (typeof value === 'object') return false;
    return true;
  });

  return (
    <section className="balc-catalog" aria-label="Catálogo simplificado">
      <button type="button" className="balc-btn balc-btn-primary balc-catalog-back" onClick={onBackToChat}>
        <ArrowLeftIcon size={22} />
        <span>Voltar para a conversa com o BALC</span>
      </button>

      <div className="balc-catalog-card">
        <span className="balc-catalog-counter">
          Item {safeIndex + 1} de {items.length}
        </span>

        {coverUrl && failedImageUrl !== coverUrl && (
          <img
            src={coverUrl}
            alt={current.titulo || current.nome || 'Foto do item'}
            className="balc-catalog-image"
            onError={() => setFailedImageUrl(coverUrl)}
          />
        )}

        <h2 className="balc-catalog-title">
          {current.titulo || current.nome || current.name || `Registro #${safeIndex + 1}`}
        </h2>

        <dl className="balc-catalog-details">
          {entries.map(([key, value]) => {
            const label = LABEL_MAP[key] || key;
            const formatted = PRICE_KEYS.has(key) ? formatCurrency(value) : String(value);
            return (
              <div key={key} className="balc-catalog-row">
                <dt>{label}:</dt>
                <dd>{formatted}</dd>
              </div>
            );
          })}
        </dl>

        {onOpenInSite && current?.id !== undefined && current?.id !== null && (
          <button
            type="button"
            className="balc-btn balc-btn-primary"
            onClick={() => onOpenInSite(current)}
          >
            Abrir este anúncio no site
          </button>
        )}

        {onSelectItem && (
          <button
            type="button"
            className="balc-btn balc-btn-confirm"
            onClick={() => onSelectItem(current)}
          >
            Quero saber mais sobre este item
          </button>
        )}
      </div>

      {items.length > 1 && (
        <div className="balc-catalog-nav">
          <button
            type="button"
            className="balc-btn balc-btn-secondary"
            disabled={safeIndex === 0}
            onClick={() => setIndex((prev) => Math.max(0, prev - 1))}
          >
            <ArrowLeftIcon size={22} />
            <span>Anterior</span>
          </button>
          <button
            type="button"
            className="balc-btn balc-btn-primary"
            disabled={safeIndex === items.length - 1}
            onClick={() => setIndex((prev) => Math.min(items.length - 1, prev + 1))}
          >
            <span>Próximo</span>
            <ArrowRightIcon size={22} />
          </button>
        </div>
      )}
    </section>
  );
}
