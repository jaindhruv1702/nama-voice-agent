// What the AI is allowed to do. Each tool is a plain function on the ledger or the gate.
import { Behavior, Type, type FunctionDeclaration, type Schema } from '@google/genai';
import { checkEntry, dateBefore, type Entry, type Kind, type Ledger } from './ledger.ts';
import type { Draft, Gate } from './gate.ts';

const rupees = (n: number) => '₹' + n.toLocaleString('en-IN');

const tool = (name: string, description: string, properties: Record<string, Schema>, required: string[] = []): FunctionDeclaration => ({
  name,
  description,
  behavior: Behavior.BLOCKING, // the AI must wait for the real result before it speaks
  parameters: { type: Type.OBJECT, properties, required },
});

const party: Schema = { type: Type.STRING, description: 'Person or shop name in English letters, e.g. Ramesh' };
const shared: Record<string, Schema> = {
  note: { type: Type.STRING, description: 'What it was for, only if the user said it, e.g. chain' },
  days_ago: { type: Type.INTEGER, description: 'When it happened: 0 = today or not said, 1 = kal, 2 = parso' },
  correction: { type: Type.BOOLEAN, description: 'true only when the user is fixing something already read back or saved. false when they say it is separate. Leave out for a new entry.' },
};

export const declarations: FunctionDeclaration[] = [
  tool('propose_entry', 'Prepare a simple entry: money or goods given, or money received, with no bill or remaining amount mentioned. Does NOT save.', {
    party,
    direction: { type: Type.STRING, enum: ['gave', 'got'], description: 'gave = the user gave money or goods to them. got = they paid the user.' },
    amount: { type: Type.INTEGER, description: 'Whole rupees. dhai hazaar = 2500, dedh lakh = 150000, sava lakh = 125000, paune do lakh = 175000' },
    ...shared,
  }, ['party', 'direction', 'amount']),
  tool('propose_bill', 'Prepare a sale to a customer: use this whenever they bought something, or some amount is still baaki / udhaar / remaining. Pass only the amounts the user said; the missing one is calculated. Does NOT save.', {
    party,
    total: { type: Type.INTEGER, description: 'Full bill amount, if said' },
    paid: { type: Type.INTEGER, description: 'What the customer has paid, if said. 0 if they paid nothing' },
    remaining: { type: Type.INTEGER, description: 'What the customer still has to pay (baaki), if said' },
    ...shared,
  }, ['party']),
  tool('propose_undo', 'Prepare to remove the last saved entry, or the last one of a named person. Does NOT remove it yet.', { party }),
  tool('confirm', 'Do what was prepared. Call only after the user says yes to the read back.', { draft_id: { type: Type.INTEGER } }, ['draft_id']),
  tool('cancel', 'Throw away what was prepared when the user does not want it.', {}),
  tool('get_balance', 'Find how much is pending with one person.', { party }, ['party']),
  tool('end_call', 'Turn the microphone off. Call when the user says band karo, bas, ho gaya or bye.', {}),
  tool('recent_entries', 'List the last few saved entries.', {}),
];

// The same entry in two scripts: Roman for the screen, Hindi for the voice. The AI never makes up this wording.
function when(date: string, hindi: boolean): string {
  if (date === dateBefore(0)) return '';
  if (date === dateBefore(1)) return hindi ? 'कल ' : 'Kal ';
  if (date === dateBefore(2)) return hindi ? 'परसों ' : 'Parso ';
  return `${new Date(date).toLocaleDateString(hindi ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'long', timeZone: 'UTC' })}${hindi ? ' को ' : ', '}`;
}

export function describe(e: Entry): string {
  const left = e.gave - e.got;
  const line =
    e.kind === 'gave' ? `${e.party} ko ${rupees(e.gave)} diye`
    : e.kind === 'got' ? `${e.party} se ${rupees(e.got)} mile`
    : `${e.party} ka bill ${rupees(e.gave)}: ${e.got ? `${rupees(e.got)} mile, ` : ''}${left ? `${rupees(left)} baaki` : 'poora paisa mila'}`;
  return when(e.date, false) + line + (e.note ? ` (${e.note})` : '');
}

