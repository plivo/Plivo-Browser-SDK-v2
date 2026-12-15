/* eslint-disable @typescript-eslint/naming-convention */
// VT-9653: a REGISTER that times out must not clear credentials or fire onLoginFailed;
// the SDK retries and registers once the network recovers.
import * as SipLib from 'plivo-jssip';
import { Client } from '../../lib/client';

const primary_user = process.env.PLIVO_ENDPOINT1_USERNAME;
const primary_pass = process.env.PLIVO_ENDPOINT1_PASSWORD;

// Drop outgoing REGISTERs on the real WebSocket so JsSIP hits its 32s transaction timeout.
let dropRegister = false;
const originalSend = SipLib.WebSocketInterface.prototype.send;
function patchedSend(message) {
  if (dropRegister && typeof message === 'string' && message.startsWith('REGISTER ')) return true;
  return originalSend.call(this, message);
}

// Keep the WebSocket down: new connections are never opened.
const originalConnect = SipLib.WebSocketInterface.prototype.connect;

function waitFor(check, done, timeoutMs, what) {
  const start = Date.now();
  const tick = () => {
    if (check()) return done();
    if (Date.now() - start > timeoutMs) return done(new Error(`timed out waiting for ${what}`));
    return setTimeout(tick, 200);
  };
  tick();
}

// eslint-disable-next-line no-undef
describe('plivoWebSdk REGISTER timeout retry (VT-9653)', function () {
  this.timeout(150000);
  const client = new Client({ debug: 'ALL', permOnClick: true });
  let loginFailed = [];
  let connectionChanges = [];
  let loggedIn = false;
  let logouts = 0;
  const retrying = () => connectionChanges.some((c) => c.state === 'disconnected'
    && /^Registration failed: Request Timeout/.test(c.reason));

  // eslint-disable-next-line no-undef
  before(() => {
    SipLib.WebSocketInterface.prototype.send = patchedSend;
    client.on('onLogin', () => { loggedIn = true; });
    client.on('onLogout', () => { logouts += 1; });
    client.on('onLoginFailed', (cause) => loginFailed.push(cause));
    client.on('onConnectionChange', (info) => connectionChanges.push({ ...info }));
  });

  // eslint-disable-next-line no-undef
  after(() => {
    dropRegister = false;
    SipLib.WebSocketInterface.prototype.send = originalSend;
    SipLib.WebSocketInterface.prototype.connect = originalConnect;
    client.logout();
  });

  // eslint-disable-next-line no-undef
  beforeEach(() => {
    loginFailed = [];
    connectionChanges = [];
  });

  // eslint-disable-next-line no-undef
  it('initial login: REGISTER timeout retries instead of failing, then logs in', (done) => {
    dropRegister = true;
    client.login(primary_user, primary_pass);
    waitFor(retrying, (err) => {
      dropRegister = false;
      if (err) return done(err);
      if (loginFailed.length) return done(new Error(`onLoginFailed fired: ${loginFailed}`));
      return waitFor(() => loggedIn && client.isRegistered(), (e) => {
        if (e) return done(e);
        if (loginFailed.length) return done(new Error(`onLoginFailed fired: ${loginFailed}`));
        return done();
      }, 75000, 'onLogin after retry');
    }, 60000, 'retry onConnectionChange');
  });

  // eslint-disable-next-line no-undef
  it('after login: REGISTER refresh timeout keeps credentials and re-registers', (done) => {
    dropRegister = true;
    client.phone.register(); // same as the periodic refresh REGISTER
    waitFor(retrying, (err) => {
      dropRegister = false;
      if (err) return done(err);
      if (loginFailed.length) return done(new Error(`onLoginFailed fired: ${loginFailed}`));
      if (client.userName === null || client.password === null) return done(new Error('credentials were cleared'));
      return waitFor(() => client.phone && client.phone.isRegistered()
        && connectionChanges[connectionChanges.length - 1].state === 'connected', (e) => {
        if (e) return done(e);
        if (loginFailed.length) return done(new Error(`onLoginFailed fired: ${loginFailed}`));
        return done();
      }, 75000, 're-registration');
    }, 60000, 'retry onConnectionChange');
  });

  // eslint-disable-next-line no-undef
  it('logout() then login() with a REGISTER in flight: the old session does not touch the new one', (done) => {
    logouts = 0;
    loggedIn = false;
    dropRegister = true;
    client.phone.register();
    client.logout();
    dropRegister = false;
    client.login(primary_user, primary_pass);
    const { phone } = client;
    // the old socket closes 2s after logout()
    setTimeout(() => {
      if (client.phone !== phone || !loggedIn || !client.isRegistered()) return done(new Error('new session was disturbed'));
      if (logouts !== 1) return done(new Error(`onLogout fired ${logouts} times`));
      if (connectionChanges.some((c) => /^Registration failed/.test(c.reason))) return done(new Error('false retry event'));
      return done();
    }, 10000);
  });

  // eslint-disable-next-line no-undef
  it('logout() during a retry with the WebSocket down: stays logged out', (done) => {
    logouts = 0;
    dropRegister = true;
    client.phone.register();
    waitFor(retrying, (err) => {
      dropRegister = false;
      if (err) return done(err);
      SipLib.WebSocketInterface.prototype.connect = () => {};
      client.phone._transport.socket._ws.close();
      return waitFor(() => !client.isConnected(), (e) => {
        if (e) return done(e);
        const { phone } = client;
        const result = client.logout();
        SipLib.WebSocketInterface.prototype.connect = originalConnect;
        if (!result || logouts !== 1) return done(new Error(`logout()=${result} onLogout=${logouts}`));
        return setTimeout(() => {
          if (phone.isConnected() || phone.isRegistered()) return done(new Error('registered again after logout'));
          if (client.isLogoutCalled || client.userName !== null) return done(new Error('logout did not complete'));
          return done();
        }, 10000);
      }, 10000, 'websocket down');
    }, 60000, 'retry onConnectionChange');
  });
});

