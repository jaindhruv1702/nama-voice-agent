import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateBefore, Ledger } from '../src/ledger.ts';
import { Gate, readReply } from '../src/gate.ts';
import { billAmounts, runTool, type Changes, slip } from '../src/tools.ts';

const quiet: Changes = { onDraft() {}, onSaved() {} };
const setup = () => ({ ledger: new Ledger(':memory:'), gate: new Gate() });
const propose = (s: ReturnType<typeof setup>, amount = 5000, party = 'Ramesh') =>
  runTool('propose_entry', { party, direction: 'gave', amount }, s.ledger, s.gate, quiet);

test('understands yes, no and unclear replies', () => {
  const cases: [string, string][] = [
    ['Haan', 'yes'], ['haan ji, sahi hai', 'yes'], ['हाँ सही है', 'yes'], ['ठीक है।', 'yes'], ['Yes, save karo', 'yes'],
    ['दर्ज कर दो', 'yes'], ['दर्ज मत करो', 'no'], ['haan hata do', 'no'], ['रहने दो', 'no'],
    ['nahi', 'no'], ['theek nahi hai', 'no'], ['नहीं, गलत है', 'no'], ['haan lekin naam galat hai', 'no'], ['theek karo', 'no'], ['इसको ठीक करो', 'no'],
    ['haan chhe hazaar', 'unclear'], ['हां छह हज़ार', 'unclear'], ['haan 6000', 'unclear'], ['', 'unclear'], ['kya bola', 'unclear'],
  ];
  for (const [said, want] of cases) assert.equal(readReply(said), want, `"${said}"`);
});

test('saves only after read back and a yes', () => {
  const s = setup();
  const { draft_id } = propose(s);
  const confirm = () => runTool('confirm', { draft_id }, s.ledger, s.gate, quiet);
  assert.equal(confirm().saved, false, 'before read back');
  s.gate.userSaid('haan'); // said before the read back, must not count
  s.gate.agentSpoke();
  assert.equal(confirm().saved, false, 'no reply yet');
  s.gate.userSaid('haa'); s.gate.userSaid('n sahi hai'); // transcripts arrive in pieces
  assert.equal(confirm().saved, true);
  assert.equal(confirm().saved, false, 'cannot save twice');
  assert.equal(s.ledger.recent().length, 1);
});

test('a corrected amount replaces the old draft', () => {
  const s = setup();
  const first = propose(s, 5000);
  s.gate.agentSpoke(); s.gate.userSaid('nahi, chhe hazaar');
  assert.equal(runTool('confirm', { draft_id: first.draft_id }, s.ledger, s.gate, quiet).saved, false);
  const second = propose(s, 6000);
  s.gate.agentSpoke(); s.gate.userSaid('haan');
  assert.equal(runTool('confirm', { draft_id: first.draft_id }, s.ledger, s.gate, quiet).saved, false, 'old draft');
  assert.equal(runTool('confirm', { draft_id: second.draft_id }, s.ledger, s.gate, quiet).saved, true);
  assert.equal(s.ledger.balance('Ramesh'), 6000);
});

test('balance adds up and name variants share one account', () => {
  const { ledger } = setup();
  ledger.change({ party: 'Ramesh', kind: 'gave', gave: 5000, got: 0, note: '', date: '2026-01-01' });
  ledger.change({ party: 'ramesh bhai', kind: 'got', gave: 0, got: 3000, note: '', date: '2026-01-02' });
  assert.equal(ledger.balance('Ramesh ji'), 2000);
  assert.deepEqual(ledger.parties(), ['Ramesh']);
});

test('rejects impossible amounts', () => {
  const s = setup();
  for (const amount of [0, -5, 10.5, NaN, 5_00_00_000]) assert.ok(propose(s, amount).error, String(amount));
  assert.equal(s.gate.draft, null);
});

const yes = (s: ReturnType<typeof setup>, draft_id: unknown, said = 'haan') => {
  s.gate.agentSpoke(); s.gate.userSaid(said);
  return runTool('confirm', { draft_id }, s.ledger, s.gate, quiet);
};
const bill = (s: ReturnType<typeof setup>, args: object) => runTool('propose_bill', { party: 'Ramesh', ...args }, s.ledger, s.gate, quiet);

