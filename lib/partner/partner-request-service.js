import 'server-only';

import { FieldValue } from 'firebase-admin/firestore';

import { getFirebaseAdminDb, resolveSiteLeadsOwnerUid } from '@/lib/firebase/admin';
import { resolveQuoteVariantSource } from '@/lib/line-nature.mjs';
import { computeQuoteTotals } from '@/lib/quote-totals.mjs';
import { getQuoteSignatureDocument, sendPartnerRequestNotification } from '@/lib/quote-signature-service';
import { describeActor, readQuoteState, toIso } from '@/lib/partner/partner-quote-service';
import {
  PARTNER_REQUEST_DEFAULT_RATE,
  PARTNER_REQUEST_STATUSES,
  computePartnerRequestCommission,
  describePartnerOfficeQuote,
  getPartnerRequestIssues,
  sanitizePartnerRequestInput,
} from '@/lib/partner/partner-request.mjs';

/**
 * Demandes de devis complémentaire (collection serveur `partnerRequests`,
 * aucune règle Firestore) : créées par le partenaire, chiffrées par SARANGE
 * au bureau, puis rattachées au devis du bureau par son numéro. La commission
 * du partenaire se calcule sur le HT de ce devis une fois signé.
 */

export const PARTNER_REQUESTS_COLLECTION = 'partnerRequests';

const createHttpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

const requestRef = (requestId) => {
  const id = String(requestId || '').trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) throw createHttpError('Demande introuvable.', 404);
  return getFirebaseAdminDb().collection(PARTNER_REQUESTS_COLLECTION).doc(id);
};

/** Demande du partenaire (ou de tout partenaire pour un administrateur), sinon 404. */
export const loadOwnedRequest = async ({ requestId, partnerId, actor }) => {
  const ref = requestRef(requestId);
  const snapshot = await ref.get();
  const data = snapshot.exists ? snapshot.data() : null;
  if (!data || data.partnerId !== partnerId || (!actor.isAdmin && data.partnerUid !== actor.uid)) {
    throw createHttpError('Demande introuvable.', 404);
  }
  return { ref, data };
};

const clientName = (client = {}) => [client.prenom, client.nom].filter(Boolean).join(' ');

/** Devis du bureau rattaché : état de signature et HT, lus à neuf. */
const readLinkedQuotes = async (requests) => {
  const db = getFirebaseAdminDb();
  const linked = requests.filter((request) => request.linkedQuote?.ownerUid && request.linkedQuote?.quoteId);
  const snapshots = linked.length
    ? await db.getAll(...linked.map((request) => db.doc(`users/${request.linkedQuote.ownerUid}/quotes/${request.linkedQuote.quoteId}`)))
    : [];
  const byPath = new Map(snapshots.map((doc) => [doc.ref.path, doc.exists ? doc.data() : null]));
  return (request) =>
    request.linkedQuote ? byPath.get(`users/${request.linkedQuote.ownerUid}/quotes/${request.linkedQuote.quoteId}`) || null : null;
};

/** HT du devis du bureau : la variante signée si le client en a choisi une. */
const quoteTotalHt = (quote) => {
  if (!quote) return 0;
  try {
    const source = resolveQuoteVariantSource(quote);
    return computeQuoteTotals(source.cartItems, source.tvaRate).totalHT || 0;
  } catch {
    return 0;
  }
};

/** Ce que le client peut signer : une ligne par variante (une seule sans variantes). */
const quoteOptions = (quote) => {
  const payload = quote?.payload || {};
  const variants =
    payload.variantsMode === true && Array.isArray(payload.variants) && payload.variants.length
      ? payload.variants
      : [{ id: '', name: '', cartItems: payload.cartItems, tvaRate: payload.tvaRate }];
  try {
    return variants.map((variant) => {
      const totals = computeQuoteTotals(Array.isArray(variant?.cartItems) ? variant.cartItems : [], variant?.tvaRate);
      return { id: variant?.id, name: variant?.name, totalHt: totals.totalHT, totalTtc: totals.totalTTC };
    });
  } catch {
    return [];
  }
};

