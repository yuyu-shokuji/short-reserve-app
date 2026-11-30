import { NextRequest, NextResponse } from 'next/server';
import { getMonth, saveReservation, deleteReservation, findConflicts } from '@/lib/ledger';
import { normSoutai } from '@/lib/soutai';
import { syncMealsToMealApp } from '@/lib/meal-sync';

/**
 * 予約を変えたら、そのたびに食事管理アプリ（ショート_記録）へ書き出す（2026-11-29 管理者と決定）。
 * 書き出しに失敗しても予約の保存は済んでいるので、エラーは返さず画面に知らせるだけにする。
 */
async function syncAfterChange() {
  try { return await syncMealsToMealApp(); }
  catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
}

export const dynamic = 'force-dynamic';

/** 指定月にかかる予約と部屋一覧。 */
export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const year = Number(sp.get('year'));
    const month = Number(sp.get('month'));
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
      return NextResponse.json({ error: '年月が正しくありません' }, { status: 400 });
    }
    return NextResponse.json(await getMonth(year, month));
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

/** 予約の追加・更新。force でない場合は重なりを検出して知らせる（書き込まない）。 */
export async function POST(req: NextRequest) {
  try {
    const p = await req.json();
    if (!p.force) {
      const conflicts = await findConflicts({
        id: p.id, name: String(p.name ?? ''), building: String(p.building ?? ''),
        room: Number(p.room), start: String(p.start ?? ''), end: String(p.end ?? ''),
        inTime: String(p.inTime ?? ''), outTime: String(p.outTime ?? ''),
      });
      if (conflicts.length) return NextResponse.json({ conflict: true, conflicts });
    }
    const id = await saveReservation({
      id: p.id, name: p.name, building: p.building, room: Number(p.room),
      start: p.start, end: p.end, status: p.status === '確定' ? '確定' : '仮予約',
      inTime: p.inTime, outTime: p.outTime, note: p.note, restore: !!p.restore,
      soutaiIn: normSoutai(p.soutaiIn),
      soutaiOut: normSoutai(p.soutaiOut),
    });
    return NextResponse.json({ ok: true, id, meal: await syncAfterChange() });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { id } = await req.json();
    if (!id) return NextResponse.json({ error: 'id がありません' }, { status: 400 });
    const removed = await deleteReservation(String(id));
    return NextResponse.json({ ok: true, removed, meal: await syncAfterChange() });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
