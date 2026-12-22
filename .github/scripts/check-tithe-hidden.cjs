// Regra da loja (src/config/storeRules.ts): no iOS o dízimo fica escondido por
// TITHE_HIDDEN. Esta checagem estática (sem dependência, sem build) falha o CI
// quando:
//  - as telas do dízimo (app/tithe.tsx, app/tithe-agent.tsx) não consultam a
//    constante (o redirecionamento para o Início é a última barreira);
//  - um arquivo de app/, src/ ou components/ navega para /tithe ou /tithe-agent
//    sem consultar a constante no mesmo arquivo (entrada nova que vazaria no iOS).
// É uma rede de segurança grosseira: não substitui conferir cada entrada à mão.
// Uso: node .github/scripts/check-tithe-hidden.cjs (a partir de parish-mobile)
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DIRS = ['app', 'src', 'components'];
const GUARD = 'TITHE_HIDDEN';
const SCREENS = ['app/tithe.tsx', 'app/tithe-agent.tsx'];
// Rota do app ('/tithe', "/tithe-agent", '/tithe?x'), não caminho da API ('/tithe/my')
const ROUTE = /['"`]\/tithe(?:-agent)?['"`?]/;
// Serviços chamam a API, não navegam
const IGNORE = [/^src\/services\//, /^src\/config\/storeRules\.ts$/];

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const problems = [];

for (const screen of SCREENS) {
  const full = path.join(ROOT, screen);
  if (fs.existsSync(full) && !fs.readFileSync(full, 'utf8').includes(GUARD)) {
    problems.push(`${screen}: a tela do dízimo não consulta ${GUARD} (precisa voltar para o Início no iOS).`);
  }
}

for (const dir of DIRS) {
  for (const file of walk(path.join(ROOT, dir), [])) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (IGNORE.some((re) => re.test(rel))) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes(GUARD)) continue;
    text.split('\n').forEach((line, i) => {
      if (ROUTE.test(line)) {
        problems.push(`${rel}:${i + 1}: navega para o dízimo sem consultar ${GUARD} (src/config/storeRules.ts).`);
      }
    });
  }
}

if (problems.length) {
  console.error('Entrada do dízimo sem a regra da loja do iOS:\n- ' + problems.join('\n- '));
  process.exit(1);
}
console.log(`Dízimo: todas as entradas consultam ${GUARD}.`);
