import 'server-only';

import { FieldValue } from 'firebase-admin/firestore';

import { getFirebaseAdminDb } from '@/lib/firebase/admin';
import { isPartnerFollowUpStep } from '@/lib/partner/partner-follow-up.mjs';
import {
  PARTNER_DOSSIERS_COLLECTION,
  readQuoteState,
  savePartnerQuote,
  toIso,
} from '@/lib/partner/partner-quote-service';
import { pickPartnerVariant, storedPartnerInput } from '@/lib/partner/partner-variants.mjs';

/**
 * Espace d'administration des partenaires (ADMINISTRATEURS SEULEMENT, rôle
 * vérifié par la route) : la répartition complète de chaque dossier (part du
 * partenaire, parts internes, provision SAV, coûts, marge SARANGE), le suivi
 * des commissions payées et les prix des teintes hors standard.
 *
 * Les montants internes sont ceux CALCULÉS À L'ENREGISTREMENT du devis (avec
 * la version du modèle alors en vigueur) : une nouvelle version d'hypothèses
 * ne réécrit pas les dossiers passés.
 */

const createHttpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

const dossierReference = (quoteId) => {
  const id = String(quoteId || '').trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) throw createHttpError('Dossier introuvable.', 404);
  return getFirebaseAdminDb().collection(PARTNER_DOSSIERS_COLLECTION).doc(id);
};

const loadDossier = async (partnerId, quoteId) => {
  const ref = dossierReference(quoteId);
  const snapshot = await ref.get();
  const data = snapshot.exists ? snapshot.data() : null;
  if (!data || data.partnerId !== partnerId) throw createHttpError('Dossier introuvable.', 404);
  return { ref, data };
};

/** Saisie et calcul de chaque variante (le dossier lui-même s'il n'en a pas). */
const dossierVariants = (dossier) =>
  Array.isArray(dossier.variants) && dossier.variants.length
    ? dossier.variants
    : [{ id: 'var-1', name: '', input: dossier.input, pricing: dossier.pricing }];

/** Lignes de toutes les variantes, une fois chacune (même volet = même ligne). */
const uniqueLines = (dossier) => {
  const seen = new Map();
  for (const variant of dossierVariants(dossier)) {
    for (const line of variant.pricing?.lines || []) {
      if (!seen.has(line.id)) seen.set(line.id, { line, details: variant.input?.details || {} });
    }
  }
  return [...seen.values()];
};

/** Lignes en teinte hors standard : à chiffrer (ou déjà chiffrées) par SARANGE. */
const describeSpecialColors = (dossier) =>
  uniqueLines(dossier)
    .filter(({ line }) => line.color === 'autre' && !line.error)
    .map(({ line, details }) => {
      const special = dossier.specialPrices?.[line.id] || null;
      return {
        voletId: line.id,
        room: details.volets?.[line.id]?.room || '',
        colorName: details.volets?.[line.id]?.colorName || '',
        widthMm: line.widthMm,
        heightMm: line.heightMm,
        quantity: line.quantity,
        gridWidth: line.gridWidth,
        gridHeight: line.gridHeight,
        pending: line.pricePending === true,
        specialPublicTtc: special ? Number(special.publicTtc) || null : null,
      };
    });

