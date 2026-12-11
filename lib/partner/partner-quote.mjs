/**
 * partner-quote.mjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Un dossier de l'espace partenaire devient un devis SARANGE ordinaire (même
 * PDF, même signature, même « Mes devis ») : ce module fabrique, à partir du
 * calcul du moteur (lib/partner/partner-pricing.mjs, vue partenaire), les
 * lignes de panier, la fiche client et les conditions de règlement.
 *
 * Choix des lignes : des lignes « Produit/Service » à prix libre
 * (`custom-product`) portant EXACTEMENT les prix du moteur, avec leur
 * sous-ligne de pose. Le catalogue de l'application appliquerait ses propres
 * coefficients et options (volet solaire du catalogue) : le devis ne
 * correspondrait plus au prix annoncé par le partenaire. La remise devient une
 * ligne « Remise commerciale » ; l'évacuation reprend la ligne des
 * menuiseries (« gestion-dechets »), calculée au poids comme au bureau.
 *
 * Module PUR (aucun import de données confidentielles) : testable par le
 * runner Node (tests/partner-quote.test.mjs).
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { PARTNER_COLORS, roundCurrency } from './partner-pricing.mjs';
import { WASTE_MANAGEMENT_PRODUCT_ID, WASTE_MANAGEMENT_LABEL, buildWasteDetailLine } from '../waste-management.mjs';

export const PARTNER_QUOTE_SOURCE = 'partenaire';

export const PARTNER_POSE_TYPES = Object.freeze({
  facade: 'En façade',
  'sous-linteau': 'Sous linteau',
  'sous-linteau-inverse': 'Sous linteau inversé',
});

/** Accessoires de la grille : visuel du catalogue quand il existe. */
const ACCESSORY_IMAGES = Object.freeze({
  'box-rollappx': '/products/volets/box-domotique-gaposa-rollappx.webp',
});

const ACCESSORY_DETAILS = Object.freeze({
  'box-rollappx':
    "Pilotage des volets GAPOSA depuis le smartphone (application RollApp) : pièces, groupes, scénarios et horaires. Compatible Alexa et Google Assistant.",
  'rallonge-panneau-5m': 'Rallonge du câble de panneau solaire, longueur 5 m.',
});

const text = (value, max = 120) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* ─── Client ─────────────────────────────────────────────────────────────── */

/**
 * Fiche client saisie par le partenaire (champs connus seulement, bornés).
 * Le type de client est TOUJOURS explicite (particulier par défaut à l'écran,
 * envoyé tel quel) : les CGV et la TVA en dépendent.
 */
export const sanitizePartnerClient = (raw) => {
  const source = raw && typeof raw === 'object' ? raw : {};
  const memeAdresseChantier = source.memeAdresseChantier !== false;
  return {
    clientType: source.clientType === 'PROFESSIONNEL' ? 'PROFESSIONNEL' : 'PARTICULIER',
    civilite: text(source.civilite, 10),
    prenom: text(source.prenom, 80),
    nom: text(source.nom, 120),
    telephone: text(source.telephone, 30),
    email: text(source.email, 160).toLowerCase(),
    adresse: text(source.adresse, 200),
    codePostal: text(source.codePostal, 10),
    ville: text(source.ville, 100),
    memeAdresseChantier,
    adresseChantier: memeAdresseChantier ? '' : text(source.adresseChantier, 200),
    codePostalChantier: memeAdresseChantier ? '' : text(source.codePostalChantier, 10),
    villeChantier: memeAdresseChantier ? '' : text(source.villeChantier, 100),
  };
};

/**
 * Ce qui manque à la fiche. Enregistrer exige un nom ; envoyer exige en plus
 * l'e-mail (lien de signature) et l'adresse (bloc client du devis).
 */
export const getPartnerClientIssues = (client, { forSending = false } = {}) => {
  const issues = [];
  if (!client?.nom) issues.push('Nom du client manquant.');
  if (!forSending) return issues;
  if (!client.email) issues.push('E-mail du client manquant : le lien de signature lui est envoyé.');
  else if (!EMAIL_PATTERN.test(client.email)) issues.push("L'e-mail du client n'est pas valide.");
  if (!client.adresse || !client.codePostal || !client.ville) issues.push('Adresse du client incomplète.');
  if (!client.memeAdresseChantier && (!client.adresseChantier || !client.villeChantier)) {
    issues.push('Adresse du chantier incomplète.');
  }
  return issues;
};

