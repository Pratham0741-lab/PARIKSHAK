import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useStore } from '../../store/useStore';

const SHORTCUTS: [string, string][] = [
  ['J', 'Next part'], ['K', 'Previous part'], ['A', 'Pass the part'], ['R', 'Send it to review'], ['X', 'Reject the part'], ['/', 'Search'], ['?', 'This list'], ['Esc', 'Close'],
];

export const KeyboardHelpModal: React.FC = () => {
  const { isShortcutModalOpen, setShortcutModalOpen } = useStore();
  return (
    <Dialog.Root open={isShortcutModalOpen} onOpenChange={setShortcutModalOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/40" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[400px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 rounded-md bg-surface p-8 focus:outline-none">
          <div className="flex items-center justify-between">
            <Dialog.Title className="headline !text-[28px]">Shortcuts</Dialog.Title>
            <Dialog.Close aria-label="Close" className="text-muted hover:text-ink"><X size={18} /></Dialog.Close>
          </div>
          <Dialog.Description className="mt-2 text-muted">Decisions still ask for a written reason.</Dialog.Description>
          <dl className="mt-5">{SHORTCUTS.map(([k, d]) => (
            <div key={k} className="flex items-center gap-5 border-t border-line py-2.5"><dt className="w-10 font-semibold">{k}</dt><dd>{d}</dd></div>))}</dl>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
