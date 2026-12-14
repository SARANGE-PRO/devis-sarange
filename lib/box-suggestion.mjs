/**
 * box-suggestion.mjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Options proposées (vente additionnelle) sous les volets roulants, seuls ou
 * monoblocs, sur le modèle de « En option (non inclus) : oscillo-battant… » :
 *  - volets SOLAIRES → box domotique GAPOSA RollAppX, UNE seule ligne par
 *    devis, sous le premier volet solaire ; rien si la box est déjà au devis ;
 *  - volets RADIO → motorisation Somfy (+150 € HT), une ligne sous CHAQUE
 *    volet radio. Plus de box pour eux : les moteurs Cherubini RX Wi-Fi ont la
 *    domotique intégrée (la box CHERUBINI METAHome reste au catalogue,
 *    ajoutable à la main) ;
 *  - rien pour les volets filaires ou manuels.
 * Le prix affiché porte la même remise que le volet sous lequel l'option est
 * proposée.
 *
 * Ajoutées au RENDU (récap + PDF) seulement, et seulement si la case
 * « Suggérer l'oscillo-battant… » des Conditions commerciales est cochée :
 * jamais enregistrées ni exportées (Sage, facturation).
 * Module pur : les variantes de box sont passées par l'appelant.
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const BOX_PRODUCT_ID = 'volet-box-domotique';

// Box proposée par manœuvre : solaire seulement (le radio a la domotique intégrée).
export const BOX_VARIANT_BY_MANOEUVRE = Object.freeze({
  solaire: 'box_domotique_gaposa_rollappx',
});

const BOX_SHORT_TEXT = Object.freeze({
  solaire: 'pilotage des volets depuis le téléphone, compatible Alexa et Google',
});

// Surcoût d'une motorisation Somfy à la place du moteur Cherubini, par volet radio.
export const SOMFY_OPTION_PRICE_HT = 150;

const OPTION_PREFIX = 'En option (non inclus)';

const roundCurrency = (value) => Math.round((Number(value) || 0) * 100) / 100;

/** Prix HT remisé comme le poste (remise de la ligne, en %). */
const discounted = (priceHt, item) => {
  const remise = Number(item?.remise) > 0 && Number(item?.remise) < 100 ? Number(item.remise) : 0;
  return roundCurrency(Number(priceHt) * (1 - remise / 100));
};

const appendLine = (lines, id, line) =>
  lines.set(id, lines.has(id) ? `${lines.get(id)}\n${line}` : line);

/** Manœuvre pilotable par box d'un poste (« radio », « solaire ») ou ''. */
export const getBoxManoeuvre = (item) => {
  if (!item) return '';
  const id = String(item.productId || '');
  if (id === 'volet-radio') return 'radio';
  if (id === 'volet-solaire') return 'solaire';
  if (item.voletMonobloc && (item.voletMonoblocManoeuvre === 'radio' || item.voletMonoblocManoeuvre === 'solaire')) {
    return item.voletMonoblocManoeuvre;
  }
  return '';
};

/**
 * Lignes à afficher, par identifiant de poste : Map(itemId → texte). Une box
 * par type de volet présent, sous le premier poste concerné.
 * @param {object[]} items  postes du devis
 * @param {object[]} variants  variantes de box ({ id, label, priceHt })
 * @param {(n: number) => string} formatPrice
 */
export const getBoxSuggestionLines = (items, variants, formatPrice) => {
  const lines = new Map();
  const list = Array.isArray(items) ? items : [];
  const byId = new Map((Array.isArray(variants) ? variants : []).map((variant) => [variant.id, variant]));
  const alreadyQuoted = new Set(
    list.filter((item) => item?.productId === BOX_PRODUCT_ID).map((item) => item.productVariantId).filter(Boolean)
  );

  for (const manoeuvre of Object.keys(BOX_VARIANT_BY_MANOEUVRE)) {
    const variant = byId.get(BOX_VARIANT_BY_MANOEUVRE[manoeuvre]);
    if (!variant || alreadyQuoted.has(variant.id)) continue;
    const first = list.find((item) => getBoxManoeuvre(item) === manoeuvre && item?.id);
    if (!first) continue;
    const name = String(variant.label || '').replace(/^Box domotique\s*/i, '');
    // Même remise que le volet sous lequel la box est proposée.
    const net = discounted(variant.priceHt, first);
    const price = net > 0 ? ` +${formatPrice(net)} HT` : '';
    appendLine(lines, first.id, `${OPTION_PREFIX} : box domotique ${name}, ${BOX_SHORT_TEXT[manoeuvre]}${price}`);
  }
  return lines;
};

/**
 * Motorisation Somfy proposée sous chaque volet radio (seul ou monobloc) :
 * Map(itemId → « En option (non inclus) : motorisation Somfy +150,00 € HT »),
 * au prix remisé comme le volet, « par volet » quand la ligne en compte plusieurs.
 */
export const getSomfySuggestionLines = (items, formatPrice) => {
  const lines = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item?.id || getBoxManoeuvre(item) !== 'radio') continue;
    const net = discounted(SOMFY_OPTION_PRICE_HT, item);
    if (!(net > 0)) continue;
    const perUnit = Number(item.quantity) > 1 ? ' par volet' : '';
    appendLine(lines, item.id, `${OPTION_PREFIX} : motorisation Somfy +${formatPrice(net)} HT${perUnit}`);
  }
  return lines;
};

/**
 * Toutes les options proposées sous les volets (Somfy puis box), par poste :
 * c'est ce que lisent le récapitulatif et le PDF.
 */
export const getVoletSuggestionLines = (items, variants, formatPrice) => {
  const lines = getSomfySuggestionLines(items, formatPrice);
  for (const [id, line] of getBoxSuggestionLines(items, variants, formatPrice)) appendLine(lines, id, line);
  return lines;
};