/** Vue d'une demande ; `forAdmin` ajoute la note interne de SARANGE. */
const describeRequest = (request, linkedQuote, { forAdmin = false } = {}) => {
  const state = linkedQuote ? readQuoteState(linkedQuote) : null;
  const signed = state?.status === 'signed';
  const commission = computePartnerRequestCommission({
    baseHt: request.commissionBaseHt ?? quoteTotalHt(linkedQuote),
    rate: request.commissionRate ?? PARTNER_REQUEST_DEFAULT_RATE,
  });
  const status = signed ? 'signed' : PARTNER_REQUEST_STATUSES[request.status] ? request.status : 'new';
  return {
    requestId: request.id,
    status,
    client: request.client || {},
    clientName: clientName(request.client),
    product: request.product || '',
    description: request.description || '',
    withPose: request.withPose === true,
    partnerName: request.partnerName || '',
    linkedQuoteNumber: state?.quoteNumber || request.linkedQuote?.quoteNumber || null,
    linkedQuoteStatus: state?.status || null,
    signedAt: signed ? state.signedAt : null,
    commission,
    officeQuote: describePartnerOfficeQuote({
      state,
      options: linkedQuote ? quoteOptions(linkedQuote) : [],
      rate: commission.rate,
      baseHt: request.commissionBaseHt ?? null,
    }),
    commissionPaidAt: toIso(request.commissionPaidAt),
    photoCount: Array.isArray(request.photos) ? request.photos.length : 0,
    createdAt: toIso(request.createdAt),
    updatedAt: toIso(request.updatedAt),
    ...(forAdmin ? { adminNote: request.adminNote || '', commissionBaseOverridden: request.commissionBaseHt != null } : {}),
  };
};

/* ─── Partenaire ─────────────────────────────────────────────────────────── */

export const createPartnerRequest = async ({ partnerId, decodedToken, access, input }) => {
  const actor = describeActor(decodedToken, access);
  const request = sanitizePartnerRequestInput(input);
  const issues = getPartnerRequestIssues(request);
  if (issues.length) throw createHttpError(issues[0], 400);

  const ref = getFirebaseAdminDb().collection(PARTNER_REQUESTS_COLLECTION).doc();
  await ref.set({
    ...request,
    partnerId,
    partnerUid: actor.uid,
    partnerName: actor.name,
    partnerEmail: actor.email,
    status: 'new',
    commissionRate: PARTNER_REQUEST_DEFAULT_RATE,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  try {
    await sendPartnerRequestNotification({
      subject: `🧾 Devis complémentaire demandé par ${actor.name} : ${request.product}`,
      intro: `${actor.name} demande un devis complémentaire à SARANGE. Faites le devis au bureau, puis rattachez-le à la demande dans l'administration partenaires.`,
      replyTo: actor.email,
      rows: [
        ['Client', clientName(request.client)],
        ['Contact', [request.client.telephone, request.client.email].filter(Boolean).join(' · ')],
        ['Adresse', [request.client.adresse, request.client.ville].filter(Boolean).join(', ')],
        ['Produit', request.product],
        ['Pose', request.withPose ? 'Oui' : 'Non'],
        ['Détail', request.description],
      ].filter(([, value]) => value),
    });
  } catch (error) {
    console.error('[partner-request] notification SARANGE impossible', error);
  }
  return { requestId: ref.id };
};

/** Demandes du partenaire (toutes celles du partenaire pour un administrateur). */
export const listPartnerRequests = async ({ partnerId, decodedToken, access, forAdmin = false }) => {
  const actor = describeActor(decodedToken, access);
  const collection = getFirebaseAdminDb().collection(PARTNER_REQUESTS_COLLECTION);
  const snapshot =
    actor.isAdmin || forAdmin
      ? await collection.where('partnerId', '==', partnerId).get()
      : await collection.where('partnerUid', '==', actor.uid).get();
  const requests = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })).filter((request) => request.partnerId === partnerId);
  const linkedOf = await readLinkedQuotes(requests);
  return requests
    .map((request) => describeRequest(request, linkedOf(request), { forAdmin }))
    .sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')));
};

