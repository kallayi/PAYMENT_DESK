'use client';

import * as React from 'react';
import { Check, Search, X } from 'lucide-react';
import type { Vendor } from '@/types/database';

export interface SearchableVendorPickerProps {
  id?: string;
  vendors: Vendor[];
  selectedVendorId: string;
  onSelectVendor: (vendorId: string) => void;
  disabled?: boolean;
  placeholder?: string;
}

export function SearchableVendorPicker({
  id,
  vendors,
  selectedVendorId,
  onSelectVendor,
  disabled = false,
  placeholder = 'Search vendor by party name, beneficiary, or IFSC...',
}: SearchableVendorPickerProps) {
  const [searchText, setSearchText] = React.useState('');
  const [isOpen, setIsOpen] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, []);

  const selectedVendor = React.useMemo(
    () => vendors.find((v) => v.id === selectedVendorId) || null,
    [vendors, selectedVendorId]
  );

  const filtered = React.useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return vendors;
    return vendors.filter(
      (v) =>
        (v.party_name || v.name || '').toLowerCase().includes(q) ||
        (v.beneficiary_name || '').toLowerCase().includes(q) ||
        (v.ifsc_code || '').toLowerCase().includes(q) ||
        (v.bank_name || '').toLowerCase().includes(q)
    );
  }, [vendors, searchText]);

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          id={id}
          type="text"
          disabled={disabled}
          value={
            isOpen
              ? searchText
              : selectedVendor
                ? selectedVendor.party_name || selectedVendor.name || ''
                : searchText
          }
          onFocus={() => {
            setSearchText('');
            setIsOpen(true);
          }}
          onChange={(e) => {
            setSearchText(e.target.value);
            if (!isOpen) setIsOpen(true);
          }}
          placeholder={placeholder}
          autoComplete="off"
          className="w-full min-h-[44px] sm:min-h-[40px] pl-8 pr-8 rounded-lg border border-slate-300 bg-white text-sm text-slate-950 font-medium placeholder:text-slate-500 shadow-sm hover:border-slate-400 outline-none focus:border-[#7F1D1D] focus:ring-2 focus:ring-[#7F1D1D]/15 transition-colors disabled:opacity-50"
        />
        {selectedVendor && !isOpen && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              onSelectVendor('');
              setSearchText('');
              setIsOpen(true);
            }}
            aria-label="Clear selected vendor"
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {isOpen && (
        <div className="absolute left-0 right-0 mt-1 bg-white border border-slate-200 rounded-lg shadow-xl max-h-56 overflow-y-auto z-50 divide-y divide-slate-100">
          {filtered.length === 0 ? (
            <div className="px-3 py-3 text-xs text-slate-500 text-center">
              No active vendors match your search.
            </div>
          ) : (
            filtered.map((v) => {
              const name = v.party_name || v.name || 'Vendor';
              const isSelected = v.id === selectedVendorId;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => {
                    onSelectVendor(v.id);
                    setSearchText('');
                    setIsOpen(false);
                  }}
                  className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-brand-tint text-brand font-semibold'
                      : 'hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{name}</div>
                    <div className="text-[10px] text-slate-500 font-mono truncate">
                      {v.beneficiary_name || name}
                      {v.account_number ? ` · A/C ${v.account_number}` : ''}
                      {v.ifsc_code ? ` · ${v.ifsc_code}` : ''}
                      {v.bank_name ? ` · ${v.bank_name}` : ''}
                    </div>
                  </div>
                  {isSelected && <Check className="w-3.5 h-3.5 text-brand shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
