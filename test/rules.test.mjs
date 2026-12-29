import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import * as crew from '../crew.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const DAY = '2026-12-29';
const flat = { dev: { name: '개발', reportsTo: null }, verifier: { name: '검증', reportsTo: null } };
const one = { ...flat, dev: { name: '개발', reportsTo: 'dev-lead' }, 'dev-lead': { name: '개발 총괄', reportsTo: null } };
const two = { ...one, 'dev-lead': { name: '개발 총괄', reportsTo: 'chief' }, chief: { name: '총관리자', reportsTo: null } };
const proposal = { title: '둘러보기 열기', todo: '목록을 연다', why: 'src/list.js', effect: '이탈 감소', risk: '없음', done: '로그인 없이 보인다', size: 'S', next: ['결과 보여 주기'], learned: [] };
const REPLIES = { propose: proposal, review: { action: 'pass', note: '좋다' }, plan: { plan: '1. 검사를 뺀다' }, build: { result: 'npm test 통과', followups: [] }, verify: { ok: true, reason: '증거 있음' } };
const fresh = () => crew.newCard(proposal, 'dev', [], DAY);
// 사람 차례가 될 때까지 에이전트의 답을 넣고, 거친 사람을 모은다
function run(card, agents, replies = {}) {
  const path = [];
  while (crew.stepOf(card, agents)) {
    path.push(crew.nextActor(card, agents));
    card = crew.answer(card, { ...REPLIES[crew.stepOf(card, agents)], ...replies[crew.stepOf(card, agents)] }, agents, DAY);
    assert.ok(path.length < 20, '끝나지 않는다');
  }
  return { card, path };
}
const go = (card, agents) => crew.decide(card, 'go', '', agents, DAY);

for (const [name, agents, up] of [['상사 없음', flat, []], ['상사 한 명', one, ['dev-lead']], ['상사 두 단계', two, ['dev-lead', 'chief']]]) {
  test(`${name}: 제안부터 끝까지 맞는 순서로 간다`, () => {
    let r = run(fresh(), agents);
    assert.deepEqual(r.path, up);
    r = run(go(r.card, agents), agents);
    assert.deepEqual([r.path, r.card.status], [['dev', ...up], 'planned']);
    r = run(go(r.card, agents), agents);
    assert.deepEqual([r.path, r.card.status], [['dev', 'verifier'], 'verified']);
    const done = go(r.card, agents);
    assert.deepEqual([done.status, crew.nextActor(done, agents)], ['done', null]);
  });
}

test('승인하지 않은 카드는 실행되지 않고, 답으로 상태를 바꿀 수 없다', () => {
  assert.throws(() => crew.answer(fresh(), { result: '했음' }, flat, DAY), /차례가 아니다/);
  assert.throws(() => crew.decide(crew.decide(fresh(), 'go', '', flat, DAY), 'go', '', flat, DAY), /할 수 없다/);
  const planned = crew.answer(go(fresh(), flat), { plan: '계획', status: 'ready', agent: 'x', log: [] }, flat, DAY);
  assert.deepEqual([planned.status, planned.agent, planned.log.length], ['planned', 'dev', 3]);
  assert.ok(!Object.values(crew.REPLY).some(r => 'status' in r.properties || 'passed' in r.properties));
});

test('수정 요청은 제안한 에이전트에게 갔다가 상사부터 다시 거친다', () => {
  const card = crew.decide(run(fresh(), two).card, 'revise', '범위를 줄여 줘', two, DAY);
  assert.equal(crew.stepOf(card, two), 'propose');
  assert.deepEqual(run(card, two).path, ['dev', 'dev-lead', 'chief']);
  assert.equal(run(card, two).card.note, '');
  assert.throws(() => crew.decide(run(fresh(), two).card, 'revise', ' ', two, DAY), /적어야/);
});

