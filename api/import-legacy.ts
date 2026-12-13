import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { createApp } from './app.ts';

const mongoId = z.union([z.string(), z.object({ $oid: z.string() }).transform(id => id.$oid)])
  .pipe(z.string().regex(/^[a-f0-9]{24}$/i).transform(id => id.toLowerCase()));
const timestamp = z.union([z.string(), z.object({ $date: z.string() }).transform(date => date.$date)])
  .pipe(z.iso.datetime({ offset: true })).transform(date => new Date(date).toISOString().slice(0, 19).replace('T', ' '));
const schemas = {
  users: z.array(z.object({
    _id: mongoId, username: z.string().min(1), email: z.email().transform(email => email.toLowerCase()),
    password: z.string().regex(/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/),
  })),
  posts: z.array(z.object({ _id: mongoId, author: mongoId, title: z.string(), body: z.string(), createdAt: timestamp })),
  replies: z.array(z.object({
    _id: mongoId, author: mongoId, post: mongoId, parentReply: mongoId.nullish(), replytext: z.string(), createdAt: timestamp,
  })),
};

export function importLegacy(db: DatabaseSync, folder: string) {
  const read = (name: string): unknown => JSON.parse(readFileSync(resolve(folder, name + '.json'), 'utf8').replace(/^\uFEFF/, ''));
  const users = schemas.users.parse(read('users'));
  const posts = schemas.posts.parse(read('posts'));
  const replies = schemas.replies.parse(read('replies'));
  createApp(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('CREATE TABLE IF NOT EXISTS legacy_imports (name TEXT PRIMARY KEY)');
    if (db.prepare("SELECT 1 FROM legacy_imports WHERE name='mongo-v1'").get()) {
      throw new Error('A legacy export was already imported into this database.');
    }
    const accountIds = new Map<string, number>();
    const postIds = new Map<string, number>();
    const replyIds = new Map<string, number>();
    const insertUser = db.prepare('INSERT INTO users(username,email,password) VALUES (?,?,?)');
    const insertPost = db.prepare("INSERT INTO debates(uid,title,body,topic,created) VALUES (?,?,?,'Public policy',?)");
    const insertReply = db.prepare("INSERT INTO arguments(debate,uid,parent,body,stance,created) VALUES (?,?,NULL,?,'Question',?)");
    const parentUpdate = db.prepare('UPDATE arguments SET parent=? WHERE id=?');
    function keep(map: Map<string, number>, oldId: string, newId: number | bigint) {
      if (map.has(oldId)) throw new Error('Duplicate legacy ID ' + oldId);
      map.set(oldId, Number(newId));
    }
    function find(map: Map<string, number>, oldId: string) {
      const id = map.get(oldId);
      if (id === undefined) throw new Error('Missing legacy reference ' + oldId);
      return id;
    }
    for (const user of users) keep(accountIds, user._id, insertUser.run(user.username, user.email, user.password).lastInsertRowid);
    for (const post of posts) keep(postIds, post._id, insertPost.run(find(accountIds, post.author), post.title, post.body, post.createdAt).lastInsertRowid);
    const parentLinks = new Map(replies.map(reply => [reply._id, reply.parentReply]));
    for (const reply of replies) keep(replyIds, reply._id, insertReply.run(find(postIds, reply.post), find(accountIds, reply.author), reply.replytext, reply.createdAt).lastInsertRowid);
    const checked = new Set<string>();
    for (const reply of replies) {
      if (!reply.parentReply) continue;
      const trail = new Set<string>();
      for (let cursor: string | null | undefined = reply._id; cursor && !checked.has(cursor); cursor = parentLinks.get(cursor)) {
        if (trail.has(cursor)) throw new Error('Cyclic legacy thread containing ' + cursor);
        trail.add(cursor);
      }
      for (const item of trail) checked.add(item);
      parentUpdate.run(find(replyIds, reply.parentReply), find(replyIds, reply._id));
    }
    db.prepare('INSERT INTO legacy_imports VALUES (?)').run('mongo-v1');
    db.exec('COMMIT');
    return { users: users.length, debates: posts.length, arguments: replies.length };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (!folder) throw new Error('Pass the folder containing users.json, posts.json, and replies.json.');
  const destination = resolve(process.env.DB_PATH ?? 'data/lawyeredit.sqlite');
  mkdirSync(dirname(destination), { recursive: true });
  const db = new DatabaseSync(destination);
  try { console.log(importLegacy(db, folder)); }
  finally { db.close(); }
}
