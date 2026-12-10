import React from 'react';
import { Plus, type LucideIcon } from 'lucide-react';

/**
 * What a list page shows when it loaded and holds nothing (ListEmptyBody's `empty` arm): what the
 * list is for, and the one action that starts it.
 */
export const ListOnboarding: React.FC<{
  icon: LucideIcon;
  title: string;
  body: React.ReactNode;
  actionLabel: string;
  onAction: () => void;
}> = ({ icon: Icon, title, body, actionLabel, onAction }) => (
  <div className="flex flex-col items-center gap-4 py-8">
    <div className="w-16 h-16 rounded-full bg-muted/50 border border-border flex items-center justify-center mb-2">
      <Icon className="w-8 h-8 text-muted-foreground opacity-60" />
    </div>
    <div className="text-center space-y-1.5">
      <h3 className="text-base font-semibold text-foreground tracking-tight">{title}</h3>
      <p className="text-xs text-muted-foreground max-w-sm">
        {body}
      </p>
    </div>
    <button
      type="button"
      onClick={onAction}
      className="mt-4 inline-flex items-center gap-2 h-9 px-5 rounded-md bg-primary font-semibold text-primary-foreground hover:bg-primary/90 transition-colors uppercase tracking-wider text-[11px] shadow-sm"
    >
      <Plus size={14} />
      {actionLabel}
    </button>
  </div>
);
