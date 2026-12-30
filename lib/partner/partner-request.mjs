/**
 * Demande de devis complémentaire : ce que le partenaire ne chiffre pas
 * lui-même (aluminium, teinte exceptionnelle, produit hors catalogue) est
 * chiffré par SARANGE au bureau. Le devis du bureau est ensuite rattaché à la
 * demande ; une fois signé, le partenaire touche une commission sur son
 * montant HT (taux par défaut 15 %, réglable par SARANGE). Module pur.
 */

export const PARTNER_REQUEST_DEFAULT_RATE = 0.15;

export const PARTNER_REQUEST_STATUSES = Object.freeze({
  new: { label: 'Demande envoyée', className: 'bg-sky-100 text-sky-700' },
  in_progress: { label: 'En cours de chiffrage', className: 'bg-indigo-100 text-indigo-700' },
  quoted: { label: 'Devis SARANGE envoyé', className: 'bg-amber-100 text-amber-800' },
  signed: { label: 'Signé', className: 'bg-emerald-100 text-emerald-700' },
  cancelled: { label: 'Sans suite', className: 'bg-slate-200 text-slate-500' },
});

export const getPartnerRequestStatus = (status) => PARTNER_REQUEST_STATUSES[status] || PARTNER_REQUEST_STATUSES.new;

const line = (value, max) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const block = (value, max) =>
  String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max);

export const sanitizePartnerRequestInput = (raw) => {
  const source = raw && typeof raw === 'object' ? raw : {};
  const client = source.client && typeof source.client === 'object' ? source.client : {};
  return {
    client: {
      nom: line(client.nom, 80),
      prenom: line(client.prenom, 80),
      telephone: line(client.telephone, 30),
      email: line(client.email, 120).toLowerCase(),
      ville: line(client.ville, 80),
      adresse: line(client.adresse, 160),
    },
    product: line(source.product, 120),
    description: block(source.description, 3000),
    withPose: source.withPose === true,
  };
};

export const getPartnerRequestIssues = (request) => {
  const issues = [];
  if (!request.client.nom && !request.client.prenom) issues.push('Indiquez le nom du client.');
  if (!request.client.telephone && !request.client.email) issues.push('Indiquez un téléphone ou un e-mail du client.');
  if (!request.product) issues.push('Indiquez le produit souhaité.');
  if (!request.description) issues.push('Décrivez la demande (cotes, teinte, quantité…).');
  return issues;
};

const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

/** Commission du partenaire sur un devis complémentaire signé. */
export const computePartnerRequestCommission = ({ baseHt, rate = PARTNER_REQUEST_DEFAULT_RATE }) => {
  const base = Math.max(0, round(baseHt));
  const safeRate = Number.isFinite(Number(rate)) ? Math.min(Math.max(Number(rate), 0), 0.5) : PARTNER_REQUEST_DEFAULT_RATE;
  return { baseHt: base, rate: safeRate, amount: round(base * safeRate) };
};

/**
 * Demande signée → ligne du relevé de commissions (même forme qu'un devis
 * partenaire : `buildPartnerCommissionStatement` les additionne).
 */
export const partnerRequestToStatementEntry = (request) => ({
  quoteId: `request-${request?.requestId || ''}`,
  complementary: true,
  status: request?.status === 'signed' ? 'signed' : request?.status || 'new',
  signedAt: request?.signedAt || null,
  clientName: request?.clientName || '',
  quoteNumber: request?.linkedQuoteNumber || '',
  product: request?.product || '',
  totalHt: round(request?.commission?.baseHt),
  partnerAmount: round(request?.commission?.amount),
  commissionPaidAt: request?.commissionPaidAt || null,
});

/** Avancement du devis SARANGE rattaché, tel que le partenaire le lit. */
export const PARTNER_OFFICE_QUOTE_STATUSES = Object.freeze({
  sent: { label: 'Envoyé au client', className: 'bg-sky-100 text-sky-700' },
  viewed: { label: 'Consulté par le client', className: 'bg-indigo-100 text-indigo-700' },
  signed: { label: 'Signé', className: 'bg-emerald-100 text-emerald-700' },
  refused: { label: 'Refusé par le client', className: 'bg-red-100 text-red-700' },
  expired: { label: 'Lien expiré', className: 'bg-amber-100 text-amber-800' },
});

/**
 * Devis du bureau montré au partenaire : ce que le client a reçu, rien
 * d'interne. `options` : [{ id, name, totalHt, totalTtc }] ; signé, seule la
 * variante choisie reste. Un devis pas encore envoyé (ou modifié sans être
 * renvoyé) n'est pas montré : null. `baseHt` : base de commission fixée par
 * SARANGE, sinon le HT de chaque variante.
 */
export const describePartnerOfficeQuote = ({ state, options = [], rate, baseHt = null }) => {
  if (!state?.exists || !PARTNER_OFFICE_QUOTE_STATUSES[state.status]) return null;
  const chosen =
    state.status === 'signed' && state.selectedVariantId
      ? options.filter((option) => option.id === state.selectedVariantId)
      : options;
  return {
    status: state.status,
    quoteNumber: state.quoteNumber || null,
    sentAt: state.sentAt || null,
    viewedAt: state.viewedAt || null,
    signedAt: state.signedAt || null,
    options: (chosen.length ? chosen : options).map((option) => ({
      id: String(option.id || ''),
      name: String(option.name || ''),
      totalHt: round(option.totalHt),
      totalTtc: round(option.totalTtc),
      commission: computePartnerRequestCommission({ baseHt: baseHt ?? option.totalHt, rate }).amount,
    })),
  };
};

/**
 * Demandes à mettre en avant sur l'accueil du partenaire : devis SARANGE parti
 * chez le client, jusqu'au règlement de la commission. Sans suite : masquées.
 */
export const highlightedPartnerRequests = (requests = []) =>
  requests.filter((request) => request?.officeQuote && request.status !== 'cancelled' && !request.commissionPaidAt);
