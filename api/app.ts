import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import express, { type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import bcrypt from 'bcryptjs';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { topics, stances, stages, type User } from '../shared.ts';

const derive = promisify(scrypt);
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const week = 7 * 24 * 60 * 60 * 1000;
const idSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const text = (max: number) => z.string().trim().min(1).max(max);
const credentials = z.object({ email: z.email().max(254).transform(email => email.toLowerCase()), password: z.string().min(1).max(128) });
const application = z.object({
  company: text(100), role: text(120), stage: z.enum(stages),
  link: z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(2048)]),
  deadline: z.union([z.literal(''), z.iso.date()]), notes: z.string().trim().max(2000),
});

export function createApp(db: DatabaseSync, { secureCookies = false, seed = false, publicOrigin, trustProxy = false }: {
  secureCookies?: boolean; seed?: boolean; publicOrigin?: string; trustProxy?: false | number;
} = {}) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES users(id), expiry INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS debates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL,
      body TEXT NOT NULL, topic TEXT NOT NULL, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS arguments (
      id INTEGER PRIMARY KEY, debate INTEGER NOT NULL REFERENCES debates(id) ON DELETE CASCADE,
      uid INTEGER NOT NULL REFERENCES users(id), parent INTEGER, body TEXT NOT NULL,
      stance TEXT NOT NULL, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(id, debate), FOREIGN KEY(parent, debate) REFERENCES arguments(id, debate) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS votes (
      debate INTEGER NOT NULL REFERENCES debates(id) ON DELETE CASCADE, uid INTEGER NOT NULL REFERENCES users(id),
      value INTEGER NOT NULL CHECK(value IN (-1,1)), PRIMARY KEY(debate, uid)
    );
    CREATE TABLE IF NOT EXISTS saved (
      debate INTEGER NOT NULL REFERENCES debates(id) ON DELETE CASCADE, uid INTEGER NOT NULL REFERENCES users(id),
      PRIMARY KEY(debate, uid)
    );
    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL REFERENCES users(id), company TEXT NOT NULL,
      role TEXT NOT NULL, stage TEXT NOT NULL, link TEXT NOT NULL, deadline TEXT NOT NULL, notes TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS arguments_by_debate ON arguments(debate);
    CREATE INDEX IF NOT EXISTS applications_by_user ON applications(uid);
  `);
  if (seed) seedDebates(db);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } }));
  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const fetchSite = req.get('Sec-Fetch-Site');
    const origin = req.get('Origin');
    const expectedOrigin = publicOrigin ?? `${req.protocol}://${req.get('Host')}`;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
        (fetchSite === 'cross-site' || fetchSite === 'same-site' || (origin && origin !== expectedOrigin))) {
      res.status(403).json({ error: 'Cross-site writes are blocked.' });
      return;
    }
    next();
  });
  api.use(express.json({ limit: '24kb' }));

  const cookieOptions = { httpOnly: true, sameSite: 'lax' as const, secure: secureCookies, path: '/api' };
  const token = (req: Request) => /(?:^|;\s*)lawyeredit=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
  const user = (req: Request) => {
    const value = token(req);
    if (!value) return undefined;
    return db.prepare('SELECT users.id, username FROM sessions JOIN users ON uid=users.id WHERE token=? AND expiry>?')
      .get(digest(value), Date.now()) as User | undefined;
  };
  function signIn(req: Request, res: Response, account: User, status = 200) {
    const previous = token(req);
    if (previous) db.prepare('DELETE FROM sessions WHERE token=?').run(digest(previous));
    db.prepare('DELETE FROM sessions WHERE expiry<=?').run(Date.now());
    const value = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(value), account.id, Date.now() + week);
    res.cookie('lawyeredit', value, { ...cookieOptions, maxAge: week }).status(status).json(account);
  }
  function requireUser(req: Request, res: Response, next: NextFunction) {
    const account = user(req);
    if (!account) return res.status(401).json({ error: 'Sign in to continue.' });
    res.locals.account = account;
    next();
  }
  const authLimit = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 25,
    message: { error: 'Too many sign-in attempts. Try again later.' },
  });
  api.get('/health', (_req, res) => { db.prepare('SELECT 1').get(); res.json({ status: 'ok' }); });
  api.get('/session', (req, res) => res.json(user(req) ?? null));
  api.post('/register', authLimit, async (req, res) => {
    const input = credentials.extend({ username: z.string().trim().min(3).max(30), password: z.string().min(8).max(128) }).parse(req.body);
    const salt = randomBytes(16).toString('hex');
    const key = await derive(input.password, salt, 64) as Buffer;
    const result = db.prepare('INSERT INTO users(username,email,password) VALUES (?,?,?) ON CONFLICT(email) DO NOTHING')
      .run(input.username, input.email, salt + ':' + key.toString('hex'));
    if (!result.changes) return res.status(409).json({ error: 'That email is already in use.' });
    signIn(req, res, { id: Number(result.lastInsertRowid), username: input.username }, 201);
  });
  api.post('/login', authLimit, async (req, res) => {
    const input = credentials.parse(req.body);
    const account = db.prepare('SELECT id, username, password FROM users WHERE email=?').get(input.email) as (User & { password: string }) | undefined;
    if (account?.password.startsWith('$2')) {
      if (!await bcrypt.compare(input.password, account.password)) {
        return res.status(401).json({ error: 'Email or password is incorrect.' });
      }
      const salt = randomBytes(16).toString('hex');
      const key = await derive(input.password, salt, 64) as Buffer;
      db.prepare('UPDATE users SET password=? WHERE id=? AND password=?').run(salt + ':' + key.toString('hex'), account.id, account.password);
      return signIn(req, res, { id: account.id, username: account.username });
    }
    const [salt, stored] = (account?.password || '00000000000000000000000000000000:' + '00'.repeat(64)).split(':');
    const key = await derive(input.password, salt, 64) as Buffer;
    if (!timingSafeEqual(key, Buffer.from(stored, 'hex')) || !account) {
      return res.status(401).json({ error: 'Email or password is incorrect.' });
    }
    signIn(req, res, { id: account.id, username: account.username });
  });
  api.post('/logout', (req, res) => {
    const value = token(req);
    if (value) db.prepare('DELETE FROM sessions WHERE token=?').run(digest(value));
    res.clearCookie('lawyeredit', cookieOptions).sendStatus(204);
  });

  const debateSelect = `SELECT d.id, d.uid AS authorId, d.title, d.body, d.topic, d.created AS createdAt, u.username AS author,
    COALESCE((SELECT SUM(value) FROM votes WHERE debate=d.id), 0) AS score,
    (SELECT COUNT(*) FROM arguments WHERE debate=d.id) AS argumentCount,
    EXISTS(SELECT 1 FROM saved WHERE debate=d.id AND uid=$uid) AS saved,
    COALESCE((SELECT value FROM votes WHERE debate=d.id AND uid=$uid), 0) AS vote
    FROM debates d JOIN users u ON u.id=d.uid`;
  api.get('/debates', (req, res) => {
    const query = z.object({
      q: z.string().trim().max(150).default(''), topic: z.enum(topics).optional(),
      sort: z.enum(['top', 'new']).default('top'), saved: z.literal('1').optional(),
      page: z.coerce.number().int().min(1).max(100000).default(1),
    }).parse(req.query);
    const uid = user(req)?.id ?? 0;
    const order = query.sort === 'top' ? 'score DESC, argumentCount DESC, d.id DESC' : 'd.id DESC';
    const rows = db.prepare(`${debateSelect} WHERE ($topic IS NULL OR d.topic=$topic)
      AND (instr(lower(d.title),lower($q))>0 OR instr(lower(d.body),lower($q))>0)
      AND ($saved=0 OR EXISTS(SELECT 1 FROM saved WHERE debate=d.id AND uid=$uid))
      ORDER BY ${order} LIMIT 21 OFFSET $offset`)
      .all({ $uid: uid, $topic: query.topic ?? null, $q: query.q, $saved: query.saved ? 1 : 0, $offset: (query.page - 1) * 20 });
    res.json({ items: rows.slice(0, 20), more: rows.length > 20 });
  });
  api.get('/debates/:id', (req, res) => {
    const id = idSchema.parse(req.params.id);
    const debate = db.prepare(debateSelect + ' WHERE d.id=$id').get({ $uid: user(req)?.id ?? 0, $id: id });
    if (!debate) return res.status(404).json({ error: 'Debate not found.' });
    const args = db.prepare(`SELECT a.id, a.body, a.stance, a.parent AS parentId, a.created AS createdAt,
      u.username AS author FROM arguments a JOIN users u ON u.id=a.uid WHERE debate=? ORDER BY a.id`).all(id);
    res.json({ debate, arguments: args });
  });
  api.post('/debates', requireUser, (req, res) => {
    const input = z.object({ title: text(140), body: text(4000), topic: z.enum(topics) }).parse(req.body);
    const result = db.prepare('INSERT INTO debates(uid,title,body,topic) VALUES (?,?,?,?)')
      .run(res.locals.account.id, input.title, input.body, input.topic);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  });
  api.delete('/debates/:id', requireUser, (req, res) => {
    const id = idSchema.parse(req.params.id);
    const result = db.prepare('DELETE FROM debates WHERE id=? AND uid=?').run(id, res.locals.account.id);
    if (!result.changes) return res.status(404).json({ error: 'Debate not found.' });
    res.sendStatus(204);
  });
  api.post('/debates/:id/arguments', requireUser, (req, res) => {
    const id = idSchema.parse(req.params.id);
    const arg = z.object({ body: text(2000), stance: z.enum(stances), parentId: idSchema.nullish() }).parse(req.body);
    if (!db.prepare('SELECT 1 FROM debates WHERE id=?').get(id)) return res.status(404).json({ error: 'Debate not found.' });
    if (arg.parentId) {
      const depth = db.prepare(`WITH RECURSIVE ancestors(id,parent) AS (
        SELECT id,parent FROM arguments WHERE id=? AND debate=?
        UNION ALL SELECT a.id,a.parent FROM arguments a JOIN ancestors b ON a.id=b.parent
      ) SELECT count(*) AS depth FROM ancestors`).get(arg.parentId, id)?.depth as number;
      if (!depth) return res.status(400).json({ error: 'The parent argument must belong to this debate.' });
      if (depth >= 5) return res.status(400).json({ error: 'This thread has reached its reply depth limit.' });
    }
    const result = db.prepare('INSERT INTO arguments(debate,uid,parent,body,stance) VALUES (?,?,?,?,?)')
      .run(id, res.locals.account.id, arg.parentId ?? null, arg.body, arg.stance);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  });
  api.put('/debates/:id/vote', requireUser, (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { value } = z.object({ value: z.union([z.literal(-1), z.literal(0), z.literal(1)]) }).parse(req.body);
    if (!db.prepare('SELECT 1 FROM debates WHERE id=?').get(id)) return res.status(404).json({ error: 'Debate not found.' });
    const uid = res.locals.account.id;
    if (value) db.prepare('INSERT INTO votes VALUES (?,?,?) ON CONFLICT(debate,uid) DO UPDATE SET value=excluded.value').run(id, uid, value);
    else db.prepare('DELETE FROM votes WHERE debate=? AND uid=?').run(id, uid);
    res.sendStatus(204);
  });
  api.put('/debates/:id/saved', requireUser, (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { saved } = z.object({ saved: z.boolean() }).parse(req.body);
    if (!db.prepare('SELECT 1 FROM debates WHERE id=?').get(id)) return res.status(404).json({ error: 'Debate not found.' });
    const uid = res.locals.account.id;
    if (saved) db.prepare('INSERT INTO saved VALUES (?,?) ON CONFLICT DO NOTHING').run(id, uid);
    else db.prepare('DELETE FROM saved WHERE debate=? AND uid=?').run(id, uid);
    res.sendStatus(204);
  });

  api.use('/applications', requireUser);
  api.get('/applications', (_req, res) => {
    res.json(db.prepare('SELECT id,company,role,stage,link,deadline,notes FROM applications WHERE uid=? ORDER BY deadline=\'\', deadline, id DESC')
      .all(res.locals.account.id));
  });
  api.post('/applications', (req, res) => {
    const { company, role, stage, link, deadline, notes } = application.parse(req.body);
    const result = db.prepare('INSERT INTO applications(uid,company,role,stage,link,deadline,notes) VALUES (?,?,?,?,?,?,?)')
      .run(res.locals.account.id, company, role, stage, link, deadline, notes);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  });
  api.put('/applications/:id', (req, res) => {
    const { company, role, stage, link, deadline, notes } = application.parse(req.body);
    const result = db.prepare('UPDATE applications SET company=?,role=?,stage=?,link=?,deadline=?,notes=? WHERE id=? AND uid=?')
      .run(company, role, stage, link, deadline, notes, idSchema.parse(req.params.id), res.locals.account.id);
    if (!result.changes) return res.status(404).json({ error: 'Application not found.' });
    res.sendStatus(204);
  });
  api.delete('/applications/:id', (req, res) => {
    const result = db.prepare('DELETE FROM applications WHERE id=? AND uid=?')
      .run(idSchema.parse(req.params.id), res.locals.account.id);
    if (!result.changes) return res.status(404).json({ error: 'Application not found.' });
    res.sendStatus(204);
  });

  api.use((_req, res) => res.status(404).json({ error: 'Endpoint not found.' }));
  api.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      return res.status(400).json({ error: [issue.path.join('.'), issue.message].filter(Boolean).join(': ') });
    }
    const status = (error as { status?: number })?.status;
    if (status === 400 || status === 413) {
      return res.status(status).json({ error: status === 413 ? 'Request is too large.' : 'Invalid request body.' });
    }
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Try again.' });
  });
  return app;
}

