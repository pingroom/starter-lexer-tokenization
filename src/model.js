import { createHash } from 'node:crypto';

export const TTL = 900;
export const CLOCK_SKEW_MS = 60000;
export const TOKEN = /^[^\s\x00-\x1f\x7f]{1,8192}(?![\s\S])/;
export const ROOM = /^[A-Z0-9]{12}$(?![\s\S])/;
export const isId = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$(?![\s\S])/.test(value);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, expected) => {
  if (!record(value)) return false;
  const actual = Object.keys(value).sort(), wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
};
const word = (value) => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,39}$(?![\s\S])/.test(value);
const line = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && value.isWellFormed()
  && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && value.trim() === value;
const canonical = (value) => Array.isArray(value) ? value.map(canonical) : record(value) ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
export const hash = (value) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

export function iso(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$(?![\s\S])/.test(raw)) throw new Error('Expected a UTC timestamp.');
  const time = Date.parse(raw);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== raw.slice(0, 19)) throw new Error('Invalid UTC timestamp.');
  return new Date(time).toISOString();
}



export const LIMITS = Object.freeze({ sourceUnits: 8192, tokens: 2048, inputBytes: 65536 });
export const KEYWORDS = Object.freeze(['let', 'set', 'if', 'else', 'true', 'false', 'null', 'and', 'or', 'not']);
export const OPERATORS = Object.freeze(['==', '!=', '<=', '>=', '&&', '||', '->', '=', '!', '<', '>', '+', '-', '*', '/', '%', '(', ')', '{', '}', '[', ']', ',', ';', ':', '.']);
export const POLICY = Object.freeze({ name: 'bounded-command-lexer-v1', bounds: LIMITS, keywords: KEYWORDS, operators: OPERATORS,
  identifiers: 'ASCII letters or underscore followed by ASCII letters, digits or underscore; longest match before keyword classification',
  integers: 'one or more ASCII digits, leading zeros retained; no numeric conversion or fractional literal',
  strings: 'double quotes enclosing printable ASCII, with only escaped double quote, backslash, n, r or t; no decoding',
  trivia: 'space, tab, CR and LF grouped as whitespace; // line comment stops before CR or LF; all trivia retained',
  positions: 'zero-based half-open UTF-16 offsets; one-based line/column; CRLF is one newline; CR and LF each start a line',
  failure: 'first lexical error stops; tokens cover the successful prefix; remainder begins at the failed token start',
  selection: 'named language owner selects documented keyword case; Unknown withholds tokenization',
  excluded: 'Unicode identifiers, block comments, parsing, evaluation, command execution and source normalization' });