export function spokenEntry(e: Entry): string {
  const left = e.gave - e.got;
  const line =
    e.kind === 'gave' ? `${e.party} को ${rupees(e.gave)} दिए`
    : e.kind === 'got' ? `${e.party} से ${rupees(e.got)} मिले`
    : `${e.party} का बिल ${rupees(e.gave)}, ${e.got ? `${rupees(e.got)} मिले, ` : ''}${left ? `${rupees(left)} बाकी` : 'पूरा पैसा मिला'}`;
  return when(e.date, true) + line + (e.note ? `, ${e.note}` : '');
}

// The slip shown on screen. The page only draws it; every word and amount comes from here.
export type Slip = { title: string; name: string; rows: [string, string][]; detail: string; old: string; yes: string; waiting: number };

export function slip(d: Draft, waiting = 0): Slip {
  const e = d.entry ?? d.removes!;
  const rows: [string, string][] =
    e.kind === 'gave' ? [['Diye', rupees(e.gave)]]
    : e.kind === 'got' ? [['Mile', rupees(e.got)]]
    : [['Bill', rupees(e.gave)], ['Mile', rupees(e.got)], ['Baaki', rupees(e.gave - e.got)]];
  return {
    title: !d.entry ? 'Yeh entry hatani hai?' : d.removes ? 'Entry badalni hai?' : 'Likh doon?',
    name: e.party,
    rows,
    detail: [when(e.date, false).replace(/[ ,]+$/, '') || 'Aaj', e.note].filter(Boolean).join(' · '),
    old: d.entry && d.removes ? describe(d.removes) : '',
    yes: !d.entry ? 'Haan, hatao' : d.removes ? 'Haan, badlo' : 'Haan, likho',
    waiting,
  };
}

// Money paid with no bill against it is "jama" (an advance). "Dene hain" sounded as if the customer still had to pay.
export function spokenBalance(name: string, b: number): string {
  if (b === 0) return `${name} का हिसाब बराबर है।`;
  return b > 0 ? `${name} से ${rupees(b)} लेने हैं।` : `${name} के ${rupees(-b)} जमा हैं।`;
}

export type Changes = { onDraft(): void; onSaved(): void };

// The question for a draft. A yes to this exact sentence is what saves it.
function question(d: Draft, ledger: Ledger): string {
  if (!d.entry) return `${spokenEntry(d.removes!)}, यह एंट्री हटा दूँ?`;
  const old = d.removes ? `पुरानी एंट्री, ${spokenEntry(d.removes)}, हटेगी। नई: ` : '';
  return `${old}${spokenEntry(d.entry)}। ${ledger.existingName(d.entry.party) ? '' : 'यह नया खाता है। '}सही है?`;
}

// Finishes the current draft: saves it if allowed, then moves to the next one waiting in line.
export function finish(save: boolean, ledger: Ledger, gate: Gate, changes: Changes) {
  const { entry, removes } = gate.draft!;
  if (save) ledger.change(entry, removes?.id ?? null);
  gate.take();
  let say = 'ठीक है, नहीं लिखा।';
  if (save) {
    const name = (entry ?? removes!).party;
    const done = !entry ? 'हटा दिया।' : removes ? 'बदल दिया।' : 'लिख दिया।';
    // Say what the customer did before the balance: "Ramesh ne 20,000 de diye."
    const paid = entry?.kind === 'got' ? `${name} ने ${rupees(entry.got)} दे दिए। ` : '';
    say = `${done} ${paid}अब ${spokenBalance(name, ledger.balance(name))}`;
    changes.onSaved();
  }
  changes.onDraft();
  const next = gate.draft;
  return { saved: save, say: next ? `${say} अगली एंट्री: ${question(next, ledger)}` : say, ...(next && { next_draft_id: next.id }) };
}

// Any two of total, paid and remaining are enough. Code finds the third, so the AI never does the sum.
export function billAmounts(args: Record<string, unknown>): { gave: number; got: number } | { error: string } {
  const read = (key: string) => (args[key] === undefined || args[key] === null ? undefined : Number(args[key]));
  const total = read('total') || undefined; // a bill of 0 means the AI did not know it
  const paid = read('paid'), remaining = read('remaining');
  if ([total, paid, remaining].filter((n) => n !== undefined).length < 2) {
    return { error: 'Need two of: total, paid, remaining. Ask one short question for the missing amount.' };
  }
  if (total !== undefined && paid !== undefined && remaining !== undefined && total !== paid + remaining) {
    return { error: `These do not add up: total ${total}, paid ${paid}, remaining ${remaining}. Tell the user and ask which one is wrong.` };
  }
  const gave = total ?? paid! + remaining!;
  return { gave, got: paid ?? gave - remaining! };
}

