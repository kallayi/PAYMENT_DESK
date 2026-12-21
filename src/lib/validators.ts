// ==========================================
// Zod Validation Schemas for Payment Desk (v2)
// INDFURN & VINMORE Multi-Company Architecture
// ==========================================

import { z } from 'zod';
import { sanitizeInvoiceRef } from '@/lib/format';

export const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username or Email is required').optional(),
  email: z.string().trim().min(1, 'Username or Email is required').optional(),
  password: z.string().min(1, 'Password is required'),
});

export type LoginInput = z.infer<typeof loginSchema>;

export const createPaymentSchema = z
  .object({
    company_id: z.string().uuid().optional(),
    sheet_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid sheet date (YYYY-MM-DD) is required'),
    due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid due date (YYYY-MM-DD) is required'),
    is_direct_bill: z.boolean().optional().default(false),
    vendor_id: z.string().uuid('Please select a valid vendor').optional().nullable().or(z.literal('')),
    payee_name: z.string().trim().max(150, 'Biller / Payee name must be 150 characters or fewer').optional().nullable(),
    invoice_ref: z
      .string()
      .optional()
      .nullable()
      .transform((val) => {
        const trimmed = (val || '').trim();
        if (!trimmed || ['na', 'n/a', 'none', 'nil', '-'].includes(trimmed.toLowerCase())) {
          return 'NA';
        }
        const sanitized = sanitizeInvoiceRef(trimmed);
        return sanitized.length > 0 ? sanitized : 'NA';
      }),
    purpose: z.string().trim().min(1, 'Purpose is required'),
    payment_type: z.enum(['AGAINST_BILL', 'ON_ACCOUNT']).optional().default('AGAINST_BILL'),
    payment_mode: z.enum(['NEFT_RTGS', 'IMPS', 'CHEQUE']).optional().default('NEFT_RTGS'),
    amount: z.coerce.number().positive('Amount must be greater than 0'),
    tds: z.coerce.number().min(0, 'TDS cannot be negative').default(0),
    source_bank_id: z.string().uuid('Please select a valid bank'),
    remarks: z.string().trim().optional().nullable(),
    invoice_file_path: z.string().trim().optional().nullable(),
    recurring_reminder_id: z.string().uuid().optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.tds > data.amount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'TDS cannot exceed Gross Amount',
        path: ['tds'],
      });
    }

    const hasVendor = Boolean(data.vendor_id && data.vendor_id.trim().length > 0);
    const hasPayee = Boolean(data.payee_name && data.payee_name.trim().length > 0);

    if (data.is_direct_bill) {
      if (!hasPayee) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Please enter the biller / payee name (e.g. KSEB, Airtel)',
          path: ['payee_name'],
        });
      }
      return;
    }

    if (data.payment_mode === 'CHEQUE') {
      if (!hasVendor && !hasPayee) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Please type the payee / vendor name for the cheque.',
          path: ['payee_name'],
        });
      }
      return;
    }

    if (!hasVendor) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Please select a registered vendor for bank transfer.',
        path: ['vendor_id'],
      });
    }
  });

export type CreatePaymentInput = z.infer<typeof createPaymentSchema>;

export const updateDraftPaymentSchema = createPaymentSchema.and(
  z.object({
    id: z.string().uuid('Valid payment ID required'),
  })
);

export type UpdateDraftPaymentInput = z.infer<typeof updateDraftPaymentSchema>;

export const markPaidSchema = z.object({
  payment_id: z.string().uuid('Valid payment ID is required'),
  payment_mode: z.enum(['NEFT_RTGS', 'IMPS', 'CHEQUE']).optional().default('NEFT_RTGS'),
  utr_number: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((val) => (val ? val.toUpperCase() : val)),
  cheque_number: z.string().trim().optional().nullable(),
  cheque_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid Cheque Date (YYYY-MM-DD) is required')
    .or(z.literal(''))
    .optional()
    .nullable(),
  receipt_file_path: z.string().trim().optional().nullable(),
  remarks: z.string().trim().optional().nullable(),
});

export type MarkPaidInput = z.infer<typeof markPaidSchema>;

export const settlePaymentBatchItemSchema = z.object({
  payment_id: z.string().uuid('Valid payment ID is required'),
  utr_number: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((val) => (val ? val.toUpperCase() : val)),
  cheque_number: z.string().trim().optional().nullable(),
  cheque_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid Cheque Date (YYYY-MM-DD) is required')
    .or(z.literal(''))
    .optional()
    .nullable(),
});

