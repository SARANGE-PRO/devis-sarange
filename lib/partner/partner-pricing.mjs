/**
 * partner-pricing.mjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Moteur de prix et de répartition d'un dossier PARTENAIRE (volets roulants
 * solaires vendus par un apporteur au nom de SARANGE, vente directe).
 *
 * Module PUR (aucun import, aucune donnée) : la grille publique (`tarif`, voir
 * data/partner/*.json) et le modèle économique confidentiel (`model`, lu dans
 * Firestore côté serveur uniquement) sont INJECTÉS. Le dépôt étant public,
 * aucun coût, taux interne ni seuil ne doit figurer dans ce fichier.
 *
 * Règles (reprises du modèle de calcul validé, onglet « Simulateur ») :
 *  - prix public HT = prix public TTC de la grille / (1 + TVA fourniture) ;
 *  - teinte avec plus-value (chêne doré) : prix TTC de la grille majoré, arrondi
 *    à l'euro ; le coût matière est majoré du même taux, pour que la remise
 *    maximale reste calculée sur un coût réaliste ;
 *  - une cote tableau est arrondie à la taille SUPÉRIEURE de la grille ;
 *  - pose : prix dégressif par volet selon le nombre total de volets du
 *    dossier, relevé si besoin au « plancher automatique » qui garantit les
 *    seuils de marge (arrondi à l'euro supérieur, même prix pour chaque volet) ;
 *  - assiette des commissions = CA HT − transport refacturé au coût réel
 *    − évacuation (hors commission) ;
 *  - part du partenaire = taux « fourniture seule » ou « avec pose » × assiette ;
 *    parts internes (model.internalShares) = taux × assiette ; provision SAV =
 *    taux × CA HT ;
 *  - remise maximale = celle qui laisse la marge contributive et la marge
 *    complète de SARANGE au niveau des seuils du modèle ;
 *  - AU-DELÀ (remise « forcée », double confirmation exigée) : la marge de
 *    SARANGE reste figée à son niveau au maximum autorisé, les parts internes
 *    restent proportionnelles au CA réel, le surplus de remise est pris sur la
 *    part du partenaire ; refusé quand cette part deviendrait négative.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { computePartnerProducts, sanitizePartnerProductsInput } from './partner-products.mjs';

export const PARTNER_COLORS = Object.freeze({
  blanc: { id: 'blanc', label: 'Blanc', standard: true },
  'ral-7016': { id: 'ral-7016', label: 'Gris anthracite RAL 7016', standard: true },
  // Plus-value de vente sur la grille (blanc et 7016 au même prix).
  'chene-dore': { id: 'chene-dore', label: 'Chêne doré', standard: true, surchargeRate: 0.15 },
  autre: { id: 'autre', label: 'Autre teinte (prix à confirmer)', standard: false },
});

export const PARTNER_EXTRA_KINDS = Object.freeze({
  EVACUATION: 'evacuation',
  DELIVERY: 'livraison',
});

const EPSILON = 1e-9;

export const roundCurrency = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const toPositiveInt = (value) => {
  const number = Math.round(Number(value));
  return Number.isFinite(number) && number > 0 ? number : 0;
};

const toAmount = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

const floorTo = (value, step) => Math.floor(value / step + EPSILON) * step;

// ─── Grille ──────────────────────────────────────────────────────────────────

const tariffIndexCache = new WeakMap();

/** Index de la grille : largeurs triées et hauteurs triées par largeur. */
const getTariffIndex = (tarif) => {
  if (tariffIndexCache.has(tarif)) return tariffIndexCache.get(tarif);
  const byWidth = new Map();
  for (const [width, height, publicTtc, coffreMm, motorNm, validated] of tarif?.sizes || []) {
    if (!byWidth.has(width)) byWidth.set(width, []);
    byWidth.get(width).push({ width, height, publicTtc, coffreMm, motorNm, validated: validated === true });
  }
  const widths = [...byWidth.keys()].sort((a, b) => a - b);
  widths.forEach((width) => byWidth.get(width).sort((a, b) => a.height - b.height));
  const index = { widths, byWidth };
  tariffIndexCache.set(tarif, index);
  return index;
};

