import React from 'react';
import { Link } from 'react-router-dom';
import {
  LogOut, User as UserIcon, Sun, Moon, Key as KeyIcon, Building2, ShieldCheck, LockKeyhole, type LucideIcon,
} from 'lucide-react';
import { useAuthStore } from '../stores/authStore';
import { useTheme, useThemePreference, type ThemePreference } from '../lib/theme';
import { changePassword } from '../services/keycloak';
import { canChangeOwnPassword } from '../services/demo/demoInterceptor';

const THEME_CHOICES: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

/** The hover colour of each kind of account action: the account's own, administration's, leaving. */
const TONES = {
  primary: { text: 'hover:text-primary', border: 'hover:border-primary/30' },
  accent: { text: 'hover:text-accent', border: 'hover:border-accent/40' },
  danger: { text: 'hover:text-error', border: 'hover:border-error/30' },
} as const;

/** One row of the account panel: a link when it has somewhere to go, a button otherwise. */
const AccountAction: React.FC<{
  icon: LucideIcon;
  label: string;
  tone?: keyof typeof TONES;
  testId?: string;
  to?: string;
  onClick: () => void;
}> = ({ icon: Icon, label, tone = 'primary', testId, to, onClick }) => {
  const className = `flex items-center gap-2 w-full h-8 px-2 text-[11px] font-medium text-muted-foreground ${TONES[tone].text} bg-card hover:bg-muted border border-border ${TONES[tone].border} rounded transition-all duration-100 cursor-pointer text-left`;
  const content = (
    <>
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
      <span>{label}</span>
    </>
  );
  return to ? (
    <Link to={to} data-testid={testId} onClick={onClick} className={className}>{content}</Link>
  ) : (
    <button type="button" data-testid={testId} onClick={onClick} className={className}>{content}</button>
  );
};

/**
 * The rail's account panel, inside its Popover: who is signed in, their organization and role, the
 * theme, and the account actions. `close` is the Popover's own (focus back on its trigger) and
 * runs before a dialog opens; `hide` only hides it, for an action that leaves the page; `onLeave`
 * is a link's, which also closes the navigation drawer.
 */
export const AccountPanel: React.FC<{
  initials: string;
  close: () => void;
  hide: () => void;
  onLeave: () => void;
  onEditProfile: () => void;
  onApiTokens: () => void;
}> = ({ initials, close, hide, onLeave, onEditProfile, onApiTokens }) => {
  const me = useAuthStore((s) => s.me);
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const logout = useAuthStore((s) => s.logout);
  // The rail sets the theme; it does not own it — lib/theme.ts does (J8-F20).
  const isDark = useTheme((s) => s.mode === 'dark');
  const themePreference = useThemePreference();
  const setThemePreference = useTheme((s) => s.setPreference);
  // Owners only. This hides a link, it does not protect anything — /api/tenant/admin/**
  // is OWNER-gated server-side, and that is the check that matters.
  const isOwner = activeTenant?.role === 'OWNER';

  return (
    <>
      <div className="flex items-center gap-3">
        <div className="w-9 h-9 rounded-full bg-card border border-border flex items-center justify-center text-sm font-semibold text-primary" aria-hidden="true">
          {initials}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-bold text-foreground truncate">
            {me?.displayName || 'User'}
          </div>
          <div data-testid="nav-user-email" className="text-[10px] text-muted-foreground truncate font-sans mt-0.5">
            {me?.email || 'No email'}
          </div>
        </div>
      </div>

      <span className="block h-[1px] bg-border my-2.5" />

      {activeTenant && (
        <dl className="px-1 space-y-1.5">
          <div>
            <dt className="text-[9px] font-bold text-muted-foreground tracking-wider">
              ORGANIZATION
            </dt>
            <dd className="text-xs text-foreground/90 truncate">
              {activeTenant.name}
            </dd>
          </div>
          <div>
            <dt className="text-[9px] font-bold text-muted-foreground tracking-wider">
              ROLE
            </dt>
            <dd className="text-xs text-primary font-semibold truncate">
              {activeTenant.role}
            </dd>
          </div>
        </dl>
      )}

      <span className="block h-[1px] bg-border my-2.5" />

      {/* Light, Dark, or follow the system (J8-F20, C4 review): a switch could leave the OS
          but never return to it. Native radios, so the arrow keys move the choice as in
          every radio group; GitHub's and Databricks' appearance settings offer the same
          three. */}
      <fieldset className="px-1 py-0.5" data-testid="nav-theme">
        <legend className="flex items-center gap-1.5 font-mono text-[9px] font-bold text-muted-foreground mb-1.5">
          {isDark ? (
            <Moon size={11} className="text-primary shrink-0" aria-hidden="true" />
          ) : (
            <Sun size={11} className="text-primary shrink-0" aria-hidden="true" />
          )}
          <span>THEME</span>
        </legend>
        <div className="grid grid-cols-3 rounded-md border border-border overflow-hidden">
          {THEME_CHOICES.map(({ value, label }) => (
            <label
              key={value}
              className="relative cursor-pointer text-center font-mono text-[10px] py-1 text-muted-foreground hover:text-foreground has-[:checked]:bg-primary has-[:checked]:text-primary-foreground has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-inset"
            >
              <input
                type="radio"
                name="nav-theme"
                value={value}
                className="sr-only"
                data-testid={`nav-theme-${value}`}
                checked={themePreference === value}
                onChange={() => setThemePreference(value)}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      <span className="block h-[1px] bg-border my-2.5" />

      <div className="flex flex-col gap-1">
        <AccountAction icon={UserIcon} label="Edit Profile" onClick={() => { close(); onEditProfile(); }} />
        {/* J7-F14: self-service, so a suspected leak does not mean asking an owner — who
            would then see the new password. Keycloak's UPDATE_PASSWORD action through the
            same-origin /auth proxy; the user comes back to this page, where
            PasswordChangeNotice says how it went. Never for the shared demo account,
            whose published password one visitor could change for everyone. */}
        {canChangeOwnPassword() && (
          <AccountAction icon={LockKeyhole} label="Change password" testId="nav-change-password"
            onClick={() => { close(); changePassword(); }} />
        )}
        <AccountAction icon={KeyIcon} label="API Tokens" testId="nav-api-tokens"
          onClick={() => { close(); onApiTokens(); }} />
        {/* One tenant per user by design (V23) — there is nothing to switch, so
            the organization page is an account fact, not a workspace destination.
            It lives here with the other account actions rather than in the nav. */}
        <AccountAction icon={Building2} label="Organization" testId="nav-organizations" to="/tenants" onClick={onLeave} />
        {/* Owners only, and here rather than in the nav above on purpose:
            administration is a different surface, not another place in the
            workspace, so it belongs with the account actions that also leave
            this one. Amber, because that is what it opens into. */}
        {isOwner && (
          <AccountAction icon={ShieldCheck} label="Administration" testId="nav-admin" to="/admin" tone="accent" onClick={onLeave} />
        )}
        <AccountAction icon={LogOut} label="Logout" testId="nav-logout" tone="danger"
          onClick={() => { hide(); logout(); }} />
      </div>
    </>
  );
};
