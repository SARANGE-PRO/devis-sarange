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

/** Entrée des lignes du contenu envoyé sans variantes (champs racine du devis). */
export const SENT_CONTENT_VARIANT_ID = 'contenu-envoye';

/**
 * Devis à variantes envoyé pour signature comme un devis simple (session sans
 * variantes, aucune variante retenue) : le PDF signé a été produit depuis les
 * champs racine du devis.
 */
export const sentWithoutVariants = (quote) => {
  const workflow = quote?.signatureWorkflow || {};
  return (
    quote?.payload?.variantsMode === true &&
    Array.isArray(quote.payload.cartItems) &&
    quote.payload.cartItems.length > 0 &&
    Boolean(workflow.sessionId) &&
    workflow.variantsMode !== true &&
    !workflow.selectedVariantId
  );
};

const hasLines = (variant) => Array.isArray(variant?.lines) && variant.lines.length > 0;

/**
 * Variante signée d'un calcul de lignes : la retenue ; sinon la seule. Devis à
 * variantes envoyé sans variantes : UNIQUEMENT le contenu envoyé (champs
 * racine) — une variante qui retomberait sur le même montant n'a pas
 * forcément le même contenu. Sinon (aucune variante retenue), celle qui
 * retombe seule au centime sur le TTC signé.
 */
const signedVariantOf = (snapshot, quote) => {
  const variants = snapshot?.variants && typeof snapshot.variants === 'object' ? snapshot.variants : {};
  const ids = Object.keys(variants);
  const selected = quote?.signatureWorkflow?.selectedVariantId;
  const pick = (id) => ({ id, variant: variants[id] });
  if (selected && variants[selected]) return pick(selected);
  if (sentWithoutVariants(quote)) return variants[SENT_CONTENT_VARIANT_ID] ? pick(SENT_CONTENT_VARIANT_ID) : null;
  if (ids.length === 1) return pick(ids[0]);
  const signed = signedTotalTTCCentsOf(quote);
  const matching = signed > 0
    ? ids.filter((id) => hasLines(variants[id]) && Math.abs(Math.round(Number(variants[id].totalTTCCents) || 0) - signed) <= 1)
    : [];
  return matching.length === 1 ? pick(matching[0]) : null;
};

/**
 * Lignes signées à figer à partir d'un calcul (`snapshot`, forme du champ
 * `invoicing`) : la seule variante signée, le TTC signé et le lien avec la
 * session de signature. `matchesSignedTotal` : les lignes retombent sur le TTC
 * signé au centime (sinon elles ne sont pas la version signée).
 * null si rien n'est calculable.
 */
export const signedInvoicingFrom = (snapshot, quote, { frozenAt = new Date().toISOString(), source = 'signature', conditions = '' } = {}) => {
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
    // Conditions de prix qui redonnent le TTC signé (voir lib/invoicing-conditions.js).
    conditions: conditions || snapshot.conditions || '',
    variantId: picked.id,
    signedTotalTTCCents,
    matchesSignedTotal: matches,
    variants: { [picked.id]: picked.variant },
  };
};

/** Résumé d'un essai de conditions pour le diagnostic (centimes). */
const attemptOf = (conditions, frozen) => {
  const variant = frozen?.variants?.[frozen.variantId];
  const totalTTCCents = Math.round(Number(variant?.totalTTCCents) || 0);
  return {
    conditions: conditions || '',
    totalTTCCents: frozen ? totalTTCCents : null,
    gapCents: frozen && frozen.signedTotalTTCCents > 0 ? totalTTCCents - frozen.signedTotalTTCCents : null,
    matches: Boolean(frozen?.matchesSignedTotal),
  };
};

/** Les lignes signées déjà figées sont celles de la signature en cours. */
export const hasCurrentSignedInvoicing = (quote) => {
  const frozen = quote?.invoicingSigned;
  return Boolean(frozen?.v && frozen.matchesSignedTotal !== false && frozen.sessionId && frozen.sessionId === (quote?.signatureWorkflow?.sessionId || ''));
};

