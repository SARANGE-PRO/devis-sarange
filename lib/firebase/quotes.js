import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { getFirebaseDb } from '@/lib/firebase/client';
import { createIncrementalSerializer, describeSnapshot } from '@/lib/firebase/snapshot-cache.mjs';
import { resolveIssuanceDate } from '@/lib/quote-issue-date.mjs';
import { getCurrentCataloguePayload } from '@/lib/catalogue-cloud';
import {
  buildQuoteDraftRecord,
  normalizeQuotePayload,
  removeUndefinedDeep,
  resolveStoredQuoteTotals,
} from '@/lib/quote-cloud';
import {
  generateQuoteNumber,
  isQuoteSigned,
  normalizeQuoteSignatureStatus,
} from '@/lib/quote-signature';
import { abandonedVariantFieldsToPurge, staleRootFieldsToPurge } from '@/lib/stale-root-fields.mjs';

const isDraftSaveStatus = (status) => !status || normalizeQuoteSignatureStatus(status) === 'draft';

export const SIGNED_QUOTE_LOCKED_MESSAGE =
  'Ce devis est signé : il ne peut plus être modifié. Dupliquez-le pour en faire une nouvelle version.';

const getQuotesCollection = (userId) => {
  const db = getFirebaseDb();
  if (!db) throw new Error('Firebase n’est pas configuré.');
  if (!userId) throw new Error('Utilisateur manquant.');
  return collection(db, 'users', userId, 'quotes');
};

const getQuoteDocument = (userId, quoteId) => doc(getQuotesCollection(userId), quoteId);

// Corbeille : collection séparée (même principe que commandes_corbeille dans
// sarange-suivi) plutôt qu'un simple flag sur le devis — un devis en corbeille
// disparaît ainsi naturellement de subscribeToUserQuotes sans logique de filtre.
const TRASH_RETENTION_DAYS = 30;

const getQuotesTrashCollection = (userId) => {
  const db = getFirebaseDb();
  if (!db) throw new Error('Firebase n’est pas configuré.');
  if (!userId) throw new Error('Utilisateur manquant.');
  return collection(db, 'users', userId, 'quotes_corbeille');
};

const getTrashDocument = (userId, quoteId) => doc(getQuotesTrashCollection(userId), quoteId);

const getTrashExpiry = (deletedAt) => {
  const expiresAt = new Date(deletedAt);
  expiresAt.setDate(expiresAt.getDate() + TRASH_RETENTION_DAYS);
  return expiresAt.toISOString();
};

const serializeQuoteSnapshot = (snapshot) => {
  if (!snapshot?.exists()) return null;

  const data = snapshot.data();
  const payload = normalizeQuotePayload(data?.payload);
  return {
    id: snapshot.id,
    ...data,
    // Anciens devis : totaux stockés hors commission, corrigés à la lecture.
    ...resolveStoredQuoteTotals(data, payload),
    payload,
  };
};

// Sérialisation CANONIQUE pour comparer deux payloads « à contenu égal » :
//  • clés triées en profondeur → insensible à l'ordre des clés (Firestore renvoie
//    les objets dans un ordre différent de l'état mémoire, ce qui faisait diverger
//    JSON.stringify et déclenchait une invalidation de signature à tort) ;
//  • `customImage` exclu → asset d'affichage volatil (nulé au stockage si trop lourd),
//    jamais un changement substantiel du devis.
//  • `cgvSnapshot` exclu → figement des CGV régénéré à chaque finalisation ;
//    ce n'est pas un changement de contenu du devis (sinon chaque génération de
//    PDF régénérerait le numéro et invaliderait la signature à tort).
//  • `venteAnge` et `venteAngeCommission` exclus → suivi interne (page
//    /commissions), sans effet sur le devis envoyé : les renseigner sur un devis
//    déjà transmis ne doit ni changer son numéro ni invalider la signature en cours.
const COMPARE_IGNORED_KEYS = new Set([
  'customImage',
  'cgvSnapshot',
  'venteAnge',
  'venteAngeCommission',
]);

const canonicalizeForCompare = (value) => {
  if (Array.isArray(value)) return value.map(canonicalizeForCompare);
  if (
    value &&
    typeof value === 'object' &&
    Object.prototype.toString.call(value) === '[object Object]'
  ) {
    return Object.keys(value)
      .sort()
      .reduce((accumulator, key) => {
        if (COMPARE_IGNORED_KEYS.has(key)) return accumulator;
        accumulator[key] = canonicalizeForCompare(value[key]);
        return accumulator;
      }, {});
  }
  return value;
};

const stringifyComparablePayload = (payload) =>
  JSON.stringify(canonicalizeForCompare(normalizeQuotePayload(payload)));

