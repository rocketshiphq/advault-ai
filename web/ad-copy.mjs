// Meta catalogue ads can contain unresolved product fields in their source copy.
// Keep stored text intact; label those fields only when displaying the ad.
const PRODUCT_TEMPLATE = /\{\{\s*product\.[\w.]+\s*\}\}/gi;
export function displayCopy(text, platform) {
  const value = String(text ?? '');
  return platform === 'meta' ? value.replace(PRODUCT_TEMPLATE, '[Dynamic product text]') : value;
}
export function hasProductTemplate(text, platform) {
  return displayCopy(text, platform) !== String(text ?? '');
}
