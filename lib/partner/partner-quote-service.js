import 'server-only';

import { FieldValue } from 'firebase-admin/firestore';

import { getFirebaseAdminDb, resolveSiteLeadsOwnerUid } from '@/lib/firebase/admin';
import { buildQuoteDraftRecord } from '@/lib/quote-cloud';
import { computeQuoteTotals } from '@/lib/quote-totals.mjs';
import { getPaymentPlanValidation } from '@/lib/quote-settings.mjs';
import { buildCgvSnapshot } from '@/lib/cgv-templates.mjs';
import { resolveContractType } from '@/lib/line-nature.mjs';
import { resolveTaxRegime } from '@/lib/tax-regime.mjs';
import { DEFAULT_COMPANY_INSURANCE } from '@/lib/company-insurance.mjs';
import { WASTE_FACTORS, WASTE_PRICE_PER_KG } from '@/lib/products';
import {
  generateQuoteNumber,
  isQuoteSigned,
  normalizeQuoteSignatureStatus,
} from '@/lib/quote-signature';
import {
  createAndSendQuoteDelivery,
  sendQuoteSignatureReminder,
  stageQuoteDeliveryPdfChunk,
} from '@/lib/quote-signature-service';
import {
  buildPartnerDefaultDeliveryMessage,
  sanitizePartnerDeliveryMessage,
  sanitizePartnerProfile,
} from '@/lib/partner/partner-profile.mjs';
import { getPartnerTarif, readPartnerModel } from '@/lib/partner/partner-model-service';
import { priceOfficeProducts } from '@/lib/partner/partner-catalogue-service';
import { partnerProductWasteEntries } from '@/lib/partner/partner-products.mjs';
import {
  PARTNER_EXTRA_KINDS,
  computePartnerDossier,
  getTariffBounds,
  sanitizePartnerDossierInput,
  toPartnerView,
} from '@/lib/partner/partner-pricing.mjs';
import {
  PARTNER_QUOTE_SOURCE,
  buildPartnerCartItems,
  buildPartnerQuoteSettings,
  buildPartnerQuoteTitle,
  applySpecialPrices,
  computePartnerEvacuation,
  getPartnerClientIssues,
  pdfTotalsMatch,
  sanitizePartnerClient,
  sanitizePartnerQuoteDetails,
} from '@/lib/partner/partner-quote.mjs';
import {
  partnerPayloadDeletions,
  partnerVariantName,
  pickPartnerVariant,
  sanitizePartnerVariantsInput,
  storedPartnerInput,
} from '@/lib/partner/partner-variants.mjs';

/**
 * Devis de l'espace partenaire, côté SERVEUR (Admin SDK).
 *
 *  - Le devis lui-même est un devis SARANGE ordinaire, écrit dans
 *    `users/{ownerUid}/quotes` (le compte qui reçoit déjà les demandes du
 *    site, resolveSiteLeadsOwnerUid) : SARANGE le retrouve dans « Mes devis »,
 *    numéroté, avec son PDF et son suivi de signature.
 *  - Le dossier partenaire `partnerDossiers/{quoteId}` (collection fermée au
 *    navigateur, aucune règle Firestore) garde la saisie, le calcul complet
 *    (répartition confidentielle comprise, pour l'espace d'administration et
 *    les relevés) et l'appartenance au partenaire. Le partenaire n'en reçoit
 *    jamais que la vue partenaire.
 */

export const PARTNER_DOSSIERS_COLLECTION = 'partnerDossiers';

const createHttpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

/** Codes du moteur qui empêchent d'enregistrer le devis. */
const SAVE_BLOCKING_CODES = new Set([
  'quantity',
  'out-of-grid',
  'dimensions',
  'no-price',
  'discount-blocked',
  'discount-needs-confirmation',
]);

export const toIso = (value) => {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
};

/**
 * Le numéro de devis (DV-AAJJJHHMM) se lit à l'heure de Paris, comme au
 * bureau : le serveur, lui, tourne en UTC.
 */
/**
 * Copie sans les valeurs undefined (Firestore les refuse). Ne descend que dans
 * les objets simples et les tableaux : les sentinelles FieldValue, Timestamp
 * et autres instances sont gardées telles quelles.
 */
export const withoutUndefined = (value) => {
  if (Array.isArray(value)) return value.map((entry) => (entry === undefined ? null : withoutUndefined(entry)));
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => [key, withoutUndefined(entry)])
  );
};

const parisWallClock = (date = new Date()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Paris',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value])
  );
  return new Date(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
};

