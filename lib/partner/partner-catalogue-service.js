import 'server-only';

import { getFirebaseAdminDb, resolveSiteLeadsOwnerUid } from '@/lib/firebase/admin';
import { applyOfficeCatalogue, priceOfficeProduct } from '@/lib/partner/partner-office-products.mjs';

/**
 * Catalogue du BUREAU appliqué aux menuiseries de l'espace partenaire.
 *
 * Le prix d'une fenêtre dépend des réglages du catalogue de SARANGE
 * (coefficients de hausse, prix des options, vitrages) : ils sont lus dans le
 * document `users/{ownerUid}/catalogue/config` du compte qui reçoit les devis
 * partenaires, là où la page Catalogue du bureau les enregistre. Une
 * modification au bureau s'applique donc aux nouveaux calculs du partenaire
 * (cache de 5 minutes).
 */

const CATALOGUE_CACHE_TTL_MS = 5 * 60_000;
let cached = null;

const loadOfficeCatalogue = async () => {
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  const ownerUid = await resolveSiteLeadsOwnerUid();
  let data = null;
  if (ownerUid) {
    const snapshot = await getFirebaseAdminDb().doc(`users/${ownerUid}/catalogue/config`).get();
    data = snapshot.exists ? snapshot.data() : null;
  }
  cached = { data, expiresAt: Date.now() + CATALOGUE_CACHE_TTL_MS };
  return data;
};

/**
 * Prix du bureau (unitaire, sans pose ni remise), désignation et schéma de
 * chaque ligne produit (sanitizePartnerProductsInput). Le catalogue est
 * appliqué juste avant le calcul, dans le même tour synchrone.
 */
export const priceOfficeProducts = async (products = []) => {
  if (!products.length) return [];
  const catalogue = await loadOfficeCatalogue();
  applyOfficeCatalogue(catalogue);
  return products.map((product) => priceOfficeProduct(product));
};