/**
 * Taille de grille retenue pour une cote tableau (mm) : plus petite largeur
 * ≥ L, puis plus petite hauteur ≥ H disponible à cette largeur (les deux
 * références 2150 mm n'existent qu'en 1200 et 1600). null si hors grille.
 */
export const findTariffSize = (tarif, widthMm, heightMm) => {
  const width = toPositiveInt(widthMm);
  const height = toPositiveInt(heightMm);
  if (!width || !height) return null;
  const { widths, byWidth } = getTariffIndex(tarif);
  for (const candidateWidth of widths) {
    if (candidateWidth < width) continue;
    const match = byWidth.get(candidateWidth).find((entry) => entry.height >= height);
    if (match) return match;
  }
  return null;
};

/** Bornes de la grille, pour les messages de saisie. */
export const getTariffBounds = (tarif) => {
  const { widths, byWidth } = getTariffIndex(tarif);
  const heights = widths.flatMap((width) => byWidth.get(width).map((entry) => entry.height));
  return {
    minWidth: widths[0] || 0,
    maxWidth: widths[widths.length - 1] || 0,
    minHeight: heights.length ? Math.min(...heights) : 0,
    maxHeight: heights.length ? Math.max(...heights) : 0,
  };
};

/** Prix de pose HT par volet selon le nombre total de volets du dossier. */
export const getPoseTierPrice = (tarif, voletCount) => {
  const count = toPositiveInt(voletCount);
  if (!count) return 0;
  const tier = (tarif?.poseTiers || []).find(
    (entry) => count >= entry.min && (entry.max === null || entry.max === undefined || count <= entry.max)
  );
  return tier ? Number(tier.priceHt) : 0;
};

// ─── Modèle ──────────────────────────────────────────────────────────────────

const REQUIRED_HYPOTHESES = [
  'workshopHourlyCost',
  'workshopHoursPerUnit',
  'packagingPerUnit',
  'fixedCostPerUnit',
  'poseCostPerUnit',
  'partnerRateSupply',
  'partnerRateWithPose',
  'savRate',
  'minContributionRate',
  'minFullMarginRate',
];

/** Vérifie qu'un modèle confidentiel est exploitable ; lève une erreur sinon. */
export const assertPartnerModel = (model) => {
  const hypotheses = model?.hypotheses || {};
  const missing = REQUIRED_HYPOTHESES.filter((key) => !Number.isFinite(Number(hypotheses[key])));
  if (missing.length) {
    throw new Error(`Modèle partenaire incomplet (${missing.join(', ')}).`);
  }
  if (!model.materialCosts || typeof model.materialCosts !== 'object') {
    throw new Error('Modèle partenaire incomplet (coûts matière).');
  }
  return model;
};

/**
 * Contrôle d'un modèle avant publication : complet, du bon partenaire, et
 * couvrant chaque taille et chaque accessoire de la grille publique.
 */
export const assertPartnerModelMatchesTarif = (model, tarif) => {
  assertPartnerModel(model);
  if (model.partnerId !== tarif?.partnerId) {
    throw new Error(`Modèle d'un autre partenaire (${model.partnerId || 'inconnu'}).`);
  }
  if (!String(model.version || '').trim()) throw new Error('Modèle sans version.');
  const missingSizes = (tarif.sizes || []).filter(([w, h]) => !Number.isFinite(Number(model.materialCosts[`${w}x${h}`])));
  if (missingSizes.length) throw new Error(`${missingSizes.length} tailles sans coût matière dans le modèle.`);
  const missingAccessories = (tarif.accessories || []).filter(
    (entry) => !Number.isFinite(Number(model.accessoryCosts?.[entry.id]))
  );
  if (missingAccessories.length) throw new Error('Accessoires sans coût dans le modèle.');
  const shares = model.internalShares || [];
  if (!Array.isArray(shares) || shares.some((share) => !share?.id || !Number.isFinite(Number(share.rate)))) {
    throw new Error('Parts internes invalides dans le modèle.');
  }
  return model;
};

const HYPOTHESIS_RATES = new Set([
  'partnerRateSupply',
  'partnerRateWithPose',
  'savRate',
  'minContributionRate',
  'minFullMarginRate',
]);