// Comparaison « à contenu égal » du payload (clés triées, CGV figées et
// visuels exclus) : même principe que saveQuoteDraft (lib/firebase/quotes.js).
const COMPARE_IGNORED_KEYS = new Set(['cgvSnapshot', 'customImage', 'currentStep']);
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object' && Object.prototype.toString.call(value) === '[object Object]') {
    return Object.keys(value)
      .sort()
      .reduce((accumulator, key) => {
        if (!COMPARE_IGNORED_KEYS.has(key) && value[key] !== undefined) accumulator[key] = canonical(value[key]);
        return accumulator;
      }, {});
  }
  return value;
};
const samePayload = (left, right) => JSON.stringify(canonical(left || {})) === JSON.stringify(canonical(right || {}));

const resolveOwnerUid = async () => {
  const ownerUid = await resolveSiteLeadsOwnerUid();
  if (!ownerUid) {
    throw createHttpError("Le compte SARANGE qui reçoit les devis n'est pas configuré. Contactez SARANGE.", 503);
  }
  return ownerUid;
};

export const describeActor = (decodedToken, access) => ({
  uid: decodedToken.uid,
  email: String(decodedToken.email || '').toLowerCase(),
  name: String(decodedToken.name || '').trim() || String(decodedToken.email || '').split('@')[0],
  isAdmin: access?.isAdmin === true,
});

/** Dossier du partenaire, refusé (404) s'il n'est pas à lui. */
export const loadOwnedDossier = async ({ quoteId, partnerId, actor }) => {
  const id = String(quoteId || '').trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) throw createHttpError('Devis introuvable.', 404);
  const ref = getFirebaseAdminDb().collection(PARTNER_DOSSIERS_COLLECTION).doc(id);
  const snapshot = await ref.get();
  const data = snapshot.exists ? snapshot.data() : null;
  if (!data || data.partnerId !== partnerId || (!actor.isAdmin && data.partnerUid !== actor.uid)) {
    throw createHttpError('Devis introuvable.', 404);
  }
  return { ref, data };
};

export const readQuoteState = (quote) => {
  if (!quote) return { exists: false, status: 'deleted' };
  const workflow = quote.signatureWorkflow || {};
  const status = normalizeQuoteSignatureStatus(workflow.status || quote.status);
  return {
    exists: true,
    status,
    quoteNumber: quote.quoteNumber || workflow.quoteNumber || null,
    sentAt: toIso(workflow.sentAt),
    viewedAt: toIso(workflow.viewedAt),
    signedAt: toIso(workflow.signedAt),
    refusedAt: toIso(workflow.refusedAt),
    // Le lien n'est utile au partenaire que tant que le client peut signer.
    signingUrl: ['sent', 'viewed'].includes(status) ? workflow.signingUrl || null : null,
    needsResend: workflow.needsResend === true,
    // Devis à variantes : celle que le client a choisie en signant.
    selectedVariantId: workflow.selectedVariantId || null,
  };
};

/* ─── Calcul complet d'une saisie ────────────────────────────────────────── */

/**
 * `specialPrices` : prix des teintes hors standard validés par SARANGE
 * (dossier existant, espace d'administration). Seule source de ces prix : la
 * saisie du navigateur n'en apporte jamais.
 */
const priceInput = async ({ partnerId, input, specialPrices = {} }) => {
  const client = sanitizePartnerClient(input?.client);
  const dossier = sanitizePartnerDossierInput(input?.dossier);
  dossier.volets = applySpecialPrices(dossier.volets, specialPrices);
  const details = sanitizePartnerQuoteDetails(
    input?.details,
    dossier.volets.map((volet) => volet.id)
  );

  // Extras fixés par le serveur, jamais par le navigateur : l'évacuation des
  // anciens volets et menuiseries (avec pose seulement), au poids comme au bureau.
  const evacuation =
    dossier.withPose && details.removeOldShutters
      ? computePartnerEvacuation({
          volets: dossier.volets,
          others: partnerProductWasteEntries(dossier.products, WASTE_FACTORS),
          kgPerM2: WASTE_FACTORS.volets,
          pricePerKg: WASTE_PRICE_PER_KG,
        })
      : null;
  dossier.extras =
    evacuation?.amountHt > 0
      ? [{ kind: PARTNER_EXTRA_KINDS.EVACUATION, label: 'Évacuation des anciens volets et menuiseries', amountHt: evacuation.amountHt }]
      : [];

  // Menuiseries et volets hors solaire : prix de l'application du bureau.
  const [tarif, model, products] = [
    getPartnerTarif(partnerId),
    await readPartnerModel(partnerId),
    await priceOfficeProducts(dossier.products),
  ];
  const result = computePartnerDossier({ tarif, model, dossier, products });
  return { client, dossier, details, evacuation, result, tarif, model };
};

