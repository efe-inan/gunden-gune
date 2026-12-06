/**
 * html.js
 * Ortak HTML güvenli metin kaçış yardımcısı
 */

export function escapeHtml(str) {
  if (typeof str !== 'string' || !str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