/**
 * Hypothèses modifiées par un administrateur (espace d'administration) :
 * chaque valeur connue, bornée (taux entre 0 et 0,9, montants entre 0 et
 * 100 000), parts internes existantes seulement (taux modifiable, jamais
 * l'identifiant). Refuse un jeu où les taux ne laissent plus rien à couvrir
 * les coûts. `base` : modèle publié dont on part.
 * @returns {{hypotheses: object, internalShares: Array}}
 */
export const sanitizePartnerHypotheses = (raw, base) => {
  assertPartnerModel(base);
  const source = raw && typeof raw === 'object' ? raw : {};
  const hypotheses = {};
  for (const key of REQUIRED_HYPOTHESES) {
    const value = Number(source.hypotheses?.[key] ?? base.hypotheses[key]);
    const max = HYPOTHESIS_RATES.has(key) ? 0.9 : 100000;
    if (!Number.isFinite(value) || value < 0 || value > max) {
      throw new Error(`Valeur invalide pour ${key}.`);
    }
    hypotheses[key] = value;
  }
  const requestedShares = new Map(
    (Array.isArray(source.internalShares) ? source.internalShares : []).map((share) => [String(share?.id), share])
  );
  const internalShares = (base.internalShares || []).map((share) => {
    const requested = requestedShares.get(String(share.id));
    const rate = Number(requested?.rate ?? share.rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 0.9) throw new Error(`Taux invalide pour ${share.label || share.id}.`);
    return { id: String(share.id), label: String(share.label || share.id), rate };
  });
  const internalRate = internalShares.reduce((sum, share) => sum + share.rate, 0);
  const worstRate =
    Math.max(hypotheses.partnerRateSupply, hypotheses.partnerRateWithPose) +
    internalRate +
    hypotheses.savRate +
    Math.max(hypotheses.minContributionRate, hypotheses.minFullMarginRate);
  if (worstRate >= 0.95) {
    throw new Error('Les parts, la provision SAV et le seuil de marge dépassent 95 % du chiffre d’affaires.');
  }
  return { hypotheses, internalShares };
};

const sizeKey = (entry) => `${entry.width}x${entry.height}`;

// ─── Calcul d'un dossier ─────────────────────────────────────────────────────

/**
 * @param {object} input
 * @param {object} input.tarif   grille publique (data/partner/<id>-tarif.json)
 * @param {object} input.model   modèle confidentiel (Firestore, serveur)
 * @param {object} input.dossier
 * @param {boolean} input.dossier.withPose
 * @param {Array<{id?, widthMm, heightMm, quantity, color?, unitPriceHt?, specialColorPublicTtc?}>} input.dossier.volets
 *        unitPriceHt : prix de vente HT unitaire choisi par le partenaire (absent = prix public) ;
 *        specialColorPublicTtc : prix public TTC validé par SARANGE pour une teinte hors standard.
 * @param {Array<{id, quantity, unitPriceHt?}>} [input.dossier.accessories]
 * @param {number} [input.dossier.discountPercent]  remise globale sur fourniture, accessoires et pose
 * @param {Array<{kind, label?, amountHt, costHt?}>} [input.dossier.extras]  évacuation, livraison
 * @param {number} [input.dossier.vatRate]  taux de TVA en % (20 par défaut)
 * @param {boolean} [input.dossier.forcedDiscountConfirmed]  double confirmation d'une remise forcée
 * @param {Array} [input.products]  menuiseries et volets hors solaire, déjà chiffrés au prix
 *        du bureau par le serveur (lib/partner/partner-office-products.mjs) : voir
 *        computePartnerProducts (lib/partner/partner-products.mjs)
 */