export async function saveQuoteDraft({
  userId,
  quoteId = null,
  title,
  clientData,
  cartItems,
  tvaRate,
  currentStep,
  quoteSettings,
  reference,
  variantsMode,
  variants,
  activeVariantId,
  // Snapshot de figement des CGV : fourni UNIQUEMENT à la finalisation
  // (génération PDF / envoi). Absent, l'éventuel snapshot déjà stocké est
  // conservé tel quel (merge Firestore) — jamais rafraîchi silencieusement.
  cgvSnapshot = undefined,
  // Date du devis choisie à la main (« AAAA-MM-JJ »), rare. Absente : maintenant.
  issueDateOverride = undefined,
  status = null,
  // Sauvegarde faisant PARTIE d'un envoi : le serveur (re)crée une session juste
  // après, donc invalider la session existante ici est inutile et provoquait le bug
  // « devis modifié / lien inactif ». On neutralise l'invalidation dans ce cas.
  skipSignatureInvalidation = false,
}) {
  const collectionRef = getQuotesCollection(userId);
  const documentRef = quoteId ? getQuoteDocument(userId, quoteId) : doc(collectionRef);
  const existingSnapshot = quoteId ? await getDoc(documentRef) : null;
  const existingQuote = serializeQuoteSnapshot(existingSnapshot);
  const nextPayload = normalizeQuotePayload({
    clientData,
    cartItems,
    tvaRate,
    currentStep,
    quoteSettings,
    reference,
    variantsMode,
    variants,
    activeVariantId,
    cgvSnapshot,
    issueDateOverride,
  });
  const payloadChanged =
    Boolean(existingQuote) &&
    stringifyComparablePayload(existingQuote.payload) !== stringifyComparablePayload(nextPayload);

  // Devis SIGNÉ : verrouillé. Son contenu ne change plus jamais (la seule voie
  // est de le dupliquer) et ses CGV figées restent celles qui ont été signées.
  // Les champs de suivi interne exclus de la comparaison (Vente Ange…) restent
  // modifiables.
  if (existingQuote && isQuoteSigned(existingQuote)) {
    if (payloadChanged) {
      throw new Error(SIGNED_QUOTE_LOCKED_MESSAGE);
    }
    if (existingQuote.payload?.cgvSnapshot) {
      nextPayload.cgvSnapshot = existingQuote.payload.cgvSnapshot;
    } else {
      delete nextPayload.cgvSnapshot;
    }
  }
  // Numéro de devis : figé à la 1re sauvegarde, régénéré UNIQUEMENT quand le contenu
  // change (modification). Un nouveau devis (création / duplication) n'a pas de numéro
  // existant → il en reçoit un neuf. Une re-sauvegarde ou un téléchargement à contenu
  // identique conserve donc exactement le même numéro (et la même date d'émission).
  const existingQuoteNumber =
    existingQuote?.quoteNumber || existingQuote?.signatureWorkflow?.quoteNumber || '';
  const shouldAssignQuoteNumber = !existingQuoteNumber || payloadChanged;
  // Date choisie à la main : le numéro et la date d'émission suivent ce jour-là.
  const issuanceDate = resolveIssuanceDate(nextPayload.issueDateOverride);
  const nextQuoteNumber = shouldAssignQuoteNumber
    ? generateQuoteNumber(issuanceDate)
    : existingQuoteNumber;

  const hasActiveSignatureSession = Boolean(existingQuote?.signatureWorkflow?.sessionId);
  const shouldInvalidateSignatureSession =
    !skipSignatureInvalidation &&
    payloadChanged &&
    hasActiveSignatureSession &&
    ['sent', 'viewed', 'signed', 'refused', 'expired'].includes(
      normalizeQuoteSignatureStatus(existingQuote?.signatureWorkflow?.status || existingQuote?.status)
    );
  const record = buildQuoteDraftRecord({
    title,
    clientData: nextPayload.clientData,
    cartItems: nextPayload.cartItems,
    tvaRate: nextPayload.tvaRate,
    currentStep: nextPayload.currentStep,
    quoteSettings: nextPayload.quoteSettings,
    reference: nextPayload.reference,
    variantsMode: nextPayload.variantsMode,
    variants: nextPayload.variants,
    activeVariantId: nextPayload.activeVariantId,
    cgvSnapshot: nextPayload.cgvSnapshot,
    issueDateOverride: nextPayload.issueDateOverride,
    status:
      status ||
      (shouldInvalidateSignatureSession ? 'draft' : existingQuote?.status) ||
      'draft',
  });
  const updatePayload = {
    ...record,
    quoteNumber: nextQuoteNumber,
    // Date d'émission alignée sur le numéro (même instant) ; conservée telle quelle
    // tant que le numéro n'est pas régénéré.
    ...(shouldAssignQuoteNumber ? { quoteIssuedAt: issuanceDate.toISOString() } : {}),
    updatedAt: serverTimestamp(),
    ...(quoteId ? {} : { createdAt: serverTimestamp() }),
  };

  // Date choisie retirée : l'écriture en fusion garderait l'ancienne valeur.
  if (existingQuote?.payload?.issueDateOverride && !nextPayload.issueDateOverride) {
    updatePayload.payload = { ...updatePayload.payload, issueDateOverride: deleteField() };
  }

  // Devis à variantes jamais envoyé, signé ni facturé : retire les champs racine
  // de son ancienne version mono-option (lib/stale-root-fields.mjs).
  const staleRootFields =
    existingQuote && !isQuoteSigned(existingQuote)
      ? staleRootFieldsToPurge({
          storedQuote: existingSnapshot.data(),
          nextPayload,
          sending: skipSignatureInvalidation || !isDraftSaveStatus(status),
        })
      : [];
  // Devis repassé sans options dans l'éditeur (variantsMode: false explicite) :
  // retire les champs de variantes restés en base (lib/stale-root-fields.mjs).
  const abandonedVariantFields =
    existingQuote && !isQuoteSigned(existingQuote)
      ? abandonedVariantFieldsToPurge({
          storedQuote: existingSnapshot.data(),
          requestedVariantsMode: variantsMode,
          nextPayload,
        })
      : [];
  const purgedFields = [...staleRootFields, ...abandonedVariantFields];
  if (purgedFields.length) {
    updatePayload.payload = {
      ...updatePayload.payload,
      ...Object.fromEntries(purgedFields.map((field) => [field, deleteField()])),
    };
  }

  if (shouldInvalidateSignatureSession) {
    updatePayload.signatureWorkflow = {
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
      invalidatedAt: serverTimestamp(),
      lastKnownStatus: normalizeQuoteSignatureStatus(
        existingQuote?.signatureWorkflow?.status || existingQuote?.status
      ),
    };
  }

  // Conditions de prix du devis : le catalogue du poste avec lequel il est
  // chiffré (coefficients, options, pose, vitrages). Le serveur s'en sert pour
  // recalculer les lignes facturables exactement comme le poste (voir
  // lib/invoicing-conditions.js). Hors du payload : un changement de catalogue
  // ne compte pas comme une modification du devis. Devis signé : gelé, ce
  // sont les conditions du jour de la signature.
  if (!(existingQuote && isQuoteSigned(existingQuote))) {
    updatePayload.catalogueSnapshot = removeUndefinedDeep({
      catalogue: getCurrentCataloguePayload(),
      savedAt: new Date().toISOString(),
    });
  }

  // Lignes facturables figées pour sarange-finances (voir lib/invoicing-snapshot.js).
  // Jamais bloquant : un calcul impossible n'empêche pas d'enregistrer le devis.
  try {
    const { buildInvoicingSnapshot } = await import('@/lib/invoicing-snapshot');
    const invoicing = buildInvoicingSnapshot({
      id: documentRef.id,
      quoteNumber: nextQuoteNumber,
      quoteIssuedAt: updatePayload.quoteIssuedAt || existingQuote?.quoteIssuedAt || issuanceDate.toISOString(),
      payload: nextPayload,
      signatureWorkflow: updatePayload.signatureWorkflow || existingQuote?.signatureWorkflow || {},
    });
    if (invoicing) updatePayload.invoicing = invoicing;
  } catch (error) {
    console.warn('Lignes de facturation non figées :', error?.message);
  }

  await setDoc(
    documentRef,
    updatePayload,
    { merge: true }
  );

  const savedSnapshot = await getDoc(documentRef);
  return serializeQuoteSnapshot(savedSnapshot);
}

