import { drawBangles, loudness } from '/bangles.js';

const $ = (id) => document.getElementById(id);
const rupees = (n) => '₹' + n.toLocaleString('en-IN');

let ws, ctx, stream, playAt = 0, playing = new Set(), bubble = null;
let yourMeter, munimMeter; // measure how loud each voice is, for the bangles
let book = null, openKey = null; // openKey = the person whose page is open

function status(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', isError);
}

// idle, connecting or live. style.css uses this to change the layout.
function setState(state) {
  document.body.dataset.state = state;
  $('callText').textContent = state === 'idle' ? 'Baat karo' : 'Band karo';
}

function connect() {
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  ws = socket;
  socket.binaryType = 'arraybuffer';
  socket.onmessage = ({ data }) => (typeof data === 'string' ? onEvent(JSON.parse(data)) : play(data));
  // An old connection may close late. It must not end the new call.
  socket.onclose = () => { if (socket === ws && ctx) { hangUp(); status('Connection toot gaya. Dobara button dabaiye.', true); } };
  return new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = () => fail(new Error('Server se connection nahi hua. Kya npm start chal raha hai?')); });
}

// Tells the server which step the page reached, so a failed call leaves a trace in data/logs.
function note(text) {
  if (ws.readyState === WebSocket.OPEN) ws.send(`note:${text}`);
}

const MIC_ERRORS = {
  NotAllowedError: 'Microphone band hai. Address bar ke left wale icon se Microphone "Allow" kijiye, phir dobara dabaiye.',
  NotFoundError: 'Koi microphone nahi mila.',
  NotReadableError: 'Microphone nahi khul raha. Koi doosra app use kar raha hai, ya Mac ki Settings mein Chrome ko permission nahi hai.',
};

// Warns if the microphone is on but sends only silence for 5 seconds. Clears the warning when sound arrives.
function watchSilence() {
  let quiet = 0, heard = false;
  return (data) => {
    if (heard) return;
    if (new Int16Array(data).some((s) => Math.abs(s) > 50)) {
      heard = true;
      note('microphone is sending sound');
      if (quiet >= 50) status('Boliye, main sun raha hoon');
    } else if (++quiet === 50) {
      note('microphone is on but sent only silence for 5 seconds');
      status('Awaaz nahi aa rahi. Thoda zor se boliye, ya Mac ki Sound settings mein microphone check kijiye.', true);
    }
  };
}

function onEvent(e) {
  if (e.type === 'ready') { setState('live'); status('Boliye, main sun raha hoon'); }
  if (e.type === 'said') say(e.who, e.text);
  if (e.type === 'turnEnd') bubble = null;
  if (e.type === 'interrupted') stopPlaying();
  if (e.type === 'draft') showDraft(e.draft);
  if (e.type === 'book') { const last = book?.entries[0]?.id; book = e; showBook(last); };
  if (e.type === 'ended') { hangUp(); status(e.message); }
  if (e.type === 'error') { hangUp(); status(/quota/i.test(e.message) ? 'Gemini ki free limit abhi poori ho gayi. Ek-do minute baad dobara dabaiye.' : e.message, true); }
}

function say(who, text) {
  if (!bubble || bubble.dataset.who !== who) {
    bubble = document.createElement('p');
    bubble.dataset.who = who;
    $('talk').append(bubble);
  }
  bubble.textContent += text;
  $('talk').scrollTop = $('talk').scrollHeight;
}

// Makes one page element. Text is always set as text, so a name can never run as code.
function make(tag, text = '', ...children) {
  const el = document.createElement(tag);
  el.textContent = text;
  el.append(...children);
  return el;
}

function showDraft(d) {
  $('draft').hidden = !d;
  if (!d) return;
  $('draftTitle').textContent = d.title;
  $('draftName').textContent = d.name;
  $('draftRows').replaceChildren(...d.rows.map(([label, amount]) => make('div', '', make('dt', label), make('dd', amount))));
  $('draftDetail').textContent = d.detail;
  $('draftOld').textContent = d.old;
  $('save').textContent = d.yes;
  $('draftWaiting').textContent = d.waiting ? `Iske baad ${d.waiting} aur` : '';
  $('talk').scrollTop = $('talk').scrollHeight;
}

const since = (days) => (days === 0 ? 'aaj se' : days === 1 ? 'kal se' : `${days} din se`);

function day(date) {
  if (date === book.summary.today) return 'Aaj';
  return new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', timeZone: 'UTC' });
}

// One row: a title with a small line under it, and money with a small line under it.
function row(tag, title, small, amount, amountSmall, isNew) {
  const el = make(tag, '', make('span', '', make('strong', title), make('small', small)), make('span', '', make('b', amount), make('small', amountSmall)));
  el.className = isNew ? 'row new' : 'row';
  return el;
}

function personRow(a, isNew) {
  const button = row('button', a.name, a.balance > 0 ? since(a.days) : '', a.balance ? rupees(Math.abs(a.balance)) : 'Barabar', a.balance > 0 ? 'lene hain' : a.balance < 0 ? 'jama' : '', isNew);
  const letter = make('span', [...a.name][0].toUpperCase());
  letter.className = 'letter';
  letter.ariaHidden = 'true';
  button.prepend(letter);
  button.onclick = () => openPerson(a.key);
  return make('li', '', button);
}

