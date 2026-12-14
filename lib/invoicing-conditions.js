/**
 * invoicing-conditions.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Conditions de prix sous lesquelles recalculer les lignes facturables d'un
 * devis côté serveur (lib/invoicing-freeze.mjs les essaie dans l'ordre et
 * retient la première qui redonne le TTC signé au centime).
 *
 * Le prix d'une ligne dépend du CATALOGUE du compte (coefficients produits,
 * prix des options et de la pose, vitrages : users/{uid}/catalogue/config),
 * que chaque poste recopie dans son navigateur. Le serveur, lui, n'a pas ce
 * catalogue en mémoire : sans ces conditions, il calculait avec les réglages
 * par défaut, d'où les écarts sur les devis signés.
 *
 *  1. `devis`          : catalogue enregistré avec le devis
 *                        (`catalogueSnapshot`, écrit par le poste à chaque
 *                        enregistrement, gelé à la signature) — les
 *                        conditions exactes du jour ;
 *  2. `enregistrement` : lignes `invoicing` déjà calculées par un poste,
 *                        prises telles quelles (pas de recalcul) ;
 *  3. `compte`         : catalogue actuel du compte propriétaire du devis ;
 *  4. `defaut`         : catalogue par défaut (ancien calcul serveur).
 * Deux catalogues identiques ne sont essayés qu'une fois. Les calculs sous
 * catalogue passent un par un (lib/catalogue-scope.js).
 * Pas de `server-only` : utilisable par scripts/invoicing-signed-gaps.mjs.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { normalizeCataloguePayload } from '@/lib/catalogue-cloud';
import { savedPosteInvoicing } from '@/lib/invoicing-freeze.mjs';

const keyOf = (catalogue) => JSON.stringify(normalizeCataloguePayload(catalogue || {}));

/** Uid du compte d'un devis `users/{uid}/quotes/{id}` (référence admin). */
export const ownerUidOfQuoteRef = (quoteRef) => {
  const owner = quoteRef?.parent?.parent;
  return owner?.parent?.id === 'users' ? owner.id : '';
};

/**
 * Liste ordonnée des conditions ({ id, catalogue } ou { id, snapshot }) pour le devis `quote`
 * (données du document) rangé sous `quoteRef`. `catalogueCache` (Map uid →
 * données) évite de relire le catalogue d'un compte pour chaque devis.
 */
export const loadPricingConditions = async (db, quoteRef, quote, { catalogueCache = null } = {}) => {
  const conditions = [];
  const seen = new Set();
  const push = (id, catalogue) => {
    const key = keyOf(catalogue);
    if (seen.has(key)) return;
    seen.add(key);
    conditions.push({ id, catalogue: catalogue || {} });
  };

  const own = quote?.catalogueSnapshot?.catalogue;
  if (own && typeof own === 'object') push('devis', own);

  const saved = savedPosteInvoicing(quote);
  if (saved) conditions.push({ id: 'enregistrement', snapshot: saved });

  const uid = ownerUidOfQuoteRef(quoteRef);
  if (uid) {
    let account = catalogueCache?.get(uid);
    if (account === undefined) {
      const snapshot = await db.doc(`users/${uid}/catalogue/config`).get();
      account = snapshot.exists ? snapshot.data() : null;
      catalogueCache?.set(uid, account);
    }
    if (account) push('compte', account);
  }

  push('defaut', {});
  return conditions;
};
