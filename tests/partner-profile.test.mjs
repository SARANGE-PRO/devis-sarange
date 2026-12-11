// Profil du partenaire (personnalisation des e-mails), recherche dans ses
// devis et niveau de relance proposé.
import assert from 'node:assert/strict';

import {
  PARTNER_PROFILE_LIMITS,
  buildPartnerDefaultDeliveryMessage,
  matchesPartnerQuoteSearch,
  nextPartnerReminderLevel,
  sanitizePartnerDeliveryMessage,
  sanitizePartnerProfile,
} from '../lib/partner/partner-profile.mjs';

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

run('profil : champs connus seulement, bornés, téléphone filtré', () => {
  const profile = sanitizePartnerProfile({
    displayName: '  Jean\u0007   Dupont  ',
    phone: '06 12 34 56 78 <script>',
    message: 'Bonjour\r\n\r\n\r\n\r\nVoici votre devis.',
    admin: true,
  });
  assert.deepEqual(Object.keys(profile).sort(), ['displayName', 'message', 'phone']);
  assert.equal(profile.displayName, 'Jean Dupont');
  assert.equal(profile.phone, '06 12 34 56 78');
  assert.equal(profile.message, 'Bonjour\n\nVoici votre devis.');
  assert.equal(sanitizePartnerProfile({ phone: '12' }).phone, '');
  assert.equal(sanitizePartnerProfile({ displayName: 'x'.repeat(500) }).displayName.length, PARTNER_PROFILE_LIMITS.displayName);
  assert.equal(sanitizePartnerDeliveryMessage('m'.repeat(5000)).length, PARTNER_PROFILE_LIMITS.message);
  assert.deepEqual(sanitizePartnerProfile(null), { displayName: '', phone: '', message: '' });
});

run('message par défaut : volets roulants solaires, lien de signature si besoin', () => {
  assert.match(buildPartnerDefaultDeliveryMessage(), /volets roulants solaires/);
  assert.match(buildPartnerDefaultDeliveryMessage(), /signer en ligne/);
  assert.doesNotMatch(buildPartnerDefaultDeliveryMessage({ withSignatureLink: false }), /signer/);
  assert.doesNotMatch(buildPartnerDefaultDeliveryMessage(), /menuiserie/i);
});

run('recherche : client sans accents, numéro, ville, e-mail, téléphone', () => {
  const quote = {
    clientName: 'Client Éssai',
    quoteNumber: 'DV-2634512',
    clientCity: 'Ville Test',
    clientEmail: 'boite.essai',
    clientPhone: '01 00 00 00 99',
  };
  assert.ok(matchesPartnerQuoteSearch(quote, ''));
  assert.ok(matchesPartnerQuoteSearch(quote, 'essai'));
  assert.ok(matchesPartnerQuoteSearch(quote, 'CLIENT ville'));
  assert.ok(matchesPartnerQuoteSearch(quote, '2634512'));
  assert.ok(matchesPartnerQuoteSearch(quote, '0100000099'));
  assert.ok(matchesPartnerQuoteSearch(quote, 'boite.essai'));
  assert.ok(!matchesPartnerQuoteSearch(quote, 'autre'));
  assert.ok(!matchesPartnerQuoteSearch(quote, 'client paris'));
});

run('relance proposée : la suivante, jamais au-delà de la troisième', () => {
  assert.equal(nextPartnerReminderLevel(0), 1);
  assert.equal(nextPartnerReminderLevel(undefined), 1);
  assert.equal(nextPartnerReminderLevel(1), 2);
  assert.equal(nextPartnerReminderLevel(2), 3);
  assert.equal(nextPartnerReminderLevel(7), 3);
});

console.log('Tous les tests du profil partenaire ont reussi.');