export const POLICY_HASH = hash(POLICY);
const modes = ['sensitive', 'ascii-insensitive'];
const promptFor = input => `${input.title}\n${input.context}\nChoose the documented keyword case for ${input.sourceId}.\nReference: ${input.reference}\nSensitive recognizes lowercase keywords only. ASCII-insensitive also recognizes case variants. Identifier text stays exact. Unknown if unverified. Source stays local.`;
export function validateInput(input) {
  if (!keys(input, ['sourceId', 'title', 'context', 'reference', 'source']) || !word(input.sourceId)
    || !line(input.title, 40) || !line(input.context, 80) || !line(input.reference, 80)
    || typeof input.source !== 'string' || !input.source.isWellFormed() || input.source.length > LIMITS.sourceUnits) throw new Error('Supply source metadata, a documented language reference and at most 8192 well-formed UTF-16 source units.');
  const result = { sourceId: input.sourceId, title: input.title, context: input.context, reference: input.reference, source: input.source };
  if (Buffer.byteLength(JSON.stringify(result)) > LIMITS.inputBytes) throw new Error('Encoded source input exceeds 64 KiB.');
  if (promptFor(result).length > 500) throw new Error('Tokenization Question exceeds 500 UTF-16 units; shorten metadata.');
  return result;
}
export function validateConfig(config) {
  if (!keys(config, ['participant']) || !keys(config.participant, ['id', 'label']) || !isId(config.participant.id) || !line(config.participant.label, 60)) throw new Error('Config requires an exact language owner UUID and label.');
  return structuredClone(config);
}
export const itemsFor = input => { validateInput(input); return [{ id: 'tokenization' }]; };
export function requestFor(rawInput, config, itemId, attemptId) {
  const input = validateInput(rawInput); validateConfig(config);
  if (itemId !== 'tokenization' || !isId(attemptId)) throw new Error('Invalid tokenization selection or attempt.');
  const key = `tokenization-${attemptId}`;
  return { prompt: promptFor(input), context: `To ${config.participant.id}`,
    options: [{ value: 'sensitive', label: 'Case sensitive', style: 'default' }, { value: 'ascii-insensitive', label: 'ASCII-insensitive', style: 'default' }, { value: 'unknown', label: 'Unknown', style: 'default' }],
    responder_scope: 'direct', target_user_id: config.participant.id, ttl: TTL, correlation_id: key,
    data: { input_hash: hash(input), source_hash: hash(input.source), policy_hash: POLICY_HASH, item_id: itemId, attempt_id: attemptId }, idempotencyKey: key };
}
export function previewInput(rawInput, config) {
  const input = validateInput(rawInput), request = requestFor(input, config, 'tokenization', '01990000-0000-7000-8000-000000000001');
  const { correlation_id, idempotencyKey, data, ...question } = request;
  return { source: input, sourceHash: hash(input), policy: POLICY, policyHash: POLICY_HASH, question,
    note: 'Attempt UUID, correlation ID and input/source/policy hashes are added when the session creates its Question.' };
}
const letter = character => character !== undefined && /[A-Za-z_]/.test(character);
const digit = character => character !== undefined && /[0-9]/.test(character);
const space = character => character !== undefined && /[ \t\r\n]/.test(character);
function advance(text, lineNumber, column) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\r') { if (text[i + 1] === '\n') i++; lineNumber++; column = 1; }
    else if (text[i] === '\n') { lineNumber++; column = 1; }
    else column++;
  }
  return [lineNumber, column];
}
export function tokenizeSource(rawInput, mode) {
  const input = validateInput(rawInput);
  if (!modes.includes(mode)) throw new Error('Choose a documented keyword-case mode before tokenization.');
  const source = input.source, tokens = [], counts = { keyword: 0, identifier: 0, integer: 0, string: 0, operator: 0, whitespace: 0, comment: 0 };
  let offset = 0, lineNumber = 1, column = 1, error = null;
  const fail = (code, at, message) => {
    const [errorLine, errorColumn] = advance(source.slice(offset, at), lineNumber, column);
    error = { code, tokenStart: offset, offset: at, line: errorLine, column: errorColumn, message };
  };
  while (offset < source.length && error === null) {
    if (tokens.length === LIMITS.tokens) { fail('token_limit', offset, 'Token limit reached before the source ended.'); break; }
    const start = offset, character = source[start]; let end = start + 1, kind;
    if (space(character)) { while (space(source[end])) end++; kind = 'whitespace'; }
    else if (source.startsWith('//', start)) { end = start + 2; while (end < source.length && source[end] !== '\r' && source[end] !== '\n') {
      const code = source.charCodeAt(end); if (code !== 9 && (code < 32 || code > 126)) { fail('invalid_comment_character', end, 'Comments allow printable ASCII and tab only.'); break; } end++;
    } kind = 'comment'; }
    else if (letter(character)) {
      while (letter(source[end]) || digit(source[end])) end++;
      const lexeme = source.slice(start, end), candidate = mode === 'ascii-insensitive' ? lexeme.toLowerCase() : lexeme;
      kind = KEYWORDS.includes(candidate) ? 'keyword' : 'identifier';
    } else if (digit(character)) { while (digit(source[end])) end++; kind = 'integer'; }
    else if (character === '"') {
      kind = 'string'; let closed = false;
      while (end < source.length) {
        const current = source[end], code = source.charCodeAt(end);
        if (current === '"') { end++; closed = true; break; }
        if (current === '\\') {
          if (end + 1 >= source.length) { fail('unterminated_escape', end, 'Escape has no following character.'); break; }
          if (!['"', '\\', 'n', 'r', 't'].includes(source[end + 1])) { fail('invalid_escape', end, 'Only double quote, backslash, n, r and t may follow a backslash.'); break; }
          end += 2;
        } else if (code < 32 || code > 126) { fail('invalid_string_character', end, 'Strings allow printable ASCII and the documented escapes only.'); break; }
        else end++;
      }
      if (error === null && !closed) fail('unterminated_string', source.length, 'String has no closing double quote.');
    } else {
      const operator = OPERATORS.find(value => source.startsWith(value, start));
      if (operator) { end = start + operator.length; kind = 'operator'; }
      else fail('unexpected_character', start, 'No token begins with this source character.');
    }
    if (error !== null) break;
    const lexeme = source.slice(start, end), [endLine, endColumn] = advance(lexeme, lineNumber, column);
    tokens.push({ kind, lexeme, start, end, line: lineNumber, column, endLine, endColumn }); counts[kind]++;
    offset = end; lineNumber = endLine; column = endColumn;
  }
  return { mode, status: error === null ? 'complete' : 'lexical_error', tokens, counts, error,
    remainder: { start: offset, text: source.slice(offset) }, sourceHash: hash(input), textHash: hash(source), policyHash: POLICY_HASH,
    sourceChanged: false, executed: false };
}
export function tokenizationPlan(rawInput, choice) {
  const input = validateInput(rawInput);
  if (choice !== null && choice !== 'unknown' && !modes.includes(choice)) throw new Error('Supply a keyword-case mode, Unknown or a missing selection.');
  return { status: choice === null ? 'incomplete' : choice === 'unknown' ? 'unknown' : 'complete', analysis: choice === null || choice === 'unknown' ? null : tokenizeSource(input, choice) };
}

