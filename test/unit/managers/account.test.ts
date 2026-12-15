import Account from '../../../lib/managers/account';

jest.mock('../../../lib/rnnoise/NoiseSuppression', () => ({ NoiseSuppression: jest.fn() }));
jest.mock('../../../lib/stats/setup', () => ({ createStatsSocket: jest.fn(), initCallStatsIO: jest.fn() }));
jest.mock('../../../lib/stats/httpRequest', () => ({
  fetchIPAddress: jest.fn(() => Promise.resolve('')),
  validateCallStats: jest.fn(() => Promise.resolve({})),
}));

describe('Account REGISTER failure handling (VT-9653)', () => {
  let cs: any;
  let phone: any;
  let account: any;

  beforeEach(() => {
    jest.useFakeTimers();
    phone = {
      isConnected: jest.fn(() => true),
      isRegistered: jest.fn(() => false),
      isRegistering: jest.fn(() => false),
      register: jest.fn(),
    };
    cs = {
      phone,
      isLoggedIn: false,
      isLoginCalled: true,
      userName: 'agent',
      password: 'secret',
      connectionInfo: { state: '', reason: '' },
      registerRetryTimer: null,
      registerRetryAllowed: true,
      stopAutoRegisterOnConnect: false,
      clearRegisterRetry: () => { clearTimeout(cs.registerRetryTimer); cs.registerRetryTimer = null; },
      networkChangeInterval: null,
      emit: jest.fn(),
      getErrorStringByErrorCodes: jest.fn(() => 'INVALID'),
    };
    account = new Account(cs, 'agent', 'secret', null, 120);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  const emitted = (event: string) => cs.emit.mock.calls.filter((c) => c[0] === event);

  it('keeps credentials and retries with backoff on Request Timeout', () => {
    account._onRegistrationFailed({ cause: 'Request Timeout', response: null });

    expect(cs.userName).toBe('agent');
    expect(cs.password).toBe('secret');
    expect(emitted('onLoginFailed')).toHaveLength(0);
    expect(emitted('onConnectionChange')[0][1].state).toBe('disconnected');

    jest.advanceTimersByTime(1999);
    expect(phone.register).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1001);
    expect(phone.register).toHaveBeenCalledTimes(1);

    // second failure backs off to 4s (+ up to 1s jitter)
    account._onRegistrationFailed({ cause: 'Connection Error', response: null });
    jest.advanceTimersByTime(3999);
    expect(phone.register).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1001);
    expect(phone.register).toHaveBeenCalledTimes(2);
  });

  it('caps the backoff at 60s', () => {
    for (let i = 0; i < 10; i += 1) {
      account._onRegistrationFailed({ cause: 'Request Timeout', response: null });
    }
    phone.register.mockClear();
    jest.advanceTimersByTime(61000);
    expect(phone.register).toHaveBeenCalledTimes(1);
  });

  it('leaves the REGISTER to JsSIP when the WS is down', () => {
    phone.isConnected.mockReturnValue(false);
    account._onRegistrationFailed({ cause: 'Request Timeout', response: null });
    jest.advanceTimersByTime(5000);
    expect(phone.register).not.toHaveBeenCalled();
  });

  it.each([
    ['with stopAutoRegisterOnConnect', { stopAutoRegisterOnConnect: true }],
    ['after unregister() / disconnect()', { registerRetryAllowed: false }],
  ])('reports the failure but does not retry %s', (_name, flags) => {
    Object.assign(cs, flags);
    account._onRegistrationFailed({ cause: 'Request Timeout', response: null });
    jest.advanceTimersByTime(120000);
    expect(phone.register).not.toHaveBeenCalled();
    expect(cs.userName).toBe('agent');
    expect(cs.emit.mock.calls).toEqual([['onConnectionChange',
      { state: 'disconnected', reason: 'Registration failed: Request Timeout' }]]);
  });

  it('lets the onConnectionChange handler cancel the retry', () => {
    cs.emit.mockImplementation(() => cs.clearRegisterRetry());
    account._onRegistrationFailed({ cause: 'Request Timeout', response: null });
    jest.advanceTimersByTime(120000);
    expect(phone.register).not.toHaveBeenCalled();
  });

  it('ignores late events from a UA that logout() + login() replaced', () => {
    const handlers: any = {};
    phone.on = (event: string, handler: any) => { handlers[event] = handler; };
    account.createListeners();
    cs.phone = { ...phone };
    cs.isLoggedIn = true;

    handlers.registrationFailed({ cause: 'Connection Error', response: null });
    handlers.registrationFailed({ cause: 'Unauthorized', response: { headers: {} } });
    handlers.registered({});
    handlers.unregistered({});
    expect(cs.emit).not.toHaveBeenCalled();
    expect(cs.registerRetryTimer).toBeNull();
    expect(cs.userName).toBe('agent');
    expect(cs.isLoggedIn).toBe(true);

    // the old session's logout still completes, without touching the new one
    cs.isLogoutCalled = true;
    handlers.unregistered({});
    expect(cs.emit.mock.calls).toEqual([['onLogout']]);
    expect(cs.isLogoutCalled).toBe(false);
    expect(cs.userName).toBe('agent');
  });

  it('still fails login and clears credentials on a real auth failure', () => {
    account._onRegistrationFailed({ cause: 'Unauthorized', response: { headers: {} } });

    expect(cs.userName).toBeNull();
    expect(cs.password).toBeNull();
    expect(emitted('onLoginFailed')).toEqual([['onLoginFailed', 'Unauthorized']]);
    jest.advanceTimersByTime(120000);
    expect(phone.register).not.toHaveBeenCalled();
  });
});