/**
 * Devis déjà signés (antérieurs au figement automatique) : lignes facturables
 * écrites sur le devis, rien d'autre ne change (ni numéro, ni signature).
 */
export async function saveQuoteInvoicingSnapshot({ userId, quoteId, invoicing }) {
  if (!userId || !quoteId || !invoicing) return;
  await setDoc(getQuoteDocument(userId, quoteId), { invoicing }, { merge: true });
}

/**
 * Copie d'un devis : nouveau brouillon (nouveau numéro, aucun suivi de
 * signature), contenu repris à l'identique — variantes comprises. C'est la
 * seule façon de « modifier » un devis signé.
 */
export async function duplicateQuote({ userId, quote }) {
  const payload = quote?.payload || {};
  return saveQuoteDraft({
    userId,
    title: `${quote?.title || 'Devis'} copie`,
    clientData: payload.clientData,
    cartItems: payload.cartItems,
    tvaRate: payload.tvaRate,
    quoteSettings: payload.quoteSettings,
    currentStep: payload.currentStep,
    reference: payload.reference || quote?.referenceDevis,
    // Devis à variantes : les lignes vivent dans payload.variants (pas de
    // cartItems racine) — sans ces champs, la copie partait vide à 0 €.
    variantsMode: payload.variantsMode === true,
    variants: payload.variants,
    activeVariantId: payload.activeVariantId,
  });
}

