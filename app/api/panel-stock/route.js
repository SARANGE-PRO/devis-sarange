import { NextResponse } from 'next/server';

import { toPublicPanelStock } from '@/lib/panel-stock.mjs';
import { readPanelStock } from '@/lib/panel-stock-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Route publique, lue par le catalogue client « En stock » : modèles et finitions seulement. */
export async function GET() {
  try {
    return NextResponse.json(toPublicPanelStock(await readPanelStock()), {
      headers: { 'Cache-Control': 'public, s-maxage=60' },
    });
  } catch (error) {
    console.error('Lecture du stock de panneaux impossible :', error);
    return NextResponse.json({ error: 'Stock momentanément indisponible.' }, { status: 500 });
  }
}