/**
 * Calcul en direct pendant la saisie : exactement celui de l'enregistrement
 * (évacuation comprise), en vue partenaire.
 */
export const previewPartnerQuote = async ({ partnerId, decodedToken, access, quoteId = '', input }) => {
  const specialPrices = quoteId
    ? (await loadOwnedDossier({ quoteId, partnerId, actor: describeActor(decodedToken, access) })).data.specialPrices
    : {};
  const { evacuation, result } = await priceInput({ partnerId, input, specialPrices });
  return { pricing: toPartnerView(result), evacuation };
};

/* ─── Enregistrement ─────────────────────────────────────────────────────── */

/**
 * Crée ou met à jour le devis d'un dossier partenaire. Le contenu du devis
 * (lignes, prix, conditions) est TOUJOURS reconstruit ici depuis la saisie :
 * le navigateur ne fournit ni prix ni ligne.
 *
 * @returns {{quoteId, quote: {quoteNumber, quoteIssuedAt, payload}, pricing, canSend, issues}}
 */
export const savePartnerQuote = async ({ partnerId, decodedToken, access, quoteId = '', input }) => {
  const actor = describeActor(decodedToken, access);
  const db = getFirebaseAdminDb();

  // Devis existant : il doit appartenir au partenaire (404 sinon).
  const existingDossier = quoteId ? await loadOwnedDossier({ quoteId, partnerId, actor }) : null;
  const client = sanitizePartnerClient(input?.client);
  const clientIssues = getPartnerClientIssues(client);
  if (clientIssues.length) throw createHttpError(clientIssues[0], 400);

  // Chaque variante est chiffrée séparément, avec les mêmes règles ; une
  // seule variante = devis classique.
  const variantInputs = sanitizePartnerVariantsInput(input);
  const multi = variantInputs.length > 1;
  const built = [];
  for (const [index, variantInput] of variantInputs.entries()) {
    const name = multi ? partnerVariantName(variantInput, index) : '';
    const prefix = multi ? `${name} : ` : '';
    const { dossier, details, evacuation, result, tarif, model } = await priceInput({
      partnerId,
      input: { dossier: variantInput.dossier, details: variantInput.details },
      specialPrices: existingDossier?.data.specialPrices,
    });
    if (!result.internal.itemCount) throw createHttpError(`${prefix}ajoutez au moins un produit au devis.`, 400);
    const blocking = result.status.issues.find((issue) => SAVE_BLOCKING_CODES.has(issue.code));
    if (blocking) throw createHttpError(`${prefix}${blocking.message}`, 400);

    const pricing = toPartnerView(result);
    const cartItems = buildPartnerCartItems({ pricing, details, evacuation });
    const tvaRate = result.totals.vatRate;

    // Garde-fou : le devis doit retomber EXACTEMENT sur le calcul du moteur.
    const quoteTotals = computeQuoteTotals(cartItems, tvaRate);
    if (!pdfTotalsMatch(pricing, { totalHT: quoteTotals.totalHT, totalTTC: quoteTotals.totalTTC })) {
      console.error('[partner-quote] écart devis / moteur', {
        variant: variantInput.id,
        quote: [quoteTotals.totalHT, quoteTotals.totalTTC],
        engine: [pricing.totals.ht, pricing.totals.ttc],
      });
      throw createHttpError('Écart de calcul entre le devis et la grille : contactez SARANGE.', 500);
    }
    const fabricationPoseValid = getPaymentPlanValidation(
      buildPartnerQuoteSettings({ withPose: dossier.withPose }),
      quoteTotals,
      cartItems
    ).isValid;
    const quoteSettings = buildPartnerQuoteSettings({ withPose: dossier.withPose, fabricationPoseValid });
    built.push({
      id: variantInput.id,
      name,
      dossier,
      details,
      result,
      pricing,
      cartItems,
      tvaRate,
      quoteSettings,
      contractType: resolveContractType(cartItems, quoteSettings.contractTypeOverride),
      tarif,
      model,
    });
  }
  const [first] = built;
  const { dossier, details, result, tarif, model } = first;
  const pricing = first.pricing;
  const canSend = built.every((variant) => variant.pricing.status.canSend);
  const issues = built.flatMap((variant) =>
    variant.pricing.status.issues.map((issue) => (multi ? { ...issue, message: `${variant.name} : ${issue.message}` } : issue))
  );

  // Devis existant : il doit appartenir au partenaire et ne pas être signé.
  let quoteRef;
  let existingQuote = null;
  let ownerUid;
  if (quoteId) {
    ownerUid = existingDossier.data.ownerUid;
    quoteRef = db.doc(`users/${ownerUid}/quotes/${existingDossier.ref.id}`);
    const quoteSnapshot = await quoteRef.get();
    if (!quoteSnapshot.exists) {
      throw createHttpError('Ce devis a été supprimé par SARANGE : créez-en un nouveau.', 404);
    }
    existingQuote = quoteSnapshot.data();
    if (isQuoteSigned(existingQuote)) {
      throw createHttpError('Ce devis est signé : il ne peut plus être modifié.', 409);
    }
  } else {
    ownerUid = await resolveOwnerUid();
    quoteRef = db.collection(`users/${ownerUid}/quotes`).doc();
  }

  const buildRecord = (cgvSnapshot) =>
    buildQuoteDraftRecord({
      title: buildPartnerQuoteTitle(client),
      clientData: client,
      cartItems: first.cartItems,
      tvaRate: first.tvaRate,
      currentStep: 3,
      quoteSettings: first.quoteSettings,
      reference: '',
      ...(multi
        ? {
            variantsMode: true,
            variants: built.map((variant) => ({
              id: variant.id,
              name: variant.name,
              summary: '',
              cartItems: variant.cartItems,
              tvaRate: variant.tvaRate,
              quoteSettings: variant.quoteSettings,
            })),
            activeVariantId: first.id,
          }
        : {}),
      cgvSnapshot,
      status: 'draft',
    });

  let record = buildRecord(undefined);
  const payloadChanged = !existingQuote || !samePayload(existingQuote.payload, record.payload);
  // CGV figées avec le devis : reconstruites seulement quand son contenu change.
  const cgvSnapshot =
    !payloadChanged && existingQuote?.payload?.cgvSnapshot
      ? existingQuote.payload.cgvSnapshot
      : buildCgvSnapshot({
          clientType: client.clientType,
          generatedAt: new Date().toISOString(),
          insurance: DEFAULT_COMPANY_INSURANCE,
          entries: built.map((variant) => ({
            variantId: multi ? variant.id : 'mono',
            contractType: variant.contractType,
            taxRegime: resolveTaxRegime({ clientType: client.clientType, tvaRate: variant.tvaRate, contractType: variant.contractType }),
            quoteSettings: variant.quoteSettings,
            powerSupply: false,
          })),
        });
  record = buildRecord(cgvSnapshot || undefined);

  // Numéro : figé tant que le contenu ne change pas (même règle qu'au bureau).
  const existingNumber = existingQuote?.quoteNumber || existingQuote?.signatureWorkflow?.quoteNumber || '';
  const assignNumber = !existingNumber || payloadChanged;
  const issuedAt = new Date();
  const quoteNumber = assignNumber ? generateQuoteNumber(parisWallClock(issuedAt)) : existingNumber;
  const quoteIssuedAt = assignNumber ? issuedAt.toISOString() : existingQuote?.quoteIssuedAt || issuedAt.toISOString();

  // Devis déjà envoyé puis modifié : l'ancien lien de signature est désactivé,
  // le devis repart en brouillon et devra être renvoyé.
  const existingStatus = existingQuote
    ? normalizeQuoteSignatureStatus(existingQuote.signatureWorkflow?.status || existingQuote.status)
    : 'draft';
  const invalidate =
    payloadChanged &&
    Boolean(existingQuote?.signatureWorkflow?.sessionId) &&
    ['sent', 'viewed', 'refused', 'expired'].includes(existingStatus);

  const partnerRef = {
    source: PARTNER_QUOTE_SOURCE,
    partnerId,
    partnerUid: existingDossier?.data.partnerUid || actor.uid,
    partnerName: existingDossier?.data.partnerName || actor.name,
    partnerEmail: existingDossier?.data.partnerEmail || actor.email,
  };

  // Devis repassé à une seule variante (variantsMode: false explicite) : les
  // champs de variantes restés en base sont retirés, sinon l'écriture en
  // fusion les garde et le devis reparaît avec ses anciennes variantes.
  const payloadDeletions = existingQuote
    ? partnerPayloadDeletions({ existingQuote, input, payload: record.payload, deleteMarker: FieldValue.delete() })
    : {};

  const quoteDocument = {
    ...record,
    ...(Object.keys(payloadDeletions).length ? { payload: { ...record.payload, ...payloadDeletions } } : {}),
    status: invalidate ? 'draft' : existingQuote?.status || 'draft',
    quoteNumber,
    quoteIssuedAt,
    partnerQuote: partnerRef,
    updatedAt: FieldValue.serverTimestamp(),
    ...(existingQuote ? {} : { createdAt: FieldValue.serverTimestamp() }),
    ...(invalidate
      ? {
          signatureWorkflow: {
            ...existingQuote.signatureWorkflow,
            status: 'draft',
            sessionId: null,
            deliveryMode: null,
            signingUrl: null,
            originalPdfPath: null,
            originalFilename: null,
            signedPdfPath: null,
            signedFilename: null,
            signedPdfAvailable: false,
            viewedAt: null,
            signedAt: null,
            refusedAt: null,
            expiredAt: null,
            sentAt: null,
            needsResend: true,
            invalidReason: 'quote-updated',
            invalidatedAt: FieldValue.serverTimestamp(),
            lastKnownStatus: existingStatus,
          },
        }
      : {}),
  };

  const dossierDocument = {
    ...partnerRef,
    ownerUid,
    quoteId: quoteRef.id,
    quoteNumber,
    clientName: [client.prenom, client.nom].filter(Boolean).join(' '),
    clientEmail: client.email || null,
    clientCity: client.ville || null,
    client,
    input: { dossier: { ...dossier, extras: [] }, details },
    pricing,
    // Variantes : la saisie et le calcul de chacune (la première est aussi
    // recopiée à la racine). La variante signée fait foi (pickPartnerVariant).
    variants: multi
      ? built.map((variant) => ({
          id: variant.id,
          name: variant.name,
          input: { dossier: { ...variant.dossier, extras: [] }, details: variant.details },
          pricing: variant.pricing,
          internal: variant.result.internal,
          totals: variant.pricing.totals,
          partnerAmount: variant.pricing.partner.amount,
          withPose: variant.dossier.withPose,
          voletCount: variant.result.internal.voletCount,
          productCount: variant.result.internal.productCount,
          canSend: variant.pricing.status.canSend,
        }))
      : FieldValue.delete(),
    // Répartition complète : lue par l'administration uniquement, jamais
    // renvoyée à un compte partenaire.
    internal: result.internal,
    modelVersion: model.version || null,
    tarifVersion: tarif.version || null,
    withPose: dossier.withPose,
    voletCount: result.internal.voletCount,
    productCount: result.internal.productCount,
    totals: pricing.totals,
    partnerAmount: pricing.partner.amount,
    canSend,
    issues,
    updatedAt: FieldValue.serverTimestamp(),
    ...(existingDossier ? {} : { createdAt: FieldValue.serverTimestamp() }),
  };

  const batch = db.batch();
  batch.set(quoteRef, withoutUndefined(quoteDocument), { merge: Boolean(existingQuote) });
  batch.set(db.collection(PARTNER_DOSSIERS_COLLECTION).doc(quoteRef.id), withoutUndefined(dossierDocument), { merge: true });
  await batch.commit();

  return {
    quoteId: quoteRef.id,
    quote: { quoteNumber, quoteIssuedAt, payload: record.payload },
    pricing,
    canSend,
    issues,
    sendIssues: getPartnerClientIssues(client, { forSending: true }),
    state: readQuoteState({
      status: quoteDocument.status,
      quoteNumber,
      signatureWorkflow: invalidate ? { status: 'draft', needsResend: true } : existingQuote?.signatureWorkflow,
    }),
  };
};

