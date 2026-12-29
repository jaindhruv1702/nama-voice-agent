// The safety gate. The AI can only PROPOSE an entry. This code decides whether it may be saved,
// by checking what the user really said after hearing the entry read back.
import { partyKey, type Entry, type SavedEntry } from './ledger.ts';

export type Reply = 'yes' | 'no' | 'unclear';

const YES = new Set('haan han haa ha ji yes yeah yep ok okay sahi theek thik correct right bilkul save हाँ हां हा जी सही ठीक ओके यस बिल्कुल सेव darj likh likho दर्ज लिख लिखो'.split(' '));
const NO = new Set('nahi nahin nai no nope galat ruko mat rehne cancel wait lekin magar but change badlo नहीं नही गलत रुको मत रहने कैंसिल लेकिन मगर बदलो नो'.split(' '));
const NUMBER = new Set('sau hazaar hazar hajar lakh crore hundred thousand सौ हज़ार हजार लाख करोड़ करोड'.split(' ').map((w) => w.normalize('NFC')));
const REMOVE = new Set('hata hatao hatado delete remove हटा हटाओ हटादो डिलीट'.split(' '));
const WRITE = new Set('darj likh likho save दर्ज लिख लिखो सेव'.split(' '));
const FIX = new Set(['theek', 'thik', 'sahi', 'ठीक', 'सही']);

// Being careful costs one extra question. Being careless costs a wrong entry. So any doubt is "unclear".
// removing = we asked "shall I remove this?", so "hata do" means yes. After any other question it means no.
export function readReply(text: string, removing = false): Reply {
  const words = text.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  if (words.some((w) => NO.has(w))) return 'no';
  if (words.some((w) => REMOVE.has(w))) return removing ? 'yes' : 'no';
  if (removing && words.some((w) => WRITE.has(w))) return 'unclear';
  // "theek karo" means "fix it", not "it is fine"
  if (words.some((w, i) => FIX.has(w) && /^(kar|कर)/.test(words[i + 1] ?? ''))) return 'no';
  // A number in the reply may be a correction: "haan, chhe hazaar"
  if (words.some((w) => /\p{N}/u.test(w) || NUMBER.has(w))) return 'unclear';
  return words.some((w) => YES.has(w)) ? 'yes' : 'unclear';
}

// entry only = add it. removes only = undo. Both = replace the old entry with the new one.
export type Draft = { id: number; entry: Entry | null; removes: SavedEntry | null };

export class Gate {
  draft: Draft | null = null; // the one being asked about now
  waiting: Draft[] = []; // others the user mentioned in the same breath, asked about one by one
  private nextId = 1;
  private readBack = false;
  private heard = '';

  // The unsaved draft for this person, if there is one.
  find(party: string): Draft | null {
    return [this.draft, ...this.waiting].find((d) => d?.entry && partyKey(d.entry.party) === partyKey(party)) ?? null;
  }

  // Replaces the draft being corrected. Otherwise a new draft is asked now, or waits in line if another is being asked.
  propose(entry: Entry | null, removes: SavedEntry | null = null, corrects: Draft | null = null): Draft {
    const draft = { id: this.nextId++, entry, removes };
    const place = corrects ? this.waiting.indexOf(corrects) : -1;
    if (place >= 0) this.waiting[place] = draft;
    else if (this.draft && corrects !== this.draft) this.waiting.push(draft);
    else this.ask(draft);
    return draft;
  }

  private ask(draft: Draft | null): void {
    this.draft = draft;
    this.readBack = false;
    this.heard = '';
  }

  // The agent has started speaking after the proposal. Only words after this count as a reply.
  agentSpoke(): void {
    if (this.draft && !this.readBack) {
      this.readBack = true;
      this.heard = '';
    }
  }

  userSaid(text: string): void {
    if (this.readBack) this.heard += text;
  }

  hasHeard(): boolean {
    return this.heard.trim() !== '';
  }

  // Says whether the draft may be saved, and if not, why.
  confirm(id: number): { ok: true } | { ok: false; reason: string } {
    if (!this.draft || this.draft.id !== id) return { ok: false, reason: 'No such draft. Prepare the entry first.' };
    if (!this.readBack) return { ok: false, reason: 'Read the entry back to the user and wait for their answer.' };
    const reply = readReply(this.heard, !this.draft.entry);
    if (reply === 'yes') return { ok: true };
    this.heard = '';
    return reply === 'no'
      ? { ok: false, reason: 'The user did not agree. Ask what to change, then prepare it again.' }
      : { ok: false, reason: 'The answer was not a clear yes. Read the entry back again and ask for haan or nahi.' };
  }

  // Removes the draft, moves on to the next one in line, and returns the removed one. Also used by the Save and Cancel buttons on screen.
  take(): Draft | null {
    const d = this.draft;
    this.ask(this.waiting.shift() ?? null);
    return d;
  }
}
