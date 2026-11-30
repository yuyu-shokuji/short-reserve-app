import { NextRequest, NextResponse } from 'next/server';
import { updateRosterProfile } from '@/lib/meal-roster';

export const dynamic = 'force-dynamic';

/**
 * 利用者の名簿は食事管理アプリの「ショート_名」が正（2026-11-29 決定）。
 * 新しい利用者は食事管理アプリのショート「利用者追加」で登録する。ここからは足さない。
 */
export async function POST() {
  return NextResponse.json(
    { error: '新しい利用者は、食事管理アプリのショート「✏️ 利用者追加」で登録してください' }, { status: 400 });
}

/** 利用者画面の項目を直す（食事管理アプリのショート_名の当月＋以降の月に書く）。 */
export async function PATCH(req: NextRequest) {
  try {
    const p = await req.json();
    const r = await updateRosterProfile(String(p.name ?? ''), {
      meds: Array.isArray(p.meds) ? p.meds.map(String) : [], note: String(p.note ?? ''),
      birth: String(p.birth ?? ''), kaigo: String(p.kaigo ?? ''),
      jigyosho: String(p.jigyosho ?? ''), caremane: String(p.caremane ?? ''),
    });
    return NextResponse.json({ person: {
      name: r.name, furi: r.furi, note: r.note, meds: r.meds, noMeal: r.noMeal || undefined,
      birth: r.birth, kaigo: r.kaigo, jigyosho: r.jigyosho, caremane: r.caremane,
    } });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}
