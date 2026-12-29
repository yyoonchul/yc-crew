// 구조도에 crew.mjs의 규칙과 프롬프트 파일을 그대로 넣는다. 화면에 보이는 것이 실제로 보낼 것과 같게 하려는 것이다.
// 규칙이나 프롬프트를 고친 뒤 `npm run diagram`을 돌린다. 잊으면 test/diagram.test.mjs가 잡는다.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url), read = p => readFileSync(new URL(p, root), 'utf8');
export const PAGE = 'docs/2026-12-29-구조도.html';

export function render(page) {
  const rules = read('crew.mjs').split('// <rules>\n')[1].split('// </rules>')[0];
  const names = [...rules.matchAll(/^(?:function|const) (\w+)/gm)].map(m => m[1]);
  const personas = dir => readdirSync(new URL(dir, root)).map(a => [a, read(`${dir}/${a}/AGENTS.md`).replace(/^---\n[\s\S]*?\n---\n/, '').trim()]);
  const files = { loop: read('template/LOOP.md'), agents: Object.fromEntries([...personas('template/agents'), ...personas('examples/agents')]) };
  const code = `const crew = (() => {\n${rules}return { ${names.join(', ')} };\n})();\nconst FILES = ${JSON.stringify(files, null, 1).replace(/</g, '\\u003c')};\n`;
  const [a, b] = ['/* <crew> */\n', '/* </crew> */'];
  if (page.split(a).length !== 2 || page.split(b).length !== 2) throw new Error('구조도에서 <crew> 자리를 찾지 못했다');
  return page.split(a)[0] + a + code + b + page.split(b)[1];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(new URL(encodeURI(PAGE), root), render(read(encodeURI(PAGE))));
  console.log(`${PAGE}에 규칙과 프롬프트를 넣었다`);
}