test('a bill needs any two amounts and code finds the third', () => {
  const want = { gave: 7000, got: 5000 };
  assert.deepEqual(billAmounts({ paid: 5000, remaining: 2000 }), want);
  assert.deepEqual(billAmounts({ total: 7000, remaining: 2000 }), want);
  assert.deepEqual(billAmounts({ total: 7000, paid: 5000 }), want);
  assert.deepEqual(billAmounts({ total: 0, paid: 5000, remaining: 2000 }), want);
  assert.ok('error' in billAmounts({ total: 8000, paid: 5000, remaining: 2000 }), 'does not add up');
  assert.ok('error' in billAmounts({ remaining: 2000 }), 'only one amount');
  assert.ok(bill(setup(), { total: 5000, paid: 7000 }).error, 'paid more than the bill');
});

test('part paid bill from yesterday: read back, date and balance', () => {
  const s = setup();
  const d = bill(s, { paid: 5000, remaining: 2000, days_ago: 1 });
  assert.match(String(d.say), /^कल Ramesh का बिल ₹7,000, ₹5,000 मिले, ₹2,000 बाकी।/);
  assert.equal(yes(s, d.draft_id).say, 'लिख दिया। अब Ramesh से ₹2,000 लेने हैं।');
  assert.equal(s.ledger.recent()[0]!.date, dateBefore(1));
});

test('the same money said twice is questioned, then replaced', () => {
  const s = setup();
  const first = runTool('propose_entry', { party: 'Ramesh', direction: 'got', amount: 5000 }, s.ledger, s.gate, quiet);
  yes(s, first.draft_id);
  const asked = bill(s, { paid: 5000, remaining: 2000 });
  assert.equal(asked.prepared, false);
  assert.equal(s.gate.draft, null);
  const d = bill(s, { paid: 5000, remaining: 2000, correction: true });
  assert.equal(yes(s, d.draft_id).saved, true);
  assert.equal(s.ledger.recent().length, 1);
  assert.equal(s.ledger.balance('Ramesh'), 2000);
});

test('undo needs a yes and "hata do" counts as one', () => {
  const s = setup();
  yes(s, propose(s).draft_id);
  const undo = () => runTool('propose_undo', {}, s.ledger, s.gate, quiet).draft_id;
  assert.equal(yes(s, undo(), 'nahi').saved, false);
  assert.equal(s.ledger.recent().length, 1);
  assert.equal(yes(s, undo(), 'हाँ हटा दो').saved, true);
  assert.equal(s.ledger.recent().length, 0);
  assert.ok(runTool('propose_undo', {}, s.ledger, s.gate, quiet).error);
});

test('after money is received it says who paid, then the balance', () => {
  const s = setup();
  const got = (amount: number) => yes(s, runTool('propose_entry', { party: 'Ramesh', direction: 'got', amount }, s.ledger, s.gate, quiet).draft_id).say;
  assert.equal(got(20000), 'लिख दिया। Ramesh ने ₹20,000 दे दिए। अब Ramesh के ₹20,000 जमा हैं।');
  yes(s, bill(s, { total: 50000, paid: 0 }).draft_id);
  assert.equal(got(10000), 'लिख दिया। Ramesh ने ₹10,000 दे दिए। अब Ramesh से ₹20,000 लेने हैं।');
});

test('correcting an unsaved draft never removes another saved entry', () => {
  const s = setup();
  yes(s, propose(s, 9000, 'Ankita').draft_id);
  propose(s, 2500, 'Suresh');
  runTool('propose_entry', { party: 'Suresh', direction: 'gave', amount: 3000, correction: true }, s.ledger, s.gate, quiet);
  assert.equal(s.gate.draft!.removes, null);
  yes(s, s.gate.draft!.id);
  assert.equal(s.ledger.balance('Ankita'), 9000);
  assert.equal(s.ledger.balance('Suresh'), 3000);
});

