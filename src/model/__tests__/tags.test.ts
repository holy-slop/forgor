import { retagTasks, type Task, type TaskMap } from '..';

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