/* ─── Détails descriptifs (sans effet sur le prix) ───────────────────────── */

/**
 * Pièce (repère) et type de pose de chaque volet, présence d'anciens volets à
 * évacuer, note pour SARANGE. `voletIds` : identifiants retenus par le calcul.
 */
export const sanitizePartnerQuoteDetails = (raw, voletIds = []) => {
  const source = raw && typeof raw === 'object' ? raw : {};
  const rawVolets = source.volets && typeof source.volets === 'object' ? source.volets : {};
  const volets = {};
  for (const id of voletIds) {
    const entry = rawVolets[id] && typeof rawVolets[id] === 'object' ? rawVolets[id] : {};
    volets[id] = {
      room: text(entry.room, 60),
      poseType: PARTNER_POSE_TYPES[entry.poseType] ? entry.poseType : '',
      // Teinte hors standard demandée par le client (ex. « RAL 7022 »).
      colorName: text(entry.colorName, 60),
      // Prise de cotes et remarques de chantier pour SARANGE (jamais sur le
      // PDF du client) : linteau, coffre existant, accès, obstacles…
      siteNote: String(entry.siteNote ?? '').trim().slice(0, 400),
    };
  }
  return {
    volets,
    removeOldShutters: source.removeOldShutters === true,
    note: String(source.note ?? '').trim().slice(0, 1000),
  };
};

/* ─── Teintes hors standard : prix validés par SARANGE ───────────────────── */

/**
 * Applique aux volets les prix publics TTC saisis par SARANGE pour une teinte
 * hors standard (`specialPrices[voletId] = {publicTtc, widthMm, heightMm}`).
 * Le prix ne vaut que pour la ligne telle qu'elle a été chiffrée : une teinte
 * standard, ou d'autres cotes, le font tomber (prix à redemander).
 */
export const applySpecialPrices = (volets = [], specialPrices = {}) =>
  volets.map((volet) => {
    const special = specialPrices?.[volet.id];
    const valid =
      volet.color === 'autre' &&
      Number(special?.publicTtc) > 0 &&
      Number(special.widthMm) === Number(volet.widthMm) &&
      Number(special.heightMm) === Number(volet.heightMm);
    const { specialColorPublicTtc: _ignored, ...rest } = volet;
    return valid ? { ...rest, specialColorPublicTtc: Number(special.publicTtc) } : rest;
  });

/* ─── Évacuation des anciens volets ──────────────────────────────────────── */

/**
 * Même calcul que l'évacuation des menuiseries du bureau
 * (calculateWasteManagementForItems) : surface tableau × poids au m² de la
 * famille × prix au kilo. Paramètres injectés par le serveur (WASTE_FACTORS,
 * WASTE_PRICE_PER_KG de lib/products.js) : `kgPerM2` pour les volets
 * solaires, `others` pour les autres produits, chacun avec son poids au m².
 */
export const computePartnerEvacuation = ({ volets = [], others = [], kgPerM2, pricePerKg }) => {
  const area = (entry) => {
    const width = Number(entry?.widthMm) || 0;
    const height = Number(entry?.heightMm) || 0;
    const quantity = Number(entry?.quantity) || 0;
    return width > 0 && height > 0 && quantity > 0 ? (width / 1000) * (height / 1000) * quantity : 0;
  };
  const voletSurface = volets.reduce((sum, volet) => sum + area(volet), 0);
  const otherSurface = others.reduce((sum, entry) => sum + area(entry), 0);
  const surface = voletSurface + otherSurface;
  const weightKg =
    voletSurface * (Number(kgPerM2) || 0) +
    others.reduce((sum, entry) => sum + area(entry) * (Number(entry?.kgPerM2) || 0), 0);
  return {
    surfaceM2: Math.round(surface * 1000) / 1000,
    weightKg: Math.round(weightKg * 10) / 10,
    amountHt: roundCurrency(weightKg * (Number(pricePerKg) || 0)),
  };
};

