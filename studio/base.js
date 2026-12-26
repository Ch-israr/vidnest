/**
 * The secret Creator Studio base path is never baked into this file or any
 * other studio module. It is derived at runtime from the URL this module was
 * served from, e.g. https://site.example/<secret>/assets/base.js -> "/<secret>".
 *
 * studioUrl('')      -> "/<secret>"
 * studioUrl('/videos') -> "/<secret>/videos"
 */
export const STUDIO_BASE = new URL('../', import.meta.url).pathname.replace(/\/+$/, '');

export function studioUrl(subpath = '') {
  const clean = String(subpath || '').replace(/^\/+/, '');
  return clean ? `${STUDIO_BASE}/${clean}` : STUDIO_BASE;
}
