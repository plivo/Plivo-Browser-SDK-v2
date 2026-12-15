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
  const retrying = () => connectionChanges.some((c) => c.state === 'disconnected'
    && /^Registration failed: Request Timeout/.test(c.reason));

  // eslint-disable-next-line no-undef
  before(() => {
    SipLib.WebSocketInterface.prototype.send = patchedSend;
    client.on('onLogin', () => { loggedIn = true; });
    client.on('onLoginFailed', (cause) => loginFailed.push(cause));
    client.on('onConnectionChange', (info) => connectionChanges.push({ ...info }));
  });

  // eslint-disable-next-line no-undef
  after(() => {
    dropRegister = false;
    SipLib.WebSocketInterface.prototype.send = originalSend;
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
});

// eslint-disable-next-line no-undef
describe('plivoWebSdk REGISTER timeout retry with stopAutoRegisterOnConnect (VT-9653)', function () {
  this.timeout(150000);
  const client = new Client({ debug: 'ALL', permOnClick: true, stopAutoRegisterOnConnect: true });
  let loginFailed = [];
  let retries = 0;
  let loggedIn = false;

  // eslint-disable-next-line no-undef
  before((done) => {
    SipLib.WebSocketInterface.prototype.send = patchedSend;
    client.on('onLogin', () => { loggedIn = true; });
    client.on('onLoginFailed', (cause) => loginFailed.push(cause));
    client.on('onConnectionChange', (info) => {
      if (/^Registration failed: /.test(info.reason)) retries += 1;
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
  it('unregister() while REGISTER is in flight: the timeout is not retried', (done) => {
    dropRegister = true;
    client.register();
    client.unregister();
    setTimeout(() => {
      dropRegister = false;
      if (retries || loginFailed.length || client.isRegistered()) return done(new Error(`retries=${retries} loginFailed=${loginFailed}`));
      return done();
    }, 40000);
  });

  // eslint-disable-next-line no-undef
  it('register() timeout retries and logs in', (done) => {
    loginFailed = [];
    dropRegister = true;
    client.register();
    waitFor(() => retries > 0, (err) => {
      dropRegister = false;
      if (err) return done(err);
      return waitFor(() => loggedIn && client.isRegistered(), (e) => {
        if (e) return done(e);
        return done(loginFailed.length ? new Error(`onLoginFailed fired: ${loginFailed}`) : undefined);
      }, 75000, 'onLogin after retry');
    }, 60000, 'retry onConnectionChange');
  });
});
