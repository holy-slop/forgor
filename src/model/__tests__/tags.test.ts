import { retagTasks, type Task, type TaskMap } from '..';
import { addTag, findTag, hasTag, normalizeTag, tagKey, tagRenameTarget } from '../tags';

function task(uid: string, tags: string[]): Task {
  return { uid, title: uid, tags, completed: false, sortOrder: 0 };
}

function map(...tasks: Task[]): TaskMap {
  return Object.fromEntries(tasks.map((t) => [t.uid, t]));
}

describe('retagTasks', () => {
  it('retagTasks renames case-insensitively', () => {
    const tasks = map(task('a', ['Work', 'home']), task('b', [' work ']), task('c', ['WORK', 'x']));
    const { tasks: next, changed } = retagTasks(tasks, 'work', 'Job');
    expect(next.a.tags).toEqual(['Job', 'home']);
    expect(next.b.tags).toEqual(['Job']);
    expect(next.c.tags).toEqual(['Job', 'x']);
    expect(changed.sort()).toEqual(['a', 'b', 'c']);
  });

  it('case-only rename changes spelling, does not delete', () => {
    const tasks = map(task('a', ['work', 'home']), task('b', ['Work']));
    const { tasks: next, changed } = retagTasks(tasks, 'work', 'Work');
    expect(next.a.tags).toEqual(['Work', 'home']);
    expect(next.b).toBe(tasks.b); // already spelled that way: not written
    expect(changed).toEqual(['a']);
  });

  it('merge keeps one copy', () => {
    const tasks = map(task('a', ['work', 'job', 'Work']), task('b', ['work']), task('c', ['JOB', 'Work']));
    const { tasks: next, changed } = retagTasks(tasks, 'Work', 'Job');
    expect(next.a.tags).toEqual(['job']); // the existing spelling stays
    expect(next.b.tags).toEqual(['Job']);
    expect(next.c.tags).toEqual(['JOB']);
    expect(changed.sort()).toEqual(['a', 'b', 'c']);
  });

  it('delete removes', () => {
    const tasks = map(task('a', ['work', 'home', 'Work']), task('b', ['WORK']));
    const { tasks: next, changed } = retagTasks(tasks, 'work', null);
    expect(next.a.tags).toEqual(['home']);
    expect(next.b.tags).toEqual([]);
    expect(changed.sort()).toEqual(['a', 'b']);
  });

  it('untouched tasks keep identity', () => {
    const tasks = map(task('a', ['work']), task('b', ['home']), task('c', []));
    const { tasks: next, changed } = retagTasks(tasks, 'work', 'Job');
    expect(next.b).toBe(tasks.b);
    expect(next.c).toBe(tasks.c);
    expect(changed).toEqual(['a']);
    const none = retagTasks(tasks, 'missing', 'Job');
    expect(none.tasks).toBe(tasks);
    expect(none.changed).toEqual([]);
  });
});

describe('tag helpers', () => {
  it('tagKey trims and lower-cases, keeping diacritics', () => {
    expect(tagKey('  Work ')).toBe('work');
    expect(tagKey('Café')).toBe('café');
  });
  it('normalizeTag removes commas before stripping, so `,#a` is `a`', () => {
    expect(normalizeTag(',#a')).toBe('a');
  });

  it('normalizeTag is idempotent', () => {
    for (const s of ['#,a', ', #a', '##a', 'a, b', ' #a ', '', ',#a', '#', ',', ' , # , ', '#,#,a', 'a,#b', '# #a'])
      expect(normalizeTag(normalizeTag(s))).toBe(normalizeTag(s));
  });

  it('normalizeTag strips #, trims, joins words, drops commas', () => {
    expect(normalizeTag(' #Home Office, ')).toBe('Home-Office');
    expect(normalizeTag('##')).toBe('');
  });
  it('addTag ignores blanks and case-insensitive duplicates', () => {
    expect(addTag(['Home'], '#home')).toEqual(['Home']);
    expect(addTag(['Home'], ' ')).toEqual(['Home']);
    expect(addTag(['Home'], 'work')).toEqual(['Home', 'work']);
  });
  it('addTag keeps an existing spelling picked from a list unless it is there exactly', () => {
    // Deck allows labels that differ only in case: both stay pickable.
    expect(addTag(['Bug'], 'bug', true)).toEqual(['Bug', 'bug']);
    expect(addTag(['Bug'], 'Bug', true)).toEqual(['Bug']);
    expect(hasTag(['Bug'], ' bug ')).toBe(true);
    expect(hasTag(['Bug'], 'Docs')).toBe(false);
  });
  it('findTag finds the existing spelling, ignoring case, diacritics, # and spaces', () => {
    const tags = ['Work', 'Ärger', 'Home-Office', 'Cafe', 'Café'];
    expect(findTag(tags, ' work ')).toBe('Work');
    expect(findTag(tags, 'arger')).toBe('Ärger');
    expect(findTag(tags, '#home office')).toBe('Home-Office');
    expect(findTag(tags, 'café')).toBe('Café'); // an exact spelling wins over a folded one
    expect(findTag(tags, 'CAFE')).toBe('Cafe');
    expect(findTag(tags, 'works')).toBeUndefined();
    expect(findTag(tags, ' ')).toBeUndefined();
  });
});

describe('tagRenameTarget', () => {
  it('cleans the new name like the tag field: no #, trimmed, words joined', () => {
    expect(tagRenameTarget('work', '#Job')).toBe('Job');
    expect(tagRenameTarget('work', '  Home   Office  ')).toBe('Home-Office');
  });
  it('a name that cleans to nothing is empty (the rename is off)', () => {
    expect(tagRenameTarget('work', '')).toBe('');
    expect(tagRenameTarget('work', ' # ')).toBe('');
    expect(tagRenameTarget('work', '##,')).toBe('');
  });
  it('the tag itself, as typed or once cleaned, is unchanged', () => {
    expect(tagRenameTarget('work', 'work')).toBeNull();
    expect(tagRenameTarget('work', ' #work ')).toBeNull();
    expect(tagRenameTarget('work', 'work,')).toBeNull();
    // A name the field would not produce stays as it is when left unedited.
    expect(tagRenameTarget('Home Office', ' Home Office ')).toBeNull();
  });
  it('a case-only rename is a rename', () => {
    expect(tagRenameTarget('work', 'Work')).toBe('Work');
    expect(tagRenameTarget('work', '#WORK')).toBe('WORK');
  });
  it('drops a comma like the tag field does: one tag, never several', () => {
    expect(tagRenameTarget('work', 'a, b')).toBe('a-b');
    expect(tagRenameTarget('work', 'office,')).toBe('office');
  });
});
