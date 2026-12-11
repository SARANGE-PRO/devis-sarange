import 'server-only';

import { FieldValue } from 'firebase-admin/firestore';

import { getFirebaseAdminDb } from '@/lib/firebase/admin';
import {
  assertPartnerModel,
  assertPartnerModelMatchesTarif,
  computePartnerDossier,
  toPartnerView,
} from '@/lib/partner/partner-pricing.mjs';
import matcomTarif from '@/data/partner/matcom-tarif.json';

/**
 * Données d'un partenaire côté SERVEUR :
 *  - grille publique (versionnée dans data/partner/, déjà connue du partenaire) ;
 *  - modèle économique confidentiel : document Firestore
 *    `partnerModels/{partnerId}`, fermé au navigateur par les règles (refus par
 *    défaut), publié par scripts/publish-matcom-model.mjs depuis l'extraction
 *    privée. Jamais versionné, jamais renvoyé à un compte partenaire.
 */

export const PARTNER_MODELS_COLLECTION = 'partnerModels';

const PARTNER_TARIFS = Object.freeze({ matcom: matcomTarif });

const MODEL_CACHE_TTL_MS = 5 * 60_000;
const modelCache = new Map();

const createHttpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

export const getPartnerTarif = (partnerId) => {
  const tarif = PARTNER_TARIFS[partnerId];
  if (!tarif) throw createHttpError('Partenaire inconnu.', 404);
  return tarif;
};

/** Modèle confidentiel du partenaire (cache mémoire de 5 min par instance). */
export const readPartnerModel = async (partnerId, { fresh = false } = {}) => {
  const cached = modelCache.get(partnerId);
  if (!fresh && cached && cached.expiresAt > Date.now()) return cached.model;

  const snapshot = await getFirebaseAdminDb().collection(PARTNER_MODELS_COLLECTION).doc(partnerId).get();
  if (!snapshot.exists) {
    throw createHttpError(
      "Le modèle de prix de l'espace partenaire n'est pas encore publié. Contactez SARANGE.",
      503
    );
  }
  const model = assertPartnerModel(snapshot.data());
  modelCache.set(partnerId, { model, expiresAt: Date.now() + MODEL_CACHE_TTL_MS });
  return model;
};

/** Métadonnées du modèle publié (jamais son contenu). */
export const describePublishedPartnerModel = async (partnerId) => {
  const snapshot = await getFirebaseAdminDb().collection(PARTNER_MODELS_COLLECTION).doc(partnerId).get();
  if (!snapshot.exists) return { partnerId, published: false };
  const data = snapshot.data();
  return {
    partnerId,
    published: true,
    version: data.version || null,
    publishedAt: data.publishedAt?.toDate?.()?.toISOString?.() || null,
    publishedBy: data.publishedBy || null,
    sizes: Object.keys(data.materialCosts || {}).length,
  };
};

/**
 * Publie le modèle confidentiel d'un partenaire (document courant + copie
 * datée dans `versions/`), après contrôle contre la grille publique.
 */
export const publishPartnerModel = async ({ partnerId, model, publishedBy }) => {
  const tarif = getPartnerTarif(partnerId);
  try {
    assertPartnerModelMatchesTarif(model, tarif);
  } catch (error) {
    throw createHttpError(error.message, 400);
  }
  const record = {
    partnerId,
    version: String(model.version),
    effectiveFrom: String(model.effectiveFrom || model.version),
    source: String(model.source || ''),
    hypotheses: model.hypotheses,
    internalShares: model.internalShares || [],
    materialCosts: model.materialCosts,
    accessoryCosts: model.accessoryCosts,
    publishedBy: String(publishedBy || ''),
    publishedAt: FieldValue.serverTimestamp(),
  };
  const db = getFirebaseAdminDb();
  const reference = db.collection(PARTNER_MODELS_COLLECTION).doc(partnerId);
  const batch = db.batch();
  batch.set(reference, record);
  batch.set(reference.collection('versions').doc(record.version), record);
  await batch.commit();
  modelCache.delete(partnerId);
  return describePublishedPartnerModel(partnerId);
};

/**
 * Calcule un dossier partenaire. `view` :
 *  - 'partner' (défaut) : vue sans coûts ni parts internes (toPartnerView) ;
 *  - 'admin' : calcul complet, réservé aux administrateurs (contrôlé par l'appelant).
 */
export const priceDossierForPartner = async ({ partnerId, dossier, view = 'partner' }) => {
  const [tarif, model] = [getPartnerTarif(partnerId), await readPartnerModel(partnerId)];
  const result = computePartnerDossier({ tarif, model, dossier });
  const payload = view === 'admin' ? result : toPartnerView(result);
  return {
    ...payload,
    tarifVersion: tarif.version,
    modelVersion: view === 'admin' ? model.version || null : undefined,
  };
};
