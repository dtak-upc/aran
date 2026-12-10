import React from 'react';
import { Search } from 'lucide-react';

/**
 * A list page's search box (Datasets, Repositories, Projects): the input with its accessible name,
 * and how many rows the search and filters leave of how many loaded.
 */
export const ListSearchBox: React.FC<{
  /** The input's accessible name, e.g. "Search datasets". */
  label: string;
  testId: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  /** Rows on screen, and rows loaded before any search or filter. */
  shown: number;
  total: number;
}> = ({ label, testId, placeholder, value, onChange, shown, total }) => (
  <div className="relative flex-1 max-w-sm">
    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
    <input
      type="search"
      aria-label={label}
      data-testid={testId}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full h-8 rounded-md border border-border bg-card pl-9 pr-16 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary transition-all"
    />
    <span className="absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[10px] text-muted-foreground tabular-nums select-none">
      {shown}/{total}
    </span>
  </div>
);
