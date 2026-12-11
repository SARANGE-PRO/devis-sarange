// Schéma d'un volet partenaire sur le PDF : le VRAI dessin du PDF
// (renderMenuiserieToDataURL de lib/pdf-generator.js) doit tracer un volet
// solaire, panneau compris, aux cotes et à la teinte de la ligne.
//
// À lancer avec le chargeur d'alias :
//   node --import ./tests/helpers/register-alias.mjs tests/partner-volet-drawing.test.mjs
//
// Régression du 11/12/2026 : l'article transmis au dessin n'avait pas la forme
// d'une ligne de devis du bureau (productId, widthMm, heightMm, svgColor) : le
// PDF dessinait un volet sans panneau solaire, en 1200 × 1250 et en blanc.
import assert from 'node:assert/strict';

/* ─── Faux canvas (le dessin tourne normalement dans le navigateur) ──────── */

const contextHandler = {
  get(target, property) {
    if (property in target) return target[property];
    if (property === 'measureText') return () => ({ width: 0 });
    if (property === 'createLinearGradient' || property === 'createRadialGradient') {
      return () => ({ addColorStop() {} });
    }
    return () => undefined;
  },
  set(target, property, value) {
    target[property] = value;
    return true;
  },
};

class FakeCanvas {
  constructor() {
    this.width = 0;
    this.height = 0;
    this.context = new Proxy({}, contextHandler);
  }

  getContext() {
    return this.context;
  }

  toDataURL() {
    return `data:image/png;base64,${this.width}x${this.height}`;
  }
}

globalThis.document = {
  createElement(tag) {
    return tag === 'canvas' ? new FakeCanvas() : {};
  },
};

const { renderMenuiserieToDataURL } = await import('../lib/pdf-generator.js');
const { MenuiserieRenderer } = await import('../lib/MenuiserieRenderer.js');
const { buildPartnerVoletDrawingItem } = await import('../lib/partner/partner-volet-drawing.mjs');

// On intercepte la configuration reçue par le moteur de dessin.
const drawn = [];
const originalDraw = MenuiserieRenderer.prototype.draw;
MenuiserieRenderer.prototype.draw = function draw(config, ...rest) {
  drawn.push(config);
  return originalDraw.call(this, config, ...rest);
};

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

run('volet partenaire : volet solaire avec panneau, cotes et teinte de la ligne', () => {
  drawn.length = 0;
  const item = buildPartnerVoletDrawingItem({
    partnerLine: { kind: 'volet', color: 'ral-7016' },
    widthMm: 1800,
    heightMm: 1450,
  });
  const image = renderMenuiserieToDataURL(item);
  assert.ok(image?.dataUrl, 'aucune image produite');
  assert.equal(drawn.length, 1);
  const [config] = drawn;
  assert.equal(config.type, 'volet');
  assert.equal(config.solarPanel, true, 'panneau solaire absent du dessin');
  assert.equal(config.width, 1800);
  assert.equal(config.height, 1450);
  assert.equal(config.frameColor, '#4A4A4A');
});

run('volet partenaire blanc par défaut, ligne non volet ignorée', () => {
  drawn.length = 0;
  renderMenuiserieToDataURL(buildPartnerVoletDrawingItem({ partnerLine: { kind: 'volet' }, widthMm: 900, heightMm: 1200 }));
  assert.equal(drawn[0].frameColor, '#FFFFFF');
  assert.equal(drawn[0].solarPanel, true);
  assert.equal(buildPartnerVoletDrawingItem({ partnerLine: { kind: 'accessoire' }, widthMm: 900, heightMm: 1200 }), null);
});

console.log('Tous les tests du schéma de volet partenaire ont reussi.');
