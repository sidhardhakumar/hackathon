import { readFileSync } from 'node:fs';
import ts from 'typescript';

const path = new URL('../src/lib/i18n.ts', import.meta.url);
const file = ts.createSourceFile(path.pathname, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
const dictionaries = new Map();
const problems = [];
for (const statement of file.statements) {
  if (!ts.isVariableStatement(statement)) continue;
  for (const entry of statement.declarationList.declarations) {
    const lang = entry.name.getText(file);
    if (!['en', 'te', 'hi'].includes(lang) || !entry.initializer || !ts.isObjectLiteralExpression(entry.initializer)) continue;
    const keys = new Set();
    for (const property of entry.initializer.properties) {
      if (!ts.isPropertyAssignment(property) || !ts.isStringLiteralLike(property.initializer)) {
        problems.push(`${lang}: expected a literal translation`);
        continue;
      }
      const key = property.name.getText(file).replace(/^['"]|['"]$/g, '');
      if (keys.has(key)) problems.push(`${lang}: duplicate ${key}`);
      if (!property.initializer.text.trim()) problems.push(`${lang}: empty ${key}`);
      keys.add(key);
    }
    dictionaries.set(lang, keys);
  }
}
const english = dictionaries.get('en');
if (!english?.size) problems.push('English dictionary is missing');
for (const lang of ['te', 'hi']) {
  const keys = dictionaries.get(lang);
  if (!keys) {
    problems.push(`${lang}: dictionary is missing`);
    continue;
  }
  for (const key of english ?? []) if (!keys.has(key)) problems.push(`${lang}: missing ${key}`);
  for (const key of keys) if (!english?.has(key)) problems.push(`${lang}: unknown ${key}`);
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Translation parity passed for ${english.size} keys in en, te and hi`);
}