/* ─── Lecture ────────────────────────────────────────────────────────────── */

/** Données publiques de la grille utiles à l'écran de saisie. */
export const getPartnerCatalog = (partnerId) => {
  const tarif = getPartnerTarif(partnerId);
  const vatSupply = Number(tarif.vatSupply) || 0.2;
  return {
    version: tarif.version,
    accessories: (tarif.accessories || []).map((entry) => ({
      id: entry.id,
      label: entry.label,
      publicTtc: entry.publicTtc,
      publicHt: Math.round((entry.publicTtc / (1 + vatSupply)) * 100) / 100,
    })),
    poseTiers: tarif.poseTiers || [],
    bounds: getTariffBounds(tarif),
  };
};

/** Les devis du partenaire (tous ceux du partenaire pour un administrateur). */
export const listPartnerQuotes = async ({ partnerId, decodedToken, access }) => {
  const actor = describeActor(decodedToken, access);
  const db = getFirebaseAdminDb();
  const collection = db.collection(PARTNER_DOSSIERS_COLLECTION);
  // Un seul filtre d'égalité : aucun index composite à créer ; tri en mémoire.
  const snapshot = actor.isAdmin
    ? await collection.where('partnerId', '==', partnerId).get()
    : await collection.where('partnerUid', '==', actor.uid).get();
  const dossiers = snapshot.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((dossier) => dossier.partnerId === partnerId);

  const quoteRefs = dossiers.map((dossier) => db.doc(`users/${dossier.ownerUid}/quotes/${dossier.id}`));
  const quotes = quoteRefs.length ? await db.getAll(...quoteRefs) : [];
  const quoteById = new Map(quotes.map((doc) => [doc.id, doc.exists ? doc.data() : null]));

  return dossiers
    .map((dossier) => ({ dossier, state: readQuoteState(quoteById.get(dossier.id)) }))
    // Devis supprimé (par le partenaire ou au bureau) : retiré de la liste ;
    // il y revient si SARANGE le restaure depuis la corbeille.
    .filter(({ state }) => state.exists)
    .map(({ dossier, state }) => {
      // Montants de la variante signée (sinon de la première).
      const variant = pickPartnerVariant(dossier, state.selectedVariantId);
      const variantCount = Array.isArray(dossier.variants) ? dossier.variants.length : 1;
      return {
        quoteId: dossier.id,
        quoteNumber: state.quoteNumber || dossier.quoteNumber || null,
        clientName: dossier.clientName || '',
        clientCity: dossier.clientCity || '',
        clientEmail: dossier.client?.email || '',
        clientPhone: dossier.client?.telephone || '',
        reminderCount: Number(dossier.reminderCount || 0),
        lastReminderAt: toIso(dossier.lastReminder?.at),
        commissionPaidAt: toIso(dossier.commissionPaidAt),
        followUp: dossier.followUp || {},
        photoCount: Array.isArray(dossier.photos) ? dossier.photos.length : 0,
        withPose: variant.withPose === true,
        voletCount: variant.voletCount || 0,
        productCount: variant.productCount || 0,
        totalHt: variant.totals?.ht || 0,
        totalTtc: variant.totals?.ttc || 0,
        partnerAmount: variant.partnerAmount || 0,
        variantCount,
        variantName: variantCount > 1 ? variant.name || '' : '',
        canSend: dossier.canSend === true,
        ...(actor.isAdmin ? { partnerName: dossier.partnerName || '' } : {}),
        ...state,
        updatedAt: toIso(dossier.updatedAt),
        createdAt: toIso(dossier.createdAt),
      };
    })
    .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
};

