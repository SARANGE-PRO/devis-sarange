import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';

import {
  buildPanelStockLink,
  listStockFinishes,
  parsePanelDesignation,
  parsePanelStockRows,
  resolveStockDate,
  toPublicPanelStock,
} from '../lib/panel-stock.mjs';
import { readXlsxRows } from '../lib/xlsx-rows.mjs';

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

const BLANC = 'PANNEAU ELA 01 28MM SATINATO 33/2 BLANC RAL9016';
const BICOLORE = 'PANNEAU ELA 01 28MM SATINATO 33/2 RAL9016 INT. / RAL7016 MAT EXT.';

/** Classeur .xlsx minimal (CRC non contrôlé par le lecteur). */
const buildXlsx = (files) => {
  const locals = [];
  const centrals = [];
  let offset = 0;
  Object.entries(files).forEach(([name, text]) => {
    const data = deflateRawSync(Buffer.from(text));
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  });
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
};

run('modèle et finition lus dans la désignation ACBAT', () => {
  assert.equal(parsePanelDesignation(BLANC).id, 'ELA 01');
  assert.equal(parsePanelDesignation(BLANC).finish.label, 'Blanc 2 faces');
  assert.equal(
    parsePanelDesignation(BICOLORE).finish.label,
    'Blanc intérieur / Gris anthracite 7016 extérieur'
  );
  assert.equal(parsePanelDesignation('PANNEAU CLASSICO 1-D 28MM BLANC').id, 'CLASSICO 01-D');
  assert.equal(parsePanelDesignation('PANNEAU SANDWICH 28MM'), null);
});

run('une entrée par finition, ruptures exclues, doublons cumulés, inconnus signalés', () => {
  const { items, ignored } = parsePanelStockRows([
    ['Stock panneaux ELA', ''],
    ['ga codearticle', 'Désignation', '', 'Quantité'],
    ['1', BLANC, '', '7'],
    ['2', BLANC, '', '2'],
    ['3', BICOLORE, '', '1'],
    ['4', 'PANNEAU ELA 02 28MM BLANC RAL9016', '', '0'],
    ['5', 'PANNEAU MYSTERE 28MM', '', '4'],
  ]);
  assert.deepEqual(items.map((item) => [item.id, item.finishKey, item.quantity]), [
    ['ELA 01', '9016', 9],
    ['ELA 01', '9016-7016', 1],
  ]);
  assert.deepEqual(ignored, ['PANNEAU MYSTERE 28MM']);
});

run('la vue publique ne révèle ni quantité ni fichier', () => {
  const view = toPublicPanelStock({
    stockDate: '2026-12-22',
    fileName: 'x.xlsx',
    items: [{ id: 'ELA 01', finishKey: '9016', finishLabel: 'Blanc 2 faces', quantity: 7 }],
  });
  assert.deepEqual(view, {
    stockDate: '2026-12-22',
    items: [{ id: 'ELA 01', finishKey: '9016', finishLabel: 'Blanc 2 faces' }],
  });
  assert.deepEqual(toPublicPanelStock(null), { stockDate: null, items: [] });
});

run('date du stock : nom du fichier, sinon aujourd’hui', () => {
  const now = new Date('2026-12-23T10:00:00Z');
  assert.equal(resolveStockDate('Stock_panneaux_au_221226.xlsx', now), '2026-12-22');
  assert.equal(resolveStockDate('Stock au 22-12-2026.xlsx', now), '2026-12-22');
  assert.equal(resolveStockDate('stock.xlsx', now), '2026-12-23');
  assert.equal(resolveStockDate('stock_311226.xlsx', now), '2026-12-23');
  assert.equal(resolveStockDate('stock_993326.xlsx', now), '2026-12-23');
});

run('lecture du classeur : textes partagés, nombres, cellules vides', () => {
  const rows = readXlsxRows(
    buildXlsx({
      'xl/sharedStrings.xml': '<sst><si><t>PANNEAU ELA 07 &amp; co</t></si></sst>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData><row r="1"/><row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2"/><c r="C2"><v>3</v></c></row></sheetData></worksheet>',
    })
  );
  assert.deepEqual(rows, [[], ['PANNEAU ELA 07 & co', '', '3']]);
  assert.throws(() => readXlsxRows(Buffer.from('pas un classeur, juste du texte')), /xlsx/);
});

run('couleurs proposées et lien client par couleur', () => {
  const { items } = parsePanelStockRows([
    ['1', BLANC, '', '7'],
    ['2', BICOLORE, '', '1'],
    ['3', 'PANNEAU ELA 02 28MM BLANC RAL9016', '', '1'],
  ]);
  assert.deepEqual(listStockFinishes(items).map((finish) => [finish.key, finish.modelCount]), [
    ['9016', 2],
    ['9016-7016', 1],
  ]);
  assert.ok(buildPanelStockLink('9016-7016').endsWith('&stock=1&finition=9016-7016'));
  assert.ok(buildPanelStockLink().endsWith('&stock=1'));
});
