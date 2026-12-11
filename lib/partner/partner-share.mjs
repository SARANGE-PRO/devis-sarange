/**
 * Partage du lien de signature par SMS ou WhatsApp depuis le téléphone du
 * partenaire (en plus de l'e-mail envoyé par SARANGE). Module pur.
 */

/** Numéro au format international sans « + » (WhatsApp) : 06… → 336…, 0033… → 33… */
export const toInternationalDigits = (phone) => {
  const raw = String(phone ?? '').trim();
  let digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (raw.startsWith('+')) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.length === 10 && digits.startsWith('0')) return `33${digits.slice(1)}`;
  return digits;
};

export const buildSigningShareText = ({ clientFirstName = '', quoteNumber = '', signingUrl = '', advisorName = '' }) =>
  [
    `Bonjour${clientFirstName ? ` ${clientFirstName}` : ''},`,
    `voici votre devis SARANGE${quoteNumber ? ` n°${quoteNumber}` : ''}, à consulter et signer en ligne : ${signingUrl}`,
    advisorName ? `${advisorName}, votre conseiller SARANGE` : 'Votre conseiller SARANGE',
  ].join('\n');

/** Liens d'ouverture des applications ; '' si le numéro ou le lien manque. */
export const buildSigningShareLinks = ({ phone, text }) => {
  const body = encodeURIComponent(String(text ?? ''));
  const smsNumber = String(phone ?? '').replace(/[^\d+]/g, '');
  const whatsappNumber = toInternationalDigits(phone);
  return {
    // « ?&body= » : forme acceptée à la fois par iOS et Android.
    sms: smsNumber ? `sms:${smsNumber}?&body=${body}` : `sms:?&body=${body}`,
    whatsapp: whatsappNumber ? `https://wa.me/${whatsappNumber}?text=${body}` : `https://wa.me/?text=${body}`,
  };
};
