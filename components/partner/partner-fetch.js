import { readJsonResponse } from '@/lib/quote-delivery-upload';

/** Appel d'une route /api/partner/* avec le jeton du compte connecté. */
export const partnerFetch = async (user, url, { method = 'GET', body } = {}) => {
  const token = await user.getIdToken();
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await readJsonResponse(response);
  if (!response.ok) {
    throw Object.assign(new Error(data?.error || `Erreur serveur (${response.status}).`), { status: response.status });
  }
  return data || {};
};

export const euro = (value) =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(Number(value) || 0);

export const percent = (value) =>
  `${(Number(value) || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %`;

export const formatDate = (iso) => {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

/** Statut d'un devis, tel que le partenaire le lit. */
export const PARTNER_STATUS = Object.freeze({
  draft: { label: 'Brouillon', className: 'bg-slate-100 text-slate-600' },
  sent: { label: 'Envoyé', className: 'bg-sky-100 text-sky-700' },
  viewed: { label: 'Consulté', className: 'bg-indigo-100 text-indigo-700' },
  signed: { label: 'Signé', className: 'bg-emerald-100 text-emerald-700' },
  refused: { label: 'Refusé', className: 'bg-red-100 text-red-700' },
  expired: { label: 'Expiré', className: 'bg-amber-100 text-amber-700' },
  deleted: { label: 'Supprimé', className: 'bg-slate-200 text-slate-500' },
});

export const getPartnerStatus = (status) => PARTNER_STATUS[status] || PARTNER_STATUS.draft;

/** « 3 volets solaires · 2 autres produits » : contenu d'un devis en bref. */
export const describeQuoteContent = ({ voletCount = 0, productCount = 0 } = {}) =>
  [
    voletCount ? `${voletCount} volet${voletCount > 1 ? 's' : ''} solaire${voletCount > 1 ? 's' : ''}` : '',
    productCount ? `${productCount} ${productCount > 1 ? 'autres produits' : 'autre produit'}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
