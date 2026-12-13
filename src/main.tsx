import { StrictMode, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { topics, stances, stages, type Application, type Argument, type Debate, type User } from '../shared.ts';
import './style.css';

async function api<T>(path: string, method = 'GET', data?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api' + path, {
    method, signal,
    ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  if (response.status === 204) return undefined as T;
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? 'Request failed.');
  return payload;
}

function useResource<T>(path: string) {
  const [state, setState] = useState<{ path: string; data?: T; error?: string }>();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<T>(path, 'GET', undefined, controller.signal)
      .then(data => setState({ path, data }))
      .catch(error => { if (!controller.signal.aborted) setState({ path, error: error.message }); });
    return () => controller.abort();
  }, [path, version]);
  return { ...(state?.path === path ? state : {}), refresh: () => setVersion(n => n + 1) };
}

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(task: () => Promise<void>) {
    setError('');
    setBusy(true);
    try { await task(); }
    catch (error) { setError(error instanceof Error ? error.message : 'Request failed.'); }
    finally { setBusy(false); }
  }
  return { busy, error, run };
}

const dateLabel = (value: string) => new Date(value.replace(' ', 'T') + 'Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const navigate = (path: string) => { window.location.hash = path; };

function App() {
  const session = useResource<User | null>('/session');
  const [route, setRoute] = useState(window.location.hash.slice(1) || '/');
  const [auth, setAuth] = useState<'login' | 'register' | null>(null);
  const [query, setQuery] = useState('');
  const action = useAction();
  useEffect(() => {
    const update = () => { setRoute(window.location.hash.slice(1) || '/'); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  const viewer = session.data;
  const ask = () => setAuth('login');
  const detail = /^\/debates\/(\d+)$/.exec(route);
  const [section, search] = route.split('?');
  const topic = new URLSearchParams(search).get('topic') ?? '';
  return <>
    <header className="site-header"><div className="header-inner">
      <a className="brand" href="#/"><span className="brand-icon" aria-hidden="true">§</span>Lawyeredit<span className="brand-period">.</span></a>
      <nav aria-label="Main">
        <a href="#/" aria-current={section === '/' || detail ? 'page' : undefined}>Debate floor</a>
        <a href="#/saved" aria-current={section === '/saved' ? 'page' : undefined}>Saved</a>
        <a href="#/applications" aria-current={section === '/applications' ? 'page' : undefined}>Internship tracker</a>
      </nav>
      {viewer ? <button className="outline" disabled={action.busy} onClick={() => action.run(async () => {
        await api('/logout', 'POST'); setAuth(null); session.refresh();
      })}>Sign out</button> : <button className="outline" onClick={ask}>Sign in <span aria-hidden="true">↗</span></button>}
    </div></header>
    {action.error && <p className="shell error" role="alert">{action.error}</p>}
    {session.error && <p className="shell error" role="alert">{session.error} <button onClick={session.refresh}>Retry</button></p>}
    <main className="shell">
      {detail ? <Thread key={detail[1] + '-' + (viewer?.id ?? 'guest')} id={detail[1]} viewer={viewer} ask={ask} /> :
        section === '/applications' ? viewer ? <Tracker key={viewer.id} /> : viewer === null && <Locked title="Internship tracker" description="Track roles, deadlines, and interview progress in your private workspace." ask={ask} /> :
        section === '/new' ? viewer ? <NewDebate /> : viewer === null && <Locked title="Start a debate" description="Sign in to post a motion and hear both sides." ask={ask} /> :
        section === '/saved' ? viewer ? <Feed key={'saved-' + viewer.id} saved viewer={viewer} ask={ask} query="" topic="" /> : viewer === null && <Locked title="Saved debates" description="Keep debates you want to revisit in one place." ask={ask} /> :
        <>
          <section className="hero">
            <div><p className="eyebrow"><span className="live-dot" /> THE DEBATE FLOOR</p>
            <h1>Make your <em>case.</em></h1>
            <p>Discuss the questions shaping tech and work. Take a stance, challenge an argument, or ask a better question.</p>
            <a href="#/new" className="button">Start a debate <span aria-hidden="true">↗</span></a></div>
            <div className="hero-art" aria-hidden="true"><span>§</span></div>
          </section>
          <div className="floor-grid">
            <Feed key={viewer?.id ?? 'guest'} viewer={viewer} ask={ask} query={query} topic={topic} onQuery={setQuery} />
            <aside>
              <section className="side-panel"><h2>Explore topics</h2>
              {topics.map(item => <a key={item} className={topic === item ? 'chosen' : ''} href={'#/?' + new URLSearchParams({ topic: item })}>{item}<span aria-hidden="true">↗</span></a>)}
              {topic && <a href="#/">Clear topic filter <span aria-hidden="true">×</span></a>}
              </section>
              <section className="side-panel tracker-teaser"><h2>On the job hunt?</h2><p>Keep track of SDE and tech internships, from first application to offer.</p><a href="#/applications">Open internship tracker <span aria-hidden="true">↗</span></a></section>
            </aside>
          </div>
        </>}
    </main>
    <footer className="shell footer">Lawyeredit <span>·</span> The Debate Floor</footer>
    {auth && <Auth mode={auth} setMode={setAuth} done={() => { setAuth(null); session.refresh(); }} />}
  </>;
}

function Locked({ title, description, ask }: { title: string; description: string; ask: () => void }) {
  return <section className="workspace"><h1>{title}</h1><p>{description}</p><button className="button" onClick={ask}>Sign in</button></section>;
}

function Auth({ mode, setMode, done }: { mode: 'login' | 'register'; setMode: (mode: 'login' | 'register' | null) => void; done: () => void }) {
  const action = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    void action.run(async () => { await api('/' + mode, 'POST', data); done(); });
  }
  return <dialog ref={node => { if (node && !node.open) node.showModal(); }} onCancel={() => setMode(null)} aria-labelledby="auth-title">
    <button className="close" aria-label="Close" onClick={() => setMode(null)}>×</button>
    <h2 id="auth-title">{mode === 'login' ? 'Welcome back' : 'Join Lawyeredit'}</h2>
    <form onSubmit={submit}>
      {mode === 'register' && <label>Display name<input autoComplete="nickname" name="username" required minLength={3} maxLength={30} /></label>}
      <label>Email<input name="email" type="email" required autoComplete="email" /></label>
      <label>Password<input name="password" type="password" minLength={mode === 'register' ? 8 : undefined} maxLength={128} required autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
      <ErrorLine message={action.error} /><button className="button" disabled={action.busy}>{mode === 'login' ? 'Sign in' : 'Create account'}</button>
    </form>
    <button className="text-button" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>{mode === 'login' ? 'Create an account' : 'I already have an account'}</button>
  </dialog>;
}

function ErrorLine({ message }: { message?: string }) {
  return message ? <p className="error" role="alert">{message}</p> : null;
}

type DebateActions = { viewer?: User | null; ask: () => void };
type FeedProps = DebateActions & { saved?: boolean; query: string; topic: string; onQuery?: (query: string) => void };
function Feed(props: FeedProps) {
  const [sort, setSort] = useState('top');
  const [page, setPage] = useState({ key: '', number: 1 });
  const filters = new URLSearchParams({ q: props.query, sort });
  if (props.saved) filters.set('saved', '1');
  if (props.topic) filters.set('topic', props.topic);
  const key = filters.toString();
  const current = page.key === key ? page.number : 1;
  filters.set('page', String(current));
  const resource = useResource<{ items: Debate[]; more: boolean }>('/debates?' + filters);
  return <section className={props.saved ? 'workspace' : 'feed'} aria-labelledby="feed-title">
    <div className="feed-heading"><div><p className="eyebrow">DISCUSSIONS</p><h2 id="feed-title">{props.saved ? 'Saved debates' : props.topic || 'On the floor'}</h2></div>
    <label className="sort">Sort <select value={sort} onChange={event => setSort(event.target.value)}><option value="top">Top debates</option><option value="new">Newest</option></select></label></div>
    {props.onQuery && <label className="search"><span aria-hidden="true">⌕</span><input aria-label="Search debates" placeholder="Search debates…" maxLength={150} value={props.query} onChange={event => props.onQuery?.(event.target.value)} /></label>}
    <ErrorLine message={resource.error} />
    {!resource.data && !resource.error && <p role="status">Loading debates…</p>}
    {resource.data?.items.length === 0 && <p className="empty">{props.saved ? 'Your saved debates will appear here.' : 'No debates match these filters.'}</p>}
    {resource.data?.items.map(debate => <DebateCard key={debate.id} debate={debate} {...props} refresh={resource.refresh} />)}
    {(current > 1 || resource.data?.more) && <div className="pager"><button className="outline" disabled={current === 1} onClick={() => setPage({ key, number: current - 1 })}>Previous</button><span>Page {current}</span><button className="outline" disabled={!resource.data?.more} onClick={() => setPage({ key, number: current + 1 })}>Next</button></div>}
  </section>;
}

function DebateCard({ debate, viewer, ask, refresh, full }: DebateActions & { debate: Debate; refresh: () => void; full?: boolean }) {
  const action = useAction();
  function update(path: string, body: object) {
    if (!viewer) return ask();
    void action.run(async () => { await api('/debates/' + debate.id + path, 'PUT', body); refresh(); });
  }
  return <article className={'debate-card' + (full ? ' full' : '')}>
    <div className="votes" aria-label="Vote on this debate">
      <button title="Upvote" aria-label="Upvote" aria-pressed={debate.vote === 1} disabled={action.busy} onClick={() => update('/vote', { value: debate.vote === 1 ? 0 : 1 })}>▲</button>
      <strong>{debate.score}</strong>
      <button title="Downvote" aria-label="Downvote" aria-pressed={debate.vote === -1} disabled={action.busy} onClick={() => update('/vote', { value: debate.vote === -1 ? 0 : -1 })}>▼</button>
    </div>
    <div className="debate-copy">
      <div className="metadata"><span className="topic">{debate.topic}</span><span>{debate.author}</span><span>·</span><span>{dateLabel(debate.createdAt)}</span></div>
      {full ? <h1>{debate.title}</h1> : <h3><a href={'#/debates/' + debate.id}>{debate.title}</a></h3>}
      <p className={full ? 'body-text' : 'excerpt'}>{debate.body}</p>
      <div className="card-actions"><a href={'#/debates/' + debate.id}>▤ {debate.argumentCount} {debate.argumentCount === 1 ? 'argument' : 'arguments'}</a>
      <button className="text-button" aria-pressed={Boolean(debate.saved)} disabled={action.busy} onClick={() => update('/saved', { saved: !debate.saved })}>{debate.saved ? '◆ Saved' : '◇ Save'}</button>
      {full && viewer?.id === debate.authorId && <button className="text-button" disabled={action.busy} onClick={() => {
        if (window.confirm('Delete this debate and its arguments?')) void action.run(async () => {
          await api('/debates/' + debate.id, 'DELETE');
          navigate('/');
        });
      }}>Delete debate</button>}</div>
      <ErrorLine message={action.error} />
    </div>
  </article>;
}

function NewDebate() {
  const action = useAction();
  return <section className="workspace"><a className="back" href="#/">← Debate floor</a><h1>Start a debate</h1>
    <form className="editor" onSubmit={event => {
      event.preventDefault();
      const body = Object.fromEntries(new FormData(event.currentTarget));
      void action.run(async () => { const { id } = await api<{ id: number }>('/debates', 'POST', body); navigate('/debates/' + id); });
    }}>
      <label>Motion<input name="title" required maxLength={140} placeholder="What should people debate?" /></label>
      <label>Topic<select name="topic">{topics.map(topic => <option key={topic}>{topic}</option>)}</select></label>
      <label>Context<textarea name="body" required maxLength={4000} rows={6} /></label>
      <ErrorLine message={action.error} /><button className="button" disabled={action.busy}>Publish debate</button>
    </form></section>;
}

function Thread({ id, viewer, ask }: DebateActions & { id: string }) {
  const resource = useResource<{ debate: Debate; arguments: Argument[] }>('/debates/' + id);
  const [parent, setParent] = useState<Argument | null>(null);
  const action = useAction();
  const thread = resource.data;
  const children = new Map<number | null, Argument[]>();
  for (const item of thread?.arguments ?? []) {
    const group = children.get(item.parentId) ?? [];
    group.push(item);
    children.set(item.parentId, group);
  }
  function render(parentId: number | null, depth = 1): ReactNode {
    return children.get(parentId)?.map(item => <article className="argument" key={item.id}>
      <div className="metadata"><span className={'stance ' + item.stance.toLowerCase()}>{item.stance}</span><strong>{item.author}</strong><span>{dateLabel(item.createdAt)}</span></div>
      <p className="body-text">{item.body}</p>
      {depth < 5 && <button className="text-button" onClick={() => {
        if (!viewer) return ask();
        setParent(item);
        document.getElementById('argument-body')?.focus();
      }}>Reply</button>}
      {render(item.id, depth + 1)}
    </article>);
  }
  return <section className="workspace thread">
    <a className="back" href="#/">← Debate floor</a><ErrorLine message={resource.error} />
    {!thread && !resource.error && <p role="status">Loading debate…</p>}
    {thread && <>
      <DebateCard debate={thread.debate} viewer={viewer} ask={ask} refresh={resource.refresh} full />
      <h2>Arguments</h2>
      {viewer ? <form className="editor argument-editor" onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const input = Object.fromEntries(new FormData(form));
        void action.run(async () => {
          await api('/debates/' + id + '/arguments', 'POST', { ...input, parentId: parent?.id ?? null });
          form.reset(); setParent(null); resource.refresh();
        });
      }}>
        {parent && <div>Replying to {parent.author} <button className="text-button" type="button" onClick={() => setParent(null)}>Cancel reply</button></div>}
        <label>Stance<select name="stance">{stances.map(stance => <option key={stance}>{stance}</option>)}</select></label>
        <label>Your argument<textarea id="argument-body" name="body" rows={3} required maxLength={2000} /></label>
        <ErrorLine message={action.error} /><button className="button" disabled={action.busy}>Post argument</button>
      </form> : <button className="outline" onClick={ask}>Sign in to contribute</button>}
      {thread.arguments.length === 0 && <p className="empty">Be the first to make an argument.</p>}
      {render(null)}
    </>}
  </section>;
}

function Tracker() {
  const { data, error, refresh } = useResource<Application[]>('/applications');
  const action = useAction();
  const [editing, setEditing] = useState<Application | 'new' | null>(null);
  const [stage, setStage] = useState('');
  const record = editing === 'new' ? undefined : editing;
  const entries = data?.filter(item => !stage || item.stage === stage);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    void action.run(async () => {
      await api(record ? '/applications/' + record.id : '/applications', record ? 'PUT' : 'POST', body);
      setEditing(null); refresh();
    });
  }
  return <section className="workspace tracker"><p className="eyebrow">YOUR PRIVATE WORKSPACE</p><h1>Internship tracker</h1>
    <p>Organize SDE and tech roles, follow deadlines, and track your progress.</p>
    <div className="tracker-bar"><button className="button" onClick={() => setEditing('new')}>Add application</button>
    <label className="sort">Stage <select value={stage} onChange={event => setStage(event.target.value)}><option value="">All stages</option>{stages.map(value => <option key={value}>{value}</option>)}</select></label></div>
    <ErrorLine message={error} /><ErrorLine message={action.error} />
    {!data && !error && <p role="status">Loading applications…</p>}
    {editing && <form className="editor" key={record?.id ?? 'new'} onSubmit={submit}>
      <h2>{record ? 'Edit application' : 'New application'}</h2>
      <label>Company<input name="company" defaultValue={record?.company} required maxLength={100} /></label>
      <label>Role<input name="role" defaultValue={record?.role} required maxLength={120} /></label>
      <label>Stage<select name="stage" defaultValue={record?.stage ?? stages[0]}>{stages.map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Deadline<input name="deadline" type="date" defaultValue={record?.deadline} /></label>
      <label>Posting URL<input name="link" type="url" maxLength={2048} defaultValue={record?.link} /></label>
      <label>Notes<textarea name="notes" rows={3} maxLength={2000} defaultValue={record?.notes} /></label>
      <div className="card-actions"><button className="button" disabled={action.busy}>Save application</button>
      <button className="outline" type="button" disabled={action.busy} onClick={() => setEditing(null)}>Cancel</button></div>
    </form>}
    {entries?.length === 0 && <p className="empty">{stage ? 'No applications in this stage.' : 'Add a role to start tracking applications.'}</p>}
      {entries?.map(item => <article className="application" key={item.id}>
      <div className="metadata"><span className="topic">{item.stage}</span>{item.deadline && <span>Deadline {new Date(item.deadline).toLocaleDateString(undefined, { timeZone: 'UTC', dateStyle: 'medium' })}</span>}</div>
      <h2>{item.role}</h2><p>{item.company}</p>{item.notes && <p className="body-text">{item.notes}</p>}
      <div className="card-actions">{item.link && <a href={item.link} target="_blank" rel="noreferrer">View posting ↗</a>}
      <button className="text-button" onClick={() => setEditing(item)}>Edit</button>
      <button className="text-button" disabled={action.busy} onClick={() => {
        if (window.confirm('Delete this application?')) void action.run(async () => {
          await api('/applications/' + item.id, 'DELETE');
          if (record?.id === item.id) setEditing(null);
          refresh();
        });
      }}>Delete</button></div>
    </article>)}
  </section>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