/** Un devis du partenaire, pour le rouvrir : sa saisie et son état. */
export const getPartnerQuote = async ({ partnerId, decodedToken, access, quoteId }) => {
  const actor = describeActor(decodedToken, access);
  const { ref, data } = await loadOwnedDossier({ quoteId, partnerId, actor });
  const quoteSnapshot = await getFirebaseAdminDb().doc(`users/${data.ownerUid}/quotes/${ref.id}`).get();
  return {
    quoteId: ref.id,
    client: data.client || {},
    input: data.input || {},
    pricing: data.pricing || null,
    // Saisie de chaque variante (absente pour un devis sans variantes).
    variants: Array.isArray(data.variants)
      ? data.variants.map((variant) => ({ id: variant.id, name: variant.name || '', input: variant.input || {} }))
      : null,
    followUp: data.followUp || {},
    ...readQuoteState(quoteSnapshot.exists ? quoteSnapshot.data() : null),
  };
};

/* ─── Envoi ──────────────────────────────────────────────────────────────── */

/** Morceau de PDF téléversé dans la zone de transit DU partenaire. */
export const stagePartnerQuotePdfChunk = async ({ decodedToken, body }) =>
  stageQuoteDeliveryPdfChunk({
    userId: decodedToken.uid,
    uploadId: body?.uploadId,
    chunkIndex: body?.chunkIndex,
    totalChunks: body?.totalChunks,
    chunkBase64: body?.chunkBase64,
  });