/** Lignes `invoicing` calculées par un POSTE (navigateur) : tout calcul non marqué « serveur ». */
export const savedPosteInvoicing = (quote) => {
  const saved = quote?.invoicing;
  return saved?.v && saved.computedBy !== 'serveur' ? saved : null;
};

/**
 * Ce qu'il faut écrire sur le devis pour qu'il soit facturable.
 *
 * `conditions` : essais ordonnés (lib/invoicing-conditions.js), chacun
 * { id, catalogue } (lignes recalculées sous ce catalogue) ou { id, snapshot }
 * (lignes déjà calculées, prises telles quelles). Ordre serveur : catalogue
 * enregistré avec le devis, lignes du poste, catalogue du compte, défaut.
 *
 *  - `invoicingSigned` : devis signé qui n'en a pas (ou d'une autre
 *    signature). Le premier essai qui retombe au centime sur le TTC signé
 *    donne les conditions du jour de la signature : ses lignes sont figées.
 *    Aucun ne retombe : rien n'est figé — sauf à la signature elle-même
 *    (`atSignature`), où le premier essai est figé, écart signalé.
 *  - `invoicing` (toutes les variantes) : un calcul fait par un POSTE n'est
 *    jamais remplacé par un calcul serveur, sauf par celui qui vient de
 *    retomber au centime sur le TTC signé. Sans calcul du poste : calcul
 *    serveur avec le premier catalogue de la liste.
 *
 * `build(quote, condition)` : le calcul des lignes (buildInvoicingSnapshot).
 * Retourne { patch, invoicing, invoicingSigned, signedCheck } ; patch null
 * s'il n'y a rien à écrire. `signedCheck` (devis signé à figer) : TTC signé
 * et, pour chaque essai, le TTC calculé et l'écart en centimes.
 */
export const invoicingPatchFor = (quote, build, { atSignature = false, now = new Date().toISOString(), conditions = null } = {}) => {
  const serialized = { ...quote, quoteIssuedAt: toIso(quote?.quoteIssuedAt), signatureWorkflow: quote?.signatureWorkflow || {} };
  const list = Array.isArray(conditions) && conditions.length ? conditions : [null];
  const computed = new Map();
  const snapshotOf = (condition) => {
    if (condition?.snapshot) return condition.snapshot;
    if (!computed.has(condition)) computed.set(condition, build(serialized, condition) || null);
    return computed.get(condition);
  };

  const patch = {};
  let invoicingSigned = quote?.invoicingSigned || null;
  let signedCheck = null;
  let verified = null; // lignes dont la variante signée retombe au centime
  if (isQuoteSigned(quote) && (atSignature || !hasCurrentSignedInvoicing(quote))) {
    const source = atSignature ? 'signature' : 'reprise';
    const attempts = [];
    let first = null;
    let match = null;
    for (const condition of list) {
      const snapshot = snapshotOf(condition);
      const frozen = snapshot ? signedInvoicingFrom(snapshot, quote, { frozenAt: now, source, conditions: condition?.id || '' }) : null;
      attempts.push(attemptOf(condition?.id, frozen));
      if (!frozen) continue;
      first = first || frozen;
      if (frozen.matchesSignedTotal) {
        match = frozen;
        verified = snapshot;
        break;
      }
    }
    const chosen = match || (atSignature ? first : null);
    if (chosen) {
      patch.invoicingSigned = chosen;
      invoicingSigned = chosen;
    }
    signedCheck = {
      signedTotalTTCCents: signedTotalTTCCentsOf(quote),
      matched: Boolean(match),
      conditions: match?.conditions || '',
      attempts,
    };
  }

  const saved = savedPosteInvoicing(quote);
  let invoicing = saved;
  if (verified) {
    invoicing = verified;
    if (verified !== saved) patch.invoicing = verified;
  } else if (!saved) {
    const firstCatalogue = list.find((condition) => !condition?.snapshot) ?? null;
    const fresh = snapshotOf(firstCatalogue);
    if (fresh) {
      invoicing = fresh;
      patch.invoicing = fresh;
    }
  }
  if (!invoicing && !patch.invoicingSigned) return { patch: null, invoicing: null, invoicingSigned, signedCheck };
  return { patch: Object.keys(patch).length ? patch : null, invoicing, invoicingSigned, signedCheck };
};