/* ─── Lignes du devis ────────────────────────────────────────────────────── */

// Séparateur de milliers : espace ordinaire (l'espace fine insécable d'Intl
// n'existe pas dans les polices standard du PDF).
const formatMm = (value) => String(Math.round(Number(value) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

// Titre sans la marque : GAPOSA n'apparaît que dans le détail (motorisation).
const voletTitle = (detail) => `Volet roulant solaire${detail?.room ? ` – ${detail.room}` : ''}`;

const describeVolet = (line, detail, { withPose }) => {
  const color = PARTNER_COLORS[line.color] || PARTNER_COLORS.blanc;
  // Ni la taille du coffre ni la reprise des cotes par SARANGE ne sont
  // écrites : elles peuvent changer à la fabrication (consigne SARANGE).
  const rows = [
    voletTitle(detail),
    'Volet roulant rénovation aluminium, tablier double paroi, fabriqué sur mesure dans notre atelier.',
    `Dimensions tableau : ${formatMm(line.widthMm)} × ${formatMm(line.heightMm)} mm (L × H)${
      withPose ? '' : ', cotes fournies par le client'
    }.`,
    `Motorisation solaire GAPOSA ${line.motorNm} Nm avec panneau solaire et batterie, émetteur individuel fourni.`,
    `Coffre aluminium à pan coupé · Teinte : ${
      line.color === 'autre' ? `${detail?.colorName || 'à préciser'} (hors standard)` : color.label
    }.`,
  ];
  if (detail?.poseType) rows.push(`Pose : ${PARTNER_POSE_TYPES[detail.poseType].toLowerCase()}.`);
  if (line.pricePending) rows.push('Teinte hors standard : prix estimatif, confirmé par SARANGE après retour du fournisseur.');
  return rows.join('\n');
};

/**
 * Lignes de panier du devis, à partir du calcul (vue partenaire suffisante :
 * seuls les prix de vente y figurent).
 * @param {object} input
 * @param {object} input.pricing     résultat de computePartnerDossier / toPartnerView
 * @param {object} input.details     sanitizePartnerQuoteDetails
 * @param {object|null} input.evacuation  computePartnerEvacuation, ou null
 */
export const buildPartnerCartItems = ({ pricing, details = {}, evacuation = null }) => {
  const withPose = pricing?.withPose === true;
  const posePerVolet = withPose ? Number(pricing?.pose?.perVoletHt) || 0 : 0;
  const items = [];

  for (const line of pricing?.lines || []) {
    if (line.error) continue;
    const detail = details.volets?.[line.id] || {};
    items.push({
      id: `partner-${line.id}`,
      productId: 'custom-product',
      productLabel: voletTitle(detail),
      customDescription: describeVolet(line, detail, { withPose }),
      customPrice: line.unitHt,
      customImage: null,
      customHasDimensions: true,
      widthMm: line.widthMm,
      heightMm: line.heightMm,
      repere: detail.room || '',
      quantity: line.quantity,
      unitPrice: line.unitHt,
      includePose: withPose,
      customPoseHt: posePerVolet,
      remise: 0,
      netMarginWanted: 0,
      netDiscountWanted: 0,
      showThermalData: false,
      partnerLine: {
        kind: 'volet',
        color: line.color,
        coffreMm: line.coffreMm,
        motorNm: line.motorNm,
        gridWidth: line.gridWidth,
        gridHeight: line.gridHeight,
        poseType: detail.poseType || '',
        pricePending: line.pricePending === true,
      },
    });
  }

  for (const accessory of pricing?.accessories || []) {
    items.push({
      id: `partner-acc-${accessory.id}`,
      productId: 'custom-product',
      productLabel: accessory.label,
      customDescription: [accessory.label, ACCESSORY_DETAILS[accessory.id]].filter(Boolean).join('\n'),
      customPrice: accessory.unitHt,
      customImage: ACCESSORY_IMAGES[accessory.id] || null,
      customHasDimensions: false,
      widthMm: 0,
      heightMm: 0,
      repere: '',
      quantity: accessory.quantity,
      unitPrice: accessory.unitHt,
      includePose: false,
      customPoseHt: 0,
      remise: 0,
      netMarginWanted: 0,
      netDiscountWanted: 0,
      showThermalData: false,
      partnerLine: { kind: 'accessory', accessoryId: accessory.id },
    });
  }

  // Menuiseries et volets hors solaire : prix exacts du moteur, désignation du
  // bureau, schéma dessiné au moment du PDF (partner-volet-drawing.mjs).
  for (const line of pricing?.products?.lines || []) {
    if (line.error) continue;
    items.push({
      id: `partner-${line.id}`,
      productId: 'custom-product',
      productLabel: line.label,
      customDescription: line.designation || line.label,
      customPrice: line.unitHt,
      customImage: null,
      customHasDimensions: true,
      widthMm: line.widthMm,
      heightMm: line.heightMm,
      repere: line.room || '',
      quantity: line.quantity,
      unitPrice: line.unitHt,
      includePose: withPose,
      customPoseHt: withPose ? line.poseUnitHt : 0,
      remise: 0,
      netMarginWanted: 0,
      netDiscountWanted: 0,
      showThermalData: false,
      partnerLine: {
        kind: 'product',
        productId: line.productId,
        family: line.family,
        color: line.color,
        drawing: line.drawing || null,
      },
    });
  }

  if (withPose && evacuation?.amountHt > 0) {
    items.push({
      id: 'partner-evacuation',
      productId: WASTE_MANAGEMENT_PRODUCT_ID,
      productLabel: WASTE_MANAGEMENT_LABEL,
      sheetName: 'Gestion Déchets',
      customDescription: `Enlèvement, transport, tri et traitement des anciens ${
        pricing?.products?.units > 0 ? 'volets et menuiseries déposés' : 'volets déposés'
      }.\n${buildWasteDetailLine(evacuation.weightKg)}`,
      totalSurface: evacuation.surfaceM2,
      totalWeight: evacuation.weightKg,
      totalWastePrice: evacuation.amountHt,
      quantity: 1,
      unitPrice: evacuation.amountHt,
      includePose: false,
      remise: 0,
      netMarginWanted: 0,
      netDiscountWanted: 0,
      partnerLine: { kind: 'evacuation' },
    });
  }

  const discountHt = Number(pricing?.totals?.discountHt) || 0;
  if (discountHt > 0) {
    const percent = Number(pricing.totals.discountPercent) || 0;
    items.push({
      id: 'partner-remise',
      productId: 'remise-commerciale',
      customPrice: discountHt,
      quantity: 1,
      customDescription: `Remise commerciale de ${percent.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} % sur la fourniture${
        withPose ? ' et la pose' : ''
      }.`,
      partnerLine: { kind: 'discount' },
    });
  }

  return items;
};

/**
 * Conditions de règlement de la proposition MAT COM :
 *  - fourniture seule : 100 % à la commande ;
 *  - avec pose : 50 % à la commande, solde de la fourniture avant
 *    l'installation, pose à la réception (échéancier « fabrication / pose »).
 * `fabricationPoseValid` : faux quand l'acompte de 50 % dépasserait la part
 * fabrication (forte remise) ; on retombe alors sur acompte 50 % + solde.
 */
export const buildPartnerQuoteSettings = ({ withPose, fabricationPoseValid = true }) => ({
  paymentMode: withPose ? (fabricationPoseValid ? 'fabricationPose' : 'standard') : 'fullPrepaid',
  standardDepositPercent: 50,
  deliveryDelayMode: 'preset',
  deliveryDelayPreset: '2/4 semaines',
  validityMonths: 1,
  showSuggestedOptions: false,
});

/** « Partenaire · Marie Martin » : le devis se repère dans « Mes devis ». */
export const buildPartnerQuoteTitle = (client) =>
  `Partenaire · ${[client?.prenom, client?.nom].filter(Boolean).join(' ') || 'Client sans nom'}`;

/** Totaux attendus du PDF : contrôle de cohérence avant envoi (centimes). */
export const pdfTotalsMatch = (pricing, pdfInfo) =>
  Math.abs((Number(pdfInfo?.totalHT) || 0) - (Number(pricing?.totals?.ht) || 0)) < 0.011 &&
  Math.abs((Number(pdfInfo?.totalTTC) || 0) - (Number(pricing?.totals?.ttc) || 0)) < 0.011;
