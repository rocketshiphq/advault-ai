/* AdVault popup: who is signed in, and links to the library. */
const C = globalThis.ADVAULT_CONFIG;
const main = document.getElementById('main');
const el = (html) => { main.innerHTML = html; };
chrome.runtime.sendMessage({ type: 'session' }, (r) => {
  const s = r && r.session;
  if (!s) {
    el(`<p class="muted">Sign in with your @${C.ALLOWED_DOMAIN} Google account on the AdVault website. The extension picks up that sign-in automatically.</p>
        <button id="signin">Sign in to AdVault</button>`);
    document.getElementById('signin').onclick = () => chrome.runtime.sendMessage({ type: 'signIn' }, () => window.close());
    return;
  }
  el(`<p class="muted">Signed in as <strong>${s.email.replace(/[<>&]/g, '')}</strong></p>
      <a class="btn" href="${C.WEB_BASE}/" target="_blank">Open library</a>
      <p class="muted">Save buttons appear on ads in:</p>
      <ul><li>Meta Ad Library</li><li>TikTok Creative Center, Ad Library and tiktok.com</li><li>Instagram posts and reels</li><li>Pinterest pins</li><li>LinkedIn Ad Library</li><li>YouTube Shorts</li></ul>
      <button class="ghost" id="out">Sign out of the extension</button>
      <p class="muted" id="signout-error" role="alert" hidden></p>`);
  document.getElementById('out').onclick = () => {
    const button = document.getElementById('out');
    button.disabled = true;
    chrome.runtime.sendMessage({ type: 'signOut' }, (response) => {
      if (chrome.runtime.lastError || !response || !response.ok) {
        const error = document.getElementById('signout-error');
        error.textContent = chrome.runtime.lastError?.message || response?.error || 'Could not sign out. Try again.';
        error.hidden = false;
        button.disabled = false;
        return;
      }
      window.close();
    });
  };
});