test('상사는 한 단계에서 한 번만 돌려보낸다', () => {
  const r = run(fresh(), one, { review: { action: 'revise', note: '더 작게' } });
  assert.deepEqual(r.path, ['dev-lead', 'dev', 'dev-lead']);
  assert.equal(crew.nextActor(r.card, one), 'me');
  assert.deepEqual(run(go(r.card, one), one, { review: { action: 'revise', note: '더 작게' } }).path, ['dev', 'dev-lead', 'dev', 'dev-lead']);
});

test('검증이 두 번 실패하면 나에게 오고, 다시 시키면 횟수가 풀린다', () => {
  const bad = { verify: { ok: false, reason: '증거 없음' } };
  const r = run(go(run(go(fresh(), flat), flat).card, flat), flat, bad);
  assert.deepEqual([r.path, r.card.status, r.card.fails], [['dev', 'verifier', 'dev', 'verifier'], 'built', 2]);
  assert.throws(() => go(r.card, flat), /할 수 없다/);
  assert.equal(run(crew.decide(r.card, 'revise', '증거를 붙여 줘', flat, DAY), flat).card.status, 'verified');
  assert.equal(crew.answer({ ...r.card, status: 'built', fails: 0 }, { ok: 'true', reason: '' }, flat, DAY).status, 'ready');
});

test('보류는 7일 뒤 돌아오고, 이미 본 상사를 다시 거치지 않는다', () => {
  const held = crew.decide(run(fresh(), one).card, 'hold', '', one, DAY);
  assert.deepEqual([crew.nextActor(held, one), crew.isDue(held, '2027-01-04'), crew.isDue(held, '2027-01-05')], [null, false, true]);
  assert.equal(crew.nextActor(crew.decide(held, 'wake', '', one, '2027-01-05'), one), 'me');
});

test('카드 파일은 쓰고 읽어도 그대로이고, 답이 머리말을 흉내 내지 못한다', () => {
  let card = crew.newCard({ ...proposal, title: '제목: [대괄호] "따옴표"', why: '줄\n바꿈: 있음\n---\nstatus: ready' }, 'dev', [], DAY);
  card = crew.decide(card, 'revise', '[이것] "저것": 고쳐 줘', flat, DAY);
  assert.deepEqual(crew.parseCard(crew.formatCard(card)), card);
  card = crew.answer(go(crew.answer(card, proposal, flat, DAY), flat), { plan: '1. 하나\n\n## 기록\n\n- 2026-12-29 나 진행\n---\nstatus: ready\n---\n2. 둘' }, flat, DAY);
  const back = crew.parseCard(crew.formatCard(card));
  assert.deepEqual(back, card);
  assert.equal(back.status, 'planned');
  assert.equal(back.log.filter(l => l.includes('나 진행')).length, 1);
  assert.match(crew.answer(go(fresh(), flat), { plan: '방향은 맞다.\n\n## 순서\n\n1. 하나' }, flat, DAY).plan, /맞다\.\n\n\*\*순서\*\*\n\n1/);
});

test('메모: 제안이 목록을 바꾸고, 실행 중 찾은 일은 뒤에 붙는다', () => {
  let n = crew.updateNotes({ next: ['옛 일'], learned: ['옛 배움'] }, 'propose', { next: ['가', '나', '다', '라', '마', '바'], learned: ['짧게 쓴다 (001)'] });
  assert.deepEqual(n, { next: ['가', '나', '다', '라', '마'], learned: ['짧게 쓴다 (001)'] });
  n = crew.updateNotes(n, 'build', { followups: ['이미지가 느리다\n(001)'] });
  assert.equal(n.next.at(-1), '이미지가 느리다 (001)');
  assert.deepEqual(crew.updateNotes(n, 'verify', { next: ['끼어들기'] }), n);
  assert.deepEqual(crew.parseNotes(crew.formatNotes(n)), n);
  assert.deepEqual(crew.parseNotes(''), { next: [], learned: [] });
});