// eslint-disable-next-line no-undef
describe('plivoWebSdk REGISTER timeout with stopAutoRegisterOnConnect (VT-9653)', function () {
  this.timeout(150000);
  const client = new Client({ debug: 'ALL', permOnClick: true, stopAutoRegisterOnConnect: true });
  let loginFailed = [];
  let failures = [];
  let loggedIn = false;

  // eslint-disable-next-line no-undef
  before((done) => {
    SipLib.WebSocketInterface.prototype.send = patchedSend;
    client.on('onLogin', () => { loggedIn = true; });
    client.on('onLoginFailed', (cause) => loginFailed.push(cause));
    client.on('onConnectionChange', (info) => {
      if (/^Registration failed: /.test(info.reason)) failures.push(info.reason);
    });
    client.login(primary_user, primary_pass);
    waitFor(() => client.isConnected(), done, 20000, 'websocket');
  });

  // eslint-disable-next-line no-undef
  after(() => {
    dropRegister = false;
    SipLib.WebSocketInterface.prototype.send = originalSend;
    client.logout();
  });

  // eslint-disable-next-line no-undef
  it('reports the timeout, does not retry by itself, and register() logs in', (done) => {
    dropRegister = true;
    client.register();
    waitFor(() => failures.length > 0, (err) => {
      dropRegister = false;
      if (err) return done(err);
      if (failures.some((r) => /Retrying/.test(r))) return done(new Error(`retry scheduled: ${failures}`));
      return setTimeout(() => {
        if (client.phone.isRegistered()) return done(new Error('registered without register()'));
        if (!client.register()) return done(new Error('register() refused'));
        return waitFor(() => loggedIn && client.isRegistered(), (e) => {
          if (e) return done(e);
          return done(loginFailed.length ? new Error(`onLoginFailed fired: ${loginFailed}`) : undefined);
        }, 20000, 'onLogin after register()');
      }, 5000);
    }, 60000, 'onConnectionChange');
  });

  // eslint-disable-next-line no-undef
  it('unregister() while REGISTER is in flight: no retry and no registration', (done) => {
    failures = [];
    dropRegister = true;
    client.phone.register();
    client.unregister();
    setTimeout(() => {
      dropRegister = false;
      if (failures.some((r) => /Retrying/.test(r)) || loginFailed.length || client.isRegistered()) {
        return done(new Error(`failures=${failures} loginFailed=${loginFailed}`));
      }
      return done();
    }, 40000);
  });
});
