// Champs racine périmés d'un devis à variantes.
//
// Un devis passé en mode variantes garde en base les payload.cartItems,
// payload.tvaRate et payload.quoteSettings de son ancienne version mono-option :
// l'enregistrement se fait en fusion (setDoc merge), qui ne retire rien. Ces
// champs ne sont plus le contenu du devis (ce sont les variantes), mais un
// lecteur qui les trouve peut les prendre pour lui (cas DV-263341036 /
// DV-263341452, envoyés avec ces lignes-là).
//
// On les retire à l'enregistrement, et SEULEMENT :
//   • sur un devis enregistré en mode variantes ;
//   • jamais envoyé (aucune trace d'envoi dans signatureWorkflow, statut
//     brouillon), et pas pendant l'enregistrement qui fait partie d'un envoi ;
//   • jamais signé ni verrouillé (un devis signé est verrouillé) ;
//   • jamais facturé (invoicingSigned absent).
// Un devis envoyé, signé ou facturé garde ses champs tels quels : le gel
// « contenu envoyé » des lignes facturables les lit (lib/invoicing-freeze.mjs).
// Aucune reprise des devis existants : seul l'enregistrement d'un brouillon
// les retire.

export const STALE_ROOT_FIELDS = Object.freeze(['cartItems', 'tvaRate', 'quoteSettings']);

const SENT_TRACES = [
  'sessionId',
  'sentAt',
  'signingUrl',
  'deliveryMode',
  'viewedAt',
  'signedAt',
  'signedPdfPath',
  'refusedAt',
  'expiredAt',
  'needsResend',
  'invalidatedAt',
  'lastKnownStatus',
  'selectedVariantId',
];

const isDraftStatus = (value) =>
  value == null || value === '' || String(value).trim().toLowerCase() === 'draft';

const isPlainObject = (value) => Object.prototype.toString.call(value) === '[object Object]';

/**
 * Devis jamais envoyé, signé, verrouillé ni facturé, d'après ce qui est en base.
 */
export const isUntouchedDraft = (storedQuote) => {
  if (!isPlainObject(storedQuote)) return false;
  if (storedQuote.invoicingSigned != null) return false;
  if (!isDraftStatus(storedQuote.status)) return false;
  const workflow = storedQuote.signatureWorkflow;
  if (workflow == null) return true;
  if (!isPlainObject(workflow)) return false;
  if (!isDraftStatus(workflow.status)) return false;
  return SENT_TRACES.every((key) => workflow[key] == null || workflow[key] === false);
};

// ─── Devis repassé sans options ─────────────────────────────────────────────
// À l'inverse, un devis à variantes dont on supprime les options jusqu'à la
// dernière redevient un devis classique : son contenu est écrit à la racine,
// mais l'écriture en fusion laisse payload.variantsMode, payload.variants et
// payload.activeVariantId en base, et la réouverture rend les anciennes options.
//
// Effacer des options par erreur serait grave. On ne les retire que si :
//   • l'enregistrement demande EXPLICITEMENT variantsMode === false (absent :
//     rien n'est retiré, ce n'est pas un enregistrement de l'éditeur) ;
//   • le devis en base est bien en mode variantes ;
//   • le nouveau contenu sans options n'est pas vide ;
//   • le devis n'est ni signé (donc verrouillé) ni facturé (invoicingSigned).

export const ABANDONED_VARIANT_FIELDS = Object.freeze(['variantsMode', 'variants', 'activeVariantId']);

const isSignedOrInvoiced = (storedQuote) => {
  if (storedQuote.invoicingSigned != null) return true;
  const workflow = isPlainObject(storedQuote.signatureWorkflow) ? storedQuote.signatureWorkflow : {};
  const status = String(workflow.status || storedQuote.status || '').trim().toLowerCase();
  return status === 'signed' || workflow.signedAt != null;
};

/**
 * Champs de variantes à retirer du payload en base (noms), ou [] :
 *   storedQuote           : le devis tel qu'il est en base (données brutes) ;
 *   requestedVariantsMode : la valeur variantsMode reçue par l'enregistrement ;
 *   nextPayload           : le payload qui va être enregistré.
 */
export const abandonedVariantFieldsToPurge = ({ storedQuote, requestedVariantsMode, nextPayload } = {}) => {
  if (requestedVariantsMode !== false) return [];
  if (nextPayload?.variantsMode === true) return [];
  if (!Array.isArray(nextPayload?.cartItems) || nextPayload.cartItems.length === 0) return [];
  if (!isPlainObject(storedQuote) || isSignedOrInvoiced(storedQuote)) return [];
  const storedPayload = storedQuote.payload;
  if (!isPlainObject(storedPayload) || storedPayload.variantsMode !== true) return [];
  return ABANDONED_VARIANT_FIELDS.filter((field) => storedPayload[field] !== undefined);
};

/**
 * Champs racine à retirer du payload en base (noms), ou [] :
 *   storedQuote : le devis tel qu'il est en base (données brutes, non normalisées) ;
 *   nextPayload : le payload qui va être enregistré ;
 *   sending     : vrai si cet enregistrement fait partie d'un envoi.
 */
export const staleRootFieldsToPurge = ({ storedQuote, nextPayload, sending = false } = {}) => {
  if (sending) return [];
  if (nextPayload?.variantsMode !== true) return [];
  if (!isUntouchedDraft(storedQuote)) return [];
  const storedPayload = storedQuote.payload;
  if (!isPlainObject(storedPayload)) return [];
  return STALE_ROOT_FIELDS.filter((field) => storedPayload[field] !== undefined);
};
