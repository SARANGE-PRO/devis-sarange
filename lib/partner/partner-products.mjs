/**
 * partner-products.mjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Menuiseries PVC et volets roulants classiques dans l'espace PARTENAIRE, à
 * côté des volets solaires (qui gardent leur grille, lib/partner/partner-pricing.mjs).
 *
 * Règles décidées par SARANGE (décembre 2026) :
 *  - prix client HT = prix de l'application du bureau (même calcul, même
 *    catalogue : coefficients, vitrages, options) × 0,80, arrondi au centime
 *    par unité ; le partenaire peut l'AUGMENTER ligne par ligne (`unitPriceHt`),
 *    jamais le baisser : un prix plus bas passe par la remise ;
 *  - seulement en blanc ou en bicolore blanc intérieur / gris 7016 extérieur
 *    (volets : blanc, 7016 ou chêne doré) ; le reste passe en devis complémentaire SARANGE ;
 *  - pose : barème dégressif par famille ; le palier se choisit sur le nombre
 *    TOTAL d'appareils du chantier, toutes familles confondues (volets
 *    solaires compris) ;
 *  - parts : partenaire 15 % (fourniture) / 18 % (avec pose), parts internes
 *    du modèle confidentiel, calculées sur le montant AVANT remise ;
 *  - la remise est prise entièrement sur la part du partenaire, refusée quand
 *    cette part deviendrait négative ;
 *  - coûts de revient non connus : la marge de SARANGE n'est pas calculée
 *    (« reste avant coûts » seulement).
 *
 * Module PUR et sans import : chargé aussi par l'écran du partenaire (listes
 * de produits, teintes, vitrages). Les prix du bureau sont calculés côté
 * serveur (lib/partner/partner-office-products.mjs) puis injectés.
 * ─────────────────────────────────────────────────────────────────────────────
 */

/** Prix client = prix de l'application × ce facteur. */
export const PARTNER_PRODUCTS_PRICE_FACTOR = 0.8;

/**
 * Produits proposés, dans l'ordre de l'écran. `family` choisit le barème de
 * pose, `category` le poids des déchets (WASTE_FACTORS du bureau).
 */
export const PARTNER_PRODUCT_TYPES = Object.freeze([
  { id: 'fenetre-1v', label: 'Fenêtre 1 vantail', group: 'Fenêtres', family: 'menuiserie', category: 'fenetres', ob: true, vent: true, lock: true },
  { id: 'fenetre-2v', label: 'Fenêtre 2 vantaux', group: 'Fenêtres', family: 'menuiserie', category: 'fenetres', ob: true, vent: true, lock: true },
  { id: 'fenetre-3v', label: 'Fenêtre 3 vantaux', group: 'Fenêtres', family: 'menuiserie', category: 'fenetres', ob: true, vent: true, lock: true },
  { id: 'fenetre-4v', label: 'Fenêtre 4 vantaux', group: 'Fenêtres', family: 'menuiserie', category: 'fenetres', ob: true, vent: true, lock: true },
  { id: 'fenetre-2v1f', label: 'Fenêtre 2 vantaux + 1 fixe', group: 'Fenêtres', family: 'menuiserie', category: 'fenetres', ob: true, vent: true, lock: true },
  { id: 'fenetre-2v2f', label: 'Fenêtre 2 vantaux + 2 fixes', group: 'Fenêtres', family: 'menuiserie', category: 'fenetres', ob: true, vent: true, lock: true },
  { id: 'fenetre-fixe', label: 'Fenêtre fixe', group: 'Fenêtres', family: 'menuiserie', category: 'fenetres', ob: false, vent: false, lock: false },
  { id: 'fenetre-soufflet', label: 'Fenêtre soufflet', group: 'Fenêtres', family: 'menuiserie', category: 'fenetres', ob: false, vent: true, lock: false },
  { id: 'pf-1v', label: 'Porte-fenêtre 1 vantail', group: 'Portes-fenêtres', family: 'menuiserie', category: 'portes-fenetres', ob: true, vent: true, lock: true },
  { id: 'pf-2v', label: 'Porte-fenêtre 2 vantaux', group: 'Portes-fenêtres', family: 'menuiserie', category: 'portes-fenetres', ob: true, vent: true, lock: true },
  { id: 'pf-3v', label: 'Porte-fenêtre 3 vantaux', group: 'Portes-fenêtres', family: 'menuiserie', category: 'portes-fenetres', ob: true, vent: true, lock: true },
  { id: 'pf-2v1f', label: 'Porte-fenêtre 2 vantaux + 1 fixe', group: 'Portes-fenêtres', family: 'menuiserie', category: 'portes-fenetres', ob: true, vent: true, lock: true },
  { id: 'pf-2v2f', label: 'Porte-fenêtre 2 vantaux + 2 fixes', group: 'Portes-fenêtres', family: 'menuiserie', category: 'portes-fenetres', ob: true, vent: true, lock: true },
  { id: 'coulissant-2v2r', label: 'Coulissant 2 vantaux', group: 'Coulissants', family: 'menuiserie', category: 'coulissants', ob: false, vent: false, lock: false },
  { id: 'porte-reno', label: "Porte d'entrée", group: "Portes d'entrée", family: 'porte', category: 'portes', ob: false, vent: false, lock: false, door: true },
  { id: 'volet-radio', label: 'Volet roulant radio', group: 'Volets roulants (hors solaire)', family: 'volet', category: 'volets', ob: false, vent: false, lock: false, volet: true },
  { id: 'volet-filaire', label: 'Volet roulant filaire', group: 'Volets roulants (hors solaire)', family: 'volet', category: 'volets', ob: false, vent: false, lock: false, volet: true },
  { id: 'volet-manuel', label: 'Volet roulant manuel', group: 'Volets roulants (hors solaire)', family: 'volet', category: 'volets', ob: false, vent: false, lock: false, volet: true },
]);

