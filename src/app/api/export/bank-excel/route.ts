import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getCurrentUserContext } from '@/lib/auth';
import {
  getBankTemplateAdapter,
  splitRowsByIfsc,
  buildSalarySameBankWorkbook,
  buildSalaryOtherBankWorkbook,
  type BulkExportRow,
} from '@/lib/excel';

export const dynamic = 'force-dynamic';

const exportRequestSchema = z.object({
  paymentIds: z.array(z.string().uuid()).min(1, 'At least one approved payment must be selected.'),
  bankId: z.string().uuid('A valid source bank ID is required.'),
  batchType: z.enum(['same_bank', 'other_bank']),
  templateCategory: z.enum(['vendor', 'salary']).optional().default('vendor'),
});

const isSalaryPayment = (p: { purpose?: string | null }) =>
  (p.purpose || '').toLowerCase().includes('salary');

export async function POST(req: NextRequest) {
  try {
    const { user, profile, activeCompany, allowedCompanies } =
      await getCurrentUserContext();

    if (!user || !profile || !profile.is_active) {
      return NextResponse.json(
        { error: 'Unauthorized. Please sign in.' },
        { status: 401 }
      );
    }

    // Strictly verify active PREPARER or is_admin = true
    if (profile.role !== 'PREPARER' && !profile.is_admin) {
      return NextResponse.json(
        { error: 'Access denied: Only Preparers or Administrators can export bank bulk files.' },
        { status: 403 }
      );
    }

    if (!activeCompany || !allowedCompanies.some((c) => c.id === activeCompany.id)) {
      return NextResponse.json(
        { error: 'No active company workspace resolved.' },
        { status: 400 }
      );
    }

    const body = await req.json();
    const parsed = exportRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid export request payload.' },
        { status: 400 }
      );
    }

    const { paymentIds, bankId, batchType, templateCategory } = parsed.data;
    const supabase = await createClient();
    const db =
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
        ? createAdminClient()
        : supabase;

    // Fetch fresh source bank row scoped to activeCompany so newly edited full_debit_account_number is always reflected
    const { data: bank, error: bankError } = await db
      .from('company_banks')
      .select(
        'id, company_id, short_code, short_name, ifsc_prefix, bank_name, full_name, full_debit_account_number'
      )
      .eq('id', bankId)
      .eq('company_id', activeCompany.id)
      .single();

    if (bankError || !bank) {
      return NextResponse.json(
        { error: 'Selected bank not found for the active company.' },
        { status: 404 }
      );
    }

    const bankShortCode = (bank.short_code || bank.short_name || 'BANK').trim().toUpperCase();
    const bankIfscPrefix = (bank.ifsc_prefix || '').trim().toUpperCase();
    const bankFullName = (bank.bank_name || bank.full_name || '').trim().toUpperCase();
    const isAxisBank =
      bankIfscPrefix.slice(0, 4) === 'UTIB' ||
      bankShortCode.includes('AXIS') ||
      bankFullName.includes('AXIS');

    if (!isAxisBank) {
      return NextResponse.json(
        { error: 'Bulk Excel export is supported for Axis Bank only.' },
        { status: 400 }
      );
    }

    const fullDebitAccount = (bank.full_debit_account_number || '')
      .replace(/[\s\u200B-\u200D\uFEFF-]+/g, '')
      .trim()
      .toUpperCase();

    if (!fullDebitAccount) {
      return NextResponse.json(
        {
          error: `Corporate Debit Account Number is not set for ${bankShortCode}. Please save it in Export Modal or Manage Banks before downloading.`,
        },
        { status: 400 }
      );
    }

    // Query APPROVED electronic transfer items (NEFT_RTGS or IMPS) scoped strictly to activeCompany and selected bank
    const { data: items, error: itemsError } = await supabase
      .from('payment_items')
      .select(
        'id, is_direct_bill, vendor_id, invoice_ref, purpose, sheet_date, net_payable, payment_mode, vendor:vendors(id, name, party_name, beneficiary_name, account_number, ifsc_code, bank_name, whatsapp_number)'
      )
      .eq('company_id', activeCompany.id)
      .eq('status', 'APPROVED')
      .in('payment_mode', ['NEFT_RTGS', 'IMPS'])
      .eq('source_bank_id', bankId)
      .in('id', paymentIds)
      .order('due_date', { ascending: true });

    if (itemsError) {
      return NextResponse.json(
        { error: itemsError.message || 'Failed to query approved payment items.' },
        { status: 500 }
      );
    }

    if (!items || items.length === 0) {
      return NextResponse.json(
        { error: 'No eligible APPROVED NEFT/RTGS payments found for the selected bank.' },
        { status: 400 }
      );
    }

    // Never allow vendor-free Utility / Direct Bills or records missing vendor banking info into Axis Bulk Excel
    const bankTransferableItems = items.filter(
      (item: any) =>
        !item.is_direct_bill &&
        Boolean(item.vendor_id) &&
        Boolean(item.vendor?.account_number?.trim()) &&
        Boolean(item.vendor?.ifsc_code?.trim())
    );

    if (bankTransferableItems.length === 0) {
      return NextResponse.json(
        {
          error:
            'Selected payment(s) are Utility / Direct Bills or missing vendor bank details and cannot be exported in the Axis Bank Bulk Upload sheet.',
        },
        { status: 400 }
      );
    }

    const categoryFilteredItems =
      templateCategory === 'salary'
        ? bankTransferableItems.filter(isSalaryPayment)
        : bankTransferableItems.filter((p) => !isSalaryPayment(p));

    if (categoryFilteredItems.length === 0) {
      return NextResponse.json(
        {
          error:
            templateCategory === 'salary'
              ? 'No approved Salary payments found for Axis Bank export.'
              : 'No approved Vendor payments found for Axis Bank export.',
        },
        { status: 400 }
      );
    }

    const companyCode = (activeCompany.code || 'INDFURN').trim().toUpperCase();

    const exportRows: BulkExportRow[] = categoryFilteredItems.map((item: any) => {
      const v = item.vendor || {};
      const partyName = (v.party_name || v.name || 'Unknown Party').trim();
      const beneficiaryName = (v.beneficiary_name || partyName).trim();
      const accountNumber = (v.account_number || '').trim();
      const ifscCode = (v.ifsc_code || '').trim().toUpperCase();

      return {
        paymentId: item.id,
        partyName,
        beneficiaryName,
        accountNumber,
        ifscCode,
        netPayable: Number(item.net_payable || 0),
        invoiceRef: item.invoice_ref || '',
        purpose: item.purpose || '',
        sheetDate: item.sheet_date || new Date().toISOString().split('T')[0],
        sourceBankShortCode: bankShortCode,
        sourceBankIfscPrefix: bankIfscPrefix,
        sourceBankDebitAccount: fullDebitAccount,
        whatsappNumber: v.whatsapp_number || null,
        companyCode,
        paymentMode: item.payment_mode,
      };
    });

    const split = splitRowsByIfsc(exportRows, bankIfscPrefix);
    const targetRows =
      batchType === 'same_bank' ? split.sameBankRows : split.otherBankRows;

    if (targetRows.length === 0) {
      return NextResponse.json(
        {
          error:
            batchType === 'same_bank'
              ? `No Same-Bank (${bankIfscPrefix}) entries found in this selection.`
              : `No Other-Bank (NEFT/RTGS/IMPS) entries found in this selection.`,
        },
        { status: 400 }
      );
    }

    // Reserve strictly increasing monotonic Customer Reference numbers only after all validations pass
    const { data: seqData, error: seqError } = await db.rpc(
      'reserve_bank_export_sequence',
      {
        p_company_id: activeCompany.id,
        p_count: targetRows.length,
      }
    );

    const startSeq = Number(seqData);
    if (seqError || !Number.isFinite(startSeq) || startSeq < 1) {
      const msg = (seqError?.message || '').toLowerCase();
      const friendlyError = msg.includes('reserve_bank_export_sequence')
        ? 'Bank export sequence function is missing in database. Please run supabase/migrations/018_bank_export_sequence.sql in Supabase SQL Editor and retry.'
        : seqError?.message || 'Failed to reserve monotonic Customer Reference numbers.';
      return NextResponse.json({ error: friendlyError }, { status: 500 });
    }

    const sequencedRows: BulkExportRow[] = targetRows.map((row, idx) => ({
      ...row,
      customerRefSeq: startSeq + idx,
    }));

    let workbookBuffer: Buffer;
    let filename: string;

    const istDateParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).formatToParts(new Date());
    const getPart = (t: string) => istDateParts.find((p) => p.type === t)?.value || '';
    const istYear = getPart('year');
    const istMonth = getPart('month');
    const istDay = getPart('day');

    if (templateCategory === 'salary') {
      workbookBuffer =
        batchType === 'same_bank'
          ? await buildSalarySameBankWorkbook(sequencedRows)
          : await buildSalaryOtherBankWorkbook(sequencedRows);

      const todayYYYYMMDD = `${istYear}${istMonth}${istDay}`;
      const salaryBatchLabel =
        batchType === 'same_bank' ? 'WithinAxis' : 'AcrossAllBanks';
      filename = `${companyCode}_Axis_Salary_${salaryBatchLabel}_${todayYYYYMMDD}.xlsx`;
    } else {
      const adapter = getBankTemplateAdapter(bankShortCode, bankIfscPrefix);
      workbookBuffer =
        batchType === 'same_bank'
          ? await adapter.buildSameBankWorkbook(sequencedRows)
          : await adapter.buildOtherBankWorkbook(sequencedRows);

      const todayStr = `${istYear}-${istMonth}-${istDay}`;
      const batchLabel = batchType === 'same_bank' ? 'SAME_BANK' : 'OTHER_BANK';
      filename = `${companyCode}_${bankShortCode}_${batchLabel}_${todayStr}.xlsx`;
    }

    return new NextResponse(new Uint8Array(workbookBuffer), {
      status: 200,
      headers: {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: unknown) {
    console.error('Bank Excel export error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to generate Excel workbook.' },
      { status: 500 }
    );
  }
}
