/**
 * partner-office-products.mjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Prix de l'APPLICATION du bureau pour une ligne « produit » de l'espace
 * partenaire (fenêtre, porte-fenêtre, coulissant, porte d'entrée, volet
 * roulant classique), calculé exactement comme au bureau :
 *  - la ligne de panier est fabriquée par la même fonction que les demandes
 *    du site (buildLeadCartItems, copie de handleAddToCart du sélecteur) ;
 *  - le prix vient de calculateItemPrice (grille, coefficient du catalogue,
 *    coloration, vitrage, options), sans remise, sans pose ;
 *  - la désignation vient du générateur du PDF (generateDesignation) ;
 *  - le schéma est décrit par les champs que lit le dessin du PDF.
 *
 * Le catalogue du bureau (coefficients, prix des options et des vitrages) est
 * appliqué le temps du calcul par `priceOfficeProductsWith` (lu dans Firestore
 * par le serveur, lib/partner/partner-catalogue-service.js), via
 * runWithCatalogue : un calcul à la fois, catalogue par défaut remis ensuite.
 *
 * Utilisé côté serveur seulement ; sans import Firebase, testable par le
 * runner Node avec le chargeur d'alias (tests/partner-products.test.mjs).
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { runWithCatalogue } from '@/lib/catalogue-scope';
import { PANEL_SANDWICH_GLAZING_ID } from '@/lib/glazing';
import { buildRiouGlazingId } from '@/lib/glazing-tariff.mjs';
import { buildLeadCartItems } from '@/lib/lead-quote-import.mjs';
import { getMarketingDetails } from '@/lib/marketing-details.mjs';
import { generateDesignation } from '@/lib/designation-generator';
import { calculateItemPrice, getItemPricingSummary, getProductById } from '@/lib/products';
import { PARTNER_VOLET_POSE_TYPES, getPartnerProductType } from '@/lib/partner/partner-products.mjs';


/** Teintes du partenaire → libellé de couleur du bureau (absente : blanc). */
const OFFICE_COLOR_LABELS = Object.freeze({
  'bicolore-7016': 'Gris 7016',
  'ral-7016': 'Gris 7016',
  'chene-dore': 'Chêne doré',
});

/** Saisie du partenaire → ligne « demande du site » (même format). */
const toLeadLine = (product, type) => {
  const couleur = OFFICE_COLOR_LABELS[product.color] || 'Blanc';
  const colored = couleur !== 'Blanc';
  const colorOptionId = type.volet ? (colored ? 'coloration-2f' : 'blanc') : colored ? 'bicoloration' : 'blanc';
  const glazingId =
    type.volet || product.doorFilling === 'deco'
      ? null
      : product.doorFilling === 'pleine'
        ? PANEL_SANDWICH_GLAZING_ID
        : buildRiouGlazingId(product.glazing || 'VI-01', 'pvc');
  return {
    productId: product.productId,
    quantity: 1,
    widthMm: product.widthMm,
    heightMm: product.heightMm,
    colorOptionId,
    couleur,
    glazingId,
    options: { oscilloBattant: product.ob === true, grilleVentilation: product.vent === true },
  };
};

// Champs de la ligne du bureau que lit le dessin du PDF (buildMenuiserieConfig).
const DRAWING_FIELDS = [
  'sheetName',
  'productId',
  'widthMm',
  'heightMm',
  'svgColor',
  'sashOptions',
  'openingDirection',
  'panneauDecoratif',
  'petitsBoisH',
  'petitsBoisV',
  'petitsBoisType',
  'hasSousBassement',
  'sousBassementHeight',
  'hasTraverse',
  'traverseHeights',
];

const drawingOf = (item) => {
  const drawing = Object.fromEntries(DRAWING_FIELDS.map((key) => [key, item[key] ?? null]));
  drawing.glazingId = item.glazingOption?.id || null;
  return drawing;
};

/**
 * Prix et désignation du bureau pour une ligne déjà nettoyée
 * (sanitizePartnerProductsInput). Le prix est UNITAIRE, sans pose ni remise.
 * @returns {object} la ligne avec `officeUnitHt`, `label`, `designation`,
 *   `drawing`, ou `error` ('dimensions' | 'out-of-grid' | 'no-price')
 */
export const priceOfficeProduct = (product) => {
  const type = getPartnerProductType(product?.productId);
  const catalogProduct = type ? getProductById(type.id) : null;
  const base = { ...product, label: type?.label || 'Produit' };
  if (!type || !catalogProduct) return { ...base, error: 'no-price' };
  if (!(product.widthMm > 0 && product.heightMm > 0)) return { ...base, error: 'dimensions' };

  const [item] = buildLeadCartItems({ pose: 'Fourniture seule', items: [toLeadLine(product, type)] }, { now: 0 });
  if (!item || item.productId !== type.id) return { ...base, error: 'no-price' };
  if (item.outOfGridPricing) return { ...base, error: 'out-of-grid' };

  // Options que la demande du site ne porte pas.
  if (product.lockingHandle) item.hasLockingHandle = true;
  if (type.door && product.doorFilling === 'deco') {
    item.panneauDecoratif = true;
    item.glazingOption = null;
    Object.assign(
      item,
      getMarketingDetails({
        product: catalogProduct,
        colorOptionId: item.colorOption?.id || 'blanc',
        colorState: item.rawColorState,
        hasLockingHandle: false,
        panneauDecoratif: true,
      })
    );
  }
  // Le libellé du bureau est sans accents (« Chene dore ») : corrigé sur le devis.
  if (product.color === 'chene-dore') item.marketingFinition = 'Finition : Chêne doré';
  item.repere = product.room || '';

  const calc = calculateItemPrice({ ...item, includePose: false, remise: 0 });
  const officeUnitHt = Number(calc.unitPriceAfterDiscount) || 0;
  if (!(officeUnitHt > 0)) return { ...base, error: 'no-price' };

  let designation = String(generateDesignation(item, calc, getItemPricingSummary(item, calc)) || '').trim();
  if (type.volet && PARTNER_VOLET_POSE_TYPES[product.poseType]) {
    designation += `\nPose : ${PARTNER_VOLET_POSE_TYPES[product.poseType].toLowerCase()}.`;
  }

  return {
    ...base,
    label: catalogProduct.label || type.label,
    officeUnitHt,
    designation,
    drawing: drawingOf(item),
  };
};

/**
 * Prix de plusieurs lignes avec le catalogue du bureau `catalogue` (document
 * users/{uid}/catalogue/config ; null : catalogue par défaut), en un seul
 * calcul synchrone sous ce catalogue.
 */
export const priceOfficeProductsWith = (catalogue, products = []) =>
  runWithCatalogue(catalogue, () => products.map((product) => priceOfficeProduct(product)));
