import 'server-only';

import { getFirebaseAdminDb } from '@/lib/firebase/admin';
import { parsePanelStockRows, resolveStockDate } from '@/lib/panel-stock.mjs';
import { readXlsxRows } from '@/lib/xlsx-rows.mjs';

/** Dernier stock ACBAT importé. Document réservé au serveur (aucune règle ne l'ouvre). */
const PANEL_STOCK_DOC_PATH = 'panelStock/acbat';

const createHttpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

export const readPanelStock = async () => {
  const snapshot = await getFirebaseAdminDb().doc(PANEL_STOCK_DOC_PATH).get();
  return snapshot.exists ? snapshot.data() : null;
};

export const importPanelStock = async ({ bytes, fileName, user }) => {
  let rows;
  try {
    rows = readXlsxRows(bytes);
  } catch (error) {
    throw createHttpError(error.message, 400);
  }

  const { items, ignored } = parsePanelStockRows(rows);
  // Un mauvais fichier ne doit jamais vider le catalogue envoyé aux clients.
  if (!items.length) {
    throw createHttpError(
      'Aucun panneau en stock reconnu dans ce fichier. Le stock précédent est conservé.',
      400
    );
  }

  const stock = {
    items,
    ignored: ignored.slice(0, 50),
    stockDate: resolveStockDate(fileName),
    fileName: String(fileName || '').slice(0, 200),
    updatedAt: new Date().toISOString(),
    updatedBy: user?.email || '',
  };
  await getFirebaseAdminDb().doc(PANEL_STOCK_DOC_PATH).set(stock);
  return stock;
};
