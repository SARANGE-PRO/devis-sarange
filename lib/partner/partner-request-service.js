import 'server-only';

import { FieldValue } from 'firebase-admin/firestore';

import { getFirebaseAdminDb, resolveSiteLeadsOwnerUid } from '@/lib/firebase/admin';
import { getQuoteSignatureDocument, sendPartnerRequestNotification } from '@/lib/quote-signature-service';
import { describeActor, readQuoteState, toIso } from '@/lib/partner/partner-quote-service';
import {
  PARTNER_REQUEST_DEFAULT_RATE,
  PARTNER_REQUEST_STATUSES,
  computePartnerRequestCommission,
  describePartnerOfficeQuote,
  getPartnerRequestIssues,
  resolvePartnerOfficeAmounts,
  sanitizePartnerRequestInput,
} from '@/lib/partner/partner-request.mjs';

/**
 * Demandes de devis complémentaire (collection serveur `partnerRequests`,
 * aucune règle Firestore) : créées par le partenaire, chiffrées par SARANGE
 * au bureau, puis rattachées au devis du bureau par son numéro. La commission
 * du partenaire se calcule sur le HT de ce devis une fois signé.
 */

export const PARTNER_REQUESTS_COLLECTION = 'partnerRequests';
// Sessions d'envoi des devis (écrites par le service de signature, lues ici seulement).
const SIGNATURE_SESSIONS_COLLECTION = 'quoteSignatureSessions';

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

/** Devis du bureau rattaché et session d'envoi au client, lus à neuf et sans effet : { quote, session }. */
const readLinkedQuotes = async (requests) => {
  const db = getFirebaseAdminDb();
  const readAll = async (paths) => {
    const unique = [...new Set(paths)];
    const snapshots = unique.length ? await db.getAll(...unique.map((path) => db.doc(path))) : [];
    return new Map(snapshots.map((doc) => [doc.ref.path, doc.exists ? doc.data() : null]));
  };
  const quotePath = ({ linkedQuote } = {}) =>
    linkedQuote?.ownerUid && linkedQuote?.quoteId ? `users/${linkedQuote.ownerUid}/quotes/${linkedQuote.quoteId}` : '';
  const sessionPath = (quote) =>
    quote?.signatureWorkflow?.sessionId ? `${SIGNATURE_SESSIONS_COLLECTION}/${quote.signatureWorkflow.sessionId}` : '';

  const quotes = await readAll(requests.map(quotePath).filter(Boolean));
  const sessions = await readAll([...quotes.values()].map(sessionPath).filter(Boolean));
  return (request) => {
    const quote = quotes.get(quotePath(request)) || null;
    return { quote, session: sessions.get(sessionPath(quote)) || null };
  };
};

/** Vue d'une demande ; `forAdmin` ajoute la note interne de SARANGE. */
const describeRequest = (request, { quote: linkedQuote, session }, { forAdmin = false } = {}) => {
  const state = linkedQuote ? readQuoteState(linkedQuote) : null;
  const signed = state?.status === 'signed';
  // Montants du devis reçu par le client, jamais recalculés ici : le catalogue du bureau n'y est pas appliqué.
  const amounts = resolvePartnerOfficeAmounts({ quote: linkedQuote, session, state });
  const commission = computePartnerRequestCommission({
    baseHt: request.commissionBaseHt ?? amounts.baseHt,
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
      options: amounts.options,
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
  const { quote } = (await readLinkedQuotes([data]))(data);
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