/** Tous les dossiers du partenaire, avec leur répartition et l'état du devis. */
export const listAdminPartnerDossiers = async ({ partnerId }) => {
  const db = getFirebaseAdminDb();
  const snapshot = await db.collection(PARTNER_DOSSIERS_COLLECTION).where('partnerId', '==', partnerId).get();
  const dossiers = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const quoteRefs = dossiers.map((dossier) => db.doc(`users/${dossier.ownerUid}/quotes/${dossier.id}`));
  const quotes = quoteRefs.length ? await db.getAll(...quoteRefs) : [];
  const quoteById = new Map(quotes.map((doc) => [doc.id, doc.exists ? doc.data() : null]));

  return dossiers
    .map((dossier) => {
      const state = readQuoteState(quoteById.get(dossier.id));
      // Répartition de la variante signée (sinon de la première).
      const variant = pickPartnerVariant(dossier, state.selectedVariantId);
      const variants = dossierVariants(dossier);
      return {
        quoteId: dossier.id,
        ...state,
        quoteNumber: state.quoteNumber || dossier.quoteNumber || null,
        clientName: dossier.clientName || '',
        clientCity: dossier.clientCity || '',
        partnerName: dossier.partnerName || '',
        partnerEmail: dossier.partnerEmail || '',
        withPose: variant.withPose === true,
        voletCount: variant.voletCount || 0,
        productCount: variant.productCount || 0,
        totals: variant.totals || null,
        partner: variant.pricing?.partner || null,
        internal: variant.internal || null,
        variantName: variants.length > 1 ? variant.name || '' : '',
        variants:
          variants.length > 1
            ? variants.map((entry) => ({
                id: entry.id,
                name: entry.name || '',
                totals: entry.totals || null,
                partnerAmount: entry.partnerAmount || 0,
                withPose: entry.withPose === true,
              }))
            : null,
        modelVersion: dossier.modelVersion || null,
        note: dossier.input?.details?.note || '',
        // Cotes et remarques de chantier saisies par le partenaire, par volet
        // solaire puis par autre produit.
        siteNotes: [
          ...new Map(
            variants.flatMap((entry) => [
              ...Object.entries(entry.input?.details?.volets || {})
                .filter(([, detail]) => detail?.siteNote)
                .map(([voletId, detail]) => [voletId, { voletId, room: detail.room || '', note: detail.siteNote }]),
              ...(entry.input?.dossier?.products || [])
                .filter((product) => product?.siteNote)
                .map((product) => [
                  product.id,
                  { voletId: product.id, room: product.room || 'Menuiserie', note: product.siteNote },
                ]),
            ])
          ).values(),
        ],
        photoCount: Array.isArray(dossier.photos) ? dossier.photos.length : 0,
        followUp: dossier.followUp || {},
        specialColors: describeSpecialColors(dossier),
        commissionPaidAt: toIso(dossier.commissionPaidAt),
        updatedAt: toIso(dossier.updatedAt),
        createdAt: toIso(dossier.createdAt),
      };
    })
    .sort((left, right) =>
      String(right.signedAt || right.updatedAt || '').localeCompare(String(left.signedAt || left.updatedAt || ''))
    );
};

/**
 * Prix public TTC d'une teinte hors standard, après retour du fournisseur.
 * Le devis est recalculé et réenregistré aussitôt (nouveau numéro) : le
 * partenaire peut alors l'envoyer. 0 ou vide = retirer le prix.
 */
export const setPartnerSpecialPrice = async ({ partnerId, decodedToken, access, quoteId, voletId, publicTtc }) => {
  const { ref, data } = await loadDossier(partnerId, quoteId);
  const line = uniqueLines(data)
    .map((entry) => entry.line)
    .find((entry) => entry.id === voletId && entry.color === 'autre');
  if (!line) throw createHttpError('Ligne en teinte hors standard introuvable.', 404);
  const amount = Math.round(Number(publicTtc) * 100) / 100;
  if (amount > 100000) throw createHttpError('Prix invalide.', 400);

  await ref.update({
    [`specialPrices.${voletId}`]:
      Number.isFinite(amount) && amount > 0
        ? {
            publicTtc: amount,
            widthMm: line.widthMm,
            heightMm: line.heightMm,
            setAt: FieldValue.serverTimestamp(),
            setBy: String(decodedToken.email || ''),
          }
        : FieldValue.delete(),
  });

  // Recalcul et réenregistrement du devis avec la saisie du partenaire.
  return savePartnerQuote({
    partnerId,
    decodedToken,
    access,
    quoteId: ref.id,
    input: storedPartnerInput(data),
  });
};

/**
 * Suivi après signature (acompte, métrage, fabrication, pose) : étape cochée
 * avec la date du jour, ou décochée. Lu par le partenaire.
 */
export const setPartnerFollowUp = async ({ partnerId, quoteId, step, done }) => {
  if (!isPartnerFollowUpStep(step)) throw createHttpError('Étape de suivi inconnue.', 400);
  const { ref } = await loadDossier(partnerId, quoteId);
  await ref.update({ [`followUp.${step}`]: done ? new Date().toISOString() : FieldValue.delete() });
  return { ok: true };
};

/** Commission du partenaire marquée payée (ou non). */
export const setPartnerCommissionPaid = async ({ partnerId, quoteId, paid }) => {
  const { ref } = await loadDossier(partnerId, quoteId);
  await ref.update({ commissionPaidAt: paid ? FieldValue.serverTimestamp() : null });
  return { ok: true };
};