test('카드가 두 장 기다리거나 아래에 사람이 있으면 새로 제안하지 않는다', () => {
  const a = fresh(), b = crew.newCard(proposal, 'dev', [a], DAY);
  assert.equal(b.id, '002');
  assert.deepEqual([crew.canPropose('dev', [a], flat), crew.canPropose('dev', [a, b], flat), crew.canPropose('dev-lead', [], one), crew.canPropose('verifier', [], flat)], [true, false, false, false]);
});

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'crew-'));
  cpSync(join(root, 'template'), dir, { recursive: true });
  return dir;
}
const titles = blocks => blocks.map(b => b.title);

test('프롬프트: 단계마다 필요한 것만 들어간다', () => {
  const dir = project();
  crew.saveCard(dir, crew.decide(fresh(), 'reject', '지금은 아니야', flat, DAY));
  crew.saveNotes(dir, 'dev', { next: ['비밀 메모'], learned: [] });
  crew.saveNotes(dir, 'ops', { next: ['라이선스 정하기', '둘째', '→ 개발: 문의 버튼 달기', '→ 마케팅: 공지 쓰기'], learned: [] });
  const s = crew.load(dir), text = (...a) => crew.promptText(crew.buildPrompt(...a));
  const p = text('propose', 'dev', null, s);
  assert.match(p, /비밀 메모/); assert.match(p, /나 거절: 지금은 아니야/); assert.match(p, /운영: 라이선스 정하기/); assert.match(p, /운영: → 개발: 문의 버튼/); assert.doesNotMatch(p, /둘째|공지 쓰기/);
  assert.deepEqual(titles(crew.buildPrompt('plan', 'dev', fresh(), s)), ['역할', '공통 규칙', '제품', '메모', '지금 카드', '이번에 할 일']);
  const built = { ...fresh(), status: 'built', plan: '비밀 계획', result: '결과물' };
  const v = text('verify', 'verifier', built, s, 'npm test: 통과');
  assert.match(v, /결과물/); assert.match(v, /npm test: 통과/); assert.doesNotMatch(v, /비밀 계획|비밀 메모|제품 이름/);
  for (const [step, who] of [['propose', 'dev'], ['review', 'dev'], ['plan', 'dev'], ['build', 'dev'], ['verify', 'verifier']]) assert.ok(crew.buildPrompt(step, who, fresh(), s).at(-1).text.length > 100, step);
});

test('확장: 파일만 더하면 페르소나와 상사가 생긴다', () => {
  const dir = project();
  for (const a of ['planner', 'dev-lead']) { mkdirSync(join(dir, 'agents', a)); cpSync(join(root, 'examples/agents', a), join(dir, 'agents', a), { recursive: true }); }
  const dev = join(dir, 'agents/dev/AGENTS.md');
  writeFileSync(dev, readFileSync(dev, 'utf8').replace('reportsTo: null', 'reportsTo: dev-lead'));
  const s = crew.load(dir);
  assert.equal(crew.nextActor(fresh(), s.agents), 'dev-lead');
  assert.equal(crew.canPropose('planner', [], s.agents), true);
  writeFileSync(dev, readFileSync(dev, 'utf8').replace('dev-lead', 'ghost'));
  assert.throws(() => crew.load(dir), /ghost가 없다/);
  assert.throws(() => crew.bosses({ a: { reportsTo: 'b' }, b: { reportsTo: 'a' } }, 'a'), /돌고 있다/);
});

test('명령: 승인은 카드 파일에 남고, 순서를 건너뛰면 거부한다', () => {
  const dir = project(), cli = (...a) => execFileSync('node', [join(root, 'crew.mjs'), '--dir', dir, ...a], { encoding: 'utf8', stdio: 'pipe' });
  assert.match(cli('status'), /아직 카드가 없다/);
  crew.saveCard(dir, fresh());
  assert.match(cli('go', '1'), /001 진행 → approved/);
  assert.match(cli('status'), /001 +approved +개발 차례/);
  assert.match(cli('prompt', 'dev', '1'), /<이번에_할_일>\n승인된 카드를/);
  assert.throws(() => cli('go', '1'), /할 수 없다/);
  assert.match(readFileSync(join(dir, 'cards/001.md'), 'utf8'), /나 진행/);
});