/**
 * Envoi pour signature par lien e-mail, depuis l'adresse SARANGE, au nom du
 * conseiller (réponse au conseiller, copie au conseiller et à SARANGE).
 * Le PDF a été généré par le navigateur depuis le devis enregistré : ses
 * totaux et son numéro sont recontrôlés ici.
 */
/**
 * Variantes envoyées par le navigateur (PDF signable de chacune) recoupées
 * avec le dossier : mêmes variantes, dans le même ordre, mêmes totaux.
 * Nom, TVA et réglages viennent du devis enregistré, jamais du navigateur.
 */
const checkSentVariants = ({ data, quote, variants }) => {
  const stored = Array.isArray(data.variants) ? data.variants : [];
  if (stored.length < 2) return undefined;
  const sent = Array.isArray(variants) ? variants : [];
  const payloadVariants = Array.isArray(quote.payload?.variants) ? quote.payload.variants : [];
  if (sent.length !== stored.length) throw createHttpError('Le PDF des variantes est incomplet : réessayez.', 409);
  return stored.map((variant, index) => {
    const entry = sent[index] || {};
    const source = payloadVariants.find((candidate) => candidate.id === variant.id);
    if (entry.id !== variant.id || !source || !pdfTotalsMatch(variant.pricing, entry)) {
      throw createHttpError('Le PDF ne correspond pas au devis enregistré : réessayez.', 409);
    }
    return {
      id: variant.id,
      name: variant.name,
      totalHT: variant.totals?.ht || 0,
      totalTTC: variant.totals?.ttc || 0,
      paymentMilestones: entry.paymentMilestones || null,
      tvaRate: source.tvaRate,
      quoteSettings: source.quoteSettings,
      hasMeasurementVisit: variant.withPose === true,
      panelSelections: [],
      filename: String(entry.filename || ''),
      signatureAnchors: entry.signatureAnchors || null,
      pdfUploadId: String(entry.pdfUploadId || ''),
    };
  });
};

