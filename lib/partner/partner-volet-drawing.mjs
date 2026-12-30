/**
 * Schéma d'un volet partenaire sur le PDF du devis.
 *
 * Les volets partenaires sont des lignes libres (prix exacts du moteur) : le
 * PDF ne leur dessine pas de schéma. Le navigateur du partenaire le dessine
 * donc au moment du PDF, avec le même rendu que les volets solaires du bureau
 * (renderMenuiserieToDataURL), à partir de l'article équivalent construit ici.
 *
 * Module pur et sans import : il est chargé dans l'espace partenaire, qui ne
 * doit embarquer aucun morceau du moteur de calcul.
 */

const PARTNER_COLOR_HEX = Object.freeze({
  blanc: '#FFFFFF',
  'ral-7016': '#4A4A4A',
  'chene-dore': '#8B5A2B',
  autre: '#D9D9D9',
});

/**
 * Ligne « volet solaire » du bureau équivalente à une ligne partenaire ; null
 * pour les autres lignes. Même forme qu'une ligne de devis du bureau, celle
 * que lit le dessin du PDF (buildMenuiserieConfig de lib/pdf-generator.js) :
 * `productId: 'volet-solaire'` y déclenche le panneau solaire, `widthMm`,
 * `heightMm` donnent les proportions, `svgColor` la teinte.
 */
export const buildPartnerVoletDrawingItem = (cartItem) => {
  if (cartItem?.partnerLine?.kind !== 'volet') return null;
  const widthMm = Number(cartItem.widthMm);
  const heightMm = Number(cartItem.heightMm);
  if (!(widthMm > 0) || !(heightMm > 0)) return null;
  return {
    sheetName: 'Volet Filaire',
    productId: 'volet-solaire',
    widthMm,
    heightMm,
    svgColor: PARTNER_COLOR_HEX[cartItem.partnerLine.color] || PARTNER_COLOR_HEX.blanc,
  };
};

const PRODUCT_DRAWING_FIELDS = [
  'sheetName',
  'productId',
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
  'glazingId',
];

/**
 * Schéma d'une ligne « produit » (fenêtre, porte, volet hors solaire) : la
 * description de dessin préparée par le serveur à partir de la ligne du
 * bureau (partnerLine.drawing), aux cotes de la ligne.
 */
export const buildPartnerProductDrawingItem = (cartItem) => {
  if (cartItem?.partnerLine?.kind !== 'product') return null;
  const drawing = cartItem.partnerLine.drawing;
  const widthMm = Number(cartItem.widthMm);
  const heightMm = Number(cartItem.heightMm);
  if (!drawing?.sheetName || !(widthMm > 0) || !(heightMm > 0)) return null;
  const item = { widthMm, heightMm };
  for (const key of PRODUCT_DRAWING_FIELDS) {
    if (drawing[key] !== null && drawing[key] !== undefined) item[key] = drawing[key];
  }
  return item;
};

/** Schéma de n'importe quelle ligne partenaire (null : pas de schéma). */
export const buildPartnerDrawingItem = (cartItem) =>
  buildPartnerVoletDrawingItem(cartItem) || buildPartnerProductDrawingItem(cartItem);
