import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { createApp } from './app.ts';

const filename = process.env.DB_PATH === ':memory:' ? ':memory:' : resolve(process.env.DB_PATH ?? 'data/lawyeredit.sqlite');
if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
const database = new DatabaseSync(filename);
const app = createApp(database, {
  seed: process.env.SEED_DEBATES !== '0',
  secureCookies: process.env.SECURE_COOKIES === '1',
});
const dist = resolve('dist');
app.use(express.static(dist));
app.get('/', (_req, res) => res.sendFile(resolve(dist, 'index.html')));
const port = Number(process.env.PORT ?? 5000);
app.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log('Lawyeredit listening on port ' + port));
