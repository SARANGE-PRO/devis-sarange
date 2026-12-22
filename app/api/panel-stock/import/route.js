import { NextResponse } from 'next/server';

import { toRouteErrorResponse } from '@/lib/api-route-errors';
import { verifyFirebaseUserFromRequest } from '@/lib/firebase/admin';
import { importPanelStock, readPanelStock } from '@/lib/panel-stock-service';

export const runtime = 'nodejs';

const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** Dernier stock importé, quantités comprises (application interne). */
export async function GET(request) {
  try {
    await verifyFirebaseUserFromRequest(request);
    return NextResponse.json({ stock: await readPanelStock() });
  } catch (error) {
    return toRouteErrorResponse(error, 'Impossible de lire le stock de panneaux.');
  }
}

/** Remplace le stock par le classeur ACBAT déposé (multipart, champ « file »). */
export async function POST(request) {
  try {
    const user = await verifyFirebaseUserFromRequest(request);
    const file = (await request.formData()).get('file');
    if (!file || typeof file === 'string') {
      throw Object.assign(new Error('Fichier manquant.'), { statusCode: 400 });
    }
    if (file.size > MAX_FILE_BYTES) {
      throw Object.assign(new Error('Fichier trop lourd (2 Mo maximum).'), { statusCode: 413 });
    }
    const stock = await importPanelStock({
      bytes: await file.arrayBuffer(),
      fileName: file.name,
      user,
    });
    return NextResponse.json({ stock });
  } catch (error) {
    return toRouteErrorResponse(error, "Impossible d'importer le stock de panneaux.");
  }
}
