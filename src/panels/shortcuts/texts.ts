/** UI texts of the shortcuts overview's conflict check and print (the list's own texts: `src/app/menu/texts.ts`). */
import { addTexts } from '../../app/i18n';

addTexts({
  de: {
    'shortcuts.noConflicts': 'Keine Konflikte: Jedes Kürzel gehört zu genau einem Befehl.',
    'shortcuts.conflicts': '{n} Kürzel mehrfach belegt',
    'shortcuts.conflictRow': 'Mehrfach belegt',
    'shortcuts.other': 'Weitere Tastenkürzel',
    'shortcuts.print': 'Drucken …',
    'shortcuts.savePdf': 'Als PDF sichern …',
    'shortcuts.saved': 'Gesichert: {path}',
    'shortcuts.pdf.title': 'Tastenkürzel – Socinus Studio',
    'shortcuts.pdf.mac': 'macOS',
    'shortcuts.pdf.other': 'Windows und Linux',
  },
  en: {
    'shortcuts.noConflicts': 'No conflicts: every shortcut belongs to exactly one command.',
    'shortcuts.conflicts': '{n|shortcut|shortcuts} bound twice',
    'shortcuts.conflictRow': 'Bound twice',
    'shortcuts.other': 'Other shortcuts',
    'shortcuts.print': 'Print…',
    'shortcuts.savePdf': 'Save as PDF…',
    'shortcuts.saved': 'Saved: {path}',
    'shortcuts.pdf.title': 'Keyboard Shortcuts – Socinus Studio',
    'shortcuts.pdf.mac': 'macOS',
    'shortcuts.pdf.other': 'Windows and Linux',
  },
  pl: {
    'shortcuts.noConflicts': 'Brak konfliktów: każdy skrót należy do dokładnie jednego polecenia.',
    'shortcuts.conflicts': 'Skróty przypisane wielokrotnie: {n}',
    'shortcuts.conflictRow': 'Przypisany wielokrotnie',
    'shortcuts.other': 'Inne skróty',
    'shortcuts.print': 'Drukuj…',
    'shortcuts.savePdf': 'Zapisz jako PDF…',
    'shortcuts.saved': 'Zapisano: {path}',
    'shortcuts.pdf.title': 'Skróty klawiszowe – Socinus Studio',
    'shortcuts.pdf.mac': 'macOS',
    'shortcuts.pdf.other': 'Windows i Linux',
  },
});
