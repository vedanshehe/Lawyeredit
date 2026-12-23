import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import bcrypt from 'bcryptjs';
import { createApp } from '../api/app.ts';
import { snapshot } from '../api/backup.ts';
import { importLegacy } from '../api/import-legacy.ts';

async function setup(t: TestContext, db = new DatabaseSync(':memory:')) {
  const server = createApp(db, { seed: false }).listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolve => server.close(() => { db.close(); resolve(); })));
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const { port } = address;
  async function request(path: string, status: number, method = 'GET', body?: unknown, cookie?: string, extra?: HeadersInit) {
    const headers = new Headers(extra);
    if (cookie) headers.set('Cookie', cookie);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    const response = await fetch('http://127.0.0.1:' + port + '/api' + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(response.status, status, method + ' ' + path);
    return { payload: status === 204 ? undefined : await response.json(), cookie: response.headers.get('set-cookie') };
  }
  return { request };
}

test('debates, threads, account permissions, bookmarks and application privacy', async t => {
  const { request } = await setup(t);
  const register = async (username: string) => {
    const data = { username, email: username + '@example.com', password: 'test password 123' };
    const result = await request('/register', 201, 'POST', data);
    assert.match(result.cookie ?? '', /HttpOnly.*SameSite=Lax/);
    return { cookie: result.cookie!.split(';')[0], data, id: result.payload.id };
  };
  await request('/health', 200);
  await request('/applications', 401);
  const owner = await register('Alice');
  const other = await register('Bobby');
  await request('/register', 409, 'POST', owner.data);
  await request('/login', 401, 'POST', { ...owner.data, password: 'wrong password' });
  assert.equal((await request('/session', 200, 'GET', undefined, owner.cookie)).payload.id, owner.id);

  const model = { title: 'A test motion', body: 'Opening remarks.', topic: 'Engineering' };
  await request('/debates', 401, 'POST', model);
  const { payload: debate } = await request('/debates', 201, 'POST', model, owner.cookie);
  const { payload: otherDebate } = await request('/debates', 201, 'POST', { ...model, title: 'Another motion' }, other.cookie);
  const thread = '/debates/' + debate.id;
  const { payload: argument } = await request(thread + '/arguments', 201, 'POST', { body: 'I agree', stance: 'For' }, owner.cookie);
  await request('/debates/' + otherDebate.id + '/arguments', 400, 'POST', { body: 'Wrong thread', stance: 'Question', parentId: argument.id }, other.cookie);
  await request(thread + '/arguments', 201, 'POST', { body: 'Why?', stance: 'Question', parentId: argument.id }, other.cookie);
  await request(thread + '/vote', 204, 'PUT', { value: 1 }, other.cookie);
  await request(thread + '/vote', 204, 'PUT', { value: 1 }, other.cookie);
  await request(thread + '/saved', 204, 'PUT', { saved: true }, other.cookie);

  const detail = (await request(thread, 200, 'GET', undefined, other.cookie)).payload;
  assert.equal(detail.debate.score, 1);
  assert.equal(detail.debate.argumentCount, 2);
  assert.equal(detail.arguments[1].parentId, argument.id);
  assert.equal((await request('/debates?saved=1&q=A+test&topic=Engineering', 200, 'GET', undefined, other.cookie)).payload.items.length, 1);
  assert.equal((await request('/debates?saved=1', 200, 'GET', undefined, owner.cookie)).payload.items.length, 0);
  await request(thread, 404, 'DELETE', undefined, other.cookie);

  const record = { company: 'Example Co', role: 'SDE Intern', stage: 'Applied', link: '', deadline: '2027-02-01', notes: 'Private note' };
  await request('/applications', 400, 'POST', { ...record, link: 'javascript:alert(1)' }, owner.cookie);
  const { payload: application } = await request('/applications', 201, 'POST', record, owner.cookie);
  const recordPath = '/applications/' + application.id;
  assert.deepEqual((await request('/applications', 200, 'GET', undefined, other.cookie)).payload, []);
  await request(recordPath, 404, 'PUT', record, other.cookie);
  await request(recordPath, 404, 'DELETE', undefined, other.cookie);
  await request(recordPath, 204, 'PUT', { ...record, stage: 'Interviewing' }, owner.cookie);
  assert.equal((await request('/applications', 200, 'GET', undefined, owner.cookie)).payload[0].stage, 'Interviewing');
  await request(recordPath, 204, 'DELETE', undefined, owner.cookie);
  await request(thread, 204, 'DELETE', undefined, owner.cookie);
  await request(thread, 404);
  await request('/logout', 204, 'POST', undefined, owner.cookie);
  await request('/applications', 401, 'GET', undefined, owner.cookie);
});

test('cross-origin writes leave the current session intact', async t => {
  const { request } = await setup(t);
  const account = await request('/register', 201, 'POST', {
    username: 'Test User', email: 'csrf@example.com', password: 'test password 123',
  });
  const cookie = account.cookie!.split(';')[0];
  await request('/logout', 403, 'POST', undefined, cookie, { Origin: 'https://elsewhere.example' });
  await request('/logout', 403, 'POST', undefined, cookie, { 'Sec-Fetch-Site': 'same-site' });
  assert.equal((await request('/session', 200, 'GET', undefined, cookie)).payload.username, 'Test User');
});

test('online backup restores committed WAL data and preserves existing backups', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lawyeredit-backup-'));
  const source = join(dir, 'active.sqlite');
  const destination = join(dir, 'backup.sqlite');
  const db = new DatabaseSync(source);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  createApp(db, { seed: true });
  await snapshot(source, destination);
  db.exec('DELETE FROM debates');
  await assert.rejects(snapshot(source, destination), { code: 'EEXIST' });
  const restored = new DatabaseSync(destination, { readOnly: true });
  try { assert.equal(restored.prepare('SELECT count(*) AS count FROM debates').get()?.count, 4); }
  finally { restored.close(); }
});

test('legacy exports retain authors, reply parents, and working passwords', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lawyeredit-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(':memory:');
  const { request } = await setup(t, db);
  const id = (n: number) => n.toString().padStart(24, '0');
  const author = id(1), post = id(2), parent = id(3), child = id(4);
  const time = '2026-01-11T00:00:00.000Z';
  const email = 'legacy@example.com', password = 'oldone';
  const write = (name: string, items: object[]) => writeFileSync(join(dir, name + '.json'), JSON.stringify(items));
  write('users', [{ _id: { $oid: author }, username: 'Legacy', email, password: await bcrypt.hash(password, 4) }]);
  write('posts', [{ _id: post, author, title: 'Old debate', body: 'Old opening', createdAt: { $date: time } }]);
  write('replies', [
    { _id: child, author, post, parentReply: parent, replytext: 'Second', createdAt: time },
    { _id: parent, author, post, replytext: 'First', createdAt: time },
  ]);
  assert.deepEqual(importLegacy(db, dir), { users: 1, debates: 1, arguments: 2 });
  assert.throws(() => importLegacy(db, dir), /already imported/);
  const result = (await request('/debates/1', 200)).payload;
  assert.equal(result.debate.author, 'Legacy');
  assert.equal(result.arguments[0].parentId, result.arguments[1].id);
  await request('/login', 200, 'POST', { email, password });
  assert.match(String(db.prepare('SELECT password FROM users').get()?.password), /^[0-9a-f]{32}:/);
  await request('/login', 200, 'POST', { email, password });
});
