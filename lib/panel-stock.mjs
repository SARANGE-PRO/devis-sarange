/**
 * Panneaux décoratifs disponibles chez ACBAT (module pur, testé).
 *
 * ACBAT envoie sur demande un classeur : code article | désignation | | quantité.
 * Ex. « PANNEAU ELA 46 28MM SATINATO 33/2 RAL9016 INT. / RAL7016 MAT EXT. ».
 * On en déduit le modèle du sélecteur (« ELA 46 ») et la finition réellement en
 * stock : un panneau en stock existe dans CETTE couleur, pas dans une autre.
 */

const GAMMES = ['ELA', 'GEO', 'LEO', 'LINA', 'REVA', 'CLASSICO'];

const DESIGNATION_PATTERN = new RegExp(
  `\\b(${GAMMES.join('|')})\\s*[- ]?\\s*(\\d{1,2})(?:\\s?-\\s?([A-I]))?\\b`,
  'i'
);

const RAL_NAMES = {
  9016: 'Blanc',
  9010: 'Blanc 9010',
  7016: 'Gris anthracite 7016',
  7035: 'Gris clair 7035',
  7039: 'Gris quartz 7039',
  9005: 'Noir 9005',
  9006: 'Alu 9006',
};

const ralName = (ral) => RAL_NAMES[ral] || `RAL ${ral}`;

export const describePanelFinish = (designation) => {
  const text = String(designation || '');
  const inside = text.match(/RAL\s*(\d{4})[^/]*?\bINT\b/i)?.[1];
  const outside = text.match(/.*RAL\s*(\d{4})[^/]*?\bEXT\b/i)?.[1];
  if (inside && outside && inside !== outside) {
    return {
      key: `${inside}-${outside}`,
      label: `${ralName(inside)} intérieur / ${ralName(outside)} extérieur`,
    };
  }
  const ral = outside || inside || text.match(/RAL\s*(\d{4})/i)?.[1];
  if (ral) return { key: ral, label: `${ralName(ral)} 2 faces` };
  if (/\bBLANC\b/i.test(text)) return { key: '9016', label: 'Blanc 2 faces' };
  return { key: 'autre', label: 'Finition à confirmer' };
};

export const parsePanelDesignation = (designation) => {
  const match = String(designation || '').match(DESIGNATION_PATTERN);
  if (!match) return null;
  const suffix = match[3] ? `-${match[3].toUpperCase()}` : '';
  return {
    id: `${match[1].toUpperCase()} ${match[2].padStart(2, '0')}${suffix}`,
    finish: describePanelFinish(designation),
  };
};

const toQuantity = (value) => {
  const text = String(value ?? '').replace(/\s/g, '').replace(',', '.');
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : null;
};

/**
 * @param {string[][]} rows lignes du classeur
 * @returns {{items: Array, ignored: string[]}} une entrée par modèle + finition ;
 *   `ignored` : lignes de panneau non reconnues, à montrer à l'utilisateur.
 */
export const parsePanelStockRows = (rows) => {
  const items = new Map();
  const ignored = [];

  rows.forEach((row) => {
    const designation = row.find((cell) => /\bPANNEAU\b/i.test(cell));
    const lastCell = [...row].reverse().find((cell) => cell !== '');
    if (!designation || lastCell === designation) return; // titre, en-tête, ligne vide

    const quantity = toQuantity(lastCell);
    const panel = parsePanelDesignation(designation);
    if (!panel || quantity === null) {
      ignored.push(designation);
      return;
    }
    if (quantity <= 0) return;

    const key = `${panel.id}|${panel.finish.key}`;
    const existing = items.get(key);
    if (existing) {
      existing.quantity += quantity;
    } else {
      items.set(key, {
        id: panel.id,
        finishKey: panel.finish.key,
        finishLabel: panel.finish.label,
        quantity,
      });
    }
  });

  return {
    items: [...items.values()].sort(
      (a, b) => a.id.localeCompare(b.id, 'fr') || a.finishKey.localeCompare(b.finishKey)
    ),
    ignored,
  };
};

/** Date du stock lue dans le nom du fichier (« …_au_221226.xlsx »), sinon aujourd'hui. */
export const resolveStockDate = (fileName, now = new Date()) => {
  const today = now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  const match = String(fileName || '').match(/(?:^|\D)(\d{2})[-_. ]?(\d{2})[-_. ]?(?:20)?(\d{2})(?=\D|$)/);
  if (!match) return today;
  const iso = `20${match[3]}-${match[2]}-${match[1]}`;
  const parsed = new Date(`${iso}T12:00:00Z`);
  const valid = !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(iso);
  return valid && iso <= today ? iso : today;
};

/** Vue publique (lien client) : jamais de quantité ni de code article. */
export const toPublicPanelStock = (stock) => ({
  stockDate: stock?.stockDate || null,
  items: (stock?.items || []).map(({ id, finishKey, finishLabel }) => ({
    id,
    finishKey,
    finishLabel,
  })),
});

/** Finitions présentes dans le stock, de la plus fournie à la moins fournie. */
export const listStockFinishes = (items = []) => {
  const finishes = new Map();
  items.forEach(({ finishKey, finishLabel }) => {
    const finish = finishes.get(finishKey) || { key: finishKey, label: finishLabel, modelCount: 0 };
    finish.modelCount += 1;
    finishes.set(finishKey, finish);
  });
  return [...finishes.values()].sort((a, b) => b.modelCount - a.modelCount);
};

/** Lien client ; avec une finition, le catalogue ne montre que cette couleur. */
export const buildPanelStockLink = (finishKey = '') =>
  `/selecteur-panneaux/selecteur.html?mode=catalogue&stock=1${
    finishKey ? `&finition=${encodeURIComponent(finishKey)}` : ''
  }`;
