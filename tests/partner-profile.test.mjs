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

const { buildSigningShareLinks, buildSigningShareText, toInternationalDigits } = await import('../lib/partner/partner-share.mjs');
const { buildPartnerCommissionStatement } = await import('../lib/partner/partner-statement.mjs');

run('partage SMS / WhatsApp : numéro international, texte encodé', () => {
  assert.equal(toInternationalDigits('01 00 00 00 99'), '33100000099');
  assert.equal(toInternationalDigits('+33 1 00 00 00 99'), '33100000099');
  assert.equal(toInternationalDigits('0033 1 00 00 00 99'), '33100000099');
  assert.equal(toInternationalDigits(''), '');
  const text = buildSigningShareText({ clientFirstName: 'Client', quoteNumber: 'DV-1', signingUrl: 'https://exemple.test/s/1', advisorName: 'Conseiller' });
  assert.match(text, /^Bonjour Client,/);
  assert.match(text, /DV-1/);
  assert.match(text, /https:\/\/exemple\.test\/s\/1/);
  const links = buildSigningShareLinks({ phone: '01 00 00 00 99', text: 'a & b' });
  assert.equal(links.sms, 'sms:0100000099?&body=a%20%26%20b');
  assert.equal(links.whatsapp, 'https://wa.me/33100000099?text=a%20%26%20b');
  assert.equal(buildSigningShareLinks({ phone: '', text: 'x' }).whatsapp, 'https://wa.me/?text=x');
});

run('relevé du partenaire : signés seulement, par mois, payé / à payer', () => {
  const statement = buildPartnerCommissionStatement([
    { quoteId: 'a', status: 'signed', signedAt: '2026-12-02T10:00:00Z', totalHt: 1000, partnerAmount: 150, commissionPaidAt: '2026-12-20T10:00:00Z' },
    { quoteId: 'b', status: 'signed', signedAt: '2026-12-15T10:00:00Z', totalHt: 2000, partnerAmount: 360.5 },
    { quoteId: 'c', status: 'signed', signedAt: '2026-11-30T10:00:00Z', totalHt: 500, partnerAmount: 75 },
    { quoteId: 'd', status: 'sent', sentAt: '2026-12-01T10:00:00Z', totalHt: 9999, partnerAmount: 999 },
  ]);
  assert.deepEqual(statement.months.map((month) => month.month), ['2026-12', '2026-11']);
  assert.deepEqual(statement.months[0].quotes.map((quote) => quote.quoteId), ['b', 'a']);
  assert.equal(statement.months[0].paid, 150);
  assert.equal(statement.months[0].due, 360.5);
  assert.deepEqual(statement.totals, { signedCount: 3, totalHt: 3500, commission: 585.5, paid: 150, due: 435.5 });
});

const { describePartnerFollowUp, isPartnerFollowUpStep } = await import('../lib/partner/partner-follow-up.mjs');

run('suivi après signature : étapes dans l’ordre, étape en cours = dernière franchie', () => {
  assert.equal(describePartnerFollowUp({}).current, null);
  const followUp = describePartnerFollowUp({ deposit: '2026-12-12T09:00:00.000Z', measure: '2026-12-15T09:00:00.000Z', pirate: 'x' });
  assert.deepEqual(followUp.steps.map((step) => step.id), ['deposit', 'measure', 'production', 'delivered']);
  assert.equal(followUp.current.id, 'measure');
  assert.equal(followUp.steps[2].doneAt, null);
  assert.ok(isPartnerFollowUpStep('delivered'));
  assert.ok(!isPartnerFollowUpStep('pirate'));
});

console.log('Tous les tests du profil partenaire ont reussi.');
