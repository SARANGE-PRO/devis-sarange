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
