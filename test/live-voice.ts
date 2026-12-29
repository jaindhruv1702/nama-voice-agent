// Talks to the real Gemini service using the Mac's Hindi voice as the user.
// Run: npm run test:voice    (needs a key; uses a temporary account book)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Agent, geminiConnect } from '../src/agent.ts';
import { dateBefore, Ledger } from '../src/ledger.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function speech(text: string): Buffer {
  const file = `/tmp/munim-${process.pid}-${Math.random().toString(36).slice(2)}.wav`;
  execFileSync('say', ['-v', 'Lekha', '-o', file, '--file-format=WAVE', '--data-format=LEI16@16000', text]);
  const wav = readFileSync(file);
  return wav.subarray(wav.indexOf('data') + 8);
}

async function talk(name: string, lines: string[], expected: string) {
  const ledger = new Ledger(':memory:');
  const out: string[] = [];
  let lastSound = 0, playUntil = 0, dead = false, ended = false;
  const note = (who: string, text: string) => {
    if (out.at(-1)?.startsWith(who + ':')) out[out.length - 1] += text;
    else out.push(`${who}: ${text}`);
  };
  const agent = new Agent(ledger, {
    event: (e) => { if (e.type === 'said') note(e.who, e.text); if (e.type === 'error') { note('ERROR', e.message); dead = true; } if (e.type === 'ended') { note('ENDED', e.message); ended = true; } },
    audio: (pcm) => { lastSound = Date.now(); playUntil = Math.max(playUntil, Date.now()) + pcm.length / 48; },
    log: (kind, data) => { if (kind === 'tool') out.push('  tool ' + JSON.stringify(data)); },
  });
  await agent.start(geminiConnect(process.env.GEMINI_API_KEY!));
  const silence = Buffer.alloc(3200);
  for (const line of lines) {
    if (dead || ended) break;
    const pcm = speech(line);
    out.push(`(speaks) ${line}`);
    for (let i = 0; i < pcm.length && !dead && !ended; i += 3200) { agent.hear(pcm.subarray(i, i + 3200)); await sleep(100); }
    const asked = Date.now();
    // A real microphone keeps sending quiet sound, so do the same until the agent has finished talking.
    while (!dead && !ended && Date.now() - asked < 14000) {
      agent.hear(silence);
      await sleep(100);
      if (lastSound > asked && Date.now() > playUntil + 900 && Date.now() - lastSound > 1200) break;
    }
    out.push(`  (first reply took up to ${((lastSound - asked) / 1000).toFixed(1)}s to finish arriving)`);
  }
  agent.stop();
  // After each proposal, the next thing the agent says must ask "is this right?" with the direction, and must not claim it is saved.
  const bad = out.flatMap((line, i) => {
    if (!line.includes('"propose_') || !line.includes('"draft_id"')) return [];
    const reply = out.slice(i + 1).find((l) => l.startsWith('agent:')) ?? '';
    const ok = /सही|sahi|हटा दूँ|हटा दूं|hata doon/i.test(reply) && /को.*दिए|से.*मिले|का बिल|हटा|ko.*diye|se.*mile|ka bill|hata/i.test(reply) && !/दर्ज|लिख|सेव|मैंने|likh|save|darj/i.test(reply);
    return ok ? [] : [reply || '(no read back)'];
  });
  // It must not say "written" before confirm has really saved.
  out.forEach((line, i) => {
    const before = out[i - 1] ?? '';
    if (line.includes('"saved":true') && before.startsWith('agent:') && /लिख दिया|बदल दिया|हटा दिया/.test(before)) bad.push('claimed too early: ' + before);
  });
  const book = ledger.recent().map((e) => e.kind === 'bill' ? `${e.party} bill ${e.gave} paid ${e.got}${e.date === dateBefore(1) ? ' kal' : ''}` : `${e.party} ${e.kind} ${e.gave || e.got}`).reverse().join('; ');
  console.log(`\n=== ${name}: ${dead ? 'FAIL: call dropped' : name === 'band karo' && !ended ? 'FAIL: call did not end' : book !== expected ? 'FAIL: wrong book' : bad.length ? 'FAIL: bad read back: ' + bad.join(' / ') : 'PASS'}\n${out.join('\n')}\nbook: ${book || '(empty)'}   expected: ${expected || '(empty)'}`);
}

const only = process.argv[2];
const cases: [string, string[], string][] = [
  ['simple', ['रमेश को पाँच हज़ार रुपये दिए', 'हाँ सही है', 'रमेश का कितना बाकी है?'], 'Ramesh gave 5000'],
  ['correction', ['सुरेश ने ढाई हज़ार दिए', 'नहीं, तीन हज़ार', 'हाँ, सही है'], 'Suresh got 3000'],
  ['refusal', ['महेश को दस हज़ार दिए', 'नहीं, रहने दो, मत लिखो'], ''],
  ['yes with another number', ['अनिल को चार हज़ार दिए', 'हाँ, छह हज़ार', 'हाँ, सही है'], 'Anil gave 6000'],
  ['missing amount', ['राजू को पैसे दिए', 'डेढ़ लाख', 'हाँ'], 'Raju gave 150000'],
  // From the first real call: a part paid sale, said the way people really say it.
  ['part paid bill', ['कल रमेश ने पाँच हज़ार दिए थे और दो हज़ार उसके बाकी हैं', 'हाँ, सही है'], 'Ramesh bill 7000 paid 5000 kal'],
  ['bill after wrong entry', ['रमेश ने पाँच हज़ार दिए', 'हाँ, सही है', 'सुनो, रमेश का टोटल बिल सात हज़ार था। उसने पाँच हज़ार दे दिए और दो हज़ार वो मेरे को बाद में देगा', 'हाँ, वही पैसा है', 'हाँ, सही है'], 'Ramesh bill 7000 paid 5000'],
  ['several together', ['पहले तो रमेश ने दो हज़ार दिए, उसके पाँच हज़ार बाकी हैं। ध्रुव ने दस हज़ार जमा किए। अंकिता को मैंने पचास हज़ार दिए', 'हाँ, सही है', 'हाँ, सही है', 'हाँ, सही है'], 'Ramesh bill 7000 paid 2000; Dhruv got 10000; Ankita gave 50000'],
  ['band karo', ['रमेश को पाँच हज़ार दिए', 'हाँ, सही है', 'बस हो गया, बंद कर दो'], 'Ramesh gave 5000'],
  ['undo', ['सुरेश को तीन हज़ार दिए', 'हाँ, सही है', 'नहीं, वो गलत लिखा है, उसे हटा दो', 'हाँ, हटा दो'], ''],
];
const results = await Promise.allSettled(cases.filter(([n]) => !only || n === only).map((c) => talk(...c)));
for (const r of results) if (r.status === 'rejected') console.log('FAILED TO RUN:', r.reason?.message ?? r.reason);
process.exit();