function seedDebates(db: DatabaseSync) {
  const prompts = [
    ['Should junior engineers use AI in technical interviews?', 'Some companies let candidates use the same tools they would have on the job. Others say they need to see how candidates reason through unfamiliar problems. What would a fair interview measure?', 'Engineering'],
    ['Should engineering internships require an open-source contribution?', 'An open-source pull request can make your work easy to review. It can also take time and mentorship that some students cannot access. Should hiring teams expect one?', 'Workplace'],
    ['Should employers publish salary ranges for every internship?', 'Candidates often invest hours before finding out whether a role is financially viable. How specific should pay disclosures be for roles that can be based in several cities?', 'Public policy'],
    ['Can a portfolio project replace a coding assessment?', 'A project shows what a candidate chose to build and how they explain trade-offs. An assessment gives everyone a common task. When does one give a hiring team enough evidence?', 'Technology'],
  ];
  db.exec('BEGIN IMMEDIATE');
  try {
    const author = db.prepare("INSERT INTO users(username,email,password) VALUES ('Editorial Desk','editorial@lawyeredit.invalid','') ON CONFLICT(email) DO NOTHING RETURNING id").get();
    if (author) {
      const add = db.prepare('INSERT INTO debates(uid,title,body,topic) VALUES (?,?,?,?)');
      const ids = prompts.map(prompt => Number(add.run(Number(author.id), ...prompt).lastInsertRowid));
      const reply = db.prepare('INSERT INTO arguments(debate,uid,parent,body,stance) VALUES (?,?,NULL,?,?)');
      reply.run(ids[0], Number(author.id), 'Let candidates use AI and ask them to explain the generated code, test its assumptions, and fix a failure. Those skills transfer to the job.', 'For');
      reply.run(ids[0], Number(author.id), 'A short unaided exercise gives interviewers a baseline for debugging and reasoning. Tool use can be evaluated separately.', 'Against');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