export async function getQuoteById({ userId, quoteId }) {
  if (!quoteId) return null;
  const snapshot = await getDoc(getQuoteDocument(userId, quoteId));
  return serializeQuoteSnapshot(snapshot);
}

/**
 * Liste des devis, mise à jour en continu. `onNext(quotes, meta)` : `meta.fromCache`
 * vaut true pour un instantané servi par le cache local (avant la réponse du
 * serveur) ; une liste vide venue du cache ne signifie donc pas « aucun devis ».
 * Seuls les documents qui changent sont re-sérialisés (voir snapshot-cache.js).
 */
export function subscribeToUserQuotes({ userId, onNext, onError }) {
  const quotesQuery = query(getQuotesCollection(userId), orderBy('updatedAt', 'desc'));
  const toQuotes = createIncrementalSerializer(serializeQuoteSnapshot, {
    onDocumentError: (error, quoteId) => {
      console.error(`Devis ${quoteId} illisible, ignoré dans la liste :`, error);
    },
  });

  return onSnapshot(
    quotesQuery,
    (snapshot) => {
      onNext(toQuotes(snapshot), describeSnapshot(snapshot));
    },
    onError
  );
}

/**
 * Retire un devis du suivi des relances (`exclusion` construit par
 * buildFollowUpExclusion), ou l'y remet (`exclusion` null). Ne touche ni au
 * statut du devis ni à sa date de mise à jour : il garde sa place dans la liste.
 */
export async function setQuoteFollowUpExclusion({ userId, quoteId, exclusion }) {
  if (!quoteId) return;
  await setDoc(
    getQuoteDocument(userId, quoteId),
    { followUpExclusion: exclusion ? exclusion : deleteField() },
    { merge: true }
  );
}

export async function moveQuoteToTrash({ userId, quoteId }) {
  if (!quoteId) return;
  const quoteRef = getQuoteDocument(userId, quoteId);
  const snapshot = await getDoc(quoteRef);
  if (!snapshot.exists()) return;

  const deletedAt = new Date().toISOString();
  await setDoc(getTrashDocument(userId, quoteId), {
    ...snapshot.data(),
    deletedAt,
    expiresAt: getTrashExpiry(deletedAt),
  });
  await deleteDoc(quoteRef);
}

export async function restoreQuoteFromTrash({ userId, quoteId }) {
  if (!quoteId) return;
  const trashRef = getTrashDocument(userId, quoteId);
  const snapshot = await getDoc(trashRef);
  if (!snapshot.exists()) return;

  const quoteData = snapshot.data();
  delete quoteData.deletedAt;
  delete quoteData.expiresAt;
  await setDoc(getQuoteDocument(userId, quoteId), quoteData);
  await deleteDoc(trashRef);
}

export async function permanentlyDeleteTrashedQuote({ userId, quoteId }) {
  if (!quoteId) return;
  await deleteDoc(getTrashDocument(userId, quoteId));
}

const serializeTrashSnapshot = (snapshot) => {
  if (!snapshot?.exists()) return null;

  const data = snapshot.data();
  const payload = normalizeQuotePayload(data?.payload);
  return {
    id: snapshot.id,
    ...data,
    // Anciens devis : totaux stockés hors commission, corrigés à la lecture.
    ...resolveStoredQuoteTotals(data, payload),
    payload,
  };
};

// La purge (> 30 jours) se déclenche silencieusement à chaque abonnement, donc
// à chaque ouverture de « Mes devis » — aucune tâche planifiée nécessaire.
export function subscribeToTrashedQuotes({ userId, onNext, onError }) {
  const trashQuery = query(getQuotesTrashCollection(userId), orderBy('deletedAt', 'desc'));

  return onSnapshot(
    trashQuery,
    (snapshot) => {
      const items = snapshot.docs.map((entry) => serializeTrashSnapshot(entry)).filter(Boolean);
      const now = Date.now();
      const valid = [];

      items.forEach((item) => {
        if (new Date(item.expiresAt).getTime() > now) {
          valid.push(item);
        } else {
          void deleteDoc(getTrashDocument(userId, item.id)).catch(() => undefined);
        }
      });

      onNext(valid);
    },
    onError
  );
}
