import 'server-only';

import { FieldValue } from 'firebase-admin/firestore';

import { getFirebaseAdminDb } from '@/lib/firebase/admin';
import {
  assertPartnerModel,
  assertPartnerModelMatchesTarif,
  computePartnerDossier,
  sanitizePartnerHypotheses,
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

/** Date du jour à Paris, AAAA-MM-JJ (comparable aux dates d'effet). */
export const parisToday = (date = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

const modelReference = (partnerId) => getFirebaseAdminDb().collection(PARTNER_MODELS_COLLECTION).doc(partnerId);

const byEffectiveDateDesc = (left, right) =>
  String(right.effectiveFrom || '').localeCompare(String(left.effectiveFrom || '')) ||
  (right.publishedAt?.toMillis?.() || 0) - (left.publishedAt?.toMillis?.() || 0);

/**
 * Version EN VIGUEUR : la plus récente dont la date d'effet est passée (une
 * version publiée pour une date future attend son jour). Sans historique,
 * le document courant.
 */
const loadActiveModelData = async (partnerId, today = parisToday()) => {
  const reference = modelReference(partnerId);
  const versions = await reference.collection('versions').where('effectiveFrom', '<=', today).get();
  const candidates = versions.docs.map((doc) => doc.data()).sort(byEffectiveDateDesc);
  if (candidates.length) return candidates[0];
  const snapshot = await reference.get();
  return snapshot.exists ? snapshot.data() : null;
};

/** Modèle confidentiel en vigueur (cache mémoire de 5 min par instance). */
export const readPartnerModel = async (partnerId, { fresh = false } = {}) => {
  const today = parisToday();
  const cached = modelCache.get(partnerId);
  if (!fresh && cached && cached.expiresAt > Date.now() && cached.day === today) return cached.model;

  const data = await loadActiveModelData(partnerId, today);
  if (!data) {
    throw createHttpError(
      "Le modèle de prix de l'espace partenaire n'est pas encore publié. Contactez SARANGE.",
      503
    );
  }
  const model = assertPartnerModel(data);
  modelCache.set(partnerId, { model, day: today, expiresAt: Date.now() + MODEL_CACHE_TTL_MS });
  return model;
};

/**
 * Administration : hypothèses et parts de la version en vigueur, et
 * historique des versions (passées, en vigueur, programmées). Jamais les coûts
 * matière par taille (inutiles à l'écran).
 */
export const describePartnerModelForAdmin = async (partnerId) => {
  const today = parisToday();
  const [active, versions] = await Promise.all([
    loadActiveModelData(partnerId, today),
    modelReference(partnerId).collection('versions').get(),
  ]);
  if (!active) return { partnerId, published: false, versions: [] };
  const toIso = (value) => value?.toDate?.()?.toISOString?.() || null;
  return {
    partnerId,
    published: true,
    today,
    active: {
      version: active.version,
      effectiveFrom: active.effectiveFrom || null,
      publishedAt: toIso(active.publishedAt),
      publishedBy: active.publishedBy || null,
      hypotheses: active.hypotheses,
      internalShares: active.internalShares || [],
    },
    versions: versions.docs
      .map((doc) => doc.data())
      .sort(byEffectiveDateDesc)
      .map((entry) => ({
        version: entry.version,
        effectiveFrom: entry.effectiveFrom || null,
        publishedAt: toIso(entry.publishedAt),
        publishedBy: entry.publishedBy || null,
        source: entry.source || '',
        active: entry.version === active.version,
        scheduled: String(entry.effectiveFrom || '') > today,
      })),
  };
};

/**
 * Nouvelles hypothèses (taux, coûts unitaires, parts internes) avec une date
 * d'effet : nouvelle version du modèle, qui reprend les coûts matière et
 * accessoires de la dernière version publiée. Les devis déjà calculés gardent
 * leur calcul (et leur version) ; la nouvelle s'applique aux calculs faits à
 * partir de sa date.
 */
export const publishPartnerHypotheses = async ({ partnerId, input, publishedBy }) => {
  const effectiveFrom = String(input?.effectiveFrom || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) || Number.isNaN(Date.parse(effectiveFrom))) {
    throw createHttpError("Date d'effet invalide.", 400);
  }
  const latest = await modelReference(partnerId).get();
  if (!latest.exists) throw createHttpError("Publiez d'abord le modèle complet.", 400);
  const base = latest.data();
  let sanitized;
  try {
    sanitized = sanitizePartnerHypotheses(input, base);
  } catch (error) {
    throw createHttpError(error.message, 400);
  }
  return publishPartnerModel({
    partnerId,
    publishedBy,
    model: {
      ...base,
      ...sanitized,
      version: `${effectiveFrom}.${Date.now().toString(36)}`,
      effectiveFrom,
      source: `Hypothèses modifiées dans l'app (base ${base.version})`,
    },
  });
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
