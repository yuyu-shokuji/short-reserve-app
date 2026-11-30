import { NextResponse } from 'next/server';
import { syncMealsToMealApp } from '@/lib/meal-sync';

export const dynamic = 'force-dynamic';

/** 書き出したら何が変わるかだけを見る（書かない）。 */
export async function GET() {
  try {
    return NextResponse.json(await syncMealsToMealApp({ dryRun: true }));
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

/** 食事管理アプリへ書き出す（予約の保存でも自動で走る。失敗したときのやり直し用）。 */
export async function POST() {
  try {
    return NextResponse.json(await syncMealsToMealApp());
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
