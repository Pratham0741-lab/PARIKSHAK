import React from 'react';
import { NavLink } from 'react-router-dom';

/** Proof has two halves: the results on held-out lots, and the same test on a file you bring. */
export const ProofTabs: React.FC = () => (
  <nav aria-label="Proof" className="mt-6 inline-flex rounded-md bg-wash p-1">
    {[['/model', 'Our results'], ['/judge', 'Test it on your file']].map(([to, label]) => (
      <NavLink key={to} to={to} className={({ isActive }) => `rounded px-4 py-1.5 font-medium transition-colors ${isActive ? 'bg-surface text-ink shadow-[0_1px_2px_rgba(16,25,30,.14)]' : 'text-muted hover:text-ink'}`}>{label}</NavLink>
    ))}
  </nav>
);
