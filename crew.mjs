#!/usr/bin/env node
// yc-crew 하네스: 카드마다 다음에 움직일 사람을 계산하고, 그 사람에게 줄 프롬프트를 만든다.
// 지금은 1단계라서 아직 에이전트를 부르지 않는다.
import { readFileSync, writeFileSync, readdirSync, existsSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// <rules>
// 이 구간은 파일도 네트워크도 건드리지 않는다. docs/의 구조도가 그대로 가져다 돌린다.
const ME = 'me', VERIFIER = 'verifier';

// ── 누구 차례인가 ──
function bosses(agents, slug) {
  const chain = [];
  let b = agents[slug]?.reportsTo;
  while (b) {
    if (chain.includes(b)) throw new Error(`reportsTo가 돌고 있다: ${b}`);
    chain.push(b);
    b = agents[b]?.reportsTo;
  }
  return chain;
}
function nextActor(card, agents) {
  // 수정 요청을 받은 카드
  if (card.note) return card.agent;
  switch (card.status) {
    case 'proposed':
    case 'planned':
      return bosses(agents, card.agent)
        .find(b => !card.passed.includes(b)) ?? ME;
    case 'approved':
    case 'ready':
      return card.agent;
    case 'built':
      return card.fails < 2 ? VERIFIER : ME;
    case 'verified':
      return ME;
    default: // held, rejected, done
      return null;
  }
}
// 지금 불러야 할 프롬프트의 종류. 사람 차례면 null
function stepOf(card, agents) {
  const who = nextActor(card, agents);
  if (!who || who === ME) return null;
  if (who === VERIFIER) return 'verify';
  if (who !== card.agent) return 'review';
  return { proposed: 'propose', approved: 'plan', planned: 'plan', ready: 'build' }[card.status];
}
function canPropose(slug, cards, agents) {
  if (slug === VERIFIER || Object.values(agents).some(a => a.reportsTo === slug)) return false; // 상사는 검토만 한다
  return cards.filter(c => c.agent === slug && nextActor(c, agents) === ME).length < 2;
}

// ── 카드 옮기기: 사람의 결정(decide)과 에이전트의 답(answer), 두 길뿐이다 ──
const STEPS = { propose: '제안', review: '검토', plan: '계획', build: '실행', verify: '검증' };
const CHOICES = { go: '진행', revise: '수정 요청', hold: '보류', reject: '거절', wake: '다시 꺼내기' };
const ALLOWED = { proposed: ['go', 'revise', 'hold', 'reject'], planned: ['go', 'revise', 'reject'], built: ['revise', 'reject'], verified: ['go'], held: ['wake'] };
const GO = { proposed: 'approved', planned: 'ready', verified: 'done' };
const FIELDS = { todo: '할 일', why: '근거', effect: '기대 효과', risk: '위험', done: '끝의 기준' };
const BLOCKS = { plan: '계획', result: '결과', check: '검증' };

const line = s => String(s ?? '').replace(/\s+/g, ' ').trim();
// 답이 카드의 제목이나 머리말을 흉내 내지 못하게 제목은 굵은 글씨로 바꾸고 가로줄은 뺀다
const prose = s => String(s ?? '').replace(/^[ \t]*---+[ \t]*$/gm, '').replace(/^[ \t]*#+[ \t]+(.*)$/gm, (_, t) => `**${t.replace(/\*\*/g, '')}**`).replace(/\n{3,}/g, '\n\n').trim();
const logged = (card, day, who, what, why) => ({ ...card, log: [...card.log, line(`${day} ${who === ME ? '나' : who} ${what}${why ? `: ${line(why)}` : ''}`)] });
const filled = reply => ({ title: line(reply.title), size: line(reply.size) || 'M', ...Object.fromEntries(Object.keys(FIELDS).map(k => [k, line(reply[k])])) });

function newCard(reply, slug, cards, day) {
  const id = String(Math.max(0, ...cards.map(c => Number(c.id))) + 1).padStart(3, '0');
  const card = { id, agent: slug, status: 'proposed', passed: [], bounced: [], note: '', fails: 0, held: '', ...filled(reply), plan: '', result: '', check: '', log: [] };
  return logged(card, day, slug, '제안');
}
function decide(card, choice, why, agents, day) {
  const mine = nextActor(card, agents) === ME || card.status === 'held';
  if (!mine || !ALLOWED[card.status]?.includes(choice)) throw new Error(`카드 ${card.id}(${card.status})에는 "${CHOICES[choice] ?? choice}"를 할 수 없다`);
  if (choice === 'revise' && !line(why)) throw new Error('수정 요청에는 무엇을 고칠지 적어야 한다');
  const c = { ...card };
  if (choice === 'go') c.status = GO[card.status];
  if (choice === 'reject') c.status = 'rejected';
  if (choice === 'hold') { c.status = 'held'; c.held = day; }
  if (choice === 'wake') { c.status = 'proposed'; c.held = ''; }
  if (choice === 'go' || choice === 'revise') { c.passed = []; c.bounced = []; }
  if (choice === 'revise') { c.note = line(why); if (card.status === 'built') { c.status = 'ready'; c.fails = 0; } }
  return logged(c, day, ME, CHOICES[choice], why);
}
function answer(card, reply, agents, day) {
  const step = stepOf(card, agents), who = nextActor(card, agents);
  if (!step) throw new Error(`카드 ${card.id}(${card.status})는 에이전트 차례가 아니다`);
  const c = { ...card };
  let what = STEPS[step], why = '';
  if (step === 'review') {
    why = reply.note;
    // 한 단계에서 한 번만 돌려보낸다. 두 번째부터는 의견을 적어 올린다
    if (reply.action === 'revise' && line(why) && !card.bounced.includes(who)) { c.note = line(why); c.bounced = [...card.bounced, who]; what = '돌려보냄'; }
    else { c.passed = [...card.passed, who]; what = '올림'; }
  } else if (step === 'verify') {
    c.check = prose(reply.reason);
    c.fails = reply.ok === true ? card.fails : card.fails + 1;
    c.status = reply.ok === true ? 'verified' : c.fails < 2 ? 'ready' : 'built';
    what = reply.ok === true ? '통과' : '실패';
  } else {
    if (step === 'propose') Object.assign(c, filled(reply));
    if (step === 'plan') { c.plan = prose(reply.plan); c.status = 'planned'; }
    if (step === 'build') { c.result = prose(reply.result); c.status = 'built'; }
    if (card.note) what += ' 고침';
    c.note = ''; c.passed = [];
  }
  return logged(c, day, who, what, why);
}
const isDue = (card, day) => card.status === 'held' && (Date.parse(day) - Date.parse(card.held)) / 864e5 >= 7;

// ── 기록: 한 일은 카드에 함께, 다음 할 일과 배운 것은 각자 메모에 ──
const items = (list, max) => (list ?? []).map(line).filter(Boolean).slice(0, max);
function updateNotes(notes, step, reply) {
  if (step === 'propose') return { next: items(reply.next ?? notes.next, 5), learned: items(reply.learned ?? notes.learned, 10) };
  if (step === 'build') return { ...notes, next: items([...notes.next, ...(reply.followups ?? [])], 8) }; // 넘친 것은 다음 제안 때 추린다
  return notes;
}
const bullets = list => list.map(x => `- ${x}`).join('\n') || '- 없음';
const formatNotes = n => `## 다음에 할 일\n\n${bullets(n.next)}\n\n## 배운 것\n\n${bullets(n.learned)}\n`;
function section(text, name) {
  const out = [];
  let on = false;
  for (const l of text.split('\n')) if (l.startsWith('## ')) on = l.slice(3).trim() === name; else if (on) out.push(l);
  return out.join('\n').trim();
}
const listed = text => text.split('\n').filter(l => l.startsWith('- ') && l !== '- 없음').map(l => l.slice(2).trim());
const parseNotes = text => ({ next: listed(section(text, '다음에 할 일')), learned: listed(section(text, '배운 것')) });

// ── 카드 파일 ──
function front(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { data: {}, body: text };
  const value = v => v === 'null' ? null : v.startsWith('"') ? JSON.parse(v) : v.startsWith('[') ? v.slice(1, -1).split(',').map(line).filter(Boolean) : v;
  const data = Object.fromEntries(m[1].split('\n').filter(l => l.includes(':')).map(l => [l.slice(0, l.indexOf(':')).trim(), value(l.slice(l.indexOf(':') + 1).trim())]));
  return { data, body: m[2].trim() };
}
function formatCard(c, only) {
  const show = k => !only || only.includes(k);
  const head = [`id: ${c.id}`, `agent: ${c.agent}`, `status: ${c.status}`, `size: ${c.size}`, `passed: [${c.passed.join(', ')}]`,
    c.bounced.length && `bounced: [${c.bounced.join(', ')}]`, c.note && `note: ${JSON.stringify(c.note)}`, c.fails && `fails: ${c.fails}`, c.held && `held: ${c.held}`];
  const fields = Object.entries(FIELDS).filter(([k]) => c[k] && show(k)).map(([k, name]) => `- ${name}: ${c[k]}`).join('\n');
  const parts = Object.entries(BLOCKS).filter(([k]) => c[k] && show(k)).map(([k, name]) => `## ${name}\n\n${c[k]}`);
  if (show('log') && c.log.length) parts.push(`## 기록\n\n${c.log.map(l => `- ${l}`).join('\n')}`);
  return [...(only ? [] : [`---\n${head.filter(Boolean).join('\n')}\n---`]), `# ${c.title}`, fields, ...parts].filter(Boolean).join('\n\n') + '\n';
}
function parseCard(text) {
  const { data, body } = front(text);
  const top = body.split('\n## ')[0], c = { passed: [], bounced: [], note: '', held: '', ...data, fails: Number(data.fails ?? 0) };
  c.title = (top.match(/^# (.*)$/m)?.[1] ?? '').trim();
  for (const [k, name] of Object.entries(FIELDS)) c[k] = top.split('\n').find(l => l.startsWith(`- ${name}: `))?.slice(name.length + 4) ?? '';
  for (const [k, name] of Object.entries(BLOCKS)) c[k] = section(body, name);
  c.log = listed(section(body, '기록'));
  return c;
}

// ── 프롬프트: 파일 조각을 순서대로 이어 붙인다 ──
function history(cards, skip) {
  return cards.filter(c => c.id !== skip).slice(-10).map(c => {
    const said = c.log.filter(l => / 나 [^:]+: /.test(l)).map(l => l.slice(l.indexOf(' 나 ') + 1));
    return `- ${c.id} ${c.agent} ${c.status}: ${c.title}${said.length ? ` (${said.join(' / ')})` : ''}`;
  }).join('\n');
}
// 남의 메모에서는 가장 급한 일 하나와 나에게 넘긴 일만 본다
function others(slug, s) {
  const mine = `→ ${s.agents[slug].name}:`;
  return Object.keys(s.agents).filter(a => a !== slug).flatMap(a => (s.notes[a]?.next ?? [])
    .filter((x, i) => i === 0 || x.startsWith(mine)).map(x => `- ${s.agents[a].name}: ${x}`)).join('\n');
}
// s = { files: {company, loop, data, personas}, agents, notes, cards }. evidence는 하네스가 돌린 확인 명령의 결과
function buildPrompt(step, slug, card, s, evidence) {
  const out = [], blind = step === 'verify';
  const add = (title, from, text) => { if (text?.trim()) out.push({ title, from, text: text.trim() }); };
  add('역할', `agents/${slug}/AGENTS.md`, `너는 "${s.agents[slug].name}" 에이전트다.\n\n${s.files.personas[slug]}`);
  add('공통 규칙', 'LOOP.md', section(s.files.loop, '공통'));
  if (!blind) add('제품', 'COMPANY.md', s.files.company);
  if (step === 'propose') add('데이터 보는 방법', 'DATA.md', s.files.data);
  if (!blind) add('메모', `agents/${slug}/NOTES.md`, formatNotes(s.notes[slug] ?? { next: [], learned: [] }));
  if (step === 'propose') {
    add('지난 카드', 'cards/', history(s.cards, card?.id) || '아직 없음');
    add('다른 에이전트의 다음 일', 'agents/*/NOTES.md', others(slug, s));
  }
  if (card) add('지금 카드', `cards/${card.id}.md`, formatCard(card, blind && ['todo', 'done', 'result']));
  if (blind) add('확인 명령의 결과', 'config.json', evidence);
  add('이번에 할 일', 'LOOP.md', section(s.files.loop, STEPS[step]));
  return out;
}
const promptText = blocks => blocks.map(b => `<${b.title.replace(/ /g, '_')}>\n${b.text}\n</${b.title.replace(/ /g, '_')}>`).join('\n\n');

// 에이전트가 돌려줄 답의 모양. status 칸이 없으므로 에이전트는 스스로 승인할 수 없다
const text = description => ({ type: 'string', description }), list = description => ({ type: 'array', items: { type: 'string' }, description });
const shape = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required: required ?? Object.keys(properties) });
const REPLY = {
  propose: shape({ skip: text('제안하지 않는 이유. 제안하면 비운다'), title: text('제목'), todo: text('할 일'), why: text('근거. 확인한 파일이나 링크를 넣는다'), effect: text('기대 효과'), risk: text('위험'), done: text('끝의 기준'), size: { type: 'string', enum: ['S', 'M', 'L'], description: '크기' }, next: list('다음에 할 일. 다섯 개까지'), learned: list('배운 것. 열 개까지') }),
  review: shape({ action: { type: 'string', enum: ['pass', 'revise'], description: '올리기 또는 돌려보내기' }, note: text('의견') }),
  plan: shape({ plan: text('계획') }),
  build: shape({ result: text('만든 것과 스스로 확인한 결과'), followups: list('범위 밖에서 찾은 일') }),
  verify: shape({ ok: { type: 'boolean', description: '통과했는가' }, reason: text('기준마다 맞는지와 증거') }),
};
// </rules>

// ── 파일 읽고 쓰기 ──
const read = (...p) => { const f = join(...p); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
const write = (file, body) => { writeFileSync(`${file}.tmp`, body); renameSync(`${file}.tmp`, file); };

function load(dir) {
  const agents = {}, personas = {}, notes = {};
  for (const d of readdirSync(join(dir, 'agents'), { withFileTypes: true })) {
    const file = d.isDirectory() && read(dir, 'agents', d.name, 'AGENTS.md');
    if (!file) continue;
    const { data, body } = front(file);
    agents[d.name] = { name: data.name ?? d.name, reportsTo: data.reportsTo ?? null };
    personas[d.name] = body;
    notes[d.name] = parseNotes(read(dir, 'agents', d.name, 'NOTES.md'));
  }
  for (const [a, { reportsTo }] of Object.entries(agents)) {
    if (reportsTo && !agents[reportsTo]) throw new Error(`agents/${a}/AGENTS.md의 reportsTo가 가리키는 ${reportsTo}가 없다`);
    bosses(agents, a);
  }
  const cards = readdirSync(join(dir, 'cards')).filter(f => /^\d+\.md$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b)).map(f => parseCard(read(dir, 'cards', f)));
  const files = { company: front(read(dir, 'COMPANY.md')).body, loop: read(dir, 'LOOP.md'), data: read(dir, 'DATA.md'), personas };
  return { dir, agents, notes, cards, files };
}
const saveCard = (dir, card) => write(join(dir, 'cards', `${card.id}.md`), formatCard(card));
const saveNotes = (dir, slug, notes) => write(join(dir, 'agents', slug, 'NOTES.md'), formatNotes(notes));

// ── 명령 ──
const HELP = `node crew.mjs [--dir 폴더] 명령
  status                       카드마다 누구 차례인지 본다
  prompt <에이전트> [카드]     지금 보낼 프롬프트를 그대로 본다
  go|revise|hold|reject <카드> [이유]`;

function main(argv) {
  const at = argv.indexOf('--dir');
  const dir = at < 0 ? dirname(fileURLToPath(import.meta.url)) : argv.splice(at, 2)[1];
  const [cmd, arg, ...rest] = argv, day = new Date().toLocaleDateString('sv-SE');
  if (!cmd || cmd === 'help') return console.log(HELP);
  const s = load(dir), card = id => s.cards.find(c => Number(c.id) === Number(id)) ?? (() => { throw new Error(`카드 ${id}가 없다`); })();
  if (cmd === 'status') {
    for (const c of s.cards) {
      const who = nextActor(c, s.agents);
      console.log(`${c.id}  ${c.status.padEnd(9)} ${who === ME ? '내 차례' : who ? `${s.agents[who]?.name ?? who} 차례` : '-'}  ${c.title}`);
    }
    if (!s.cards.length) console.log('아직 카드가 없다');
  } else if (cmd === 'prompt') {
    if (!s.agents[arg]) throw new Error(`에이전트 ${arg}가 없다`);
    const c = rest[0] && card(rest[0]), step = c ? stepOf(c, s.agents) : 'propose';
    if (c && nextActor(c, s.agents) !== arg) throw new Error(`카드 ${c.id}는 ${arg} 차례가 아니다`);
    console.log(promptText(buildPrompt(step, arg, c, s)));
  } else if (CHOICES[cmd]) {
    const c = decide(card(arg), cmd, rest.join(' '), s.agents, day);
    saveCard(dir, c);
    console.log(`${c.id} ${CHOICES[cmd]} → ${c.status}`);
  } else throw new Error(`모르는 명령: ${cmd}\n${HELP}`);
}

export { bosses, nextActor, stepOf, canPropose, newCard, decide, answer, isDue, updateNotes, formatNotes, parseNotes, formatCard, parseCard, history, others, buildPrompt, promptText, REPLY, load, saveCard, saveNotes };
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
