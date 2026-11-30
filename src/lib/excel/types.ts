import type { PaymentMode } from '@/types/database';

export type BankBatchType = 'same_bank' | 'other_bank';

export interface BulkExportRow {
  paymentId: string;
  partyName: string;
  beneficiaryName: string;
  accountNumber: string;
  ifscCode: string;
  netPayable: number;
  invoiceRef: string;
  purpose: string;
  sheetDate: string;
  sourceBankShortCode: string;
  sourceBankIfscPrefix: string;
  sourceBankDebitAccount?: string | null;
  whatsappNumber?: string | null;
  companyCode: string;
  paymentMode?: PaymentMode;
  customerRefSeq?: number;
}

export interface IfscSplitResult {
  sameBankRows: BulkExportRow[];
  otherBankRows: BulkExportRow[];
  skippedChequeCount: number;
  sameBankTotal: number;
  otherBankTotal: number;
}

export interface BankTemplateAdapter {
  bankShortCode: string;
  buildSameBankWorkbook(rows: BulkExportRow[]): Promise<Buffer>;
  buildOtherBankWorkbook(rows: BulkExportRow[]): Promise<Buffer>;
  buildCombinedWorkbook(rows: BulkExportRow[]): Promise<Buffer>;
}