const PRODUCT_BY_ID = new Map(PARTNER_PRODUCT_TYPES.map((type) => [type.id, type]));

export const getPartnerProductType = (productId) => PRODUCT_BY_ID.get(productId) || null;

/** Teintes possibles (le reste : devis complémentaire SARANGE). */
export const PARTNER_PRODUCT_COLORS = Object.freeze({
  menuiserie: [
    { id: 'blanc', label: 'Blanc' },
    { id: 'bicolore-7016', label: 'Blanc intérieur / gris anthracite 7016 extérieur' },
  ],
  volet: [
    { id: 'blanc', label: 'Blanc' },
    { id: 'ral-7016', label: 'Gris anthracite RAL 7016' },
    { id: 'chene-dore', label: 'Chêne doré' },
  ],
});

export const partnerProductColors = (productId) =>
  getPartnerProductType(productId)?.volet ? PARTNER_PRODUCT_COLORS.volet : PARTNER_PRODUCT_COLORS.menuiserie;

/** Vitrages proposés (codes du tarif vitrage du bureau, version PVC). */
export const PARTNER_GLAZINGS = Object.freeze([
  { code: 'VI-01', label: 'Double vitrage clair (standard)' },
  { code: 'VI-03', label: 'Dépoli / granité (salle de bains, WC)' },
  { code: 'VI-11', label: 'Sécurité feuilleté 44.2' },
  { code: 'VI-02', label: 'Acoustique' },
  { code: 'VI-09', label: 'Contrôle solaire' },
]);
const GLAZING_CODES = new Set(PARTNER_GLAZINGS.map((glazing) => glazing.code));

/** Remplissage d'une porte d'entrée. */
export const PARTNER_DOOR_FILLINGS = Object.freeze([
  { id: 'vitree', label: 'Vitrée' },
  { id: 'pleine', label: 'Pleine (panneau isolant)' },
  { id: 'deco', label: 'Panneau décoratif' },
]);
const DOOR_FILLINGS = new Set(PARTNER_DOOR_FILLINGS.map((filling) => filling.id));

/** Type de pose d'un volet (description seulement). */
export const PARTNER_VOLET_POSE_TYPES = Object.freeze({
  facade: 'En façade',
  'sous-linteau': 'Sous linteau',
  'sous-linteau-inverse': 'Sous linteau inversé',
});

/**
 * Barèmes de pose HT par appareil. Le palier (même découpage que la grille
 * des volets solaires : 1, 2, 3 à 5, 6 à 9, 10 et plus) se choisit sur le
 * nombre total d'appareils du chantier.
 */
export const PARTNER_POSE_TIER_BOUNDS = Object.freeze([
  { min: 1, max: 1 },
  { min: 2, max: 2 },
  { min: 3, max: 5 },
  { min: 6, max: 9 },
  { min: 10, max: null },
]);

export const PARTNER_PRODUCT_POSE_SCALES = Object.freeze({
  // Volets roulants classiques : barème des volets solaires + 50 €.
  volet: [300, 270, 240, 225, 210],
  // Fenêtres, portes-fenêtres, coulissants : plancher 250 €.
  menuiserie: [340, 310, 280, 265, 250],
  // Portes d'entrée : plancher 400 €.
  porte: [490, 460, 430, 415, 400],
});

export const partnerPoseTierIndex = (siteCount) => {
  const count = Math.max(0, Math.round(Number(siteCount) || 0));
  if (!count) return -1;
  return PARTNER_POSE_TIER_BOUNDS.findIndex((tier) => count >= tier.min && (tier.max === null || count <= tier.max));
};

