// Lignes facturables figées pour sarange-finances (lib/invoicing-snapshot.js).
//   node --import ./tests/helpers/register-alias.mjs tests/invoicing-snapshot.test.mjs
import assert from 'node:assert/strict';

const { buildInvoicingSnapshot } = await import('../lib/invoicing-snapshot.js');

const items = [
  { id: 'a', productId: 'fenetre-1v', sheetName: 'Fenêtre 1V', productLabel: 'Fenêtre 1 vantail', widthMm: 1200, heightMm: 1250, unitPrice: 2816.52, quantity: 1, includePose: true, remise: 20 },
  { id: 'b', productId: 'fenetre-2v', sheetName: 'Fenêtre 2V', productLabel: 'Fenêtre 2 vantaux', widthMm: 1400, heightMm: 1350, unitPrice: 900, quantity: 2, includePose: false, remise: 10 },
];
const quote = {
  id: 'q1',
  quoteNumber: 'D2026-0042',
  quoteIssuedAt: '2026-11-02T10:00:00.000Z',
  payload: { clientData: { nom: 'DUPONT' }, cartItems: items, tvaRate: 10, quoteSettings: {} },
  signatureWorkflow: { status: 'signed' },
};

const snapshot = buildInvoicingSnapshot(quote);
assert.equal(snapshot.v, 1);
assert.equal(snapshot.quoteNumber, 'D2026-0042');
const variants = Object.values(snapshot.variants);
assert.equal(variants.length, 1, 'devis mono-option : une seule entrée');
const [variant] = variants;
assert.equal(variant.valid, true, variant.errors.join(' '));
assert.ok(variant.lines.length >= 2);
const sum = variant.lines.reduce((total, line) => total + line.lineHTCents, 0);
assert.ok(Math.abs(sum - variant.totalHTCents) <= variant.lines.length, `lignes ${sum} ≈ total ${variant.totalHTCents}`);
assert.equal(variant.totalTTCCents, variant.totalHTCents + variant.totalVATCents);
assert.ok(variant.lines.every((line) => Number.isInteger(line.unitPriceHTCents) && line.designation));
assert.ok(variant.lines.some((line) => line.discountPercent === 20), 'remise de 20 % mentionnée');
assert.ok(variant.lines.filter((line) => line.nature === 'pose').every((line) => line.discountPercent === 0));


// Devis à variantes : une entrée par variante, chacune avec ses propres lignes.
const multi = buildInvoicingSnapshot({
  ...quote,
  payload: {
    clientData: { nom: 'DUPONT' },
    variantsMode: true,
    activeVariantId: 'v1',
    variants: [
      { id: 'v1', name: 'PVC', cartItems: [items[0]], tvaRate: 10, quoteSettings: {} },
      { id: 'v2', name: 'Alu', cartItems: [items[1]], tvaRate: 10, quoteSettings: {} },
    ],
  },
});
assert.deepEqual(Object.keys(multi.variants).sort(), ['v1', 'v2']);
assert.equal(multi.variants.v2.name, 'Alu');
assert.notEqual(multi.variants.v1.totalTTCCents, multi.variants.v2.totalTTCCents, 'chaque variante a ses propres lignes');
assert.equal(buildInvoicingSnapshot({ payload: {} }), null);
console.log('invoicing-snapshot.test.mjs : OK');
