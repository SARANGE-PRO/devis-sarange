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

const PARTNER_COLOR_HEX = Object.freeze({ blanc: '#FFFFFF', 'ral-7016': '#4A4A4A', autre: '#D9D9D9' });

/** Article « volet solaire » du bureau équivalent à une ligne partenaire ; null pour les autres lignes. */
export const buildPartnerVoletDrawingItem = (cartItem) => {
  if (cartItem?.partnerLine?.kind !== 'volet') return null;
  const width = Number(cartItem.widthMm);
  const height = Number(cartItem.heightMm);
  if (!(width > 0) || !(height > 0)) return null;
  return {
    sheetName: 'Volet Filaire',
    width,
    height,
    options: {
      productId: 'volet-solaire',
      svgColor: PARTNER_COLOR_HEX[cartItem.partnerLine.color] || PARTNER_COLOR_HEX.blanc,
    },
  };
};