export const computePartnerDossier = ({ tarif, model, dossier = {}, products = [] }) => {
  assertPartnerModel(model);
  const h = Object.fromEntries(REQUIRED_HYPOTHESES.map((key) => [key, Number(model.hypotheses[key])]));
  const vatSupply = Number.isFinite(Number(tarif?.vatSupply)) ? Number(tarif.vatSupply) : 0.2;
  const withPose = dossier.withPose === true;
  const partnerRate = withPose ? h.partnerRateWithPose : h.partnerRateSupply;
  const internalShares = (model.internalShares || []).map((share) => ({
    id: String(share.id),
    label: String(share.label || share.id),
    rate: Number(share.rate) || 0,
  }));
  const internalRate = internalShares.reduce((sum, share) => sum + share.rate, 0);
  const workshopPerUnit = h.workshopHourlyCost * h.workshopHoursPerUnit;
  const issues = [];

  // ── Volets ────────────────────────────────────────────────────────────────
  const lines = (dossier.volets || []).map((volet, index) => {
    const quantity = toPositiveInt(volet.quantity);
    const color = PARTNER_COLORS[volet.color] ? volet.color : 'blanc';
    const size = findTariffSize(tarif, volet.widthMm, volet.heightMm);
    const base = {
      id: volet.id || `volet-${index + 1}`,
      widthMm: toPositiveInt(volet.widthMm),
      heightMm: toPositiveInt(volet.heightMm),
      quantity,
      color,
    };
    if (!quantity) {
      issues.push({ code: 'quantity', lineId: base.id, message: 'Quantité manquante.' });
      return { ...base, error: 'quantity' };
    }
    if (!size) {
      issues.push({
        code: 'out-of-grid',
        lineId: base.id,
        message: `Dimensions ${base.widthMm} × ${base.heightMm} mm hors grille : contactez SARANGE.`,
      });
      return { ...base, error: 'out-of-grid' };
    }

    const special = !PARTNER_COLORS[color].standard;
    const specialTtc = toAmount(volet.specialColorPublicTtc);
    const pricePending = special && !specialTtc;
    if (pricePending) {
      issues.push({
        code: 'price-pending',
        lineId: base.id,
        message: 'Teinte hors standard : prix en attente du fournisseur, envoi en estimation uniquement.',
      });
    }
    // Prix unitaire HT arrondi au centime PUIS multiplié par la quantité :
    // c'est la règle de tous les devis SARANGE (« PU affiché × Qté = total »),
    // et le devis envoyé au client doit retomber exactement sur ce calcul.
    const colorFactor = 1 + (Number(PARTNER_COLORS[color].surchargeRate) || 0);
    const gridTtc = colorFactor > 1 ? Math.round(size.publicTtc * colorFactor) : size.publicTtc;
    const publicUnitHt = roundCurrency((special && specialTtc ? specialTtc : gridTtc) / (1 + vatSupply));
    const requestedUnitHt = roundCurrency(toAmount(volet.unitPriceHt));
    const unitHt = requestedUnitHt || publicUnitHt;
    const materialCost = Number(model.materialCosts[sizeKey(size)]) * colorFactor;
    if (!Number.isFinite(materialCost)) {
      throw new Error(`Coût matière absent du modèle pour ${sizeKey(size)}.`);
    }

    return {
      ...base,
      gridWidth: size.width,
      gridHeight: size.height,
      coffreMm: size.coffreMm,
      motorNm: size.motorNm,
      validated: size.validated,
      pricePending,
      publicUnitHt: roundCurrency(publicUnitHt),
      unitHt: roundCurrency(unitHt),
      publicTotalHt: roundCurrency(publicUnitHt * quantity),
      totalHt: roundCurrency(unitHt * quantity),
      materialCost,
    };
  });

  const pricedLines = lines.filter((line) => !line.error);
  const voletCount = pricedLines.reduce((sum, line) => sum + line.quantity, 0);
  // Autres produits chiffrables : ils comptent dans le palier de pose de tout
  // le chantier, volets solaires compris.
  const productUnits = (products || []).reduce(
    (sum, line) =>
      !line?.error && Number(line?.officeUnitHt) > 0 && line.widthMm > 0 && line.heightMm > 0
        ? sum + toPositiveInt(line.quantity)
        : sum,
    0
  );
  const siteCount = voletCount + productUnits;

  // ── Accessoires ───────────────────────────────────────────────────────────
  const accessoryCatalogue = new Map((tarif?.accessories || []).map((entry) => [entry.id, entry]));
  const accessories = (dossier.accessories || [])
    .map((accessory) => {
      const entry = accessoryCatalogue.get(accessory.id);
      const quantity = toPositiveInt(accessory.quantity);
      if (!entry || !quantity) return null;
      const cost = Number(model.accessoryCosts?.[entry.id]);
      if (!Number.isFinite(cost)) {
        throw new Error(`Coût d'achat absent du modèle pour l'accessoire ${entry.id}.`);
      }
      const publicUnitHt = roundCurrency(entry.publicTtc / (1 + vatSupply));
      const unitHt = roundCurrency(toAmount(accessory.unitPriceHt)) || publicUnitHt;
      return {
        id: entry.id,
        label: entry.label,
        quantity,
        publicUnitHt: roundCurrency(publicUnitHt),
        unitHt: roundCurrency(unitHt),
        publicTotalHt: roundCurrency(publicUnitHt * quantity),
        totalHt: roundCurrency(unitHt * quantity),
        cost,
      };
    })
    .filter(Boolean);

  // ── Coûts directs (volets + accessoires) ──────────────────────────────────
  const voletDirectCost = pricedLines.reduce(
    (sum, line) =>
      sum +
      (line.materialCost + workshopPerUnit + (withPose ? h.poseCostPerUnit : h.packagingPerUnit)) * line.quantity,
    0
  );
  const accessoriesCost = accessories.reduce((sum, item) => sum + item.cost * item.quantity, 0);

  // ── Pose : palier dégressif, relevé au plancher automatique ───────────────
  let pose = null;
  if (withPose && voletCount > 0) {
    const tierHt = getPoseTierPrice(tarif, siteCount);
    const deduction = 1 - internalRate - partnerRate - h.savRate;
    const neededVoletHt = Math.max(
      voletDirectCost / (deduction - h.minContributionRate),
      (voletDirectCost + h.fixedCostPerUnit * voletCount) / (deduction - h.minFullMarginRate)
    );
    const voletPublicHt = pricedLines.reduce((sum, line) => sum + line.publicTotalHt, 0);
    const floorPerVolet = Math.ceil((neededVoletHt - voletPublicHt) / voletCount - EPSILON);
    const perVoletHt = Math.max(tierHt, floorPerVolet);
    pose = {
      quantity: voletCount,
      tierHt,
      perVoletHt,
      raisedByFloor: perVoletHt > tierHt,
      totalHt: roundCurrency(perVoletHt * voletCount),
    };
  }
  const poseTotalHt = pose ? pose.totalHt : 0;

  // ── Extras hors commission (évacuation, livraison) ────────────────────────
  const extras = (dossier.extras || [])
    .map((extra) => {
      const amountHt = roundCurrency(toAmount(extra.amountHt));
      if (!amountHt) return null;
      const isDelivery = extra.kind === PARTNER_EXTRA_KINDS.DELIVERY;
      const costHt = roundCurrency(extra.costHt === undefined || extra.costHt === null ? (isDelivery ? amountHt : 0) : toAmount(extra.costHt));
      return {
        kind: isDelivery ? PARTNER_EXTRA_KINDS.DELIVERY : PARTNER_EXTRA_KINDS.EVACUATION,
        label: String(extra.label || (isDelivery ? 'Livraison' : 'Évacuation et recyclage')),
        amountHt,
        costHt,
        // Livraison : exclue à hauteur de son coût réel, le surplus éventuel est
        // commissionné. Évacuation : entièrement hors commission.
        excludedHt: isDelivery ? Math.min(amountHt, costHt) : amountHt,
      };
    })
    .filter(Boolean);
  const extrasHt = roundCurrency(extras.reduce((sum, extra) => sum + extra.amountHt, 0));
  const extrasExcludedHt = roundCurrency(extras.reduce((sum, extra) => sum + extra.excludedHt, 0));
  const extrasCost = extras.reduce((sum, extra) => sum + extra.costHt, 0);

  // ── Montants remisables ───────────────────────────────────────────────────
  const publicHt = roundCurrency(
    pricedLines.reduce((sum, line) => sum + line.publicTotalHt, 0) +
      accessories.reduce((sum, item) => sum + item.publicTotalHt, 0) +
      poseTotalHt
  );
  const beforeDiscountHt = roundCurrency(
    pricedLines.reduce((sum, line) => sum + line.totalHt, 0) +
      accessories.reduce((sum, item) => sum + item.totalHt, 0) +
      poseTotalHt
  );
  const discountPercent = Math.min(100, Math.max(0, Number(dossier.discountPercent) || 0));
  const discountHt = roundCurrency((beforeDiscountHt * discountPercent) / 100);
  const productsPart = computePartnerProducts({
    lines: products || [],
    withPose,
    siteCount,
    discountPercent,
    partnerRate,
    internalShares,
    savRate: h.savRate,
  });
  issues.push(...productsPart.issues);
  const soldHt = roundCurrency(beforeDiscountHt - discountHt);

  const caHt = roundCurrency(soldHt + extrasHt);
  const baseHt = roundCurrency(caHt - extrasExcludedHt);
  const costsTotal = voletDirectCost + accessoriesCost + extrasCost;
  const fixedCosts = h.fixedCostPerUnit * voletCount;
  const variableRate = h.savRate + internalRate + partnerRate;

  // CA minimal tenant les deux seuils, parts proportionnelles (voir en-tête).
  const caAtThreshold = Math.max(
    (costsTotal - (internalRate + partnerRate) * extrasExcludedHt) / (1 - variableRate - h.minContributionRate),
    (costsTotal + fixedCosts - (internalRate + partnerRate) * extrasExcludedHt) /
      (1 - variableRate - h.minFullMarginRate)
  );
  const soldAtThreshold = caAtThreshold - extrasHt;
  const maxDiscountRate = publicHt > 0 ? Math.max(0, 1 - soldAtThreshold / publicHt) : 0;

  const contributionFor = (ca, partnerAmount) =>
    ca - costsTotal - ca * h.savRate - (ca - extrasExcludedHt) * internalRate - partnerAmount;

  // Point de gel de la marge SARANGE : maximum autorisé, ou prix public si les
  // seuils ne sont déjà pas tenus au prix public.
  const freezeSoldHt = Math.min(Math.max(soldAtThreshold, 0), publicHt);
  const freezeCa = freezeSoldHt + extrasHt;
  const frozenContribution = contributionFor(freezeCa, (freezeCa - extrasExcludedHt) * partnerRate);

  const standardPartnerAmount = baseHt * partnerRate;
  const forced = publicHt > 0 && soldHt < freezeSoldHt - 0.005;
  let partnerAmount = standardPartnerAmount;
  if (forced) {
    partnerAmount = caHt - costsTotal - caHt * h.savRate - baseHt * internalRate - frozenContribution;
  }
  // CA en dessous duquel la part du partenaire deviendrait négative.
  const caAtZeroPartner = (costsTotal + frozenContribution - internalRate * extrasExcludedHt) / (1 - h.savRate - internalRate);
  const maxForcedDiscountRate = publicHt > 0 ? Math.max(0, 1 - (caAtZeroPartner - extrasHt) / publicHt) : 0;
  const blocked = forced && partnerAmount < -0.005;
  const needsConfirmation = forced && !blocked && dossier.forcedDiscountConfirmed !== true;

  if (blocked) {
    issues.push({
      code: 'discount-blocked',
      message: `Remise trop forte : votre part deviendrait négative (maximum ${(floorTo(maxForcedDiscountRate * 100, 0.1)).toFixed(1)} %).`,
    });
  } else if (needsConfirmation) {
    issues.push({
      code: 'discount-needs-confirmation',
      message: 'Remise au-delà du maximum : elle est prise sur votre part et doit être confirmée deux fois.',
    });
  }

  const finalPartnerAmount = roundCurrency(Math.max(0, partnerAmount));
  const contribution = contributionFor(caHt, finalPartnerAmount);
  const fullMargin = contribution - fixedCosts;
  const vatRate = Number.isFinite(Number(dossier.vatRate)) ? Number(dossier.vatRate) : vatSupply * 100;
  const effectiveDiscountRate = publicHt > 0 ? 1 - soldHt / publicHt : 0;

  // ── Dossier complet : volets solaires + autres produits ───────────────────
  // Les autres produits ont leurs propres règles (computePartnerProducts) ; la
  // remise du devis est la même pour tous, ses deux parts sont additionnées.
  const P = productsPart;
  const totalBeforeDiscountHt = roundCurrency(beforeDiscountHt + P.beforeDiscountHt);
  const totalDiscountHt = roundCurrency(discountHt + P.discountHt);
  const totalSoldHt = roundCurrency(soldHt + P.soldHt);
  const totalHt = roundCurrency(caHt + P.soldHt);
  const vatHt = roundCurrency((totalHt * vatRate) / 100);
  const itemCount = voletCount + P.units;

  const blockingCodes = ['quantity', 'out-of-grid', 'dimensions', 'no-price', 'price-pending', 'discount-blocked', 'discount-needs-confirmation'];
  const hasBlockingIssue = issues.some((issue) => blockingCodes.includes(issue.code));
  const estimateBlockingCodes = ['quantity', 'out-of-grid', 'dimensions', 'no-price', 'discount-blocked'];

  // Parts internes : volets solaires (assiette après remise) + autres produits
  // (assiette avant remise), additionnées par part.
  const sharesById = new Map(
    internalShares.map((share) => [share.id, { ...share, amount: roundCurrency(baseHt * share.rate) }])
  );
  for (const share of P.internal.shares) {
    const entry = sharesById.get(share.id);
    if (entry) entry.amount = roundCurrency(entry.amount + share.amount);
  }

  return {
    withPose,
    lines: lines.map(({ materialCost, ...line }) => line),
    accessories: accessories.map(({ cost, ...item }) => item),
    pose,
    products: {
      lines: P.lines,
      units: P.units,
      suppliesHt: P.suppliesHt,
      poseTotalHt: P.poseTotalHt,
      beforeDiscountHt: P.beforeDiscountHt,
      discountHt: P.discountHt,
      soldHt: P.soldHt,
    },
    extras: extras.map(({ costHt, excludedHt, ...extra }) => extra),
    totals: {
      publicHt,
      beforeDiscountHt: totalBeforeDiscountHt,
      discountPercent,
      discountHt: totalDiscountHt,
      soldHt: totalSoldHt,
      extrasHt,
      ht: totalHt,
      vatRate,
      vat: vatHt,
      ttc: roundCurrency(totalHt + vatHt),
    },
    partner: {
      rate: partnerRate,
      amount: roundCurrency(finalPartnerAmount + P.partner.amount),
      standardAmount: roundCurrency(standardPartnerAmount + P.partner.standardAmount),
      effectiveDiscountPercent: roundCurrency(effectiveDiscountRate * 100),
      maxDiscountPercent: floorTo(maxDiscountRate * 100, 0.01),
      maxForcedDiscountPercent: floorTo(maxForcedDiscountRate * 100, 0.01),
      // Autres produits : toute remise y est prise sur la part du partenaire.
      hasSolar: voletCount > 0,
      hasProducts: P.units > 0,
      productsAmount: P.partner.amount,
      productsMaxDiscountPercent: P.partner.maxDiscountPercent,
      forced,
      needsConfirmation,
      blocked: blocked || P.partner.blocked,
    },
    status: {
      canSend: itemCount > 0 && !hasBlockingIssue,
      canEstimate: itemCount > 0 && !issues.some((issue) => estimateBlockingCodes.includes(issue.code)),
      issues,
    },
    internal: {
      voletCount,
      productCount: P.units,
      itemCount,
      commissionBaseHt: roundCurrency(baseHt + P.beforeDiscountHt),
      costs: {
        volets: roundCurrency(voletDirectCost),
        accessories: roundCurrency(accessoriesCost),
        extras: roundCurrency(extrasCost),
        total: roundCurrency(costsTotal),
        fixed: roundCurrency(fixedCosts),
        // Coûts de revient des autres produits pas encore connus.
        productsKnown: P.units === 0,
      },
      sav: roundCurrency(caHt * h.savRate + P.internal.sav),
      shares: [...sharesById.values()],
      // Marge des volets solaires (et extras) seulement.
      sarange: {
        contribution: roundCurrency(contribution),
        contributionRate: caHt > 0 ? contribution / caHt : 0,
        fullMargin: roundCurrency(fullMargin),
        fullMarginRate: caHt > 0 ? fullMargin / caHt : 0,
        thresholdsMet:
          caHt > 0 &&
          contribution / caHt >= h.minContributionRate - EPSILON &&
          fullMargin / caHt >= h.minFullMarginRate - EPSILON,
      },
      // Autres produits : reste de SARANGE avant coûts (non connus).
      products:
        P.units > 0
          ? {
              beforeDiscountHt: P.beforeDiscountHt,
              discountHt: P.discountHt,
              soldHt: P.soldHt,
              partnerAmount: P.partner.amount,
              shares: P.internal.shares,
              sav: P.internal.sav,
              sarangeBeforeCosts: P.internal.sarangeBeforeCosts,
            }
          : null,
    },
  };
};

