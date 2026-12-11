/**
 * Profil d'un partenaire : ce qu'il personnalise dans les e-mails envoyés au
 * client en son nom (depuis l'adresse SARANGE).
 *
 *  - displayName : nom affiché (« SARANGE – votre conseiller <nom> ») ;
 *  - phone       : son téléphone, ajouté à la ligne « Votre conseiller » ;
 *  - message     : texte d'introduction de l'e-mail d'envoi du devis, proposé
 *                  par défaut à chaque envoi (modifiable avant d'envoyer).
 *
 * Module pur, sans import : utilisé par le serveur (profil, envoi, e-mails) et
 * par l'espace partenaire.
 */

export const PARTNER_PROFILE_LIMITS = Object.freeze({ displayName: 60, phone: 20, message: 2000 });

/** Introduction par défaut de l'e-mail d'envoi d'un devis partenaire. */
export const buildPartnerDefaultDeliveryMessage = ({ withSignatureLink = true } = {}) =>
  [
    withSignatureLink
      ? 'Comme convenu, voici votre devis pour vos volets roulants solaires. Vous le trouverez en pièce jointe, et vous pouvez aussi le consulter et le signer en ligne, en deux minutes, depuis le bouton ci-dessous.'
      : 'Comme convenu, voici votre devis pour vos volets roulants solaires, en pièce jointe au format PDF.',
    'Vos volets sont fabriqués sur mesure dans l’atelier SARANGE de Combs-la-Ville.',
  ].join('\n\n');

const cleanLine = (value, max) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const cleanText = (value, max) =>
  String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);

/** Téléphone : chiffres, espaces, + . - ( ) seulement ; vide si trop court. */
const cleanPhone = (value) => {
  const text = cleanLine(value, PARTNER_PROFILE_LIMITS.phone).replace(/[^\d+ .()-]/g, '');
  return text.replace(/\D/g, '').length >= 6 ? text.trim() : '';
};

export const sanitizePartnerProfile = (raw) => {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    displayName: cleanLine(source.displayName, PARTNER_PROFILE_LIMITS.displayName),
    phone: cleanPhone(source.phone),
    message: cleanText(source.message, PARTNER_PROFILE_LIMITS.message),
  };
};

/** Message saisi à l'envoi : nettoyé, borné ; vide = message du profil ou par défaut. */
export const sanitizePartnerDeliveryMessage = (value) => cleanText(value, PARTNER_PROFILE_LIMITS.message);

/** Niveaux de relance proposés (mêmes e-mails que les relances du bureau). */
export const PARTNER_REMINDER_LEVELS = Object.freeze([
  { level: 1, label: 'Relance douce', hint: 'Avez-vous pu consulter votre devis ?' },
  { level: 2, label: 'Relance délais', hint: 'Planning et fin de validité de l’offre' },
  { level: 3, label: 'Dernière relance', hint: 'Projet repoussé ? Le devis reste signable' },
]);

/** Relance suivante conseillée, d'après le nombre de relances déjà envoyées. */
export const nextPartnerReminderLevel = (count) => Math.min(3, Math.max(1, Math.floor(Number(count) || 0) + 1));

/**
 * Recherche dans la liste des devis : client, numéro, ville, e-mail,
 * téléphone ; sans tenir compte des accents, de la casse ni des espaces des
 * numéros.
 */
const fold = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

export const matchesPartnerQuoteSearch = (quote, search) => {
  const words = fold(search).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = fold(
    [quote?.clientName, quote?.quoteNumber, quote?.clientCity, quote?.clientEmail, quote?.clientPhone].join(' ')
  );
  const digits = haystack.replace(/[\s.-]/g, '');
  return words.every((word) => haystack.includes(word) || (/\d/.test(word) && digits.includes(word.replace(/[\s.-]/g, ''))));
};
