/**
 * catalogue-scope.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Calcul de prix CÔTÉ SERVEUR sous un catalogue donné (coefficients produits,
 * prix des options et de la pose, vitrages : forme users/{uid}/catalogue/config).
 *
 * Le moteur de prix (lib/products.js, lib/glazing.js…) lit le catalogue dans
 * un état de module, alimenté par le poste dans le navigateur. Le passer en
 * paramètre à chaque fonction du moteur serait une réécriture complète ; à la
 * place, TOUT calcul serveur qui dépend du catalogue passe par
 * `runWithCatalogue`, qui garantit qu'ils s'exécutent un par un :
 *  - `run` est synchrone (une promesse est refusée) : rien d'autre ne
 *    s'exécute dans l'instance entre l'application du catalogue et la fin du
 *    calcul ;
 *  - un calcul imbriqué est refusé ;
 *  - à la sortie (succès ou erreur), le catalogue par DÉFAUT est remis : aucun
 *    calcul ne peut hériter du catalogue d'un autre (c'était le défaut de
 *    l'espace partenaire, qui le laissait en place).
 * Dans le navigateur : catalogue du poste, jamais remplacé (`run` direct).
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { normalizeCataloguePayload } from '@/lib/catalogue-cloud';
import { hydrateCatalogueCoefficients } from '@/lib/catalogue-coefficients';
import { hydrateCataloguePricing } from '@/lib/catalogue-pricing';
import { hydrateCustomGlazingOptions } from '@/lib/glazing';

let running = false;

const applyCatalogue = (catalogue) => {
  const payload = normalizeCataloguePayload(catalogue || {});
  hydrateCatalogueCoefficients(payload.coefficients);
  hydrateCataloguePricing(payload.pricing);
  hydrateCustomGlazingOptions(payload.customGlazingOptions);
};

/**
 * Exécute `run()` avec le catalogue `catalogue` (null ou {} : catalogue par
 * défaut) et renvoie son résultat.
 */
export const runWithCatalogue = (catalogue, run) => {
  if (typeof window !== 'undefined') return run();
  if (running) throw new Error('Calcul de prix imbriqué refusé : un calcul sous catalogue est déjà en cours.');
  running = true;
  try {
    applyCatalogue(catalogue);
    const result = run();
    if (result && typeof result.then === 'function') {
      throw new Error('Calcul de prix asynchrone refusé : le calcul sous catalogue doit être synchrone.');
    }
    return result;
  } finally {
    applyCatalogue(null);
    running = false;
  }
};