export const settlePaymentBatchSchema = z.object({
  batch_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid Batch Date (YYYY-MM-DD) is required')
    .optional(),
  batch_label: z.string().trim().max(60).optional().nullable(),
  receipt_file_path: z
    .string()
    .trim()
    .min(1, 'Combined Bank Receipt PDF / Image upload is required'),
  notes: z.string().trim().max(500).optional().nullable(),
  items: z
    .array(settlePaymentBatchItemSchema)
    .min(1, 'Select at least one approved payment to settle as a batch'),
});

export type SettlePaymentBatchInput = z.infer<typeof settlePaymentBatchSchema>;

export const rejectPaymentSchema = z.object({
  payment_id: z.string().uuid('Valid payment ID is required'),
  rejection_reason: z.string().trim().min(1, 'Rejection reason is required'),
});

export type RejectPaymentInput = z.infer<typeof rejectPaymentSchema>;

export const switchBankSchema = z.object({
  payment_id: z.string().uuid('Valid payment ID is required'),
  new_bank_id: z.string().uuid('Valid bank ID is required'),
});

export type SwitchBankInput = z.infer<typeof switchBankSchema>;

// Strict 5-Field Lean Vendor Schema (+ Optional WhatsApp Number) for UI Form
export const leanVendorSchema = z.object({
  party_name: z.string().trim().min(1, 'Party Name is required'),
  beneficiary_name: z.string().trim().min(1, 'Beneficiary Name (Bank Account Holder) is required'),
  account_number: z.string().trim().min(1, 'Account number is required'),
  ifsc_code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC code must be 11 uppercase characters (e.g. UTIB0001462)'),
  bank_name: z.string().trim().max(120, 'Payable bank name must be 120 characters or fewer').optional().nullable(),
  whatsapp_number: z
    .string()
    .trim()
    .refine(
      (val) => !val || /^\+?[0-9\s-]{10,16}$/.test(val),
      'Enter a valid 10-digit mobile or WhatsApp number (with optional +91)'
    )
    .optional()
    .nullable(),
  remarks: z.string().trim().optional().nullable(),
});

export type LeanVendorInput = z.infer<typeof leanVendorSchema>;

// Vendor Account Creation Approval Request Schemas (reuses leanVendorSchema rules)
export const vendorAccountRequestSchema = leanVendorSchema;

export type VendorAccountRequestInput = z.infer<typeof vendorAccountRequestSchema>;

export const rejectVendorAccountRequestSchema = z.object({
  request_id: z.string().uuid('Valid vendor request ID is required'),
  rejection_reason: z
    .string()
    .trim()
    .min(2, 'Rejection reason must be at least 2 characters')
    .max(500, 'Rejection reason must be 500 characters or fewer'),
});

export type RejectVendorAccountRequestInput = z.infer<typeof rejectVendorAccountRequestSchema>;

export const markVendorAccountCreatedSchema = z.object({
  request_id: z.string().uuid('Valid vendor request ID is required'),
  bank_beneficiary_code: z
    .string()
    .trim()
    .max(60, 'Bank beneficiary code must be 60 characters or fewer')
    .optional()
    .nullable(),
});

export type MarkVendorAccountCreatedInput = z.infer<typeof markVendorAccountCreatedSchema>;

// General Vendor Input Schema (supports both lean form and quick-add)
export const vendorSchema = z.object({
  company_id: z.string().uuid().optional(),
  party_name: z.string().trim().min(1, 'Party Name is required').optional(),
  beneficiary_name: z.string().trim().min(1, 'Beneficiary Name is required').optional(),
  account_number: z.string().trim().min(1, 'Account number is required').optional(),
  ifsc_code: z.string().trim().toUpperCase().optional().nullable(),
  bank_name: z.string().trim().max(120, 'Payable bank name must be 120 characters or fewer').optional().nullable(),
  whatsapp_number: z.string().trim().optional().nullable(),
  remarks: z.string().trim().optional().nullable(),
  // Backward compatibility aliases
  name: z.string().trim().optional(),
  notes: z.string().trim().optional().nullable(),
  gstin: z.string().trim().optional().nullable(),
  bank_account_no: z.string().trim().optional().nullable(),
});

export type VendorInput = z.infer<typeof vendorSchema>;

