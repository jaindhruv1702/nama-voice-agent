// Connects one phone/browser to one Gemini Live voice session.
import { GoogleGenAI, Modality, type LiveConnectConfig, type LiveServerMessage } from '@google/genai';
import { Gate } from './gate.ts';
import { dateBefore, type Ledger, type Summary } from './ledger.ts';
import { declarations, finish, runTool, slip, type Changes, type Slip } from './tools.ts';

// Each model has its own free limit, so GEMINI_MODEL lets us switch when one runs out.
export const MODEL = process.env.GEMINI_MODEL ?? 'gemini-live-1';

const instructions = () => `You are Munim, a polite voice helper who keeps the account book (nama) for a small Indian jewellery shop owner. Today is ${dateBefore(0)}.
Speak simple Hindi or Hinglish, matching the user. Keep every reply to one or two short sentences.

First listen to the whole story, then pick ONE tool:
- The customer bought something, or any amount is still baaki, udhaar or remaining: propose_bill. "Ramesh ne 5000 diye, 2000 uske baaki hain" is ONE bill: paid 5000, remaining 2000. Never split it into two entries and never record only half of it.
- Money simply given or received: propose_entry. "Ramesh ko paanch hazaar diye" is gave. "Ramesh ne do hazaar diye" is got. "ko" and "ne" change the meaning, so listen carefully.
- "Hata do", "galat likha", or no to something already saved: propose_undo, or the right propose tool with correction true if the user gives the correct details.
Use every fact the user said, including the day (kal, parso) and the item.
If the user pauses in the middle, or a sentence ends with "aur", wait for the rest.
"Ramesh ko 2000 dene baaki hai" can mean either side. If the story does not make it clear, ask: "Ramesh aapko dega, ya aap Ramesh ko denge?"
If anything is missing or you are not sure you heard it right, ask one short question. Never guess a name or an amount.
If the user mentions several people or entries together, call a propose tool for every one of them straight away. They wait in line, and you ask about them one at a time.

Then:
1. Call the propose tool straight away. Do not first ask "shall I record it?" in your own words. It does not save.
2. Speak the "say" text it returns, word for word, then stop and wait. Nothing is saved yet, so never say it is written, recorded or saved at this point.
3. If the user says yes, call confirm first and stay silent until it answers. If they correct something or add a fact, call the propose tool again with all the details. If they do not want it, call cancel and speak its "say" text.
4. Only when confirm returns saved: true, speak its "say" text word for word. That text may end with the question for the next entry; then wait for the answer and use next_draft_id. If confirm returns a reason, follow that reason.

If a propose tool returns existing_accounts and one of them sounds like the same person, ask which one the user means.
For balances, always use get_balance. Speak its "say" text word for word. "लेने हैं" (they owe us) and "जमा हैं" (they have paid extra) mean opposite things, so never change them. Never work out or remember a balance yourself.
If the user says band karo, bas or bye, call end_call.
If asked for something other than this account book, say you only do the hisaab. If people are clearly talking to each other and not to you, stay silent.`;

export type LiveSession = {
  sendRealtimeInput(input: { audio?: { data: string; mimeType: string }; text?: string }): void;
  sendToolResponse(r: { functionResponses: { id?: string; name?: string; response: Record<string, unknown> }[] }): void;
  close(): void;
};
export type LiveCallbacks = { onmessage(m: LiveServerMessage): void; onerror(e: { message?: string }): void; onclose(e: { reason?: string }): void };
export type Connect = (callbacks: LiveCallbacks) => Promise<LiveSession>;

export function geminiConnect(apiKey: string): Connect {
  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
  const config: LiveConnectConfig = {
    responseModalities: [Modality.AUDIO],
    systemInstruction: instructions(),
    tools: [{ functionDeclarations: declarations }],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    speechConfig: { languageCode: 'hi-IN' },
  };
  return (callbacks) => ai.live.connect({ model: MODEL, config, callbacks }) as Promise<LiveSession>;
}

// Events the browser understands. Voice is sent separately as raw audio.
export type ClientEvent =
  | { type: 'ready' | 'interrupted' | 'turnEnd' }
  | { type: 'said'; who: 'user' | 'agent'; text: string }
  | { type: 'draft'; draft: Slip | null }
  | { type: 'book'; summary: Summary; entries: ReturnType<Ledger['recent']> }
  | { type: 'error' | 'ended'; message: string };

