import test from 'node:test';
import assert from 'node:assert/strict';
import { maskKey, parseEnvApiKeys } from '../src/config.js';
import { parsePrefixCommand } from '../src/commands.js';

test('maskKey hides all characters except the last 4', () => {
  assert.equal(maskKey('AIzaSyExampleKey1234'), '...1234');
  assert.equal(maskKey('abc'), '****');
  assert.equal(maskKey(''), '****');
});

test('parseEnvApiKeys supports labeled and unlabeled GEMINI_API_KEYS', () => {
  const keys = parseEnvApiKeys({
    GEMINI_API_KEYS: 'Utama:AIzaSyKeyOne1111,AIzaSyKeyTwo2222',
  });
  assert.equal(keys.length, 2);
  assert.equal(keys[0].label, 'Utama');
  assert.equal(keys[0].key, 'AIzaSyKeyOne1111');
  assert.equal(keys[1].label, 'Project-2');
  assert.equal(keys[1].key, 'AIzaSyKeyTwo2222');
});

test('parseEnvApiKeys falls back to numbered GEMINI_API_KEY_1..N', () => {
  const keys = parseEnvApiKeys({
    GEMINI_API_KEY_1: 'AIzaSyFirst1111',
    GEMINI_API_KEY_2: 'AIzaSySecond2222',
  });
  assert.equal(keys.length, 2);
  assert.equal(keys[0].label, 'Project-1');
  assert.equal(keys[1].label, 'Project-2');
});

test('parsePrefixCommand parses ak commands and ignores non-matching text', () => {
  assert.deepEqual(parsePrefixCommand('ak join', 'ak'), {
    command: 'join',
    args: [],
    rawArgs: '',
  });
  assert.deepEqual(parsePrefixCommand('AK persona Custom Jawab singkat', 'ak'), {
    command: 'persona',
    args: ['Custom', 'Jawab', 'singkat'],
    rawArgs: 'Custom Jawab singkat',
  });
  assert.deepEqual(parsePrefixCommand('ak', 'ak'), {
    command: 'help',
    args: [],
    rawArgs: '',
  });
  assert.equal(parsePrefixCommand('akun baru', 'ak'), null);
  assert.equal(parsePrefixCommand('halo bot', 'ak'), null);
});