// Company Bank Schema
export const companyBankSchema = z.object({
  company_id: z.union([z.string().uuid(), z.literal('')]).optional().nullable(),
  bank_name: z.string().trim().min(1, 'Bank name is required').optional(),
  short_code: z.string().trim().min(1, 'Short code is required (e.g. AXIS)').optional(),
  ifsc_prefix: z
    .string()
    .trim()
    .toUpperCase()
    .optional()
    .nullable(),
  account_number_masked: z.string().trim().optional().nullable(),
  full_debit_account_number: z.string().trim().optional().nullable(),
  available_balance: z.coerce.number().optional().default(0),
  is_primary: z.boolean().optional().default(false),
  is_active: z.boolean().optional().default(true),
  // Backward compatibility
  short_name: z.string().trim().optional().nullable(),
  full_name: z.string().trim().optional().nullable(),
  account_mask: z.string().trim().optional().nullable(),
});

export type CompanyBankInput = z.infer<typeof companyBankSchema>;

// User Management Schemas
export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'Username must be at least 3 characters')
  .max(32, 'Username must be 32 characters or fewer')
  .regex(
    /^[a-z0-9._-]+$/,
    'Username can only contain letters, numbers, dots, underscores, or hyphens'
  );

export const createUserSchema = z.object({
  full_name: z.string().trim().min(1, 'Full name is required'),
  username: usernameSchema,
  email: z
    .string()
    .trim()
    .email('Please enter a valid email address')
    .or(z.literal(''))
    .optional()
    .nullable(),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  role: z.enum(['PREPARER', 'VERIFIER', 'APPROVER', 'AUDITOR'] as const, {
    errorMap: () => ({ message: 'Role must be PREPARER, VERIFIER, APPROVER, or AUDITOR' }),
  }),
  company_ids: z.array(z.string().uuid()).min(1, 'At least one company workspace must be assigned'),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z.object({
  user_id: z.string().uuid('Valid user ID required'),
  full_name: z.string().trim().min(1, 'Full name is required'),
  username: usernameSchema,
  // Empty string keeps the existing auth email unchanged
  email: z
    .string()
    .trim()
    .email('Please enter a valid email address')
    .or(z.literal(''))
    .optional(),
  // Empty string keeps the existing password unchanged
  new_password: z
    .string()
    .min(6, 'New password must be at least 6 characters')
    .max(72, 'Password must be 72 characters or fewer')
    .or(z.literal(''))
    .optional(),
  role: z.enum(['PREPARER', 'VERIFIER', 'APPROVER', 'AUDITOR'] as const, {
    errorMap: () => ({ message: 'Role must be PREPARER, VERIFIER, APPROVER, or AUDITOR' }),
  }),
  is_active: z.boolean().default(true),
  company_ids: z.array(z.string().uuid()).min(1, 'At least one company workspace must be assigned'),
});

export type UpdateUserInput = z.infer<typeof updateUserSchema>;

// Recurring Reminder Schema
export const recurringReminderSchema = z.object({
  company_id: z.string().uuid().optional(),
  title: z.string().trim().min(1, 'Title is required'),
  due_day_of_month: z.coerce
    .number()
    .int('Day must be an integer')
    .min(1, 'Day must be between 1 and 31')
    .max(31, 'Day must be between 1 and 31'),
  estimated_amount: z.coerce.number().min(0, 'Estimated amount cannot be negative').optional().nullable(),
  vendor_id: z.string().uuid().optional().nullable(),
  remarks: z.string().trim().optional().nullable(),
  is_active: z.boolean().optional().default(true),
});

export type RecurringReminderInput = z.infer<typeof recurringReminderSchema>;

// Company Profile & Slip Details Schema
export const companyProfileSchema = z.object({
  companyId: z.string().uuid('Valid company ID is required'),
  name: z
    .string()
    .trim()
    .min(2, 'Display / Signature Name must be at least 2 characters')
    .max(80, 'Display / Signature Name must be 80 characters or fewer'),
  contact_email: z
    .string()
    .trim()
    .refine(
      (val) => !val || z.string().email().safeParse(val).success,
      'Please enter a valid contact email address'
    ),
  contact_phone: z
    .string()
    .trim()
    .max(30, 'Contact phone must be 30 characters or fewer'),
});

export type CompanyProfileInput = z.infer<typeof companyProfileSchema>;

// Self-Service Password Change Schema
export const changeMyPasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required'),
    newPassword: z
      .string()
      .min(6, 'New password must be at least 6 characters')
      .max(72, 'Password must be 72 characters or fewer'),
    confirmPassword: z.string().min(1, 'Please confirm your new password'),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'New password and confirmation do not match',
    path: ['confirmPassword'],
  })
  .refine((data) => data.newPassword !== data.currentPassword, {
    message: 'New password must be different from your current password',
    path: ['newPassword'],
  });

export type ChangeMyPasswordInput = z.infer<typeof changeMyPasswordSchema>;
