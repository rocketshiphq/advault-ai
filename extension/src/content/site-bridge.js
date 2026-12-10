/* Runs only on the AdVault website. The signed-in page posts its Firebase session here
 * and this script hands it to the service worker, so the extension shares the website
 * login (Google, the organization's email domain only). */
(function () {
  'use strict';
  const ORIGIN = location.origin;
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== ORIGIN || !e.data || e.data.source !== 'advault-web') return;
    const d = e.data;
    if (d.type === 'session' && d.session && typeof d.session.refreshToken === 'string') {
      chrome.runtime.sendMessage({ type: 'setSession', session: d.session }, (res) => {
        window.postMessage({ source: 'advault-ext', type: 'session-ack', ok: !!(res && res.ok), email: res && res.email, error: res && res.error }, ORIGIN);
      });
    } else if (d.type === 'signout') {
      chrome.runtime.sendMessage({ type: 'signOut' });
    } else if (d.type === 'ping') {
      window.postMessage({ source: 'advault-ext', type: 'pong', version: chrome.runtime.getManifest().version }, ORIGIN);
    }
  });
  window.postMessage({ source: 'advault-ext', type: 'pong', version: chrome.runtime.getManifest().version }, ORIGIN);
})();