test('several entries told together are all kept and asked one by one', () => {
  const s = setup();
  const entry = (party: string, direction: string, amount: number) => runTool('propose_entry', { party, direction, amount }, s.ledger, s.gate, quiet);
  const first = bill(s, { paid: 2000, remaining: 5000 });
  assert.equal(entry('Dhruv', 'got', 10000).in_line, true);
  assert.equal(entry('Ankita', 'gave', 50000).in_line, true);
  const second = yes(s, first.draft_id);
  assert.match(String(second.say), /लेने हैं। अगली एंट्री: Dhruv से ₹10,000 मिले।.*सही है\?/);
  assert.equal(runTool('confirm', { draft_id: second.next_draft_id }, s.ledger, s.gate, quiet).saved, false, 'the first yes must not count for the second');
  entry('Ankita', 'gave', 5000); // corrected while still waiting
  const third = yes(s, second.next_draft_id);
  assert.match(String(third.say), /Ankita को ₹5,000 दिए/);
  yes(s, third.next_draft_id);
  assert.deepEqual(s.ledger.recent().map((e) => [e.party, e.gave, e.got]), [['Ankita', 5000, 0], ['Dhruv', 0, 10000], ['Ramesh', 7000, 2000]]);
});

test('a wrong name is corrected, and undo brings back what was replaced', () => {
  const s = setup();
  yes(s, propose(s, 5000, 'Ramesh').draft_id);
  const fix = runTool('propose_entry', { party: 'Suresh', direction: 'gave', amount: 5000, correction: true }, s.ledger, s.gate, quiet);
  yes(s, fix.draft_id);
  assert.deepEqual(s.ledger.parties(), ['Suresh']);
  yes(s, runTool('propose_undo', {}, s.ledger, s.gate, quiet).draft_id);
  assert.deepEqual(s.ledger.parties(), ['Ramesh']);
});

test('a correction with no matching entry never removes a stranger', () => {
  const s = setup();
  yes(s, propose(s, 9000, 'Ramesh').draft_id);
  runTool('propose_entry', { party: 'Ankita', direction: 'gave', amount: 5000, correction: true }, s.ledger, s.gate, quiet);
  assert.equal(s.gate.draft!.removes, null);
});

test('"do not remove it, change it" replaces the entry instead', () => {
  const s = setup();
  yes(s, propose(s, 5000).draft_id);
  runTool('propose_undo', {}, s.ledger, s.gate, quiet);
  const fix = runTool('propose_entry', { party: 'Ramesh', direction: 'gave', amount: 3000, correction: true }, s.ledger, s.gate, quiet);
  yes(s, fix.draft_id);
  assert.equal(s.ledger.balance('Ramesh'), 3000);
});

test('the summary adds up who owes, who is ahead, and today', () => {
  const ledger = new Ledger(':memory:');
  const add = (party: string, kind: 'gave' | 'got' | 'bill', gave: number, got: number, daysAgo: number) =>
    ledger.change({ party, kind, gave, got, note: '', date: dateBefore(daysAgo) });
  add('Ramesh', 'bill', 7000, 5000, 20); // 2000 left
  add('Ramesh bhai', 'got', 0, 2000, 10); // clears the 20 day old bill
  add('Ramesh', 'gave', 3000, 0, 4); // so only this one is pending
  add('Suresh', 'got', 0, 1500, 0);
  const s = ledger.summary();
  assert.deepEqual([s.owed, s.advance, s.gaveToday, s.gotToday], [3000, 1500, 0, 1500]);
  assert.deepEqual(s.accounts.map((a) => [a.name, a.balance, a.days]), [['Ramesh', 3000, 4], ['Suresh', -1500, 0]]);
});

test('a part payment does not make old money look new', () => {
  const ledger = new Ledger(':memory:');
  ledger.change({ party: 'Meena', kind: 'gave', gave: 5000, got: 0, note: '', date: dateBefore(30) });
  ledger.change({ party: 'Meena', kind: 'got', gave: 0, got: 1000, note: '', date: dateBefore(1) });
  assert.equal(ledger.summary().accounts[0]!.days, 30);
});

test('the slip shows what is baaki, and which old entry goes away', () => {
  const entry = { party: 'Ramesh', kind: 'bill' as const, gave: 7000, got: 5000, note: 'chain', date: dateBefore(1) };
  const old = { ...entry, kind: 'got' as const, gave: 0, note: '', date: dateBefore(0), id: 1, key: 'ramesh', createdAt: '' };
  const s = slip({ id: 1, entry, removes: old }, 2);
  assert.deepEqual(s.rows, [['Bill', '₹7,000'], ['Mile', '₹5,000'], ['Baaki', '₹2,000']]);
  assert.deepEqual([s.detail, s.old, s.yes, s.waiting], ['Kal · chain', 'Ramesh se ₹5,000 mile', 'Haan, badlo', 2]);
  assert.equal(slip({ id: 2, entry: null, removes: old }).yes, 'Haan, hatao');
});