export function validateState(state, rawInput) {
  const input = validateInput(rawInput);
  if (!keys(state, ['version', 'inputHash', 'config', 'room', 'credentialHash', 'startedAt', 'attempts']) || state.version !== 1
    || state.inputHash !== hash(input) || typeof state.room !== 'string' || !ROOM.test(state.room)
    || typeof state.credentialHash !== 'string' || !/^[0-9a-f]{64}$(?![\s\S])/.test(state.credentialHash)
    || !Array.isArray(state.attempts) || state.attempts.length > itemsFor(input).length || iso(state.startedAt) !== state.startedAt) throw new Error('Invalid state or changed source. Restore the original input and configuration.');
  validateConfig(state.config);
  const items = itemsFor(input), ids = new Set(), questionIds = new Set(); let previous = state.startedAt, askerId;
  for (const [index, attempt] of state.attempts.entries()) {
    if (!keys(attempt, ['id', 'itemId', 'createdAt', 'request', 'questionId', 'status', 'observation']) || !isId(attempt.id) || ids.has(attempt.id)
      || attempt.itemId !== items[index].id || iso(attempt.createdAt) !== attempt.createdAt || attempt.createdAt < previous
      || hash(attempt.request) !== hash(requestFor(input, state.config, attempt.itemId, attempt.id))
      || !['creating', 'pending', 'answered', 'expired', 'cancelled', 'invalid_answer'].includes(attempt.status)) throw new Error('Invalid saved tokenization selection or order.');
    ids.add(attempt.id); previous = attempt.createdAt;
    if (attempt.status === 'creating') {
      if (attempt.questionId !== null || attempt.observation !== null) throw new Error('Invalid uncertain creation state.');
    } else {
      if (!isId(attempt.questionId) || questionIds.has(attempt.questionId)) throw new Error('Invalid or repeated Question ID.');
      questionIds.add(attempt.questionId); validateObservation(attempt.observation, attempt.status, attempt.request);
      if (attempt.observation.checkedAt < attempt.createdAt) throw new Error('Observation predates its saved creation intent.');
      previous = attempt.observation.checkedAt;
      if (Date.parse(attempt.observation.createdAt) < Date.parse(attempt.createdAt) - CLOCK_SKEW_MS) throw new Error('Question predates its saved creation intent.');
      if (askerId !== undefined && attempt.observation.askerId !== askerId) throw new Error('Questions belong to different asking registrations.');
      askerId = attempt.observation.askerId;
    }
    if (['creating', 'pending'].includes(attempt.status) && index !== state.attempts.length - 1) throw new Error('Only the last confirmation may have an active Question.');
  }
  return state;
}




export function report(state, rawInput) {
  const input = validateInput(rawInput); validateState(state, input);
  const attempt = state.attempts[0], answer = attempt?.observation?.answer;
  const answers = [{ itemId: 'tokenization', status: attempt?.status === 'creating' ? 'create_unknown' : attempt?.status ?? 'unasked',
    choice: answer?.value ?? null, label: answer?.label ?? null, questionId: attempt?.questionId ?? null, attemptId: attempt?.id ?? null,
    responderId: answer?.responderId ?? null, answeredAt: answer?.answeredAt ?? null, askerId: attempt?.observation?.askerId ?? null, observedAt: attempt?.observation?.checkedAt ?? null }];
  const calculation = tokenizationPlan(input, answers[0].choice);
  const status = ['create_unknown', 'pending'].includes(answers[0].status) ? answers[0].status : answers[0].status === 'unasked' ? 'ready' : calculation.status;
  return { version: 1, sourceId: input.sourceId, sourceHash: hash(input), source: input, policy: POLICY, policyHash: POLICY_HASH,
    participant: state.config.participant, room: state.room, configHash: hash(state.config), answers, ...calculation, status };
}