export const getPartnerProductPosePrice = (family, siteCount) => {
  const index = partnerPoseTierIndex(siteCount);
  const scale = PARTNER_PRODUCT_POSE_SCALES[family];
  return index >= 0 && scale ? scale[index] : 0;
};

const EPSILON = 1e-9;
const roundCurrency = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const floorTo = (value, step) => Math.floor(value / step + EPSILON) * step;
const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const clampInt = (value, min, max) => {
  const number = Math.round(Number(value));
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : 0;
};

const MAX_PRODUCTS = 60;
const MAX_UNIT_PRICE_HT = 1_000_000;

/* ─── Saisie ─────────────────────────────────────────────────────────────── */

/**
 * Lignes « produit » reçues du navigateur : champs connus seulement, bornés,
 * options remises à zéro quand elles ne s'appliquent pas au produit. La pièce
 * et les remarques de chantier voyagent avec la ligne (sans effet sur le prix).
 */
export const sanitizePartnerProductsInput = (raw) =>
  (Array.isArray(raw) ? raw : []).slice(0, MAX_PRODUCTS).map((entry, index) => {
    const source = entry && typeof entry === 'object' ? entry : {};
    const type = getPartnerProductType(source.productId) || PARTNER_PRODUCT_TYPES[0];
    const colors = partnerProductColors(type.id);
    const unitPriceHt = Math.min(MAX_UNIT_PRICE_HT, roundCurrency(Number(source.unitPriceHt) || 0));
    const isGlazed = !type.volet && (!type.door || source.doorFilling === 'vitree' || !DOOR_FILLINGS.has(source.doorFilling));
    return {
      id: text(source.id, 40) || `produit-${index + 1}`,
      productId: type.id,
      widthMm: clampInt(source.widthMm, 0, 20000),
      heightMm: clampInt(source.heightMm, 0, 20000),
      quantity: clampInt(source.quantity, 0, 999),
      color: colors.some((color) => color.id === source.color) ? source.color : colors[0].id,
      glazing: isGlazed && GLAZING_CODES.has(source.glazing) ? source.glazing : 'VI-01',
      doorFilling: type.door ? (DOOR_FILLINGS.has(source.doorFilling) ? source.doorFilling : 'vitree') : '',
      ob: type.ob && source.ob === true,
      vent: type.vent && source.vent === true,
      lockingHandle: type.lock && source.lockingHandle === true,
      poseType: type.volet && PARTNER_VOLET_POSE_TYPES[source.poseType] ? source.poseType : '',
      room: text(source.room, 60),
      siteNote: String(source.siteNote ?? '').trim().slice(0, 400),
      // Omis plutôt que laissé à undefined (refusé par Firestore).
      ...(unitPriceHt > 0 ? { unitPriceHt } : {}),
    };
  });

/* ─── Calcul ─────────────────────────────────────────────────────────────── */

const LINE_ERRORS = Object.freeze({
  quantity: () => 'Quantité manquante.',
  dimensions: () => 'Cotes manquantes.',
  'out-of-grid': (line) =>
    `${line.label} ${line.widthMm} × ${line.heightMm} mm hors grille : faites une demande à SARANGE.`,
  'no-price': (line) => `${line.label} : pas de prix à ces cotes, faites une demande à SARANGE.`,
});

/**
 * Lignes « produit » d'un dossier, une fois les prix du bureau connus.
 *
 * @param {object} input
 * @param {Array} input.lines  lignes sanitizePartnerProductsInput enrichies par le
 *        serveur : `officeUnitHt` (prix HT unitaire de l'application, sans pose
 *        ni remise), `label`, `designation`, `drawing`, ou `error`
 * @param {boolean} input.withPose
 * @param {number} input.siteCount  nombre total d'appareils du chantier (palier de pose)
 * @param {number} input.discountPercent  remise globale du devis
 * @param {number} input.partnerRate  part du partenaire (fourniture ou pose)
 * @param {Array<{id,label,rate}>} [input.internalShares]  parts internes (modèle confidentiel)
 * @param {number} [input.savRate]  provision SAV (modèle confidentiel)
 */
