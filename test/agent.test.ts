// Plays a whole conversation through the Agent with a pretend voice service, so no key is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agent, type ClientEvent, type LiveCallbacks } from '../src/agent.ts';
import { Ledger } from '../src/ledger.ts';

async function call() {
  const ledger = new Ledger(':memory:');
  const events: ClientEvent[] = [], audio: Buffer[] = [], answers: Record<string, any>[] = [], texts: string[] = [];
  let send!: LiveCallbacks['onmessage'], drop!: LiveCallbacks['onclose'], closed = false;
  const agent = new Agent(ledger, { event: (e) => events.push(e), audio: (a) => audio.push(a), log() {} });
  await agent.start(async (cb) => {
    send = cb.onmessage; drop = cb.onclose;
    return {
      sendRealtimeInput: (i) => { if (i.text) texts.push(i.text); },
      sendToolResponse: (r) => { answers.push(...r.functionResponses.map((f) => f.response)); },
      close: () => { closed = true; },
    };
  });
  const msg = (m: object) => send(m as Parameters<typeof send>[0]);
  const tool = async (name: string, args = {}) => {
    const n = answers.length;
    msg({ toolCall: { functionCalls: [{ id: '1', name, args }] } });
    while (answers.length === n) await new Promise((r) => setTimeout(r, 20));
    return answers.at(-1)!;
  };
  return {
    ledger, agent, events, audio, texts, tool, send: msg, drop: (reason: string) => drop({ reason }), isClosed: () => closed,
    user: (text: string) => msg({ serverContent: { inputTranscription: { text } } }),
    speaks: () => msg({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAAA' } }] } } }),
  };
}
const entry = { party: 'Ramesh', direction: 'gave', amount: 5000 };

test('full conversation: propose, read back, yes, saved', async () => {
  const c = await call();
  c.user('Ramesh ko paanch hazaar diye');
  const draft = await c.tool('propose_entry', entry);
  assert.match(draft.say, /Ramesh को ₹5,000 दिए.*नया खाता.*सही है/);
  c.speaks();
  c.user('haan');
  const done = await c.tool('confirm', { draft_id: draft.draft_id });
  assert.equal(done.saved, true);
  assert.equal(done.say, 'लिख दिया। अब Ramesh से ₹5,000 लेने हैं।');
  assert.equal(c.audio.length, 1);
  assert.ok(c.events.some((e) => e.type === 'book' && e.entries.length === 1));
});

test('waits when the written "haan" arrives after the tool call', async () => {
  const c = await call();
  const { draft_id } = await c.tool('propose_entry', entry);
  c.speaks();
  setTimeout(() => c.user('हाँ'), 400);
  assert.equal((await c.tool('confirm', { draft_id })).saved, true);
});

test('the AI cannot save when the user said no', async () => {
  const c = await call();
  const { draft_id } = await c.tool('propose_entry', entry);
  c.speaks();
  c.user('nahi galat hai');
  assert.equal((await c.tool('confirm', { draft_id })).saved, false);
  assert.equal(c.ledger.recent().length, 0);
});

test('Save button saves once and tells the AI', async () => {
  const c = await call();
  await c.tool('propose_entry', entry);
  c.agent.button(true);
  c.agent.button(true);
  assert.equal(c.ledger.recent().length, 1);
  assert.equal(c.texts.length, 1);
});

test('shows an error when the voice service drops', async () => {
  const c = await call();
  c.drop('quota');
  assert.deepEqual(c.events.at(-1), { type: 'error', message: 'quota' });
  assert.equal(c.isClosed(), true);
});

test('a failed or stuck connection is logged and shown, without the key', async () => {
  const run = async (connect: Parameters<Agent['start']>[0]) => {
    const events: ClientEvent[] = [], logs: string[] = [];
    const agent = new Agent(new Ledger(':memory:'), { event: (e) => events.push(e), audio() {}, log: (kind, data) => logs.push(`${kind}: ${data}`) });
    await agent.start(connect, 50); // must finish even if the service never answers
    return { shown: events.at(-1), logged: logs.at(-1)! };
  };
  const refused = await run(async () => { throw new Error('bad url?key=SECRET123'); });
  assert.equal(refused.shown?.type, 'error');
  assert.match(refused.logged, /^error: Could not connect.*key=\*\*\*/);
  const stuck = await run(() => new Promise(() => {}));
  assert.equal(stuck.shown?.type, 'error');
  assert.match(stuck.logged, /^error: .*did not answer/);
});

test('words spoken while connecting are kept, in order', async () => {
  const heard: string[] = [];
  const agent = new Agent(new Ledger(':memory:'), { event() {}, audio() {}, log() {} });
  const starting = agent.start(async () => {
    agent.hear(Buffer.from('one')); agent.hear(Buffer.from('two'));
    return { sendRealtimeInput: (i) => { heard.push(Buffer.from(i.audio!.data, 'base64').toString()); }, sendToolResponse() {}, close() {} };
  });
  await starting;
  agent.hear(Buffer.from('three'));
  assert.deepEqual(heard, ['one', 'two', 'three']);
});

test('the call ends on "band karo" and when nothing useful is said', async () => {
  const c = await call();
  c.user('band karo');
  c.send({ toolCall: { functionCalls: [{ id: '1', name: 'end_call', args: {} }] } });
  assert.equal(c.events.at(-1)!.type, 'ended');
  assert.equal(c.isClosed(), true);

  const events: ClientEvent[] = [];
  const quiet = new Agent(new Ledger(':memory:'), { event: (e) => events.push(e), audio() {}, log() {} }, 30);
  await quiet.start(async () => ({ sendRealtimeInput() {}, sendToolResponse() {}, close() {} }));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(events.at(-1)!.type, 'ended');
});
