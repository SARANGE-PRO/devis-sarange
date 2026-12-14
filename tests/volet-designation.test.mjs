// Désignations automatiques des volets roulants (seuls et monoblocs) et
// options proposées dessous (Somfy sous les volets radio, box sous les solaires).
//
// À lancer avec le chargeur d'alias :
//   node --import ./tests/helpers/register-alias.mjs tests/volet-designation.test.mjs
import assert from 'node:assert/strict';

const { calculateItemPrice, getItemPricingSummary, getQuoteBoxSuggestionLines } = await import('../lib/products.js');
const { generateDesignation } = await import('../lib/designation-generator.js');
const { getVoletMonoblocLineDesignation } = await import('../lib/volet-monobloc.mjs');

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

const fmt = (n) => `${n.toFixed(2).replace('.', ',')} €`;
const designation = (item) => {
  const calc = calculateItemPrice(item);
  return generateDesignation(item, calc, getItemPricingSummary(item, calc));
};
const volet = (productId) => ({ id: productId, productId, widthMm: 1000, heightMm: 1200, quantity: 1, remise: 0 });
const lines = (text) => text.split('\n');

const TABLIER = 'Tablier aluminium double paroi isolé mousse PU, lames ajourées';

run('volet radio seul : moteur Cherubini RX Wi-Fi, domotique incluse', () => {
  const text = designation(volet('volet-radio'));
  assert.equal(lines(text)[0], 'Volet roulant aluminium – Radio');
  assert.ok(lines(text).includes(TABLIER));
  assert.ok(
    lines(text).includes(
      'Moteur radio Cherubini RX Wi-Fi – domotique incluse : application smartphone, compatible assistants vocaux – télécommande fournie. Garantie moteur 5 ans'
    )
  );
  assert.ok(!text.includes('Motorisation radio avec télécommande'));
});

run('volet solaire seul : moteur Gaposa, une seule ligne de détail', () => {
  const text = designation(volet('volet-solaire'));
  assert.ok(
    lines(text).includes(
      'Moteur solaire Gaposa avec panneau photovoltaïque et batterie intégrée – sans raccordement électrique – télécommande fournie. Garantie moteur 5 ans'
    )
  );
  assert.ok(!text.includes('Sans raccordement électrique'));
});

run('volet filaire seul : moteur Cherubini, inverseur mural', () => {
  assert.ok(
    lines(designation(volet('volet-filaire'))).includes('Moteur filaire Cherubini – commande par inverseur mural. Garantie moteur 5 ans')
  );
});

run('volet manuel seul : inchangé hors tablier', () => {
  const text = designation(volet('volet-manuel'));
  assert.ok(lines(text).includes('Manoeuvre à manivelle'));
  assert.ok(lines(text).includes(TABLIER));
  assert.ok(lines(text).includes('Coffre isolant thermique haute performance'));
  assert.ok(lines(text).includes('Coulisses aluminium avec joints anti-bruit – lame finale avec joint néoprène'));
});

run('options sous les volets : Somfy par volet radio, plus de box METAHome', () => {
  const suggestions = getQuoteBoxSuggestionLines(
    [volet('volet-radio'), { ...volet('volet-radio'), id: 'r2' }, volet('volet-solaire'), volet('volet-filaire')],
    fmt
  );
  assert.equal(suggestions.get('volet-radio'), 'En option (non inclus) : motorisation Somfy +150,00 € HT');
  assert.equal(suggestions.get('r2'), 'En option (non inclus) : motorisation Somfy +150,00 € HT');
  assert.ok(suggestions.get('volet-solaire').includes('GAPOSA RollAppX'));
  assert.equal(suggestions.has('volet-filaire'), false);
  for (const text of suggestions.values()) assert.ok(!text.includes('METAHome'));
});

run('options jamais dans la désignation enregistrée', () => {
  const text = designation(volet('volet-radio'));
  assert.ok(!text.includes('Somfy') && !text.includes('En option'));
});

run('fenêtre + monobloc radio : prix intégré puis séparé', () => {
  const window = {
    id: 'f1',
    productId: 'fenetre-1v',
    sheetName: 'Fenêtre 1V',
    productLabel: 'Fenêtre 1 vantail',
    widthMm: 1200,
    heightMm: 1250,
    unitPrice: 500,
    quantity: 1,
    remise: 0,
    voletMonobloc: true,
    voletMonoblocManoeuvre: 'radio',
  };
  const integrated = designation(window);
  assert.ok(integrated.includes('Volet roulant monobloc intégré – manœuvre radio Cherubini RX Wi-Fi'));
  assert.ok(integrated.includes('Coffre isolé intégré – tablier aluminium double paroi isolé mousse PU, lames ajourées'));

  const separate = { ...window, voletMonoblocSeparate: true };
  assert.ok(!designation(separate).includes('Volet roulant monobloc'));
  assert.deepEqual(lines(getVoletMonoblocLineDesignation(separate)), [
    'Volet roulant monobloc intégré',
    'Manœuvre radio Cherubini RX Wi-Fi, domotique incluse (application smartphone, compatible assistants vocaux), télécommande fournie, garantie moteur 5 ans',
    'Coffre isolé intégré – tablier aluminium double paroi isolé mousse PU, lames ajourées',
    'ΔR > 0.22 m².K/W',
  ]);
});

console.log('Tous les tests de désignation des volets ont reussi.');
