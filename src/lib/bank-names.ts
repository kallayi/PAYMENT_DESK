export const IFSC_BANK_MAP: Record<string, string> = {
  UTIB: 'Axis Bank',
  KKBK: 'Kotak Mahindra Bank',
  HDFC: 'HDFC Bank',
  SIBL: 'South Indian Bank',
  ICIC: 'ICICI Bank',
  SBIN: 'State Bank of India',
  FDRL: 'Federal Bank',
  CNRB: 'Canara Bank',
  BARB: 'Bank of Baroda',
  YESB: 'Yes Bank',
  IDFB: 'IDFC First Bank',
  PUNB: 'Punjab National Bank',
  UBIN: 'Union Bank of India',
  INDB: 'IndusInd Bank',
  IOBA: 'Indian Overseas Bank',
  IDIB: 'Indian Bank',
  CBIN: 'Central Bank of India',
  BKID: 'Bank of India',
  MAHB: 'Bank of Maharashtra',
  KARB: 'Karnataka Bank',
  KVBL: 'Karur Vysya Bank',
  TMBL: 'Tamilnad Mercantile Bank',
  CSBK: 'CSB Bank',
  DLXB: 'Dhanlaxmi Bank',
  ESAF: 'ESAF Small Finance Bank',
  ESMF: 'ESAF Small Finance Bank',
  IBKL: 'IDBI Bank',
  DBSS: 'DBS Bank India',
  DEUT: 'Deutsche Bank',
  KCCB: 'Kalupur Commercial Co-op Bank',
  KLGB: 'Kerala Gramin Bank',
  RATN: 'RBL Bank',
  CIUB: 'City Union Bank',
  AUBL: 'AU Small Finance Bank',
  UJVN: 'Ujjivan Small Finance Bank',
  BAND: 'Bandhan Bank',
  SCBL: 'Standard Chartered Bank',
  HSBC: 'HSBC Bank',
  CITI: 'Citibank',
  PYTM: 'Paytm Payments Bank',
  AIRP: 'Airtel Payments Bank',
  IPOS: 'India Post Payments Bank',
};

/**
 * Resolve payable bank name using an explicit name when provided,
 * falling back to the 4-character IFSC prefix lookup, or empty string if unmapped.
 */
export function resolveBankNameFromIfsc(
  ifscCode: string | null | undefined,
  explicitBankName?: string | null
): string {
  const explicit = (explicitBankName || '').trim();
  if (explicit) return explicit;
  const prefix = (ifscCode || '').trim().toUpperCase().slice(0, 4);
  if (!prefix) return '';
  return IFSC_BANK_MAP[prefix] || '';
}

/**
 * Derive human-readable Indian bank name from an IFSC code's 4-letter prefix.
 * Falls back to the uppercase 4-char IFSC prefix if unmapped, or '—' if empty.
 */
export function getBankNameFromIfsc(ifscCode: string | null | undefined): string {
  const prefix = (ifscCode || '').trim().toUpperCase().slice(0, 4);
  if (!prefix) return '—';
  return IFSC_BANK_MAP[prefix] || prefix;
}