export const sendPartnerQuote = async ({ partnerId, decodedToken, access, quoteId, pdfUploadId, pdfInfo, variants, message = '' }) => {
  const actor = describeActor(decodedToken, access);
  const { ref, data } = await loadOwnedDossier({ quoteId, partnerId, actor });

  if (!data.canSend) {
    const issue = (data.issues || []).find((entry) => entry.code === 'price-pending') || data.issues?.[0];
    throw createHttpError(issue?.message || 'Ce devis ne peut pas encore être envoyé.', 400);
  }
  const sendIssues = getPartnerClientIssues(data.client, { forSending: true });
  if (sendIssues.length) throw createHttpError(sendIssues[0], 400);

  const quoteRef = getFirebaseAdminDb().doc(`users/${data.ownerUid}/quotes/${ref.id}`);
  const quoteSnapshot = await quoteRef.get();
  if (!quoteSnapshot.exists) throw createHttpError('Ce devis a été supprimé par SARANGE.', 404);
  const quote = quoteSnapshot.data();
  if (String(pdfInfo?.quoteNumber || '') !== String(quote.quoteNumber || '')) {
    throw createHttpError('Le devis a changé depuis la création du PDF : réessayez.', 409);
  }
  if (!pdfTotalsMatch(data.pricing, pdfInfo)) {
    throw createHttpError('Le PDF ne correspond pas au devis enregistré : réessayez.', 409);
  }
  const sentVariants = checkSentVariants({ data, quote, variants });

  // Personnalisation : nom affiché et téléphone du profil du partenaire, et
  // message d'introduction saisi à l'envoi (sinon celui du profil, sinon le
  // message par défaut des devis partenaires).
  const profile = await readPartnerProfile(data.partnerUid);
  const customMessage = sanitizePartnerDeliveryMessage(message) || profile.message || '';

  const result = await createAndSendQuoteDelivery({
    userId: data.ownerUid,
    stagingUserId: actor.uid,
    quoteId: ref.id,
    deliveryMode: 'signature',
    pdfUploadId,
    pdfInfo,
    ...(sentVariants ? { variants: sentVariants } : {}),
    customMessage,
    partner: {
      id: partnerId,
      name: profile.displayName || data.partnerName,
      email: data.partnerEmail,
      ...(profile.phone ? { phone: profile.phone } : {}),
    },
  });

  await ref.set({ lastSentAt: FieldValue.serverTimestamp() }, { merge: true });
  const sent = await quoteRef.get();
  return { ok: result?.ok === true, ...readQuoteState(sent.data()) };
};

/* ─── Relance, suppression ───────────────────────────────────────────────── */

/**
 * Relance du client (mêmes e-mails que les relances du bureau, au nom du
 * conseiller) : seulement un devis envoyé, ni signé ni refusé.
 */
export const remindPartnerQuote = async ({ partnerId, decodedToken, access, quoteId, level }) => {
  const actor = describeActor(decodedToken, access);
  const { ref, data } = await loadOwnedDossier({ quoteId, partnerId, actor });
  const reminderLevel = Number(level);
  if (![1, 2, 3].includes(reminderLevel)) throw createHttpError('Niveau de relance invalide.', 400);

  const quoteSnapshot = await getFirebaseAdminDb().doc(`users/${data.ownerUid}/quotes/${ref.id}`).get();
  if (!quoteSnapshot.exists) throw createHttpError('Ce devis a été supprimé.', 404);
  const state = readQuoteState(quoteSnapshot.data());
  const sessionId = quoteSnapshot.data()?.signatureWorkflow?.sessionId;
  if (!sessionId || !['sent', 'viewed', 'expired'].includes(state.status)) {
    throw createHttpError('Seul un devis envoyé, pas encore signé, peut être relancé.', 409);
  }

  await sendQuoteSignatureReminder({ sessionId, reminderLevel });
  await ref.set(
    {
      reminderCount: FieldValue.increment(1),
      lastReminder: { level: reminderLevel, at: FieldValue.serverTimestamp(), by: actor.email },
    },
    { merge: true }
  );
  const after = await ref.get();
  return {
    ok: true,
    reminderCount: Number(after.data()?.reminderCount || 0),
    lastReminderAt: toIso(after.data()?.lastReminder?.at),
  };
};

