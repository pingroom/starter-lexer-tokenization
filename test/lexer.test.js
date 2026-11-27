import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateInput, tokenizeSource, tokenizationPlan, requestFor, previewInput, POLICY_HASH, LIMITS, KEYWORDS, OPERATORS, hash } from '../src/model.js';
import { CONFIG, id } from '../src/mock.js';
const example = JSON.parse(await readFile(new URL('../examples/source.json', import.meta.url), 'utf8'));
const input = source => ({ ...example, source });
const scan = (source, mode = 'sensitive') => tokenizeSource(input(source), mode);
const significant = result => result.tokens.filter(token => !['whitespace', 'comment'].includes(token.kind));
function lossless(source, result) {
  assert.equal(result.tokens.map(t => t.lexeme).join('') + result.remainder.text, source);
  let position = 0;
  for (const token of result.tokens) {
    assert.equal(token.start, position); assert.ok(token.end > token.start); assert.equal(token.lexeme, source.slice(token.start, token.end)); position = token.end;
    for (const [offset, line, column] of [[token.start, token.line, token.column], [token.end, token.endLine, token.endColumn]]) {
      const lines = source.slice(0, offset).split(/\r\n|\r|\n/); assert.equal(line, lines.length); assert.equal(column, lines.at(-1).length + 1);
    }
  }
  assert.equal(position, result.remainder.start);
}

test('maximal identifiers and exact keyword case leave spelling unchanged', () => {
  const source = 'if ifx IF If _if else2 LET let';
  assert.deepEqual(significant(scan(source)).map(t => t.kind), ['keyword', 'identifier', 'identifier', 'identifier', 'identifier', 'identifier', 'identifier', 'keyword']);
  assert.deepEqual(significant(scan(source, 'ascii-insensitive')).map(t => t.kind), ['keyword', 'identifier', 'keyword', 'keyword', 'identifier', 'identifier', 'keyword', 'keyword']);
  assert.deepEqual(scan(source).tokens.map(t => t.lexeme), scan(source, 'ascii-insensitive').tokens.map(t => t.lexeme));
});
test('longest operators win and digit runs retain leading zeros without numeric conversion', () => {
  const source = '=== != <= >= && || -> / + - 007 123abc 1.2';
  assert.deepEqual(significant(scan(source)).map(t => t.lexeme), ['==', '=', '!=', '<=', '>=', '&&', '||', '->', '/', '+', '-', '007', '123', 'abc', '1', '.', '2']);
  const huge = '9'.repeat(8192); assert.equal(scan(huge).tokens[0].lexeme, huge);
});
test('strings keep documented escapes and delimiters without decoding', () => {
  const source = String.raw`"a\n\r\t\"\\//b"`;
  const result = scan(source); assert.equal(result.status, 'complete'); assert.deepEqual(result.tokens.map(t => [t.kind, t.lexeme]), [['string', source]]); lossless(source, result);
});
test('comments win over slash and retain trivia with CRLF, CR and LF positions', () => {
  const source = 'let\tA // x\t\r\nSET B\r// comment\n42';
  const result = scan(source); assert.equal(result.status, 'complete'); assert.equal(result.counts.comment, 2); lossless(source, result);
  const set = result.tokens.find(t => t.lexeme === 'SET'); assert.deepEqual([set.line, set.column], [2, 1]);
  const number = result.tokens.at(-1); assert.deepEqual([number.line, number.column], [4, 1]);
});
test('first unknown source character stops before it and keeps the complete suffix', () => {
  const source = 'set x = @bad $more'; const result = scan(source);
  assert.equal(result.status, 'lexical_error'); assert.equal(result.error.code, 'unexpected_character'); assert.equal(result.error.offset, 8); assert.equal(result.remainder.text, '@bad $more'); lossless(source, result);
});
test('failed strings preserve their opening quote and report the offending offset', () => {
  const cases = [
    ['let x="abc', 'unterminated_string', 10], ['let x="a\\', 'unterminated_escape', 8],
    [String.raw`let x="a\x"`, 'invalid_escape', 8], ['let x="a\n"', 'invalid_string_character', 8], ['let x="é"', 'invalid_string_character', 7],
  ];
  for (const [source, code, offset] of cases) {
    const result = scan(source); assert.equal(result.error.code, code, source); assert.equal(result.error.tokenStart, 6); assert.equal(result.error.offset, offset, source); assert.equal(result.remainder.start, 6); lossless(source, result);
  }
});
test('comment controls and non-ASCII are lexical errors without dropping the comment prefix', () => {
  for (const bad of ['\0', '\f', 'é', '🦉', '\u202e']) {
    const source = `let a; // x${bad}tail\nif`; const result = scan(source);
    assert.equal(result.error.code, 'invalid_comment_character'); assert.equal(result.error.tokenStart, 7); assert.equal(result.remainder.start, 7); lossless(source, result);
  }
});
test('well-formed Unicode outside the ASCII language yields an exact-offset diagnostic', () => {
  for (const source of ['é', '🦉', 'a\u00a0b', '\ufefflet', '\u2028']) { const result = scan(source); assert.equal(result.status, 'lexical_error'); lossless(source, result); }
  assert.throws(() => scan('\ud800'), /well-formed/); assert.throws(() => scan('\udc00'), /well-formed/);
});
test('empty source and trivia-only input are complete lossless streams', () => {
  for (const source of ['', ' \t\r\n', '//', '// final comment']) { const result = scan(source); assert.equal(result.status, 'complete'); assert.equal(result.error, null); assert.equal(result.remainder.text, ''); lossless(source, result); }
});
test('source and token caps distinguish full consumption from a retained suffix', () => {
  assert.equal(scan(' '.repeat(LIMITS.sourceUnits)).status, 'complete'); assert.throws(() => scan(' '.repeat(LIMITS.sourceUnits + 1)));
  const full = scan('()'.repeat(1024)); assert.equal(full.tokens.length, 2048); assert.equal(full.status, 'complete');
  const source = '()'.repeat(1024) + 'x'; const limited = scan(source); assert.equal(limited.error.code, 'token_limit'); assert.equal(limited.error.offset, 2048); assert.equal(limited.remainder.text, 'x'); lossless(source, limited);
});
test('strict metadata and documented mode validation precede analysis', () => {
  for (const mutate of [v => { v.extra = 1; }, v => { delete v.reference; }, v => { v.title = ' padded '; }, v => { v.context = 'a\nb'; }, v => { v.sourceId = 'Bad'; }, v => { v.reference = '\u202e'; }, v => { v.source = null; }]) {
    const value = input('let'); mutate(value); assert.throws(() => validateInput(value));
  }
  for (const mode of [undefined, null, 'unknown', 'Insensitive', '__proto__']) assert.throws(() => tokenizeSource(input('if'), mode));
  assert.throws(() => tokenizationPlan(input('if'), 'guess'));
});
test('Question sends reference and hashes but keeps command text local', () => {
  const value = input('secret_command()'); const request = requestFor(value, CONFIG, 'tokenization', id(1));
  assert.equal(request.options.length, 3); assert.equal(request.target_user_id, CONFIG.participant.id); assert.equal(request.data.source_hash, hash(value.source)); assert.equal(request.data.policy_hash, POLICY_HASH);
  assert.ok(!JSON.stringify(request).includes('secret_command')); assert.match(request.prompt, /Reference:/); assert.ok(request.prompt.length <= 500);
  assert.equal(previewInput(value, CONFIG).source.source, value.source); assert.equal(tokenizationPlan(value, null).status, 'incomplete'); assert.equal(tokenizationPlan(value, 'unknown').analysis, null);
});
test('known case mode completes the human selection while lexical failures remain explicit', () => {
  const result = tokenizationPlan(input('@'), 'sensitive'); assert.equal(result.status, 'complete'); assert.equal(result.analysis.status, 'lexical_error'); assert.equal(result.analysis.executed, false); assert.equal(result.analysis.sourceChanged, false);
});