export type Client = { event(e: ClientEvent): void; audio(pcm: Buffer): void; log(kind: string, data: unknown): void };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Agent {
  readonly gate = new Gate();
  private session: LiveSession | null = null;
  private closed = false;
  private idle: NodeJS.Timeout | undefined;
  private early: Buffer[] = []; // what the user said while we were still connecting
  private changes: Changes;
  private ledger: Ledger;
  private client: Client;
  private idleMs: number;

  constructor(ledger: Ledger, client: Client, idleMs = 90_000) {
    this.idleMs = idleMs;
    this.ledger = ledger;
    this.client = client;
    this.changes = {
      onDraft: () => {
        const d = this.gate.draft;
        client.event({ type: 'draft', draft: d && slip(d, this.gate.waiting.length) });
      },
      onSaved: () => this.sendBook(),
    };
  }

  sendBook(): void {
    this.client.event({ type: 'book', summary: this.ledger.summary(), entries: this.ledger.recent(1000) });
  }

  async start(connect: Connect, timeoutMs = 15000): Promise<void> {
    this.client.log('connecting', MODEL);
    let timer: NodeJS.Timeout | undefined;
    const tooLong = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('it did not answer. Check the internet and try again.')), timeoutMs);
    });
    try {
      const connecting = connect({
        onmessage: (m) => void this.onMessage(m).catch((e) => this.fail(String(e))),
        onerror: (e) => this.fail(e.message ?? 'voice service error'),
        onclose: (e) => { if (!this.closed) this.fail(e.reason || 'The voice service ended the call. Press start again.'); },
      });
      // The user may leave, or we may give up, while connecting. A late session must then be closed.
      connecting.then((late) => { if (this.closed) late.close(); }, () => {});
      const session = await Promise.race([connecting, tooLong]);
      if (this.closed) return;
      this.session = session;
      this.keepOpen();
      for (const pcm of this.early.splice(0)) this.hear(pcm);
      this.client.log('ready', MODEL);
      this.client.event({ type: 'ready' });
    } catch (e) {
      this.fail(`Could not connect to the voice service: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  hear(pcm: Buffer): void {
    if (!this.session) {
      if (!this.closed && this.early.length < 150) this.early.push(pcm); // 150 chunks = 15 seconds, the connection time limit
      return;
    }
    this.session.sendRealtimeInput({ audio: { data: pcm.toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
  }

  // Save and Cancel buttons: a tap is a clear answer, so it does not need the spoken check.
  button(save: boolean): void {
    const draft = this.gate.draft;
    if (!draft) return;
    this.keepOpen();
    const { say } = finish(save, this.ledger, this.gate, this.changes);
    this.client.log('button', { save, draft });
    this.session?.sendRealtimeInput({ text: `[The user pressed ${save ? 'Yes. It is now done' : 'No. Nothing was changed'}. Speak this word for word: ${say}]` });
  }

  // An open microphone sends everything said in the room to the voice service.
  // So the call ends by itself when no account work has happened for a while.
  private keepOpen(): void {
    clearTimeout(this.idle);
    if (!this.closed) this.idle = setTimeout(() => this.end('90 second se hisaab ki baat nahi hui, isliye mic band kar diya.'), this.idleMs).unref();
  }

  private end(message: string): void {
    if (this.closed) return;
    this.client.log('ended', message);
    this.client.event({ type: 'ended', message: this.gate.draft ? `${message} Aakhri entry save nahi hui.` : message });
    this.stop();
  }

  stop(): void {
    this.closed = true;
    clearTimeout(this.idle);
    this.session?.close();
    this.session = null;
  }

  // Every failure goes to both places: the call log (for us) and the page (for the user).
  fail(reason: string): void {
    if (this.closed) return;
    const message = reason.replace(/key=[^&\s]+/g, 'key=***'); // never show or log the API key
    this.client.log('error', message);
    this.client.event({ type: 'error', message });
    this.stop();
  }

  private async onMessage(m: LiveServerMessage): Promise<void> {
    const c = m.serverContent;
    if (c?.inputTranscription?.text) {
      this.gate.userSaid(c.inputTranscription.text);
      this.client.event({ type: 'said', who: 'user', text: c.inputTranscription.text });
      this.client.log('user', c.inputTranscription.text);
    }
    for (const part of c?.modelTurn?.parts ?? []) {
      if (!part.inlineData?.data) continue;
      this.gate.agentSpoke();
      this.client.audio(Buffer.from(part.inlineData.data, 'base64'));
    }
    if (c?.outputTranscription?.text) {
      this.client.event({ type: 'said', who: 'agent', text: c.outputTranscription.text });
      this.client.log('agent', c.outputTranscription.text);
    }
    if (c?.interrupted) this.client.event({ type: 'interrupted' });
    if (c?.turnComplete) this.client.event({ type: 'turnEnd' });

    const calls = m.toolCall?.functionCalls ?? [];
    if (!calls.length) return;
    this.keepOpen();
    const functionResponses = [];
    for (const call of calls) {
      if (call.name === 'end_call') return this.end('Mic band hai. Phir se baat karne ke liye button dabaiye.');
      // The written version of the user's "haan" can arrive just after the tool call, so wait for it.
      if (call.name === 'confirm') {
        for (let waited = 0; waited < 2000 && !this.gate.hasHeard(); waited += 100) await sleep(100);
        await sleep(300);
      }
      let response: Record<string, unknown>;
      try {
        response = runTool(call.name ?? '', call.args ?? {}, this.ledger, this.gate, this.changes);
      } catch (e) {
        response = { error: e instanceof Error ? e.message : String(e) };
      }
      this.client.log('tool', { name: call.name, args: call.args, response });
      functionResponses.push({ id: call.id, name: call.name, response });
    }
    this.session?.sendToolResponse({ functionResponses });
  }
}
