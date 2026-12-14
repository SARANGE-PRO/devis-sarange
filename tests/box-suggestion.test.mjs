import assert from 'node:assert/strict';
import {
  getBoxManoeuvre,
  getBoxSuggestionLines,
  getSomfySuggestionLines,
  getVoletSuggestionLines,
  SOMFY_OPTION_PRICE_HT,
} from '../lib/box-suggestion.mjs';
import { isSuggestedOptionsLine } from '../lib/suggested-options.mjs';

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

const variants = [
  { id: 'box_domotique_gaposa_rollappx', label: 'Box domotique GAPOSA RollAppX', priceHt: 179 },
  { id: 'box_domotique_cherubini_metahome', label: 'Box domotique CHERUBINI METAHome', priceHt: 258 },
];
const fmt = (n) => `${n.toFixed(2).replace('.', ',')} €`;
const SOMFY = 'En option (non inclus) : motorisation Somfy +150,00 € HT';

run('manœuvre pilotable : volets radio et solaires, seuls ou monoblocs', () => {
  assert.equal(getBoxManoeuvre({ productId: 'volet-radio' }), 'radio');
  assert.equal(getBoxManoeuvre({ productId: 'volet-solaire' }), 'solaire');
  assert.equal(getBoxManoeuvre({ productId: 'volet-filaire' }), '');
  assert.equal(getBoxManoeuvre({ productId: 'volet-manuel' }), '');
  assert.equal(getBoxManoeuvre({ productId: 'fenetre-2v', voletMonobloc: true, voletMonoblocManoeuvre: 'radio' }), 'radio');
  assert.equal(getBoxManoeuvre({ productId: 'fenetre-2v', voletMonobloc: true, voletMonoblocManoeuvre: 'filaire' }), '');
  assert.equal(getBoxManoeuvre({ isComposite: true, voletMonobloc: true, voletMonoblocManoeuvre: 'solaire' }), 'solaire');
});

run('box GAPOSA : une seule ligne, sous le premier volet solaire', () => {
  const items = [
    { id: 'a', productId: 'fenetre-2v' },
    { id: 'b', productId: 'volet-solaire' },
    { id: 'c', productId: 'volet-solaire' },
    { id: 'd', productId: 'fenetre-1v', voletMonobloc: true, voletMonoblocManoeuvre: 'solaire' },
  ];
  const lines = getBoxSuggestionLines(items, variants, fmt);
  assert.equal(lines.size, 1);
  assert.equal(
    lines.get('b'),
    'En option (non inclus) : box domotique GAPOSA RollAppX, pilotage des volets depuis le téléphone, compatible Alexa et Google +179,00 € HT'
  );
  assert.ok(isSuggestedOptionsLine(lines.get('b')), 'même style discret que les autres options');
});

run('plus de box METAHome proposée sur les volets radio (domotique intégrée RX Wi-Fi)', () => {
  const items = [
    { id: 'r', productId: 'volet-radio' },
    { id: 'm', productId: 'fenetre-2v', voletMonobloc: true, voletMonoblocManoeuvre: 'radio' },
  ];
  assert.equal(getBoxSuggestionLines(items, variants, fmt).size, 0);
  const all = getVoletSuggestionLines(items, variants, fmt);
  for (const text of all.values()) assert.ok(!text.includes('METAHome'), text);
});

run('Somfy : une ligne sous chaque volet radio, seul ou monobloc', () => {
  assert.equal(SOMFY_OPTION_PRICE_HT, 150);
  const lines = getSomfySuggestionLines(
    [
      { id: 'r1', productId: 'volet-radio' },
      { id: 'r2', productId: 'volet-radio' },
      { id: 'm', productId: 'fenetre-2v', voletMonobloc: true, voletMonoblocManoeuvre: 'radio' },
      { id: 'c', isComposite: true, voletMonobloc: true, voletMonoblocManoeuvre: 'radio' },
      { id: 'f', productId: 'volet-filaire' },
      { id: 's', productId: 'volet-solaire' },
      { id: 'x', productId: 'volet-manuel' },
      { id: 'mf', productId: 'fenetre-2v', voletMonobloc: true, voletMonoblocManoeuvre: 'filaire' },
      { id: 'off', productId: 'fenetre-2v', voletMonobloc: false, voletMonoblocManoeuvre: 'radio' },
    ],
    fmt
  );
  assert.deepEqual([...lines.keys()], ['r1', 'r2', 'm', 'c']);
  assert.equal(lines.get('r1'), SOMFY);
  assert.ok(isSuggestedOptionsLine(lines.get('m')));
});

run('Somfy : remisé comme le volet, « par volet » au-delà d\'une unité', () => {
  const lines = getSomfySuggestionLines(
    [
      { id: 'a', productId: 'volet-radio', remise: 10 },
      { id: 'b', productId: 'volet-radio', quantity: 3 },
      { id: 'c', productId: 'volet-radio', remise: 100 },
    ],
    fmt
  );
  assert.equal(lines.get('a'), 'En option (non inclus) : motorisation Somfy +135,00 € HT');
  assert.equal(lines.get('b'), `${SOMFY} par volet`);
  assert.equal(lines.get('c'), SOMFY, 'remise hors bornes ignorée, comme la box');
});

run('radio et solaire au même devis : Somfy sous le radio, box sous le solaire', () => {
  const lines = getVoletSuggestionLines(
    [
      { id: 's', productId: 'volet-solaire', remise: 20 },
      { id: 'r', productId: 'fenetre-2v', voletMonobloc: true, voletMonoblocManoeuvre: 'radio', remise: 10 },
    ],
    variants,
    fmt
  );
  assert.ok(lines.get('s').endsWith('GAPOSA RollAppX, pilotage des volets depuis le téléphone, compatible Alexa et Google +143,20 € HT'), lines.get('s'));
  assert.equal(lines.get('r'), 'En option (non inclus) : motorisation Somfy +135,00 € HT');
});

run('rien si la box est déjà au devis, ni pour filaire ou manuel', () => {
  assert.equal(
    getBoxSuggestionLines(
      [
        { id: 'b', productId: 'volet-solaire' },
        { id: 'box', productId: 'volet-box-domotique', productVariantId: 'box_domotique_gaposa_rollappx' },
      ],
      variants,
      fmt
    ).size,
    0
  );
  assert.equal(
    getVoletSuggestionLines([{ id: 'f', productId: 'volet-filaire' }, { id: 'm', productId: 'volet-manuel' }], variants, fmt).size,
    0
  );
  assert.equal(getVoletSuggestionLines([], variants, fmt).size, 0);
  assert.equal(getVoletSuggestionLines(null, variants, fmt).size, 0);
});

console.log('Tous les tests des options proposées sous les volets ont reussi.');