function oracle(source, mode) {
  const patterns = [ ['whitespace', /^[ \t\r\n]+/], ['comment', /^\/\/[^\r\n]*/], ['string', /^"(?:[\x20-\x21\x23-\x5b\x5d-\x7e]|\\["\\nrt])*"/], ['identifier', /^[A-Za-z_][A-Za-z0-9_]*/], ['integer', /^[0-9]+/] ];
  const operators = [...OPERATORS].sort((a, b) => b.length - a.length), expected = []; let start = 0;
  while (start < source.length) {
    const remaining = source.slice(start), choices = patterns.map(([kind, regex]) => ({ kind, lexeme: remaining.match(regex)?.[0] ?? '' }));
    for (const operator of operators) if (remaining.startsWith(operator)) choices.push({ kind: 'operator', lexeme: operator });
    const candidate = choices.sort((a, b) => b.lexeme.length - a.lexeme.length)[0]; assert.ok(candidate.lexeme.length > 0, 'Generated oracle input must tokenize');
    if (candidate.kind === 'identifier' && KEYWORDS.includes(mode === 'sensitive' ? candidate.lexeme : candidate.lexeme.toLowerCase())) candidate.kind = 'keyword';
    expected.push({ ...candidate, start, end: start + candidate.lexeme.length }); start += candidate.lexeme.length;
  }
  return expected;
}
test('independent regex longest-match oracle agrees on 600 generated complete streams', () => {
  let seed = 7291; const next = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  const atoms = ['if', 'IF', 'let2', '_a', '12abc', '0009', '===', '>=', '&&', '->', '(', ')', '{', '}', '"text"', String.raw`"x\n\"y"`, '// note\r\n', ' \t', '\r', '\n'];
  for (let trial = 0; trial < 300; trial++) {
    const source = Array.from({ length: 1 + next(30) }, () => atoms[next(atoms.length)]).join(' ');
    for (const mode of ['sensitive', 'ascii-insensitive']) {
      const result = scan(source, mode); assert.equal(result.status, 'complete'); assert.deepEqual(result.tokens.map(({ kind, lexeme, start, end }) => ({ kind, lexeme, start, end })), oracle(source, mode)); lossless(source, result);
    }
  }
});
