import { onForeground } from '../appState';

jest.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: jest.fn() } }));

const { AppState } = jest.requireMock('react-native') as { AppState: { addEventListener: jest.Mock } };

it('calls back when the app returns from the background, not after a brief inactive state', () => {
  const remove = jest.fn();
  let emit!: (state: string) => void;
  AppState.addEventListener.mockImplementation((type: string, listener: (state: string) => void) => {
    expect(type).toBe('change');
    emit = listener;
    return { remove };
  });
  const listener = jest.fn();
  const stop = onForeground(listener);
  emit('inactive'); // Control Center, an incoming call
  emit('active');
  expect(listener).not.toHaveBeenCalled();
  emit('inactive');
  emit('background');
  emit('active');
  expect(listener).toHaveBeenCalledTimes(1);
  emit('active');
  expect(listener).toHaveBeenCalledTimes(1);
  stop();
  expect(remove).toHaveBeenCalledTimes(1);
});
