// Serves the page and joins each browser to its own Agent.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { Agent, geminiConnect } from './agent.ts';
import { Ledger } from './ledger.ts';

const PORT = Number(process.env.PORT ?? 4321);
const root = new URL('..', import.meta.url);
const dataDir = new URL(process.env.DATA_DIR ? `${process.env.DATA_DIR}/` : 'data/', root);
mkdirSync(new URL('logs/', dataDir), { recursive: true });
const ledger = new Ledger(new URL('nama.db', dataDir).pathname);

const files: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css'],
  '/paper.jpg': ['paper.jpg', 'image/jpeg'],
  '/app.js': ['app.js', 'text/javascript'],
  '/bangles.js': ['bangles.js', 'text/javascript'],
  '/mic.js': ['mic.js', 'text/javascript'],
};

const http = createServer((req, res) => {
  const file = files[(req.url ?? '/').split('?')[0]!];
  if (!file) return void res.writeHead(404).end('Not found');
  res.writeHead(200, { 'content-type': file[1], 'cache-control': 'no-store' }).end(readFileSync(new URL(`public/${file[0]}`, root)));
});

// Only our own page may connect, so another website cannot open the account book.
const wss = new WebSocketServer({
  server: http,
  maxPayload: 64 * 1024,
  verifyClient: ({ origin, req }: { origin?: string; req: { headers: { host?: string } } }) => {
    try { return new URL(origin ?? '').host === req.headers.host; } catch { return false; }
  },
});

wss.on('connection', (ws) => {
  // One log per call. Reading these is how we find where the agent goes wrong.
  const logFile = new URL(`logs/${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`, dataDir);
  const log = (kind: string, data: unknown) => appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), kind, data }) + '\n');
  const agent = new Agent(ledger, {
    event: (e) => ws.send(JSON.stringify(e)),
    audio: (pcm) => ws.send(pcm),
    log,
  });
  let started = false;
  agent.sendBook();

  ws.on('message', (data, isBinary) => {
    if (isBinary) return agent.hear(data as Buffer);
    const type = String(data);
    // The page reports its own steps (microphone allowed, blocked, silent), so the log shows where a call stopped.
    if (type.startsWith('note:')) return log('page', type.slice(5, 305));
    if (type === 'save' || type === 'cancel') return agent.button(type === 'save');
    if (type !== 'start' || started) return;
    const key = process.env.GEMINI_API_KEY;
    if (!key) return agent.fail('No API key yet. Put GEMINI_API_KEY in the .env file and restart.');
    started = true;
    void agent.start(geminiConnect(key));
  });
  ws.on('close', () => agent.stop());
  ws.on('error', () => agent.stop());
});

const listenFailed = (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Close the other program, or run: PORT=4322 npm start` : e.message);
  process.exit(1);
};
http.on('error', listenFailed);
wss.on('error', listenFailed);
http.listen(PORT, '127.0.0.1', () => console.log(`Munim is ready: http://localhost:${PORT}`));