/**
 * Copie d'un devis du partenaire (même client, mêmes produits) : nouveau
 * devis en brouillon, nouveau numéro, recalculé au tarif du jour. Utile pour
 * repartir d'un devis signé ou proposer une variante.
 */
export const duplicatePartnerQuote = async ({ partnerId, decodedToken, access, quoteId }) => {
  const actor = describeActor(decodedToken, access);
  const { data } = await loadOwnedDossier({ quoteId, partnerId, actor });
  // Les prix de teinte hors standard validés restent attachés au devis
  // d'origine : la copie repart en « prix en attente » pour ces volets.
  return savePartnerQuote({ partnerId, decodedToken, access, quoteId: '', input: storedPartnerInput(data) });
};

const TRASH_RETENTION_DAYS = 30;

/**
 * Suppression par le partenaire : le devis part dans la corbeille du bureau
 * (`quotes_corbeille`, 30 jours, même format que « Mes devis » : SARANGE peut
 * le restaurer), son lien de signature cesse de fonctionner. Un devis signé
 * ne se supprime pas. Le dossier partenaire est gardé (historique).
 */
export const deletePartnerQuote = async ({ partnerId, decodedToken, access, quoteId }) => {
  const actor = describeActor(decodedToken, access);
  const { ref, data } = await loadOwnedDossier({ quoteId, partnerId, actor });
  const db = getFirebaseAdminDb();
  const quoteRef = db.doc(`users/${data.ownerUid}/quotes/${ref.id}`);
  const trashRef = db.doc(`users/${data.ownerUid}/quotes_corbeille/${ref.id}`);

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(quoteRef);
    if (snapshot.exists) {
      const quote = snapshot.data();
      if (isQuoteSigned(quote) || readQuoteState(quote).status === 'signed') {
        throw createHttpError('Un devis signé ne peut pas être supprimé. Contactez SARANGE.', 409);
      }
      const deletedAt = new Date();
      const expiresAt = new Date(deletedAt);
      expiresAt.setDate(expiresAt.getDate() + TRASH_RETENTION_DAYS);
      transaction.set(trashRef, {
        ...quote,
        deletedAt: deletedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        deletedBy: actor.email,
      });
      transaction.delete(quoteRef);
    }
    transaction.set(
      ref,
      { deletedAt: FieldValue.serverTimestamp(), deletedBy: actor.email, updatedAt: FieldValue.serverTimestamp() },
      { merge: true }
    );
  });
  return { ok: true };
};

/* ─── Profil (personnalisation des e-mails) ──────────────────────────────── */

export const PARTNER_PROFILES_COLLECTION = 'partnerProfiles';

const readPartnerProfile = async (uid) => {
  if (!uid) return sanitizePartnerProfile({});
  const snapshot = await getFirebaseAdminDb().collection(PARTNER_PROFILES_COLLECTION).doc(String(uid)).get();
  return sanitizePartnerProfile(snapshot.exists ? snapshot.data() : {});
};

/** Profil du compte connecté, avec le nom par défaut (compte Google) et le message par défaut. */
export const getPartnerProfile = async ({ decodedToken, access }) => {
  const actor = describeActor(decodedToken, access);
  const profile = await readPartnerProfile(actor.uid);
  return {
    profile,
    defaults: {
      displayName: actor.name,
      message: buildPartnerDefaultDeliveryMessage({ withSignatureLink: true }),
    },
  };
};

export const savePartnerProfile = async ({ decodedToken, access, profile: raw }) => {
  const actor = describeActor(decodedToken, access);
  const profile = sanitizePartnerProfile(raw);
  // Le message identique au message par défaut n'est pas figé dans le profil.
  if (profile.message === buildPartnerDefaultDeliveryMessage({ withSignatureLink: true })) profile.message = '';
  await getFirebaseAdminDb()
    .collection(PARTNER_PROFILES_COLLECTION)
    .doc(actor.uid)
    .set({ ...profile, email: actor.email, updatedAt: FieldValue.serverTimestamp() });
  return getPartnerProfile({ decodedToken, access });
};
