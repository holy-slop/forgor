import type { Task } from '../../../model';
import { rowMetadata } from '../TaskRowDetails';

const task = (tags: string[]) => ({ tags }) as Task;

describe('rowMetadata', () => {
  it('omits tags', () => {
    expect(rowMetadata(task(['a', 'b']), 2)).toEqual(['2 subtasks']);
  });
  it('is empty without a count', () => {
    expect(rowMetadata(task(['a']))).toEqual([]);
  });
  it('singularises one subtask', () => {
    expect(rowMetadata(task([]), 1)).toEqual(['1 subtask']);
  });
});