export const computePartnerProducts = ({
  lines = [],
  withPose = false,
  siteCount = 0,
  discountPercent = 0,
  partnerRate = 0,
  internalShares = [],
  savRate = 0,
}) => {
  const issues = [];
  const priced = lines.map((line) => {
    const type = getPartnerProductType(line.productId);
    const base = {
      id: line.id,
      productId: line.productId,
      label: line.label || type?.label || 'Produit',
      family: type?.family || 'menuiserie',
      widthMm: line.widthMm,
      heightMm: line.heightMm,
      quantity: Math.max(0, Math.round(Number(line.quantity) || 0)),
      color: line.color,
      room: String(line.room || ''),
    };
    const error = !base.quantity
      ? 'quantity'
      : !(base.widthMm > 0 && base.heightMm > 0)
        ? 'dimensions'
        : line.error || (Number(line.officeUnitHt) > 0 ? null : 'no-price');
    if (error) {
      const message = (LINE_ERRORS[error] || LINE_ERRORS['no-price'])(base);
      issues.push({ code: LINE_ERRORS[error] ? error : 'no-price', lineId: base.id, message });
      return { ...base, error };
    }
    const publicUnitHt = roundCurrency(Number(line.officeUnitHt) * PARTNER_PRODUCTS_PRICE_FACTOR);
    // Prix choisi par le partenaire : retenu seulement s'il est plus haut.
    const unitHt = Math.max(publicUnitHt, roundCurrency(Number(line.unitPriceHt) || 0));
    const poseUnitHt = withPose ? getPartnerProductPosePrice(base.family, siteCount) : 0;
    return {
      ...base,
      publicUnitHt,
      unitHt,
      totalHt: roundCurrency(unitHt * base.quantity),
      poseUnitHt,
      poseTotalHt: roundCurrency(poseUnitHt * base.quantity),
      designation: String(line.designation || ''),
      drawing: line.drawing || null,
    };
  });

  const valid = priced.filter((line) => !line.error);
  const units = valid.reduce((sum, line) => sum + line.quantity, 0);
  const suppliesHt = roundCurrency(valid.reduce((sum, line) => sum + line.totalHt, 0));
  const poseTotalHt = roundCurrency(valid.reduce((sum, line) => sum + line.poseTotalHt, 0));
  const beforeDiscountHt = roundCurrency(suppliesHt + poseTotalHt);
  const percent = Math.min(100, Math.max(0, Number(discountPercent) || 0));
  const discountHt = roundCurrency((beforeDiscountHt * percent) / 100);
  const soldHt = roundCurrency(beforeDiscountHt - discountHt);

  // Parts calculées AVANT remise ; la remise est retirée de la seule part du
  // partenaire.
  const rate = Math.max(0, Number(partnerRate) || 0);
  const standardPartnerAmount = roundCurrency(beforeDiscountHt * rate);
  const rawPartnerAmount = roundCurrency(standardPartnerAmount - discountHt);
  const blocked = units > 0 && rawPartnerAmount < -0.005;
  const maxDiscountPercent = floorTo(rate * 100, 0.01);
  if (blocked) {
    issues.push({
      code: 'discount-blocked',
      message: `Remise trop forte : sur les menuiseries et volets hors solaire, elle est prise sur votre part, qui deviendrait négative (maximum ${maxDiscountPercent.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %).`,
    });
  }
  const partnerAmount = roundCurrency(Math.max(0, rawPartnerAmount));
  const shares = (internalShares || []).map((share) => ({
    id: String(share.id),
    label: String(share.label || share.id),
    rate: Number(share.rate) || 0,
    amount: roundCurrency(beforeDiscountHt * (Number(share.rate) || 0)),
  }));
  const sharesHt = shares.reduce((sum, share) => sum + share.amount, 0);
  const sav = roundCurrency(soldHt * (Number(savRate) || 0));

  return {
    lines: priced,
    units,
    suppliesHt,
    poseTotalHt,
    beforeDiscountHt,
    discountPercent: percent,
    discountHt,
    soldHt,
    partner: {
      rate,
      amount: partnerAmount,
      standardAmount: standardPartnerAmount,
      maxDiscountPercent,
      blocked,
    },
    issues,
    // Confidentiel : retiré de la vue partenaire avec le reste de `internal`.
    internal: {
      shares,
      sav,
      sarangeBeforeCosts: roundCurrency(soldHt - partnerAmount - sharesHt - sav),
      costsKnown: false,
    },
  };
};

/* ─── Évacuation ─────────────────────────────────────────────────────────── */

/** Surfaces des produits pour l'évacuation (poids au m² de leur famille). */
export const partnerProductWasteEntries = (products = [], kgPerM2ByCategory = {}) =>
  products
    .map((product) => {
      const type = getPartnerProductType(product?.productId);
      return type
        ? {
            widthMm: Number(product.widthMm) || 0,
            heightMm: Number(product.heightMm) || 0,
            quantity: Number(product.quantity) || 0,
            kgPerM2: Number(kgPerM2ByCategory[type.category]) || 0,
          }
        : null;
    })
    .filter(Boolean);