// Entries under a heading for each day, newest day first. On one person's page the name is not repeated.
function entryList(entries, lastId, withName) {
  const sorted = [...entries].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  let lastDate = '';
  return sorted.flatMap((e) => {
    const what = { gave: 'Diye', got: 'Mile', bill: 'Bill' }[e.kind];
    const paid = e.kind !== 'bill' ? '' : e.got === e.gave ? 'poora mila' : e.got ? `${rupees(e.got)} mile` : 'kuch nahi mila';
    const el = withName
      ? row('div', e.party, e.note, rupees(e.gave || e.got), [what, paid].filter(Boolean).join(', '), e.id > lastId)
      : row('div', what, e.note, rupees(e.gave || e.got), paid, e.id > lastId);
    if (e.date === lastDate) return [el];
    lastDate = e.date;
    const heading = make('h3', day(e.date));
    heading.className = 'date';
    return [heading, el];
  });
}

// Entries added after lastId are highlighted for a moment.
function showBook(lastId = Infinity) {
  const { summary, entries } = book;
  const { gaveToday, gotToday } = summary;
  const changed = new Set(entries.filter((e) => e.id > lastId).map((e) => e.key));
  $('book').hidden = false;
  $('owed').textContent = rupees(summary.owed);
  $('today').textContent = gaveToday || gotToday ? `Aaj ${rupees(gaveToday)} diye, ${rupees(gotToday)} mile` : 'Aaj koi entry nahi';
  $('empty').hidden = entries.length > 0;
  $('lists').hidden = !entries.length;
  $('people').replaceChildren(...summary.accounts.map((a) => personRow(a, changed.has(a.key))));
  $('entries').replaceChildren(...entryList(entries.slice(0, 50), lastId, true));

  const person = summary.accounts.find((a) => a.key === openKey);
  $('everyone').hidden = Boolean(person);
  $('person').hidden = !person;
  if (!person) return;
  $('personName').textContent = person.name;
  $('personBalance').textContent = person.balance > 0 ? `${rupees(person.balance)} lene hain, ${since(person.days)}` : person.balance < 0 ? `${rupees(-person.balance)} jama hain` : 'Hisaab barabar hai';
  $('history').replaceChildren(...entryList(entries.filter((e) => e.key === openKey), lastId, false));
}

function showTab(name) {
  for (const tab of document.querySelectorAll('#tabs button')) {
    tab.ariaPressed = String(tab.dataset.tab === name);
    $(tab.dataset.tab).hidden = tab.dataset.tab !== name;
  }
}

function openPerson(key) {
  openKey = key;
  showBook();
  $('book').scrollIntoView();
  if (key) $('personName').focus({ preventScroll: true });
}

// The agent's voice arrives in small pieces. Queue them end to end so there are no gaps.
function play(data) {
  if (!ctx) return;
  const pcm = new Int16Array(data);
  const buffer = ctx.createBuffer(1, pcm.length, 24000);
  const out = buffer.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768;
  const node = new AudioBufferSourceNode(ctx, { buffer });
  node.connect(munimMeter);
  playAt = Math.max(playAt, ctx.currentTime + 0.05);
  node.start(playAt);
  playAt += buffer.duration;
  playing.add(node);
  node.onended = () => playing.delete(node);
}

function stopPlaying() {
  for (const node of playing) node.stop();
  playing.clear();
  playAt = 0;
}

async function callUp() {
  $('call').disabled = true;
  status('Microphone allow kijiye...');
  const waiting = setTimeout(() => {
    note('still waiting for microphone permission');
    status('Chrome microphone ki permission maang raha hai. Upar "Allow" dabaiye.', true);
  }, 6000);
  try {
    if (ws.readyState !== WebSocket.OPEN) await connect();
    note('button pressed, asking for microphone');
    if (!navigator.mediaDevices) throw new Error('Microphone sirf https ya localhost par chalta hai.');
    // Echo cancellation matters: without it the agent hears its own voice.
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    clearTimeout(waiting);
    note(`microphone open: ${stream.getAudioTracks()[0]?.label}`);
    ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.resume();
    await ctx.audioWorklet.addModule('/mic.js');
    const checkSilence = watchSilence();
    const mic = new AudioWorkletNode(ctx, 'mic', { numberOfOutputs: 0 });
    mic.port.onmessage = ({ data }) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      checkSilence(data);
      ws.send(data);
    };
    const voice = ctx.createMediaStreamSource(stream);
    yourMeter = new AnalyserNode(ctx);
    munimMeter = new AnalyserNode(ctx);
    voice.connect(mic);
    voice.connect(yourMeter);
    munimMeter.connect(ctx.destination);
    $('talk').replaceChildren();
    setState('connecting');
    scrollTo({ top: 0, behavior: 'smooth' });
    status('Jod raha hoon...');
    ws.send('start');
  } catch (e) {
    note(`could not start: ${e.name}: ${e.message}`);
    hangUp();
    status(MIC_ERRORS[e.name] ?? e.message, true);
  }
  clearTimeout(waiting);
  $('call').disabled = false;
}

function hangUp() {
  if (!ctx && !stream) return;
  stopPlaying();
  stream?.getTracks().forEach((t) => t.stop());
  ctx?.close();
  ctx = stream = yourMeter = munimMeter = null;
  bubble = null;
  $('draft').hidden = true;
  setState('idle');
  status('Dabaiye aur bolke hisaab likhiye');
  ws.close();
}

$('call').onclick = () => (ctx ? hangUp() : callUp());
$('save').onclick = () => ws.send('save');
$('cancel').onclick = () => ws.send('cancel');
for (const tab of document.querySelectorAll('#tabs button')) tab.onclick = () => showTab(tab.dataset.tab);
$('back').onclick = () => openPerson(null);
drawBangles($('bangles'), () => ({ you: loudness(yourMeter), munim: loudness(munimMeter), busy: document.body.dataset.state === 'connecting' }));
connect().catch((e) => status(e.message, true));
