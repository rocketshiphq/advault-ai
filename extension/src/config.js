/* AdVault configuration shared by the service worker, popup and content scripts.
 * This committed copy is neutral (no server). scripts/organization.py render writes a configured copy into
 * dist/extension/ from the organization configuration; load or package that folder. */
(function (root) {
  const cfg = {
    API_BASE: "",
    WEB_BASE: "",
    WEB_ORIGINS: [],
    FIREBASE_API_KEY: "",
    ALLOWED_DOMAIN: "",
  };
  root.ADVAULT_CONFIG = cfg;
  if (typeof module !== 'undefined' && module.exports) module.exports = cfg;
})(typeof globalThis !== 'undefined' ? globalThis : this);
