import { Client } from '../../lib/client';

jest.mock('../../lib/utils/device', () => ({
  ...(jest.requireActual('../../lib/utils/device') as any),
  checkMediaDevices: jest.fn(),
}));
jest.mock('../../lib/rnnoise/NoiseSuppression', () => ({ NoiseSuppression: jest.fn() }));

describe('logout() without an active registration (VT-9653)', () => {
  let client: any;
  let phone: any;
  let onLogout: jest.Mock;

  beforeEach(() => {
    (global as any).webkitSpeechRecognition = jest.fn(() => ({}));
    const pending = () => new Promise(() => {});
    (navigator as any).mediaDevices = { getUserMedia: pending, enumerateDevices: pending };
    client = new Client({} as any);
    phone = { isConnected: () => true, isRegistered: () => false, stop: jest.fn() };
    onLogout = jest.fn();
    client.on('onLogout', onLogout);
    Object.assign(client, {
      phone,
      userName: 'agent',
      password: 'secret',
      noiseSuppresion: { clearNoiseSupression: jest.fn() },
    });
    client.registerRetryTimer = setTimeout(() => {}, 60000);
  });

  afterEach(() => clearTimeout(client.registerRetryTimer));

  it.each([['connected', true], ['down', false]])('completes while the WS is %s', (_name, connected) => {
    phone.isConnected = () => connected;

    expect(client.logout()).toBe(true);
    expect(phone.stop).toHaveBeenCalledTimes(1);
    expect(client.phone).toBeNull();
    expect(client.registerRetryTimer).toBeNull();
    expect(client.userName).toBeNull();
    // left true, the next network blip would log out the next session
    expect(client.isLogoutCalled).toBe(false);
    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(client.logout()).toBe(false);
  });

  it('still returns false after disconnect()', () => {
    phone.isConnected = () => false;
    client.disconnect();
    expect(client.logout()).toBe(false);
    expect(onLogout).not.toHaveBeenCalled();
  });

  it('waits for the unregistered event when registered', () => {
    phone.isRegistered = () => true;
    client.isLoggedIn = true;
    expect(client.logout()).toBe(true);
    expect(phone.stop).toHaveBeenCalledTimes(1);
    expect(onLogout).not.toHaveBeenCalled();
    expect(client.isLogoutCalled).toBe(true);
  });
});