const MAX_LINES = 100;
const MAX_QUANTITY = 999;
const MAX_DIMENSION_MM = 20000;
const MAX_AMOUNT = 1_000_000;

const clampNumber = (value, min, max) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.min(max, Math.max(min, number));
};

/**
 * Nettoie une saisie reçue du navigateur avant calcul : seuls les champs
 * connus passent, bornés. Le prix spécial d'une teinte hors standard n'est
 * accepté que si `allowSpecialPrices` (administrateurs) : un partenaire ne
 * peut pas fixer lui-même le prix public d'une teinte en attente.
 */
export const sanitizePartnerDossierInput = (raw, { allowSpecialPrices = false } = {}) => {
  const source = raw && typeof raw === 'object' ? raw : {};
  const text = (value, max = 80) => String(value ?? '').slice(0, max);
  const amount = (value) => {
    const number = clampNumber(value, 0, MAX_AMOUNT);
    return number ? number : undefined;
  };
  const optional = (key, value) => (value === undefined ? {} : { [key]: value });

  return {
    withPose: source.withPose === true,
    volets: (Array.isArray(source.volets) ? source.volets : []).slice(0, MAX_LINES).map((volet, index) => ({
      id: text(volet?.id || `volet-${index + 1}`, 40),
      widthMm: clampNumber(volet?.widthMm, 0, MAX_DIMENSION_MM) ?? 0,
      heightMm: clampNumber(volet?.heightMm, 0, MAX_DIMENSION_MM) ?? 0,
      quantity: clampNumber(volet?.quantity, 0, MAX_QUANTITY) ?? 0,
      color: PARTNER_COLORS[volet?.color] ? volet.color : 'blanc',
      // Champs facultatifs omis plutôt que laissés à undefined (refusé par Firestore).
      ...optional('unitPriceHt', amount(volet?.unitPriceHt)),
      ...(allowSpecialPrices ? optional('specialColorPublicTtc', amount(volet?.specialColorPublicTtc)) : {}),
    })),
    accessories: (Array.isArray(source.accessories) ? source.accessories : []).slice(0, MAX_LINES).map((item) => ({
      id: text(item?.id, 40),
      quantity: clampNumber(item?.quantity, 0, MAX_QUANTITY) ?? 0,
      ...optional('unitPriceHt', amount(item?.unitPriceHt)),
    })),
    extras: (Array.isArray(source.extras) ? source.extras : []).slice(0, 10).map((extra) => ({
      kind: extra?.kind === PARTNER_EXTRA_KINDS.DELIVERY ? PARTNER_EXTRA_KINDS.DELIVERY : PARTNER_EXTRA_KINDS.EVACUATION,
      label: text(extra?.label, 120),
      amountHt: amount(extra?.amountHt) ?? 0,
      // Le coût réel d'une livraison est fixé par SARANGE, jamais par le partenaire.
      ...(allowSpecialPrices && extra?.costHt !== undefined ? { costHt: amount(extra.costHt) ?? 0 } : {}),
    })),
    products: sanitizePartnerProductsInput(source.products),
    discountPercent: clampNumber(source.discountPercent, 0, 100) ?? 0,
    // Fourniture seule : 20 % toujours. Avec pose : 5,5 % (rénovation
    // énergétique) ou 10 % (logement de plus de deux ans) possibles ; le PDF
    // imprime alors l'encart de certification, que le client valide en signant.
    vatRate: source.withPose === true && [5.5, 10].includes(Number(source.vatRate)) ? Number(source.vatRate) : 20,
    forcedDiscountConfirmed: source.forcedDiscountConfirmed === true,
  };
};

/**
 * Vue PARTENAIRE d'un dossier calculé : tout ce qui révèle les coûts, les
 * parts internes ou la marge de SARANGE est retiré. C'est la seule forme qui
 * doit quitter le serveur vers un compte partenaire.
 */
export const toPartnerView = (result) => {
  if (!result) return null;
  const { internal, ...visible } = result;
  void internal;
  return visible;
};
