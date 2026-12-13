/**
 * invoicing-freeze.mjs — module PUR
 * ─────────────────────────────────────────────────────────────────────────────
 * Lignes facturables d'un devis SIGNÉ, figées une fois pour toutes (champ
 * `invoicingSigned` du devis) : ce que le client a signé, jamais recalculé
 * ensuite. L'application de facturation (sarange-finances) les lit en
 * priorité ; le champ `invoicing`, lui, suit le dernier enregistrement.
 *
 * Ici : uniquement la décision (quoi figer, quand), sans base ni moteur de
 * calcul — le calcul des lignes est injecté (lib/invoicing-snapshot.js).
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const INVOICING_SIGNED_VERSION = 1;

const toCents = (value) => Math.round((Number(value) || 0) * 100);

/** Date Firestore (Timestamp), Date ou texte → ISO ; '' sinon. */
export const toIso = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value._seconds === 'number') return new Date(value._seconds * 1000).toISOString();
  return '';
};

export const isQuoteSigned = (quote) => quote?.signatureWorkflow?.status === 'signed' || quote?.status === 'signed';

/**
 * TTC signé, en centimes : celui de la variante retenue, sinon celui du
 * suivi de signature (le total du PDF signé). 0 si inconnu.
 */
export const signedTotalTTCCentsOf = (quote) => {
  const workflow = quote?.signatureWorkflow || {};
  const variant = Number(workflow.selectedVariantTotalTTC);
  if (workflow.selectedVariantId && Number.isFinite(variant) && variant > 0) return toCents(variant);
  const total = Number(workflow.totalTTC);
  return Number.isFinite(total) && total > 0 ? toCents(total) : 0;
};

/** Variante signée d'un calcul de lignes : la retenue, sinon la seule. */
const signedVariantOf = (snapshot, quote) => {
  const variants = snapshot?.variants && typeof snapshot.variants === 'object' ? snapshot.variants : {};
  const ids = Object.keys(variants);
  const selected = quote?.signatureWorkflow?.selectedVariantId;
  const id = selected && variants[selected] ? selected : ids.length === 1 ? ids[0] : '';
  return id ? { id, variant: variants[id] } : null;
};

/**
 * Lignes signées à figer à partir d'un calcul (`snapshot`, forme du champ
 * `invoicing`) : la seule variante signée, le TTC signé et le lien avec la
 * session de signature. `matchesSignedTotal` : les lignes retombent sur le TTC
 * signé au centime (sinon elles ne sont pas la version signée).
 * null si rien n'est calculable.
 */
export const signedInvoicingFrom = (snapshot, quote, { frozenAt = new Date().toISOString(), source = 'signature' } = {}) => {
  const picked = signedVariantOf(snapshot, quote);
  if (!picked || !Array.isArray(picked.variant?.lines) || !picked.variant.lines.length) return null;
  const signedTotalTTCCents = signedTotalTTCCentsOf(quote);
  const matches = signedTotalTTCCents > 0 && Math.abs(Math.round(Number(picked.variant.totalTTCCents) || 0) - signedTotalTTCCents) <= 1;
  return {
    v: INVOICING_SIGNED_VERSION,
    quoteNumber: snapshot.quoteNumber || quote?.quoteNumber || '',
    sessionId: quote?.signatureWorkflow?.sessionId || '',
    signedAt: toIso(quote?.signatureWorkflow?.signedAt),
    frozenAt,
    source,
    variantId: picked.id,
    signedTotalTTCCents,
    matchesSignedTotal: matches,
    variants: { [picked.id]: picked.variant },
  };
};

/** Les lignes signées déjà figées sont celles de la signature en cours. */
export const hasCurrentSignedInvoicing = (quote) => {
  const frozen = quote?.invoicingSigned;
  return Boolean(frozen?.v && frozen.matchesSignedTotal !== false && frozen.sessionId && frozen.sessionId === (quote?.signatureWorkflow?.sessionId || ''));
};

/**
 * Ce qu'il faut écrire sur le devis pour qu'il soit facturable :
 *  - `invoicing` : toujours recalculé (toutes les variantes) ;
 *  - `invoicingSigned` : devis signé qui n'en a pas (ou d'une autre
 *    signature), SEULEMENT si le calcul retombe sur le TTC signé — sauf à la
 *    signature elle-même (`atSignature`), où le contenu est par définition
 *    celui qui vient d'être signé (l'écart éventuel est gardé, signalé).
 * `build(quote)` : le calcul des lignes (buildInvoicingSnapshot).
 * Retourne { patch, invoicing, invoicingSigned } ; patch null s'il n'y a rien.
 */
export const invoicingPatchFor = (quote, build, { atSignature = false, now = new Date().toISOString() } = {}) => {
  const serialized = { ...quote, quoteIssuedAt: toIso(quote?.quoteIssuedAt), signatureWorkflow: quote?.signatureWorkflow || {} };
  const invoicing = build(serialized);
  if (!invoicing) return { patch: null, invoicing: null, invoicingSigned: quote?.invoicingSigned || null };
  const patch = { invoicing };
  let invoicingSigned = quote?.invoicingSigned || null;
  if (isQuoteSigned(quote) && (atSignature || !hasCurrentSignedInvoicing(quote))) {
    const frozen = signedInvoicingFrom(invoicing, quote, { frozenAt: now, source: atSignature ? 'signature' : 'reprise' });
    if (frozen && (atSignature || frozen.matchesSignedTotal)) {
      patch.invoicingSigned = frozen;
      invoicingSigned = frozen;
    }
  }
  return { patch, invoicing, invoicingSigned };
};
