import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUserContext } from '@/lib/auth';
import { sendPushToUsers } from '@/lib/push';

const testSchema = z.object({
  endpoint: z.string().url('Valid push subscription endpoint URL is required.'),
});

/** Sends a real Web Push to the caller's own device so the whole delivery chain can be checked. */
export async function POST(req: NextRequest) {
  try {
    const { user, profile, activeCompany } = await getCurrentUserContext();

    if (!user || !profile || !profile.is_active) {
      return NextResponse.json({ error: 'Unauthorized. Please sign in.' }, { status: 401 });
    }

    const parsed = testSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid test payload.' },
        { status: 400 }
      );
    }

    const companyCode = activeCompany?.code || 'DESK';
    const result = await sendPushToUsers(
      [user.id],
      {
        title: `[${companyCode}] Test Popup`,
        body: 'Desktop alerts are working on this device.',
        url: '/',
        companyCode: activeCompany?.code,
        tag: `pd-test-${Date.now()}`,
      },
      { selfTestEndpoint: parsed.data.endpoint }
    );

    return NextResponse.json(result, { status: 200 });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Test push failed.' },
      { status: 500 }
    );
  }
}
