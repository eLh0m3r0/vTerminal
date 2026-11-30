import { describe, expect, it } from 'vitest';
import {
  cleanText,
  isProgramStatusProbe,
  parseOsc777,
  parseOsc9,
  parseOsc99,
  parseProgramStatus,
} from '@shared/agents/signals';
import {
  agentDisplayName,
  agentFromApp,
  canonicalProcessName,
  isInterpreter,
  matchAgent,
} from '@shared/agents/names';
import { b64, loadFixture, scan } from './replay';

describe('program status protocol (OSC 7501)', () => {
  it('recognises the probe', () => {
    expect(isProgramStatusProbe('?')).toBe(true);
    expect(isProgramStatusProbe('state=idle')).toBe(false);
    expect(parseProgramStatus('?')).toBeNull();
  });

  it('parses states with app, kind, id and base64 text', () => {
    expect(parseProgramStatus('state=working:app=claude-code')).toEqual({
      kind: 'status',
      state: 'working',
      app: 'claude-code',
    });
    expect(
      parseProgramStatus(
        `state=blocked:app=claude-code:kind=permission:progress=40:msg=${b64('Allow Bash(ls)?')}`,
      ),
    ).toEqual({
      kind: 'status',
      state: 'blocked',
      app: 'claude-code',
      reason: 'permission',
      message: 'Allow Bash(ls)?',
    });
    expect(parseProgramStatus('state=clear:id=task-1')).toEqual({
      kind: 'status',
      state: 'clear',
      subId: 'task-1',
    });
    expect(parseProgramStatus(`state=done:app=claude-code:title=${b64('Refactor ✓')}`)).toEqual({
      kind: 'status',
      state: 'done',
      app: 'claude-code',
      message: 'Refactor ✓',
    });
  });

  it('rejects unknown states and ignores hostile fields', () => {
    expect(parseProgramStatus('state=exploded:app=x')).toBeNull();
    expect(parseProgramStatus('app=claude-code')).toBeNull();
    expect(parseProgramStatus('x'.repeat(9000))).toBeNull();
    expect(parseProgramStatus('state=idle:app=$(rm -rf):kind=../../x')).toEqual({
      kind: 'status',
      state: 'idle',
    });
    const message = parseProgramStatus(`state=error:msg=${b64('a\x1b[31mb\u0007c')}`);
    expect(message).toEqual({ kind: 'status', state: 'error', message: 'a [31mb c' });
    expect(parseProgramStatus('state=error:msg=%%%not-base64')).toEqual({
      kind: 'status',
      state: 'error',
    });
  });
});

describe('notification sequences', () => {
  it('OSC 9: notifications vs ConEmu progress and commands', () => {
    expect(parseOsc9('Build finished')).toEqual({ kind: 'notify', body: 'Build finished' });
    expect(parseOsc9('4;3;')).toEqual({ kind: 'progress', state: 'busy' });
    expect(parseOsc9('4;1;50')).toEqual({ kind: 'progress', state: 'set' });
    expect(parseOsc9('4;0;')).toEqual({ kind: 'progress', state: 'clear' });
    expect(parseOsc9('4;9;')).toBeNull();
    expect(parseOsc9('9;/Users/me')).toBeNull();
    expect(parseOsc9('')).toBeNull();
    expect(parseOsc9('42 files changed')).toEqual({ kind: 'notify', body: '42 files changed' });
  });

  it('OSC 777 notify', () => {
    expect(parseOsc777('notify;Codex;Approval needed; really')).toEqual({
      kind: 'notify',
      title: 'Codex',
      body: 'Approval needed; really',
    });
    expect(parseOsc777('preexec')).toBeNull();
    expect(parseOsc777('notify;;')).toBeNull();
  });

  it('OSC 99 (kitty), chunked and base64', () => {
    expect(parseOsc99('i=1:d=0;Hello')).toBeNull();
    expect(parseOsc99('i=1;Hello')).toEqual({ kind: 'notify', title: 'Hello' });
    expect(parseOsc99(`i=1:p=body:e=1;${b64('Body ✓')}`)).toEqual({
      kind: 'notify',
      body: 'Body ✓',
    });
    expect(parseOsc99('i=1:p=icon;abc')).toBeNull();
    expect(parseOsc99('no-semicolon')).toBeNull();
  });

  it('cleans and limits text', () => {
    expect(cleanText('  a\nb\tc  ')).toBe('a b c');
    expect(cleanText('x'.repeat(400))).toHaveLength(300);
  });
});

describe('agent names', () => {
  it('canonicalises process names seen on macOS', () => {
    expect(canonicalProcessName('claude.exe')).toBe('claude');
    expect(canonicalProcessName('-zsh')).toBe('zsh');
    expect(canonicalProcessName('/opt/homebrew/bin/Codex')).toBe('codex');
    expect(matchAgent('claude.exe', ['claude', 'codex'])).toBe('claude');
    expect(matchAgent('claude-helper', ['claude'])).toBeNull();
    expect(matchAgent(null, ['claude'])).toBeNull();
    expect(matchAgent('aider', ['Aider '])).toBe('aider');
  });

  it('knows interpreters and protocol app ids', () => {
    expect(isInterpreter('node')).toBe(true);
    expect(isInterpreter('python3.12')).toBe(true);
    expect(isInterpreter('codex')).toBe(false);
    expect(agentFromApp('claude-code')).toBe('claude');
    expect(agentFromApp('gemini')).toBe('gemini');
    expect(agentFromApp(undefined)).toBeNull();
    expect(agentDisplayName('claude')).toBe('Claude');
    expect(agentDisplayName('mytool')).toBe('mytool');
  });
});

describe('real captures', () => {
  it('claude 2.1.321 probes OSC 7501 and reports state=clear on exit when answered', () => {
    const fixture = loadFixture('claude-2.1.321-trust-prompt.json');
    const text = fixture.chunks.map((c) => Buffer.from(c.data, 'base64').toString()).join('');
    expect(text).toContain('\x1b]7501;?\x07');
    expect(scan(text)).toEqual([{ signal: { kind: 'status', state: 'clear' } }]);
  });

  it('claude without an answer and codex emit no status or notification sequences', () => {
    for (const name of [
      'claude-2.1.321-no-status-protocol.json',
      'codex-0.155.1-update-prompt.json',
    ]) {
      const fixture = loadFixture(name);
      const text = fixture.chunks.map((c) => Buffer.from(c.data, 'base64').toString()).join('');
      expect(scan(text)).toEqual([]);
    }
  });
});