/**
 * PDF du devis du bureau rattaché à la demande : celui que le client a reçu,
 * ou l'exemplaire signé. Lecture seule : le lien de signature du client n'est
 * pas transmis et le devis n'est pas marqué « consulté ».
 */
export const readPartnerRequestDocument = async ({ partnerId, decodedToken, access, requestId }) => {
  const actor = describeActor(decodedToken, access);
  const { data } = await loadOwnedRequest({ requestId, partnerId, actor });
  const quote = (await readLinkedQuotes([data]))(data);
  const sessionId = quote?.signatureWorkflow?.sessionId;
  if (!sessionId || !describePartnerOfficeQuote({ state: readQuoteState(quote) })) {
    throw createHttpError("SARANGE n'a pas encore envoyé ce devis.", 404);
  }
  return getQuoteSignatureDocument(sessionId, readQuoteState(quote).status === 'signed' ? 'signed' : 'original');
};

/* ─── Administration ─────────────────────────────────────────────────────── */

/**
 * Mise à jour par SARANGE : statut, note interne, taux et base de commission,
 * rattachement du devis du bureau par son numéro (`linkQuoteNumber`, vide =
 * détacher), commission payée.
 */
export const updatePartnerRequestAsAdmin = async ({ partnerId, decodedToken, access, requestId, changes = {} }) => {
  const actor = describeActor(decodedToken, access);
  if (!actor.isAdmin) throw createHttpError('Réservé aux administrateurs.', 403);
  const { ref } = await loadOwnedRequest({ requestId, partnerId, actor });
  const update = { updatedAt: FieldValue.serverTimestamp() };

  if (changes.status !== undefined) {
    if (!PARTNER_REQUEST_STATUSES[changes.status] || changes.status === 'signed') throw createHttpError('Statut invalide.', 400);
    update.status = changes.status;
  }
  if (changes.adminNote !== undefined) update.adminNote = String(changes.adminNote || '').slice(0, 1000);
  if (changes.commissionRate !== undefined) {
    const rate = Number(changes.commissionRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 0.5) throw createHttpError('Taux de commission invalide (0 à 50 %).', 400);
    update.commissionRate = rate;
  }
  if (changes.commissionBaseHt !== undefined) {
    const base = changes.commissionBaseHt === null || changes.commissionBaseHt === '' ? null : Number(changes.commissionBaseHt);
    if (base !== null && (!Number.isFinite(base) || base < 0 || base > 1000000)) throw createHttpError('Base HT invalide.', 400);
    update.commissionBaseHt = base === null ? FieldValue.delete() : Math.round(base * 100) / 100;
  }
  if (changes.commissionPaid !== undefined) {
    update.commissionPaidAt = changes.commissionPaid ? FieldValue.serverTimestamp() : null;
  }
  if (changes.linkQuoteNumber !== undefined) {
    const number = String(changes.linkQuoteNumber || '').trim().toUpperCase();
    if (!number) {
      update.linkedQuote = FieldValue.delete();
    } else {
      const ownerUid = await resolveSiteLeadsOwnerUid();
      const found = ownerUid
        ? await getFirebaseAdminDb().collection(`users/${ownerUid}/quotes`).where('quoteNumber', '==', number).limit(1).get()
        : null;
      if (!found || found.empty) throw createHttpError(`Aucun devis ${number} dans « Mes devis ».`, 404);
      update.linkedQuote = { ownerUid, quoteId: found.docs[0].id, quoteNumber: number };
      if (!changes.status) update.status = 'quoted';
    }
  }

  await ref.set(update, { merge: true });
  return { ok: true };
};