function propose(entry: Entry, correction: unknown, ledger: Ledger, gate: Gate, changes: Changes): Record<string, unknown> {
  const problem = checkEntry(entry);
  if (problem) return { error: problem };
  const known = ledger.existingName(entry.party);
  entry.party = known ?? entry.party;

  // Is this a correction of something not saved yet? Same person, the same amounts under a wrong name,
  // or "don't remove it, change it" after we asked about removing.
  const now = gate.draft?.entry;
  const sameAmounts = now && now.gave === entry.gave && now.got === entry.got;
  const unsaved = gate.find(entry.party) ?? (correction === true && (sameAmounts || !now) ? gate.draft : null);

  let removes = unsaved?.removes ?? null;
  if (!unsaved) {
    const similar = ledger.similar(entry);
    if (similar && typeof correction !== 'boolean') {
      if (gate.draft) return { prepared: false, next: 'Finish the entry you are asking about first. Then call this tool again for this one.' };
      return {
        prepared: false,
        say: `${spokenEntry(similar)}, यह पहले से लिखा है। क्या यह वही पैसा है, या अलग है?`,
        next: 'After the answer, call the same tool again: correction true if it is the same, false if it is separate.',
      };
    }
    // Only this person's entry, or the same amount under a wrong name. Never an unrelated person's entry.
    if (correction === true) removes = similar ?? ledger.recent(1, entry.party)[0] ?? ledger.similar(entry, true);
  }

  const draft = gate.propose(entry, removes, unsaved);
  changes.onDraft();
  if (draft !== gate.draft) return { in_line: true, next: 'This one waits. Ask about the earlier entry first; the next question comes back after that.' };
  return {
    draft_id: draft.id,
    say: question(draft, ledger),
    // Lets the AI notice "Suresh" when the book only has "Sureshbhai Patel"
    ...(known ? {} : { existing_accounts: ledger.parties() }),
  };
}

export function runTool(name: string, args: Record<string, unknown>, ledger: Ledger, gate: Gate, changes: Changes): Record<string, unknown> {
  const said = String(args.party ?? '').trim();
  const daysAgo = Number(args.days_ago ?? 0);
  const base = { party: said, note: String(args.note ?? '').trim(), date: '' };
  if (name.startsWith('propose')) {
    if (!Number.isInteger(daysAgo) || daysAgo < 0 || daysAgo > 366) return { error: 'days_ago must be between 0 and 366. Ask the user for the date.' };
    base.date = dateBefore(daysAgo);
  }
  switch (name) {
    case 'propose_entry': {
      const amount = Number(args.amount), kind = args.direction as Kind;
      if (kind !== 'gave' && kind !== 'got') return { error: 'direction must be gave or got' };
      return propose({ ...base, kind, gave: kind === 'gave' ? amount : 0, got: kind === 'got' ? amount : 0 }, args.correction, ledger, gate, changes);
    }
    case 'propose_bill': {
      const amounts = billAmounts(args);
      return 'error' in amounts ? amounts : propose({ ...base, kind: 'bill', ...amounts }, args.correction, ledger, gate, changes);
    }
    case 'propose_undo': {
      if (gate.draft?.entry) return { error: 'An unsaved entry is still being asked about. If the user does not want it, call cancel.' };
      const last = ledger.recent(1, said || undefined)[0];
      if (!last) return { error: 'There is no saved entry to remove', existing_accounts: ledger.parties() };
      const draft = gate.propose(null, last, gate.draft);
      changes.onDraft();
      return { draft_id: draft.id, say: question(draft, ledger) };
    }
    case 'confirm': {
      const r = gate.confirm(Number(args.draft_id));
      return r.ok ? finish(true, ledger, gate, changes) : { saved: false, reason: r.reason };
    }
    case 'cancel':
      return gate.draft ? finish(false, ledger, gate, changes) : { error: 'Nothing is waiting' };
    case 'get_balance': {
      const known = ledger.existingName(said);
      if (!known) return { error: 'No account with this name', existing_accounts: ledger.parties() };
      return { say: spokenBalance(known, ledger.balance(known)) };
    }
    case 'recent_entries':
      return { entries: ledger.recent(5).map(spokenEntry) };
    default:
      return { error: `Unknown tool ${name}` };
  }
}
