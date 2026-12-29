// The account book. This file only stores and reads entries; it knows nothing about voice.
import { DatabaseSync } from 'node:sqlite';

// gave = we gave them money or goods. got = they paid us. bill = a sale, maybe only partly paid.
export type Kind = 'gave' | 'got' | 'bill';
// Every entry has two amounts, like the two columns of a nama. A ₹7,000 bill with ₹5,000 paid is gave 7000, got 5000.
export type Entry = { party: string; kind: Kind; gave: number; got: number; note: string; date: string };
export type SavedEntry = Entry & { id: number; key: string; createdAt: string }; // key groups one person's entries
// One line in the list of people. days = how long the oldest unpaid money has been pending.
export type Account = { key: string; name: string; balance: number; days: number };
export type Summary = { today: string; owed: number; advance: number; gaveToday: number; gotToday: number; accounts: Account[] };

const MAX_AMOUNT = 1_00_00_000; // 1 crore. A bigger number is more likely a mishearing.

// The shop's date in India, even if the server runs in another country.
export function dateBefore(daysAgo = 0): string {
  return new Date(Date.now() - daysAgo * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

// "Ramesh Bhai" and "ramesh" should open the same account.
const TITLES = new Set(['bhai', 'ji', 'seth', 'sir', 'madam', 'ben']);
export function partyKey(name: string): string {
  const words = name.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  const kept = words.filter((w) => !TITLES.has(w));
  return (kept.length ? kept : words).join(' ');
}

export function checkEntry(e: Entry): string | null {
  if (!partyKey(e.party)) return 'party name is missing';
  for (const n of [e.gave, e.got]) {
    if (!Number.isSafeInteger(n) || n < 0) return 'amount must be a whole number of rupees above 0';
    if (n > MAX_AMOUNT) return 'amount is above 1 crore, ask the user to repeat it';
  }
  if (e.kind === 'gave' ? !(e.gave > 0 && e.got === 0) : e.kind === 'got' ? !(e.got > 0 && e.gave === 0) : !(e.gave > 0)) {
    return 'amount must be a whole number of rupees above 0';
  }
  if (e.got > e.gave && e.kind === 'bill') return 'paid is more than the bill, ask the user to repeat the amounts';
  return null;
}

const COLUMNS = 'id, party_key AS key, party, kind, gave, got, note, date, created_at AS createdAt';

export class Ledger {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`CREATE TABLE IF NOT EXISTS book (
      id INTEGER PRIMARY KEY,
      party TEXT NOT NULL,
      party_key TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('gave', 'got', 'bill')),
      gave INTEGER NOT NULL CHECK (gave >= 0),
      got INTEGER NOT NULL CHECK (got >= 0),
      note TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL,
      created_at TEXT NOT NULL,
      removed_at TEXT
    )`);
    // Books made before this column existed get it here.
    if (!this.db.prepare(`SELECT 1 FROM pragma_table_info('book') WHERE name = 'replaced_by'`).get()) {
      this.db.exec('ALTER TABLE book ADD COLUMN replaced_by INTEGER');
    }
    this.copyOldEntries();
  }

  // The first version had one table called "entries" with a single amount. Copy it once and keep the original.
  private copyOldEntries(): void {
    if (!this.db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entries'`).get()) return;
    this.db.exec(`BEGIN;
      INSERT INTO book (party, party_key, kind, gave, got, note, date, created_at)
        SELECT party, party_key, direction, IIF(direction = 'gave', amount, 0), IIF(direction = 'got', amount, 0),
               note, date(created_at, '+330 minutes'), created_at FROM entries ORDER BY id;
      ALTER TABLE entries RENAME TO entries_old;
      COMMIT`);
  }

  // Adds an entry, removes one, or both together (a correction). Either everything happens or nothing does.
  // Removing a correction brings back the entry it had replaced.
  change(add: Entry | null, removeId: number | null = null): void {
    const problem = add && checkEntry(add);
    if (problem) throw new Error(problem);
    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      if (removeId !== null) {
        // Removed entries stay in the file with a time, so nothing is ever lost.
        const r = this.db.prepare('UPDATE book SET removed_at = ? WHERE id = ? AND removed_at IS NULL').run(now, removeId);
        if (Number(r.changes) !== 1) throw new Error('that entry was already removed');
        if (!add) this.db.prepare('UPDATE book SET removed_at = NULL, replaced_by = NULL WHERE replaced_by = ?').run(removeId);
      }
      if (add) {
        const added = this.db
          .prepare('INSERT INTO book (party, party_key, kind, gave, got, note, date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(this.existingName(add.party) ?? add.party.trim(), partyKey(add.party), add.kind, add.gave, add.got, add.note, add.date, now);
        if (removeId !== null) this.db.prepare('UPDATE book SET replaced_by = ? WHERE id = ?').run(added.lastInsertRowid, removeId);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // The name already used for this account, or null if it is a new account.
  existingName(party: string): string | null {
    const row = this.db.prepare('SELECT party FROM book WHERE party_key = ? AND removed_at IS NULL ORDER BY id LIMIT 1').get(partyKey(party));
    return row ? String(row.party) : null;
  }

  // Positive: they owe us. Negative: we owe them.
  balance(party: string): number {
    const row = this.db.prepare('SELECT COALESCE(SUM(gave - got), 0) AS b FROM book WHERE party_key = ? AND removed_at IS NULL').get(partyKey(party));
    return Number(row!.b);
  }

  parties(): string[] {
    return this.db.prepare('SELECT MIN(party) AS party FROM book WHERE removed_at IS NULL GROUP BY party_key ORDER BY 1').all().map((r) => String(r.party));
  }

  // Everyone's balance, biggest first, and the totals at the top of the page.
  summary(): Summary {
    const people = this.db
      .prepare('SELECT party_key AS key, party AS name, SUM(gave - got) AS balance, MIN(id) FROM book WHERE removed_at IS NULL GROUP BY party_key ORDER BY balance DESC')
      .all();
    const accounts = people.map((p) => {
      const key = String(p.key), balance = Number(p.balance);
      return { key, name: String(p.name), balance, days: balance > 0 ? this.daysPending(key, balance) : 0 };
    });
    const add = (amounts: number[]) => amounts.reduce((sum, n) => sum + n, 0);
    const today = this.db.prepare('SELECT COALESCE(SUM(gave), 0) AS gave, COALESCE(SUM(got), 0) AS got FROM book WHERE removed_at IS NULL AND date = ?').get(dateBefore(0))!;
    return {
      today: dateBefore(0),
      owed: add(accounts.map((a) => Math.max(a.balance, 0))),
      advance: add(accounts.map((a) => Math.max(-a.balance, 0))),
      gaveToday: Number(today.gave),
      gotToday: Number(today.got),
      accounts,
    };
  }

  // Payments clear the oldest money first, so what is still unpaid is the newest.
  // Walk back from the newest entry until the balance is covered: that entry is the oldest unpaid one.
  private daysPending(key: string, balance: number): number {
    let left = balance, since = dateBefore(0);
    for (const e of this.db.prepare('SELECT gave, date FROM book WHERE party_key = ? AND removed_at IS NULL AND gave > 0 ORDER BY date DESC, id DESC').all(key)) {
      since = String(e.date);
      left -= Number(e.gave);
      if (left <= 0) break;
    }
    return Math.round((Date.parse(dateBefore(0)) - Date.parse(since)) / 86_400_000);
  }

  // Newest first. Give a name to see only that person.
  recent(limit = 10, party?: string): SavedEntry[] {
    const key = party === undefined ? null : partyKey(party);
    return this.db
      .prepare(`SELECT ${COLUMNS} FROM book WHERE removed_at IS NULL AND (? IS NULL OR party_key = ?) ORDER BY id DESC LIMIT ?`)
      .all(key, key, limit)
      .map((r) => ({ ...r })) as unknown as SavedEntry[];
  }

  // An entry saved in the last day with the same amount. For the same person, it may be the same money said twice.
  similar(e: Entry, anyone = false): SavedEntry | null {
    const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
    return this.recent(20, anyone ? undefined : e.party).find((s) => s.createdAt > dayAgo && ((e.got > 0 && s.got === e.got) || (e.gave > 0 && s.gave === e.gave))) ?? null;
  }
}