function validateObservation(observation, status, request) {
  if (!keys(observation, ['createdAt', 'expiresAt', 'checkedAt', 'askerId', 'resolvedAt', 'answer']) || !isId(observation.askerId)) throw new Error('Invalid saved observation.');
  for (const key of ['createdAt', 'expiresAt', 'checkedAt']) if (iso(observation[key]) !== observation[key]) throw new Error('Invalid saved timestamp.');
  const duration = Date.parse(observation.expiresAt) - Date.parse(observation.createdAt);
  if (duration < TTL * 1000 - 1000 || duration > TTL * 1000 + 1000) throw new Error('Question lifetime differs from the saved request.');
  const latest = Date.parse(observation.checkedAt) + CLOCK_SKEW_MS;
  if (Date.parse(observation.createdAt) > latest) throw new Error('Question creation is implausibly in the future. Check the local clock.');
  if (status === 'pending') {
    if (observation.resolvedAt !== null) throw new Error('Pending Question has a resolution timestamp.');
  } else if (iso(observation.resolvedAt) !== observation.resolvedAt || observation.resolvedAt < observation.createdAt
    || Date.parse(observation.resolvedAt) > latest
    || (status === 'expired' ? observation.resolvedAt < observation.expiresAt : observation.resolvedAt > observation.expiresAt)) throw new Error('Invalid Question resolution time.');
  if (status === 'answered') {
    const answer = observation.answer;
    if (!keys(answer, ['value', 'label', 'responderId', 'answeredAt']) || answer.responderId !== request.target_user_id
      || !request.options.some((option) => option.value === answer.value && option.label === answer.label)
      || iso(answer.answeredAt) !== answer.answeredAt || answer.answeredAt !== observation.resolvedAt
      || answer.answeredAt < observation.createdAt || answer.answeredAt > observation.expiresAt) throw new Error('Invalid saved tokenization selection evidence.');
  } else if (observation.answer !== null) throw new Error('Unanswered tokenization selections must not contain tokenization selection evidence.');
}

export function observeQuestion(q, request, questionId, room, checkedAt) {
  if (!isId(questionId) || q?.id !== questionId || q.kind !== 'question' || (q.is_handoff !== undefined && q.is_handoff !== false)
    || q.asker?.type !== 'agent' || !isId(q.asker?.id) || q.prompt !== request.prompt || q.context !== request.context
    || q.responder_scope !== 'direct' || q.target_user_id !== request.target_user_id || q.resolution_policy !== 'first'
    || (q.results !== undefined && q.results !== null) || q.text_input !== null || q.correlation_id !== request.correlation_id || q.reply_to !== null || hash(q.data) !== hash(request.data)
    || (q.room_code ?? q.room?.code) !== room || q.room_code !== undefined && q.room_code !== room
    || q.room !== undefined && q.room?.code !== room || !['pending', 'answered', 'expired', 'cancelled'].includes(q.state)
    || !Array.isArray(q.options) || q.options.length !== request.options.length
    || Array.from(q.options).some((option, index) => option?.value !== request.options[index].value || option?.label !== request.options[index].label
      || (option?.primary !== undefined && option.primary !== false) || (option?.destructive !== undefined && option.destructive !== false))) throw new Error('Question does not match the saved configuration, room, or reviewer.');
  const observation = { createdAt: iso(q.created_at), expiresAt: iso(q.expires_at), checkedAt: iso(checkedAt), askerId: q.asker.id,
    resolvedAt: q.resolved_at === null ? null : iso(q.resolved_at), answer: null };
  let status = q.state === 'answered' ? 'invalid_answer' : q.state;
  if (q.state !== 'answered' && q.answer !== null) throw new Error('Unresolved Question includes an unexpected answer.');
  if (q.state === 'answered') {
    const answer = q.answer;
    try {
      if (!answer || answer.text !== null || answer.responder?.id !== request.target_user_id
        || !request.options.some((option) => option.value === answer.value && option.label === answer.label)) throw new Error('Invalid answer.');
      observation.answer = { value: answer.value, label: answer.label, responderId: answer.responder.id, answeredAt: iso(answer.answered_at) };
      validateObservation(observation, 'answered', request); status = 'answered';
    } catch { observation.answer = null; }
  }
  validateObservation(observation, status, request);
  return { status, observation };
}

export function assertParticipantRoom(rooms, room, participantId) {
  if (!Array.isArray(rooms) || rooms.length > 1000) throw new Error('Invalid room inventory.');
  const matches = rooms.filter((item) => item?.invite_code === room), selected = matches[0];
  if (matches.length !== 1 || selected.type !== 'standard' || selected.is_public !== false || !Array.isArray(selected.members)
    || selected.members.length > 1000 || !selected.members.some((member) => member?.user_id === participantId)) throw new Error('Use a granted standard private room containing the named participant.');
}
